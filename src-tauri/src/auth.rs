use std::fs;
use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::distr::Alphanumeric;
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::settings::write_atomic;

const REDIRECT_URI: &str = "http://127.0.0.1:3000/callback";
const CALLBACK_PORT: u16 = 3000;
const SCOPES: &str =
    "user-read-currently-playing user-read-playback-state user-modify-playback-state";
/// Needed for play/pause, next/previous and seek; logins from before controls existed lack it.
const CONTROL_SCOPE: &str = "user-modify-playback-state";
const AUTHORIZE_URL: &str = "https://accounts.spotify.com/authorize";
const TOKEN_URL: &str = "https://accounts.spotify.com/api/token";
const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);
const REQUEST_HEAD_TIMEOUT: Duration = Duration::from_secs(5);
/// Refresh the access token when fewer than this many seconds remain.
const REFRESH_MARGIN_SECS: u64 = 60;

/// Auth runtime state: login guard and a lock that serializes token refreshes.
#[derive(Default)]
pub struct AuthState {
    login_in_progress: AtomicBool,
    refresh_lock: tokio::sync::Mutex<()>,
}

/// Clears the login-in-progress flag when the login future finishes or is dropped.
struct LoginGuard<'a>(&'a AtomicBool);

impl Drop for LoginGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[derive(Serialize, Deserialize, Clone)]
struct Tokens {
    access_token: String,
    refresh_token: Option<String>,
    expires_at_unix: u64,
    /// Space-separated scopes Spotify granted. Absent in tokens saved before it was recorded.
    #[serde(default)]
    scope: Option<String>,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    refresh_token: Option<String>,
    expires_in: u64,
    #[serde(default)]
    scope: Option<String>,
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn tokens_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = crate::paths::data_dir(app)?;
    Ok(dir.join("tokens.json"))
}

fn load_tokens(app: &AppHandle) -> Result<Option<Tokens>, String> {
    let path = tokens_path(app)?;
    match fs::read_to_string(&path) {
        Ok(text) => match serde_json::from_str::<Tokens>(&text) {
            Ok(t) => Ok(Some(t)),
            Err(e) => {
                eprintln!("tokens.json is invalid, treating as logged out: {e}");
                Ok(None)
            }
        },
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("read tokens: {e}")),
    }
}

fn save_tokens(app: &AppHandle, tokens: &Tokens) -> Result<(), String> {
    let text = serde_json::to_string(tokens).map_err(|e| e.to_string())?;
    write_atomic(&tokens_path(app)?, text.as_bytes())
}

fn delete_tokens(app: &AppHandle) -> Result<(), String> {
    match fs::remove_file(tokens_path(app)?) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("delete tokens: {e}")),
    }
}

fn emit_auth(app: &AppHandle, logged_in: bool) {
    if let Err(e) = app.emit(
        "auth://changed",
        serde_json::json!({ "loggedIn": logged_in }),
    ) {
        eprintln!("emit auth://changed: {e}");
    }
}

/// Random alphanumeric string (URL-safe) of the given length.
fn random_string(len: usize) -> String {
    rand::rng()
        .sample_iter(Alphanumeric)
        .take(len)
        .map(char::from)
        .collect()
}

/// Percent-encodes a query component, using %20 for spaces.
fn encode_component(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes())
        .collect::<String>()
        .replace('+', "%20")
}

fn build_authorize_url(client_id: &str, challenge: &str, state: &str) -> String {
    let params = [
        ("client_id", client_id),
        ("response_type", "code"),
        ("redirect_uri", REDIRECT_URI),
        ("code_challenge_method", "S256"),
        ("code_challenge", challenge),
        ("state", state),
        ("scope", SCOPES),
    ];
    let query: Vec<String> = params
        .iter()
        .map(|(k, v)| format!("{}={}", encode_component(k), encode_component(v)))
        .collect();
    format!("{AUTHORIZE_URL}?{}", query.join("&"))
}

/// Escapes text for safe inclusion in the callback HTML page.
fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn callback_page(message_html: &str) -> String {
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>Underlay</title>\
<style>html,body{{margin:0;height:100%;background:#121316;color:#f4f1ea;\
font-family:system-ui,-apple-system,'Segoe UI',sans-serif}}\
body{{display:flex;align-items:center;justify-content:center}}p{{font-size:18px}}</style>\
</head><body><p>{message_html}</p></body></html>"
    )
}

async fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    if let Err(e) = stream.write_all(response.as_bytes()).await {
        eprintln!("callback respond: {e}");
    }
    let _ = stream.shutdown().await;
}

/// Reads until the end of the request head (or timeout / EOF) and returns it as text.
async fn read_request_head(stream: &mut TcpStream) -> std::io::Result<String> {
    let mut buf = vec![0u8; 8192];
    let mut len = 0usize;
    let read_loop = async {
        while len < buf.len() {
            let n = stream.read(&mut buf[len..]).await?;
            if n == 0 {
                break;
            }
            len += n;
            if buf[..len].windows(4).any(|w| w == b"\r\n\r\n") {
                break;
            }
        }
        Ok::<(), std::io::Error>(())
    };
    match tokio::time::timeout(REQUEST_HEAD_TIMEOUT, read_loop).await {
        Ok(r) => r?,
        Err(_) => {
            return Err(std::io::Error::new(
                ErrorKind::TimedOut,
                "request head timed out",
            ))
        }
    }
    Ok(String::from_utf8_lossy(&buf[..len]).into_owned())
}

/// Accepts connections until /callback arrives, verifies state, and returns the authorization code.
async fn wait_for_callback(listener: &TcpListener, expected_state: &str) -> Result<String, String> {
    loop {
        let (mut stream, _) = listener
            .accept()
            .await
            .map_err(|e| format!("accept on callback port failed: {e}"))?;

        let head = match read_request_head(&mut stream).await {
            Ok(h) => h,
            Err(e) => {
                eprintln!("callback connection ignored: {e}");
                continue;
            }
        };

        let mut parts = head.lines().next().unwrap_or("").split_whitespace();
        let (method, target) = (parts.next(), parts.next());
        let (Some("GET"), Some(target)) = (method, target) else {
            respond(&mut stream, "400 Bad Request", "Bad request").await;
            continue;
        };

        let path = target.split('?').next().unwrap_or("");
        if path != "/callback" {
            respond(&mut stream, "404 Not Found", "Not found").await;
            continue;
        }

        let parsed = match url::Url::parse(&format!("http://127.0.0.1:{CALLBACK_PORT}{target}")) {
            Ok(u) => u,
            Err(_) => {
                respond(&mut stream, "400 Bad Request", "Bad request").await;
                continue;
            }
        };

        let mut code = None;
        let mut state = None;
        let mut error = None;
        for (k, v) in parsed.query_pairs() {
            match k.as_ref() {
                "code" => code = Some(v.into_owned()),
                "state" => state = Some(v.into_owned()),
                "error" => error = Some(v.into_owned()),
                _ => {}
            }
        }

        if let Some(err) = error {
            let msg = format!("Spotify login failed: {}", escape_html(&err));
            respond(&mut stream, "400 Bad Request", &callback_page(&msg)).await;
            return Err(format!("Spotify login was not completed: {err}"));
        }
        if state.as_deref() != Some(expected_state) {
            let msg = "Login failed: state mismatch. Please try again.";
            respond(&mut stream, "400 Bad Request", &callback_page(msg)).await;
            return Err("OAuth state mismatch".into());
        }
        match code {
            Some(code) => {
                respond(
                    &mut stream,
                    "200 OK",
                    &callback_page("Connected to Spotify. You can close this tab."),
                )
                .await;
                return Ok(code);
            }
            None => {
                respond(
                    &mut stream,
                    "400 Bad Request",
                    &callback_page("Login failed: no code."),
                )
                .await;
                return Err("callback did not include an authorization code".into());
            }
        }
    }
}

/// Exchanges an authorization code for tokens at the Spotify token endpoint.
async fn exchange_code(client_id: &str, code: &str, verifier: &str) -> Result<Tokens, String> {
    let client = reqwest::Client::new();
    let resp = client
        .post(TOKEN_URL)
        .form(&[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", REDIRECT_URI),
            ("client_id", client_id),
            ("code_verifier", verifier),
        ])
        .send()
        .await
        .map_err(|e| format!("token request failed: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("token exchange failed ({status}): {body}"));
    }
    let parsed: TokenResponse = resp
        .json()
        .await
        .map_err(|e| format!("token response unreadable: {e}"))?;
    Ok(Tokens {
        access_token: parsed.access_token,
        refresh_token: parsed.refresh_token,
        expires_at_unix: now_unix() + parsed.expires_in,
        scope: parsed.scope,
    })
}

/// Refreshes the access token. Ok(None) means the refresh token was rejected (400/401).
async fn refresh_access_token(
    client_id: &str,
    refresh_token: &str,
) -> Result<Option<Tokens>, String> {
    let client = reqwest::Client::new();
    let resp = client
        .post(TOKEN_URL)
        .form(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
            ("client_id", client_id),
        ])
        .send()
        .await
        .map_err(|e| format!("refresh request failed: {e}"))?;
    let status = resp.status();
    if status == reqwest::StatusCode::BAD_REQUEST || status == reqwest::StatusCode::UNAUTHORIZED {
        return Ok(None);
    }
    if !status.is_success() {
        return Err(format!("token refresh failed ({status})"));
    }
    let parsed: TokenResponse = resp
        .json()
        .await
        .map_err(|e| format!("refresh response unreadable: {e}"))?;
    Ok(Some(Tokens {
        access_token: parsed.access_token,
        refresh_token: parsed.refresh_token,
        expires_at_unix: now_unix() + parsed.expires_in,
        scope: parsed.scope,
    }))
}

/// Binds the callback port, opens the browser, waits for the redirect, and stores tokens.
async fn run_login(app: &AppHandle, client_id: &str) -> Result<(), String> {
    let verifier = random_string(64);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()).as_slice());
    let state = random_string(32);

    let listener = TcpListener::bind(("127.0.0.1", CALLBACK_PORT))
        .await
        .map_err(|e| format!("port {CALLBACK_PORT} is unavailable for Spotify login (is another instance or app using it?): {e}"))?;

    let url = build_authorize_url(client_id, &challenge, &state);
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("could not open browser: {e}"))?;

    let code = wait_for_callback(&listener, &state).await?;
    drop(listener);

    let tokens = exchange_code(client_id, &code, &verifier).await?;
    save_tokens(app, &tokens)
}

/// Full PKCE login. Rejects if another login is running or if it takes longer than 5 minutes.
#[tauri::command]
pub async fn spotify_login(app: AppHandle, client_id: String) -> Result<(), String> {
    let state = app.state::<AuthState>();
    if state
        .login_in_progress
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("Login already in progress".into());
    }
    let _guard = LoginGuard(&state.login_in_progress);

    let outcome = match tokio::time::timeout(LOGIN_TIMEOUT, run_login(&app, &client_id)).await {
        Ok(result) => result,
        Err(_) => Err("Login timed out after 5 minutes".to_string()),
    };
    match &outcome {
        Ok(()) => emit_auth(&app, true),
        Err(e) => eprintln!("spotify login: {e}"),
    }
    outcome
}

/// Returns a valid access token, refreshing when fewer than 60 s remain. None when logged out or rejected.
#[tauri::command]
pub async fn spotify_token(app: AppHandle, client_id: String) -> Result<Option<String>, String> {
    let state = app.state::<AuthState>();
    let _lock = state.refresh_lock.lock().await;

    let Some(tokens) = load_tokens(&app)? else {
        return Ok(None);
    };
    if tokens.expires_at_unix > now_unix() + REFRESH_MARGIN_SECS {
        return Ok(Some(tokens.access_token));
    }

    let Some(refresh_token) = tokens.refresh_token.clone() else {
        delete_tokens(&app)?;
        emit_auth(&app, false);
        return Ok(None);
    };

    match refresh_access_token(&client_id, &refresh_token).await? {
        Some(mut fresh) => {
            if fresh.refresh_token.is_none() {
                fresh.refresh_token = Some(refresh_token);
            }
            if fresh.scope.is_none() {
                fresh.scope = tokens.scope.clone();
            }
            save_tokens(&app, &fresh)?;
            Ok(Some(fresh.access_token))
        }
        None => {
            delete_tokens(&app)?;
            emit_auth(&app, false);
            Ok(None)
        }
    }
}

/// Deletes stored tokens and notifies all windows.
#[tauri::command]
pub async fn spotify_logout(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AuthState>();
    let _lock = state.refresh_lock.lock().await;
    delete_tokens(&app)?;
    emit_auth(&app, false);
    Ok(())
}

/// Whether the stored login may control playback (granted the user-modify-playback-state scope).
#[tauri::command]
pub fn spotify_can_control(app: AppHandle) -> Result<bool, String> {
    Ok(load_tokens(&app)?
        .and_then(|t| t.scope)
        .is_some_and(|scope| scope.split_whitespace().any(|s| s == CONTROL_SCOPE)))
}

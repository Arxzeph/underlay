# Underlay

Synced Spotify lyrics on the Windows desktop. Underlay puts the lyrics of whatever you are playing straight onto
your wallpaper: no window, no panel, just lines of text that sit behind your apps and stay visible when you press
Win+D.

## What it does

- Shows time-synced lyrics for the current Spotify track, with word-by-word highlighting.
- Four layouts: **single** line, **focus** (current line large, neighbours small), **scroll**, and **kinetic**
  (big centered words tinted by the album art).
- Songs without synced lyrics still advance through the song on estimated timings.
- Picks a mood for every song (romantic, freaky, melancholy, calm, dreamy, energetic, aggressive, gothic,
  haunted, heartbreak, triumphant) from the lyrics and album cover, and can switch to a matching font for each.
- Optional translation and romanization under each line.
- Text hugs the nearest screen edge, hides over fullscreen apps, and can hide when nothing is playing.
- Optional previous / play / next buttons when you hover the lyrics.
- Presets you can export and import as files.
- Portable mode: everything lives next to the exe.

Lyrics come from [LRCLIB](https://lrclib.net), a free community lyrics database.

## Requirements

- Windows 10 or 11 (WebView2 is preinstalled on both).
- A Spotify account. Playback controls (previous / play / next) need Spotify Premium; lyrics work on any plan.
- To build it yourself: [Node.js](https://nodejs.org) 20 or newer and [Rust](https://rustup.rs) (stable).

## Setup

### 1. Create a Spotify app

Underlay talks to Spotify with your own app credentials, so you need a (free) Spotify developer app.

1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and log in.
2. Click **Create app**. Any name and description will do.
3. Add this **Redirect URI** exactly: `http://127.0.0.1:3000/callback`
4. Under **Which API/SDKs are you planning to use?** tick **Web API**, then save.
5. Open the app's **Settings** and copy the **Client ID**.
6. New apps start in development mode, which only lets listed users log in. Under **User Management**, add the
   email address of the Spotify account you will use.

No client secret is needed: Underlay logs in with PKCE, so the secret never leaves Spotify.

### 2. Add your Client ID

Copy `.env.example` to `.env` and paste your Client ID:

```
VITE_SPOTIFY_CLIENT_ID=your_spotify_client_id
```

`.env` is git-ignored. Keep it that way.

### 3. Build and run

```sh
npm install
npm run app:dev        # run from source with hot reload
npm run app:build      # release build + Windows installer
npm run app:portable   # release build packed as a portable zip
```

The release exe is written to `src-tauri/target/release/underlay.exe`, the installer to
`src-tauri/target/release/bundle/nsis/`, and the portable zip to `dist-portable/`.

## Using it

1. Start Underlay. It goes to the system tray.
2. Open **Settings** from the tray icon and click **Connect** next to Spotify in the Account section. A browser tab opens
   to approve access; after that you can close it.
3. Play something on Spotify. The lyrics appear on your desktop.

**Moving the widget:** right-click the lyrics and choose **Unlock position**, drag it where you want it, then
**Lock position** again.

**Click-through:** when on, the mouse passes through the lyrics to the desktop underneath. Right-clicking the
text still opens the menu, so you can always turn it off again.

**Tray menu:** Settings, Lock / Unlock position, Click-through, Start with Windows, playback controls, Quit.

### Settings

Every change previews live in the settings window, using whatever is playing.

| Section | What you can change |
| --- | --- |
| Account | Connect or disconnect Spotify |
| Presets | Built-in looks, export and import your own, undo the last preset or reset |
| Layout | Display mode, visible lines, alignment, follow screen side |
| Content | Translation, romanization, track label, album art, playback controls |
| Motion | Line animation and easing |
| Behavior | Start with Windows, hide when nothing plays, hide over fullscreen apps, lyric offset (positive shows lyrics earlier), lock position |
| Text | Font, weight, size, spacing, italic, and one font per mood |
| Color | Active / inactive colors, album accent, shadow, glow, outline, opacity |

### Mood fonts

Turn on **Match font to song mood** under Text and each song is drawn in the font of its mood:

| Mood | Font |
| --- | --- |
| Gothic | Texturina |
| Haunted | IM Fell English |
| Heartbreak | Grenze |
| Triumphant | Playfair Display |
| Romantic | Lobster Two |
| Freaky | Bodoni Moda |
| Melancholy | Fraunces |
| Calm | Cormorant |
| Dreamy | Josefin Sans |
| Energetic | Sansita |
| Aggressive | Exo 2 |

Every mood can be changed to any installed or bundled font. All bundled fonts have real italic faces, so the
italic setting looks right with any of them.

## Where your data lives

| What | Installed | Portable |
| --- | --- | --- |
| Settings, Spotify login | `%APPDATA%\dev.underlay.app` | `<exe folder>\data` |
| Lyrics cache | `%LOCALAPPDATA%\dev.underlay.app` | `<exe folder>\data\cache` |

A file named `portable` next to the exe switches on portable mode. To log out, use **Disconnect** in Settings or
delete the folder above.

Underlay only contacts Spotify, LRCLIB, Spotify's image CDN and, if you turn translation on, Google Translate.

## Development

```sh
npm run typecheck
npm run lint
npx tsx src/core/__tests__/run-tests.ts
npx tsx src/core/__tests__/mood-tests.ts
cd src-tauri && cargo clippy -- -D warnings
```

Built with [Tauri 2](https://tauri.app), Vite and plain TypeScript (no UI framework). The widget is a single
`requestAnimationFrame` loop; the native side (`src-tauri/src`) handles the desktop layer, tray, login and file
I/O.

```
src/core/        Spotify, LRCLIB, LRC parser, cache, sync engine, mood inference
src/ui/          widget renderer, settings window, styles, bundled fonts
src-tauri/src/   windows, tray, Spotify login, settings and cache I/O, desktop layer
scripts/         portable packaging, icon renderer
```

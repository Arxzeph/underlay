// Builds the release exe and packages a portable zip: Lyric/Lyric.exe + `portable` marker.
// With the marker present, settings, tokens, cache and WebView data live in Lyric/data/.
import { execSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const { version } = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8"));
const skipBuild = process.argv.includes("--no-build");

if (!skipBuild) execSync("npx tauri build --no-bundle", { cwd: root, stdio: "inherit" });

// Stage inside target/, never in dist-portable/Lyric: people run the portable app from an unzipped
// copy there, and its data/ folder holds their settings and Spotify login.
const stage = join(root, "src-tauri", "target", "portable");
const dir = join(stage, "Lyric");
const out = join(root, "dist-portable");
rmSync(stage, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
mkdirSync(out, { recursive: true });

copyFileSync(join(root, "src-tauri", "target", "release", "lyric.exe"), join(dir, "Lyric.exe"));
writeFileSync(
  join(dir, "portable"),
  "This file makes Lyric portable: all data is stored in the data folder next to Lyric.exe.\r\n" +
    "Delete it to use the per-user AppData folders instead.\r\n",
);
writeFileSync(
  join(dir, "README.txt"),
  [
    `Lyric ${version} (portable)`,
    "",
    "Run Lyric.exe. The widget appears on the desktop and an icon appears in the system tray",
    "(click the ^ arrow next to the clock if it is hidden). Click the tray icon for Settings.",
    "",
    "Settings, Spotify login and the lyrics cache are kept in the data folder here,",
    "so the whole folder can be moved or copied to another PC.",
    "",
    "Requires the Microsoft Edge WebView2 Runtime (built into Windows 11).",
    "",
  ].join("\r\n"),
);

const zipName = `Lyric_${version}_x64-portable.zip`;
const zip = join(out, zipName);
// Windows' bsdtar writes zip archives; Git Bash's GNU tar (often first on PATH) cannot.
const tar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
rmSync(zip, { force: true });
execSync(`"${tar}" -a -c -f "${zip}" Lyric`, { cwd: stage, stdio: "inherit" });
console.log(`\nPortable build: ${zip}`);

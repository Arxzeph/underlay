// Renders the icon SVGs to PNG with headless Microsoft Edge over the Chrome DevTools Protocol (no npm deps).
//
//   node scripts/icon/render.mjs              app.svg -> src-tauri/icons/source.png (1024), tray.svg -> tray.png (32)
//   node scripts/icon/render.mjs --preview    also writes scripts/icon/preview.png (small-size contact sheet)
//   node scripts/icon/render.mjs --one <in.svg> <size> <out.png>    ad hoc render
//
// After changing app.svg (and app-24.svg to match): render, run `npx tauri icon src-tauri/icons/source.png`,
// then render again. The second run replaces icon.ico's 16/32/48 px entries with direct vector renders and the
// 24 px entry (the taskbar size at 100 % scale) with the hand-hinted app-24.svg, since the CLI's resample of
// the 1024 px bitmap blurs them; it also re-asserts tray.png. Add `--preview` to check the small sizes.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = new URL(".", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const root = join(here, "..", "..");
const icons = join(root, "src-tauri", "icons");
const EDGE = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Starts headless Edge and returns a tiny CDP client bound to its first page. */
async function openBrowser() {
  if (!EDGE) throw new Error("Microsoft Edge not found");
  const port = 9400 + Math.floor(Math.random() * 400);
  const profile = mkdtempSync(join(tmpdir(), "icon-cdp-"));
  const proc = spawn(
    EDGE,
    ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--hide-scrollbars", "about:blank"],
    { stdio: "ignore" },
  );
  let ws;
  for (let i = 0; i < 75 && !ws; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
    } catch {
      /* not up yet */
    }
    if (!ws) await sleep(200);
  }
  if (!ws) throw new Error("could not reach Edge DevTools");
  await new Promise((r) => ws.addEventListener("open", r));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(`${m.error.message} ${m.error.data ?? ""}`));
      else resolve(m.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  await send("Page.enable");
  await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
  const { frameTree } = await send("Page.getFrameTree");
  const frameId = frameTree.frame.id;

  /** Renders an HTML document at exactly w x h CSS px (DPR 1; h "auto" = content height) and returns PNG bytes. */
  async function shoot(html, w, h) {
    const auto = h === "auto";
    if (auto) h = 100;
    await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
    await send("Page.setDocumentContent", { frameId, html });
    await send("Runtime.evaluate", {
      awaitPromise: true,
      expression: `Promise.all([...document.images].map((i) => i.decode().catch(() => {})))
        .then(() => (window.__ready ? window.__ready() : 0))
        .then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))`,
    });
    if (auto) {
      const { result } = await send("Runtime.evaluate", { expression: "document.body.scrollHeight" });
      h = Math.ceil(result.value);
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
      await send("Runtime.evaluate", {
        awaitPromise: true,
        expression: "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))",
      });
    }
    const { data } = await send("Page.captureScreenshot", {
      format: "png",
      clip: { x: 0, y: 0, width: w, height: h, scale: 1 },
      captureBeyondViewport: false,
    });
    return Buffer.from(data, "base64");
  }

  /** Rasterizes an SVG string to a transparent size x size PNG. */
  const svg = (svgText, size) =>
    shoot(
      `<!doctype html><html><head><style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style></head><body>${svgText}</body></html>`,
      size,
      size,
    );

  async function close() {
    ws.close();
    proc.kill();
    await sleep(300);
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* Edge may still hold the profile briefly */
    }
  }
  return { shoot, svg, close };
}

/** Extracts the PNG-encoded images from an .ico file (Tauri writes PNG entries). */
function icoImages(path) {
  if (!existsSync(path)) return [];
  const buf = readFileSync(path);
  const count = buf.readUInt16LE(4);
  const out = [];
  for (let i = 0; i < count; i++) {
    const e = 6 + i * 16;
    const size = buf.readUInt32LE(e + 8);
    const offset = buf.readUInt32LE(e + 12);
    const data = buf.subarray(offset, offset + size);
    if (data.readUInt32BE(0) !== 0x89504e47) continue; // skip BMP entries
    out.push({ px: data.readUInt32BE(16), data });
  }
  return out.sort((a, b) => a.px - b.px);
}

/** writeFileSync with a few retries: Windows occasionally holds a just-read file open for a moment. */
async function write(path, data) {
  for (let i = 0; ; i++) {
    try {
      return writeFileSync(path, data);
    } catch (e) {
      if (i >= 5) throw e;
      await sleep(250);
    }
  }
}

/** Replaces the PNG entry of the given pixel size inside an .ico file, rebuilding the directory offsets. */
function icoReplace(buf, px, png) {
  const count = buf.readUInt16LE(4);
  const entries = [];
  for (let i = 0; i < count; i++) {
    const e = 6 + i * 16;
    const size = buf.readUInt32LE(e + 8);
    const offset = buf.readUInt32LE(e + 12);
    const w = buf[e] || 256;
    entries.push({ head: Buffer.from(buf.subarray(e, e + 16)), data: w === px ? png : buf.subarray(offset, offset + size) });
  }
  let offset = 6 + count * 16;
  for (const en of entries) {
    en.head.writeUInt32LE(en.data.length, 8);
    en.head.writeUInt32LE(offset, 12);
    offset += en.data.length;
  }
  return Buffer.concat([buf.subarray(0, 6), ...entries.map((e) => e.head), ...entries.map((e) => e.data)]);
}

const uri = (png) => `data:image/png;base64,${png.toString("base64")}`;

/** Builds the contact sheet: app icon and tray icon at taskbar sizes on dark and light grounds. */
async function preview(b) {
  const appSvg = readFileSync(join(here, "app.svg"), "utf8");
  const traySvg = readFileSync(join(here, "tray.svg"), "utf8");
  const appSizes = [16, 24, 32, 48];
  const app = {};
  for (const s of appSizes) app[s] = uri(await b.svg(appSvg, s));
  const big = uri(await b.svg(appSvg, 128));
  const tray32 = uri(await b.svg(traySvg, 32));
  const ico = icoImages(join(icons, "icon.ico")).filter((i) => i.px <= 48);

  const grounds = [
    { name: "dark", bg: "#1f1f1f", fg: "#cfcfcf" },
    { name: "light", bg: "#f3f3f3", fg: "#333" },
  ];
  const zoom = (px) => ({ 16: 6, 20: 5, 24: 4, 32: 3 })[px] ?? 2;
  const cell = (src, px, zoom, extra = "") =>
    `<figure><div class="pair"><img src="${src}" width="${px}" height="${px}" ${extra}>` +
    `<img class="z" src="${src}" width="${px}" height="${px}" style="width:${px * zoom}px;height:${px * zoom}px" ${extra}></div>` +
    `<figcaption>${px}px</figcaption></figure>`;
  // Tray: Windows receives the 32 px bitmap and scales it to 16/20 px itself; mimic with a canvas resample.
  const trayCell = (px) =>
    px === 32
      ? cell(tray32, 32, zoom(32))
      : `<figure><div class="pair"><canvas data-px="${px}" width="${px}" height="${px}"></canvas>` +
        `<canvas class="z" data-px="${px}" width="${px}" height="${px}" style="width:${px * zoom(px)}px;height:${px * zoom(px)}px"></canvas></div>` +
        `<figcaption>${px}px (scaled from 32)</figcaption></figure>`;

  const section = (g) => `
    <section style="background:${g.bg};color:${g.fg}">
      <h2>App icon, app.svg rendered directly · ${g.name} (#${g.bg.slice(1)})</h2>
      <div class="row"><figure><img src="${big}" width="128" height="128"><figcaption>128px</figcaption></figure>
        ${appSizes.map((s) => cell(app[s], s, zoom(s))).join("")}</div>
      ${ico.length ? `<h2>icon.ico as shipped (24 px from app-24.svg)</h2><div class="row">${ico.map((i) => cell(uri(i.data), i.px, zoom(i.px))).join("")}</div>` : ""}
      <h2>Tray icon</h2>
      <div class="row">${[16, 20, 32].map(trayCell).join("")}</div>
    </section>`;

  const html = `<!doctype html><html><head><style>
    html,body{margin:0;background:#888;font:13px/1.3 "Segoe UI",system-ui,sans-serif}
    body{display:flex}
    section{width:760px;padding:20px 24px;box-sizing:border-box}
    h2{font-size:13px;font-weight:600;margin:14px 0 10px;opacity:.85}
    h2:first-child{margin-top:0}
    .row{display:flex;align-items:flex-end;gap:22px;flex-wrap:wrap}
    figure{margin:0;display:flex;flex-direction:column;align-items:flex-start;gap:6px}
    .pair{display:flex;align-items:flex-end;gap:10px}
    img,canvas{display:block}
    .z{image-rendering:pixelated}
    figcaption{font-size:11px;opacity:.7}
  </style></head><body>${grounds.map(section).join("")}
  <script>
    window.__ready = async () => {
      const src = new Image(); src.src = ${JSON.stringify(tray32)}; await src.decode();
      for (const c of document.querySelectorAll("canvas[data-px]")) {
        const px = +c.dataset.px, x = c.getContext("2d");
        x.imageSmoothingEnabled = true; x.imageSmoothingQuality = "high";
        x.drawImage(src, 0, 0, px, px);
      }
    };
  </script></body></html>`;
  return b.shoot(html, 1520, "auto");
}

const args = process.argv.slice(2);
const b = await openBrowser();
try {
  if (args[0] === "--one") {
    const [, input, size, out] = args;
    await write(out, await b.svg(readFileSync(input, "utf8"), +size));
    console.log("wrote", out);
  } else {
    await write(join(icons, "source.png"), await b.svg(readFileSync(join(here, "app.svg"), "utf8"), 1024));
    await write(join(icons, "tray.png"), await b.svg(readFileSync(join(here, "tray.svg"), "utf8"), 32));
    console.log("wrote src-tauri/icons/source.png (1024) and src-tauri/icons/tray.png (32)");
    const icoPath = join(icons, "icon.ico");
    if (existsSync(icoPath)) {
      // Small entries come straight from the vectors: the grid-aligned SVG rasterizes crisper than the CLI's
      // resample of the 1024 px bitmap, and 24 px gets its own hinted master.
      const have = new Set(icoImages(icoPath).map((i) => i.px));
      let ico = readFileSync(icoPath);
      const appSvg = readFileSync(join(here, "app.svg"), "utf8");
      const app24 = readFileSync(join(here, "app-24.svg"), "utf8");
      for (const px of [16, 24, 32, 48].filter((p) => have.has(p))) {
        ico = icoReplace(ico, px, await b.svg(px === 24 ? app24 : appSvg, px));
      }
      await write(icoPath, ico);
      console.log("replaced the 16/24/32/48 px entries of src-tauri/icons/icon.ico with direct SVG renders");
    }
    if (args.includes("--preview")) {
      await write(join(here, "preview.png"), await preview(b));
      console.log("wrote scripts/icon/preview.png");
    }
  }
} finally {
  await b.close();
}

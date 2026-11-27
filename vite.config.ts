import { defineConfig } from "vite";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    watch: { ignored: ["**/src-tauri/**", "**/dist-portable/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: {
    target: "es2022",
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    rollupOptions: {
      input: {
        widget: new URL("./index.html", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
        settings: new URL("./settings.html", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
      },
    },
  },
});

import { applyPreset, DEFAULT_SETTINGS, toPreset } from "../../../settings";
import { call, inTauri } from "../../../ipc";
import type { CoreSnapshot } from "../../../types";
import { button, row } from "../controls";
import type { Ctx } from "../context";
import { section } from "../context";
import { h } from "../dom";
import { BUILT_IN_PRESETS } from "../presets-data";

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function statusLabel(snap: CoreSnapshot): string {
  switch (snap.auth.status) {
    case "logged-in":
      return "Connected";
    case "logging-in":
      return "Connecting…";
    case "logged-out":
      return "Not connected";
    case "error":
      return "Not connected";
    default:
      return "Checking…";
  }
}

/** Account section: live auth status from the mirror core, connect / disconnect. */
export function accountSection(ctx: Ctx): HTMLElement {
  const statusEl = h("span", "status-value", "");
  const errorEl = h("div", "status-error", "");
  const actions = h("div", "account-buttons");
  const core = ctx.mirror;
  // Logins from before playback controls existed lack the permission; offer a one-click reconnect.
  const controlRow = row(
    "Playback controls",
    button("Reconnect", "secondary", () => void run(() => core.login())),
    "Your Spotify login predates playback controls. Reconnect once to allow them",
  );
  controlRow.style.display = "none";
  let checkSeq = 0;
  const checkControl = (loggedIn: boolean) => {
    const seq = ++checkSeq;
    if (!loggedIn || !inTauri) {
      controlRow.style.display = "none";
      return;
    }
    call("spotify_can_control", {}).then(
      (ok) => {
        if (seq === checkSeq) controlRow.style.display = ok ? "none" : "";
      },
      () => {
        if (seq === checkSeq) controlRow.style.display = "none";
      },
    );
  };

  const paint = () => {
    const snap = core.getSnapshot();
    statusEl.textContent = statusLabel(snap);
    errorEl.textContent = snap.auth.status === "error" ? snap.auth.error ?? "Login failed" : "";
    actions.replaceChildren();
    const busy = snap.auth.status === "logging-in";
    checkControl(snap.auth.status === "logged-in");
    if (snap.auth.status === "logged-in") {
      actions.append(button("Disconnect", "secondary", () => void run(() => core.logout())));
    } else {
      const connect = button("Connect", "primary", () => void run(() => core.login()));
      connect.disabled = busy;
      actions.append(connect);
    }
  };

  const run = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      errorEl.textContent = errText(e);
    }
    paint();
  };

  const unsub = core.on("auth", () => {
    if (!statusEl.isConnected) {
      unsub();
      return;
    }
    paint();
  });
  paint();

  return section("account", "Account", row("Spotify", h("div", "account-actions", statusEl, actions)), errorEl, controlRow);
}

/** Settings (without window flags) from before the first preset was applied; survives restarts. */
const BEFORE_PRESET_KEY = "underlay.beforePreset";

function readBeforePreset(): string | null {
  try {
    return localStorage.getItem(BEFORE_PRESET_KEY);
  } catch {
    return null;
  }
}

function writeBeforePreset(json: string | null): void {
  try {
    if (json === null) localStorage.removeItem(BEFORE_PRESET_KEY);
    else localStorage.setItem(BEFORE_PRESET_KEY, json);
  } catch {
    // Storage unavailable: presets still apply, there is just no way back.
  }
}

/** Presets section: restore the look from before presets, export / import, built-in looks, reset to defaults. */
export function presetsSection(ctx: Ctx): HTMLElement {
  const note = h("div", "status-note", "");
  const setNote = (text: string) => {
    note.textContent = text;
  };

  /** Applies a preset file, first remembering the user's own look (only once, so trying several presets still leads back to it). */
  const usePreset = (json: string, done: string, keepContent = false) => {
    if (readBeforePreset() === null) writeBeforePreset(JSON.stringify(toPreset(ctx.get(), "Before presets")));
    const next = applyPreset(ctx.get(), json);
    // Built-in presets change the look only: what is shown (album art, progress bar, controls,
    // translation) stays as the user set it.
    if (keepContent) next.content = structuredClone(ctx.get().content);
    ctx.commit((x) => Object.assign(x, next));
    ctx.rebuild();
    setNote(done);
  };

  const before = readBeforePreset();
  const restoreRow = before
    ? row(
        "Your previous look",
        h(
          "div",
          "account-actions",
          button("Restore", "primary", () => {
            writeBeforePreset(null);
            const next = applyPreset(ctx.get(), before);
            ctx.commit((x) => Object.assign(x, next));
            ctx.rebuild();
          }),
          button("Keep current", "secondary", () => {
            writeBeforePreset(null);
            ctx.rebuild();
          }),
        ),
        "Your settings from before you applied a preset or reset",
      )
    : null;

  const exportBtn = button("Export", "secondary", () => {
    const preset = toPreset(ctx.get(), "Underlay preset");
    void call("preset_export", { json: JSON.stringify(preset, null, 2), suggestedName: "underlay-preset.json" }).then(
      (path) => setNote(path ? "Preset exported" : ""),
      (e: unknown) => setNote(errText(e)),
    );
  });

  const importBtn = button("Import", "secondary", () => {
    void call("preset_import", {}).then(
      (json) => {
        if (json === null) return;
        try {
          usePreset(json, "Preset imported");
        } catch (e) {
          setNote(errText(e));
        }
      },
      (e: unknown) => setNote(errText(e)),
    );
  });

  const builtins = h(
    "div",
    "preset-list",
    ...BUILT_IN_PRESETS.map((p) => {
      const info = h("div", "preset-info", h("span", "row-label", p.name), h("span", "row-hint", p.description));
      const apply = button("Apply", "secondary", () => usePreset(JSON.stringify(p.file), `Applied ${p.name}`, true));
      return h("div", "preset-row", info, h("div", "row-control", apply));
    }),
  );

  const resetZone = h("div", "reset-zone");
  const showReset = () => {
    resetZone.replaceChildren();
    const first = button("Reset to defaults", "secondary", () => showConfirm());
    resetZone.append(first);
  };
  const showConfirm = () => {
    resetZone.replaceChildren();
    const yes = button("Confirm reset", "primary", () => {
      if (readBeforePreset() === null) writeBeforePreset(JSON.stringify(toPreset(ctx.get(), "Before reset")));
      ctx.commit((x) => {
        const keep = x.window;
        Object.assign(x, structuredClone(DEFAULT_SETTINGS), { window: keep });
      });
      ctx.rebuild();
      setNote("Reset to defaults");
    });
    const no = button("Cancel", "secondary", () => showReset());
    resetZone.append(yes, no);
  };
  showReset();

  const io = h("div", "account-actions", exportBtn, importBtn);

  return section(
    "presets",
    "Presets",
    restoreRow,
    row("Files", io, "Export or import a .json preset. Window position and click-through are not included"),
    h("h3", "subhead", "Built in"),
    builtins,
    h("h3", "subhead", "Defaults"),
    row("Reset", resetZone),
    note,
  );
}

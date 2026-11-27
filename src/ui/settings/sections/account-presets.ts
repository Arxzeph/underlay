import { applyPreset, DEFAULT_SETTINGS, toPreset } from "../../../settings";
import { call } from "../../../ipc";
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
  const actions = h("div", "account-actions");
  const core = ctx.mirror;

  const paint = () => {
    const snap = core.getSnapshot();
    statusEl.textContent = statusLabel(snap);
    errorEl.textContent = snap.auth.status === "error" ? snap.auth.error ?? "Login failed" : "";
    actions.replaceChildren();
    const busy = snap.auth.status === "logging-in";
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

  const statusRow = row("Spotify", h("div", "status", statusEl), undefined);
  return section("account", "Account", statusRow, row("Connection", actions), errorEl);
}

/** Presets section: export / import, built-in looks, reset to defaults with inline confirm. */
export function presetsSection(ctx: Ctx): HTMLElement {
  const note = h("div", "status-note", "");
  const setNote = (text: string) => {
    note.textContent = text;
  };

  const exportBtn = button("Export", "secondary", () => {
    const preset = toPreset(ctx.get(), "Lyric preset");
    void call("preset_export", { json: JSON.stringify(preset, null, 2), suggestedName: "lyric-preset.json" }).then(
      (path) => setNote(path ? "Preset exported" : ""),
      (e: unknown) => setNote(errText(e)),
    );
  });

  const importBtn = button("Import", "secondary", () => {
    void call("preset_import", {}).then(
      (json) => {
        if (json === null) return;
        const next = applyPreset(ctx.get(), json);
        ctx.commit((x) => Object.assign(x, next));
        ctx.rebuild();
        setNote("Preset imported");
      },
      (e: unknown) => setNote(errText(e)),
    );
  });

  const builtins = h(
    "div",
    "preset-list",
    ...BUILT_IN_PRESETS.map((p) => {
      const info = h("div", "preset-info", h("span", "row-label", p.name), h("span", "row-hint", p.description));
      const apply = button("Apply", "secondary", () => {
        const next = applyPreset(ctx.get(), JSON.stringify(p.file));
        ctx.commit((x) => Object.assign(x, next));
        ctx.rebuild();
        setNote(`Applied ${p.name}`);
      });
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
    row("Files", io, "Export or import a .json preset. Window position and click-through are not included"),
    h("h3", "subhead", "Built in"),
    builtins,
    h("h3", "subhead", "Defaults"),
    row("Reset", resetZone),
    note,
  );
}

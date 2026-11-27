import { clamp, h } from "./dom";

/** Label left, control right, hairline divider. Optional hint under the label. */
export function row(label: string, control: HTMLElement, hint?: string): HTMLDivElement {
  const text = h("div", "row-text", h("span", "row-label", label), hint ? h("span", "row-hint", hint) : null);
  return h("div", "row", text, h("div", "row-control", control));
}

export interface SliderOpts {
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  /** Decimal places shown in the readout. */
  decimals?: number;
  onInput: (v: number) => void;
}

export interface SliderHandle {
  el: HTMLElement;
  set(v: number): void;
}

/** Fully restyled range input with an editable numeric readout. Thumb is 12px; the rail is inset 6px. */
export function slider(o: SliderOpts): SliderHandle {
  const dec = o.decimals ?? (o.step < 1 ? 2 : 0);
  const rail = h("div", "slider-rail");
  const fill = h("div", "slider-fill");
  const thumb = h("div", "slider-thumb");
  const range = document.createElement("input");
  range.type = "range";
  range.className = "slider-input";
  range.min = String(o.min);
  range.max = String(o.max);
  range.step = String(o.step);
  range.setAttribute("aria-label", "slider");
  const wrap = h("div", "slider", rail, fill, thumb, range);

  const field = document.createElement("input");
  field.type = "text";
  field.inputMode = "decimal";
  field.className = "num-input";
  field.spellcheck = false;
  field.setAttribute("aria-label", "value");
  const readout = h("div", "num", field, h("span", "num-unit", o.unit));
  const el = h("div", "slider-row", wrap, readout);

  let value = o.value;
  const fmt = (v: number) => String(Number(v.toFixed(dec)));

  function paint(v: number): void {
    const span = o.max - o.min;
    const p = (v - o.min) / span;
    // Ranges that cross zero fill outward from zero, so a centered value reads as "none".
    const z = o.min < 0 && o.max > 0 ? -o.min / span : 0;
    const at = (q: number) => `calc((100% - 12px) * ${q.toFixed(4)} + 6px)`;
    fill.style.left = at(Math.min(p, z));
    fill.style.width = `calc((100% - 12px) * ${Math.abs(p - z).toFixed(4)})`;
    thumb.style.left = `calc((100% - 12px) * ${p.toFixed(4)})`;
  }

  function set(v: number): void {
    value = clamp(v, o.min, o.max);
    range.value = String(value);
    paint(value);
    if (document.activeElement !== field) field.value = fmt(value);
  }

  range.addEventListener("input", () => {
    set(Number(range.value));
    o.onInput(value);
  });

  field.addEventListener("keydown", (e) => {
    if (e.key === "Enter") field.blur();
    if (e.key === "Escape") {
      field.value = fmt(value);
      field.blur();
    }
  });
  field.addEventListener("blur", () => {
    const parsed = Number.parseFloat(field.value.replace(",", "."));
    if (Number.isNaN(parsed)) {
      field.value = fmt(value);
      return;
    }
    const snapped = Math.round(parsed / o.step) * o.step;
    set(snapped);
    o.onInput(value);
  });

  set(o.value);
  return { el, set };
}

/** On/off switch, 28 x 16. */
export function toggle(on: boolean, label: string, onChange: (v: boolean) => void): HTMLButtonElement {
  const btn = h("button", "toggle", h("span", "toggle-knob", null));
  btn.type = "button";
  btn.setAttribute("role", "switch");
  btn.setAttribute("aria-label", label);
  const paint = (v: boolean) => {
    btn.setAttribute("aria-checked", String(v));
  };
  paint(on);
  btn.addEventListener("click", () => {
    const next = btn.getAttribute("aria-checked") !== "true";
    paint(next);
    onChange(next);
  });
  return btn;
}

export interface SegOption<T extends string> {
  value: T;
  label: string;
}

/** Segmented control. Buttons are real buttons with aria-pressed. */
export function segmented<T extends string>(
  value: T,
  options: SegOption<T>[],
  onChange: (v: T) => void,
  label: string,
): HTMLDivElement {
  const group = h("div", "seg");
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  const buttons = options.map((o) => {
    const b = h("button", "seg-item", o.label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(o.value === value));
    b.addEventListener("click", () => {
      for (const other of buttons) other.setAttribute("aria-pressed", "false");
      b.setAttribute("aria-pressed", "true");
      onChange(o.value);
    });
    return b;
  });
  group.append(...buttons);
  return group;
}

const HEX = /^#?([0-9a-f]{6})$/i;

/** Swatch (native color picker opens from it) + hex text input. */
export function colorField(value: string, onChange: (hex: string) => void): HTMLDivElement {
  const swatch = h("span", "swatch");
  const picker = document.createElement("input");
  picker.type = "color";
  picker.className = "swatch-picker";
  picker.setAttribute("aria-label", "pick color");
  const hex = document.createElement("input");
  hex.type = "text";
  hex.className = "hex-input";
  hex.maxLength = 7;
  hex.spellcheck = false;
  hex.setAttribute("aria-label", "hex color");
  const paint = (c: string) => {
    const norm = "#" + c.replace("#", "").toLowerCase();
    swatch.style.background = norm;
    picker.value = norm;
    if (document.activeElement !== hex) hex.value = norm;
  };
  paint(value);
  const wrap = h("div", "swatch-wrap", swatch, picker);
  picker.addEventListener("input", () => {
    paint(picker.value);
    onChange(picker.value);
  });
  hex.addEventListener("change", () => {
    const m = HEX.exec(hex.value.trim());
    if (!m) {
      paint(value);
      return;
    }
    value = `#${m[1]!.toLowerCase()}`;
    paint(value);
    onChange(value);
  });
  hex.addEventListener("keydown", (e) => {
    if (e.key === "Enter") hex.blur();
  });
  return h("div", "color-field", wrap, hex);
}

/** Single-line text input. Commits on change (blur / Enter). */
export function textField(value: string, onChange: (v: string) => void, width: number, label: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.className = "text-input";
  input.value = value;
  input.style.width = `${width}px`;
  input.spellcheck = false;
  input.setAttribute("aria-label", label);
  input.addEventListener("change", () => onChange(input.value));
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") input.blur();
  });
  return input;
}

/** Secondary (hairline) or primary (accent text, accent border) button. */
export function button(label: string, variant: "secondary" | "primary", onClick: () => void): HTMLButtonElement {
  const b = h("button", `btn btn-${variant}`, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

export interface DropdownOption<T extends string | number> {
  value: T;
  label: string;
}

/** Custom dropdown (listbox popover). Used for font weight. */
export function dropdown<T extends string | number>(
  value: T,
  options: DropdownOption<T>[],
  onChange: (v: T) => void,
  label: string,
): HTMLDivElement {
  const current = options.find((o) => o.value === value) ?? options[0]!;
  const btn = h("button", "dd-btn", current.label);
  btn.type = "button";
  btn.setAttribute("aria-haspopup", "listbox");
  btn.setAttribute("aria-label", label);
  const menu = h("div", "dd-menu");
  menu.setAttribute("role", "listbox");
  menu.hidden = true;
  const wrap = h("div", "dd", btn, menu);

  const close = () => {
    menu.hidden = true;
    document.removeEventListener("pointerdown", onOutside, true);
  };
  function onOutside(e: Event): void {
    if (e.target instanceof Node && !wrap.contains(e.target)) close();
  }
  const open = () => {
    menu.hidden = false;
    document.addEventListener("pointerdown", onOutside, true);
    (menu.querySelector<HTMLButtonElement>('[aria-selected="true"]') ?? menu.querySelector<HTMLButtonElement>("button"))?.focus();
  };
  btn.addEventListener("click", () => (menu.hidden ? open() : close()));
  btn.addEventListener("keydown", (e) => {
    if (e.key === "Escape") close();
  });

  for (const o of options) {
    const item = h("button", "dd-item", o.label);
    item.type = "button";
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(o.value === value));
    item.addEventListener("click", () => {
      btn.textContent = o.label;
      for (const other of menu.querySelectorAll('[role="option"]')) other.setAttribute("aria-selected", "false");
      item.setAttribute("aria-selected", "true");
      close();
      btn.focus();
      onChange(o.value);
    });
    item.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        close();
        btn.focus();
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')];
        const i = items.indexOf(item) + (e.key === "ArrowDown" ? 1 : -1);
        items[clamp(i, 0, items.length - 1)]?.focus();
      }
    });
    menu.append(item);
  }
  return wrap;
}

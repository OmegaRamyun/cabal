// Appearance: System / Light / Dark (Dec 5). The choice lives in this
// browser (cabal.v2.theme). "System" follows the device and updates live.
// src/theme-boot.js applies it before paint; this module handles changes.

export const STORAGE_KEY = "cabal.v2.theme";
export const CHOICES = Object.freeze([
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
]);

export function loadPref(storage = globalThis.localStorage) {
  try {
    const v = storage?.getItem(STORAGE_KEY);
    return CHOICES.some((c) => c.id === v) ? v : "system";
  } catch {
    return "system";
  }
}

/** The theme to show for a preference: "light" | "dark". */
export function resolve(pref, systemLight) {
  if (pref === "light" || pref === "dark") return pref;
  return systemLight ? "light" : "dark";
}

const systemLight = () => Boolean(globalThis.matchMedia?.("(prefers-color-scheme: light)").matches);

export function apply(doc = globalThis.document, pref = loadPref()) {
  const t = resolve(pref, systemLight());
  doc?.documentElement?.setAttribute("data-theme", t);
  return t;
}

export function setPref(pref, { storage = globalThis.localStorage, doc = globalThis.document } = {}) {
  try { storage?.setItem(STORAGE_KEY, pref); } catch { /* blocked */ }
  return apply(doc, pref);
}

/** Follow the device while the choice is "System". Returns stop(). */
export function watchSystem(doc = globalThis.document) {
  const mq = globalThis.matchMedia?.("(prefers-color-scheme: light)");
  if (!mq?.addEventListener) return () => {};
  const on = () => { if (loadPref() === "system") apply(doc); };
  mq.addEventListener("change", on);
  return () => mq.removeEventListener("change", on);
}

/** Settings → Appearance: a three-way segmented choice. */
export function mountSettings(rootEl, { storage = globalThis.localStorage } = {}) {
  const doc = rootEl.ownerDocument;
  const render = () => {
    rootEl.textContent = "";
    const current = loadPref(storage);
    const group = doc.createElement("div");
    group.className = "theme-choice";
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", "Appearance");
    for (const c of CHOICES) {
      const b = doc.createElement("button");
      b.type = "button";
      b.className = "btn-sm";
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(c.id === current));
      b.textContent = c.label;
      b.addEventListener("click", () => { setPref(c.id, { storage, doc }); render(); });
      group.append(b);
    }
    const note = doc.createElement("p");
    note.className = "muted";
    note.textContent = current === "system" ? "Cabal follows your device's light or dark setting." : `Cabal stays ${current} on this device.`;
    rootEl.append(group, note);
  };
  render();
}

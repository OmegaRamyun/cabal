// Loading placeholders (Material habit): grey shapes the size of the content
// that is coming, so the page doesn't jump and the wait feels shorter.
// DOM only; no network. Screen readers hear the label, not the shapes.

const SHAPES = Object.freeze({
  // A ring page: title, game line, two content cards.
  ring: ["title", "line short", "gap", "card", "card"],
  // A list of rows (Discover).
  list: ["line short", "row", "row", "row", "row"],
});

/** Placeholder element for `kind` ("ring" | "list"). */
export function skeleton(doc, kind = "list", label = "Loading…") {
  const wrap = doc.createElement("div");
  wrap.className = `skeleton skeleton-${kind}`;
  wrap.setAttribute("role", "status");
  wrap.setAttribute("aria-busy", "true");
  const sr = doc.createElement("span");
  sr.className = "visually-hidden";
  sr.textContent = label;
  wrap.append(sr);
  for (const shape of SHAPES[kind] ?? SHAPES.list) {
    const b = doc.createElement("div");
    b.className = shape.split(" ").map((s) => `skeleton-${s}`).join(" ");
    b.setAttribute("aria-hidden", "true");
    wrap.append(b);
  }
  return wrap;
}

/** Replace a view's content with a placeholder. */
export function showSkeleton(view, kind, label) {
  if (!view) return null;
  view.textContent = "";
  const s = skeleton(view.ownerDocument, kind, label);
  view.append(s);
  return s;
}

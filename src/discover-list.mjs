// V80p — Discover as a plain list (the default), with the node graph kept as
// an optional "Map" view. Reads the same graph V51's buildGraph produces, so
// both views always show the same rings and formats.
// Pure helpers first; DOM only in mount().

export const VIEW_KEY = "cabal.v2.discoverView";
export const VIEWS = Object.freeze(["list", "map"]);

/** The remembered Discover view ("list" unless the person chose the map). */
export function loadView(storage) {
  try {
    const v = storage?.getItem(VIEW_KEY);
    return VIEWS.includes(v) ? v : "list";
  } catch {
    return "list";
  }
}
export function saveView(storage, view) {
  try { if (VIEWS.includes(view)) storage?.setItem(VIEW_KEY, view); } catch { /* storage blocked: stays default */ }
}

/**
 * listItems(graph) -> { rings, formats }: rings by member count, formats by
 * how many rings run them, ties by label. Each item keeps its graph node so
 * the caller's onOpenNode works unchanged.
 */
export function listItems(graph) {
  const nodes = Array.isArray(graph?.nodes) ? graph.nodes : [];
  const byWeight = (a, b) => (b.weight ?? 0) - (a.weight ?? 0) || String(a.label).localeCompare(String(b.label));
  const pick = (kind) => nodes.filter((n) => n && n.kind === kind).map((node) => ({
    node,
    label: String(node.label ?? ""),
    weight: Number.isFinite(node.weight) ? node.weight : 0,
  })).sort(byWeight);
  return { rings: pick("ring"), formats: pick("format") };
}

export const describeRing = (w) => `${w} dev${w === 1 ? "" : "s"} in the ring`;
export const describeFormat = (w) => (w > 0 ? `used by ${w} ring${w === 1 ? "" : "s"}` : "not used yet");

function el(doc, tag, text, cls) {
  const n = doc.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

/** The List / Map switch. ctx: { view, onChange(view) } */
export function mountToggle(rootEl, ctx = {}) {
  const doc = rootEl.ownerDocument;
  const bar = el(doc, "div", null, "discover-toggle");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Discover view");
  for (const v of VIEWS) {
    const b = el(doc, "button", v === "list" ? "List" : "Map", "discover-toggle-btn");
    b.type = "button";
    b.setAttribute("aria-pressed", String(ctx.view === v));
    b.addEventListener("click", () => { if (ctx.view !== v) ctx.onChange?.(v); });
    bar.appendChild(b);
  }
  rootEl.appendChild(bar);
  return bar;
}

/** The list view. ctx: { graph, onOpenNode(node), onStartRing() } */
export function mount(rootEl, ctx = {}) {
  const doc = rootEl.ownerDocument;
  const { rings, formats } = listItems(ctx.graph);
  const section = el(doc, "section", null, "discover-list");
  const renderGroup = (title, items, describe, empty) => {
    section.appendChild(el(doc, "h3", title));
    if (!items.length) { section.appendChild(el(doc, "p", empty, "muted empty-state")); return; }
    const ul = el(doc, "ul", null, "discover-items");
    for (const it of items) {
      const li = el(doc, "li", null, "discover-item");
      const b = el(doc, "button", null, "discover-item-open");
      b.type = "button";
      b.appendChild(el(doc, "span", it.label, "discover-item-label"));
      b.appendChild(el(doc, "span", describe(it.weight), "discover-item-meta muted"));
      b.addEventListener("click", () => ctx.onOpenNode?.(it.node));
      li.appendChild(b);
      ul.appendChild(li);
    }
    section.appendChild(ul);
  };
  renderGroup("Rings", rings, describeRing, "There are no rings to join yet. Start one and share the link.");
  renderGroup("Post formats", formats, describeFormat, "There are no post formats yet.");
  if (ctx.onStartRing) {
    const start = el(doc, "button", "Start a ring", "primary");
    start.type = "button";
    start.addEventListener("click", () => ctx.onStartRing());
    section.appendChild(start);
  }
  rootEl.appendChild(section);
  return section;
}

// V45 — Campaign formats: reusable meme formats any ring can run.
// A FORMAT is not a ring and not Stage 1's structural CAMPAIGN_TEMPLATES
// (src/templates.mjs). It is a shape to fill in your own words: tagline,
// description, how-to (structure + disclosure guidance, never ready-to-paste
// copy), example uses, tags. Pure functions in the core; DOM only in mount().
// No storage, no network, no scores for people.

import { createStore } from "./store.mjs";

const isNonEmptyString = (v) => typeof v === "string" && v.trim().length > 0;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const lc = (v) => String(v ?? "").trim().toLowerCase();
const handleKey = (h) => String(h ?? "").trim().replace(/^@+/, "").toLowerCase();

export const FORMAT_ID_RE = /^fmt_[a-z0-9]{8}$/;

// Same random scheme as cmp_ / pst_ ids in src/campaign.mjs.
function randomFormatId() {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  const buf = new Uint8Array(8);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(buf);
    for (const b of buf) s += chars[b % 36];
  } else {
    for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * 36)];
  }
  return `fmt_${s}`;
}

function isHttpUrl(s) {
  if (typeof s !== "string" || !/^https?:\/\//i.test(s.trim())) return false;
  try {
    const u = new URL(s.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Tolerant read of a format-shaped value. Never throws on malformed input.
 * Missing examples/tags -> [], missing description/howTo -> "". Tags are
 * trimmed + lowercased; malformed example entries are dropped.
 */
export function normalizeFormat(f) {
  const src = isObj(f) ? f : {};
  const examples = (Array.isArray(src.examples) ? src.examples : [])
    .filter(isObj)
    .map((e) => ({
      url: typeof e.url === "string" ? e.url.trim() : "",
      platform: typeof e.platform === "string" ? e.platform.trim().toLowerCase() : "",
      note: typeof e.note === "string" ? e.note : "",
    }));
  const tags = (Array.isArray(src.tags) ? src.tags : [])
    .map((t) => lc(t))
    .filter(Boolean);
  return {
    id: typeof src.id === "string" ? src.id.trim() : "",
    tagline: typeof src.tagline === "string" ? src.tagline.trim() : "",
    description: typeof src.description === "string" ? src.description : "",
    howTo: typeof src.howTo === "string" ? src.howTo : "",
    ...(isNonEmptyString(src.disclosure) ? { disclosure: src.disclosure.trim() } : {}),
    examples,
    tags: [...new Set(tags)],
    ...(src.demo === true ? { demo: true } : {}),
  };
}

/** Returns a list of error strings ([] when valid). Does not throw. */
export function validateFormat(format) {
  if (!isObj(format)) return ["format: missing or not an object"];
  const errors = [];
  if (!FORMAT_ID_RE.test(String(format.id ?? ""))) {
    errors.push("id: must be fmt_ + 8 lowercase alphanumerics");
  }
  if (!isNonEmptyString(format.tagline)) errors.push("tagline: missing");
  if (!isNonEmptyString(format.description)) errors.push("description: missing");
  if (!isNonEmptyString(format.howTo)) errors.push("howTo: missing");
  if (format.examples !== undefined && !Array.isArray(format.examples)) {
    errors.push("examples: must be an array");
  } else {
    (format.examples || []).forEach((e, i) => {
      if (!isObj(e)) return errors.push(`examples[${i}]: not an object`);
      if (!isHttpUrl(e.url)) errors.push(`examples[${i}].url: must be an http(s) URL`);
      if (!isNonEmptyString(e.platform)) errors.push(`examples[${i}].platform: missing`);
    });
  }
  if (format.tags !== undefined) {
    if (!Array.isArray(format.tags)) errors.push("tags: must be an array");
    else if (format.tags.some((t) => typeof t !== "string" || t !== t.trim().toLowerCase() || !t)) {
      errors.push("tags: must be non-empty lowercase strings");
    }
  }
  return errors;
}

/**
 * createFormat(input) — builds a valid format or throws
 * `Invalid format: ...` listing every failure (createCampaign discipline).
 */
export function createFormat(input = {}) {
  const src = isObj(input) ? input : {};
  const format = normalizeFormat({
    ...src,
    id: isNonEmptyString(src.id) ? src.id : randomFormatId(),
  });
  const errors = validateFormat(format);
  if (errors.length > 0) throw new Error(`Invalid format: ${errors.join("; ")}`);
  return format;
}

function normalizeFormatId(id) {
  if (typeof id !== "string") return null;
  const norm = id.trim().toLowerCase();
  return FORMAT_ID_RE.test(norm) ? norm : null;
}

/**
 * formatIdsForRing(ring) -> array of template ids, normalized (trimmed,
 * lowercased, deduped, order-preserved, invalid ids dropped). Accepts both
 * the canonical `ring.formatIds` array and a legacy `ring.formatId` string
 * (placed first if both are present). Never throws.
 */
export function formatIdsForRing(ring) {
  if (!isObj(ring)) return [];
  const out = [];
  const seen = new Set();
  const push = (v) => {
    const id = normalizeFormatId(v);
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  push(ring.formatId);
  if (Array.isArray(ring.formatIds)) {
    for (const v of ring.formatIds) push(v);
  }
  return out;
}

/**
 * Legacy alias returning the first running format id, or null.
 * Untemplated rings are normal, not an error.
 */
export function formatIdForRing(ring) {
  return formatIdsForRing(ring)[0] ?? null;
}

/**
 * adoptTemplate(ring, formatId) -> NEW ring object with the id appended to
 * `formatIds` (and legacy `formatId` dropped). Idempotent: adopting a template
 * the ring already runs returns an equal ring. Invalid id or non-object ring
 * returns the ring unchanged (does not throw).
 */
export function adoptTemplate(ring, formatId) {
  if (!isObj(ring)) return ring;
  const id = normalizeFormatId(formatId);
  if (!id) return ring;
  const current = formatIdsForRing(ring);
  const { formatId: _legacy, ...rest } = ring;
  if (current.includes(id)) return { ...rest, formatIds: current };
  return { ...rest, formatIds: [...current, id] };
}

/**
 * removeTemplate(ring, formatId) -> NEW ring object without the id in
 * `formatIds` (and legacy `formatId` dropped). Removing a template the ring
 * does not run (or an invalid id / non-object ring) is a no-op returning the
 * ring unchanged. Does not throw.
 */
export function removeTemplate(ring, formatId) {
  if (!isObj(ring)) return ring;
  const id = normalizeFormatId(formatId);
  const current = formatIdsForRing(ring);
  if (!id || !current.includes(id)) return ring;
  const { formatId: _legacy, ...rest } = ring;
  return { ...rest, formatIds: current.filter((x) => x !== id) };
}

/** Rings running `formatId` (membership via formatIdsForRing, case-insensitive). */
export function ringsRunningFormat(formatId, rings) {
  const want = normalizeFormatId(formatId);
  if (!want) return [];
  return (Array.isArray(rings) ? rings : []).filter((r) =>
    formatIdsForRing(r).includes(want),
  );
}

/**
 * postersForFormat(formatId, rings) ->
 *   [{ handle, name, rings: [{ ringId, ringTitle }] }]
 * V60 (Cade: a template is the node of everybody who has posted it): the devs
 * who have posted under a template — post authors + assist contributors
 * across every ring running it. Deduped by handle (case-insensitive, leading
 * `@` ignored); the display handle keeps its first-seen casing, and `name`
 * resolves from the first matching ring member record, else the handle.
 * `rings` lists each ring the dev posted in (first-seen order). Rings with
 * no posts contribute nothing. Never throws.
 */
export function postersForFormat(formatId, rings) {
  const running = ringsRunningFormat(formatId, rings);
  const byKey = new Map();
  const order = [];
  const ringTitle = (r) => {
    if (typeof r?.title === "string" && r.title.trim()) return r.title.trim();
    if (typeof r?.game?.name === "string" && r.game.name.trim()) return r.game.name.trim();
    return typeof r?.id === "string" ? r.id : "";
  };
  const memberName = (ring, handle) => {
    const members = Array.isArray(ring?.members) ? ring.members : [];
    const hit = members.find((m) => handleKey(m?.handle) === handleKey(handle));
    return typeof hit?.name === "string" && hit.name.trim() ? hit.name.trim() : null;
  };
  const note = (ring, handle) => {
    const key = handleKey(handle);
    if (!key) return;
    const display = typeof handle === "string" && handle.trim() ? handle.trim() : key;
    let entry = byKey.get(key);
    if (!entry) {
      entry = { handle: display, name: null, rings: [] };
      byKey.set(key, entry);
      order.push(entry);
    }
    if (!entry.name) entry.name = memberName(ring, handle);
    const title = ringTitle(ring);
    if (!entry.rings.some((x) => x.ringId === ring?.id)) {
      entry.rings.push({ ringId: ring?.id ?? "", ringTitle: title });
    }
  };
  for (const ring of running) {
    const posts = Array.isArray(ring?.posts) && ring.posts.length > 0
      ? ring.posts
      : ring?.anchorPost && typeof ring.anchorPost === "object"
        ? [ring.anchorPost]
        : [];
    for (const post of posts) {
      if (!isObj(post)) continue;
      note(ring, post.author);
      for (const assist of Array.isArray(post.assists) ? post.assists : []) {
        if (isObj(assist)) note(ring, assist.handle);
      }
    }
  }
  return order.map((e) => ({ handle: e.handle, name: e.name || e.handle, rings: e.rings }));
}

// ---- V59: format-page adopt helpers (pure) ----

/**
 * True when `me.handle` is a current (non-removed) member of `ring`.
 * Membership is by handle (case-insensitive, leading `@` ignored).
 */
export function isRingMember(ring, me) {
  if (!isObj(ring) || !isObj(me)) return false;
  const who = handleKey(me.handle);
  if (!who) return false;
  const removed = Array.isArray(ring.removedMembers) ? ring.removedMembers : [];
  if (removed.some((r) => handleKey(r?.handle) === who)) return false;
  const members = Array.isArray(ring.members) ? ring.members : [];
  return members.some((m) => handleKey(m?.handle) === who);
}

/**
 * adoptableRingsForFormat(formatId, myRings, me) -> picker entries for
 * "Use this template in my ring". Only includes rings where `me` is a
 * non-removed member. Non-running rings sort before already-running ones,
 * preserving relative order within each group.
 */
export function adoptableRingsForFormat(formatId, myRings, me) {
  const want = typeof formatId === "string" ? lc(formatId) : "";
  if (!FORMAT_ID_RE.test(want)) return [];
  const list = Array.isArray(myRings) ? myRings : [];
  const available = [];
  const running = [];
  for (const r of list) {
    if (!isObj(r) || !isNonEmptyString(r.id)) continue;
    if (!isRingMember(r, me)) continue;
    const alreadyRunning = formatIdsForRing(r).includes(want);
    const entry = {
      ring: r,
      id: r.id,
      title: isNonEmptyString(r.title) ? r.title.trim() : r.id,
      gameName: isNonEmptyString(r.game?.name) ? r.game.name.trim() : "",
      alreadyRunning,
      demo: r.demo === true,
    };
    if (alreadyRunning) running.push(entry);
    else available.push(entry);
  }
  return [...available, ...running];
}

/**
 * adoptFormatIntoRing(ring, formatId, me) -> { ok, ring, changed, reason? }.
 * Any current member may adopt; non-members or invalid format ids are rejected.
 * Already-running templates return { ok: true, ring, changed: false } (no-op).
 */
export function adoptFormatIntoRing(ring, formatId, me) {
  if (!isObj(ring)) return { ok: false, ring, changed: false, reason: "invalid-ring" };
  const want = typeof formatId === "string" ? lc(formatId) : "";
  if (!FORMAT_ID_RE.test(want)) return { ok: false, ring, changed: false, reason: "invalid-format" };
  if (!isRingMember(ring, me)) return { ok: false, ring, changed: false, reason: "not-a-member" };
  const before = formatIdsForRing(ring);
  const updated = adoptTemplate(ring, want);
  const changed = !before.includes(want);
  return { ok: true, ring: updated, changed };
}

// Accepts a Map(id -> count), an array of [id, count] pairs, an array of
// { id, count } objects, or a plain object. Counts must be finite >= 0.
// V48: also accepts the V46 shape — values of { rings: Set, assists: n }
// (or { count, assists }) — where the count is the distinct-ring count
// and assists ride along for the tiebreak. Anything else is ignored.
function toUsageDetail(usage) {
  if (usage === undefined || usage === null) return null;
  const out = new Map();
  const put = (id, count, assists = 0) => {
    if (typeof id !== "string") return;
    if (!Number.isFinite(count) || count < 0) return;
    out.set(lc(id), {
      count,
      assists: Number.isFinite(assists) && assists >= 0 ? assists : 0,
    });
  };
  const readEntry = (id, v) => {
    if (Number.isFinite(v)) return put(id, v, 0);
    if (!isObj(v)) return;
    const rings =
      v.rings instanceof Set
        ? v.rings.size
        : Number.isFinite(v.rings)
          ? v.rings
          : Number.isFinite(v.count)
            ? v.count
            : null;
    if (rings === null) return;
    put(id, rings, Number.isFinite(v.assists) ? v.assists : 0);
  };
  if (usage instanceof Map) for (const [id, v] of usage) readEntry(id, v);
  else if (Array.isArray(usage)) {
    for (const e of usage) {
      if (Array.isArray(e)) readEntry(e[0], e[1]);
      else if (isObj(e)) readEntry(e.id, e.count !== undefined ? { count: e.count, assists: e.assists } : e);
    }
  } else if (isObj(usage)) for (const [id, v] of Object.entries(usage)) readEntry(id, v);
  else return null;
  return out;
}

export { toUsageDetail };

function toUsageMap(usage) {
  const detail = toUsageDetail(usage);
  if (!detail) return null;
  const out = new Map();
  for (const [id, d] of detail) out.set(id, d.count);
  return out;
}

export { toUsageMap };

const ringMemberTotal = (formatId, rings) =>
  ringsRunningFormat(formatId, rings).reduce(
    (n, r) => n + (Array.isArray(r.members) ? r.members.length : 0), 0);

/**
 * formatsForDiscovery(formats, { usage, rings }) — display order.
 * With usage (V46 shape, id -> distinct-ring count): most-used first,
 * member-count order as tiebreak, then id. Without usage: the member-count
 * order alone (members of locally-known rings running the format; with no
 * rings either, id order). Never invents a count: this returns an ordering
 * only; callers show "used by N rings" solely from real usage data.
 */
export function formatsForDiscovery(formats, { usage, rings } = {}) {
  const list = (Array.isArray(formats) ? formats : [])
    .filter((f) => isObj(f) && isNonEmptyString(f.id));
  const u = toUsageDetail(usage);
  const members = new Map(list.map((f) => [f.id, ringMemberTotal(f.id, rings)]));
  const used = (f) => (u ? (u.get(lc(f.id))?.count ?? 0) : 0);
  const assists = (f) => (u ? (u.get(lc(f.id))?.assists ?? 0) : 0);
  return list.toSorted(
    (a, b) =>
      used(b) - used(a) ||
      assists(b) - assists(a) ||
      members.get(b.id) - members.get(a.id) ||
      String(a.id).localeCompare(String(b.id)),
  );
}

/** "used by N ring(s)" only when real usage data has this id; else null. */
export function usageLabel(formatId, usage) {
  const u = toUsageMap(usage);
  if (!u || !u.has(lc(formatId))) return null;
  const n = u.get(lc(formatId));
  // V48 verifier fix: never show "used by 0 rings" — a format with
  // kind-1 assists but no kind-30078 campaign event has count 0, and
  // "0 rings" would dress an unproven template up as counted.
  if (!n || n <= 0) return null;
  return `used by ${n} ring${n === 1 ? "" : "s"}`;
}

// ---- DOM (mount only) ----
function el(doc, tag, text, cls) {
  const n = doc.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

/**
 * mount(rootEl, ctx) ctx: { format | (formats + formatId), rings, usage,
 * startHref, navigate }
 * Renders tagline, description, how-to, example uses (http(s) links with
 * platform labels), and the rings running it. Read-only: no storage.
 * The "Start a ring" link is a plain link; format preselection in the
 * creation flow is NOT wired (see tasks/V45 note for V48).
 */
export function mount(rootEl, ctx = {}) {
  const doc = rootEl.ownerDocument;
  rootEl.textContent = "";
  let raw = ctx.format;
  if (!raw && Array.isArray(ctx.formats)) {
    raw = ctx.formats.find((f) => lc(f?.id) === lc(ctx.formatId));
  }
  if (!raw) {
    rootEl.appendChild(el(doc, "p", "That template was not found.", "empty-state"));
    return;
  }
  const f = normalizeFormat(raw);
  const rings = ringsRunningFormat(f.id, ctx.rings);

  const page = el(doc, "section", null, "template-detail");
  const header = el(doc, "header", null, "cabal-page-header");
  const headerMain = el(doc, "div", null, "cabal-page-header-main");
  const titleRow = el(doc, "div", null, "ring-title-row");
  titleRow.appendChild(el(doc, "h2", f.tagline, "format-tagline"));
  if (f.demo) titleRow.appendChild(el(doc, "span", "Demo", "demo-badge"));
  headerMain.appendChild(titleRow);
  if (f.description) headerMain.appendChild(el(doc, "p", f.description, "view-lede format-description"));
  const used = usageLabel(f.id, ctx.usage);
  if (used) headerMain.appendChild(el(doc, "p", used, "format-usage"));
  if (used && typeof ctx.usageNote === "string" && ctx.usageNote) {
    headerMain.appendChild(el(doc, "p", ctx.usageNote, "format-usage-note relay-status-chip"));
  }
  if (f.tags.length) headerMain.appendChild(el(doc, "p", f.tags.join(", "), "format-tags"));
  header.appendChild(headerMain);

  const actions = el(doc, "div", null, "cabal-page-header-actions");
  const start = el(doc, "a", "Start a ring", "format-start primary btn-md");
  start.href = typeof ctx.startHref === "string" ? ctx.startHref : "#/rings";
  actions.appendChild(start);

  const adoptBtn = el(doc, "button", "Use this template in my ring", "format-adopt-btn btn-md");
  adoptBtn.type = "button";
  actions.appendChild(adoptBtn);
  header.appendChild(actions);
  page.appendChild(header);

  const resolveLocalStore = () => ctx.store || createStore();
  const readMyRings = () => {
    if (Array.isArray(ctx.myRings)) return ctx.myRings;
    const s = resolveLocalStore();
    if (typeof s.loadCampaigns === "function") return s.loadCampaigns();
    return Array.isArray(s.campaigns) ? s.campaigns : [];
  };
  const readMe = () => {
    if (ctx.me !== undefined) return ctx.me;
    const s = resolveLocalStore();
    if (typeof s.loadMe === "function") return s.loadMe();
    return s.me || null;
  };
  const saveUpdatedRing = (updated) => {
    const s = resolveLocalStore();
    const list = readMyRings().slice();
    const idx = list.findIndex((c) => c.id === updated.id);
    if (idx >= 0) list[idx] = updated;
    else list.push(updated);
    if (typeof s.saveCampaigns === "function") s.saveCampaigns(list);
    else if (s && "campaigns" in s) s.campaigns = list;
  };

  let activePicker = null;
  const closePicker = () => {
    if (!activePicker) return;
    const { backdrop, sheet, onKey } = activePicker;
    activePicker = null;
    if (onKey && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("keydown", onKey);
    }
    if (typeof backdrop.remove === "function") backdrop.remove();
    if (typeof sheet.remove === "function") sheet.remove();
  };

  const openRingPicker = () => {
    closePicker();
    const me = readMe();
    const entries = adoptableRingsForFormat(f.id, readMyRings(), me);

    const backdrop = el(doc, "div", null, "adopt-picker-backdrop is-open");
    const sheet = el(doc, "div", null, "adopt-picker-sheet is-open");
    if (typeof sheet.setAttribute === "function") {
      sheet.setAttribute("role", "dialog");
      sheet.setAttribute("aria-modal", "true");
      sheet.setAttribute("aria-label", "Use this template in my ring");
    }

    const handleArea = el(doc, "div", null, "adopt-sheet-handle-area");
    handleArea.appendChild(el(doc, "span", null, "adopt-sheet-handle"));
    handleArea.addEventListener("click", closePicker);
    sheet.appendChild(handleArea);

    const head = el(doc, "div", null, "adopt-picker-head");
    head.appendChild(el(doc, "h3", "Use it in one of your rings", "adopt-picker-title"));
    const closeBtn = el(doc, "button", "Close", "btn-sm adopt-picker-close");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", closePicker);
    head.appendChild(closeBtn);
    sheet.appendChild(head);

    const body = el(doc, "div", null, "adopt-picker-body");
    if (!entries.length) {
      const msg = !me?.handle
        ? "To use this template, first join or start a ring."
        : "You are not in a ring yet.";
      body.appendChild(el(doc, "p", msg, "empty-state"));
      const startLink = el(doc, "a", "Start a ring with this template", "primary btn-sm");
      startLink.href = start.href;
      startLink.addEventListener("click", closePicker);
      body.appendChild(startLink);
    } else {
      const list = el(doc, "ul", null, "adopt-picker-list");
      for (const entry of entries) {
        const li = el(doc, "li", null, "adopt-picker-item");
        const rowBtn = el(doc, "button", null, "adopt-picker-row");
        rowBtn.type = "button";
        const main = el(doc, "span", null, "adopt-picker-row-main");
        main.appendChild(el(doc, "span", entry.title, "adopt-picker-row-title"));
        if (entry.gameName) {
          main.appendChild(el(doc, "span", entry.gameName, "adopt-picker-row-sub"));
        }
        rowBtn.appendChild(main);
        const badges = el(doc, "span", null, "adopt-picker-row-badges");
        if (entry.demo) badges.appendChild(el(doc, "span", "Demo", "demo-badge"));
        if (entry.alreadyRunning) {
          badges.appendChild(el(doc, "span", "Running", "status-pill status-pill--active"));
        }
        rowBtn.appendChild(badges);
        rowBtn.addEventListener("click", () => {
          const res = adoptFormatIntoRing(entry.ring, f.id, me);
          if (!res.ok) return;
          if (res.changed) {
            saveUpdatedRing(res.ring);
            if (typeof ctx.onAdopt === "function") ctx.onAdopt(res.ring, f.id);
          }
          closePicker();
          if (typeof ctx.navigate === "function") ctx.navigate(res.ring);
        });
        li.appendChild(rowBtn);
        list.appendChild(li);
      }
      body.appendChild(list);
    }
    sheet.appendChild(body);

    backdrop.addEventListener("click", closePicker);
    const onKey = (ev) => {
      if (ev && ev.key === "Escape") closePicker();
    };
    if (typeof doc.addEventListener === "function") {
      doc.addEventListener("keydown", onKey);
    }
    const host = doc.body || rootEl;
    host.appendChild(backdrop);
    host.appendChild(sheet);
    activePicker = { backdrop, sheet, onKey };
  };

  adoptBtn.addEventListener("click", openRingPicker);

  page.appendChild(el(doc, "h3", "How to use it", "section-eyebrow"));
  page.appendChild(el(doc, "p", f.howTo || "No guidance yet.", "format-howto"));
  if (f.disclosure) {
    page.appendChild(el(doc, "h3", "Disclosure reminder", "section-eyebrow"));
    page.appendChild(el(doc, "p", f.disclosure, "format-disclosure"));
  }

  page.appendChild(el(doc, "h3", "Example uses", "section-eyebrow"));
  const exList = el(doc, "ul", null, "format-examples");
  const safe = f.examples.filter((e) => isHttpUrl(e.url));
  if (!safe.length) exList.appendChild(el(doc, "li", "No examples yet.", "empty-state"));
  for (const e of safe) {
    const li = el(doc, "li");
    li.appendChild(el(doc, "span", e.platform || "link", "format-platform"));
    const a = el(doc, "a", e.note || e.url);
    a.href = e.url.trim();
    a.rel = "noopener noreferrer";
    li.appendChild(a);
    exList.appendChild(li);
  }
  page.appendChild(exList);

  page.appendChild(el(doc, "h3", "Rings that use this template", "section-eyebrow"));
  const ringList = el(doc, "ul", null, "format-rings");
  if (!rings.length) ringList.appendChild(el(doc, "li", "No rings are running this template yet.", "empty-state"));
  for (const r of rings) {
    const li = el(doc, "li");
    const btn = el(doc, "button", r.title || r.id, "btn-sm");
    btn.type = "button";
    btn.addEventListener("click", () => {
      if (typeof ctx.navigate === "function") ctx.navigate(r);
    });
    li.appendChild(btn);
    if (r.demo) li.appendChild(el(doc, "span", "Demo", "demo-badge"));
    ringList.appendChild(li);
  }
  page.appendChild(ringList);

  // V60: a template is the node of everybody who has posted it — show WHO,
  // not just a count: the devs behind the posts under this template.
  const posters = postersForFormat(f.id, rings);
  page.appendChild(el(doc, "h3", "Posted by", "section-eyebrow"));
  const posterList = el(doc, "ul", null, "format-posters");
  if (!posters.length) {
    posterList.appendChild(el(doc, "li", "No posts under this template yet.", "empty-state"));
  }
  for (const p of posters) {
    const li = el(doc, "li");
    li.appendChild(el(doc, "span", p.name, "format-poster-name"));
    const inRings = p.rings.map((x) => x.ringTitle).filter(Boolean).join(", ");
    if (inRings) li.appendChild(el(doc, "span", `in ${inRings}`, "format-poster-rings"));
    posterList.appendChild(li);
  }
  page.appendChild(posterList);
  rootEl.appendChild(page);
}

// ---- V49 / V68 / V69: create a post format (pure core + mount) ----

export const DEFAULT_DISCLOSURE_REMINDER =
  "Mention you're posting with your dev ring.";

export const MIN_DEVS_FOR_FORMAT = 2;

export const CREATE_TEMPLATE_COPY = {
  heading: "New post format",
  lede: "A post idea that any ring can use, in their own words.",
  submit: "Save post format",
  cancel: "Cancel",
  lockedMessage:
    "You can make post formats when your ring has at least 2 members. Start a ring and invite someone first.",
  lockedCta: "Go to my rings",
};

function activeMemberCount(ring) {
  if (!isObj(ring) || !Array.isArray(ring.members)) return 0;
  const removed = new Set(
    (Array.isArray(ring.removedMembers) ? ring.removedMembers : [])
      .map((r) => handleKey(r?.handle))
      .filter(Boolean),
  );
  const seen = new Set();
  for (const m of ring.members) {
    const k = handleKey(m?.handle);
    if (!k || removed.has(k)) continue;
    seen.add(k);
  }
  return seen.size;
}

/**
 * canCreateFormat(rings, me?) -> boolean
 * V69: Creating a post format is hidden until the user has at least one
 * real (non-demo) ring with 2+ active devs. When `me` is provided, only
 * rings where `me` is an active member count.
 */
export function canCreateFormat(rings, me) {
  const list = Array.isArray(rings) ? rings : [];
  const hasMe = isObj(me) && Boolean(handleKey(me.handle));
  for (const r of list) {
    if (!isObj(r) || r.demo === true) continue;
    if (hasMe && !isRingMember(r, me)) continue;
    if (activeMemberCount(r) >= MIN_DEVS_FOR_FORMAT) return true;
  }
  return false;
}

/** "a, B, a" -> ["a","b"]. Trimmed, lowercased, deduped, empties dropped. */
export function parseFormatTags(text) {
  const parts = Array.isArray(text) ? text : String(text ?? "").split(",");
  return [...new Set(parts.map((t) => lc(t)).filter(Boolean))];
}

/**
 * Validates the create-form values and builds the format.
 * Returns { ok:true, format } or { ok:false, errors:{ field: message } }.
 * Required: tagline, description, howTo, and disclosure (prefilled with
 * DEFAULT_DISCLOSURE_REMINDER when omitted; editable, no regex gate).
 * Tags optional.
 */
export function buildFormatFromForm(values = {}) {
  const v = isObj(values) ? values : {};
  const errors = {};
  if (!isNonEmptyString(v.tagline)) errors.tagline = "Give the post format a short name.";
  if (!isNonEmptyString(v.description)) errors.description = "Say in a sentence or two what this post format is.";
  if (!isNonEmptyString(v.howTo)) {
    errors.howTo = "Explain how a ring uses this post format.";
  }
  const disclosure =
    v.disclosure === undefined ? DEFAULT_DISCLOSURE_REMINDER : String(v.disclosure ?? "").trim();
  if (!disclosure) {
    errors.disclosure = "Add a short disclosure reminder (e.g. Mention you're posting with your dev ring.).";
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  try {
    const format = createFormat({
      tagline: v.tagline.trim(),
      description: v.description.trim(),
      howTo: v.howTo.trim(),
      disclosure,
      tags: parseFormatTags(v.tags),
      examples: [],
    });
    return { ok: true, format };
  } catch (err) {
    return { ok: false, errors: { form: String(err.message || err) } };
  }
}

/**
 * mountCreate(rootEl, ctx) — the "New post format" form (V49 / V68 / V69).
 * ctx: { onCreate(format), onCreated(format), onCancel(), rings?, store?, me? }
 * When `ctx.rings` or `ctx.store` is provided, creation is gated on
 * `canCreateFormat(rings, me)` (2+ active devs in a real ring).
 * No storage here: the caller saves inside onCreate. onCreated runs only
 * after onCreate returned without throwing.
 */
export function mountCreate(rootEl, ctx = {}) {
  const doc = rootEl.ownerDocument;
  rootEl.textContent = "";
  const C = CREATE_TEMPLATE_COPY;

  if (ctx.rings !== undefined || ctx.store !== undefined) {
    const rings = Array.isArray(ctx.rings)
      ? ctx.rings
      : typeof ctx.store?.loadCampaigns === "function"
        ? ctx.store.loadCampaigns()
        : Array.isArray(ctx.store?.campaigns)
          ? ctx.store.campaigns
          : [];
    const me =
      ctx.me !== undefined
        ? ctx.me
        : typeof ctx.store?.loadMe === "function"
          ? ctx.store.loadMe()
          : ctx.store?.me;
    if (!canCreateFormat(rings, me)) {
      const locked = el(doc, "section", null, "cabal-form-page format-create-locked");
      const header = el(doc, "header", null, "cabal-page-header");
      const headerMain = el(doc, "div", null, "cabal-page-header-main");
      headerMain.appendChild(el(doc, "h2", C.heading));
      headerMain.appendChild(el(doc, "p", C.lockedMessage, "view-lede"));
      header.appendChild(headerMain);
      locked.appendChild(header);
      const back = el(doc, "a", C.lockedCta, "primary btn-md");
      back.href = "#/rings";
      locked.appendChild(back);
      rootEl.appendChild(locked);
      return;
    }
  }

  const page = el(doc, "section", null, "cabal-form-page");
  const header = el(doc, "header", null, "cabal-page-header");
  const headerMain = el(doc, "div", null, "cabal-page-header-main");
  headerMain.appendChild(el(doc, "h2", C.heading));
  headerMain.appendChild(el(doc, "p", C.lede, "view-lede"));
  header.appendChild(headerMain);
  page.appendChild(header);

  const form = el(doc, "form", null, "format-create-form cabal-form");
  const errBox = el(doc, "p", null, "form-error");
  errBox.hidden = true;
  form.appendChild(errBox);

  const inputs = {};
  const fieldErr = {};
  const field = (name, label, kind, hint, placeholder, parent = form) => {
    const group = el(doc, "div", null, "cabal-field");
    const wrap = el(doc, "label", label);
    const input = el(doc, kind === "text" ? "input" : "textarea");
    input.name = name;
    if (kind === "text") input.type = "text";
    else input.rows = 2;
    input.value = "";
    input.placeholder = placeholder;
    input.required = name !== "tags";
    wrap.appendChild(input);
    group.appendChild(wrap);
    if (hint) group.appendChild(el(doc, "p", hint, "field-hint"));
    const fe = el(doc, "p", null, "form-error field-error");
    fe.hidden = true;
    group.appendChild(fe);
    parent.appendChild(group);
    inputs[name] = input;
    fieldErr[name] = fe;
  };
  const topRow = el(doc, "div", null, "cabal-form-row");
  field("tagline", "Post format name", "text", null, "e.g. Weekly devlog, one clip", topRow);
  field("tags", "Tags (optional)", "text", null, "devlog, clips", topRow);
  form.appendChild(topRow);
  field("description", "What is it?", "short", "One or two sentences.", "e.g. Each ringmate shares one short clip of their game from the week.");
  field("howTo", "How a ring uses it", "long",
    "Give the structure only. Do not write captions to copy.",
    "e.g. Post one clip and say what changed this week in your own words.");
  field("disclosure", "Disclosure reminder", "text",
    "Every post format includes this line, so members remember to say they are in a ring.",
    DEFAULT_DISCLOSURE_REMINDER);
  inputs.disclosure.value = DEFAULT_DISCLOSURE_REMINDER;

  const footer = el(doc, "div", null, "cabal-form-footer");
  const submit = el(doc, "button", C.submit, "primary btn-md");
  submit.type = "submit";
  footer.appendChild(submit);
  if (typeof ctx.onCancel === "function") {
    const cancel = el(doc, "button", C.cancel, "btn-md");
    cancel.type = "button";
    cancel.addEventListener("click", () => ctx.onCancel());
    footer.appendChild(cancel);
  }
  form.appendChild(footer);

  form.addEventListener("submit", (e) => {
    if (e && typeof e.preventDefault === "function") e.preventDefault();
    for (const n of Object.keys(fieldErr)) { fieldErr[n].textContent = ""; fieldErr[n].hidden = true; }
    errBox.textContent = ""; errBox.hidden = true;
    const result = buildFormatFromForm({
      tagline: inputs.tagline.value,
      description: inputs.description.value,
      howTo: inputs.howTo.value,
      disclosure: inputs.disclosure.value,
      tags: inputs.tags.value,
    });
    if (!result.ok) {
      for (const [name, msg] of Object.entries(result.errors)) {
        if (fieldErr[name]) { fieldErr[name].textContent = msg; fieldErr[name].hidden = false; }
        else { errBox.textContent = msg; errBox.hidden = false; }
      }
      return;
    }
    try {
      if (typeof ctx.onCreate === "function") ctx.onCreate(result.format);
    } catch (err) {
      errBox.textContent = `Could not save: ${err.message || err}`;
      errBox.hidden = false;
      return;
    }
    if (typeof ctx.onCreated === "function") ctx.onCreated(result.format);
  });
  page.appendChild(form);
  rootEl.appendChild(page);
}

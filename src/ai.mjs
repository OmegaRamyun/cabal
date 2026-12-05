// V80f/g/h — Optional AI helpers. OFF unless the person adds their own API key.
//
// Rule (AGENTS.md, Dec 1): AI may ASK questions and SUGGEST game tags. It
// never writes post or quote copy and never puts text into the composer.
// Calls go straight from this browser to the provider the person picked; the
// key lives only in this browser (cabal.v2.ai). No Cabal server.
// Pure helpers first; network in complete().

import { showToast } from "./nav.mjs";

export const STORAGE_KEY = "cabal.v2.ai";

export const PROVIDERS = Object.freeze({
  gemini: { label: "Google Gemini (free tier)", kind: "oai", base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash", keyUrl: "https://aistudio.google.com/apikey" },
  groq: { label: "Groq (free tier)", kind: "oai", base: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", keyUrl: "https://console.groq.com/keys" },
  anthropic: { label: "Anthropic (Claude)", kind: "anthropic", model: "claude-haiku-5-5", keyUrl: "https://console.anthropic.com/settings/keys" },
  openai: { label: "OpenAI", kind: "oai", base: "https://api.openai.com/v1", model: "gpt-5-mini", keyUrl: "https://platform.openai.com/api-keys" },
  openrouter: { label: "OpenRouter", kind: "oai", base: "https://openrouter.ai/api/v1", model: "openrouter/auto", keyUrl: "https://openrouter.ai/keys" },
});

export function loadAi(storage) {
  try {
    const v = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "null");
    if (!v || !PROVIDERS[v.provider] || typeof v.key !== "string" || !v.key.trim()) return null;
    return { provider: v.provider, key: v.key.trim(), model: typeof v.model === "string" && v.model.trim() ? v.model.trim() : PROVIDERS[v.provider].model };
  } catch {
    return null;
  }
}
export function saveAi(storage, { provider, key, model }) {
  if (!PROVIDERS[provider] || !String(key ?? "").trim()) return false;
  try { storage?.setItem(STORAGE_KEY, JSON.stringify({ provider, key: String(key).trim(), model: String(model ?? "").trim() })); return true; } catch { return false; }
}
export function forgetAi(storage) { try { storage?.removeItem(STORAGE_KEY); } catch { /* blocked */ } }
export const isOn = (storage) => loadAi(storage) !== null;

// ---- prompts ----
const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export function ideaPrompt(ring, post) {
  const g = ring?.game ?? {};
  return [
    "You help an indie game developer find something genuine to say when they quote-post another developer's game.",
    "Ask exactly 3 short questions the developer could answer from their OWN experience of the game.",
    "Do NOT write the post. Do NOT suggest wording, hashtags or a draft. Do NOT quote the original post.",
    "Each question is one sentence, under 120 characters, and ends with a question mark.",
    "Reply with the 3 questions only, one per line, no numbering.",
    "",
    `Game: ${clip(g.name, 80) || "(unnamed)"}`,
    g.tags?.length ? `Tags: ${g.tags.slice(0, 12).map((t) => clip(t, 30)).join(", ")}` : "",
    post?.text ? `The post being amplified (context only, never to be quoted): ${clip(post.text, 500)}` : "",
  ].filter(Boolean).join("\n");
}

const words = (s) => String(s ?? "").toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

/** True when `text` repeats 6+ consecutive words of `original`. */
export function quotesOriginal(text, original, n = 6) {
  const o = words(original);
  if (o.length < n) return false;
  const grams = new Set();
  for (let i = 0; i + n <= o.length; i++) grams.add(o.slice(i, i + n).join(" "));
  const t = words(text);
  for (let i = 0; i + n <= t.length; i++) if (grams.has(t.slice(i, i + n).join(" "))) return true;
  return false;
}

/** Keep only real questions: one line, ends in "?", ≤140 chars, no quoting the original. Max 3. */
export function parseQuestions(text, original = "") {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/^["“]|["”]$/g, "").trim())
    .filter((l) => l.endsWith("?") && l.length >= 8 && l.length <= 140 && !quotesOriginal(l, original))
    .slice(0, 3);
}

export function tagPrompt(pasted) {
  return [
    "Suggest discovery tags for an indie game from its store page text below.",
    "Reply with ONE JSON object only: {\"tags\": [\"...\"]} with 3 to 8 short lowercase genre/mood/mechanic tags (one to three words each, no hashtags).",
    "Use only what the text supports. Do not invent features.",
    "",
    "STORE PAGE TEXT:",
    clip(pasted, 6000),
  ].join("\n");
}

/** Parse {"tags":[...]} (tolerates fences/chatter); clean to ≤8 short lowercase tags. */
export function parseTags(text) {
  const t = String(text ?? "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  let v = null;
  if (a >= 0 && b > a) { try { v = JSON.parse(t.slice(a, b + 1)); } catch { v = null; } }
  const raw = Array.isArray(v?.tags) ? v.tags : [];
  const out = [];
  for (const x of raw) {
    const tag = String(x ?? "").toLowerCase().replace(/^#/, "").replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, " ").trim();
    if (tag && tag.length <= 30 && tag.split(" ").length <= 3 && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, 8);
}

// ---- network ----
function errorText(status, body) {
  let msg = "";
  try { const j = JSON.parse(body); msg = (typeof j.error === "string" ? j.error : j.error?.message) || j.message || ""; } catch { /* not JSON */ }
  const hint = status === 401 || status === 403 ? " Check the API key in Settings." : status === 429 ? " You sent too many requests. Wait one minute, then try again." : "";
  return `The AI provider said HTTP ${status}${msg ? `: ${msg.slice(0, 200)}` : ""}.${hint}`;
}

/** One completion with the saved settings. Throws a plain-English Error. */
export async function complete(prompt, { storage = globalThis.localStorage, fetchImpl = globalThis.fetch, signal } = {}) {
  const cfg = loadAi(storage);
  if (!cfg) throw new Error("First, add an AI key in Settings.");
  const p = PROVIDERS[cfg.provider];
  let res;
  try {
    if (p.kind === "anthropic") {
      res = await fetchImpl("https://api.anthropic.com/v1/messages", {
        method: "POST", signal,
        headers: { "content-type": "application/json", "x-api-key": cfg.key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
        body: JSON.stringify({ model: cfg.model, max_tokens: 400, messages: [{ role: "user", content: prompt }] }),
      });
    } else {
      res = await fetchImpl(`${p.base}/chat/completions`, {
        method: "POST", signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${cfg.key}` },
        body: JSON.stringify({ model: cfg.model, messages: [{ role: "user", content: prompt }] }),
      });
    }
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    throw new Error(`Cabal cannot connect to ${p.label.split(" (")[0]}. Check your connection. You can also pick a different provider in Settings.`);
  }
  const body = await res.text();
  if (!res.ok) throw new Error(errorText(res.status, body));
  let j;
  try { j = JSON.parse(body); } catch { throw new Error("The AI provider sent an answer that Cabal cannot read. Try again."); }
  const text = p.kind === "anthropic" ? (j.content ?? []).map((b) => b.text ?? "").join("") : j.choices?.[0]?.message?.content;
  if (!text) throw new Error("The AI sent back an empty answer. Try again.");
  return typeof text === "string" ? text : text.map((x) => x.text ?? "").join("");
}

export async function ideaQuestions(ring, post, opts = {}) {
  const qs = parseQuestions(await complete(ideaPrompt(ring, post), opts), post?.text ?? "");
  if (!qs.length) throw new Error("The AI did not send usable questions. Try again.");
  return qs;
}

export async function suggestTags(pasted, opts = {}) {
  if (String(pasted ?? "").trim().length < 40) throw new Error("Paste more of your store page first. Include the description and the tags.");
  const tags = parseTags(await complete(tagPrompt(pasted), opts));
  if (!tags.length) throw new Error("The AI did not suggest usable tags. Try again.");
  return tags;
}

/** Settings → AI helpers: provider, key, model; Save / Forget. */
export function mountSettings(rootEl, { storage = globalThis.localStorage } = {}) {
  const doc = rootEl.ownerDocument;
  const render = () => {
    rootEl.textContent = "";
    const cfg = loadAi(storage);
    const form = doc.createElement("form");
    form.className = "cabal-form ai-settings";
    const sel = doc.createElement("select");
    sel.name = "provider";
    for (const [id, p] of Object.entries(PROVIDERS)) {
      const o = doc.createElement("option");
      o.value = id; o.textContent = p.label;
      if ((cfg?.provider ?? "gemini") === id) o.selected = true;
      sel.append(o);
    }
    const key = doc.createElement("input");
    key.type = "password"; key.name = "key"; key.autocomplete = "off"; key.spellcheck = false;
    key.placeholder = cfg ? "Key saved. Paste a new key to replace it." : "Paste your API key";
    const model = doc.createElement("input");
    model.type = "text"; model.name = "model"; model.autocomplete = "off";
    model.value = cfg?.model ?? PROVIDERS[sel.value].model;
    sel.addEventListener("change", () => { model.value = PROVIDERS[sel.value].model; link.href = PROVIDERS[sel.value].keyUrl; });
    const link = doc.createElement("a");
    link.href = PROVIDERS[sel.value].keyUrl; link.target = "_blank"; link.rel = "noopener noreferrer"; link.textContent = "Get a key";
    const lab = (text, ...kids) => { const l = doc.createElement("label"); l.append(text, ...kids); return l; };
    const status = doc.createElement("p");
    status.className = "muted";
    status.setAttribute("aria-live", "polite");
    status.textContent = cfg ? `On: ${PROVIDERS[cfg.provider].label}, model ${cfg.model}.` : "Off. Cabal sends nothing to an AI until you add a key.";
    const save = doc.createElement("button");
    save.type = "submit"; save.className = "btn-sm"; save.textContent = cfg ? "Save changes" : "Turn on";
    form.append(lab("Provider", sel), lab("API key ", link, key), lab("Model (change this only if the provider says the model does not exist)", model), status, save);
    if (cfg) {
      const off = doc.createElement("button");
      off.type = "button"; off.className = "btn-sm"; off.textContent = "Turn off and forget the key";
      off.addEventListener("click", () => {
        let saved = null;
        try { saved = storage?.getItem(STORAGE_KEY) ?? null; } catch { saved = null; }
        forgetAi(storage);
        render();
        showToast("AI helpers turned off and the key forgotten.", { doc, action: { label: "Undo", onAction: () => {
          try { if (saved) storage?.setItem(STORAGE_KEY, saved); } catch { /* blocked */ }
          render();
        } } });
      });
      form.append(" ", off);
    }
    const note = doc.createElement("p");
    note.className = "explainer";
    note.textContent = "Your key stays in this browser. Cabal sends it only to the provider you pick. Anyone who uses this browser profile can see it.";
    form.append(note);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const newKey = key.value.trim() || cfg?.key || "";
      if (!newKey) { status.textContent = "First, paste an API key."; return; }
      if (!saveAi(storage, { provider: sel.value, key: newKey, model: model.value })) { status.textContent = "This browser did not save the key. It blocks storage for this site."; return; }
      render();
    });
    rootEl.append(form);
  };
  render();
}

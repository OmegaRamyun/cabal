// V80p/V80s — Settings: the third and last place in the nav (Home, Discover,
// Settings). Sync & relays, the optional AI key (V80f), Discord webrings
// (V80r), how Cabal works, terms, and the Lightning donation.
// DOM only in mount(); every value shown is set with textContent.

export const LIGHTNING_ADDRESS = "snugglymarsh731@walletofsatoshi.com";
export const BUY_ME_A_COFFEE = "https://buymeacoffee.com/omegaramyun";
export const DONATE_QR = "assets/donate-qr.svg"; // regenerate with scripts/donate-qr.py if the address changes

/** `lightning:` URI for the donation address (opens a wallet app when one is installed). */
export const lightningUri = (addr = LIGHTNING_ADDRESS) => `lightning:${addr}`;

/** Section ids, in page order (tests pin this). Extra sections slot in via ctx. */
export const SECTIONS = Object.freeze(["appearance", "sync", "notify", "ai", "webrings", "about", "donate"]);

function el(doc, tag, props = {}, ...kids) {
  const n = doc.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const k of kids) if (k != null) n.append(k);
  return n;
}

/**
 * mount(rootEl, ctx):
 *   ctx.mountRelays(el)    → the Nostr sync panel (relays + ring sync)
 *   ctx.mountAppearance(el) → System / Light / Dark (Dec 5)
 *   ctx.mountNotify(el)    → new-post notifications (V80u)
 *   ctx.mountAi(el)        → optional AI helpers settings (V80f)
 *   ctx.mountWebrings(el)  → Discord webrings (V80r)
 * A section whose mounter is missing is left out.
 */
export function mount(rootEl, ctx = {}) {
  const doc = rootEl.ownerDocument;
  rootEl.textContent = "";
  const header = el(doc, "header", { class: "cabal-page-header" },
    el(doc, "div", { class: "cabal-page-header-main" },
      el(doc, "h2", { text: "Settings" }),
      el(doc, "p", { class: "view-lede", text: "Everything on this page is optional. Cabal works without changes here." })));
  rootEl.append(header);

  const section = (id, title, lede) => {
    const s = el(doc, "section", { class: "settings-section", id: `settings-${id}` }, el(doc, "h3", { text: title }));
    if (lede) s.append(el(doc, "p", { class: "explainer", text: lede }));
    return s;
  };

  if (ctx.mountAppearance) {
    const s = section("appearance", "Appearance");
    const body = el(doc, "div");
    s.append(body);
    rootEl.append(s);
    ctx.mountAppearance(body);
  }
  if (ctx.mountRelays) {
    const s = section("sync", "Sync", "Cabal keeps every member of a ring up to date. You do not need to change anything here.");
    const body = el(doc, "div");
    s.append(body);
    rootEl.append(s);
    ctx.mountRelays(body);
  }
  if (ctx.mountNotify) {
    const s = section("notify", "Notifications");
    const body = el(doc, "div");
    s.append(body);
    rootEl.append(s);
    ctx.mountNotify(body);
  }
  if (ctx.mountAi) {
    const s = section("ai", "AI helpers (optional)", "Off until you add your own API key. With a key, Cabal can ask you questions to help you decide what to say. It can also suggest tags for your game. It never writes your posts.");
    const body = el(doc, "div");
    s.append(body);
    rootEl.append(s);
    ctx.mountAi(body);
  }
  if (ctx.mountWebrings) {
    const s = section("webrings", "Discord webrings", "Show your rings on a board in your Discord server. Cabal updates the board when you tap Update board.");
    const body = el(doc, "div");
    s.append(body);
    rootEl.append(s);
    ctx.mountWebrings(body);
  }

  const about = section("about", "About");
  about.append(el(doc, "p", {},
    el(doc, "a", { href: "#/intro", text: "How Cabal works" }), " · ",
    el(doc, "a", { href: "#/terms", text: "Terms & disclaimer" })));
  rootEl.append(about);

  // V80s — donation: static, optional, never a nag.
  const donate = section("donate", "Support Cabal ⚡", "Cabal is free and will stay free. If it helped your game, you can send the developer a tip.");
  const addr = el(doc, "code", { class: "donate-address", text: LIGHTNING_ADDRESS });
  const status = el(doc, "span", { class: "muted", "aria-live": "polite" });
  const copy = el(doc, "button", {
    type: "button",
    class: "donate-copy",
    text: "Copy address",
    onclick: async () => {
      try {
        await globalThis.navigator.clipboard.writeText(LIGHTNING_ADDRESS);
        status.textContent = "Copied.";
      } catch {
        const r = doc.createRange();
        r.selectNodeContents(addr);
        const sel = globalThis.getSelection?.();
        sel?.removeAllRanges();
        sel?.addRange(r);
        status.textContent = "The address is selected. Press Ctrl+C (or ⌘C on a Mac) to copy it.";
      }
    },
  });
  donate.append(
    el(doc, "p", {}, el(doc, "a", { href: BUY_ME_A_COFFEE, target: "_blank", rel: "noopener noreferrer", text: "Buy me a coffee ☕" })),
    el(doc, "p", { class: "donate-row" }, addr, " ", copy, " ", status),
    el(doc, "p", {}, el(doc, "a", { href: lightningUri(), text: "Open in a Lightning wallet" })),
    el(doc, "img", { class: "donate-qr", src: DONATE_QR, width: "180", height: "180", alt: `QR code for the Lightning address ${LIGHTNING_ADDRESS}` }),
  );
  rootEl.append(donate);
}

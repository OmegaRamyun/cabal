// V25 — Disclaimers and terms, in plain language.
// A disclaimer states the terms. It is not a shield.

export const TERMS_TEXT = `Cabal is a tool for promoting your own games. It helps you plan a push with other developers. It shows the post to share, each member's own post, and who has posted. That is all it does.

Cabal does not post for you. It does not send posts, likes, follows, comments or messages for you. A post goes out only when a person taps Post in the platform's own app or website.

You are responsible for what you post. You are also responsible for following each platform's rules. If a platform does not allow something, follow the platform, not Cabal.

Coordinated promotion must be honest. Write your own post, in your own words, as a human. Say when a post is part of a coordinated push. Do not copy someone else's words and say they are yours. Do not show text that a machine wrote as if a person wrote it.

Do not use Cabal to harass, brigade, spam or target anyone. Cabal is for promoting your own games. It is not for attacks on a person, a post or a community. If your plan would feel like an attack to the other person, do not do it with this tool.

Cabal is provided as-is, without warranty of any kind. It can have bugs. It can stop working. It may not do what you want. Use it at your own risk.

The author is not responsible for how anyone uses Cabal. You are responsible for what you post, who you work with, and what happens on each platform after you post.

A disclaimer states the terms. It is not a shield. These words do not make misuse acceptable. They do not protect anyone who misuses the tool.`;

// ---- DOM (mount only) ----
function el(doc, tag, text, cls) {
  const n = doc.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

/**
 * mount(rootEl) — renders the terms with a heading. One paragraph per
 * blank-line-separated block of TERMS_TEXT, textContent only.
 */
export function mount(rootEl) {
  const doc = rootEl.ownerDocument;
  rootEl.textContent = "";
  const section = el(doc, "section", null, "cabal-terms");
  section.appendChild(el(doc, "h2", "Terms and disclaimer"));
  for (const block of TERMS_TEXT.split(/\n\n+/)) {
    const text = block.trim();
    if (text) section.appendChild(el(doc, "p", text));
  }
  rootEl.appendChild(section);
}

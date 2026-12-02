// V33 / V65 — Intro onboarding card + reference docs (how rings work, theory).
// V65: Intro-as-onboarding is replaced by ONE <=60-word 3-step card with a
// "Start my ring" button. Theory (FTC, relays, Kickstarter stats) is reference
// material for Tools/Docs, kept reachable via getIntroPage("theory") and
// #/intro/theory (or #/tools/theory), never in the onboarding path.
// Pure data + helpers; mount() renders with textContent/classNames only.
// No network, no storage writes. Theme lives in style.css (coordinator).

export const ONBOARDING_CARD = Object.freeze({
  id: "intro",
  route: "#/intro",
  title: "How rings work",
  lede: "Small groups of indie developers share each other's posts in their own words. You do not need an account. Cabal never posts for you.",
  steps: "1. Start or join a ring. 2. Add a link to your post. 3. Share other members' posts in your own words.",
  ctaLabel: "Start my ring",
  ctaHref: "#/rings",
});

export const THEORY_DOCS_ROUTE = "#/tools/theory";

export const ONBOARDING_PAGE_IDS = Object.freeze(["intro"]);
export const REFERENCE_PAGE_IDS = Object.freeze(["how", "theory"]);

export function countWords(text) {
  return String(text ?? "")
    .replace(/[—–→]/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

export function onboardingCardWordCount() {
  return countWords(
    [
      ONBOARDING_CARD.title,
      ONBOARDING_CARD.lede,
      ONBOARDING_CARD.steps,
      ONBOARDING_CARD.ctaLabel,
    ].join(" "),
  );
}

export function isReferencePage(id) {
  return REFERENCE_PAGE_IDS.includes(id);
}

export const INTRO_PAGES = [
  {
    id: "intro",
    route: "#/intro",
    title: ONBOARDING_CARD.title,
    lede: ONBOARDING_CARD.lede,
    onboarding: true,
    sections: [
      {
        heading: "Three steps",
        paragraphs: [ONBOARDING_CARD.steps],
      },
    ],
  },
  {
    id: "how",
    route: "#/intro/how",
    title: "How rings work",
    lede: "A regular rhythm, not a deadline. Cabal never posts for you.",
    referenceOnly: true,
    sections: [
      {
        heading: "1. Start or join a ring",
        paragraphs: [
          "Tell Cabal about your game: its name, its tags and its store page. Then start a ring, or open an invite link and join a ring with one tap. You do not need to sign up.",
        ],
      },
      {
        heading: "2. Add posts as you make them",
        paragraphs: [
          "When you post about your game, add the post to the ring. It can be from any platform. Paste the link. Cabal tries to find the platform and the author from the link. If it cannot, type them yourself.",
        ],
      },
      {
        heading: "3. Help with your ringmates' new posts",
        paragraphs: [
          "When a ringmate adds a post, help it reach more people. On X and Bluesky, Cabal opens a quote-post with their post attached. You write your own words. Cabal warns you if your text is too close to someone else's, but it never stops you. On other platforms, share the post in your own way, then tap I posted it.",
          "Then leave an Enscryption: one line, in your own words, that says what you did. For example: \"Liked. Reposted. Commented. Shared to #Ring.\" These lines show under each post. They are a record, not a score. Nobody counts them.",
        ],
      },
      {
        heading: "4. Pass it on",
        paragraphs: [
          "A post reaches more people when a real reader shares it. If you like a ringmate's post, share its link with a line of your own. Put it in your own #Ring channel, or in a Discord or community channel where your people actually are.",
          "Share only what you really like. No one counts it, and no one owes it.",
        ],
      },
      {
        heading: "5. Keep the ring warm",
        paragraphs: [
          "Then it starts again. There is no deadline. A quiet ring is resting, not dead. The next post wakes it up.",
        ],
      },
      {
        heading: "Finding other rings",
        paragraphs: [
          "A ring shows in Discover when it has a real game page and at least two developers. Tags help similar games find each other. A ring with no real members stays hidden.",
        ],
      },
    ],
  },
  {
    id: "theory",
    route: "#/intro/theory",
    docsRoute: THEORY_DOCS_ROUTE,
    title: "The theory",
    lede: "The same ring, a different post, again and again.",
    referenceOnly: true,
    sections: [
      {
        heading: "Help that adds up over time",
        paragraphs: [
          "One burst of posts fades fast. A ring that keeps helping with each new post builds up over time. More people see your game. More of them see it twice. Each new post reaches people who already know it.",
        ],
      },
      {
        heading: "Same campaign, different post",
        paragraphs: [
          "The ring and its game stay the same. The posts change. The ring helps with one post at a time. Help with one post does not count for the next one, and nobody has to pretend that it does.",
        ],
      },
      {
        heading: "Own words, never copy-paste",
        paragraphs: [
          "Platforms look for groups of posts that are the same or almost the same. They mark these as copy-paste spam. X's rules do not allow many identical or nearly identical posts. X can then remove them from feeds. Changing three words does not fix this. Writing your own post does.",
        ],
      },
      {
        heading: "Two tiers, in plain language",
        paragraphs: [
          "A ring post can come from any platform, for example Reddit or Instagram. For most platforms, Cabal keeps it simple: a link, and a button to say you helped. Cabal checks nothing and connects to nothing. On X and Bluesky, Cabal does more. It opens a quote-post with the original attached, and it checks that your text is your own.",
        ],
      },
      {
        heading: "A human taps Post",
        paragraphs: [
          "A person writes every post and a person sends it, in the platform's own app. Cabal never posts, likes, follows or comments for you. There are no quotas and no scores.",
        ],
      },
      {
        heading: "Pass it on: the core loop",
        paragraphs: [
          "After a ringmate posts, the post can travel on its own. When a reader copies a post's link and shares it onward, that matters. A person chose to share it. A button did not.",
          "So open your ringmates' posts. If you like one, share its link in your own #Ring channel or where your people gather, in your own words. This is the center of the ring. The first post starts it. Each share by a real reader takes it further. Share only what you really like. No one counts shares, and no one owes any.",
        ],
      },
      {
        heading: "Open-ended by design",
        paragraphs: [
          "A ring has no deadline. A deadline turns help into a chore, and a sudden burst of posts looks fake. Without a deadline, people help when they can, over days and weeks. That is how friends really notice a game. A quiet ring is resting. Any new post wakes it.",
        ],
      },
      {
        heading: "Share announcements. Never target people.",
        paragraphs: [
          "A ring only shares a developer's own post about their own work. People could use the same method against a person. Cabal is not for that. If it would feel like an attack to the other person, do not do it.",
        ],
      },
      {
        heading: "Say it is a ring",
        paragraphs: [
          "Say that you are in a ring together. A short line such as \"posting with my dev ring\" is enough. Honest disclosure is the difference between friends who help each other and a fake crowd. In the United States, the FTC can charge up to $53,088 per violation for a hidden connection.",
        ],
      },
      {
        heading: "Why a quote-post, not a plain repost",
        paragraphs: [
          "On X, many plain reposts of one post count as little more than one. A quote-post has your own words, so your followers see it as something you said. A quote that only says \"Big news!\" does not help. Add something real.",
        ],
      },
      {
        heading: "How the ring stays in sync, and what others can see",
        paragraphs: [
          "A ring syncs through the Cabal Relay. The relay is a small server that keeps a copy of each ring, so every member sees the same posts. An invite link is short. It holds the ring's name and its key, and Cabal gets the rest from the relay.",
          "The relay keeps each ring encrypted. Only people with the invite link can read it. The relay can see when a ring changes, but not what is in it. Anyone you give the invite link to can read the ring, so share it with care. You cannot fully delete a ring from a relay. Do not put private information in a ring.",
        ],
      },
      {
        heading: "Anchored in known numbers",
        paragraphs: [
          "Kickstarter reports that 32% of people who follow a project before launch go on to pledge. For people who find it after launch, it is 17%. So it is worth it to get people interested before you launch.",
        ],
      },
    ],
  },
];

export function introPageIds() {
  return INTRO_PAGES.map((p) => p.id);
}

export function getIntroPage(id) {
  return INTRO_PAGES.find((p) => p.id === id) || null;
}

// Map a hash route ("#/intro", "#/intro/how", "#/intro/theory",
// "#/tools/theory") to a page id, or null. Trailing slashes are normalized.
export function introPageIdForRoute(route) {
  const normalized = String(route ?? "").replace(/\/+$/, "");
  if (normalized === THEORY_DOCS_ROUTE) return "theory";
  const hit = INTRO_PAGES.find((p) => p.route === normalized);
  return hit ? hit.id : null;
}

// ---- DOM (mount only) ----
function el(doc, tag, text, cls) {
  const n = doc.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

/**
 * mountOnboardingCard(rootEl, ctx?) — renders the single <=60-word 3-step
 * onboarding card with a "Start my ring" action. No Theory links in the
 * onboarding path.
 */
export function mountOnboardingCard(rootEl, ctx = {}) {
  const doc = rootEl.ownerDocument;
  rootEl.textContent = "";
  const card = el(doc, "article", null, "cabal-intro intro-card intro-intro");
  card.appendChild(el(doc, "h2", ONBOARDING_CARD.title, "intro-title"));
  card.appendChild(el(doc, "p", ONBOARDING_CARD.lede, "intro-lede"));
  card.appendChild(el(doc, "p", ONBOARDING_CARD.steps, "intro-steps"));

  const actions = el(doc, "div", null, "intro-actions");
  const cta = el(doc, "a", ONBOARDING_CARD.ctaLabel, "primary btn-md intro-cta");
  cta.setAttribute("href", typeof ctx.startHref === "string" ? ctx.startHref : ONBOARDING_CARD.ctaHref);
  if (typeof ctx.onStartRing === "function" && typeof cta.addEventListener === "function") {
    cta.addEventListener("click", (ev) => {
      if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
      ctx.onStartRing();
    });
  }
  actions.appendChild(cta);
  card.appendChild(actions);
  rootEl.appendChild(card);
}

/**
 * mount(rootEl, pageId, ctx?) — renders the onboarding 3-step card for
 * "intro" (or unknown ids), or a reference page ("how", "theory") for
 * Tools/Docs. textContent only; no storage, no network.
 */
export function mount(rootEl, pageId, ctx = {}) {
  const page = getIntroPage(pageId) || INTRO_PAGES[0];
  if (page.id === "intro") {
    mountOnboardingCard(rootEl, ctx);
    return;
  }
  const doc = rootEl.ownerDocument;
  rootEl.textContent = "";
  const article = el(doc, "article", null, `cabal-intro intro-${page.id}`);
  article.appendChild(el(doc, "h2", page.title, "intro-title"));
  article.appendChild(el(doc, "div", null, "intro-ember-rule"));
  article.appendChild(el(doc, "p", page.lede, "intro-lede"));
  for (const s of page.sections) {
    const sec = el(doc, "section", null, "intro-section");
    sec.appendChild(el(doc, "h3", s.heading, "intro-heading"));
    for (const p of s.paragraphs) sec.appendChild(el(doc, "p", p, "intro-text"));
    article.appendChild(sec);
  }
  rootEl.appendChild(article);
}

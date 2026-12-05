// Cabal v0.2 — campaign-first shell: router + store wiring + demo seeding.
// No feature code lives here beyond routing; each view is a src module.
// Routes (hash-based, no server):
//   #/                    home — your game dashboard ("My Rings")
//   #/rings[/<formatId>]   same dashboard; with a format id, the create
//                          view opens with that format preselected
//   #/campaign/<id>       campaign page — whole ring + join + share link
//   #/composer/<id>       quote composer for that campaign
//   #/discover            legacy route to the Campaigns view
//   #/campaigns           Campaigns — ONE node view (V53): rings +
//                          templates as nodes, edges from real data
//   #/campaigns/new       New post format (V49 create form, renamed V69)
//   #/format/<id>         one campaign template's page
//   #/settings            settings: appearance, sync, notifications, AI key, terms, donate
//                         (#/tools is a legacy alias — V80p removed the tools page)
//   #/terms               disclaimers and terms
//   #/intro[/how|/theory] intro pages — what Cabal is, how it works, the theory
//   #c=<payload>          link intent — opens the app straight into a campaign

import { createStore } from './src/store.mjs';
import { decodeCampaignLink, markContributed } from './src/campaign.mjs';
import * as nostr from './src/nostr.mjs';
import { ensureMemberInDoc, loadMemberKeypair } from './src/membership.mjs';
import * as firstRun from './src/first-run.mjs';
import * as inviteLanding from './src/invite-landing.mjs';
import * as home from './src/home.mjs';
import * as campaignPage from './src/campaign-page.mjs';
import * as quoteComposer from './src/quote-composer.mjs';
import * as discovery from './src/discovery.mjs';
import * as demo from './src/demo.mjs';
import * as updater from './src/updater.mjs';
import * as terms from './src/terms.mjs';
import * as intro from './src/intro.mjs';
import * as formats from './src/campaign-formats.mjs';
import * as userFormats from './src/user-formats.mjs';
import * as popularity from './src/popularity.mjs';
import * as graph from './src/graph.mjs';
import * as nodeView from './src/node-view.mjs';
import * as navChrome from './src/nav.mjs';
import * as settings from './src/settings.mjs';
import * as discoverList from './src/discover-list.mjs';
import * as reminders from './src/reminders.mjs';
import * as ai from './src/ai.mjs';
import * as notify from './src/notify.mjs';
import { showSkeleton } from './src/skeleton.mjs';
import * as theme from './src/theme.mjs';
import * as bridge from './src/bridge.mjs';
import * as ringExit from './src/ring-exit.mjs';
import { mergeSyncedIntoStore } from './src/sync-target.mjs';

const backend = createStore();

/**
 * makeStore(backend) — the live store object home/campaign-page expect
 * (plain fields + save functions), backed by V21's localStorage store.
 * Getters read fresh every time, so views always see the latest state.
 */
export function makeStore(b) {
  return {
    get game() {
      return b.loadGame();
    },
    set game(v) {
      b.saveGame(v);
    },
    get campaigns() {
      return b.loadCampaigns();
    },
    set campaigns(v) {
      b.saveCampaigns(v);
    },
    get me() {
      return b.loadMe();
    },
    set me(v) {
      b.saveMe(v);
    },
    saveGame: (g) => b.saveGame(g),
    saveCampaigns: (l) => b.saveCampaigns(l),
    saveMe: (m) => b.saveMe(m),
  };
}

const store = makeStore(backend);

/**
 * firstPostIdsFor(campaigns) -> [`<campaignId>:<postId>`, ...] — the
 * composite key of each ring's founding post. The journal needs these
 * to tell a kindle on a later post (Second Wind) from one on the first
 * post. Pure, tested.
 */
export function firstPostIdsFor(campaigns = []) {
  const ids = [];
  for (const c of campaigns || []) {
    const first = c && Array.isArray(c.posts) ? c.posts[0] : null;
    if (c && c.id && first && first.id) ids.push(`${c.id}:${first.id}`);
  }
  return ids;
}

/**
 * openNodeTarget(node) -> { view: 'campaign', campaignId } |
 * { view: 'format', formatId } | null — where a node-view tap goes.
 * Ring nodes open the ring page, format nodes the template page.
 * node.ref is the bare ring/format id (V51 prefixes node.id with kind).
 * Pure, tested.
 */
export function openNodeTarget(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.kind === 'ring' && typeof node.ref === 'string' && node.ref) {
    return { view: 'campaign', campaignId: node.ref };
  }
  if (node.kind === 'format' && typeof node.ref === 'string' && node.ref) {
    return { view: 'format', formatId: node.ref };
  }
  return null;
}

/**
 * nodeViewGraph({ rings, formats, usage }, { width, height }) ->
 * { graph, positions } — the node view's input, built from the same lists
 * the old discovery view used. Pure, tested. `positions` is attached to
 * the graph as well as returned top-level: the node view reads positions
 * from `graph.positions` (V52 ctx contract), so a bare graph without
 * them renders the empty state. The radiusFor adapter the mount site
 * passes is (n) => graph.radiusForWeight(n.weight, n.kind); it lives in
 * renderCampaigns, not here, because layout and drawing must share one
 * radius function at the mount site.
 */
export function nodeViewGraph({ rings, formats, usage } = {}, { width = 800, height = 520 } = {}) {
  const g = graph.buildGraph({ rings, formats, usage });
  const positions = graph.layoutGraph(g, { width, height });
  return { graph: { ...g, positions }, positions };
}

/** parseHash(hash) -> { view, campaignId?, hash? } — pure, tested. */
export function parseHash(hash = '') {
  const h = String(hash || '');
  if (h.startsWith('#c=') || h.startsWith('#j=')) return { view: 'link', hash: h };
  const parts = h
    .replace(/^#\/?/, '')
    .split('/')
    .filter(Boolean);
  if (parts.length === 0) return { view: 'home' };
  const [view, param] = parts;
  if (view === 'campaign' && param) {
    return { view: 'campaign', campaignId: decodeURIComponent(param) };
  }
  if (view === 'composer' && param) {
    return { view: 'composer', campaignId: decodeURIComponent(param) };
  }
  if (view === 'discover') return { view: 'discover' };
  if (view === 'rings') {
    return { view: 'rings', formatId: param ? decodeURIComponent(param) : null };
  }
  if (view === 'campaigns' && param === 'new') return { view: 'campaigns-new' };
  if (view === 'campaigns') return { view: 'campaigns' };
  if (view === 'format' && param) {
    return { view: 'format', formatId: decodeURIComponent(param) };
  }
  if (view === 'settings') return { view: 'settings' };
  if (view === 'tools') {
    // V80p: the tools page is gone; old links land on Settings.
    if (param === 'theory') return { view: 'intro', pageId: 'theory' };
    return { view: 'settings' };
  }
  if (view === 'terms') return { view: 'terms' };
  if (view === 'intro') {
    return { view: 'intro', pageId: param || 'intro' };
  }
  return { view: 'home' };
}

let lastSection = 'home';
let chrome = null;

/**
 * navItemForView(view, opts?) -> 'home' | 'discover' | 'tools' — which tab
 * is current for a route. Campaign/composer routes honor opts.fromSection
 * so rings opened from Network/Campaigns light the Network tab; defaults to
 * 'home' when omitted. Pure, tested.
 */
export function navItemForView(view = '', opts = {}) {
  return navChrome.navItemForRoute(view, opts);
}

function syncNav(view, opts = {}) {
  const current = navItemForView(view, opts);
  document.querySelectorAll('[data-nav]').forEach((el) => {
    if (el.dataset.nav === current) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
}

function navigate(view, params = {}) {
  if (view === 'campaign' && params.campaignId) {
    window.location.hash = `#/campaign/${encodeURIComponent(params.campaignId)}`;
  } else if (view === 'composer' && params.campaignId) {
    window.location.hash = `#/composer/${encodeURIComponent(params.campaignId)}`;
  } else if (view === 'format' && params.formatId) {
    window.location.hash = `#/format/${encodeURIComponent(params.formatId)}`;
  } else {
    window.location.hash = '#/';
  }
}

let staticCache = null;

async function loadStaticCampaigns() {
  if (staticCache) return staticCache;
  try {
    const res = await fetch('data/campaigns.json');
    const data = await res.json();
    staticCache = Array.isArray(data.campaigns) ? data.campaigns : [];
  } catch {
    staticCache = [];
  }
  return staticCache;
}

async function findCampaign(id) {
  const local = store.campaigns.find((c) => c.id === id);
  if (local) return local;
  const statics = await loadStaticCampaigns();
  return statics.find((c) => c.id === id) || null;
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderNotFound(view, id) {
  // V64: the not-found page IS the invite landing's dead-link card —
  // friendly copy, never a raw id. (Its heading is "Ring not found",
  // which also completes the V65 Ring copy standardization.)
  inviteLanding.mount(view, { campaign: null });
}

/** Clear the demo banner (V64: invite loads never show it). */
function hideDemoBanner() {
  document.querySelector('#demo-banner')?.replaceChildren();
}

/**
 * renderSyncPanel(campaign) — the Nostr sync panel (V44, V47) in
 * #campaign-extras, a sibling of #view (same pattern as renderHomeExtras:
 * campaign-page.mjs re-renders by overwriting #view's innerHTML, which
 * would wipe anything appended there). Mounted fresh on every campaign
 * route; emptied on other routes by route(). Takes the campaign
 * findCampaign() already resolved, so static listed campaigns (e.g.
 * a formerly listed demo) get a panel too — they stay read-only (no key, Publish
 * disabled) and are only written to localStorage if a sync actually
 * changed them. onMerged merges by id (mergeSyncedIntoStore) instead of
 * replacing the whole stored list, and re-renders only the campaign
 * page, so the panel keeps its "Synced. N updates merged." message.
 */
// V81: ONE backup client (nos.lol) for the session — created once, reused by
// every sync panel mount; the debounced backup flushes through it. Never a
// fresh client per render (one WebSocket upgrade per session, not per panel).
let backupClientSingleton = null;
function getBackupClient() {
  if (!backupClientSingleton) backupClientSingleton = nostr.createRelayClient({ relays: [...nostr.BACKUP_RELAYS] });
  return backupClientSingleton;
}

/**
 * Dec 2: short links are the default, so every ring with a key lives on the
 * relay. When a ring page opens and the ring isn't published yet, upload it
 * (encrypted) in the background: turn on the suggested relay if sync was
 * never set up (a deliberately emptied relay list is respected), publish,
 * save the stamp, and re-render so the share box drops its "Uploading" note.
 * One attempt per ring per session; the Sync panel can always retry.
 */
const ensureOnRelayTried = new Set();

// ---- Dec 5: leaving and deleting rings ----
function relayClientForRing(campaignId) {
  const st = globalThis.localStorage;
  const relayInfo = nostr.loadRelays(st);
  if (relayInfo.configured && !relayInfo.relays.length) return null;
  const relays = nostr.unionRelays(relayInfo.configured ? relayInfo.relays : [...nostr.DEFAULT_RELAYS], nostr.getRendezvousRelays(st, campaignId));
  return relays.length ? nostr.createRelayClient({ relays }) : null;
}
const ringTitle = (c) => c?.title || c?.game?.name || 'this ring';
/** Leave the ring page for Home without a hashchange (which would commit the undo toast early). */
function goHomeQuietly() {
  window.history.replaceState(null, '', '#/');
  void route();
}
function hideRing(id) {
  const ring = store.campaigns.find((c) => c.id === id);
  store.saveCampaigns(store.campaigns.filter((c) => c.id !== id));
  return ring;
}
function restoreRing(ring) {
  store.saveCampaigns([...store.campaigns.filter((c) => c.id !== ring.id), ring]);
  window.history.replaceState(null, '', `#/campaign/${encodeURIComponent(ring.id)}`);
  void route();
}

/** A member leaves: undo for 6 s, then tell the ring and forget it here. */
function leaveRing(campaignId) {
  const ring = hideRing(campaignId);
  if (!ring) return;
  const handle = store.me?.handle || '';
  goHomeQuietly();
  navChrome.showToast(`You left “${ringTitle(ring)}”.`, {
    durationMs: ringExit.LEAVE_UNDO_MS,
    action: { label: 'Undo', onAction: () => restoreRing(ring), onCommit: () => { void commitLeave(ring, handle); } },
  });
}
async function commitLeave(ring, handle) {
  const st = globalThis.localStorage;
  const kp = loadMemberKeypair(st, ring.id);
  await bridge.connectFeed(ring, { webhook: null, handle, storage: st }).catch(() => {});
  const client = nostr.hasCampaignKey(ring) && ring.nostr ? relayClientForRing(ring.id) : null;
  if (client && kp) {
    try {
      const updated = ringExit.leaveRingDoc(ring, handle, kp.pubkey);
      await nostr.publishCampaign(client, updated, { campaignEventOnly: true, handle, memberKeypair: kp, memberSigner: (u, ch) => nostr.authEvent(u, ch, kp.secret), backupClient: getBackupClient() });
    } catch (e) { console.warn('Cabal: telling the ring you left failed.', e); }
    finally { try { client.close(); } catch { /* ignore */ } }
  }
  ringExit.purgeLocal(st, ring.id);
}

/** The creator deletes the ring: "Are you sure?", then undo for 10 s, then delete it everywhere. */
async function deleteRing(campaignId) {
  const ring = store.campaigns.find((c) => c.id === campaignId);
  if (!ring) return;
  const ok = await ringExit.confirmDialog(document, {
    title: `Delete “${ringTitle(ring)}”?`,
    body: 'This deletes the ring for every member: its posts, plan and Discord connections. After this you have 10 seconds to undo.',
    confirmLabel: 'Delete ring',
  });
  if (!ok) return;
  hideRing(campaignId);
  goHomeQuietly();
  navChrome.showToast(`Deleted “${ringTitle(ring)}”.`, {
    durationMs: ringExit.DELETE_UNDO_MS,
    action: { label: 'Undo', onAction: () => restoreRing(ring), onCommit: () => { void commitDelete(ring); } },
  });
}
async function commitDelete(ring) {
  const st = globalThis.localStorage;
  const handle = store.me?.handle || '';
  await bridge.forget(ring, { storage: st });
  const client = nostr.hasCampaignKey(ring) && ring.nostr ? relayClientForRing(ring.id) : null;
  if (client) {
    const kp = loadMemberKeypair(st, ring.id);
    const memberSigner = kp ? (u, ch) => nostr.authEvent(u, ch, kp.secret) : undefined;
    const backup = getBackupClient();
    const now = Math.floor(Date.now() / 1000);
    try {
      // 1. Ask relays to erase every earlier version of the ring doc (campaign key).
      const pub = nostr.campaignPubkey(ring);
      const delRing = await nostr.signEvent(nostr.deletionEvent({ address: nostr.campaignAddress(pub, ring.id), eventIds: [ring.nostr?.eventId], createdAt: now - 1, reason: 'Ring deleted by its creator.' }), ring.key);
      await client.publish(delRing, { auth: memberSigner ?? ring.key });
      await backup.publish(delRing, { auth: memberSigner ?? ring.key }).catch(() => {});
      // 2. Erase this member's own posts (member key).
      const mine = ringExit.myPostEventIds(ring, handle);
      if (kp && mine.length) {
        const delMine = await nostr.signEvent(nostr.deletionEvent({ eventIds: mine, createdAt: now - 1 }), kp.secret);
        await client.publish(delMine, { auth: memberSigner });
        await backup.publish(delMine, { auth: memberSigner }).catch(() => {});
      }
      // 3. The "deleted" marker, newer than the deletion requests, so members' Cabals see it.
      await nostr.publishCampaign(client, ringExit.tombstone(ring, handle), { campaignEventOnly: true, handle, memberKeypair: kp, memberSigner, backupClient: backup, backup: 'now' });
    } catch (e) { console.warn('Cabal: deleting the ring on the relay failed.', e); }
    finally { try { client.close(); } catch { /* ignore */ } }
  }
  ringExit.purgeLocal(st, ring.id);
}

/** After a sync: rings their creator deleted leave this browser too (and our own posts are erased). */
function purgeDeletedRings() {
  const gone = ringExit.deletedRings(store.campaigns);
  if (!gone.length) return 0;
  const st = globalThis.localStorage;
  const handle = store.me?.handle || '';
  store.saveCampaigns(store.campaigns.filter((c) => !c.deleted));
  for (const ring of gone) {
    const kp = loadMemberKeypair(st, ring.id);
    const mine = ringExit.myPostEventIds(ring, handle);
    if (kp && mine.length) {
      const client = relayClientForRing(ring.id);
      if (client) {
        void (async () => {
          try {
            const ev = await nostr.signEvent(nostr.deletionEvent({ eventIds: mine }), kp.secret);
            await client.publish(ev, { auth: (u, ch) => nostr.authEvent(u, ch, kp.secret) });
          } catch { /* best effort */ } finally { try { client.close(); } catch { /* ignore */ } }
        })();
      }
    }
    ringExit.purgeLocal(st, ring.id);
    navChrome.showToast(`“${ringTitle(ring)}” was deleted by its creator.`, { durationMs: 5000 });
  }
  return gone.length;
}

/** Upload a ring's latest state (posts included) to its relays. Best effort; quiet on failure. */
async function uploadRing(campaignId) {
  const st = globalThis.localStorage;
  let campaign = store.campaigns.find((c) => c.id === campaignId);
  if (!campaign || campaign.demo || !nostr.hasCampaignKey(campaign)) return false;
  const relayInfo = nostr.loadRelays(st);
  if (relayInfo.configured && !relayInfo.relays.length) return false; // sync deliberately off
  if (!relayInfo.configured) nostr.useDefaultRelays(st);
  const relays = nostr.unionRelays(nostr.loadRelays(st).relays, nostr.getRendezvousRelays(st, campaignId));
  const ensured = ensureMemberInDoc(campaign, st);
  campaign = ensured.campaign;
  const kp = ensured.memberKeypair ?? loadMemberKeypair(st, campaignId);
  const memberSigner = kp ? (u, ch) => nostr.authEvent(u, ch, kp.secret) : undefined;
  const client = nostr.createRelayClient({ relays });
  try {
    const res = await nostr.publishCampaign(client, campaign, { handle: store.me?.handle, memberSigner, memberKeypair: kp, backupClient: getBackupClient() });
    if (res?.campaign) store.saveCampaigns(mergeSyncedIntoStore(store.campaigns, [res.campaign], campaign));
    return Boolean(res?.campaign);
  } catch (e) {
    console.warn('Cabal: uploading the new post failed; the Sync panel can retry.', e);
    return false;
  } finally {
    try { client.close(); } catch { /* ignore */ }
  }
}
async function ensureOnRelay(view, campaignId) {
  if (ensureOnRelayTried.has(campaignId)) return;
  const st = globalThis.localStorage;
  let campaign = store.campaigns.find((c) => c.id === campaignId);
  if (!campaign || campaign.demo || !nostr.hasCampaignKey(campaign) || nostr.isPublished(campaign)) return;
  const myHandle = String(store.me?.handle ?? '').replace(/^@/, '').toLowerCase();
  if (myHandle && (campaign.removedMembers ?? []).some((r) => String(r?.handle ?? '').replace(/^@/, '').toLowerCase() === myHandle)) return;
  const relayInfo = nostr.loadRelays(st);
  if (relayInfo.configured && !relayInfo.relays.length) return; // sync deliberately off
  ensureOnRelayTried.add(campaignId);
  if (!relayInfo.configured) nostr.useDefaultRelays(st);
  const relays = nostr.unionRelays(nostr.loadRelays(st).relays, nostr.getRendezvousRelays(st, campaignId));
  const ensured = ensureMemberInDoc(campaign, st);
  campaign = ensured.campaign;
  const kp = ensured.memberKeypair ?? loadMemberKeypair(st, campaignId);
  const memberSigner = kp ? (u, ch) => nostr.authEvent(u, ch, kp.secret) : undefined;
  const client = nostr.createRelayClient({ relays });
  try {
    const res = await nostr.publishCampaign(client, campaign, { handle: store.me?.handle, memberSigner, memberKeypair: kp, backupClient: getBackupClient() });
    if (!res?.campaign) return;
    store.saveCampaigns(mergeSyncedIntoStore(store.campaigns, [res.campaign], campaign));
  } catch (e) {
    console.warn('Cabal: background upload to the relay failed; the Sync panel can retry.', e);
    return;
  } finally {
    try { client.close(); } catch { /* ignore */ }
  }
  const p = parseHash(window.location.hash);
  const typing = document.activeElement?.matches?.('input, textarea, select, [contenteditable]');
  if (view && p.view === 'campaign' && p.campaignId === campaignId && !typing) renderCampaign(view, campaignId, { sync: false });
}

function renderSyncPanel(campaign, { notice } = {}) {
  const slot = document.querySelector('#campaign-extras');
  if (!slot) return;
  slot.textContent = '';
  slot.hidden = true;
  if (!campaign) return;
  const campaignId = campaign.id;
  const original = structuredClone(campaign);
  const view = document.querySelector('#view');
  const details = document.createElement('details');
  details.className = 'ring-sync-sheet';
  const summary = document.createElement('summary');
  summary.className = 'ring-sync-summary';
  summary.innerHTML = '<span>Sync settings</span><span class="relay-status-chip">Advanced</span>';
  const body = document.createElement('div');
  body.className = 'ring-sync-body';
  details.append(summary, body);
  slot.appendChild(details);
  // V76: open the panel when THIS ring still needs sync (relays unconfigured
  // or never published) — the nudge banner renders inside via nostr.mount,
  // so a fresh ring's creator lands on the sync step instead of a collapsed
  // "Advanced" sheet. Read-only and published rings stay collapsed.
  const nudge = nostr.syncNudgeFor(campaign, nostr.loadRelays(globalThis.localStorage));
  if (nudge) {
    details.open = true;
    const chip = summary.querySelector('.relay-status-chip');
    if (chip) chip.textContent = nudge.kind === 'setup' ? 'Sync not set up' : 'Not uploaded yet';
  }
  // V81: member-key NIP-42 signer for this ring, built from the browser's
  // member keypair (cabal.v2.memberKeys). Read-only rings have none — the
  // mount falls back to the campaign key, then to ephemeral AUTH.
  const memberKeypair = loadMemberKeypair(globalThis.localStorage, campaign.id);
  const memberSigner = memberKeypair ? (u, ch) => nostr.authEvent(u, ch, memberKeypair.secret) : undefined;
  nostr.mount(body, {
    campaign,
    getCampaigns: () => store.campaigns,
    me: store.me,
    memberSigner,
    backupClient: getBackupClient(),
    adoptionNotice: notice,
    // V77 integration: relay add/remove/opt-in re-renders the campaign page
    // (sync:false keeps the panel) so the Sync chip stops saying "Local
    // only" the moment relays are configured.
    onRelaysChanged: () => {
      if (view) renderCampaign(view, campaignId, { sync: false });
    },
    onMerged: (list) => {
      store.saveCampaigns(mergeSyncedIntoStore(store.campaigns, list, original));
      if (purgeDeletedRings() && !store.campaigns.some((c) => c.id === campaignId)) { goHomeQuietly(); return; }
      // Re-render the page only ({ sync: false }) so the panel keeps its
      // "Synced. N updates merged." message.
      if (view) renderCampaign(view, campaignId, { sync: false });
    },
  });
}

function renderCampaign(view, id, opts = {}) {
  return findCampaign(id).then(async (campaign) => {
    if (!campaign) {
      hideDemoBanner();
      renderNotFound(view, id);
      return;
    }
    // V64: a ring the viewer hasn't joined gets the dedicated invite
    // landing, not the ring page. Removed viewers keep today's behaviour.
    // Pass the viewer's name too: a handle-less creator (me.handle === '')
    // is recognised by their unclaimed seed member, not routed to join
    // their own ring.
    if (inviteLanding.isInviteLanding(campaign, store.me?.handle, store.me?.name)) {
      hideDemoBanner();
      view.textContent = '';
      inviteLanding.mount(view, {
        campaign,
        me: store.me,
        onJoin: (updated, member) => {
          // Persist like campaign-page's syncCampaignToStore:
          // replace/insert in store.campaigns, save me, re-render inside.
          const list = [...(store.campaigns || [])];
          const idx = list.findIndex((c) => c.id === updated.id);
          if (idx >= 0) list[idx] = updated;
          else list.push(updated);
          store.saveCampaigns(list);
          store.saveMe(member);
          store.me = member;
          renderCampaign(view, id, opts);
        },
      });
      return;
    }
    chrome?.update({ view: 'campaign', campaignId: id }, { fromSection: lastSection, title: campaign.title });
    view.textContent = '';
    campaignPage.mount(view, {
      store,
      navigate,
      campaign,
      // Dec 5: a member added a post. Upload the ring so others can see it,
      // then announce it in the ring's chats (bridge; quiet if not connected).
      onLeaveRing: (id) => leaveRing(id),
      onDeleteRing: (id) => { void deleteRing(id); },
      onPostAdded: async ({ campaignId, post, showcase }) => {
        await uploadRing(campaignId);
        const fresh = store.campaigns.find((c) => c.id === campaignId);
        if (fresh) await bridge.notify(fresh, post, { showcase });
      },
      onTabChange: (tab) => {
        const extras = document.querySelector('#campaign-extras');
        if (extras) extras.hidden = tab !== 'sync';
      },
      // V43c seam: the page already removed the member locally and synced
      // the store. Republish the updated membership to the relays (V43b)
      // so every client honors the removal — the invite link stays stable
      // (spec §17c). Best-effort: a failed republish never undoes the
      // local removal; the sync panel can retry it.
      onMemberRemoved: async ({ campaignId, handle }) => {
        const list = store.campaigns;
        const campaign = list.find((c) => c.id === campaignId);
        if (!campaign) return;
        // Dec 5: lock the removed member out of the ring's chat notices too.
        void bridge.syncMembersIfChanged(campaign);
        try {
          const { relays } = nostr.loadRelays(globalThis.localStorage);
          const client = nostr.createRelayClient({ relays });
          const res = await nostr.publishRemoval(client, campaign, { by: store.me?.handle });
          // V76: persist the publish stamp so the membership line and the
          // share link read the truth (a republish counts as published).
          if (res?.campaign) store.saveCampaigns(mergeSyncedIntoStore(store.campaigns, [res.campaign], campaign));
        } catch {
          // Local removal stands; relay republish retries from the panel.
        }
      },
      // V60: ring-page templates section — formats + rings + usage for the
      // pickers, and adoption/removal callbacks that republish the ring's
      // kind-30378 event so relays learn the new template list.
      // Best-effort, same as the removal republish above.
      formats: await loadMergedFormats(),
      rings: store.campaigns,
      usage: usageCache,
      onTemplateAdopted: async ({ campaign: updated }) => {
        if (!updated || !nostr.hasCampaignKey(updated)) return;
        try {
          const { relays } = nostr.loadRelays(globalThis.localStorage);
          const client = nostr.createRelayClient({ relays });
          const res = await nostr.publishAdoption(client, updated);
          // V76: persist the publish stamp (see onMemberRemoved).
          if (res?.campaign) store.saveCampaigns(mergeSyncedIntoStore(store.campaigns, [res.campaign], updated));
        } catch {
          // Local adoption stands; relay republish retries from the panel.
        }
      },
      onTemplateRemoved: async ({ campaign: updated }) => {
        if (!updated || !nostr.hasCampaignKey(updated)) return;
        try {
          const { relays } = nostr.loadRelays(globalThis.localStorage);
          const client = nostr.createRelayClient({ relays });
          const res = await nostr.publishAdoption(client, updated);
          // V76: persist the publish stamp (see onMemberRemoved).
          if (res?.campaign) store.saveCampaigns(mergeSyncedIntoStore(store.campaigns, [res.campaign], updated));
        } catch {
          // Local removal stands; relay republish retries from the panel.
        }
      },
    });
    if (opts.sync !== false) renderSyncPanel(campaign, { notice: opts.notice });
    // Dec 2: short links are the default: make sure the ring is on the relay.
    void ensureOnRelay(view, campaign.id);
  });
}

function renderComposer(view, id) {
  return findCampaign(id).then((campaign) => {
    if (!campaign) {
      renderNotFound(view, id);
      return;
    }
    view.textContent = '';
    // Standalone composer route targets the founding post (the
    // composer's own default when no ctx.post is given).
    const target =
      (campaign.posts && campaign.posts[0]) || campaign.anchorPost || null;
    const handle = quoteComposer.mount(view, {
      campaign,
      me: store.me,
      onPosted: (quoteUrl, draft) => {
        const me = store.me;
        if (me && me.handle && target && target.id) {
          const updated = markContributed(campaign, target.id, me.handle, {
            url: quoteUrl || undefined,
            quoteText: String(draft || '').trim() || undefined,
          });
          const list = store.campaigns;
          const idx = list.findIndex((c) => c.id === campaign.id);
          if (idx >= 0) list[idx] = updated;
          else list.push(updated);
          store.saveCampaigns(list);
        }
        navigate('campaign', { campaignId: id });
      },
    });
    // V80p: the pre-post checklist page is gone; three inline reminders
    // stay with the composer (the similarity meter above covers "own words").
    const checks = document.createElement('ul');
    checks.className = 'prepost-checks';
    for (const t of [
      'In your own words: the meter warns you if your text is too close to the original.',
      'Says that you know the developer or share a ring with them (the disclosure line).',
      'Quotes or links the original post instead of copying it.',
    ]) {
      const li = document.createElement('li');
      li.textContent = t;
      checks.appendChild(li);
    }
    view.appendChild(checks);
  });
}

let formatsCache = null;

/** loadFormats() — data/formats.json, cached per load like staticCache. */
async function loadFormats() {
  if (formatsCache) return formatsCache;
  try {
    const res = await fetch('data/formats.json');
    const data = await res.json();
    formatsCache = Array.isArray(data.formats) ? data.formats : [];
  } catch {
    formatsCache = [];
  }
  return formatsCache;
}

/**
 * loadMergedFormats() — seed formats + the user's own templates (V49).
 * User templates live in localStorage, never in data/formats.json.
 * Every route that looks a format up by id uses this, so a template
 * you just made never shows "not found".
 */
async function loadMergedFormats() {
  const seeds = await loadFormats();
  return userFormats.mergeFormats(seeds, userFormats.loadUserFormats());
}

// Template usage, queried once per page load (V46). usageCache is the
// V46 Map (id -> { rings: Set, assists: n }); usageNoteCache is the
// honest-limits line shown with any count, or the couldn't-reach line
// when no relay answered. Null until the first query resolves.
let usageCache = null;
let usageNoteCache = null;

async function loadFormatUsage(formatIds) {
  if (usageCache) return usageCache;
  const configured = nostr.loadRelays(globalThis.localStorage).relays;
  const relays = configured.length ? configured : [...nostr.DEFAULT_RELAYS];
  // V48 verifier fix: the one-off client is closed in `finally` — it used
  // to leak its WebSockets for the life of the page.
  const client = nostr.createRelayClient({ relays });
  try {
    const res = await popularity.queryFormatUsage(client, formatIds, { timeoutMs: 6000 });
    usageCache = res.usage;
    usageNoteCache =
      res.relaysAnswered === 0
        ? "Cabal cannot connect to the relay, so usage counts are hidden."
        : res.relaysAnswered < res.relaysTotal
          ? `${popularity.popularityNote()} Some relays didn't answer, so counts are partial.`
          : popularity.popularityNote();
    return usageCache;
  } catch {
    usageCache = new Map();
    usageNoteCache = "Cabal cannot connect to the relay, so usage counts are hidden.";
    return usageCache;
  } finally {
    try { client.close(); } catch { /* ignore */ }
  }
}

/**
 * renderCampaigns(view) — the "Campaigns" view is ONE node view (V53):
 * rings + templates as nodes, edges from real data (V51 graph, V52
 * view). #/discover is the legacy route to the same view. Mounts
 * immediately with local data, then re-mounts with usage counts when the
 * relay query returns (only if still on this route). Best-effort: a
 * failed query leaves the unranked view, never an error.
 */
async function renderCampaigns(view) {
  if (!view.childElementCount) showSkeleton(view, 'list', 'Loading rings…');
  const formatsList = await loadMergedFormats();
  const statics = await loadStaticCampaigns();
  const merged = discovery.mergeLists(statics, store.campaigns);
  const mountIt = (usage) => {
    view.textContent = '';
    const { graph: g, positions } = nodeViewGraph(
      { rings: merged, formats: formatsList, usage: usage || null },
    );
    const openNode = (node) => {
      const target = openNodeTarget(node);
      if (!target) return;
      if (target.view === 'campaign') {
        window.location.hash = `#/campaign/${encodeURIComponent(target.campaignId)}`;
      } else {
        navigate('format', { formatId: target.formatId });
      }
    };
    // V80p: Discover opens as a plain list; the node graph is the optional Map.
    const mode = discoverList.loadView(globalThis.localStorage);
    discoverList.mountToggle(view, {
      view: mode,
      onChange: (v) => { discoverList.saveView(globalThis.localStorage, v); mountIt(usage); },
    });
    if (mode === 'list') {
      discoverList.mount(view, { graph: g, onOpenNode: openNode, onStartRing: () => { window.location.hash = '#/rings'; } });
      return;
    }
    const mapHost = document.createElement('div');
    mapHost.className = 'discover-map-host';
    view.appendChild(mapHost);
    // V60: template nodes are the people who posted them — the panel roster
    // is built from the same rings as the graph, keyed by lowercase format id.
    const postersByFormat = new Map();
    for (const f of formatsList) {
      const posters = formats.postersForFormat(f.id, merged);
      if (posters.length) postersByFormat.set(String(f.id).toLowerCase(), posters);
    }
    nodeView.mount(mapHost, {
      graph: g,
      positions,
      postersByFormat,
      // The radius adapter the V51 verifier required: layout and drawing
      // share one radius function, or the net crowds (see verify-v52.md).
      radiusFor: (n) => graph.radiusForWeight(n.weight, n.kind),
      usageNote: usage ? usageNoteCache : null,
      onOpenNode: openNode,
      onStartRing: () => { window.location.hash = '#/rings'; },
      // V69: the "New post format" action only fires for rings with 2+
      // devs. Without a handler the node view falls back to
      // #/campaigns/new, where mountCreate shows the locked state.
      onNewTemplate: formats.canCreateFormat(store.campaigns, store.me)
        ? () => { window.location.hash = '#/campaigns/new'; }
        : undefined,
    });
  };
  mountIt(usageCache);
  if (!usageCache) {
    loadFormatUsage(formatsList.map((f) => f.id)).then(() => {
      // Exact route match via parseHash: '#/campaigns/new' is a different
      // view and must never be clobbered by this re-mount — the old
      // startsWith('#/campaigns') guard wiped a half-filled template
      // form the moment the relay query resolved.
      const p = parseHash(window.location.hash);
      if (p.view === 'campaigns' || p.view === 'discover') {
        mountIt(usageCache);
      }
    });
  }
}

/**
 * renderFormat(view, formatId) — one campaign template's page (V45):
 * tagline, guidance, example uses, rings running it, "Start a ring".
 * Unknown ids get a not-found message, not a crash.
 */
async function renderFormat(view, formatId) {
  const formatsList = await loadMergedFormats();
  const format = formatsList.find(
    (f) => String(f.id).toLowerCase() === String(formatId).toLowerCase(),
  );
  view.textContent = '';
  if (!format) {
    view.innerHTML = `<section><h2>Template not found</h2><p>No template with id ${esc(formatId)} here. <a href="#/campaigns">Back to Network</a>.</p></section>`;
    return;
  }
  chrome?.update({ view: 'format', formatId: format.id }, { fromSection: lastSection, title: format.tagline });
  const statics = await loadStaticCampaigns();
  const rings = discovery.mergeLists(statics, store.campaigns);
  const mountIt = (usage) => {
    view.textContent = '';
    formats.mount(view, {
      formats: formatsList,
      formatId: format.id,
      rings,
      usage: usage || null,
      usageNote: usage ? usageNoteCache : null,
      navigate: (c) => navigate('campaign', { campaignId: c.id }),
      startHref: `#/rings/${encodeURIComponent(format.id)}`,
      // V60: wire the adopt picker to the live store, and republish the
      // ring's kind-30378 event so relays learn the new template.
      // Best-effort: a failed republish never undoes the local adoption;
      // the sync panel can retry it.
      store,
      me: store.me,
      myRings: store.campaigns,
      onAdopt: async (updatedRing) => {
        if (!nostr.hasCampaignKey(updatedRing)) return;
        try {
          const { relays } = nostr.loadRelays(globalThis.localStorage);
          const client = nostr.createRelayClient({ relays });
          const res = await nostr.publishAdoption(client, updatedRing);
          // V76: persist the publish stamp (see onMemberRemoved).
          if (res?.campaign) store.saveCampaigns(mergeSyncedIntoStore(store.campaigns, [res.campaign], updatedRing));
        } catch {
          // Local adoption stands; relay republish retries from the panel.
        }
      },
    });
  };
  mountIt(usageCache);
  if (!usageCache) {
    loadFormatUsage(formatsList.map((f) => f.id)).then(() => {
      // Case-insensitive: the route matched the id case-insensitively.
      if (window.location.hash.toLowerCase().startsWith(`#/format/${encodeURIComponent(format.id)}`)) {
        mountIt(usageCache);
      }
    });
  }
}

/**
 * renderRings(view, formatId?) — the "My Rings" view is the home
 * dashboard (V45). With a formatId (from a format page's "Start a
 * ring" link, `#/rings/<formatId>`), the id is validated against the
 * loaded formats and handed to home.mount, which opens the create
 * view with the format preselected. Unknown ids are ignored.
 */
/**
 * renderNewTemplate(view) — the "New post format" form (V49, renamed V69):
 * tagline + description + how-to, saved to localStorage by onCreate,
 * then straight to the new template's page.
 */
function renderNewTemplate(view) {
  view.textContent = '';
  formats.mountCreate(view, {
    // V69: gate the form on 2+ devs (locked state otherwise).
    rings: store.campaigns,
    me: store.me,
    onCreate: (f) => userFormats.addUserFormat(f),
    onCreated: (f) => { window.location.hash = `#/format/${encodeURIComponent(f.id)}`; },
    onCancel: () => { window.location.hash = '#/campaigns'; },
  });
}

async function renderRings(view, formatId) {
  view.textContent = '';
  let format = null;
  if (formatId) {
    const formatsList = await loadMergedFormats();
    format =
      formatsList.find((f) => String(f.id).toLowerCase() === String(formatId).toLowerCase()) ||
      null;
  }
  home.mount(view, {
    store,
    navigate,
    ...(format ? { formatId: format.id, formatTagline: format.tagline } : {}),
  });
}

function renderIntro(view, pageId) {
  const page = intro.getIntroPage(pageId) || intro.getIntroPage('intro');
  view.textContent = '';
  intro.mount(view, page.id);
}

/**
 * renderHomeExtras() — the Home-only slot below #view: a pointer to the
 * primer + the private field journal. It lives in #home-extras (a sibling
 * of #view inside <main>), NOT inside #view: home.mjs re-renders by
 * overwriting #view's innerHTML on interactions, which would wipe
 * anything appended there. Re-mounted fresh on every route() so the
 * journal never goes stale; emptied on non-home routes.
 */
function renderHomeExtras(view) {
  const slot = document.querySelector('#home-extras');
  if (!slot) return;
  slot.textContent = '';
  // V48: #/rings IS the home dashboard under its own route, so it gets
  // the primer link + field journal exactly like #/ does.
  if (view !== 'home' && view !== 'rings') return;
  // V80n: the next planned posts across rings.
  reminders.mountAgenda(slot, { rings: store.campaigns });
}

function renderSettings(view) {
  view.textContent = '';
  settings.mount(view, {
    storage: globalThis.localStorage,
    mountAi: (el) => ai.mountSettings(el, { storage: globalThis.localStorage }),
    mountAppearance: (el) => theme.mountSettings(el, { storage: globalThis.localStorage }),
    mountNotify: (el) => notify.mountSettings(el, { storage: globalThis.localStorage }),
    // All rings at once, so no single member signer: the panel falls back to
    // each ring's campaign key (V81). Same shared backup client as ring pages.
    mountRelays: (el) => nostr.mount(el, {
      getCampaigns: () => store.campaigns,
      me: store.me,
      backupClient: getBackupClient(),
      onMerged: (list) => { store.saveCampaigns(mergeSyncedIntoStore(store.campaigns, list, null)); purgeDeletedRings(); },
    }),
  });
}

function renderTerms(view) {
  view.textContent = '';
  terms.mount(view);
}

async function route() {
  const view = document.querySelector('#view');
  if (!view) return;
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo(0, 0);
  }
  const parsed = parseHash(window.location.hash);
  lastSection = navChrome.sectionForRoute(parsed.view, lastSection);
  syncNav(parsed.view, { fromSection: lastSection });
  chrome?.update(parsed, { fromSection: lastSection });
  renderHomeExtras(parsed.view);
  // The sync panel slot is re-mounted by renderCampaign when applicable;
  // clear it here so a stale panel never survives a route change.
  const extras = document.querySelector('#campaign-extras');
  if (extras) {
    extras.textContent = '';
    extras.hidden = true;
  }
  if (parsed.view === 'link') {
    // Short Nostr link first (#c=<naddr>[&k=<key>]): fetch the campaign
    // from the relays (V44, spec §14). The key rides in the fragment only
    // and is attached to the merged campaign — the relay never sees it.
    // Relays: the user's configured list, else the relays embedded in the
    // naddr, else the suggested defaults (used for this fetch only — the
    // panel's opt-in list is not auto-configured).
    const frag = nostr.parseCampaignLinkFragment(parsed.hash);
    if (frag) {
      showSkeleton(view, 'ring', 'Opening the ring…');
      // V81: fetch from the UNION of the user's configured relays and the
      // link's relays (V80 folded in) — the configured list must not
      // overrule the link, or a joiner on a different relay finds nothing.
      // AUTH with the campaign key from the link when present: the
      // rendezvous relay requires AUTH to subscribe at all.
      const configured = nostr.loadRelays(globalThis.localStorage).relays;
      const relays = nostr.unionRelays(
        configured,
        frag.relays.length ? frag.relays : [...nostr.DEFAULT_RELAYS],
      );
      const client = nostr.createRelayClient({ relays });
      const merged = await nostr.syncCampaign(client, store.campaigns, frag.campaignId, frag.pubkey, frag.key ? { auth: frag.key } : {});
      let campaign = merged.campaigns.find((c) => c.id === frag.campaignId);
      if (campaign?.deleted) {
        view.innerHTML = '<p class="empty-state">This ring was deleted by its creator. Ask them for a link to their new ring.</p>';
        return;
      }
      if (!campaign) {
        view.innerHTML = '<p class="form-error">Cabal cannot get this ring from the relay. Check your connection and try again. If it still fails, ask the person who invited you to open the ring once, then send the link again.</p>';
        const holder = document.createElement('div');
        view.appendChild(holder);
        home.mount(holder, { store, navigate });
        return;
      }
      if (frag.key) campaign = { ...campaign, key: frag.key };
      // V81: member key on join (writable joins only). Ordering matters:
      // generate the member keypair, add the pubkey to the membership doc,
      // republish the doc (campaign event only, campaign-key signed)
      // BEFORE the first post — a post whose author pubkey isn't in the
      // doc is rejected by every client's merge. A failed republish is
      // not fatal: the local doc still carries the pubkey and the next
      // Publish retries it (the Sync panel re-ensures before publishing).
      let notice = null;
      if (frag.key) {
        const ensured = ensureMemberInDoc(campaign, globalThis.localStorage);
        campaign = ensured.campaign;
        if (ensured.added) {
          try {
            const res = await nostr.publishCampaign(client, campaign, { campaignEventOnly: true, memberKeypair: ensured.memberKeypair, backup: "never" });
            if (res.campaign) campaign = res.campaign;
          } catch (e) { console.warn("Cabal: membership republish failed, will retry on next Publish:", e); }
        }
      }
      // V81: adopt-on-success ONLY — relays that actually answered the
      // fetch ("connected" in client.status()). A dead relay is never
      // adopted; the adoption is visible in the Relays panel and reversible
      // with the existing Remove button.
      const answered = Object.entries(client.status())
        .filter(([, s]) => s === "connected")
        .map(([u]) => u);
      const { added } = nostr.adoptLinkRelays(globalThis.localStorage, frag.relays, answered);
      if (added.length) {
        nostr.setRendezvousRelays(globalThis.localStorage, frag.campaignId, added);
        notice = `This invite added ${added.map(nostr.relayLabel).join(", ")} to your relays. You can remove it in Sync settings.`;
      }
      store.saveCampaigns(merged.campaigns.map((c) => (c.id === campaign.id ? campaign : c)));
      window.history.replaceState(null, '', `#/campaign/${encodeURIComponent(campaign.id)}`);
      await renderCampaign(view, campaign.id, { notice });
      return;
    }
    const { campaign, error } = decodeCampaignLink(parsed.hash);
    if (error || !campaign) {
      // F8: the decoder's raw error is validation jargon ("id: missing;
      // title: missing; ...") — never show it. Human copy; the detail
      // stays in the console for debugging.
      if (error) console.warn('Cabal: invite link could not be decoded:', error);
      view.innerHTML = '<p class="form-error">That invite link does not work. Part of it may be missing. Ask the person who sent it for a new link.</p>';
      const holder = document.createElement('div');
      view.appendChild(holder);
      home.mount(holder, { store, navigate });
      return;
    }
    const list = store.campaigns;
    if (!list.some((c) => c.id === campaign.id)) {
      store.saveCampaigns([...list, campaign]);
    }
    window.history.replaceState(null, '', `#/campaign/${encodeURIComponent(campaign.id)}`);
    await renderCampaign(view, campaign.id);
    return;
  }
  switch (parsed.view) {
    case 'campaign':
      await renderCampaign(view, parsed.campaignId);
      break;
    case 'composer':
      await renderComposer(view, parsed.campaignId);
      break;
    case 'discover':
    case 'campaigns':
      await renderCampaigns(view);
      break;
    case 'campaigns-new':
      renderNewTemplate(view);
      break;
    case 'rings':
      await renderRings(view, parsed.formatId);
      break;
    case 'format':
      await renderFormat(view, parsed.formatId);
      break;
    case 'settings':
      renderSettings(view);
      break;
    case 'terms':
      renderTerms(view);
      break;
    case 'intro':
      renderIntro(view, parsed.pageId);
      break;
    case 'home':
    default:
      view.textContent = '';
      // V61: cold users (no rings, no demo opt-in) get the first-run
      // screen, not someone else's dashboard. Only on home, not #/rings.
      if (firstRun.shouldShowFirstRun({ campaigns: store.campaigns, demoFlag: backend.demoFlag() })) {
        firstRun.mount(view, {
          onStartRing: () => { window.location.hash = '#/rings'; },
          onOpenInvite: (h) => { window.location.hash = h; },
          onSeeDemo: () => {
            demo.optInDemo(globalThis.localStorage);
            window.location.reload();
          },
        });
        break;
      }
      home.mount(view, { store, navigate });
      break;
  }
  // V61/V67: sticky bottom "Start a ring" CTA while ringless. Hidden on
  // #/rings itself (already creating) and once the user has a real ring.
  const ctaSlot = document.querySelector('#ringless-cta-slot');
  if (ctaSlot) {
    if (parsed.view === 'rings') {
      ctaSlot.textContent = '';
      document.body.classList.remove('has-ringless-cta');
    } else {
      const shown = firstRun.mountStickyCta(ctaSlot, {
        campaigns: store.campaigns,
        demoFlag: backend.demoFlag(),
        onStartRing: () => { window.location.hash = '#/rings'; },
      });
      document.body.classList.toggle('has-ringless-cta', !!shown);
    }
  }
}

function renderDemoBanner() {
  const banner = document.querySelector('#demo-banner');
  if (!banner) return;
  banner.textContent = '';
  if (backend.demoFlag() !== 'on') return;
  demo.mount(banner, {
    onClear: () => {
      demo.clearDemo(globalThis.localStorage);
      window.location.reload();
    },
    onStartFresh: () => {
      demo.clearDemo(globalThis.localStorage);
      window.location.reload();
    },
  });
}

// V80u: fetch relay updates for every synced ring (not demo, has relays).
// One client per relay set, reused across ticks; member-key AUTH per ring.
const backgroundClients = new Map();
async function backgroundSyncAll() {
  const configured = nostr.loadRelays(globalThis.localStorage).relays;
  let list = store.campaigns;
  let applied = 0;
  for (const c of list.filter((x) => x && !x.demo)) {
    const relays = nostr.unionRelays(configured, nostr.getRendezvousRelays(globalThis.localStorage, c.id));
    if (!relays.length) continue;
    const k = relays.join(',');
    if (!backgroundClients.has(k)) backgroundClients.set(k, nostr.createRelayClient({ relays }));
    const kp = loadMemberKeypair(globalThis.localStorage, c.id);
    const opts = kp ? { memberSigner: (u, ch) => nostr.authEvent(u, ch, kp.secret) } : {};
    const r = await nostr.syncCampaign(backgroundClients.get(k), list, c.id, undefined, opts);
    list = r.campaigns;
    applied += r.applied || 0;
  }
  if (applied > 0) {
    store.saveCampaigns(mergeSyncedIntoStore(store.campaigns, list, null));
    purgeDeletedRings();
    // Show the new posts on the open ring page, unless the person is typing.
    const p = parseHash(window.location.hash);
    const view = document.querySelector('#view');
    const typing = document.activeElement?.matches?.('input, textarea, select, [contenteditable]');
    if (p.view === 'campaign' && view && !typing) renderCampaign(view, p.campaignId, { sync: false });
  }
}

function start() {
  // V61: no cold-load demo seeding — demo loads only on opt-in
  // (first-run screen's "See a demo ring").
  renderDemoBanner();
  chrome = navChrome.mountChrome(document);
  theme.watchSystem(document);
  // V80n: planner reminders while Cabal is open (toast + optional notification).
  reminders.start({
    getRings: () => store.campaigns,
    toast: (msg) => navChrome.showToast(msg, { durationMs: 8000 }),
    onOpen: (id) => { window.location.hash = `#/campaign/${encodeURIComponent(id)}`; },
  });
  // V80u: new-post notifications. Background-fetches synced rings while
  // Cabal is open; the ring on screen is marked seen without a toast.
  notify.startWatcher({
    getRings: () => store.campaigns,
    getMe: () => store.me,
    syncAll: backgroundSyncAll,
    getQuietRingId: () => {
      const p = parseHash(window.location.hash);
      return p.view === 'campaign' || p.view === 'composer' ? p.campaignId : null;
    },
    toast: (msg) => navChrome.showToast(msg, { durationMs: 8000 }),
    onOpen: (id) => {
      const target = id ? `#/campaign/${encodeURIComponent(id)}` : '#/';
      if (window.location.hash === target) route(); else window.location.hash = target;
    },
  });
  // Auto-updater: version.json baseline at load, 60s poll + focus/visible
  // re-checks, banner only — never a forced reload (see src/updater.mjs).
  const updateEl = document.querySelector('#update-banner');
  if (updateEl) updater.mount(updateEl, {});
  window.addEventListener('hashchange', route);
  route();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start);
  } else {
    start();
  }
}

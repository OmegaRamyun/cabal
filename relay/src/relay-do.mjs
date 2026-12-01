// V80c — the Cabal relay's Durable Object: one SQLite-backed object holds
// every event and every WebSocket (hibernation API, so idle sockets cost no
// duration on Workers Free). All policy lives in core.mjs.

import { DurableObject } from "cloudflare:workers";
import {
  LIMITS, policyError, verifySig, authError, cleanFilter, matchFilter, buildQuery, indexTags,
  replaceDecision, rateCheck, tagValue, KIND_AUTH, KIND_CAMPAIGN,
} from "./core.mjs";

const send = (ws, msg) => { try { ws.send(JSON.stringify(msg)); } catch { /* socket gone */ } };
const nowSec = () => Math.floor(Date.now() / 1000);

export class CabalRelay extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, pubkey TEXT NOT NULL, kind INTEGER NOT NULL,
      created_at INTEGER NOT NULL, d TEXT, raw TEXT NOT NULL)`);
    this.sql.exec("CREATE INDEX IF NOT EXISTS events_kind_time ON events(kind, created_at)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS events_author ON events(pubkey, kind, d)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS tags (event_id TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS tags_lookup ON tags(name, value)");
    this.sql.exec("CREATE INDEX IF NOT EXISTS tags_event ON tags(event_id)");
  }

  async fetch(request) {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    const challenge = crypto.randomUUID();
    server.serializeAttachment({ challenge, host: new URL(request.url).host, authed: [], subs: {}, rate: null });
    send(server, ["AUTH", challenge]);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, data) {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data);
    if (text.length > LIMITS.maxMessageBytes) return send(ws, ["NOTICE", "error: message too large"]);
    let msg;
    try { msg = JSON.parse(text); } catch { return send(ws, ["NOTICE", "error: not JSON"]); }
    if (!Array.isArray(msg) || typeof msg[0] !== "string") return send(ws, ["NOTICE", "error: not a Nostr message"]);
    const st = ws.deserializeAttachment() ?? { challenge: "", host: "", authed: [], subs: {}, rate: null };
    switch (msg[0]) {
      case "EVENT": return this.onEvent(ws, st, msg[1]);
      case "REQ": return this.onReq(ws, st, msg[1], msg.slice(2));
      case "CLOSE": delete st.subs[msg[1]]; ws.serializeAttachment(st); return;
      case "AUTH": return this.onAuth(ws, st, msg[1]);
      default: return send(ws, ["NOTICE", `error: unknown message type ${String(msg[0]).slice(0, 20)}`]);
    }
  }

  async onAuth(ws, st, ev) {
    const reason = await authError(ev, { challenge: st.challenge, host: st.host, nowSec: nowSec() });
    if (!reason && !st.authed.includes(ev.pubkey)) st.authed = [...st.authed, ev.pubkey].slice(-20);
    ws.serializeAttachment(st);
    send(ws, ["OK", ev?.id ?? "", !reason, reason ?? ""]);
  }

  async onEvent(ws, st, ev) {
    const id = typeof ev?.id === "string" ? ev.id : "";
    if (ev?.kind === KIND_AUTH) return send(ws, ["OK", id, false, "invalid: send AUTH events with the AUTH message"]);
    const now = nowSec();
    const reason = policyError(ev, now);
    if (reason) return send(ws, ["OK", id, false, reason]);
    const [allowed, rate] = rateCheck(st.rate, now);
    st.rate = rate; ws.serializeAttachment(st);
    if (!allowed) return send(ws, ["OK", id, false, "rate-limited: slow down"]);
    if (!st.authed.includes(ev.pubkey)) return send(ws, ["OK", id, false, "auth-required: sign in as this ring's key to publish"]);
    if (!(await verifySig(ev))) return send(ws, ["OK", id, false, "invalid: bad signature"]);
    if (this.sql.exec("SELECT 1 FROM events WHERE id = ?", ev.id).toArray().length) return send(ws, ["OK", id, true, "duplicate: already have it"]);
    const d = ev.kind === KIND_CAMPAIGN ? tagValue(ev, "d") : null;
    if (ev.kind === KIND_CAMPAIGN) {
      const existing = this.sql.exec("SELECT id, created_at FROM events WHERE pubkey = ? AND kind = ? AND d = ?", ev.pubkey, ev.kind, d).toArray()[0] ?? null;
      const decision = replaceDecision(ev, existing);
      if (decision === "stale") return send(ws, ["OK", id, true, "duplicate: have a newer version"]);
      if (decision === "replace") {
        this.sql.exec("DELETE FROM tags WHERE event_id = ?", existing.id);
        this.sql.exec("DELETE FROM events WHERE id = ?", existing.id);
      }
    }
    this.sql.exec("INSERT INTO events (id, pubkey, kind, created_at, d, raw) VALUES (?, ?, ?, ?, ?, ?)", ev.id, ev.pubkey, ev.kind, ev.created_at, d, JSON.stringify(ev));
    for (const [name, value] of indexTags(ev)) this.sql.exec("INSERT INTO tags (event_id, name, value) VALUES (?, ?, ?)", ev.id, name, value);
    send(ws, ["OK", id, true, ""]);
    // Live delivery to open subscriptions on every connection.
    for (const other of this.ctx.getWebSockets()) {
      const os = other.deserializeAttachment();
      if (!os?.subs) continue;
      for (const [subId, filters] of Object.entries(os.subs)) {
        if (filters.some((f) => matchFilter(ev, f))) send(other, ["EVENT", subId, ev]);
      }
    }
  }

  async onReq(ws, st, subId, rawFilters) {
    if (typeof subId !== "string" || !subId || subId.length > 64) return send(ws, ["NOTICE", "error: bad subscription id"]);
    if (!st.subs[subId] && Object.keys(st.subs).length >= LIMITS.maxSubscriptions) return send(ws, ["CLOSED", subId, "error: too many subscriptions"]);
    const filters = rawFilters.slice(0, LIMITS.maxFilters).map(cleanFilter).filter(Boolean);
    const seen = new Set();
    for (const f of filters) {
      const q = buildQuery(f);
      if (!q) continue;
      for (const row of this.sql.exec(q.sql, ...q.params).toArray()) {
        const ev = JSON.parse(row.raw);
        if (seen.has(ev.id)) continue;
        seen.add(ev.id);
        send(ws, ["EVENT", subId, ev]);
      }
    }
    send(ws, ["EOSE", subId]);
    st.subs[subId] = filters;
    ws.serializeAttachment(st);
  }

  async webSocketClose(ws, code) {
    try { ws.close(code === 1005 ? 1000 : code, "bye"); } catch { /* already closed */ }
  }
}

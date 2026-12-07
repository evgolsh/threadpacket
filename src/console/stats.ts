import type { Config, Env } from "../env";
import { updateState, type UpdateState } from "../update-check";
import { handleOf, outsideWhere, teamOf, tenantWhere } from "../domain/tenant";
import { blobStore } from "../store/blobs";

/**
 * A tenant admin sees their tenant only: `scope` adds the tenant predicate for an identity column. The
 * deployment's operator (tenant "") sees everything, which on a private install is the whole instance anyway.
 */
const scope = (col: string, tenant: string): { sql: string; binds: string[] } => {
  if (!tenant) return { sql: "", binds: [] };
  const w = tenantWhere(col, tenant);
  return { sql: ` AND ${w.sql}`, binds: w.binds };
};
/** The accounts a viewer manages: a team admin their team's, the operator only those without a team. */
const realm = (col: string, tenant: string): { sql: string; binds: string[] } => {
  const w = tenantWhere(col, tenant);
  return { sql: ` AND ${w.sql}`, binds: w.binds };
};
/** Names as the viewer sees them: a tenant admin sees handles; the operator sees stored identities. */
const shownBy = (tenant: string) => (s: string | null): string | null => (s === null ? null : tenant ? handleOf(s) : s);

/**
 * What the console shows, read from D1. Activity comes from the `events` table (names, members, clients,
 * outcomes, durations); counts come from the tables themselves. No query here reads a title, a brief, a file
 * name, a code or a token.
 */

const DAY = 86_400_000;
export const WINDOW_DAYS = 7;
export const STRIP_DAYS = 14;
const ACCESS_TOKEN_MS = 8 * 3_600_000;
/** Event kinds that show an assistant at work. */
const SEEN = "('tool','initialize','token')";

const isoAgo = (now: number, ms: number) => new Date(now - ms).toISOString();

async function all<T>(db: D1Database, sql: string, ...binds: unknown[]): Promise<T[]> {
  return (await db.prepare(sql).bind(...binds).all<T>()).results ?? [];
}
async function one<T>(db: D1Database, sql: string, ...binds: unknown[]): Promise<T | null> {
  return db.prepare(sql).bind(...binds).first<T>();
}
const pair = (subject: string, client: string) => `${subject}\u0000${client}`;

// ---- clients ------------------------------------------------------------------------------------------------

export interface ClientInfo {
  id: string;
  name: string;
  /** Host of the first redirect address: where sign-in returns (localhost for a terminal app). */
  host: string | null;
  created_at: string;
  last_used_at: string | null;
}

function hostOf(redirectUris: string): string | null {
  try {
    const first = (JSON.parse(redirectUris) as string[])[0];
    return first ? new URL(first).host : null;
  } catch {
    return null;
  }
}

export async function clientsById(db: D1Database): Promise<Map<string, ClientInfo>> {
  const rows = await all<{ client_id: string; client_name: string | null; redirect_uris: string; created_at: string; last_used_at: string | null }>(
    db,
    "SELECT client_id, client_name, redirect_uris, created_at, last_used_at FROM oauth_clients",
  );
  return new Map(
    rows.map((r) => [r.client_id, { id: r.client_id, name: r.client_name || "MCP Client", host: hostOf(r.redirect_uris), created_at: r.created_at, last_used_at: r.last_used_at }]),
  );
}

export const clientName = (clients: Map<string, ClientInfo>, id: string | null): string => (id ? clients.get(id)?.name ?? id : "");

// ---- activity rows ------------------------------------------------------------------------------------------

export interface EventRow {
  id: number;
  ts: string;
  kind: string;
  name: string | null;
  subject: string | null;
  client_id: string | null;
  outcome: string;
  ms: number | null;
  detail: string | null;
}

export function detailOf(row: { detail: string | null }): Record<string, unknown> {
  try {
    const d = row.detail ? (JSON.parse(row.detail) as unknown) : null;
    return d && typeof d === "object" ? (d as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

// ---- overview -----------------------------------------------------------------------------------------------

export interface TeamOverviewData {
  members: number;
  connected: number;
  packetsLive: number;
}

/** Team home needs only its own counts, not deployment health or operator records. */
export async function teamOverview(db: D1Database, tenant: string, now = Date.now()): Promise<TeamOverviewData> {
  const mem = tenantWhere("handle", tenant);
  const ev = tenantWhere("subject", tenant);
  const own = tenantWhere("owner", tenant);
  const at = new Date(now).toISOString();
  const counts = await one<TeamOverviewData>(
    db,
    `SELECT (SELECT COUNT(*) FROM members WHERE ${mem.sql}) AS members,
      (SELECT COUNT(*) FROM (SELECT DISTINCT subject, client_id FROM oauth_refresh_tokens
        WHERE revoked_at IS NULL AND expires_at > ? AND ${ev.sql})) AS connected,
      (SELECT COUNT(*) FROM packets WHERE revoked_at IS NULL AND expires_at > ? AND ${own.sql}) AS packetsLive`,
    ...mem.binds,
    at,
    ...ev.binds,
    at,
    ...own.binds,
  );
  return counts ?? { members: 0, connected: 0, packetsLive: 0 };
}

export interface LatencyRow {
  tool: string;
  p50: number;
  p95: number;
  max: number;
  n: number;
}

export interface OverviewData {
  now: number;
  database: { ok: boolean; ms: number };
  storage: { kind: string; ok: boolean; ms: number; files: number; bytes: number };
  packetsLive: number;
  members: number;
  admins: number;
  connected: number;
  signingKey: { from: "secret" | "database" | "none"; kid: string | null; created_at: string | null };
  version: WorkerVersionMetadata | null;
  lastCleanup: EventRow | null;
  days: Array<{ date: string; sends: number }>;
  toolTotals: Record<string, number>;
  latency: LatencyRow[];
  calls: { ok: number; failed: number };
  rejected: { n: number; last: string | null };
  badSignIns: { n: number; last: string | null };
  perMember: Array<{ handle: string; calls: number }>;
  recent: EventRow[];
  clients: Map<string, ClientInfo>;
}

function percentile(sorted: number[], p: number): number {
  return sorted.length ? sorted[Math.min(Math.floor(sorted.length * p), sorted.length - 1)]! : 0;
}

export function latencyByTool(rows: Array<{ name: string | null; ms: number }>): LatencyRow[] {
  const by = new Map<string, number[]>();
  for (const r of rows) {
    const k = r.name ?? "unknown";
    let list = by.get(k);
    if (!list) by.set(k, (list = []));
    list.push(r.ms);
  }
  return [...by.entries()]
    .map(([tool, v]) => {
      v.sort((a, b) => a - b);
      return { tool, p50: percentile(v, 0.5), p95: percentile(v, 0.95), max: v[v.length - 1] ?? 0, n: v.length };
    })
    .sort((a, b) => b.n - a.n || a.tool.localeCompare(b.tool));
}

async function timed<T>(f: () => Promise<T>): Promise<{ ok: boolean; ms: number; value: T | null }> {
  const t = Date.now();
  try {
    const value = await f();
    return { ok: true, ms: Date.now() - t, value };
  } catch {
    return { ok: false, ms: Date.now() - t, value: null };
  }
}

export async function signingKey(db: D1Database, cfg: Config): Promise<OverviewData["signingKey"]> {
  if (cfg.oauthSigningJwk) {
    try {
      return { from: "secret", kid: (JSON.parse(cfg.oauthSigningJwk) as { kid?: string }).kid ?? null, created_at: null };
    } catch {
      return { from: "secret", kid: null, created_at: null };
    }
  }
  const k = await one<{ kid: string; created_at: string }>(db, "SELECT kid, created_at FROM oauth_keys ORDER BY created_at ASC, kid ASC LIMIT 1");
  return k ? { from: "database", kid: k.kid, created_at: k.created_at } : { from: "none", kid: null, created_at: null };
}

export async function overview(env: Env, cfg: Config, tenant = "", now = Date.now()): Promise<OverviewData> {
  const db = env.DB;
  const nowIso = new Date(now).toISOString();
  const week = isoAgo(now, WINDOW_DAYS * DAY);
  const stripStart = new Date(now - (STRIP_DAYS - 1) * DAY).toISOString().slice(0, 10);
  const ev = scope("subject", tenant);
  const own = scope("owner", tenant);
  const mem = scope("handle", tenant);
  const show = shownBy(tenant);

  const database = await timed(() => db.prepare("SELECT 1 AS ok").first());
  const store = blobStore(env);
  const storage = await timed(() => store.ping());
  const files = await one<{ n: number; b: number }>(db, `SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM attachments WHERE state = 'ready'${own.sql}`, ...own.binds);
  const counts = await one<{ packets: number; members: number; admins: number; connected: number }>(
    db,
    `SELECT (SELECT COUNT(*) FROM packets WHERE revoked_at IS NULL AND expires_at > ?${own.sql}) AS packets,
            (SELECT COUNT(*) FROM members WHERE 1 = 1${mem.sql}) AS members,
            (SELECT COUNT(*) FROM admin_members WHERE 1 = 1${mem.sql}) AS admins,
            (SELECT COUNT(*) FROM (SELECT DISTINCT subject, client_id FROM oauth_refresh_tokens WHERE revoked_at IS NULL AND expires_at > ?${ev.sql})) AS connected`,
    nowIso,
    ...own.binds,
    ...mem.binds,
    ...mem.binds,
    nowIso,
    ...ev.binds,
  );
  const lastCleanup = await one<EventRow>(db, "SELECT * FROM events WHERE kind = 'cleanup' ORDER BY id DESC LIMIT 1");

  const perDay = await all<{ d: string; n: number }>(
    db,
    `SELECT substr(ts, 1, 10) AS d, COUNT(*) AS n FROM events WHERE kind = 'tool' AND name = 'threadpacket_send' AND outcome = 'ok' AND ts >= ?${ev.sql} GROUP BY d`,
    stripStart,
    ...ev.binds,
  );
  const sendsOn = new Map(perDay.map((r) => [r.d, r.n]));
  const days = Array.from({ length: STRIP_DAYS }, (_, i) => {
    const date = new Date(now - (STRIP_DAYS - 1 - i) * DAY).toISOString().slice(0, 10);
    return { date, sends: sendsOn.get(date) ?? 0 };
  });
  const toolTotals = Object.fromEntries(
    (
      await all<{ name: string; n: number }>(
        db,
        `SELECT name, COUNT(*) AS n FROM events WHERE kind = 'tool' AND outcome = 'ok' AND ts >= ?${ev.sql} GROUP BY name`,
        stripStart,
        ...ev.binds,
      )
    ).map((r) => [r.name, r.n]),
  );

  const latency = latencyByTool(
    await all<{ name: string | null; ms: number }>(db, `SELECT name, ms FROM events WHERE kind = 'tool' AND ms IS NOT NULL AND ts >= ?${ev.sql} LIMIT 20000`, week, ...ev.binds),
  );
  const calls = await one<{ ok: number | null; failed: number | null }>(
    db,
    `SELECT SUM(outcome = 'ok') AS ok, SUM(outcome != 'ok') AS failed FROM events WHERE kind = 'tool' AND ts >= ?${ev.sql}`,
    week,
    ...ev.binds,
  );
  const rejected = await one<{ n: number; last: string | null }>(db, `SELECT COUNT(*) AS n, MAX(ts) AS last FROM events WHERE kind = 'auth' AND ts >= ?${ev.sql}`, week, ...ev.binds);
  const badSignIns = await one<{ n: number; last: string | null }>(
    db,
    `SELECT COUNT(*) AS n, MAX(ts) AS last FROM events WHERE kind = 'sign_in' AND outcome = 'bad_code' AND ts >= ?${ev.sql}`,
    week,
    ...ev.binds,
  );
  const mh = scope("m.handle", tenant);
  const perMember = (
    await all<{ handle: string; calls: number }>(
      db,
      `SELECT m.handle AS handle, COUNT(e.id) AS calls FROM members m
       LEFT JOIN events e ON e.subject = m.handle AND e.kind = 'tool' AND e.ts >= ?
     WHERE 1 = 1${mh.sql} GROUP BY m.handle ORDER BY calls DESC, m.handle`,
      week,
      ...mh.binds,
    )
  ).map((r) => ({ handle: show(r.handle) ?? r.handle, calls: r.calls }));
  const recent = (
    await all<EventRow>(
      db,
      `SELECT * FROM events WHERE kind IN ('tool', 'initialize', 'sign_in', 'auth', 'client_metadata')${ev.sql} ORDER BY id DESC LIMIT 25`,
      ...ev.binds,
    )
  ).map((e) => ({ ...e, subject: show(e.subject) }));

  return {
    now,
    database: { ok: database.ok, ms: database.ms },
    storage: { kind: store.name, ok: storage.ok, ms: storage.ms, files: files?.n ?? 0, bytes: files?.b ?? 0 },
    packetsLive: counts?.packets ?? 0,
    members: counts?.members ?? 0,
    admins: counts?.admins ?? 0,
    connected: counts?.connected ?? 0,
    signingKey: await signingKey(db, cfg),
    version: env.CF_VERSION_METADATA ?? null,
    lastCleanup,
    days,
    toolTotals,
    latency,
    calls: { ok: calls?.ok ?? 0, failed: calls?.failed ?? 0 },
    rejected: { n: rejected?.n ?? 0, last: rejected?.last ?? null },
    badSignIns: { n: badSignIns?.n ?? 0, last: badSignIns?.last ?? null },
    perMember,
    recent,
    clients: await clientsById(db),
  };
}

// ---- members ------------------------------------------------------------------------------------------------

export interface MemberRow {
  handle: string;
  created_at: string;
  admin: boolean;
  last_seen: string | null;
  last_sign_in: string | null;
  assistants: number;
  calls: number;
  sent: number;
  received: number;
}

export async function members(db: D1Database, tenant = "", now = Date.now()): Promise<{ rows: MemberRow[]; teamPackets: number }> {
  const nowIso = new Date(now).toISOString();
  const week = isoAgo(now, WINDOW_DAYS * DAY);
  const mh = realm("m.handle", tenant);
  const show = shownBy(tenant);
  const base = await all<{ handle: string; created_at: string; admin: number }>(
    db,
    `SELECT m.handle, m.created_at, a.handle IS NOT NULL AS admin FROM members m LEFT JOIN admin_members a ON a.handle = m.handle WHERE 1 = 1${mh.sql} ORDER BY m.handle`,
    ...mh.binds,
  );
  const map = async (sql: string, ...binds: unknown[]) => new Map((await all<{ k: string; v: string | number }>(db, sql, ...binds)).map((r) => [r.k, r.v]));
  const lastSeen = await map(`SELECT subject AS k, MAX(ts) AS v FROM events WHERE kind IN ${SEEN} AND subject IS NOT NULL GROUP BY subject`);
  const lastSignIn = await map("SELECT subject AS k, MAX(ts) AS v FROM events WHERE kind = 'sign_in' AND outcome = 'ok' AND subject IS NOT NULL GROUP BY subject");
  const assistants = await map(
    "SELECT subject AS k, COUNT(DISTINCT client_id) AS v FROM oauth_refresh_tokens WHERE revoked_at IS NULL AND expires_at > ? GROUP BY subject",
    nowIso,
  );
  const calls = await map("SELECT subject AS k, COUNT(*) AS v FROM events WHERE kind = 'tool' AND ts >= ? AND subject IS NOT NULL GROUP BY subject", week);
  const sent = await map("SELECT owner AS k, COUNT(*) AS v FROM packets WHERE revoked_at IS NULL AND expires_at > ? GROUP BY owner", nowIso);
  const received = await map(
    `SELECT recipient AS k, COUNT(*) AS v FROM packets
     WHERE revoked_at IS NULL AND expires_at > ? AND recipient IS NOT NULL AND recipient != owner AND recipient != '*' GROUP BY recipient`,
    nowIso,
  );
  const team = await one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM packets WHERE recipient = ? AND revoked_at IS NULL AND expires_at > ?", teamOf(tenant), nowIso);
  const n = (m: Map<string, string | number>, k: string) => Number(m.get(k) ?? 0);
  const s = (m: Map<string, string | number>, k: string) => (m.get(k) as string | undefined) ?? null;
  return {
    rows: base.map((b) => ({
      handle: show(b.handle) ?? b.handle,
      created_at: b.created_at,
      admin: !!b.admin,
      last_seen: s(lastSeen, b.handle),
      last_sign_in: s(lastSignIn, b.handle),
      assistants: n(assistants, b.handle),
      calls: n(calls, b.handle),
      sent: n(sent, b.handle),
      received: n(received, b.handle),
    })),
    teamPackets: team?.n ?? 0,
  };
}

// ---- assistants ---------------------------------------------------------------------------------------------

export interface AssistantRow {
  subject: string;
  client_id: string;
  client: ClientInfo | null;
  announced: { name: string; version: string | null } | null;
  first_seen: string | null;
  last_seen: string | null;
  calls: number;
  failed: number;
  /** A refresh token that still works, or an access token issued after the last revocation that may still work. */
  connected: boolean;
  refresh_until: string | null;
}

export interface AssistantsData {
  members: string[];
  rows: AssistantRow[];
  unused: ClientInfo[];
  rejected: Array<{ reason: string; n: number; last: string }>;
  badSignIns: Array<{ subject: string | null; n: number; last: string }>;
  clients: Map<string, ClientInfo>;
}

export async function assistants(db: D1Database, tenant = "", now = Date.now()): Promise<AssistantsData> {
  const nowIso = new Date(now).toISOString();
  const week = isoAgo(now, WINDOW_DAYS * DAY);
  const clients = await clientsById(db);
  const ev = scope("subject", tenant);
  const own = realm("subject", tenant);
  const mh = realm("handle", tenant);
  const show = shownBy(tenant);
  const memberList = (await all<{ handle: string }>(db, `SELECT handle FROM members WHERE 1 = 1${mh.sql} ORDER BY handle`, ...mh.binds)).map((r) => show(r.handle) ?? r.handle);
  const rows = new Map<string, AssistantRow>();
  const row = (subject: string, client_id: string): AssistantRow => {
    const k = pair(subject, client_id);
    let r = rows.get(k);
    if (!r) {
      r = { subject, client_id, client: clients.get(client_id) ?? null, announced: null, first_seen: null, last_seen: null, calls: 0, failed: 0, connected: false, refresh_until: null };
      rows.set(k, r);
    }
    return r;
  };

  for (const t of await all<{ subject: string; client_id: string; until: string }>(
    db,
    `SELECT subject, client_id, MAX(expires_at) AS until FROM oauth_refresh_tokens WHERE revoked_at IS NULL AND expires_at > ?${own.sql} GROUP BY subject, client_id`,
    nowIso,
    ...own.binds,
  )) {
    const r = row(t.subject, t.client_id);
    r.connected = true;
    r.refresh_until = t.until;
  }
  for (const e of await all<{ subject: string; client_id: string; first: string; last: string }>(
    db,
    `SELECT subject, client_id, MIN(ts) AS first, MAX(ts) AS last FROM events
     WHERE kind IN ${SEEN} AND subject IS NOT NULL AND client_id IS NOT NULL${own.sql} GROUP BY subject, client_id`,
    ...own.binds,
  )) {
    const r = row(e.subject, e.client_id);
    r.first_seen = e.first;
    r.last_seen = e.last;
  }
  for (const c of await all<{ subject: string; client_id: string; n: number; failed: number }>(
    db,
    `SELECT subject, client_id, COUNT(*) AS n, SUM(outcome != 'ok') AS failed FROM events
     WHERE kind = 'tool' AND ts >= ? AND subject IS NOT NULL AND client_id IS NOT NULL${own.sql} GROUP BY subject, client_id`,
    week,
    ...own.binds,
  )) {
    const r = row(c.subject, c.client_id);
    r.calls = c.n;
    r.failed = c.failed ?? 0;
  }
  // SQLite returns the other columns from the row that holds MAX(ts): the latest initialize.
  for (const a of await all<{ subject: string; client_id: string; name: string | null; detail: string | null; at: string }>(
    db,
    `SELECT subject, client_id, name, detail, MAX(ts) AS at FROM events
     WHERE kind = 'initialize' AND subject IS NOT NULL AND client_id IS NOT NULL${own.sql} GROUP BY subject, client_id`,
    ...own.binds,
  )) {
    const version = detailOf(a).version;
    row(a.subject, a.client_id).announced = { name: a.name ?? "unnamed", version: typeof version === "string" ? version : null };
  }
  // An access token lives 8 hours. One issued after the last revocation may still work without a refresh token.
  const revoked = new Map(
    (await all<{ subject: string; client_id: string; revoked_at: string }>(db, "SELECT subject, client_id, revoked_at FROM access_revocations")).map((r) => [
      pair(r.subject, r.client_id),
      r.revoked_at,
    ]),
  );
  for (const t of await all<{ subject: string; client_id: string; at: string }>(
    db,
    `SELECT subject, client_id, MAX(ts) AS at FROM events WHERE kind = 'token' AND ts >= ? AND subject IS NOT NULL${own.sql} GROUP BY subject, client_id`,
    isoAgo(now, ACCESS_TOKEN_MS),
    ...own.binds,
  )) {
    const r = rows.get(pair(t.subject, t.client_id));
    if (!r || r.connected) continue;
    const cut = [revoked.get(pair(t.subject, t.client_id)), revoked.get(pair(t.subject, "*"))].filter(Boolean).sort().pop();
    if (!cut || t.at > cut) r.connected = true;
  }

  // Registrations nobody used are the operator's concern; a tenant admin does not see other tenants' clients.
  const unused = tenant ? [] : [...clients.values()].filter((c) => !c.last_used_at).sort((a, b) => b.created_at.localeCompare(a.created_at));
  const rejected = await all<{ reason: string; n: number; last: string }>(
    db,
    `SELECT name AS reason, COUNT(*) AS n, MAX(ts) AS last FROM events WHERE kind = 'auth' AND ts >= ?${ev.sql} GROUP BY name ORDER BY n DESC LIMIT 20`,
    week,
    ...ev.binds,
  );
  const badSignIns = (
    await all<{ subject: string | null; n: number; last: string }>(
      db,
      `SELECT subject, COUNT(*) AS n, MAX(ts) AS last FROM events WHERE kind = 'sign_in' AND outcome = 'bad_code' AND ts >= ?${ev.sql} GROUP BY subject ORDER BY n DESC LIMIT 20`,
      week,
      ...ev.binds,
    )
  ).map((r) => ({ ...r, subject: show(r.subject) }));
  const sorted = [...rows.values()]
    .map((r) => ({ ...r, subject: show(r.subject) ?? r.subject }))
    .sort((a, b) => a.subject.localeCompare(b.subject) || Number(b.connected) - Number(a.connected) || (b.last_seen ?? "").localeCompare(a.last_seen ?? ""));
  return { members: memberList, rows: sorted, unused, rejected, badSignIns, clients };
}

// ---- ops ----------------------------------------------------------------------------------------------------

export interface OpsData {
  now: number;
  version: WorkerVersionMetadata | null;
  migrations: Array<{ name: string; applied_at: string }> | null;
  files: Array<{ state: string; n: number; b: number }>;
  counts: Record<string, number>;
  oldestEvent: string | null;
  cleanups: EventRow[];
  problems: EventRow[];
  audit: EventRow[];
  signingKey: OverviewData["signingKey"];
  clients: Map<string, ClientInfo>;
  update: UpdateState;
}

export async function ops(env: Env, cfg: Config, now = Date.now()): Promise<OpsData> {
  const db = env.DB;
  const nowIso = new Date(now).toISOString();
  let migrations: OpsData["migrations"] = null;
  try {
    migrations = await all<{ name: string; applied_at: string }>(db, "SELECT name, applied_at FROM d1_migrations ORDER BY id");
  } catch {
    // Applied by another tool, or a database without the migrations table.
  }
  const counts =
    (await one<Record<string, number>>(
      db,
      `SELECT (SELECT COUNT(*) FROM packets) AS packets,
              (SELECT COUNT(*) FROM packets WHERE revoked_at IS NULL AND expires_at > ?) AS packets_live,
              (SELECT COUNT(*) FROM tickets WHERE used_at IS NULL AND expires_at > ?) AS tickets_live,
              (SELECT COUNT(*) FROM members) AS members,
              (SELECT COUNT(*) FROM admin_members) AS admins,
              (SELECT COUNT(*) FROM member_sessions WHERE expires_at > ?) AS sessions,
              (SELECT COUNT(*) FROM oauth_clients) AS clients,
              (SELECT COUNT(*) FROM oauth_refresh_tokens WHERE revoked_at IS NULL AND expires_at > ?) AS refresh_live,
              (SELECT COUNT(*) FROM access_revocations) AS revocations,
              (SELECT COUNT(*) FROM events) AS events`,
      nowIso,
      nowIso,
      nowIso,
      nowIso,
    )) ?? {};
  return {
    now,
    version: env.CF_VERSION_METADATA ?? null,
    update: await updateState(env),
    migrations,
    files: await all<{ state: string; n: number; b: number }>(db, "SELECT state, COUNT(*) AS n, COALESCE(SUM(size), 0) AS b FROM attachments GROUP BY state ORDER BY state"),
    counts,
    oldestEvent: (await one<{ ts: string | null }>(db, "SELECT MIN(ts) AS ts FROM events"))?.ts ?? null,
    cleanups: await all<EventRow>(db, "SELECT * FROM events WHERE kind = 'cleanup' ORDER BY id DESC LIMIT 10"),
    problems: await all<EventRow>(db, "SELECT * FROM events WHERE outcome NOT IN ('ok', 'backlog') ORDER BY id DESC LIMIT 30"),
    audit: await all<EventRow>(db, "SELECT * FROM events WHERE kind = 'console' ORDER BY id DESC LIMIT 20"),
    signingKey: await signingKey(db, cfg),
    clients: await clientsById(db),
  };
}

// ---- control center ---------------------------------------------------------------------------------------

export interface TenantRow {
  slug: string;
  name: string;
  created_at: string;
  /** Marked internal by the operator: listed, but left out of the outside counts. */
  internal: boolean;
  members: number;
  packets_live: number;
  reads_7d: number;
  last_seen: string | null;
}

/** Sign-up funnel over 28 days: page views (not people), then the outside teams created and how far each got. */
export interface FunnelData {
  homeViews: number;
  joinViews: number;
  teams: number;
  connected: number;
  sent: number;
  read: number;
}

/**
 * Invitations of new people in outside teams over 28 days: the people invited, those of them who opened their
 * link, and of those, who then opened a packet sent to them in the browser and who connected an assistant. Each
 * row is part of the row above. preAssistant counts packets that outside people received and opened in the browser
 * in 28 days before any assistant of theirs connected (within the 30 days of records), and those people.
 */
export interface InviteData {
  invited: number;
  opened: number;
  readInBrowser: number;
  connected: number;
  preAssistant: { packets: number; people: number };
}

/** Page views of the public pages (src/store/pageviews.ts). */
export interface WebData {
  views7d: number;
  views28d: number;
  pages: Array<{ path: string; d7: number; d28: number }>;
  /** Where visits came from in 28 days, this site's own links left out. "" is no referring site and no tag. */
  sources: Array<{ source: string; n: number }>;
  countries: Array<{ country: string; n: number }>;
  days: Array<{ date: string; views: number }>;
}

export interface WeekRow {
  /** The Monday the week starts on. */
  week: string;
  views: number;
  joins: number;
  sends: number;
  reads: number;
  /** Users in the 7 days to the week's last kept day, or null when no total was kept that week. */
  users: number | null;
}

export interface ControlCenterData {
  now: number;
  tenants: TenantRow[];
  /** Outside teams and their members; internal teams are counted apart. */
  totals: { tenants: number; members: number; internal: number };
  /** The KPI: distinct outside identities that read a packet (threadpacket_read ok). */
  users: { d7: number; d28: number };
  activity: { sends_7d: number; reads_7d: number; round_trips_7d: number };
  instances: { d7: number; d28: number; byVersion: Array<{ version: string; n: number }>; byMembers: Array<{ members: string; n: number }> };
  deployClicks30d: number;
  assistants: Array<{ name: string; n: number }>;
  days: Array<{ date: string; sends: number; reads: number }>;
  web: WebData;
  funnel: FunnelData;
  invites: InviteData;
  weeks: WeekRow[];
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const WEEKS = 12;

async function webData(db: D1Database, now: number): Promise<WebData> {
  const d7 = dayOf(now - 6 * DAY);
  const d28 = dayOf(now - 27 * DAY);
  const stripStart = dayOf(now - (STRIP_DAYS - 1) * DAY);
  const rows = await all<{ day: string; path: string; source: string; country: string; n: number }>(
    db,
    "SELECT day, path, source, country, n FROM page_views WHERE day >= ?",
    d28,
  );
  const pages = new Map<string, { d7: number; d28: number }>();
  const sources = new Map<string, number>();
  const countries = new Map<string, number>();
  const perDay = new Map<string, number>();
  let views7d = 0;
  let views28d = 0;
  for (const r of rows) {
    const p = pages.get(r.path) ?? { d7: 0, d28: 0 };
    p.d28 += r.n;
    views28d += r.n;
    if (r.day >= d7) {
      p.d7 += r.n;
      views7d += r.n;
    }
    pages.set(r.path, p);
    if (r.source !== "self") sources.set(r.source, (sources.get(r.source) ?? 0) + r.n);
    if (r.country) countries.set(r.country, (countries.get(r.country) ?? 0) + r.n);
    if (r.day >= stripStart) perDay.set(r.day, (perDay.get(r.day) ?? 0) + r.n);
  }
  const top = (m: Map<string, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n);
  return {
    views7d,
    views28d,
    pages: [...pages.entries()].map(([path, v]) => ({ path, ...v })).sort((a, b) => b.d28 - a.d28 || a.path.localeCompare(b.path)),
    sources: top(sources, 12).map(([source, n]) => ({ source, n })),
    countries: top(countries, 8).map(([country, n]) => ({ country, n })),
    days: Array.from({ length: STRIP_DAYS }, (_, i) => {
      const date = dayOf(now - (STRIP_DAYS - 1 - i) * DAY);
      return { date, views: perDay.get(date) ?? 0 };
    }),
  };
}

async function funnelData(db: D1Database, pages: WebData["pages"], now: number): Promise<FunnelData> {
  const views = (path: string) => pages.find((p) => p.path === path)?.d28 ?? 0;
  const inTeam = "e.subject >= t.slug || '/' AND e.subject < t.slug || '0'";
  const tool = (name: string) => `EXISTS (SELECT 1 FROM events e WHERE e.kind = 'tool' AND e.name = '${name}' AND e.outcome = 'ok' AND ${inTeam})`;
  const t = await one<{ teams: number; connected: number | null; sent: number | null; was_read: number | null }>(
    db,
    `SELECT COUNT(*) AS teams,
       SUM(EXISTS (SELECT 1 FROM events e WHERE e.kind IN ('initialize', 'token') AND ${inTeam})) AS connected,
       SUM(${tool("threadpacket_send")}) AS sent,
       SUM(${tool("threadpacket_read")}) AS was_read
     FROM tenants t WHERE t.internal = 0 AND t.created_at >= ?`,
    dayOf(now - 27 * DAY),
  );
  return {
    homeViews: views("/") + views("/use-cases"),
    joinViews: views("/join"),
    teams: t?.teams ?? 0,
    connected: t?.connected ?? 0,
    sent: t?.sent ?? 0,
    read: t?.was_read ?? 0,
  };
}

async function inviteData(db: D1Database, now: number): Promise<InviteData> {
  const since = isoAgo(now, 28 * DAY);
  // New people invited in the window: each invite event names its invitee.
  const invited = `SELECT json_extract(e.detail, '$.invitee') AS invitee FROM events e
    WHERE e.kind = 'console' AND e.name = 'invite' AND e.outcome = 'ok' AND e.ts >= ? AND ${outsideWhere("e.subject")}`;
  const receivedOpen = (alias: string) => `${alias}.kind = 'packets' AND ${alias}.name = 'open' AND ${alias}.outcome = 'ok' AND json_extract(${alias}.detail, '$.received') = 1`;
  const assistant = (alias: string) => `${alias}.kind IN ('initialize', 'token')`;
  const preAssistant = `${receivedOpen("p")} AND p.ts >= ? AND ${outsideWhere("p.subject")}
    AND NOT EXISTS (SELECT 1 FROM events a WHERE ${assistant("a")} AND a.subject = p.subject AND a.ts < p.ts)`;
  const r = await one<{ invited: number; opened: number; read_in_browser: number; connected: number; packets: number; people: number }>(
    db,
    `WITH invited AS (${invited}),
          opened AS (SELECT o.subject, MIN(o.ts) AS ts FROM events o
                     WHERE o.kind = 'console' AND o.name = 'invite_open' AND o.outcome = 'ok' AND o.ts >= ? AND o.subject IN (SELECT invitee FROM invited)
                     GROUP BY o.subject)
     SELECT (SELECT COUNT(DISTINCT invitee) FROM invited) AS invited,
            (SELECT COUNT(*) FROM opened) AS opened,
            (SELECT COUNT(*) FROM opened o WHERE EXISTS (SELECT 1 FROM events p WHERE ${receivedOpen("p")} AND p.subject = o.subject AND p.ts >= o.ts)) AS read_in_browser,
            (SELECT COUNT(*) FROM opened o WHERE EXISTS (SELECT 1 FROM events a WHERE ${assistant("a")} AND a.subject = o.subject AND a.ts >= o.ts)) AS connected,
            (SELECT COUNT(DISTINCT json_extract(p.detail, '$.packet')) FROM events p WHERE ${preAssistant}) AS packets,
            (SELECT COUNT(DISTINCT p.subject) FROM events p WHERE ${preAssistant}) AS people`,
    since,
    since,
    since,
    since,
  );
  return {
    invited: r?.invited ?? 0,
    opened: r?.opened ?? 0,
    readInBrowser: r?.read_in_browser ?? 0,
    connected: r?.connected ?? 0,
    preAssistant: { packets: r?.packets ?? 0, people: r?.people ?? 0 },
  };
}

/** The last 12 weeks from the daily totals (src/store/totals.ts) and page views, from the first week with a count above 0. */
async function weekRows(db: D1Database, now: number): Promise<WeekRow[]> {
  const monday = dayOf(now - ((new Date(now).getUTCDay() + 6) % 7) * DAY);
  const mondayMs = Date.parse(monday);
  const starts = Array.from({ length: WEEKS }, (_, i) => dayOf(mondayMs - (WEEKS - 1 - i) * 7 * DAY));
  const first = starts[0]!;
  const totals = await all<{ day: string; metric: string; n: number }>(db, "SELECT day, metric, n FROM daily_totals WHERE day >= ?", first);
  const views = await all<{ day: string; n: number }>(db, "SELECT day, SUM(n) AS n FROM page_views WHERE day >= ? GROUP BY day", first);
  const weekOf = (day: string) => starts.filter((s) => s <= day).pop()!;
  const rows = new Map(starts.map((week) => [week, { week, views: 0, joins: 0, sends: 0, reads: 0, users: null as number | null, usersDay: "" }]));
  for (const v of views) rows.get(weekOf(v.day))!.views += v.n;
  for (const t of totals) {
    const r = rows.get(weekOf(t.day))!;
    if (t.metric === "joins") r.joins += t.n;
    else if (t.metric === "sends") r.sends += t.n;
    else if (t.metric === "reads") r.reads += t.n;
    else if (t.metric === "users_7d" && t.day > r.usersDay) {
      r.users = t.n;
      r.usersDay = t.day;
    }
  }
  const list = [...rows.values()].map(({ usersDay: _, ...r }) => r);
  const from = list.findIndex((r) => r.views || r.joins || r.sends || r.reads || r.users);
  return from === -1 ? [] : list.slice(from);
}

/**
 * The operator's view of the whole project: every tenant, the users KPI, visits and the sign-up funnel, weekly
 * history, instances in the wild, Deploy clicks. Activity counts cover outside teams only (outsideWhere).
 */
export async function controlCenter(db: D1Database, now = Date.now()): Promise<ControlCenterData> {
  const nowIso = new Date(now).toISOString();
  const d7 = isoAgo(now, 7 * DAY);
  const d28 = isoAgo(now, 28 * DAY);
  const d30 = isoAgo(now, 30 * DAY);
  const stripStart = new Date(now - (STRIP_DAYS - 1) * DAY).toISOString().slice(0, 10);
  const out = outsideWhere("subject");
  const tenants = (
    await all<Omit<TenantRow, "internal"> & { internal: number }>(
      db,
      `SELECT t.slug, t.name, t.created_at, t.internal,
       (SELECT COUNT(*) FROM members m WHERE m.handle >= t.slug || '/' AND m.handle < t.slug || '0') AS members,
       (SELECT COUNT(*) FROM packets p WHERE p.owner >= t.slug || '/' AND p.owner < t.slug || '0' AND p.revoked_at IS NULL AND p.expires_at > ?) AS packets_live,
       (SELECT COUNT(*) FROM events e WHERE e.kind = 'tool' AND e.name = 'threadpacket_read' AND e.outcome = 'ok' AND ts >= ? AND e.subject >= t.slug || '/' AND e.subject < t.slug || '0') AS reads_7d,
       (SELECT MAX(e.ts) FROM events e WHERE e.subject >= t.slug || '/' AND e.subject < t.slug || '0') AS last_seen
     FROM tenants t ORDER BY last_seen DESC, t.created_at DESC`,
      nowIso,
      d7,
    )
  ).map((t) => ({ ...t, internal: !!t.internal }));
  const totals = await one<{ tenants: number; members: number; internal: number }>(
    db,
    `SELECT (SELECT COUNT(*) FROM tenants WHERE internal = 0) AS tenants,
            (SELECT COUNT(*) FROM members WHERE ${outsideWhere("handle")}) AS members,
            (SELECT COUNT(*) FROM tenants WHERE internal = 1) AS internal`,
  );
  const reads = `kind = 'tool' AND name = 'threadpacket_read' AND outcome = 'ok' AND ${out}`;
  const sends = `kind = 'tool' AND name = 'threadpacket_send' AND outcome = 'ok' AND ${out}`;
  const users = await one<{ d7: number; d28: number }>(
    db,
    `SELECT (SELECT COUNT(DISTINCT subject) FROM events WHERE ${reads} AND ts >= ?) AS d7,
            (SELECT COUNT(DISTINCT subject) FROM events WHERE ${reads} AND ts >= ?) AS d28`,
    d7,
    d28,
  );
  const activity = await one<{ sends_7d: number; reads_7d: number; round_trips_7d: number }>(
    db,
    `SELECT (SELECT COUNT(*) FROM events WHERE ${sends} AND ts >= ?) AS sends_7d,
            (SELECT COUNT(*) FROM events WHERE ${reads} AND ts >= ?) AS reads_7d,
            (SELECT COUNT(*) FROM (SELECT DISTINCT subject FROM events WHERE ${reads} AND ts >= ?
                                   AND subject IN (SELECT subject FROM events WHERE ${sends} AND ts >= ?))) AS round_trips_7d`,
    d7,
    d7,
    d7,
    d7,
  );
  const inst = await one<{ d7: number; d28: number }>(
    db,
    "SELECT (SELECT COUNT(*) FROM instances_seen WHERE last_seen >= ?) AS d7, (SELECT COUNT(*) FROM instances_seen WHERE last_seen >= ?) AS d28",
    d7,
    d28,
  );
  const byVersion = await all<{ version: string; n: number }>(db, "SELECT version, COUNT(*) AS n FROM instances_seen WHERE last_seen >= ? GROUP BY version ORDER BY n DESC", d28);
  const byMembers = await all<{ members: string; n: number }>(db, "SELECT members, COUNT(*) AS n FROM instances_seen WHERE last_seen >= ? GROUP BY members ORDER BY members", d28);
  const clicks = await one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM events WHERE kind = 'visit' AND name = 'deploy' AND ts >= ?", d30);
  const assistantsSeen = await all<{ name: string; n: number }>(
    db,
    `SELECT name, COUNT(DISTINCT subject) AS n FROM events WHERE kind = 'initialize' AND ts >= ? AND name IS NOT NULL AND ${out} GROUP BY name ORDER BY n DESC LIMIT 12`,
    d28,
  );
  const perDay = await all<{ d: string; name: string; n: number }>(
    db,
    `SELECT substr(ts, 1, 10) AS d, name, COUNT(*) AS n FROM events WHERE kind = 'tool' AND name IN ('threadpacket_send', 'threadpacket_read') AND outcome = 'ok' AND ts >= ? AND ${out} GROUP BY d, name`,
    stripStart,
  );
  const days = Array.from({ length: STRIP_DAYS }, (_, i) => {
    const date = new Date(now - (STRIP_DAYS - 1 - i) * DAY).toISOString().slice(0, 10);
    const on = (name: string) => perDay.find((r) => r.d === date && r.name === name)?.n ?? 0;
    return { date, sends: on("threadpacket_send"), reads: on("threadpacket_read") };
  });
  const web = await webData(db, now);
  return {
    now,
    tenants,
    totals: { tenants: totals?.tenants ?? 0, members: totals?.members ?? 0, internal: totals?.internal ?? 0 },
    users: { d7: users?.d7 ?? 0, d28: users?.d28 ?? 0 },
    activity: { sends_7d: activity?.sends_7d ?? 0, reads_7d: activity?.reads_7d ?? 0, round_trips_7d: activity?.round_trips_7d ?? 0 },
    instances: { d7: inst?.d7 ?? 0, d28: inst?.d28 ?? 0, byVersion, byMembers },
    deployClicks30d: clicks?.n ?? 0,
    assistants: assistantsSeen,
    days,
    web,
    funnel: await funnelData(db, web.pages, now),
    invites: await inviteData(db, now),
    weeks: await weekRows(db, now),
  };
}

/** The public counters at /stats: numbers only, no tenant or member names, outside teams only. */
export async function publicStats(db: D1Database, now = Date.now()): Promise<Record<string, number | string>> {
  const c = await controlCenter(db, now);
  return {
    as_of: new Date(now).toISOString(),
    teams: c.totals.tenants,
    members: c.totals.members,
    users_7d: c.users.d7,
    users_28d: c.users.d28,
    packets_sent_7d: c.activity.sends_7d,
    packets_read_7d: c.activity.reads_7d,
    people_with_round_trip_7d: c.activity.round_trips_7d,
    private_instances_7d: c.instances.d7,
    private_instances_28d: c.instances.d28,
    deploy_clicks_30d: c.deployClicks30d,
  };
}

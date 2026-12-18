// Writes that must not half-happen go through db.batch (one D1 transaction). The CHECKs in 0033 (points >= 0,
// changes <= 1) fail the whole batch so it rolls back
import { MILU_FLOOR, MILU_START } from './milu_core.ts';

export interface MiluEvent {
  event_id: number;
  tournament_slug: string;
  name: string;
  starts_ms: number;
  ends_ms: number;
  main_phases: string[];
  operators: string[];
  delay_s: number;
  state: string;
  created_by: string;
  created_at: string;
  sync_ms: number;
  lock_ms: number;
  note: string;
}

export interface MiluSet {
  set_id: string;
  event_id: number;
  phase_id: string;
  round_text: string;
  stream: string;
  qpos: number | null;
  e1: string; e2: string;
  u1: string; u2: string;
  n1: string; n2: string;
  p1: number | null;
  state: 'queued' | 'live' | 'settled' | 'void';
  start_ms: number | null;
  start_src: string;
  deadline_ms: number | null;
  close_ms: number | null;
  winner: number | null;
  score: string;
  season: string;
  settled_ms: number | null;
  updated_ms: number;
}

export interface MiluBet {
  set_id: string; uid: string; side: 1 | 2; amount: number; cap: number; changes: number; ts_ms: number;
  payout: number | null; delta: number | null; rating_after: number | null;
}

export interface MiluRating { season: string; uid: string; rating: number; peak: number; n: number; hits: number }

export type BetResult = 'ok' | 'same' | 'no_points' | 'changed_already' | 'failed';

type Row = Record<string, unknown>;
const IN_CHUNK = 90;   // D1 allows 100 bound parameters per statement

function toEvent(r: Row): MiluEvent {
  const arr = (v: unknown): string[] => { try { const a = JSON.parse(String(v || '[]')); return Array.isArray(a) ? a.map(String) : []; } catch (_) { return []; } };
  return {
    event_id: Number(r.event_id), tournament_slug: String(r.tournament_slug), name: String(r.name),
    starts_ms: Number(r.starts_ms), ends_ms: Number(r.ends_ms), main_phases: arr(r.main_phases), operators: arr(r.operators),
    delay_s: Number(r.delay_s), state: String(r.state), created_by: String(r.created_by), created_at: String(r.created_at),
    sync_ms: Number(r.sync_ms), lock_ms: Number(r.lock_ms), note: String(r.note || ''),
  };
}

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function toSet(r: Row): MiluSet {
  return {
    set_id: String(r.set_id), event_id: Number(r.event_id), phase_id: String(r.phase_id || ''), round_text: String(r.round_text || ''),
    stream: String(r.stream || ''), qpos: num(r.qpos),
    e1: String(r.e1 || ''), e2: String(r.e2 || ''), u1: String(r.u1 || ''), u2: String(r.u2 || ''), n1: String(r.n1 || ''), n2: String(r.n2 || ''),
    p1: num(r.p1), state: String(r.state) as MiluSet['state'], start_ms: num(r.start_ms), start_src: String(r.start_src || ''),
    deadline_ms: num(r.deadline_ms), close_ms: num(r.close_ms), winner: num(r.winner), score: String(r.score || ''),
    season: String(r.season || ''), settled_ms: num(r.settled_ms), updated_ms: Number(r.updated_ms),
  };
}

function toBet(r: Row): MiluBet {
  return {
    set_id: String(r.set_id), uid: String(r.uid), side: Number(r.side) as 1 | 2, amount: Number(r.amount), cap: Number(r.cap),
    changes: Number(r.changes), ts_ms: Number(r.ts_ms), payout: num(r.payout), delta: num(r.delta), rating_after: num(r.rating_after),
  };
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

const qs = (n: number) => new Array(n).fill('?').join(',');

export class MiluStore {
  private readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  async listEvents(): Promise<MiluEvent[]> {
    const r = await this.db.prepare('SELECT * FROM milu_events ORDER BY starts_ms DESC LIMIT 200').all();
    return (r.results || []).map((x) => toEvent(x as Row));
  }

  async activeEvents(now: number, marginMs = 12 * 3600 * 1000): Promise<MiluEvent[]> {
    const r = await this.db.prepare("SELECT * FROM milu_events WHERE state = 'active' AND starts_ms <= ? AND ends_ms >= ? ORDER BY starts_ms")
      .bind(now + marginMs, now - marginMs).all();
    return (r.results || []).map((x) => toEvent(x as Row));
  }

  async getEvent(id: number): Promise<MiluEvent | null> {
    const r = await this.db.prepare('SELECT * FROM milu_events WHERE event_id = ?').bind(id).first();
    return r ? toEvent(r as Row) : null;
  }

  async putEvent(e: Omit<MiluEvent, 'sync_ms' | 'lock_ms' | 'note'>): Promise<void> {
    await this.db.prepare(`INSERT INTO milu_events (event_id, tournament_slug, name, starts_ms, ends_ms, main_phases, operators, delay_s, state, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(event_id) DO UPDATE SET tournament_slug = excluded.tournament_slug, name = excluded.name, starts_ms = excluded.starts_ms,
        ends_ms = excluded.ends_ms, main_phases = excluded.main_phases, operators = excluded.operators, delay_s = excluded.delay_s, state = excluded.state`)
      .bind(e.event_id, e.tournament_slug, e.name, e.starts_ms, e.ends_ms, JSON.stringify(e.main_phases), JSON.stringify(e.operators),
        e.delay_s, e.state, e.created_by, e.created_at).run();
  }

  async lockEvent(id: number, now: number, ttlMs: number, minGapMs: number): Promise<boolean> {
    const r = await this.db.prepare('UPDATE milu_events SET lock_ms = ? WHERE event_id = ? AND lock_ms < ? AND sync_ms <= ?')
      .bind(now, id, now - ttlMs, now - minGapMs).run();
    return Number(r.meta.changes || 0) === 1;
  }

  // lockMs > 0 holds the lock to back off after a failed read
  async releaseEvent(id: number, syncMs: number, note: string, lockMs = 0): Promise<void> {
    await this.db.prepare('UPDATE milu_events SET lock_ms = ?, sync_ms = ?, note = ? WHERE event_id = ?').bind(lockMs, syncMs, note.slice(0, 200), id).run();
  }

  async listSets(eventId: number): Promise<MiluSet[]> {
    const r = await this.db.prepare('SELECT * FROM milu_sets WHERE event_id = ?').bind(eventId).all();
    return (r.results || []).map((x) => toSet(x as Row));
  }

  async getSet(id: string): Promise<MiluSet | null> {
    const r = await this.db.prepare('SELECT * FROM milu_sets WHERE set_id = ?').bind(id).first();
    return r ? toSet(r as Row) : null;
  }

  // Keeps a manual start and a settled or void state, which only the statements below write
  async upsertSets(rows: MiluSet[]): Promise<void> {
    if (!rows.length) return;
    const sql = `INSERT INTO milu_sets (set_id, event_id, phase_id, round_text, stream, qpos, e1, e2, u1, u2, n1, n2, p1, state, start_ms, start_src,
        deadline_ms, close_ms, winner, score, season, settled_ms, updated_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(set_id) DO UPDATE SET phase_id = excluded.phase_id, round_text = excluded.round_text, stream = excluded.stream, qpos = excluded.qpos,
        e1 = excluded.e1, e2 = excluded.e2, u1 = excluded.u1, u2 = excluded.u2, n1 = excluded.n1, n2 = excluded.n2,
        p1 = COALESCE(excluded.p1, milu_sets.p1),
        state = CASE WHEN milu_sets.state IN ('settled', 'void') THEN milu_sets.state ELSE excluded.state END,
        start_ms = CASE WHEN milu_sets.start_src = 'manual' THEN milu_sets.start_ms ELSE excluded.start_ms END,
        deadline_ms = CASE WHEN milu_sets.start_src = 'manual' THEN milu_sets.deadline_ms ELSE excluded.deadline_ms END,
        season = CASE WHEN milu_sets.start_src = 'manual' THEN milu_sets.season ELSE excluded.season END,
        start_src = CASE WHEN milu_sets.start_src = 'manual' THEN milu_sets.start_src ELSE excluded.start_src END,
        close_ms = COALESCE(milu_sets.close_ms, excluded.close_ms),
        score = CASE WHEN milu_sets.state IN ('settled', 'void') THEN milu_sets.score ELSE excluded.score END,
        updated_ms = excluded.updated_ms`;
    await this.db.batch(rows.map((s) => this.db.prepare(sql).bind(s.set_id, s.event_id, s.phase_id, s.round_text, s.stream, s.qpos, s.e1, s.e2, s.u1, s.u2,
      s.n1, s.n2, s.p1, s.state, s.start_ms, s.start_src, s.deadline_ms, s.close_ms, s.winner, s.score, s.season, s.settled_ms, s.updated_ms)));
  }

  async dropQueued(ids: string[]): Promise<void> {
    for (const c of chunks(ids, IN_CHUNK)) {
      await this.db.prepare(`DELETE FROM milu_sets WHERE state = 'queued' AND set_id IN (${qs(c.length)})
        AND NOT EXISTS (SELECT 1 FROM milu_bets b WHERE b.set_id = milu_sets.set_id)`).bind(...c).run();
    }
  }

  async manualStart(id: string, startMs: number, deadlineMs: number, season: string, now: number): Promise<boolean> {
    const r = await this.db.prepare(`UPDATE milu_sets SET state = 'live', start_ms = ?, deadline_ms = ?, season = ?, start_src = 'manual', updated_ms = ?
      WHERE set_id = ? AND state IN ('queued', 'live')`).bind(startMs, deadlineMs, season, now, id).run();
    return Number(r.meta.changes || 0) === 1;
  }

  async betsFor(setId: string): Promise<MiluBet[]> {
    const r = await this.db.prepare('SELECT * FROM milu_bets WHERE set_id = ?').bind(setId).all();
    return (r.results || []).map((x) => toBet(x as Row));
  }

  async myBets(uid: string, setIds: string[]): Promise<MiluBet[]> {
    const out: MiluBet[] = [];
    for (const c of chunks(setIds, IN_CHUNK)) {
      const r = await this.db.prepare(`SELECT * FROM milu_bets WHERE uid = ? AND set_id IN (${qs(c.length)})`).bind(uid, ...c).all();
      out.push(...(r.results || []).map((x) => toBet(x as Row)));
    }
    return out;
  }

  async pools(setIds: string[]): Promise<Map<string, { a: number; b: number; na: number; nb: number }>> {
    const m = new Map<string, { a: number; b: number; na: number; nb: number }>();
    for (const c of chunks(setIds, IN_CHUNK)) {
      const r = await this.db.prepare(`SELECT set_id, side, SUM(amount) AS t, COUNT(*) AS n FROM milu_bets WHERE set_id IN (${qs(c.length)}) GROUP BY set_id, side`)
        .bind(...c).all();
      for (const x of (r.results || []) as Row[]) {
        const k = String(x.set_id);
        const v = m.get(k) || { a: 0, b: 0, na: 0, nb: 0 };
        if (Number(x.side) === 1) { v.a = Number(x.t); v.na = Number(x.n); } else { v.b = Number(x.t); v.nb = Number(x.n); }
        m.set(k, v);
      }
    }
    return m;
  }

  async placeBet(uid: string, setId: string, eventId: number, side: 1 | 2, amount: number, cap: number, now: number): Promise<BetResult> {
    const prev = await this.db.prepare('SELECT * FROM milu_bets WHERE set_id = ? AND uid = ?').bind(setId, uid).first();
    const old = prev ? toBet(prev as Row) : null;
    if (old && old.side === side && old.amount === amount) return 'same';
    if (old && old.changes >= 1) return 'changed_already';
    const diff = amount - (old ? old.amount : 0);
    const stmts = [
      this.db.prepare('UPDATE milu_wallets SET points = points - ?, updated_ms = ? WHERE uid = ?').bind(diff, now, uid),
      // A change racing another pushes changes to 2 and a second new bet hits the primary key, so both roll back
      old
        ? this.db.prepare('UPDATE milu_bets SET side = ?, amount = ?, cap = ?, changes = changes + 1, ts_ms = ? WHERE set_id = ? AND uid = ?')
          .bind(side, amount, cap, now, setId, uid)
        : this.db.prepare('INSERT INTO milu_bets (set_id, uid, side, amount, cap, changes, ts_ms) VALUES (?, ?, ?, ?, ?, 0, ?)').bind(setId, uid, side, amount, cap, now),
      this.db.prepare('INSERT INTO milu_ledger (uid, ts_ms, kind, amount, set_id, event_id) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(uid, now, old ? 'rebet' : 'bet', -diff, setId, eventId),
    ];
    try {
      await this.db.batch(stmts);
      return 'ok';
    } catch (_) {
      const again = await this.db.prepare('SELECT changes FROM milu_bets WHERE set_id = ? AND uid = ?').bind(setId, uid).first() as Row | null;
      if (again && (!old || Number(again.changes) >= 1)) return 'changed_already';
      const w = await this.getWallet(uid);
      if (!w || w.points < diff) return 'no_points';
      return 'failed';
    }
  }

  // Ratings update as rating + delta so two sets settling at once keep both changes
  async settle(set: MiluSet, winner: 1 | 2 | null, score: string, refund: boolean, pool: { a: number; b: number },
    deltas: { uid: string; delta: number; after: number }[], now: number, ts: string): Promise<void> {
    const id = set.set_id;
    const kind = refund ? 'refund' : 'payout';
    const stmts: D1PreparedStatement[] = [
      this.db.prepare(`UPDATE milu_sets SET state = ?, winner = ?, score = ?, settled_ms = ?, updated_ms = ? WHERE set_id = ?`)
        .bind(winner === null ? 'void' : 'settled', winner, score, now, now, id),
      refund || winner === null
        ? this.db.prepare('UPDATE milu_bets SET payout = amount, delta = NULL, rating_after = NULL WHERE set_id = ?').bind(id)
        : this.db.prepare('UPDATE milu_bets SET payout = CASE WHEN side = ? THEN CAST((amount * ?) / ? AS INTEGER) ELSE 0 END WHERE set_id = ?')
          .bind(winner, pool.a + pool.b, winner === 1 ? pool.a : pool.b, id),
    ];
    for (const c of chunks(deltas, 19)) {
      const caseD = c.map(() => 'WHEN ? THEN ?').join(' ');
      stmts.push(this.db.prepare(`UPDATE milu_bets SET delta = CASE uid ${caseD} END, rating_after = CASE uid ${caseD} END
        WHERE set_id = ? AND uid IN (${qs(c.length)})`)
        .bind(...c.flatMap((d) => [d.uid, d.delta]), ...c.flatMap((d) => [d.uid, d.after]), id, ...c.map((d) => d.uid)));
    }
    stmts.push(
      this.db.prepare(`UPDATE milu_wallets SET points = points + COALESCE((SELECT b.payout FROM milu_bets b WHERE b.set_id = ? AND b.uid = milu_wallets.uid), 0),
        updated_ms = ? WHERE uid IN (SELECT uid FROM milu_bets WHERE set_id = ? AND payout > 0)`).bind(id, now, id),
      this.db.prepare(`INSERT INTO milu_ledger (uid, ts_ms, kind, amount, set_id, event_id)
        SELECT uid, ?, ?, payout, set_id, ? FROM milu_bets WHERE set_id = ? AND payout > 0`).bind(now, kind, set.event_id, id),
    );
    if (deltas.length && winner !== null) {
      stmts.push(
        this.db.prepare(`INSERT OR IGNORE INTO milu_ratings (season, uid, rating, peak, n, hits, updated_ms)
          SELECT ?, uid, ?, ?, 0, 0, ? FROM milu_bets WHERE set_id = ? AND delta IS NOT NULL`).bind(set.season, MILU_START, MILU_START, now, id),
        this.db.prepare(`UPDATE milu_ratings SET rating = MAX(?, rating + d.delta), peak = MAX(peak, MAX(?, rating + d.delta)),
          n = n + 1, hits = hits + d.hit, updated_ms = ?
          FROM (SELECT uid, delta, CASE WHEN side = ? THEN 1 ELSE 0 END AS hit FROM milu_bets WHERE set_id = ? AND delta IS NOT NULL) AS d
          WHERE milu_ratings.season = ? AND milu_ratings.uid = d.uid`).bind(MILU_FLOOR, MILU_FLOOR, now, winner, id, set.season),
        this.db.prepare(`INSERT OR IGNORE INTO milu_titles (uid, season, ts)
          SELECT uid, season, ? FROM milu_ratings WHERE season = ? AND rating >= 2000 AND uid IN (SELECT uid FROM milu_bets WHERE set_id = ?)`)
          .bind(ts, set.season, id),
      );
    }
    await this.db.batch(stmts);
  }

  // Points come back but not below 0 (spent payouts are not chased). A title once earned stays
  async unsettle(set: MiluSet, now: number): Promise<void> {
    const id = set.set_id;
    const stmts: D1PreparedStatement[] = [
      this.db.prepare(`INSERT INTO milu_ledger (uid, ts_ms, kind, amount, set_id, event_id)
        SELECT uid, ?, 'undo', -payout, set_id, ? FROM milu_bets WHERE set_id = ? AND payout > 0`).bind(now, set.event_id, id),
      this.db.prepare(`UPDATE milu_wallets SET points = MAX(0, points - COALESCE((SELECT b.payout FROM milu_bets b WHERE b.set_id = ? AND b.uid = milu_wallets.uid), 0)),
        updated_ms = ? WHERE uid IN (SELECT uid FROM milu_bets WHERE set_id = ? AND payout > 0)`).bind(id, now, id),
    ];
    if (set.state === 'settled' && set.winner) {
      stmts.push(this.db.prepare(`UPDATE milu_ratings SET rating = MAX(?, rating - d.delta), n = MAX(0, n - 1), hits = MAX(0, hits - d.hit), updated_ms = ?
        FROM (SELECT uid, delta, CASE WHEN side = ? THEN 1 ELSE 0 END AS hit FROM milu_bets WHERE set_id = ? AND delta IS NOT NULL) AS d
        WHERE milu_ratings.season = ? AND milu_ratings.uid = d.uid`).bind(MILU_FLOOR, now, set.winner, id, set.season));
    }
    stmts.push(
      this.db.prepare('UPDATE milu_bets SET payout = NULL, delta = NULL, rating_after = NULL WHERE set_id = ?').bind(id),
      this.db.prepare(`UPDATE milu_sets SET state = 'live', winner = NULL, settled_ms = NULL, updated_ms = ? WHERE set_id = ?`).bind(now, id),
    );
    await this.db.batch(stmts);
  }

  async getWallet(uid: string): Promise<{ uid: string; name: string; points: number; grant_day: string } | null> {
    const r = await this.db.prepare('SELECT uid, name, points, grant_day FROM milu_wallets WHERE uid = ?').bind(uid).first() as Row | null;
    return r ? { uid: String(r.uid), name: String(r.name), points: Number(r.points), grant_day: String(r.grant_day) } : null;
  }

  async ensureWallet(uid: string, name: string, now: number, ts: string): Promise<void> {
    await this.db.batch([
      this.db.prepare("INSERT OR IGNORE INTO milu_wallets (uid, name, points, grant_day, created_at, updated_ms) VALUES (?, ?, 0, '', ?, ?)").bind(uid, name, ts, now),
      this.db.prepare('UPDATE milu_wallets SET name = ? WHERE uid = ? AND name != ?').bind(name, uid, name),
    ]);
  }

  async grantDay(uid: string, day: string, amount: number, now: number): Promise<boolean> {
    const res = await this.db.batch([
      this.db.prepare(`INSERT INTO milu_ledger (uid, ts_ms, kind, amount, note) SELECT ?, ?, 'grant', ?, ?
        WHERE EXISTS (SELECT 1 FROM milu_wallets WHERE uid = ? AND grant_day != ?)`).bind(uid, now, amount, day, uid, day),
      this.db.prepare('UPDATE milu_wallets SET points = points + ?, grant_day = ?, updated_ms = ? WHERE uid = ? AND grant_day != ?').bind(amount, day, now, uid, day),
    ]);
    return Number(res[1].meta.changes || 0) === 1;
  }

  async ratings(season: string, uids: string[]): Promise<Map<string, MiluRating>> {
    const m = new Map<string, MiluRating>();
    for (const c of chunks(uids, IN_CHUNK)) {
      const r = await this.db.prepare(`SELECT * FROM milu_ratings WHERE season = ? AND uid IN (${qs(c.length)})`).bind(season, ...c).all();
      for (const x of (r.results || []) as Row[]) {
        m.set(String(x.uid), { season, uid: String(x.uid), rating: Number(x.rating), peak: Number(x.peak), n: Number(x.n), hits: Number(x.hits) });
      }
    }
    return m;
  }

  async placeOf(season: string, rating: number, minN: number): Promise<number> {
    const r = await this.db.prepare('SELECT COUNT(*) AS c FROM milu_ratings WHERE season = ? AND n >= ? AND rating > ?').bind(season, minN, rating).first() as Row | null;
    return Number(r ? r.c : 0) + 1;
  }

  async board(season: string, minN: number, offset: number, limit: number): Promise<{ rows: (MiluRating & { name: string })[]; total: number }> {
    const r = await this.db.prepare(`SELECT r.*, COALESCE(w.name, '') AS name FROM milu_ratings r LEFT JOIN milu_wallets w ON w.uid = r.uid
      WHERE r.season = ? AND r.n >= ? ORDER BY r.rating DESC, r.uid LIMIT ? OFFSET ?`).bind(season, minN, limit, offset).all();
    const t = await this.db.prepare('SELECT COUNT(*) AS c FROM milu_ratings WHERE season = ? AND n >= ?').bind(season, minN).first() as Row | null;
    return {
      rows: ((r.results || []) as Row[]).map((x) => ({ season, uid: String(x.uid), rating: Number(x.rating), peak: Number(x.peak), n: Number(x.n), hits: Number(x.hits), name: String(x.name) })),
      total: Number(t ? t.c : 0),
    };
  }

  async titles(uids: string[]): Promise<Map<string, string[]>> {
    const m = new Map<string, string[]>();
    for (const c of chunks(uids, IN_CHUNK)) {
      const r = await this.db.prepare(`SELECT uid, season FROM milu_titles WHERE uid IN (${qs(c.length)}) ORDER BY season`).bind(...c).all();
      for (const x of (r.results || []) as Row[]) m.set(String(x.uid), [...(m.get(String(x.uid)) || []), String(x.season)]);
    }
    return m;
  }

  async seasonsOf(uid: string): Promise<MiluRating[]> {
    const r = await this.db.prepare('SELECT * FROM milu_ratings WHERE uid = ? ORDER BY season DESC').bind(uid).all();
    return ((r.results || []) as Row[]).map((x) => ({ season: String(x.season), uid, rating: Number(x.rating), peak: Number(x.peak), n: Number(x.n), hits: Number(x.hits) }));
  }

  async history(uid: string, limit: number): Promise<{ bet: MiluBet; set: MiluSet }[]> {
    const r = await this.db.prepare(`SELECT b.set_id AS b_set_id, b.uid AS b_uid, b.side AS b_side, b.amount AS b_amount, b.cap AS b_cap, b.changes AS b_changes,
        b.ts_ms AS b_ts_ms, b.payout AS b_payout, b.delta AS b_delta, b.rating_after AS b_rating_after, s.*
      FROM milu_bets b JOIN milu_sets s ON s.set_id = b.set_id WHERE b.uid = ? ORDER BY b.ts_ms DESC LIMIT ?`).bind(uid, limit).all();
    return ((r.results || []) as Row[]).map((x) => ({
      bet: toBet({ set_id: x.b_set_id, uid: x.b_uid, side: x.b_side, amount: x.b_amount, cap: x.b_cap, changes: x.b_changes, ts_ms: x.b_ts_ms,
        payout: x.b_payout, delta: x.b_delta, rating_after: x.b_rating_after }),
      set: toSet(x),
    }));
  }

  async eventNet(eventId: number, limit: number): Promise<{ uid: string; name: string; net: number; n: number }[]> {
    const r = await this.db.prepare(`SELECT b.uid, COALESCE(w.name, '') AS name, SUM(b.payout - b.amount) AS net, COUNT(*) AS n
      FROM milu_bets b JOIN milu_sets s ON s.set_id = b.set_id LEFT JOIN milu_wallets w ON w.uid = b.uid
      WHERE s.event_id = ? AND s.state IN ('settled', 'void') AND b.payout IS NOT NULL
      GROUP BY b.uid ORDER BY net DESC, b.uid LIMIT ?`).bind(eventId, limit).all();
    return ((r.results || []) as Row[]).map((x) => ({ uid: String(x.uid), name: String(x.name), net: Number(x.net), n: Number(x.n) }));
  }
}

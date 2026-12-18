// start.gg is read by the first request after MILU_SYNC_GAP_MS (one reader per event via a D1 lock), so nothing polls
// while nobody watches. The cron does the same every minute so results settle without viewers
import type { Config } from '../config.ts';
import type { FetchFn } from './oauth.ts';
import type { HandlerResult } from './respond.ts';
import { err, ok } from './respond.ts';
import { verifySessionToken } from './session.ts';
import { formatIso } from './time.ts';
import type { DataFetch } from './vote.ts';
import {
  MILU_BET_MAX, MILU_BET_MIN, MILU_DAY_GRANT, MILU_WINDOW_MS, betLimit, isPreseason, jstDay, mainPhases, payouts, rateSet, seasonOf, tierOf,
  titleShown, trustedSeries, winProb,
} from './milu_core.ts';
import type { MiluEvent, MiluSet, MiluStore } from './milu_store.ts';
import type { Gql, SetFacts } from './milu_startgg.ts';
import { Q_TOURNAMENT, fetchQueue, fetchSets, makeGql, setFacts } from './milu_startgg.ts';

export const MILU_SYNC_GAP_MS = 10 * 1000;
const LOCK_TTL_MS = 60 * 1000;
const UPDATED_MARGIN_S = 120;
const PROB_PER_SYNC = 3;
const RECENT_RESULTS = 12;
const BOARD_PAGE = 50;
const HISTORY_MAX = 50;

export interface MiluDeps { cfg: Config; milu: MiluStore; fetch: FetchFn; dataFetch: DataFetch }

export function closesAt(s: MiluSet): number | null {
  if (s.deadline_ms === null) return null;
  return s.close_ms !== null ? Math.min(s.deadline_ms, s.close_ms) : s.deadline_ms;
}

export function isOpen(s: MiluSet, now: number): boolean {
  const c = closesAt(s);
  return s.state === 'live' && s.start_ms !== null && c !== null && now >= s.start_ms && now < c;
}

const probCache = new Map<string, { at: number; g2: { rating: number; rd: number } | null; matches: { opp: string; won: boolean }[] }>();

async function playerData(dataFetch: DataFetch, uid: string, now: number) {
  const hit = probCache.get(uid);
  if (hit && now - hit.at < 30 * 60 * 1000) return hit;
  let g2: { rating: number; rd: number } | null = null;
  let matches: { opp: string; won: boolean }[] = [];
  try {
    const res = await dataFetch('/players/' + encodeURIComponent(uid) + '.json');
    if (res.ok) {
      const j = await res.json() as { bt_timeline_g2?: { rating?: unknown; rd?: unknown }[]; recent_matches?: { opp_uid?: unknown; won?: unknown; is_class?: unknown }[] };
      const tl = Array.isArray(j.bt_timeline_g2) ? j.bt_timeline_g2 : [];
      const last = tl[tl.length - 1];
      if (last && typeof last.rating === 'number' && typeof last.rd === 'number') g2 = { rating: last.rating, rd: last.rd };
      matches = (Array.isArray(j.recent_matches) ? j.recent_matches : []).filter((m) => m && !m.is_class && m.opp_uid != null)
        .map((m) => ({ opp: String(m.opp_uid), won: !!m.won }));
    }
  } catch (_) { /* no data: no probability */ }
  const v = { at: now, g2, matches };
  probCache.set(uid, v);
  if (probCache.size > 2000) probCache.delete(probCache.keys().next().value as string);
  return v;
}

export async function probFor(dataFetch: DataFetch, u1: string, u2: string, now: number): Promise<number | null> {
  if (!u1 || !u2) return null;
  const [a, b] = await Promise.all([playerData(dataFetch, u1, now), playerData(dataFetch, u2, now)]);
  if (!a.g2 || !b.g2) return null;
  const h = a.matches.filter((m) => m.opp === u2);
  return Math.round(winProb(a.g2, b.g2, h.filter((m) => m.won).length, h.length) * 1000) / 1000;
}

interface SyncResult { code: string; sets: number; settled: number; note?: string }

export async function syncEvent(d: MiluDeps, gql: Gql, ev: MiluEvent, now: number): Promise<SyncResult> {
  const known = new Map((await d.milu.listSets(ev.event_id)).map((s) => [s.set_id, s]));
  const main = new Set(ev.main_phases);
  const afterSec = ev.sync_ms ? Math.floor(ev.sync_ms / 1000) - UPDATED_MARGIN_S : null;
  const seen = new Map<string, { f: SetFacts; qpos: number | null }>();
  for (const x of await fetchQueue(gql, ev.tournament_slug, ev.event_id)) {
    const f = setFacts(x.set);
    if (f) seen.set(f.id, { f, qpos: x.pos });
  }
  for (const s of await fetchSets(gql, ev.event_id, ev.main_phases, afterSec, afterSec === null ? 20 : 8)) {
    const f = setFacts(s);
    if (f) seen.set(f.id, { f, qpos: seen.has(f.id) ? seen.get(f.id)!.qpos : null });
  }
  const rows: MiluSet[] = [];
  const toSettle: MiluSet[] = [];
  const toUndo: MiluSet[] = [];
  let probs = 0;
  for (const { f, qpos } of seen.values()) {
    const prev = known.get(f.id) || null;
    if (!main.has(f.phaseId) || !f.e1 || !f.e2) continue;
    if (!prev && !f.stream) continue;
    let start = prev ? prev.start_ms : null;
    let src = prev ? prev.start_src : '';
    if (src !== 'manual' && (f.state === 2 || f.state === 3)) {
      if (f.startedMs !== null) { start = f.startedMs; src = 'startgg'; } else if (start === null) { start = now; src = 'seen'; }
    }
    const state: MiluSet['state'] = prev && (prev.state === 'settled' || prev.state === 'void') ? prev.state : start !== null ? 'live' : 'queued';
    let p1 = prev ? prev.p1 : null;
    if (p1 === null && probs < PROB_PER_SYNC && f.u1 && f.u2) { probs++; p1 = await probFor(d.dataFetch, f.u1, f.u2, now); }
    const row: MiluSet = {
      set_id: f.id, event_id: ev.event_id, phase_id: f.phaseId, round_text: f.round, stream: f.stream || (prev ? prev.stream : ''),
      qpos: f.state === 2 || f.state === 3 ? null : qpos,
      e1: f.e1, e2: f.e2, u1: f.u1, u2: f.u2, n1: f.n1, n2: f.n2, p1, state, start_ms: start, start_src: src,
      deadline_ms: start !== null ? start + MILU_WINDOW_MS + ev.delay_s * 1000 : null,
      close_ms: prev && prev.close_ms !== null ? prev.close_ms : f.firstGame && start !== null ? now : null,
      winner: prev ? prev.winner : null, score: f.score, season: start !== null ? seasonOf(start) : '', settled_ms: prev ? prev.settled_ms : null, updated_ms: now,
    };
    if (prev && prev.start_src === 'manual') {
      row.start_ms = prev.start_ms; row.deadline_ms = prev.deadline_ms; row.season = prev.season; row.start_src = 'manual';
    }
    rows.push(row);
    const done = f.state === 3 && (f.winner !== null || f.dq);
    if (prev && prev.state === 'settled' && (!done || f.winner !== prev.winner || f.dq)) toUndo.push(prev);
    if (done && (!prev || prev.state === 'live' || prev.state === 'queued' || toUndo.includes(prev))) toSettle.push({ ...row, winner: f.dq ? null : f.winner });
  }
  await d.milu.upsertSets(rows);
  const stillQueued = new Set(rows.map((r) => r.set_id));
  const gone = [...known.values()].filter((s) => s.state === 'queued' && !stillQueued.has(s.set_id) && !seen.has(s.set_id)).map((s) => s.set_id);
  if (gone.length) await d.milu.dropQueued(gone);
  for (const s of toUndo) await d.milu.unsettle(s, now);
  let settled = 0;
  for (const s of toSettle) {
    await settleOne(d, s, s.winner as 1 | 2 | null, s.score, now);
    settled++;
  }
  return { code: 'ok', sets: rows.length, settled };
}

// winner null (DQ or staff void) refunds everyone and rates nobody
export async function settleOne(d: MiluDeps, s: MiluSet, winner: 1 | 2 | null, score: string, now: number): Promise<void> {
  const bets = await d.milu.betsFor(s.set_id);
  const ts = formatIso(now, d.cfg.tsOffsetMin);
  const pool = { a: 0, b: 0 };
  for (const b of bets) { if (b.side === 1) pool.a += b.amount; else pool.b += b.amount; }
  if (winner === null) { await d.milu.settle(s, null, score, true, pool, [], now, ts); return; }
  const p = payouts(bets.map((b) => ({ uid: b.uid, side: b.side, amount: b.amount })), winner);
  if (p.refund) { await d.milu.settle(s, winner, score, true, pool, [], now, ts); return; }
  const season = s.season || seasonOf(s.start_ms || now);
  const set = { ...s, season };
  const r = await d.milu.ratings(season, bets.map((b) => b.uid));
  const changes = rateSet(bets.map((b) => ({ uid: b.uid, rating: r.has(b.uid) ? r.get(b.uid)!.rating : 1500, hit: b.side === winner })));
  await d.milu.settle(set, winner, score, false, pool, changes.map((c) => ({ uid: c.uid, delta: c.delta, after: c.after })), now, ts);
}

async function maybeSync(d: MiluDeps, ev: MiluEvent, now: number, force = false): Promise<SyncResult | null> {
  if (!d.cfg.miluToken) return null;
  if (!(await d.milu.lockEvent(ev.event_id, now, LOCK_TTL_MS, force ? 0 : MILU_SYNC_GAP_MS))) return null;
  const gql = makeGql(d.fetch, d.cfg.miluToken);
  try {
    const r = await syncEvent(d, gql, ev, now);
    await d.milu.releaseEvent(ev.event_id, now, '');
    return r;
  } catch (e) {
    const note = String((e as Error).message || e).slice(0, 120);
    // Keep sync_ms so the next try starts from the same updatedAfter, and hold the lock for LOCK_TTL_MS before retrying
    await d.milu.releaseEvent(ev.event_id, ev.sync_ms, 'error:' + note, now);
    return { code: 'error', sets: 0, settled: 0, note };
  }
}

export async function runMiluSync(d: MiluDeps, now: number): Promise<SyncResult[]> {
  const out: SyncResult[] = [];
  for (const ev of await d.milu.activeEvents(now, 3 * 3600 * 1000)) {
    const r = await maybeSync(d, ev, now);
    if (r) out.push(r);
  }
  return out;
}

function setView(s: MiluSet, now: number, pool?: { a: number; b: number; na: number; nb: number }) {
  return {
    id: s.set_id, event_id: s.event_id, stream: s.stream, qpos: s.qpos, round: s.round_text, n1: s.n1, n2: s.n2, u1: s.u1, u2: s.u2, p1: s.p1,
    state: s.state, open: isOpen(s, now), start_ms: s.start_ms, closes_ms: closesAt(s), winner: s.winner, score: s.score,
    pool: pool || { a: 0, b: 0, na: 0, nb: 0 },
  };
}

async function session(cfg: Config, token: unknown, now: number) {
  return token ? verifySessionToken(cfg, token, now) : null;
}

const eventView = (e: MiluEvent) => ({ event_id: e.event_id, name: e.name, slug: e.tournament_slug, starts_ms: e.starts_ms, ends_ms: e.ends_ms, delay_s: e.delay_s, operators: e.operators });

export async function handleMiluView(d: MiluDeps, req: Record<string, unknown>, now: number): Promise<HandlerResult> {
  let events = await d.milu.activeEvents(now);
  if (req.event_id !== undefined && req.event_id !== null && req.event_id !== '') {
    const id = Number(req.event_id);
    if (!Number.isInteger(id) || id <= 0) return err('bad_request', '大会の指定が正しくありません。', 'bad:event_id');
    const ev = await d.milu.getEvent(id);
    if (!ev) return err('not_found', '大会が見つかりません。', 'no_event');
    events = [ev];
  }
  for (const ev of events) {
    if (ev.state === 'active' && now >= ev.starts_ms - 3 * 3600 * 1000 && now <= ev.ends_ms + 12 * 3600 * 1000) await maybeSync(d, ev, now);
  }
  const sets: MiluSet[] = [];
  for (const ev of events) {
    const all = await d.milu.listSets(ev.event_id);
    const done = all.filter((s) => s.state === 'settled' || s.state === 'void').sort((a, b) => (b.settled_ms || 0) - (a.settled_ms || 0));
    sets.push(...all.filter((s) => s.state === 'queued' || s.state === 'live'), ...(req.event_id ? done : done.slice(0, RECENT_RESULTS)));
  }
  const ids = sets.map((s) => s.set_id);
  const pools = await d.milu.pools(ids);
  const out: Record<string, unknown> = { now, events: events.map(eventView), sets: sets.map((s) => setView(s, now, pools.get(s.set_id))) };
  const sess = await session(d.cfg, req.token, now);
  if (sess) {
    const mine = await d.milu.myBets(sess.id, ids);
    const w = await d.milu.getWallet(sess.id);
    out.me = { uid: sess.id, points: w ? w.points : 0,
      bets: mine.map((b) => ({ set_id: b.set_id, side: b.side, amount: b.amount, changes: b.changes, payout: b.payout, delta: b.delta })) };
  }
  return ok(out);
}

function tournamentDay(events: MiluEvent[], now: number): boolean {
  const today = jstDay(now);
  return events.some((e) => e.state === 'active' && jstDay(e.starts_ms) <= today && today <= jstDay(e.ends_ms));
}

async function ratingView(d: MiluDeps, uid: string, now: number) {
  const season = seasonOf(now);
  const r = (await d.milu.ratings(season, [uid])).get(uid);
  const rating = r ? r.rating : 1500;
  const titles = (await d.milu.titles([uid])).get(uid) || [];
  return {
    season, preseason: isPreseason(season), rating: Math.round(rating), peak: Math.round(r ? r.peak : 1500), tier: tierOf(rating),
    n: r ? r.n : 0, hits: r ? r.hits : 0, place: r && r.n > 0 ? await d.milu.placeOf(season, rating, 1) : null,
    title: titleShown(titles, now), title_seasons: titles,
  };
}

export async function handleMiluMe(d: MiluDeps, req: Record<string, unknown>, now: number): Promise<HandlerResult> {
  const sess = await session(d.cfg, req.token, now);
  if (!sess) return err('invalid_session', 'ログインし直してください。', 'invalid_session');
  await d.milu.ensureWallet(sess.id, sess.gamerTag, now, formatIso(now, d.cfg.tsOffsetMin));
  let granted = 0;
  if (tournamentDay(await d.milu.activeEvents(now, 36 * 3600 * 1000), now) && await d.milu.grantDay(sess.id, jstDay(now), MILU_DAY_GRANT, now)) granted = MILU_DAY_GRANT;
  const w = await d.milu.getWallet(sess.id);
  return ok({ uid: sess.id, name: sess.gamerTag, points: w ? w.points : 0, granted, bet_min: MILU_BET_MIN, bet_max: MILU_BET_MAX, ...(await ratingView(d, sess.id, now)) });
}

export async function handleMiluBet(d: MiluDeps, req: Record<string, unknown>, now: number): Promise<HandlerResult> {
  const sess = await session(d.cfg, req.token, now);
  if (!sess) return err('invalid_session', 'ログインし直してください。', 'invalid_session');
  const setId = String(req.set_id || '');
  const side = Number(req.side);
  const amount = Number(req.amount);
  if (!/^\d{1,15}$/.test(setId) || (side !== 1 && side !== 2) || !Number.isInteger(amount)) return err('bad_request', '入力の形式が正しくありません。', 'bad:bet');
  if (amount < MILU_BET_MIN || amount > MILU_BET_MAX) return err('bad_request', `賭けられるのは ${MILU_BET_MIN}〜${MILU_BET_MAX} です。`, 'bad:amount');
  const s = await d.milu.getSet(setId);
  if (!s) return err('not_found', '試合が見つかりません。', 'no_set');
  if (!isOpen(s, now)) return err('bet_closed', 'この試合の受付は終わっています。', 'closed');
  if (s.u1 === sess.id || s.u2 === sess.id) return err('not_allowed', '自分の試合には賭けられません。', 'own_set');
  const ev = await d.milu.getEvent(s.event_id);
  if (!ev || ev.state !== 'active') return err('bet_closed', 'この大会の受付は終わっています。', 'event_stopped');
  await d.milu.ensureWallet(sess.id, sess.gamerTag, now, formatIso(now, d.cfg.tsOffsetMin));
  const w = await d.milu.getWallet(sess.id);
  const prev = (await d.milu.myBets(sess.id, [setId]))[0];
  const limit = betLimit(w ? w.points : 0, prev ? prev.amount : 0);
  if (amount > limit) return err('no_points', 'ポイントが足りません。', 'no_points');
  const r = await d.milu.placeBet(sess.id, setId, s.event_id, side as 1 | 2, amount, limit, now);
  if (r === 'no_points') return err('no_points', 'ポイントが足りません。', 'no_points');
  if (r === 'changed_already') return err('bet_locked', 'この試合の賭けはもう変えられません。', 'changed');
  if (r === 'failed') return err('internal', '受け付けられませんでした。もう一度お試しください。', 'bet_failed');
  const w2 = await d.milu.getWallet(sess.id);
  const mine = (await d.milu.myBets(sess.id, [setId]))[0];
  const pool = (await d.milu.pools([setId])).get(setId);
  return ok({ same: r === 'same', points: w2 ? w2.points : 0, bet: mine ? { set_id: setId, side: mine.side, amount: mine.amount, changes: mine.changes } : null, pool: pool || null });
}

export async function handleMiluBoard(d: MiluDeps, req: Record<string, unknown>, now: number): Promise<HandlerResult> {
  const season = req.season ? String(req.season) : seasonOf(now);
  if (!/^\d{4}$/.test(season)) return err('bad_request', 'シーズンの指定が正しくありません。', 'bad:season');
  const offset = Math.max(0, Math.min(100000, Number(req.offset) || 0));
  const b = await d.milu.board(season, 1, offset, BOARD_PAGE);
  const titles = await d.milu.titles(b.rows.map((r) => r.uid));
  return ok({
    season, preseason: isPreseason(season), total: b.total, offset,
    rows: b.rows.map((r, i) => ({ place: offset + i + 1, uid: r.uid, name: r.name, rating: Math.round(r.rating), tier: tierOf(r.rating), n: r.n, hits: r.hits,
      title: titleShown(titles.get(r.uid) || [], now) })),
  });
}

export async function handleMiluEvents(d: MiluDeps): Promise<HandlerResult> {
  return ok({ events: (await d.milu.listEvents()).filter((e) => e.state === 'active').map(eventView) });
}

export async function handleMiluEventBoard(d: MiluDeps, req: Record<string, unknown>): Promise<HandlerResult> {
  const id = Number(req.event_id);
  if (!Number.isInteger(id) || id <= 0) return err('bad_request', '大会の指定が正しくありません。', 'bad:event_id');
  const ev = await d.milu.getEvent(id);
  if (!ev) return err('not_found', '大会が見つかりません。', 'no_event');
  return ok({ event: eventView(ev), rows: (await d.milu.eventNet(id, 100)).map((r, i) => ({ place: i + 1, ...r })) });
}

export async function handleMiluUser(d: MiluDeps, req: Record<string, unknown>, now: number): Promise<HandlerResult> {
  const uid = String(req.uid || '');
  if (!/^\d{1,12}$/.test(uid)) return err('bad_request', 'ユーザーの指定が正しくありません。', 'bad:uid');
  const w = await d.milu.getWallet(uid);
  if (!w) return err('not_found', 'まだ MiluRank に参加していません。', 'no_wallet');
  const sess = await session(d.cfg, req.token, now);
  const seasons = (await d.milu.seasonsOf(uid)).map((r) => ({ season: r.season, preseason: isPreseason(r.season), rating: Math.round(r.rating), peak: Math.round(r.peak), tier: tierOf(r.rating), n: r.n, hits: r.hits }));
  const out: Record<string, unknown> = { uid, name: w.name, points: w.points, ...(await ratingView(d, uid, now)), seasons };
  if (sess && sess.id === uid) {
    out.history = (await d.milu.history(uid, HISTORY_MAX)).map(({ bet, set }) => ({
      set: setView(set, now), side: bet.side, amount: bet.amount, payout: bet.payout, delta: bet.delta, rating_after: bet.rating_after, ts_ms: bet.ts_ms,
    }));
  }
  return ok(out);
}

function slugOf(input: string): string | null {
  const m = /(?:start\.gg|smash\.gg)\/(?:tournament\/)?([a-z0-9-]+)/i.exec(input) || /^([a-z0-9-]+)$/i.exec(input.trim());
  return m ? m[1].toLowerCase() : null;
}

interface TournamentInfo {
  name: string; slug: string; startAt: number; endAt: number;
  events: { id: number; name: string; startAt: number; numEntrants: number; phases: { id: string; name: string; phaseOrder: number | null; groupCount: number | null }[] }[];
  streams: { streamName: string }[];
}

async function readTournament(gql: Gql, slug: string): Promise<TournamentInfo | null> {
  const d = await gql(Q_TOURNAMENT, { slug });
  const t = d.tournament as Record<string, unknown> | null;
  if (!t) return null;
  const evs = Array.isArray(t.events) ? t.events as Record<string, unknown>[] : [];
  return {
    name: String(t.name || ''), slug: String(t.slug || slug).replace(/^tournament\//, ''), startAt: Number(t.startAt) * 1000, endAt: Number(t.endAt) * 1000,
    events: evs.map((e) => ({
      id: Number(e.id), name: String(e.name || ''), startAt: Number(e.startAt) * 1000, numEntrants: Number(e.numEntrants) || 0,
      phases: (Array.isArray(e.phases) ? e.phases as Record<string, unknown>[] : []).map((p) => ({ id: String(p.id), name: String(p.name || ''),
        phaseOrder: p.phaseOrder === null || p.phaseOrder === undefined ? null : Number(p.phaseOrder), groupCount: p.groupCount === null || p.groupCount === undefined ? null : Number(p.groupCount) })),
    })),
    streams: (Array.isArray(t.streams) ? t.streams as Record<string, unknown>[] : []).map((s) => ({ streamName: String(s.streamName || '') })),
  };
}

const idList = (v: unknown): string[] | null => Array.isArray(v) && v.length <= 50 && v.every((x) => /^\d{1,12}$/.test(String(x))) ? v.map(String) : null;

export async function handleMiluAdmin(d: MiluDeps, req: Record<string, unknown>, now: number): Promise<HandlerResult> {
  const sess = await session(d.cfg, req.token, now);
  if (!sess) return err('invalid_session', 'ログインし直してください。', 'invalid_session');
  const op = String(req.op || '');
  const staff = (d.cfg.miluAdmins || []).includes(sess.id);
  if (op === 'start') {
    const s = await d.milu.getSet(String(req.set_id || ''));
    if (!s) return err('not_found', '試合が見つかりません。', 'no_set');
    const ev = await d.milu.getEvent(s.event_id);
    if (!ev) return err('not_found', '大会が見つかりません。', 'no_event');
    if (!staff && !ev.operators.includes(sess.id)) return err('not_admin', '運営だけが操作できます。', 'not_admin');
    const okStart = await d.milu.manualStart(s.set_id, now, now + MILU_WINDOW_MS + ev.delay_s * 1000, seasonOf(now), now);
    return okStart ? ok({ set_id: s.set_id, start_ms: now }) : err('bet_closed', 'この試合はもう始められません。', 'not_startable');
  }
  if (!staff) return err('not_admin', '運営だけが操作できます。', 'not_admin');
  if (op === 'list') return ok({ events: await d.milu.listEvents(), now });
  if (op === 'void') {
    const s = await d.milu.getSet(String(req.set_id || ''));
    if (!s) return err('not_found', '試合が見つかりません。', 'no_set');
    if (s.state === 'void') return ok({ set_id: s.set_id, state: 'void' });
    if (s.state === 'settled') await d.milu.unsettle(s, now);
    await settleOne(d, { ...s, state: 'live' }, null, s.score, now);
    return ok({ set_id: s.set_id, state: 'void' });
  }
  if (!d.cfg.miluToken) return err('not_ready', 'サーバーに start.gg のトークンがありません。', 'no_token');
  const gql = makeGql(d.fetch, d.cfg.miluToken);
  if (op === 'sync') {
    const ev = await d.milu.getEvent(Number(req.event_id));
    if (!ev) return err('not_found', '大会が見つかりません。', 'no_event');
    return ok({ result: await maybeSync(d, ev, now, true) });
  }
  if (op === 'lookup') {
    const slug = slugOf(String(req.url || ''));
    if (!slug) return err('bad_request', 'start.gg の大会の URL を入れてください。', 'bad:url');
    let t: TournamentInfo | null;
    try { t = await readTournament(gql, slug); } catch (e) { return err('startgg_error', 'start.gg から読めませんでした。', 'sgg:' + String((e as Error).message).slice(0, 80)); }
    if (!t) return err('not_found', '大会が見つかりません。', 'no_tournament');
    const trusted = trustedSeries(t.name);
    return ok({
      tournament: { name: t.name, slug: t.slug, starts_ms: t.startAt, ends_ms: t.endAt, streams: t.streams.map((s) => s.streamName), trusted },
      events: await Promise.all(t.events.map(async (e) => ({ ...e, main: mainPhases(e.phases), registered: !!(await d.milu.getEvent(e.id)) }))),
    });
  }
  if (op === 'register' || op === 'update') {
    const id = Number(req.event_id);
    if (!Number.isInteger(id) || id <= 0) return err('bad_request', '大会の指定が正しくありません。', 'bad:event_id');
    const prev = await d.milu.getEvent(id);
    const slug = op === 'register' ? slugOf(String(req.slug || '')) : prev ? prev.tournament_slug : null;
    if (!slug) return err('bad_request', '大会の URL が正しくありません。', 'bad:slug');
    let t: TournamentInfo | null;
    try { t = await readTournament(gql, slug); } catch (e) { return err('startgg_error', 'start.gg から読めませんでした。', 'sgg:' + String((e as Error).message).slice(0, 80)); }
    const e = t && t.events.find((x) => x.id === id);
    if (!t || !e) return err('not_found', 'イベントが見つかりません。', 'no_event');
    const phases = req.main_phases === undefined ? (prev ? prev.main_phases : mainPhases(e.phases)) : idList(req.main_phases);
    if (!phases || !phases.length || !phases.every((p) => e.phases.some((x) => x.id === p))) return err('bad_request', '本戦のフェーズを選んでください。', 'bad:phases');
    const ops = req.operators === undefined ? (prev ? prev.operators : []) : idList(req.operators);
    if (!ops) return err('bad_request', '運営の指定が正しくありません。', 'bad:operators');
    const delay = req.delay_s === undefined ? (prev ? prev.delay_s : 0) : Number(req.delay_s);
    if (!Number.isInteger(delay) || delay < 0 || delay > 120) return err('bad_request', '配信の遅延は 0〜120 秒です。', 'bad:delay');
    const state = req.state === undefined ? (prev ? prev.state : 'active') : String(req.state);
    if (state !== 'active' && state !== 'stopped') return err('bad_request', '状態の指定が正しくありません。', 'bad:state');
    const ends = Math.max(t.endAt || 0, e.startAt + 24 * 3600 * 1000);
    await d.milu.putEvent({
      event_id: id, tournament_slug: t.slug, name: t.name + (t.events.length > 1 ? ' ' + e.name : ''), starts_ms: e.startAt, ends_ms: ends,
      main_phases: phases, operators: ops, delay_s: delay, state, created_by: prev ? prev.created_by : sess.id, created_at: prev ? prev.created_at : formatIso(now, d.cfg.tsOffsetMin),
    });
    return ok({ event: await d.milu.getEvent(id) });
  }
  return err('bad_request', '不明な操作です。', 'bad:op');
}

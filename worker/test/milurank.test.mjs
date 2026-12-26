import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import {
  MILU_BET_MAX, MILU_DAY_GRANT, MILU_WINDOW_MS, jstDay, mainPhases, payouts, rateSet, seasonOf, setDifficulty, tierOf, titleShown, trustedSeries, winProb,
} from '../src/api/milu_core.ts';
import { MiluStore } from '../src/api/milu_store.ts';
import {
  handleMiluAdmin, handleMiluBet, handleMiluBoard, handleMiluEventBoard, handleMiluMe, handleMiluUser, handleMiluView, runMiluSync, settleOne,
} from '../src/api/milurank.ts';
import { issueSessionToken } from '../src/api/session.ts';

let DatabaseSync = null;
try { ({ DatabaseSync } = await import('node:sqlite')); } catch (_) { /* skip */ }
const skip = !DatabaseSync && 'node:sqlite が無い';

// batch() runs in one transaction like D1, so a failing CHECK rolls back the whole batch
function d1Like(db) {
  const stmt = (sql) => {
    const s = { sql, params: [] };
    s.bind = (...p) => { s.params = p; return s; };
    s.first = async () => db.prepare(sql).get(...s.params) ?? null;
    s.all = async () => ({ results: db.prepare(sql).all(...s.params) });
    s.run = async () => { const r = db.prepare(sql).run(...s.params); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; };
    return s;
  };
  return {
    prepare: stmt,
    async batch(stmts) {
      db.exec('BEGIN');
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec('COMMIT');
        return out;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

function fresh() {
  const db = new DatabaseSync(':memory:');
  db.exec(fs.readFileSync(new URL('../migrations/0033_milurank.sql', import.meta.url), 'utf8'));
  return { db, milu: new MiluStore(d1Like(db)) };
}

const T0 = Date.UTC(2027, 4, 4, 3, 0, 0);   // 2027-05-04 12:00 JST
const cfg = { sessionSecret: 'S', sessionTtlMs: 86400e3 * 30, tsOffsetMin: 540, miluToken: 'TOKEN', miluAdmins: ['1'] };
const tok = (id, tag = 'U' + id) => issueSessionToken(cfg, { id, slug: 'user/' + id, gamerTag: tag }, T0 - 1000);
const noData = async () => new Response('{}', { status: 404 });

test('season (4/1 JST), ranks, the title shown until the end of the next season', () => {
  assert.strictEqual(seasonOf(Date.UTC(2027, 2, 31, 14, 59)), '2026');   // 2027-03-31 23:59 JST
  assert.strictEqual(seasonOf(Date.UTC(2027, 2, 31, 15, 0)), '2027');    // 2027-04-01 00:00 JST
  assert.strictEqual(jstDay(Date.UTC(2027, 4, 4, 15, 30)), '2027-05-05');
  assert.deepStrictEqual([1500, 1599, 1600, 1750, 1800, 1900, 1999, 2000, 2400].map(tierOf),
    ['bronze', 'bronze', 'silver', 'gold', 'platinum', 'diamond', 'diamond', 'master', 'master']);
  assert.strictEqual(titleShown(['2026'], T0), true);    // T0 is in 2027
  assert.strictEqual(titleShown(['2025'], T0), false);
});

test('ratings: zero sum, upsets move more, nobody moves when everyone agrees, the floor', () => {
  const picks = [...Array(7)].map((_, i) => ({ uid: 'w' + i, rating: 1500, hit: true })).concat([...Array(3)].map((_, i) => ({ uid: 'l' + i, rating: 1500, hit: false })));
  const ch = rateSet(picks);
  assert.ok(Math.abs(ch.reduce((a, c) => a + c.delta, 0)) < 1e-6);
  assert.ok(Math.abs(ch[0].delta - 12) < 0.01, String(ch[0].delta));   // 70% right: +12 / -28 (docs §5.6)
  assert.ok(Math.abs(ch[9].delta + 28) < 0.01, String(ch[9].delta));
  const upset = rateSet(picks.map((p) => ({ ...p, hit: !p.hit })));
  assert.ok(Math.abs(upset.find((c) => c.uid === 'l0').delta - 28) < 0.01);
  assert.ok(rateSet(picks.map((p) => ({ ...p, hit: true }))).every((c) => Math.abs(c.delta) < 0.01));
  assert.deepStrictEqual(rateSet([{ uid: 'a', rating: 1500, hit: true }]).map((c) => c.delta), [0]);
  const low = rateSet([{ uid: 'a', rating: 1001, hit: false }, { uid: 'b', rating: 1500, hit: true }]);
  assert.strictEqual(low[0].after, 1000);
  // A higher-rated person gains less for the same hit
  const mixed = rateSet([{ uid: 'hi', rating: 1900, hit: true }, { uid: 'lo', rating: 1500, hit: true }, { uid: 'x', rating: 1500, hit: false }, { uid: 'y', rating: 1500, hit: false }]);
  assert.ok(mixed[0].delta < mixed[1].delta);
  assert.ok(Number.isFinite(setDifficulty(picks)));
});

test('parimutuel payouts round down, one-sided pools are refunded', () => {
  const p = payouts([{ uid: 'a', side: 1, amount: 100 }, { uid: 'b', side: 1, amount: 200 }, { uid: 'c', side: 2, amount: 70 }], 2);
  assert.deepStrictEqual([...p.pay], [['a', 0], ['b', 0], ['c', 370]]);
  const q = payouts([{ uid: 'a', side: 1, amount: 7000 }, { uid: 'b', side: 2, amount: 3000 }, { uid: 'c', side: 1, amount: 100 }], 1);
  assert.strictEqual(q.pay.get('c'), Math.floor(100 * 10100 / 7100));
  const r = payouts([{ uid: 'a', side: 1, amount: 50 }, { uid: 'b', side: 1, amount: 10 }], 2);
  assert.strictEqual(r.refund, true);
  assert.deepStrictEqual([...r.pay.values()], [50, 10]);
});

test('main-bracket phases: pools by name or by group count, lower classes and Day 1 out', () => {
  const ph = (id, name, groupCount, phaseOrder) => ({ id, name, groupCount, phaseOrder });
  assert.deepStrictEqual(mainPhases([ph('1', 'Phase1 TOP2560 (Day1/BO3)', 128, 1), ph('2', 'Phase3 TOP192 (Day2/BO5)', 2, 2), ph('3', 'Final TOP8 (Day2/BO5)', 1, 3),
    ph('4', 'Phase4 TOP64 (Day2/BO5)', 1, 4), ph('5', 'Phase2 TOP512 (Day1/BO3&5)', 16, 5)]), ['2', '3', '4']);
  assert.deepStrictEqual(mainPhases([ph('1', 'Braket', 16, 1), ph('2', 'Bクラス', 1, 2), ph('3', 'TOP8', 1, 3), ph('4', 'TOP96', 1, 4), ph('5', 'Cクラス', 1, 5)]), ['3', '4']);
  assert.deepStrictEqual(mainPhases([ph('1', 'TOP64（BO5）', 2, 1), ph('2', 'TOP8（BO5）', 1, 2), ph('3', '予選 / Qualifying round（BO3）', 16, 3)]), ['1', '2']);
  assert.deepStrictEqual(mainPhases([ph('1', '予選トーナメント', 16, 1), ph('2', '本選：TOP96', 1, 2), ph('3', 'TOP8', 1, 3), ph('4', 'B-Class', 2, 4)]), ['2', '3']);
  assert.deepStrictEqual(mainPhases([ph('1', 'Phase1 / TOP1024', 64, 1), ph('2', 'Phase2 / TOP192', 8, 2), ph('3', 'Phase3 / TOP48', 1, 3), ph('4', 'Phase4 / TOP8', 1, 4)]), ['2', '3', '4']);
  assert.deepStrictEqual(mainPhases([ph('1', 'TOP 96', 1, 1)]), ['1']);
  assert.strictEqual(trustedSeries('篝火#16/KAGARIBI#16'), true);
  assert.strictEqual(trustedSeries('ウメブラSP13 / UmeburaSP13'), true);
  assert.strictEqual(trustedSeries('Pre-篝火#13/Pre-KAGARIBI#13'), false);
  assert.strictEqual(trustedSeries('DELTA#11'), false);
});

test('win probability: equal players 50%, the stronger favoured, head-to-head nudges it', () => {
  assert.strictEqual(winProb({ rating: 1800, rd: 60 }, { rating: 1800, rd: 60 }, 0, 0), 0.5);
  const p = winProb({ rating: 1900, rd: 60 }, { rating: 1750, rd: 60 }, 0, 0);
  assert.ok(p > 0.65 && p < 0.75, String(p));
  assert.ok(winProb({ rating: 1900, rd: 60 }, { rating: 1750, rd: 60 }, 0, 4) < p);
});

async function eventWithSet(milu, now, over = {}) {
  await milu.putEvent({ event_id: 10, tournament_slug: 'kaga', name: 'KAGA', starts_ms: now - 3600e3, ends_ms: now + 20 * 3600e3, main_phases: ['p2'], operators: ['9'],
    delay_s: 0, state: 'active', created_by: '1', created_at: 'x' });
  const s = { set_id: '500', event_id: 10, phase_id: 'p2', round_text: 'Winners Final', stream: 'EGS', qpos: null, e1: 'e1', e2: 'e2', u1: '101', u2: '102', n1: 'A', n2: 'B',
    p1: 0.6, state: 'live', start_ms: now - 60e3, start_src: 'startgg', deadline_ms: now - 60e3 + MILU_WINDOW_MS, close_ms: null, winner: null, score: '',
    season: seasonOf(now), settled_ms: null, updated_ms: now, ...over };
  await milu.upsertSets([s]);
  return s;
}

const deps = (milu, fetchFn = async () => { throw new Error('no network'); }) => ({ cfg, milu, fetch: fetchFn, dataFetch: noData });

test('day grant once per JST day on a tournament day; bets: window, own set, points, one change', { skip }, async () => {
  const { milu } = fresh();
  await eventWithSet(milu, T0);
  const d = deps(milu);
  const me = await handleMiluMe(d, { token: await tok('7') }, T0);
  assert.strictEqual(me.body.ok, true);
  assert.strictEqual(me.body.granted, MILU_DAY_GRANT);
  assert.strictEqual(me.body.points, 1000);
  assert.strictEqual((await handleMiluMe(d, { token: await tok('7') }, T0 + 3600e3)).body.granted, 0);
  assert.strictEqual((await handleMiluMe(d, { token: await tok('7') }, T0 + 24 * 3600e3)).body.granted, MILU_DAY_GRANT);   // next JST day, still in the event
  const bet = (uid, side, amount, at = T0) => tok(uid).then((t) => handleMiluBet(d, { token: t, set_id: '500', side, amount }, at));
  assert.strictEqual((await bet('7', 1, 5)).body.error.code, 'bad_request');
  assert.strictEqual((await bet('7', 1, MILU_BET_MAX + 1)).body.error.code, 'bad_request');
  assert.strictEqual((await bet('101', 2, 100)).body.error.code, 'not_allowed');   // a player of this set
  const b1 = await bet('7', 1, 300);
  assert.strictEqual(b1.body.ok, true, JSON.stringify(b1.body));
  assert.strictEqual(b1.body.points, 1700);
  assert.strictEqual((await bet('7', 1, 300)).body.same, true);
  const b2 = await bet('7', 2, 100);
  assert.strictEqual(b2.body.ok, true);
  assert.strictEqual(b2.body.points, 1900);
  assert.deepStrictEqual(b2.body.bet, { set_id: '500', side: 2, amount: 100, changes: 1 });
  assert.strictEqual((await bet('7', 1, 100)).body.error.code, 'bet_locked');
  // No bets without points or after the deadline
  await handleMiluMe(d, { token: await tok('8') }, T0);
  assert.strictEqual((await bet('8', 1, 300, T0 + MILU_WINDOW_MS)).body.error.code, 'bet_closed');
});

test('the wallet CHECK rolls a bet back as a whole (no stake taken without a bet)', { skip }, async () => {
  const { milu, db } = fresh();
  await eventWithSet(milu, T0);
  await milu.ensureWallet('7', 'U7', T0, 'x');
  db.prepare("UPDATE milu_wallets SET points = 50 WHERE uid = '7'").run();
  assert.strictEqual(await milu.placeBet('7', '500', 10, 1, 100, 100, T0), 'no_points');
  assert.strictEqual(db.prepare("SELECT points FROM milu_wallets WHERE uid = '7'").get().points, 50);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM milu_bets').get().c, 0);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS c FROM milu_ledger').get().c, 0);
  assert.strictEqual(await milu.placeBet('7', '500', 10, 1, 50, 50, T0), 'ok');
  assert.strictEqual(await milu.placeBet('7', '500', 10, 2, 50, 50, T0), 'ok');
  assert.strictEqual(await milu.placeBet('7', '500', 10, 1, 40, 50, T0), 'changed_already');
  assert.strictEqual(db.prepare("SELECT points FROM milu_wallets WHERE uid = '7'").get().points, 0);
});

test('settling: payouts, net per event, ratings, the title at 2000, undo and re-settle, void refunds', { skip }, async () => {
  const { milu, db } = fresh();
  const s = await eventWithSet(milu, T0);
  const d = deps(milu);
  for (const u of ['21', '22', '23', '24']) { await milu.ensureWallet(u, 'U' + u, T0, 'x'); db.prepare('UPDATE milu_wallets SET points = 1000 WHERE uid = ?').run(u); }
  db.prepare("INSERT INTO milu_ratings (season, uid, rating, peak, n, hits, updated_ms) VALUES (?, '24', 1995, 1995, 50, 40, 0)").run(seasonOf(T0));
  await milu.placeBet('21', '500', 10, 1, 300, 300, T0);
  await milu.placeBet('22', '500', 10, 1, 100, 300, T0);
  await milu.placeBet('23', '500', 10, 2, 100, 300, T0);
  await milu.placeBet('24', '500', 10, 2, 100, 300, T0);
  await settleOne(d, s, 2, '3 - 1', T0 + 1e6);
  const pts = (u) => db.prepare('SELECT points FROM milu_wallets WHERE uid = ?').get(u).points;
  assert.deepStrictEqual(['21', '22', '23', '24'].map(pts), [700, 900, 900 + 300, 900 + 300]);   // pool 600, side 2 has 200: 100 -> 300
  const r = await milu.ratings(seasonOf(T0), ['21', '22', '23', '24']);
  assert.ok(r.get('23').rating > 1500 && r.get('21').rating < 1500);
  assert.ok(r.get('24').rating >= 2000);
  assert.deepStrictEqual([...(await milu.titles(['24'])).entries()], [['24', [seasonOf(T0)]]]);
  const net = await milu.eventNet(10, 10);
  assert.deepStrictEqual(net.map((x) => [x.uid, x.net]), [['23', 200], ['24', 200], ['22', -100], ['21', -300]]);
  assert.strictEqual((await handleMiluEventBoard(d, { event_id: 10 })).body.rows[0].place, 1);
  // start.gg changed the winner, so undo and settle again
  await milu.unsettle(await milu.getSet('500'), T0 + 2e6);
  assert.deepStrictEqual(['21', '22', '23', '24'].map(pts), [700, 900, 900, 900]);
  const back = await milu.ratings(seasonOf(T0), ['21', '23']);
  assert.ok(Math.abs(back.get('21').rating - 1500) < 1e-6 && back.get('21').n === 0);
  await settleOne(d, await milu.getSet('500'), 1, '3 - 2', T0 + 3e6);
  assert.deepStrictEqual(['21', '22', '23', '24'].map(pts), [700 + 450, 900 + 150, 900, 900]);
  // A staff void returns stakes and ratings
  await handleMiluAdmin(d, { token: await tok('1'), op: 'void', set_id: '500' }, T0 + 4e6);
  assert.deepStrictEqual(['21', '22', '23', '24'].map(pts), [1000, 1000, 1000, 1000]);
  assert.strictEqual((await milu.getSet('500')).state, 'void');
  assert.ok(Math.abs((await milu.ratings(seasonOf(T0), ['21'])).get('21').rating - 1500) < 1e-6);
});

test('one-sided pools are refunded and nobody is rated', { skip }, async () => {
  const { milu, db } = fresh();
  const s = await eventWithSet(milu, T0);
  for (const u of ['21', '22']) { await milu.ensureWallet(u, 'U' + u, T0, 'x'); db.prepare('UPDATE milu_wallets SET points = 500 WHERE uid = ?').run(u); }
  await milu.placeBet('21', '500', 10, 1, 300, 300, T0);
  await milu.placeBet('22', '500', 10, 1, 100, 300, T0);
  await settleOne(deps(milu), s, 2, '0 - 3', T0 + 1e6);
  assert.deepStrictEqual(['21', '22'].map((u) => db.prepare('SELECT points FROM milu_wallets WHERE uid = ?').get(u).points), [500, 500]);
  assert.strictEqual((await milu.ratings(seasonOf(T0), ['21', '22'])).size, 0);
});

function fakeStartgg(state) {
  const calls = [];
  const slot = (e, u, name, score) => ({ entrant: { id: e, name, participants: [{ user: { id: u } }] }, standing: { stats: { score: { value: score } } } });
  const setOf = (x) => ({ id: x.id, state: x.state, startedAt: x.startedAt ?? null, completedAt: null, winnerId: x.winnerId ?? null, fullRoundText: 'Winners Final',
    updatedAt: 0, stream: x.stream === undefined ? { id: 's1', streamName: 'EGS' } : x.stream, phaseGroup: { phase: { id: x.phase || 'p2' } }, event: { id: 10 },
    games: x.games || [], slots: [slot('e1', 101, 'A', x.s1 ?? null), slot('e2', 102, 'B', x.s2 ?? null)] });
  const f = async (_url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const name = /query (\w+)/.exec(body.query)[1];
    let data;
    if (name === 'MiluQueue') data = { tournament: { streamQueue: [{ stream: { id: 's1', streamName: 'EGS' }, sets: state.queue.map(setOf) }] } };
    else if (name === 'MiluSets') data = { event: { sets: { pageInfo: { totalPages: 1 }, nodes: state.sets.map(setOf) } } };
    else if (name === 'MiluTournament') data = { tournament: { id: 1, name: '篝火#17', slug: 'tournament/kaga17', startAt: T0 / 1000, endAt: T0 / 1000 + 86400, streams: [{ id: 's1', streamName: 'EGS', streamSource: 'YOUTUBE' }],
      events: [{ id: 10, name: 'Singles', startAt: T0 / 1000, state: 'ACTIVE', numEntrants: 1500, phases: [{ id: 'p1', name: '[DAY 1] TOP 1536', phaseOrder: 1, groupCount: 64 }, { id: 'p2', name: '[DAY 2] TOP 256', phaseOrder: 2, groupCount: 2 }] }] } };
    return new Response(JSON.stringify({ data }), { status: 200 });
  };
  f.calls = calls;
  return f;
}

test('staff register an event from its URL; the main bracket comes from the phase rule', { skip }, async () => {
  const { milu } = fresh();
  const d = deps(milu, fakeStartgg({ queue: [], sets: [] }));
  assert.strictEqual((await handleMiluAdmin(d, { token: await tok('5'), op: 'list' }, T0)).body.error.code, 'not_admin');
  const look = await handleMiluAdmin(d, { token: await tok('1'), op: 'lookup', url: 'https://www.start.gg/tournament/kaga17/details' }, T0);
  assert.strictEqual(look.body.ok, true, JSON.stringify(look.body));
  assert.strictEqual(look.body.tournament.trusted, true);
  assert.deepStrictEqual(look.body.events[0].main, ['p2']);
  const reg = await handleMiluAdmin(d, { token: await tok('1'), op: 'register', slug: 'kaga17', event_id: 10, delay_s: 15, operators: ['9'] }, T0);
  assert.strictEqual(reg.body.ok, true, JSON.stringify(reg.body));
  assert.deepStrictEqual(reg.body.event.main_phases, ['p2']);
  assert.strictEqual(reg.body.event.delay_s, 15);
});

test('sync: queued on the stream, live from startedAt, game 1 closes it, the result settles it, a reset undoes it', { skip }, async () => {
  const { milu, db } = fresh();
  await milu.putEvent({ event_id: 10, tournament_slug: 'kaga17', name: 'KAGA', starts_ms: T0 - 3600e3, ends_ms: T0 + 20 * 3600e3, main_phases: ['p2'], operators: ['9'],
    delay_s: 0, state: 'active', created_by: '1', created_at: 'x' });
  const st = { queue: [{ id: 700, state: 1 }, { id: 701, state: 1, phase: 'p1' }], sets: [] };
  const fetchFn = fakeStartgg(st);
  const d = deps(milu, fetchFn);
  const view = async (at, token) => (await handleMiluView(d, token ? { token } : {}, at)).body;
  let v = await view(T0);
  assert.deepStrictEqual(v.sets.map((s) => [s.id, s.state, s.open]), [['700', 'queued', false]]);   // 701 is in the pools
  // It started on start.gg 30 s ago
  st.queue = [];
  st.sets = [{ id: 700, state: 2, startedAt: Math.floor((T0 + 20e3) / 1000) }];
  v = await view(T0 + 50e3);
  const s700 = v.sets.find((s) => s.id === '700');
  assert.strictEqual(s700.state, 'live');
  assert.strictEqual(s700.open, true);
  assert.strictEqual(s700.closes_ms, Math.floor((T0 + 20e3) / 1000) * 1000 + MILU_WINDOW_MS);
  for (const u of ['31', '32']) await handleMiluMe(d, { token: await tok(u) }, T0 + 50e3);
  assert.strictEqual((await handleMiluBet(d, { token: await tok('31'), set_id: '700', side: 1, amount: 200 }, T0 + 55e3)).body.ok, true);
  assert.strictEqual((await handleMiluBet(d, { token: await tok('32'), set_id: '700', side: 2, amount: 100 }, T0 + 56e3)).body.ok, true);
  // Views inside MILU_SYNC_GAP_MS do not read start.gg
  const n = fetchFn.calls.length;
  await view(T0 + 52e3);
  assert.strictEqual(fetchFn.calls.length, n);
  // Game 1 shows up, so it closes before the 3 minutes
  st.sets = [{ id: 700, state: 2, startedAt: Math.floor((T0 + 20e3) / 1000), games: [{ orderNum: 1, winnerId: 'e2' }] }];
  v = await view(T0 + 70e3);
  assert.strictEqual(v.sets.find((s) => s.id === '700').open, false);
  assert.strictEqual((await handleMiluBet(d, { token: await tok('31'), set_id: '700', side: 2, amount: 100 }, T0 + 71e3)).body.error.code, 'bet_closed');
  st.sets = [{ id: 700, state: 3, startedAt: Math.floor((T0 + 20e3) / 1000), winnerId: 'e2', s1: 1, s2: 3 }];
  await runMiluSync(d, T0 + 20 * 60e3);
  let row = await milu.getSet('700');
  assert.deepStrictEqual([row.state, row.winner, row.score], ['settled', 2, '1 - 3']);
  const pts = (u) => db.prepare('SELECT points FROM milu_wallets WHERE uid = ?').get(u).points;
  assert.deepStrictEqual([pts('31'), pts('32')], [800, 1200]);
  const me = (await handleMiluView(d, { token: await tok('32') }, T0 + 20 * 60e3 + 1)).body.me;
  assert.strictEqual(me.bets[0].payout, 300);
  // The TO resets the set on start.gg, so points and ratings go back and it settles the other way
  st.sets = [{ id: 700, state: 2, startedAt: Math.floor((T0 + 20e3) / 1000) }];
  await runMiluSync(d, T0 + 21 * 60e3);
  row = await milu.getSet('700');
  assert.strictEqual(row.state, 'live');
  assert.deepStrictEqual([pts('31'), pts('32')], [800, 900]);
  st.sets = [{ id: 700, state: 3, startedAt: Math.floor((T0 + 20e3) / 1000), winnerId: 'e1', s1: 3, s2: 2 }];
  await runMiluSync(d, T0 + 22 * 60e3);
  assert.deepStrictEqual([pts('31'), pts('32')], [1100, 900]);
  // A DQ voids the set
  st.sets = [{ id: 700, state: 3, startedAt: Math.floor((T0 + 20e3) / 1000), winnerId: 'e1', s1: 0, s2: -1 }];
  await runMiluSync(d, T0 + 23 * 60e3);
  assert.strictEqual((await milu.getSet('700')).state, 'void');
  assert.deepStrictEqual([pts('31'), pts('32')], [1000, 1000]);
});

test('manual start by an operator; the rating table, the account page shows history only to its owner', { skip }, async () => {
  const { milu } = fresh();
  await eventWithSet(milu, T0, { set_id: '600', state: 'queued', start_ms: null, deadline_ms: null, start_src: '' });
  const d = deps(milu);
  assert.strictEqual((await handleMiluAdmin(d, { token: await tok('5'), op: 'start', set_id: '600' }, T0)).body.error.code, 'not_admin');
  const st = await handleMiluAdmin(d, { token: await tok('9'), op: 'start', set_id: '600' }, T0);
  assert.strictEqual(st.body.ok, true);
  const s = await milu.getSet('600');
  assert.deepStrictEqual([s.state, s.start_src, s.deadline_ms], ['live', 'manual', T0 + MILU_WINDOW_MS]);
  // start.gg later reports another start time and the manual one stays
  await milu.upsertSets([{ ...s, start_ms: T0 - 300e3, start_src: 'startgg', deadline_ms: T0 - 300e3 + MILU_WINDOW_MS }]);
  assert.strictEqual((await milu.getSet('600')).start_ms, T0);
  for (const u of ['41', '42', '43']) await handleMiluMe(d, { token: await tok(u) }, T0);
  await handleMiluBet(d, { token: await tok('41'), set_id: '600', side: 1, amount: 100 }, T0 + 1000);
  await handleMiluBet(d, { token: await tok('42'), set_id: '600', side: 2, amount: 100 }, T0 + 1000);
  await handleMiluBet(d, { token: await tok('43'), set_id: '600', side: 2, amount: 100 }, T0 + 1000);
  await settleOne(d, await milu.getSet('600'), 1, '3 - 0', T0 + 1e6);
  const board = (await handleMiluBoard(d, {}, T0 + 1e6)).body;
  assert.deepStrictEqual(board.rows.map((r) => r.uid), ['41', '42', '43'].slice(0, 1).concat(board.rows.slice(1).map((r) => r.uid)));
  assert.strictEqual(board.rows[0].place, 1);
  const pub = (await handleMiluUser(d, { uid: '41' }, T0 + 1e6)).body;
  assert.strictEqual(pub.ok, true);
  assert.strictEqual(pub.history, undefined);
  const own = (await handleMiluUser(d, { uid: '41', token: await tok('41') }, T0 + 1e6)).body;
  assert.strictEqual(own.history.length, 1);
  assert.strictEqual(own.history[0].payout, 300);
  assert.ok(own.rating > 1500);
});

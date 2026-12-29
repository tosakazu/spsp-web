'use strict';
// 結果報告のトーナメント表 (src/pages/report_bracket_view.js) の、まだ決まっていない枠の表示 (2026-12-29)。
// worker/test/fixtures/startgg_brackets.json = 終わった大会の start.gg の sets (不戦勝の試合を含む)。出場者を全部空けて描く。
//   - 表に出さない不戦勝の試合を「xx の勝者」と書かない (その前の試合までさかのぼる)
//   - 敗者側 1 回戦の枠は、勝者側の試合の「xx の敗者」
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const FX = JSON.parse(fs.readFileSync(path.join(__dirname, '../../worker/test/fixtures/startgg_brackets.json'), 'utf8'));
const groups = [...FX.de13, ...FX.pools, ...FX.reset].filter((g) => g.bracketType === 'DOUBLE_ELIMINATION');
const t = (k, v) => (k === 'report.bk.winner_of' ? 'W:' + v.x : k === 'report.bk.loser_of' ? 'L:' + v.x : k);
const isBye = (s) => s.slots.some((x) => x.prereqType === 'bye');
const view = (g) => ({ group: { b: g.bracketType, bad: false }, ents: {}, sets: g.sets.map((s) => ({ i: String(s.id), r: s.round, t: '', x: s.identifier, s: 1,
  sl: s.slots.map((x) => ({ e: null, pt: x.prereqType, pi: x.prereqId == null ? null : String(x.prereqId), pp: x.prereqPlacement })) })) });
/** 表の HTML → 試合の記号ごとの 2 つの枠の表示 */
const cells = (h) => new Map(h.split(/<div class="bk-set[ "]/).slice(1).map((x) => [x.match(/bk-head">([A-Z]+)/)[1], [...x.matchAll(/bk-name">([^<]*)</g)].map((m) => m[1])]));

test('不戦勝の試合 (表に出ない) を枠の表示に使わない', async () => {
  const { renderGroup } = await import('../../src/pages/report_bracket_view.js');
  assert.ok(groups.length >= 5);
  for (const g of groups) {
    const c = cells(renderGroup(view(g), t));
    for (const [id, sl] of c) for (const x of sl) if (/^[WL]:/.test(x)) assert.ok(c.has(x.slice(2)), `g${g.gid} ${id}: ${x}`);
  }
});

test('敗者側 1 回戦は勝者側の試合の「xx の敗者」', async () => {
  const { renderGroup } = await import('../../src/pages/report_bracket_view.js');
  // 敗者側から始まる人 (シード) のいるブロックは除く
  const list = groups.filter((g) => !g.sets.some((s) => s.round < 0 && s.slots.some((x) => x.prereqType === 'seed')));
  assert.ok(list.length >= 3);
  for (const g of list) {
    const c = cells(renderGroup(view(g), t));
    const lower = g.sets.filter((s) => s.round < 0 && !isBye(s));
    const first = Math.max(...lower.map((s) => s.round));
    const round = new Map(g.sets.map((s) => [s.identifier, s.round]));
    for (const s of lower.filter((x) => x.round === first)) for (const x of c.get(s.identifier)) {
      assert.match(x, /^L:/, `g${g.gid} ${s.identifier}`);
      assert.ok(round.get(x.slice(2)) > 0);
    }
  }
});

test('不戦勝の試合の先が前のフェーズからのシードなら未定、出場者が分かっていれば名前', async () => {
  const { renderGroup } = await import('../../src/pages/report_bracket_view.js');
  const mk = (e) => ({ group: { b: 'DOUBLE_ELIMINATION' }, ents: { 7: 'P7' }, sets: [
    { i: '1', r: 1, t: '', x: 'Z', s: 1, sl: [{ e, pt: 'seed', pi: '9', pp: null }, { e: null, pt: 'bye', pi: null, pp: null }] },
    { i: '2', r: 2, t: '', x: 'B', s: 1, sl: [{ e: null, pt: 'set', pi: '1', pp: 1 }, { e: null, pt: 'seed', pi: '8', pp: null }] }] });
  assert.strictEqual(cells(renderGroup(mk(null), t)).get('B')[0], 'report.bk.tbd');
  assert.strictEqual(cells(renderGroup(mk('7'), t)).get('B')[0], 'P7');
});

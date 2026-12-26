'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

let JSDOM = null, VirtualConsole = null;
try { ({ JSDOM, VirtualConsole } = require('jsdom')); } catch (e) { /* skip */ }
let esbuild = null;
try { esbuild = require('esbuild'); } catch (e) { /* skip */ }

const ROOT = path.resolve(__dirname, '../..');
const { built } = require('../helpers/built.cjs');
const skip = !JSDOM || !esbuild ? 'jsdom / esbuild が無い' : false;

let BUNDLE = null;
function bundle() {
  if (!BUNDLE) {
    BUNDLE = esbuild.buildSync({ entryPoints: [path.join(ROOT, 'src/pages/milurank.js')], bundle: true, write: false, format: 'iife', platform: 'browser',
      target: 'esnext', charset: 'utf8', logLevel: 'silent', absWorkingDir: ROOT }).outputFiles[0].text;
  }
  return BUNDLE;
}
const HTML = () => fs.readFileSync(path.join(ROOT, 'site/milurank/index.html'), 'utf8').replace(/<script src="[^"]*"><\/script>/g, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function open(query) {
  const errs = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => { const m = String(e && e.message); if (!/scrollTo|Not implemented/.test(m)) errs.push(m.slice(0, 300)); });
  const dom = new JSDOM(HTML(), { url: 'https://example.test/jp/milurank/' + query, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;
  w.scrollTo = () => {};
  const fetched = [];
  w.fetch = async (u) => { fetched.push(String(u)); return { ok: false, status: 404, json: async () => ({}), text: async () => '' }; };
  for (const f of ['region/config.js', 'i18n/ja.js', 'region/i18n.js']) w.eval(built(f));
  w.eval(bundle());
  return { w, d: w.document, errs, fetched, close: () => w.close() };
}
async function until(fn, ms = 3000) {
  for (let t = 0; t < ms; t += 25) { if (fn()) return true; await sleep(25); }
  return false;
}

test('demo: the live tab has the open set first with the bet form, the countdown and the staff buttons', { skip }, async () => {
  const p = open('?demo=1');
  await until(() => p.d.querySelector('.ml-set'));
  const cards = [...p.d.querySelectorAll('#ml-live .ml-set')];
  assert.ok(cards.length >= 3);
  assert.ok(cards[0].classList.contains('open'), 'the open set comes first');
  assert.match(cards[0].querySelector('.ml-state').textContent, /受付中 あと \d:\d\d/);
  assert.strictEqual(cards[0].querySelectorAll('[data-bet]').length, 2);
  assert.ok(cards[0].querySelector('[data-start]') && cards[0].querySelector('[data-void]'), 'staff buttons');
  assert.match(cards[1].querySelector('.ml-state').textContent, /まもなく/);
  assert.match(p.d.getElementById('ml-account').textContent, /2,350 pt/);
  assert.ok(!p.d.querySelector('.ml-tabs [data-tab="admin"]').hidden, 'the staff tab shows for staff');
  assert.deepStrictEqual(p.fetched.filter((u) => /\/api/.test(u)), [], 'the demo sends nothing');
  assert.deepStrictEqual(p.errs, []);
  p.close();
});

test('demo: an amount typed in stays through the redraw', { skip }, async () => {
  const p = open('?demo=1');
  await until(() => p.d.querySelector('input[data-amount="1"]'));
  const inp = p.d.querySelector('input[data-amount="1"]');
  inp.value = '230';
  inp.dispatchEvent(new p.w.Event('input', { bubbles: true }));
  p.d.querySelector('.ml-tabs [data-tab="board"]').click();
  await until(() => p.d.querySelector('#ml-board table'));
  p.d.querySelector('.ml-tabs [data-tab="live"]').click();
  await until(() => p.d.querySelector('input[data-amount="1"]'));
  assert.strictEqual(p.d.querySelector('input[data-amount="1"]').value, '230');
  p.d.querySelector('[data-quick="50"][data-set="1"]').click();
  assert.strictEqual(p.d.querySelector('input[data-amount="1"]').value, '50');
  await sleep(50);   // Let the loads started by the tab clicks finish before the window goes away
  assert.deepStrictEqual(p.errs, []);
  p.close();
});

test('demo: a bet moves the points and can be changed once', { skip }, async () => {
  const p = open('?demo=1');
  const card = () => p.d.querySelector('[data-set-card="1"]');
  await until(() => p.d.querySelector('[data-bet="1"][data-set="1"]'));
  p.d.querySelector('[data-quick="300"][data-set="1"]').click();
  p.d.querySelector('[data-bet="1"][data-set="1"]').click();
  assert.ok(await until(() => /Player A に 300 pt/.test(card().textContent)));
  assert.match(p.d.getElementById('ml-account').textContent, /2,050 pt/);
  p.d.querySelector('[data-quick="100"][data-set="1"]').click();
  p.d.querySelector('[data-bet="2"][data-set="1"]').click();
  assert.ok(await until(() => /Player B に 100 pt · 変更済み/.test(card().textContent)));
  assert.match(p.d.getElementById('ml-account').textContent, /2,250 pt/);
  assert.strictEqual(card().querySelectorAll('[data-bet]').length, 0, 'locked after one change');
  await sleep(50);
  assert.deepStrictEqual(p.errs, []);
  p.close();
});

for (const [query, sel, re] of [
  ['?demo=1&tab=board', '#ml-board table', /プロ観戦勢/],
  ['?demo=1&tab=events', '#ml-events .ml-list a', /篝火#17/],
  ['?demo=1&tab=events&event=1', '#ml-events table', /収支のランキング/],
  ['?demo=1&tab=me', '#ml-me .ml-card', /プレシーズン/],
  ['?demo=1&tab=admin', '#ml-admin #ml-ad-url', /登録した大会/],
]) {
  test(`demo ${query}: draws without errors`, { skip }, async () => {
    const p = open(query);
    assert.ok(await until(() => p.d.querySelector(sel)), sel);
    await sleep(50);
    assert.match(p.d.querySelector('main').textContent, re);
    assert.deepStrictEqual(p.errs, []);
    p.close();
  });
}

test('demo: the staff lookup lists the phases with the main bracket ticked', { skip }, async () => {
  const p = open('?demo=1&tab=admin');
  await until(() => p.d.getElementById('ml-ad-lookup'));
  p.d.getElementById('ml-ad-lookup').click();
  await until(() => p.d.querySelector('[data-reg]'));
  const ticked = [...p.d.querySelectorAll('.ml-phases input')].map((x) => x.checked);
  assert.deepStrictEqual(ticked, [false, true, true, true]);
  assert.deepStrictEqual(p.errs, []);
  p.close();
});

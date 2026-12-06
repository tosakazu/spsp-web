// 試合結果の報告 (site/report/index.html、docs/self_report_design.md)。
//   ?c=<受付>          選手の画面: 自分の試合 (台・相手のカード)・結果の報告・試合待ちの次の相手の候補
//   ?c=<受付>&admin=1  運営の画面: 試合ごとの状態・両者の報告・直す / 取り消す・設定・受付の停止
//   (c なし)            運営が受付を始める画面 (start.gg のイベント)。下位クラス (Challonge) は下位クラス作成のページから
// start.gg の試合は、ブラウザが本人のログインのトークン (user.identity) で 15 秒ごとに読む (トークンが無ければ Worker の写し)。報告は Worker (action report_submit) が
// 運営のトークンで start.gg / Challonge に送る。Challonge の試合は Worker が読む (action report_view)。
import { escapeHtml } from '../../site/js/html.js';
import SPSPI18n from '../../site/js/i18n.js';
import '../../site/nav.js';
import SpspLogin from '../../site/js/login.js';
import SpspStartggIdentity from '../../site/js/startgg_identity.js';
import SpspReportAuth from '../../site/js/report_auth.js';
import SpspStartggManager from '../../site/js/startgg_manager.js';
import SPSPCharEmoji from '../../site/js/char_emoji.js';
import { CHAR_MERGE_CANONICAL, charName, HIDDEN_CHAR_IDS } from '../../site/js/chars.js';
import FIGHTER_NUMBER from '../../site/js/fighter_number.js';
import SPSPViews from '../../site/js/views.js';
import SPSPPlayerData from '../../site/js/player_data.js';
import { attachCardFlip } from '../../site/js/card_flip.js';
import { cardBackOn, cardDataOf, cardSettled, cardTitleOf, mountNoDataCard, mountPlayerCard, redrawCards, setCardRanksHidden, warmCards } from '../../site/js/player_card_embed.js';
import SpspLive from '../../site/js/live.js';
import SpspLivePredict from '../../site/js/live_predict.js';
import { LOWER_CLASS_NAME_PAT, makeGql } from '../../site/js/live_fetch.js';
import { placementToW2W } from '../../site/js/match.js';
import SPSPLinks from '../../site/js/links.js';
import SPSPLogo from '../../site/logo.js';
import { showVictory, WIN_ANIMS } from './report_win.js';
import { mountBracketView } from './report_bracket_view.js';
import { wireGuide } from './report_guide.js';
'use strict';

const i18n = SPSPI18n.t;
SPSPI18n.apply(document);
const $ = (id) => document.getElementById(id);
const W = /** @type {any} */ (window);
const SPSP = W.SPSP || {};
const Q = new URLSearchParams(location.search);
const CODE = (Q.get('c') || '').toLowerCase();
const WANT_ADMIN = Q.get('admin') === '1' || Q.get('demo') === 'admin' || Q.get('demo') === 'admin_outage';
/** 見本の画面 (?demo=list|match|conflict|waiting|done|gate|challonge|admin|setup)。見本のデータで描くだけで、API にも start.gg にも送らない */
const DEMO = Q.get('demo') || '';
/** 見本の画面を簡素に (?simple=1): 上の帯は 1 行だけ。シードツールの案内などから開く見本用 */
const DEMO_SIMPLE = Q.get('simple') === '1';
/** 使い方ガイド (report_guide.js): 本物の画面では初めてのときだけ自動で出す。見本では ?guide=1 のときだけ出す */
const guideFor = (/** @type {'login' | 'setup' | 'admin'} */ kind) => wireGuide(kind, Q.get('guide') === '1', !!DEMO);
/** マッチングの演出 (?anim=… で固定。無ければ LINE_ANIMS から毎回ランダム、dark = 最初の暗い演出)。案を比べるための切り替え。
 * LINE_ANIMS = 線が先に走り (その間にカードを読む)、そのあとカードが入る案 (線の形・カードの入り方が違う) */
const LINE_ANIMS = ['combo', 'cross', 'wipe', 'speed', 'flip', 'ring', 'bars', 'stamp', 'stripes'];
const ANIMS = ['', 'dark', 'light', 'band', 'cards', ...LINE_ANIMS];
const ANIM = ANIMS.includes(Q.get('anim') || '') ? Q.get('anim') || '' : '';
/** 勝利の演出 (?win=… で固定。無ければ src/pages/report_win.js の WIN_ANIMS から毎回ランダム) */
const WIN = WIN_ANIMS.includes(Q.get('win') || '') ? Q.get('win') || '' : '';
/** 線の案の後ろの飾り (::before / ::after で足りない案だけ) @param {string} anim */
function animFxHtml(anim) {
  const inner = anim === 'speed' ? '<i></i>'.repeat(7) : anim === 'bars' ? '<i></i>'.repeat(8) : anim === 'stamp' ? '<b>VS</b>' : '';
  return inner ? `<div class="rp-match-fx" aria-hidden="true">${inner}</div>` : '';
}
const POLL_MS = 15000;
const ULT = 1386;   // start.gg の videogame (スマブラ SP)
const TOP_CUTS = [4, 6, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512, 768];   // worker/src/api/report_logic.ts と同じ

let INFO = null;      // report_info の report
let VIEW = null;      // report_view の応答
let MATCHES = [];     // 自分の試合 (start.gg / Challonge を同じ形に)
let ME_PID = null;    // start.gg の player id
let ME_TAG = '';      // start.gg の gamerTag (出場しているかを名前で探す)
/** この大会に出場しているか (true / false / null = まだ分からない)。false ならエラーを出す (読み直しは続け、試合が出てきたら普通の画面に) */
let ENTRANT = null;
let STAGES = null;    // [{id, name}]
let CHARS = null;     // [{id, name, emoji}]
let PRED = null;      // live_predict の予想 (start.gg の大会だけ)
let PRED_AT = 0;
let pollTimer = 0;
let FORM_OPEN = null; // 入力中の試合 (読み直しで消さない)
/** start.gg を読めなかった (障害中)。読み直しでは Worker の写し (report_view の snap) と運営が指定した試合を使う (docs §11) */
let FALLBACK = false;
/** 本人の start.gg のトークンが無い (2026-10-28 より前のログイン・延長できなかった)。障害ではないので、Worker の写しで描くだけで
 *  再ログインは求めない (報告は Worker が運営のトークンで送るので、本人のトークンは画面の読み込みにしか使わない) */
let NOTOKEN = false;
/** ブラウザから start.gg を読むのを待つ上限 (応答が無いまま止まらないように) */
const LIVE_TIMEOUT_MS = 12000;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 共通 ──────────────────────────────────────────────────────────

function sess() { return SpspLogin.session(); }
function myUid() { if (DEMO) return DEMO_ME; const s = sess(); return s && s.user ? String(s.user.id) : ''; }
function tok() { const s = sess(); return s ? s.token : ''; }
async function api(body) { return DEMO ? demoApi(body) : SpspLogin.api(body); }
function errText(r) { return (r && r.error && r.error.message) || i18n('report.err.generic'); }
function setStatus(el, text, kind) { el.textContent = text || ''; el.className = 'rp-status' + (kind ? ' rp-' + kind : ''); }

function pageUrl(code, admin) {
  return location.origin + location.pathname + '?c=' + encodeURIComponent(code) + (admin ? '&admin=1' : '');
}

const STATE_LABEL = (s) => { const k = ['reported', 'agreed', 'conflict', 'review', 'fixed', 'reset', 'pending', 'queued'].includes(s) ? s : 'none'; return i18n('report.state.' + k); };

/** 結果 {w, g} → "2-1" (側 0 から見た数) */
function scoreText(r, mySide) {
  if (!r || !r.g) return '';
  const a = r.g.filter((g) => g.w === 0).length; const b = r.g.filter((g) => g.w === 1).length;
  return mySide === 1 ? b + '-' + a : a + '-' + b;
}

// ── キャラ・ステージの一覧 ───────────────────────────────────────────

/** 報告では 1 体ずつ選ぶ。使い手ランキングでまとめている代表 id の名前 (「サムス / ダークサムス」) は前半だけにする */
const singleName = (id, name) => (CHAR_MERGE_CANONICAL[id] === id ? String(name).split(' / ')[0] : name);
async function loadChars() {
  if (CHARS) return CHARS;
  const tbl = await SPSPCharEmoji.load().catch(() => null);
  CHARS = Object.keys(tbl || {}).map(Number).filter((id) => id > 0 && !HIDDEN_CHAR_IDS.has(id))
    .map((id) => ({ id, name: singleName(id, charName(id, (tbl[id] && tbl[id].name) || String(id))), emoji: SPSPCharEmoji.emojiOf(id) || '' }))
    .sort((a, b) => (FIGHTER_NUMBER[a.id] || 999) - (FIGHTER_NUMBER[b.id] || 999) || a.name.localeCompare(b.name, 'ja'));
  return CHARS;
}

// ── キャラ選び (キャラ投票と同じ: 名前で絞り込み + 絵文字の一覧) ──────────────────

/** ひらがな→カタカナ + 小文字 (site/js/vote.js の normChar と同じ) */
const normChar = (x) => String(x).replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)).toLowerCase();
const charById = (id) => (id && CHARS ? CHARS.find((x) => x.id === Number(id)) || null : null);
function cpLabel(id) {
  const c = charById(id);
  // 選んだ後は絵文字だけ (名前を出すとボタンが大きくなる)。名前は title (押したときの一覧・マウスを乗せたとき) で分かる
  return c ? `<span class="rp-cp-em" title="${escapeHtml(c.name)}">${escapeHtml(c.emoji || '🎮')}</span>`
    : `<span class="rp-cp-nm rp-cp-none">${escapeHtml(i18n('report.char.pick'))}</span>`;
}
/** 入力欄 (hidden の値 = キャラ ID) とボタン。attr は data-char="0" など */
function charPickHtml(attr, label) {
  return `<div class="rp-cp"><span class="rp-cp-l">${escapeHtml(label)}</span><input type="hidden" ${attr} value=""><button type="button" class="rp-cp-btn" data-cp-open aria-label="${escapeHtml(label)}">${cpLabel(null)}</button></div>`;
}
function setChar(input, id) {
  input.value = id ? String(id) : '';
  const btn = input.parentElement && input.parentElement.querySelector('.rp-cp-btn');
  if (btn) { btn.innerHTML = cpLabel(input.value); const c = charById(input.value); if (c) btn.title = c.name; else btn.removeAttribute('title'); }
}
function wireCharPickers(root, m) {
  for (const b of root.querySelectorAll('[data-cp-open]')) {
    const input = b.parentElement.querySelector('input[type=hidden]');
    const k = Number(input.getAttribute('data-char') ?? input.getAttribute('data-sum-char'));
    const slot = m && m.slots ? m.slots[k] : null;
    if (slot && slot.uid) usedCharsOf(slot.uid);   // 開く前に読んでおく
    b.addEventListener('click', () => openCharPicker(input, b.getAttribute('aria-label') || '', slot && slot.uid ? usedCharsOf(slot.uid) : null));
  }
}
/** その人の使用キャラ (多い順、最大 6)。選手のデータ (characters) → 無ければ選手一覧のメインキャラ。ID は CHARS にあるものだけ */
const USED = new Map();
function usedCharsOf(uid) {
  if (!USED.has(uid)) {
    USED.set(uid, cardDataOf(uid).then((d) => {
      const ids = ((d && d.player && d.player.characters) || []).map((c) => Number(c.id));
      const main = W.__rpMain && W.__rpMain[uid];
      if (!ids.length && main) ids.push(Number(main));
      return Array.from(new Set(ids)).filter((id) => charById(id)).slice(0, 6);
    }).catch(() => []));
  }
  return USED.get(uid);
}
/** キャラの一覧を閉じた直後の押し間違い対策 (2026-11-05): 閉じた直後の CLICK_GUARD_MS は、画面のどこを押しても無視する。
 * 一覧で 2 度押した・閉じたときに画面がずれた (キーボードが閉じる) と、下にあった「送る」などを押してしまうため */
const CLICK_GUARD_MS = 600;
let pickerClosedAt = 0;
function guardClicksAfterPicker() {
  pickerClosedAt = Date.now();
  const swallow = (e) => { if (Date.now() - pickerClosedAt < CLICK_GUARD_MS) { e.preventDefault(); e.stopPropagation(); } };
  document.addEventListener('click', swallow, true);
  setTimeout(() => document.removeEventListener('click', swallow, true), CLICK_GUARD_MS + 50);
}
/** used = 使用キャラの ID (Promise)。一覧はすぐ開き、読めたらいちばん上に足す */
function openCharPicker(input, title, used) {
  const cBtn = (c, cls) => `<button type="button" class="rp-cp-c${cls}${String(c.id) === input.value ? ' sel' : ''}" data-id="${c.id}" data-name="${escapeHtml(c.name)}"><span class="em">${escapeHtml(c.emoji || '🎮')}</span><span class="nm">${escapeHtml(c.name)}</span></button>`;
  const ov = document.createElement('div');
  ov.className = 'rp-cp-ov';
  ov.innerHTML = `<div class="rp-cp-panel" role="dialog" aria-label="${escapeHtml(title)}">
    <div class="rp-cp-head"><b>${escapeHtml(title)}</b><button type="button" class="rp-link" data-cp-clear>${escapeHtml(i18n('report.char.clear'))}</button><button type="button" class="rp-cp-x" data-cp-close aria-label="${escapeHtml(i18n('report.char.close'))}">×</button></div>
    <input type="search" class="rp-cp-q" placeholder="${escapeHtml(i18n('report.char.search'))}" autocomplete="off">
    <div class="rp-cp-used" hidden></div>
    <div class="rp-cp-grid rp-cp-all">${(CHARS || []).map((c) => cBtn(c, '')).join('')}</div>
  </div>`;
  document.body.appendChild(ov);
  const close = () => { ov.remove(); document.removeEventListener('keydown', onKey); guardClicksAfterPicker(); };
  const pick = (id) => { setChar(input, id); input.dispatchEvent(new Event('change', { bubbles: true })); close(); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  ov.addEventListener('click', (e) => { if (e.target === ov) close(); });
  ov.querySelector('[data-cp-close]').addEventListener('click', close);
  ov.querySelector('[data-cp-clear]').addEventListener('click', () => pick(null));
  for (const b of ov.querySelectorAll('.rp-cp-c')) b.addEventListener('click', () => pick(b.getAttribute('data-id')));
  const btns = Array.from(ov.querySelectorAll('.rp-cp-all .rp-cp-c'));
  const usedBox = ov.querySelector('.rp-cp-used');
  let hasUsed = false;
  if (used) Promise.resolve(used).then((ids) => {
    const list = (ids || []).map(charById).filter(Boolean);
    if (!list.length || !ov.isConnected) return;
    usedBox.innerHTML = `<div class="rp-muted">${escapeHtml(i18n('report.char.used'))}</div><div class="rp-cp-grid">${list.map((c) => cBtn(c, ' rp-cp-u')).join('')}</div>`;
    for (const b of usedBox.querySelectorAll('.rp-cp-c')) b.addEventListener('click', () => pick(b.getAttribute('data-id')));
    hasUsed = true;
    usedBox.hidden = !!q.value.trim();
  }).catch(() => { /* 使用キャラが出ないだけ */ });
  const q = ov.querySelector('.rp-cp-q');
  q.addEventListener('input', () => {
    const t = normChar(q.value.trim());
    usedBox.hidden = !hasUsed || !!t;   // 絞り込み中は使用キャラの段を隠す
    let first = null;
    for (const b of btns) { const hit = !t || normChar(b.getAttribute('data-name')).includes(t); b.hidden = !hit; if (hit && !first) first = b; }
    for (const b of btns) b.classList.toggle('hit', !!t && b === first);
  });
  // Enter で絞り込みの先頭を選ぶ
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); const b = btns.find((x) => !x.hidden); if (b) pick(b.getAttribute('data-id')); } });
  // 検索欄に入るのはマウスの端末だけ (スマホで開くたびにキーボードが出て画面がずれ、閉じたときの押し間違いのもとになる)
  try { if (!(W.matchMedia && W.matchMedia('(pointer: coarse)').matches)) q.focus(); } catch (e) { /* 入力欄に移れないだけ */ }
}

const STAGE_KEY = 'spsp_report_stages_v1';
async function loadStages(gql) {
  if (STAGES) return STAGES;
  try {
    const c = JSON.parse(localStorage.getItem(STAGE_KEY) || 'null');
    if (c && c.t > Date.now() - 7 * 86400e3 && Array.isArray(c.s)) { STAGES = c.s; return STAGES; }
  } catch (e) { /* 読み直す */ }
  if (!gql) return [];
  try {
    const j = await gql('query SpspStages($id: ID!) { videogame(id: $id) { stages { id name } } }', { id: ULT });
    STAGES = ((j.data && j.data.videogame && j.data.videogame.stages) || []).map((s) => ({ id: Number(s.id), name: String(s.name || '') }));
    try { localStorage.setItem(STAGE_KEY, JSON.stringify({ t: Date.now(), s: STAGES })); } catch (e) { /* 毎回読むだけ */ }
  } catch (e) { STAGES = []; }
  return STAGES;
}

// ── start.gg の自分の試合 (本人のトークンでブラウザから) ─────────────────

const SLOT_FIELDS = 'prereqType prereqId prereqPlacement entrant { id name initialSeedNum participants { user { id } player { gamerTag } } } standing { stats { score { value } } }';
const setFields = (extra) => `id state round fullRoundText identifier totalGames winnerId lPlacement ${extra}
  phaseGroup { id displayIdentifier phase { id name groupCount } }
  slots { ${SLOT_FIELDS} }
  games { orderNum winnerId stage { id } selections { entrant { id } character { id } } }`;
const EXTRA = 'station { number } stream { streamName streamSource }';   // 台・配信台 (読めなければ外して読み直す)
let useExtra = true;

async function gqlData(gql, query, vars) {
  const j = await gql(query, vars);
  if (j && j.errors && j.errors.length) { const e = new Error('gql: ' + String(j.errors[0].message || '')); throw e; }
  return j.data || {};
}

async function startggSets(gql) {
  if (!ME_PID) {
    const d = await gqlData(gql, 'query SpspReportMe { currentUser { id player { id gamerTag } } }', {});
    ME_PID = d.currentUser && d.currentUser.player ? String(d.currentUser.player.id) : null;
    ME_TAG = d.currentUser && d.currentUser.player ? String(d.currentUser.player.gamerTag || '') : '';
    if (!ME_PID) return [];
  }
  const q = (ex) => `query SpspReportMine($eventId: ID!, $pid: ID!) { event(id: $eventId) {
    sets(perPage: 40, page: 1, sortType: RECENT, filters: { playerIds: [$pid], hideEmpty: false }) { nodes { ${setFields(ex)} } } } }`;
  let d;
  try { d = await gqlData(gql, q(useExtra ? EXTRA : ''), { eventId: INFO.event_id, pid: ME_PID }); } catch (e) {
    if (!useExtra || !/gql/.test(String(e.message))) throw e;
    useExtra = false;
    d = await gqlData(gql, q(''), { eventId: INFO.event_id, pid: ME_PID });
  }
  const nodes = (d.event && d.event.sets && d.event.sets.nodes) || [];
  const out = nodes.map(fromStartgg).filter(Boolean);
  // 試合が無いとき: 出場しているか (ブラケットが始まる前は試合が無い)。出ている大会の一覧 (新しい順) か、出場者を名前で探して本人が居るか
  if (out.length) ENTRANT = true;
  else if (ENTRANT !== true) ENTRANT = await isEntrant(gql).catch(() => null);
  // 試合待ち: 相手の枠の前の試合 (2 段まで) を読んで候補にする
  for (const m of out) {
    if (m.state !== 'waiting') continue;
    m.prereq = await Promise.all(m.rawSlots.map((s, i) => (m.slots[i] ? null : prereqOf(gql, s, CAND_DEPTH))));
  }
  return out;
}

/** 本人がこのイベントの出場者か (分からなければ null) */
async function isEntrant(gql) {
  const ev = String(INFO.event_id);
  const u = await gqlData(gql, 'query SpspReportMyEvents { currentUser { events(query: { perPage: 50, page: 1 }) { nodes { id } } } }', {}).catch(() => null);
  const evs = u && u.currentUser && u.currentUser.events ? u.currentUser.events.nodes || [] : null;
  if (evs && evs.some((e) => e && String(e.id) === ev)) return true;
  if (!ME_TAG) return evs ? false : null;
  const d = await gqlData(gql, `query SpspReportEntrant($eventId: ID!, $name: String) { event(id: $eventId) {
    entrants(query: { perPage: 20, page: 1, filter: { name: $name } }) { nodes { participants { user { id } } } } } }`, { eventId: INFO.event_id, name: ME_TAG });
  const ns = (d.event && d.event.entrants && d.event.entrants.nodes) || [];
  return ns.some((n) => (n.participants || []).some((p) => p.user && String(p.user.id) === myUid()));
}

function slotFromStartgg(s) {
  const e = s && s.entrant;
  if (!e) return null;
  const p = (e.participants || [])[0] || {};
  return { id: String(e.id), name: String(e.name || (p.player && p.player.gamerTag) || ''), uid: p.user ? String(p.user.id) : null,
    seed: e.initialSeedNum || null, score: s.standing && s.standing.stats && s.standing.stats.score ? s.standing.stats.score.value : null };
}

function fromStartgg(s) {
  if (!s || !/^\d+$/.test(String(s.id))) return null;   // preview_ の set (ブラケットの開始前) は報告できない
  const rawSlots = s.slots || [];
  const slots = [slotFromStartgg(rawSlots[0]), slotFromStartgg(rawSlots[1])];
  const uid = myUid();
  const mySide = slots[0] && slots[0].uid === uid ? 0 : slots[1] && slots[1].uid === uid ? 1 : null;
  if (mySide === null) return null;
  const complete = Number(s.state) === 3;
  const winner = complete ? (slots[0] && String(s.winnerId) === slots[0].id ? 0 : slots[1] && String(s.winnerId) === slots[1].id ? 1 : null) : null;
  const games = (s.games || []).slice().sort((a, b) => a.orderNum - b.orderNum).map((g) => ({
    w: slots[0] && String(g.winnerId) === slots[0].id ? 0 : 1,
    c: [0, 1].map((k) => { const sel = (g.selections || []).find((x) => x.entrant && slots[k] && String(x.entrant.id) === slots[k].id); return sel && sel.character ? Number(sel.character.id) : null; }),
    s: g.stage ? Number(g.stage.id) : null,
  }));
  const sc = slots.map((x) => (x && x.score !== null && x.score !== undefined ? Number(x.score) : null));
  const phase = s.phaseGroup && s.phaseGroup.phase ? s.phaseGroup.phase.name : '';
  return {
    id: String(s.id), kind: 'startgg', state: complete ? 'complete' : slots[0] && slots[1] ? 'open' : 'waiting', started: Number(s.state) === 2,
    round: s.fullRoundText || '', pool: s.phaseGroup && !(s.phaseGroup.phase && s.phaseGroup.phase.groupCount === 1) ? s.phaseGroup.displayIdentifier : '', phase,   // ブロックが 1 つだけのフェーズは番号 (「1」) を出さない
   
    groupId: s.phaseGroup && s.phaseGroup.id != null ? String(s.phaseGroup.id) : null,
    roundNum: Number.isInteger(s.round) ? s.round : null, phaseKey: s.phaseGroup && s.phaseGroup.phase && s.phaseGroup.phase.id != null ? String(s.phaseGroup.phase.id) : null,
    station: s.station && s.station.number ? s.station.number : null,
    stream: s.stream && s.stream.streamName ? { name: s.stream.streamName, source: s.stream.streamSource } : null,
    slots, mySide, winner, score: complete && sc[0] !== null && sc[1] !== null ? sc : null, games,
    totalGames: s.totalGames || null, lPlacement: s.lPlacement || null, isClass: LOWER_CLASS_NAME_PAT.test(phase || '') || LOWER_CLASS_NAME_PAT.test(INFO.name || ''),
    rawSlots, prereq: [null, null],
  };
}

/** 枠の前の試合 (候補)。depth 段までさかのぼる */
/** 次の相手の候補をさかのぼる段数 (3 段 = 最大 8 人)。それより前は「まだ決まっていない枠」とだけ出す */
const CAND_DEPTH = 3;
async function prereqOf(gql, slot, depth) {
  if (!slot || slot.prereqType !== 'set' || !/^\d+$/.test(String(slot.prereqId)) || depth <= 0) return null;
  let d;
  try {
    d = await gqlData(gql, `query SpspReportPre($id: ID!) { set(id: $id) { id state fullRoundText ${useExtra ? 'station { number }' : ''} slots { ${SLOT_FIELDS} } } }`, { id: String(slot.prereqId) });
  } catch (e) { return null; }
  const s = d.set;
  if (!s) return null;
  const raw = s.slots || [];
  const slots = [slotFromStartgg(raw[0]), slotFromStartgg(raw[1])];
  const out = { id: String(s.id), state: Number(s.state) === 3 ? 'complete' : Number(s.state) === 2 ? 'playing' : 'pending', round: s.fullRoundText || '',
    station: s.station && s.station.number ? s.station.number : null, loser: Number(slot.prereqPlacement) === 2, slots, deeper: [null, null] };
  if (depth > 1) out.deeper = await Promise.all(raw.map((r, i) => (slots[i] ? null : prereqOf(gql, r, depth - 1))));
  return out;
}

/** Challonge の試合 (report_view の challonge.matches) を同じ形に */
function fromChallonge(c) {
  if (!c || !c.participant) return [];
  const me = String(c.participant.id);
  return (c.matches || []).map((m) => {
    const slots = (m.slots || []).map((s) => (s ? { id: String(s.id), name: s.name || '', uid: s.users && s.users[0] ? String(s.users[0]) : null, seed: s.seed || null } : null));
    while (slots.length < 2) slots.push(null);
    const mySide = slots[0] && slots[0].id === me ? 0 : slots[1] && slots[1].id === me ? 1 : null;
    if (mySide === null) return null;
    const complete = m.state === 'complete';
    const prereq = (m.prereq || [null, null]).map((p) => (p ? { id: String(p.match_id), state: p.state === 'complete' ? 'complete' : p.state === 'open' ? 'playing' : 'pending', round: '',
      station: null, loser: !!p.loser, slots: (p.slots || []).map((s) => (s ? { id: String(s.id), name: s.name || '', uid: s.users && s.users[0] ? String(s.users[0]) : null, seed: s.seed || null } : null)), deeper: [null, null] } : null));
    return {
      id: String(m.id), kind: 'challonge', state: complete ? 'complete' : slots[0] && slots[1] ? 'open' : 'waiting', started: false,
      round: m.round != null ? i18n('report.round', { n: m.round }) : '', pool: m.identifier || '', phase: '', station: null, stream: null,
      roundNum: Number.isInteger(m.round) ? m.round : null, phaseKey: 'c',
      slots, mySide, winner: m.winner, score: m.score, games: [], totalGames: null, lPlacement: m.l_placement || null, isClass: true, prereq,
    };
  }).filter(Boolean);
}

// ── start.gg に繋がらないとき (Worker の写し・運営が指定した試合、docs/self_report_design.md §11) ──────────

/** 写しの前の試合 (次の相手の候補)。prereqOf と同じ形。pre = report_view の snap.pre (試合 ID → start.gg の形) */
function prereqFromSnap(pre, slot, depth) {
  if (!slot || slot.prereqType !== 'set' || !slot.prereqId || depth <= 0) return null;
  const s = pre[String(slot.prereqId)];
  if (!s) return null;
  const raw = s.slots || [];
  const slots = [slotFromStartgg(raw[0]), slotFromStartgg(raw[1])];
  return { id: String(s.id), state: Number(s.state) === 3 ? 'complete' : Number(s.state) === 2 ? 'playing' : 'pending', round: s.fullRoundText || '',
    station: s.station && s.station.number ? s.station.number : null, loser: Number(slot.prereqPlacement) === 2, slots,
    deeper: depth > 1 ? raw.map((r, i) => (slots[i] ? null : prereqFromSnap(pre, r, depth - 1))) : [null, null] };
}
/** 写しの自分の試合 (start.gg の形なので fromStartgg がそのまま使える) */
function snapMatches(snap) {
  if (!snap) return [];
  if (snap.entrant === true || snap.entrant === false) ENTRANT = snap.entrant;
  const out = (snap.sets || []).map(fromStartgg).filter(Boolean);
  for (const m of out) if (m.state === 'waiting') m.prereq = m.rawSlots.map((s, i) => (m.slots[i] ? null : prereqFromSnap(snap.pre || {}, s, CAND_DEPTH)));
  return out;
}
/** 運営が指定した試合 (report_view の manual) を同じ形に。id = m<番号> */
function fromManual(x) {
  const slots = (x.slots || []).map((s) => (s ? { id: String(s.id), name: String(s.name || ''), uid: s.users && s.users[0] ? String(s.users[0]) : null, seed: s.seed || null, score: null } : null));
  while (slots.length < 2) slots.push(null);
  const uid = myUid();
  const mySide = slots[0] && slots[0].uid === uid ? 0 : slots[1] && slots[1].uid === uid ? 1 : null;
  if (mySide === null) return null;
  return {
    id: String(x.set_id), kind: 'startgg', manual: true, state: 'open', started: false,
    round: sideLabel(x.side), pool: x.group_name || '', phase: '',
    groupId: x.group || null, roundNum: null, phaseKey: x.phase || null, station: x.station || null, stream: null,
    slots, mySide, winner: null, score: null, games: [], totalGames: null, lPlacement: null,
    isClass: LOWER_CLASS_NAME_PAT.test(x.group_name || '') || LOWER_CLASS_NAME_PAT.test((INFO && INFO.name) || ''),
    rawSlots: [], prereq: [null, null],
  };
}
/** SPSP に保存してまだ start.gg に無い結果 (queued) の試合は、終わった試合として出す (start.gg は止まっているので次の試合は運営が指定する) */
function overlayHeld(list) {
  for (const m of list) {
    const row = rowOf(m.id);
    if (!row || row.state !== 'queued' || m.state === 'complete') continue;
    const reps = Object.values(row.reports || {});
    const mine = reps.find((x) => x.mine && x.result);
    const any = reps.find((x) => x.result);
    const r = mine ? mine.result : any ? any.result : null;
    if (!r) continue;
    const a = r.g.filter((g) => g.w === 0).length;
    Object.assign(m, { state: 'complete', winner: r.w, score: [a, r.g.length - a], held: true });
  }
  return list;
}
const outageNow = () => !!((VIEW && VIEW.outage) || (FALLBACK && !NOTOKEN));
const hhmm = (ms) => { if (!ms) return ''; const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
/** 障害中の帯 (選手の画面)。いつから・未反映の数・試合の情報がいつの時点か */
function outageBannerHtml() {
  if (!outageNow()) return '';
  const o = VIEW && VIEW.outage;
  const held = (VIEW && VIEW.sets ? VIEW.sets : []).filter((r) => r.state === 'queued').length;
  const snapAt = VIEW && VIEW.snap && VIEW.snap.synced_ms ? hhmm(VIEW.snap.synced_ms) : '';
  const head = o && o.since_ms ? i18n('report.outage.banner_since', { t: hhmm(o.since_ms) }) : i18n('report.outage.banner');
  const sub = [i18n('report.outage.player_help'), held ? i18n('report.outage.held', { n: held }) : '', snapAt ? i18n('report.outage.snap_at', { t: snapAt }) : ''].filter(Boolean).join(' ');
  return `<div class="rp-banner rp-warn rp-outage">⚠ ${escapeHtml(head)}<div class="rp-outage-sub">${escapeHtml(sub)}</div></div>`;
}

// ── 予想 (勝ったら・負けたら・ここまでの変化。start.gg の大会で速報に載っているときだけ) ──

async function loadPrediction(force) {
  if (DEMO) return PRED;
  if (!INFO || INFO.kind !== 'startgg' || !myUid()) return null;
  if (!force && PRED && Date.now() - PRED_AT < 60000) return PRED;
  try {
    const uid = myUid();
    const docs = await SpspLive.load(uid);
    const hit = docs.find((x) => String((x.summary && x.summary.event_id) || (x.doc && x.doc.event_id)) === String(INFO.event_id));
    if (!hit) { PRED = { none: true }; PRED_AT = Date.now(); return PRED; }
    const [player, meta] = await Promise.all([SPSPPlayerData.load(SPSP.data || '', uid), fetch((SPSP.data || '') + 'meta.json').then((r) => r.json())]);
    const pr = SpspLivePredict.create({ uid, player, data: SPSP.data || '', meta, utcOffset: (SPSP.site && SPSP.site.utcOffset) || '+00:00' });
    const p = await pr.predict(hit.doc);
    PRED = p ? { p, doc: hit.doc } : { none: true };
  } catch (e) { PRED = { none: true }; }
  PRED_AT = Date.now();
  return PRED;
}

const fmtDelta = (d) => (d == null || !Number.isFinite(d) ? '—' : (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(1));

function predHtml(m) {
  if (!PRED || PRED.none || !PRED.p || !PRED.p.bt) return `<p class="rp-muted">${escapeHtml(i18n('report.pred.none'))}</p>`;
  const bt = PRED.p.bt;
  let h = '';
  if (m && m.state === 'open') {
    h += `<div class="rp-pred-row"><span>${escapeHtml(i18n('report.pred.win'))}</span><b class="rp-up">${fmtDelta(bt.ifWin && bt.ifWin[m.id])}</b></div>`;
  }
  const done = MATCHES.filter((x) => x.state === 'complete' && bt.perSet && bt.perSet[x.id] != null).reverse();
  if (done.length) {
    let sum = 0;
    h += `<table class="rp-hist"><tr><th>${escapeHtml(i18n('report.pred.round'))}</th><th>${escapeHtml(i18n('report.pred.opp'))}</th><th></th><th>${escapeHtml(i18n('report.pred.delta'))}</th><th>${escapeHtml(i18n('report.pred.total'))}</th></tr>`;
    for (const x of done) {
      const d = bt.perSet[x.id]; sum += d;
      const opp = x.slots[1 - x.mySide];
      h += `<tr><td>${escapeHtml(x.round)}</td><td>${escapeHtml(opp ? opp.name : '')}</td><td>${x.winner === x.mySide ? '○' : '●'}</td>`
        + `<td class="${d >= 0 ? 'rp-up' : 'rp-down'}">${fmtDelta(d)}</td><td>${fmtDelta(sum)}</td></tr>`;
    }
    h += '</table>';
  }
  if (PRED.p.tjpr) h += `<p class="rp-muted">${escapeHtml(i18n('report.pred.tjpr', { d: fmtDelta(PRED.p.tjpr.delta) }))}</p>`;
  h += `<p class="rp-muted">${escapeHtml(i18n('report.pred.note'))}</p>`;
  return h;
}

// ── 画面: 選手 ─────────────────────────────────────────────────────

function gateOf(m) {
  const s = (INFO && INFO.settings) || {};
  if (s.opens_ms && Date.now() < s.opens_ms) return i18n('report.gate.not_open', { t: fmtOpen(s.opens_ms) });
  if (s.classes_only && !m.isClass) return i18n('report.gate.classes_only');
  if (s.top_cut && m.lPlacement && m.lPlacement <= s.top_cut) return i18n('report.gate.top_cut', { n: s.top_cut });
  return '';
}

// ── start.gg / Challonge へのリンク ───────────────────────────────────

const SGG = 'https://www.start.gg/';
/** イベントの slug (tournament/x/event/y)。形が違えば '' */
function eventSlug() { const sl = INFO && INFO.kind === 'startgg' ? String(INFO.slug || '') : ''; return /^tournament\/[\w-]+\/event\/[\w-]+$/.test(sl) ? sl : ''; }
/** Challonge のトーナメントの URL (https://challonge.com/… だけ) */
function challongeUrl() { const u = INFO && INFO.kind === 'challonge' ? String(INFO.slug || '') : ''; return /^https:\/\/([\w-]+\.)?challonge\.com\/[\w\/-]+$/.test(u) ? u : ''; }
/** ブラケット (その試合のあるプール) のページ。リンクはこれ 1 つだけ出す (2026-10-30、多すぎたので)。m が無ければイベントのブラケット */
function bracketUrl(m) {
  const sl = eventSlug();
  if (sl && m && m.phaseKey && m.groupId) return SGG + sl + '/brackets/' + m.phaseKey + '/' + m.groupId;
  return sl ? SGG + sl + '/brackets' : challongeUrl();
}
const extLink = (href, label) => (href ? `<a class="rp-ext" href="${escapeHtml(href)}" target="_blank" rel="noopener">${escapeHtml(label)} ↗</a>` : '');
/** その試合のあるトーナメント (ブラケット) へのリンク */
const bracketLink = (m) => extLink(bracketUrl(m), i18n('report.link.bracket', { site: INFO && INFO.kind === 'challonge' ? 'Challonge' : 'start.gg' }));
function matchLinks(m) {
  const b = bracketLink(m);
  return b ? `<div class="rp-links">${b}</div>` : '';
}
/** プール・ラウンドと、ブラケットへのリンク (1 行)。何先は「結果を報告」の見出しに出す */
function roundHtml(m) {
  return `<div class="rp-round">${escapeHtml([m.phase, m.pool, m.round].filter(Boolean).join(' · '))} ${bracketLink(m)}</div>`;
}

function rowOf(setId) { return VIEW && VIEW.sets ? VIEW.sets.find((x) => x.set_id === setId) : null; }

/** 台・配信台 */
function stationHtml(m) {
  const parts = [];
  if (m.station) parts.push(`<span class="rp-station">🎮 ${escapeHtml(i18n('report.station', { n: m.station }))}</span>`);
  if (m.stream) parts.push(`<span class="rp-stream">📺 ${escapeHtml(i18n('report.stream'))}${m.stream.name ? ' · ' + escapeHtml(m.stream.name) : ''}</span>`);
  return parts.length ? `<div class="rp-stations">${parts.join('')}</div>` : '';
}

/**
 * VS = 自分のカード・VS・相手のカード (2026-10-30、名前の文字の VS はやめた)。二つ名・名前はカードに出る。
 * カードが読み込まれるまでと SPSP にデータが無い人 (初参加・start.gg のアカウントが無い) は名前だけのカード、相手が未定なら札を出す
 */
/** VS のカード。読み込むまでは同じ大きさの空の枠、SPSP にデータが無い人 (初参加・start.gg のアカウントがつながっていない) は NO DATA のカード */
function vsCardHtml(slot, cls, after) {
  if (!slot) return `<div class="rp-vs-side ${cls}"><div class="rp-plate"><span class="rp-plate-n">${escapeHtml(i18n('report.tbd'))}</span></div>${after || ''}</div>`;
  const front = `<div class="rp-card rp-vs-card pcard rp-card-wait"${slot.uid ? ` data-card-uid="${escapeHtml(slot.uid)}"` : ''} data-card-name="${escapeHtml(slot.name)}"></div>`;
  // SPSP の選手は裏返せる (プレイヤーページと同じ裏面: 英字名・大会シール、2026-11-12)。動かし方もプレイヤーページと同じ (js/card_flip.js:
  // 傾けるとシールが光る・横にはじくと裏返る・裏の準備ができたら 1 回だけ裏を見せる)。裏面は表を出したあとで読み (fillCards)、
  // 読み終わるまで (.pc-wait、右上に小さなグルグル) は動かせないだけで、報告の操作はそのままできる。マッチングの演出・勝ちの演出は表だけ
  const body = slot.uid && cardBackOn()
    ? `<div class="rp-card rp-flip pcard-wrap" data-flip-uid="${escapeHtml(slot.uid)}"><div class="pcard-flip">${front}<div class="pcard pcard-back rp-vs-back" aria-hidden="true"></div></div></div>`
    : front;
  return `<div class="rp-vs-side ${cls}">${body}${after || ''}</div>`;
}
/** 裏返しているカード (選手 ID)。画面を描き直しても裏のまま (裏面を読み終えたら戻す) @type {Set<string>} */
const FLIPPED = new Set();
/** 裏を見せる紹介を済ませたカード (選手 ID)。画面を描き直すたびにはやらない @type {Set<string>} */
const INTRODUCED = new Set();
function vsHtml(m) {
  const me = m.slots[m.mySide]; const op = m.slots[1 - m.mySide];
  return `<div class="rp-vs">${vsCardHtml(me, 'rp-me')}<div class="rp-vs-mid"><div class="rp-vs-mark">VS</div></div>${vsCardHtml(op, 'rp-op', showRankHtml())}</div>`;
}

// ── SPSP 順位を表示 (2026-11-11) ──
// 外すと、結果報告の画面に出る SPSP の順位を ? にする: カードの総合評価・都道府県・キャラの順位、Lv、パフォーマンス、Rank Update、大会で取った順位、実績の順位 (大会名は残す)、運営の追加の候補の順位。
// 既定はオン。見ている人の端末に覚える (localStorage)。置き場所は相手のカードの下 (試合待ちは候補の下)
const SHOW_RANK_KEY = 'spsp_report_show_rank';
let SHOW_RANK = (() => { try { return localStorage.getItem(SHOW_RANK_KEY) !== '0'; } catch (e) { return true; } })();
setCardRanksHidden(!SHOW_RANK);
/** 順位の表示 (隠しているときは ??) @param {number | null | undefined} n */
const rankText = (n) => (n == null ? '' : SHOW_RANK ? String(n) : '??');
function showRankHtml() {
  return `<label class="rp-show-rank"><input type="checkbox" data-show-rank${SHOW_RANK ? ' checked' : ''}> ${escapeHtml(i18n('report.show_rank'))}</label>`;
}
document.addEventListener('change', (e) => {
  const t = /** @type {HTMLInputElement} */ (e.target);
  if (!t || !t.matches || !t.matches('[data-show-rank]')) return;
  SHOW_RANK = t.checked;
  try { localStorage.setItem(SHOW_RANK_KEY, SHOW_RANK ? '1' : '0'); } catch (err) { /* この画面のあいだだけ */ }
  setCardRanksHidden(!SHOW_RANK);
  for (const x of document.querySelectorAll('[data-show-rank]')) /** @type {HTMLInputElement} */ (x).checked = SHOW_RANK;
  redrawCards(document);
  document.dispatchEvent(new CustomEvent('spsp:report-show-rank'));
});

/** 報告の状態 (この試合の D1 の行) */
function reportStateHtml(m) {
  const row = rowOf(m.id);
  if (!row) return '';
  let h = `<div class="rp-state rp-state-${escapeHtml(row.state)}"><b>${escapeHtml(STATE_LABEL(row.state))}</b>`;
  const mine = Object.values(row.reports || {}).find((x) => x.mine);
  const theirs = Object.values(row.reports || {}).find((x) => !x.mine);
  if (mine && mine.result) h += ` · ${escapeHtml(i18n('report.yours', { s: scoreText(mine.result, m.mySide), r: mine.result.w === m.mySide ? i18n('report.win') : i18n('report.lose') }))}`;
  if (theirs && theirs.result) h += ` · ${escapeHtml(i18n('report.theirs', { s: scoreText(theirs.result, m.mySide), r: theirs.result.w === m.mySide ? i18n('report.win') : i18n('report.lose') }))}`;
  if (row.state === 'conflict') h += `<div class="rp-warn">${escapeHtml(/^(outage|manual)/.test(row.note || '') ? i18n('report.conflict_help_offline') : i18n('report.conflict_help'))}</div>`;
  if (row.state === 'review') h += `<div class="rp-warn">${escapeHtml(i18n('report.review_help'))}</div>`;
  if (row.state === 'queued') {
const text = row.note === 'manual_wait' ? i18n('report.queued_help_wait') : /^manual/.test(row.note || '') ? i18n('report.queued_help_manual') : i18n('report.queued_help');
    h += `<div class="rp-note">${escapeHtml(text)}</div>`;
  }
  return h + '</div>';
}

/**
 * 次の相手の候補。人数は決まっていない (相手の枠の前の試合が終わっていれば 1 人、さかのぼるほど増える)。
 * 前の試合ごとに「◯◯ の勝った方 / 負けた方」としてまとめ、まだ決まっていない枠は入れ子で前の試合を出す
 */
function candidatesHtml(m) {
  let n = 0; let open = false;
  const me = m.slots[m.mySide];
  const stateText = (p) => (p.state === 'playing' ? i18n('report.cand.playing') : p.state === 'complete' ? i18n('report.cand.done') : i18n('report.cand.pending'));
  const person = (sl) => {
    n++;
    return `<div class="rp-cand">
      <div class="rp-cand-head"><b>${escapeHtml(sl.name)}</b></div>
      ${sl.uid ? `<div class="rp-card rp-card-sm pcard" data-card-uid="${escapeHtml(sl.uid)}"></div>` : ''}
    </div>`;
  };
  const route = (p) => {
    const who = p.loser ? i18n('report.cand.loser') : i18n('report.cand.winner');
    const head = (p.round ? i18n('report.cand.route', { round: p.round, who }) : who) + ' · ' + stateText(p) + (p.station ? ' · ' + i18n('report.station', { n: p.station }) : '');
    const body = p.slots.map((sl, i) => {
      if (sl) return me && sl.id === me.id ? '' : person(sl);   // 自分は相手にならない
      const d = p.deeper && p.deeper[i];
      if (d) return route(d);
      open = true;
      return `<p class="rp-muted rp-cand-tbd">${escapeHtml(i18n('report.cand.tbd'))}</p>`;
    }).join('');
    return `<div class="rp-route"><div class="rp-route-h">${escapeHtml(head)}</div><div class="rp-cands">${body}</div></div>`;
  };
  const html = m.prereq.filter(Boolean).map(route).join('');
  if (!n && !open) return `<p class="rp-muted">${escapeHtml(i18n('report.cand.none'))}</p>`;
  return `<p class="rp-muted">${escapeHtml(open ? i18n('report.cand.count_more', { n }) : i18n('report.cand.count', { n }))}</p>` + html;
}

/** カードはプレイヤーページと同じもの (js/player_card_embed.js: データ・設定・二つ名・フォントとも同じ)。データが無ければ VS は NO DATA のカード、候補は出さない */
function fillCards(root) {
  // フォントがそろって詰め直すまで (最大 2.5 秒) は灰色の枠のまま (描いてから文字の幅が変わってずれないように)
  const settle = (el) => Promise.race([cardSettled(el), new Promise((r) => setTimeout(r, 2500))]).then(() => el.classList.remove('rp-card-wait'));
  const noData = (el) => { mountNoDataCard(el, el.getAttribute('data-card-name') || ''); settle(el); };
  for (const el of root.querySelectorAll('.rp-vs-card:not([data-card-uid])')) noData(el);
  for (const el of root.querySelectorAll('[data-card-uid]')) {
    // VS のカードは裏面も (表のあとで。読み終えたら動かせるようにし、裏返していたカードは裏に戻す。初めてなら裏を 1 回見せる)
    const wrap = /** @type {HTMLElement | null} */ (el.closest('.rp-flip'));
    const back = wrap ? /** @type {HTMLElement | null} */ (wrap.querySelector('.rp-vs-back')) : null;
    const fuid = (wrap && wrap.getAttribute('data-flip-uid')) || '';
    const flip = wrap && back ? attachCardFlip(wrap, el, back, { onFlip: (on) => { if (on) FLIPPED.add(fuid); else FLIPPED.delete(fuid); } }) : null;
    const onBack = (/** @type {boolean} */ ok) => {
      if (!flip || !wrap || !wrap.isConnected) return;
      flip.ready();
      if (FLIPPED.has(fuid)) flip.setFlipped(true);
      // 裏を 1 回見せるのは、マッチングの演出が終わってから (幕の下で回って、飛ばしたときに途中から見えないように。演出は裏面を待たない)
      else if (ok && !INTRODUCED.has(fuid)) MATCH_ANIM.then(() => {
        if (!wrap.isConnected || INTRODUCED.has(fuid) || FLIPPED.has(fuid)) return;
        INTRODUCED.add(fuid);
        flip.intro();
      });
    };
    mountPlayerCard(el, el.getAttribute('data-card-uid'), { back, onBack }).then((ok) => {
      if (!el.isConnected) return;
      if (ok) { settle(el); return; }
      if (wrap) wrap.classList.remove('pc-wait');   // 裏面は無い (グルグルを消す。動かせるが裏は空なので裏返さない)
      if (wrap) wrap.classList.remove('pcard-wrap');
      if (el.hasAttribute('data-card-name')) noData(el);   // VS: SPSP にデータが無い人
      else el.remove();   // 次の相手の候補: 名前は上に出ているのでカードは出さない
    }).catch(() => { /* カードが出ないだけ */ });
  }
}

/** 運営の設定の何先 (無ければ null)。worker/src/api/report_logic.ts の ftOf と同じ。これがあるとサーバもスコアを確かめる */
function ftSet(m) {
  const ft = INFO && INFO.settings && INFO.settings.ft;
  const rule = ft && m.phaseKey ? ft[m.phaseKey] : null;
  if (!rule) return null;
  const r = m.roundNum;
  if (rule.g && r !== null && r !== undefined && (r === rule.g.n || r === rule.g.n + 1)) return r === rule.g.n ? rule.g.a : rule.g.r;   // GF / GF2 (worker の ftOf と同じ)
  const sd = r !== null && r !== undefined && r < 0 ? rule.l : rule.w;
  if (sd.from === null || sd.from === undefined) return sd.a;
  if (r === null || r === undefined) return null;
  if (r === 0) return sd.b;
  return Math.abs(r) >= sd.from ? sd.b : sd.a;
}
/**
 * 何先か: 運営の設定 → 分からなければ null。
 * start.gg の totalGames は使わない (実際の大会では 2 先のラウンドでも全部 5 のまま、2026-10-30 確認)
 */
function ftOf(m) {
  return ftSet(m);
}
const ftHtml = (m) => { const n = ftOf(m); return n ? `<span class="rp-ft">${escapeHtml(i18n('report.ft', { n }))}</span>` : ''; };

const MAX_GAMES = 9;   // worker の MAX_GAMES と同じ
const SCORE_OTHER = 'x';

/**
 * ステージの選択肢: 大会でよく使うステージ (start.gg の stage id) を先に表示言語の名前で、残りは「その他」に start.gg の名前で。
 * start.gg の一覧は 100 以上あって英語名なので、そのままでは選びにくい (2026-10-30 実データで確認)
 */
const COMMON_STAGES = [311, 484, 328, 378, 387, 397, 348, 513, 497, 407, 353, 406];
function stageOpts(stages) {
  const o = (id, name) => `<option value="${id}">${escapeHtml(name)}</option>`;
  const ids = new Set(stages.map((x) => x.id));
  const common = COMMON_STAGES.filter((id) => ids.has(id));
  const rest = stages.filter((x) => !COMMON_STAGES.includes(x.id));
  if (!common.length) return `<option value="">—</option>` + rest.map((x) => o(x.id, x.name)).join('');
  return `<option value="">—</option>` + common.map((id) => o(id, i18n('report.stage.' + id))).join('')
    + (rest.length ? `<optgroup label="${escapeHtml(i18n('report.stage_other'))}">${rest.map((x) => o(x.id, x.name)).join('')}</optgroup>` : '');
}

/**
 * 結果の入力欄。まとめて (既定) = 名前の隣でスコアを選ぶ・キャラ / 1 戦ごと = ゲームごとの勝者・キャラ・ステージ。
 * 運営の直し (m.admin、運営の画面) も同じ欄で、「自分 / 相手」の代わりに両者の名前を出す (mySide = 0)
 */
const winLabel = (m, k) => (m.admin ? i18n('report.admin.winner', { name: m.slots[k] ? m.slots[k].name : '' }) : (k === m.mySide ? i18n('report.i_won') : i18n('report.opp_won')));
const charLabel = (m, k) => (m.admin ? i18n('report.admin.char', { name: m.slots[k] ? m.slots[k].name : '' }) : (k === m.mySide ? i18n('report.my_char') : i18n('report.opp_char')));
function formHtml(m) {
  const ft = ftOf(m);
  const n = ft ? 2 * ft - 1 : MAX_GAMES;   // 1 戦ごとの欄の数 (何先が分からなければ最大まで、決着は勝ち越しで)
  const stages = STAGES || [];
  const opt = (list, sel) => `<option value="">—</option>` + list.map((x) => `<option value="${x.id}"${x.id === sel ? ' selected' : ''}>${escapeHtml((x.emoji ? x.emoji + ' ' : '') + x.name)}</option>`).join('');
  const withChars = m.kind === 'startgg';
  let rows = '';
  for (let i = 0; i < n; i++) {
    rows += `<div class="rp-game" data-game="${i}">
      <div class="rp-game-no">${escapeHtml(i18n('report.game', { n: i + 1 }))}</div>
      <div class="rp-game-win">
        <button type="button" class="rp-pick" data-pick="${m.mySide}">${escapeHtml(winLabel(m, m.mySide))}</button>
        <button type="button" class="rp-pick" data-pick="${1 - m.mySide}">${escapeHtml(winLabel(m, 1 - m.mySide))}</button>
      </div>
      ${withChars ? `<div class="rp-game-sel">
        ${charPickHtml(`data-char="${m.mySide}"`, charLabel(m, m.mySide))}
        ${charPickHtml(`data-char="${1 - m.mySide}"`, charLabel(m, 1 - m.mySide))}
        ${stages.length ? `<label>${escapeHtml(i18n('report.stage'))}<select data-stage>${stageOpts(stages)}</select></label>` : ''}
      </div>` : ''}
    </div>`;
  }
  // まとめて: 両者の名前・キャラ (start.gg だけ、「キャラ選択」のボタン → 選ぶとキャラ名)・スコア (0〜3・それ以外は数を入れる) を 1 行に。ステージは選べない
  // 候補: 何先が分かれば 0〜N (運営の設定なら それ以外 は出さない)、分からなければ 0〜3 と それ以外。既定は 0 (2026-10-30)
  const top = ft || 3;
  const scoreOpts = Array.from({ length: top + 1 }, (_, x) => `<option value="${x}"${x === 0 ? " selected" : ""}>${x}</option>`).join('')
    + (ftSet(m) ? '' : `<option value="${SCORE_OTHER}">${escapeHtml(i18n('report.score_other'))}</option>`);
  const sumRow = (k) => {
    const slot = m.slots[k];
    return `<div class="rp-sum-row" data-side="${k}">
      <div class="rp-sum-name">${escapeHtml(slot ? slot.name : '')}${k === m.mySide && !m.admin ? ` <span class="rp-muted">${escapeHtml(i18n('report.you'))}</span>` : ''}</div>
      ${withChars ? `<div class="rp-sum-char">${charPickHtml(`data-sum-char="${k}"`, charLabel(m, k))}</div>` : ''}
      <select class="rp-score" data-score="${k}" aria-label="${escapeHtml(i18n('report.score'))}">${scoreOpts}</select>
      <input class="rp-score-n" type="number" inputmode="numeric" min="0" max="${MAX_GAMES}" data-score-n="${k}" hidden aria-label="${escapeHtml(i18n('report.score'))}">
    </div>`;
  };
  const sumPane = `<div class="rp-pane" data-pane="sum">
      ${sumRow(m.mySide)}${sumRow(1 - m.mySide)}
    </div>`;
  return `<form class="rp-form" data-set="${escapeHtml(m.id)}">
    <div class="rp-form-top">${m.admin ? '' : `<h3>${escapeHtml(i18n('report.form.title'))} ${ftHtml(m)}</h3>`}
      <div class="rp-tabs" role="tablist">
        <button type="button" role="tab" class="rp-tab on" data-mode="sum" aria-selected="true">${escapeHtml(i18n('report.mode.sum'))}</button>
        <button type="button" role="tab" class="rp-tab" data-mode="each" aria-selected="false">${escapeHtml(i18n('report.mode.each'))}</button>
      </div></div>
    ${sumPane}
    <div class="rp-pane" data-pane="each" hidden>
    ${withChars ? '' : `<p class="rp-muted">${escapeHtml(i18n('report.form.help_ch'))}</p>`}
    ${rows}
    </div>
    <div class="rp-form-foot"><span class="rp-sum"></span><button type="submit" class="rp-btn rp-primary">${escapeHtml(m.admin ? i18n('report.admin.fix') : i18n('report.send'))}</button></div>
    <div class="rp-status" data-form-status></div>
  </form>`;
}

/** 入力欄の動き。1 戦ごと = ゲームの勝者を押すと、決着までのゲームだけ出す。キャラは前のゲームを引き継ぐ */
function wireForm(form, m) {
  const ft = ftOf(m);
  const games = Array.from(form.querySelectorAll('.rp-game'));
  const n = games.length;
  const need = ft || null;   // null = 何先か分からない (勝ち越せば送れる)
  const picked = new Array(n).fill(null);
  let mode = 'sum';
  // キャラは空欄から (選ぶ一覧のいちばん上にその人の使用キャラを出す、2026-10-30)
  wireCharPickers(form, m);
  const submit = form.querySelector('button[type=submit]');
  /** 「2-0 で勝ち」(運営: 「A の 2-0 勝ち」)。mine / opp = mySide 側から見た数 */
  const sumText = (mine, opp, done) => {
    if (!done) return i18n('report.sum_partial', { a: mine, b: opp });
    if (!m.admin) return mine > opp ? i18n('report.sum_win', { a: mine, b: opp }) : i18n('report.sum_lose', { a: mine, b: opp });
    const w = mine > opp ? m.mySide : 1 - m.mySide;
    return i18n('report.admin.sum', { name: m.slots[w] ? m.slots[w].name : '', a: Math.max(mine, opp), b: Math.min(mine, opp) });
  };
  const setSum = (text, warn) => { const el = form.querySelector('.rp-sum'); el.textContent = text; el.classList.toggle('rp-warn', !!warn); };
  /** まとめてのスコア [側 0, 側 1] (どちらか未入力なら null) */
  const sumScore = () => [0, 1].map((k) => {
    const sel = form.querySelector(`select[data-score="${k}"]`);
    if (sel.value === '') return null;
    if (sel.value !== SCORE_OTHER) return Number(sel.value);
    const v = form.querySelector(`input[data-score-n="${k}"]`).value;
    const x = Number(v);
    return v !== '' && Number.isInteger(x) && x >= 0 && x <= MAX_GAMES ? x : null;
  });
  const refreshSum = () => {
    for (const k of [0, 1]) form.querySelector(`input[data-score-n="${k}"]`).hidden = form.querySelector(`select[data-score="${k}"]`).value !== SCORE_OTHER;
    const sc = sumScore();
    submit.disabled = true;
    if (sc[0] === null || sc[1] === null) { setSum(''); return; }
    const mine = sc[m.mySide]; const opp = sc[1 - m.mySide];
    if (mine === opp) { setSum(mine === 0 ? '' : i18n('report.sum_tie'), true); return; }   // 0-0 = まだ何も入れていない
    if (mine + opp > MAX_GAMES) { setSum(i18n('report.sum_too_many'), true); return; }
    const strict = ftSet(m);
    if (strict && Math.max(mine, opp) !== strict) { setSum(i18n('report.sum_ft', { n: strict }), true); return; }
    setSum(sumText(mine, opp, true));
    submit.disabled = false;
  };
  for (const el of form.querySelectorAll('select[data-score], input[data-score-n]')) {
    el.addEventListener('change', refreshSum);
    el.addEventListener('input', refreshSum);
  }
  const refresh = () => {
    let a = 0; let b = 0; let last = -1;
    const over = () => (need ? a >= need || b >= need : false);
    for (let i = 0; i < n; i++) {
      if (over()) { games[i].hidden = true; continue; }
      games[i].hidden = i > 0 && picked[i - 1] === null;
      if (picked[i] === null) continue;
      if (picked[i] === 0) a++; else b++;
      last = i;
    }
    for (let i = 0; i < n; i++) for (const btn of games[i].querySelectorAll('.rp-pick')) btn.classList.toggle('on', picked[i] !== null && Number(btn.getAttribute('data-pick')) === picked[i]);
    const done = need ? a >= need || b >= need : a !== b;
    const mine = m.mySide === 0 ? a : b; const opp = m.mySide === 0 ? b : a;
    setSum(last < 0 ? '' : sumText(mine, opp, done));
    submit.disabled = !done;
  };
  for (const tab of form.querySelectorAll('.rp-tab')) {
    tab.addEventListener('click', () => {
      mode = tab.getAttribute('data-mode');
      for (const t of form.querySelectorAll('.rp-tab')) { t.classList.toggle('on', t === tab); t.setAttribute('aria-selected', String(t === tab)); }
      for (const p of form.querySelectorAll('.rp-pane')) p.hidden = p.getAttribute('data-pane') !== mode;
      if (mode === 'sum') refreshSum(); else refresh();
    });
  }
  games.forEach((g, i) => {
    for (const btn of g.querySelectorAll('.rp-pick')) {
      btn.addEventListener('click', () => {
        picked[i] = Number(btn.getAttribute('data-pick'));
        for (let j = i + 1; j < n; j++) if (games[j].hidden) picked[j] = null;
        // 次のゲームのキャラは前のゲームを引き継ぐ
        if (i + 1 < n) for (const inp of g.querySelectorAll('input[data-char]')) {
          const nx = games[i + 1].querySelector(`input[data-char="${inp.getAttribute('data-char')}"]`);
          if (nx && inp.value) setChar(nx, inp.value);
        }
        refresh();
      });
    }
  });
  refreshSum();
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (submit.disabled) return;
    if (Date.now() - pickerClosedAt < CLICK_GUARD_MS) return;   // キャラの一覧を閉じた直後 (押し間違い)
    const g = [];
    const v = (sel) => (sel && sel.value ? Number(sel.value) : null);
    if (mode === 'sum') {
      const sc = sumScore();
      if (sc[0] === null || sc[1] === null || sc[0] === sc[1]) return;
      // ゲームの順は分からないので、負けた側の勝ちを先に並べる (最後のゲームは勝った側)。キャラは全ゲーム同じ・ステージなし
      const c = [v(form.querySelector('input[data-sum-char="0"]')), v(form.querySelector('input[data-sum-char="1"]'))];
      const ws = sc[0] > sc[1] ? 0 : 1;
      for (let i = 0; i < sc[1 - ws]; i++) g.push({ w: 1 - ws, c: c.slice(), s: null });
      for (let i = 0; i < sc[ws]; i++) g.push({ w: ws, c: c.slice(), s: null });
    } else {
      for (let i = 0; i < n; i++) {
        if (picked[i] === null || games[i].hidden) break;
        g.push({ w: picked[i], c: [v(games[i].querySelector('input[data-char="0"]')), v(games[i].querySelector('input[data-char="1"]'))], s: v(games[i].querySelector('select[data-stage]')) });
      }
    }
    const a = g.filter((x) => x.w === 0).length; const b = g.filter((x) => x.w === 1).length;
    const result = { w: a > b ? 0 : 1, g };
    const op = m.slots[1 - m.mySide];
    const won = result.w === m.mySide;
    if (m.admin) { await m.onSubmit(result, form); return; }
    if (!confirm(i18n('report.confirm', { opp: op ? op.name : '', s: scoreText(result, m.mySide), r: won ? i18n('report.win') : i18n('report.lose') }))) return;
    const st = form.querySelector('[data-form-status]');
    setStatus(st, i18n('report.sending'), 'busy');
    submit.disabled = true;
    // ents = この画面が見ている 2 人の並び (Worker が自分の並びと合わせる。逆なら入れ替え、違えば読み直し)
    const r = await api({ action: 'report_submit', token: tok(), code: CODE, set_id: m.id, result, ents: entsOf(m.slots) });
    if (!r || !r.ok) { setStatus(st, errText(r), 'err'); submit.disabled = false; return; }
    // offline = start.gg に送れず SPSP に保存した (障害中・運営が指定した試合)
    const sentKind = r.offline ? (r.state === 'conflict' ? 'conflict_offline' : /^manual/.test(r.note || '') && !outageNow() ? 'queued_manual'
      : r.state === 'fixed' || r.state === 'review' ? r.state : 'queued')
      : r.state === 'pending' && ['wait_delay', 'wait_both', 'wait_admin'].includes(r.note) ? r.note
      : ['reported', 'agreed', 'conflict', 'review', 'fixed'].includes(r.state) ? r.state : 'reported';
    // start.gg に送れたとき: start.gg の画面に出るまで 1〜2 分かかることがある (start.gg 側の表示の遅れ、11-05)
    const lag = !r.offline && INFO && INFO.kind === 'startgg' && (sentKind === 'reported' || sentKind === 'agreed') ? ' ' + i18n('report.sent.sgg_lag') : '';
    setStatus(st, i18n('report.sent.' + sentKind, { n: delayMin() }) + lag, r.state === 'conflict' || r.state === 'review' || r.offline ? 'warn' : 'ok');
    FORM_OPEN = null;
    // 勝った側が報告して反映できたら、勝利の演出と勝利画面 (食い違い・運営の確認待ちのときは出さない)
    if (won && ['reported', 'agreed', 'fixed', 'pending', 'queued'].includes(r.state)) await showVictory(await victoryOf(m, result), r.offline ? Promise.resolve(null) : advanceAfter(m));
    setTimeout(() => poll(true), 800);
  });
}

/** 大会名だけ (start.gg の受付の名前は「大会名 / イベント名」) */
const tourOnly = () => { const n = INFO ? String(INFO.name || '') : ''; return INFO && INFO.kind === 'startgg' && n.includes(' / ') ? n.slice(0, n.lastIndexOf(' / ')) : n; };
/** 勝利画面に出すもの。キャラ絵文字は報告で選んだキャラ (いちばん多く使ったもの)、選んでいなければその人の使用キャラ (SPSP のデータ、
 * いちばん多いもの。読むのは最大 0.8 秒)。UF (Upset Factor) = 両者のシード順位から見た番狂わせの大きさ (大会ページの UF と同じ)。1 以上のときだけ出す */
async function victoryOf(m, result) {
  const me = m.slots[m.mySide]; const op = m.slots[1 - m.mySide];
  const wins = (k) => result.g.filter((g) => g.w === k).length;
  const emojiOf = async (k) => {
    const n = new Map();
    for (const g of result.g) { const c = g.c && g.c[k]; if (c) n.set(c, (n.get(c) || 0) + 1); }
    const top = [...n].sort((a, b) => b[1] - a[1])[0];
    let c = top ? charById(top[0]) : null;
    const slot = m.slots[k];
    if (!c && slot && slot.uid) {
      const used = await Promise.race([usedCharsOf(slot.uid), new Promise((r) => setTimeout(() => r([]), 800))]);
      c = used && used.length ? charById(used[0]) : null;
    }
    return c ? c.emoji : '';
  };
  const [eMe, eOp] = await Promise.all([emojiOf(m.mySide), emojiOf(1 - m.mySide)]);
  const uf = me && op && me.seed && op.seed ? placementToW2W(me.seed) - placementToW2W(op.seed) : 0;
  const uid = myUid();
  return { me: { name: me ? me.name : '', emoji: eMe, uid: me ? me.uid : null }, op: { name: op ? op.name : '', emoji: eOp, uid: op ? op.uid : null },
    score: [wins(m.mySide), wins(1 - m.mySide)], tour: INFO ? INFO.name || '' : '', tourName: tourOnly(), phase: m.phase || '', pool: m.pool || '', round: m.round || '',
    uf: uf >= 1 ? uf : 0, url: uid ? SPSPLinks.playerHref(new URL('../', location.href).href, uid) : new URL('../', location.href).href, anim: WIN };
}

/** 勝った試合で次のフェーズに進んだか: 報告の後に自分の試合を読み直し、後のフェーズ (今の試合と違うフェーズ) に終わっていない試合があれば進出。
 * 勝者側 / 敗者側 = その試合のラウンド (start.gg は勝者側が正、敗者側が負)。start.gg が反映するのを少し待つ (3 回まで、約 4 秒)。
 * 報告の前から見えていた試合は数えない (前の試合ですでに進出していた)
 * @returns {Promise<{ phase: string, side: 'w' | 'l' | null } | null>} */
async function advanceAfter(m) {
  if (m.kind !== 'startgg' || !m.phaseKey || !GQL) return null;
  const known = new Set(MATCHES.map((x) => x.id));
  for (const wait of [600, 1200, 2000]) {
    await new Promise((r) => setTimeout(r, wait));
    const sets = await startggSets(GQL).catch(() => null);
    const next = (sets || []).find((x) => x.phaseKey && x.phaseKey !== m.phaseKey && x.state !== 'complete' && !known.has(x.id));
    if (next) return { phase: next.phase || '', side: next.roundNum > 0 ? 'w' : next.roundNum < 0 ? 'l' : null };
  }
  return null;
}

/** 演出の案をランダムに (前の試合と同じ案は続けない。前回は localStorage、読めなければ毎回ただのランダム) */
const LAST_ANIM_KEY = 'spsp_report_anim_last';
function pickAnim() {
  let last = '';
  try { last = localStorage.getItem(LAST_ANIM_KEY) || ''; } catch (e) { /* 前回が分からないだけ */ }
  const pool = LINE_ANIMS.filter((k) => k !== last);
  const a = pool[Math.floor(Math.random() * pool.length)];
  try { localStorage.setItem(LAST_ANIM_KEY, a); } catch (e) { /* 次も続けて同じになり得るだけ */ }
  return a;
}
/** マッチングのアニメーション (試合ごとに 1 回) */
const SEEN_KEY = 'spsp_report_seen_v1';
function seen(id) { try { return (JSON.parse(sessionStorage.getItem(SEEN_KEY) || '[]')).includes(id); } catch (e) { return false; } }
function markSeen(id) { try { const a = JSON.parse(sessionStorage.getItem(SEEN_KEY) || '[]'); a.push(id); sessionStorage.setItem(SEEN_KEY, JSON.stringify(a.slice(-50))); } catch (e) { /* 毎回出るだけ */ } }
/** 二つ名 (カードの設定)。読めなければ空。待つのは長くても ms まで */
function titleOf(uid, ms) {
  if (!uid) return Promise.resolve('');
  const p = cardTitleOf(uid).catch(() => '');
  return Promise.race([p, new Promise((r) => setTimeout(() => r(''), ms))]);
}
/** マッチングの演出が終わって (幕が消えて、カードの所までスクロールして) 落ち着いたら解ける。演出が無ければすぐ @type {Promise<unknown>} */
let MATCH_ANIM = Promise.resolve();
function matchAnimation(m) {
  const p = runMatchAnimation(m);
  // 前の演出がまだ出ていれば、それも待つ (もう見た試合でもう一度呼ばれても、出ている幕の下で始めない)
  const prev = MATCH_ANIM;
  MATCH_ANIM = p.then((skipped) => (skipped === undefined ? null : new Promise((r) => setTimeout(r, skipped ? 150 : 600))), () => null).then(() => prev);
  return p;
}
async function runMatchAnimation(m) {
  if (!DEMO && seen(m.id)) return;
  if (!DEMO) markSeen(m.id);
  const me = m.slots[m.mySide]; const op = m.slots[1 - m.mySide];
  warmCards([me && me.uid, op && op.uid], [me ? me.name : '', op ? op.name : '']);   // VS のカード (ふつうは poll で読み始めている)
  // 幕は先に (同じ処理の中で) 出して、下の画面が見えないようにする。中身は二つ名を読んでから (最大 1.2 秒)
  const ov = document.createElement('div');
  const anim = ANIM || pickAnim();
  const lines = LINE_ANIMS.includes(anim);
  const cards = anim === 'cards' || lines;
  ov.className = 'rp-match-ov' + (anim !== 'dark' ? ' rp-anim-' + anim : '') + (lines ? ' rp-anim-cards rp-anim-lines' : '');
  document.body.appendChild(ov);
  let skipped = false;
  let onSkip = () => {};
  const skipP = new Promise((r) => { onSkip = r; });
  ov.addEventListener('click', () => { skipped = true; onSkip(); }, { once: true });
  let [tMe, tOp] = cards ? ['', ''] : await Promise.all([titleOf(me && me.uid, 1200), titleOf(op && op.uid, 1200)]);
  if (DEMO) { tMe = tMe || i18n('report.demo.title_me'); tOp = tOp || i18n('report.demo.title_op'); }   // 見本: 二つ名が無い人には見本の二つ名
  const side = cards
    ? (slot, title, cls) => `<span class="rp-match-p ${cls}"><span class="rp-match-card pcard"${slot && slot.uid ? ` data-uid="${escapeHtml(String(slot.uid))}"` : ''} data-name="${escapeHtml(slot ? slot.name : '')}"></span></span>`
    : (slot, title, cls) => `<span class="rp-match-p ${cls}">${title ? `<span class="rp-match-t">${escapeHtml(title)}</span>` : ''}<span class="rp-match-n">${escapeHtml(slot ? slot.name : '')}</span></span>`;
  ov.insertAdjacentHTML('beforeend', `${lines ? animFxHtml(anim) : ''}<div class="rp-match-title">${escapeHtml(i18n('report.matched'))}</div>
    <div class="rp-match-names">${side(me, tMe, 'rp-match-l')}<span class="rp-match-vs">VS</span>${side(op, tOp, 'rp-match-r')}</div>
    ${ftOf(m) ? `<div class="rp-match-ft">${escapeHtml(i18n('report.ft', { n: ftOf(m) }))}</div>` : ''}
    ${m.station || m.stream ? `<div class="rp-match-station">${m.station ? escapeHtml(i18n('report.station', { n: m.station })) : ''}${m.stream ? ' 📺 ' + escapeHtml(i18n('report.stream')) : ''}</div>` : ''}
    <div class="rp-match-skip">${escapeHtml(i18n('report.match_skip'))}</div>`);
  // 案 cards: 二つ名はカードに出ているので、カードそのものを出す (データが無い人は NO DATA のカード)
  // 描き終わる (データ・カードの設定・Web フォント) まで中身は隠し、そろってから動かす (あとから表示がずれないように。最大 3 秒)
  const mounts = [...ov.querySelectorAll('.rp-match-card')].map((el) => {
    const nd = () => mountNoDataCard(el, el.getAttribute('data-name') || '');
    const uid = el.getAttribute('data-uid');
    return uid ? mountPlayerCard(el, uid).then((ok) => { if (!ok) nd(); }).catch(nd) : (nd(), Promise.resolve());
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // 線の案: 線が走りきるまで (0.7 秒) はカードを出さない。読み込みが遅くても最大 3 秒
  const cardEls = /** @type {HTMLElement[]} */ ([...ov.querySelectorAll('.rp-match-card')]);
  const ready = Promise.all([Promise.all(mounts).then(() => Promise.all(cardEls.map(cardSettled))), lines ? sleep(700) : null]);
  if (mounts.length) await Promise.race([ready, sleep(3000), skipP]);
  ov.classList.add('go');
  // 振動: 飛ばしたときは鳴らさない。ブラウザ (Android の Chrome など) はページに一度も触れていないと振動させない
  // (呼んでも無視される。iPhone の Safari はそもそも無い) ので、触れたことがあるときだけ呼ぶ
  const ua = /** @type {any} */ (navigator).userActivation;
  if (!skipped && (!ua || ua.hasBeenActive)) { try { if (navigator.vibrate) navigator.vibrate([80, 60, 80]); } catch (e) { /* 震えないだけ */ } }
  // タップ (クリック)・Esc / Enter / Space で飛ばす。飛ばしたときは短く消す
  return new Promise((res) => {
    let over = false;
    const done = (skip) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      document.removeEventListener('keydown', onKey);
      // 飛ばしたときは、幕がまだ見えているうちに相手のカードの所へ動かしておく (幕が消えてから動かすと、前の位置が一瞬見えてから飛ぶ)
      if (skip) scrollToMatch(m, true);
      ov.classList.add(skip ? 'skip' : 'out');
      setTimeout(() => { ov.remove(); res(!!skip); }, skip ? 120 : 350);
    };
    const onKey = (e) => { if (['Escape', 'Enter', ' '].includes(e.key)) { e.preventDefault(); done(true); } };
    ov.addEventListener('click', () => done(true));
    document.addEventListener('keydown', onKey);
    const timer = setTimeout(() => done(false), cards ? 2800 : 2200);
    if (skipped) done(true);   // 二つ名を読んでいる間にタップされた
  });
}

/** アニメーションの後、相手のカードが画面の上に来るところまでスクロールする (1 試合 1 回。その下に台・試合開始・入力欄が続く)。
 * 飛ばしたとき (タップ) はすぐ動かす (なめらかに動かしている間は指のスクロールとぶつかって止まって見える)。
 * なめらかに動かしている途中で触れたら、そこで止める (指のスクロールを優先) */
const SCROLLED = new Set();
function scrollToMatch(m, instant) {
  if (!m || SCROLLED.has(m.id)) return;
  SCROLLED.add(m.id);
  const op = document.querySelector('.rp-current .rp-op');
  if (!op) return;
  let top = 0;   // 上に貼り付くヘッダーの高さ
  for (const el of document.querySelectorAll('header, .site-header, nav')) {
    const cs = getComputedStyle(el);
    if ((cs.position === 'sticky' || cs.position === 'fixed') && el.getBoundingClientRect().top <= 0) top = Math.max(top, el.getBoundingClientRect().bottom);
  }
  const y = op.getBoundingClientRect().top + window.scrollY - top - 8;
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const smooth = !reduce && !instant;
  window.scrollTo({ top: Math.max(0, y), behavior: smooth ? 'smooth' : 'auto' });
  if (!smooth) return;
  // 止めるのは、自分でスクロールし始めたとき (指を動かした・ホイール・キー) だけ。触れただけ (演出を飛ばそうとしたタップが
  // 幕が消えたあとに届いた、など) では止めない (途中で止まって見えていた。2026-11-12)
  const evs = ['touchmove', 'wheel', 'keydown'];
  const stop = () => { off(); window.scrollTo({ top: window.scrollY, behavior: 'auto' }); };
  const off = () => { for (const e of evs) window.removeEventListener(e, stop, true); };
  for (const e of evs) window.addEventListener(e, stop, { capture: true, passive: true });
  setTimeout(off, 1500);
}

/** 選手の通知の欄 (運営が次の試合を指定したら知らせる。start.gg の受付だけ)。読み直しで描き直さないよう、選手の画面の外に 1 回だけ作る */
let PLAYER_PUSH = false;
function ensurePlayerPush() {
  if (PLAYER_PUSH || !INFO || INFO.kind !== 'startgg') return;
  const root = $('rp-player');
  if (!root || !root.parentNode) return;
  PLAYER_PUSH = true;
  const sec = document.createElement('section');
  sec.className = 'rp-card-sec rp-player-push';
  sec.id = 'rp-player-push';
  sec.innerHTML = pushHtml('player');
  root.parentNode.insertBefore(sec, root.nextSibling);
  wirePush(sec, 'player');
}

// ── 総当たり: 対戦できる相手が複数いるとき (2026-11-04) ──────────────────────
// 総当たりのプールは全員の試合が最初から開いていて、選手は空いている人と対戦する。選手が「この人とやる」で選ぶと、その試合が今の試合になる。
// 選んだ相手は Worker にも送り (report_pick)、ほかの選手の画面に「相手もこの試合を選んでいます / ほかの人と対戦中」を出す
const PICK_KEY = 'spsp_report_pick_v1_' + CODE;
let PICKED = (() => { try { return sessionStorage.getItem(PICK_KEY) || null; } catch (e) { return null; } })();
const openMatches = () => MATCHES.filter((m) => m.state === 'open');
/** 今の試合: 開いている試合が 1 つならそれ、複数なら選手が選んだもの (選んでいなければ null = 相手を選ぶ画面) */
function currentMatch() {
  const opens = openMatches();
  if (opens.length <= 1) return opens[0] || null;
  return opens.find((m) => m.id === PICKED) || null;
}
async function pickMatch(id) {
  PICKED = id;
  try { if (id) sessionStorage.setItem(PICK_KEY, id); else sessionStorage.removeItem(PICK_KEY); } catch (e) { /* この画面だけ */ }
  FORM_OPEN = null;
  renderPlayer();
  if (!DEMO) api({ action: 'report_pick', token: tok(), code: CODE, set_id: id || '' }).catch(() => null);
  const cur = currentMatch();
  if (cur) matchAnimation(cur).then((skipped) => scrollToMatch(cur, skipped));
}
/** 相手の様子: picked_me = 相手もこの試合を選んでいる / started = この試合は start.gg で開始済み / busy = ほかの人と対戦中 (選んだ・start.gg で試合中) / free */
function opponentState(m) {
  const op = m.slots[1 - m.mySide];
  if (!op) return 'free';
  const picks = (VIEW && VIEW.picks) || [];
  const p = op.uid ? picks.find((x) => x.u === op.uid) : null;
  if (p && p.s === m.id) return 'picked_me';
  if (m.started) return 'started';
  if (p) return 'busy';
  if (((VIEW && VIEW.playing) || []).includes(op.id)) return 'busy';
  return 'free';
}
const OPP_ORDER = { picked_me: 0, started: 1, free: 2, busy: 3 };
const OPP_LABEL = (st) => (st === 'picked_me' ? i18n('report.rr.st_picked_me') : st === 'started' ? i18n('report.rr.st_started') : st === 'busy' ? i18n('report.rr.st_busy') : i18n('report.rr.st_free'));
function chooserHtml(cur) {
  const opens = openMatches();
  if (opens.length <= 1) return '';
  if (cur) {
    // 選んだあと: 相手の名前と「相手を変える」だけ
    const op = cur.slots[1 - cur.mySide];
    return `<div class="rp-rr-cur">${escapeHtml(i18n('report.rr.vs', { name: op ? op.name : '?', n: opens.length - 1 }))}
      <button type="button" class="rp-link" data-rr-change>${escapeHtml(i18n('report.rr.change'))}</button></div>`;
  }
  const list = opens.map((m) => ({ m, st: opponentState(m) })).sort((a, b) => OPP_ORDER[a.st] - OPP_ORDER[b.st]);
  const items = list.map(({ m, st }) => {
    const op = m.slots[1 - m.mySide];
    const extra = [m.pool, m.station ? i18n('report.station', { n: m.station }) : ''].filter(Boolean).join(' · ');
    return `<button type="button" class="rp-rr-item rp-rr-${st}" data-rr-pick="${escapeHtml(m.id)}">
      <b>${escapeHtml(op ? op.name : '?')}</b>${extra ? ` <span class="rp-muted">${escapeHtml(extra)}</span>` : ''}
      <span class="rp-tag rp-rr-tag">${escapeHtml(OPP_LABEL(st))}</span></button>`;
  }).join('');
  return `<section class="rp-card-sec rp-rr">
    <h2>${escapeHtml(i18n('report.rr.title', { n: opens.length }))}</h2>
    <p class="rp-muted">${escapeHtml(i18n('report.rr.help'))}</p>
    <div class="rp-rr-list">${items}</div>
  </section>`;
}

// ── 選手: 対戦開始・対戦相手が見つからない (2026-11-04、docs §12) ─────────────
// 「対戦開始」はどちらかが押せば記録 (start.gg の試合も試合中に)。「見つからない」は運営と相手に知らせる (連打しても記録の時刻と回数だけ)。
const startOf = (m) => ((VIEW && VIEW.starts) || []).find((x) => x.set_id === m.id) || null;
const noshowsOf = (m) => ((VIEW && VIEW.noshows) || []).filter((x) => x.set_id === m.id);
function matchActionsHtml(m) {
  const st = startOf(m);
  if (st || m.started) {
    const who = st ? (st.by_me ? i18n('report.start.by_me') : i18n('report.start.by_other')) : i18n('report.start.by_startgg');
    const notSgg = st && st.sgg !== undefined && st.sgg !== 1 && st.sgg !== 2 && !m.started;   // SPSP には記録したが start.gg の試合はまだ試合中になっていない
    return `<div class="rp-start-done">▶ ${escapeHtml(i18n('report.start.done', { t: st ? hhmm(st.ts_ms) : '', who }))}${notSgg ? ` <span class="rp-tag rp-state-queued">${escapeHtml(i18n('report.start.not_sgg'))}</span>` : ''}</div>`;
  }
  const ns = noshowsOf(m);
  const mine = ns.find((x) => x.by_me);
  const theirs = ns.find((x) => !x.by_me);
  const op = m.slots[1 - m.mySide];
  let h = '';
  if (theirs) h += `<div class="rp-banner rp-warn rp-ns-them">⚠ ${escapeHtml(i18n('report.noshow.them', { name: op ? op.name : '', t: hhmm(theirs.first_ms) }))}</div>`;
  if (mine) h += `<div class="rp-note rp-ns-mine">${escapeHtml(i18n('report.noshow.mine', { t: hhmm(mine.last_ms), n: mine.count }))}</div>`;
  h += `<div class="rp-match-acts">
    <button type="button" class="rp-btn rp-primary" data-start="${escapeHtml(m.id)}">${escapeHtml(i18n('report.start.btn'))}</button>
    <button type="button" class="rp-btn" data-noshow="${escapeHtml(m.id)}">${escapeHtml(mine ? i18n('report.noshow.again') : i18n('report.noshow.btn'))}</button>
    <span class="rp-status" data-acts-status></span></div>`;
  return h;
}
function wireMatchActions(root) {
  for (const b of root.querySelectorAll('[data-start]')) {
    b.addEventListener('click', async () => {
      const id = b.getAttribute('data-start');
      const st = b.parentNode.querySelector('[data-acts-status]');
      b.disabled = true;
      const x = DEMO ? { ok: true, start: { set_id: id, user_id: myUid(), ts_ms: Date.now() } } : await api({ action: 'report_start', token: tok(), code: CODE, set_id: id });
      if (!x || !x.ok) { setStatus(st, errText(x), 'err'); b.disabled = false; return; }
      VIEW.starts = ((VIEW && VIEW.starts) || []).filter((y) => y.set_id !== id).concat([{ set_id: id, ts_ms: x.start.ts_ms, by_me: x.start.user_id === myUid() }]);
      VIEW.noshows = ((VIEW && VIEW.noshows) || []).filter((y) => y.set_id !== id);
      renderPlayer();
      if (!DEMO) setTimeout(() => poll(true), 800);
    });
  }
  for (const b of root.querySelectorAll('[data-noshow]')) {
    b.addEventListener('click', async () => {
      const id = b.getAttribute('data-noshow');
      const st = b.parentNode.querySelector('[data-acts-status]');
      setStatus(st, i18n('report.sending'), 'busy');
      const x = DEMO ? { ok: true, noshow: { set_id: id, first_ms: Date.now(), last_ms: Date.now(), count: 1 + (noshowsOf({ id }).find((y) => y.by_me) || { count: 0 }).count }, notified: true }
        : await api({ action: 'report_noshow', token: tok(), code: CODE, set_id: id });
      if (!x || !x.ok) { setStatus(st, errText(x), 'err'); return; }
      const keep = ((VIEW && VIEW.noshows) || []).filter((y) => !(y.set_id === id && y.by_me));
      VIEW.noshows = keep.concat([{ set_id: id, by_me: true, first_ms: x.noshow.first_ms, last_ms: x.noshow.last_ms, count: x.noshow.count }]);
      renderPlayer();
    });
  }
}

/** 試合の 2 人の並び (出場者 ID)。結果を送るときに付ける (枠の番号の取り違え防止、2026-11-05) */
const entsOf = (slots) => (Array.isArray(slots) && slots.length === 2 ? slots.map((x) => (x && x.id != null ? String(x.id) : null)) : undefined);
/** トーナメント表 (start.gg の受付だけ。選手・運営の画面の下に 1 つ。2026-11-05) */
let BRACKET_VIEW = null;
function ensureBracketView() {
  if (BRACKET_VIEW || (DEMO && DEMO !== 'bracket') || !INFO || INFO.kind !== 'startgg' || (!CODE && !DEMO)) return;
  const el = $('rp-bracket');
  if (!el) return;
  BRACKET_VIEW = mountBracketView(el, { api, tok, code: CODE || 'demo', t: i18n, hhmm });
}
function renderPlayer() {
  const root = $('rp-player');
  root.hidden = false;
  showLoading(false);
  ensureBracketView();
  const cur = currentMatch();
  const waiting = MATCHES.find((m) => m.state === 'waiting');
  const done = MATCHES.filter((m) => m.state === 'complete');
  const notices = (VIEW && VIEW.sets ? VIEW.sets : []).filter((r) => r.state === 'conflict');
  let h = '';
  if (ENTRANT === false && !MATCHES.length) {
    // ログインしているが出場者に居ない: 報告できない (別のアカウントなら入り直す)
    const s = sess();
    root.innerHTML = `<section class="rp-card-sec">
      <p class="rp-err">${escapeHtml(i18n('report.not_entrant'))}</p>
      <p class="rp-muted">${escapeHtml(i18n('report.not_entrant_who', { name: DEMO ? i18n('report.demo.to_name') : s && s.user ? s.user.gamerTag || '' : '' }))}</p>
      <button type="button" class="rp-btn" data-other-login>${escapeHtml(i18n('report.not_entrant_relogin'))}</button>
    </section>`;
    root.querySelector('[data-other-login]').addEventListener('click', () => { if (!DEMO) SpspLogin.startLogin(location.pathname + location.search); });
    return;
  }
  if (notices.length) h += `<div class="rp-banner rp-warn">⚠ ${escapeHtml(i18n('report.banner_conflict', { n: notices.length }))}</div>`;
  h += outageBannerHtml();
  const chooser = chooserHtml(cur);
  if (!cur && chooser) h += chooser;
  else if (cur) {
    const gate = gateOf(cur);
    // スマホで探さずに報告できるよう、カード → (相手のカードを画面の上に) → ラウンド・台 → 入力欄 の順 (2026-10-30)
    h += `<section class="rp-card-sec rp-current">
      ${chooser}
      ${vsHtml(cur)}
      ${roundHtml(cur)}
      ${stationHtml(cur)}
      ${matchActionsHtml(cur)}
      ${reportStateHtml(cur)}
      ${gate ? `<p class="rp-gate">${escapeHtml(gate)}</p>` : (FORM_OPEN === cur.id || !rowOf(cur.id) ? formHtml(cur) : `<button type="button" class="rp-btn" data-reopen="${escapeHtml(cur.id)}">${escapeHtml(i18n('report.resend'))}</button>`)}
      <details class="rp-more" data-pred="${escapeHtml(cur.id)}"><summary>${escapeHtml(i18n('report.more'))}</summary><div class="rp-pred">${escapeHtml(i18n('report.loading'))}</div></details>
    </section>`;
  } else if (waiting) {
    h += `<section class="rp-card-sec">
      <h2>${escapeHtml(i18n('report.waiting'))}</h2>
      ${roundHtml(waiting)}
      ${stationHtml(waiting)}
      <h3>${escapeHtml(i18n('report.cand.title'))}</h3>
      ${candidatesHtml(waiting)}
      ${showRankHtml()}
    </section>`;
  } else {
    const idle = outageNow() && ENTRANT !== false ? i18n('report.outage.wait_admin') : MATCHES.length ? i18n('report.no_current') : i18n('report.no_sets');
    h += `<section class="rp-card-sec"><p>${escapeHtml(idle)}</p>${matchLinks(done[0] || null)}</section>`;
  }
  if (done.length) {
    h += `<section class="rp-card-sec"><h2>${escapeHtml(i18n('report.done'))}</h2><ul class="rp-done">` + done.map((m) => {
      const op = m.slots[1 - m.mySide];
      const row = rowOf(m.id);
      const sc = m.score ? (m.mySide === 0 ? m.score[0] + '-' + m.score[1] : m.score[1] + '-' + m.score[0]) : '';
      return `<li><span class="rp-done-r">${m.winner === m.mySide ? '○' : '●'}</span> ${escapeHtml(m.round)} · ${escapeHtml(op ? op.name : '')} ${escapeHtml(sc)}`
        + `${row ? ` <span class="rp-tag rp-state-${escapeHtml(row.state)}">${escapeHtml(STATE_LABEL(row.state))}</span>` : ''}`
        + `${!gateOf(m) ? ` <button type="button" class="rp-link" data-redo="${escapeHtml(m.id)}">${escapeHtml(i18n('report.redo'))}</button>` : ''}</li>`
        + (FORM_OPEN === m.id ? `<li class="rp-redo-form">${formHtml(m)}</li>` : '');
    }).join('') + `</ul></section>`;
  }
  root.innerHTML = h;
  for (const form of root.querySelectorAll('form.rp-form')) {
    const m = MATCHES.find((x) => x.id === form.getAttribute('data-set'));
    if (m) wireForm(form, m);
  }
  wireMatchActions(root);
  for (const b of root.querySelectorAll('[data-rr-pick]')) b.addEventListener('click', () => pickMatch(b.getAttribute('data-rr-pick')));
  const chg = root.querySelector('[data-rr-change]');
  if (chg) chg.addEventListener('click', () => pickMatch(null));
  for (const b of root.querySelectorAll('[data-reopen],[data-redo]')) {
    b.addEventListener('click', () => { FORM_OPEN = b.getAttribute('data-reopen') || b.getAttribute('data-redo'); renderPlayer(); });
  }
  const det = root.querySelector('details[data-pred]');
  if (det) det.addEventListener('toggle', async () => {
    if (!det.open) return;
    await loadPrediction(false);
    const m = MATCHES.find((x) => x.id === det.getAttribute('data-pred'));
    det.querySelector('.rp-pred').innerHTML = predHtml(m);
  });
  fillCards(root);
}

// ── 読み直し ─────────────────────────────────────────────────────────

let GQL = null;
let LAST_SIG = '';
/** 試合の状態の要約 (start.gg / Challonge 側で結果が変わったかを見る) */
/** 試合待ちの画面に出るもの (台・配信・次の相手の候補の試合の進み具合)。報告の入力欄が無いときだけ見る (描き直しで入力を消さない) */
function waitingSig() {
  if (MATCHES.some((m) => m.state === 'open')) return '';
  const w = MATCHES.find((m) => m.state === 'waiting');
  if (!w) return '';
  const pre = (p) => (p ? [p.id, p.state, p.station || '', (p.slots || []).map((x) => (x ? x.id : '')).join('/'), (p.deeper || []).map(pre).join(',')].join(':') : '');
  return [w.id, w.station || '', w.stream ? w.stream.name : '', (w.prereq || []).map(pre).join(';')].join('~');
}
function matchesSig() {
  // 相手を選ぶ画面のあいだは、相手の様子 (選んだ・試合中) が変わったら描き直す (入力欄は無いので消えない)
  const choosing = openMatches().length > 1 && !currentMatch();
  return (choosing ? openMatches().map((m) => m.id + '=' + opponentState(m)).join(',') + '#' : '') + waitingSig() + '#' + MATCHES.map((m) => [m.id, m.state, m.winner, m.score ? m.score.join('-') : '', (m.slots || []).map((x) => (x ? x.id : '')).join('/')].join(':')).join('|')
    + '#' + String(ENTRANT) + '#' + (VIEW && VIEW.sets ? VIEW.sets.map((r) => r.set_id + ':' + r.state + ':' + r.updated_ms).join('|') : '')
    + '#' + ((VIEW && VIEW.starts) || []).map((x) => x.set_id).join(',') + '/' + ((VIEW && VIEW.noshows) || []).map((x) => x.set_id + (x.by_me ? 'm' : 't') + x.count).join(',')
    + '#' + (outageNow() ? 'o' + ((VIEW && VIEW.outage && VIEW.outage.since_ms) || 0) + ':' + ((VIEW && VIEW.snap && VIEW.snap.synced_ms) || 0) : '');
}
async function poll(force) {
  if (DEMO) { renderPlayer(); return; }
  clearTimeout(pollTimer);
  if (!force && document.visibilityState === 'hidden') { pollTimer = setTimeout(poll, POLL_MS); return; }
  const st = $('rp-status');
  try {
    // rr = 総当たりで相手を選んでいる (Worker が写しから「start.gg で試合中」の人を返す)
    const v = await api({ action: 'report_view', token: tok(), code: CODE, ...(FALLBACK ? { fallback: true } : {}), ...(openMatches().length > 1 ? { rr: true } : {}) });
    if (!v || !v.ok) {
      setStatus(st, errText(v), 'err');
      if (v && v.error && (v.error.code === 'report_closed' || v.error.code === 'auth_failed')) return;
    } else {
      VIEW = v;
      if (v.admin) $('rp-to-admin').hidden = false;
      if (INFO.kind === 'challonge') {
        MATCHES = fromChallonge(v.challonge);
        if (v.challonge && !v.challonge.error) ENTRANT = !!v.challonge.participant;
      }
      else {
        // start.gg が止まっている (Worker が障害中と判定・ブラウザから読めない) ときは、Worker の写しと運営が指定した試合で描く
        let live = false;
        // 本人のトークンが無ければ再ログインは求めず、Worker の写し (運営のトークンで読んだもの) で描く
        const stok = v.outage ? null : await SpspStartggIdentity.token().catch(() => null);
        NOTOKEN = !v.outage && !stok;
        if (stok) {
          if (!GQL) GQL = makeGql(stok, 1000000);
          if (!CHARS) await loadChars();
          try {
            const read = async () => { if (!STAGES) await loadStages(GQL); return startggSets(GQL); };
            MATCHES = await Promise.race([read(), sleepMs(LIVE_TIMEOUT_MS).then(() => { throw new Error('timeout'); })]);
            live = true;
          } catch (e) {
            // トークンを start.gg に断られた: 消して、写しで描く (再ログインは求めない)
            if (e && e.auth) { SpspStartggIdentity.clear(); GQL = null; NOTOKEN = true; }
          }
        }
        FALLBACK = !live;
        if (!live) {
          if (!VIEW.snap) { const v2 = await api({ action: 'report_view', token: tok(), code: CODE, fallback: true }); if (v2 && v2.ok) VIEW = v2; }
          MATCHES = snapMatches(VIEW.snap);
        }
        MATCHES = overlayHeld([...(VIEW.manual || []).map(fromManual).filter(Boolean), ...MATCHES]);
      }
      const cur = currentMatch();
      if (cur) warmCards(cur.slots.map((x) => x && x.uid), cur.slots.map((x) => (x ? x.name : '')));
      if (!CHARS) await loadChars();
      await loadMains();
      // 画面は先に作って、アニメーションはその上に出す (カード・二つ名の読み込みを待たずに操作できる)
      const sig = matchesSig();
      // 入力の途中を消さないよう、start.gg / 報告の状態が変わったときだけ描き直す
      if (!LAST_SIG || sig !== LAST_SIG) renderPlayer();
      ensurePlayerPush();
      LAST_SIG = sig;
      if (cur) matchAnimation(cur).then((skipped) => scrollToMatch(cur, skipped));
      const t = new Date().toLocaleTimeString();
      setStatus(st, outageNow() ? i18n('report.updated_outage', { t }) : i18n('report.updated', { t }), outageNow() ? 'warn' : '');
    }
  } catch (e) {
    if (e && e.auth) { SpspStartggIdentity.clear(); GQL = null; }
    setStatus(st, i18n('report.err.read') + ' (' + String((e && e.message) || e).slice(0, 80) + ')', 'err');
  }
  pollTimer = setTimeout(poll, POLL_MS);
}

/** 選手のメインキャラ (入力欄の初期値)。選手一覧 (views) の char */
let MAINS_P = null;
async function loadMains() {
  if (!MAINS_P) {
    MAINS_P = SPSPViews.at(SPSP.data || '').index().catch(() => null);
  }
  const ix = await MAINS_P;
  if (!ix) return;
  W.__rpMain = W.__rpMain || {};
  for (const m of MATCHES) for (const s of m.slots) if (s && s.uid && !(s.uid in W.__rpMain)) { const r = ix.get(Number(s.uid)); W.__rpMain[s.uid] = r && r.char ? Number(r.char) : null; }
}

// ── 画面: 運営 ─────────────────────────────────────────────────────

function noteText(note) {
  const k = /^error:/.test(note) ? 'error' : ['locked_conflict', 'locked_change', 'external_mismatch', 'admin', 'wait_delay', 'wait_both', 'wait_admin', 'hold', 'outage', 'manual', 'manual_wait', 'outage_admin', 'outage_reset', 'manual_cancel', 'dq'].includes(note) ? note : 'other';
  return i18n('report.note.' + k, { n: delayMin() }) + (k === 'error' ? ' (' + note.slice(6, 80) + ')' : '');
}

/** 受付の開始 (datetime-local の値 ⇔ ms、端末の時刻で) */
const pad2 = (n) => String(n).padStart(2, '0');
function toLocalInput(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function fromLocalInput(v) {
  const t = v ? new Date(v).getTime() : NaN;
  return Number.isFinite(t) ? t : null;
}
const fmtOpen = (ms) => new Date(ms).toLocaleString(undefined, { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
function settingsFormHtml(s, kind) {
  const tc = s && s.top_cut ? s.top_cut : '';
  return `<div class="rp-settings">
    <label>${escapeHtml(i18n('report.set.opens'))}
      <input type="datetime-local" data-set-open value="${escapeHtml(toLocalInput(s && s.opens_ms))}"></label>
      <span class="rp-muted" data-set-open-note hidden></span>
    <label>${escapeHtml(i18n('report.set.top_cut'))}
      <select data-set-top>${topOptions(tc, null)}</select></label>
      <span class="rp-muted rp-top-note" data-set-top-note hidden></span>
    ${kind === 'challonge' ? '' : `<label class="rp-check"><input type="checkbox" data-set-cls${s && s.classes_only ? ' checked' : ''}> ${escapeHtml(i18n('report.set.classes_only'))}</label>`}
    <fieldset class="rp-apply"><legend class="rp-h-help">${escapeHtml(i18n('report.set.apply'))}<button type="button" class="rp-help" aria-expanded="false" aria-label="${escapeHtml(i18n('report.help'))}">?</button></legend>
      <dl class="rp-muted rp-help-text rp-apply-help" hidden>${APPLY_MODES.map((k) => `<dt>${escapeHtml(i18n('report.set.apply_' + k))}</dt><dd>${escapeHtml(i18n('report.set.apply_help_' + k))}</dd>`).join('')}</dl>
      ${APPLY_MODES.map((k) => `<label class="rp-radio"><input type="radio" name="rp-apply" value="${k}" data-set-apply${(s && s.apply ? s.apply : 'auto') === k ? ' checked' : ''}>
        <span><b>${escapeHtml(i18n('report.set.apply_' + k))}</b></span></label>`).join('')}
    </fieldset>
    <label>${escapeHtml(i18n('report.set.notify'))}
      <select data-set-notify>${NOTIFY_LEVELS.map((k) => `<option value="${k}"${(s && s.notify ? s.notify : 'off') === k ? ' selected' : ''}>${escapeHtml(i18n('report.set.notify_' + k))}</option>`).join('')}</select></label>
    <label class="rp-check"><input type="checkbox" data-set-noshow${s && s.notify_noshow === false ? '' : ' checked'}> ${escapeHtml(i18n('report.set.notify_noshow'))}</label>
  </div>`;
}
const APPLY_MODES = ['auto', 'delay1', 'delay3', 'delay', 'both', 'approve'];
/** 待ってから取り込むときの分 (受付の設定 apply = delay1 / delay3 / delay) */
const delayMin = () => ({ delay1: 1, delay3: 3 }[INFO && INFO.settings ? INFO.settings.apply : ''] || 5);
const NOTIFY_LEVELS = ['off', 'action', 'all'];
/** トップ N の選択肢。entrants (参加人数) が分かれば、それより小さいものだけ (今の値は残す) */
function topOptions(tc, entrants) {
  const ns = TOP_CUTS.filter((n) => !entrants || n < entrants || n === tc);
  return `<option value="">${escapeHtml(i18n('report.set.top_none'))}</option>` + ns.map((n) => `<option value="${n}"${n === tc ? ' selected' : ''}>${escapeHtml(i18n('report.set.top_n', { n }))}</option>`).join('');
}
/** 参加人数が分かったら、トップ N の選択肢を絞って人数を出す */
function setEntrants(root, entrants) {
  const sel = root.querySelector('[data-set-top]'); const note = root.querySelector('[data-set-top-note]');
  if (!sel) return;
  const cur = sel.value ? Number(sel.value) : null;
  sel.innerHTML = topOptions(cur, entrants);
  if (note) { note.hidden = !entrants; note.textContent = entrants ? i18n('report.set.entrants', { n: entrants }) : ''; }
}
function readSettings(root) {
  const top = root.querySelector('[data-set-top]'); const cls = root.querySelector('[data-set-cls]'); const op = root.querySelector('[data-set-open]');
  const out = { top_cut: top && top.value ? Number(top.value) : null, classes_only: !!(cls && cls.checked) };
  const ms = op ? fromLocalInput(op.value) : null;
  if (ms) out.opens_ms = ms;
  const ap = root.querySelector('[data-set-apply]:checked');
  if (ap && ap.value !== 'auto') out.apply = ap.value;
  const nt = root.querySelector('[data-set-notify]');
  if (nt && nt.value !== 'off') out.notify = nt.value;
  const nsw = root.querySelector('[data-set-noshow]');
  if (nsw && !nsw.checked) out.notify_noshow = false;
  return out;
}

/** 何先の設定 (フェーズごと)。rule = { w: {a, from, b}, l: {a, from, b} } (worker/src/api/report_logic.ts の FtRule) */
const FT_MAX = 5;
let PHASES = null;   // report_phases の phases (1 回だけ読む)
const ftRoundLabel = (r) => r.label || (r.n > 0 ? i18n('report.ft.round_w', { n: r.n }) : i18n('report.ft.round_l', { n: -r.n }));
function ftModeOf(rule) {
  if (!rule) return '';
  const { w, l } = rule;
  if (rule.g) return 'split';
  if (w.from == null && l.from == null && w.a === l.a && w.a <= 3) return 'all' + w.a;
  return 'split';
}
/** start.gg のラウンドの何本勝負 (bestOf) から、側ごとの { a, from, b } (切り替えが 1 回までのとき)。読めなければ null */
const boFt = (bo) => (Number.isInteger(bo) && bo > 0 && bo % 2 === 1 ? (bo + 1) / 2 : null);
/** グランドファイナルのラウンド (勝者側の番号。GF2 = その次)。ラウンド名 (start.gg の fullRoundText・Challonge は SPSP が付ける名前) で見る。無ければ null */
function gfRoundOf(ph) {
  const r = (ph.rounds || []).find((x) => x.n > 0 && /grand final/i.test(x.label || '') && !/reset/i.test(x.label || ''));
  return r ? r.n : null;
}
function sggSide(ph, k) {
  const rs = (ph.rounds || []).filter((r) => (k === 'w' ? r.n > 0 : r.n < 0) && boFt(r.bestOf));
  if (!rs.length) return null;
  const a = boFt(rs[0].bestOf);
  const sw = rs.find((r) => boFt(r.bestOf) !== a);
  return { a, from: sw ? Math.abs(sw.n) : null, b: sw ? boFt(sw.bestOf) : a, label: sw ? ftRoundLabel(sw) : '' };
}
/** start.gg の設定のまとめ (例: 勝者側 2 先 → Winners Final から 3 先) */
function sggSummary(ph) {
  const part = (k) => {
    const sd = sggSide(ph, k);
    if (!sd) return '';
    const name = k === 'w' ? i18n('report.ft.winners') : i18n('report.ft.losers');
    return name + ' ' + i18n('report.ft', { n: sd.a }) + (sd.from ? ' → ' + i18n('report.ft.from', { r: sd.label }) + ' ' + i18n('report.ft', { n: sd.b }) : '');
  };
  return [part('w'), part('l')].filter(Boolean).join(' · ');
}
function ftPhaseHtml(ph, rule) {
  const mode = ftModeOf(rule);
  const sgg = sggSummary(ph);
  const nums = (sel) => Array.from({ length: FT_MAX }, (_, i) => `<option value="${i + 1}"${i + 1 === sel ? ' selected' : ''}>${escapeHtml(i18n('report.ft', { n: i + 1 }))}</option>`).join('');
  const gf = gfRoundOf(ph);
  const side = (k) => {
    // GF があれば GF・GF2 は別の行で決めるので、勝者側の切り替えの候補には出さない
    const rounds = (ph.rounds || []).filter((r) => (k === 'w' ? r.n > 0 && !(gf && r.n >= gf) : r.n < 0));
    if (k === 'l' && !rounds.length) return '';
    const sd = rule ? rule[k] : sggSide(ph, k) || { a: 2, from: null, b: 3 };   // 初期値は start.gg の設定
    const from = rounds.map((r) => `<option value="${Math.abs(r.n)}"${sd.from === Math.abs(r.n) ? ' selected' : ''}>${escapeHtml(i18n('report.ft.from', { r: ftRoundLabel(r) }))}</option>`).join('');
    return `<div class="rp-ft-side"><span class="rp-ft-k">${escapeHtml(k === 'w' ? i18n('report.ft.winners') : i18n('report.ft.losers'))}</span>
      <select data-ft-a="${k}">${nums(sd.a)}</select>
      <select data-ft-from="${k}"><option value="">${escapeHtml(i18n('report.ft.no_change'))}</option>${from}</select>
      <select data-ft-b="${k}"${sd.from == null ? ' hidden' : ''}>${nums(sd.b || 3)}</select></div>`;
  };
  // グランドファイナル (2026-11-10): GF の何先と、GF2 (リセット) を GF と同じにするか分けるか。初期値は start.gg の設定 → 勝者側の最後と同じ
  const gfRow = () => {
    if (!gf) return '';
    const wsd = rule ? rule.w : sggSide(ph, 'w') || { a: 2, from: null, b: 3 };
    const rd = (n) => (ph.rounds || []).find((r) => r.n === n);
    const fromSgg = (n) => { const r = rd(n); return r ? boFt(r.bestOf) : null; };
    const g = rule && rule.g ? rule.g : (() => { const a = fromSgg(gf) || (wsd.from != null ? wsd.b : wsd.a); const r2 = fromSgg(gf + 1); return { a, r: r2 || a }; })();
    const reset = Array.from({ length: FT_MAX }, (_, i) => `<option value="${i + 1}"${g.r !== g.a && i + 1 === g.r ? ' selected' : ''}>${escapeHtml(i18n('report.ft.gf2_n', { n: i + 1 }))}</option>`).join('');
    return `<div class="rp-ft-side rp-ft-gf"><span class="rp-ft-k">${escapeHtml(i18n('report.ft.gf'))}</span>
      <select data-ft-g-a>${nums(g.a)}</select>
      <select data-ft-g-r><option value=""${g.r === g.a ? ' selected' : ''}>${escapeHtml(i18n('report.ft.gf2_same'))}</option>${reset}</select></div>`;
  };
  // 既定は「設定しない」(スコアは勝ち越していればよい)。start.gg の設定はされていないことが多いので、読めたときだけ一番下に
  const modes = [['', i18n('report.ft.unset')], ['all1', i18n('report.ft.all', { n: 1 })], ['all2', i18n('report.ft.all', { n: 2 })], ['all3', i18n('report.ft.all', { n: 3 })], ['split', i18n('report.ft.split')],
    ...(sgg ? [['sgg', i18n('report.ft.use_sgg') + ' (' + sgg + ')']] : [])];
  return `<div class="rp-ft-ph" data-ph="${escapeHtml(ph.key)}">
    <label>${escapeHtml(ph.name || i18n('report.ft.phase_all'))}
      <select data-ft-mode>${modes.map(([v, t]) => `<option value="${v}"${v === mode ? ' selected' : ''}>${escapeHtml(t)}</option>`).join('')}</select></label>
    <div data-ft-split${mode === 'split' ? '' : ' hidden'}${gf ? ` data-ft-gf="${gf}"` : ''}>${side('w')}${side('l')}${gfRow()}</div>
  </div>`;
}
function wireFt(root) {
  for (const ph of root.querySelectorAll('.rp-ft-ph')) {
    const mode = ph.querySelector('[data-ft-mode]');
    mode.addEventListener('change', () => { ph.querySelector('[data-ft-split]').hidden = mode.value !== 'split'; });
    for (const from of ph.querySelectorAll('[data-ft-from]')) {
      from.addEventListener('change', () => { ph.querySelector(`[data-ft-b="${from.getAttribute('data-ft-from')}"]`).hidden = !from.value; });
    }
  }
}
function readFt(root) {
  const out = {};
  for (const ph of root.querySelectorAll('.rp-ft-ph')) {
    const mode = ph.querySelector('[data-ft-mode]').value;
    if (!mode) continue;
    if (mode === 'sgg') {   // start.gg の何本勝負から (読めない側はもう一方と同じ)
      const P = (PHASES || []).find((x) => String(x.key) === ph.getAttribute('data-ph'));
      const pick = (k) => { const sd = P ? sggSide(P, k) : null; return sd ? { a: sd.a, from: sd.from, b: sd.b } : null; };
      const w = pick('w'); const l = pick('l');
      if (w || l) out[ph.getAttribute('data-ph')] = { w: w || l, l: l || w };
      continue;
    }
    if (mode !== 'split') { const n = Number(mode.slice(3)); out[ph.getAttribute('data-ph')] = { w: { a: n, from: null, b: n }, l: { a: n, from: null, b: n } }; continue; }
    const sd = (k) => {
      const a = ph.querySelector(`[data-ft-a="${k}"]`);
      if (!a) return null;
      const from = ph.querySelector(`[data-ft-from="${k}"]`).value;
      const b = Number(ph.querySelector(`[data-ft-b="${k}"]`).value);
      return { a: Number(a.value), from: from ? Number(from) : null, b: from ? b : Number(a.value) };
    };
    const w = sd('w'); const l = sd('l');
    if (!w && !l) continue;
    const rule = { w: w || l, l: l || w };
    const gfN = Number(ph.querySelector('[data-ft-split]').getAttribute('data-ft-gf'));
    const ga = ph.querySelector('[data-ft-g-a]'); const gr = ph.querySelector('[data-ft-g-r]');
    if (gfN && ga) { const a = Number(ga.value); /** @type {any} */ (rule).g = { n: gfN, a, r: gr && gr.value ? Number(gr.value) : a }; }
    out[ph.getAttribute('data-ph')] = rule;
  }
  return Object.keys(out).length ? out : null;
}

const ADMIN_POLL_MS = 15000;
let adminTimer = 0;
let ADMIN_SIG = '';

// ── 名前をつけて保存した設定 (アカウントごと、worker の report_presets) ──────────────
// phase id は大会ごとに違うので、何先はフェーズ名・順番 (i)・切り替えのラウンド名 (fl) で持ち、呼び出すときにこの大会のフェーズに当てはめる
const PRESET_PENDING = 'spsp_report_preset_pending';   // 受付を始める画面で選んだ設定 (受付の後に何先を当てはめる)
const roundLabelOf = (ph, n) => { const r = (ph.rounds || []).find((x) => x.n === n); return r && r.label ? r.label : null; };
function presetFrom(settings, ft) {
  const phases = [];
  (PHASES || []).forEach((ph, i) => {
    const rule = ft && ft[ph.key];
    if (!rule) return;
    const side = (sd, sign) => ({ a: sd.a, from: sd.from, b: sd.b, fl: sd.from ? roundLabelOf(ph, sign * sd.from) : null });
    phases.push({ name: ph.name || '', i, w: side(rule.w, 1), l: side(rule.l, -1), ...(rule.g ? { g: rule.g } : {}) });
  });
  return { top_cut: settings.top_cut, classes_only: settings.classes_only, phases };
}
/** 保存した設定の何先を、この大会のフェーズに当てはめる。同じ名前のフェーズ → 無ければ同じ順番。当てはまらなかったフェーズ名も返す */
function presetToFt(p) {
  const ft = {}; const missed = []; const used = new Set();
  for (const pp of (p && p.phases) || []) {
    const ph = (PHASES || []).find((x) => pp.name && x.name === pp.name && !used.has(x.key))
      || ((PHASES || [])[pp.i] && !used.has(PHASES[pp.i].key) ? PHASES[pp.i] : null);
    if (!ph) { missed.push(pp.name || '#' + (pp.i + 1)); continue; }
    used.add(ph.key);
    const side = (sd, sign) => {
      if (!sd.from) return { a: sd.a, from: null, b: sd.a };
      const r = sd.fl ? (ph.rounds || []).find((x) => sign * x.n > 0 && x.label === sd.fl) : null;   // 同じ名前のラウンド (Winners Final など) から
      return { a: sd.a, from: r ? Math.abs(r.n) : sd.from, b: sd.b };
    };
    ft[ph.key] = { w: side(pp.w, 1), l: side(pp.l, -1) };
    const gf = pp.g ? gfRoundOf(ph) : null;   // GF はこの大会の GF のラウンドに当てはめる (無ければ勝者側の設定どおり)
    if (pp.g && gf) ft[ph.key].g = { n: gf, a: pp.g.a, r: pp.g.r };
  }
  return { ft: Object.keys(ft).length ? ft : null, missed };
}
function presetBarHtml(withSave) {
  return `<div class="rp-presets">
    <label class="rp-preset-l">${escapeHtml(i18n('report.preset.title'))}
      <select id="rp-preset-sel"><option value="">${escapeHtml(i18n('report.loading'))}</option></select></label>
    <button type="button" class="rp-btn" id="rp-preset-load" disabled>${escapeHtml(i18n('report.preset.load'))}</button>
    <button type="button" class="rp-link" id="rp-preset-del" disabled>${escapeHtml(i18n('report.preset.delete'))}</button>
    ${withSave ? `<div class="rp-preset-save"><input type="text" id="rp-preset-name" maxlength="40" placeholder="${escapeHtml(i18n('report.preset.name'))}">
      <button type="button" class="rp-btn" id="rp-preset-save">${escapeHtml(i18n('report.preset.save'))}</button></div>` : ''}
    <span class="rp-status" id="rp-preset-status"></span>
  </div>`;
}
/** 保存した設定の欄を動かす。onLoad(preset, name) = 呼び出したとき、current() = 今の入力 (保存する中身) */
function wirePresets(onLoad, current) {
  const sel = $('rp-preset-sel'); const st = $('rp-preset-status');
  let list = [];
  const fill = (xs, pick) => {
    list = xs || [];
    sel.innerHTML = list.length ? `<option value="">—</option>` + list.map((p, i) => `<option value="${i}">${escapeHtml(p.name)}</option>`).join('')
      : `<option value="">${escapeHtml(i18n('report.preset.none'))}</option>`;
    const i = pick ? list.findIndex((p) => p.name === pick) : -1;
    sel.value = i >= 0 ? String(i) : '';
    sel.dispatchEvent(new Event('change'));
  };
  sel.addEventListener('change', () => { const on = sel.value !== ''; $('rp-preset-load').disabled = !on; $('rp-preset-del').disabled = !on; });
  const sel1 = () => list[Number(sel.value)] || null;
  $('rp-preset-load').addEventListener('click', () => { const p = sel1(); if (p) onLoad(p.settings, p.name); });
  $('rp-preset-del').addEventListener('click', async () => {
    const p = sel1(); if (!p || !confirm(i18n('report.preset.delete_confirm', { name: p.name }))) return;
    const x = await api({ action: 'report_preset_delete', token: tok(), name: p.name });
    if (x && x.ok) fill(x.presets); else setStatus(st, errText(x), 'err');
  });
  const save = $('rp-preset-save');
  if (save) save.addEventListener('click', async () => {
    const name = String($('rp-preset-name').value || '').trim();
    if (!name) { setStatus(st, i18n('report.preset.need_name'), 'err'); return; }
    if (list.some((p) => p.name === name) && !confirm(i18n('report.preset.overwrite', { name }))) return;
    const x = await api({ action: 'report_preset_save', token: tok(), name, settings: current() });
    if (x && x.ok) { fill(x.presets, name); setStatus(st, i18n('report.preset.saved', { name }), 'ok'); } else setStatus(st, errText(x), 'err');
  });
  (async () => {
    const x = await api({ action: 'report_presets', token: tok() });
    if (x && x.ok) fill(x.presets); else { fill([]); setStatus(st, errText(x), 'err'); }
  })();
}
function applySettingsInputs(root, p) {
  const top = root.querySelector('[data-set-top]'); const cls = root.querySelector('[data-set-cls]');
  if (top) top.value = p.top_cut ? String(p.top_cut) : '';
  if (cls) cls.checked = !!p.classes_only;
}

// ── 運営への通知 (Web Push)。この端末で受け取る / やめる / 試しに送る。何を送るかは設定の「通知」(受付ごと) ──
/** iPhone・iPad (iPadOS の Safari は Mac と名乗るので、触れる Mac も)。ホーム画面から開いているか */
const isIOS = () => /iP(hone|od|ad)/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && (navigator.maxTouchPoints || 0) > 1);
const isStandalone = () => /** @type {any} */ (navigator).standalone === true || !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
/** iOS の共有ボタンの形 (□に↑) */
const SHARE_GLYPH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M7 8l5-5 5 5"/><path d="M6 11H5v10h14V11h-1"/></svg>';
const isAndroid = () => /Android/.test(navigator.userAgent);
/** Android の Chrome: ホーム画面に追加 (インストール) の確認を出せる。来たら取っておく (ページを開いてすぐ来るので先に聞く) */
let INSTALL_PROMPT = null;
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    INSTALL_PROMPT = e;
    const b = document.getElementById('rp-push-install');
    if (b && isAndroid() && !isStandalone()) b.hidden = false;
  });
}
const pushOk = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
/** 見出しと「?」。説明は「?」を押したときだけ出す (押すたびに出す・隠す) */
function helpHead(title, text) {
  return `<h3 class="rp-h-help">${escapeHtml(title)}<button type="button" class="rp-help" aria-expanded="false" aria-label="${escapeHtml(i18n('report.help'))}">?</button></h3>
    <p class="rp-muted rp-help-text" hidden>${escapeHtml(text)}</p>`;
}
document.addEventListener('click', (e) => {
  const b = e.target instanceof Element ? e.target.closest('.rp-help') : null;
  if (!b) return;
  const p = b.parentElement && b.parentElement.nextElementSibling;
  if (!p || !p.classList.contains('rp-help-text')) return;
  p.hidden = !p.hidden;
  b.setAttribute('aria-expanded', String(!p.hidden));
});
/** kind = admin (運営の通知) / player (選手: 運営が次の試合を指定したとき) */
function pushHtml(kind = 'admin') {
  return `<div class="rp-push">
    ${kind === 'player' ? helpHead(i18n('report.push.player_title'), i18n('report.push.player_help')) : helpHead(i18n('report.push.title'), i18n('report.push.help'))}
    <div class="rp-push-btns">
      <button type="button" class="rp-btn rp-primary" id="rp-push-on">${escapeHtml(i18n('report.push.on'))}</button>
      <button type="button" class="rp-btn" id="rp-push-off" hidden>${escapeHtml(i18n('report.push.off'))}</button>
      <button type="button" class="rp-btn" id="rp-push-test" hidden>${escapeHtml(i18n('report.push.test'))}</button>
      <button type="button" class="rp-btn rp-primary" id="rp-push-a2hs" hidden>${escapeHtml(i18n('report.push.ios_btn'))}</button>
      <button type="button" class="rp-btn" id="rp-push-install" hidden>${escapeHtml(i18n('report.push.android_btn'))}</button>
    </div>
    <div class="rp-a2hs" id="rp-a2hs-android" hidden>
      <ol>
        <li>${escapeHtml(i18n('report.push.android_1'))}</li>
        <li>${escapeHtml(i18n('report.push.android_2'))}</li>
      </ol>
    </div>
    <div class="rp-a2hs" id="rp-a2hs" hidden>
      <p>${escapeHtml(i18n('report.push.ios_lead'))}</p>
      <ol>
        <li>${escapeHtml(i18n('report.push.ios_1'))} <span class="rp-a2hs-ic" aria-hidden="true">${SHARE_GLYPH}</span></li>
        <li>${escapeHtml(i18n('report.push.ios_2'))}</li>
        <li>${escapeHtml(i18n('report.push.ios_3'))}</li>
      </ol>
    </div>
    <div class="rp-status" id="rp-push-status"></div>
  </div>`;
}
/** base64url → Uint8Array (applicationServerKey) */
function b64uBytes(s) {
  const b = atob(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}
const SW_URL = './sw.js';   // site/report/sw.js (範囲 = 報告ページ)
async function pushReg() {
  if (!pushOk()) return null;
  return (await navigator.serviceWorker.getRegistration(SW_URL)) || null;
}
function wirePush(root, kind = 'admin') {
  const on = root.querySelector('#rp-push-on'); const off = root.querySelector('#rp-push-off'); const test = root.querySelector('#rp-push-test');
  const st = root.querySelector('#rp-push-status');
  if (!on) return;
  // テスト通知は運営だけ (Worker の report_push_test が運営に限る)
  const show = (subscribed) => { on.hidden = subscribed; off.hidden = !subscribed; test.hidden = !subscribed || kind === 'player'; };
  // Android: ホーム画面に追加 (通知は追加しなくても受け取れる)。Chrome は確認の画面、ほかは手順
  if (isAndroid() && !isStandalone()) {
    const b = root.querySelector('#rp-push-install'); const guide = root.querySelector('#rp-a2hs-android');
    b.hidden = false;
    b.addEventListener('click', async () => {
      if (INSTALL_PROMPT) {
        const pr = INSTALL_PROMPT;
        INSTALL_PROMPT = null;
        try { await pr.prompt(); const c = await pr.userChoice; if (c && c.outcome === 'accepted') b.hidden = true; } catch (e) { guide.hidden = false; }
      } else guide.hidden = !guide.hidden;
    });
  }
  // iPhone・iPad: ホーム画面に追加して開いたときだけ通知を受け取れる。Safari で開いているときは追加の手順を出す (iOS のときだけ)
  if (isIOS() && !isStandalone()) {
    on.hidden = true;
    const a = root.querySelector('#rp-push-a2hs'); const guide = root.querySelector('#rp-a2hs');
    a.hidden = false;
    a.addEventListener('click', () => { guide.hidden = !guide.hidden; });
    return;
  }
  if (DEMO) { on.addEventListener('click', () => { show(true); setStatus(st, i18n('report.push.done'), 'ok'); }); off.addEventListener('click', () => { show(false); setStatus(st, '', ''); }); test.addEventListener('click', () => setStatus(st, i18n('report.push.test_sent', { n: 1 }), 'ok')); return; }
  if (!pushOk()) { on.disabled = true; setStatus(st, i18n('report.push.unsupported'), 'warn'); return; }
  (async () => { const reg = await pushReg(); const sub = reg ? await reg.pushManager.getSubscription() : null; show(!!sub && Notification.permission === 'granted'); })().catch(() => {});
  on.addEventListener('click', async () => {
    on.disabled = true;
    setStatus(st, i18n('report.sending'), 'busy');
    try {
      const k = await api({ action: 'report_push_key' });
      if (!k || !k.ok || !k.key) { setStatus(st, i18n('report.push.no_key'), 'err'); return; }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setStatus(st, i18n('report.push.denied'), 'warn'); return; }
      const reg = await navigator.serviceWorker.register(SW_URL, { scope: './' });
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uBytes(k.key) });
      const x = await api({ action: 'report_push_subscribe', token: tok(), sub: sub.toJSON() });
      if (!x || !x.ok) { setStatus(st, errText(x), 'err'); return; }
      show(true);
      setStatus(st, i18n('report.push.done'), 'ok');
    } catch (e) {
      setStatus(st, i18n('report.push.failed') + ' (' + String(e && e.message || e).slice(0, 80) + ')', 'err');
    } finally { on.disabled = false; }
  });
  off.addEventListener('click', async () => {
    const reg = await pushReg();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) { await api({ action: 'report_push_unsubscribe', token: tok(), endpoint: sub.endpoint }); await sub.unsubscribe().catch(() => false); }
    show(false);
    setStatus(st, i18n('report.push.off_done'), 'ok');
  });
  test.addEventListener('click', async () => {
    const x = await api({ action: 'report_push_test', token: tok(), code: CODE });
    setStatus(st, x && x.ok ? i18n('report.push.test_sent', { n: x.sent }) : errText(x), x && x.ok && x.sent ? 'ok' : 'err');
  });
}

/** ブラケットが始まっていない (start.gg のフェーズのブロックがどれも未開始) ときの警告。運営の画面の上に出し、
 * 出ている間は 1 分ごとに読み直して、始まったら消す (2026-11-04)。見分けられない (状態が読めない) ときは出さない */
let notStartedTimer = 0;
/** 運営の画面の受付 (report_admin の report)。ブラケットの自動開始の様子 (auto_start) を見る */
let ADMIN_EV = null;
/** 未開始の帯の 2 行目: 開始時刻に SPSP が自動で開始する (11-05)。開始前・やり直し中・諦めた・時刻なしで文言を変える */
function autoStartText() {
  const ev = ADMIN_EV || INFO;
  const op = ev && ev.settings ? ev.settings.opens_ms : 0;
  const au = (ev && ev.auto_start) || { ms: 0, tries: 0, note: '', eligible: false };
  if (!op || !au.eligible) return i18n('report.admin.not_started_help');
  const from = au.from || op;   // 開始時刻を過ぎてから受付を始めたときは、始めた時刻から数える
  if (Date.now() < op) return i18n('report.admin.auto_start_wait', { t: fmtOpen(op) });
  // AUTO_START_TRIES (worker/src/api/report.ts) 回失敗して諦めた
  if (au.ms && au.tries >= 3) return i18n('report.admin.auto_start_failed', { note: au.note });
  if (Date.now() - from > 30 * 60 * 1000 && !au.ms) return i18n('report.admin.not_started_help');
  return i18n('report.admin.auto_start_soon');
}
async function watchNotStarted() {
  clearTimeout(notStartedTimer);
  const box = $('rp-adm-notstarted');
  if (!box) return;
  if (!PHASES && !DEMO) {
    const p = await api({ action: 'report_phases', token: tok(), code: CODE });
    if (p && p.ok) PHASES = p.phases;
  }
  const ph = PHASES || [];
  const notStarted = ph.length > 0 && ph.every((x) => x.started === false);
  box.hidden = !notStarted;
  if (!notStarted) box.innerHTML = '';
  else {
    // 開始時刻に SPSP が自動で開始する (ボタンは出さない、11-05)。帯は読み直すたびに書き直す
    box.innerHTML = `<div class="rp-banner rp-warn rp-outage">⚠ ${escapeHtml(i18n('report.admin.not_started'))}
      <div class="rp-outage-sub">${escapeHtml(autoStartText())}</div></div>`;
  }
  if (!notStarted || DEMO) return;
  notStartedTimer = setTimeout(async () => {
    // 軽い読み (フェーズと開始済みかだけ、start.gg 1 回)。何先の欄に使うラウンドは前に読んだものを残し、started だけ写す
    const p = await api({ action: 'report_phases', token: tok(), code: CODE, light: true });
    if (p && p.ok && PHASES) {
      const st = new Map((p.phases || []).map((x) => [x.key, x.started]));
      for (const x of PHASES) if (st.has(x.key)) x.started = st.get(x.key);
    }
    watchNotStarted();
  }, 60000);
}

/** 管理者用の URL (運営の画面)。開いても運営・報告管理者でなければ何もできない (Worker が毎回確かめる)。2026-11-04 */
function adminShareHtml() {
  return `<h3>${escapeHtml(i18n('report.admin.share_admin'))}</h3>
    <div class="rp-share"><input type="text" readonly value="${escapeHtml(pageUrl(CODE, true))}" id="rp-share-admin-url"><button type="button" class="rp-btn" id="rp-copy-admin">${escapeHtml(i18n('report.admin.copy'))}</button></div>
    <p class="rp-muted">${escapeHtml(i18n('report.admin.share_admin_help'))}</p>`;
}
/**
 * Challonge の大会: 運営が Challonge の画面で直接直した結果をすぐ SPSP に出す (report_refresh)。
 * SPSP は Challonge を読む回数を抑えていて (API の回数の上限が小さい)、直接直した分に気づくのは最長 10 分後。2026-11-12
 */
function chRefreshHtml(ev) {
  if (!ev || ev.kind !== 'challonge') return '';
  return `<section class="rp-card-sec" id="rp-ch-refresh">
      <p class="rp-muted">${escapeHtml(i18n('report.ch.refresh_help'))}</p>
      <button type="button" class="rp-btn" id="rp-ch-reload">${escapeHtml(i18n('report.ch.refresh_btn'))}</button> <span class="rp-status" id="rp-ch-status"></span>
    </section>`;
}
function wireChRefresh() {
  const b = /** @type {HTMLButtonElement | null} */ ($('rp-ch-reload'));
  if (!b) return;
  b.addEventListener('click', async () => {
    b.disabled = true;
    setStatus($('rp-ch-status'), i18n('report.loading'), 'busy');
    const x = DEMO ? { ok: true } : await api({ action: 'report_refresh', token: tok(), code: CODE });
    setStatus($('rp-ch-status'), x && x.ok ? i18n('report.ch.refresh_done') : errText(x), x && x.ok ? 'ok' : 'err');
    b.disabled = false;
  });
}
function wireAdminShare() {
  const b = $('rp-copy-admin');
  if (b) b.addEventListener('click', () => { const i = /** @type {HTMLInputElement} */ ($('rp-share-admin-url')); i.select(); try { navigator.clipboard.writeText(i.value); } catch (e) { document.execCommand('copy'); } });
}

async function renderAdmin() {
  const root = $('rp-admin');
  root.hidden = false;
  let r = await api({ action: 'report_admin', token: tok(), code: CODE });
  // まだこの受付の運営でない: start.gg の大会の管理者なら加わる (設定・試合の状態はほかの運営と共有)
  if (!DEMO && r && !r.ok && r.error && r.error.code === 'not_admin') {
    const j = await api({ action: 'report_join', token: tok(), code: CODE });
    if (j && j.ok) r = await api({ action: 'report_admin', token: tok(), code: CODE });
    else if (j && j.error && j.error.code === 'no_grant') {
      root.innerHTML = `<section class="rp-card-sec"><p>${escapeHtml(i18n('report.join.need_login'))}</p>
        <button type="button" class="rp-btn rp-primary" id="rp-join-login">${escapeHtml(i18n('report.setup.login_btn'))}</button>
        <div class="rp-status" id="rp-join-status"></div></section>`;
      $('rp-join-login').addEventListener('click', async () => {
        setStatus($('rp-join-status'), i18n('report.setup.going'), 'busy');
        if (!(await SpspReportAuth.start(location.pathname + location.search))) setStatus($('rp-join-status'), i18n('report.err.generic'), 'err');
      });
      return;
    } else r = j && !j.ok ? j : r;
  }
  if (!r || !r.ok) { root.innerHTML = `<p class="rp-err">${escapeHtml(errText(r))}</p>`; return; }
  ensureBracketView();
  const ev = r.report;
  ADMIN_EV = ev;
  const url = pageUrl(CODE, false);
  if (r.role === 'manager') {
    // 報告管理者: 試合結果の管理と通知だけ (設定・停止・報告管理者の追加は無い)
    root.innerHTML = `<div id="rp-adm-notstarted" hidden></div>
    <section class="rp-card-sec">
      <p class="rp-muted">${escapeHtml(i18n('report.mgr.you'))}</p>
      ${adminShareHtml()}
      ${pushHtml()}
    </section>
    <section class="rp-card-sec rp-unsynced" id="rp-adm-unsynced" hidden></section>
    <section class="rp-card-sec rp-ops-sec" id="rp-adm-ops" hidden></section>
    <section class="rp-card-sec rp-manual-sec" id="rp-adm-manual" hidden></section>
    ${chRefreshHtml(ev)}
    <section class="rp-card-sec" id="rp-adm-sets"></section>`;
    wirePush(root);
    wireAdminShare();
    if (ev.kind === 'startgg') watchNotStarted();
    await adminSetsStart(r);
    guideFor('admin');
    return;
  }
  root.innerHTML = `<div id="rp-adm-notstarted" hidden></div>
  <section class="rp-card-sec">
    <h2>${escapeHtml(i18n('report.admin.share'))}</h2>
    <div class="rp-share"><input type="text" readonly value="${escapeHtml(url)}" id="rp-share-url"><button type="button" class="rp-btn" id="rp-copy">${escapeHtml(i18n('report.admin.copy'))}</button></div>
    ${adminShareHtml()}
    <p class="rp-muted">${escapeHtml(i18n('report.admin.expires', { t: new Date(ev.expires_ms).toLocaleString() }))}</p>
    ${matchLinks(null)}
    <h3>${escapeHtml(i18n('report.admin.settings'))}</h3>
    ${presetBarHtml(true)}
    ${settingsFormHtml(ev.settings, ev.kind)}
    <h3>${escapeHtml(i18n('report.ft.title'))}</h3>
    <div id="rp-ft-set" class="rp-ft-set"><p class="rp-muted">${escapeHtml(i18n('report.loading'))}</p></div>
    <button type="button" class="rp-btn" id="rp-save-set">${escapeHtml(i18n('report.admin.save'))}</button> <span class="rp-status" id="rp-set-status"></span>
    ${pushHtml()}
  </section>
  ${ev.kind === 'startgg' ? mgrHtml() : ''}
  <section class="rp-card-sec rp-unsynced" id="rp-adm-unsynced" hidden></section>
    <section class="rp-card-sec rp-ops-sec" id="rp-adm-ops" hidden></section>
    <section class="rp-card-sec rp-manual-sec" id="rp-adm-manual" hidden></section>
  ${chRefreshHtml(ev)}
    <section class="rp-card-sec" id="rp-adm-sets"></section>
  <section class="rp-card-sec"><button type="button" class="rp-btn rp-danger" id="rp-stop">${escapeHtml(i18n('report.admin.stop'))}</button></section>`;
  $('rp-copy').addEventListener('click', () => { const i = $('rp-share-url'); i.select(); try { navigator.clipboard.writeText(i.value); } catch (e) { document.execCommand('copy'); } });
  wireAdminShare();
  let curFt = ev.settings && ev.settings.ft ? ev.settings.ft : null;
  const drawFt = (ft) => {
    const box = $('rp-ft-set');
    box.innerHTML = PHASES.length ? PHASES.map((ph) => ftPhaseHtml(ph, ft && ft[ph.key])).join('') : `<p class="rp-muted">${escapeHtml(i18n('report.ft.no_phases'))}</p>`;
    wireFt(box);
  };
  const phasesP = (async () => {
    if (!PHASES) { const p = await api({ action: 'report_phases', token: tok(), code: CODE }); PHASES = p && p.ok ? p.phases : []; if (p && p.ok) setEntrants(root, p.entrants || null); }
    drawFt(curFt);
    if (ev.kind === 'startgg') watchNotStarted();
  })();
  const formFt = () => (PHASES && PHASES.length ? readFt($('rp-ft-set')) : curFt);
  // ほかの運営が設定を変えたら読み込む (試合の一覧と一緒に読み直す)。こちらで書きかけなら上書きせず知らせる
  let lastSet = JSON.stringify(ev.settings || {});
  let dirty = false;
  for (const el of [root.querySelector('.rp-settings'), $('rp-ft-set')]) {
    if (el) for (const t of ['input', 'change']) el.addEventListener(t, () => { dirty = true; });
  }
  const saveSettings = async (msg) => {
    const settings = { ...readSettings(root), ft: formFt() };
    const x = await api({ action: 'report_settings', token: tok(), code: CODE, settings });
    setStatus($('rp-set-status'), x && x.ok ? msg || i18n('report.admin.saved') : errText(x), x && x.ok ? 'ok' : 'err');
    if (x && x.ok) { curFt = x.settings.ft || null; if (INFO) INFO.settings = x.settings; dirty = false; lastSet = null; }
    return !!(x && x.ok);
  };
  let mgrSync = null;
  ADMIN_SYNC = (r2) => {
    if (r2.report) ADMIN_EV = r2.report;
    if (mgrSync && r2.managers) mgrSync(r2.managers);
    const s2 = r2.report && r2.report.settings ? r2.report.settings : {};
    const js = JSON.stringify(s2);
    if (lastSet === null) { lastSet = js; return; }   // 自分が保存した直後
    if (js === lastSet) return;
    lastSet = js;
    if (dirty) { setStatus($('rp-set-status'), i18n('report.admin.settings_other'), 'warn'); return; }
    fillSettings(root, s2);
    curFt = s2.ft || null;
    if (INFO) INFO.settings = s2;
    if (PHASES) drawFt(curFt);
    setStatus($('rp-set-status'), i18n('report.admin.settings_synced'), 'ok');
  };
  $('rp-save-set').addEventListener('click', () => saveSettings());
  wirePush(root);
  if (ev.kind === 'startgg') mgrSync = wireMgr(root, r.managers || []);
  // 保存した設定を呼び出す = 入力に入れて、この大会の設定として保存する
  const loadPreset = async (p, name) => {
    await phasesP;
    applySettingsInputs(root, p);
    const { ft, missed } = presetToFt(p);
    if (PHASES.length) drawFt(ft);
    await saveSettings(i18n('report.preset.loaded', { name }) + (missed.length ? ' ' + i18n('report.preset.missed', { names: missed.join(', ') }) : ''));
  };
  wirePresets(loadPreset, () => presetFrom(readSettings(root), formFt()));
  // 受付を始める画面で選んだ設定: 範囲は受付のときに入っているので、何先だけ当てはめる
  let pend = null;
  try { pend = JSON.parse(sessionStorage.getItem(PRESET_PENDING) || 'null'); sessionStorage.removeItem(PRESET_PENDING); } catch (e) { pend = null; }
  if (pend && pend.settings && !curFt) loadPreset(pend.settings, pend.name || '');
  $('rp-stop').addEventListener('click', async () => {
    if (!confirm(i18n('report.admin.stop_confirm'))) return;
    const x = await api({ action: 'report_stop', token: tok(), code: CODE });
    if (x && x.ok) location.reload(); else alert(errText(x));
  });
  await adminSetsStart(r);
  guideFor('admin');
}

/** 試合の一覧を出して、定期的に読み直す (運営・報告管理者) */
async function adminSetsStart(r) {
  wireChRefresh();
  // 直しの欄のキャラ・ステージ (ステージは start.gg の一覧。普段のログインのトークンが無ければステージは出さない)
  await loadChars();
  if (INFO && INFO.kind === 'startgg' && !STAGES && !r.outage) {
    // start.gg が応答しないときに画面が止まらないよう、待つのは 5 秒まで (ステージは無くても直せる)
    const t = DEMO ? null : await Promise.race([SpspStartggIdentity.token().catch(() => null), sleepMs(5000).then(() => null)]);
    await Promise.race([loadStages(t ? makeGql(t, 1000000) : null), sleepMs(5000)]);
  }
  unsyncedUpdate(r);
  manualUpdate(r);
  opsUpdate(r);
  renderAdminSets(r.sets || []);
  if (!DEMO) {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshAdminSets(true); });
    adminTimer = setTimeout(refreshAdminSets, ADMIN_POLL_MS);
  }
}

// ── 運営: start.gg が止まっているあいだに次の試合を指定する (docs §11) ─────────────
// ブロック → 勝者側 / 敗者側 → 残っている人から 2 人 (名前で絞り込む)。候補は Worker の report_bracket (ブラケットの写し + SPSP に未反映の結果):
//   勝者側 = 負けていない人 / 敗者側 = 敗者側で負けていない人 (勝者側の負けが未反映でも敗者側をすることがあるので、負けの記録が無い人も出す。
//   未反映でも敗者側で負けた人は出さない)。結果の出ていない指定済みの試合がある人は出さない。
const MAN = { built: false, groups: null, gid: '', side: 'w', pick: [null, null], opened: false, err: '', fixOpen: null, last: null };
/** 名前の絞り込み用 (全角半角・大小・カタカナ → ひらがな をそろえる) */
const manNorm = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/\s+/g, '');
/** Worker の candidateFor と同じきまり (r = 総当たり: 負けても残る) */
const manCandOk = (e, side) => !e.manual && (side === 'r' ? true : side === 'w' ? !(e.wl || e.ll || e.hw || e.hl) : !(e.ll || e.hl));   // l・g (グランドファイナル) は敗者側で負けていない人
const pairKey = (a, b) => [a, b].sort().join('|');
const sideLabel = (side) => (side === 'l' ? i18n('report.manual.side_l') : side === 'r' ? i18n('report.manual.side_r') : side === 'g' ? i18n('report.manual.side_g') : i18n('report.manual.side_w'));
function manTag(e) {
  const t = [];
  if (MAN.side !== 'r') {
    if (e.wl) t.push(i18n('report.manual.tag_wl'));
    else if (e.hw) t.push(i18n('report.manual.tag_hw'));
    else if (MAN.side === 'l' || MAN.side === 'g') t.push(i18n('report.manual.tag_noloss'));
  }
  if (e.playing) t.push(i18n('report.manual.tag_playing'));
  return t.join(' · ');
}
function manGroup() { return MAN.groups ? MAN.groups.find((g) => g.id === MAN.gid) || null : null; }
/** k 人目の候補 (入力で絞る。敗者側は勝者側で負けた人を先に。総当たりはもう当たった人を出さない) */
function manCands(k, q) {
  const g = manGroup();
  if (!g) return [];
  const other = MAN.pick[1 - k];
  const nq = manNorm(q);
  const done = new Set(g.done_pairs || []);
  const list = g.entrants.filter((e) => manCandOk(e, MAN.side) && (!other || other.id !== e.id) && (!nq || manNorm(e.name).includes(nq))
    && !(MAN.side === 'r' && other && done.has(pairKey(other.id, e.id))));
  if (MAN.side === 'l') list.sort((a, b) => Number(!!(b.wl || b.hw)) - Number(!!(a.wl || a.hw)));
  if (MAN.side === 'g') list.sort((a, b) => Number(!!(a.wl || a.hw)) - Number(!!(b.wl || b.hw)));   // 勝者側を勝ち上がった人が先
  return list.slice(0, 8);
}
function manPickHtml(k) {
  const p = MAN.pick[k];
  if (p) return `<div class="rp-mchosen"><b>${escapeHtml(p.name)}</b> <span class="rp-muted">${escapeHtml(manTag(p))}</span> <button type="button" class="rp-link" data-mclear="${k}">${escapeHtml(i18n('report.manual.change'))}</button></div>`;
  return `<input type="text" class="rp-minput" data-mq="${k}" autocomplete="off" placeholder="${escapeHtml(i18n('report.manual.ph', { n: k + 1 }))}"><div class="rp-mcands" data-mcands="${k}"></div>`;
}
function manDrawCands(sec, k) {
  const box = sec.querySelector(`[data-mcands="${k}"]`);
  const inp = sec.querySelector(`[data-mq="${k}"]`);
  if (!box || !inp) return;
  const list = manCands(k, inp.value);
  box.innerHTML = list.length ? list.map((e) => `<button type="button" class="rp-mcand" data-mpick="${k}" data-eid="${escapeHtml(e.id)}"><b>${escapeHtml(e.name)}</b>${manTag(e) ? ` <span class="rp-muted">${escapeHtml(manTag(e))}</span>` : ''}</button>`).join('')
    : `<p class="rp-muted">${escapeHtml(MAN.groups ? i18n('report.manual.no_cands') : i18n('report.loading'))}</p>`;
  for (const b of box.querySelectorAll('[data-mpick]')) {
    b.addEventListener('click', () => {
      const g = manGroup();
      MAN.pick[k] = g ? g.entrants.find((e) => e.id === b.getAttribute('data-eid')) || null : null;
      manDrawForm(sec);
    });
  }
}
function manDrawForm(sec) {
  const box = sec.querySelector('[data-mform]');
  if (!box) return;
  const gs = MAN.groups || [];
  const g = manGroup();
  // 総当たりのブロックは勝者側 / 敗者側ではなく「総当たり」(まだ当たっていない 2 人)
  if (g && g.rr) MAN.side = 'r';
  else if (MAN.side === 'r') MAN.side = 'w';
  const [a, b] = MAN.pick;
  const openPair = !!(g && a && b && (g.open_pairs || []).includes(pairKey(a.id, b.id)));
  const help = MAN.side === 'r' ? i18n('report.manual.help_r') : MAN.side === 'l' ? i18n('report.manual.help_l') : MAN.side === 'g' ? i18n('report.manual.help_g') : i18n('report.manual.help_w');
  box.innerHTML = MAN.err ? `<p class="rp-err">${escapeHtml(MAN.err)}</p>` : !MAN.groups ? `<p class="rp-muted">${escapeHtml(i18n('report.loading'))}</p>` : `
    ${gs.length > 1 ? `<label class="rp-mrow">${escapeHtml(i18n('report.manual.group'))} <select data-mgroup>${gs.map((x) => `<option value="${escapeHtml(x.id)}"${x.id === MAN.gid ? ' selected' : ''}>${escapeHtml(x.name || x.id)}${x.rr ? ' ' + escapeHtml(i18n('report.manual.group_rr')) : ''}${x.open ? '' : ' ' + escapeHtml(i18n('report.manual.group_done'))}</option>`).join('')}</select></label>` : ''}
    ${MAN.side === 'r' ? `<div class="rp-mrow"><span class="rp-tag">${escapeHtml(i18n('report.manual.side_r'))}</span></div>` : `<div class="rp-mrow rp-mside">
      <label><input type="radio" name="rp-mside" value="w"${MAN.side === 'w' ? ' checked' : ''}> ${escapeHtml(i18n('report.manual.side_w'))}</label>
      <label><input type="radio" name="rp-mside" value="l"${MAN.side === 'l' ? ' checked' : ''}> ${escapeHtml(i18n('report.manual.side_l'))}</label>
      <label><input type="radio" name="rp-mside" value="g"${MAN.side === 'g' ? ' checked' : ''}> ${escapeHtml(i18n('report.manual.side_g'))}</label>
    </div>`}
    <p class="rp-muted rp-mhelp">${escapeHtml(help)}</p>
    <div class="rp-mpicks"><div class="rp-mpick">${manPickHtml(0)}</div><div class="rp-mvs">vs</div><div class="rp-mpick">${manPickHtml(1)}</div></div>
    ${openPair ? `<p class="rp-note">${escapeHtml(i18n('report.manual.open_pair'))}</p>` : ''}
    <label class="rp-mrow">${escapeHtml(i18n('report.manual.station'))} <input type="text" data-mstation maxlength="12" size="6"></label>
    <div class="rp-mrow"><button type="button" class="rp-btn rp-primary" data-mcreate${a && b ? '' : ' disabled'}>${escapeHtml(i18n('report.manual.create'))}</button>
      <button type="button" class="rp-btn" data-mreload>${escapeHtml(i18n('report.manual.reload'))}</button> <span class="rp-status" data-mstatus></span></div>`;
  const sel = box.querySelector('[data-mgroup]');
  if (sel) sel.addEventListener('change', () => { MAN.gid = sel.value; MAN.pick = [null, null]; manDrawForm(sec); });
  for (const rb of box.querySelectorAll('input[name="rp-mside"]')) {
    rb.addEventListener('change', () => {
      MAN.side = rb.value === 'l' ? 'l' : rb.value === 'g' ? 'g' : 'w';
      MAN.pick = MAN.pick.map((p) => (p && manCandOk(p, MAN.side) ? p : null));   // 勝者側に変えたら負けている人は外す
      manDrawForm(sec);
    });
  }
  for (const k of [0, 1]) {
    const inp = box.querySelector(`[data-mq="${k}"]`);
    if (inp) { inp.addEventListener('input', () => manDrawCands(sec, k)); manDrawCands(sec, k); }
  }
  for (const btn of box.querySelectorAll('[data-mclear]')) btn.addEventListener('click', () => { MAN.pick[Number(btn.getAttribute('data-mclear'))] = null; manDrawForm(sec); });
  const rl = box.querySelector('[data-mreload]');
  if (rl) rl.addEventListener('click', () => manLoad(sec, true));
  const cr = box.querySelector('[data-mcreate]');
  if (cr) cr.addEventListener('click', async () => {
    const [p0, p1] = MAN.pick;
    if (!p0 || !p1) return;
    const station = (box.querySelector('[data-mstation]') || {}).value || '';
    const grp = manGroup();
    if (!confirm(i18n('report.manual.confirm', { side: sideLabel(MAN.side), group: grp ? grp.name : '', a: p0.name, b: p1.name }))) return;
    const st = box.querySelector('[data-mstatus]');
    setStatus(st, i18n('report.sending'), 'busy');
    const x = await api({ action: 'report_manual_create', token: tok(), code: CODE, group: MAN.gid, side: MAN.side, entrants: [p0.id, p1.id], station });
    if (!x || !x.ok) { setStatus(st, errText(x), 'err'); return; }
    MAN.pick = [null, null];
    await manLoad(sec, true);
    setStatus(sec.querySelector('[data-mstatus]'), i18n('report.manual.created', { a: p0.name, b: p1.name }) + (x.notified ? ' ' + i18n('report.manual.notified', { n: x.notified }) : ''), 'ok');
    manRefresh();
  });
}
/** 指定・取り消し・結果の入力の後に一覧を読み直す (見本は report_admin の見本をそのまま) */
async function manRefresh() {
  if (!DEMO) { refreshAdminSets(true); return; }
  const r = await api({ action: 'report_admin', token: '', code: CODE });
  if (r && r.ok) manualUpdate(r);
}
/** 候補を読む (開いたとき・指定した後・「候補を読み直す」) */
async function manLoad(sec, force) {
  if (MAN.groups && !force) { manDrawForm(sec); return; }
  const r = await api({ action: 'report_bracket', token: tok(), code: CODE });
  MAN.err = r && r.ok ? '' : errText(r);
  if (r && r.ok) {
    MAN.groups = r.groups || [];
    if (!MAN.groups.some((g) => g.id === MAN.gid)) MAN.gid = MAN.groups.length ? MAN.groups[0].id : '';
    // 選んであった人は新しい候補の情報に差し替える (指定済み・負けが増えたら外す)
    const g = manGroup();
    MAN.pick = MAN.pick.map((p) => { const n = p && g ? g.entrants.find((e) => e.id === p.id) : null; return n && manCandOk(n, g && g.rr ? 'r' : MAN.side) ? n : null; });
  }
  manDrawForm(sec);
}
/** 指定した試合の一覧 (状態つき)。結果の出ていない試合は運営が結果を入れられる (選手がログインできないとき) */
function manListHtml(r) {
  const list = r.manual || [];
  if (!list.length) return `<p class="rp-muted">${escapeHtml(i18n('report.manual.none'))}</p>`;
  return `<ul class="rp-mlist">` + list.map((m) => {
    const row = (r.sets || []).find((s) => s.set_id === m.set_id);
    const names = (m.slots || []).map((s) => (s ? s.name : '?')).join(' vs ');
    const st = m.status === 'matched' ? i18n('report.manual.st_matched', { id: m.real_set_id || '' })
      : m.status === 'cancelled' ? i18n('report.manual.st_cancelled')
      : row ? STATE_LABEL(row.state) + (row.note ? ' · ' + noteText(row.note) : '') : i18n('report.manual.st_open');
    const btns = m.status === 'open' ? ` <button type="button" class="rp-link" data-mfix="${escapeHtml(m.set_id)}">${escapeHtml(MAN.fixOpen === m.set_id ? i18n('report.admin.fix_close') : i18n('report.manual.enter'))}</button>`
      + ` <button type="button" class="rp-link" data-mcancel="${escapeHtml(String(m.id))}">${escapeHtml(i18n('report.manual.cancel'))}</button>` : '';
    const form = MAN.fixOpen === m.set_id && m.status === 'open' ? `<div class="rp-mfix" data-mfixbox="${escapeHtml(m.set_id)}">${formHtml(adminModel({ set_id: m.set_id, slots: m.slots }))}</div>` : '';
    return `<li class="rp-mitem rp-m-${escapeHtml(m.status)}"><span class="rp-tag">${escapeHtml(sideLabel(m.side))}</span>
      ${m.group_name ? `<span class="rp-muted">${escapeHtml(m.group_name)}</span>` : ''} <b>${escapeHtml(names)}</b>${m.station ? ' · ' + escapeHtml(i18n('report.station', { n: m.station })) : ''}
      · <span>${escapeHtml(st)}</span>${btns}${form}</li>`;
  }).join('') + `</ul>`;
}
/** 未反映の結果の書き出し (障害が長引いて start.gg に手で入れるとき)。コピー用の文と CSV */
function heldLine(x) {
  const where = [x.group, x.round].filter(Boolean).join(' ');
  const res = x.winner ? i18n('report.export.line', { w: x.winner, s: x.score, l: x.loser }) : i18n('report.export.line_none', { a: x.players[0], b: x.players[1] });
  const sgg = x.startgg_set && /^\d+$/.test(String(x.startgg_set)) ? ' (start.gg #' + x.startgg_set + ')' : '';
  return (where ? where + ': ' : '') + res + sgg;
}
const csvCell = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
async function manExport(sec) {
  const box = sec.querySelector('[data-mexport]');
  box.innerHTML = `<p class="rp-muted">${escapeHtml(i18n('report.loading'))}</p>`;
  const r = await api({ action: 'report_held_export', token: tok(), code: CODE });
  if (!r || !r.ok) { box.innerHTML = `<p class="rp-err">${escapeHtml(errText(r))}</p>`; return; }
  const items = r.items || [];
  if (!items.length) { box.innerHTML = `<p class="rp-muted">${escapeHtml(i18n('report.export.none'))}</p>`; return; }
  const text = items.map(heldLine).join('\n');
  box.innerHTML = `<textarea class="rp-mexport-text" rows="${Math.min(12, items.length + 1)}" readonly>${escapeHtml(text)}</textarea>
    <div class="rp-mrow"><button type="button" class="rp-btn" data-mcopy>${escapeHtml(i18n('report.admin.copy'))}</button>
    <button type="button" class="rp-btn" data-mcsv>${escapeHtml(i18n('report.export.csv'))}</button> <span class="rp-status" data-mexst></span></div>`;
  box.querySelector('[data-mcopy]').addEventListener('click', () => {
    const ta = box.querySelector('textarea'); ta.select();
    try { navigator.clipboard.writeText(ta.value); } catch (e) { document.execCommand('copy'); }
    setStatus(box.querySelector('[data-mexst]'), i18n('report.export.copied'), 'ok');
  });
  box.querySelector('[data-mcsv]').addEventListener('click', () => {
    const head = ['block', 'round', 'winner', 'score', 'loser', 'startgg_set', 'state', 'reported_at'];
    const rows = items.map((x) => [x.group, x.round, x.winner || '', x.score || '', x.loser || '', x.startgg_set && /^\d+$/.test(String(x.startgg_set)) ? x.startgg_set : '', x.state, x.ts_ms ? new Date(x.ts_ms).toISOString() : '']);
    const csv = '﻿' + [head, ...rows].map((r2) => r2.map(csvCell).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = 'spsp_unreflected_' + CODE + '.csv';
    document.body.appendChild(a); a.click(); a.remove();
  });
}
/** 指定した試合の一覧を描く (MAN.last = 最後に読んだ report_admin) */
function manDrawList(sec) {
  const r = MAN.last || {};
  const listBox = sec.querySelector('[data-mlist]');
  if (!listBox) return;
  listBox.innerHTML = manListHtml(r);
  for (const b of listBox.querySelectorAll('[data-mcancel]')) {
    b.addEventListener('click', async () => {
      if (!confirm(i18n('report.manual.cancel_confirm'))) return;
      const x = await api({ action: 'report_manual_cancel', token: tok(), code: CODE, id: Number(b.getAttribute('data-mcancel')) });
      if (!x || !x.ok) { alert(errText(x)); return; }
      if (MAN.groups) manLoad(sec, true);
      manRefresh();
    });
  }
  for (const b of listBox.querySelectorAll('[data-mfix]')) {
    b.addEventListener('click', () => { const id = b.getAttribute('data-mfix'); MAN.fixOpen = MAN.fixOpen === id ? null : id; manDrawList(sec); });
  }
  const fbox = listBox.querySelector('[data-mfixbox]');
  if (!fbox) return;
  const id = fbox.getAttribute('data-mfixbox');
  const m = (r.manual || []).find((x) => x.set_id === id);
  const form = fbox.querySelector('form.rp-form');
  if (!m || !form) return;
  wireForm(form, Object.assign(adminModel({ set_id: m.set_id, slots: m.slots }), {
    onSubmit: async (result) => {
      const fst = form.querySelector('[data-form-status]');
      const wn = m.slots && m.slots[result.w] ? m.slots[result.w].name : '';
      if (!confirm(i18n('report.admin.fix_confirm2', { name: wn, s: scoreText(result, result.w) }))) return;
      setStatus(fst, i18n('report.sending'), 'busy');
      const x = await api({ action: 'report_admin_fix', token: tok(), code: CODE, set_id: m.set_id, result, ents: entsOf(m.slots) });
      setStatus(fst, x && x.ok ? i18n('report.admin.done') : errText(x), x && x.ok ? 'ok' : 'err');
      if (x && x.ok) { MAN.fixOpen = null; setTimeout(() => { if (MAN.groups) manLoad(sec, true); manRefresh(); }, 600); }
    },
  }));
}
/** 運営の画面の「障害中」の帯・ブラケットの写しの様子・次の試合の指定 (start.gg の受付だけ)。一覧と帯だけ毎回描き直し、入力欄は消さない */
function manualUpdate(r) {
  const sec = $('rp-adm-manual');
  if (!sec || !INFO || INFO.kind !== 'startgg') return;
  sec.hidden = false;
  MAN.last = r;
  const outage = !!r.outage;
  if (!MAN.built) {
    MAN.built = true;
    sec.innerHTML = `<div data-moutage></div>
      <p class="rp-muted rp-msnap" data-msnap></p>
      <div data-mprog></div>
      <details class="rp-manual" data-mdet>
        <summary>${escapeHtml(i18n('report.manual.title'))}</summary>
        <p class="rp-muted">${escapeHtml(i18n('report.manual.help'))}</p>
        <div data-mform></div>
        <h3>${escapeHtml(i18n('report.manual.list'))}</h3>
        <div data-mlist></div>
        <h3>${escapeHtml(i18n('report.export.title'))}</h3>
        <p class="rp-muted">${escapeHtml(i18n('report.export.help'))}</p>
        <button type="button" class="rp-btn" data-mexport-btn>${escapeHtml(i18n('report.export.btn'))}</button>
        <div data-mexport></div>
      </details>`;
    const det = sec.querySelector('[data-mdet]');
    det.addEventListener('toggle', () => { if (det.open) manLoad(sec, false); });
    sec.querySelector('[data-mexport-btn]').addEventListener('click', () => manExport(sec));
  }
  const held = (r.sets || []).filter((s) => s.state === 'queued').length;
  const snap = r.snapshot;
  sec.querySelector('[data-moutage]').innerHTML = outage
    ? `<div class="rp-banner rp-warn rp-outage">⚠ ${escapeHtml(r.outage.since_ms ? i18n('report.outage.banner_since', { t: hhmm(r.outage.since_ms) }) : i18n('report.outage.banner'))}
        <div class="rp-outage-sub">${escapeHtml(i18n('report.outage.admin_help', { n: held }))}</div></div>`
    : held ? `<div class="rp-banner">${escapeHtml(i18n('report.outage.recovering', { n: held }))}</div>` : '';
  // 写しの様子はふだんから出す (障害の前に写しができているか確かめられるように)
  sec.querySelector('[data-msnap]').textContent = snap && snap.sets
    ? i18n('report.snap.status', { n: snap.sets, t: hhmm(snap.synced_ms) }) + (snap.full ? '' : ' ' + i18n('report.snap.partial'))
    : i18n('report.snap.none');
  // 前のフェーズからの通過順の確認 (障害中・復旧待ちのあいだだけ読む)
  if (outage || held) progLoad(sec);
  else sec.querySelector('[data-mprog]').innerHTML = '';
  // 結果を入れている途中は一覧を描き直さない
  if (!(MAN.fixOpen && sec.querySelector('[data-mfixbox]'))) manDrawList(sec);
  // 障害になったら一度だけ開く (候補を読む)
  const det = sec.querySelector('[data-mdet]');
  if (outage && !MAN.opened) { MAN.opened = true; det.open = true; }
}

/**
 * 前のフェーズからの通過順 (2026-11-05)。同じ順位で抜ける人が 2 人以上のとき、次のフェーズのどのシードに入るかを start.gg は API で返さないので、
 * 障害中に SPSP が次のフェーズを計算で埋めるのは、運営がこの並びを確かめたブロックだけ。
 */
const PROG = { busy: false, key: '' };
async function progLoad(sec) {
  if (PROG.busy || DEMO) return;
  PROG.busy = true;
  try {
    const r = await api({ action: 'report_progression', token: tok(), code: CODE });
    const box = sec.querySelector('[data-mprog]');
    if (!box || !r || !r.ok) return;
    const key = JSON.stringify(r.groups);
    if (key === PROG.key) return;
    PROG.key = key;
    box.innerHTML = r.groups.length ? `<div class="rp-banner rp-prog"><b>${escapeHtml(i18n('report.prog.title'))}</b>
      <p class="rp-muted">${escapeHtml(i18n('report.prog.help'))}</p>
      ${r.groups.map((g) => `<div class="rp-prog-g"><h4>${escapeHtml(g.group_name)}</h4>
        ${g.places.map((p) => `<div>${escapeHtml(i18n('report.prog.place', { pl: p.pl }))}: ${p.entrants.map((e, i) => `${i + 1}. ${escapeHtml(e.name)}`).join(' / ')}</div>`).join('')}
        ${g.confirmed ? `<p class="rp-ok">✓ ${escapeHtml(i18n('report.prog.confirmed'))}</p>`
          : `<button type="button" class="rp-btn" data-prog-ok="${escapeHtml(g.group)}" data-prog-key="${escapeHtml(g.key)}">${escapeHtml(i18n('report.prog.btn'))}</button>`}
        <span class="rp-status" data-prog-st="${escapeHtml(g.group)}"></span></div>`).join('')}</div>` : '';
    box.querySelectorAll('[data-prog-ok]').forEach((b) => b.addEventListener('click', async () => {
      const gid = b.getAttribute('data-prog-ok');
      if (!confirm(i18n('report.prog.confirm'))) return;
      const x = await api({ action: 'report_progression_ok', token: tok(), code: CODE, group: gid, key: b.getAttribute('data-prog-key') });
      const st = box.querySelector(`[data-prog-st="${gid}"]`);
      if (st) setStatus(st, x && x.ok ? i18n('report.prog.confirmed') : errText(x), x && x.ok ? 'ok' : 'err');
      PROG.key = '';
      setTimeout(() => progLoad(sec), 300);
    }));
  } finally { PROG.busy = false; }
}

// ── 運営: 対戦相手が見つからない・参加者の試合 (対戦開始・DQ) (2026-11-04、docs §12) ─────────────
const OPS = { built: false, ents: null, pick: null, sets: null, err: '', last: null };
const dqScopeLabel = (s) => (s === 'w' ? i18n('report.dq.scope_w') : s === 'l' ? i18n('report.dq.scope_l') : s === 's' ? i18n('report.dq.scope_s') : i18n('report.dq.scope_a'));
/** 一覧の 1 行の見出し。解決したものは「探していましたが、対戦開始しました」のように何が起きたかまで 1 文で */
const noshowLine = (x) => {
  const v = { me: x.me, opp: x.opp };
  if (x.status === 'open') return i18n('report.noshow.admin_line', v);
  return x.note === 'started' ? i18n('report.noshow.done_started', v) : x.note === 'reported' ? i18n('report.noshow.done_reported', v)
    : x.note === 'dq' ? i18n('report.noshow.done_dq', v) : i18n('report.noshow.done_admin', v);
};
function opsNoshowHtml(r) {
  const list = (r.noshows || []).slice().sort((a, b) => Number(b.status === 'open') - Number(a.status === 'open') || b.last_ms - a.last_ms);
  const open = list.filter((x) => x.status === 'open').length;
  let h = `<h2>${escapeHtml(i18n('report.noshow.admin_title', { n: open }))}</h2>`;
  if (!list.length) return h + `<p class="rp-muted">${escapeHtml(i18n('report.noshow.admin_none'))}</p>`;
  const sgg = INFO && INFO.kind === 'startgg';
  return h + `<ul class="rp-mlist">` + list.map((x) => {
    const t = hhmm(x.first_ms) + (x.last_ms !== x.first_ms ? '〜' + hhmm(x.last_ms) : '');
    const btns = x.status === 'open' ? `
      <button type="button" class="rp-link" data-ops-start="${escapeHtml(x.set_id)}">${escapeHtml(i18n('report.start.admin_btn'))}</button>
      <button type="button" class="rp-link" data-ops-resolve="${escapeHtml(x.set_id)}">${escapeHtml(i18n('report.noshow.resolve'))}</button>
      ${sgg && x.opp_entrant ? `<button type="button" class="rp-link" data-ops-nsdq="${escapeHtml(String(x.opp_entrant))}" data-name="${escapeHtml(x.opp)}" data-scope="${escapeHtml(x.side || 'w')}">${escapeHtml(i18n('report.noshow.dq_opp', { name: x.opp, scope: dqScopeLabel(x.side || 'w') }))}</button>` : ''}` : '';
    return `<li class="rp-mitem rp-ns-${escapeHtml(x.status)}"><b>${escapeHtml(noshowLine(x))}</b>
      ${x.round ? `<span class="rp-muted">${escapeHtml(x.round)}</span>` : ''} · ${escapeHtml(t)}${x.count > 1 ? ' ' + escapeHtml(i18n('report.noshow.times', { n: x.count })) : ''}
      ${btns}</li>`;
  }).join('') + `</ul>`;
}
function opsDqListHtml(r) {
  const list = r.dqs || [];
  if (!list.length) return '';
  return `<h3>${escapeHtml(i18n('report.dq.list'))}</h3><ul class="rp-mlist">` + list.map((d) => {
    const st = d.status === 'open' ? (d.done_sets.length ? i18n('report.dq.st_some', { n: d.done_sets.length }) : i18n('report.dq.st_wait'))
      : d.status === 'done' ? i18n('report.dq.st_done') : i18n('report.dq.st_cancelled');
    return `<li class="rp-mitem rp-m-${escapeHtml(d.status)}"><b>${escapeHtml(d.name)}</b> <span class="rp-tag">${escapeHtml(dqScopeLabel(d.scope))}</span> · ${escapeHtml(st)}
      ${d.done_sets.length ? `<span class="rp-muted">(#${escapeHtml(d.done_sets.join(', #'))})</span>` : ''}${d.note && /^error/.test(d.note) ? ` <span class="rp-warn">${escapeHtml(d.note)}</span>` : ''}
      ${d.status === 'open' ? ` <button type="button" class="rp-link" data-ops-dqcancel="${escapeHtml(String(d.id))}">${escapeHtml(i18n('report.dq.cancel'))}</button>` : ''}</li>`;
  }).join('') + `</ul>`;
}
/** 参加者を選ぶ (写しの出場者から名前で) → その人の試合 (対戦開始・DQ) */
function opsPlayerHtml() {
  if (OPS.err) return `<p class="rp-err">${escapeHtml(OPS.err)}</p>`;
  if (!OPS.pick) return `<input type="text" class="rp-minput" data-ops-q autocomplete="off" placeholder="${escapeHtml(i18n('report.ops.ph'))}"><div class="rp-mcands" data-ops-cands></div>`;
  const p = OPS.pick;
  let h = `<div class="rp-mchosen"><b>${escapeHtml(p.name)}</b> <button type="button" class="rp-link" data-ops-clear>${escapeHtml(i18n('report.manual.change'))}</button></div>`;
  if (!OPS.sets) return h + `<p class="rp-muted">${escapeHtml(i18n('report.loading'))}</p>`;
  h += OPS.sets.length ? `<ul class="rp-mlist">` + OPS.sets.map((s) => `<li class="rp-mitem">vs <b>${escapeHtml(s.opp_name || '?')}</b> ${s.label ? `<span class="rp-muted">${escapeHtml(s.label)}</span>` : ''}
      · ${escapeHtml(s.started ? i18n('report.start.done_at', { t: s.start_ms ? hhmm(s.start_ms) : '' }) : i18n('report.start.not_yet'))}
      ${s.started ? '' : ` <button type="button" class="rp-link" data-ops-start="${escapeHtml(s.set_id)}">${escapeHtml(i18n('report.start.admin_btn'))}</button>`}
      ${INFO && INFO.kind === 'startgg' ? ` <button type="button" class="rp-link rp-danger-link" data-ops-dqset="${escapeHtml(s.set_id)}">${escapeHtml(i18n('report.dq.this_set'))}</button>` : ''}</li>`).join('') + `</ul>`
    : `<p class="rp-muted">${escapeHtml(i18n('report.ops.no_sets'))}</p>`;
  if (INFO && INFO.kind === 'startgg') {
    h += `<div class="rp-mrow"><span>${escapeHtml(i18n('report.dq.make', { name: p.name }))}</span>
      ${['w', 'l', 'a'].map((sc) => `<button type="button" class="rp-btn rp-danger" data-ops-dq="${sc}">${escapeHtml(dqScopeLabel(sc))}</button>`).join('')}</div>
      <p class="rp-muted">${escapeHtml(i18n('report.dq.help'))}</p>`;
  }
  return h;
}
async function opsLoadEnts() {
  if (OPS.ents) return OPS.ents;
  const r = await api({ action: 'report_bracket', token: tok(), code: CODE });
  if (!r || !r.ok) { OPS.err = errText(r); return []; }
  const m = new Map();
  for (const g of r.groups || []) for (const e of g.entrants) if (!m.has(e.id)) m.set(e.id, { id: e.id, name: e.name, seed: e.seed });
  OPS.ents = [...m.values()].sort((a, b) => (a.seed ?? 1e9) - (b.seed ?? 1e9));
  return OPS.ents;
}
async function opsPick(sec, ent) {
  OPS.pick = ent; OPS.sets = null;
  opsDrawPlayer(sec);
  if (!ent) return;
  const r = await api({ action: 'report_player_sets', token: tok(), code: CODE, entrant: ent.id });
  if (OPS.pick !== ent) return;
  OPS.sets = r && r.ok ? r.sets : [];
  if (!(r && r.ok)) OPS.err = errText(r);
  opsDrawPlayer(sec);
}
function opsDrawPlayer(sec) {
  const box = sec.querySelector('[data-ops-player]');
  if (!box) return;
  box.innerHTML = opsPlayerHtml();
  const q = box.querySelector('[data-ops-q]');
  if (q) {
    const draw = async () => {
      const ents = await opsLoadEnts();
      const cb = box.querySelector('[data-ops-cands]');
      if (!cb) return;
      if (OPS.err) { opsDrawPlayer(sec); return; }
      const nq = manNorm(q.value);
      const list = ents.filter((e) => !nq || manNorm(e.name).includes(nq)).slice(0, 8);
      cb.innerHTML = list.map((e) => `<button type="button" class="rp-mcand" data-ops-pick="${escapeHtml(e.id)}"><b>${escapeHtml(e.name)}</b></button>`).join('')
        || `<p class="rp-muted">${escapeHtml(i18n('report.manual.no_cands'))}</p>`;
      for (const b of cb.querySelectorAll('[data-ops-pick]')) b.addEventListener('click', () => opsPick(sec, ents.find((e) => e.id === b.getAttribute('data-ops-pick'))));
    };
    q.addEventListener('input', draw);
    q.addEventListener('focus', draw, { once: true });
  }
  const clr = box.querySelector('[data-ops-clear]');
  if (clr) clr.addEventListener('click', () => { OPS.err = ''; opsPick(sec, null); });
  for (const b of box.querySelectorAll('[data-ops-dq]')) {
    b.addEventListener('click', () => opsDq(sec, OPS.pick, b.getAttribute('data-ops-dq')));
  }
  for (const b of box.querySelectorAll('[data-ops-dqset]')) {
    b.addEventListener('click', () => opsDq(sec, OPS.pick, 's', b.getAttribute('data-ops-dqset')));
  }
  opsWireStart(sec, box);
}
async function opsDq(sec, ent, scope, setId) {
  if (!ent || !confirm(i18n('report.dq.confirm', { name: ent.name, scope: dqScopeLabel(scope) }))) return;
  const x = await api({ action: 'report_dq', token: tok(), code: CODE, entrant: String(ent.id), scope, ...(setId ? { set_id: setId } : {}) });
  setStatus(sec.querySelector('[data-ops-status]'), x && x.ok ? i18n('report.dq.made', { name: ent.name }) : errText(x), x && x.ok ? 'ok' : 'err');
  if (x && x.ok) { OPS.ents = null; if (OPS.pick && OPS.pick.id === ent.id) opsPick(sec, OPS.pick); opsRefresh(); }
}
function opsWireStart(sec, root) {
  for (const b of root.querySelectorAll('[data-ops-start]')) {
    b.addEventListener('click', async () => {
      if (!confirm(i18n('report.start.admin_confirm'))) return;
      const x = await api({ action: 'report_start', token: tok(), code: CODE, set_id: b.getAttribute('data-ops-start') });
      setStatus(sec.querySelector('[data-ops-status]'), x && x.ok ? i18n('report.start.admin_done') : errText(x), x && x.ok ? 'ok' : 'err');
      if (x && x.ok) { if (OPS.pick) opsPick(sec, OPS.pick); opsRefresh(); }
    });
  }
}
async function opsRefresh() {
  if (!DEMO) { refreshAdminSets(true); return; }
  const r = await api({ action: 'report_admin', token: '', code: CODE });
  if (r && r.ok) opsUpdate(r);
}
/** 運営の画面の「対戦相手が見つからない」と「参加者の試合・DQ」。一覧だけ毎回描き直し、選んだ参加者は残す */
function opsUpdate(r) {
  const sec = $('rp-adm-ops');
  if (!sec || !INFO) return;
  sec.hidden = false;
  OPS.last = r;
  if (!OPS.built) {
    OPS.built = true;
    sec.innerHTML = `<div data-ops-noshow></div>
      ${INFO.kind === 'startgg' ? `<details class="rp-manual" data-ops-det><summary>${escapeHtml(i18n('report.ops.title'))}</summary>
        <p class="rp-muted">${escapeHtml(i18n('report.ops.help'))}</p>
        <div data-ops-player></div><div data-ops-dqs></div></details>` : ''}
      <span class="rp-status" data-ops-status></span>`;
    opsDrawPlayer(sec);
  }
  const ns = sec.querySelector('[data-ops-noshow]');
  ns.innerHTML = opsNoshowHtml(r);
  opsWireStart(sec, ns);
  for (const b of ns.querySelectorAll('[data-ops-resolve]')) {
    b.addEventListener('click', async () => {
      const x = await api({ action: 'report_noshow_resolve', token: tok(), code: CODE, set_id: b.getAttribute('data-ops-resolve') });
      if (!x || !x.ok) { alert(errText(x)); return; }
      opsRefresh();
    });
  }
  for (const b of ns.querySelectorAll('[data-ops-nsdq]')) {
    b.addEventListener('click', () => opsDq(sec, { id: b.getAttribute('data-ops-nsdq'), name: b.getAttribute('data-name') }, b.getAttribute('data-scope')));
  }
  const dq = sec.querySelector('[data-ops-dqs]');
  if (dq) {
    dq.innerHTML = opsDqListHtml(r);
    for (const b of dq.querySelectorAll('[data-ops-dqcancel]')) {
      b.addEventListener('click', async () => {
        if (!confirm(i18n('report.dq.cancel_confirm'))) return;
        const x = await api({ action: 'report_dq_cancel', token: tok(), code: CODE, id: Number(b.getAttribute('data-ops-dqcancel')) });
        if (!x || !x.ok) { alert(errText(x)); return; }
        opsRefresh();
      });
    }
  }
}

// ── 運営: start.gg に未反映 (SPSP にあって start.gg に無いもの、2026-11-04 docs §13) ─────────────
/** 試合の結果が start.gg に無い理由 */
function unsyncedResultText(x) {
  const n = x.note || '';
  if (x.state === 'queued') {
    if (n === 'outage_admin') return i18n('report.unsynced.r_admin');
    if (n === 'outage_reset') return i18n('report.unsynced.r_reset');
    if (n === 'manual') return i18n('report.unsynced.r_manual');
    if (n === 'manual_wait') return i18n('report.unsynced.r_manual_wait');
    return i18n('report.unsynced.r_outage');
  }
  if (x.state === 'pending') return n === 'wait_both' ? i18n('report.unsynced.r_wait_both') : n === 'wait_admin' ? i18n('report.unsynced.r_wait_admin') : i18n('report.unsynced.r_wait_delay', { n: delayMin() });
  if (x.state === 'conflict') return i18n('report.unsynced.r_conflict');
  if (n === 'hold') return i18n('report.unsynced.r_hold');
  if (/^error:/.test(n)) return i18n('report.unsynced.r_error', { e: n.slice(6, 80) });
  return i18n('report.unsynced.r_review');
}
function unsyncedText(x) {
  const names = (x.names || []).join(' vs ');
  if (x.kind === 'result') return { what: i18n('report.unsynced.k_result', { names }), why: unsyncedResultText(x) };
  if (x.kind === 'manual') return { what: i18n('report.unsynced.k_manual', { names, side: sideLabel(x.side) }), why: x.waiting ? i18n('report.unsynced.m_wait') : i18n('report.unsynced.m_new') };
  if (x.kind === 'dq') {
    const why = /^error:/.test(x.note || '') ? i18n('report.unsynced.d_error', { e: x.note.slice(6, 80) }) : /^try:/.test(x.note || '') ? i18n('report.unsynced.d_try')
      : x.done ? i18n('report.unsynced.d_more', { n: x.done }) : i18n('report.unsynced.d_wait');
    return { what: i18n('report.unsynced.k_dq', { name: x.name, scope: dqScopeLabel(x.scope) }), why };
  }
  const why = x.sgg === -1 ? i18n('report.unsynced.s_error', { e: (x.note || '').slice(0, 80) }) : /^m\d+$/.test(x.set_id) ? i18n('report.unsynced.s_manual') : i18n('report.unsynced.s_retry');
  return { what: i18n('report.unsynced.k_start', { names }), why };
}
/** 運営の画面のいちばん上: SPSP にあって start.gg に無いもの。無ければ「ありません」の 1 行 */
function unsyncedUpdate(r) {
  const sec = $('rp-adm-unsynced');
  if (!sec || !INFO) return;
  sec.hidden = false;
  const list = r.unsynced || [];
  if (!list.length) {
    sec.className = 'rp-card-sec rp-unsynced rp-unsynced-ok';
    sec.innerHTML = `<p class="rp-muted">✓ ${escapeHtml(i18n('report.unsynced.none', { t: hhmm(Date.now()) }))}</p>`;
    return;
  }
  sec.className = 'rp-card-sec rp-unsynced';
  sec.innerHTML = `<h2>⚠ ${escapeHtml(i18n('report.unsynced.title', { n: list.length }))}</h2>
    <p class="rp-muted">${escapeHtml(i18n('report.unsynced.help'))}</p>
    <ul class="rp-mlist">${list.map((x) => {
      const t = unsyncedText(x);
      const id = x.set_id && /^\d+$/.test(String(x.set_id)) ? ' #' + x.set_id : '';
      return `<li class="rp-mitem rp-unsynced-${escapeHtml(x.kind)}"><b>${escapeHtml(t.what)}</b><span class="rp-muted">${escapeHtml(id)}</span>
        · <span>${escapeHtml(t.why)}</span> <span class="rp-muted">(${escapeHtml(hhmm(x.since_ms))}〜)</span></li>`;
    }).join('')}</ul>`;
}

// ── 報告管理者 (運営だけが足す・外す)。名前・discriminator で SPSP の選手から探す。SPSP にデータが無い人は discriminator で ──
let MGR_CANDS_P = null;
/** 候補 (SPSP の選手。名前は players_index、discriminator は discriminators.json)。最初に打ったときに 1 回だけ読む */
function mgrCands() {
  if (!MGR_CANDS_P) {
    MGR_CANDS_P = Promise.all([
      // 分割データ (manifest つき) が読めなければ players_index.json を直接 (見本と同じ)
      SPSPViews.at(SPSP.data || '').index().catch(() => null).then((I) => (I ? I.list() : fetch((SPSP.data || '') + 'data/views/players_index.json')
        .then((x) => (x.ok ? x.json() : null)).then((j) => { const cols = (j && (j.cols || j.columns)) || []; const ci = (k) => cols.indexOf(k);
          return ((j && j.rows) || []).map((r) => ({ uid: r[ci('uid')], name: r[ci('name')], ens: r[ci('ens')] })); }).catch(() => []))),
      fetch((SPSP.data || '') + 'data/discriminators.json').then((x) => (x.ok ? x.json() : {})).catch(() => ({})),
    ]).then(([rows, disc]) => (rows || []).map((row) => {
      const d = String(row.name || '');
      return { uid: String(row.uid), tag: d.slice(d.lastIndexOf('|') + 1).trim(), disc: String((disc || {})[String(row.uid)] || ''), rank: row.ens || null };
    }).filter((p) => p.tag).sort((a, b) => (a.rank || Infinity) - (b.rank || Infinity)));
  }
  return MGR_CANDS_P;
}
const DISC_RE = /^(?:https?:\/\/(?:www\.)?start\.gg\/)?(?:user\/)?([0-9a-f]{8})\/?$/i;
function mgrHtml() {
  return `<section class="rp-card-sec rp-mgr">
    ${helpHead(i18n('report.mgr.title'), i18n('report.mgr.help'))}
    <ul class="rp-mgr-list" id="rp-mgr-list"></ul>
    <div class="rp-mgr-roles" role="radiogroup">
      ${['report', 'full'].map((k) => `<label class="rp-check"><input type="radio" name="rp-mgr-role" value="${k}"${k === 'report' ? ' checked' : ''}> ${escapeHtml(i18n('report.mgr.role_' + k))}</label>`).join('')}
    </div>
    <div class="rp-mgr-add">
      <div class="rp-mgr-row">
        <input type="text" id="rp-mgr-q" autocomplete="off" placeholder="${escapeHtml(i18n('report.mgr.placeholder'))}" aria-label="${escapeHtml(i18n('report.mgr.placeholder'))}">
        <button type="button" class="rp-btn" id="rp-mgr-check">${escapeHtml(i18n('report.mgr.check'))}</button>
      </div>
      <div class="rp-mgr-sug" id="rp-mgr-sug" role="listbox" hidden></div>
    </div>
    <div class="rp-mgr-confirm" id="rp-mgr-confirm" hidden></div>
    <div class="rp-status" id="rp-mgr-status"></div>
  </section>`;
}
/** 管理者の欄。一覧を外から差し替える関数を返す (ほかの運営が変えたとき) */
function wireMgr(root, initial) {
  let list = initial.slice();
  const q = root.querySelector('#rp-mgr-q'); const sug = root.querySelector('#rp-mgr-sug'); const st = root.querySelector('#rp-mgr-status');
  const ul = root.querySelector('#rp-mgr-list'); const cf = root.querySelector('#rp-mgr-confirm');
  const roleNow = () => { const r = root.querySelector('input[name="rp-mgr-role"]:checked'); return r && r.value === 'full' ? 'full' : 'report'; };
  const roleText = (k) => i18n(k === 'full' ? 'report.mgr.role_full' : 'report.mgr.role_report');
  const draw = () => {
    ul.innerHTML = list.length ? list.map((m) => `<li><span class="rp-mgr-nm">${escapeHtml(m.name || '?')}</span>${m.disc ? `<span class="rp-muted">${escapeHtml(m.disc)}</span>` : ''}
      <span class="rp-tag rp-mgr-role-${m.role === 'full' ? 'full' : 'report'}">${escapeHtml(roleText(m.role))}</span>
      <button type="button" class="rp-link" data-mgr-rm="${escapeHtml(m.id)}">${escapeHtml(i18n('report.mgr.remove'))}</button></li>`).join('')
      : `<li class="rp-muted">${escapeHtml(i18n('report.mgr.none'))}</li>`;
    for (const b of ul.querySelectorAll('[data-mgr-rm]')) {
      b.addEventListener('click', async () => {
        const id = b.getAttribute('data-mgr-rm');
        const m = list.find((x) => x.id === id);
        if (!confirm(i18n('report.mgr.remove_confirm', { name: m ? m.name : '' }))) return;
        const x = await api({ action: 'report_manager_remove', token: tok(), code: CODE, id });
        if (x && x.ok) { list = x.managers || []; draw(); setStatus(st, '', ''); } else setStatus(st, errText(x), 'err');
      });
    }
  };
  draw();
  // 足す前に start.gg で確かめて、名前を見てから承認する
  const check = async (body) => {
    sug.hidden = true;
    cf.hidden = true;
    setStatus(st, i18n('report.sending'), 'busy');
    const x = await api({ action: 'report_manager_lookup', token: tok(), code: CODE, ...body });
    if (!x || !x.ok) { setStatus(st, errText(x), 'err'); return; }
    const u = x.user;
    if (x.current === 'startgg_admin') { setStatus(st, i18n('report.mgr.is_admin', { name: u.name }), 'warn'); return; }
    setStatus(st, '', '');
    const role = roleNow();
    cf.innerHTML = `<p>${escapeHtml(x.current ? i18n('report.mgr.confirm_change', { name: u.name || '?', disc: u.disc, role: roleText(role) }) : i18n('report.mgr.confirm', { name: u.name || '?', disc: u.disc, role: roleText(role) }))}</p>
      <button type="button" class="rp-btn rp-primary" data-mgr-ok>${escapeHtml(i18n('report.mgr.ok'))}</button>
      <button type="button" class="rp-btn" data-mgr-cancel>${escapeHtml(i18n('report.mgr.cancel'))}</button>`;
    cf.hidden = false;
    cf.querySelector('[data-mgr-cancel]').addEventListener('click', () => { cf.hidden = true; });
    cf.querySelector('[data-mgr-ok]').addEventListener('click', async () => {
      cf.hidden = true;
      setStatus(st, i18n('report.sending'), 'busy');
      const y = await api({ action: 'report_manager_add', token: tok(), code: CODE, uid: u.id, role });
      if (!y || !y.ok) { setStatus(st, errText(y), 'err'); return; }
      list = y.managers || [];
      draw();
      q.value = '';
      setStatus(st, i18n('report.mgr.added', { name: y.added ? y.added.name : '' }), 'ok');
    });
  };
  let seq = 0;
  let hits = [];
  const show = async () => {
    const my = ++seq;
    const v = String(q.value || '').trim();
    if (!v) { sug.hidden = true; hits = []; return; }
    const lv = v.toLowerCase();
    const cands = await mgrCands();
    if (my !== seq) return;
    const taken = new Set(list.map((m) => m.id));
    hits = [];
    for (const p of cands) {
      if (taken.has(p.uid)) continue;
      if (p.tag.toLowerCase().includes(lv) || (p.disc && p.disc.toLowerCase().includes(lv))) { hits.push(p); if (hits.length >= 10) break; }
    }
    const dm = DISC_RE.exec(v);
    const disc = dm ? dm[1].toLowerCase() : null;
    let h = hits.map((p) => `<button type="button" class="rp-mgr-it" data-uid="${escapeHtml(p.uid)}"><span>${escapeHtml(p.tag)}</span><span class="rp-muted">${p.rank ? '#' + rankText(p.rank) + ' · ' : ''}${escapeHtml(p.disc)}</span></button>`).join('');
    if (disc && !hits.some((p) => p.disc === disc)) h += `<button type="button" class="rp-mgr-it" data-disc="${escapeHtml(disc)}"><span>${escapeHtml(i18n('report.mgr.add_disc', { d: disc }))}</span></button>`;
    if (!h) h = `<div class="rp-mgr-it rp-muted">${escapeHtml(i18n('report.mgr.no_hit'))}</div>`;
    sug.innerHTML = h;
    sug.hidden = false;
  };
  /** 「確認」・Enter: discriminator (URL でもよい) ならそれで、でなければ候補の先頭 */
  const checkTyped = async () => {
    const v = String(q.value || '').trim();
    const dm = DISC_RE.exec(v);
    if (dm) { const p = (await mgrCands()).find((x) => x.disc === dm[1].toLowerCase()); await check(p ? { uid: p.uid } : { discriminator: dm[1].toLowerCase() }); return; }
    if (v) await show();
    if (hits.length) { await check({ uid: hits[0].uid }); return; }
    setStatus(st, i18n('report.mgr.need_input'), 'warn');
  };
  q.addEventListener('input', () => { cf.hidden = true; show(); });
  q.addEventListener('focus', () => { if (q.value) show(); });
  q.addEventListener('blur', () => { setTimeout(() => { sug.hidden = true; }, 200); });
  q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); checkTyped(); } });
  root.querySelector('#rp-mgr-check').addEventListener('click', () => { checkTyped(); });
  // mousedown: blur で候補が消える前に拾う
  sug.addEventListener('mousedown', (e) => {
    const it = e.target instanceof Element ? e.target.closest('[data-uid], [data-disc]') : null;
    if (!it) return;
    e.preventDefault();
    if (it.hasAttribute('data-uid')) check({ uid: it.getAttribute('data-uid') });
    else check({ discriminator: it.getAttribute('data-disc') });
  });
  return (managers) => {
    if (JSON.stringify(managers || []) === JSON.stringify(list)) return;
    list = (managers || []).slice();
    draw();
  };
}

/** 試合の一覧だけ読み直す (設定の入力は消さない)。直している最中は待つ */
/** 運営の画面: 読み直した受付の設定・管理者を入力に入れる (renderAdmin が置く。報告管理者の画面には無い) */
let ADMIN_SYNC = null;
/** 設定の入力に値を入れる (受付の開始・トップ N・下位クラス・取り込み方・通知) */
function fillSettings(root, s) {
  applySettingsInputs(root, s);
  const op = root.querySelector('[data-set-open]'); if (op) op.value = toLocalInput(s && s.opens_ms);
  const ap = root.querySelector(`[data-set-apply][value="${(s && s.apply) || 'auto'}"]`); if (ap) ap.checked = true;
  const nt = root.querySelector('[data-set-notify]'); if (nt) nt.value = (s && s.notify) || 'off';
  const nsw = root.querySelector('[data-set-noshow]'); if (nsw) nsw.checked = !(s && s.notify_noshow === false);
}
async function refreshAdminSets(force) {
  clearTimeout(adminTimer);
  const box = $('rp-adm-sets');
  const busy = !!box && (box.contains(document.activeElement) || !!ADMIN_FORM_OPEN);
  if (box && (force === true || (document.visibilityState !== 'hidden' && !busy))) {
    const r = await api({ action: 'report_admin', token: tok(), code: CODE });
    if (r && r.ok) { unsyncedUpdate(r); manualUpdate(r); opsUpdate(r); renderAdminSets(r.sets || []); if (ADMIN_SYNC) ADMIN_SYNC(r); }
  }
  adminTimer = setTimeout(refreshAdminSets, ADMIN_POLL_MS);
}

/** 運営の直しの欄の試合 (formHtml / wireForm にそのまま渡す)。何先は分からないので、0〜3 と それ以外 */
function adminModel(s) {
  const slots = (s.slots || []).map((x) => (x ? { id: String(x.id), name: String(x.name || ''), uid: x.users && x.users[0] ? String(x.users[0]) : null, seed: x.seed || null } : null));
  return { id: s.set_id, kind: INFO ? INFO.kind : 'startgg', admin: true, mySide: 0, slots, phaseKey: null, roundNum: null };
}
/** 食い違い (と、次の試合に結果が出ていない運営の確認待ち) の試合で、採用できる側 (報告がある側) */
function adoptable(s) {
  const open = s.state === 'conflict' || s.state === 'pending' || (s.state === 'review' && !/^locked_/.test(s.note || ''));
  return open ? [0, 1].filter((k) => s.reports && s.reports[String(k)] && s.reports[String(k)].result && s.slots && s.slots[k]) : [];
}
let ADMIN_FORM_OPEN = null;   // 直しの欄を開いている試合
let LAST_ADMIN_SETS = [];
function renderAdminSets(sets, force) {
  const box = $('rp-adm-sets');
  LAST_ADMIN_SETS = sets;
  const sig = sets.map((s) => s.set_id + ':' + s.state + ':' + s.updated_ms).join('|');
  if (!force && sig === ADMIN_SIG && box.childElementCount) return;
  if (!force && ADMIN_FORM_OPEN && box.childElementCount) return;   // 直している途中は描き直さない
  ADMIN_SIG = sig;
  const order = { review: 0, conflict: 1, queued: 2, pending: 3, reported: 4, reset: 5, agreed: 6, fixed: 7 };
  sets.sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || b.updated_ms - a.updated_ms);
  let h = `<h2>${escapeHtml(i18n('report.admin.sets', { n: sets.length }))}${DEMO ? ` <span class="rp-tag rp-sample">${escapeHtml(i18n('report.demo.sample'))}</span>` : ''}</h2>`;
  if (DEMO) h += `<p class="rp-muted">${escapeHtml(i18n('report.demo.sample_sets'))}</p>`;
  if (!sets.length) h += `<p class="rp-muted">${escapeHtml(i18n('report.admin.empty'))}</p>`;
  for (const s of sets) {
    const names = (s.slots || []).map((x) => (x ? x.name : '?'));
    // 「◯◯ の 2-1 勝ち」(勝った側から見たスコア)
    const resText = (r) => (r && r.g ? i18n('report.admin.sum', { name: names[r.w] || '?', a: scoreText(r, r.w).split('-')[0], b: scoreText(r, r.w).split('-')[1] }) : '');
    const repOf = (k) => { const x = s.reports && s.reports[k]; return x && x.result ? x.result : null; };
    const same = (a, b) => !!a && !!b && a.w === b.w && scoreText(a, 0) === scoreText(b, 0);
    const diff = s.state === 'conflict' || (repOf('0') && repOf('1') && !same(repOf('0'), repOf('1')));
    const resRow = (label, r, cls) => `<div class="rp-adm-k">${escapeHtml(label)}</div><div class="rp-adm-v${cls ? ' ' + cls : ''}">${r ? escapeHtml(resText(r)) : '<span class="rp-muted">' + escapeHtml(i18n('report.admin.no_report')) + '</span>'}</div>`;
    h += `<div class="rp-adm-row rp-state-${escapeHtml(s.state)}" data-set="${escapeHtml(s.set_id)}">
      <div class="rp-adm-head"><b>${escapeHtml(names.join(' vs '))}</b> <span class="rp-tag rp-state-${escapeHtml(s.state)}">${escapeHtml(STATE_LABEL(s.state))}</span>
        <span class="rp-muted">#${escapeHtml(s.set_id)} · ${escapeHtml(new Date(s.updated_ms).toLocaleTimeString())}</span></div>
      <div class="rp-adm-res">
        ${resRow(i18n('report.admin.applied'), s.applied, '')}
        ${[0, 1].map((k) => resRow(i18n('report.admin.report_by', { name: names[k] }), repOf(String(k)), diff && repOf(String(k)) ? 'rp-adm-diff' : '')).join('')}
      </div>
      ${s.note ? `<div class="rp-adm-note">${escapeHtml(noteText(s.note))}</div>` : ''}
      <div class="rp-adm-fix">
        ${adoptable(s).map((k) => `<button type="button" class="rp-btn rp-primary" data-adopt="${k}">${escapeHtml(s.state === 'pending' ? i18n('report.admin.approve', { name: names[k] }) : i18n('report.admin.adopt', { name: names[k] }))}</button>`).join('')}
        ${s.state === 'pending' || s.state === 'queued' ? `<button type="button" class="rp-btn" data-hold>${escapeHtml(i18n('report.admin.hold'))}</button>` : ''}
        <button type="button" class="rp-btn" data-fix-open>${escapeHtml(ADMIN_FORM_OPEN === s.set_id ? i18n('report.admin.fix_close') : adoptable(s).length ? i18n('report.admin.fix_manual') : i18n('report.admin.fix_open'))}</button>
        <button type="button" class="rp-btn" data-reset>${escapeHtml(i18n('report.admin.reset'))}</button>
        <span class="rp-status" data-fix-status></span>
      </div>
      ${ADMIN_FORM_OPEN === s.set_id ? formHtml(adminModel(s)) : ''}
    </div>`;
  }
  box.innerHTML = h;
  for (const row of box.querySelectorAll('.rp-adm-row')) {
    const setId = row.getAttribute('data-set');
    const st = row.querySelector('[data-fix-status]');
    row.querySelector('[data-fix-open]').addEventListener('click', () => {
      ADMIN_FORM_OPEN = ADMIN_FORM_OPEN === setId ? null : setId;
      renderAdminSets(LAST_ADMIN_SETS, true);
    });
    const form = row.querySelector('form.rp-form');
    if (form) {
      const s = sets.find((x) => x.set_id === setId);
      wireForm(form, Object.assign(adminModel(s), {
        // 選手の欄と同じ入力から直す (送る前に確かめる)
        onSubmit: async (result) => {
          const fst = form.querySelector('[data-form-status]');
          const wn = s.slots && s.slots[result.w] ? s.slots[result.w].name : '';
          if (!confirm(i18n('report.admin.fix_confirm2', { name: wn, s: scoreText(result, result.w) }))) return;
          setStatus(fst, i18n('report.sending'), 'busy');
          const x = await api({ action: 'report_admin_fix', token: tok(), code: CODE, set_id: setId, result, ents: entsOf(s.slots) });
          setStatus(fst, x && x.ok ? i18n('report.admin.done') : errText(x), x && x.ok ? 'ok' : 'err');
          if (x && x.ok) { ADMIN_FORM_OPEN = null; if (!DEMO) setTimeout(() => refreshAdminSets(true), 800); else setTimeout(() => renderAdminSets(LAST_ADMIN_SETS, true), 800); }
        },
      }));
    }
    for (const b of row.querySelectorAll('[data-adopt]')) {
      b.addEventListener('click', async () => {
        const k = Number(b.getAttribute('data-adopt'));
        const s = sets.find((x) => x.set_id === setId);
        const res = s.reports[String(k)].result;
        const wn = s.slots && s.slots[res.w] ? s.slots[res.w].name : '';
        if (!confirm(i18n('report.admin.adopt_confirm', { name: s.slots[k].name, w: wn, s: scoreText(res, res.w) }))) return;
        setStatus(st, i18n('report.sending'), 'busy');
        const x = await api({ action: 'report_admin_fix', token: tok(), code: CODE, set_id: setId, adopt: k });
        setStatus(st, x && x.ok ? i18n('report.admin.done') : errText(x), x && x.ok ? 'ok' : 'err');
        if (!(x && x.ok)) return;
        if (DEMO) { Object.assign(s, { state: 'fixed', note: '', applied: res, updated_ms: Date.now() }); setTimeout(() => renderAdminSets(LAST_ADMIN_SETS, true), 600); } else setTimeout(() => refreshAdminSets(true), 800);
      });
    }
    const hold = row.querySelector('[data-hold]');
    if (hold) hold.addEventListener('click', async () => {
      if (!confirm(i18n('report.admin.hold_confirm'))) return;
      setStatus(st, i18n('report.sending'), 'busy');
      const x = await api({ action: 'report_admin_fix', token: tok(), code: CODE, set_id: setId, hold: true });
      setStatus(st, x && x.ok ? i18n('report.admin.done') : errText(x), x && x.ok ? 'ok' : 'err');
      if (!(x && x.ok)) return;
      const s = sets.find((y) => y.set_id === setId);
      if (DEMO) { Object.assign(s, { state: 'review', note: 'hold', updated_ms: Date.now() }); setTimeout(() => renderAdminSets(LAST_ADMIN_SETS, true), 600); } else setTimeout(() => refreshAdminSets(true), 800);
    });
    row.querySelector('[data-reset]').addEventListener('click', async () => {
      if (!confirm(i18n('report.admin.reset_confirm'))) return;
      setStatus(st, i18n('report.sending'), 'busy');
      const x = await api({ action: 'report_admin_fix', token: tok(), code: CODE, set_id: setId, reset: true });
      setStatus(st, x && x.ok ? i18n('report.admin.done') : errText(x), x && x.ok ? 'ok' : 'err');
      if (x && x.ok && !DEMO) setTimeout(() => refreshAdminSets(true), 800);
    });
  }
}

// ── 画面: 受付を始める (運営) ─────────────────────────────────────────

/**
 * 受付を始める画面。運営のログインが先 (2026-10-30、シード作成・下位クラス作成と同じ):
 *   1. start.gg で運営としてログイン (scope tournament.reporter、トークンは Worker が暗号化して受付を始めるまで預かる)
 *   2. 管理している大会 (開催中 → これから → 終わって 2 日まで) のイベントを選ぶ。一覧に無ければ URL でも指定できる
 *   3. 設定を選んで受付を始める → 運営の画面へ
 */
async function renderSetup() {
  const root = $('rp-setup');
  root.hidden = false;
  $('rp-title').textContent = i18n('report.setup.title');
  const loginView = (msg) => {
    root.innerHTML = `<section class="rp-card-sec">
      <p>${escapeHtml(i18n('report.setup.lead'))}</p>
      ${msg ? `<p class="rp-warn">${escapeHtml(msg)}</p>` : ''}
      <button type="button" class="rp-btn rp-primary" id="rp-to-login">${escapeHtml(i18n('report.setup.login_btn'))}</button>
      <p class="rp-muted">${escapeHtml(i18n('report.setup.login_help'))}</p>
      <div class="rp-status" id="rp-setup-status"></div>
    </section>`;
    $('rp-to-login').addEventListener('click', async () => {
      const st = $('rp-setup-status');
      if (DEMO) { setStatus(st, i18n('report.demo.nogo'), 'warn'); return; }
      setStatus(st, i18n('report.setup.going'), 'busy');
      if (!(await SpspReportAuth.start(location.pathname))) setStatus(st, i18n('report.err.generic'), 'err');
    });
    guideFor('login');
  };
  // シード作成・下位クラス作成の start.gg ログイン (js/startgg_manager.js) が残っていれば、運営のログインの代わりに使う (2026-11-17。
  // manager_login が返した封を Worker に渡す → Worker がトークンを預かってセッションを返す)。使えなければ今までどおりログインの画面
  const viaManager = async () => {
    const grant = DEMO ? '' : SpspStartggManager.reportGrant();
    if (!grant) return false;
    const x = await api({ action: 'report_login_manager', grant });
    if (!x || !x.ok || !x.token || !x.user) return false;
    SpspLogin.adopt({ token: x.token, user: x.user, exp: x.exp });
    return true;
  };
  if (DEMO === 'setup_login') { loginView(''); return; }
  root.innerHTML = `<section class="rp-card-sec"><p class="rp-muted">${escapeHtml(i18n('report.setup.loading'))}</p></section>`;
  if (!DEMO && !sess() && !(await viaManager())) { loginView(''); return; }
  let r = await api({ action: 'report_tournaments', token: tok() });
  if (r && !r.ok && r.error && (r.error.code === 'no_grant' || r.error.code === 'auth_failed') && (await viaManager())) r = await api({ action: 'report_tournaments', token: tok() });
  if (!r || !r.ok) {
    const code = r && r.error && r.error.code;
    if (code === 'no_grant' || code === 'auth_failed') { loginView(''); return; }   // まだ運営としてログインしていない・切れた
    loginView(errText(r));
    return;
  }
  const tours = r.tournaments || [];
  const fmt = (sec) => (sec ? new Date(sec * 1000).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' }) : '');
  // スマブラ SP のイベントを先に。受付中のイベントは運営の画面へのリンク
  const evRow = (t, e) => {
    const meta = [e.entrants ? i18n('report.setup.entrants', { n: e.entrants }) : '', e.game && e.game !== ULT ? i18n('report.setup.other_game') : ''].filter(Boolean).join(' · ');
    return `<label class="rp-ev${e.code ? ' rp-ev-on' : ''}">
      <input type="radio" name="rp-ev" value="${escapeHtml(e.slug || String(e.id))}"${e.code ? ' disabled' : ''}>
      <span class="rp-ev-n">${escapeHtml(e.name)}</span>${meta ? ` <span class="rp-muted">${escapeHtml(meta)}</span>` : ''}
      ${e.code ? ` <a class="rp-link" href="${escapeHtml(pageUrl(e.code, true))}">${escapeHtml(i18n('report.setup.open_admin'))}</a>` : ''}
    </label>`;
  };
  const tourHtml = (t) => {
    const evs = (t.events || []).slice().sort((a, b) => (a.game === ULT ? 0 : 1) - (b.game === ULT ? 0 : 1));
    return `<div class="rp-tour">
      <div class="rp-tour-h">${t.live ? `<span class="rp-tag rp-live">${escapeHtml(i18n('report.setup.live'))}</span> ` : ''}<b>${escapeHtml(t.name)}</b> <span class="rp-muted">${escapeHtml(fmt(t.startAt))}</span></div>
      ${evs.length ? evs.map((e) => evRow(t, e)).join('') : `<p class="rp-muted">${escapeHtml(i18n('report.setup.no_events'))}</p>`}
    </div>`;
  };
  const who = DEMO ? i18n('report.demo.to_name') : sess() && sess().user ? sess().user.gamerTag || '' : '';
  root.innerHTML = `<section class="rp-card-sec">
    <p class="rp-muted">${escapeHtml(i18n('report.setup.logged_in', { name: who }))} <button type="button" class="rp-link" id="rp-relogin-mgr">${escapeHtml(i18n('report.setup.relogin'))}</button></p>
    <h2>${escapeHtml(i18n('report.setup.pick'))}</h2>
    ${tours.length ? `<div class="rp-tours">${tours.map(tourHtml).join('')}</div>` : `<p class="rp-muted">${escapeHtml(i18n('report.setup.no_tours'))}</p>`}
    <details class="rp-ev-url"${tours.length ? '' : ' open'}><summary>${escapeHtml(i18n('report.setup.by_url'))}</summary>
      <label class="rp-label">${escapeHtml(i18n('report.setup.event'))}<input type="url" id="rp-event" placeholder="https://www.start.gg/tournament/…/event/…"></label>
    </details>
    <h3>${escapeHtml(i18n('report.admin.settings'))}</h3>
    ${presetBarHtml(false)}
    ${settingsFormHtml({ top_cut: null, classes_only: false }, 'startgg')}
    <h3>${escapeHtml(i18n('report.ft.title'))}</h3>
    <div id="rp-ft-set" class="rp-ft-set"><p class="rp-muted">${escapeHtml(i18n('report.setup.ft_pick'))}</p></div>
    <button type="button" class="rp-btn rp-primary" id="rp-start">${escapeHtml(i18n('report.setup.start'))}</button>
    <div class="rp-status" id="rp-setup-status"></div>
  </section>`;
  let chosen = null;   // 呼び出した設定 (何先はイベントのフェーズが分かってから当てはめる)
  // 何先: イベントを選ぶとフェーズを読む。受付の開始の既定値 = start.gg のイベント (無ければ大会) の開始
  const ftBox = $('rp-ft-set');
  const startOf = new Map();
  for (const t of tours) for (const e of t.events || []) startOf.set(e.slug || String(e.id), e.startAt || t.startAt || null);
  const entrantsOf = new Map();
  for (const t of tours) for (const e of t.events || []) if (e.entrants) entrantsOf.set(e.slug || String(e.id), e.entrants);
  // 開始時刻を過ぎているときは、受付を始めるとすぐブラケットを開始することを先に知らせる (2026-12-06)
  const openNote = () => {
    const op = root.querySelector('[data-set-open]'); const nt = root.querySelector('[data-set-open-note]');
    if (!op || !nt) return;
    const ms = fromLocalInput(op.value);
    nt.hidden = !(ms && ms <= Date.now());
    nt.textContent = nt.hidden ? '' : i18n('report.set.opens_past');
  };
  const setOpen = (sec) => { const op = root.querySelector('[data-set-open]'); if (op) op.value = sec ? toLocalInput(sec * 1000) : ''; openNote(); };
  { const op = root.querySelector('[data-set-open]'); if (op) { op.addEventListener('input', openNote); op.addEventListener('change', openNote); } }
  const drawFt = (ft) => {
    ftBox.innerHTML = PHASES.length ? PHASES.map((ph) => ftPhaseHtml(ph, ft && ft[ph.key])).join('') : `<p class="rp-muted">${escapeHtml(i18n('report.ft.no_phases'))}</p>`;
    wireFt(ftBox);
  };
  const presetFt = () => (chosen ? presetToFt(chosen.settings) : { ft: null, missed: [] });
  let seq = 0;
  const pickEvent = async (ev) => {
    const my = ++seq;
    PHASES = null;
    if (startOf.has(ev)) setOpen(startOf.get(ev));
    ftBox.innerHTML = `<p class="rp-muted">${escapeHtml(i18n('report.loading'))}</p>`;
    const p = await api({ action: 'report_phases', token: tok(), event: ev });
    if (my !== seq) return;
    if (!p || !p.ok) { PHASES = null; ftBox.innerHTML = `<p class="rp-err">${escapeHtml(errText(p))}</p>`; return; }
    PHASES = p.phases || [];
    if (!startOf.has(ev)) { startOf.set(ev, p.startAt || null); setOpen(p.startAt); }
    setEntrants(root, entrantsOf.get(ev) || p.entrants || null);
    drawFt(presetFt().ft);
  };
  for (const x of root.querySelectorAll('input[name="rp-ev"]')) {
    x.addEventListener('change', () => { if (x.checked) { $('rp-event').value = ''; pickEvent(x.value); } });
  }
  $('rp-event').addEventListener('input', () => { if ($('rp-event').value.trim()) for (const x of root.querySelectorAll('input[name="rp-ev"]')) x.checked = false; });
  $('rp-event').addEventListener('change', () => {
    const url = String($('rp-event').value || '').trim();
    if (/start\.gg\/tournament\/[^/]+\/event\/[^/?#]+/.test(url) || /^\d+$/.test(url)) pickEvent(url);
  });
  // 開催中のスマブラのイベントが 1 つだけなら選んでおく
  const live = tours.filter((t) => t.live).flatMap((t) => (t.events || []).filter((e) => e.game === ULT && !e.code));
  if (live.length === 1) { const v = live[0].slug || String(live[0].id); const x = Array.from(root.querySelectorAll('input[name="rp-ev"]')).find((i) => i.value === v); if (x) { x.checked = true; pickEvent(v); } }
  $('rp-relogin-mgr').addEventListener('click', () => { if (!DEMO) SpspReportAuth.start(location.pathname); });
  wirePresets((p, name) => {
    applySettingsInputs(root, p);
    chosen = { name, settings: p };
    if (PHASES && PHASES.length) {
      const { ft, missed } = presetFt();
      drawFt(ft);
      setStatus($('rp-preset-status'), i18n('report.preset.loaded_setup2', { name }) + (missed.length ? ' ' + i18n('report.preset.missed', { names: missed.join(', ') }) : ''), 'ok');
    } else setStatus($('rp-preset-status'), i18n('report.preset.loaded_setup', { name }), 'ok');
  }, () => null);
  $('rp-start').addEventListener('click', async () => {
    const st = $('rp-setup-status');
    const picked = root.querySelector('input[name="rp-ev"]:checked');
    const url = String($('rp-event').value || '').trim();
    const ev = url || (picked ? picked.value : '');
    if (!ev) { setStatus(st, i18n('report.setup.need_pick'), 'err'); return; }
    if (url && !/start\.gg\/tournament\/[^/]+\/event\/[^/?#]+/.test(url) && !/^\d+$/.test(url)) { setStatus(st, i18n('report.setup.bad_event'), 'err'); return; }
    if (DEMO) { setStatus(st, i18n('report.demo.nogo'), 'warn'); return; }
    setStatus(st, i18n('report.setup.starting'), 'busy');
    const ftNow = PHASES && PHASES.length ? readFt(ftBox) : null;
    const x = await api({ action: 'report_enable', token: tok(), event: ev, settings: { ...readSettings(root), ...(ftNow ? { ft: ftNow } : {}) } });
    if (!x || !x.ok) {
      if (x && x.error && x.error.code === 'no_grant') { loginView(i18n('report.setup.login_expired')); return; }
      setStatus(st, errText(x), 'err');
      return;
    }
    try { if (chosen && !(PHASES && PHASES.length)) sessionStorage.setItem(PRESET_PENDING, JSON.stringify(chosen)); else sessionStorage.removeItem(PRESET_PENDING); } catch (e) { /* 何先は後で入れ直す */ }
    location.href = pageUrl(x.report.code, true);
  });
  guideFor('setup');
}

// ── 見本の画面 ─────────────────────────────────────────────────────

let DEMO_ME = '';
const DEMO_SCENES = ['match', 'win', 'newcomer', 'conflict', 'waiting', 'done', 'rr', 'noshow', 'outage', 'gate', 'challonge', 'login', 'not_entrant', 'admin', 'admin_outage', 'bracket', 'setup_login', 'setup'];

/** 見本の選手: 公開の選手一覧から (ログイン中なら自分を「自分」に)。
 * 試合の 2 人は URL で選べる (p1 = 自分、p2 = 相手): uid / r<順位> (総合評価の順) / 名前 / random / new (SPSP にデータが無い人) */
let DEMO_INDEX = [];
async function demoPlayers() {
  let rows = [];
  try {
    const j = await (await fetch((SPSP.data || '') + 'data/views/players_index.json')).json();
    const cols = j.cols || j.columns || [];
    const ci = (k) => cols.indexOf(k);
    DEMO_INDEX = (j.rows || []).map((r) => ({ uid: String(r[ci('uid')]), name: String(r[ci('name')] || ''), char: Number(r[ci('char')]) || null, rank: Number(r[ci('ens')]) || null }));
    rows = DEMO_INDEX.slice(40, 60).map((r) => Object.assign({}, r));
  } catch (e) { rows = []; }
  while (rows.length < 12) rows.push({ uid: '', name: 'Player ' + (rows.length + 1), char: null });
  const s = sess();
  if (s && s.user) rows[0] = { uid: String(s.user.id), name: s.user.gamerTag || rows[0].name, char: null };
  // 指定が無ければランダム (ログイン中の自分はそのまま「自分」)
  const picked = ['p1', 'p2'].map((k, i) => demoPick(Q.get(k) || (i === 0 && s && s.user ? '' : 'random')));
  picked.forEach((p, i) => { if (p) rows[i] = p; });
  const again = /** @type {HTMLAnchorElement | null} */ (document.querySelector('[data-demo-again]'));
  if (again && rows[0].uid && rows[1].uid) {   // 同じ 2 人でもう一度
    const u = new URL(location.href);
    u.searchParams.set('p1', rows[0].uid); u.searchParams.set('p2', rows[1].uid);
    again.href = u.search; again.hidden = false;
  }
  // random は選んだ 2 人を URL に書き戻す (読み込み直すと同じ 2 人でもう一度見られる)
  if (picked.some(Boolean) && ['p1', 'p2'].some((k) => Q.get(k) === 'random')) {
    const u = new URL(location.href);
    ['p1', 'p2'].forEach((k, i) => { if (Q.get(k) === 'random') u.searchParams.set(k, rows[i].uid); });
    try { history.replaceState(null, '', u.toString()); } catch (e) { /* 書き戻さないだけ */ }
  }
  W.__rpMain = {};
  for (const r of rows) if (r.uid) W.__rpMain[r.uid] = r.char;
  return rows;
}

/** 演出の案の名前 (見本の切り替えリンク) @param {string} k */
function animLabelOf(k) {
  return /** @type {Record<string, string>} */ ({
    '': i18n('report.demo.anim_random'), dark: i18n('report.demo.anim_now'), light: i18n('report.demo.anim_light'), band: i18n('report.demo.anim_band'),
    cards: i18n('report.demo.anim_cards'), combo: i18n('report.demo.anim_combo'), cross: i18n('report.demo.anim_cross'), wipe: i18n('report.demo.anim_wipe'),
    speed: i18n('report.demo.anim_speed'), flip: i18n('report.demo.anim_flip'), ring: i18n('report.demo.anim_ring'), bars: i18n('report.demo.anim_bars'),
    stamp: i18n('report.demo.anim_stamp'), stripes: i18n('report.demo.anim_stripes'),
  })[k] || k;
}

function demoBanner() {
  const an = ANIM ? '&anim=' + ANIM : '';
  const links = DEMO_SCENES.map((k) => '<a href="?demo=' + k + an + '"' + (k === DEMO ? ' class="on"' : '') + '>' + escapeHtml(i18n('report.demo.' + k)) + '</a>').join('');
  const anims = ANIMS.map((k) => '<a href="?demo=' + (DEMO === 'newcomer' ? 'newcomer' : 'match') + (k ? '&anim=' + k : '') + '"' + (k === ANIM ? ' class="on"' : '') + '>' + escapeHtml(animLabelOf(k)) + '</a>').join('');
  const el = document.createElement('div');
  el.className = 'rp-demo';
  if (DEMO_SIMPLE) {   // 簡素な見本: 1 行だけ (場面の切り替えなどは出さない)
    const other = DEMO === 'admin' ? 'match' : 'admin';
    el.innerHTML = '<b>' + escapeHtml(i18n('report.demo.banner_simple')) + '</b> <a class="rp-demo-other" href="?demo=' + other + '&simple=1">' + escapeHtml(i18n('report.demo.simple_' + other)) + '</a>';
    const m = document.querySelector('.rp-main');
    if (m) m.insertBefore(el, m.firstChild);
    return;
  }
  // 選手を選んで試す (カードの読み込みの確かめ用。random は毎回ちがう 2 人 = たいていキャッシュに無い)
  const pq = (a, b) => '?demo=match' + an + '&p1=' + encodeURIComponent(a) + '&p2=' + encodeURIComponent(b);
  const pairs = [['r1', 'r2', 'report.demo.pick_top'], ['r300', 'r900', 'report.demo.pick_mid'], ['r6000', 'r15000', 'report.demo.pick_low'],
    ['random', 'random', 'report.demo.pick_random'], ['r1', 'new', 'report.demo.pick_new']];
  const pick = pairs.map(([a, b, k]) => '<a href="' + escapeHtml(pq(a, b)) + '">' + escapeHtml(i18n(k)) + '</a>').join('')
    + '<a data-demo-again hidden>' + escapeHtml(i18n('report.demo.pick_again')) + '</a>';
  el.innerHTML = '<b>' + escapeHtml(i18n('report.demo.banner')) + '</b><div class="rp-demo-links">' + links + '</div>'
    + '<div class="rp-demo-links">' + escapeHtml(i18n('report.demo.anim')) + ' ' + anims + '</div>'
    + '<div class="rp-demo-links">' + escapeHtml(i18n('report.demo.win_anim')) + ' '
    + ['random', ...WIN_ANIMS].map((wk) => '<a href="?demo=win' + (wk !== 'random' ? '&win=' + wk : '') + '"' + (DEMO === 'win' && (wk === WIN || (wk === 'random' && !WIN)) ? ' class="on"' : '') + '>' + escapeHtml(i18n('report.demo.win_' + wk)) + '</a>').join('') + '</div>'
    + '<div class="rp-demo-links">' + escapeHtml(i18n('report.demo.pick')) + ' ' + pick + '</div>'
    + '<form class="rp-demo-pick"><input name="p1" placeholder="' + escapeHtml(i18n('report.demo.pick_me')) + '" value="' + escapeHtml(Q.get('p1') || '') + '">'
    + '<span>VS</span><input name="p2" placeholder="' + escapeHtml(i18n('report.demo.pick_op')) + '" value="' + escapeHtml(Q.get('p2') || '') + '">'
    + '<button type="submit" class="rp-btn">' + escapeHtml(i18n('report.demo.pick_go')) + '</button></form>'
    + '<div class="rp-demo-hint">' + escapeHtml(i18n('report.demo.pick_hint')) + '</div>';
  el.querySelector('form.rp-demo-pick').addEventListener('submit', (e) => {
    e.preventDefault();
    const f = /** @type {HTMLFormElement} */ (e.currentTarget);
    const v = (n) => /** @type {HTMLInputElement} */ (f.elements.namedItem(n)).value.trim();
    location.search = pq(v('p1') || 'random', v('p2') || 'random');
  });
  const main = document.querySelector('.rp-main');
  main.insertBefore(el, main.firstChild);
}

/** URL の p1 / p2 の値 → 見本の選手 (見つからなければ null) @param {string | null} v */
function demoPick(v) {
  v = (v || '').trim();
  if (!v) return null;
  if (v === 'new') return { uid: '999999999', name: i18n('report.demo.newcomer_name'), char: null };
  const ix = DEMO_INDEX;
  if (!ix.length) return null;
  let r = null;
  if (v === 'random') r = ix[Math.floor(Math.random() * ix.length)];
  else if (/^r\d+$/.test(v)) r = ix.find((x) => x.rank === Number(v.slice(1))) || ix[Math.min(ix.length, Number(v.slice(1))) - 1];
  else if (/^\d+$/.test(v)) r = ix.find((x) => x.uid === v) || { uid: v, name: 'uid ' + v, char: null };
  else {
    const q = v.toLowerCase();
    const plain = (n) => n.toLowerCase().replace(/^.*\|\s*/, '');   // チーム名を外した名前
    r = ix.find((x) => plain(x.name) === q) || ix.find((x) => x.name.toLowerCase() === q) || ix.find((x) => x.name.toLowerCase().includes(q));
  }
  return r ? Object.assign({}, r) : null;
}

function demoSlot(p, seed, side) {
  return p ? { id: 'e' + side + '_' + p.uid, name: p.name, uid: p.uid || null, seed } : null;
}

function demoMatch(P, o) {
  return Object.assign({ id: '90001', kind: 'startgg', state: 'open', started: true, round: 'Winners Round 2', pool: 'B3', phase: 'Pools',
    station: 12, stream: null, slots: [demoSlot(P[0], 5, 0), demoSlot(P[1], 28, 1)], mySide: 0, winner: null, score: null, games: [],
    totalGames: 3, lPlacement: 33, isClass: false, prereq: [null, null], roundNum: 2, phaseKey: 'p1', groupId: '901' }, o || {});
}

function demoRow(id, state, mine, theirs, P) {
  const reports = {};
  if (mine) reports['0'] = { result: mine, ts: 1, mine: true };
  if (theirs) reports['1'] = { result: theirs, ts: 2, mine: false };
  return { code: 'demo', set_id: id, state, note: state === 'review' ? 'locked_conflict' : '', applied: mine || null,
    slots: [{ id: 'a', name: P[0].name, users: P[0].uid ? [P[0].uid] : [] }, { id: 'b', name: P[1].name, users: P[1].uid ? [P[1].uid] : [] }], reports, updated_ms: Date.now() - 60000 };
}

const R20 = { w: 0, g: [{ w: 0, c: [null, null], s: null }, { w: 0, c: [null, null], s: null }] };
const R21 = { w: 0, g: [{ w: 0, c: [null, null], s: null }, { w: 1, c: [null, null], s: null }, { w: 0, c: [null, null], s: null }] };
const L12 = { w: 1, g: [{ w: 1, c: [null, null], s: null }, { w: 0, c: [null, null], s: null }, { w: 1, c: [null, null], s: null }] };

let DEMO_P = [];
/** 見本の指定した試合 (admin_outage) */
let DEMO_MANUAL = [];
let DEMO_MANUAL_ROWS = {};
/** 見本の「見つからない」・DQ (運営の画面) */
let DEMO_NOSHOWS = null;
let DEMO_DQS = [];
/** 見本の「start.gg に未反映」 */
function demoUnsynced(P) {
  const ago = (m) => Date.now() - m * 60000;
  return [
    { kind: 'result', set_id: '101', names: [P[0].name, P[1].name], state: 'queued', note: 'outage', since_ms: ago(20) },
    { kind: 'result', set_id: '103', names: [P[4].name, P[5].name], state: 'conflict', note: 'outage', since_ms: ago(15) },
    { kind: 'manual', set_id: 'm1', names: [P[2].name, P[3].name], side: 'l', waiting: true, since_ms: ago(12) },
    { kind: 'dq', id: 1, name: P[6].name, scope: 'l', set_id: null, note: '', done: 0, since_ms: ago(9) },
    { kind: 'start', set_id: '104', names: [P[6].name, P[7].name], round: 'Pools B3', sgg: 0, note: '', since_ms: ago(5) },
  ];
}
function demoOps(P) {
  if (!DEMO_NOSHOWS) {
    DEMO_NOSHOWS = [
      { set_id: '201', user_id: '1', me: P[2].name, opp: P[3].name, opp_entrant: 'e3', round: 'Pools B3 Winners Round 2', side: 'w', first_ms: Date.now() - 6 * 60000, last_ms: Date.now() - 60000, count: 3, status: 'open', note: '' },
      { set_id: '202', user_id: '2', me: P[4].name, opp: P[5].name, opp_entrant: 'e5', round: 'Pools B3 Losers Round 1', side: 'l', first_ms: Date.now() - 30 * 60000, last_ms: Date.now() - 28 * 60000, count: 1, status: 'resolved', note: 'started' },
    ];
  }
  return { noshows: DEMO_NOSHOWS, dqs: DEMO_DQS };
}
/** 見本の何先: 予選 (p1) は 2 先・本戦 (p2) は勝者側 3 回戦・敗者側 4 回戦から 3 先・Challonge は全部 1 先 */
const DEMO_FT = { p1: { w: { a: 2, from: null, b: 2 }, l: { a: 2, from: null, b: 2 } }, p2: { w: { a: 2, from: 3, b: 3 }, l: { a: 2, from: 4, b: 3 } },
  c: { w: { a: 1, from: null, b: 1 }, l: { a: 1, from: null, b: 1 } } };
let DEMO_PRESETS = [
  { name: 'いつもの (予選 2 先・Top 8 から 3 先)', settings: { top_cut: null, classes_only: false, phases: [
    { name: 'Pools', i: 0, w: { a: 2, from: null, b: 2, fl: null }, l: { a: 2, from: null, b: 2, fl: null } },
    { name: 'Top 32', i: 1, w: { a: 2, from: 4, b: 3, fl: 'Winners Final' }, l: { a: 2, from: 4, b: 3, fl: 'Losers Quarter-Final' } }] } },
  { name: '全部 1 先', settings: { top_cut: null, classes_only: false, phases: [
    { name: 'Pools', i: 0, w: { a: 1, from: null, b: 1, fl: null }, l: { a: 1, from: null, b: 1, fl: null } },
    { name: 'Top 32', i: 1, w: { a: 1, from: null, b: 1, fl: null }, l: { a: 1, from: null, b: 1, fl: null } }] } },
];
const DEMO_PHASES = [
  { key: 'p1', name: 'Pools', rounds: [1, 2, 3, -1, -2, -3].map((n) => ({ n, label: null, bestOf: 3 })) },
  { key: 'p2', name: 'Top 32', rounds: [{ n: 1, label: 'Winners Round 1' }, { n: 2, label: 'Winners Quarter-Final' }, { n: 3, label: 'Winners Semi-Final' }, { n: 4, label: 'Winners Final', bestOf: 5 },
    { n: 5, label: 'Grand Final', bestOf: 5 }, { n: 6, label: 'Grand Final Reset', bestOf: 5 }, { n: -1, label: 'Losers Round 1' }, { n: -2, label: 'Losers Round 2' }, { n: -3, label: 'Losers Round 3' }, { n: -4, label: 'Losers Quarter-Final' },
    { n: -5, label: 'Losers Semi-Final' }, { n: -6, label: 'Losers Final' }] },
];
let DEMO_MGRS = [];
const DEMO_SEEN = {};   // 見本: 確認した start.gg のユーザー
/** 見本のトーナメント表 (site/report/demo_bracket.json = tools/report_demo/make_bracket_demo.mjs で作る。終わった大会を途中で切ったもの) */
let DEMO_BRACKET = null;
async function demoApi(body) {
  const P = DEMO_P;
  if (body.action === 'report_bracket_view') {
    if (!DEMO_BRACKET) DEMO_BRACKET = await (await fetch('./demo_bracket.json')).json();
    const base = { ok: true, synced_ms: Date.now() - 40000, outage: null, checked: true, me: DEMO_BRACKET.me };
    if (!body.group) return { ...base, groups: DEMO_BRACKET.groups };
    const v = DEMO_BRACKET.view[body.group];
    return v ? { ...base, ...v } : { ok: false, error: { code: 'bad_request', message: 'no group' } };
  }
  if (body.action === 'report_submit') {
    const state = DEMO === 'conflict' ? 'agreed' : 'reported';
    const row = demoRow(body.set_id, state, body.result, DEMO === 'conflict' ? body.result : null, P);
    VIEW.sets = (VIEW.sets || []).filter((x) => x.set_id !== body.set_id).concat([row]);
    return { ok: true, set_id: body.set_id, state, op: 'report' };
  }
  if (DEMO === 'admin_outage') {
    // 見本 (start.gg に繋がらない運営の画面): 未反映の報告・指定した試合・次の試合の候補
    const ent = (i, o) => Object.assign({ id: 'e' + i, name: P[i].name, uid: P[i].uid || null, seed: i + 1, wl: false, ll: false, hw: false, hl: false, playing: false, manual: false }, o || {});
    if (body.action === 'report_bracket') {
      const busy = new Set(DEMO_MANUAL.filter((m) => m.status === 'open').flatMap((m) => m.slots.map((x) => x.id)));
      const es = [ent(0), ent(1, { hw: true }), ent(2, { wl: true }), ent(3), ent(4, { wl: true, hl: true }), ent(5, { playing: true }), ent(6, { hw: true }), ent(7, { wl: true, ll: true })]
        .map((e) => Object.assign(e, { manual: busy.has(e.id) }));
      return { ok: true, groups: [{ id: '901', name: 'Pools B3', phase: 'p1', open: 3, rr: false, entrants: es, open_pairs: [], done_pairs: [] },
        { id: '902', name: 'Pools B4', phase: 'p1', open: 2, rr: true, entrants: [ent(8), ent(9), ent(10), ent(11)], open_pairs: ['e10|e8'], done_pairs: ['e8|e9'] }], synced_ms: Date.now() - 26 * 60000 };
    }
    if (body.action === 'report_manual_create') {
      const id = DEMO_MANUAL.length + 1;
      const sl = body.entrants.map((eid) => { const i = Number(String(eid).slice(1)); return { id: eid, name: P[i].name, users: P[i].uid ? [P[i].uid] : [], seed: i + 1 }; });
      const m = { set_id: 'm' + id, id, side: body.side, group: body.group, group_name: 'Pools B3', phase: 'p1', station: body.station || null, slots: sl, status: 'open', real_set_id: null, created_ms: Date.now(), updated_ms: Date.now() };
      DEMO_MANUAL.unshift(m);
      return { ok: true, manual: m };
    }
    if (body.action === 'report_manual_cancel') { const m = DEMO_MANUAL.find((x) => x.id === body.id); if (m) m.status = 'cancelled'; return { ok: true, id: body.id }; }
    if (body.action === 'report_admin_fix') {
      const m = DEMO_MANUAL.find((x) => x.set_id === body.set_id);
      if (m) DEMO_MANUAL_ROWS[m.set_id] = { set_id: m.set_id, state: 'queued', note: 'outage_admin', slots: m.slots, reports: {}, updated_ms: Date.now() };
      return { ok: true, set_id: body.set_id, state: 'queued', op: 'none', note: 'outage_admin', offline: true };
    }
    if (body.action === 'report_held_export') {
      return { ok: true, items: [
        { set_id: '101', startgg_set: '101', group: 'Pools B3', round: 'Winners Round 2', winner: P[0].name, loser: P[1].name, score: '2-0', players: [P[0].name, P[1].name], state: 'queued', note: 'outage', ts_ms: Date.now() - 20 * 60000 },
        { set_id: '103', startgg_set: '103', group: 'Pools B3', round: 'Losers Round 1', winner: null, loser: null, score: null, players: [P[4].name, P[5].name], state: 'conflict', note: 'outage', ts_ms: Date.now() - 15 * 60000 },
      ] };
    }
  }
  // 見本: 対戦開始・見つからない・DQ (運営の画面)
  if (body.action === 'report_player_sets') {
    const i = Number(String(body.entrant).replace(/^e/, '')) || 0;
    const op = P[(i + 1) % P.length];
    return { ok: true, entrant: body.entrant, name: P[i] ? P[i].name : '', sets: [{ set_id: '301', round: 2, label: 'Pools B3 Winners Round 2', opp: 'e' + ((i + 1) % P.length), opp_name: op.name, started: false, start_ms: null }] };
  }
  if (body.action === 'report_dq') {
    const i = Number(String(body.entrant).replace(/^e/, '')) || 0;
    const d = { id: DEMO_DQS.length + 1, entrant: body.entrant, name: P[i] ? P[i].name : String(body.entrant), scope: body.scope, status: body.scope === 'a' ? 'open' : 'done', done_sets: ['301'], note: '', created_ms: Date.now(), updated_ms: Date.now() };
    DEMO_DQS.unshift(d);
    for (const n of DEMO_NOSHOWS || []) if (n.opp_entrant === body.entrant && n.status === 'open') Object.assign(n, { status: 'resolved', note: 'dq' });
    return { ok: true, dq: d };
  }
  if (body.action === 'report_dq_cancel') { const d = DEMO_DQS.find((x) => x.id === body.id); if (d) d.status = 'cancelled'; return { ok: true, id: body.id }; }
  if (body.action === 'report_noshow_resolve') { for (const n of DEMO_NOSHOWS || []) if (n.set_id === body.set_id) Object.assign(n, { status: 'resolved', note: 'admin' }); return { ok: true }; }
  if (body.action === 'report_start' && (DEMO === 'admin' || DEMO === 'admin_outage')) {
    for (const n of DEMO_NOSHOWS || []) if (n.set_id === body.set_id) Object.assign(n, { status: 'resolved', note: 'started' });
    return { ok: true, start: { set_id: body.set_id, user_id: '4242', ts_ms: Date.now() }, first: true, startgg: true };
  }
  if (body.action === 'report_bracket' && DEMO === 'admin') {
    return { ok: true, groups: [{ id: '901', name: 'Pools B3', phase: 'p1', open: 3, rr: false, entrants: P.slice(0, 8).map((p, i) => ({ id: 'e' + i, name: p.name, uid: p.uid || null, seed: i + 1, wl: false, ll: false, hw: false, hl: false, playing: false, manual: false })), open_pairs: [], done_pairs: [] }], synced_ms: Date.now() };
  }
  if (body.action === 'report_admin') {
    const row = (id, st, a, b, i) => Object.assign(demoRow(id, st, a, b, P), { slots: [P[i], P[i + 1]].map((p, k) => ({ id: 'e' + k + '_' + i, name: p.name, users: p.uid ? [p.uid] : [] })) });
    if (DEMO === 'admin_outage') {
      return { ok: true, report: { code: 'demo', kind: 'startgg', expires_ms: Date.now() + 86400e3, settings: { top_cut: null, classes_only: false, ft: DEMO_FT } },
        sets: [Object.assign(row('101', 'queued', R20, R20, 0), { note: 'outage' }), Object.assign(row('102', 'queued', R21, null, 2), { note: 'outage' }),
          Object.assign(row('103', 'conflict', R21, L12, 4), { note: 'outage' }), row('104', 'agreed', R20, R20, 6), ...Object.values(DEMO_MANUAL_ROWS)],
        role: 'admin', managers: DEMO_MGRS, outage: { since_ms: Date.now() - 25 * 60000, last_ok_ms: Date.now() - 26 * 60000, note: 'timeout' },
        manual: DEMO_MANUAL, snapshot: { synced_ms: Date.now() - 26 * 60000, sets: 31, full: true }, ...demoOps(P), unsynced: demoUnsynced(P) };
    }
    // 簡素な見本 (ガイドから開く) は設定を既定のまま見せる
    return { ok: true, report: { code: 'demo', kind: 'startgg', expires_ms: Date.now() + 86400e3, settings: DEMO_SIMPLE ? { top_cut: null, classes_only: false } : { top_cut: null, classes_only: false, ft: DEMO_FT, apply: 'delay', notify: 'action' } },
      sets: [row('101', 'review', R20, L12, 0), row('102', 'conflict', R21, L12, 2), Object.assign(row('106', 'pending', R21, null, 6), { note: 'wait_delay' }), row('103', 'reported', R21, null, 4), row('104', 'agreed', R20, R20, 6), row('105', 'fixed', R21, null, 8)],
      role: Q.get('role') === 'manager' ? 'manager' : 'admin', managers: DEMO_MGRS, ...demoOps(P), unsynced: [] };
  }
  if (body.action === 'report_tournaments') {
    // 見本: 開催中 1 つ (イベント 2 つ、片方は受付中) とこれから 1 つ
    const now = Math.floor(Date.now() / 1000);
    return { ok: true, tournaments: [
      { id: 1, name: i18n('report.demo.tour1'), slug: 'tournament/demo', startAt: now - 3 * 3600, endAt: now + 5 * 3600, live: true, events: [
        { id: 11, name: 'Singles', slug: 'tournament/demo/event/singles', entrants: 128, game: ULT, code: null },
        { id: 12, name: 'Crew Battle', slug: 'tournament/demo/event/crew', entrants: 16, game: ULT, code: 'demo' }] },
      { id: 2, name: i18n('report.demo.tour2'), slug: 'tournament/demo2', startAt: now + 6 * 86400, endAt: now + 6 * 86400, live: false, events: [
        { id: 21, name: 'Singles', slug: 'tournament/demo2/event/singles', entrants: 48, game: ULT, code: null }] }] };
  }
  if (body.action === 'report_settings') return { ok: true, settings: body.settings };
  if (body.action === 'report_manager_lookup' || body.action === 'report_manager_add') {
    const p = body.uid ? (await mgrCands()).find((x) => x.uid === String(body.uid)) : null;
    const known = body.uid ? DEMO_MGRS.find((x) => x.id === String(body.uid)) || DEMO_SEEN[String(body.uid)] : null;
    const u = p ? { id: p.uid, name: p.tag, disc: p.disc } : known ? { id: known.id, name: known.name, disc: known.disc }
      : { id: String(900000 + parseInt(String(body.discriminator || '0').slice(0, 6), 16) % 99999), name: 'start.gg user', disc: String(body.discriminator || '') };
    DEMO_SEEN[u.id] = u;
    if (body.action === 'report_manager_lookup') return { ok: true, user: u, current: (DEMO_MGRS.find((x) => x.id === u.id) || { role: null }).role };
    const m = { ...u, role: body.role === 'full' ? 'full' : 'report' };
    DEMO_MGRS = DEMO_MGRS.filter((x) => x.id !== m.id).concat([m]);
    return { ok: true, managers: DEMO_MGRS, added: m };
  }
  if (body.action === 'report_manager_remove') { DEMO_MGRS = DEMO_MGRS.filter((x) => x.id !== String(body.id)); return { ok: true, managers: DEMO_MGRS }; }
  if (body.action === 'report_phases') return { ok: true, phases: DEMO_PHASES, entrants: 128 };
  // 保存した設定 (見本はこの画面の中だけ)
  if (body.action === 'report_presets') return { ok: true, presets: DEMO_PRESETS };
  if (body.action === 'report_preset_save') { DEMO_PRESETS = [{ name: body.name, settings: body.settings }, ...DEMO_PRESETS.filter((p) => p.name !== body.name)]; return { ok: true, presets: DEMO_PRESETS }; }
  if (body.action === 'report_preset_delete') { DEMO_PRESETS = DEMO_PRESETS.filter((p) => p.name !== body.name); return { ok: true, presets: DEMO_PRESETS }; }
  return { ok: true, state: 'fixed', op: 'report' };
}

async function runDemo() {
  demoBanner();
  if (DEMO === 'list' || !DEMO_SCENES.includes(DEMO)) { $('rp-title').textContent = i18n('report.demo.title'); return; }
  if (DEMO === 'setup' || DEMO === 'setup_login') { renderSetup(); return; }
  DEMO_P = await demoPlayers();
  const P = DEMO_P;
  DEMO_ME = P[0].uid;
  INFO = { code: 'demo', kind: DEMO === 'challonge' ? 'challonge' : 'startgg', name: i18n(DEMO === 'challonge' ? 'report.demo.class_name' : 'report.demo.event_name'),
    slug: DEMO === 'challonge' ? 'https://challonge.com/spsp_demo_b' : 'tournament/spsp-demo/event/singles',
    event_id: 0, active: true, expires_ms: Date.now() + 86400e3, settings: { top_cut: DEMO === 'gate' ? 8 : null, classes_only: false, ft: DEMO_FT } };
  $('rp-title').textContent = INFO.name;
  if (DEMO === 'challonge') $('rp-sub').textContent = i18n('report.kind.challonge');
  VIEW = { ok: true, admin: true, sets: [] };
  if (DEMO === 'admin' || DEMO === 'admin_outage') { await renderAdmin(); return; }
  if (DEMO === 'bracket') { ensureBracketView(); if (BRACKET_VIEW) BRACKET_VIEW.open(); return; }   // トーナメント表 (選手・運営の画面の下に出るもの)
  if (DEMO === 'login') { $('rp-login').hidden = false; return; }   // ログインしていない人が報告ページを開いた
  if (DEMO === 'not_entrant') { ENTRANT = false; MATCHES = []; renderPlayer(); return; }
  if (DEMO === 'win') {   // 勝った側が報告した直後 (勝利の演出 → 勝利画面)。下の画面は報告した後の形
    await loadChars();
    const m = demoMatch(P, { phase: 'Pools', pool: 'B3', round: 'Winners Final', phaseKey: 'p1', roundNum: 3, slots: [demoSlot(P[0], 24, 0), demoSlot(P[1], 3, 1)] });
    const pick = (q) => (CHARS.find((c) => c.name.includes(q)) || CHARS[0] || { id: null }).id;
    const c = [pick('マリオ'), pick('クラウド')];
    const res = { w: 0, g: [{ w: 0, c, s: null }, { w: 1, c, s: null }, { w: 0, c, s: null }] };
    MATCHES = [Object.assign({}, m, { state: 'complete', winner: 0, score: [2, 1] })];
    VIEW.sets = [demoRow(m.id, 'reported', res, null, P)];
    renderPlayer();
    showVictory(await victoryOf(m, res), new Promise((r) => setTimeout(() => r({ phase: 'Top 32', side: 'w' }), 500)));
    return;
  }   // ログインしたが出場者に居ない
  await loadChars();
  STAGES = ['戦場', '終点', '小戦場', 'ポケモンスタジアム2', 'すま村', 'ホロウバスティオン', 'カロスポケモンリーグ'].map((name, i) => ({ id: 9001 + i, name }));
  const done0 = demoMatch(P, { id: '90000', state: 'complete', round: 'Winners Round 1', slots: [demoSlot(P[0], 5, 0), demoSlot(P[5], 60, 1)], winner: 0, score: [2, 0] });
  PRED = { p: { bt: { ifWin: { 90001: 14.2 }, perSet: { 90000: 6.8 } }, tjpr: { delta: 41.5 } } };
  if (DEMO === 'match') { MATCHES = [demoMatch(P, { stream: { name: 'spsp_tv', source: 'TWITCH' } }), done0]; VIEW.sets = [demoRow('90000', 'agreed', R20, R20, P)]; }
  if (DEMO === 'newcomer') {   // 相手が初参加 (SPSP にデータが無い)
    MATCHES = [demoMatch(P, { slots: [demoSlot(P[0], 5, 0), { id: 'e1_new', name: i18n('report.demo.newcomer_name'), uid: '999999999', seed: 40 }] }), done0];
    VIEW.sets = [demoRow('90000', 'agreed', R20, R20, P)];
  }
  if (DEMO === 'conflict') { MATCHES = [demoMatch(P), done0]; VIEW.sets = [demoRow('90001', 'conflict', R21, L12, P)]; }
  if (DEMO === 'gate') MATCHES = [demoMatch(P, { lPlacement: 7, round: 'Winners Semi-Final', phase: 'Top 32', pool: '', phaseKey: 'p2', roundNum: 3 })];
  if (DEMO === 'challonge') { MATCHES = [demoMatch(P, { kind: 'challonge', station: null, phase: '', pool: 'A', round: i18n('report.round', { n: 1 }), totalGames: null, isClass: true, phaseKey: 'c', roundNum: 1 })]; PRED = { none: true }; }
  if (DEMO === 'waiting') {
    const pre = { id: 'p1', state: 'playing', round: 'Winners Round 2', station: 7, loser: false, slots: [demoSlot(P[2], 12, 0), demoSlot(P[3], 21, 1)], deeper: [null, null] };
    MATCHES = [demoMatch(P, { id: '90002', state: 'waiting', round: 'Winners Quarter-Final', station: null, slots: [demoSlot(P[0], 5, 0), null], prereq: [null, pre] }), done0];
    VIEW.sets = [demoRow('90000', 'agreed', R20, R20, P)];
  }
  if (DEMO === 'done') {
    MATCHES = [done0,
      demoMatch(P, { id: '90003', state: 'complete', round: 'Winners Round 2', slots: [demoSlot(P[0], 5, 0), demoSlot(P[6], 12, 1)], winner: 1, score: [1, 2] }),
      demoMatch(P, { id: '90004', state: 'complete', round: 'Losers Round 3', slots: [demoSlot(P[0], 5, 0), demoSlot(P[7], 20, 1)], winner: 0, score: [2, 1] })];
    VIEW.sets = [demoRow('90000', 'agreed', R20, R20, P), demoRow('90003', 'review', null, L12, P), demoRow('90004', 'reported', R21, null, P)];
  }
  if (DEMO === 'noshow') {
    // 試合が決まったが会えない: 相手が「見つからない」を押した (自分の画面に出る)。対戦開始のボタン
    MATCHES = [demoMatch(P, { started: false }), done0];
    VIEW.sets = [demoRow('90000', 'agreed', R20, R20, P)];
    VIEW.noshows = [{ set_id: '90001', by_me: false, first_ms: Date.now() - 4 * 60000, last_ms: Date.now() - 60000, count: 2 }];
  }
  if (DEMO === 'rr') {
    // 総当たり: 4 人と試合が開いている。1 人は自分を選んでいる・1 人はほかの人と対戦中
    const g = { phase: 'Round Robin', pool: 'A', round: 'Round 1', roundNum: 1, station: null, started: false };
    MATCHES = [1, 2, 3, 4].map((i) => demoMatch(P, { ...g, id: String(91000 + i), slots: [demoSlot(P[0], 1, 0), demoSlot(P[i], i + 1, 1)] }));
    MATCHES[3].started = true;
    VIEW.picks = [{ u: P[2].uid || 'u2', s: '91002' }, { u: P[3].uid || 'u3', s: '99999' }];
    if (!P[2].uid) MATCHES[1].slots[1].uid = 'u2';
    if (!P[3].uid) MATCHES[2].slots[1].uid = 'u3';
  }
  if (DEMO === 'outage') {
    // start.gg が止まっている: 前の試合は SPSP に保存 (未反映)、次の試合は運営が指定した試合
    VIEW.outage = { since_ms: Date.now() - 25 * 60000, last_ok_ms: Date.now() - 26 * 60000, note: 'timeout' };
    VIEW.snap = { sets: [], pre: {}, entrant: true, synced_ms: Date.now() - 26 * 60000 };
    if (!DEMO_ME) DEMO_ME = 'demo-me';   // 選手のデータが読めない見本でも「自分」の試合にする
    VIEW.manual = [{ set_id: 'm1', id: 1, side: 'l', group: '901', group_name: 'Pools B3', phase: 'p1', station: '5',
      slots: [{ id: 'e0', name: P[0].name, users: [DEMO_ME], seed: 5 }, { id: 'e2', name: P[2].name, users: P[2].uid ? [P[2].uid] : [], seed: 12 }], status: 'open' }];
    const held = demoMatch(P, { id: '90005', started: false, round: 'Winners Round 2' });
    MATCHES = [...VIEW.manual.map(fromManual).filter(Boolean), held, done0];
    VIEW.sets = [demoRow('90000', 'agreed', R20, R20, P), Object.assign(demoRow('90005', 'queued', L12, null, P), { note: 'outage', applied: null })];
    MATCHES = overlayHeld(MATCHES);
  }
  const cur = currentMatch();
  renderPlayer();
  if (DEMO === 'outage' || DEMO === 'rr') ensurePlayerPush();
  if (cur) matchAnimation(cur).then((skipped) => scrollToMatch(cur, skipped));
}

// ── はじめ ─────────────────────────────────────────────────────────

/** 開いたときの読み込み中は SPSP のロゴのアニメーション (2026-11-10)。最初の画面を出したら (ログイン・エラー・選手・運営の画面) 消す @param {boolean} on */
function showLoading(on) {
  const el = $('rp-loading');
  if (!el) return;
  el.hidden = !on;
  if (on) SPSPLogo.inline(el, { sub: true }); else el.textContent = '';
}

async function main() {
  if (DEMO) { await runDemo(); return; }
  if (!CODE) { renderSetup(); return; }
  showLoading(true);
  try { await start(); } finally { showLoading(false); }
}
async function start() {
  if (sess() && !WANT_ADMIN) warmCards([myUid()]);   // 自分のカード・共通のファイル・フォントは、試合が分かる前から読んでおく
  const info = await api({ action: 'report_info', code: CODE });
  if (!info || !info.ok) { setStatus($('rp-status'), errText(info), 'err'); return; }
  INFO = info.report;
  $('rp-title').textContent = INFO.name || i18n('report.title');
  const tags = [];
  if (INFO.kind === 'challonge') tags.push(i18n('report.kind.challonge'));
  $('rp-sub').textContent = tags.join(' · ');
  if (!INFO.active) { setStatus($('rp-status'), i18n('report.closed'), 'warn'); return; }
  if (!sess()) {
    $('rp-login').hidden = false;
    return;
  }
  await SpspLogin.verify();
  if (!sess()) { $('rp-login').hidden = false; return; }
  if (WANT_ADMIN) { $('rp-to-player').hidden = false; await renderAdmin(); return; }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') poll(true); });
  await poll(true);   // 最初の読み込みが終わるまでロゴを出す
}

$('rp-login-btn').addEventListener('click', () => { if (!DEMO) SpspLogin.startLogin(location.pathname + location.search); });
$('rp-to-admin').addEventListener('click', () => { location.href = pageUrl(CODE, true); });
$('rp-to-player').addEventListener('click', () => { location.href = pageUrl(CODE, false); });
// この画面のプレイヤーカードのリンクは押せない (CSS で止める。キーボードの Enter もここで止める)
document.addEventListener('click', (e) => {
  const t = /** @type {Element | null} */ (e.target instanceof Element ? e.target : null);
  if (t && t.closest('.pcard a')) e.preventDefault();
}, true);

main().catch((e) => setStatus($('rp-status'), String((e && e.message) || e), 'err'));

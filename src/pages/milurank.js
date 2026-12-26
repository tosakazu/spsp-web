// ?demo=1 draws every tab from canned data without the API
import { escapeHtml } from '../../site/js/html.js';
import SPSPI18n from '../../site/js/i18n.js';
import '../../site/nav.js';
import SpspLogin from '../../site/js/login.js';

'use strict';
const t = SPSPI18n.t;
SPSPI18n.apply(document);

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const DEMO = params.get('demo') === '1';
const POLL_MS = 5000;
const TZ = (window.SPSP && SPSP.site && SPSP.site.timeZone) || 'Asia/Tokyo';
const TIERS = ['bronze', 'silver', 'gold', 'platinum', 'diamond', 'master'];

let skew = 0;           // server clock minus this clock, ms
let me = null;
let staff = false;
let live = null;
let tab = params.get('tab') || 'live';
let pollTimer = 0;
let tickTimer = 0;
const amounts = new Map();   // Typed amounts survive the 5 s redraw

const esc = escapeHtml;
const q = (v) => String(v).replace(/["\\]/g, '\\$&');   // for a quoted attribute selector
const fmt = (n) => Number(n || 0).toLocaleString('ja-JP');
const now = () => Date.now() + skew;
const dateOf = (ms) => new Date(ms).toLocaleDateString('ja-JP', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

async function api(body) {
  if (DEMO) return demoApi(body);
  const s = SpspLogin.session();
  return SpspLogin.api(s ? { ...body, token: s.token } : body);
}

function toast(msg, isErr) {
  const el = $('ml-toast');
  el.textContent = msg;
  el.classList.toggle('err', !!isErr);
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, 5000);
}

const tierBadge = (tier) => `<span class="ml-tier ${esc(tier)}">${esc(t('milurank.tier.' + tier))}</span>`;
const proBadge = (on) => (on ? `<span class="ml-pro">${esc(t('milurank.title_badge'))}</span>` : '');
const userHref = (uid) => '?tab=me&uid=' + encodeURIComponent(uid);

function renderAccount() {
  const el = $('ml-account');
  const sess = DEMO ? { user: { id: '1' } } : SpspLogin.session();
  if (!sess) {
    if (!DEMO && !SpspLogin.apiAvailable()) { el.innerHTML = `<span class="ml-muted">${esc(t('me.unavailable'))}</span>`; return; }
    el.innerHTML = `<button type="button" class="ml-btn" id="ml-login">${esc(t('milurank.login'))}</button>`;
    $('ml-login').addEventListener('click', (e) => { e.target.disabled = true; SpspLogin.startLogin().then((ok) => { if (!ok) e.target.disabled = false; }); });
    return;
  }
  if (!me) { el.innerHTML = `<span class="ml-muted">${esc(t('common.loading'))}</span>`; return; }
  el.innerHTML = `<span class="ml-name">${esc(me.name)}</span>${proBadge(me.title)}
    <span class="ml-pts">${esc(t('milurank.points', { n: fmt(me.points) }))}</span>
    ${tierBadge(me.tier)} <span>${esc(t('milurank.rating', { n: me.rating }))}</span>`;
}

async function loadMe() {
  const sess = DEMO ? true : SpspLogin.session();
  if (!sess) { me = null; renderAccount(); return; }
  const r = await api({ action: 'milu_me' });
  if (r && r.ok) {
    me = r;
    if (r.granted) toast(t('milurank.granted', { n: fmt(r.granted) }));
  } else if (r && r.error && r.error.code === 'invalid_session') {
    SpspLogin.logout();
    me = null;
  }
  renderAccount();
}

async function checkStaff() {
  if (!DEMO && !SpspLogin.session()) return;
  const r = await api({ action: 'milu_admin', op: 'list' });
  staff = !!(r && r.ok);
  document.querySelector('.ml-tabs [data-tab="admin"]').hidden = !staff;
}

function stateText(s) {
  if (s.state === 'settled') return t('milurank.state.settled', { score: s.score || '' });
  if (s.state === 'void') return t('milurank.state.void');
  if (s.state === 'queued') return t('milurank.state.queued');
  if (s.open) {
    const left = Math.max(0, Math.floor((s.closes_ms - now()) / 1000));
    return t('milurank.state.open', { time: Math.floor(left / 60) + ':' + String(left % 60).padStart(2, '0') });
  }
  return t('milurank.state.closed');
}

function sideHtml(s, side, mine) {
  const name = side === 1 ? s.n1 : s.n2;
  const pts = side === 1 ? s.pool.a : s.pool.b;
  const n = side === 1 ? s.pool.na : s.pool.nb;
  const total = s.pool.a + s.pool.b;
  const cls = ['ml-side', s.winner === side ? 'win' : '', mine && mine.side === side ? 'mine' : ''].filter(Boolean).join(' ');
  const odds = pts > 0 ? `<span class="ml-odds">${esc(t('milurank.odds', { x: (total / pts).toFixed(2) }))}</span>` : '';
  return `<div class="${cls}"><div class="ml-side-top"><span class="ml-side-name">${esc(name)}</span>${odds}</div>
    ${total > 0 ? `<div class="ml-side-pool">${esc(t('milurank.pool', { pt: fmt(pts), n }))}</div>` : ''}</div>`;
}

const betLabel = (change, name) => (change ? t('milurank.bet.change_to', { name }) : t('milurank.bet.submit', { name }));

function setHtml(s, ev) {
  const mine = live && live.me ? live.me.bets.find((b) => b.set_id === s.id) : null;
  const uid = me ? String(me.uid) : '';
  const own = uid && (s.u1 === uid || s.u2 === uid);
  let body = '';
  if (s.p1 !== null && s.p1 !== undefined) {
    const a = Math.round(s.p1 * 100);
    body += `<div class="ml-prob-text"><span>${a}%</span><span>${esc(t('milurank.prob'))}</span><span>${100 - a}%</span></div>
      <div class="ml-prob"><span style="width:${a}%"></span></div>`;
  }
  if (mine) {
    const name = mine.side === 1 ? s.n1 : s.n2;
    const left = s.open ? ' · ' + (mine.changes ? t('milurank.bet.locked') : t('milurank.bet.change_left')) : '';
    body += `<div class="ml-mine">${esc(t('milurank.bet.mine', { name, n: fmt(mine.amount) }) + left)}`;
    if (mine.payout !== null && mine.payout !== undefined) {
      const d = mine.delta === null || mine.delta === undefined ? '±0' : (mine.delta >= 0 ? '+' : '') + Math.round(mine.delta);
      body += ` · ${esc(t('milurank.bet.result', { pay: fmt(mine.payout), delta: d }))}`;
    }
    body += '</div>';
  }
  if (s.open) {
    if (own) body += `<div class="ml-note">${esc(t('milurank.bet.own'))}</div>`;
    else if (!me) body += `<div class="ml-note">${esc(t('milurank.bet.login'))}</div>`;
    else if (!mine || !mine.changes) {
      const v = amounts.has(s.id) ? amounts.get(s.id) : mine ? mine.amount : Math.min(100, me.points || 0);
      body += `<div class="ml-bet">
        <label>${esc(t('milurank.bet.amount'))} <input type="number" min="${me.bet_min}" max="${me.bet_max}" step="10" value="${esc(v)}" data-amount="${esc(s.id)}"></label>
        ${[10, 50, 100, 300].map((q) => `<button type="button" class="ml-quick" data-quick="${q}" data-set="${esc(s.id)}">${q}</button>`).join('')}
      </div>
      <div class="ml-bet-sides">
        <button type="button" class="ml-btn" data-bet="1" data-set="${esc(s.id)}">${esc(betLabel(!!mine, s.n1))}</button>
        <button type="button" class="ml-btn" data-bet="2" data-set="${esc(s.id)}">${esc(betLabel(!!mine, s.n2))}</button>
      </div>`;
    }
  }
  const canStart = staff || (uid && ev && (ev.operators || []).includes(uid));
  if ((canStart && (s.state === 'queued' || s.state === 'live')) || (staff && s.state !== 'void')) {
    body += `<div class="ml-staff">
      ${canStart && (s.state === 'queued' || s.state === 'live') ? `<button type="button" class="ml-btn sub mini" data-start="${esc(s.id)}">${esc(t('milurank.admin.start'))}</button>` : ''}
      ${staff && s.state !== 'void' ? `<button type="button" class="ml-btn sub mini" data-void="${esc(s.id)}">${esc(t('milurank.admin.void'))}</button>` : ''}
    </div>`;
  }
  return `<div class="ml-set${s.open ? ' open' : ''}" data-set-card="${esc(s.id)}">
    <div class="ml-set-head"><span>${esc(s.round)}</span><span class="ml-state" data-state="${esc(s.id)}">${esc(stateText(s))}</span></div>
    <div class="ml-sides">${sideHtml(s, 1, mine)}${sideHtml(s, 2, mine)}</div>${body}</div>`;
}

function setOrder(a, b) {
  const rank = (s) => (s.open ? 0 : s.state === 'live' ? 1 : s.state === 'queued' ? 2 : 3);
  return rank(a) - rank(b) || (a.state === 'queued' ? (a.qpos ?? 99) - (b.qpos ?? 99) : (b.start_ms || 0) - (a.start_ms || 0));
}

function renderLive() {
  const el = $('ml-live');
  if (!live) { el.innerHTML = `<p class="ml-muted">${esc(t('common.loading'))}</p>`; return; }
  if (!live.events.length) { el.innerHTML = `<p class="ml-muted">${esc(t('milurank.no_events'))}</p>`; return; }
  const focus = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.amount : null;
  el.innerHTML = live.events.map((ev) => {
    const sets = live.sets.filter((s) => s.event_id === ev.event_id).sort(setOrder);
    const streams = [...new Set(sets.map((s) => s.stream))];
    return `<div class="ml-event"><h2>${esc(ev.name)}</h2>${sets.length ? streams.map((st) => `<div class="ml-stream">${esc(st)}</div>` +
      sets.filter((s) => s.stream === st).map((s) => setHtml(s, ev)).join('')).join('') : `<p class="ml-muted">${esc(t('milurank.no_sets'))}</p>`}</div>`;
  }).join('');
  if (focus) {
    const inp = el.querySelector(`input[data-amount="${q(focus)}"]`);
    if (inp) { inp.focus(); const v = inp.value; inp.value = ''; inp.value = v; }
  }
}

function tick() {
  if (!live) return;
  for (const s of live.sets) {
    const el = document.querySelector(`[data-state="${q(s.id)}"]`);
    if (el && s.open) {
      if (s.closes_ms <= now()) { s.open = false; renderLive(); return; }
      el.textContent = stateText(s);
    }
  }
}

async function loadLive() {
  const sent = Date.now();
  const r = await api({ action: 'milu_view' });
  if (r && r.ok) {
    skew = r.now - Math.round((sent + Date.now()) / 2);
    live = r;
    if (r.me && me) me.points = r.me.points;
    renderLive();
    renderAccount();
  } else if (!live) {
    $('ml-live').innerHTML = `<p class="ml-muted">${esc((r && r.error && r.error.message) || t('milurank.err'))}</p>`;
  }
}

function startPolling() {
  stopPolling();
  loadLive();
  pollTimer = setInterval(() => { if (!document.hidden && tab === 'live') loadLive(); }, POLL_MS);
  tickTimer = setInterval(tick, 1000);
}
function stopPolling() { clearInterval(pollTimer); clearInterval(tickTimer); pollTimer = tickTimer = 0; }

async function bet(setId, side, btn) {
  const amount = Number(amounts.has(setId) ? amounts.get(setId) : document.querySelector(`input[data-amount="${q(setId)}"]`).value);
  btn.disabled = true;
  const r = await api({ action: 'milu_bet', set_id: setId, side, amount });
  btn.disabled = false;
  if (!r || !r.ok) { toast((r && r.error && r.error.message) || t('milurank.err'), true); return; }
  amounts.delete(setId);
  if (me) me.points = r.points;
  toast(t('milurank.bet.done'));
  await loadLive();
}

async function staffAction(body, question) {
  if (question && !confirm(question)) return;
  const r = await api({ action: 'milu_admin', ...body });
  if (!r || !r.ok) { toast((r && r.error && r.error.message) || t('milurank.err'), true); return; }
  await loadLive();
}

$('ml-live').addEventListener('input', (e) => {
  const id = e.target.dataset && e.target.dataset.amount;
  if (id) amounts.set(id, e.target.value);
});
$('ml-live').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.quick) {
    amounts.set(b.dataset.set, b.dataset.quick);
    const inp = document.querySelector(`input[data-amount="${q(b.dataset.set)}"]`);
    if (inp) inp.value = b.dataset.quick;
  } else if (b.dataset.bet) bet(b.dataset.set, Number(b.dataset.bet), b);
  else if (b.dataset.start) staffAction({ op: 'start', set_id: b.dataset.start });
  else if (b.dataset.void) staffAction({ op: 'void', set_id: b.dataset.void }, t('milurank.admin.void_confirm'));
});

function seasonLabel(r) {
  return r.preseason ? t('milurank.board.preseason') : t('milurank.board.season', { season: r.season });
}

async function loadBoard(offset = 0, rows = []) {
  const el = $('ml-board');
  const r = await api({ action: 'milu_board', offset });
  if (!r || !r.ok) { el.innerHTML = `<p class="ml-muted">${esc(t('milurank.err'))}</p>`; return; }
  const all = rows.concat(r.rows);
  el.innerHTML = `<p class="ml-sub">${esc(seasonLabel(r))}</p>` + (all.length ? `<table class="ml-table"><thead><tr>
      <th class="num">${esc(t('milurank.col.place'))}</th><th>${esc(t('milurank.col.name'))}</th><th>${esc(t('milurank.col.rank'))}</th>
      <th class="num">${esc(t('milurank.col.rating'))}</th><th class="num">${esc(t('milurank.col.hits'))}</th></tr></thead><tbody>
    ${all.map((x) => `<tr><td class="num">${x.place}</td><td><a href="${userHref(x.uid)}">${esc(x.name || x.uid)}</a>${proBadge(x.title)}</td>
      <td>${tierBadge(x.tier)}</td><td class="num">${x.rating}</td><td class="num">${x.hits} / ${x.n}</td></tr>`).join('')}</tbody></table>`
    : `<p class="ml-muted">${esc(t('milurank.board.empty'))}</p>`) +
    (r.total > all.length ? `<p><button type="button" class="ml-btn sub" id="ml-more">${esc(t('milurank.board.more'))}</button></p>` : '');
  const more = $('ml-more');
  if (more) more.addEventListener('click', () => loadBoard(all.length, all));
}

async function loadEvents() {
  const el = $('ml-events');
  const id = params.get('event');
  if (id) {
    const [b, v] = await Promise.all([api({ action: 'milu_event_board', event_id: Number(id) }), api({ action: 'milu_view', event_id: Number(id) })]);
    if (!b || !b.ok) { el.innerHTML = `<p class="ml-muted">${esc((b && b.error && b.error.message) || t('milurank.err'))}</p>`; return; }
    const done = v && v.ok ? v.sets.filter((s) => s.state === 'settled' || s.state === 'void') : [];
    el.innerHTML = `<a class="ml-back" href="?tab=events">${esc(t('milurank.events.back'))}</a><h2>${esc(b.event.name)}</h2>
      <h3>${esc(t('milurank.events.board'))}</h3>` + (b.rows.length ? `<table class="ml-table"><thead><tr><th class="num">${esc(t('milurank.col.place'))}</th>
      <th>${esc(t('milurank.col.name'))}</th><th class="num">${esc(t('milurank.col.net'))}</th><th class="num">${esc(t('milurank.col.bets'))}</th></tr></thead><tbody>
      ${b.rows.map((x) => `<tr><td class="num">${x.place}</td><td><a href="${userHref(x.uid)}">${esc(x.name || x.uid)}</a></td>
        <td class="num">${x.net >= 0 ? '+' : ''}${fmt(x.net)}</td><td class="num">${x.n}</td></tr>`).join('')}</tbody></table>`
      : `<p class="ml-muted">${esc(t('milurank.board.empty'))}</p>`) +
      `<h3>${esc(t('milurank.events.sets'))}</h3>` + (done.length ? done.map((s) => setHtml(s, null)).join('') : `<p class="ml-muted">${esc(t('milurank.no_sets'))}</p>`);
    return;
  }
  const r = await api({ action: 'milu_events' });
  if (!r || !r.ok) { el.innerHTML = `<p class="ml-muted">${esc(t('milurank.err'))}</p>`; return; }
  el.innerHTML = r.events.length ? `<div class="ml-list">${r.events.map((e) => `<a href="?tab=events&event=${e.event_id}">${esc(dateOf(e.starts_ms))} ${esc(e.name)}</a>`).join('')}</div>`
    : `<p class="ml-muted">${esc(t('milurank.events.empty'))}</p>`;
}

async function loadUser() {
  const el = $('ml-me');
  const uid = params.get('uid') || (me ? String(me.uid) : '');
  if (!uid) { el.innerHTML = `<p class="ml-muted">${esc(t('milurank.bet.login'))}</p>`; return; }
  const r = await api({ action: 'milu_user', uid });
  if (!r || !r.ok) { el.innerHTML = `<p class="ml-muted">${esc((r && r.error && r.error.message) || t('milurank.err'))}</p>`; return; }
  const titles = (r.title_seasons || []).map((s) => t('milurank.season_short', { season: s }));
  el.innerHTML = `<div class="ml-card"><div class="ml-row"><span class="ml-name ml-big">${esc(r.name || r.uid)}</span>${proBadge(r.title)}</div>
      <div class="ml-row"><span>${esc(seasonLabel(r))}</span>${tierBadge(r.tier)}
      <span><span class="ml-muted">${esc(t('milurank.col.rating'))}</span> <span class="ml-big">${r.rating}</span></span>
      ${r.place ? `<span>${esc(t('milurank.me.place', { n: r.place }))}</span>` : ''}<span>${esc(t('milurank.me.hits', { hits: r.hits, n: r.n }))}</span>
      <span>${esc(t('milurank.points', { n: fmt(r.points) }))}</span></div>
      ${titles.length ? `<p class="ml-note">${esc(t('milurank.me.titles', { list: titles.join(' / ') }))}</p>` : ''}</div>
    ${r.seasons.length > 1 ? `<h3>${esc(t('milurank.me.seasons'))}</h3><table class="ml-table"><thead><tr><th>${esc(t('milurank.col.season'))}</th>
      <th>${esc(t('milurank.col.rank'))}</th><th class="num">${esc(t('milurank.col.rating'))}</th><th class="num">${esc(t('milurank.col.hits'))}</th></tr></thead><tbody>
      ${r.seasons.map((x) => `<tr><td>${esc(seasonLabel(x))}</td>
      <td>${tierBadge(x.tier)}</td><td class="num">${x.rating}</td><td class="num">${x.hits} / ${x.n}</td></tr>`).join('')}</tbody></table>` : ''}
    ${r.history ? `<h3>${esc(t('milurank.me.history'))}</h3>${r.history.length ? `<table class="ml-table"><thead><tr><th>${esc(t('milurank.col.set'))}</th>
      <th>${esc(t('milurank.col.bets'))}</th><th class="num">${esc(t('milurank.col.payout'))}</th><th class="num">${esc(t('milurank.col.rating'))}</th></tr></thead><tbody>
      ${r.history.map((h) => {
      const name = h.side === 1 ? h.set.n1 : h.set.n2;
      const d = h.delta === null || h.delta === undefined ? '' : (h.delta >= 0 ? '+' : '') + Math.round(h.delta);
      return `<tr><td>${esc(h.set.n1)} vs ${esc(h.set.n2)}<div class="ml-note">${esc(h.set.round)}</div></td><td>${esc(t('milurank.bet.mine', { name, n: fmt(h.amount) }))}</td>
        <td class="num">${h.payout === null || h.payout === undefined ? '-' : fmt(h.payout)}</td><td class="num">${esc(d)}</td></tr>`;
    }).join('')}</tbody></table>` : `<p class="ml-muted">${esc(t('milurank.board.empty'))}</p>`}` : ''}`;
}

async function loadAdmin() {
  const el = $('ml-admin');
  el.innerHTML = `<div class="ml-form"><label>${esc(t('milurank.admin.url'))}<input type="text" id="ml-ad-url" placeholder="https://www.start.gg/tournament/..."></label>
      <div><button type="button" class="ml-btn" id="ml-ad-lookup">${esc(t('milurank.admin.lookup'))}</button></div></div>
    <div id="ml-ad-found"></div><h3>${esc(t('milurank.admin.list'))}</h3><div id="ml-ad-list"></div>`;
  $('ml-ad-lookup').addEventListener('click', lookup);
  await adminList();
}

async function adminList() {
  const r = await api({ action: 'milu_admin', op: 'list' });
  const el = $('ml-ad-list');
  if (!r || !r.ok) { el.innerHTML = `<p class="ml-muted">${esc(t('milurank.err'))}</p>`; return; }
  el.innerHTML = r.events.length ? r.events.map((e) => `<div class="ml-ad-row"><div><b>${esc(e.name)}</b> <span class="ml-muted">${esc(dateOf(e.starts_ms))}</span>
      ${e.note ? `<div class="ml-note">${esc(e.note)}</div>` : ''}</div>
      <div class="ml-ad-ops"><span class="ml-ad-state ${e.state === 'active' ? 'on' : ''}">${esc(e.state === 'active' ? t('milurank.admin.active') : t('milurank.admin.stopped'))}</span>
      <button type="button" class="ml-btn sub mini" data-ad-state="${e.event_id}" data-to="${e.state === 'active' ? 'stopped' : 'active'}">${esc(e.state === 'active' ? t('milurank.admin.stop') : t('milurank.admin.resume'))}</button>
      <button type="button" class="ml-btn sub mini" data-ad-sync="${e.event_id}">${esc(t('milurank.admin.sync'))}</button></div></div>`).join('')
    : `<p class="ml-muted">${esc(t('milurank.events.empty'))}</p>`;
}

async function lookup() {
  const out = $('ml-ad-found');
  const r = await api({ action: 'milu_admin', op: 'lookup', url: $('ml-ad-url').value });
  if (!r || !r.ok) { out.innerHTML = `<p class="ml-muted">${esc((r && r.error && r.error.message) || t('milurank.err'))}</p>`; return; }
  const tr = r.tournament;
  out.innerHTML = `<div class="ml-card"><b>${esc(tr.name)}</b> <span class="ml-muted">${esc(dateOf(tr.starts_ms))}</span>
    ${tr.streams.length ? '' : `<p class="ml-note">${esc(t('milurank.admin.no_stream'))}</p>`}
    ${tr.trusted ? `<p class="ml-note">${esc(t('milurank.admin.trusted'))}</p>` : ''}
    ${r.events.map((e) => `<div class="ml-card" data-ev="${e.id}"><b>${esc(e.name)}</b> <span class="ml-muted">${esc(t('milurank.admin.entrants', { n: e.numEntrants }))}</span>
      ${e.registered ? ` <span class="ml-registered">${esc(t('milurank.admin.registered'))}</span>` : ''}
      <div class="ml-phases"><div class="ml-note">${esc(t('milurank.admin.phases'))}</div>${e.phases.map((p) => `<label><input type="checkbox" value="${esc(p.id)}"${e.main.includes(p.id) ? ' checked' : ''}${tr.trusted ? ' disabled' : ''}> ${esc(p.name)}</label>`).join('')}</div>
      <div class="ml-form"><label>${esc(t('milurank.admin.delay'))}<input type="number" class="ml-short" min="0" max="120" value="0" data-delay></label>
      <label>${esc(t('milurank.admin.operators'))}<input type="text" data-ops></label>
      <div><button type="button" class="ml-btn" data-reg="${e.id}" data-slug="${esc(tr.slug)}">${esc(e.registered ? t('milurank.admin.update') : t('milurank.admin.register'))}</button></div></div></div>`).join('')}</div>`;
}

$('ml-admin').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.reg) {
    const card = b.closest('[data-ev]');
    const phases = [...card.querySelectorAll('.ml-phases input:checked')].map((x) => x.value);
    const ops = card.querySelector('[data-ops]').value.split(',').map((x) => x.trim()).filter(Boolean);
    const r = await api({ action: 'milu_admin', op: 'register', event_id: Number(b.dataset.reg), slug: b.dataset.slug, main_phases: phases,
      delay_s: Number(card.querySelector('[data-delay]').value) || 0, operators: ops });
    toast(r && r.ok ? t('milurank.admin.saved') : (r && r.error && r.error.message) || t('milurank.err'), !(r && r.ok));
    await adminList();
  } else if (b.dataset.adState) {
    const r = await api({ action: 'milu_admin', op: 'update', event_id: Number(b.dataset.adState), state: b.dataset.to });
    if (!r || !r.ok) toast((r && r.error && r.error.message) || t('milurank.err'), true);
    await adminList();
  } else if (b.dataset.adSync) {
    const r = await api({ action: 'milu_admin', op: 'sync', event_id: Number(b.dataset.adSync) });
    toast(r && r.ok ? t('milurank.admin.synced') : (r && r.error && r.error.message) || t('milurank.err'), !(r && r.ok));
    await adminList();
  }
});

function show(name) {
  tab = name;
  for (const b of document.querySelectorAll('.ml-tabs [data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of document.querySelectorAll('.ml-panel')) p.hidden = p.dataset.panel !== name;
  if (name === 'live') startPolling(); else stopPolling();
  if (name === 'board') loadBoard();
  if (name === 'events') loadEvents();
  if (name === 'me') loadUser();
  if (name === 'admin') loadAdmin();
}

document.querySelector('.ml-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  const u = new URL(location.href);
  for (const k of ['tab', 'event', 'uid']) u.searchParams.delete(k);
  if (b.dataset.tab !== 'live') u.searchParams.set('tab', b.dataset.tab);
  history.replaceState(null, '', u);
  params.delete('event'); params.delete('uid');
  show(b.dataset.tab);
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && tab === 'live') loadLive(); });
SpspLogin.onChange(() => { loadMe(); if (tab === 'live') loadLive(); });

async function main() {
  if (!DEMO) await SpspLogin.verify();
  await loadMe();
  await checkStaff();
  show(['live', 'board', 'events', 'me', 'admin'].includes(tab) ? tab : 'live');
}

// Kept in sessionStorage so a link that reloads the page keeps the demo going

const DEMO_WINDOW_MS = 180000;
const DEMO_SETTLE_MS = 20000;
const demo = (() => {
  try {
    const saved = JSON.parse(sessionStorage.getItem('milu_demo') || 'null');
    if (saved) return saved;
  } catch { /* no storage */ }
  const t0 = Date.now();
  const set = (id, state, extra) => ({ id, event_id: 1, stream: 'East Geek Smash', qpos: null, round: 'Winners Semi-Final', n1: 'Player A', n2: 'Player B', u1: '11', u2: '12',
    p1: 0.64, state, start_ms: t0 - 40000, winner: null, score: '', pool: { a: 4200, b: 1800, na: 31, nb: 12 }, result: [1, '3 - 1'], ...extra });
  return {
    points: 2350, rating: 1784, n: 120, hits: 88, net: -150,
    sets: [
      set('1', 'live'),
      set('2', 'queued', { qpos: 0, n1: 'Player C', n2: 'Player D', p1: 0.41, start_ms: null, pool: { a: 0, b: 0, na: 0, nb: 0 }, round: 'Losers Quarter-Final', result: [2, '2 - 3'] }),
      set('3', 'settled', { stream: 'vgbootcamp', winner: 2, score: '1 - 3', round: 'Winners Quarter-Final', pool: { a: 5100, b: 900, na: 40, nb: 6 } }),
    ],
    bets: [{ set_id: '3', side: 2, amount: 200, changes: 0, payout: 1333, delta: 31.2, hit: true }],
  };
})();

const demoTier = (r) => TIERS[Math.max(0, Math.min(5, Math.floor((r - 1500) / 100)))];
const demoCloses = (s) => (s.start_ms === null ? null : s.start_ms + DEMO_WINDOW_MS);
const demoView = (s) => {
  const { result, ...v } = s;
  return { ...v, open: s.state === 'live' && Date.now() < demoCloses(s), closes_ms: demoCloses(s) };
};
const demoBet = (id) => demo.bets.find((b) => b.set_id === id);

function demoAdd(s, side, amount, sign) {
  s.pool[side === 1 ? 'a' : 'b'] += sign * amount;
  s.pool[side === 1 ? 'na' : 'nb'] += sign;
}

// The Worker's rule when everyone has the same rating
function demoSettle(s) {
  const [winner, score] = s.result;
  Object.assign(s, { state: 'settled', winner, score });
  const b = demoBet(s.id);
  if (!b) return;
  const { a, b: pb, na, nb } = s.pool;
  b.hit = b.side === winner;
  if (!a || !pb) { b.payout = b.amount; b.delta = null; } else {
    b.payout = b.hit ? Math.floor((b.amount * (a + pb)) / (winner === 1 ? a : pb)) : 0;
    const share = (winner === 1 ? na : nb) / (na + nb);
    b.delta = 40 * ((b.hit ? 1 : 0) - share);
    demo.rating = Math.max(1000, demo.rating + b.delta);
    demo.n += 1;
    demo.hits += b.hit ? 1 : 0;
  }
  demo.points += b.payout;
  demo.net += b.payout - b.amount;
}

function demoVoid(s) {
  const b = demoBet(s.id);
  if (b && b.payout !== null && b.payout !== undefined) {
    demo.points = Math.max(0, demo.points - b.payout);
    demo.net -= b.payout - b.amount;
    if (b.delta !== null) { demo.rating -= b.delta; demo.n -= 1; demo.hits -= b.hit ? 1 : 0; }
  }
  if (b) { demo.points += b.amount; b.payout = b.amount; b.delta = null; }
  Object.assign(s, { state: 'void', winner: null, score: '' });
}

function demoStep() {
  const n = Date.now();
  for (const s of demo.sets) {
    if (s.state !== 'live') continue;
    if (n >= demoCloses(s) + DEMO_SETTLE_MS) demoSettle(s);
    else if (n < demoCloses(s)) {
      for (let k = Math.floor(Math.random() * 4); k > 0; k--) demoAdd(s, Math.random() < s.p1 ? 1 : 2, [50, 100, 100, 200, 300][Math.floor(Math.random() * 5)], 1);
    }
  }
}

function demoPlace(body) {
  const err = (code, message) => ({ ok: false, error: { code, message } });
  const s = demo.sets.find((x) => x.id === body.set_id);
  const amount = Number(body.amount);
  if (!s || !Number.isInteger(amount)) return err('bad_request', '入力の形式が正しくありません。');
  if (amount < 10 || amount > 300) return err('bad_request', '賭けられるのは 10〜300 です。');
  if (!demoView(s).open) return err('bet_closed', 'この試合の受付は終わっています。');
  const mine = demoBet(s.id);
  const limit = demo.points + (mine ? mine.amount : 0);
  if (amount > limit) return err('no_points', 'ポイントが足りません。');
  if (mine && mine.side === body.side && mine.amount === amount) return { ok: true, points: demo.points };
  if (mine && mine.changes >= 1) return err('bet_locked', 'この試合の賭けはもう変えられません。');
  if (mine) {
    demoAdd(s, mine.side, mine.amount, -1);
    Object.assign(mine, { side: body.side, amount, changes: mine.changes + 1 });
  } else demo.bets.push({ set_id: s.id, side: body.side, amount, changes: 0, payout: null, delta: null });
  demoAdd(s, body.side, amount, 1);
  demo.points = limit - amount;
  return { ok: true, points: demo.points };
}

function demoAnswer(body) {
  const n = Date.now();
  demoStep();
  const ev = { event_id: 1, name: '篝火#17/KAGARIBI#17' };
  const rating = Math.round(demo.rating);
  const mine = { uid: '1', name: 'Atamol', points: demo.points, season: '2026', preseason: true, rating, tier: demoTier(rating), n: demo.n, hits: demo.hits, title: false, title_seasons: [] };
  const board = [{ uid: '2', name: 'Pro', rating: 2063, n: 300, hits: 230, title: true }, { uid: '3', name: 'Second', rating: 1950, n: 250, hits: 180, title: false }, { ...mine }]
    .sort((x, y) => y.rating - x.rating).map((r, i) => ({ ...r, place: i + 1, tier: demoTier(r.rating) }));
  const res = {
    milu_me: { ok: true, ...mine, granted: 0, bet_min: 10, bet_max: 300, peak: Math.max(1810, rating), place: 14 },
    milu_view: { ok: true, now: n, events: [{ ...ev, operators: [] }], sets: demo.sets.map(demoView), me: { uid: '1', points: demo.points, bets: demo.bets.map((b) => ({ ...b })) } },
    milu_board: { ok: true, season: '2026', preseason: true, total: board.length, offset: 0, rows: board },
    milu_events: { ok: true, events: [{ ...ev, starts_ms: n }] },
    milu_event_board: { ok: true, event: ev, rows: [{ uid: '3', name: 'Second', net: 2400, n: 40 }, { uid: '1', name: 'Atamol', net: demo.net, n: 37 + demo.bets.length }]
      .sort((x, y) => y.net - x.net).map((r, i) => ({ ...r, place: i + 1 })) },
    milu_user: { ...mine, ok: true, place: 14, seasons: [{ season: '2026', preseason: true, rating, tier: demoTier(rating), n: demo.n, hits: demo.hits }],
      history: demo.bets.map((b) => ({ ...b, set: demoView(demo.sets.find((s) => s.id === b.set_id)) })).reverse() },
    milu_admin: { ok: true, events: [{ ...ev, starts_ms: n, state: 'active', note: '' }] },
  };
  if (body.action === 'milu_bet') return demoPlace(body);
  if (body.action === 'milu_admin' && (body.op === 'start' || body.op === 'void')) {
    const s = demo.sets.find((x) => x.id === body.set_id);
    if (!s) return { ok: false, error: { code: 'not_found', message: '試合が見つかりません。' } };
    if (body.op === 'void') { if (s.state !== 'void') demoVoid(s); return { ok: true, set_id: s.id, state: 'void' }; }
    if (s.state !== 'queued' && s.state !== 'live') return { ok: false, error: { code: 'bet_closed', message: 'この試合はもう始められません。' } };
    Object.assign(s, { state: 'live', start_ms: n, qpos: null });
    return { ok: true, set_id: s.id, start_ms: n };
  }
  if (body.action === 'milu_admin' && body.op === 'lookup') {
    const ph = (id, name, main) => ({ id, name, main });
    return { ok: true, tournament: { name: '篝火#17/KAGARIBI#17', slug: 'kagaribi-17', starts_ms: n, streams: ['East Geek Smash'], trusted: true },
      events: [{ id: 1, name: 'シングルス / Singles', numEntrants: 1536, registered: true, main: ['12', '13', '14'],
        phases: [ph('11', '[DAY 1] TOP 1536'), ph('12', '[DAY 2] TOP 256'), ph('13', '[DAY 2] TOP 48'), ph('14', 'TOP 8')] }] };
  }
  return res[body.action] || { ok: true };
}

function demoApi(body) {
  const r = demoAnswer(body);
  try { sessionStorage.setItem('milu_demo', JSON.stringify(demo)); } catch { /* no storage */ }
  return Promise.resolve(r);
}

main().catch((e) => { console.error(e); });

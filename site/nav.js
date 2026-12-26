// @ts-check
// SPSP 共通ナビゲーション (template + dropdown). 各ページは
//   <div id="nav-root"></div>
//   <script src="<prefix>nav.js"></script>
// だけ書けばよい。CSS とイベントは self-injection。
import SPSPI18n from './js/i18n.js';
import SPSPLogo from './logo.js';
import './js/html.js';   // SPSP.root / SPSP.langRoot (ページが読んでいなくても nav が要る: 解説ページは html.js を読まない)
import './logo.js';   // ロゴ (SPSPLogo)。ES module になったので動的な <script> では読めない: 束ねる
import SpspLogin from './js/login.js';   // 人型アイコンのアカウントメニュー (start.gg でログイン。docs/login_design.md)
import SpspReportNotice from './js/report_notice.js';   // 人型のメニューの「結果報告」(受付中の大会)
import SpspLiveRoot from './js/live_root.js';   // 人型のメニューの「参加中」(開催中の大会。速報の一覧だけ読む)
import SpspMyNotice from './js/my_notice.js';   // 本人へのお知らせ (順位・Lv が上がった、二つ名を入手): ベルの一番上と印 (js/my_notice.js)

// ── Google Analytics 4 (gtag.js) ──
// 全ページに含まれる nav.js から inject することで <head> 編集を省略.
// 二重ロードガード: 既に gtag が読まれていれば skip.
//
// 動的ページ (= URL の query param でコンテンツが切り替わるページ) は
//   - /p/index.html?uid=<num>        プレイヤー
//   - /t/index.html?id=<num>         大会
//   - /c/ranking.html?char=<num>     使い手 (キャラ別)
//   - /local/ranking.html?series=<>  ローカルランキング
// で、コンテンツ名が async ロード後に決まるので nav.js 自動 pageview は skip し、
// ページ側で window.SPSPTrackPage(title, virtualPath) を呼ぶ形にする.
(function () {
  if (window.__SPSP_GA_LOADED) return;
  window.__SPSP_GA_LOADED = true;
  const SITE = window.SPSP && window.SPSP.site;   // region/config.js (先に読む)
  const GA_ID = (SITE && SITE.analytics && SITE.analytics.gaId) || 'G-TDKBJVDB4S';
  const s = document.createElement('script');
  s.async = true;
  s.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA_ID;
  (document.head || document.documentElement).appendChild(s);
  window.dataLayer = window.dataLayer || [];
  window.gtag = function () { window.dataLayer.push(arguments); };
  window.gtag('js', new Date());

  const _p = location.pathname;
  // .html の有無どちらも (spsp.games は拡張子なしの URL: c/ranking。旧サイトは c/ranking.html)
  const _isDynamic = (
    /\/p\/(index\.html)?$/.test(_p) ||
    /\/t\/(index\.html)?$/.test(_p) ||
    /\/c\/ranking(\.html)?$/.test(_p) ||
    /\/local\/ranking(\.html)?$/.test(_p)
  );
  // 表示言語 (閲覧者が切り替える) と表示地域 (デプロイ単位) は別の軸。どちらも全イベントに付ける。
  // GA4 側で カスタム ディメンション (イベント スコープ) として ui_lang と site_region を登録すること。
  const UI_LANG = (SPSPI18n && SPSPI18n.lang) || (SITE && SITE.defaultLang) || 'ja';
  const SITE_REGION = (SITE && SITE.region) || 'JP';
  window.gtag('config', GA_ID, { send_page_view: !_isDynamic, ui_lang: UI_LANG, site_region: SITE_REGION });

  // ページ側からコンテンツロード後に呼ぶ helper.
  //   title:       GA4 「ページ タイトル」に出る (= ユーザー表示用名)
  //   virtualPath: GA4 「ページ パス」に出る (= 例: /p/uid12345). 省略時は実 URL.
  window.SPSPTrackPage = function (title, virtualPath) {
    const path = virtualPath || (location.pathname + location.search);
    window.gtag('event', 'page_view', {
      page_title: title || document.title,
      page_location: location.origin + path,
      page_path: path,
    });
  };
})();

(function () {
  const scriptEl = document.currentScript || (function () {
    const s = document.getElementsByTagName('script');
    return s[s.length - 1];
  })();
  const relSrc = scriptEl ? scriptEl.getAttribute('src') || '' : '';
  // 文言は js/i18n.js + i18n/<lang>.js (先に読む)。無ければキーをそのまま出す
  const t = (SPSPI18n && SPSPI18n.t) || ((k) => k);
  const SITE = window.SPSP && window.SPSP.site;
  // "nav.js" → "./", "../nav.js" → "../", "../../nav.js" → "../../"
  // ページ間リンクの起点はページ木のルート (SPSP.langRoot: 言語別ページは dist/en/… に居る)、資産 (logo.css) はサイトのルート (SPSP.root)。
  // 無ければ (古い読み方) この script の src から
  const inferred = relSrc.replace(/nav\.js$/, '') || './';
  const S = window.SPSP || {};
  const prefix = (S.langRoot != null) ? (S.langRoot || './') : inferred;        // ルート直下では './' (以前と同じ href)
  const assetPrefix = (S.root != null) ? (S.root || './') : inferred;
  /** ページ間リンクの形 (js/html.js SPSP.pageHref。読めない環境では .html のまま) @param {string} rel */
  const pageHref = (rel) => (typeof S.pageHref === 'function' ? S.pageHref(rel) : rel);
  const p = location.pathname;

  function currentPage() {   // .html の有無どちらも (拡張子なしの URL)
    if (/\/overview(\.html)?$/.test(p)) return 'overview';
    if (/\/details(\.html)?$/.test(p))  return 'details';
    if (/\/eval(\.html)?$/.test(p))     return 'eval';
    if (/\/math(\.html)?$/.test(p))     return 'math';
    if (/\/seed-upload\//.test(p))   return 'seed-upload';
    if (/\/class\//.test(p))         return 'class';
    if (/\/report\//.test(p))        return 'report';
    if (/\/dupes\//.test(p))         return 'dupes';
    if (/\/seed\//.test(p))          return 'seed';
    if (/\/priority\//.test(p))      return 'priority';
    if (/\/local\/ranking(\.html)?$/.test(p)) return 'local-ranking';
    if (/\/local\//.test(p))         return 'local-series';
    if (/\/c\/ranking(\.html)?$/.test(p)) return 'char-ranking';
    if (/\/c\//.test(p))             return 'char-list';
    if (/\/pref\/ranking(\.html)?$/.test(p)) return 'pref-ranking';
    if (/\/pref\//.test(p))          return 'pref-list';
    if (/\/events\//.test(p))        return 'events';
    if (/\/upcoming\//.test(p))      return 'upcoming';
    if (/\/sim\//.test(p))           return 'sim';
    if (/\/milurank\//.test(p))      return 'milurank';
    if (/\/blog\//.test(p))          return 'blog';
    if (/\/news\//.test(p))          return 'news';
    if (/\/vote(\.html)?$/.test(p))     return 'vote';
    if (/\/p\//.test(p))             return 'player';
    if (/\/t\//.test(p))             return 'tournament';
    return 'ranking';
  }
  const cur = currentPage();
  const isRanking = cur === 'ranking' || cur === 'local-series' || cur === 'local-ranking' || cur === 'char-list' || cur === 'char-ranking' || cur === 'pref-list' || cur === 'pref-ranking' || cur === 'events' || cur === 'upcoming' || cur === 'sim' || cur === 'milurank';
  const isSeeding = cur === 'seed' || cur === 'seed-upload' || cur === 'priority' || cur === 'class' || cur === 'dupes' || cur === 'report';
  const isMethod  = ['overview', 'details', 'eval', 'math', 'blog'].includes(cur);

  // 言語の切替 (日本語 ⇄ English)。同じ URL に ?lang=<言語> を付けたもの (js/lang_boot.js が読んで覚える。既定言語へ戻すときも明示する)。
  // config.langs が 1 つなら出さない。rel=nofollow: ?lang 付きの URL は検索エンジンに辿らせない (canonical は ?lang 無し)
  function langSwitchHtml() {
    const langs = (SITE && SITE.langs) || ['ja'];
    if (langs.length < 2 || !SPSPI18n) return '';
    if (document.documentElement.hasAttribute('data-default-lang-only')) return '';   // 既定言語にしか無いページ (解説・投票・ブログ)。他言語版は無い
    const cur = SPSPI18n.lang;
    /** @param {string} l */
    const hrefFor = (l) => {
      const u = new URL(location.href);
      u.searchParams.set('lang', l);
      return u.pathname + u.search + u.hash;
    };
    // いま表示している言語を強調して並べ、他の言語はリンク (狭い画面では 2 文字: JA / EN)
    const label = (l) => `<span class="lang-full">${t('lang.' + l)}</span><span class="lang-short">${t('lang.short.' + l)}</span>`;
    return `<div class="nav-lang" aria-label="${t('nav.lang_aria')}">` +
      langs.map((l) => l === cur
        ? `<span class="cur" aria-current="true" title="${t('lang.' + l)}">${label(l)}</span>`
        : `<a href="${hrefFor(l)}" hreflang="${l}" rel="nofollow" title="${t('lang.' + l)}">${label(l)}</a>`).join('') +
      '</div>';
  }
  // 地域版の切替 (日本版 ⇄ 北米版)。config の regions に URL が入っている他地域だけ出す (無ければ何も出さない)
  function regionSwitchHtml() {
    const regions = (SITE && SITE.regions) || {};
    const others = Object.keys(regions).filter((code) => code !== (SITE && SITE.region) && regions[code]);
    if (!others.length) return '';
    return `<div class="nav-region" aria-label="${t('nav.region_aria')}">` +
      others.map((code) => `<a href="${regions[code]}" rel="alternate" hreflang="x-default" data-region="${code}">${t('region.' + code)}</a>`).join('') +
      '</div>';
  }
  const html =
    `<nav class="nav">
      <span class="brand"><a href="${prefix}${pageHref('index.html')}" aria-label="${t('nav.home_aria')}"><span class="spsp-brand-mark"></span></a></span>
      <div class="nav-dropdown${isRanking ? ' has-current' : ''}">
        <button type="button" class="nav-trigger" aria-haspopup="true" aria-expanded="false">${t('nav.ranking')}<span class="caret">▾</span></button>
        <div class="nav-menu" role="menu">
          <a href="${prefix}${pageHref('index.html')}"${cur === 'ranking' ? ' class="current"' : ''} role="menuitem">${t('nav.ranking.national')}</a>
          <a href="${prefix}local/"${cur === 'local-series' || cur === 'local-ranking' ? ' class="current"' : ''} role="menuitem">${t('nav.ranking.local')}</a>
          <a href="${prefix}c/"${cur === 'char-list' || cur === 'char-ranking' ? ' class="current"' : ''} role="menuitem">${t('nav.ranking.char')}</a>
          <a href="${prefix}pref/"${cur === 'pref-list' || cur === 'pref-ranking' ? ' class="current"' : ''} role="menuitem">${t('nav.ranking.pref')}</a>
          <a href="${prefix}events/"${cur === 'events' ? ' class="current"' : ''} role="menuitem">${t('nav.ranking.events')}</a>
          ${SITE && SITE.features.upcoming ? `<a href="${prefix}upcoming/"${cur === 'upcoming' ? ' class="current"' : ''} role="menuitem">${t('nav.ranking.upcoming')}</a>` : ''}
          <a href="${prefix}sim/"${cur === 'sim' ? ' class="current"' : ''} role="menuitem">${t('nav.ranking.sim')}</a>
          ${SITE && SITE.features.milurank ? `<a href="${prefix}milurank/"${cur === 'milurank' ? ' class="current"' : ''} role="menuitem">${t('nav.ranking.milurank')}</a>` : ''}
        </div>
      </div>
      <div class="nav-dropdown${isSeeding ? ' has-current' : ''}">
        <button type="button" class="nav-trigger" aria-haspopup="true" aria-expanded="false">${t('nav.seeding')}<span class="caret">▾</span></button>
        <div class="nav-menu" role="menu">
          <a href="${prefix}seed/"${cur === 'seed' ? ' class="current"' : ''} role="menuitem">${t('nav.seeding.seed')}</a>
          <a href="${prefix}seed-upload/"${cur === 'seed-upload' ? ' class="current"' : ''} role="menuitem">${t('nav.seeding.upload')}</a>
          <a href="${prefix}priority/"${cur === 'priority' ? ' class="current"' : ''} role="menuitem">${t('nav.seeding.priority')}</a>
          <a href="${prefix}class/"${cur === 'class' ? ' class="current"' : ''} role="menuitem">${t('nav.seeding.class')}</a>
          <a href="${prefix}dupes/"${cur === 'dupes' ? ' class="current"' : ''} role="menuitem">${t('nav.seeding.dupes')}</a>
          <a href="${prefix}report/"${cur === 'report' ? ' class="current"' : ''} role="menuitem">${t('nav.seeding.report')}</a>
        </div>
      </div>
      <div class="nav-dropdown${isMethod ? ' has-current' : ''}">
        <button type="button" class="nav-trigger" aria-haspopup="true" aria-expanded="false">${t('nav.method')}<span class="caret">▾</span></button>
        <div class="nav-menu" role="menu">
          <a href="${assetPrefix}${pageHref('overview.html')}"${cur === 'overview' ? ' class="current"' : ''} role="menuitem">${t('nav.method.overview')}</a>
          <a href="${assetPrefix}${pageHref('details.html')}"${cur === 'details' ? ' class="current"' : ''} role="menuitem">${t('nav.method.details')}</a>
          <a href="${assetPrefix}${pageHref('eval.html')}"${cur === 'eval' ? ' class="current"' : ''} role="menuitem">${t('nav.method.eval')}</a>
          <a href="${assetPrefix}${pageHref('math.html')}"${cur === 'math' ? ' class="current"' : ''} role="menuitem">${t('nav.method.math')}</a>
          ${(SITE ? SITE.features.blog : /spsp\.games$/.test(location.hostname)) ? `<a href="${assetPrefix}blog/"${cur === 'blog' ? ' class="current"' : ''} role="menuitem">${t('nav.method.blog')}</a>` : ''}
        </div>
      </div>
      <div class="nav-dropdown nav-news${cur === 'news' ? ' has-current' : ''}">
        <button type="button" class="nav-trigger nav-news-trigger${cur === 'news' ? ' current' : ''}" aria-haspopup="true" aria-expanded="false" aria-label="${t('nav.news_aria')}">
          <span class="nav-news-bell">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>
          </span>
        </button>
        <div class="nav-news-panel" role="menu">
          <div class="news-section news-section-me" id="__nav_news_me_section" style="display:none">
            <a class="news-section-title" href="${prefix}${pageHref('me.html')}">${t('nav.news.me')}</a>
            <div class="news-section-body" id="__nav_news_me"></div>
          </div>
          <a class="news-section" id="__nav_news_today_section" href="${prefix}news/?filter=auto">
            <div class="news-section-title">${t('nav.news.auto')}</div>
            <div class="news-section-body" id="__nav_news_today">${t('nav.news.loading')}</div>
          </a>
          <a class="news-section" id="__nav_news_announce_section" href="${prefix}news/?filter=announcement">
            <div class="news-section-title">${t('nav.news.announcement')}</div>
            <div class="news-section-body" id="__nav_news_announce">${t('nav.news.loading')}</div>
          </a>
          <a class="news-section-foot" href="${prefix}news/">${t('nav.news.all')}</a>
        </div>
      </div>
      <div class="nav-dropdown nav-user${cur === 'vote' ? ' has-current' : ''}">
        <button type="button" class="nav-trigger nav-user-trigger${cur === 'vote' ? ' current' : ''}" aria-haspopup="true" aria-expanded="false" aria-label="${t('nav.user_aria')}">
          <span class="nav-user-icon"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg></span>
        </button>
        <div class="nav-menu" role="menu" id="__nav_user_menu">
          <a href="${assetPrefix}${pageHref('vote.html')}"${cur === 'vote' ? ' class="current"' : ''} role="menuitem">${t('nav.user.vote')}</a>
        </div>
      </div>
      <span class="nav-tail"><span class="meta" id="meta-info"></span>${langSwitchHtml()}${regionSwitchHtml()}</span></nav>`;

  // Inject styles (idempotent)
  if (!document.getElementById('__spsp_nav_css')) {
    // ロゴのスタイル (ヘッダー + 読み込み中オーバーレイ共通)
    if (!document.getElementById('__spsp_logo_css')) {
      const lcss = document.createElement('link');
      lcss.id = '__spsp_logo_css';
      lcss.rel = 'stylesheet';
      lcss.href = assetPrefix + 'logo.css';
      document.head.appendChild(lcss);
    }

    const style = document.createElement('style');
    style.id = '__spsp_nav_css';
    style.textContent = `
      :root { --nav-height: 42px; }
      html { scroll-padding-top: var(--nav-height); }
      .nav { background:#fff; border-bottom:1px solid #e5e7eb;
             padding:6px 24px; display:flex; gap:24px; align-items:center;
             position:sticky; top:0; z-index:30;
             font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Hiragino Sans",sans-serif;
             line-height:1.2; }
      .nav a { color:#6b7280; text-decoration:none; font-size:14px;
               padding:4px 8px; border-radius:4px; }
      .nav a:hover { color:#111827; background:#f3f4f6; }
      .nav a.current { color:#dc2626; background:#f3f4f6; }
      .nav .brand { font-size:16px; color:#111827; font-weight:600; margin-right:10px; }
      .nav .brand a { color:#111827; font-size:16px; padding:0; font-weight:600; }
      .nav .brand a:hover { background:transparent; }
      .nav .meta { margin-left:auto; color:#9ca3af; font-size:12px; }
      .nav-tail { display:contents; }   /* PC では中身 (meta / 言語 / 地域) をそのまま nav に並べる。狭い画面では 2 行目の入れ物 */
      .nav-dropdown { position:relative; }
      .nav-trigger { cursor:pointer; user-select:none;
                     color:#6b7280; background:transparent; border:none;
                     font-size:14px; padding:4px 8px; border-radius:4px;
                     font-family:inherit;
                     display:inline-flex; align-items:center; gap:2px; }
      .nav-trigger:hover { color:#111827; background:#f3f4f6; }
      .nav-dropdown.has-current > .nav-trigger { color:#dc2626; background:#f3f4f6; }
      .caret { font-size:10px; opacity:.7; }
      .nav-menu { display:none; position:absolute; top:100%; left:0;
                  background:#fff; border:1px solid #e5e7eb;
                  border-radius:6px; box-shadow:0 4px 12px rgba(0,0,0,.08);
                  min-width:200px; padding:4px 0; z-index:31; }
      .nav-menu a { display:block; padding:7px 14px; border-radius:0; font-size:13px; }
      .nav-menu a:hover { background:#f3f4f6; }
      .nav-menu a.current { color:#dc2626; background:#fef3c7; }
      /* クリックで開閉. hover による自動展開は無効 (= 閉じる挙動とぶつかるため). */
      .nav-dropdown.open .nav-menu { display:block; }
      /* News dropdown */
      .nav-news .nav-news-trigger { color:#6b7280; display:inline-flex; align-items:center;
                                     padding:4px 8px; }
      .nav-news.has-current .nav-news-trigger { color:#dc2626; background:#f3f4f6; }
      .nav-news-bell, .nav-user-icon { position:relative; display:inline-flex; line-height:0; }
      /* お知らせの印: ベル (ニュースの未読・本人へのお知らせ) と人型 (新しい二つ名) で同じ位置・色 (アイコンの右上) */
      .nav-news-bell.has-unread::before, .nav-news-bell.has-me::before,
      .nav-user-trigger.has-new .nav-user-icon::before { content:''; position:absolute; top:-2px; right:-3px;
                                            width:7px; height:7px; background:#dc2626;
                                            border-radius:50%; box-shadow:0 0 0 2px #fff; }
      /* 結果報告を受付中の大会があるとき: 人型の左上に赤い星 (右上の点より目立つように、2026-11-04)。文字の ★ は端末のフォント次第なので SVG */
      .nav-user-trigger.has-report .nav-user-icon::after { content:''; position:absolute; top:-6px; left:-7px; width:13px; height:13px;
                                            background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M12 2l2.9 6.6 7.1.6-5.4 4.7 1.6 7L12 17.3 5.8 21l1.6-7L2 9.2l7.1-.6z' fill='%23dc2626' stroke='%23fff' stroke-width='2' stroke-linejoin='round'/%3E%3C/svg%3E") no-repeat center/contain; }
      /* User dropdown (= 選手本人が使う操作をまとめる). ベルと同じ見た目に揃える. */
      .nav-user .nav-user-trigger { color:#6b7280; display:inline-flex; align-items:center;
                                    line-height:0; padding:4px 8px; }
      .nav-user.has-current .nav-user-trigger { color:#dc2626; background:#f3f4f6; }
      .nav-lang, .nav-region { display:inline-flex; gap:6px; }
      .nav-lang { gap:0; border:1px solid #d1d5db; border-radius:999px; overflow:hidden; }
      /* 2 区画 (表示中 = span、他 = a) は同じ箱の作りにする */
      /* 2 区画は同じフォント・同じ箱 (lang 属性を付けるとフォントが変わって字の位置がずれる) */
      .nav .nav-lang > a, .nav .nav-lang > span { display:flex; align-items:center; font-family:inherit; font-size:11px; line-height:1.2; padding:2px 8px; color:#6b7280; text-decoration:none; border-radius:0; }
      .nav .nav-lang > .cur { color:#fff; background:#374151; font-weight:600; }
      .nav-lang { margin-left:auto; }
      .nav-lang + .nav-region { margin-left:6px; }
      .nav-region:first-of-type { margin-left:auto; }
      .nav-lang a:hover { color:#111827; background:#f3f4f6; }
      .nav-lang .lang-short { display:none; }   /* 狭い画面では 2 文字 (EN / JA) にしてヘッダを 1 行に収める */
      .nav-region a { font-size:11px; color:#6b7280; border:1px solid #d1d5db; border-radius:999px; padding:2px 8px; text-decoration:none; }
      .nav-region a:hover { color:#111827; background:#f3f4f6; }
      /* このアイコンは nav の一番右にあるので、メニューは左揃えだと画面外へ
         はみ出して切れる。アイコンの右端に揃えて左へ開く。 */
      .nav-user .nav-menu { min-width:160px; left:auto; right:0;
                            max-width:calc(100vw - 24px); }
      /* アカウントメニュー: 項目はほかのメニューのリンクと同じ見た目 (色も同じ灰色)。
         名前は押せないので見出しとして: 濃い字・太字、下に細い線 */
      .nav-user .nav-menu .nav-user-new { color:#dc2626; font-weight:600; }
      .nav-user .nav-menu .nav-user-ev { color:#dc2626; max-width:260px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .nav-user-name { padding:7px 14px 6px; margin-bottom:4px; font-size:13px; font-weight:600; color:#111827;
                       border-bottom:1px solid #f3f4f6; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
      .nav-user .nav-menu button { display:block; width:100%; text-align:left; background:none; border:0; border-radius:0;
                                   font:inherit; font-size:13px; padding:7px 14px; color:#6b7280; cursor:pointer; }
      .nav-user .nav-menu button:hover { color:#111827; }
      /* ログイン・ログアウトは誤タップしないよう、一番下で上に線を引いて少し離す */
      .nav-user .nav-menu .nav-logout, .nav-user .nav-menu .nav-login { margin-top:6px; border-top:1px solid #f3f4f6; padding-top:9px; }
      .nav-user .nav-menu button:hover { background:#f3f4f6; }
      .nav-news-panel { display:none; position:absolute; top:100%; right:0;
                        background:#fff; border:1px solid #e5e7eb;
                        border-radius:6px; box-shadow:0 4px 12px rgba(0,0,0,.08);
                        width:340px; max-width:90vw; padding:10px 0; z-index:31; }
      .nav-news.open .nav-news-panel { display:block; }
      a.news-section { display:block; padding:8px 14px; text-decoration:none;
                       color:inherit; transition:background-color .12s; border-radius:0; }
      a.news-section:hover { background:#fef2f2; }
      .news-section + .news-section { border-top:1px solid #f3f4f6; }
      .news-section-title { font-size:11px; color:#6b7280; font-weight:600;
                             margin-bottom:6px; letter-spacing:0.05em; }
      a.news-section:hover .news-section-title { color:#dc2626; }
      .news-section-body { font-size:12px; color:#111827; line-height:1.55; }
      .news-section-body .news-item { padding:3px 0; }
      .news-section-body .news-item .date { color:#9ca3af; font-size:10px;
                                              font-family:ui-monospace,monospace; margin-right:6px; }
      .news-section-body .empty { color:#9ca3af; font-size:11px; }
      /* 本人へのお知らせ: 見出しはマイページへのリンク、順位・Lv の行もマイページへ。二つ名の行は押すと一覧が開く (js/my_notice.js) */
      .news-section-me { padding:8px 14px; }
      .news-section-me a.news-section-title { display:block; color:#047857; text-decoration:none; }
      .news-section-me a.news-section-title:hover { text-decoration:underline; }
      .news-section-me a.news-item { display:block; color:inherit; text-decoration:none; }
      .news-section-me a.news-item:hover { color:#047857; text-decoration:underline; }
      /* 本人へのお知らせの帯 (トップ・自分のプレイヤーページ。トップの速報・通知の帯と同じ形、js/my_notice.js) */
      .my-notice { display:flex; align-items:center; gap:8px; padding:4px 0 4px 10px; border-radius:6px;
                   background:#ecfdf5; border:1px solid #d1fae5; color:#065f46; font-size:12px; line-height:1.4; }
      .my-notice .label { flex:none; padding:2px 8px; border-radius:4px; background:#d1fae5; color:#047857;
                          font-weight:600; font-size:11px; white-space:nowrap; }
      .my-notice .my-notice-items { flex:1; min-width:0; display:flex; flex-wrap:wrap; gap:2px 14px; }
      .my-notice a.my-notice-item { color:#065f46; text-decoration:none; }
      .my-notice a.my-notice-item:hover { text-decoration:underline; }
      .my-notice .my-notice-item { color:#065f46; }
      .my-notice .my-notice-item.lv { font-weight:600; }
      .my-notice .d { white-space:nowrap; font-weight:600; }
      /* 参加中・結果報告の帯 (赤)。トップと自分のプレイヤーページで同じ色 (2026-11-04 に index.html から移した) */
      .my-notice.live-notice { background:#fef2f2; border-color:#fecaca; color:#991b1b; }
      .my-notice.live-notice .label { background:#dc2626; color:#fff; }
      .my-notice.live-notice a.my-notice-item, .my-notice.live-notice .my-notice-item { color:#991b1b; }
      /* 二つ名を N 件入手 ▼ (帯とベルで共通)。押すと新しく入手した二つ名が下に並ぶ */
      .my-notice-titles-toggle { font:inherit; color:inherit; background:none; border:0; padding:0; cursor:pointer; text-align:left; }
      .my-notice-titles-toggle:hover { text-decoration:underline; }
      .my-notice-titles-toggle .caret { display:inline-block; margin-left:4px; font-size:9px; opacity:.8; transition:transform .12s; }
      .my-notice-titles-toggle[aria-expanded="true"] .caret { transform:rotate(180deg); }
      .my-notice-titles-list { display:block; margin:4px 0 2px; }
      .my-notice-titles-list[hidden] { display:none; }
      .my-notice-titles-list ul { margin:0; padding:0 0 0 1.2em; }
      .my-notice-titles-list li { padding:1px 0; }
      .my-notice-titles-list .part { font-size:10px; color:#6b7280; }
      .my-notice-titles-list .empty { color:#9ca3af; }
      .my-notice-titles-edit { display:inline-block; margin-top:3px; font-size:11px; color:#047857; }
      .my-notice .my-notice-item.titles:has([aria-expanded="true"]) { flex-basis:100%; }   /* 開いたら一覧の分だけ 1 行使う */
      /* × は速報・通知の帯 (index.html .news-ticker .ticker-close) と同じ位置・形 (右端 44px の真ん中、× を中心にした丸い背景) */
      .my-notice .ticker-close { flex:none; align-self:stretch; position:relative; z-index:1; width:44px; min-height:26px; margin:-4px 0;
                                 border:none; background:transparent; color:#059669; padding:0; cursor:pointer;
                                 font-size:16px; line-height:1; display:flex; align-items:center; justify-content:center; }
      .my-notice .ticker-close::before { content:''; position:absolute; left:50%; top:50%; transform:translate(-50%,-50%);
                                         width:26px; height:26px; border-radius:13px; background:rgba(255,255,255,0.6); z-index:-1; }
      .my-notice .ticker-close:hover::before { background:#fff; }
      .my-notice .ticker-close:hover { color:#047857; }
      a.news-section-foot { display:block; padding:8px 14px; border-top:1px solid #f3f4f6;
                            text-align:right; text-decoration:none; color:#dc2626;
                            font-size:11px; transition:background-color .12s; }
      a.news-section-foot:hover { background:#fef2f2; text-decoration:underline; }
      @media (max-width:720px) {
        .nav { padding:4px 12px; gap:8px; flex-wrap:wrap; }
        .nav .brand { font-size:14px; margin-right:8px; }
        .nav .brand a { font-size:14px; }
        .nav a, .nav-trigger, .nav-user .nav-menu button { padding:3px 6px; font-size:12px; }   /* メニューのボタン (ログイン・ログアウト) もリンクと同じ */
        .nav-user-name { padding:4px 6px; font-size:12px; }
        /* 2 行目 = バージョン行 (meta) と言語 / 地域ピル。1 行目はブランドとメニューだけ */
        .nav-tail { display:flex; flex-basis:100%; align-items:center; gap:6px; }
        .nav .meta { width:auto; flex:1 1 auto; margin-left:0; font-size:10px; }
        .nav-lang, .nav-region { margin-left:0; }
        /* ピルはバージョン行の文字 (10px × 1.2 = 12px) と同じ高さに収める (枠線 1px ×2 込み) → 行の高さは元のまま */
        .nav .nav-lang > a, .nav .nav-lang > span, .nav .nav-region a { padding:0 5px; font-size:10px; line-height:10px; }
        .nav-lang .lang-full { display:none; }
        .nav-lang .lang-short { display:inline; }
        .nav-menu { min-width:160px; }
        /* News panel: 画面右上に固定し viewport からはみ出さないように.
           top は開くときに JS がアイコンの実測位置へ寄せる (placePanel)。
           ここの値はその前の 1 フレーム用。 */
        .nav-news-panel { position:fixed; top:calc(var(--nav-height) + 2px);
                          right:8px; left:auto;
                          width:auto; max-width:calc(100vw - 16px); }
        /* 選手メニューも同じ扱い. nav が 2 行に折り返しても被らないよう、
           実測した nav の高さ (--nav-height) の下に出す. */
        .nav-user .nav-menu { position:fixed; top:calc(var(--nav-height) + 2px);
                              right:8px; left:auto; max-width:calc(100vw - 16px); }
      }
      @media (max-width:380px) {
        .nav .brand, .nav .brand a { font-size:13px; }
        .nav a, .nav-trigger, .nav-user .nav-menu button { font-size:11px; }
        .nav-user-name { font-size:11px; }
      }
    `;
    document.head.appendChild(style);
  }

  // Inject HTML as direct child of body (= sticky に必要な full-height 親).
  // #nav-root placeholder があれば nav 要素で REPLACE (= 中に入れず置換).
  // host の中に入れると host = nav の高さしか無くなり sticky の親がスクロール
  // 空間を持たないため、scroll 時に nav 含めて画面外に出てしまう.
  function inject() {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    const navEl = tmp.firstElementChild;
    if (!navEl) return;
    const host = document.getElementById('nav-root');
    if (host && host.parentNode) {
      host.parentNode.replaceChild(navEl, host);
    } else {
      document.body.insertBefore(navEl, document.body.firstChild);
    }
    mountBrandLogo(navEl);
    measureNavHeight(navEl);
    renderAccount();
  }

  // ── アカウントメニュー (人型アイコン) ──
  //   ログアウト中: キャラ投票 / (線) start.gg でログイン
  //   ログイン中:   人型が塗りつぶしになり、名前 (見出し)・マイページ・カードを編集・キャラ投票・ログアウト
  //   ログインできない場所 (API の無い ConoHa のプレビュー) では「ログイン」を出さない
  const USER_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
  const USER_SVG_IN = USER_SVG.replace('fill="none"', 'fill="currentColor"');   // ログイン中: 同じ人型を塗りつぶし
  function renderAccount() {
    const menu = document.getElementById('__nav_user_menu');
    const trigger = document.querySelector('.nav-user-trigger');
    if (!menu || !trigger) return;
    // ログインの部品が読めない環境 (テストの vm など) ではログアウト中の表示にする
    const sess = SpspLogin ? SpspLogin.session() : null;
    const cls = (/** @type {string} */ k) => (cur === k ? ' class="current"' : '');
    const vote = `<a href="${assetPrefix}${pageHref('vote.html')}"${cls('vote')} role="menuitem">${t('nav.user.vote')}</a>`;
    trigger.classList.remove('has-report');
    if (!sess) {
      renderMyNotice(null);
      trigger.innerHTML = `<span class="nav-user-icon">${USER_SVG}</span>`;
      menu.innerHTML = vote + (SpspLogin && SpspLogin.apiAvailable() ? `<button type="button" class="nav-login" role="menuitem">${t('nav.user.login')}</button>` : '');   // ログインはログアウトと同じく一番下
      return;
    }
    const name = sess.user.gamerTag || sess.user.slug || String(sess.user.id);
    const uid = encodeURIComponent(String(sess.user.id));
    trigger.innerHTML = `<span class="nav-user-icon">${USER_SVG_IN}</span>`;
    menu.innerHTML = `<div class="nav-user-name">${escHTML(name)}</div>` +
      `<a href="${prefix}${pageHref('me.html')}" role="menuitem">${t('nav.user.mypage')}</a>` +   // 自分のプレイヤーページへの共通リンク
      `<a class="nav-user-card" href="${prefix}${pageHref('p/edit.html')}?uid=${uid}" role="menuitem">${t('nav.user.card_edit')}</a>` +
      vote +
      `<button type="button" class="nav-logout" role="menuitem">${t('nav.user.logout')}</button>`;
    // プロフィール編集 (スマッチのレートを出すか、など。p_profile.js): スマッチとの連携が動き出してから、カードを編集の下に出す
    if (SpspLogin && SpspLogin.smatchReady) {
      const myId0 = String(sess.user.id);
      SpspLogin.smatchReady().then((/** @type {boolean} */ ready) => {
        const now = SpspLogin && SpspLogin.session();
        if (!ready || !now || String(now.user.id) !== myId0 || menu.querySelector('.nav-user-profile')) return;
        const card = menu.querySelector('.nav-user-card');
        if (card) card.insertAdjacentHTML('afterend', `<a class="nav-user-profile" href="${prefix}${pageHref('p/profile.html')}?uid=${uid}" role="menuitem">${t('nav.user.profile_edit')}</a>`);
      }).catch(() => {});
    }
    // 開催中の大会: 名前の下 (マイページの上) に「結果報告: 大会」(受付中のもの) と「参加中: 大会」(それ以外)。押すと報告ページ / 自分の速報
    renderMyEvents(menu, String(sess.user.id));
    // 新しい二つ名があれば: アイコンに赤い点、メニューの先頭 (名前の下) に「新しい二つ名」(押すとカードの編集へ。見たら消える)
    trigger.classList.remove('has-new');
    if (SpspMyNotice) {
      const myId = String(sess.user.id);
      const titlesP = SpspMyNotice.titlesNew(myId);   // 二つ名の無い地域 (北米) では読まずに 0 (順位・Lv のお知らせは出す)
      titlesP.then(n => {
        const now = SpspLogin && SpspLogin.session();
        if (!now || String(now.user.id) !== myId) return;
        renderMyNotice(myId, n);
        if (!n) return;
        trigger.classList.add('has-new');
        const head = menu.querySelector('.nav-user-name');
        if (head && !menu.querySelector('.nav-user-new')) {
          head.insertAdjacentHTML('afterend', `<a class="nav-user-new" href="${prefix}${pageHref('p/edit.html')}?uid=${uid}" role="menuitem">${t('nav.user.new_titles', { n })}</a>`);
        }
      }).catch(() => {});
    }
  }
  // 結果報告のお知らせを読み直したら (受付の開始時刻など、js/report_notice.js) 描き直す (2026-11-10)
  /** @type {{ menu: HTMLElement, myId: string } | null} */
  var myEventsArgs = null;   // var: リスナーより先に renderMyEvents が呼ばれても良いように
  if (typeof window !== 'undefined') window.addEventListener('spsp:report-notice', () => {
    if (!myEventsArgs) return;
    const { menu, myId } = myEventsArgs;
    menu.querySelectorAll('.nav-user-ev').forEach((x) => x.remove());
    const tr = document.querySelector('.nav-user-trigger'); if (tr) tr.classList.remove('has-report');
    renderMyEvents(menu, myId);
  });
  /** @param {HTMLElement} menu @param {string} myId */
  function renderMyEvents(menu, myId) {
    if (!SpspReportNotice || !SpspLiveRoot) return;
    myEventsArgs = { menu, myId };
    Promise.all([SpspReportNotice.items().catch(() => ({ events: [], conflicts: [], admin: [] })), SpspLiveRoot.myEvents(myId).catch(() => [])]).then(([rep, live]) => {
      const now = SpspLogin && SpspLogin.session();
      if (!now || String(now.user.id) !== myId || menu.querySelector('.nav-user-ev')) return;
      const repIds = new Set(rep.events.filter((/** @type {any} */ e) => e.event_id != null).map((/** @type {any} */ e) => String(e.event_id)));
      const adm = /** @type {any[]} */ (rep.admin || []);
      const links = rep.events.map((/** @type {any} */ e) => `<a class="nav-user-ev" href="${escHTML(SpspReportNotice.hrefOf(e))}" role="menuitem">${escHTML(t('nav.user.report_ev', { name: e.name || '' }))}</a>`)
        .concat(live.filter((/** @type {any} */ e) => !repIds.has(e.event_id))
          .map((/** @type {any} */ e) => `<a class="nav-user-ev" href="${escHTML(e.href)}" role="menuitem">${escHTML(t('nav.user.live_ev', { name: e.name }))}</a>`))
        // 運営・報告管理者の受付: 運営の画面へ (2026-11-04)
        .concat(adm.map((/** @type {any} */ a) => `<a class="nav-user-ev" href="${escHTML(SpspReportNotice.adminHrefOf(a))}" role="menuitem">${escHTML(t('nav.user.report_admin', { name: a.name || '' }))}</a>`));
      if (!links.length) return;
      // 結果報告を受付中の大会があれば人型の左上に赤い星 (二つ名の右上の点とは別の印)
      if (rep.events.length) { const tr = document.querySelector('.nav-user-trigger'); if (tr) tr.classList.add('has-report'); }
      const mypage = menu.querySelector('a[href$="' + pageHref('me.html') + '"]');
      if (mypage) mypage.insertAdjacentHTML('beforebegin', links.join(''));
    }).catch(() => {});
  }
  // ベルの一番上に本人へのお知らせ (順位・Lv が上がった、二つ名を入手。押すとマイページ) と、ベルに印
  /** @type {{uid: string, n: number} | null} */
  var myNoticeArgs = null;   // var: renderAccount から先に呼ばれても良いように
  /** @param {string | null} myId @param {number} [n] */
  function renderMyNotice(myId, n) {
    const sec = document.getElementById('__nav_news_me_section');
    const body = document.getElementById('__nav_news_me');
    const bell = document.querySelector('.nav-news-bell');
    myNoticeArgs = myId ? { uid: myId, n: n || 0 } : null;
    const list = (SpspMyNotice && myId) ? SpspMyNotice.items(myId, n) : [];
    if (sec && body) {
      const me = `${prefix}${pageHref('me.html')}`;
      body.innerHTML = list.map(it => it.kind === 'titles'
        ? `<div class="news-item">${SpspMyNotice.itemHTML(it)}</div>`
        : `<a class="news-item" href="${me}">${SpspMyNotice.text(it)}</a>`).join('');
      if (myId) SpspMyNotice.bindTitles(body, myId, `${prefix}${pageHref('p/edit.html')}?uid=${encodeURIComponent(myId)}`);
      sec.style.display = list.length ? '' : 'none';
    }
    if (bell) bell.classList.toggle('has-me', list.length > 0);
  }
  // ページ側 (トップ・プレイヤーページ) が順位を記録した・× で閉じたときに付け直す
  /** @type {any} */ (window).SPSPMyNoticeChanged = () => { if (myNoticeArgs) renderMyNotice(myNoticeArgs.uid, myNoticeArgs.n); };
  if (SpspLogin) {
    SpspLogin.onChange(renderAccount);
    SpspLogin.verify().then(renderAccount).catch(() => {});
  }
  document.addEventListener('click', (e) => {
    const el = /** @type {Element} */ (e.target);
    const login = el.closest && el.closest('.nav-login');
    if (login && SpspLogin) {
      /** @type {HTMLButtonElement} */ (login).disabled = true;
      SpspLogin.startLogin().then(ok => { if (!ok) /** @type {HTMLButtonElement} */ (login).disabled = false; });
      return;
    }
    if (el.closest && el.closest('.nav-logout') && SpspLogin) { SpspLogin.logout(); renderAccount(); }
  });

  // ブランド枠にロゴを組み立てる。logo.js は import で束ねてあるので通常は即 put()。無ければ (古い読み方) 動的に読む。
  // 旧:
  // 読めたら組む / 読めなければ従来どおり文字で出す (ヘッダーが空欄になるより良い)。
  function mountBrandLogo(navEl) {
    const slot = (navEl || document).querySelector('.spsp-brand-mark');
    if (!slot) return;
    const put = () => {
      if (SPSPLogo) {
        SPSPLogo.mountHeader(slot);
        // 「読み込み中…」と書いてある枠をロゴに差し替える (各ページ共通)
        SPSPLogo.autoInline();
      } else {
        slot.textContent = 'SPSP';
      }
    };
    if (SPSPLogo) { put(); return; }
    const sc = document.createElement('script');
    sc.src = assetPrefix + 'logo.js';
    sc.onload = put;
    sc.onerror = () => { slot.textContent = 'SPSP'; };
    document.head.appendChild(sc);
  }
  // nav 高さを CSS 変数 (--nav-height) として設定. sticky thead が nav の下に
  // ぴったり収まるよう、ranking-table.css 等で `top: var(--nav-height)` を参照可能.
  // mobile で wrap して 2 行になったり, news ticker で増減した場合にも追従.
  function measureNavHeight(navEl) {
    if (!navEl) navEl = document.querySelector('.nav');
    if (!navEl) return;
    const apply = () => {
      const h = Math.round(navEl.getBoundingClientRect().height);
      if (h > 0) document.documentElement.style.setProperty('--nav-height', `${h}px`);
    };
    apply();
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(apply);
      ro.observe(navEl);
    } else {
      window.addEventListener('resize', apply);
    }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inject);
  } else {
    inject();
  }

  // Load news.json into news dropdown
  function escHTML(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  const LS_OPENED = 'spsp_news_last_opened';
  let __latestNewsTs = 0;  // 直近 fetch で観測した最新 entry ts. refresh 時に再評価.
  function readTs() {
    const keys = [LS_OPENED, 'spsp_ticker_dismissed_news-ticker-auto', 'spsp_ticker_dismissed_news-ticker-ann'];
    let m = 0;
    for (const k of keys) {
      try { m = Math.max(m, parseInt(localStorage.getItem(k) || '0', 10) || 0); } catch (e) {}
    }
    return m;
  }
  function refreshUnreadBadge() {
    const bell = document.querySelector('.nav-news-bell');
    if (!bell) return;
    if (__latestNewsTs > readTs()) bell.classList.add('has-unread');
    else bell.classList.remove('has-unread');
  }
  function markNewsOpened() {
    try { localStorage.setItem(LS_OPENED, String(Date.now())); } catch (e) {}
    refreshUnreadBadge();
  }
  // index.html の ticker × からも呼べるよう公開.
  window.SPSPNews = { refreshUnreadBadge };
  function loadNews() {
    const elT = document.getElementById('__nav_news_today');
    const elA = document.getElementById('__nav_news_announce');
    const secT = document.getElementById('__nav_news_today_section');
    const secA = document.getElementById('__nav_news_announce_section');
    if (!elT || !elA) return;
    // 表示期間: 投稿時刻から n.days 日 (省略時 1 日) 経過するまで.
    const DAY_MS = 24 * 60 * 60 * 1000;
    const nowMs = Date.now();
    const entryTs = (n) => {
      if (n.datetime) { const t = new Date(n.datetime).getTime(); return isNaN(t) ? 0 : t; }
      if (n.date) {
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(n.date);
        if (m) return new Date(+m[1], +m[2]-1, +m[3]).getTime();
      }
      return 0;
    };
    const entryWindowMs = (n) => Math.max(1, Number(n.days) || 1) * DAY_MS;
    const withinWindow = (n) => { const t = entryTs(n); return t > 0 && (nowMs - t) <= entryWindowMs(n); };
    fetch(assetPrefix + 'news.json').then(r => r.json()).then(data => {   // お知らせはフロント (spsp-web の site/news.json) が持ち、サイトと一緒に配信する (2026-09-29)
      const today = (data.auto_news || []).filter(withinWindow);
      const ann = (data.announcements || []).filter(withinWindow);
      // 空セクションは非表示 (= ない時は出さない)
      if (today.length) {
        elT.innerHTML = today.map(n => `<div class="news-item"><span class="date">${escHTML(n.date)}</span>${escHTML(n.title)}</div>`).join('');
        if (secT) secT.style.display = '';
      } else {
        if (secT) secT.style.display = 'none';
      }
      if (ann.length) {
        elA.innerHTML = ann.map(n => `<div class="news-item"><span class="date">${escHTML(n.date)}</span>${escHTML(n.title)}</div>`).join('');
        if (secA) secA.style.display = '';
      } else {
        if (secA) secA.style.display = 'none';
      }
      // 未読判定: 24h 以内 entry の最新 ts > 既読 ts なら赤丸表示.
      // 既読 ts = max(news 開いた時刻, ticker × タップ時刻 auto/ann).
      // entryTs は now で clamp (= future 予約 entry も「現在発信」扱いで既読化できるように).
      __latestNewsTs = Math.max(0, ...today.concat(ann).map(n => Math.min(entryTs(n), nowMs)));
      refreshUnreadBadge();
    }).catch(() => {
      if (secT) secT.style.display = 'none';
      if (secA) secA.style.display = 'none';
    });
    // /news/ ページに居る場合は到達時点で既読扱い.
    if (cur === 'news') markNewsOpened();
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadNews);
  } else {
    setTimeout(loadNews, 0);
  }

  // 全ページ共通の meta 表示 (= "最終更新 YYYY-MM-DD HH:MM · vXXX") を nav の右側に出す.
  // 個別ページが上書き設定する場合もあるため、すでに textContent があれば触らない.
  function populateMetaInfo() {
    const navMeta = document.getElementById('meta-info');
    if (!navMeta || navMeta.textContent.trim()) return;
    const SITE_VERSION_FULL = '__SITE_VERSION__';
    const versionShort = SITE_VERSION_FULL.split(' · ')[0] || SITE_VERSION_FULL;
    // versionShort が "__SITE_VERSION__" のまま (= ローカル未 stamp) なら version 部分省略.
    const isStamped = !versionShort.includes('SITE_VERSION');
    // meta.json はデータの置き場 (config.dataRoot = data.spsp.games など。無ければサイトのルート)
    fetch((S.data != null ? S.data : assetPrefix) + 'meta.json').then(r => r.ok ? r.json() : null).then(meta => {
      if (!meta) {
        if (isStamped) navMeta.textContent = versionShort;
        return;
      }
      const genTime = String(meta.generated_at || meta.eval_date || '').split('.')[0].replace('T', ' ');
      navMeta.textContent = isStamped ? t('nav.meta.updated_version', { time: genTime, version: versionShort }) : t('nav.meta.updated', { time: genTime });
    }).catch(() => {
      if (isStamped) navMeta.textContent = versionShort;
    });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', populateMetaInfo);
  } else {
    setTimeout(populateMetaInfo, 0);
  }

  // ── アイコンのメニュー (お知らせ / 選手向け) の位置合わせ ──
  //
  // この 2 つは幅が広くて右端にあるため、狭い画面では CSS で position:fixed に
  // している。ただし CSS だけだと上端を「nav 全体の下」にしか揃えられず、
  // モバイルでは meta 行が折り返して nav が 2 行になるので、アイコンから
  // 離れた低い位置に出てしまう。開くときにアイコンの実測位置へ寄せる。
  //
  // 対象はこの 2 つだけ (= CSS で fixed にしているもの)。ほかのメニューは
  // absolute のままで、もともとボタンの真下に出ている。
  const NARROW_PX = 720;   // nav.js の @media (max-width:720px) と同じ値にすること
  const ICON_DROPDOWNS = '.nav-news, .nav-user';

  function panelOf(drop) {
    return drop.querySelector('.nav-menu, .nav-news-panel');
  }
  function resetPlacement(drop) {
    const panel = drop.matches(ICON_DROPDOWNS) ? panelOf(drop) : null;
    if (!panel) return;
    panel.style.top = '';
    panel.style.left = '';
    panel.style.right = '';
  }
  function placePanel(drop) {
    if (!drop.matches(ICON_DROPDOWNS)) return;
    const panel = panelOf(drop);
    const trigger = drop.querySelector('.nav-trigger');
    if (!panel || !trigger) return;
    resetPlacement(drop);
    if (window.innerWidth > NARROW_PX) return;   // 広い画面は CSS (absolute) のまま
    const t = trigger.getBoundingClientRect();
    if (!t.height) return;                       // 測れないなら CSS に任せる
    panel.style.top = Math.round(t.bottom + 4) + 'px';
    // まずアイコンの右端に揃え、画面右からはみ出さないところまで戻す
    panel.style.right = Math.max(8, Math.round(window.innerWidth - t.right)) + 'px';
    // 幅が広くて左にはみ出すなら、右揃えをやめて左端に寄せる
    if (panel.getBoundingClientRect().left < 8) {
      panel.style.right = 'auto';
      panel.style.left = '8px';
    }
  }
  // 画面幅が変わったら開いているものを測り直す (= 回転・URL バーの伸縮)
  window.addEventListener('resize', () => {
    document.querySelectorAll('.nav-dropdown.open').forEach(placePanel);
  });

  // 言語切替のリンクは、押した時点の URL から作り直す (ページが描画後に URL を書き換えることがある: ?pref=東京都 → ?pref=tokyo など)
  /** @param {Event} e */
  const refreshLangHref = (e) => {
    const a = /** @type {Element | null} */ (e.target instanceof Element ? e.target.closest('.nav-lang a[hreflang]') : null);
    if (!a) return;
    const u = new URL(location.href);
    u.searchParams.set('lang', a.getAttribute('hreflang') || '');
    a.setAttribute('href', u.pathname + u.search + u.hash);
  };
  for (const ev of ['pointerdown', 'focusin', 'click']) document.addEventListener(ev, refreshLangHref, true);

  // Click-to-toggle dropdown (mobile-friendly).
  document.addEventListener('click', (e) => {
    const target = /** @type {Element} */ (e.target);
    const trigger = target.closest('.nav-trigger');
    if (trigger) {
      const drop = /** @type {Element} */ (trigger.closest('.nav-dropdown'));   // .nav-trigger は必ず .nav-dropdown の中

      const wasOpen = drop.classList.contains('open');
      document.querySelectorAll('.nav-dropdown.open').forEach(d => {
        d.classList.remove('open');
        resetPlacement(d);
        const t = d.querySelector('.nav-trigger');
        if (t) t.setAttribute('aria-expanded', 'false');
      });
      if (!wasOpen) {
        drop.classList.add('open');
        trigger.setAttribute('aria-expanded', 'true');
        placePanel(drop);
        if (drop.classList.contains('nav-news')) markNewsOpened();
      }
      e.stopPropagation();
      return;
    }
    if (!target.closest('.nav-menu') && !target.closest('.nav-news-panel')) {
      document.querySelectorAll('.nav-dropdown.open').forEach(d => {
        d.classList.remove('open');
        resetPlacement(d);
        const t = d.querySelector('.nav-trigger');
        if (t) t.setAttribute('aria-expanded', 'false');
      });
    }
  });
})();

export const SPSPTrackPage = window.SPSPTrackPage;   // GA の仮想 pageview (動的ページが読み込み後に呼ぶ)
export const SPSPNews = window.SPSPNews;
export default { SPSPTrackPage, SPSPNews };

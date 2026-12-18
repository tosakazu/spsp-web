/**
 * 設定値 (gas/config.gs の移植)。
 *
 * 秘匿値 (client secret / 署名鍵) はコードに書かない。Worker の secret
 * (`wrangler secret put`) から env 経由で読む (INV-3)。
 * 値そのものはログにもレスポンスにも出さない。
 */

/** Worker の env (wrangler.toml の [vars] / secrets / bindings)。 */
export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  // [vars]
  STARTGG_CLIENT_ID?: string;
  REDIRECT_URI?: string;
  /** Challonge OAuth の戻り先 (Challonge のアプリに登録したもの)。本番 / preview で違う */
  CHALLONGE_REDIRECT_URI?: string;
  DATA_ORIGIN?: string;
  SITE_PREFIX?: string;
  TS_OFFSET?: string;
  SESSION_TTL_MS?: string;
  STATE_TTL_MS?: string;
  /** サイトの CSP: "report-only" (Content-Security-Policy-Report-Only) / "enforce" (Content-Security-Policy) / 未設定 (付けない) */
  CSP_MODE?: string;
  /** 投票の資格判定を免除するテスト用 uid (カンマ区切り)。免除された投票は status='debug' で保存し、集計しない。 */
  VOTE_TESTER_UIDS?: string;
  /** "1" のとき (preview だけ)、カードの設定をログインなしで誰の分でも書ける (見た目の確認用)。本番には置かない */
  CARD_OPEN_EDIT?: string;
  /** "1" のとき (preview だけ)、選手のデータに大会シールが無ければ、サイトに置いたプレビュー用の判定 (data/stickers_preview/) で確かめる */
  CARD_STICKERS_PREVIEW?: string;
  // secrets
  STARTGG_CLIENT_SECRET?: string;
  SESSION_SECRET?: string;
  EXPORT_KEY?: string;
  /** 下位クラスの取得側 (smash_database) が class_done で送る鍵。取得側の secret と同じ値を入れる */
  CLASS_DONE_KEY?: string;
  /** Challonge OAuth アプリ (下位クラスを TO の Challonge アカウントで作る) */
  CHALLONGE_CLIENT_ID?: string;
  CHALLONGE_CLIENT_SECRET?: string;
  /**
   * 追加の Challonge アプリ (回数の上限がアプリごとなので、大会ごとに使い分ける)。番号 n = 1〜CHALLONGE_APPS_MAX-1:
   * secret CHALLONGE_CLIENT_ID_<n> / CHALLONGE_CLIENT_SECRET_<n> (両方ある番号だけ使う。Env には名前を並べず configFromEnv が読む)。
   * どのアプリも戻り先は CHALLONGE_REDIRECT_URI。
   * CHALLONGE_NEW_APPS ([vars]、任意): 新しい大会に割り当ててよい番号 (カンマ区切り、例 "1,2,3")。無ければ全部。
   * 外した番号も、そのアプリで作った下位クラスの操作 (削除・結果報告) とログインには使える
   */
  CHALLONGE_NEW_APPS?: string;
  /** 毎日の「持っている二つ名」の記録 (title_sync) の鍵 */
  TITLE_SYNC_KEY?: string;
  /** スマッチとの連携 (api/smatch.ts)。URL は [vars]、トークン 2 つは secret。EXPORT_TOKENS はカンマ区切り (入れ替えの間は新旧 2 本) */
  SMATCH_IMPORT_URL?: string;
  SMATCH_IMPORT_TOKEN?: string;
  SMATCH_EXPORT_TOKENS?: string;
  /** Hivee (hivee.jp) が SPSP の一覧を読むトークン (カンマ区切り、docs/hivee_partner.md) */
  HIVEE_EXPORT_TOKENS?: string;
  /** 結果報告の運営への通知 (Web Push) の VAPID 鍵 (worker/scripts/gen_vapid.mjs で作る)。公開鍵は secret でなくてよいが、対で入れる */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /** トーナメントシミュレーションが start.gg の公開データ (フェーズの構造) を読むトークン (2026-11-05)。無ければ画面がログインのトークンで読む */
  STARTGG_PUBLIC_TOKEN?: string;
  /** VAPID の連絡先 (mailto: か https:)。[vars] */
  VAPID_SUBJECT?: string;
  /** MiluRank が start.gg の配信台と試合を読むトークン (secret)。無ければ STARTGG_PUBLIC_TOKEN */
  MILU_STARTGG_TOKEN?: string;
  /** MiluRank の運営 (start.gg のユーザー ID、カンマ区切り)。[vars] */
  MILU_ADMIN_UIDS?: string;
}

/** developer.start.gg/docs/oauth/ の記載どおり。authorize 側は api. が付かない点に注意。 */
export const TOKEN_URL = 'https://api.start.gg/oauth/access_token';
/** アクセストークンの延長 (refresh token。本文は token 交換と同じ形で grant_type=refresh_token) */
export const REFRESH_URL = 'https://api.start.gg/oauth/refresh';
export const AUTHORIZE_URL = 'https://start.gg/oauth/authorize';
export const GQL_URL = 'https://api.start.gg/gql/alpha';

/** 認可リクエストと token 交換で同じ値を送る必要がある。 */
export const SCOPE = 'user.identity';
/** 大会運営用のログイン (flow 'manager'、シード作成・下位クラス作成で API キーの代わり)。自分が管理する大会のシード・トーナメント設定と、
 *  試合の報告 (2026-11-17: 結果報告の受付を始める画面でこのログインを使い回せるように足した。report.ts の report_login_manager)。 */
export const MANAGER_SCOPE = 'user.identity tournament.manager tournament.reporter';
/** 試合結果の報告の受付 (flow 'reporter'、report.ts)。運営が大会ごとに 1 回許可する。自分が管理する大会の試合の報告だけ。 */
export const REPORTER_SCOPE = 'user.identity tournament.reporter';

/** 本文の長さ (UTF-16 code unit 数。クライアントの textarea maxlength と同じ数え方)。 */
export const BODY_MIN = 1;
export const BODY_MAX = 1000;

/** スパム制御。 */
export const RATE_MIN_INTERVAL_MS = 60 * 1000; // 同一ユーザーの連投間隔
export const RATE_MAX_PER_DAY = 10;            // 同一ユーザーの当日投稿数

/** プレイヤーカードの設定 (action card_put)。編集画面の「適用」を何度か押す程度は通す。 */
export const CARD_RATE_MIN_INTERVAL_MS = 2 * 1000;  // 同一ユーザーの書き込み間隔 (適用 → 戻る → すぐ直して適用、を通す)
export const CARD_RATE_MAX_PER_DAY = 300;           // 同一ユーザーの当日書き込み数
/** 下位クラスの登録 (action class_register、docs/class_bracket_design.md)。 */
export const CLASS_RATE_MIN_INTERVAL_MS = 10 * 1000; // 同じ TO の登録間隔
export const CLASS_RATE_MAX_PER_DAY = 50;            // 同じ TO の当日登録数
/** 大会運営ツールの使用記録 (action tool_log、tool_logs)。1 人 1 日の上限と detail (JSON) の長さ */
export const TOOL_LOG_MAX_PER_DAY = 300;
export const TOOL_LOG_DETAIL_MAX = 4000;
export const STARTGG_TIMEOUT_MS = 10 * 1000;         // start.gg GraphQL の応答待ち
export const CHALLONGE_TIMEOUT_MS = 15 * 1000;       // Challonge API の応答待ち (1 回ごと)
export const CLASS_MINE_DAYS = 60;                   // class_mine に出す期間
export const CLASS_MINE_MIN_INTERVAL_MS = 2 * 1000;  // class_mine の間隔 (同じ人)
export const CLASS_MINE_MAX_PER_DAY = 500;
export const CLASS_DELETE_MIN_INTERVAL_MS = 5 * 1000;
export const CLASS_DELETE_MAX_PER_DAY = 50;
export const CLASS_PARTICIPANTS_MIN = 2;
export const CLASS_PARTICIPANTS_MAX = 512;

/** 試合結果の報告 (report.ts)。送る間隔・1 日の数 (同じ人)・受付の期間 */
export const REPORT_MIN_INTERVAL_MS = 3 * 1000;
export const REPORT_MAX_PER_DAY = 300;
export const REPORT_ADMIN_MAX_PER_DAY = 2000;
/** 運営のログイン (report_login) のトークンを預かる長さ。受付を始めるまでの間だけ (始めたらイベントの受付に写す) */
export const REPORT_GRANT_MS = 12 * 3600 * 1000;
export const REPORT_MIN_OPEN_MS = 6 * 3600 * 1000;        // 受付は少なくともこれだけ開ける
export const REPORT_MAX_OPEN_MS = 8 * 24 * 3600 * 1000;   // 長くてもこれまで (大会が延びたら運営が受付し直す)
// Challonge の参加者・試合の写し (report_challonge.ts)。Challonge の API は使える回数が少ないので、読むのはこの間隔まで
export const REPORT_CH_PRESTART_MS = 2 * 60 * 1000;       // 始まる前 (試合が 0 件): 試合だけを読む間隔
export const REPORT_CH_DIRTY_MS = 20 * 1000;              // SPSP が書いた後、次の試合を読み直すまでにあける時間 (前に読んでから)
export const REPORT_CH_BASE_MS = 10 * 60 * 1000;          // 運営が Challonge で直接直したのに気づくための読み直し
export const REPORT_CH_EXT_MS = 2 * 60 * 1000;            //   気づいた後 REPORT_CH_EXT_WINDOW_MS の間はこの間隔
export const REPORT_CH_EXT_WINDOW_MS = 20 * 60 * 1000;
export const REPORT_CH_IDLE_AFTER_MS = 60 * 60 * 1000;    //   これだけ動きが無ければ REPORT_CH_IDLE_MS ごと
export const REPORT_CH_IDLE_MS = 30 * 60 * 1000;
export const REPORT_CH_DONE_STOP_MS = 2 * 3600 * 1000;    //   全試合が終わってこれだけ動きが無ければ読まない
export const REPORT_CH_STALE_STOP_MS = 6 * 3600 * 1000;   //   終わっていなくても、これだけ動きが無ければ読まない (運営の読み直しボタンでは読む)
export const REPORT_CH_FRESH_MS = 60 * 1000;              // 報告された試合が写しに無いときの読み直し
export const REPORT_CH_FORCE_MIN_MS = 30 * 1000;          // 運営の「Challonge から読み直す」
export const REPORT_CH_FAIL_MS = 60 * 1000;               // 読めなかった後に読みに行かない時間
export const REPORT_CH_LIMIT_MS = 15 * 60 * 1000;         //   429 (回数の上限) のとき

/** Challonge (OAuth と API v2.1)。scope は取得側 (smash_database、client credentials の application:manage) と
 *  確認済み: TO が SPSP のアプリ経由で作ったトーナメントは /v2.1/application/tournaments に出る (2026-10-01)。 */
// 許可画面は challonge.com で開く (api.challonge.com だと、ログインしていない人のログイン画面が {"error": "authentication required"} になって先へ進めない)
export const CHALLONGE_AUTHORIZE_URL = 'https://challonge.com/oauth/authorize';
export const CHALLONGE_TOKEN_URL = 'https://api.challonge.com/oauth/token';
export const CHALLONGE_API = 'https://api.challonge.com/v2.1';
/** Challonge アプリの数の上限 (番号 0〜9)。取得側 (smash_database の download-japan.yml) が渡す secret の数と合わせる */
export const CHALLONGE_APPS_MAX = 10;
/** 新しい大会に割り当てるアプリを選ぶとき、この日数の間に作った下位クラスの人数の合計が少ないアプリにする (回数の上限が 30 日あたりなので) */
export const CHALLONGE_APP_LOAD_DAYS = 30;
export const CHALLONGE_SCOPE = 'me tournaments:read tournaments:write participants:read participants:write matches:read matches:write application:organizer';
/** CSP の違反報告 (POST /api/csp-report)。 */
export const CSP_REPORT_MAX_KEYS = 500;              // まとめた組の数の上限 (超えた新しい組は捨てる)
export const CSP_REPORT_PER_IP_PER_MIN = 60;         // 同じ IP から 1 分に受ける報告の数 (isolate ごと)
export const CARD_TEMPLATES = ['standard'];          // テンプレートが増えたらここも増やす
export const CARD_COLORS = ['red', 'blue', 'green', 'purple', 'orange', 'teal', 'yellow', 'gray'];
export const CARD_ACH_MAX = 12;                      // 載せる実績の数
export const CARD_STICKER_MAX = 50;                  // 裏面に貼れるシールの数 (フロントの js/card_stickers.js MAX_STICKERS と同じ)
export const CARD_ACH_KEY_MAX = 300;                 // 実績の key 1 つの長さ (文字数)
export const TITLE_SYNC_MAX_ITEMS = 500;             // title_sync 1 回で受け付ける選手の数
export const TITLE_BITS_MAX_BYTES = 4096;            // 1 人分のビット列 (通し番号 32767 まで。今の一覧は 7076 まで)
export const TITLE_DRAWS_MAX = 1_000_000;            // 引いた回数 (n_pre / n_post) の上限
export const TITLE_EXPORT_MAX = 2000;                // title_export 1 回の件数

/** errors テーブル。無制限に伸ばさない。超えたら古い行から間引く。 */
export const ERRORS_MAX_ROWS = 3000;
export const ERRORS_TRIM_TO = 2000;
export const ERRLOG_NOTE_MAX = 200;

/**
 * ダブルメイン圏の判定閾値。players/<uid>.json の characters[].pct (使用率, 0..1) で、
 * トップとの差がこの値以内のキャラが 2 体以上いれば「どちらがメインか僅差」とみなす。
 * クライアント (site/js/post_config.js) / ビルド (spsp/char_vote.py) と同じ値にすること。
 */
export const DOUBLE_MAIN_PCT_GAP = 0.20;

/**
 * エクスポート鍵を STARTGG_CLIENT_SECRET から導出するときのラベル。
 * ビルド側 (spsp/cli/fetch_char_votes.py) が同じラベルで同じ値を導出する。
 */
export const EXPORT_KEY_LABEL = 'spsp:export_votes:v1';

/** セッショントークンの有効期間の既定 (180 日)。 */
export const SESSION_TTL_MS_DEFAULT = 180 * 24 * 3600 * 1000;
/**
 * 署名付き state の有効期間の既定 (30 分)。start.gg の画面で手間取る人がいて 5 分では切れていた (2026-09-30)。
 * state は署名つき・単回使用なので、延ばしても安全性はほぼ変わらない。
 */
export const STATE_TTL_MS_DEFAULT = 30 * 60 * 1000;

/** クライアントから受け付けるエラー種別。ここに無いものは記録しない (詰め込み防止)。 */
export const CLIENT_ERROR_KINDS: Record<string, 1> = {
  account_mismatch: 1,   // 選んだ選手と認証アカウントが違う (最頻)
  oauth_denied: 1,       // start.gg 側で許可しなかった
  oauth_error: 1,        // start.gg が error= を返した
  state_missing: 1,      // 照合情報がブラウザに残っていない
  state_mismatch: 1,     // 照合に失敗
  no_code: 1,            // code/state が返ってこなかった
  login_failed: 1,       // login が失敗 (server 側にも残るが経路確認用)
  network: 1,            // fetch 自体が失敗
  manager_failed: 1,     // 大会運営用の start.gg ログイン (manager_login) が失敗
  reporter_failed: 1,    // 試合結果の報告の受付 (report_enable) が失敗
  challonge_failed: 1,   // Challonge のログインが失敗
};

/** ハンドラが使う設定 (env から組み立てる。テストでは直接作る)。 */
export interface Config {
  clientId: string;
  redirectUri: string;
  /** 未設定なら undefined。使う直前に requireSecret() で例外にする。 */
  clientSecret?: string;
  sessionSecret?: string;
  exportKey?: string;
  classDoneKey?: string;
  challongeClientId?: string;
  challongeClientSecret?: string;
  challongeRedirectUri?: string;
  /** 追加の Challonge アプリ (番号 1〜)。番号 0 は challongeClientId / challongeClientSecret */
  challongeMoreApps?: ChallongeAppCfg[];
  /** 新しい大会に割り当ててよいアプリの番号 (未設定なら全部) */
  challongeNewApps?: number[];
  /** 二つ名の一覧の言語 (日本 ja / 北米 en)。SITE_PREFIX から決める */
  titleLang?: string;
  titleSyncKey?: string;
  /** Web Push の鍵 (未設定なら通知は出さない) */
  vapid?: { publicKey: string; privateKey: string; subject: string };
  /** start.gg の公開データを読むトークン (トーナメントシミュレーション)。無ければ undefined */
  publicToken?: string;
  sessionTtlMs: number;
  stateTtlMs: number;
  /** タイムスタンプの固定オフセット (分)。JST = 540。 */
  tsOffsetMin: number;
  /** 資格判定を免除するテスト用 uid (VOTE_TESTER_UIDS)。 */
  voteTesterUids?: string[];
  /** CARD_OPEN_EDIT="1" (preview だけ): card_put をログインなしで、リクエストの uid に書ける */
  cardOpenEdit?: boolean;
  /** CARD_STICKERS_PREVIEW="1" (preview だけ): シールの持ち物はプレビュー用の判定でも確かめる */
  stickersPreview?: boolean;
  /** スマッチとの連携。読みに行く URL とトークン、読みに来るスマッチのトークン (どれも無ければ連携は動かない) */
  smatchImportUrl?: string;
  smatchImportToken?: string;
  smatchExportTokens?: string[];
  hiveeExportTokens?: string[];
  miluToken?: string;
  miluAdmins?: string[];
}

function intOr(v: string | undefined, dflt: number): number {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) ? n : dflt;
}

/** "+09:00" → 540。読めなければ JST。 */
export function parseOffset(s: string | undefined): number {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(String(s || ''));
  if (!m) return 540;
  const min = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === '-' ? -min : min;
}

export function configFromEnv(env: Env): Config {
  return {
    clientId: String(env.STARTGG_CLIENT_ID || '582'),
    redirectUri: String(env.REDIRECT_URI || ''),
    clientSecret: env.STARTGG_CLIENT_SECRET || undefined,
    sessionSecret: env.SESSION_SECRET || undefined,
    exportKey: env.EXPORT_KEY || undefined,
    classDoneKey: env.CLASS_DONE_KEY || undefined,
    challongeClientId: env.CHALLONGE_CLIENT_ID || undefined,
    challongeClientSecret: env.CHALLONGE_CLIENT_SECRET || undefined,
    challongeRedirectUri: String(env.CHALLONGE_REDIRECT_URI || ''),
    challongeMoreApps: moreChallongeApps(env),
    challongeNewApps: parseAppList(env.CHALLONGE_NEW_APPS),
    titleSyncKey: env.TITLE_SYNC_KEY || undefined,
    vapid: env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
      ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: String(env.VAPID_SUBJECT || 'https://spsp.games/') } : undefined,
    publicToken: env.STARTGG_PUBLIC_TOKEN || undefined,
    titleLang: String(env.SITE_PREFIX || '/jp').replace(/\/+$/, '') === '/na' ? 'en' : 'ja',
    sessionTtlMs: intOr(env.SESSION_TTL_MS, SESSION_TTL_MS_DEFAULT),
    stateTtlMs: intOr(env.STATE_TTL_MS, STATE_TTL_MS_DEFAULT),
    tsOffsetMin: parseOffset(env.TS_OFFSET),
    voteTesterUids: String(env.VOTE_TESTER_UIDS || '').split(',').map((s) => s.trim()).filter(Boolean),
    cardOpenEdit: env.CARD_OPEN_EDIT === '1',
    stickersPreview: env.CARD_STICKERS_PREVIEW === '1',
    smatchImportUrl: /^https:\/\//.test(String(env.SMATCH_IMPORT_URL || '')) ? String(env.SMATCH_IMPORT_URL) : undefined,
    smatchImportToken: env.SMATCH_IMPORT_TOKEN || undefined,
    smatchExportTokens: String(env.SMATCH_EXPORT_TOKENS || '').split(',').map((s) => s.trim()).filter(Boolean),
    hiveeExportTokens: String(env.HIVEE_EXPORT_TOKENS || '').split(',').map((s) => s.trim()).filter(Boolean),
    miluToken: env.MILU_STARTGG_TOKEN || env.STARTGG_PUBLIC_TOKEN || undefined,
    miluAdmins: String(env.MILU_ADMIN_UIDS || '').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

/**
 * secret を取得する。未設定なら例外 (呼び出し側が internal で返す)。
 * GAS の requireProp_ に対応。値そのものはログにもレスポンスにも出さない。
 */
/** Challonge アプリ 1 つ (n = 番号。0 = 最初からあるもの) */
export interface ChallongeAppCfg { n: number; clientId: string; clientSecret: string }

/** 追加の Challonge アプリ: CHALLONGE_CLIENT_ID_<n> と CHALLONGE_CLIENT_SECRET_<n> が両方ある番号 (1〜) */
function moreChallongeApps(env: Env): ChallongeAppCfg[] {
  const e = env as unknown as Record<string, unknown>;
  const out: ChallongeAppCfg[] = [];
  for (let n = 1; n < CHALLONGE_APPS_MAX; n++) {
    const id = e['CHALLONGE_CLIENT_ID_' + n];
    const secret = e['CHALLONGE_CLIENT_SECRET_' + n];
    if (typeof id === 'string' && id && typeof secret === 'string' && secret) out.push({ n, clientId: id, clientSecret: secret });
  }
  return out;
}

/** "1,2,3" → [1, 2, 3] (番号でないものは捨てる)。空・未設定は undefined */
function parseAppList(s: string | undefined): number[] | undefined {
  const out = String(s || '').split(',').map((x) => x.trim()).filter((x) => /^\d{1,2}$/.test(x)).map(Number);
  return out.length ? out : undefined;
}

export function requireSecret(value: string | undefined, name: string): string {
  if (!value) throw new Error('secret not set: ' + name);
  return value;
}

/** client_id のプレースホルダ置き換え漏れを弾く (GAS の requireClientId_)。 */
export function requireClientId(cfg: Config): string {
  if (!cfg.clientId || cfg.clientId.indexOf('{{') === 0) {
    throw new Error('STARTGG_CLIENT_ID is not configured');
  }
  return cfg.clientId;
}

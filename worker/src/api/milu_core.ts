// Formulas and numbers come from docs/milurank_design.md §3, §5 and §6

export const MILU_START = 1500;
export const MILU_FLOOR = 1000;
export const MILU_MASTER = 2000;
// K caps how far one set moves a rating, S is rating points per logit of the hit chance (tuned in §5.5)
export const MILU_K = 40;
export const MILU_S = 2000;
export const MILU_WINDOW_MS = 180 * 1000;
export const MILU_DAY_GRANT = 1000;
export const MILU_BET_MIN = 10;
export const MILU_BET_MAX = 300;
export const MILU_FIRST_SEASON = 2027;
export const MILU_SEASON_MONTH = 4;

const JST_MS = 9 * 3600 * 1000;

export const sigmoid = (x: number): number => 1 / (1 + Math.exp(-x));

export function jstDay(ms: number): string {
  return new Date(ms + JST_MS).toISOString().slice(0, 10);
}

export function seasonOf(ms: number): string {
  const d = new Date(ms + JST_MS);
  const y = d.getUTCFullYear();
  return String(d.getUTCMonth() + 1 >= MILU_SEASON_MONTH ? y : y - 1);
}

export function prevSeason(season: string): string {
  return String(Number(season) - 1);
}

export function isPreseason(season: string): boolean {
  return Number(season) < MILU_FIRST_SEASON;
}

export type Tier = 'bronze' | 'silver' | 'gold' | 'platinum' | 'diamond' | 'master';

export function tierOf(rating: number): Tier {
  return rating >= 2000 ? 'master' : rating >= 1900 ? 'diamond' : rating >= 1800 ? 'platinum'
    : rating >= 1700 ? 'gold' : rating >= 1600 ? 'silver' : 'bronze';
}

export function titleShown(titleSeasons: string[], now: number): boolean {
  const cur = seasonOf(now);
  return titleSeasons.includes(cur) || titleSeasons.includes(prevSeason(cur));
}

export interface Pick { uid: string; rating: number; hit: boolean }
export interface RatingChange { uid: string; before: number; after: number; delta: number; hit: boolean }

// Q makes the deltas sum to zero. When every pick hits (or misses) it runs to the bound, so nobody moves
export function setDifficulty(picks: Pick[], S = MILU_S): number {
  let lo = -20000, hi = 20000;
  for (let i = 0; i < 80; i++) {
    const q = (lo + hi) / 2;
    let f = 0;
    for (const p of picks) f += (p.hit ? 1 : 0) - sigmoid((p.rating - q) / S);
    if (f > 0) hi = q; else lo = q;
  }
  return (lo + hi) / 2;
}

export function rateSet(picks: Pick[], K = MILU_K, S = MILU_S): RatingChange[] {
  if (picks.length < 2) return picks.map((p) => ({ uid: p.uid, before: p.rating, after: p.rating, delta: 0, hit: p.hit }));
  const q = setDifficulty(picks, S);
  return picks.map((p) => {
    const raw = K * ((p.hit ? 1 : 0) - sigmoid((p.rating - q) / S));
    const after = Math.max(MILU_FLOOR, p.rating + raw);
    const delta = Math.round((after - p.rating) * 1000) / 1000;
    return { uid: p.uid, before: p.rating, after: p.rating + delta, delta, hit: p.hit };
  });
}

export interface Bet { uid: string; side: 1 | 2; amount: number }

export function payouts(bets: Bet[], winner: 1 | 2): { refund: boolean; pay: Map<string, number> } {
  let a = 0, b = 0;
  for (const x of bets) { if (x.side === 1) a += x.amount; else b += x.amount; }
  const pay = new Map<string, number>();
  const win = winner === 1 ? a : b;
  if (a === 0 || b === 0) {
    for (const x of bets) pay.set(x.uid, x.amount);
    return { refund: true, pay };
  }
  for (const x of bets) pay.set(x.uid, x.side === winner ? Math.floor((x.amount * (a + b)) / win) : 0);
  return { refund: false, pay };
}

export function betLimit(balance: number, current: number): number {
  return Math.min(MILU_BET_MAX, balance + current);
}

// Keep in sync with LOWER_CLASS_NAME_PAT in report_startgg.ts
const LOWER_CLASS = /[B-JＢ-Ｊ]\s*クラス|(?<![A-Za-z])[B-J][\s_\-]*class(?![A-Za-z])/i;
const POOLS = /予選|pool|qualif|wave|day\s*1\b|1日目/i;

export interface PhaseInfo { id: string; name: string; phaseOrder?: number | null; groupCount?: number | null }

// phaseOrder is wrong on some events, so it only breaks ties. Checked on 62 events with tools/milurank/season.py
export function mainPhases(phases: PhaseInfo[]): string[] {
  const ps = phases.filter((p) => !LOWER_CLASS.test(p.name || ''))
    .sort((x, y) => (x.phaseOrder || 0) - (y.phaseOrder || 0) || Number(x.id) - Number(y.id));
  if (ps.some((p) => POOLS.test(p.name || ''))) return ps.filter((p) => !POOLS.test(p.name || '')).map((p) => p.id);
  if (ps.length <= 1) return ps.map((p) => p.id);
  let pools = ps[0];
  for (const p of ps) if ((p.groupCount || 0) > (pools.groupCount || 0)) pools = p;
  return ps.filter((p) => p.id !== pools.id).map((p) => p.id);
}

// 篝火 and ウメブラ always have a Day 2, so staff need not pick their phases
export function trustedSeries(name: string): boolean {
  return /篝火|KAGARIBI|ウメブラ|Umebura/i.test(name) && !/^pre[-\s]|プレ/i.test(name);
}

// Weights fitted with tools/milurank/backtest.py on 3,750 TOP-64 sets
const G2_SCALE = 173.7178;
const W_RATING = 0.948;
const W_H2H = 3.3;
const H2H_SHRINK = 8;

export interface G2 { rating: number; rd: number }

export function winProb(a: G2, b: G2, h2hWins: number, h2hN: number): number {
  const phi = Math.hypot(a.rd, b.rd) / G2_SCALE;
  const g = 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
  const x = g * (a.rating - b.rating) / G2_SCALE;
  const p0 = sigmoid(x);
  const h = h2hN > 0 ? (h2hWins - h2hN * p0) / (h2hN + H2H_SHRINK) : 0;
  return sigmoid(W_RATING * x + W_H2H * h);
}

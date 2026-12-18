// SetFilters has no stream filter, so stream sets come from streamQueue and from the main-bracket sets filtered by stream
import type { FetchFn } from './oauth.ts';
import { startggGql } from './class_bracket.ts';

const SLOT = 'slots { entrant { id name participants { user { id } } } standing { stats { score { value } } } }';
const SET_FIELDS = `id state startedAt completedAt winnerId fullRoundText updatedAt stream { id streamName } phaseGroup { phase { id } } event { id }
  games { orderNum winnerId } ${SLOT}`;

export const Q_TOURNAMENT = `query MiluTournament($slug: String!) { tournament(slug: $slug) { id name slug startAt endAt
  streams { id streamName streamSource }
  events { id name startAt state numEntrants phases { id name phaseOrder groupCount state } } } }`;

export const Q_QUEUE = `query MiluQueue($slug: String!) { tournament(slug: $slug) { streamQueue { stream { id streamName } sets { ${SET_FIELDS} } } } }`;

export const Q_SETS = `query MiluSets($id: ID!, $page: Int!, $per: Int!, $phases: [ID], $after: Timestamp) { event(id: $id) {
  sets(page: $page, perPage: $per, filters: {phaseIds: $phases, hideEmpty: true, updatedAfter: $after}) {
    pageInfo { totalPages } nodes { ${SET_FIELDS} } } } }`;

export interface SggSlot { entrant: { id: unknown; name?: unknown; participants?: { user?: { id?: unknown } | null }[] | null } | null; standing?: { stats?: { score?: { value?: unknown } | null } | null } | null }
export interface SggSet {
  id: unknown; state?: unknown; startedAt?: unknown; completedAt?: unknown; winnerId?: unknown; fullRoundText?: unknown; updatedAt?: unknown;
  stream?: { id?: unknown; streamName?: unknown } | null; phaseGroup?: { phase?: { id?: unknown } | null } | null; event?: { id?: unknown } | null;
  games?: { orderNum?: unknown; winnerId?: unknown }[] | null; slots?: SggSlot[] | null;
}

export interface SetFacts {
  id: string;
  eventId: string;
  phaseId: string;
  round: string;
  stream: string;
  state: number;            // ActivityState: 1 created, 2 active, 3 completed, 6 called, 7 queued
  startedMs: number | null;
  e1: string; e2: string; u1: string; u2: string; n1: string; n2: string;
  winner: 1 | 2 | null;
  dq: boolean;
  firstGame: boolean;
  score: string;
}

const str = (v: unknown) => (v === null || v === undefined ? '' : String(v));

export function setFacts(s: SggSet): SetFacts | null {
  const id = str(s.id);
  if (!id || id.startsWith('preview')) return null;
  const slots = Array.isArray(s.slots) ? s.slots : [];
  const side = (i: number) => {
    const e = slots[i] && slots[i].entrant;
    const part = e && Array.isArray(e.participants) ? e.participants[0] : null;
    return { e: str(e && e.id), u: str(part && part.user && part.user.id), n: str(e && e.name) };
  };
  const a = side(0), b = side(1);
  const score = (i: number) => { const v = slots[i] && slots[i].standing && slots[i].standing!.stats && slots[i].standing!.stats!.score; return v && typeof v.value === 'number' ? v.value : null; };
  const sa = score(0), sb = score(1);
  const w = str(s.winnerId);
  return {
    id, eventId: str(s.event && s.event.id), phaseId: str(s.phaseGroup && s.phaseGroup.phase && s.phaseGroup.phase.id), round: str(s.fullRoundText),
    stream: str(s.stream && s.stream.streamName), state: Number(s.state) || 0,
    startedMs: typeof s.startedAt === 'number' && s.startedAt > 0 ? s.startedAt * 1000 : null,
    e1: a.e, e2: b.e, u1: a.u, u2: b.u, n1: a.n, n2: b.n,
    winner: w && w === a.e ? 1 : w && w === b.e ? 2 : null,
    dq: sa === -1 || sb === -1,
    firstGame: Array.isArray(s.games) && s.games.some((g) => g && g.winnerId !== null && g.winnerId !== undefined),
    score: sa !== null && sb !== null && sa >= 0 && sb >= 0 ? sa + ' - ' + sb : '',
  };
}

export type Gql = (query: string, variables: Record<string, unknown>) => Promise<Record<string, unknown>>;

const MIN_GAP_MS = 750;   // start.gg allows 80 requests per 60 s

export function makeGql(fetchFn: FetchFn, token: string): Gql {
  let last = 0;
  return async (query, variables) => {
    const wait = last + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    const r = await startggGql(fetchFn, token, query, variables);
    if (!r.ok) throw new Error(r.note);
    const j = r.json as { data?: Record<string, unknown>; errors?: { message?: unknown }[] };
    if (Array.isArray(j.errors) && j.errors.length && !j.data) throw new Error('gql:' + str(j.errors[0] && j.errors[0].message).slice(0, 80));
    return j.data || {};
  };
}

export async function fetchSets(gql: Gql, eventId: number, phases: string[], afterSec: number | null, maxPages = 12): Promise<SggSet[]> {
  const out: SggSet[] = [];
  let per = 30;
  for (let page = 1; page <= maxPages;) {
    let d: Record<string, unknown>;
    try {
      d = await gql(Q_SETS, { id: eventId, page, per, phases, after: afterSec });
    } catch (e) {
      if (/complex/i.test(String((e as Error).message)) && per > 8) { per = Math.floor(per / 2); continue; }
      throw e;
    }
    const ev = d.event as { sets?: { pageInfo?: { totalPages?: unknown }; nodes?: SggSet[] } } | null;
    const sets = ev && ev.sets;
    if (!sets) break;
    out.push(...(sets.nodes || []));
    if (page >= Number(sets.pageInfo && sets.pageInfo.totalPages || 0)) break;
    page++;
  }
  return out;
}

export async function fetchQueue(gql: Gql, slug: string, eventId: number): Promise<{ set: SggSet; pos: number }[]> {
  const d = await gql(Q_QUEUE, { slug });
  const t = d.tournament as { streamQueue?: { stream?: { streamName?: unknown } | null; sets?: SggSet[] | null }[] | null } | null;
  const out: { set: SggSet; pos: number }[] = [];
  for (const q of (t && t.streamQueue) || []) {
    (q.sets || []).forEach((s, i) => {
      if (str(s.event && s.event.id) !== String(eventId)) return;
      if (!s.stream && q.stream) s.stream = q.stream;
      out.push({ set: s, pos: i });
    });
  }
  return out;
}

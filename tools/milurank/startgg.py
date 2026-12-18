import json
import os
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
API = 'https://api.start.gg/gql/alpha'
GAP = 0.8  # the limit is 80 requests per 60 s
_last = [0.0]


def token():
    return open(os.path.join(HERE, 'startgg.token'), encoding='utf-8').read().strip()


def gql(query, variables, tries=6):
    for i in range(tries):
        wait = _last[0] + GAP - time.time()
        if wait > 0:
            time.sleep(wait)
        _last[0] = time.time()
        req = urllib.request.Request(API, data=json.dumps({'query': query, 'variables': variables}).encode(),
                                     headers={'Content-Type': 'application/json', 'Authorization': 'Bearer ' + token(),
                                              'User-Agent': 'spsp-milurank-research'})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                d = json.load(r)
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504):
                time.sleep(5 * (i + 1))
                continue
            raise
        except (urllib.error.URLError, TimeoutError):
            time.sleep(5 * (i + 1))
            continue
        if d.get('errors') and not d.get('data'):
            msg = json.dumps(d['errors'])[:300]
            if 'complexity' in msg.lower():
                raise ValueError('complexity')
            time.sleep(3 * (i + 1))
            continue
        return d
    raise RuntimeError('start.gg: gave up')


PHASES = '''query($id: ID!) { event(id: $id) { id name startAt state
  tournament { slug streams { id streamName streamSource } }
  phases { id name phaseOrder bracketType groupCount numSeeds state } } }'''

SETS = '''query($id: ID!, $page: Int!, $per: Int!, $phases: [ID]) { event(id: $id) {
  sets(page: $page, perPage: $per, filters: {phaseIds: $phases, hideEmpty: true}) {
    pageInfo { total totalPages }
    nodes { id state startedAt completedAt round fullRoundText winnerId totalGames
      stream { id streamName } phaseGroup { id phase { id } } } } } }'''


def event_sets(event_id, phase_ids, per=120):
    out, page = [], 1
    while True:
        try:
            d = gql(SETS, {'id': event_id, 'page': page, 'per': per, 'phases': phase_ids})
        except ValueError:
            per //= 2
            continue
        s = d['data']['event']['sets']
        out += s['nodes']
        if page >= (s['pageInfo']['totalPages'] or 0):
            return out
        page += 1

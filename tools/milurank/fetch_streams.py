import json
import os
import sys
import time

from fetch_data import D
from startgg import PHASES, event_sets, gql

FROM, TO, MIN_ENTRANTS = '2024-04-01', '2026-03-31', 200


def main():
    out_dir = os.path.join(D, 'sgg')
    os.makedirs(out_dir, exist_ok=True)
    ts = json.load(open(os.path.join(D, 'tournaments.json'), encoding='utf-8'))['tournaments']
    evs = sorted([t for t in ts if t['nent'] >= MIN_ENTRANTS and not t['is_lower_class'] and not t.get('is_restricted')
                  and FROM <= t['date'] <= TO], key=lambda t: t['date'])
    t0 = time.time()
    for i, t in enumerate(evs):
        fn = os.path.join(out_dir, f"{t['event_id']}.json")
        if os.path.exists(fn):
            continue
        if time.time() - t0 > 1500:
            print('deadline, stopped at', i, 'of', len(evs))
            return
        ev = gql(PHASES, {'id': t['event_id']})['data']['event']
        if not ev:
            json.dump(dict(missing=True, meta=t), open(fn, 'w', encoding='utf-8'))
            continue
        sets = event_sets(t['event_id'], [p['id'] for p in ev['phases']])
        json.dump(dict(meta=t, event=ev, sets=sets), open(fn, 'w', encoding='utf-8'), ensure_ascii=False)
        print(i + 1, '/', len(evs), t['date'], t['nent'], t['tournament_name'][:20], len(sets), 'sets', round(time.time() - t0), 's', flush=True)
    print('done', len(evs))


if __name__ == '__main__':
    main()

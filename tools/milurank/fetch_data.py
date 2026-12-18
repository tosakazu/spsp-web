import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

ROOT = 'https://data.spsp.games/jp/'
HERE = os.path.dirname(os.path.abspath(__file__))
D = os.path.join(HERE, 'data')
SINCE = '2023-01-01'
MIN_ENTRANTS = 400
TOP_X = 64


# urllib gets 403 from the CDN, curl does not
def get(path, out):
    if os.path.exists(out) and os.path.getsize(out) > 0:
        return True
    tmp = out + '.tmp'
    r = subprocess.run(['curl', '-sf', '--max-time', '60', '-o', tmp, ROOT + path])
    if r.returncode != 0:
        if os.path.exists(tmp):
            os.remove(tmp)
        return False
    os.replace(tmp, out)
    return True


def big_events():
    ts = json.load(open(os.path.join(D, 'tournaments.json'), encoding='utf-8'))['tournaments']
    return sorted([t for t in ts if t['nent'] >= MIN_ENTRANTS and not t['is_lower_class'] and t['date'] >= SINCE],
                  key=lambda t: t['date'])


def main():
    os.makedirs(os.path.join(D, 't'), exist_ok=True)
    os.makedirs(os.path.join(D, 'p'), exist_ok=True)
    if not get('data/tournaments.json', os.path.join(D, 'tournaments.json')):
        sys.exit('tournaments.json: fetch failed')
    evs = big_events()
    with ThreadPoolExecutor(4) as ex:
        list(ex.map(lambda t: get(f"tournaments/{t['event_id']}.json", os.path.join(D, 't', f"{t['event_id']}.json")), evs))
    players = set()
    for t in evs:
        d = json.load(open(os.path.join(D, 't', f"{t['event_id']}.json"), encoding='utf-8'))
        for m in d['matches']:
            if (m.get('global_top_x') or 9999) <= TOP_X and not m.get('is_class') and m['w_id'] and m['l_id']:
                players.update([m['w_id'], m['l_id']])
    with ThreadPoolExecutor(6) as ex:
        ok = list(ex.map(lambda u: get(f'players/{u}.json', os.path.join(D, 'p', f'{u}.json')), sorted(players)))
    print(len(evs), 'events,', len(players), 'players,', ok.count(False), 'failed')


if __name__ == '__main__':
    main()

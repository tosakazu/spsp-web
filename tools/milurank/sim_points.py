import json
import math
import random
import sys
from collections import Counter, defaultdict
from statistics import mean, median

import sim_season as ss
from season import calendar, load_events

cfg = dict(seed=1, season=2025, min_entrants=300, G=1000.0, G0=1000.0, min_bet=10.0, cap=0.0, grid='', reps=2)
for a in sys.argv[1:]:
    k, v = a.split('=', 1)
    cfg[k] = type(cfg[k])(v)
STYLES = ('flat', 'prop', 'max')


def style_of(rng, v):
    if v['group'] == 'dedicated':
        v['frac'] = 0.10
        return 'prop'
    u = rng.random()
    if u < .4:
        v['unit'] = rng.choice((0.05, 0.1, 0.2))
        return 'flat'
    if u < .85:
        v['frac'] = rng.choice((0.05, 0.1, 0.2))
        return 'prop'
    return 'max'


def stake(rng, v, bal, s, G, cap, min_bet):
    st = v['style']
    x = v['unit'] * G if st == 'flat' else v['frac'] * bal if st == 'prop' else bal
    if cap:
        x = min(x, cap)
    x = min(math.floor(x), math.floor(bal))
    return x if x >= min_bet else 0


def run(sets, voters, votes, G, G0, cap, min_bet, rng, n_days):
    bal = [0.0] * len(voters)
    seen = [False] * len(voters)
    granted = [0.0] * len(voters)
    opened = [set() for _ in voters]
    broke_days = Counter()
    day_board = defaultdict(lambda: defaultdict(float))
    for v in voters:
        v['style'] = style_of(rng, v)
    for si, s in enumerate(sets):
        bets = []
        for vi, a, _ in votes[si]:
            if s['day'] not in opened[vi]:
                opened[vi].add(s['day'])
                g = G if seen[vi] else G0
                seen[vi] = True
                bal[vi] += g
                granted[vi] += g
            x = stake(rng, voters[vi], bal[vi], s, G, cap, min_bet)
            if x == 0:
                broke_days[vi, s['day']] = 1
                continue
            bal[vi] -= x
            bets.append((vi, a, x))
            day_board[s['day']][vi] -= x
        pool = {True: 0.0, False: 0.0}
        for _, a, x in bets:
            pool[a] += x
        win = s['y']
        if pool[win] == 0 or pool[not win] == 0:
            for vi, _, x in bets:
                bal[vi] += x
                day_board[s['day']][vi] += x
            continue
        tot = pool[True] + pool[False]
        for vi, a, x in bets:
            if a == win:
                pay = math.floor(x * tot / pool[win])
                bal[vi] += pay
                day_board[s['day']][vi] += pay
    return bal, granted, broke_days, day_board, opened


def summarize(voters, bal, granted, broke_days, day_board, opened):
    out = {}
    for lift in ss.LIFTS:
        g = [i for i, v in enumerate(voters) if v['group'] == 'dedicated' and v['lift'] == lift]
        out[f'ded+{round(lift * 100)}'] = round(median(bal[i] / granted[i] for i in g), 2)
    for st in STYLES:
        g = [i for i, v in enumerate(voters) if v['group'] != 'dedicated' and v['style'] == st and granted[i] > 0]
        if g:
            out['crowd_' + st] = round(median(bal[i] / granted[i] for i in g), 2)
    vd = sum(len(o) for o in opened)
    out['ran_out_%'] = round(100 * len(broke_days) / max(1, vd), 1)
    top = Counter()
    for day, b in day_board.items():
        for vi, _ in sorted(b.items(), key=lambda kv: -kv[1])[:10]:
            v = voters[vi]
            top['ded+' + str(round(v['lift'] * 100)) if v['group'] == 'dedicated' else v['style']] += 1
    n = sum(top.values())
    out['top10_by_net_%'] = {k: round(100 * c / n) for k, c in top.most_common()}
    allb = sorted(bal)
    out['richest_1%_share'] = round(sum(allb[-max(1, len(allb) // 100):]) / sum(allb), 3)
    return out


def main():
    evs = load_events()
    days = calendar(evs, cfg['min_entrants'], cfg['season'])
    worlds = [ss.world(cfg['seed'] + r, days) for r in range(cfg['reps'])]
    grid = [tuple(float(x) for x in g.split(':')) for g in cfg['grid'].split(',')] if cfg['grid'] else [(cfg['G0'], cfg['cap'])]
    for G0, cap in grid:
        res = []
        for r, w in enumerate(worlds):
            rng = random.Random(100 + r)
            res.append(summarize(w[1], *run(w[0], w[1], w[2], cfg['G'], G0, cap, cfg['min_bet'], rng, len(days))))
        print(f'G={cfg["G"]:g} G0={G0:g} cap={cap:g}', json.dumps(res[0], ensure_ascii=False), '| rep2 ded+5', res[-1]['ded+5'], 'ran_out', res[-1]['ran_out_%'])


if __name__ == '__main__':
    main()

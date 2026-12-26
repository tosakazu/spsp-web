import json
import math
import os
import random
import sys
from functools import lru_cache
from statistics import mean, median

from backtest import game_from_set
from fetch_data import D

sig = lambda x: 1 / (1 + math.exp(-x))
logit = lambda p: math.log(p / (1 - p))
TIERS = [(2000, 'Master'), (1900, 'Diamond'), (1800, 'Platinum'), (1700, 'Gold'), (1600, 'Silver'), (-1, 'Bronze')]

cfg = dict(seed=2, n_sets=1500, n_voters=2000, act_med=60.0, model_noise=0.45, g1_seen=1.0,
           K=40.0, S=1000.0, lam=0.0, floor=1000.0, rules='orig,H')
for a in sys.argv[1:]:
    k, v = a.split('=')
    cfg[k] = type(cfg[k])(v)


def win_rest(g, need_a, need_b):
    @lru_cache(None)
    def f(a, b):
        return 1.0 if a == 0 else 0.0 if b == 0 else g * f(a - 1, b) + (1 - g) * f(a, b - 1)
    return f(need_a, need_b)


def make_world(rng):
    base = json.load(open(os.path.join(D, 'sets.json')))
    sets = []
    for _ in range(cfg['n_sets']):
        r = rng.choice(base)
        x = r['x'] * rng.choice((1, -1))
        p_true = sig(x + rng.gauss(0, cfg['model_noise']))
        need = 2 if r['bo'] == 3 else 3
        g = game_from_set(p_true, r['bo'])
        g1 = rng.random() < g
        p_after = win_rest(g, need - 1, need) if g1 else win_rest(g, need, need - 1)
        sets.append(dict(pm=sig(x), pt=p_true, g1=g1, pa=p_after, y=rng.random() < p_after))
    voters = []
    for _ in range(cfg['n_voters']):
        u = rng.random()
        kind = 'fav' if u < .10 else 'g1' if u < .20 else 'upset' if u < .25 else 'read'
        sd = math.exp(rng.gauss(math.log(0.9), 0.5)) if kind == 'read' else None
        act = min(cfg['n_sets'], int(math.exp(rng.gauss(math.log(cfg['act_med']), 1.1))) + 1)
        voters.append(dict(kind=kind, sd=sd, act=act))
    votes = {}
    for i, v in enumerate(voters):
        for j in rng.sample(range(len(sets)), v['act']):
            s = sets[j]
            if v['kind'] == 'fav':
                a = s['pm'] >= .5
            elif v['kind'] == 'g1':
                a = s['g1']
            elif v['kind'] == 'upset':
                a = (s['pm'] < .5) if rng.random() < .7 else (s['pm'] >= .5)
            else:
                p = s['pa'] if rng.random() < cfg['g1_seen'] else s['pt']
                a = logit(min(max(p, 1e-4), 1 - 1e-4)) + rng.gauss(0, v['sd']) > 0
            votes.setdefault(j, []).append((i, a))
    return sets, voters, votes


def set_difficulty(hit, base, R, S):
    # Q such that the set's total change is zero. All right or all wrong runs off to the bound and moves nobody
    lo, hi = -20000.0, 20000.0
    for _ in range(80):
        q = (lo + hi) / 2
        if sum(h - sig(b + (r - q) / S) for h, b, r in zip(hit, base, R)) > 0:
            hi = q
        else:
            lo = q
    return (lo + hi) / 2


def run(rule, sets, voters, votes):
    st = [dict(R=1500.0, n=0, ok=0) for _ in voters]
    K, S = cfg['K'], cfg['S']
    for j, s in enumerate(sets):
        vs = votes.get(j)
        if not vs:
            continue
        hit = [int(a == s['y']) for _, a in vs]
        p_pick = [s['pm'] if a else 1 - s['pm'] for _, a in vs]
        if rule == 'orig':
            d = [K * (h - p) for h, p in zip(hit, p_pick)]
        else:
            base = [cfg['lam'] * logit(p) for p in p_pick]
            R = [st[i]['R'] for i, _ in vs]
            q = set_difficulty(hit, base, R, S)
            d = [K * (h - sig(b + (r - q) / S)) for h, b, r in zip(hit, base, R)]
        for (i, _), dv, h in zip(vs, d, hit):
            st[i]['R'] = max(cfg['floor'], st[i]['R'] + dv)
            st[i]['n'] += 1
            st[i]['ok'] += h
    return st


def tier(R):
    return next(name for lo, name in TIERS if R >= lo)


def spearman(a, b):
    ra = {i: k for k, i in enumerate(sorted(range(len(a)), key=lambda i: a[i]))}
    rb = {i: k for k, i in enumerate(sorted(range(len(b)), key=lambda i: b[i]))}
    n = len(a)
    return 1 - 6 * sum((ra[i] - rb[i]) ** 2 for i in range(n)) / (n * (n * n - 1))


def fixed_odds_ev():
    ev, hit = [], []
    for r in json.load(open(os.path.join(D, 'sets.json'))):
        p = sig(r['x'])
        need = 2 if r['bo'] == 3 else 3
        g = game_from_set(p, r['bo'])
        pa, pb = win_rest(g, need - 1, need), 1 - win_rest(g, need, need - 1)
        ev.append(g * pa / p + (1 - g) * pb / (1 - p) - 1)
        hit.append(g * pa + (1 - g) * pb)
    print(f'fixed pre-set odds, always the game-1 winner: EV {mean(ev):+.1%} per bet, hit {mean(hit):.1%}')


def main():
    sets, voters, votes = make_world(random.Random(cfg['seed']))
    print(json.dumps(cfg), f"voters/set {mean(len(v) for v in votes.values()):.1f}")
    for rule in cfg['rules'].split(','):
        st = run(rule, sets, voters, votes)
        both = list(zip(voters, st))
        act = [(v, s) for v, s in both if s['n'] >= 100]
        reads = [(v, s) for v, s in act if v['kind'] == 'read']
        out = dict(mean=round(mean(s['R'] for _, s in both)),
                   corr=round(spearman([s['R'] for _, s in reads], [-v['sd'] for v, _ in reads]), 3))
        for kind in ('fav', 'g1', 'upset', 'read'):
            g = [s for v, s in act if v['kind'] == kind]
            out[kind] = (round(median(s['R'] for s in g)), round(mean(s['ok'] / s['n'] for s in g), 3))
        for label, grp in (('n>=100', act), ('n>=300', [(v, s) for v, s in both if s['n'] >= 300])):
            out[label] = [round(100 * sum(tier(s['R']) == name for _, s in grp) / max(1, len(grp)), 1) for _, name in reversed(TIERS)]
        print(rule, json.dumps(out))
    fixed_odds_ev()


if __name__ == '__main__':
    main()

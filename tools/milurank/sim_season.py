import json
import math
import os
import random
import sys
from statistics import mean, median

from backtest import game_from_set
from fetch_data import D
from season import calendar, load_events
from functools import lru_cache

sig = lambda x: 1 / (1 + math.exp(-x))
logit = lambda p: math.log(p / (1 - p))


def win_rest(g, need_a, need_b):
    @lru_cache(None)
    def f(a, b):
        return 1.0 if a == 0 else 0.0 if b == 0 else g * f(a - 1, b) + (1 - g) * f(a, b - 1)
    return f(need_a, need_b)

cfg = dict(seed=1, season=2025, min_entrants=300, model_noise=0.45, K=40.0, S=1000.0, floor=1000.0, weighted=0, w_min=0.25,
           n_dedicated=40, n_regular=600, n_casual=2000, grid='', reps=3)
if __name__ == '__main__':
    for a in sys.argv[1:]:
        k, v = a.split('=', 1)
        cfg[k] = type(cfg[k])(v)
LIFTS = (0.0, 0.03, 0.05, 0.08)


def phi(x):
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


def make_sets(rng, days):
    base = json.load(open(os.path.join(D, 'sets.json')))
    sets = []
    for di, (_, n) in enumerate(days):
        for _ in range(n):
            r = rng.choice(base)
            x = r['x'] * rng.choice((1, -1))
            pt = sig(x + rng.gauss(0, cfg['model_noise']))
            need = 2 if r['bo'] == 3 else 3
            g = game_from_set(pt, r['bo'])
            g1 = rng.random() < g
            pa = win_rest(g, need - 1, need) if g1 else win_rest(g, need, need - 1)
            sets.append(dict(day=di, pm=sig(x), g1=g1, pa=pa, y=rng.random() < pa))
    return sets


def acc_of_sd(sets, sd):
    tot = 0.0
    for s in sets:
        hi = max(s['pa'], 1 - s['pa'])
        q = phi(abs(logit(min(max(s['pa'], 1e-6), 1 - 1e-6))) / sd)
        tot += q * hi + (1 - q) * (1 - hi)
    return tot / len(sets)


def sd_for_acc(sets, target):
    lo, hi = 0.01, 20.0
    for _ in range(50):
        mid = math.sqrt(lo * hi)
        if acc_of_sd(sets, mid) > target:
            lo = mid
        else:
            hi = mid
    return math.sqrt(lo * hi)


def pick(rng, v, s):
    # (side, stake as a share of the cap). Readers stake by their own confidence, the rest by habit
    k = v['kind']
    if k == 'fav':
        return s['pm'] >= .5, v['habit']
    if k == 'g1':
        return s['g1'], v['habit']
    if k == 'upset':
        return ((s['pm'] < .5) if rng.random() < .7 else (s['pm'] >= .5)), v['habit']
    b = logit(min(max(s['pa'], 1e-6), 1 - 1e-6)) + rng.gauss(0, v['sd'])
    if not v['by_conf']:
        return b > 0, v['habit']
    conf = sig(abs(b))
    return b > 0, min(1.0, max(cfg['w_min'], cfg['w_min'] + 1.5 * (conf - 0.5)))


def make_voters(rng, n_days):
    vs = []
    def crowd_kind():
        u = rng.random()
        return ('fav', None) if u < .10 else ('g1', None) if u < .20 else ('upset', None) if u < .25 else ('read', math.exp(rng.gauss(math.log(0.9), 0.5)))
    for _ in range(cfg['n_regular']):
        k, sd = crowd_kind()
        vs.append(dict(group='regular', kind=k, sd=sd, p_day=rng.uniform(.15, .5), p_set=rng.uniform(.4, .9), habit=rng.uniform(cfg['w_min'], 1), by_conf=rng.random() < .5))
    for _ in range(cfg['n_casual']):
        k, sd = crowd_kind()
        vs.append(dict(group='casual', kind=k, sd=sd, p_day=min(1.0, rng.choice((1, 1, 2, 3)) / n_days), p_set=rng.uniform(.2, .7), habit=rng.uniform(cfg['w_min'], 1), by_conf=rng.random() < .5))
    return vs


def build_votes(rng, sets, voters, n_days):
    by_day = [[] for _ in range(n_days)]
    for i, s in enumerate(sets):
        by_day[s['day']].append(i)
    votes = [[] for _ in sets]
    for vi, v in enumerate(voters):
        for d in range(n_days):
            if rng.random() >= v['p_day']:
                continue
            for si in by_day[d]:
                if rng.random() < v['p_set']:
                    a, w = pick(rng, v, sets[si])
                    votes[si].append((vi, a, w))
    return votes


def set_difficulty(hit, R, S, W):
    lo, hi = -20000.0, 20000.0
    for _ in range(70):
        q = (lo + hi) / 2
        if sum(w * (h - sig((r - q) / S)) for h, r, w in zip(hit, R, W)) > 0:
            hi = q
        else:
            lo = q
    return (lo + hi) / 2


def run(sets, voters, votes, K, S):
    st = [dict(R=1500.0, peak=1500.0, n=0, ok=0, peak_day=None) for _ in voters]
    for si, s in enumerate(sets):
        vs = votes[si]
        if len(vs) < 2:
            for vi, a, _ in vs:
                st[vi]['n'] += 1
                st[vi]['ok'] += int(a == s['y'])
            continue
        hit = [int(a == s['y']) for _, a, _ in vs]
        R = [st[vi]['R'] for vi, _, _ in vs]
        W = [w if cfg['weighted'] else 1.0 for _, _, w in vs]
        q = set_difficulty(hit, R, S, W)
        for (vi, _, _), h, r, w in zip(vs, hit, R, W):
            x = st[vi]
            x['R'] = max(cfg['floor'], r + K * w * (h - sig((r - q) / S)))
            x['n'] += 1
            x['ok'] += h
            if x['R'] > x['peak']:
                x['peak'] = x['R']
            if x['R'] >= 2000 and x['peak_day'] is None:
                x['peak_day'] = s['day']
    return st


def world(seed, days):
    rng = random.Random(seed)
    sets = make_sets(rng, days)
    voters = make_voters(rng, len(days))
    votes = build_votes(rng, sets, voters, len(days))
    hits = [int(a == sets[si]['y']) for si, vs in enumerate(votes) for _, a, _ in vs]
    avg = mean(hits)
    for lift in LIFTS:
        sd = sd_for_acc(sets, avg + lift)
        for _ in range(cfg['n_dedicated']):
            voters.append(dict(group='dedicated', lift=lift, kind='read', sd=sd, p_day=1.0, p_set=0.95, habit=1.0, by_conf=True))
    extra = build_votes(rng, sets, voters[-len(LIFTS) * cfg['n_dedicated']:], len(days))
    off = len(voters) - len(LIFTS) * cfg['n_dedicated']
    for si in range(len(sets)):
        votes[si] += [(vi + off, a, w) for vi, a, w in extra[si]]
    return sets, voters, votes, avg


def spearman(a, b):
    ra = {i: k for k, i in enumerate(sorted(range(len(a)), key=lambda i: a[i]))}
    rb = {i: k for k, i in enumerate(sorted(range(len(b)), key=lambda i: b[i]))}
    n = len(a)
    return 1 - 6 * sum((ra[i] - rb[i]) ** 2 for i in range(n)) / (n * (n * n - 1))


def summarize(sets, voters, st, avg, n_days):
    out = {}
    for lift in LIFTS:
        g = [s for v, s in zip(voters, st) if v['group'] == 'dedicated' and v['lift'] == lift]
        reached = [s for s in g if s['peak'] >= 2000]
        out[f'+{round(lift * 100)}pt'] = dict(acc=round(mean(s['ok'] / s['n'] for s in g), 3), master=round(len(reached) / len(g), 2),
                                             med_end=round(median(s['R'] for s in g)),
                                             reach_day=(round(median(s['peak_day'] for s in reached) / n_days, 2) if reached else None))
    act = [s for v, s in zip(voters, st) if s['n'] >= 100]
    out['>=100 votes'] = dict(n=len(act), master=round(100 * sum(s['peak'] >= 2000 for s in act) / max(1, len(act)), 1))
    reads = [(v, s) for v, s in zip(voters, st) if v['kind'] == 'read' and s['n'] >= 100]
    out['spread'] = dict(sd=round((sum((s['R'] - mean(x['R'] for x in act)) ** 2 for s in act) / len(act)) ** .5), corr=round(spearman([s['R'] for _, s in reads], [-v['sd'] for v, _ in reads]), 3))
    crowd = [s for v, s in zip(voters, st) if v['group'] != 'dedicated' and s['n'] >= 100]
    out['others >=100'] = dict(n=len(crowd), master=round(100 * sum(s['peak'] >= 2000 for s in crowd) / max(1, len(crowd)), 1))
    return out


def main():
    evs = load_events()
    days = calendar(evs, cfg['min_entrants'], cfg['season'])
    n_sets = sum(n for _, n in days)
    print(json.dumps(dict(season=cfg['season'], min_entrants=cfg['min_entrants'], tournament_days=len(days), stream_sets=n_sets)))
    worlds = [world(cfg['seed'] + r, days) for r in range(cfg['reps'])]
    print('crowd average hit rate', round(mean(w[3] for w in worlds), 3),
          'voters per set', round(mean(len(v) for w in worlds for v in w[2]), 1))
    grid = [tuple(float(x) for x in g.split(':')) for g in cfg['grid'].split(',')] if cfg['grid'] else [(cfg['K'], cfg['S'])]
    for K, S in grid:
        res = [summarize(w[0], w[1], run(w[0], w[1], w[2], K, S), w[3], len(days)) for w in worlds]
        agg = {}
        for key in res[0]:
            agg[key] = {k: (round(mean(r[key][k] for r in res if r[key][k] is not None), 3) if isinstance(res[0][key][k], (int, float)) else res[0][key][k])
                        for k in res[0][key]}
        print(f'K={K:g} S={S:g}', json.dumps(agg, ensure_ascii=False))


if __name__ == '__main__':
    main()

import json
import math
import os
import random

from fetch_data import D, TOP_X, big_events

G2 = 173.7178
SPLIT = '2025-07-01'
sig = lambda x: 1 / (1 + math.exp(-x))
gfun = lambda phi: 1 / math.sqrt(1 + 3 * phi * phi / math.pi ** 2)
_players = {}


def player(u):
    if u not in _players:
        fn = os.path.join(D, 'p', f'{u}.json')
        _players[u] = json.load(open(fn, encoding='utf-8')) if os.path.exists(fn) else None
    return _players[u]


def rating_before(u, date):
    p = player(u)
    last = None
    for e in (p or {}).get('bt_timeline_g2') or []:
        if e['date'] < date:
            last = e
    return last


def h2h_before(u, v, date):
    p = player(u)
    return [1 if m['won'] else 0 for m in (p or {}).get('recent_matches') or []
            if m.get('opp_uid') == v and m['date'] < date and not m.get('is_class')]


def load_rows():
    rows = []
    for t in big_events():
        d = json.load(open(os.path.join(D, 't', f"{t['event_id']}.json"), encoding='utf-8'))
        seed = {s['user_id']: s.get('seed') for s in d['standings']}
        for m in d['matches']:
            if (m.get('global_top_x') or 9999) > TOP_X or m.get('is_class') or not m['w_id'] or not m['l_id']:
                continue
            ws, ls = m.get('w_score'), m.get('l_score')
            if ws is None or ls is None or ws < 0 or ls < 0 or ws + ls == 0:
                continue
            a, b = m['w_id'], m['l_id']
            if random.Random(a * 7 + b).random() < 0.5:
                a, b = b, a
            ra, rb = rating_before(a, t['date']), rating_before(b, t['date'])
            if not (ra and rb and seed.get(a) and seed.get(b)):
                continue
            hh = h2h_before(a, b, t['date'])
            rows.append(dict(t=t['date'], y=int(a == m['w_id']), ra=ra['rating'], rda=ra['rd'], rb=rb['rating'], rdb=rb['rd'],
                             sa=seed[a], sb=seed[b], h_n=len(hh), h_w=sum(hh), bo=5 if max(ws, ls) >= 3 else 3, ls=ls))
    return rows


def x_glicko(r):
    return gfun(math.hypot(r['rda'], r['rdb']) / G2) * (r['ra'] - r['rb']) / G2


def x_seed(r):
    return math.log(r['sb']) - math.log(r['sa'])


def x_h2h(r, m):
    if r['h_n'] == 0:
        return 0.0
    return (r['h_w'] - r['h_n'] * sig(x_glicko(r))) / (r['h_n'] + m)


def fit(X, y, l2=1e-3):
    n = len(X[0])
    w = [0.0] * n
    for _ in range(100):
        g = [l2 * w[j] for j in range(n)]
        H = [[l2 if j == k else 0.0 for k in range(n)] for j in range(n)]
        for xi, yi in zip(X, y):
            p = sig(sum(a * b for a, b in zip(w, xi)))
            for j in range(n):
                g[j] += (p - yi) * xi[j]
                for k in range(n):
                    H[j][k] += p * (1 - p) * xi[j] * xi[k]
        A = [H[i][:] + [g[i]] for i in range(n)]
        for i in range(n):
            piv = max(range(i, n), key=lambda r: abs(A[r][i]))
            A[i], A[piv] = A[piv], A[i]
            for r in range(n):
                if r != i:
                    f = A[r][i] / A[i][i]
                    for c in range(i, n + 1):
                        A[r][c] -= f * A[i][c]
        step = [A[i][n] / A[i][i] for i in range(n)]
        w = [a - b for a, b in zip(w, step)]
        if max(abs(s) for s in step) < 1e-9:
            break
    return w


def logloss(ps, ys):
    return -sum(math.log(p if y else 1 - p) for p, y in zip(ps, ys)) / len(ys)


def evaluate(train, test, f):
    w = fit([f(r) for r in train], [r['y'] for r in train]) if f else None
    ps = [sig(sum(a * b for a, b in zip(w, f(r)))) if f else sig(x_glicko(r)) for r in test]
    ys = [r['y'] for r in test]
    return logloss(ps, ys), sum((p > .5) == (y == 1) for p, y in zip(ps, ys)) / len(ys), w


def set_from_game(g, bo):
    return g * g * (3 - 2 * g) if bo == 3 else g ** 3 * (10 - 15 * g + 6 * g * g)


def game_from_set(p, bo):
    lo, hi = 1e-6, 1 - 1e-6
    for _ in range(60):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if set_from_game(mid, bo) < p else (lo, mid)
    return (lo + hi) / 2


def main():
    rows = load_rows()
    train = [r for r in rows if r['t'] < SPLIT]
    test = [r for r in rows if r['t'] >= SPLIT]
    print(f"{len(rows)} sets (train {len(train)} / test {len(test)}), BO5 {sum(r['bo'] == 5 for r in rows) / len(rows):.1%}, "
          f"with past h2h {sum(r['h_n'] > 0 for r in rows)}")
    print('%-22s %8s %7s  weights' % ('model', 'logloss', 'acc'))
    print('%-22s %8.4f %7.3f' % ('coin', math.log(2), .5))
    models = [('seed', lambda r: [x_seed(r)]), ('glicko (raw)', None), ('glicko', lambda r: [x_glicko(r)]),
              ('glicko+seed', lambda r: [x_glicko(r), x_seed(r)])]
    models += [(f'glicko+h2h m={m}', (lambda m: lambda r: [x_glicko(r), x_h2h(r, m)])(m)) for m in (2, 4, 8, 16)]
    best = None
    for name, f in models:
        ll, acc, w = evaluate(train, test, f)
        print('%-22s %8.4f %7.3f  %s' % (name, ll, acc, [round(x, 3) for x in w] if w else '-'))
        if name.startswith('glicko+h2h') and (best is None or ll < best[0]):
            best = (ll, int(name.split('=')[1]), w)
    _, m, w = best
    xs = [w[0] * x_glicko(r) + w[1] * x_h2h(r, m) for r in rows]
    for r, x in zip(rows, xs):
        r['x'] = x
    fav = sorted(max(sig(x), 1 - sig(x)) for x in xs)
    print('favourite prob quantiles 10/25/50/75/90%:', [round(fav[int(q * (len(fav) - 1))], 3) for q in (.1, .25, .5, .75, .9)],
          'favourite won', round(sum((x > 0) == (r['y'] == 1) for r, x in zip(rows, xs)) / len(rows), 3))
    for bo in (3, 5):
        sub = [r for r in rows if r['bo'] == bo]
        n = 2 if bo == 3 else 3
        pred = [0.0] * n
        for r in sub:
            g = game_from_set(sig(r['x']), bo)
            for k in range(n):
                pred[k] += math.comb(n - 1 + k, k) * (g ** n * (1 - g) ** k + (1 - g) ** n * g ** k) / len(sub)
        act = [sum(r['ls'] == k for r in sub) / len(sub) for k in range(n)]
        print(f'BO{bo} ({len(sub)} sets) games won by the loser: iid model {[round(p, 3) for p in pred]}, actual {[round(a, 3) for a in act]}')
    json.dump([dict(x=r['x'], bo=r['bo']) for r in rows], open(os.path.join(D, 'sets.json'), 'w'))
    json.dump(dict(w=w, m=m), open(os.path.join(D, 'fit.json'), 'w'))


if __name__ == '__main__':
    main()

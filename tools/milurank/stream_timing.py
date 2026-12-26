import re
from collections import Counter, defaultdict
from statistics import median

from season import load_events


def q(xs, f):
    xs = sorted(xs)
    return xs[int(f * (len(xs) - 1))] if xs else None


def main():
    evs = load_events()
    no_stream = [e for e in evs if not e['stream']]
    print(f'{len(evs)} events, {len(no_stream)} with no stream set on start.gg')
    dur = defaultdict(list)
    gaps, starts, n_main, n_started = [], [], 0, 0
    per_event = []
    for e in evs:
        names = {p['id']: p['name'] or '' for p in e['phases']}
        sm = e['stream_main']
        n_main += len(sm)
        n_started += sum(1 for s in sm if s.get('startedAt'))
        per_event.append((e['meta']['nent'], len(sm), len({s['stream']['id'] for s in sm})))
        by_stream = defaultdict(list)
        for s in sm:
            if s.get('startedAt') and s.get('completedAt'):
                bo = 5 if re.search(r'BO\s*5', names.get(s['phaseGroup']['phase']['id'], ''), re.I) else 3 if re.search(r'BO\s*3', names.get(s['phaseGroup']['phase']['id'], ''), re.I) else 0
                dur[bo].append((s['completedAt'] - s['startedAt']) / 60)
                by_stream[s['stream']['id']].append(s)
        for ss in by_stream.values():
            ss.sort(key=lambda s: s['startedAt'])
            for a, b in zip(ss, ss[1:]):
                g = (b['startedAt'] - a['completedAt']) / 60
                if -30 < g < 60:
                    gaps.append(g)
    print(f'main-bracket stream sets {n_main}, with startedAt {n_started} ({n_started / max(1, n_main):.0%})')
    for bo, xs in sorted(dur.items()):
        print(f'  BO{bo or "?"} minutes from startedAt to completedAt: n={len(xs)} p10={q(xs, .1):.1f} p25={q(xs, .25):.1f} med={median(xs):.1f} p75={q(xs, .75):.1f} p90={q(xs, .9):.1f}')
    if gaps:
        print(f'  next startedAt - previous completedAt on the same stream (min): n={len(gaps)} p10={q(gaps, .1):.1f} p25={q(gaps, .25):.1f} '
              f'med={median(gaps):.1f} p75={q(gaps, .75):.1f} p90={q(gaps, .9):.1f}  (<0: {sum(g < 0 for g in gaps)}, <0.5: {sum(g < .5 for g in gaps)})')
    sizes = Counter()
    for nent, n, k in per_event:
        band = '200-299' if nent < 300 else '300-499' if nent < 500 else '500-999' if nent < 1000 else '1000+'
        sizes[band, 'events'] += 1
        sizes[band, 'sets'] += n
        sizes[band, 'streams'] += k
    for band in ('200-299', '300-499', '500-999', '1000+'):
        e = sizes[band, 'events']
        if e:
            print(f'  {band}: {e} events, main-bracket stream sets per event {sizes[band, "sets"] / e:.1f}, streams used {sizes[band, "streams"] / e:.1f}')


if __name__ == '__main__':
    main()

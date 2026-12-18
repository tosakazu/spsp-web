import glob
import json
import os
import re
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from fetch_data import D

# Keep in sync with LOWER_CLASS_NAME_PAT in worker/src/api/report_startgg.ts
LOWER_CLASS = re.compile(r'[B-JＢ-Ｊ]\s*クラス|(?<![A-Za-z])[B-J][\s_\-]*class(?![A-Za-z])', re.I)


POOLS = re.compile(r'予選|pool|qualif|wave|day\s*1\b|1日目', re.I)


def main_phases(phases):
    ps = [p for p in sorted(phases, key=lambda p: (p['phaseOrder'] or 0, int(p['id']))) if not LOWER_CLASS.search(p['name'] or '')]
    if any(POOLS.search(p['name'] or '') for p in ps):
        return {p['id'] for p in ps if not POOLS.search(p['name'] or '')}
    # Without a pools name, the pools are the phase with the most groups. phaseOrder is not reliable
    if len(ps) <= 1:
        return {p['id'] for p in ps}
    pools = max(ps, key=lambda p: (p['groupCount'] or 0, -(p['phaseOrder'] or 0)))
    return {p['id'] for p in ps if p['id'] != pools['id']}


def load_events():
    evs = []
    for fn in sorted(glob.glob(os.path.join(D, 'sgg', '*.json'))):
        d = json.load(open(fn, encoding='utf-8'))
        if d.get('missing'):
            continue
        main = main_phases(d['event']['phases'])
        sets = d['sets']
        st = [s for s in sets if s.get('stream')]
        st_main = [s for s in st if s['phaseGroup'] and s['phaseGroup']['phase']['id'] in main]
        evs.append(dict(meta=d['meta'], phases=d['event']['phases'], main=main, n_sets=len(sets),
                        stream=st, stream_main=st_main))
    return evs


def season_of(date, start_month=4):
    y, m = int(date[:4]), int(date[5:7])
    return y if m >= start_month else y - 1


def calendar(evs, min_entrants, season, start_month=4):
    # [((event_id, JST day), main-bracket stream sets that day)] in date order
    jst = timezone(timedelta(hours=9))
    days = defaultdict(int)
    for e in evs:
        t = e['meta']
        if t['nent'] < min_entrants or season_of(t['date'], start_month) != season:
            continue
        for s in e['stream_main']:
            ts = s.get('startedAt') or s.get('completedAt')
            day = datetime.fromtimestamp(ts, jst).strftime('%Y-%m-%d') if ts else t['date']
            days[(t['event_id'], day)] += 1
    return sorted(days.items(), key=lambda kv: kv[0][1])

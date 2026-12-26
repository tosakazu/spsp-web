-- MiluRank (docs/milurank_design.md)
-- main_phases and operators are JSON arrays of ids
CREATE TABLE IF NOT EXISTS milu_events (
  event_id        INTEGER PRIMARY KEY,
  tournament_slug TEXT NOT NULL,
  name            TEXT NOT NULL,
  starts_ms       INTEGER NOT NULL,
  ends_ms         INTEGER NOT NULL,
  main_phases     TEXT NOT NULL,
  operators       TEXT NOT NULL DEFAULT '[]',
  delay_s         INTEGER NOT NULL DEFAULT 0,
  state           TEXT NOT NULL DEFAULT 'active',
  created_by      TEXT NOT NULL,
  created_at      TEXT NOT NULL,
  sync_ms         INTEGER NOT NULL DEFAULT 0,
  lock_ms         INTEGER NOT NULL DEFAULT 0,
  note            TEXT NOT NULL DEFAULT ''
);
-- state: queued (on a stream, not started) / live / settled / void. close_ms is when game 1 showed up on start.gg
CREATE TABLE IF NOT EXISTS milu_sets (
  set_id      TEXT PRIMARY KEY,
  event_id    INTEGER NOT NULL,
  phase_id    TEXT NOT NULL DEFAULT '',
  round_text  TEXT NOT NULL DEFAULT '',
  stream      TEXT NOT NULL DEFAULT '',
  qpos        INTEGER,
  e1          TEXT NOT NULL DEFAULT '',
  e2          TEXT NOT NULL DEFAULT '',
  u1          TEXT NOT NULL DEFAULT '',
  u2          TEXT NOT NULL DEFAULT '',
  n1          TEXT NOT NULL DEFAULT '',
  n2          TEXT NOT NULL DEFAULT '',
  p1          REAL,
  state       TEXT NOT NULL,
  start_ms    INTEGER,
  start_src   TEXT NOT NULL DEFAULT '',
  deadline_ms INTEGER,
  close_ms    INTEGER,
  winner      INTEGER,
  score       TEXT NOT NULL DEFAULT '',
  season      TEXT NOT NULL DEFAULT '',
  settled_ms  INTEGER,
  updated_ms  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS milu_sets_event ON milu_sets (event_id, state);
-- payout, delta and rating_after stay null until the set settles
CREATE TABLE IF NOT EXISTS milu_bets (
  set_id       TEXT NOT NULL,
  uid          TEXT NOT NULL,
  side         INTEGER NOT NULL CHECK (side IN (1, 2)),
  amount       INTEGER NOT NULL CHECK (amount > 0),
  cap          INTEGER NOT NULL,
  changes      INTEGER NOT NULL DEFAULT 0 CHECK (changes <= 1),
  ts_ms        INTEGER NOT NULL,
  payout       INTEGER,
  delta        REAL,
  rating_after REAL,
  PRIMARY KEY (set_id, uid)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS milu_bets_uid ON milu_bets (uid, ts_ms);
-- Points carry over seasons. grant_day is the last JST day the tournament-day grant was paid
CREATE TABLE IF NOT EXISTS milu_wallets (
  uid        TEXT PRIMARY KEY,
  name       TEXT NOT NULL DEFAULT '',
  points     INTEGER NOT NULL CHECK (points >= 0),
  grant_day  TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_ms INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS milu_ratings (
  season     TEXT NOT NULL,
  uid        TEXT NOT NULL,
  rating     REAL NOT NULL,
  peak       REAL NOT NULL,
  n          INTEGER NOT NULL DEFAULT 0,
  hits       INTEGER NOT NULL DEFAULT 0,
  updated_ms INTEGER NOT NULL,
  PRIMARY KEY (season, uid)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS milu_ratings_rank ON milu_ratings (season, rating DESC);
CREATE TABLE IF NOT EXISTS milu_titles (
  uid    TEXT NOT NULL,
  season TEXT NOT NULL,
  ts     TEXT NOT NULL,
  PRIMARY KEY (uid, season)
) WITHOUT ROWID;
-- kind: grant / bet / rebet / payout / refund / undo, amount is signed
CREATE TABLE IF NOT EXISTS milu_ledger (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  uid      TEXT NOT NULL,
  ts_ms    INTEGER NOT NULL,
  kind     TEXT NOT NULL,
  amount   INTEGER NOT NULL,
  set_id   TEXT,
  event_id INTEGER,
  note     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS milu_ledger_uid ON milu_ledger (uid, id);

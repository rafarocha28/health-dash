-- Schema inicial do painel de saúde (Cloudflare D1 / SQLite)

-- Amostras brutas (idempotentes por métrica + timestamp local ISO "YYYY-MM-DD HH:MM:SS")
CREATE TABLE IF NOT EXISTS raw_samples (
  metric TEXT NOT NULL,
  ts TEXT NOT NULL,
  value REAL NOT NULL,
  unit TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'hae',
  PRIMARY KEY (metric, ts)
);

CREATE INDEX IF NOT EXISTS idx_raw_samples_metric_ts ON raw_samples (metric, ts);

-- Resumo diário/noturno materializado (atribuído à manhã seguinte, igual ao extract_dash.py)
CREATE TABLE IF NOT EXISTS daily_summary (
  date TEXT PRIMARY KEY,
  sleep_hr_median REAL,
  sleep_hr_min REAL,
  sleep_hr_max REAL,
  hrv_avg REAL,
  hrv_max REAL,
  spo2_night_avg REAL,
  spo2_night_min REAL,
  spo2_day_min REAL,
  rr_night_avg REAL,
  rr_night_max REAL,
  wrist_temp REAL,
  rhr REAL,
  sleep_min INTEGER NOT NULL DEFAULT 0,
  hr_alerts INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- Lançamentos manuais: peso, medicação, temperatura, pressão arterial, notas
CREATE TABLE IF NOT EXISTS manual_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('weight', 'medication', 'body_temp', 'bp', 'note')),
  value REAL,
  value2 REAL,
  unit TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_manual_logs_ts ON manual_logs (ts DESC);
CREATE INDEX IF NOT EXISTS idx_manual_logs_kind_ts ON manual_logs (kind, ts DESC);

-- Treinos (Apple Health / Health Auto Export)
CREATE TABLE IF NOT EXISTS workouts (
  id TEXT PRIMARY KEY,
  start_ts TEXT NOT NULL,
  end_ts TEXT NOT NULL,
  name TEXT NOT NULL,
  duration_min REAL NOT NULL,
  active_kcal REAL,
  avg_hr REAL
);

CREATE INDEX IF NOT EXISTS idx_workouts_start_ts ON workouts (start_ts DESC);

-- Links temporários somente-leitura para compartilhar com médico
CREATE TABLE IF NOT EXISTS share_links (
  token_hash TEXT PRIMARY KEY,
  label TEXT NOT NULL DEFAULT 'Consulta médica',
  days_window INTEGER NOT NULL DEFAULT 30,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_share_links_expires ON share_links (expires_at);

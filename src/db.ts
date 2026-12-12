import {
  addDaysToDate,
  affectedWakeDates,
  computeDailySummaries,
  type CanonicalMetric,
  type DailySummaryRow,
  type RawSample,
  type WorkoutRecord,
} from "./metrics";

const BATCH_SIZE = 80;

export async function upsertRawSamples(db: D1Database, samples: RawSample[]): Promise<number> {
  if (samples.length === 0) return 0;
  const stmt = db.prepare(
    `INSERT INTO raw_samples (metric, ts, value, unit, source)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(metric, ts) DO UPDATE SET
       value = excluded.value,
       unit = excluded.unit,
       source = excluded.source`,
  );

  for (let i = 0; i < samples.length; i += BATCH_SIZE) {
    const chunk = samples.slice(i, i + BATCH_SIZE);
    await db.batch(chunk.map((s) => stmt.bind(s.metric, s.ts, s.value, s.unit, s.source)));
  }
  return samples.length;
}

export async function upsertWorkouts(db: D1Database, workouts: WorkoutRecord[]): Promise<number> {
  if (workouts.length === 0) return 0;
  const stmt = db.prepare(
    `INSERT INTO workouts (id, start_ts, end_ts, name, duration_min, active_kcal, avg_hr)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       end_ts = excluded.end_ts,
       name = excluded.name,
       duration_min = excluded.duration_min,
       active_kcal = excluded.active_kcal,
       avg_hr = excluded.avg_hr`,
  );

  for (let i = 0; i < workouts.length; i += BATCH_SIZE) {
    const chunk = workouts.slice(i, i + BATCH_SIZE);
    await db.batch(
      chunk.map((w) =>
        stmt.bind(w.id, w.start_ts, w.end_ts, w.name, w.duration_min, w.active_kcal, w.avg_hr),
      ),
    );
  }
  return workouts.length;
}

export async function recomputeSummariesForSamples(
  db: D1Database,
  incomingSamples: RawSample[],
): Promise<string[]> {
  const dates = affectedWakeDates(incomingSamples);
  if (dates.length === 0) return [];

  const minDate = addDaysToDate(dates[0], -1);
  const maxDate = dates[dates.length - 1];

  const rows = await db
    .prepare(
      `SELECT metric, ts, value, unit, source
       FROM raw_samples
       WHERE ts >= ? AND ts <= ?
       ORDER BY ts ASC`,
    )
    .bind(`${minDate} 17:00:00`, `${maxDate} 23:59:59`)
    .all<{
      metric: CanonicalMetric;
      ts: string;
      value: number;
      unit: string;
      source: string;
    }>();

  const summaries = computeDailySummaries(rows.results, dates);
  const nowIso = new Date().toISOString();

  const upsertStmt = db.prepare(
    `INSERT INTO daily_summary (
       date, sleep_hr_median, sleep_hr_min, sleep_hr_max,
       hrv_avg, hrv_max, spo2_night_avg, spo2_night_min, spo2_day_min,
       rr_night_avg, rr_night_max, wrist_temp, rhr, sleep_min, hr_alerts, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(date) DO UPDATE SET
       sleep_hr_median = excluded.sleep_hr_median,
       sleep_hr_min = excluded.sleep_hr_min,
       sleep_hr_max = excluded.sleep_hr_max,
       hrv_avg = excluded.hrv_avg,
       hrv_max = excluded.hrv_max,
       spo2_night_avg = excluded.spo2_night_avg,
       spo2_night_min = excluded.spo2_night_min,
       spo2_day_min = excluded.spo2_day_min,
       rr_night_avg = excluded.rr_night_avg,
       rr_night_max = excluded.rr_night_max,
       wrist_temp = excluded.wrist_temp,
       rhr = excluded.rhr,
       sleep_min = excluded.sleep_min,
       hr_alerts = excluded.hr_alerts,
       updated_at = excluded.updated_at`,
  );

  for (let i = 0; i < summaries.length; i += BATCH_SIZE) {
    const chunk = summaries.slice(i, i + BATCH_SIZE);
    await db.batch(
      chunk.map((s) =>
        upsertStmt.bind(
          s.date,
          s.sleep_hr_median,
          s.sleep_hr_min,
          s.sleep_hr_max,
          s.hrv_avg,
          s.hrv_max,
          s.spo2_night_avg,
          s.spo2_night_min,
          s.spo2_day_min,
          s.rr_night_avg,
          s.rr_night_max,
          s.wrist_temp,
          s.rhr,
          s.sleep_min,
          s.hr_alerts,
          nowIso,
        ),
      ),
    );
  }

  return dates;
}

export interface ManualLogRow {
  id: number;
  ts: string;
  kind: "weight" | "medication" | "body_temp" | "bp" | "note";
  value: number | null;
  value2: number | null;
  unit: string;
  notes: string;
  created_at: string;
}

export interface ShareLinkRow {
  token_hash: string;
  label: string;
  days_window: number;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export interface DashboardQuery {
  days?: number;
  from?: string;
  to?: string;
}

export async function getDashboardData(db: D1Database, query: number | DashboardQuery) {
  const opts: DashboardQuery = typeof query === "number" ? { days: query } : query;
  const isCustom = Boolean(opts.from && opts.to);

  let nights: DailySummaryRow[];
  let startTs: string;
  let endTs: string | null = null;

  if (isCustom) {
    const [from, to] = opts.from! <= opts.to! ? [opts.from!, opts.to!] : [opts.to!, opts.from!];
    const nightsRes = await db
      .prepare(
        `SELECT date, sleep_hr_median, sleep_hr_min, sleep_hr_max,
                hrv_avg, hrv_max, spo2_night_avg, spo2_night_min, spo2_day_min,
                rr_night_avg, rr_night_max, wrist_temp, rhr, sleep_min, hr_alerts
         FROM daily_summary
         WHERE date >= ? AND date <= ?
         ORDER BY date ASC
         LIMIT 366`,
      )
      .bind(from, to)
      .all<DailySummaryRow>();
    nights = nightsRes.results;
    startTs = `${from} 00:00:00`;
    endTs = `${to} 23:59:59`;
  } else {
    const safeDays = Math.min(Math.max(Math.trunc(opts.days ?? 30) || 30, 1), 365);
    const nightsRes = await db
      .prepare(
        `SELECT date, sleep_hr_median, sleep_hr_min, sleep_hr_max,
                hrv_avg, hrv_max, spo2_night_avg, spo2_night_min, spo2_day_min,
                rr_night_avg, rr_night_max, wrist_temp, rhr, sleep_min, hr_alerts
         FROM daily_summary
         ORDER BY date DESC
         LIMIT ?`,
      )
      .bind(safeDays)
      .all<DailySummaryRow>();
    nights = [...nightsRes.results].reverse();
    startTs = nights.length > 0 ? `${nights[0].date} 00:00:00` : "1970-01-01 00:00:00";
  }

  const [bodyTempRes, manualRes, workoutsRes] = await Promise.all([
    endTs
      ? db
          .prepare(
            `SELECT ts, value
             FROM raw_samples
             WHERE metric = 'body_temperature' AND ts >= ? AND ts <= ?
             ORDER BY ts ASC`,
          )
          .bind(startTs, endTs)
          .all<{ ts: string; value: number }>()
      : db
          .prepare(
            `SELECT ts, value
             FROM raw_samples
             WHERE metric = 'body_temperature' AND ts >= ?
             ORDER BY ts ASC`,
          )
          .bind(startTs)
          .all<{ ts: string; value: number }>(),
    endTs
      ? db
          .prepare(
            `SELECT id, ts, kind, value, value2, unit, notes, created_at
             FROM manual_logs
             WHERE ts >= ? AND ts <= ?
             ORDER BY ts DESC
             LIMIT 200`,
          )
          .bind(startTs, endTs)
          .all<ManualLogRow>()
      : db
          .prepare(
            `SELECT id, ts, kind, value, value2, unit, notes, created_at
             FROM manual_logs
             ORDER BY ts DESC
             LIMIT 200`,
          )
          .all<ManualLogRow>(),
    endTs
      ? db
          .prepare(
            `SELECT id, start_ts, end_ts, name, duration_min, active_kcal, avg_hr
             FROM workouts
             WHERE start_ts >= ? AND start_ts <= ?
             ORDER BY start_ts DESC
             LIMIT 100`,
          )
          .bind(startTs, endTs)
          .all<WorkoutRecord>()
      : db
          .prepare(
            `SELECT id, start_ts, end_ts, name, duration_min, active_kcal, avg_hr
             FROM workouts
             WHERE start_ts >= ?
             ORDER BY start_ts DESC
             LIMIT 100`,
          )
          .bind(startTs)
          .all<WorkoutRecord>(),
  ]);

  return {
    nights,
    bodyTemps: bodyTempRes.results,
    manualLogs: manualRes.results,
    workouts: workoutsRes.results,
  };
}

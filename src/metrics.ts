export type CanonicalMetric =
  | "heart_rate"
  | "heart_rate_variability"
  | "blood_oxygen_saturation"
  | "respiratory_rate"
  | "apple_sleeping_wrist_temperature"
  | "body_temperature"
  | "resting_heart_rate"
  | "sleep_asleep_min"
  | "high_heart_rate_event";

export interface RawSample {
  metric: CanonicalMetric;
  ts: string; // Local wall-clock "YYYY-MM-DD HH:MM:SS"
  value: number;
  unit: string;
  source: string;
}

export interface WorkoutRecord {
  id: string;
  start_ts: string;
  end_ts: string;
  name: string;
  duration_min: number;
  active_kcal: number | null;
  avg_hr: number | null;
}

export interface DailySummaryRow {
  date: string;
  sleep_hr_median: number | null;
  sleep_hr_min: number | null;
  sleep_hr_max: number | null;
  hrv_avg: number | null;
  hrv_max: number | null;
  spo2_night_avg: number | null;
  spo2_night_min: number | null;
  spo2_day_min: number | null;
  rr_night_avg: number | null;
  rr_night_max: number | null;
  wrist_temp: number | null;
  rhr: number | null;
  sleep_min: number;
  hr_alerts: number;
}

const METRIC_ALIASES: Record<string, CanonicalMetric> = {
  heart_rate: "heart_rate",
  hkquantitytypeidentifierheartrate: "heart_rate",
  heart_rate_variability: "heart_rate_variability",
  heart_rate_variability_sdnn: "heart_rate_variability",
  hkquantitytypeidentifierheartratevariabilitysdnn: "heart_rate_variability",
  blood_oxygen_saturation: "blood_oxygen_saturation",
  oxygen_saturation: "blood_oxygen_saturation",
  hkquantitytypeidentifieroxygensaturation: "blood_oxygen_saturation",
  respiratory_rate: "respiratory_rate",
  hkquantitytypeidentifierrespiratoryrate: "respiratory_rate",
  apple_sleeping_wrist_temperature: "apple_sleeping_wrist_temperature",
  sleeping_wrist_temperature: "apple_sleeping_wrist_temperature",
  hkquantitytypeidentifierapplesleepingwristtemperature: "apple_sleeping_wrist_temperature",
  body_temperature: "body_temperature",
  hkquantitytypeidentifierbodytemperature: "body_temperature",
  resting_heart_rate: "resting_heart_rate",
  hkquantitytypeidentifierrestingheartrate: "resting_heart_rate",
  sleep_asleep_min: "sleep_asleep_min",
  high_heart_rate_event: "high_heart_rate_event",
  hkcategorytypeidentifierhighheartrateevent: "high_heart_rate_event",
};

/**
 * Normaliza timestamps do Health Auto Export ("2026-11-23 02:15:00 -0300")
 * ou ISO ("2026-11-23T02:15:00-03:00") preservando a hora local ("YYYY-MM-DD HH:MM:SS").
 */
export function normalizeLocalTimestamp(input: string): string | null {
  if (!input || typeof input !== "string") return null;
  const cleaned = input.trim().replace("T", " ");
  const match = cleaned.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})/);
  if (match) return `${match[1]} ${match[2]}`;
  const shortMatch = cleaned.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2})$/);
  if (shortMatch) return `${shortMatch[1]} ${shortMatch[2]}:00`;
  const dateOnly = cleaned.match(/^(\d{4}-\d{2}-\d{2})$/);
  if (dateOnly) return `${dateOnly[1]} 00:00:00`;
  return null;
}

export function addDaysToDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function parseClock(ts: string): { date: string; hour: number; minute: number } {
  const date = ts.slice(0, 10);
  const hour = Number(ts.slice(11, 13));
  const minute = Number(ts.slice(14, 16));
  return { date, hour, minute };
}

function toNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function round(val: number, decimals = 1): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Parseia payload do Health Auto Export JSON v2 OU payload normalizado do script import_xml.py.
 */
export function parseIngestPayload(body: unknown): {
  samples: RawSample[];
  workouts: WorkoutRecord[];
} {
  const samples: RawSample[] = [];
  const workouts: WorkoutRecord[] = [];
  if (!body || typeof body !== "object") return { samples, workouts };

  const root = body as Record<string, unknown>;

  // Formato direto usado pelo import_xml.py: { samples: [...], workouts: [...] }
  if (Array.isArray(root.samples)) {
    for (const item of root.samples) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const metric = METRIC_ALIASES[String(rec.metric ?? "").toLowerCase()];
      const ts = normalizeLocalTimestamp(String(rec.ts ?? ""));
      const val = toNumber(rec.value);
      if (!metric || !ts || val === null) continue;
      const normalizedVal =
        metric === "blood_oxygen_saturation" && val <= 1.5 ? val * 100 : val;
      samples.push({
        metric,
        ts,
        value: normalizedVal,
        unit: String(rec.unit ?? ""),
        source: String(rec.source ?? "xml"),
      });
    }
  }

  // Formato oficial Health Auto Export JSON v2: { data: { metrics: [...], workouts: [...] } }
  const dataObj =
    root.data && typeof root.data === "object"
      ? (root.data as Record<string, unknown>)
      : root;

  if (Array.isArray(dataObj.metrics)) {
    for (const m of dataObj.metrics) {
      if (!m || typeof m !== "object") continue;
      const metricObj = m as Record<string, unknown>;
      const rawName = String(metricObj.name ?? "").toLowerCase().trim();
      const units = String(metricObj.units ?? "");
      const points = Array.isArray(metricObj.data) ? metricObj.data : [];

      if (rawName === "sleep_analysis") {
        parseSleepPoints(points, units, samples);
        continue;
      }

      const canonical = METRIC_ALIASES[rawName];
      if (!canonical) continue;

      for (const pt of points) {
        if (!pt || typeof pt !== "object") continue;
        const p = pt as Record<string, unknown>;
        const ts = normalizeLocalTimestamp(String(p.date ?? p.startDate ?? ""));
        if (!ts) continue;

        // Health Auto Export usa `qty` na maioria das métricas e `Avg` no heart_rate agregado
        const val = toNumber(p.qty ?? p.Avg ?? p.avg ?? p.value);
        if (val === null) continue;

        const normalizedVal =
          canonical === "blood_oxygen_saturation" && val <= 1.5 ? val * 100 : val;

        samples.push({
          metric: canonical,
          ts,
          value: normalizedVal,
          unit: units,
          source: String(p.source ?? "hae"),
        });
      }
    }
  }

  const rawWorkouts = Array.isArray(dataObj.workouts)
    ? dataObj.workouts
    : Array.isArray(root.workouts)
      ? root.workouts
      : [];

  for (const w of rawWorkouts) {
    if (!w || typeof w !== "object") continue;
    const wk = w as Record<string, unknown>;
    const startTs = normalizeLocalTimestamp(String(wk.start ?? wk.start_ts ?? wk.startDate ?? ""));
    const endTs = normalizeLocalTimestamp(String(wk.end ?? wk.end_ts ?? wk.endDate ?? ""));
    if (!startTs || !endTs) continue;

    const name = String(wk.name ?? wk.workoutActivityType ?? "Treino").trim();
    const durationRaw = toNumber(wk.duration ?? wk.duration_min);
    // Health Auto Export envia duration em segundos; nosso importador pode enviar duration_min
    const durationMin =
      wk.duration_min !== undefined && durationRaw !== null
        ? round(durationRaw, 1)
        : durationRaw !== null
          ? round(durationRaw > 600 ? durationRaw / 60 : durationRaw, 1)
          : 0;

    const kcalObj = wk.activeEnergyBurned as Record<string, unknown> | undefined;
    const activeKcal = toNumber(wk.active_kcal ?? kcalObj?.qty ?? wk.activeEnergy);

    const hrObj = wk.heartRateData as Record<string, unknown> | undefined;
    const avgHr = toNumber(wk.avg_hr ?? hrObj?.avg ?? wk.avgHeartRate);

    const id = String(wk.id ?? `${startTs}_${name}`);
    workouts.push({
      id,
      start_ts: startTs,
      end_ts: endTs,
      name,
      duration_min: durationMin,
      active_kcal: activeKcal !== null ? round(activeKcal, 0) : null,
      avg_hr: avgHr !== null ? round(avgHr, 1) : null,
    });
  }

  return { samples, workouts };
}

function parseSleepPoints(points: unknown[], units: string, out: RawSample[]): void {
  const isHours = units.toLowerCase().includes("hr") || units.toLowerCase().includes("hour");
  for (const pt of points) {
    if (!pt || typeof pt !== "object") continue;
    const p = pt as Record<string, unknown>;

    // Formato 1: estágio individual (startDate / endDate + value contendo "Asleep" / "Core" / "Deep" / "REM")
    if (p.startDate && p.endDate && typeof p.value === "string") {
      const valStr = p.value.toLowerCase();
      if (
        valStr.includes("asleep") ||
        valStr.includes("core") ||
        valStr.includes("deep") ||
        valStr.includes("rem")
      ) {
        const startTs = normalizeLocalTimestamp(String(p.startDate));
        const endTs = normalizeLocalTimestamp(String(p.endDate));
        if (!startTs || !endTs) continue;
        const mins =
          (Date.parse(endTs.replace(" ", "T") + "Z") -
            Date.parse(startTs.replace(" ", "T") + "Z")) /
          60000;
        if (mins > 0 && mins < 600) {
          out.push({
            metric: "sleep_asleep_min",
            ts: startTs,
            value: round(mins, 2),
            unit: "min",
            source: "hae",
          });
        }
      }
      continue;
    }

    // Formato 2: agregado diário do Health Auto Export ({ date, totalSleep | asleep | core+deep+rem })
    const ts = normalizeLocalTimestamp(String(p.sleepStart ?? p.date ?? ""));
    if (!ts) continue;

    let total = toNumber(p.totalSleep ?? p.asleep);
    if (total === null) {
      const stages = [toNumber(p.core), toNumber(p.deep), toNumber(p.rem)].filter(
        (v): v is number => v !== null,
      );
      if (stages.length > 0) {
        total = stages.reduce((acc, v) => acc + v, 0);
      }
    }
    if (total === null || total <= 0) continue;

    // Heurística segura: se unidade for horas ou valor <= 16, converte horas → minutos
    const mins = isHours || total <= 16 ? total * 60 : total;
    if (mins > 0 && mins < 960) {
      out.push({
        metric: "sleep_asleep_min",
        ts,
        value: round(mins, 1),
        unit: "min",
        source: "hae",
      });
    }
  }
}

/**
 * Retorna os dias (wake dates) cujo daily_summary pode ser afetado por um conjunto de amostras.
 */
export function affectedWakeDates(samples: RawSample[]): string[] {
  const set = new Set<string>();
  for (const s of samples) {
    const { date, hour } = parseClock(s.ts);
    set.add(date);
    if (hour >= 17) {
      set.add(addDaysToDate(date, 1));
    }
  }
  return Array.from(set).sort();
}

/**
 * Calcula exatamente o daily_summary de um conjunto de datas usando as regras do extract_dash.py:
 * - FC de sono: mediana das amostras <= 100 bpm entre 22:00 (D-1) e 06:45 (D)
 * - FR e SpO2 noturnos: 22:00 (D-1) .. 07:30 (D)
 * - Sono: soma dos intervalos Asleep (início >= 17:00 atribuído a D+1)
 * - VFC, SpO2 dia, temp. pulso, RHR e alertas de FC: atribuídos ao próprio dia D
 */
export function computeDailySummaries(
  samples: RawSample[],
  targetDates: string[],
): DailySummaryRow[] {
  const targetSet = new Set(targetDates);

  const nightHr = new Map<string, number[]>();
  const nightRr = new Map<string, number[]>();
  const nightSpo2 = new Map<string, number[]>();
  const daySpo2 = new Map<string, number[]>();
  const dayHrv = new Map<string, number[]>();
  const wrist = new Map<string, number>();
  const rhr = new Map<string, number>();
  const sleepMin = new Map<string, number>();
  const hrAlerts = new Map<string, number>();

  const push = (map: Map<string, number[]>, key: string, val: number) => {
    if (!targetSet.has(key)) return;
    const arr = map.get(key);
    if (arr) arr.push(val);
    else map.set(key, [val]);
  };

  for (const s of samples) {
    const { date, hour, minute } = parseClock(s.ts);

    switch (s.metric) {
      case "heart_rate": {
        if (hour >= 22) {
          push(nightHr, addDaysToDate(date, 1), s.value);
        } else if (hour < 6 || (hour === 6 && minute <= 45)) {
          push(nightHr, date, s.value);
        }
        break;
      }
      case "respiratory_rate": {
        if (hour >= 22 || hour < 7 || (hour === 7 && minute < 30)) {
          const key = hour >= 22 ? addDaysToDate(date, 1) : date;
          push(nightRr, key, s.value);
        }
        break;
      }
      case "blood_oxygen_saturation": {
        if (hour >= 22 || hour < 7 || (hour === 7 && minute < 30)) {
          const key = hour >= 22 ? addDaysToDate(date, 1) : date;
          push(nightSpo2, key, s.value);
        }
        push(daySpo2, date, s.value);
        break;
      }
      case "heart_rate_variability": {
        push(dayHrv, date, s.value);
        break;
      }
      case "apple_sleeping_wrist_temperature": {
        if (targetSet.has(date)) wrist.set(date, s.value);
        break;
      }
      case "resting_heart_rate": {
        if (targetSet.has(date)) rhr.set(date, s.value);
        break;
      }
      case "sleep_asleep_min": {
        const key = hour >= 17 ? addDaysToDate(date, 1) : date;
        if (targetSet.has(key)) {
          sleepMin.set(key, (sleepMin.get(key) ?? 0) + s.value);
        }
        break;
      }
      case "high_heart_rate_event": {
        if (targetSet.has(date)) {
          hrAlerts.set(date, (hrAlerts.get(date) ?? 0) + 1);
        }
        break;
      }
      default:
        break;
    }
  }

  return targetDates.map((date) => {
    const hr = nightHr.get(date) ?? [];
    const resting = hr.filter((v) => v <= 100);
    const hrForMedian = resting.length > 0 ? resting : hr;
    const hrMed = median(hrForMedian);

    const hrv = dayHrv.get(date) ?? [];
    const nSpo2 = nightSpo2.get(date) ?? [];
    const dSpo2 = daySpo2.get(date) ?? [];
    const nRr = nightRr.get(date) ?? [];

    return {
      date,
      sleep_hr_median: hrMed !== null ? round(hrMed, 1) : null,
      sleep_hr_min: hr.length ? round(Math.min(...hr), 1) : null,
      sleep_hr_max: hr.length ? round(Math.max(...hr), 1) : null,
      hrv_avg: hrv.length ? round(hrv.reduce((a, b) => a + b, 0) / hrv.length, 1) : null,
      hrv_max: hrv.length ? round(Math.max(...hrv), 1) : null,
      spo2_night_avg: nSpo2.length ? round(nSpo2.reduce((a, b) => a + b, 0) / nSpo2.length, 1) : null,
      spo2_night_min: nSpo2.length ? Math.round(Math.min(...nSpo2)) : null,
      spo2_day_min: dSpo2.length ? Math.round(Math.min(...dSpo2)) : null,
      rr_night_avg: nRr.length ? round(nRr.reduce((a, b) => a + b, 0) / nRr.length, 1) : null,
      rr_night_max: nRr.length ? round(Math.max(...nRr), 1) : null,
      wrist_temp: wrist.has(date) ? round(wrist.get(date)!, 2) : null,
      rhr: rhr.has(date) ? round(rhr.get(date)!, 1) : null,
      sleep_min: Math.round(sleepMin.get(date) ?? 0),
      hr_alerts: hrAlerts.get(date) ?? 0,
    };
  });
}

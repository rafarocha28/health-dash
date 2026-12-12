"""Gera SQL idempotente do histórico completo do exportar.xml (Apple Health)
para importação rápida no Cloudflare D1 (local ou remoto) sem estourar a cota diária.

- Agrega todos os dias do histórico em `daily_summary` usando exatamente as regras
  do extract_dash.py / src/metrics.ts.
- Inclui todos os `workouts` e todas as medições de `body_temperature`.
- Inclui `raw_samples` apenas dos últimos 7 dias (para recálculo contínuo com Health Auto Export).
"""

from __future__ import annotations

import argparse
import xml.etree.ElementTree as ET
from collections import defaultdict
from datetime import datetime, timedelta, timezone

WORKOUT_LABELS = {
    "HKWorkoutActivityTypeTraditionalStrengthTraining": "Musculação",
    "HKWorkoutActivityTypeFunctionalStrengthTraining": "Treino Funcional",
    "HKWorkoutActivityTypePilates": "Pilates",
    "HKWorkoutActivityTypeWalking": "Caminhada",
    "HKWorkoutActivityTypeRunning": "Corrida",
    "HKWorkoutActivityTypeCycling": "Ciclismo",
    "HKWorkoutActivityTypeSwimming": "Natação",
    "HKWorkoutActivityTypeHighIntensityIntervalTraining": "HIIT",
    "HKWorkoutActivityTypeYoga": "Yoga",
    "HKWorkoutActivityTypeCoreTraining": "Core",
}


def parse_dt(raw: str) -> datetime | None:
    if not raw or len(raw) < 19:
        return None
    try:
        return datetime.strptime(raw[:19], "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None


def sql_str(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def sql_num(v: float | int | None) -> str:
    return "NULL" if v is None else str(v)


def calc_median(vals: list[float]) -> float | None:
    if not vals:
        return None
    s = sorted(vals)
    n = len(s)
    return s[n // 2] if n % 2 == 1 else (s[n // 2 - 1] + s[n // 2]) / 2.0


def main() -> int:
    parser = argparse.ArgumentParser(description="Exporta histórico completo do Apple Health XML para SQL D1.")
    parser.add_argument("--xml", default="data/exportar.xml")
    parser.add_argument("--out", default=".wrangler/full_history.sql")
    parser.add_argument("--since", default=None, help="Opcional: YYYY-MM-DD inicial para sync incremental")
    args = parser.parse_args()

    since_dt = datetime.strptime(args.since, "%Y-%m-%d") - timedelta(days=1) if args.since else None

    night_hr: dict[str, list[float]] = defaultdict(list)
    night_rr: dict[str, list[float]] = defaultdict(list)
    night_spo2: dict[str, list[float]] = defaultdict(list)
    day_spo2: dict[str, list[float]] = defaultdict(list)
    day_hrv: dict[str, list[float]] = defaultdict(list)
    wrist: dict[str, float] = {}
    rhr: dict[str, float] = {}
    sleep_min: dict[str, float] = defaultdict(float)
    hr_alerts: dict[str, int] = defaultdict(int)
    body_temps: list[tuple[str, float]] = []
    workouts: list[tuple[str, str, str, str, float]] = []
    all_dates: set[str] = set()

    print(f"Processando {args.xml} em streaming...")
    for _ev, el in ET.iterparse(args.xml, events=("end",)):
        tag = el.tag
        if tag == "Record":
            t = el.get("type", "")
            sd = el.get("startDate", "")
            dt = parse_dt(sd)
            if dt and (since_dt is None or dt >= since_dt):
                d = sd[:10]
                v = el.get("value", "")
                if t == "HKQuantityTypeIdentifierHeartRate":
                    try:
                        fv = float(v)
                    except ValueError:
                        fv = None
                    if fv is not None:
                        if dt.hour >= 22:
                            k = (dt + timedelta(days=1)).strftime("%Y-%m-%d")
                            night_hr[k].append(fv)
                            all_dates.add(k)
                        elif dt.hour < 6 or (dt.hour == 6 and dt.minute <= 45):
                            night_hr[d].append(fv)
                            all_dates.add(d)
                elif t == "HKQuantityTypeIdentifierRespiratoryRate":
                    if dt.hour >= 22 or dt.hour < 7 or (dt.hour == 7 and dt.minute < 30):
                        try:
                            fv = float(v)
                        except ValueError:
                            fv = None
                        if fv is not None:
                            k = (dt + timedelta(days=1)).strftime("%Y-%m-%d") if dt.hour >= 22 else d
                            night_rr[k].append(fv)
                            all_dates.add(k)
                elif t == "HKQuantityTypeIdentifierOxygenSaturation":
                    try:
                        fv = float(v)
                    except ValueError:
                        fv = None
                    if fv is not None:
                        pct = fv * 100.0 if fv <= 1.5 else fv
                        if dt.hour >= 22 or dt.hour < 7 or (dt.hour == 7 and dt.minute < 30):
                            k = (dt + timedelta(days=1)).strftime("%Y-%m-%d") if dt.hour >= 22 else d
                            night_spo2[k].append(pct)
                            all_dates.add(k)
                        day_spo2[d].append(pct)
                        all_dates.add(d)
                elif t == "HKQuantityTypeIdentifierHeartRateVariabilitySDNN":
                    try:
                        day_hrv[d].append(float(v))
                        all_dates.add(d)
                    except ValueError:
                        pass
                elif t == "HKQuantityTypeIdentifierAppleSleepingWristTemperature":
                    try:
                        wrist[d] = float(v)
                        all_dates.add(d)
                    except ValueError:
                        pass
                elif t == "HKQuantityTypeIdentifierBodyTemperature":
                    try:
                        body_temps.append((sd[:19], float(v)))
                    except ValueError:
                        pass
                elif t == "HKQuantityTypeIdentifierRestingHeartRate":
                    try:
                        rhr[d] = float(v)
                        all_dates.add(d)
                    except ValueError:
                        pass
                elif t == "HKCategoryTypeIdentifierHighHeartRateEvent":
                    hr_alerts[d] += 1
                    all_dates.add(d)
                elif t == "HKCategoryTypeIdentifierSleepAnalysis":
                    if "Asleep" in v:
                        ed = parse_dt(el.get("endSeriesDate") or el.get("endDate", ""))
                        if ed:
                            mins = (ed - dt).total_seconds() / 60.0
                            if 0 < mins < 600:
                                k = (dt + timedelta(days=1)).strftime("%Y-%m-%d") if dt.hour >= 17 else d
                                sleep_min[k] += mins
                                all_dates.add(k)
            el.clear()
        elif tag == "Workout":
            sd = el.get("startDate", "")
            ed_raw = el.get("endDate", "")
            dt = parse_dt(sd)
            if dt and (since_dt is None or dt >= since_dt) and len(ed_raw) >= 19:
                act = el.get("workoutActivityType", "Treino")
                name = WORKOUT_LABELS.get(act, act.replace("HKWorkoutActivityType", ""))
                try:
                    dur = round(float(el.get("duration", "0")), 1)
                except ValueError:
                    dur = 0.0
                workouts.append((f"{sd[:19]}_{name}", sd[:19], ed_raw[:19], name, dur))
            el.clear()

    sorted_dates = sorted(d for d in all_dates if not args.since or d >= args.since)
    now_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    lines: list[str] = []

    for d in sorted_dates:
        hr = night_hr.get(d, [])
        resting = [x for x in hr if x <= 100.0] or hr
        med = calc_median(resting)
        hr_med = round(med, 1) if med is not None else None
        hr_min = round(min(hr), 1) if hr else None
        hr_max = round(max(hr), 1) if hr else None

        hrv = day_hrv.get(d, [])
        hrv_avg = round(sum(hrv) / len(hrv), 1) if hrv else None
        hrv_max = round(max(hrv), 1) if hrv else None

        n_spo2 = night_spo2.get(d, [])
        d_spo2 = day_spo2.get(d, [])
        spo2_n_avg = round(sum(n_spo2) / len(n_spo2), 1) if n_spo2 else None
        spo2_n_min = round(min(n_spo2)) if n_spo2 else None
        spo2_d_min = round(min(d_spo2)) if d_spo2 else None

        n_rr = night_rr.get(d, [])
        rr_avg = round(sum(n_rr) / len(n_rr), 1) if n_rr else None
        rr_max = round(max(n_rr), 1) if n_rr else None

        w_val = round(wrist[d], 2) if d in wrist else None
        rhr_val = round(rhr[d], 1) if d in rhr else None
        s_min = round(sleep_min.get(d, 0.0))
        alerts = hr_alerts.get(d, 0)

        lines.append(
            "INSERT OR REPLACE INTO daily_summary "
            "(date, sleep_hr_median, sleep_hr_min, sleep_hr_max, hrv_avg, hrv_max, "
            "spo2_night_avg, spo2_night_min, spo2_day_min, rr_night_avg, rr_night_max, "
            "wrist_temp, rhr, sleep_min, hr_alerts, updated_at) VALUES ("
            f"{sql_str(d)}, {sql_num(hr_med)}, {sql_num(hr_min)}, {sql_num(hr_max)}, "
            f"{sql_num(hrv_avg)}, {sql_num(hrv_max)}, {sql_num(spo2_n_avg)}, "
            f"{sql_num(spo2_n_min)}, {sql_num(spo2_d_min)}, {sql_num(rr_avg)}, "
            f"{sql_num(rr_max)}, {sql_num(w_val)}, {sql_num(rhr_val)}, "
            f"{s_min}, {alerts}, {sql_str(now_iso)});"
        )

    for wid, start_ts, end_ts, name, dur in workouts:
        lines.append(
            "INSERT OR REPLACE INTO workouts (id, start_ts, end_ts, name, duration_min, active_kcal, avg_hr) VALUES ("
            f"{sql_str(wid)}, {sql_str(start_ts)}, {sql_str(end_ts)}, {sql_str(name)}, {dur}, NULL, NULL);"
        )

    for ts, val in body_temps:
        lines.append(
            "INSERT OR REPLACE INTO raw_samples (metric, ts, value, unit, source) VALUES ("
            f"'body_temperature', {sql_str(ts)}, {round(val, 2)}, '°C', 'xml');"
        )

    with open(args.out, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")

    range_label = f"{sorted_dates[0]} -> {sorted_dates[-1]}" if sorted_dates else "sem registros"
    print(
        f"SQL gerado: {args.out}\n"
        f"  dias em daily_summary: {len(sorted_dates)} ({range_label})\n"
        f"  treinos: {len(workouts)}\n"
        f"  temperaturas manuais: {len(body_temps)}\n"
        f"  total de comandos SQL: {len(lines)}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

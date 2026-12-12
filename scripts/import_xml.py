"""Importador CLI do exportar.xml (Apple Health) para POST /api/ingest.

Usa ET.iterparse em streaming para não estourar memória mesmo em XMLs de 400+ MB.
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime

RECORD_MAP = {
    "HKQuantityTypeIdentifierHeartRate": ("heart_rate", "bpm"),
    "HKQuantityTypeIdentifierHeartRateVariabilitySDNN": ("heart_rate_variability", "ms"),
    "HKQuantityTypeIdentifierOxygenSaturation": ("blood_oxygen_saturation", "%"),
    "HKQuantityTypeIdentifierRespiratoryRate": ("respiratory_rate", "count/min"),
    "HKQuantityTypeIdentifierAppleSleepingWristTemperature": ("apple_sleeping_wrist_temperature", "°C"),
    "HKQuantityTypeIdentifierBodyTemperature": ("body_temperature", "°C"),
    "HKQuantityTypeIdentifierRestingHeartRate": ("resting_heart_rate", "bpm"),
}

WORKOUT_LABELS = {
    "HKWorkoutActivityTypeTraditionalStrengthTraining": "Musculação",
    "HKWorkoutActivityTypeFunctionalStrengthTraining": "Treino Funcional",
    "HKWorkoutActivityTypePilates": "Pilates",
    "HKWorkoutActivityTypeWalking": "Caminhada",
    "HKWorkoutActivityTypeRunning": "Corrida",
    "HKWorkoutActivityTypeCycling": "Ciclismo",
}


def parse_dt(raw: str) -> datetime | None:
    if not raw or len(raw) < 19:
        return None
    try:
        return datetime.strptime(raw[:19], "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None


def post_batch(url: str, api_key: str, samples: list[dict], workouts: list[dict]) -> dict:
    payload = json.dumps({"samples": samples, "workouts": workouts}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "X-API-Key": api_key,
        },
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main() -> int:
    parser = argparse.ArgumentParser(description="Importa exportar.xml do Apple Health para o Worker.")
    parser.add_argument("--xml", default="data/exportar.xml", help="Caminho do exportar.xml")
    parser.add_argument("--since", default="2026-11-01", help="Data inicial YYYY-MM-DD (inclusive)")
    parser.add_argument("--url", default="http://127.0.0.1:8787/api/ingest", help="URL do endpoint /api/ingest")
    parser.add_argument("--api-key", default="dev-ingest-key-troque-em-producao", help="Valor do header X-API-Key")
    parser.add_argument("--batch-size", type=int, default=400, help="Amostras por POST")
    args = parser.parse_args()

    since_dt = datetime.strptime(args.since, "%Y-%m-%d")
    samples: list[dict] = []
    workouts: list[dict] = []
    total_samples = 0
    total_workouts = 0

    def flush() -> None:
        nonlocal total_samples, total_workouts
        if not samples and not workouts:
            return
        res = post_batch(args.url, args.api_key, samples, workouts)
        total_samples += res.get("samplesSaved", 0)
        total_workouts += res.get("workoutsSaved", 0)
        print(
            f"  lote enviado: +{res.get('samplesSaved', 0)} amostras, "
            f"+{res.get('workoutsSaved', 0)} treinos "
            f"(dias recalculados: {len(res.get('recomputedDates', []))})"
        )
        samples.clear()
        workouts.clear()

    print(f"Lendo {args.xml} a partir de {args.since}...")

    for _ev, el in ET.iterparse(args.xml, events=("end",)):
        tag = el.tag
        if tag == "Record":
            sd = el.get("startDate", "")
            dt = parse_dt(sd)
            if dt and dt >= since_dt:
                t = el.get("type", "")
                ts = sd[:19]
                if t in RECORD_MAP:
                    metric, unit = RECORD_MAP[t]
                    try:
                        val = float(el.get("value", ""))
                    except ValueError:
                        val = None
                    if val is not None:
                        samples.append({"metric": metric, "ts": ts, "value": val, "unit": unit, "source": "xml"})
                elif t == "HKCategoryTypeIdentifierHighHeartRateEvent":
                    samples.append({"metric": "high_heart_rate_event", "ts": ts, "value": 1, "unit": "event", "source": "xml"})
                elif t == "HKCategoryTypeIdentifierSleepAnalysis":
                    val_str = el.get("value", "")
                    if "Asleep" in val_str:
                        ed = parse_dt(el.get("endSeriesDate") or el.get("endDate", ""))
                        if ed:
                            mins = (ed - dt).total_seconds() / 60.0
                            if 0 < mins < 600:
                                samples.append({"metric": "sleep_asleep_min", "ts": ts, "value": round(mins, 2), "unit": "min", "source": "xml"})
            el.clear()
        elif tag == "Workout":
            sd = el.get("startDate", "")
            ed_raw = el.get("endDate", "")
            dt = parse_dt(sd)
            if dt and dt >= since_dt and len(ed_raw) >= 19:
                act = el.get("workoutActivityType", "Treino")
                name = WORKOUT_LABELS.get(act, act.replace("HKWorkoutActivityType", ""))
                try:
                    dur = float(el.get("duration", "0"))
                except ValueError:
                    dur = 0.0
                workouts.append({
                    "id": f"{sd[:19]}_{name}",
                    "start_ts": sd[:19],
                    "end_ts": ed_raw[:19],
                    "name": name,
                    "duration_min": round(dur, 1),
                    "active_kcal": None,
                    "avg_hr": None,
                })
            el.clear()

        if len(samples) >= args.batch_size:
            flush()

    flush()
    print(f"Concluído: {total_samples} amostras e {total_workouts} treinos importados.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except urllib.error.HTTPError as exc:
        print(f"Erro HTTP {exc.code}: {exc.read().decode('utf-8', errors='replace')}", file=sys.stderr)
        raise SystemExit(1)

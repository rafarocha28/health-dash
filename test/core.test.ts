import { describe, expect, it } from "vitest";
import {
  constantTimeEqual,
  createSessionToken,
  verifySessionToken,
} from "../src/auth";
import {
  computeDailySummaries,
  parseIngestPayload,
  type RawSample,
} from "../src/metrics";

describe("cálculos noturnos (paridade com extract_dash.py)", () => {
  it("atribui janela 22h–6h45 à manhã seguinte e usa mediana de FC <= 100 bpm", () => {
    const samples: RawSample[] = [
      // Noite de 22->23 (atribuída a 2026-11-23)
      { metric: "heart_rate", ts: "2026-11-22 22:30:00", value: 70, unit: "bpm", source: "xml" },
      { metric: "heart_rate", ts: "2026-11-23 01:00:00", value: 74, unit: "bpm", source: "xml" },
      { metric: "heart_rate", ts: "2026-11-23 03:00:00", value: 72, unit: "bpm", source: "xml" },
      { metric: "heart_rate", ts: "2026-11-23 06:45:00", value: 125, unit: "bpm", source: "xml" }, // >100 ignorado na mediana
      { metric: "heart_rate", ts: "2026-11-23 06:46:00", value: 60, unit: "bpm", source: "xml" }, // fora da janela
      // SpO2 noturno e diurno
      { metric: "blood_oxygen_saturation", ts: "2026-11-22 23:00:00", value: 96, unit: "%", source: "xml" },
      { metric: "blood_oxygen_saturation", ts: "2026-11-23 05:00:00", value: 92, unit: "%", source: "xml" },
      { metric: "blood_oxygen_saturation", ts: "2026-11-23 14:00:00", value: 98, unit: "%", source: "xml" },
      // Sono iniciado >= 17h vai para o dia seguinte
      { metric: "sleep_asleep_min", ts: "2026-11-22 23:10:00", value: 180, unit: "min", source: "xml" },
      { metric: "sleep_asleep_min", ts: "2026-11-23 02:30:00", value: 240, unit: "min", source: "xml" },
      // VFC, pulso e alerta no dia 23
      { metric: "heart_rate_variability", ts: "2026-11-23 08:00:00", value: 44, unit: "ms", source: "xml" },
      { metric: "heart_rate_variability", ts: "2026-11-23 12:00:00", value: 52, unit: "ms", source: "xml" },
      { metric: "apple_sleeping_wrist_temperature", ts: "2026-11-23 07:00:00", value: 35.72, unit: "°C", source: "xml" },
      { metric: "high_heart_rate_event", ts: "2026-11-23 09:00:00", value: 1, unit: "event", source: "xml" },
    ];

    const [summary] = computeDailySummaries(samples, ["2026-11-23"]);
    expect(summary.sleep_hr_median).toBe(72);
    expect(summary.sleep_hr_max).toBe(125);
    expect(summary.spo2_night_avg).toBe(94);
    expect(summary.spo2_night_min).toBe(92);
    expect(summary.spo2_day_min).toBe(92);
    expect(summary.sleep_min).toBe(420);
    expect(summary.hrv_avg).toBe(48);
    expect(summary.wrist_temp).toBe(35.72);
    expect(summary.hr_alerts).toBe(1);
  });
});

describe("parser Health Auto Export JSON v2", () => {
  it.each([
    ["heart_rate", { date: "2026-11-25 02:00:00 -0300", Avg: 71 }, "heart_rate", 71],
    ["blood_oxygen_saturation", { date: "2026-11-25 03:00:00 -0300", qty: 0.96 }, "blood_oxygen_saturation", 96],
    ["sleep_analysis", { date: "2026-11-25 07:00:00 -0300", totalSleep: 7.5 }, "sleep_asleep_min", 450],
  ])("normaliza métrica %s corretamente", (name, point, expectedMetric, expectedValue) => {
    const { samples } = parseIngestPayload({
      data: {
        metrics: [{ name, units: name === "sleep_analysis" ? "hr" : "", data: [point] }],
      },
    });
    expect(samples).toHaveLength(1);
    expect(samples[0].metric).toBe(expectedMetric);
    expect(samples[0].value).toBe(expectedValue);
  });
});

describe("autenticação e sessão HMAC", () => {
  it("valida senha em tempo constante e rejeita token adulterado ou expirado", async () => {
    expect(await constantTimeEqual("segredo-123", "segredo-123")).toBe(true);
    expect(await constantTimeEqual("segredo-123", "segredo-124")).toBe(false);

    const secret = "test-session-secret-32-chars-minimum";
    const now = 1_700_000_000_000;
    const token = await createSessionToken(secret, now);

    expect(await verifySessionToken(token, secret, now + 1000)).toBe(true);
    expect(await verifySessionToken(token + "x", secret, now + 1000)).toBe(false);
    expect(await verifySessionToken(token, secret, now + 31 * 86400 * 1000)).toBe(false);
  });
});

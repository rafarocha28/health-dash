export interface BaselineBand {
  target?: number;
  low: number;
  high: number;
  unit: string;
  label: string;
}

export const BASELINES = {
  sleepHr: {
    target: 65,
    low: 55,
    high: 75,
    unit: "bpm",
    label: "base 55–75",
  },
  hrv: {
    target: 50,
    low: 40,
    high: 70,
    unit: "ms",
    label: "base 40–70",
  },
  wristTemp: {
    low: 35.5,
    high: 36.5,
    unit: "°C",
    label: "base 35,5–36,5",
  },
  respiratoryRate: {
    low: 12,
    high: 16,
    unit: "irpm",
    label: "base 12–16",
  },
  spo2MinAlert: 92,
  feverThreshold: 37.5,
  bpTarget: "<120/80",
} as const;

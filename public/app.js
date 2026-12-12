const WD = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const MO = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const shareMatch = location.pathname.match(/^\/share\/([^/]+)$/);
const SHARE_TOKEN = shareMatch ? decodeURIComponent(shareMatch[1]) : null;
const IS_SHARE = Boolean(SHARE_TOKEN);

let currentDays = 30;
let customRange = null; // { from: "YYYY-MM-DD", to: "YYYY-MM-DD" }
let currentData = null;
let charts = [];
let chartBuilders = {};
let modalChart = null;
let openModalChartId = null;

/* ---------- Tema claro/escuro ---------- */
function initTheme() {
  const saved = localStorage.getItem("hd_theme");
  if (saved === "light" || saved === "dark") {
    document.documentElement.setAttribute("data-theme", saved);
  }
  const btn = document.getElementById("btn-theme");
  if (btn) {
    btn.addEventListener("click", () => {
      const isDark =
        document.documentElement.getAttribute("data-theme") === "dark" ||
        (!document.documentElement.getAttribute("data-theme") &&
          window.matchMedia("(prefers-color-scheme: dark)").matches);
      const next = isDark ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      localStorage.setItem("hd_theme", next);
      if (currentData) renderCharts(currentData, currentData.baselines);
    });
  }
}
initTheme();

function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function fmtNum(v, dec = 1) {
  if (v == null || Number.isNaN(v)) return "—";
  return Number(v).toFixed(dec).replace(".", ",");
}

function fmtDateShort(dateStr) {
  const d = new Date(dateStr + "T12:00:00");
  return `${String(d.getDate()).padStart(2, "0")}/${MO[d.getMonth()]}`;
}

function fmtDateFull(dateStr) {
  const d = new Date(dateStr + "T12:00:00");
  return `${WD[d.getDay()]}, ${String(d.getDate()).padStart(2, "0")}/${MO[d.getMonth()]}/${d.getFullYear()}`;
}

function fmtDateTable(dateStr) {
  const d = new Date(dateStr + "T12:00:00");
  return `${String(d.getDate()).padStart(2, "0")}/${MO[d.getMonth()]} (${WD[d.getDay()]})`;
}

function fmtIsoBr(iso) {
  const d = new Date(iso);
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function nowLocalInputValue() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/* ---------- Barra de período deslizante (Sky Tear tab bar) ---------- */
function initPeriodTabs() {
  const bar = document.getElementById("period-tabs");
  const slab = document.getElementById("tab-slab");
  const rangeForm = document.getElementById("custom-range-form");
  const fromInput = document.getElementById("r-from");
  const toInput = document.getElementById("r-to");
  if (!bar || !slab) return;
  const btns = Array.from(bar.querySelectorAll(".tab-btn"));

  function selectIdx(idx, reload) {
    slab.style.transform = `translateX(${idx * 100}%)`;
    btns.forEach((b, i) => {
      b.classList.toggle("active", i === idx);
      b.setAttribute("aria-selected", i === idx ? "true" : "false");
    });

    const val = btns[idx].dataset.days;
    if (val === "custom") {
      rangeForm?.classList.remove("hidden");
      if (fromInput && toInput && (!fromInput.value || !toInput.value)) {
        const nights = currentData?.nights || [];
        if (nights.length > 0) {
          fromInput.value = nights[0].date;
          toInput.value = nights[nights.length - 1].date;
        } else {
          const today = new Date().toISOString().slice(0, 10);
          const twoWeeksAgo = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10);
          fromInput.value = twoWeeksAgo;
          toInput.value = today;
        }
      }
      return;
    }

    rangeForm?.classList.add("hidden");
    customRange = null;
    currentDays = Number(val);
    if (reload) loadDashboard();
  }

  btns.forEach((btn, idx) => {
    btn.addEventListener("click", () => selectIdx(idx, true));
  });

  rangeForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!fromInput.value || !toInput.value) return;
    customRange = { from: fromInput.value, to: toInput.value };
    loadDashboard();
  });

  selectIdx(2, false); // 30 dias padrão
}

/* ---------- Plugin de faixa de linha de base ---------- */
const bandPlugin = {
  id: "band",
  beforeDatasetsDraw(chart, _args, opts) {
    if (!opts || opts.from == null) return;
    const { ctx, chartArea: a, scales: { y } } = chart;
    ctx.save();
    ctx.fillStyle = cssVar("--band");
    const yTop = y.getPixelForValue(opts.to);
    const yBot = y.getPixelForValue(opts.from);
    ctx.fillRect(a.left, yTop, a.right - a.left, yBot - yTop);
    ctx.fillStyle = cssVar("--muted");
    ctx.font = "10.5px 'Inter Tight', sans-serif";
    ctx.fillText(opts.label || "base", a.left + 6, yTop + 12);
    ctx.restore();
  },
};
Chart.register(bandPlugin);
Chart.defaults.font.family = "'Inter Tight', 'Helvetica Neue', Arial, sans-serif";
Chart.defaults.font.size = 11.5;

/* ---------- Carregamento ---------- */
async function loadDashboard() {
  let endpoint;
  if (IS_SHARE) {
    endpoint = `/api/share/${encodeURIComponent(SHARE_TOKEN)}`;
  } else if (customRange) {
    endpoint = `/api/dashboard?from=${encodeURIComponent(customRange.from)}&to=${encodeURIComponent(customRange.to)}`;
  } else {
    endpoint = `/api/dashboard?days=${encodeURIComponent(currentDays)}`;
  }

  const res = await fetch(endpoint);
  if (res.status === 401) {
    location.href = "/login";
    return;
  }
  if (!res.ok) {
    document.getElementById("tiles").innerHTML = `<div class="tile"><div class="val">Indisponível</div><div class="note">Link expirado ou erro ao carregar dados.</div></div>`;
    return;
  }

  currentData = await res.json();
  renderAll(currentData);
}

function renderAll(data) {
  const nights = data.nights || [];
  const b = data.baselines;

  if (IS_SHARE && data.share) {
    document.getElementById("owner-actions")?.classList.add("hidden");
    document.getElementById("owner-controls")?.classList.add("hidden");
    const banner = document.getElementById("share-banner");
    banner.classList.remove("hidden");
    banner.innerHTML = `<span><strong>Modo somente leitura</strong> · ${escapeHtml(data.share.label)} (últimos ${data.share.daysWindow} dias)</span><span>Expira em ${fmtIsoBr(data.share.expiresAt)}</span>`;
  }

  if (nights.length > 0) {
    document.getElementById("kicker").textContent =
      `${fmtDateFull(nights[0].date)} — ${fmtDateFull(nights[nights.length - 1].date)} · ${nights.length} dias`;
  }

  if (b) {
    const subHr = document.getElementById("sub-hr");
    if (subHr) subHr.textContent = `mediana ≤100 bpm · 22h–6h45 · ${b.sleepHr.label}`;
    const subHrv = document.getElementById("sub-hrv");
    if (subHrv) subHrv.textContent = `SDNN médio no dia · ${b.hrv.label}`;
    const subTemp = document.getElementById("sub-temp");
    if (subTemp) subTemp.textContent = `pulso noturno (${b.wristTemp.label}) + termômetro`;
    const subRr = document.getElementById("sub-rr");
    if (subRr) subRr.textContent = `média e pico · ${b.respiratoryRate.label} ${b.respiratoryRate.unit}`;
    const foot = document.getElementById("foot-baselines");
    if (foot) {
      foot.textContent =
        `FC sono = mediana ≤100 bpm (22h–6h45, manhã seguinte) · SpO2/FR 22h–7h30 · Bases: ` +
        `FC ${b.sleepHr.low}–${b.sleepHr.high} · VFC ${b.hrv.low}–${b.hrv.high} · ` +
        `Pulso ${fmtNum(b.wristTemp.low, 1)}–${fmtNum(b.wristTemp.high, 1)} °C · ` +
        `FR ${b.respiratoryRate.low}–${b.respiratoryRate.high} · PA ${b.bpTarget}.`;
    }
  }

  renderTiles(data, b);
  renderCharts(data, b);
  renderTable(nights, b);
  renderManualLogs(data.manualLogs || []);
}

function lastNonNull(arr, key) {
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i][key] != null) return arr[i];
  }
  return null;
}

function renderTiles(data, b) {
  const nights = data.nights || [];
  const manual = data.manualLogs || [];

  const lastHr = lastNonNull(nights, "sleep_hr_median");
  const lastHrv = lastNonNull(nights, "hrv_avg");
  const lastWrist = lastNonNull(nights, "wrist_temp");
  const lastSpo2 = lastNonNull(nights, "spo2_night_avg");
  const lastWeight = manual.find((m) => m.kind === "weight");

  const hrDot = !lastHr ? "muted" : lastHr.sleep_hr_median > 90 ? "crit" : lastHr.sleep_hr_median > b.sleepHr.high ? "warn" : "good";
  const hrvDot = !lastHrv ? "muted" : lastHrv.hrv_avg < 30 ? "crit" : lastHrv.hrv_avg < b.hrv.low ? "warn" : "good";
  const wristDot = !lastWrist ? "muted" : lastWrist.wrist_temp >= 36.2 ? "warn" : "good";
  const spo2Dot = !lastSpo2 ? "muted" : (lastSpo2.spo2_night_min ?? 100) < b.spo2MinAlert ? "crit" : "good";

  const tiles = [
    {
      lbl: "FC no sono",
      val: lastHr ? fmtNum(lastHr.sleep_hr_median, 0) : "—",
      unit: " bpm",
      note: lastHr ? `${fmtDateShort(lastHr.date)} · ${b.sleepHr.label}` : "sem dados",
      dot: hrDot,
    },
    {
      lbl: "VFC (SDNN)",
      val: lastHrv ? fmtNum(lastHrv.hrv_avg, 0) : "—",
      unit: " ms",
      note: lastHrv ? `${fmtDateShort(lastHrv.date)} · ${b.hrv.label}` : "sem dados",
      dot: hrvDot,
    },
    {
      lbl: "Temp. pulso",
      val: lastWrist ? fmtNum(lastWrist.wrist_temp, 1) : "—",
      unit: " °C",
      note: lastWrist ? `${fmtDateShort(lastWrist.date)} · ${b.wristTemp.label}` : "sem dados",
      dot: wristDot,
    },
    {
      lbl: "SpO2 noite",
      val: lastSpo2 ? fmtNum(lastSpo2.spo2_night_avg, 1) : "—",
      unit: " %",
      note: lastSpo2 ? `mín. ${lastSpo2.spo2_night_min ?? "—"}% · ${fmtDateShort(lastSpo2.date)}` : "sem dados",
      dot: spo2Dot,
    },
    {
      lbl: "Peso atual",
      val: lastWeight ? fmtNum(lastWeight.value, 1) : "—",
      unit: " kg",
      note: lastWeight ? fmtDateShort(lastWeight.ts.slice(0, 10)) : "lançar em + Lançar",
      dot: lastWeight ? "good" : "muted",
    },
  ];

  document.getElementById("tiles").innerHTML = tiles
    .map(
      (t) => `<div class="tile">
        <div class="lbl"><span class="dot ${t.dot}"></span>${t.lbl}</div>
        <div class="val">${t.val}<small>${t.unit}</small></div>
        <div class="note">${t.note}</div>
      </div>`,
    )
    .join("");
}

function deepMerge(a, b) {
  const o = { ...a };
  for (const k in b) {
    if (b[k] && typeof b[k] === "object" && !Array.isArray(b[k]) && a[k] && typeof a[k] === "object") {
      o[k] = deepMerge(a[k], b[k]);
    } else {
      o[k] = b[k];
    }
  }
  return o;
}

function renderCharts(data, b) {
  charts.forEach((c) => c.destroy());
  charts = [];

  const nights = data.nights || [];
  const days = nights.map((n) => n.date);
  const labels = days.map(fmtDateShort);
  const ink = cssVar("--ink"), muted = cssVar("--muted"), line = cssVar("--line"),
        accent = cssVar("--accent"), crit = cssVar("--crit"), warn = cssVar("--warn");

  Chart.defaults.color = muted;
  Chart.defaults.borderColor = line;

  const baseOpts = (yOpts, dateList = days) => ({
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: cssVar("--surface"),
        titleColor: ink, bodyColor: ink,
        borderColor: line, borderWidth: 1,
        cornerRadius: 0,
        padding: 9,
        callbacks: {
          title: (items) => {
            const idx = items?.[0]?.dataIndex;
            const rawX = items?.[0]?.parsed?.x;
            const dStr =
              dateList[idx] ||
              (typeof rawX === "number" ? dateList[Math.round(rawX)] : null);
            return dStr ? fmtDateFull(dStr) : items?.[0]?.label || "";
          },
        },
      },
    },
    scales: {
      x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 10 } },
      y: { grid: { color: line }, border: { display: false }, ...yOpts },
    },
  });

  const mk = (id, cfg) => {
    const dateList = cfg._dates || days;
    chartBuilders[id] = () => {
      const cloned = {
        ...cfg,
        data: {
          ...cfg.data,
          datasets: cfg.data.datasets.map((ds) => ({
            ...ds,
            pointRadius: typeof ds.pointRadius === "number" ? Math.max(ds.pointRadius, 4.5) : ds.pointRadius,
          })),
        },
        options: deepMerge(
          deepMerge(baseOpts(cfg._y || {}, dateList), {
            scales: { x: { ticks: { maxTicksLimit: 24 } } },
          }),
          cfg.options || {},
        ),
      };
      delete cloned._y;
      delete cloned._dates;
      return cloned;
    };

    const el = document.getElementById(id);
    const cardCfg = {
      ...cfg,
      options: deepMerge(baseOpts(cfg._y || {}, dateList), cfg.options || {}),
    };
    delete cardCfg._y;
    delete cardCfg._dates;
    charts.push(new Chart(el, cardCfg));
  };

  // FC sono
  mk("c-hr", {
    type: "line",
    data: {
      labels,
      datasets: [{
        data: nights.map((n) => n.sleep_hr_median),
        borderColor: accent, borderWidth: 2, tension: 0.25, spanGaps: true,
        pointRadius: 2.5,
        pointBackgroundColor: (ctx) => (ctx.parsed?.y > 90 ? crit : accent),
      }],
    },
    _y: { suggestedMin: 55, suggestedMax: 100 },
    options: {
      plugins: {
        band: { from: b.sleepHr.low, to: b.sleepHr.high, label: b.sleepHr.label },
        tooltip: { callbacks: { label: (c) => ` ${fmtNum(c.parsed.y, 1)} bpm` } },
      },
    },
  });

  // VFC
  mk("c-hrv", {
    type: "line",
    data: {
      labels,
      datasets: [{
        data: nights.map((n) => n.hrv_avg),
        borderColor: accent, borderWidth: 2, tension: 0.25, spanGaps: true,
        pointRadius: 2.5,
        pointBackgroundColor: (ctx) => (ctx.parsed?.y < 30 ? crit : accent),
      }],
    },
    _y: { min: 0, suggestedMax: 70 },
    options: {
      plugins: {
        band: { from: b.hrv.low, to: b.hrv.high, label: b.hrv.label },
        tooltip: { callbacks: { label: (c) => ` ${fmtNum(c.parsed.y, 1)} ms` } },
      },
    },
  });

  // Temperatura
  const wristPts = nights
    .map((n, i) => (n.wrist_temp == null ? null : { x: i, y: n.wrist_temp }))
    .filter(Boolean);

  const allTemps = [
    ...(data.bodyTemps || []).map((t) => ({ ts: t.ts, v: t.value })),
    ...(data.manualLogs || [])
      .filter((m) => m.kind === "body_temp" && m.value != null)
      .map((m) => ({ ts: m.ts, v: m.value })),
  ];
  const tempPts = allTemps
    .map((t) => {
      const i = days.indexOf(t.ts.slice(0, 10));
      if (i === -1) return null;
      const h = Number(t.ts.slice(11, 13)) + Number(t.ts.slice(14, 16)) / 60;
      return { x: i + h / 24, y: t.v, hot: t.v >= b.feverThreshold };
    })
    .filter(Boolean);

  mk("c-temp", {
    type: "line",
    data: {
      datasets: [
        {
          label: "Pulso (noite)",
          data: wristPts,
          borderColor: accent, borderWidth: 2, tension: 0.25, pointRadius: 2.5, pointBackgroundColor: accent,
        },
        {
          label: "Termômetro",
          data: tempPts,
          showLine: false, pointRadius: 4,
          pointBackgroundColor: (ctx) => (ctx.raw?.hot ? crit : muted),
        },
      ],
    },
    _y: { min: 35, max: 38.5 },
    options: {
      scales: {
        x: {
          type: "linear",
          min: -0.3,
          max: Math.max(days.length - 0.7, 1),
          grid: { display: false },
          ticks: { stepSize: Math.max(1, Math.ceil(days.length / 8)), callback: (v) => labels[Math.round(v)] || "" },
        },
      },
      plugins: {
        band: { from: b.wristTemp.low, to: b.wristTemp.high, label: b.wristTemp.label },
        legend: { display: true, labels: { boxWidth: 10, boxHeight: 10, color: muted } },
        tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${fmtNum(c.parsed.y, 1)} °C` } },
      },
    },
  });

  // SpO2
  mk("c-spo2", {
    type: "line",
    data: {
      labels,
      datasets: [
        { label: "média", data: nights.map((n) => n.spo2_night_avg), borderColor: accent, borderWidth: 2, tension: 0.25, pointRadius: 0, spanGaps: true },
        {
          label: "mínima",
          data: nights.map((n) => n.spo2_night_min),
          showLine: false, pointRadius: 3.5,
          pointBackgroundColor: (ctx) => (ctx.parsed?.y < b.spo2MinAlert ? crit : accent),
        },
      ],
    },
    _y: { min: 85, max: 100 },
    options: {
      plugins: {
        legend: { display: true, labels: { boxWidth: 10, boxHeight: 10, color: muted } },
        tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${fmtNum(c.parsed.y, 0)}%` } },
      },
    },
  });

  // Frequência respiratória
  mk("c-rr", {
    type: "line",
    data: {
      labels,
      datasets: [
        { label: "média", data: nights.map((n) => n.rr_night_avg), borderColor: accent, borderWidth: 2, tension: 0.25, pointRadius: 0, spanGaps: true },
        { label: "pico", data: nights.map((n) => n.rr_night_max), showLine: false, pointRadius: 3.5, pointBackgroundColor: accent },
      ],
    },
    _y: { min: 8, max: 22 },
    options: {
      plugins: {
        band: { from: b.respiratoryRate.low, to: b.respiratoryRate.high, label: b.respiratoryRate.label },
        legend: { display: true, labels: { boxWidth: 10, boxHeight: 10, color: muted } },
        tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${fmtNum(c.parsed.y, 1)} irpm` } },
      },
    },
  });

  // Duração do sono (barras retas estilo Sky Tear)
  mk("c-sleep", {
    type: "bar",
    data: {
      labels,
      datasets: [{
        data: nights.map((n) => +(n.sleep_min / 60).toFixed(1)),
        backgroundColor: (ctx) => (ctx.parsed?.y > 0 && ctx.parsed?.y < 5.5 ? warn : accent),
        borderRadius: 0, maxBarThickness: 28,
      }],
    },
    _y: { min: 0, suggestedMax: 9, ticks: { callback: (v) => v + "h" } },
    options: {
      plugins: { tooltip: { callbacks: { label: (c) => ` ${fmtNum(c.parsed.y, 1)} h` } } },
    },
  });

  if (openModalChartId && document.getElementById("dlg-chart")?.open) {
    renderModalChart(openModalChartId);
  }
}

/* ---------- Modal de gráfico ampliado (funciona para dono e link médico) ---------- */
function renderModalChart(chartId) {
  const build = chartBuilders[chartId];
  if (!build) return;
  if (modalChart) {
    modalChart.destroy();
    modalChart = null;
  }
  modalChart = new Chart(document.getElementById("c-modal"), build());
}

(function initChartModal() {
  const dlg = document.getElementById("dlg-chart");
  if (!dlg) return;

  function closeModal() {
    dlg.close();
    if (modalChart) {
      modalChart.destroy();
      modalChart = null;
    }
    openModalChartId = null;
  }

  document.getElementById("btn-close-chart")?.addEventListener("click", closeModal);
  dlg.addEventListener("cancel", () => {
    if (modalChart) {
      modalChart.destroy();
      modalChart = null;
    }
    openModalChartId = null;
  });
  // Fechar ao clicar fora (no backdrop)
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) closeModal();
  });

  document.querySelectorAll("[data-expand-chart]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.expandChart;
      const card = btn.closest(".card");
      document.getElementById("dlg-chart-title").textContent =
        card?.querySelector("h2")?.textContent || "Gráfico";
      document.getElementById("dlg-chart-sub").textContent =
        card?.querySelector(".sub")?.textContent || "";
      openModalChartId = id;
      dlg.showModal();
      renderModalChart(id);
    });
  });
})();

function renderTable(nights, b) {
  const tbl = document.getElementById("tbl");
  const recent = [...nights].reverse().slice(0, 21);
  tbl.innerHTML = `
    <thead><tr>
      <th>Noite</th><th>FC sono</th><th>VFC</th><th>Pulso</th><th>SpO2 mín</th><th>Resp.</th><th>Sono</th><th>Alertas</th>
    </tr></thead>
    <tbody>
      ${recent.map((n) => {
        const hrCls = n.sleep_hr_median > 90 ? "flag" : n.sleep_hr_median > b.sleepHr.high ? "warn" : "";
        const spo2Cls = n.spo2_night_min != null && n.spo2_night_min < b.spo2MinAlert ? "flag" : "";
        return `<tr>
          <td>${fmtDateTable(n.date)}</td>
          <td class="${hrCls}">${fmtNum(n.sleep_hr_median, 0)}</td>
          <td>${fmtNum(n.hrv_avg, 0)}</td>
          <td>${fmtNum(n.wrist_temp, 1)}</td>
          <td class="${spo2Cls}">${n.spo2_night_min != null ? n.spo2_night_min + "%" : "—"}</td>
          <td>${fmtNum(n.rr_night_avg, 1)}</td>
          <td>${n.sleep_min ? fmtNum(n.sleep_min / 60, 1) + " h" : "—"}</td>
          <td class="${n.hr_alerts ? "flag" : ""}">${n.hr_alerts || "—"}</td>
        </tr>`;
      }).join("")}
    </tbody>`;
}

function renderWorkouts(workouts) {
  const ul = document.getElementById("workouts-list");
  if (workouts.length === 0) {
    ul.innerHTML = `<li class="meta">Nenhum treino sincronizado no período.</li>`;
    return;
  }
  ul.innerHTML = workouts.slice(0, 10).map((w) => `
    <li>
      <div>
        <strong>${escapeHtml(w.name)}</strong>
        <div class="meta">${fmtDateShort(w.start_ts.slice(0, 10))} · ${w.start_ts.slice(11, 16)}</div>
      </div>
      <div style="text-align: right; font-variant-numeric: tabular-nums;">
        <strong>${fmtNum(w.duration_min, 0)} min</strong>
        <div class="meta">${w.active_kcal ? fmtNum(w.active_kcal, 0) + " kcal" : ""}${w.avg_hr ? " · " + fmtNum(w.avg_hr, 0) + " bpm" : ""}</div>
      </div>
    </li>`).join("");
}

const KIND_LABELS = {
  weight: "Peso",
  medication: "Medicação",
  body_temp: "Temperatura",
  bp: "Pressão",
  note: "Nota",
};

function renderManualLogs(logs) {
  const ul = document.getElementById("manual-list");
  if (logs.length === 0) {
    ul.innerHTML = `<li class="meta">Sem lançamentos manuais ainda.</li>`;
    return;
  }
  ul.innerHTML = logs.slice(0, 15).map((m) => {
    const valStr = m.kind === "bp"
      ? `${fmtNum(m.value, 0)}/${fmtNum(m.value2, 0)} ${m.unit}`
      : m.kind === "note"
        ? ""
        : `${fmtNum(m.value, 1)} ${m.unit}`;
    const delBtn = IS_SHARE
      ? ""
      : `<button class="btn sm danger" type="button" data-del-manual="${m.id}">Excluir</button>`;
    return `<li>
      <div>
        <strong>${KIND_LABELS[m.kind] || m.kind}${valStr ? " · " + valStr : ""}</strong>
        <div class="meta">${fmtDateShort(m.ts.slice(0, 10))} ${m.ts.slice(11, 16)}${m.notes ? " · " + escapeHtml(m.notes) : ""}</div>
      </div>
      ${delBtn}
    </li>`;
  }).join("");

  ul.querySelectorAll("[data-del-manual]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await fetch(`/api/manual/${btn.dataset.delManual}`, { method: "DELETE" });
      loadDashboard();
    });
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- Controles do proprietário ---------- */
if (!IS_SHARE) {
  initPeriodTabs();

  document.getElementById("btn-logout").addEventListener("click", async () => {
    await fetch("/api/logout", { method: "POST" });
    location.href = "/login";
  });

  // Modal manual
  const dlgManual = document.getElementById("dlg-manual");
  const mKind = document.getElementById("m-kind");
  const mVal = document.getElementById("m-val");
  const mValLbl = document.getElementById("m-val-lbl");
  const mVal2Wrap = document.getElementById("m-val2-wrap");
  const mValuesRow = document.getElementById("m-values-row");

  function syncManualFields() {
    const k = mKind.value;
    mValuesRow.classList.toggle("hidden", k === "note");
    mVal.required = k !== "note";
    mVal2Wrap.classList.toggle("hidden", k !== "bp");
    document.getElementById("m-val2").required = k === "bp";

    if (k === "medication") {
      mValLbl.textContent = "Dose (mg)";
    } else if (k === "weight") {
      mValLbl.textContent = "Peso (kg)";
    } else if (k === "body_temp") {
      mValLbl.textContent = "Temperatura (°C)";
    } else if (k === "bp") {
      mValLbl.textContent = "Sistólica";
    }
  }
  mKind.addEventListener("change", () => { mVal.value = ""; syncManualFields(); });

  document.getElementById("btn-manual").addEventListener("click", () => {
    document.getElementById("m-ts").value = nowLocalInputValue();
    document.getElementById("m-err").classList.add("hidden");
    syncManualFields();
    dlgManual.showModal();
  });

  document.getElementById("manual-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const k = mKind.value;
    const payload = {
      kind: k,
      ts: document.getElementById("m-ts").value.replace("T", " ") + ":00",
      value: k === "note" ? null : Number(mVal.value),
      value2: k === "bp" ? Number(document.getElementById("m-val2").value) : null,
      notes: document.getElementById("m-notes").value,
    };
    const res = await fetch("/api/manual", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      document.getElementById("manual-form").reset();
      dlgManual.close();
      loadDashboard();
    } else {
      const data = await res.json().catch(() => ({}));
      const err = document.getElementById("m-err");
      err.textContent = data.error || "Erro ao salvar.";
      err.classList.remove("hidden");
    }
  });

  // Modal link temporário para médico
  const dlgShare = document.getElementById("dlg-share");

  async function refreshSharesList() {
    const res = await fetch("/api/shares");
    if (!res.ok) return;
    const { shares } = await res.json();
    const ul = document.getElementById("shares-list");
    if (!shares.length) {
      ul.innerHTML = `<li class="meta">Nenhum link ativo no momento.</li>`;
      return;
    }
    ul.innerHTML = shares.map((s) => `
      <li>
        <div>
          <strong>${escapeHtml(s.label)}</strong>
          <div class="meta">Janela ${s.days_window}d · expira ${fmtIsoBr(s.expires_at)}</div>
        </div>
        <button class="btn sm danger" type="button" data-revoke="${s.token_hash}">Revogar</button>
      </li>`).join("");

    ul.querySelectorAll("[data-revoke]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await fetch(`/api/shares/${btn.dataset.revoke}`, { method: "DELETE" });
        refreshSharesList();
      });
    });
  }

  document.getElementById("btn-share").addEventListener("click", () => {
    document.getElementById("share-result").classList.add("hidden");
    refreshSharesList();
    dlgShare.showModal();
  });

  document.getElementById("share-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await fetch("/api/shares", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        label: document.getElementById("s-label").value,
        ttlHours: Number(document.getElementById("s-ttl").value),
        daysWindow: Number(document.getElementById("s-days").value),
      }),
    });
    if (res.ok) {
      const data = await res.json();
      document.getElementById("share-url").textContent = data.url;
      document.getElementById("share-result").classList.remove("hidden");
      refreshSharesList();
    }
  });

  document.getElementById("btn-copy-share").addEventListener("click", async () => {
    const url = document.getElementById("share-url").textContent;
    await navigator.clipboard.writeText(url);
    const btn = document.getElementById("btn-copy-share");
    btn.textContent = "Copiado!";
    setTimeout(() => { btn.textContent = "Copiar link"; }, 1800);
  });
}

window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (currentData) renderCharts(currentData, currentData.baselines);
});

loadDashboard();

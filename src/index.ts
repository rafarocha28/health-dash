import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import {
  buildLogoutCookie,
  buildSessionCookie,
  constantTimeEqual,
  createSessionToken,
  generateSecureToken,
  SESSION_COOKIE_NAME,
  sha256Hex,
  verifySessionToken,
} from "./auth";
import { BASELINES } from "./baselines";
import {
  getDashboardData,
  recomputeSummariesForSamples,
  upsertRawSamples,
  upsertWorkouts,
  type ShareLinkRow,
} from "./db";
import { normalizeLocalTimestamp, parseIngestPayload } from "./metrics";

type AppEnv = {
  Bindings: Env;
};

const app = new Hono<AppEnv>();

const VALID_MANUAL_KINDS = new Set(["weight", "medication", "body_temp", "bp", "note"]);
const DEFAULT_SHARE_TTL_HOURS = 24;
const MIN_SHARE_TTL_HOURS = 1;
const MAX_SHARE_TTL_HOURS = 24 * 30; // 30 dias máx

// Headers de segurança e privacidade (nunca indexar em buscadores)
app.use("*", async (c, next) => {
  await next();
  c.header("X-Robots-Tag", "noindex, nofollow, noarchive");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
});

function isHttpsRequest(c: Context<AppEnv>): boolean {
  const proto = c.req.header("x-forwarded-proto");
  if (proto) return proto === "https";
  return new URL(c.req.url).protocol === "https:";
}

async function isAuthenticated(c: Context<AppEnv>): Promise<boolean> {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  return verifySessionToken(token, c.env.SESSION_SECRET);
}

async function requireSession(c: Context<AppEnv>, next: () => Promise<void>) {
  if (!(await isAuthenticated(c))) {
    return c.json({ error: "unauthorized" }, 401);
  }
  await next();
}

async function validateShareToken(
  db: D1Database,
  rawToken: string,
): Promise<ShareLinkRow | null> {
  if (!rawToken || rawToken.length < 16) return null;
  const hash = await sha256Hex(rawToken);
  const row = await db
    .prepare(
      `SELECT token_hash, label, days_window, created_at, expires_at, revoked_at
       FROM share_links
       WHERE token_hash = ?`,
    )
    .bind(hash)
    .first<ShareLinkRow>();

  if (!row || row.revoked_at) return null;
  if (Date.parse(row.expires_at) <= Date.now()) return null;
  return row;
}

// ---------- Utilitários públicos ----------

app.get("/robots.txt", (c) => c.text("User-agent: *\nDisallow: /\n"));

app.get("/api/health", (c) => c.json({ ok: true, ts: new Date().toISOString() }));

// ---------- Autenticação ----------

app.post("/api/login", async (c) => {
  const body = await c.req
    .json<{ password?: string }>()
    .catch((): { password?: string } => ({}));
  const password = typeof body.password === "string" ? body.password : "";

  if (!password || !(await constantTimeEqual(password, c.env.DASH_PASSWORD))) {
    console.log(JSON.stringify({ event: "login_failed", ts: new Date().toISOString() }));
    return c.json({ error: "Senha inválida" }, 401);
  }

  const token = await createSessionToken(c.env.SESSION_SECRET);
  c.header("Set-Cookie", buildSessionCookie(token, isHttpsRequest(c)));
  return c.json({ ok: true });
});

app.post("/api/logout", (c) => {
  c.header("Set-Cookie", buildLogoutCookie(isHttpsRequest(c)));
  return c.json({ ok: true });
});

// ---------- Ingestão (Health Auto Export + import_xml.py) ----------

app.post("/api/ingest", async (c) => {
  const apiKey = c.req.header("x-api-key") ?? c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!apiKey || !(await constantTimeEqual(apiKey, c.env.INGEST_API_KEY))) {
    return c.json({ error: "invalid_api_key" }, 401);
  }

  const payload = await c.req.json<unknown>().catch(() => null);
  if (!payload) {
    return c.json({ error: "invalid_json" }, 400);
  }

  const { samples, workouts } = parseIngestPayload(payload);
  const [samplesSaved, workoutsSaved] = await Promise.all([
    upsertRawSamples(c.env.DB, samples),
    upsertWorkouts(c.env.DB, workouts),
  ]);

  const recomputedDates = await recomputeSummariesForSamples(c.env.DB, samples);

  console.log(
    JSON.stringify({
      event: "ingest_ok",
      samplesSaved,
      workoutsSaved,
      recomputedDays: recomputedDates.length,
    }),
  );

  return c.json({
    ok: true,
    samplesSaved,
    workoutsSaved,
    recomputedDates,
  });
});

// ---------- Dashboard (autenticado) ----------

app.get("/api/dashboard", requireSession, async (c) => {
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  const from = c.req.query("from");
  const to = c.req.query("to");
  const days = Number(c.req.query("days") ?? 30);

  const data =
    from && to && dateRe.test(from) && dateRe.test(to)
      ? await getDashboardData(c.env.DB, { from, to })
      : await getDashboardData(c.env.DB, { days });

  return c.json({
    mode: "owner",
    baselines: BASELINES,
    ...data,
  });
});

// ---------- Lançamentos manuais (peso, medicação, temp., PA, notas) ----------

app.post("/api/manual", requireSession, async (c) => {
  const body = await c.req
    .json<{
      kind?: string;
      ts?: string;
      value?: number | null;
      value2?: number | null;
      unit?: string;
      notes?: string;
    }>()
    .catch(() => null);

  if (!body || !body.kind || !VALID_MANUAL_KINDS.has(body.kind)) {
    return c.json({ error: "Tipo de registro inválido" }, 400);
  }

  const ts =
    normalizeLocalTimestamp(body.ts ?? "") ??
    new Date().toISOString().slice(0, 19).replace("T", " ");

  const defaultUnits: Record<string, string> = {
    weight: "kg",
    medication: "mg",
    body_temp: "°C",
    bp: "mmHg",
    note: "",
  };

  const value = typeof body.value === "number" && Number.isFinite(body.value) ? body.value : null;
  const value2 = typeof body.value2 === "number" && Number.isFinite(body.value2) ? body.value2 : null;

  if (body.kind !== "note" && value === null) {
    return c.json({ error: "Valor numérico obrigatório" }, 400);
  }
  if (body.kind === "bp" && value2 === null) {
    return c.json({ error: "Informe sistólica e diastólica" }, 400);
  }

  const unit = (body.unit ?? defaultUnits[body.kind] ?? "").slice(0, 16);
  const notes = (body.notes ?? "").trim().slice(0, 500);

  const res = await c.env.DB.prepare(
    `INSERT INTO manual_logs (ts, kind, value, value2, unit, notes)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
    .bind(ts, body.kind, value, value2, unit, notes)
    .run();

  return c.json({ ok: true, id: res.meta.last_row_id, ts }, 201);
});

app.delete("/api/manual/:id", requireSession, async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) {
    return c.json({ error: "ID inválido" }, 400);
  }
  await c.env.DB.prepare("DELETE FROM manual_logs WHERE id = ?").bind(id).run();
  return c.json({ ok: true });
});

// ---------- Links temporários para médico (padrão 24h, configurável e revogável) ----------

app.get("/api/shares", requireSession, async (c) => {
  const nowIso = new Date().toISOString();
  const res = await c.env.DB.prepare(
    `SELECT token_hash, label, days_window, created_at, expires_at, revoked_at
     FROM share_links
     WHERE revoked_at IS NULL AND expires_at > ?
     ORDER BY created_at DESC
     LIMIT 30`,
  )
    .bind(nowIso)
    .all<ShareLinkRow>();

  return c.json({ shares: res.results });
});

app.post("/api/shares", requireSession, async (c) => {
  const body = await c.req
    .json<{ ttlHours?: number; daysWindow?: number; label?: string }>()
    .catch((): { ttlHours?: number; daysWindow?: number; label?: string } => ({}));

  const rawTtl = Number(body.ttlHours ?? DEFAULT_SHARE_TTL_HOURS);
  const ttlHours = Number.isFinite(rawTtl)
    ? Math.min(Math.max(rawTtl, MIN_SHARE_TTL_HOURS), MAX_SHARE_TTL_HOURS)
    : DEFAULT_SHARE_TTL_HOURS;

  const rawDays = Number(body.daysWindow ?? 30);
  const daysWindow = Number.isFinite(rawDays)
    ? Math.min(Math.max(Math.trunc(rawDays), 7), 365)
    : 30;

  const label = (body.label ?? "Consulta médica").trim().slice(0, 80) || "Consulta médica";

  const rawToken = generateSecureToken(24);
  const tokenHash = await sha256Hex(rawToken);
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + ttlHours * 3600 * 1000).toISOString();

  await c.env.DB.prepare(
    `INSERT INTO share_links (token_hash, label, days_window, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(tokenHash, label, daysWindow, createdAt, expiresAt)
    .run();

  const origin = new URL(c.req.url).origin;
  return c.json(
    {
      ok: true,
      url: `${origin}/share/${rawToken}`,
      tokenHash,
      label,
      daysWindow,
      ttlHours,
      expiresAt,
    },
    201,
  );
});

app.delete("/api/shares/:tokenHash", requireSession, async (c) => {
  const tokenHash = c.req.param("tokenHash");
  const nowIso = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE share_links SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL`,
  )
    .bind(nowIso, tokenHash)
    .run();
  return c.json({ ok: true });
});

// Dados somente-leitura para o link temporário do médico
app.get("/api/share/:token", async (c) => {
  const share = await validateShareToken(c.env.DB, c.req.param("token"));
  if (!share) {
    return c.json({ error: "Link inválido, expirado ou revogado" }, 404);
  }
  const data = await getDashboardData(c.env.DB, share.days_window);
  return c.json({
    mode: "share",
    share: {
      label: share.label,
      daysWindow: share.days_window,
      expiresAt: share.expires_at,
    },
    baselines: BASELINES,
    ...data,
  });
});

// ---------- Páginas HTML e Assets estáticos ----------

function serveAsset(c: Context<AppEnv>, assetPath: string) {
  const url = new URL(assetPath, c.req.url);
  return c.env.ASSETS.fetch(new Request(url, c.req.raw));
}

app.get("/login", async (c) => {
  if (await isAuthenticated(c)) {
    return c.redirect("/");
  }
  return serveAsset(c, "/login.html");
});

app.get("/share/:token", async (c) => {
  const share = await validateShareToken(c.env.DB, c.req.param("token"));
  if (!share) {
    return c.html(
      `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Link indisponível</title><link rel="stylesheet" href="/styles.css"></head><body><main class="auth-wrap"><section class="card auth-card"><h1>Link expirado ou revogado</h1><p class="subtitle">Este link temporário de acompanhamento não está mais ativo. Peça um novo link ao paciente.</p></section></main></body></html>`,
      404,
    );
  }
  return serveAsset(c, "/index.html");
});

app.get("/", async (c) => {
  if (!(await isAuthenticated(c))) {
    return c.redirect("/login");
  }
  return serveAsset(c, "/index.html");
});

// Bloqueia acesso direto a /index.html sem autenticação
app.get("/index.html", async (c) => {
  if (!(await isAuthenticated(c))) {
    return c.redirect("/login");
  }
  return serveAsset(c, "/index.html");
});

// Assets públicos (CSS, JS, ícones) — não contêm dados de saúde
app.get("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;

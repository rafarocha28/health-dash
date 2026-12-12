# Health Dash (Cloudflare Workers + D1)

Painel pessoal de telemetria do Apple Health a custo \$0, com ingestão sob demanda via `exportar.zip` (ou automática via **Health Auto Export**), lançamentos manuais e **links temporários somente-leitura para médico** (validade configurável, padrão 24h, revogáveis).

## Estrutura

- `src/` — Worker TypeScript (Hono + D1 + auth HMAC + parser Health Auto Export + cálculos noturnos)
- `public/` — Dashboard responsivo Sky Tear (WebGL procedural + dark mode + Chart.js + modal de ampliação)
- `migrations/` — Schema SQLite do Cloudflare D1
- `scripts/` — Importadores do `exportar.xml` (`import_xml_sql.py` para sync rápido D1 e `import_xml.py` via HTTP)
- `atualizar-painel.ps1` / `atualizar-painel.sh` — Script 1-clique (Windows / Linux e macOS) para extrair `exportar.zip` e atualizar o D1 em produção
- `data/` — Dados privados do Apple Health (**ignorado no Git**)

## Atualizar dados em produção (sob demanda)

1. Jogue o `exportar.zip` do Apple Health em `data/exportar.zip` (ou na raiz do projeto).
2. Rode:

**Windows (PowerShell):**

```powershell
.\atualizar-painel.ps1             # Últimos 45 dias (padrão)
.\atualizar-painel.ps1 -Days 90    # Últimos 90 dias
.\atualizar-painel.ps1 -Full       # Histórico completo
.\atualizar-painel.ps1 -Local      # Produção + banco D1 local
.\atualizar-painel.ps1 -DryRun     # Apenas extrai e gera o SQL sem enviar
```

**Linux / macOS (Bash):**

```bash
chmod +x atualizar-painel.sh       # Apenas na primeira vez
./atualizar-painel.sh              # Últimos 45 dias (padrão)
./atualizar-painel.sh --days 90    # Últimos 90 dias
./atualizar-painel.sh --full       # Histórico completo
./atualizar-painel.sh --local      # Produção + banco D1 local
./atualizar-painel.sh --dry-run    # Apenas extrai e gera o SQL sem enviar
```

## Configuração inicial

1. Copie os templates de configuração:

```powershell
Copy-Item .dev.vars.example .dev.vars
Copy-Item wrangler.jsonc.example wrangler.jsonc
```

2. Ajuste suas linhas de base fisiológicas (se quiser) em `src/baselines.ts`.
3. Opcional: defina `HEALTH_DASH_URL` no ambiente se quiser que `atualizar-painel.ps1`/`.sh` imprima a URL do seu painel ao final do sync.

## Desenvolvimento local

```powershell
npm install
npm run db:migrate:local
npm run dev
```

## Deploy na Cloudflare

```powershell
npx wrangler login
npx wrangler d1 create health-db   # copie o database_id gerado para o seu wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put INGEST_API_KEY
npx wrangler secret put DASH_PASSWORD
npx wrangler secret put SESSION_SECRET
npm run deploy
```

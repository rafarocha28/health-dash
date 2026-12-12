#!/usr/bin/env bash
set -euo pipefail

# Extrai exportar.xml do exportar.zip e atualiza o painel de saúde na Cloudflare (D1).

DAYS=45
FULL=false
LOCAL=false
DRY_RUN=false

usage() {
  cat <<'EOF'
Uso: ./atualizar-painel.sh [opções]

Extrai exportar.xml do exportar.zip e atualiza o painel de saúde na Cloudflare (D1).

Opções:
  --days N    Atualiza os últimos N dias em produção (padrão: 45)
  --full      Reimporta todo o histórico
  --local     Atualiza produção + banco local (wrangler dev)
  --dry-run   Apenas extrai e gera o SQL sem enviar
  -h, --help  Exibe esta ajuda

Exemplos:
  ./atualizar-painel.sh             # Atualiza os últimos 45 dias em produção
  ./atualizar-painel.sh --days 90   # Atualiza os últimos 90 dias em produção
  ./atualizar-painel.sh --full      # Reimporta todo o histórico
  ./atualizar-painel.sh --local     # Atualiza produção + banco local (wrangler dev)
  ./atualizar-painel.sh --dry-run   # Apenas extrai e gera o SQL sem enviar
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --days)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "Erro: --days requer um número inteiro." >&2
        exit 1
      fi
      if ! [[ "$2" =~ ^[0-9]+$ ]] || [[ "$2" -le 0 ]]; then
        echo "Erro: --days deve ser um número inteiro positivo (recebido: '$2')." >&2
        exit 1
      fi
      DAYS="$2"
      shift 2
      ;;
    --days=*)
      val="${1#*=}"
      if ! [[ "$val" =~ ^[0-9]+$ ]] || [[ "$val" -le 0 ]]; then
        echo "Erro: --days deve ser um número inteiro positivo (recebido: '$val')." >&2
        exit 1
      fi
      DAYS="$val"
      shift
      ;;
    --full)
      FULL=true
      shift
      ;;
    --local)
      LOCAL=true
      shift
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Erro: opção desconhecida '$1'." >&2
      usage >&2
      exit 1
      ;;
  esac
done

if command -v python3 >/dev/null 2>&1; then
  PYTHON_BIN="python3"
elif command -v python >/dev/null 2>&1; then
  PYTHON_BIN="python"
else
  echo "Erro: python3 (ou python) não encontrado no PATH." >&2
  exit 1
fi

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="$REPO_DIR/data"
mkdir -p "$DATA_DIR"

# Aceita exportar.zip tanto na raiz quanto em data/ (usa o mais recente se existir nos dois)
ROOT_ZIP="$REPO_DIR/exportar.zip"
DATA_ZIP="$DATA_DIR/exportar.zip"

if [[ -f "$ROOT_ZIP" && -f "$DATA_ZIP" ]]; then
  if [[ "$DATA_ZIP" -nt "$ROOT_ZIP" ]]; then
    ZIP_PATH="$DATA_ZIP"
  else
    ZIP_PATH="$ROOT_ZIP"
  fi
elif [[ -f "$ROOT_ZIP" ]]; then
  ZIP_PATH="$ROOT_ZIP"
elif [[ -f "$DATA_ZIP" ]]; then
  ZIP_PATH="$DATA_ZIP"
else
  echo "Erro: Arquivo exportar.zip não encontrado em $DATA_DIR nem em $REPO_DIR." >&2
  echo "Jogue o exportar.zip do Apple Health na pasta data/ (ou na raiz) e rode novamente." >&2
  exit 1
fi

XML_PATH="$DATA_DIR/exportar.xml"
SQL_PATH="$REPO_DIR/.wrangler/sync.sql"
SCRIPT_PATH="$REPO_DIR/scripts/import_xml_sql.py"

START_TS="$("$PYTHON_BIN" -c 'import time; print(time.monotonic())')"

"$PYTHON_BIN" - "$ZIP_PATH" "$DATA_DIR" "$XML_PATH" <<'PY'
import os
import shutil
import sys
import zipfile
from datetime import datetime

zip_path, data_dir, xml_path = sys.argv[1], sys.argv[2], sys.argv[3]
st = os.stat(zip_path)
size_mb = round(st.st_size / (1024 * 1024), 1)
mtime = datetime.fromtimestamp(st.st_mtime).strftime("%d/%m/%Y %H:%M")
print(f"1/3 Extraindo exportar.xml de {zip_path} ({size_mb} MB, modificado em {mtime})...")

tmp_dir = os.path.join(data_dir, "_tmp_extract")
try:
    with zipfile.ZipFile(zip_path) as zf:
        names = [n for n in zf.namelist() if n.endswith("exportar.xml") or n.endswith("export.xml")]
        if not names:
            raise SystemExit("exportar.xml não encontrado dentro do zip")
        zf.extract(names[0], tmp_dir)
        shutil.move(os.path.join(tmp_dir, names[0]), xml_path)
finally:
    shutil.rmtree(tmp_dir, ignore_errors=True)

print("  extraido:", os.path.getsize(xml_path), "bytes")
PY

mkdir -p "$(dirname "$SQL_PATH")"

if [[ "$FULL" == false ]]; then
  SINCE_DATE="$("$PYTHON_BIN" -c "import sys; from datetime import datetime, timedelta; print((datetime.now() - timedelta(days=int(sys.argv[1]))).strftime('%Y-%m-%d'))" "$DAYS")"
  echo "2/3 Agregando dados desde $SINCE_DATE (últimos $DAYS dias)..."
  "$PYTHON_BIN" "$SCRIPT_PATH" --xml "$XML_PATH" --out "$SQL_PATH" --since "$SINCE_DATE"
else
  echo "2/3 Agregando histórico COMPLETO..."
  "$PYTHON_BIN" "$SCRIPT_PATH" --xml "$XML_PATH" --out "$SQL_PATH"
fi

if [[ "$DRY_RUN" == true ]]; then
  echo ""
  echo "[DryRun] SQL gerado em $SQL_PATH. Nada foi enviado à Cloudflare."
  exit 0
fi

echo "3/3 Enviando para o D1 na Cloudflare (produção)..."
(
  cd "$REPO_DIR"
  npx wrangler d1 execute health-db --remote --file="$SQL_PATH" -y
  if [[ "$LOCAL" == true ]]; then
    echo "    Atualizando também o banco D1 local..."
    npx wrangler d1 execute health-db --local --file="$SQL_PATH"
  fi
)

ELAPSED="$("$PYTHON_BIN" -c "import sys, time; print(f'{time.monotonic() - float(sys.argv[1]):.1f}')" "$START_TS")"

echo ""
echo "Concluído em ${ELAPSED}s! Painel atualizado."
if [[ -n "${HEALTH_DASH_URL:-}" ]]; then
  echo "  ${HEALTH_DASH_URL}"
fi

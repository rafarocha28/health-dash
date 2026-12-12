<#
.SYNOPSIS
  Extrai exportar.xml do exportar.zip e atualiza o painel de saúde na Cloudflare (D1).

.EXAMPLE
  .\atualizar-painel.ps1             # Atualiza os últimos 45 dias em produção
  .\atualizar-painel.ps1 -Days 90    # Atualiza os últimos 90 dias em produção
  .\atualizar-painel.ps1 -Full       # Reimporta todo o histórico
  .\atualizar-painel.ps1 -Local      # Atualiza produção + banco local (wrangler dev)
  .\atualizar-painel.ps1 -DryRun     # Apenas extrai e gera o SQL sem enviar
#>
param(
    [int]$Days = 45,
    [switch]$Full,
    [switch]$Local,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$RepoDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DataDir = Join-Path $RepoDir "data"
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }

# Aceita exportar.zip tanto na raiz quanto em data\ (usa o mais recente se existir nos dois)
$RootZip = Join-Path $RepoDir "exportar.zip"
$DataZip = Join-Path $DataDir "exportar.zip"
if ((Test-Path $RootZip) -and (Test-Path $DataZip)) {
    $ZipPath = if ((Get-Item $RootZip).LastWriteTime -ge (Get-Item $DataZip).LastWriteTime) { $RootZip } else { $DataZip }
} elseif (Test-Path $RootZip) {
    $ZipPath = $RootZip
} elseif (Test-Path $DataZip) {
    $ZipPath = $DataZip
} else {
    Write-Error "Arquivo exportar.zip não encontrado em $DataDir nem em $RepoDir.`nJogue o exportar.zip do Apple Health na pasta data\ (ou na raiz) e rode novamente."
    exit 1
}

$XmlPath = Join-Path $DataDir "exportar.xml"
$SqlPath = Join-Path $RepoDir ".wrangler\sync.sql"
$ScriptPath = Join-Path $RepoDir "scripts\import_xml_sql.py"

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$zipInfo = Get-Item $ZipPath
Write-Host "1/3 Extraindo exportar.xml de $ZipPath ($([math]::Round($zipInfo.Length / 1MB, 1)) MB, modificado em $($zipInfo.LastWriteTime.ToString('dd/MM/yyyy HH:mm')))..." -ForegroundColor Cyan

$extractPy = @"
import os, shutil, zipfile
zf = zipfile.ZipFile(r'$ZipPath')
names = [n for n in zf.namelist() if n.endswith('exportar.xml') or n.endswith('export.xml')]
if not names:
    raise SystemExit('exportar.xml nao encontrado dentro do zip')
tmp = r'$DataDir\_tmp_extract'
zf.extract(names[0], tmp)
shutil.move(os.path.join(tmp, names[0]), r'$XmlPath')
shutil.rmtree(tmp, ignore_errors=True)
print('  extraido:', os.path.getsize(r'$XmlPath'), 'bytes')
"@

python -c $extractPy
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$sqlDir = Split-Path -Parent $SqlPath
if (-not (Test-Path $sqlDir)) { New-Item -ItemType Directory -Path $sqlDir -Force | Out-Null }

$pyArgs = @($ScriptPath, "--xml", $XmlPath, "--out", $SqlPath)
if (-not $Full) {
    $sinceDate = (Get-Date).AddDays(-$Days).ToString("yyyy-MM-dd")
    $pyArgs += @("--since", $sinceDate)
    Write-Host "2/3 Agregando dados desde $sinceDate (últimos $Days dias)..." -ForegroundColor Cyan
} else {
    Write-Host "2/3 Agregando histórico COMPLETO..." -ForegroundColor Cyan
}

python @pyArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if ($DryRun) {
    Write-Host "`n[DryRun] SQL gerado em $SqlPath. Nada foi enviado à Cloudflare." -ForegroundColor Yellow
    exit 0
}

Write-Host "3/3 Enviando para o D1 na Cloudflare (produção)..." -ForegroundColor Cyan
Push-Location $RepoDir
try {
    npx wrangler d1 execute health-db --remote --file="$SqlPath" -y
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    if ($Local) {
        Write-Host "    Atualizando também o banco D1 local..." -ForegroundColor Cyan
        npx wrangler d1 execute health-db --local --file="$SqlPath"
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
} finally {
    Pop-Location
}

$sw.Stop()
Write-Host "`nConcluído em $([math]::Round($sw.Elapsed.TotalSeconds, 1))s! Painel atualizado." -ForegroundColor Green
if ($env:HEALTH_DASH_URL) {
    Write-Host "  $($env:HEALTH_DASH_URL)" -ForegroundColor White
}

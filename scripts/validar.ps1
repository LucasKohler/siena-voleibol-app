# Validador do siena-app: roda as checagens de cada parte que já existir.
#   api/  (Go)      -> go vet ./... e go test ./...
#   web/  (Next.js) -> npm run lint, checagem de tipos e npm test (os que estiverem definidos)
# Parte que ainda não existe é pulada. Sai com código diferente de 0 na primeira falha.
# -Parte api ou -Parte web valida só aquela parte (validador da área, em .agents/validadores.txt).

param([ValidateSet('api', 'web')][string]$Parte)

$ErrorActionPreference = 'Stop'
$raiz = Split-Path -Parent $PSScriptRoot
$rodou = 0

function Invoke-Passo([string]$pasta, [string]$rotulo, [scriptblock]$comando) {
    Write-Host "==> [$rotulo]" -ForegroundColor Cyan
    Push-Location $pasta
    try {
        & $comando
        if ($LASTEXITCODE -ne 0) {
            Write-Host "FALHOU: $rotulo (código $LASTEXITCODE)" -ForegroundColor Red
            exit $LASTEXITCODE
        }
    } finally {
        Pop-Location
    }
    $script:rodou++
}

$api = Join-Path $raiz 'api'
if ($Parte -ne 'web' -and (Test-Path (Join-Path $api 'go.mod'))) {
    Invoke-Passo $api 'api: go vet' { go vet ./... }
    Invoke-Passo $api 'api: go test' { go test ./... }
}

$web = Join-Path $raiz 'web'
$pacote = Join-Path $web 'package.json'
if ($Parte -ne 'api' -and (Test-Path $pacote)) {
    $scripts = (Get-Content $pacote -Raw | ConvertFrom-Json).scripts
    $tem = { param($nome) $null -ne $scripts -and $null -ne $scripts.PSObject.Properties[$nome] }
    $env:CI = 'true'   # evita modo watch nos testes
    if (& $tem 'lint') { Invoke-Passo $web 'web: lint' { npm run lint } }
    if (& $tem 'typecheck') {
        Invoke-Passo $web 'web: typecheck' { npm run typecheck }
    } elseif (Test-Path (Join-Path $web 'tsconfig.json')) {
        Invoke-Passo $web 'web: tsc --noEmit' { npx --no-install tsc --noEmit }
    }
    if (& $tem 'test') { Invoke-Passo $web 'web: test' { npm test } }
}

if ($rodou -eq 0) {
    Write-Host 'Nada para validar ainda (api/ e web/ não existem).' -ForegroundColor Yellow
} else {
    Write-Host "OK: $rodou checagem(ns) passaram." -ForegroundColor Green
}
exit 0

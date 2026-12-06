# Ambiente local do siena-app: dependências do compose, migrações, API e web.
# Uso: powershell -NoProfile -File scripts/dev.ps1
# Portas: web 3000, API 8080, PostgreSQL na porta publicada pelo compose, S3 8333.
# Ctrl+C encerra o npm run dev e, no finally, o processo da API.

$ErrorActionPreference = 'Stop'
$raiz = Split-Path -Parent $PSScriptRoot
$procApi = $null

function Invoke-Passo([string]$pasta, [string]$rotulo, [scriptblock]$comando) {
    Write-Host "==> [dev] $rotulo" -ForegroundColor Cyan
    Push-Location $pasta
    try {
        & $comando
        if ($LASTEXITCODE -ne 0) {
            throw "falhou: $rotulo (código $LASTEXITCODE)"
        }
    } finally {
        Pop-Location
    }
}

try {
    # 1. Dependências locais: Postgres e S3 do compose; o job s3-init cria o bucket.
    Invoke-Passo $raiz 'subindo PostgreSQL e S3' { docker compose up -d --wait postgres s3 }
    Invoke-Passo $raiz 'criando o bucket dos comprovantes' { docker compose run --rm s3-init }

    # 2. A API aponta para o compose quando DATABASE_URL ainda não está definida.
    #    O compose lê o .env da raiz sozinho; o PowerShell não. Por isso pegamos do
    #    compose a porta publicada (POSTGRES_PORT no .env pode não ser 5432, por
    #    exemplo quando há um PostgreSQL nativo na 5432) e a configuração já
    #    resolvida do serviço (usuário, senha e banco), sem ler o .env diretamente.
    if ([string]::IsNullOrEmpty($env:DATABASE_URL)) {
        Push-Location $raiz
        try {
            $saidaPorta = @(& docker compose port postgres 5432)
            if ($LASTEXITCODE -ne 0 -or $saidaPorta.Count -eq 0 -or [string]::IsNullOrWhiteSpace($saidaPorta[0])) {
                throw 'não foi possível descobrir a porta publicada do PostgreSQL (docker compose port postgres 5432)'
            }
            $porta = ($saidaPorta[0] -split ':')[-1].Trim()

            $saidaConfig = @(& docker compose config --format json)
            if ($LASTEXITCODE -ne 0 -or $saidaConfig.Count -eq 0) {
                throw 'não foi possível ler a configuração do PostgreSQL (docker compose config --format json)'
            }
            try {
                $configCompose = ($saidaConfig -join "`n") | ConvertFrom-Json
            } catch {
                throw 'não foi possível interpretar a configuração do PostgreSQL (docker compose config --format json)'
            }
            $ambientePostgres = $configCompose.services.postgres.environment
        } finally {
            Pop-Location
        }
        if ($porta -notmatch '^\d+$') {
            throw "o compose devolveu uma porta inválida para o PostgreSQL: $($saidaPorta[0])"
        }
        if ($null -eq $ambientePostgres) {
            throw 'o compose não devolveu a configuração do serviço postgres'
        }

        $usuario = $ambientePostgres.POSTGRES_USER
        $senha = $ambientePostgres.POSTGRES_PASSWORD
        $banco = $ambientePostgres.POSTGRES_DB
        if ([string]::IsNullOrEmpty($usuario) -or [string]::IsNullOrEmpty($senha) -or [string]::IsNullOrEmpty($banco)) {
            throw 'o compose não definiu POSTGRES_USER, POSTGRES_PASSWORD ou POSTGRES_DB para o serviço postgres'
        }
        $env:DATABASE_URL = "postgres://$([uri]::EscapeDataString($usuario)):$([uri]::EscapeDataString($senha))@localhost:${porta}/$([uri]::EscapeDataString($banco))?sslmode=disable"
        Write-Host "==> [dev] DATABASE_URL definida para o compose (porta $porta)" -ForegroundColor Cyan
    }

    # 3. Compila a API uma vez: `go run` deixa um processo filho que sobrevive ao
    #    encerramento e mantém a porta 8080 ocupada. O nome leva o PID para não
    #    colidir com um siena-api.exe de outra worktree ainda em execução.
    $exeApi = Join-Path ([System.IO.Path]::GetTempPath()) "siena-api-$($PID).exe"
    Invoke-Passo (Join-Path $raiz 'api') 'compilando a API' { go build -o $exeApi ./cmd/api }

    # 4. Migrações antes de subir a API.
    Invoke-Passo (Join-Path $raiz 'api') 'aplicando as migrações' { & $exeApi migrate up }

    # 5. API em segundo plano e web em primeiro plano.
    Write-Host '==> [dev] subindo a API em segundo plano' -ForegroundColor Cyan
    $procApi = Start-Process -FilePath $exeApi -WorkingDirectory (Join-Path $raiz 'api') -NoNewWindow -PassThru

    Invoke-Passo (Join-Path $raiz 'web') 'rodando o web em http://localhost:3000 (Ctrl+C encerra)' { npm run dev }
} catch {
    Write-Host "ERRO: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
} finally {
    # 6. Encerra a API ao sair (Ctrl+C ou erro) e apaga o binário desta execução.
    if ($null -ne $procApi -and -not $procApi.HasExited) {
        Write-Host '==> [dev] encerrando a API' -ForegroundColor Cyan
        Stop-Process -Id $procApi.Id -ErrorAction SilentlyContinue
        # Espera o processo sair para o Windows liberar o executável antes do Remove-Item.
        $null = $procApi.WaitForExit(5000)
    }
    if ($null -ne $exeApi) {
        Remove-Item -Path $exeApi -ErrorAction SilentlyContinue
    }
}

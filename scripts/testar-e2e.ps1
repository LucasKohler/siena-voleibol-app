# Runner E2E local do siena-app: provisiona uma stack descartável e isolada
# (PostgreSQL 17 migrado e SeaweedFS privado em projeto Compose próprio, API
# Go padrão e Next em produção), semeia a conta sintética do smoke com a
# própria CLI da API, aplica a massa sintética de web/e2e/fixtures
# (seed.sql + objetos privados conferidos no S3) e executa o Playwright
# contra essa stack real. -SemPix exercita a variante da massa sem PIX
# configurado (club_settings com nulls, como uma instalação nova).
#
# Uso: powershell -NoProfile -File scripts/testar-e2e.ps1
#      Argumentos extras são repassados ao `playwright test` (ex.: um spec).
#      -SimularFalhaDePreparacao exercita o caminho de erro: falha depois de
#      subir as dependências, para conferir diagnóstico e limpeza do finally.
#      -RelogioControlado (tarefa 1.4) compila o binário dedicado
#      (-tags e2econtrole), reserva uma porta de loopback para o canal de
#      controle (PUT/GET /relogio, POST /ciclo, fora das rotas públicas) e
#      liga SIENA_E2E_CONTRATO_TEMPO=1 + SIENA_E2E_CONTROLE_URL para o
#      Playwright: é o modo dos oito casos congelados de
#      zz-contrato-tempo.spec.ts (1.3). Sem a flag, o runner compila e sobe
#      o binário padrão, confere a passagem inicial do ciclo periódico no
#      log da API e a suíte zz nem é registrada. O listener de controle
#      vive dentro do processo da API desta execução e morre com ele no
#      finally. Uso típico:
#        powershell -NoProfile -File scripts/testar-e2e.ps1 -RelogioControlado e2e/zz-contrato-tempo.spec.ts
#      -OrdemInvertida registra os nove casos da massa (verificacao.spec.ts)
#      em ordem invertida dentro da MESMA execução, via
#      SIENA_E2E_ORDEM_INVERTIDA=1 no processo do Playwright: a stack é montada
#      uma única vez e nenhum caso é reexecutado por reconstrução. Sem a
#      chave, a ordem é a direta do arquivo; o smoke não muda. A variável
#      herdada do ambiente também é respeitada (execução direta da spec).
#      -ProvedorPushLocal (tarefa 6.3) compila o binário dedicado com o
#      receptor de push sintético em loopback (origem fixa
#      https://push.e2e.invalid na allowlist da execução), gera par VAPID
#      efêmero por execução e liga o relógio controlado para o ciclo de
#      lembretes: é o modo dos casos de push.spec.ts (6.3). O receptor
#      vive no processo da API, só em loopback, e morre com ele.
#      -ProvedorOAuthLocal (tarefa 3.2) sobe o provedor OAuth local de
#      teste (scripts/e2e/provedor-oauth.mjs, chave efêmera por execução,
#      só loopback) e compila o binário dedicado (-tags e2econtrole) com
#      as variáveis SIENA_E2E_OAUTH_* do cliente sintético desta execução
#      e SIENA_E2E_CONTRATO_OAUTH=1 para o Playwright: é o modo dos seis
#      casos congelados de identidade-oauth.spec.ts (3.1), exercitando
#      autorização, token e JWKS pela validação normal da sessão Go.
#      Sem a flag, o binário padrão preserva só os endpoints oficiais
#      do Google e nenhuma variável do provedor existe nesta execução;
#      com SIENA_E2E_CONTRATO_OAUTH=1 herdada sem a flag, os casos
#      registram e falham na pré-condição explícita de provedor ausente
#      — nunca como skip nem como homologação real do Google.
#
# Isolamento: projeto Compose, portas de loopback, senhas e banco/bucket
# novos a cada execução; o Compose recebe apenas um env-file temporário
# sintético (--env-file), então nunca lê o .env do projeto. A configuração
# sensível da execução fica só no diretório temporário desta run (logs em
# <temp>\siena-e2e-*) e o env-file e o binário da API são apagados no finally.
# O navegador usa a mesma origem do Next: API_URL é definido antes do build
# (o rewrite de /api) e antes do `next start` (a sessão lida no servidor).
#
# Vagas: no máximo duas execuções ao mesmo tempo na máquina (memória do
# Docker e do build do Next), contadas por mutex nomeado; a terceira espera
# a sua vez. Assim vários workers podem rodar o E2E do próprio módulo.
#
# Playwright fixado (package.json): o instalador roda com prazo limitado e a
# árvore de processos é encerrada se ele estourar; a coleta de navegadores
# antigos é desligada (PLAYWRIGHT_SKIP_BROWSER_GC=1) para preservar o cache
# de outras suítes. Em headless instala-se só o Chromium headless shell.

param(
    [switch]$SemPix,
    [switch]$RelogioControlado,
    [switch]$ProvedorPushLocal,
    [switch]$ProvedorOAuthLocal,
    [switch]$OrdemInvertida,
    [switch]$SimularFalhaDePreparacao,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$ArgumentosRestantes
)

$ErrorActionPreference = 'Stop'
$raiz = Split-Path -Parent $PSScriptRoot
$webDir = Join-Path $raiz 'web'
$apiDir = Join-Path $raiz 'api'
$arqCompose = Join-Path $raiz 'docker-compose.e2e.yml'

function Escrever-Passo([string]$rotulo) {
    Write-Host "==> [e2e] $rotulo" -ForegroundColor Cyan
}

function Mostrar-Log([string]$arquivo) {
    if (Test-Path -PathType Leaf -Path $arquivo) {
        Get-Content -Path $arquivo | ForEach-Object { Write-Host $_ }
    }
}

function Invoke-PassoE2e([string]$rotulo, [string]$pasta, [string]$arquivoLog, [scriptblock]$comando) {
    Escrever-Passo $rotulo
    Push-Location $pasta
    $codigo = $null
    try {
        Remove-Item -Path $arquivoLog -Force -ErrorAction SilentlyContinue
        $preferenciaAnterior = $ErrorActionPreference
        try {
            # Windows PowerShell 5.1: numa pipeline com stderr redirecionado
            # para dentro dela, a variável de sucesso da pipeline pode vir
            # falsa mesmo com o programa nativo saindo com código 0 — o
            # progresso normal em stderr vira NativeCommandError no console
            # e essa variável deixa de ser confiável.
            # Por isso ela não é consultada: toda a saída vai direto para o
            # arquivo de log (*>) e o código nativo ($LASTEXITCODE, lido logo
            # após o comando) é a única autoridade sobre o sucesso do passo.
            # A existência do arquivo de log é conferida à parte, abaixo, com
            # mensagem própria de falha de log. O log é então ecoado como
            # texto comum, sem passar pela pipeline de erros do PS 5.1.
            $ErrorActionPreference = 'Continue'
            & $comando *> $arquivoLog
            $codigo = $LASTEXITCODE
        } finally {
            $ErrorActionPreference = $preferenciaAnterior
        }
    } finally {
        Pop-Location
    }
    $logExiste = Test-Path -PathType Leaf -Path $arquivoLog
    if ($logExiste) {
        Mostrar-Log $arquivoLog
    }
    if ($null -eq $codigo) {
        throw "falhou: $rotulo sem código nativo (log: $arquivoLog)"
    }
    if ($codigo -ne 0) {
        throw "falhou: $rotulo (código $codigo; log: $arquivoLog)"
    }
    if (-not $logExiste) {
        throw "falha do arquivo de log do passo ${rotulo}: $arquivoLog não foi criado (código nativo $codigo)"
    }
}

function Invoke-InstalacaoPlaywright([string]$rotulo, [string]$pasta, [string]$arquivoLog, [string]$arquivoErroLog, [string]$comando, [string[]]$argumentos, [int]$prazoSegundos = 600) {
    Escrever-Passo "$rotulo (prazo de $prazoSegundos s)"
    Remove-Item -Path $arquivoLog -Force -ErrorAction SilentlyContinue
    Remove-Item -Path $arquivoErroLog -Force -ErrorAction SilentlyContinue
    $processo = $null
    Push-Location $pasta
    try {
        $processo = Start-Process -FilePath $comando -ArgumentList $argumentos -WorkingDirectory $pasta -NoNewWindow -PassThru `
            -RedirectStandardOutput $arquivoLog -RedirectStandardError $arquivoErroLog
    } finally {
        Pop-Location
    }
    if ($null -eq $processo) {
        throw "falhou: $rotulo não iniciou (log: $arquivoLog; erro: $arquivoErroLog)"
    }
    # Mantém o handle aberto para consultar ExitCode também quando o cache torna o processo breve no PowerShell 5.1.
    $null = $processo.Handle
    $concluiu = $processo.WaitForExit($prazoSegundos * 1000)
    if (-not $concluiu) {
        Write-Host "ERRO: [e2e] $rotulo excedeu o prazo de $prazoSegundos s (PID $($processo.Id)); encerrando a árvore de processos" -ForegroundColor Red
        try {
            $preferenciaAnterior = $ErrorActionPreference
            try {
                $ErrorActionPreference = 'Continue'
                if ($null -ne (Get-Command taskkill -ErrorAction SilentlyContinue)) {
                    $null = & taskkill /PID $processo.Id /T /F 2>$null
                } else {
                    Stop-Process -Id $processo.Id -Force -ErrorAction SilentlyContinue
                }
            } finally {
                $ErrorActionPreference = $preferenciaAnterior
            }
        } catch {
            Write-Host "ERRO: [e2e] falha ao encerrar a árvore do instalador do Playwright: $($_.Exception.Message)" -ForegroundColor Red
        }
        $encerrou = $processo.WaitForExit(10000)
        Mostrar-Cauda $arquivoLog 25
        Mostrar-Cauda $arquivoErroLog 25
        throw "falhou: $rotulo excedeu o prazo de $prazoSegundos s e foi encerrado (processo encerrado: $encerrou; logs: $arquivoLog, $arquivoErroLog)"
    }
    $codigo = $processo.ExitCode
    $logExiste = Test-Path -PathType Leaf -Path $arquivoLog
    $logErroExiste = Test-Path -PathType Leaf -Path $arquivoErroLog
    if ($logExiste) {
        Mostrar-Log $arquivoLog
    }
    if ($logErroExiste) {
        Mostrar-Log $arquivoErroLog
    }
    if ($null -eq $codigo -or $codigo -ne 0) {
        throw "falhou: $rotulo (código $codigo; logs: $arquivoLog, $arquivoErroLog)"
    }
    if (-not $logExiste -or -not $logErroExiste) {
        throw "falha do arquivo de log do passo ${rotulo}: logs do instalador do Playwright não foram criados (log: $arquivoLog; erro: $arquivoErroLog)"
    }
}

function Obter-PortaLivre([int[]]$reservadas) {
    do {
        $ouvinte = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
        try {
            $ouvinte.Start()
            $porta = ([System.Net.IPEndPoint]$ouvinte.LocalEndpoint).Port
        } finally {
            $ouvinte.Stop()
        }
    } while ($reservadas -contains $porta)
    return $porta
}

# Devolve o mutex da vaga obtida. Execução morta no meio abandona o mutex, e
# quem espera herda a vaga (AbandonedMutexException): nada fica preso.
function Obter-VagaE2e([int]$vagas = 2) {
    $mutexes = [System.Threading.WaitHandle[]]@(1..$vagas | ForEach-Object { New-Object System.Threading.Mutex($false, "Local\siena-e2e-vaga-$_") })
    $avisou = $false
    while ($true) {
        try {
            $indice = [System.Threading.WaitHandle]::WaitAny($mutexes, 30000)
        } catch {
            $abandonado = $_.Exception.GetBaseException()
            if ($abandonado -isnot [System.Threading.AbandonedMutexException]) { throw }
            $indice = $abandonado.MutexIndex
        }
        if ($indice -ne [System.Threading.WaitHandle]::WaitTimeout) {
            return $mutexes[$indice]
        }
        if (-not $avisou) {
            Escrever-Passo "aguardando vaga: já há $vagas execuções E2E nesta máquina"
            $avisou = $true
        }
    }
}

function Novo-SegredoSintetico {
    return ([Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')).Substring(0, 32)
}

function Esperar-HttpOk([string]$rotulo, [string]$url, [int]$prazoSegundos, $processo) {
    Escrever-Passo "aguardando prontidão: $rotulo"
    $limite = (Get-Date).AddSeconds($prazoSegundos)
    while ((Get-Date) -lt $limite) {
        if ($null -ne $processo -and $processo.HasExited) {
            throw "$rotulo caiu (código $($processo.ExitCode)) antes de ficar pronto"
        }
        try {
            $resposta = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5
            if ($resposta.StatusCode -eq 200) {
                Write-Host "==> [e2e] pronto: $rotulo" -ForegroundColor Green
                return
            }
        } catch {
            # 404/503 durante a subida e conexão recusada são esperados no laço.
        }
        Start-Sleep -Milliseconds 500
    }
    throw "$rotulo não ficou pronto em $prazoSegundos s ($url)"
}

function Parar-ProcessoDaExecucao($processo, [string]$rotulo) {
    if ($null -eq $processo -or $processo.HasExited) {
        return $true
    }
    Escrever-Passo "encerrando $rotulo"
    Stop-Process -Id $processo.Id -Force -ErrorAction SilentlyContinue
    if ($processo.WaitForExit(10000)) {
        return $true
    }
    # O retorno de WaitForExit é conferido: se o processo não saiu, tenta de
    # novo uma vez e só então declara a limpeza falhada (o chamador derruba
    # o código de saída do runner, mesmo com a suíte verde).
    Stop-Process -Id $processo.Id -Force -ErrorAction SilentlyContinue
    if ($processo.WaitForExit(5000)) {
        return $true
    }
    Write-Host "ERRO: [e2e] $rotulo (PID $($processo.Id)) não encerrou após Stop-Process" -ForegroundColor Red
    return $false
}

function Novo-ParVapidEfemero {
    $codigo = @'
const c = require('node:crypto');
const { publicKey, privateKey } = c.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pub = publicKey.export({ format: 'jwk' });
const priv = privateKey.export({ format: 'jwk' });
const bytes = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]);
process.stdout.write(JSON.stringify({ publicKey: bytes.toString('base64url'), privateKey: priv.d }));
'@
    $saida = & node -e $codigo
    if ($LASTEXITCODE -ne 0 -or -not $saida) {
        throw "não foi possível gerar o par VAPID efêmero da execução (código $LASTEXITCODE)"
    }
    return ($saida | ConvertFrom-Json)
}

function Mostrar-Cauda([string]$arquivo, [int]$linhas = 25) {
    if ($arquivo -and (Test-Path $arquivo)) {
        Write-Host "--- cauda de $arquivo" -ForegroundColor Yellow
        Get-Content -Path $arquivo -Tail $linhas | ForEach-Object { Write-Host $_ }
    }
}

# Ambiente herdado: o runner sobrescreve só o que a stack E2E usa e remove as
# variáveis de push/Google para a API desta execução nascer somente da
# configuração sintética explícita abaixo. Tudo volta no finally.
$nomesAmbiente = @(
    'DATABASE_URL', 'API_ADDR', 'API_URL', 'SIENA_WEB_ORIGIN',
    'SIENA_ADMIN_IDENTIFIER', 'SIENA_ADMIN_PASSWORD',
    'S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY', 'S3_SECRET_KEY',
    'SIENA_PUSH_VAPID_PUBLIC_KEY', 'SIENA_PUSH_VAPID_PRIVATE_KEY',
    'SIENA_PUSH_VAPID_CONTACT', 'SIENA_PUSH_PROVIDERS',
    'SIENA_GOOGLE_CLIENT_ID', 'SIENA_GOOGLE_CLIENT_SECRET',
    'SIENA_E2E_BASE_URL', 'SIENA_E2E_ADMIN_IDENTIFIER', 'SIENA_E2E_ADMIN_PASSWORD',
    'SIENA_E2E_OUTPUT_DIR', 'NEXT_TELEMETRY_DISABLED', 'PLAYWRIGHT_SKIP_BROWSER_GC',
    'SIENA_E2E_POSTGRES_PORT', 'SIENA_E2E_POSTGRES_PASSWORD',
    'SIENA_E2E_S3_PORT', 'SIENA_E2E_S3_SECRET_KEY',
    'SIENA_E2E_SEED_COM_PIX', 'SIENA_E2E_ORDEM_INVERTIDA', 'SIENA_E2E_S3_ENDPOINT', 'SIENA_E2E_S3_BUCKET',
    'SIENA_E2E_S3_ACCESS_KEY', 'SIENA_E2E_S3_SECRET_KEY',
    'SIENA_E2E_CONTROLE_ADDR', 'SIENA_E2E_CONTROLE_URL', 'SIENA_E2E_CONTRATO_TEMPO',
    'SIENA_E2E_CONTRATO_PUSH', 'SIENA_E2E_PUSH_RECEBEDOR_ADDR', 'SIENA_E2E_PUSH_RECEBEDOR_URL',
    'SIENA_E2E_OAUTH_BASE_URL', 'SIENA_E2E_OAUTH_CONTROLE_URL',
    'SIENA_E2E_OAUTH_CLIENT_ID', 'SIENA_E2E_OAUTH_CLIENT_SECRET', 'SIENA_E2E_CONTRATO_OAUTH'
)
$ambienteSalvo = @{}
foreach ($nome in $nomesAmbiente) {
    $ambienteSalvo[$nome] = [Environment]::GetEnvironmentVariable($nome)
}

$modoControlado = $RelogioControlado -or $ProvedorPushLocal
$procApi = $null
$procWeb = $null
$procProvedor = $null
$dirExecucao = $null
$projetoCompose = $null
$arqEnvCompose = $null
$composeArgs = @()
$codigoSaida = 0
$falhaLimpeza = $false
$vagaE2e = $null

try {
    $vagaE2e = Obter-VagaE2e
    foreach ($nome in @(
        'SIENA_PUSH_VAPID_PUBLIC_KEY', 'SIENA_PUSH_VAPID_PRIVATE_KEY',
        'SIENA_PUSH_VAPID_CONTACT', 'SIENA_PUSH_PROVIDERS',
        'SIENA_GOOGLE_CLIENT_ID', 'SIENA_GOOGLE_CLIENT_SECRET',
        'SIENA_E2E_POSTGRES_PORT', 'SIENA_E2E_POSTGRES_PASSWORD',
        'SIENA_E2E_S3_PORT', 'SIENA_E2E_S3_SECRET_KEY',
        'SIENA_E2E_CONTROLE_ADDR', 'SIENA_E2E_CONTROLE_URL', 'SIENA_E2E_CONTRATO_TEMPO',
        'SIENA_E2E_CONTRATO_PUSH', 'SIENA_E2E_PUSH_RECEBEDOR_ADDR', 'SIENA_E2E_PUSH_RECEBEDOR_URL',
        'SIENA_E2E_OAUTH_BASE_URL', 'SIENA_E2E_OAUTH_CONTROLE_URL',
        'SIENA_E2E_OAUTH_CLIENT_ID', 'SIENA_E2E_OAUTH_CLIENT_SECRET'
    )) {
    # SIENA_E2E_CONTRATO_OAUTH herdada NÃO é removida de propósito: sem
    # -ProvedorOAuthLocal ela registra os casos congelados, que falham
    # na pré-condição de provedor ausente (prova negativa da 3.2). Com a
    # flag, a seção da suíte a fixa em 1 para esta execução.
        Remove-Item "Env:$nome" -ErrorAction SilentlyContinue
    }
    $env:NEXT_TELEMETRY_DISABLED = '1'

    # Pré-checagem: ferramenta ausente vira diagnóstico claro, sem stack pela metade.
    foreach ($ferramenta in @('docker', 'go', 'node', 'npm')) {
        if ($null -eq (Get-Command $ferramenta -ErrorAction SilentlyContinue)) {
            throw "ferramenta obrigatória não encontrada no PATH: $ferramenta"
        }
    }

    # Identidade da execução: diretório temporário próprio (logs e saída do
    # Playwright), projeto Compose único e quatro portas de loopback livres.
    $sufixo = [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $projetoCompose = "siena-e2e-$PID-$sufixo"
    $dirExecucao = Join-Path ([System.IO.Path]::GetTempPath()) "siena-e2e-$(Get-Date -Format 'yyyyMMdd-HHmmss')-$PID-$sufixo"
    New-Item -ItemType Directory -Path $dirExecucao -Force | Out-Null

    $portasReservadas = @()
    $portaPostgres = Obter-PortaLivre $portasReservadas; $portasReservadas += $portaPostgres
    $portaS3 = Obter-PortaLivre $portasReservadas; $portasReservadas += $portaS3
    $portaApi = Obter-PortaLivre $portasReservadas; $portasReservadas += $portaApi
    $portaWeb = Obter-PortaLivre $portasReservadas; $portasReservadas += $portaWeb
    # Modo controlado (1.4): quinta porta de loopback só para o canal de
    # controle do binário dedicado; o binário padrão não a reserva nem a usa.
    $portaControle = $null
    $portaPush = $null
    if ($modoControlado) {
        $portaControle = Obter-PortaLivre $portasReservadas; $portasReservadas += $portaControle
    }
    if ($ProvedorPushLocal) {
        $portaPush = Obter-PortaLivre $portasReservadas; $portasReservadas += $portaPush
    }
    # Provedor OAuth local (3.2): porta de loopback só com a flag; sem
    # ela o provedor nem é montado e nenhuma variável dele existe.
    $portaProvedor = $null
    if ($ProvedorOAuthLocal) {
        $portaProvedor = Obter-PortaLivre $portasReservadas; $portasReservadas += $portaProvedor
    }

    $segredoPostgres = Novo-SegredoSintetico
    $segredoS3 = Novo-SegredoSintetico
    $identificadorAdmin = 'e2e-smoke@siena.invalid'
    $senhaAdmin = 'E2eSmoke!2026-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $urlApi = "http://127.0.0.1:$portaApi"
    $baseUrl = "http://127.0.0.1:$portaWeb"
    $urlBanco = "postgres://siena_e2e:$([uri]::EscapeDataString($segredoPostgres))@127.0.0.1:$portaPostgres/siena_e2e?sslmode=disable"
    # Provedor OAuth local (3.2): base de loopback e cliente sintéticos
    # desta execução, gerados aqui e entregues só pelo ambiente do
    # provedor e da API; sem a flag os três ficam nulos/ausentes.
    $urlProvedorOAuth = $null
    $clienteOAuthId = $null
    $clienteOAuthSegredo = $null
    $urlReceptorPush = $null
    $parVapid = $null
    if ($ProvedorPushLocal) {
        $urlReceptorPush = "http://127.0.0.1:$portaPush"
        $parVapid = Novo-ParVapidEfemero
    }
    if ($ProvedorOAuthLocal) {
        $urlProvedorOAuth = "http://127.0.0.1:$portaProvedor"
        $clienteOAuthId = 'siena-e2e-oauth-' + [Guid]::NewGuid().ToString('N').Substring(0, 8) + '.invalid'
        $clienteOAuthSegredo = Novo-SegredoSintetico
    }

    $rotuloPortas = "execução $projetoCompose (postgres $portaPostgres, s3 $portaS3, api $portaApi, web $portaWeb"
    if ($modoControlado) { $rotuloPortas += ", controle $portaControle" }
    if ($ProvedorPushLocal) { $rotuloPortas += ", receptor push $portaPush" }
    if ($ProvedorOAuthLocal) { $rotuloPortas += ", provedor oauth $portaProvedor" }
    $rotuloPortas += ')'
    Escrever-Passo $rotuloPortas
    Write-Host "==> [e2e] logs e saída do Playwright em $dirExecucao"

    # Env-file temporário só com as interpolações do Compose E2E. Passado via
    # --env-file em todos os comandos, ele substitui o .env do projeto.
    $arqEnvCompose = Join-Path $dirExecucao 'compose.env'
    $linhasEnvCompose = @(
        "SIENA_E2E_POSTGRES_PORT=$portaPostgres",
        "SIENA_E2E_POSTGRES_PASSWORD=$segredoPostgres",
        "SIENA_E2E_S3_PORT=$portaS3",
        "SIENA_E2E_S3_SECRET_KEY=$segredoS3"
    )
    [System.IO.File]::WriteAllLines($arqEnvCompose, [string[]]$linhasEnvCompose, (New-Object System.Text.UTF8Encoding($false)))
    $composeArgs = @('compose', '--env-file', $arqEnvCompose, '-f', $arqCompose, '-p', $projetoCompose)

    # 1. Dependências isoladas: banco vazio e bucket privado novos por execução.
    Invoke-PassoE2e 'docker compose version' $raiz (Join-Path $dirExecucao 'docker-version.log') { & docker compose version }
    Invoke-PassoE2e 'subindo PostgreSQL 17 e SeaweedFS' $raiz (Join-Path $dirExecucao 'compose-up.log') { & docker @composeArgs up -d --wait --wait-timeout 300 postgres s3 }
    Invoke-PassoE2e 'criando o bucket privado dos comprovantes' $raiz (Join-Path $dirExecucao 's3-init.log') { & docker @composeArgs run --rm s3-init }
    if ($SimularFalhaDePreparacao) {
        throw 'falha de preparação simulada (-SimularFalhaDePreparacao): dependências já provisionadas, antes das migrações'
    }

    # 2. API Go: binário desta execução, migrações do banco vazio e somente
    # então a conta sintética do smoke, pela CLI própria (`migrate up`,
    # `seed admin`). As credenciais do seed vivem só no ambiente do passo.
    $exeApi = Join-Path $dirExecucao 'siena-api-e2e.exe'
    # Modo controlado compila o binário dedicado com o canal de controle;
    # o padrão é o binário de sempre, sem a tag e sem listener nenhum.
    $argumentosBuildApi = @('build')
    $binarioDedicado = $modoControlado -or $ProvedorOAuthLocal
    if ($binarioDedicado) { $argumentosBuildApi += @('-tags', 'e2econtrole') }
    $argumentosBuildApi += @('-o', $exeApi, './cmd/api')
    $rotuloBuildApi = 'compilando a API'
    if ($binarioDedicado) {
        $partesBuild = @()
        if ($modoControlado) { $partesBuild += 'relógio controlado' }
        if ($ProvedorPushLocal) { $partesBuild += 'receptor push' }
        if ($ProvedorOAuthLocal) { $partesBuild += 'provedor OAuth local' }
        $rotuloBuildApi = "compilando a API dedicada E2E ($($partesBuild -join ' + '), -tags e2econtrole)"
    }
    Invoke-PassoE2e $rotuloBuildApi $apiDir (Join-Path $dirExecucao 'api-build.log') { & go @argumentosBuildApi }
    $env:DATABASE_URL = $urlBanco
    Invoke-PassoE2e 'aplicando as migrações (api migrate up)' $apiDir (Join-Path $dirExecucao 'migrate.log') { & $exeApi migrate up }
    $arqStatusMigracao = Join-Path $dirExecucao 'migrate-status.log'
    Invoke-PassoE2e 'conferindo o status das migrações' $apiDir $arqStatusMigracao { & $exeApi migrate status }
    if ((Get-Content $arqStatusMigracao -Raw) -match 'pendente') {
        throw 'api migrate status ainda reporta migrações pendentes depois do migrate up'
    }
    $env:SIENA_ADMIN_IDENTIFIER = $identificadorAdmin
    $env:SIENA_ADMIN_PASSWORD = $senhaAdmin
    try {
        Invoke-PassoE2e 'semeando o admin sintético (api seed admin)' $apiDir (Join-Path $dirExecucao 'seed.log') { & $exeApi seed admin }
    } finally {
        Remove-Item Env:SIENA_ADMIN_IDENTIFIER -ErrorAction SilentlyContinue
        Remove-Item Env:SIENA_ADMIN_PASSWORD -ErrorAction SilentlyContinue
    }

    # 2b. Massa sintética da tarefa 1.2 (web/e2e/fixtures): hashes Argon2id
    # gerados nesta execução pelo semeador de teste (o mesmo perfil do
    # login; nenhum hash fica no repositório), marcadores do seed.sql
    # substituídos literalmente, SQL aplicado pelo psql do próprio
    # contêiner e objetos dos comprovantes conferidos no bucket privado
    # (PUT/HEAD/GET anônimo) ANTES da suíte. Os intermediários com hashes
    # vivem só no diretório temporário e são apagados no finally.
    $fixturesDir = Join-Path $raiz 'web\e2e\fixtures'
    $semeadorGo = Join-Path $fixturesDir 'semeador.go'
    $arqHashes = Join-Path $dirExecucao 'hashes-semente.json'
    Invoke-PassoE2e 'gerando os hashes da massa sintética (semeador hashes)' $apiDir (Join-Path $dirExecucao 'seed-hashes.log') { & go run $semeadorGo hashes (Join-Path $fixturesDir 'contas-sementes.json') | Set-Content -Path $arqHashes -Encoding UTF8 }
    $sqlSemente = [System.IO.File]::ReadAllText((Join-Path $fixturesDir 'seed.sql'), [System.Text.Encoding]::UTF8)
    $mapaHashes = Get-Content $arqHashes -Raw | ConvertFrom-Json
    foreach ($propriedade in $mapaHashes.PSObject.Properties) {
        $sqlSemente = $sqlSemente.Replace("__HASH_$($propriedade.Name)__", [string]$propriedade.Value)
    }
    $sqlSemente = $sqlSemente.Replace('__ADMIN_PRINCIPAL_EMAIL__', $identificadorAdmin)
    $sqlSemente = $sqlSemente.Replace('__PIX_CONFIGURADO__', $(if ($SemPix) { 'nao' } else { 'sim' }))
    # Só marcadores CONCRETOS contam como resíduo: cada chave de conta vira
    # um token próprio (__HASH_<chave>__), além do admin e do PIX. O
    # comentário do seed.sql cita o padrão genérico __HASH_<chave>__, que
    # não é um marcador substituível e não pode reprovar a preparação.
    $marcadoresConcretos = @('__ADMIN_PRINCIPAL_EMAIL__', '__PIX_CONFIGURADO__')
    foreach ($propriedade in $mapaHashes.PSObject.Properties) {
        $marcadoresConcretos += "__HASH_$($propriedade.Name)__"
    }
    foreach ($marcador in $marcadoresConcretos) {
        if ($sqlSemente.Contains($marcador)) {
            throw "seed.sql ficou com marcador não substituído depois dos hashes da execução: $marcador"
        }
    }
    $arqSqlSemente = Join-Path $dirExecucao 'seed-resolvido.sql'
    [System.IO.File]::WriteAllText($arqSqlSemente, $sqlSemente, (New-Object System.Text.UTF8Encoding($false)))
    Invoke-PassoE2e 'copiando a massa para o PostgreSQL da execução' $raiz (Join-Path $dirExecucao 'seed-cp.log') { & docker @composeArgs cp $arqSqlSemente 'postgres:/tmp/siena-e2e-seed.sql' }
    Invoke-PassoE2e 'semeando a massa sintética (psql seed.sql)' $raiz (Join-Path $dirExecucao 'seed-massa.log') { & docker @composeArgs exec -T postgres psql -U siena_e2e -d siena_e2e --no-password -v ON_ERROR_STOP=1 -f /tmp/siena-e2e-seed.sql }
    $env:SIENA_E2E_S3_ENDPOINT = "http://127.0.0.1:$portaS3"
    $env:SIENA_E2E_S3_BUCKET = 'comprovantes'
    $env:SIENA_E2E_S3_ACCESS_KEY = 'siena_e2e'
    $env:SIENA_E2E_S3_SECRET_KEY = $segredoS3
    try {
        Invoke-PassoE2e 'gravando e conferindo os objetos da massa no bucket privado (semeador objetos)' $apiDir (Join-Path $dirExecucao 'seed-objetos.log') { & go run $semeadorGo objetos (Join-Path $fixturesDir 'manifesto-objetos.json') }
    } finally {
        Remove-Item Env:SIENA_E2E_S3_ACCESS_KEY -ErrorAction SilentlyContinue
        Remove-Item Env:SIENA_E2E_S3_SECRET_KEY -ErrorAction SilentlyContinue
    }

    # 2c. Provedor OAuth local de teste (3.2): processo Node descartável
    # em loopback, com chave efêmera própria, cliente da execução e o
    # callback exato do app. A prontidão é conferida antes da API subir
    # e o processo é encerrado no finally, como os demais desta run.
    # As variáveis só do provedor saem do ambiente do runner logo após
    # o início (o processo já nasceu com a cópia); base e cliente seguem
    # para a API na seção seguinte.
    if ($ProvedorOAuthLocal) {
        $arqProvedorOAuth = Join-Path $raiz 'scripts\e2e\provedor-oauth.mjs'
        if (-not (Test-Path -PathType Leaf -Path $arqProvedorOAuth)) {
            throw "provedor OAuth local não encontrado: $arqProvedorOAuth"
        }
        $env:SIENA_E2E_OAUTH_ADDR = "127.0.0.1:$portaProvedor"
        $env:SIENA_E2E_OAUTH_ISSUER = $urlProvedorOAuth
        $env:SIENA_E2E_OAUTH_REDIRECT_URI = "$baseUrl/api/auth/google/callback"
        $env:SIENA_E2E_OAUTH_CLIENT_ID = $clienteOAuthId
        $env:SIENA_E2E_OAUTH_CLIENT_SECRET = $clienteOAuthSegredo
        try {
            Escrever-Passo 'subindo o provedor OAuth local de teste em segundo plano (loopback)'
            $nodeExeProvedor = (Get-Command node).Source
            $procProvedor = Start-Process -FilePath $nodeExeProvedor -WorkingDirectory $raiz -WindowStyle Hidden -PassThru `
                -ArgumentList "`"$arqProvedorOAuth`"" `
                -RedirectStandardOutput (Join-Path $dirExecucao 'provedor-saida.log') `
                -RedirectStandardError (Join-Path $dirExecucao 'provedor-erro.log')
        } finally {
            Remove-Item Env:SIENA_E2E_OAUTH_ADDR -ErrorAction SilentlyContinue
            Remove-Item Env:SIENA_E2E_OAUTH_ISSUER -ErrorAction SilentlyContinue
            Remove-Item Env:SIENA_E2E_OAUTH_REDIRECT_URI -ErrorAction SilentlyContinue
        }
        Esperar-HttpOk 'provedor OAuth local /healthz (loopback)' "$urlProvedorOAuth/healthz" 60 $procProvedor
    }

    # 3. API padrão em segundo plano, só com a configuração sintética.
    $env:API_ADDR = "127.0.0.1:$portaApi"
    $env:SIENA_WEB_ORIGIN = $baseUrl
    $env:S3_ENDPOINT = "http://127.0.0.1:$portaS3"
    $env:S3_BUCKET = 'comprovantes'
    $env:S3_ACCESS_KEY = 'siena_e2e'
    $env:S3_SECRET_KEY = $segredoS3
    # Canal de controle (1.4) só no modo controlado: endereço de loopback
    # para o listener dedicado do processo da API e URL para o Playwright.
    # Fora dele, nenhuma das três variáveis existe nesta execução.
    if ($modoControlado) {
        $env:SIENA_E2E_CONTROLE_ADDR = "127.0.0.1:$portaControle"
        $env:SIENA_E2E_CONTROLE_URL = "http://127.0.0.1:$portaControle"
        $env:SIENA_E2E_CONTRATO_TEMPO = '1'
    }
    # Receptor de push sintético (6.3) só com -ProvedorPushLocal: porta de
    # loopback, par VAPID efêmero e allowlist da origem fixa. -RelogioControlado
    # sozinho não liga receptor nem configuração VAPID.
    if ($ProvedorPushLocal) {
        $env:SIENA_E2E_PUSH_RECEBEDOR_ADDR = "127.0.0.1:$portaPush"
        $env:SIENA_E2E_PUSH_RECEBEDOR_URL = $urlReceptorPush
        $env:SIENA_PUSH_VAPID_PUBLIC_KEY = $parVapid.publicKey
        $env:SIENA_PUSH_VAPID_PRIVATE_KEY = $parVapid.privateKey
        $env:SIENA_PUSH_VAPID_CONTACT = 'mailto:siena-e2e@siena.invalid'
        $env:SIENA_PUSH_PROVIDERS = 'push.e2e.invalid'
    }
    # Provedor OAuth local (3.2): só o binário dedicado lê estas
    # variáveis (oauth_e2e.go) e aponta a sessão Go para o provedor
    # desta execução pelas opções normais de autenticação. Sem a flag,
    # nenhuma delas existe e o Google segue só na configuração normal.
    if ($ProvedorOAuthLocal) {
        $env:SIENA_E2E_OAUTH_BASE_URL = $urlProvedorOAuth
        $env:SIENA_E2E_OAUTH_CONTROLE_URL = $urlProvedorOAuth
        $env:SIENA_E2E_OAUTH_CLIENT_ID = $clienteOAuthId
        $env:SIENA_E2E_OAUTH_CLIENT_SECRET = $clienteOAuthSegredo
    }
    Escrever-Passo 'subindo a API em segundo plano'
    $procApi = Start-Process -FilePath $exeApi -WorkingDirectory $apiDir -NoNewWindow -PassThru `
        -RedirectStandardOutput (Join-Path $dirExecucao 'api-saida.log') `
        -RedirectStandardError (Join-Path $dirExecucao 'api-erro.log')
    if ($ProvedorPushLocal) {
        # O processo da API já nasceu com a cópia do par VAPID efêmero;
        # tira as variáveis do ambiente do runner antes de instalar/rodar o
        # Playwright e antes do build/start do Next.
        Remove-Item Env:SIENA_PUSH_VAPID_PUBLIC_KEY -ErrorAction SilentlyContinue
        Remove-Item Env:SIENA_PUSH_VAPID_PRIVATE_KEY -ErrorAction SilentlyContinue
        Remove-Item Env:SIENA_PUSH_VAPID_CONTACT -ErrorAction SilentlyContinue
        Remove-Item Env:SIENA_PUSH_PROVIDERS -ErrorAction SilentlyContinue
        Remove-Item Env:SIENA_E2E_PUSH_RECEBEDOR_ADDR -ErrorAction SilentlyContinue
        $parVapid = $null
    }
    Esperar-HttpOk 'API /api/healthz' "$urlApi/api/healthz" 60 $procApi
    Esperar-HttpOk 'API /api/readyz (migrações aplicadas)' "$urlApi/api/readyz" 60 $procApi
    if ($modoControlado) {
        # Prontidão do canal separado: prova de que o listener de controle
        # do binário dedicado responde antes de qualquer caso rodar.
        Esperar-HttpOk 'controle E2E /relogio (listener dedicado, loopback)' "$env:SIENA_E2E_CONTROLE_URL/relogio" 60 $procApi
    }
    if ($ProvedorPushLocal) {
        Esperar-HttpOk 'receptor de push sintético E2E (loopback)' "$urlReceptorPush/_e2e/push/entregas" 60 $procApi
    }

    # 4. Web em produção: dependências e navegador do Playwright fixado,
    # build com API_URL já apontando para a API desta execução (é ele que o
    # rewrite de /api captura no manifest) e `next start` na porta dinâmica.
    $playwrightCmd = Join-Path $webDir 'node_modules\.bin\playwright.cmd'
    if (-not (Test-Path $playwrightCmd)) {
        # `npm ci` consome o lockfile fixado sem reescrevê-lo: se o lock estiver
        # dessincronizado do package.json, a instalação falha aqui em vez de o
        # runner alterar o lock durante a execução.
        Invoke-PassoE2e 'instalando as dependências do web (npm ci, lock fixado)' $webDir (Join-Path $dirExecucao 'npm-install.log') { & npm ci --no-audit --no-fund }
    }
    # Navegador fixado, limitado ao uso real: a suíte roda headless por padrão
    # e aí basta o headless shell (--only-shell); --headed/--debug pede o
    # Chromium completo. O GC de navegadores de outras suítes fica desligado
    # só nesta execução (a variável volta no finally) e o instalador tem
    # prazo: travado, ele é encerrado com a árvore de processos inteira.
    $env:PLAYWRIGHT_SKIP_BROWSER_GC = '1'
    $rodaHeadless = -not (@($ArgumentosRestantes) -contains '--headed' -or @($ArgumentosRestantes) -contains '--debug')
    $comandoPlaywright = $playwrightCmd
    $argumentosBasePlaywright = @()
    $cliPlaywright = Join-Path $webDir 'node_modules\playwright\cli.js'
    if (Test-Path $cliPlaywright) {
        $comandoPlaywright = (Get-Command node).Source
        $argumentosBasePlaywright = @("`"$cliPlaywright`"")
    }
    if ($rodaHeadless) {
        Invoke-InstalacaoPlaywright 'instalando o Chromium headless shell do Playwright fixado' $webDir (Join-Path $dirExecucao 'playwright-install.log') (Join-Path $dirExecucao 'playwright-install-erro.log') $comandoPlaywright ($argumentosBasePlaywright + @('install', '--only-shell', 'chromium')) 600
    } else {
        Invoke-InstalacaoPlaywright 'instalando o Chromium completo do Playwright fixado' $webDir (Join-Path $dirExecucao 'playwright-install.log') (Join-Path $dirExecucao 'playwright-install-erro.log') $comandoPlaywright ($argumentosBasePlaywright + @('install', 'chromium')) 600
    }
    $env:API_URL = $urlApi
    Invoke-PassoE2e 'build de produção do web (next build)' $webDir (Join-Path $dirExecucao 'web-build.log') { & npm run build }

    $binNext = Join-Path $webDir 'node_modules\next\dist\bin\next'
    $nodeExe = (Get-Command node).Source
    Escrever-Passo 'subindo o web em produção (next start) em segundo plano'
    $procWeb = Start-Process -FilePath $nodeExe -WorkingDirectory $webDir -NoNewWindow -PassThru `
        -ArgumentList "`"$binNext`" start -p $portaWeb -H 127.0.0.1" `
        -RedirectStandardOutput (Join-Path $dirExecucao 'web-saida.log') `
        -RedirectStandardError (Join-Path $dirExecucao 'web-erro.log')
    Esperar-HttpOk 'web /login em produção' "$baseUrl/login" 120 $procWeb
    Esperar-HttpOk 'mesma origem: /api/healthz pelo Next' "$baseUrl/api/healthz" 60 $procWeb
    Esperar-HttpOk 'mesma origem: /api/readyz pelo Next' "$baseUrl/api/readyz" 60 $procWeb
    if (-not $modoControlado) {
        # Evidência do ciclo normal do binário padrão (1.4): a passagem
        # inicial do job periódico escreve "ciclo de lembretes" no log
        # JSON da API. Sem ela, o arranque não prova o ciclo — o runner
        # falha aqui, com a cauda do log no diagnóstico do catch.
        Escrever-Passo 'conferindo a passagem inicial do ciclo periódico no log da API'
        $arqSaidaApi = Join-Path $dirExecucao 'api-saida.log'
        $limiteCiclo = (Get-Date).AddSeconds(60)
        $cicloVisto = $false
        while ((Get-Date) -lt $limiteCiclo) {
            if ($procApi.HasExited) {
                throw "a API caiu (código $($procApi.ExitCode)) antes do ciclo periódico inicial"
            }
            if ((Test-Path -PathType Leaf -Path $arqSaidaApi) -and ((Get-Content $arqSaidaApi -Raw) -match '"msg":"ciclo de lembretes"')) {
                $cicloVisto = $true
                break
            }
            Start-Sleep -Milliseconds 500
        }
        if (-not $cicloVisto) {
            throw 'a passagem inicial do ciclo periódico do binário padrão não apareceu no log da API em 60 s (api-saida.log)'
        }
        Write-Host '==> [e2e] pronto: ciclo periódico inicial do binário padrão registrado no log da API' -ForegroundColor Green
    }

    # 5. Suíte no navegador real contra esta stack, com saída em diretório
    # próprio da execução (prints/traces de falha ficam no temp, fora do repo).
    $saidaPlaywright = Join-Path $dirExecucao 'playwright-output'
    $env:SIENA_E2E_BASE_URL = $baseUrl
    $env:SIENA_E2E_ADMIN_IDENTIFIER = $identificadorAdmin
    $env:SIENA_E2E_ADMIN_PASSWORD = $senhaAdmin
    $env:SIENA_E2E_OUTPUT_DIR = $saidaPlaywright
    # Massa 1.2: a verificacao le a variante do PIX e consulta o S3 sem
    # credencial (endpoint/bucket desta execucao, ja definidos acima).
    $env:SIENA_E2E_SEED_COM_PIX = $(if ($SemPix) { 'nao' } else { 'sim' })
    # Ordem dos casos da massa: -OrdemInvertida (ou a variavel ja herdada)
    # inverte o registro dos mesmos nove casos dentro desta execucao; o
    # rotulo do passo e a linha que a verificacao imprime deixam a ordem
    # conferivel no log. A stack nao e reconstruida por caso.
    if ($OrdemInvertida) { $env:SIENA_E2E_ORDEM_INVERTIDA = '1' }
    if ($modoControlado) {
        # Os casos zz-contrato-tempo só registram com estas duas ligadas;
        # já foram definidas para o processo da API e valem para este.
        $env:SIENA_E2E_CONTROLE_URL = "http://127.0.0.1:$portaControle"
        $env:SIENA_E2E_CONTRATO_TEMPO = '1'
    }
    if ($ProvedorPushLocal) {
        # A seleção própria dos specs de push (SIENA_E2E_CONTRATO_PUSH=1)
        # só é ligada com a flag do receptor local; -RelogioControlado
        # sozinho não registra os casos de receptor de push.spec.ts. O par
        # VAPID efêmero saiu do ambiente logo após o início da API; a suíte
        # lê a chave pública em /api/push/config e observa o envio pelo
        # receptor de loopback.
        $env:SIENA_E2E_CONTRATO_PUSH = '1'
        $env:SIENA_E2E_PUSH_RECEBEDOR_URL = $urlReceptorPush
    }
    $rotuloOrdem = $(if ($env:SIENA_E2E_ORDEM_INVERTIDA -eq '1') { ' (ordem invertida da massa: SIENA_E2E_ORDEM_INVERTIDA=1)' } else { ' (ordem direta da massa)' })
    if ($modoControlado) { $rotuloOrdem += ' (relógio controlado: SIENA_E2E_CONTRATO_TEMPO=1)' }
    if ($ProvedorPushLocal) { $rotuloOrdem += ' (receptor de push local: SIENA_E2E_CONTRATO_PUSH=1)' }
    # Provedor OAuth local (3.2): a API já nasceu com base e cliente; o
    # Playwright recebe base/controle e a seleção congelada. O segredo
    # do cliente sai do ambiente do runner antes da suíte — a suíte
    # nunca o lê e nenhum artefato dele precisa existir.
    if ($ProvedorOAuthLocal) {
        $env:SIENA_E2E_OAUTH_BASE_URL = $urlProvedorOAuth
        $env:SIENA_E2E_OAUTH_CONTROLE_URL = $urlProvedorOAuth
        $env:SIENA_E2E_CONTRATO_OAUTH = '1'
        Remove-Item Env:SIENA_E2E_OAUTH_CLIENT_ID -ErrorAction SilentlyContinue
        Remove-Item Env:SIENA_E2E_OAUTH_CLIENT_SECRET -ErrorAction SilentlyContinue
        $rotuloOrdem += ' (provedor OAuth local: SIENA_E2E_CONTRATO_OAUTH=1)'
    }
    $todosArgumentos = @(@('test') + @($ArgumentosRestantes) | Where-Object { $_ })
    if ($ProvedorOAuthLocal) {
        # A identidade corrente do provedor é compartilhada entre os casos.
        $todosArgumentos += '--workers=1'
    }
    Invoke-PassoE2e "executando o Playwright$rotuloOrdem" $webDir (Join-Path $dirExecucao 'playwright.log') { & $playwrightCmd @todosArgumentos }
} catch {
    $codigoSaida = 1
    Write-Host "ERRO: [e2e] $($_.Exception.Message)" -ForegroundColor Red
    if ($dirExecucao) {
        # Diagnóstico da preparação antes da limpeza: logs dos serviços e a
        # cauda dos passos já executados (nenhum deles carrega segredo).
        try {
            Push-Location $raiz
            try {
                $arqDiagnostico = Join-Path $dirExecucao 'compose-diagnostico.log'
                Remove-Item -Path $arqDiagnostico -Force -ErrorAction SilentlyContinue
                $preferenciaAnterior = $ErrorActionPreference
                $codigoDiagnostico = $null
                try {
                    # Mesma regra do Invoke-PassoE2e: sem stderr dentro da
                    # pipeline e sem a variável de sucesso dela (falsa no
                    # PS 5.1 mesmo com código 0);
                    # o código nativo é a autoridade e o arquivo de log é
                    # conferido à parte.
                    $ErrorActionPreference = 'Continue'
                    & docker @composeArgs logs --no-color --tail 120 postgres s3 s3-init *> $arqDiagnostico
                    $codigoDiagnostico = $LASTEXITCODE
                } finally {
                    $ErrorActionPreference = $preferenciaAnterior
                }
                if ($null -eq $codigoDiagnostico -or $codigoDiagnostico -ne 0) {
                    Write-Host "==> [e2e] logs do Compose indisponíveis (código nativo $codigoDiagnostico)" -ForegroundColor Yellow
                } elseif (-not (Test-Path -PathType Leaf -Path $arqDiagnostico)) {
                    Write-Host "==> [e2e] arquivo de log do diagnóstico do Compose não foi criado: $arqDiagnostico" -ForegroundColor Yellow
                }
            } finally {
                Pop-Location
            }
        } catch {
            Write-Host '==> [e2e] não foi possível coletar os logs do Compose' -ForegroundColor Yellow
        }
        Write-Host "==> [e2e] diagnóstico em $dirExecucao" -ForegroundColor Yellow
        Mostrar-Cauda (Join-Path $dirExecucao 'compose-up.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'compose-diagnostico.log') 40
        Mostrar-Cauda (Join-Path $dirExecucao 'api-build.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'migrate.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'seed.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'seed-hashes.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'seed-massa.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'seed-objetos.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'api-erro.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'provedor-erro.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'provedor-saida.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'web-build.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'web-erro.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'playwright-install.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'playwright-install-erro.log')
        Mostrar-Cauda (Join-Path $dirExecucao 'playwright.log') 40
    }
} finally {
    # Limpeza sempre: processos desta execução, projeto Compose inteiro
    # (contêineres e volumes nomeados) e os arquivos sensíveis do temp.
    if (-not (Parar-ProcessoDaExecucao $procWeb 'o web')) { $falhaLimpeza = $true }
    if (-not (Parar-ProcessoDaExecucao $procApi 'a API')) { $falhaLimpeza = $true }
    if (-not (Parar-ProcessoDaExecucao $procProvedor 'o provedor OAuth local')) { $falhaLimpeza = $true }
    if ($projetoCompose -and $arqEnvCompose) {
        try {
            Escrever-Passo 'derrubando o projeto Compose (contêineres e volumes)'
            Push-Location $raiz
            $arqDown = Join-Path $dirExecucao 'compose-down.log'
            Remove-Item -Path $arqDown -Force -ErrorAction SilentlyContinue
            $codigoLimpeza = $null
            try {
                $preferenciaAnterior = $ErrorActionPreference
                try {
                    # `docker compose down` escreve o progresso em stderr
                    # ("Container ... Stopping"). No PS 5.1, pôr esse stderr
                    # numa pipeline fazia a variável de sucesso dela vir
                    # falsa mesmo com código 0 e o progresso aparecer como
                    # NativeCommandError. Então: saída direto para o arquivo
                    # de log (*>), variável de sucesso ignorada, e o código nativo
                    # ($LASTEXITCODE) é a única autoridade sobre o down. O log
                    # é conferido à parte, abaixo.
                    $ErrorActionPreference = 'Continue'
                    & docker @composeArgs down -v --remove-orphans *> $arqDown
                    $codigoLimpeza = $LASTEXITCODE
                } finally {
                    $ErrorActionPreference = $preferenciaAnterior
                }
            } finally {
                Pop-Location
            }
            $logDownExiste = Test-Path -PathType Leaf -Path $arqDown
            if ($logDownExiste) {
                Mostrar-Log $arqDown
            }
            if ($null -eq $codigoLimpeza -or $codigoLimpeza -ne 0) {
                $falhaLimpeza = $true
                Write-Host "ERRO: [e2e] docker compose down falhou (código nativo $codigoLimpeza)" -ForegroundColor Red
            } else {
                if (-not $logDownExiste) {
                    # Falha de log tratada à parte da falha do comando: ela é
                    # avisada com mensagem própria, mas o veredito da limpeza
                    # vem da conferência explícita de ausência logo abaixo,
                    # não do arquivo de log.
                    Write-Host "AVISO: [e2e] arquivo de log do docker compose down não foi criado: $arqDown" -ForegroundColor Yellow
                }
                # Conferência explícita pós-down: nenhum contêiner nem volume
                # do projeto desta execução pode restar. stderr vai para
                # $null (só o stdout interessa) e o código nativo de cada
                # consulta é lido antes da chamada seguinte; a variável de
                # sucesso da pipeline não é usada.
                $preferenciaAnterior = $ErrorActionPreference
                try {
                    $ErrorActionPreference = 'Continue'
                    $restantes = @(& docker @composeArgs ps -a -q 2>$null)
                    $codigoConsultaConteineres = $LASTEXITCODE
                    $volumesRestantes = @(& docker volume ls --filter "label=com.docker.compose.project=$projetoCompose" -q 2>$null)
                    $codigoConsultaVolumes = $LASTEXITCODE
                } finally {
                    $ErrorActionPreference = $preferenciaAnterior
                }
                Write-Host "==> [e2e] limpeza: $($restantes.Count) contêiner(es) e $($volumesRestantes.Count) volume(s) restantes do projeto $projetoCompose"
                if ($codigoConsultaConteineres -ne 0 -or $codigoConsultaVolumes -ne 0) {
                    $falhaLimpeza = $true
                    Write-Host "ERRO: [e2e] não foi possível confirmar a limpeza (códigos ps=$codigoConsultaConteineres volumes=$codigoConsultaVolumes)" -ForegroundColor Red
                } elseif ($restantes.Count -gt 0 -or $volumesRestantes.Count -gt 0) {
                    $falhaLimpeza = $true
                }
            }
        } catch {
            $falhaLimpeza = $true
            Write-Host "ERRO: [e2e] falha ao derrubar o projeto Compose: $($_.Exception.Message)" -ForegroundColor Red
        }
    }
    if ($dirExecucao) {
        Remove-Item (Join-Path $dirExecucao 'compose.env') -ErrorAction SilentlyContinue
        Remove-Item (Join-Path $dirExecucao 'siena-api-e2e.exe') -ErrorAction SilentlyContinue
        Remove-Item (Join-Path $dirExecucao 'hashes-semente.json') -ErrorAction SilentlyContinue
        Remove-Item (Join-Path $dirExecucao 'seed-resolvido.sql') -ErrorAction SilentlyContinue
    }
    foreach ($nome in $nomesAmbiente) {
        $valor = $ambienteSalvo[$nome]
        if ($null -eq $valor) {
            Remove-Item "Env:$nome" -ErrorAction SilentlyContinue
        } else {
            Set-Item "Env:$nome" $valor
        }
    }
    if ($null -ne $vagaE2e) {
        $vagaE2e.ReleaseMutex()
    }
}

if ($falhaLimpeza -and $codigoSaida -eq 0) {
    $codigoSaida = 1
}
if ($codigoSaida -eq 0) {
    Write-Host "OK: [e2e] stack descartável validada e removida. Logs em $dirExecucao" -ForegroundColor Green
} else {
    Write-Host "FALHOU: [e2e] a execução terminou com erro (código $codigoSaida). Logs em $dirExecucao" -ForegroundColor Red
}
exit $codigoSaida

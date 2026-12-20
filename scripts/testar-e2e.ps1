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
# Docker e do build do Next), contadas por mutex nomeado no Windows e por
# arquivos de trava exclusivos no temp fora do Windows; a terceira espera
# a sua vez. Assim vários workers podem rodar o E2E do próprio módulo.
#
# Playwright fixado (package.json): o instalador roda com prazo limitado e a
# árvore de processos é encerrada se ele estourar; a coleta de navegadores
# antigos é desligada (PLAYWRIGHT_SKIP_BROWSER_GC=1) para preservar o cache
# de outras suítes. Em headless instala-se só o Chromium headless shell.
#
# Relatório e evidências (tarefa 7.2): o runner grava o reporter json do
# Playwright em SIENA_E2E_REPORT_FILE (dentro do diretório temporário da
# execução), exige zero casos pulados e zero casos instáveis (flaky) e gera
# uma pasta de evidências sanitizadas com relatorio-execucao.json (revisão,
# data, ambiente, seleção, preparação, totais e casos por navegador),
# relatorio-playwright.json (reduzido e derivado do reporter: apenas
# resultado/duração por caso, sem config, stdout/stderr, bytes inline de
# anexos ou caminhos), logs dos serviços e, nas falhas e nos casos instáveis,
# screenshots/diffs/erro da tentativa que falhou (a inicial no caso flaky).
# O pacote é montado numa pasta intermediária irmã e só é exposto no destino
# público depois da validação integral; resíduo, segredo ou falha de
# sanitização remove a pasta intermediária e mantém o destino ausente,
# gravando um diagnóstico mínimo seguro em <destino>.falha.json (fora do
# pacote). Anexos só são lidos de playwright-output da própria execução, sem
# seguir links/reparse points; só saem imagens raster permitidas (png/jpg/
# jpeg/webp com assinatura conferida) e json/txt sanitizados. JSON de anexo
# inválido é omitido e registrado com motivo seguro em anexosExcluidos; JSON
# inválido do relatório da matriz é omitido do pacote com diagnóstico seguro.
# Traces (.zip), vídeos, HTML bruto, logs/markdown de anexo e tipos fora da
# lista nunca são copiados; casos com credenciais ou links (identidade,
# identidade-oauth, push e zz-contrato-tempo) não exportam imagem bruta;
# padrões de cookie (inclusive JSON de sessão), token, JWT, link de
# recuperação, credenciais em URL, URL assinada e segredos literais da
# execução são redigidos e conferidos com os mesmos padrões antes de publicar.
# -RelatorioMatriz <arquivo> (usado pelo job padrão do CI) inclui cópia
# sanitizada do relatório do verificador de lacunas no pacote validado.
# -SimularFalhaEvidencias injeta um resíduo proibido na pasta intermediária
# para provar localmente que a pós-verificação nunca expõe o pacote.
# Sem -DiretorioEvidencias a pasta fica em <temp>\siena-e2e-*\evidencias;
# com -DiretorioEvidencias <pasta> ela substitui o destino indicado (o CI usa
# runner.temp, fora do repositório), limpando só a pasta do pacote e o
# diagnóstico reservado <pasta>.falha.json — irmãos alheios nunca são
# apagados. O índice HTML e o ZIP do relatório são gerados sempre dentro do
# diretório temporário desta execução (<temp>\siena-e2e-*\relatorio e
# relatorio.zip), fora do pacote validado e sem disputar nomes irmãos do
# destino público.

[CmdletBinding(PositionalBinding = $false)]
param(
    [switch]$SemPix,
    [switch]$RelogioControlado,
    [switch]$ProvedorPushLocal,
    [switch]$ProvedorOAuthLocal,
    [switch]$OrdemInvertida,
    [switch]$SimularFalhaDePreparacao,
    [switch]$SimularFalhaEvidencias,
    [string]$DiretorioEvidencias,
    [string]$RelatorioMatriz,
    [string[]]$RelatorioPacotes = @(),
    [string]$RelatorioSaida,
    [string]$RelatorioZip,
    [string]$RelatorioRunOrca,
    [string[]]$RelatorioEvidenciasAprovadas = @(),
    [string]$RelatorioConferir,
    [string]$RelatorioExtrairZip,
    [string]$RelatorioDestino,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$ArgumentosRestantes
)

$ErrorActionPreference = 'Stop'
$raiz = Split-Path -Parent $PSScriptRoot
$webDir = Join-Path $raiz 'web'
$apiDir = Join-Path $raiz 'api'
$arqCompose = Join-Path $raiz 'docker-compose.e2e.yml'
$diretorioEvidenciasResolvido = $null
if ($DiretorioEvidencias) {
    $diretorioEvidenciasResolvido = [System.IO.Path]::GetFullPath($DiretorioEvidencias)
}

# Entrada direta do gerador da 7.4 (agregação/verificação sem subir a stack):
# -RelatorioPacotes <pacote...> -RelatorioSaida <pasta> [-RelatorioZip <arquivo>]
# -RelatorioConferir <pasta-extraida> | -RelatorioExtrairZip <zip> -RelatorioDestino <pasta>.
if ($RelatorioPacotes.Count -gt 0 -or $RelatorioConferir -or $RelatorioExtrairZip) {
    $scriptRelatorio = Join-Path $PSScriptRoot 'e2e/relatorio.mjs'
    if (-not (Test-Path -PathType Leaf -Path $scriptRelatorio)) {
        throw "gerador de relatório não encontrado: $scriptRelatorio"
    }
    $argumentosRelatorio = @($scriptRelatorio)
    if ($RelatorioExtrairZip) {
        if (-not $RelatorioDestino) { throw 'use -RelatorioExtrairZip <arquivo.zip> -RelatorioDestino <pasta>' }
        $argumentosRelatorio += @('--extrair', $RelatorioExtrairZip, $RelatorioDestino)
    } elseif ($RelatorioConferir) {
        $argumentosRelatorio += @('--conferir', $RelatorioConferir)
    } else {
        if (-not $RelatorioSaida) { throw 'use -RelatorioPacotes <pacote...> -RelatorioSaida <pasta>' }
        $pacotesRelatorio = @()
        foreach ($itemPacote in @($RelatorioPacotes)) {
            foreach ($partePacote in ($itemPacote -split '[,;]')) {
                if ($partePacote.Trim()) { $pacotesRelatorio += $partePacote.Trim() }
            }
        }
        if ($pacotesRelatorio.Count -eq 0) { throw 'informe ao menos um pacote em -RelatorioPacotes' }
        foreach ($pacote in $pacotesRelatorio) { $argumentosRelatorio += @('--execucao', $pacote) }
        $argumentosRelatorio += @('--saida', $RelatorioSaida, '--raiz', $raiz)
        if ($RelatorioZip) { $argumentosRelatorio += @('--zip', $RelatorioZip) }
        if ($RelatorioRunOrca) { $argumentosRelatorio += @('--run-orca', $RelatorioRunOrca) }
        foreach ($manifesto in $RelatorioEvidenciasAprovadas) { $argumentosRelatorio += @('--evidencia-aprovada', $manifesto) }
    }
    & node $argumentosRelatorio
    exit $LASTEXITCODE
}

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
        $paramsInstalador = @{
            FilePath = $comando
            ArgumentList = $argumentos
            WorkingDirectory = $pasta
            PassThru = $true
            RedirectStandardOutput = $arquivoLog
            RedirectStandardError = $arquivoErroLog
        }
        if ($env:OS -eq 'Windows_NT') { $paramsInstalador.NoNewWindow = $true }
        $processo = Start-Process @paramsInstalador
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
    if ($env:OS -eq 'Windows_NT') {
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
    # Fora do Windows (CI Linux) usa arquivos de trava exclusivos no temp.
    $arquivosTrava = 1..$vagas | ForEach-Object { Join-Path ([System.IO.Path]::GetTempPath()) "siena-e2e-vaga-$_.lock" }
    $avisou = $false
    while ($true) {
        foreach ($arquivoTrava in $arquivosTrava) {
            try {
                $stream = [System.IO.File]::Open($arquivoTrava, [System.IO.FileMode]::OpenOrCreate, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
                $vaga = [pscustomobject]@{ Stream = $stream }
                $vaga | Add-Member -MemberType ScriptMethod -Name ReleaseMutex -Value { $this.Stream.Dispose() }
                return $vaga
            } catch [System.IO.IOException] {
            }
        }
        if (-not $avisou) {
            Escrever-Passo "aguardando vaga: já há $vagas execuções E2E nesta máquina"
            $avisou = $true
        }
        Start-Sleep -Seconds 2
    }
}

function Limpar-NomeE2e([string]$texto) {
    if ([string]::IsNullOrWhiteSpace($texto)) { return 'caso' }
    $nome = $texto.Normalize([System.Text.NormalizationForm]::FormD)
    $nome = [regex]::Replace($nome, '[^\x00-\x7F]', '')
    $nome = [regex]::Replace($nome, '[^A-Za-z0-9]+', '-')
    $nome = $nome.Trim('-').ToLowerInvariant()
    if ($nome.Length -gt 80) { $nome = $nome.Substring(0, 80).Trim('-') }
    if ($nome -eq '') { $nome = 'caso' }
    return $nome
}

function Sanitizar-TextoE2e {
    param(
        [AllowNull()][string]$texto,
        [string[]]$segredos = @(),
        [hashtable]$substituicoes = @{}
    )
    if ($null -eq $texto) { return $texto }
    $r = [string]$texto
    foreach ($chave in $substituicoes.Keys) {
        $valor = [string]$chave
        if ($valor -ne '') {
            $destino = [string]$substituicoes[$chave]
            $r = $r.Replace($valor, $destino)
            $valorBarra = $valor.Replace('\', '/')
            if ($valorBarra -ne $valor) { $r = $r.Replace($valorBarra, $destino) }
            $valorJson = $valor.Replace('\', '\\')
            if ($valorJson -ne $valor) { $r = $r.Replace($valorJson, $destino) }
        }
    }
    foreach ($segredo in @($segredos)) {
        if ($null -ne $segredo -and ([string]$segredo).Length -ge 6) {
            $r = $r.Replace([string]$segredo, '[REDACTED]')
        }
    }
    $r = [regex]::Replace($r, '(?i)(siena_sessao=)[^;\s"''<>]+', '$1[REDACTED]')
    $r = [regex]::Replace($r, '(?i)("name"\s*:\s*"siena_sessao"\s*,\s*"value"\s*:\s*")(?:[^"\\]|\\.)*(")', '$1[REDACTED]$2')
    $r = [regex]::Replace($r, '(?i)(Authorization\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?[A-Za-z0-9._~+/=-]{6,}', '$1[REDACTED]')
    $r = [regex]::Replace($r, '(?i)(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}', '$1[REDACTED]')
    $r = [regex]::Replace($r, '(?i)(Basic\s+)[A-Za-z0-9._~+/=-]{6,}', '$1[REDACTED]')
    $r = [regex]::Replace($r, 'eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}', '[REDACTED_JWT]')
    $r = [regex]::Replace($r, '(?i)(#acesso=)[^\s"''<>]+', '$1[REDACTED]')
    $r = [regex]::Replace($r, '(?i)(%23acesso=)[^\s"''<>]+', '$1[REDACTED]')
    # Parâmetros sensíveis em query e em fragmentos (#...), inclusive com o
    # separador HTML &amp; e os mesmos nomes redigidos pelo gerador de relatório.
    $parametrosSensiveisUrl = 'code|state|token|access[_-]?token|refresh[_-]?token|id[_-]?token|oauth[_-]?token|oauth[_-]?verifier|session(?:[_-]?id)?|sessionid|sid|csrf(?:[_-]?token)?|xsrf(?:[_-]?token)?|siena_sessao|acesso|sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|password|passwd|pwd|pass|secret|client[_-]?secret|api[_-]?key|apikey|auth(?:orization)?|credential(?:s)?|jwt|assertion|ticket|sso[_-]?token'
    $padraoParametrosSensiveisUrl = '(?i)((?:[?&#]|&amp;)(?:' + $parametrosSensiveisUrl + ')=)(?!\[REDACTED\])[^&#\s"''<>)\]]+'
    $r = [regex]::Replace($r, $padraoParametrosSensiveisUrl, '$1[REDACTED]')
    $r = [regex]::Replace($r, '(?i)([a-z][a-z0-9+.-]*://[^/\s:@]+:)[^@/\s]+(@)', '$1[REDACTED]$2')
    return $r
}

function Ler-TextoCompartilhado([string]$arquivo) {
    # Logs de API/web seguem abertos pelo processo enquanto as evidências são
    # geradas; no Windows o leitor precisa permitir leitura/escrita concorrente.
    $stream = [System.IO.File]::Open($arquivo, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
    try {
        $leitor = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8, $true)
        try { return $leitor.ReadToEnd() } finally { $leitor.Dispose() }
    } finally {
        $stream.Dispose()
    }
}

function Coletar-CasosPlaywright {
    param($no, [string]$arquivoHerdado, $casos)
    if ($null -eq $no) { return }
    $arquivo = $arquivoHerdado
    if ($no.PSObject.Properties.Name -contains 'file' -and $no.file) { $arquivo = [string]$no.file }
    if ($no.PSObject.Properties.Name -contains 'specs') {
        foreach ($spec in @($no.specs)) {
            $arquivoSpec = $arquivo
            if ($spec.PSObject.Properties.Name -contains 'file' -and $spec.file) { $arquivoSpec = [string]$spec.file }
            foreach ($teste in @($spec.tests)) {
                $resultados = @($teste.results)
                $ultimo = $null
                if ($resultados.Count -gt 0) { $ultimo = $resultados[$resultados.Count - 1] }
                $status = 'desconhecido'
                if ($ultimo -and $ultimo.PSObject.Properties.Name -contains 'status') { $status = [string]$ultimo.status }
                elseif ($teste.PSObject.Properties.Name -contains 'status') { $status = [string]$teste.status }
                $instavel = $false
                if ($teste.PSObject.Properties.Name -contains 'status') { $instavel = ([string]$teste.status -eq 'flaky') }
                if (-not $instavel -and $resultados.Count -gt 1 -and $status -eq 'passed') {
                    for ($indiceResultado = 0; $indiceResultado -lt ($resultados.Count - 1); $indiceResultado++) {
                        $anterior = $resultados[$indiceResultado]
                        $statusAnterior = ''
                        if ($anterior -and $anterior.PSObject.Properties.Name -contains 'status') { $statusAnterior = [string]$anterior.status }
                        if ($statusAnterior -and $statusAnterior -notin @('passed', 'skipped')) { $instavel = $true; break }
                    }
                }
                # No caso instável (flaky), o último resultado é o retry que
                # passou e não tem erro/anexos; preserva o diagnóstico da
                # primeira tentativa que falhou para exportar na pasta de falhas.
                $resultadoDiagnostico = $ultimo
                if ($instavel) {
                    foreach ($resultadoCandidato in $resultados) {
                        $statusCandidato = ''
                        if ($resultadoCandidato -and $resultadoCandidato.PSObject.Properties.Name -contains 'status') { $statusCandidato = [string]$resultadoCandidato.status }
                        if ($statusCandidato -and $statusCandidato -notin @('passed', 'skipped')) {
                            $resultadoDiagnostico = $resultadoCandidato
                            break
                        }
                    }
                }
                $erro = ''
                if ($resultadoDiagnostico) {
                    if (($resultadoDiagnostico.PSObject.Properties.Name -contains 'errors') -and @($resultadoDiagnostico.errors).Count -gt 0) {
                        $erro = (@($resultadoDiagnostico.errors | ForEach-Object { if ($_ -and $_.PSObject.Properties.Name -contains 'message') { [string]$_.message } }) | Where-Object { $_ }) -join "`n"
                    } elseif (($resultadoDiagnostico.PSObject.Properties.Name -contains 'error') -and $resultadoDiagnostico.error) {
                        $erro = [string]$resultadoDiagnostico.error.message
                    }
                }
                $anexos = @()
                if ($resultadoDiagnostico -and ($resultadoDiagnostico.PSObject.Properties.Name -contains 'attachments')) {
                    foreach ($a in @($resultadoDiagnostico.attachments)) {
                        $anexos += [ordered]@{
                            nome = [string]$a.name
                            tipo = [string]$a.contentType
                            caminho = [string]$a.path
                        }
                    }
                }
                $arquivoNorm = ($arquivoSpec -replace '\\', '/')
                $arquivoNorm = $arquivoNorm -replace '^\./', ''
                if ($arquivoNorm -and -not $arquivoNorm.StartsWith('e2e/')) { $arquivoNorm = "e2e/$arquivoNorm" }
                $duracao = 0
                if ($ultimo -and ($ultimo.PSObject.Properties.Name -contains 'duration')) { $duracao = [int64]$ultimo.duration }
                $casos.Add([ordered]@{
                    arquivo = $arquivoNorm
                    titulo = [string]$spec.title
                    navegador = [string]$teste.projectName
                    resultado = $status
                    duracaoMs = $duracao
                    instavel = $instavel
                    tentativas = $resultados.Count
                    erro = $erro
                    anexos = $anexos
                }) | Out-Null
            }
        }
    }
    if ($no.PSObject.Properties.Name -contains 'suites') {
        foreach ($filha in @($no.suites)) { Coletar-CasosPlaywright -no $filha -arquivoHerdado $arquivo -casos $casos }
    }
}

$script:diagnosticoRelatorioPlaywrightE2e = $null

function Obter-CasosPlaywrightDoArquivo([string]$arquivo) {
    $script:diagnosticoRelatorioPlaywrightE2e = $null
    if (-not (Test-Path -PathType Leaf -Path $arquivo)) { return $null }
    try {
        $bruto = [System.IO.File]::ReadAllText($arquivo, [System.Text.Encoding]::UTF8)
        if ([string]::IsNullOrWhiteSpace($bruto)) { throw 'relatorio vazio' }
        $dados = $bruto | ConvertFrom-Json
        if ($null -eq $dados) { throw 'relatorio sem objeto JSON' }
    } catch {
        $script:diagnosticoRelatorioPlaywrightE2e = 'relatorio do Playwright invalido (JSON invalido); conteudo omitido'
        return $null
    }
    $casos = New-Object System.Collections.Generic.List[object]
    foreach ($suite in @($dados.suites)) {
        if ($null -ne $suite) { Coletar-CasosPlaywright -no $suite -arquivoHerdado '' -casos $casos }
    }
    return ,$casos
}

function Remover-BarrasFinaisE2e([string]$caminho) {
    if ([string]::IsNullOrEmpty($caminho)) { return $caminho }
    return $caminho.TrimEnd([char[]]@([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar))
}

function Testar-AtributoReparseE2e($item) {
    if ($null -eq $item) { return $false }
    return (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
}

function Obter-ItemCaminhoE2e([string]$Caminho) {
    if ([string]::IsNullOrWhiteSpace($Caminho)) { return $null }
    $item = Get-Item -LiteralPath $Caminho -Force -ErrorAction SilentlyContinue
    if ($null -ne $item) { return $item }
    # Windows PowerShell 5.1 nao acessa por caminho completo nomes acima de
    # MAX_PATH; a enumeracao do diretorio pai (curto) devolve o FileInfo
    # correto e preserva a conferencia de atributos/reparse point.
    if ($env:OS -eq 'Windows_NT') {
        try {
            $pai = [System.IO.Path]::GetDirectoryName($Caminho)
            $nome = [System.IO.Path]::GetFileName($Caminho)
            if ($pai -and $nome) {
                foreach ($candidato in @(Get-ChildItem -LiteralPath $pai -Force -ErrorAction SilentlyContinue)) {
                    if ($candidato.Name -eq $nome) { return $candidato }
                }
            }
        } catch { }
    }
    return $null
}

function Invoke-NodeArquivoEvidenciaE2e([string]$Modo, [string]$Origem, [string]$Destino = '') {
    $env:SIENA_E2E_ANEXO_MODO = $Modo
    $env:SIENA_E2E_ANEXO_ORIGEM = $Origem
    if ($Destino) { $env:SIENA_E2E_ANEXO_DESTINO = $Destino } else { Remove-Item Env:SIENA_E2E_ANEXO_DESTINO -ErrorAction SilentlyContinue }
    $codigoNode = 1
    $saida = ''
    $preferenciaAnterior = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $scriptNode = @'
const fs = require('node:fs');
const path = require('node:path');
const modo = process.env.SIENA_E2E_ANEXO_MODO;
const origem = process.env.SIENA_E2E_ANEXO_ORIGEM;
const destino = process.env.SIENA_E2E_ANEXO_DESTINO;
const nativo = (p) => process.platform === 'win32' ? path.toNamespacedPath(p) : p;
const lerBytes = (p) => {
  try { return fs.readFileSync(nativo(p)); } catch { return fs.readFileSync(p); }
};
const escreverBytes = (p, dados) => {
  try { fs.writeFileSync(p, dados); } catch { fs.writeFileSync(nativo(p), dados); }
};
const tamanho = (p) => {
  try { return fs.statSync(p).size; } catch { return fs.statSync(nativo(p)).size; }
};
const remover = (p) => {
  let info = null;
  try { info = fs.lstatSync(nativo(p)); } catch {
    try { info = fs.lstatSync(p); } catch { return; }
  }
  const alvo = (() => { try { fs.lstatSync(nativo(p)); return nativo(p); } catch { return p; } })();
  if (info.isSymbolicLink()) {
    try { fs.unlinkSync(alvo); } catch { fs.rmdirSync(alvo); }
    return;
  }
  if (info.isDirectory()) {
    const nomes = (() => { try { return fs.readdirSync(nativo(p)); } catch { return fs.readdirSync(p); } })();
    for (const nome of nomes) remover(path.join(p, nome));
    try { fs.rmdirSync(nativo(p)); } catch { fs.rmdirSync(p); }
    return;
  }
  fs.unlinkSync(alvo);
};
try {
  if (modo === 'hex') {
    const bytes = lerBytes(origem);
    process.stdout.write(bytes.subarray(0, 12).toString('hex').toUpperCase());
  } else if (modo === 'base64') {
    process.stdout.write(lerBytes(origem).toString('base64'));
  } else if (modo === 'copiar') {
    const dados = lerBytes(origem);
    escreverBytes(destino, dados);
    if (tamanho(origem) !== tamanho(destino)) {
      throw new Error('tamanho copiado difere da origem');
    }
  } else if (modo === 'remover') {
    remover(origem);
  } else {
    throw new Error('modo desconhecido');
  }
} catch (erro) {
  process.stdout.write('ERRO_NODE:' + String((erro && erro.message) || erro));
  process.exit(1);
}
'@
        $saida = & node -e $scriptNode 2>$null
        $codigoNode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $preferenciaAnterior
        Remove-Item Env:SIENA_E2E_ANEXO_MODO -ErrorAction SilentlyContinue
        Remove-Item Env:SIENA_E2E_ANEXO_ORIGEM -ErrorAction SilentlyContinue
        Remove-Item Env:SIENA_E2E_ANEXO_DESTINO -ErrorAction SilentlyContinue
    }
    $textoSaida = if ($null -eq $saida) { '' } else { ([string]$saida).Trim() }
    return @{ ok = ($codigoNode -eq 0); saida = $textoSaida }
}

function Remover-CaminhoE2e([string]$Caminho) {
    if ([string]::IsNullOrWhiteSpace($Caminho)) { return }
    try {
        if (Test-Path -LiteralPath $Caminho) {
            Remove-Item -LiteralPath $Caminho -Recurse -Force -ErrorAction Stop
        }
    } catch { }
    if ($null -eq (Obter-ItemCaminhoE2e $Caminho)) { return }
    if ($env:OS -eq 'Windows_NT') {
        $resultado = Invoke-NodeArquivoEvidenciaE2e -Modo 'remover' -Origem $Caminho
        if ($resultado.ok -and $null -eq (Obter-ItemCaminhoE2e $Caminho)) { return }
    }
    try {
        if (Test-Path -LiteralPath $Caminho) {
            [System.IO.Directory]::Delete($Caminho, $true)
        }
    } catch { }
}

function Copiar-ArquivoEvidenciaE2e([string]$Origem, [string]$Destino) {
    try {
        Copy-Item -LiteralPath $Origem -Destination $Destino -Force -ErrorAction Stop
        $copiado = Obter-ItemCaminhoE2e $Destino
        if ($null -ne $copiado -and -not $copiado.PSIsContainer) { return }
    } catch { }
    try {
        [System.IO.File]::Copy($Origem, $Destino, $true)
        $copiado = Obter-ItemCaminhoE2e $Destino
        if ($null -ne $copiado -and -not $copiado.PSIsContainer) { return }
    } catch { }
    if ($env:OS -eq 'Windows_NT') {
        $resultadoNode = Invoke-NodeArquivoEvidenciaE2e -Modo 'copiar' -Origem $Origem -Destino $Destino
        if ($resultadoNode.ok) { return }
    }
    throw 'nao foi possivel copiar o anexo seguro'
}

function Escrever-TextoEvidenciaE2e([string]$Destino, [string]$Conteudo) {
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    try {
        [System.IO.File]::WriteAllText($Destino, $Conteudo, $utf8)
        return
    } catch { }
    if ($env:OS -eq 'Windows_NT') {
        $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('siena-e2e-texto-' + [Guid]::NewGuid().ToString('N').Substring(0, 8) + '.tmp')
        try {
            [System.IO.File]::WriteAllText($tmp, $Conteudo, $utf8)
            $resultado = Invoke-NodeArquivoEvidenciaE2e -Modo 'copiar' -Origem $tmp -Destino $Destino
            if ($resultado.ok) { return }
        } finally {
            try { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } catch { }
        }
    }
    throw 'nao foi possivel gravar o anexo seguro'
}

function Ler-TextoEvidenciaE2e([string]$Arquivo) {
    try { return Ler-TextoCompartilhado $Arquivo } catch { }
    if ($env:OS -eq 'Windows_NT') {
        $resultadoNode = Invoke-NodeArquivoEvidenciaE2e -Modo 'base64' -Origem $Arquivo
        if ($resultadoNode.ok) {
            return [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($resultadoNode.saida))
        }
    }
    throw 'nao foi possivel ler o anexo seguro'
}

function Resolver-AnexoSeguroE2e {
    param([string]$RaizAnexos, [string]$CaminhoCru)
    if ([string]::IsNullOrWhiteSpace($RaizAnexos)) {
        return @{ ok = $false; motivo = 'diretorio playwright-output da execucao ausente' }
    }
    if ([string]::IsNullOrWhiteSpace($CaminhoCru)) {
        return @{ ok = $false; motivo = 'sem arquivo exportavel no relatorio' }
    }
    $raizItem = Obter-ItemCaminhoE2e $RaizAnexos
    if ($null -eq $raizItem -or -not $raizItem.PSIsContainer) {
        return @{ ok = $false; motivo = 'diretorio playwright-output da execucao ausente' }
    }
    if (Testar-AtributoReparseE2e $raizItem) {
        return @{ ok = $false; motivo = 'playwright-output e link/reparse point; anexos recusados' }
    }
    try {
        $raizFull = Remover-BarrasFinaisE2e ([System.IO.Path]::GetFullPath($RaizAnexos))
        if ([System.IO.Path]::IsPathRooted($CaminhoCru)) {
            $completo = [System.IO.Path]::GetFullPath($CaminhoCru)
        } else {
            $completo = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($raizFull, $CaminhoCru))
        }
    } catch {
        return @{ ok = $false; motivo = 'caminho de anexo invalido' }
    }
    $comparacao = if ($env:OS -eq 'Windows_NT') { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
    $separador = [System.IO.Path]::DirectorySeparatorChar
    $prefixo = $raizFull + $separador
    if (-not $completo.StartsWith($prefixo, $comparacao)) {
        return @{ ok = $false; motivo = 'anexo fora do diretorio playwright-output da execucao' }
    }
    $relativo = $completo.Substring($prefixo.Length)
    $partes = @($relativo -split '[\\/]+' | Where-Object { $_ -ne '' })
    if ($partes.Count -eq 0) {
        return @{ ok = $false; motivo = 'anexo nao e arquivo regular' }
    }
    $atual = $raizFull
    for ($i = 0; $i -lt $partes.Count; $i++) {
        $parte = $partes[$i]
        if ($parte -eq '.' -or $parte -eq '..') {
            return @{ ok = $false; motivo = 'caminho de anexo invalido' }
        }
        $atual = Join-Path $atual $parte
        $item = Obter-ItemCaminhoE2e $atual
        if ($null -eq $item) {
            return @{ ok = $false; motivo = 'arquivo inexistente na execucao' }
        }
        if (Testar-AtributoReparseE2e $item) {
            return @{ ok = $false; motivo = 'anexo passa por link/reparse point' }
        }
        $ultimo = ($i -eq ($partes.Count - 1))
        if (-not $ultimo -and -not $item.PSIsContainer) {
            return @{ ok = $false; motivo = 'caminho de anexo invalido' }
        }
        if ($ultimo -and $item.PSIsContainer) {
            return @{ ok = $false; motivo = 'anexo nao e arquivo regular' }
        }
    }
    return @{ ok = $true; caminho = $completo }
}

function Testar-AssinaturaImagemE2e([string]$caminho, [string]$extensao) {
    $hex = ''
    try {
        $stream = [System.IO.File]::Open($caminho, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)
        try {
            $buffer = New-Object byte[] 12
            $lidos = $stream.Read($buffer, 0, 12)
        } finally {
            $stream.Dispose()
        }
        if ($lidos -ge 4) {
            $hex = -join ($buffer[0..($lidos - 1)] | ForEach-Object { $_.ToString('X2') })
        }
    } catch {
        if ($env:OS -eq 'Windows_NT') {
            $resultadoNode = Invoke-NodeArquivoEvidenciaE2e -Modo 'hex' -Origem $caminho
            if ($resultadoNode.ok) { $hex = $resultadoNode.saida }
        }
    }
    if ($hex.Length -lt 8) { return $false }
    if ($extensao -eq '.png') { return $hex.StartsWith('89504E47') }
    if ($extensao -eq '.jpg' -or $extensao -eq '.jpeg') { return $hex.StartsWith('FFD8FF') }
    if ($extensao -eq '.webp') {
        return ($hex.Length -ge 24 -and $hex.Substring(0, 8) -eq '52494646' -and $hex.Substring(16, 8) -eq '57454250')
    }
    return $false
}

function Coletar-ArquivosPacoteE2e {
    param([string]$Pasta, $Lista, $Violacoes)
    foreach ($item in @(Get-ChildItem -LiteralPath $Pasta -Force -ErrorAction SilentlyContinue)) {
        if (Testar-AtributoReparseE2e $item) {
            $Violacoes.Add("link ou reparse point no pacote: $($item.Name)") | Out-Null
            continue
        }
        if ($item.PSIsContainer) {
            Coletar-ArquivosPacoteE2e -Pasta $item.FullName -Lista $Lista -Violacoes $Violacoes
        } else {
            $Lista.Add($item.FullName) | Out-Null
        }
    }
}

function Limpar-PacoteEvidenciasE2e {
    param([string]$Destino, [string]$RaizRepo)
    if ([string]::IsNullOrWhiteSpace($Destino)) { return $null }
    $destinoFull = Remover-BarrasFinaisE2e ([System.IO.Path]::GetFullPath($Destino))
    $raizUnidade = Remover-BarrasFinaisE2e ([System.IO.Path]::GetPathRoot($destinoFull))
    if ($raizUnidade -and $destinoFull -eq $raizUnidade) {
        throw 'destino de evidencias nao pode ser a raiz do volume'
    }
    if ($RaizRepo) {
        $repoFull = Remover-BarrasFinaisE2e ([System.IO.Path]::GetFullPath($RaizRepo))
        $comparacao = if ($env:OS -eq 'Windows_NT') { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
        $separador = [System.IO.Path]::DirectorySeparatorChar
        if ($destinoFull.Equals($repoFull, $comparacao) -or $repoFull.StartsWith($destinoFull + $separador, $comparacao)) {
            throw 'destino de evidencias nao pode conter o repositorio'
        }
    }
    if (Test-Path -LiteralPath $destinoFull) {
        $item = Get-Item -LiteralPath $destinoFull -Force -ErrorAction SilentlyContinue
        if (Testar-AtributoReparseE2e $item) { throw 'destino de evidencias e link/reparse point' }
        Remover-CaminhoE2e $destinoFull
        if (Test-Path -LiteralPath $destinoFull) { throw 'nao foi possivel limpar o destino de evidencias' }
    }
    $diagnostico = "$destinoFull.falha.json"
    if (Test-Path -LiteralPath $diagnostico) {
        Remover-CaminhoE2e $diagnostico
    }
    return $destinoFull
}

function Registrar-DiagnosticoFalhaEvidenciasE2e {
    param([string]$Destino, [string]$DirOrigem, [string]$RaizRepo, [string[]]$Segredos = @(), [string]$Etapa = '', [string]$Selecao = '', [bool]$PreparacaoOk = $false, [string]$Mensagem = '')
    try {
        $alvo = $null
        if (-not [string]::IsNullOrWhiteSpace($Destino)) {
            $destinoNormalizado = Remover-BarrasFinaisE2e ([System.IO.Path]::GetFullPath($Destino))
            $alvo = "$destinoNormalizado.falha.json"
        } elseif ($DirOrigem) {
            $alvo = Join-Path $DirOrigem 'falha-evidencias.json'
        } else {
            return $null
        }
        $pai = [System.IO.Path]::GetDirectoryName($alvo)
        if ($pai -and -not (Test-Path -PathType Container -Path $pai)) {
            New-Item -ItemType Directory -Path $pai -Force | Out-Null
        }
        $substituicoes = @{}
        if ($DirOrigem) { $substituicoes[[string]$DirOrigem] = '<execucao>' }
        if ($RaizRepo) { $substituicoes[[string]$RaizRepo] = '<repo>' }
        $mensagemSegura = ''
        try {
            $mensagemSegura = Sanitizar-TextoE2e -texto ([string]$Mensagem) -segredos $Segredos -substituicoes $substituicoes
        } catch {
            $mensagemSegura = 'falha ao gerar ou sanitizar as evidencias; mensagem original omitida'
        }
        $mensagemSegura = [regex]::Replace([string]$mensagemSegura, '\s+', ' ').Trim()
        if ($mensagemSegura.Length -gt 500) { $mensagemSegura = $mensagemSegura.Substring(0, 500) + '...' }
        $etapaSegura = Sanitizar-TextoE2e -texto ([string]$Etapa) -segredos $Segredos -substituicoes $substituicoes
        $selecaoSegura = Sanitizar-TextoE2e -texto ([string]$Selecao) -segredos $Segredos -substituicoes $substituicoes
        $diagnostico = [ordered]@{
            tipo = 'falha-evidencia-e2e'
            data = [DateTime]::UtcNow.ToString('o')
            etapa = $etapaSegura
            selecao = $selecaoSegura
            preparacaoOk = $PreparacaoOk
            mensagem = $mensagemSegura
        }
        [System.IO.File]::WriteAllText($alvo, (($diagnostico | ConvertTo-Json -Depth 5) + "`n"), (New-Object System.Text.UTF8Encoding($false)))
        return $alvo
    } catch {
        return $null
    }
}

function Gerar-EvidenciasE2e {
    param(
        [string]$DirOrigem,
        [string]$Destino,
        [string]$RaizRepo,
        [string]$Revisao,
        [string[]]$Segredos = @(),
        [string]$Etapa = '',
        [string]$MensagemFalha = '',
        [bool]$PreparacaoOk = $false,
        [string]$Selecao = '',
        [string]$RelatorioMatriz = '',
        [bool]$SimularFalha = $false
    )
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $agora = [DateTime]::UtcNow.ToString('o')
    $substituicoes = @{}
    if ($DirOrigem) { $substituicoes[[string]$DirOrigem] = '<execucao>' }
    if ($RaizRepo) { $substituicoes[[string]$RaizRepo] = '<repo>' }
    $destinoFull = $null
    $staging = $null
    $podeLimparDestino = $false
    $totais = [ordered]@{ casos = 0; aprovados = 0; falhas = 0; pulados = 0; instaveis = 0 }
    $logsCopiados = 0
    $falhasCopiadas = 0
    $diagnosticosSeguros = New-Object System.Collections.Generic.List[string]
    try {
        $destinoFull = Limpar-PacoteEvidenciasE2e -Destino $Destino -RaizRepo $RaizRepo
        if (-not $destinoFull) { throw 'destino de evidencias vazio' }
        $podeLimparDestino = $true
        $pai = [System.IO.Path]::GetDirectoryName($destinoFull)
        $nomePacote = [System.IO.Path]::GetFileName($destinoFull)
        if (-not $pai -or -not $nomePacote) { throw 'destino de evidencias invalido' }
        if (-not (Test-Path -PathType Container -Path $pai)) {
            New-Item -ItemType Directory -Path $pai -Force | Out-Null
        }
        $staging = Join-Path $pai ('.e2e-preparo-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $staging -Force | Out-Null
        $dirLogs = Join-Path $staging 'logs'
        New-Item -ItemType Directory -Path $dirLogs -Force | Out-Null
        $logs = @('api-build.log', 'api-saida.log', 'api-erro.log', 'web-saida.log', 'web-erro.log', 'migrate.log', 'migrate-status.log', 'seed.log', 'seed-hashes.log', 'seed-massa.log', 'seed-objetos.log', 'seed-cp.log', 'web-build.log', 'npm-install.log', 'playwright-install.log', 'playwright-install-erro.log', 'playwright.log', 'compose-up.log', 'compose-down.log', 'compose-diagnostico.log', 'docker-version.log', 's3-init.log', 'provedor-saida.log', 'provedor-erro.log')
        foreach ($nomeLog in $logs) {
            $origem = Join-Path $DirOrigem $nomeLog
            if (Test-Path -PathType Leaf -Path $origem) {
                $texto = Ler-TextoCompartilhado $origem
                $sanitizado = Sanitizar-TextoE2e -texto $texto -segredos $Segredos -substituicoes $substituicoes
                [System.IO.File]::WriteAllText((Join-Path $dirLogs $nomeLog), $sanitizado, $utf8)
                $logsCopiados++
            }
        }
        $arqPlaywright = Join-Path $DirOrigem 'playwright-resultados.json'
        $casos = $null
        if (Test-Path -PathType Leaf -Path $arqPlaywright) {
            $casos = Obter-CasosPlaywrightDoArquivo $arqPlaywright
            if ($null -eq $casos -and $script:diagnosticoRelatorioPlaywrightE2e) {
                $diagnosticosSeguros.Add([string]$script:diagnosticoRelatorioPlaywrightE2e) | Out-Null
            }
        }
        $versaoNode = ''
        try { $versaoNode = ([string](& node --version 2>$null | Select-Object -First 1)).Trim() } catch { }
        $listaCasos = @()
        $testesRelatorio = @()
        $selecaoSegura = Sanitizar-TextoE2e -texto ([string]$Selecao) -segredos $Segredos -substituicoes $substituicoes
        $etapaSegura = Sanitizar-TextoE2e -texto ([string]$Etapa) -segredos $Segredos -substituicoes $substituicoes
        $raizAnexos = if ($DirOrigem) { Join-Path $DirOrigem 'playwright-output' } else { '' }
        if ($null -ne $casos) {
            $indiceFalha = 0
            foreach ($caso in $casos) {
                $resultado = [string]$caso.resultado
                $totais.casos = [int]$totais.casos + 1
                if ($resultado -eq 'passed') { $totais.aprovados = [int]$totais.aprovados + 1 }
                elseif ($resultado -eq 'skipped') { $totais.pulados = [int]$totais.pulados + 1 }
                else { $totais.falhas = [int]$totais.falhas + 1 }
                if ([bool]$caso.instavel) { $totais.instaveis = [int]$totais.instaveis + 1 }
                $erroSan = Sanitizar-TextoE2e -texto ([string]$caso.erro) -segredos $Segredos -substituicoes $substituicoes
                $arquivoSan = Sanitizar-TextoE2e -texto ([string]$caso.arquivo) -segredos $Segredos -substituicoes $substituicoes
                $tituloSan = Sanitizar-TextoE2e -texto ([string]$caso.titulo) -segredos $Segredos -substituicoes $substituicoes
                $navegadorSan = Sanitizar-TextoE2e -texto ([string]$caso.navegador) -segredos $Segredos -substituicoes $substituicoes
                $anexosRel = @()
                foreach ($anexo in @($caso.anexos)) {
                    $anexosRel += [ordered]@{
                        nome = Sanitizar-TextoE2e -texto ([string]$anexo.nome) -segredos $Segredos -substituicoes $substituicoes
                        tipo = Sanitizar-TextoE2e -texto ([string]$anexo.tipo) -segredos $Segredos -substituicoes $substituicoes
                    }
                }
                $listaCasos += [ordered]@{
                    arquivo = $arquivoSan
                    titulo = $tituloSan
                    navegador = $navegadorSan
                    resultado = $resultado
                    duracaoMs = [int64]$caso.duracaoMs
                    instavel = [bool]$caso.instavel
                    erro = $erroSan
                    anexos = $anexosRel
                }
                $testesRelatorio += [ordered]@{
                    arquivo = $arquivoSan
                    titulo = $tituloSan
                    navegador = $navegadorSan
                    status = $resultado
                    duracaoMs = [int64]$caso.duracaoMs
                    instavel = [bool]$caso.instavel
                }
                if (($resultado -in @('failed', 'timedOut', 'interrupted')) -or [bool]$caso.instavel) {
                    $indiceFalha++
                    $arquivoNorm = [string]$caso.arquivo
                    $sensivel = $arquivoNorm -match '(^|/)(identidade|identidade-oauth|push|zz-contrato-tempo)\.spec\.(ts|mts)$'
                    $pasta = Join-Path (Join-Path $staging 'falhas') ("{0:00}-{1}" -f $indiceFalha, (Limpar-NomeE2e "$($caso.navegador) $($caso.titulo)"))
                    New-Item -ItemType Directory -Path $pasta -Force | Out-Null
                    $anexosSanitizados = @()
                    $anexosExcluidos = @()
                    $contadorAnexo = 0
                    foreach ($anexo in @($caso.anexos)) {
                        $caminhoCru = [string]$anexo.caminho
                        $nomeCru = if ($caminhoCru) { [System.IO.Path]::GetFileName($caminhoCru) } else { [string]$anexo.nome }
                        $nomeCru = Sanitizar-TextoE2e -texto $nomeCru -segredos $Segredos -substituicoes $substituicoes
                        if (-not $caminhoCru) {
                            $anexosExcluidos += "${nomeCru}: sem arquivo exportavel no relatorio"
                            continue
                        }
                        $resolucao = Resolver-AnexoSeguroE2e -RaizAnexos $raizAnexos -CaminhoCru $caminhoCru
                        if (-not $resolucao.ok) {
                            $anexosExcluidos += "${nomeCru}: $($resolucao.motivo)"
                            continue
                        }
                        $caminhoAnexo = [string]$resolucao.caminho
                        $ext = [System.IO.Path]::GetExtension($caminhoAnexo).ToLowerInvariant()
                        if ($ext -in @('.zip', '.webm', '.mp4')) {
                            $anexosExcluidos += "${nomeCru}: trace/video bruto excluido da publicacao"
                            continue
                        }
                        if ($ext -in @('.html', '.htm')) {
                            $anexosExcluidos += "${nomeCru}: HTML bruto excluido da publicacao"
                            continue
                        }
                        if ($sensivel -and $ext -in @('.png', '.jpg', '.jpeg', '.webp')) {
                            $anexosExcluidos += "${nomeCru}: imagem bruta excluida de caso com credencial/link"
                            continue
                        }
                        if ($ext -notin @('.png', '.jpg', '.jpeg', '.webp', '.json', '.txt')) {
                            $anexosExcluidos += "${nomeCru}: extensao fora da lista de artefatos seguros"
                            continue
                        }
                        if ($ext -in @('.png', '.jpg', '.jpeg', '.webp') -and -not (Testar-AssinaturaImagemE2e $caminhoAnexo $ext)) {
                            $anexosExcluidos += "${nomeCru}: assinatura de imagem invalida"
                            continue
                        }
                        $proximoContador = $contadorAnexo + 1
                        $nomeBaseAnexo = [System.IO.Path]::GetFileNameWithoutExtension($caminhoAnexo)
                        $nomeBaseAnexo = [regex]::Replace($nomeBaseAnexo, '-[0-9a-fA-F]{40}$', '')
                        $nomeBaseAnexo = Limpar-NomeE2e $nomeBaseAnexo
                        if ($nomeBaseAnexo.Length -gt 48) { $nomeBaseAnexo = $nomeBaseAnexo.Substring(0, 48).Trim('-') }
                        $nomeDestino = ("{0:00}-{1}{2}" -f $proximoContador, $nomeBaseAnexo, $ext)
                        $destinoAnexo = Join-Path $pasta $nomeDestino
                        try {
                            if ($ext -in @('.json', '.txt')) {
                                $conteudo = Ler-TextoEvidenciaE2e $caminhoAnexo
                                $conteudo = Sanitizar-TextoE2e -texto $conteudo -segredos $Segredos -substituicoes $substituicoes
                                if ($ext -eq '.json') {
                                    $jsonValido = $true
                                    try { $null = $conteudo | ConvertFrom-Json } catch { $jsonValido = $false }
                                    if (-not $jsonValido) {
                                        $anexosExcluidos += "${nomeCru}: JSON invalido no anexo (conteudo omitido)"
                                        continue
                                    }
                                }
                                Escrever-TextoEvidenciaE2e $destinoAnexo $conteudo
                            } else {
                                Copiar-ArquivoEvidenciaE2e -Origem $caminhoAnexo -Destino $destinoAnexo
                            }
                        } catch {
                            Remover-CaminhoE2e $destinoAnexo
                            $anexosExcluidos += "${nomeCru}: falha ao exportar anexo seguro"
                            continue
                        }
                        $contadorAnexo = $proximoContador
                        $anexosSanitizados += $nomeDestino
                    }
                    $tentativasCaso = 1
                    if ($null -ne $caso.tentativas) { $tentativasCaso = [int]$caso.tentativas }
                    $detalheFalha = [ordered]@{
                        revisao = $revisao
                        arquivo = $arquivoSan
                        titulo = $tituloSan
                        navegador = $navegadorSan
                        resultado = $resultado
                        instavel = [bool]$caso.instavel
                        tentativas = $tentativasCaso
                        duracaoMs = [int64]$caso.duracaoMs
                        erro = $erroSan
                        anexosSanitizados = $anexosSanitizados
                        anexosExcluidos = $anexosExcluidos
                    }
                    [System.IO.File]::WriteAllText((Join-Path $pasta 'caso.json'), (($detalheFalha | ConvertTo-Json -Depth 8) + "`n"), $utf8)
                    $falhasCopiadas++
                }
            }
        }
        $relatorioPlaywright = [ordered]@{
            revisao = $revisao
            data = $agora
            selecao = $selecaoSegura
            testes = $testesRelatorio
        }
        [System.IO.File]::WriteAllText((Join-Path $staging 'relatorio-playwright.json'), (($relatorioPlaywright | ConvertTo-Json -Depth 8) + "`n"), $utf8)
        if ($RelatorioMatriz -and (Test-Path -PathType Leaf -Path $RelatorioMatriz)) {
            try {
                $textoMatriz = Ler-TextoCompartilhado $RelatorioMatriz
                $textoMatriz = Sanitizar-TextoE2e -texto $textoMatriz -segredos $Segredos -substituicoes $substituicoes
                if ([string]::IsNullOrWhiteSpace($textoMatriz)) { throw 'relatorio vazio' }
                $null = $textoMatriz | ConvertFrom-Json
                [System.IO.File]::WriteAllText((Join-Path $staging 'matriz-relatorio.json'), $textoMatriz, $utf8)
            } catch {
                $diagnosticosSeguros.Add('relatorio da matriz recebido nao e JSON valido; arquivo omitido do pacote') | Out-Null
            }
        }
        if ($diagnosticosSeguros.Count -gt 0) {
            $linhasDiagnostico = @($diagnosticosSeguros | Select-Object -Unique | ForEach-Object { Sanitizar-TextoE2e -texto ([string]$_) -segredos $Segredos -substituicoes $substituicoes })
            [System.IO.File]::WriteAllText((Join-Path $dirLogs 'diagnostico-evidencias.log'), (($linhasDiagnostico -join "`n") + "`n"), $utf8)
            $logsCopiados++
        }
        $osDescricao = if ($PSVersionTable.PSVersion.Major -ge 6 -and $PSVersionTable.OS) { [string]$PSVersionTable.OS } else { [System.Environment]::OSVersion.VersionString.Trim() }
        $relatorio = [ordered]@{
            revisao = $revisao
            data = $agora
            ambiente = [ordered]@{
                os = $osDescricao
                powershell = $PSVersionTable.PSVersion.ToString()
                node = $versaoNode
                ci = ($env:GITHUB_ACTIONS -eq 'true')
                githubRunId = if ($env:GITHUB_RUN_ID) { $env:GITHUB_RUN_ID } else { $null }
                githubJob = if ($env:GITHUB_JOB) { $env:GITHUB_JOB } else { $null }
            }
            selecao = $selecaoSegura
            etapa = $etapaSegura
            preparacao = [ordered]@{
                ok = $PreparacaoOk
                erro = if ($PreparacaoOk) { $null } else { Sanitizar-TextoE2e -texto $MensagemFalha -segredos $Segredos -substituicoes $substituicoes }
            }
            totais = $totais
            casos = $listaCasos
            artefatos = [ordered]@{ logs = $logsCopiados; falhas = $falhasCopiadas; traces = 0 }
        }
        [System.IO.File]::WriteAllText((Join-Path $staging 'relatorio-execucao.json'), (($relatorio | ConvertTo-Json -Depth 10) + "`n"), $utf8)
        if ($SimularFalha) {
            [System.IO.File]::WriteAllText((Join-Path $staging 'residuo-pos-verificacao.zip'), 'residuo sintetico de teste', $utf8)
        }
        $violacoes = New-Object System.Collections.Generic.List[string]
        $arquivosPacote = New-Object System.Collections.Generic.List[string]
        Coletar-ArquivosPacoteE2e -Pasta $staging -Lista $arquivosPacote -Violacoes $violacoes
        $stagingFull = Remover-BarrasFinaisE2e ([System.IO.Path]::GetFullPath($staging))
        $declaradosFalha = @{}
        $dirFalhas = Join-Path $staging 'falhas'
        if (Test-Path -PathType Container -Path $dirFalhas) {
            foreach ($dirCaso in @(Get-ChildItem -LiteralPath $dirFalhas -Directory -Force -ErrorAction SilentlyContinue)) {
                $relDir = (($dirCaso.FullName.Substring($stagingFull.Length) -replace '^[\\/]+', '') -replace '\\', '/')
                $casoJson = Join-Path $dirCaso.FullName 'caso.json'
                if (-not (Test-Path -LiteralPath $casoJson -PathType Leaf)) {
                    $violacoes.Add("falha sem caso.json: $relDir") | Out-Null
                    continue
                }
                $declaradosFalha["$relDir/caso.json"] = $true
                try {
                    $jc = [System.IO.File]::ReadAllText($casoJson, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
                    foreach ($anexoSan in @($jc.anexosSanitizados)) {
                        if ($anexoSan) { $declaradosFalha["$relDir/$([string]$anexoSan)"] = $true }
                    }
                } catch {
                    $violacoes.Add("caso.json invalido: $relDir/caso.json") | Out-Null
                }
            }
        }
        $permitidosTopo = @('relatorio-execucao.json', 'relatorio-playwright.json', 'matriz-relatorio.json')
        $regexLog = '^logs/[A-Za-z0-9._-]+\.log$'
        $regexFalha = '^falhas/[0-9]{2,}-[A-Za-z0-9-]+/(caso\.json|[0-9]{2,}-[A-Za-z0-9-]+\.(png|jpg|jpeg|webp|json|txt))$'
        $parametrosSensiveisUrl = 'code|state|token|access[_-]?token|refresh[_-]?token|id[_-]?token|oauth[_-]?token|oauth[_-]?verifier|session(?:[_-]?id)?|sessionid|sid|csrf(?:[_-]?token)?|xsrf(?:[_-]?token)?|siena_sessao|acesso|sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|password|passwd|pwd|pass|secret|client[_-]?secret|api[_-]?key|apikey|auth(?:orization)?|credential(?:s)?|jwt|assertion|ticket|sso[_-]?token'
        $padraoParametrosSensiveisUrlResidual = '(?i)(?:[?#]|&(?:amp;)?)(?:' + $parametrosSensiveisUrl + ')=(?!\[REDACTED\])[^&#\s"''<>)\]]+'
        foreach ($arq in $arquivosPacote) {
            $rel = ($arq.Substring($stagingFull.Length) -replace '^[\\/]+', '') -replace '\\', '/'
            if ($rel.StartsWith('falhas/') -and -not $declaradosFalha.ContainsKey($rel)) {
                $violacoes.Add("arquivo nao declarado no caso: $rel") | Out-Null
            }
            $ext = [System.IO.Path]::GetExtension($arq).ToLowerInvariant()
            if ($ext -in @('.zip', '.webm', '.mp4')) { $violacoes.Add("binario bruto exportado: $rel") }
            if ($ext -in @('.html', '.htm')) { $violacoes.Add("HTML bruto exportado: $rel") }
            if ($ext -notin @('.json', '.log', '.png', '.jpg', '.jpeg', '.webp', '.txt')) {
                $violacoes.Add("extensao fora da lista de artefatos seguros no pacote: $rel")
            }
            if (($permitidosTopo -notcontains $rel) -and -not ($rel -match $regexLog) -and -not ($rel -match $regexFalha)) {
                $violacoes.Add("arquivo fora da estrutura do pacote: $rel")
            }
            if ($ext -in @('.log', '.txt', '.json')) {
                $conteudo = Ler-TextoCompartilhado $arq
                foreach ($segredo in @($Segredos)) {
                    if ($null -ne $segredo -and ([string]$segredo).Length -ge 6 -and $conteudo.Contains([string]$segredo)) {
                        $violacoes.Add("segredo literal em $rel")
                    }
                }
                if ([regex]::IsMatch($conteudo, '(?i)siena_sessao=(?!\[REDACTED\])[^;\s"''<>]+')) { $violacoes.Add("cookie de sessao em $rel") }
                if ([regex]::IsMatch($conteudo, '(?i)("name"\s*:\s*"siena_sessao"\s*,\s*"value"\s*:\s*")(?!\[REDACTED\])(?:[^"\\]|\\.)*"')) { $violacoes.Add("cookie de sessao em JSON em $rel") }
                if ([regex]::IsMatch($conteudo, '(?i)(#|%23)acesso=(?!\[REDACTED\])[^\s"''<>]+')) { $violacoes.Add("link de recuperacao em $rel") }
                if ([regex]::IsMatch($conteudo, 'eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}')) { $violacoes.Add("JWT em $rel") }
                if ([regex]::IsMatch($conteudo, '(?i)(Authorization\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?[A-Za-z0-9._~+/=-]{6,}')) { $violacoes.Add("cabecalho Authorization em $rel") }
                if ([regex]::IsMatch($conteudo, '(?i)(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}')) { $violacoes.Add("token Bearer/Basic em $rel") }
                if ([regex]::IsMatch($conteudo, $padraoParametrosSensiveisUrlResidual)) { $violacoes.Add("token ou URL assinada em $rel") }
                if ([regex]::IsMatch($conteudo, '(?i)[a-z][a-z0-9+.-]*://[^/\s:@]+:(?!\[REDACTED\]@)[^@/\s]+@')) { $violacoes.Add("credencial em URL em $rel") }
                if ($ext -eq '.json' -and -not ($rel -match '/caso\.json$')) {
                    try { $null = $conteudo | ConvertFrom-Json } catch { $violacoes.Add("JSON invalido no pacote: $rel") }
                }
            }
        }
        foreach ($obrigatorio in @('relatorio-execucao.json', 'relatorio-playwright.json')) {
            if (-not (Test-Path -LiteralPath (Join-Path $staging $obrigatorio) -PathType Leaf)) {
                $violacoes.Add("relatorio obrigatorio ausente: $obrigatorio")
            }
        }
        if ($violacoes.Count -gt 0) {
            throw "sanitizacao das evidencias falhou: $(@($violacoes) -join '; ')"
        }
        if (Test-Path -LiteralPath $destinoFull) { Remover-CaminhoE2e $destinoFull }
        if (Test-Path -LiteralPath $destinoFull) { throw 'destino de evidencias ja existe e nao foi removido' }
        [System.IO.Directory]::Move($staging, $destinoFull)
        $staging = $null
        return [ordered]@{ destino = $destinoFull; revisao = $revisao; totais = $totais; logs = $logsCopiados; falhas = $falhasCopiadas }
    } catch {
        $erroGeracao = $_.Exception.Message
        if ($staging) { Remover-CaminhoE2e $staging }
        if ($podeLimparDestino -and $destinoFull) { Remover-CaminhoE2e $destinoFull }
        if ($podeLimparDestino -and $destinoFull) {
            $diagnostico = Registrar-DiagnosticoFalhaEvidenciasE2e -Destino $destinoFull -DirOrigem $DirOrigem -RaizRepo $RaizRepo -Segredos $Segredos -Etapa $Etapa -Selecao $Selecao -PreparacaoOk $PreparacaoOk -Mensagem $erroGeracao
            if ($diagnostico) { $script:diagnosticoEvidenciasE2e = $diagnostico }
        }
        throw
    }
}

function Gerar-RelatorioEvidenciasE2e {
    param([string]$Pacote, [string]$RaizRepo, [string]$DirOrigem)
    if ([string]::IsNullOrWhiteSpace($Pacote) -or -not (Test-Path -LiteralPath $Pacote -PathType Container)) { return $null }
    if ([string]::IsNullOrWhiteSpace($DirOrigem)) { throw 'diretório temporário da execução ausente para gerar o relatório' }
    $scriptRelatorio = Join-Path $RaizRepo 'scripts/e2e/relatorio.mjs'
    if (-not (Test-Path -LiteralPath $scriptRelatorio -PathType Leaf)) {
        throw "gerador do relatório ausente: $scriptRelatorio"
    }
    # O índice HTML/ZIP fica no diretório temporário desta execução, nunca ao
    # lado do destino público: reutilizar -DiretorioEvidencias não encontra
    # HTML/ZIP obsoletos nem precisa apagar irmãos alheios na pasta pai.
    $destinoRelatorio = Join-Path $DirOrigem 'relatorio'
    $zipRelatorio = Join-Path $DirOrigem 'relatorio.zip'
    $logRelatorio = Join-Path $DirOrigem 'gerar-relatorio.log'
    Remove-Item -LiteralPath $logRelatorio -Force -ErrorAction SilentlyContinue
    $preferenciaAnterior = $ErrorActionPreference
    $codigoRelatorio = $null
    try {
        $ErrorActionPreference = 'Continue'
        & node $scriptRelatorio --execucao $Pacote --saida $destinoRelatorio --zip $zipRelatorio --raiz $RaizRepo *> $logRelatorio
        $codigoRelatorio = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $preferenciaAnterior
    }
    if (Test-Path -LiteralPath $logRelatorio -PathType Leaf) { Mostrar-Log $logRelatorio }
    if ($null -eq $codigoRelatorio -or $codigoRelatorio -ne 0) {
        throw "geração do relatório HTML/ZIP falhou (código nativo $codigoRelatorio; log: $logRelatorio)"
    }
    if (-not (Test-Path -LiteralPath $destinoRelatorio -PathType Container)) {
        throw "pasta do relatório não foi criada: $destinoRelatorio"
    }
    if (-not (Test-Path -LiteralPath $zipRelatorio -PathType Leaf)) {
        throw "ZIP do relatório não foi criado: $zipRelatorio"
    }
    return [ordered]@{ pacote = $destinoRelatorio; zip = $zipRelatorio; log = $logRelatorio }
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
    'SIENA_E2E_S3_ACCESS_KEY', 'SIENA_E2E_S3_SECRET_KEY', 'SIENA_E2E_REPORT_FILE',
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
$falhaEvidencias = $false
$vagaE2e = $null
$etapaAtual = 'inicio'
$preparacaoOk = $false
$mensagemFalha = ''
$segredosExecucao = @()
$resumoEvidencias = $null
$resumoRelatorioEvidencias = $null
$diagnosticoEvidenciasE2e = $null
$evidenciasTentadas = $false
$revisaoExecucao = 'desconhecida'
try {
    $saidaGit = & git -C $raiz rev-parse HEAD 2>$null
    if ($LASTEXITCODE -eq 0 -and $saidaGit) {
        $revisaoExecucao = ([string]($saidaGit | Select-Object -First 1)).Trim()
    }
} catch { }
if (($revisaoExecucao -eq 'desconhecida') -and $env:GITHUB_SHA) { $revisaoExecucao = $env:GITHUB_SHA }
$partesSelecao = @()
if ($SemPix) { $partesSelecao += '-SemPix' }
if ($RelogioControlado) { $partesSelecao += '-RelogioControlado' }
if ($ProvedorPushLocal) { $partesSelecao += '-ProvedorPushLocal' }
if ($ProvedorOAuthLocal) { $partesSelecao += '-ProvedorOAuthLocal' }
if ($OrdemInvertida) { $partesSelecao += '-OrdemInvertida' }
if ($SimularFalhaDePreparacao) { $partesSelecao += '-SimularFalhaDePreparacao' }
if ($SimularFalhaEvidencias) { $partesSelecao += '-SimularFalhaEvidencias' }
if ($ArgumentosRestantes) { $partesSelecao += @($ArgumentosRestantes) }
$ignorarVisuais = $env:SIENA_E2E_IGNORAR_VISUAIS -eq '1'
$sufixoVisuais = if ($ignorarVisuais) { '(sem specs visuais: SIENA_E2E_IGNORAR_VISUAIS=1)' } else { '' }
if ($partesSelecao.Count -gt 0) {
    $selecaoTexto = $partesSelecao -join ' '
    if ($ignorarVisuais) { $selecaoTexto = "$selecaoTexto $sufixoVisuais" }
} elseif ($ignorarVisuais) {
    $selecaoTexto = "suíte funcional, responsiva e PWA $sufixoVisuais"
} else {
    $selecaoTexto = 'suíte completa (sem filtro)'
}

try {
    # Nunca deixa um pacote anterior no destino público: mesmo se a execução
    # falhar antes de gerar as novas evidências, o caminho de publicação fica
    # ausente (e o upload do CI não encontra resíduo para publicar).
    if ($diretorioEvidenciasResolvido) {
        $null = Limpar-PacoteEvidenciasE2e -Destino $diretorioEvidenciasResolvido -RaizRepo $raiz
    }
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
        'SIENA_E2E_OAUTH_CLIENT_ID', 'SIENA_E2E_OAUTH_CLIENT_SECRET',
        'SIENA_E2E_REPORT_FILE'
    )) {
    # SIENA_E2E_CONTRATO_OAUTH herdada NÃO é removida de propósito: sem
    # -ProvedorOAuthLocal ela registra os casos congelados, que falham
    # na pré-condição de provedor ausente (prova negativa da 3.2). Com a
    # flag, a seção da suíte a fixa em 1 para esta execução.
        Remove-Item "Env:$nome" -ErrorAction SilentlyContinue
    }
    $env:NEXT_TELEMETRY_DISABLED = '1'

    # Identidade da execução: diretório temporário próprio (logs e saída do
    # Playwright), projeto Compose único e portas de loopback livres. O
    # diretório nasce antes da pré-checagem para que até uma ferramenta
    # ausente produza relatório de falha da preparação.
    $sufixo = [Guid]::NewGuid().ToString('N').Substring(0, 8)
    $projetoCompose = "siena-e2e-$PID-$sufixo"
    $dirExecucao = Join-Path ([System.IO.Path]::GetTempPath()) "siena-e2e-$(Get-Date -Format 'yyyyMMdd-HHmmss')-$PID-$sufixo"
    New-Item -ItemType Directory -Path $dirExecucao -Force | Out-Null
    $etapaAtual = 'preparacao'

    # Pré-checagem: ferramenta ausente vira diagnóstico claro, sem stack pela metade.
    foreach ($ferramenta in @('docker', 'go', 'node', 'npm')) {
        if ($null -eq (Get-Command $ferramenta -ErrorAction SilentlyContinue)) {
            throw "ferramenta obrigatória não encontrada no PATH: $ferramenta"
        }
    }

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
    $segredosExecucao = @($segredoPostgres, $segredoS3, $senhaAdmin)
    if ($ProvedorOAuthLocal -and $clienteOAuthSegredo) { $segredosExecucao += $clienteOAuthSegredo }
    if ($ProvedorPushLocal -and $parVapid -and $parVapid.privateKey) { $segredosExecucao += [string]$parVapid.privateKey }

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
    $nomeExeApi = if ($env:OS -eq 'Windows_NT') { 'siena-api-e2e.exe' } else { 'siena-api-e2e' }
    $exeApi = Join-Path $dirExecucao $nomeExeApi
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
    $fixturesDir = Join-Path $raiz 'web/e2e/fixtures'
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
        $arqProvedorOAuth = Join-Path $raiz 'scripts/e2e/provedor-oauth.mjs'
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
            $paramsProvedor = @{
                FilePath = $nodeExeProvedor
                WorkingDirectory = $raiz
                PassThru = $true
                ArgumentList = "`"$arqProvedorOAuth`""
                RedirectStandardOutput = (Join-Path $dirExecucao 'provedor-saida.log')
                RedirectStandardError = (Join-Path $dirExecucao 'provedor-erro.log')
            }
            if ($env:OS -eq 'Windows_NT') { $paramsProvedor.WindowStyle = 'Hidden' }
            $procProvedor = Start-Process @paramsProvedor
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
    $paramsApi = @{
        FilePath = $exeApi
        WorkingDirectory = $apiDir
        PassThru = $true
        RedirectStandardOutput = (Join-Path $dirExecucao 'api-saida.log')
        RedirectStandardError = (Join-Path $dirExecucao 'api-erro.log')
    }
    if ($env:OS -eq 'Windows_NT') { $paramsApi.NoNewWindow = $true }
    $procApi = Start-Process @paramsApi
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
    $playwrightBin = if ($env:OS -eq 'Windows_NT') { Join-Path $webDir 'node_modules/.bin/playwright.cmd' } else { Join-Path $webDir 'node_modules/.bin/playwright' }
    $cliPlaywright = Join-Path $webDir 'node_modules/playwright/cli.js'
    if (-not (Test-Path -PathType Leaf -Path $cliPlaywright) -and -not (Test-Path -PathType Leaf -Path $playwrightBin)) {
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
    $comandoPlaywright = $playwrightBin
    $argumentosBasePlaywright = @()
    if (Test-Path -PathType Leaf -Path $cliPlaywright) {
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

    $binNext = Join-Path $webDir 'node_modules/next/dist/bin/next'
    $nodeExe = (Get-Command node).Source
    Escrever-Passo 'subindo o web em produção (next start) em segundo plano'
    $paramsWeb = @{
        FilePath = $nodeExe
        WorkingDirectory = $webDir
        PassThru = $true
        ArgumentList = "`"$binNext`" start -p $portaWeb -H 127.0.0.1"
        RedirectStandardOutput = (Join-Path $dirExecucao 'web-saida.log')
        RedirectStandardError = (Join-Path $dirExecucao 'web-erro.log')
    }
    if ($env:OS -eq 'Windows_NT') { $paramsWeb.NoNewWindow = $true }
    $procWeb = Start-Process @paramsWeb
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
    $arqRelatorioPlaywright = Join-Path $dirExecucao 'playwright-resultados.json'
    Remove-Item -Path $arqRelatorioPlaywright -Force -ErrorAction SilentlyContinue
    $env:SIENA_E2E_REPORT_FILE = $arqRelatorioPlaywright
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
    $comandoExecucaoPlaywright = $playwrightBin
    $argumentosExecucaoPlaywright = @()
    if (Test-Path -PathType Leaf -Path $cliPlaywright) {
        $comandoExecucaoPlaywright = (Get-Command node).Source
        $argumentosExecucaoPlaywright = @($cliPlaywright)
    }
    $argumentosExecucaoPlaywright += $todosArgumentos
    $etapaAtual = 'playwright'
    $preparacaoOk = $true
    Invoke-PassoE2e "executando o Playwright$rotuloOrdem" $webDir (Join-Path $dirExecucao 'playwright.log') { & $comandoExecucaoPlaywright @argumentosExecucaoPlaywright }
    $casosExecutados = Obter-CasosPlaywrightDoArquivo $arqRelatorioPlaywright
    if ($null -eq $casosExecutados) {
        if ($script:diagnosticoRelatorioPlaywrightE2e) {
            throw "relatório do Playwright inválido (JSON inválido) em $arqRelatorioPlaywright; conteúdo omitido"
        }
        throw "relatório do Playwright não foi gerado em $arqRelatorioPlaywright"
    }
    $pulados = @($casosExecutados | Where-Object { [string]$_.resultado -eq 'skipped' }).Count
    if ($pulados -gt 0) {
        throw "a execução teve $pulados caso(s) pulado(s) (skipped); o gate não aceita skip"
    }
    $instaveis = @($casosExecutados | Where-Object { [bool]$_.instavel }).Count
    if ($instaveis -gt 0) {
        throw "a execução teve $instaveis caso(s) instável(is) (flaky); o gate não aceita instabilidade"
    }
    $etapaAtual = 'concluida'
    $destinoEvidencias = if ($diretorioEvidenciasResolvido) { $diretorioEvidenciasResolvido } else { Join-Path $dirExecucao 'evidencias' }
    $evidenciasTentadas = $true
    $resumoEvidencias = Gerar-EvidenciasE2e -DirOrigem $dirExecucao -Destino $destinoEvidencias -RaizRepo $raiz -Revisao $revisaoExecucao -Segredos $segredosExecucao -Etapa $etapaAtual -PreparacaoOk $true -Selecao $selecaoTexto -RelatorioMatriz $RelatorioMatriz -SimularFalha $SimularFalhaEvidencias
    Write-Host "==> [e2e] evidências sanitizadas: $destinoEvidencias (casos=$($resumoEvidencias.totais.casos), aprovados=$($resumoEvidencias.totais.aprovados), falhas=$($resumoEvidencias.totais.falhas), pulados=$($resumoEvidencias.totais.pulados), logs=$($resumoEvidencias.logs))" -ForegroundColor Green
    $resumoRelatorioEvidencias = Gerar-RelatorioEvidenciasE2e -Pacote $destinoEvidencias -RaizRepo $raiz -DirOrigem $dirExecucao
    if ($resumoRelatorioEvidencias) {
        Write-Host "==> [e2e] relatório navegável: $($resumoRelatorioEvidencias.pacote) (ZIP: $($resumoRelatorioEvidencias.zip))" -ForegroundColor Green
    }
} catch {
    $mensagemFalha = $_.Exception.Message
    $codigoSaida = 1
    Write-Host "ERRO: [e2e] $mensagemFalha" -ForegroundColor Red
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
        if (-not $evidenciasTentadas) {
            $evidenciasTentadas = $true
            try {
                $destinoEvidenciasFalha = if ($diretorioEvidenciasResolvido) { $diretorioEvidenciasResolvido } else { Join-Path $dirExecucao 'evidencias' }
                $resumoEvidencias = Gerar-EvidenciasE2e -DirOrigem $dirExecucao -Destino $destinoEvidenciasFalha -RaizRepo $raiz -Revisao $revisaoExecucao -Segredos $segredosExecucao -Etapa $etapaAtual -MensagemFalha $mensagemFalha -PreparacaoOk $preparacaoOk -Selecao $selecaoTexto -RelatorioMatriz $RelatorioMatriz -SimularFalha $SimularFalhaEvidencias
                Write-Host "==> [e2e] evidências sanitizadas: $destinoEvidenciasFalha (casos=$($resumoEvidencias.totais.casos), aprovados=$($resumoEvidencias.totais.aprovados), falhas=$($resumoEvidencias.totais.falhas), pulados=$($resumoEvidencias.totais.pulados), logs=$($resumoEvidencias.logs), falhasExportadas=$($resumoEvidencias.falhas))" -ForegroundColor Yellow
                $resumoRelatorioEvidencias = Gerar-RelatorioEvidenciasE2e -Pacote $destinoEvidenciasFalha -RaizRepo $raiz -DirOrigem $dirExecucao
                if ($resumoRelatorioEvidencias) {
                    Write-Host "==> [e2e] relatório navegável: $($resumoRelatorioEvidencias.pacote) (ZIP: $($resumoRelatorioEvidencias.zip))" -ForegroundColor Yellow
                }
            } catch {
                $falhaEvidencias = $true
                Write-Host "ERRO: [e2e] falha ao gerar evidências sanitizadas: $($_.Exception.Message)" -ForegroundColor Red
            }
        }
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
        Remove-Item (Join-Path $dirExecucao 'siena-api-e2e') -ErrorAction SilentlyContinue
        Remove-Item (Join-Path $dirExecucao 'hashes-semente.json') -ErrorAction SilentlyContinue
        Remove-Item (Join-Path $dirExecucao 'seed-resolvido.sql') -ErrorAction SilentlyContinue
        Remove-Item (Join-Path $dirExecucao 'playwright-resultados.json') -ErrorAction SilentlyContinue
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

if (($falhaLimpeza -or $falhaEvidencias) -and $codigoSaida -eq 0) {
    $codigoSaida = 1
}
if ($codigoSaida -eq 0) {
    $destinoFinal = if ($resumoEvidencias) { $resumoEvidencias.destino } else { '(não geradas)' }
    Write-Host "OK: [e2e] stack descartável validada e removida. Evidências sanitizadas em $destinoFinal; logs em $dirExecucao" -ForegroundColor Green
} else {
    if ($resumoEvidencias) {
        Write-Host "FALHOU: [e2e] a execução terminou com erro (código $codigoSaida). Evidências sanitizadas em $($resumoEvidencias.destino); logs em $dirExecucao" -ForegroundColor Red
    } elseif ($diagnosticoEvidenciasE2e) {
        Write-Host "FALHOU: [e2e] a execução terminou com erro (código $codigoSaida). Pacote de evidências não publicado; diagnóstico seguro em $diagnosticoEvidenciasE2e; logs em $dirExecucao" -ForegroundColor Red
    } else {
        Write-Host "FALHOU: [e2e] a execução terminou com erro (código $codigoSaida). Evidências não publicadas; logs em $dirExecucao" -ForegroundColor Red
    }
}
exit $codigoSaida

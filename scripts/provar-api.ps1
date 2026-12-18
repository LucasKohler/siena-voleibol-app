# Roda os testes de banco da api/ para a prova de falha do eng-fluxo (.agents/fabrica.yaml).
# Sobe um PostgreSQL descartável só para isso, na porta 55432 e sem volume: não usa o banco de desenvolvimento.
# Sem banco os testes são pulados, e teste pulado passa com ou sem o código novo.
param(
    [Parameter(Mandatory = $true)][string]$Testes,
    [Parameter(ValueFromRemainingArguments = $true)][string[]]$Pacotes
)

$nome = 'siena-prova-db'
if (-not (docker ps --quiet --filter "name=^$nome$")) {
    docker start $nome 2>$null | Out-Null
    if ($LASTEXITCODE -ne 0) {
        docker run --detach --name $nome --publish 127.0.0.1:55432:5432 --tmpfs /var/lib/postgresql/data `
            --env POSTGRES_USER=siena --env POSTGRES_PASSWORD=siena postgres:17-alpine | Out-Null
        if ($LASTEXITCODE -ne 0) { Write-Output 'O banco da prova não subiu. O Docker está ligado?'; exit 1 }
    }
}
foreach ($tentativa in 1..30) {
    docker exec $nome pg_isready --host 127.0.0.1 --username siena 2>$null | Out-Null
    if ($LASTEXITCODE -eq 0) { break }
    Start-Sleep -Seconds 1
}
if ($LASTEXITCODE -ne 0) { Write-Output 'O banco da prova não respondeu em 30 s.'; exit 1 }

$env:SIENA_TEST_DATABASE_URL = 'postgres://siena:siena@localhost:55432/postgres?sslmode=disable'
$env:SIENA_EXIGIR_BANCO_TESTE = '1'
go test -v -count=1 -run $Testes @Pacotes
exit $LASTEXITCODE

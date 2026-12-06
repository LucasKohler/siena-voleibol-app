# Notas de orquestração: fundacao
Sessão 1 | Claude (Opus 5.5) | 2026-12-06 | ADE: Orca run_ebd3769effaa | branch: LucasKohler/feat/foundation
Próxima tarefa: conferir 1.2, 2.1, 2.2, 3.1 (workers abaixo); depois 2.3 e 4.1

## Decisões (com o porquê)
- 1.1 feita pelo orquestrador (sem acesso). Versões: Go 1.26, next 16.5, react 19.3, tailwind 4.3, vitest 5.1, eslint 9.39, typescript 6.0.
- 1.1 fica PENDENTE no log: o validador falha em `go vet` ("matched no packages") até existir um pacote Go. Aceitar junto com a 2.1.
- Todas as tarefas delegáveis estão no Run, com deps. O worktree do worker nasce da branch na hora do worker-start: só iniciar a dependente depois de trazer a dependência para a branch.
- layout.tsx é editado em série (4.2 → 5.5 → 6.2 → 6.4), por isso a cadeia de deps.
- Os workers não podem commitar (shell restrito): o orquestrador traz o diff do worktree e commita.
- Briefings (um por tarefa) gerados a partir do tasks.md; mapa tarefa→task_id: 1.2 874d2e9af132, 2.1 4e437287540c, 2.2 fae63845eb03, 2.3 10d8a2a4354a, 3.1 707b69449811, 3.2 21b09b0c14ec, 4.1 371840e75416, 4.2 b12e48ad7eec, 4.3 1869282943e9, 5.1 169005bbcf60, 5.2 fc01df4a234a, 5.3 96865151109d, 5.4 87908d8363ea, 5.5 9073140e0de6, 6.1 1189a378454a, 6.2 d5fd1959dc1d, 6.3 07855e5ffec3, 6.4 4e0d03862bbf, 7.1 99e413ba928b (prefixo task_).

- httpapi: comErrosJSON só reescreve 404/405 que não sejam JSON (handlers de domínio podem devolver 404 próprio).

## Preferências e correções do Lucas
- 2026-12-06: S3 local = SeaweedFS (chrislusf/seaweedfs, porta 8333) + job amazon/aws-cli que cria `comprovantes` com head-bucket||mb. MinIO não baixa mais (Docker Hub e quay). Variáveis S3_* no lugar de MINIO_*. Atualizar o design D10 e o tasks 1.2 antes de arquivar (ou no fechamento).
- Esta máquina tem um PostgreSQL nativo na 5432: verificar o compose com POSTGRES_PORT=5433. No Git Bash, usar MSYS_NO_PATHCONV=1 em docker run com caminhos.
- go.mod já tem pgx/v5/pgxpool e pgx/v5/stdlib (pedido do worker 3.1). Não rodar go mod tidy antes da 3.2 importar goose.
- 3.2: db_test.go e dbtest.go são intocáveis (área sensível). Gate 3 lê o diff inteiro.

## Tentativas rejeitadas (tarefa: motivo)
- 1.2 t1 (ctx_a45d33463d52): imagens MinIO indisponíveis. Postgres do compose ok (healthy na 5433) e .gitignore ok. t2 no mesmo worktree w12-compose: ctx_3b8f03faa445 (task_9ad6b7bc9593).
## Pendências e dúvidas abertas
- 7.1 (dev.ps1): subir com `docker compose up -d --wait postgres s3` + `docker compose run --rm s3-init`; `up --wait` geral falha às vezes com o job já encerrado (exited 0).
- Atualizar design D10 e tasks 1.2/7.1 (MinIO → SeaweedFS) antes de arquivar.

## Workers em andamento (dispatch: tarefa)

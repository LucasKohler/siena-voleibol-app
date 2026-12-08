# Orquestração de treinos e presença

Sessão 1 | Codex | 2026-12-08 | Orca `run_eedc9634783a` | `LucasKohler/Change-4`

- Proposta aprovada. As 21 tarefas seguem nesta sessão, com testes e implementação sensível em workers distintos. Revisão cruzada em diff local pelo Gemini.
- Base da proposta `6475c67`, com Change 3 arquivada. Início da aplicação em `3fdeaf2`, sem alterações no checkout. `openspec instructions apply` em `ready`, 0/21, sem ações de lifecycle.
- Go 1.26.3 e Node 26.13.0. `npm ci` instalou 438 pacotes. PostgreSQL 17 descartável `siena-change4-pg`, publicado em loopback na porta 64776, sem dados externos.
- Baseline `scripts/validar.ps1` com `SIENA_EXIGIR_BANCO_TESTE=1` e `GOFLAGS=-count=1`: passaram `go vet`, Go com PostgreSQL, lint, tipos e 351 testes web. OpenSpec estrito passou 13/13.
- Aceita 4.3 (`ctx_a17bac7ca6df`): diff restrito a handlers Web Push e testes. Gate no worktree principal passou com PostgreSQL obrigatório, cinco checagens e 359 testes web. Recepção e clique ainda serão percorridos no build integrado.
- Aceita 3.2 (`ctx_00ad0958d928`): Home consulta o próximo treino, linka o ID exibido e revalida a resposta ao voltar. Gate no worktree principal passou com PostgreSQL obrigatório, cinco checagens e 363 testes web. A jornada integrada depende da rota Go de 2.2.
- Ambiente visual: Chromium 159.0.8154.6 via Playwright abre viewport 390 × 844. O worktree não tem dispositivo ou emulador iOS exposto pelo Orca. Entrega e clique no iOS real seguem pendentes.
- Em execução no Orca: 1.2 migrações (`ctx_8b7e1cdca839`), 3.1 A13/A14 (`ctx_61f7113e323c`) e 3.3 B03 (`ctx_d8f1cdc653de`). As 18 delegações estão registradas no Run.
- Checkpoint 1.1: o sandbox do worker bloqueou o shell. O coordenador executou `go vet`, formatou somente os dois arquivos novos a pedido do worker e confirmou as duas falhas esperadas no PostgreSQL obrigatório. O teste da Change 7 executou o subprocesso do overlay. Diff de teste congelado em `%TEMP%/siena-change4-1.1.patch`, SHA-256 `278AF9199CF9C2C3FEF749022F629C561FFE05EA5D82C75B971796A668C6D77B`. O checkbox aguarda o verde da 1.2.
- Contrato para 1.2, 4.2 e 5.2: guardar o vínculo derivado da sessão em `push_subscriptions.session_binding` e capturar `push_subscriptions.revision` em `push_deliveries.subscription_revision`. O logout usa o vínculo da sessão. O executor compara a geração para descartar envios preparados antes da troca de titular ou da reinscrição.
- Próximo checkpoint: conferir os primeiros diffs e executar os gates no worktree principal. Nos pares teste e implementação, confirmar o vermelho previsto, congelar o diff de teste e aceitar o par após o verde com PostgreSQL obrigatório.
- Referências visuais renderizadas em Chromium em `%TEMP%/siena-change4-references`: A13, A14 e B03 a 390 × 844, mais B03 a 1440 × 1000. Os assets dos protótipos carregaram sem falhas. A comparação com a aplicação aguarda o build integrado.
- Aceita 3.3 (ctx_d8f1cdc653de): B03 usa a categoria compartilhada, cria a série semanal, edita por revisão e revalida as listas e justificativas do treino. Instalação de 438 dependências no filho recuperou o validador do worker. No checkout principal, as cinco checagens e 383 testes web passaram com PostgreSQL obrigatório. A jornada com a API aguarda 2.2 e o lembrete fica em 5.5.

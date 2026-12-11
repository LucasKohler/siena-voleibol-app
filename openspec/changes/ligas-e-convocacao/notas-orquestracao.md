# Notas de orquestração

- Change `ligas-e-convocacao`, preparação em 2026-12-11, Codex.
- Sessão 1 de aplicação, Codex, 2026-12-11. Proposta validada com `openspec validate ligas-e-convocacao --strict` na base `2847520`.
- Integração `LucasKohler/change-5`; a base inclui `origin/main` em `fe149dc` pelo merge `3cc81de`.
- Run Orca `run_dfc53d7bdec4`. Levantamento somente leitura concluído pelo Pi (`task_245acfd5d809`, `ctx_ad8e27d1ec70`).
- Lucas aprovou as sete decisões de produto registradas no design e autorizou iniciar a implementação após preparar a proposta.
- Tarefa 1.1, primeira entrega do Pi (`task_4d8ffe87d02d`, `ctx_5ca2b030edfa`, worktree `c5-migracao-testes`): 8 cenários falharam pela ausência da migração, sem skips, no PostgreSQL 17 descartável `siena-change5-gate-pg`, porta local 58065, com banco obrigatório. Os dois arquivos da primeira entrega foram copiados para integração para esse teste.
- Ajuste concluído (`task_43784c49ac5e`, `ctx_ebe2d8af77c0`, mesma worktree): identidade `20261211220000_ligas_e_convocacao.sql` fixada e teste fora de ordem preserva os registros Goose alheios. Vermelho repetido com PostgreSQL obrigatório, 8 falhas esperadas, zero skips, incluindo ausência das quatro tabelas após o Up em banco vazio. Testes congelados para a 1.2. A suíte verde com banco é o gate do par.
- Gate vermelho encerrado e testes no commit `c96aa3e`. Tarefa 1.2 entregue por outra sessão Pi (`task_7b7ead2227e5`, `ctx_3c67160aeaa8`, worktree `c5-migracao-schema`), SQL copiado para integração e revisado quanto ao contrato. Todos os cenários de ligas passaram, sem skips, com PostgreSQL obrigatório.
- `TestMigracoesTreinosForaDeOrdem` removia o registro Goose da migração de ligas sem remover seu esquema, causando `42P07`. Lucas autorizou a tarefa separada de compatibilidade; o Pi (`task_2c222f29a0a6`, `ctx_c2eb6e01492a`) limitou o cenário às três versões de treinos, preservando as asserções.
- 1.1 e 1.2 aceitas: testes focados de ligas e ordem independente de treinos verdes sem skips. `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL obrigatório passou as cinco checagens, incluindo 465 testes web. Próxima: 2.1, testes de etapas e disponibilidade antes da implementação.
- 2.1 em execução no Pi (`task_1d28f66fdae8`, `ctx_36a4699c71b0`, worktree `c5-etapas-testes`, base `9546091`). Próximo gate: revisar cobertura e confirmar o vermelho antes da 2.2 em outra sessão.
- 2.1 entregue pelo Pi e revisada: 9 cenários HTTP falharam por rotas ausentes (404), sem skips e com PostgreSQL obrigatório. O teste focado do serviço falhou na compilação porque o pacote ainda contém apenas testes. Testes congelados para a 2.2. A aceitação do par depende do validador verde com banco.

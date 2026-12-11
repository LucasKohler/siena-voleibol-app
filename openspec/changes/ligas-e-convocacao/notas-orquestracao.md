# Notas de orquestração

- Change `ligas-e-convocacao`, preparação em 2026-12-11, Codex.
- Sessão 1 de aplicação, Codex, 2026-12-11. Proposta validada com `openspec validate ligas-e-convocacao --strict` na base `2847520`.
- Integração `LucasKohler/change-5`; a base inclui `origin/main` em `fe149dc` pelo merge `3cc81de`.
- Run Orca `run_dfc53d7bdec4`. Levantamento somente leitura concluído pelo Pi (`task_245acfd5d809`, `ctx_ad8e27d1ec70`).
- Lucas aprovou as sete decisões de produto registradas no design e autorizou iniciar a implementação após preparar a proposta.
- Tarefa 1.1, primeira entrega do Pi (`task_4d8ffe87d02d`, `ctx_5ca2b030edfa`, worktree `c5-migracao-testes`): 8 cenários falharam pela ausência da migração, sem skips, no PostgreSQL 17 descartável `siena-change5-gate-pg`, porta local 58065, com banco obrigatório. Os dois arquivos da primeira entrega foram copiados para integração para esse teste.
- Ajuste concluído (`task_43784c49ac5e`, `ctx_ebe2d8af77c0`, mesma worktree): identidade `20261211220000_ligas_e_convocacao.sql` fixada e teste fora de ordem preserva os registros Goose alheios. Vermelho repetido com PostgreSQL obrigatório, 8 falhas esperadas, zero skips, incluindo ausência das quatro tabelas após o Up em banco vazio. Testes congelados para a 1.2. A suíte verde com banco é o gate do par.
- Verificar no gate verde o teste legado `TestMigracoesTreinosForaDeOrdem`: ele também seleciona migrações por limite inferior e pode tentar reaplicar a nova migração sobre tabelas que a fixture não remove.
- Para o trabalho que depende de 1.1, aguardar o gate do coordenador antes de iniciar 1.2. As demais etapas dependem da base e dos fluxos descritos em tasks.md.

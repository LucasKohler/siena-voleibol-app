# Notas de orquestração de autenticacao-e-onboarding

Sessão 1 | Codex | 2026-12-07 | Orca `run_2299950635a5` | branch `LucasKohler/autenticacao-e-onboarding`

Próxima tarefa: 1.2, implementação do readiness e do esquema inicial.

## Decisões

- Proposta validada com `openspec validate autenticacao-e-onboarding --strict` e registrada em `ed902fb` para que as worktrees filhas tenham os artefatos.
- As 30 tarefas delegáveis estão cadastradas no Run em ordem de dependência. Cada implementação deve receber o commit dos testes aceitos do par.
- PostgreSQL 17 descartável `siena-lumpfish-auth-pg`, publicado apenas em `127.0.0.1:50298`. O orquestrador executa as verificações com `SIENA_EXIGIR_BANCO_TESTE=1`. O harness cria e remove um banco por teste.
- O validador da base passou nas cinco checagens, com PostgreSQL obrigatório e 53 testes no web.
- Na fase de testes, o gate confirma compilação e falha no comportamento esperado. Na fase de implementação, exige a suíte verde e os testes do par preservados.
- 1.1 aceito com PostgreSQL 17. Banco vazio, upgrade, repetição e reversão passaram. A lacuna falhou em `db.Pronto`, que aceitou a base com uma versão anterior pendente, como previsto antes da implementação.

## Pendências

- Despachar 1.2 a partir da branch com os testes de 1.1 e confirmar que a suíte completa fica verde.
- Verificação integrada 16.1 e revisão Gemini após a implementação.

## Workers em andamento

- 1.2 aguarda despacho na tarefa `task_88896cee49a3`.

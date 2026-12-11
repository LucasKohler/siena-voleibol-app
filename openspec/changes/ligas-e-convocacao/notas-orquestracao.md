# Notas de orquestração

- Change `ligas-e-convocacao`, preparação em 2026-12-11, Codex.
- Integração `LucasKohler/change-5`; a base inclui `origin/main` em `fe149dc` pelo merge `3cc81de`.
- Run Orca `run_dfc53d7bdec4`. Levantamento somente leitura concluído pelo Pi (`task_245acfd5d809`, `ctx_ad8e27d1ec70`).
- Lucas aprovou as sete decisões de produto registradas no design e autorizou iniciar a implementação após preparar a proposta.
- Próxima sessão: aplicar o change. Primeira tarefa 1.1, testes de migração, e depois 1.2 com outra sessão de worker. Validar o teste vermelho pela falta da migração antes da implementação e conferir a suíte verde com banco após 1.2. Não marcar o par completo com testes ignorados.
- Para o trabalho que depende de 1.1, aguardar o gate do coordenador antes de iniciar 1.2. As demais etapas dependem da base e dos fluxos descritos em tasks.md.

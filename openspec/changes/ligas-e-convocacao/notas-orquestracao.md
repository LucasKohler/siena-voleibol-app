# Notas de orquestração de ligas-e-convocacao

Sessão 1 de aplicação encerrada em 2026-12-11. Orquestrador Codex. Run Orca local `run_dfc53d7bdec4`. Branch de integração `LucasKohler/change-5`.

Próxima tarefa: 3.1, testes de candidatos por grupo, publicação e projeção da lista antes da implementação da 3.2. Registre no mesmo Run, use Pi em um novo filho da branch de integração, revise os testes e confirme o vermelho antes de despachar produção em outra sessão.

## Base e decisões

- Proposta validada em `2847520`. A base inclui `origin/main` em `fe149dc` pelo merge `3cc81de`. Lucas aprovou as sete decisões do design e autorizou iniciar em sessão separada. O primeiro dispatch somente leitura (`task_245acfd5d809` / `ctx_ad8e27d1ec70`) foi planejamento.
- Lucas autorizou separadamente corrigir a seleção das versões no teste legado de treinos. O Pi preservou as asserções e limitou o cenário às três versões da Change 4. Commit `9546091` após passar o validador.
- PostgreSQL 17 descartável `siena-change5-gate-pg` está ativo na porta local 58065. Configure `SIENA_EXIGIR_BANCO_TESTE=1` e `SIENA_TEST_DATABASE_URL` com usuário e senha de exemplo do AGENTS.md, banco postgres e sslmode=disable, sem ler .env. A integração tem dependências web instaladas. Rode `powershell -NoProfile -File scripts/validar.ps1` nela.

## Entregas aceitas

- 1.1 e 1.2: oito cenários de migração deram vermelho sem skips antes da implementação e passaram depois. Testes em `c96aa3e`, SQL em `6b2db03`, aceite e compatibilidade em `9546091`. A primeira versão dos testes foi devolvida porque atribuía migrações posteriores à 1.2. O ajuste fixou a identidade em `20261211220000_ligas_e_convocacao.sql`.
- 2.1: nove testes HTTP deram vermelho por rotas ausentes com banco obrigatório, sem skips. O teste de serviço ainda não compilava sem código de produção. Testes congelados em `bf83d27`. Na 2.2, foi autorizada uma correção mecânica para passar a função a `erroDe`, preservando a asserção de `ErrNaoEncontrado`.
- 2.2: primeira entrega (`task_bd14089d9066` / `ctx_97287c96aea2`) devolvida para validar o limite das vagas, normalizar a precisão dos instantes e reler o relógio após carregar as vagas. Ajustes entregues (`task_5b14616f8ba0` / `ctx_b570f4a1b06c`). Integração conferida com 12 testes focados verdes sem skips e as cinco checagens do validador completo, incluindo 465 testes web.
- 4 de 15 tarefas OpenSpec aceitas. Nenhum worker ativo neste lote. Aceites e devoluções detalhados em `.agents/orquestracao.log`.

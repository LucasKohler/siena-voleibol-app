# Notas de orquestração: cobertura-e2e-integral
Sessão 11 | agy | 2026-12-20 | ADE: Orca | branch: LucasKohler/cobertura-e2e-integral
Próxima tarefa: Corrigir os 6 achados da R3.2 (2 workers Pi) e executar a bateria final da 7.5 + HTML/ZIP na Run run_9e004abdc2f8

## Decisões (com o porquê)
- Sessão 11 (agy): 10.6 (709dbb1, 54/54 E2E) e 10.7 (ab59edc, jornada 1/1, matriz 0 erros/0 órfãos, --auto-teste 21/21) aceitas. Fix pg_locks em api/internal/treinos/integridade_test.go (5bf1d19) — validar.ps1 com Postgres+SeaweedFS passou 5/5.
- Revisão Codex R3.1 (ctx_61845a3ba1d2, f978f34..5bf1d19): 7 achados corrigidos por R3-A (ctx_37dd93a42e4b, 86d3d15, 81/81 E2E) e R3-B (ctx_5746c378bbb6, a759533, 3/3 visual-agenda, 893 web), integrados em 77b36cb. Todos os worktrees filhos removidos.
- Revisão Codex R3.2 (ctx_e46ffb49491a, 5bf1d19..77b36cb): 6 achados finais (2 alta, 4 média) a corrigir no início da Sessão 12 antes da bateria final 7.5.

## Preferências e correções do Lucas
- Seguir lotes sem confirmação. Sem push e sem PR sem autorização.
- Entregar ao Lucas, na mensagem final da mesma Run, links diretos para relatório navegável e ZIP de evidências de todos os fluxos.

## Tentativas rejeitadas (tarefa: motivo)
- Nenhuma na sessão 11 (4/4 tarefas Pi aceitas de 1ª; 2 rodadas de revisão Codex R3.1/R3.2).

## Pendências e dúvidas abertas
- Corrigir 6 achados R3.2 em 2 workers Pi paralelos: (A) financeiro.spec.ts:507 (B06 recebido_centavos considerar se now()-12h em São Paulo está no mês atual), :443 (A12 respeitar SIENA_E2E_SEM_PIX=1 para PIX nulo vs exigir PIX fora de -SemPix), :653 (finally de B07 consultar atleta por título se cobrancasCriadas vazio); (B) visual-agenda.spec.ts:320 (A10 isolar qualquer outra conta da massa que colida com hoje/mês atual/seguinte para estrutura estável dia 20 vs 21), manifesto.json/*--revisao.json (preencher revisaoGit com git log -1 --format=%H de cada --app.png), web/test/revisao-visual-r3.test.ts:114 (validar formato SHA e coerência entre revisao.json e manifesto.json sem SHA hardcoded).
- Após R3.2 corrigida e validada, fechar 7.5 na Run run_9e004abdc2f8: rodar validar.ps1 com Postgres+SeaweedFS, todos os perfis E2E (padrao direto/invertido, OAuth com/sem provedor, Push local, -SemPix, relogio-tempo, relogio-integridade, relogio-identidade-treinos) com caminhos curtos em -DiretorioEvidencias, gerar e conferir pacote consolidado HTML navegável + ZIP sanitizado, marcar [x] em 7.5 e entregar links diretos na Run. Exceções aprovadas por Lucas: Google OAuth real e Web Push real.

## Workers em andamento (dispatch: tarefa)

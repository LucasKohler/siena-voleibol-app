# Notas de orquestração: financeiro-pix
Sessão 1 | Codex | 2026-12-12 | ADE: Orca local, Run run_86d0dfbab131 | branch: LucasKohler/change-6
Próxima tarefa: 2.1 — testes da criação atômica de cobranças, aviso em A21 e Web Push (task_73a42137a106).

## Decisões (com o porquê)
- Proposta aprovada, validada estritamente e registrada no commit 18e5637 antes do primeiro lote.
- O gate dos testes dos pares sensíveis exige falha reproduzível pela funcionalidade ausente. Congele em commit só de testes antes de iniciar outro worker para produção. Marque os dois itens e registre aceite somente após o verde do par, com testes sem alterações.
- Preservar acesso global dos admins existentes e prever escopo financeiro explicitamente restrito, validado no servidor. O seletor de categoria B01 é um filtro; coach não recebe acesso financeiro.
- A validação do eng-fluxo passou na linha de base. Nos testes de integração do banco, usar o PostgreSQL deste worktree em 127.0.0.1:55436; 5432 responde com outro PostgreSQL e falha na autenticação. Onde o briefing inicial do Run diz 5432, vale 55436. SeaweedFS local em 8333.

## Preferências e correções do Lucas
- Usar os MCPs eng-fluxo para os gates e Pi por padrão. Dinheiro e comprovantes seguem testes congelados antes de implementação, em sessões distintas.
- Continuar autonomamente, sem merge. O change aprovado é o sexto de sete.

## Tentativas rejeitadas (tarefa: motivo)

## Pendências e dúvidas abertas
- Completar a execução do validador inicial com PostgreSQL após o ajuste de porta.

## Workers em andamento (dispatch: tarefa)

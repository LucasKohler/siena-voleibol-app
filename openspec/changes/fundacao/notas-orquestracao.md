# Notas de orquestração: fundacao
Sessão 2 (implementação concluída) | Claude (Opus 5.5) | 2026-12-06 | ADE: Orca run_ebd3769effaa | branch: LucasKohler/feat/foundation (no origin)
Próxima tarefa: tratar os achados da revisão Gemini (rodada 1); 2ª rodada só dos commits novos; depois arquivar

## Decisões (com o porquê)
- Aceitas no lote 1: 1.1 (assumida, sem acesso), 1.2, 2.1, 2.2, 3.1.
- Aceitas no lote 2: 2.3, 3.2, 4.1, 4.2, 4.3. Correções pequenas minhas: setup-go `cache-dependency-path: api/go.sum`; db_test.go `c.contype::text` (o PG17 recusa `text || "char"`).
- Aceitas no lote 3: 5.1, 5.2, 5.3, 5.4, 6.1. 5.3: a A13 não tem toast com "Alterar" (só o CSS); o worker usou o `#pix-toast` da A12, com a ação em text-on-primary.
- Aceitas no lote 4: 3.3 (eu), 5.5, 6.2, 6.3, 6.4, 7.1 (t2). Correções minhas: 6.2 ícone 512 `any` + `maskable` e sem `metadata.manifest` (o app/manifest.ts já gera o link); 6.3 `globals` em devDependencies (sem acesso); `"type": "commonjs"` removido do web/package.json (o Turbopack dava 500 nas páginas; o validador não pega porque não roda o Next).
- 4.4 feita: `npm run build` ok; branch enviada ao origin; workflow `validar` verde (run 47664839214) com internal/db rodando (EXIGIR=1). Health pela origem conferido no dev (porta 3210, porque a 3000 é do WSL).
- 7.2 feita, exceto a matriz: dev.ps1 (descobre a porta, migra, sobe API e web; todas as rotas 200); produção (`npm start`): /catalogo 404, sw.js com no-cache, SW registrado com escopo / (Playwright) e página offline sem rede. Matriz 59/59: os 2 cenários de fonte que nenhuma tarefa listava ganharam web/test/fontes.test.ts (7.2a, ctx_b9795837a461).
- Resumo das delegações (log): 26 aceitas, 23 delas de worker (88%; 100% das tarefas de código); 12 assumidas (8 correção pequena, 4 sem acesso), 2 rejeitadas (1.2 t1, 7.1 t1), nenhuma pendente sem resolução.
- 4.2: `/// <reference types="next/image-types/global" />` em page.tsx e offline/page.tsx é proposital (no CI o typecheck roda antes do next build gerar o next-env.d.ts).
- web/AGENTS.md é gerado pelo `next dev` (regras do Next para agentes); fica commitado, como o próprio arquivo recomenda.
- worker-start: `--run run_ebd3769effaa --task <id> --agent opencode --worktree new-child --base-branch LucasKohler/feat/foundation --name <n>`. Worktree novo não traz web/node_modules: rodar `npm ci` em <worktree>/web logo depois. Workers não commitam: o orquestrador copia, valida, commita e faz worker-release.
- Retry no mesmo worktree: task-create com --spec-file novo + `--worktree "path:<caminho>"`.

## Preferências e correções do Lucas
- 2026-12-06: seguir lote após lote até o fim do change sem pedir permissão de continuidade; revisão Gemini só no fim do change (não por lote).
- 2026-12-06: S3 local = SeaweedFS (porta 8333) + job amazon/aws-cli que cria `comprovantes`. Variáveis S3_*.

## Ambiente desta máquina
- PostgreSQL nativo na 5432. O WSL (Ubuntu) ocupa 127.0.0.1/::1 nas portas 5433 e 3000 (wslrelay); a 3100 também está ocupada.
- O compose está hoje com POSTGRES_PORT=5434 (recriado pelo teste do dev.ps1). Testes de banco: `postgres://siena:siena@localhost:5434/postgres?sslmode=disable`.
- Git Bash: MSYS_NO_PATHCONV=1 em docker run com caminhos. Hook bloqueia leitura de .env* (inclusive .env.example).

## Tentativas rejeitadas (tarefa: motivo)
- 1.2 t1 (ctx_a45d33463d52): imagens MinIO indisponíveis. t2 aceita.
- 7.1 t1 (ctx_9e19b7709891): porta do DATABASE_URL vinha de $env:POSTGRES_PORT|5432 (o compose lê o .env, o PS não) -> `docker compose port postgres 5432`; Stop-Job não matava o filho do go run -> go build + Start-Process/Stop-Process. t2 aceita.

## Pendências e dúvidas abertas
- Pergunta ao Lucas sem resposta (não bloqueia): porta do Postgres local nesta máquina. (a) fixar POSTGRES_PORT=5434 no .env; ou (b) parar o Postgres do WSL.
- Para a revisão do Gemini (visual): o texto do toast quebra em 2 linhas na pílula ("Presença confirmada" + "Alterar"); a página offline sem rede mostra o corpo do texto na fonte de fallback (a fonte do corpo não fica em cache). Screenshots em C:\Users\lucas\AppData\Local\Temp\claude\6f117091f092f3d6\3ce50b9e-f30f-4c25-800a-741f98486214\scratchpad (catalogo*.png, inicio.png, offline.png).
- O commit e969275 "chore(fundacao): notas da orquestração" saiu sem a linha Co-Authored-By (já está no origin; não reescrever).
- Revisão do lote 1 encerrada (2 rodadas; últimas correções em 5bc69d9).

## Workers em andamento (dispatch: tarefa)
- ctx_4d8d12df5c98: revisão Gemini API rodada 2
- ctx_7637e5c59d9c: revisão Gemini web rodada 2

## Revisão Gemini do change (PR #1 em rascunho)
- Rodada 1: intervalo 2c25689..3a35508 (o lote 1 já tinha 2 rodadas encerradas em 2c25689). Dividida em API+ambiente e web. Briefings em C:\Users\lucas\AppData\Local\Temp\claude\6f117091f092f3d6\3ce50b9e-f30f-4c25-800a-741f98486214\scratchpad\rev-{api,web}.md.
- Rodada 1, API (ctx_3a50dc97edae, 7 achados): todos procedem. 1 alta Abrir vaza senha do ParseConfig; 2 Pronto via goose GetVersions cria goose_db_version (confirmado em provider.go:519, initialize -> ensureVersionTable); 3 Shutdown estourado não cancela requisições e trava pool.Close; 4 main ignora argumentos desconhecidos; 5 dev.ps1 ignora credenciais do .env e não codifica a senha (veio do meu briefing da 7.1); 6 sem ReadHeaderTimeout; 7 exe fixo em %TEMP%.
- Rodada 1, web (ctx_84c7f3873e71, 13 achados): procedem 1-10, 12, 13 (inclui os 2 visuais que eu tinha anotado). Justificado 11 (barras sticky no /catalogo encostando nos rótulos): o catálogo é só de dev e o sticky é o comportamento pedido da BarraInferior.
- Rodada 1 concluída: 19 correções aceitas (7b1bdbb, 8e1b084, 261ac9c, 05daf88, 56ab48e) + 1 correção pequena minha no sw.js (url() do CSS relativa ao próprio CSS). Verificado no navegador.
- Rodada 2 (última): intervalo 3a35508..56ab48e, API e web em paralelo. O que sobrar depois dela vai para o Lucas decidir no PR.

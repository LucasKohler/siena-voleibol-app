# Tasks

Contratos, regras e arquivos disputados: `design.md`. Cada fatia vira um PR para a `dev`. Área de risco tem uma tarefa de testes e outra de implementação, no mesmo PR; quem implementa não altera os testes.

## Onda 0

- [ ] 0.1 [worker] Criar o gancho `useRevalidacao` com testes: agrupa em 1 s os eventos da mesma volta, ignora evento com a página escondida, ciclo periódico só com a tela visível, pausa após 10 min sem interação e retomada imediata na primeira interação, limpeza dos ouvintes ao desmontar. Pronto quando os testes novos passam com relógio simulado.
  - ALVOS: `web/lib/use-revalidacao.ts`, `web/test/use-revalidacao.test.tsx`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`
  - REF: `design.md` D7; `specs/app-shell-pwa/spec.md` (os 4 cenários); ouvintes atuais em `web/components/inicio/use-proximo-treino.ts`
  - DEPENDE DE: nada
- [ ] 0.2 [worker] Criar `treinos.ProximoInstante` e `ligas.ProximoPrazo` com testes de banco. Treinos: fase de 24h ou 5h futura; fase devida e ainda não registrada devolve agora; item `pending` na fila devolve agora; item `sending` devolve a última tentativa + 5 min; nada a fazer devolve `false`. Ligas: menor prazo de etapa `open_availability`; prazo vencido devolve agora; publicada, cancelada e encerrada não contam. Pronto quando os testes cobrem cada caso e a janela sem lembrete após início−3h.
  - ALVOS: `api/internal/treinos/proximo.go`, `api/internal/treinos/proximo_test.go`, `api/internal/ligas/proximo.go`, `api/internal/ligas/proximo_test.go`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte api`
  - REF: `design.md` D1 e Contratos; `faseAutomaticaDevida`, `processarFases` e `recuperarReservasPerdidas` em `api/internal/treinos/lembretes.go`; `EncerrarVencidas` em `api/internal/ligas/disponibilidade.go`
  - DEPENDE DE: nada
- [ ] 0.3 [worker] Escrever os testes da duração da sessão (só testes, falhando pelo motivo certo): entrada por senha, Google e cadastro com cookie de 30 dias e `expiry` correspondente; o mesmo para `athlete`, `coach` e `admin`; rascunho de cadastro, local e por Google, com cookie sem validade e `expiry` de 24h, inclusive depois de uma sessão de 30 dias no mesmo navegador; uso não estende o prazo; recusa, reclassificação e troca de senha revogam antes do prazo; `LimparVencidas` apaga só as vencidas; montar `NovasSessoes` não inicia limpeza periódica.
  - ALVOS: `api/internal/httpapi/sessao_duracao_test.go`, `api/internal/autenticacao/sessoes_duracao_test.go`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte api`
  - TESTES: os cenários de `specs/autenticacao/spec.md` e `design.md` D5 e D6; apoio em `api/internal/httpapi/sessao_test.go`
  - DEPENDE DE: nada
- [ ] 0.4 [worker] Trocar a fonte de ícones pela reduzida: lista e tipo `NomeDeIcone`, script `npm run fonte-icones`, fonte e `.json` versionados, CSS próprio na camada `base`, `material-symbols` em `devDependencies`, `VERSAO` do service worker em `4`. Trocar `string` por `NomeDeIcone` em `Icone`, `Botao` e nos mapas de ícones, e os `<span>` soltos por `Icone`, com as mesmas classes. Pronto quando os testes de lista, tamanho (até 60 KB) e camada passam, um nome inventado quebra `npm run typecheck`, e capturas de antes e depois da Home, do Painel, de Treinos e do Financeiro mostram os mesmos ícones.
  - ALVOS: `web/components/ui/icones-usados.ts`, `web/components/ui/icone.tsx`, `web/components/ui/botao.tsx`, `web/components/ui/barra-inferior.tsx`, `web/components/ui/bottom-sheet.tsx`, `web/components/ui/toast.tsx`, `web/components/inicio/pagina-inicio.tsx`, `web/components/inicio/cards/card-base.tsx`, `web/components/inicio/cards/card-da-agenda.tsx`, `web/components/notificacoes/item-da-notificacao.tsx`, `web/components/admin/pagina-admin-painel.tsx`, `web/components/admin/convocacoes/contexto-da-etapa.tsx`, `web/components/admin/etapas/detalhe-da-etapa.tsx`, `web/components/admin/etapas/formulario-de-etapa.tsx`, `web/app/globals.css`, `web/app/icones.css`, `web/assets/fontes/`, `web/scripts/gerar-fonte-icones.mjs`, `web/package.json`, `web/package-lock.json`, `web/public/sw.js`, `web/test/icones.test.ts`, `web/test/tokens.test.ts`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`
  - REF: `design.md` D8; `specs/design-system-web/spec.md`; `web/scripts/gerar-icones.mjs` como modelo de script; `web/e2e/visual/capturar.ts` segue lendo o pacote em `node_modules`
  - DEPENDE DE: nada

## Onda 1

- [ ] 1.1 [worker] Implementar os 30 dias em `Promover`, manter 24h nas sessões sem conta confirmada, desligar a limpeza da biblioteca e criar `LimparVencidas`, sem alterar os testes de 0.3 nem a assinatura de `Promover`. Pronto quando os testes de 0.3 e os de sessão já existentes passam.
  - ALVOS: `api/internal/autenticacao/sessoes.go`, `api/internal/autenticacao/google.go`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte api`
  - REF: `design.md` D5 e D6
  - DEPENDE DE: 0.3
- [ ] 1.2 [worker] Usar `useRevalidacao` com `intervaloMs` de 60 s em Treinos, Etapas e Convocações do admin, no lugar dos ouvintes e do `setInterval` atuais. Pronto quando há teste, em cada tela, de que ela não busca escondida, para após 10 min parada e busca uma vez na volta, e os testes atuais das três telas passam.
  - ALVOS: `web/app/admin/treinos/page.tsx`, `web/app/admin/etapas/page.tsx`, `web/app/admin/convocacoes/page.tsx`, `web/test/admin-revalidacao.test.tsx`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`
  - REF: `design.md` D7; `specs/app-shell-pwa/spec.md`; `specs/treinos-e-presenca/spec.md`
  - DEPENDE DE: 0.1
- [ ] 1.3 [worker] Usar `useRevalidacao` nas demais telas que repetem buscas na volta: Home (treino, etapa e agenda) e sino com `historico`, Treino, Convocações, Agenda do admin e Painel. Manter os ouvintes de `popstate` que cuidam da navegação da própria tela e a regra da Home que ignora revalidação durante uma gravação. Pronto quando há teste de que `pageshow` + `focus` + `visibilitychange` geram uma busca por informação na Home e em cada tela alterada, e os testes atuais passam.
  - ALVOS: `web/components/inicio/use-proximo-treino.ts`, `web/components/inicio/use-etapa-aberta.ts`, `web/components/inicio/use-proximos-itens-da-agenda.ts`, `web/components/notificacoes/use-contagem-de-nao-lidas.ts`, `web/components/treinos/pagina-treino.tsx`, `web/components/convocacoes/pagina-convocacoes.tsx`, `web/app/admin/agenda/page.tsx`, `web/components/admin/pagina-admin-painel.tsx`, `web/test/revalidacao-na-volta.test.tsx`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`
  - REF: `design.md` D7; `web/test/inicio.test.tsx` (revalidação durante o PUT)
  - DEPENDE DE: 0.1, 0.4
- [ ] 1.4 [worker] Escrever os testes do agendador e do sinal (só testes, falhando pelo motivo certo). Agendador, com `testing/synctest`: diária ao iniciar e às 00:01 de São Paulo; acorda no próximo instante; sinal antecipa; sinais juntos viram uma passagem; sinal durante a passagem gera outra; nenhuma chamada em 6 h ociosas; esperas de 1, 2, 4, 8 e 15 min após erro, zeradas no sucesso; piso de 5 s; desligamento encerra o laço. Ciclo: `diaria=false` não toca no S3 nem nas sessões; falha da guarda não impede o resto nem conta como erro de banco. Sinal HTTP: dispara em gravação 2xx, depois do handler; não dispara em leitura, 4xx ou 5xx; `nil` desliga.
  - ALVOS: `api/cmd/api/agendador_test.go`, `api/cmd/api/ciclo_test.go`, `api/internal/httpapi/sinal_test.go`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte api`
  - TESTES: cenários de `specs/tarefas-de-fundo/spec.md`; assinaturas em `design.md`, Contratos
  - DEPENDE DE: 0.2

## Onda 2

- [ ] 2.1 [worker] Implementar o agendador e o sinal, trocar o ticker em `main.go`, separar passagem leve e diária, ligar `LimparVencidas` e atualizar a chamada do canal de controle E2E com `diaria=true`, sem alterar os testes de 1.4. No modo controlado não há agendador e o sinal fica desligado. Manter a mensagem de log `ciclo de lembretes`. Pronto quando os testes de 1.4 passam e o binário com `-tags e2econtrole` compila.
  - ALVOS: `api/cmd/api/agendador.go`, `api/cmd/api/ciclo.go`, `api/cmd/api/main.go`, `api/internal/httpapi/sinal.go`, `api/internal/httpapi/push.go`, `api/internal/httpapi/sessao.go`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte api`
  - REF: `design.md` D1 a D4 e D6
  - DEPENDE DE: 0.2, 1.1, 1.4

## Onda 3

- [ ] 3.1 [worker] Ajustar o E2E e a documentação: comentários e esperas de 75 s que citam o ciclo de 1 minuto passam a refletir o encerramento em segundos (limite de 15 s); caso novo que confere a validade de 30 dias no cookie do atleta e no do admin; documentar tarefas de fundo e a sonda em `/healthz`. Pronto quando os specs alterados passam e a matriz não tem lacunas.
  - ALVOS: `web/e2e/jornada-continua.spec.ts`, `web/e2e/ligas.spec.ts`, `web/e2e/identidade.spec.ts`, `web/e2e/fixtures/README.md`, `web/e2e/matriz/`, `docs/tarefas-de-fundo.md`
  - VALIDADOR: `powershell -NoProfile -File scripts/testar-e2e.ps1`
  - REF: `aguardarEncerramentoDaDisponibilidade` em `web/e2e/ligas.spec.ts`; `specs/autenticacao/spec.md`
  - DEPENDE DE: 1.1, 1.2, 1.3, 2.1
- [ ] 3.2 [codex] Conferir o conjunto: validador completo, E2E completo e matriz; com a stack local parada por 10 minutos, comprovar em `pg_stat_activity` que nenhuma consulta da API ocorreu nesse intervalo; medir a fonte servida pelo build de produção (até 60 KB).
  - ALVOS: nenhum arquivo
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1`
  - REF: `specs/tarefas-de-fundo/spec.md` (Período ocioso)
  - DEPENDE DE: 3.1

Próximo passo: sessão nova de agy neste worktree, pedindo: aplicar servidor-sob-demanda.

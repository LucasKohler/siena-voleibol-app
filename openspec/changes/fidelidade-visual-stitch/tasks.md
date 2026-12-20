# Tasks

## Onda 0 — Base (Design System e extensões aditivas da API)

- [x] 0.1 [worker] Alinhar base do Design System ao Stitch: atualizar raios em `tailwind.config.js`, adicionar prop `formato` (`'bloco' | 'pilula'`, padrão `'bloco'`) em `Botao`, ajustar `Card`, criar utilitário/componentes de entrada e exibição `dd/mm/aaaa` e `HHhMM` (`formato-data-hora.ts` e `campo-data-hora.tsx`), trocar badge numérico do sino por ponto discreto preservando `aria-label`, atualizar catálogo e testes unitários.
  - ALVOS: `tailwind.config.js`, `web/components/ui/botao.tsx`, `web/components/ui/card.tsx`, `web/components/ui/campo-data-hora.tsx`, `web/components/ui/__tests__/botao.test.tsx`, `web/components/ui/__tests__/card.test.tsx`, `web/components/ui/__tests__/campo-data-hora.test.tsx`, `web/lib/formato-data-hora.ts`, `web/components/notificacoes/sino-de-notificacoes.tsx`, `web/app/catalogo/catalogo-cliente.tsx`, `web/test/tokens.test.ts`, `web/test/catalogo.test.tsx`, `web/test/notificacoes-sino.test.tsx`
  - DEPENDE DE: nada
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/design-system-web/spec.md`, `openspec/changes/fidelidade-visual-stitch/specs/central-notificacoes/spec.md`, `openspec/changes/fidelidade-visual-stitch/design.md`, `screens/a02-login/Login.html`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 0.2 [worker] Adicionar campos opcionais retrocompatíveis na API Go para os indicadores do Stitch (frequência do atleta em `/api/inicio`, `mes_seguinte` + `categoria_nome`/`posicao_principal` sem idade em `/api/agenda/aniversarios`, `total_membros_clube`/indicadores esportivos no `/api/clube`, `resumo_mensal` em `/api/admin/financeiro/cobrancas`, e `presenca_media_percentual`/`valor_em_aberto_centavos`/`proximos_compromissos` em `/api/admin/painel`) com testes unitários Go.
  - ALVOS: `api/internal/httpapi/sessao.go`, `api/internal/httpapi/inicio.go`, `api/internal/httpapi/inicio_test.go`, `api/internal/agenda/consulta_atleta.go`, `api/internal/agenda/consulta_atleta_test.go`, `api/internal/httpapi/agenda_atleta.go`, `api/internal/httpapi/agenda_atleta_test.go`, `api/internal/clube/consulta.go`, `api/internal/clube/consulta_test.go`, `api/internal/httpapi/clube.go`, `api/internal/httpapi/clube_test.go`, `api/internal/financeiro/consultas.go`, `api/internal/financeiro/consultas_test.go`, `api/internal/httpapi/consultas_financeiras.go`, `api/internal/httpapi/consultas_financeiras_test.go`, `api/internal/cadastro/painel.go`, `api/internal/cadastro/painel_test.go`, `api/internal/httpapi/painel.go`, `api/internal/httpapi/painel_test.go`
  - DEPENDE DE: nada
  - REF: `openspec/changes/fidelidade-visual-stitch/design.md` (seção Contratos fechados entre API e Frontend)
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte api`

## Onda 1 — Telas centrais do atleta e testes de áreas sensíveis

- [x] 1.1 [worker] Alinhar Home do atleta (`A07` Competição e `A08` Base) ao Stitch: cartão herói com barra/percentual de frequência, faixa colorida de cobrança em aberto, resposta rápida de presença ("Eu vou" / "Não vou") direto no card do treino e seção mensal de agenda, com testes Vitest cobrindo os cenários do spec.
  - ALVOS: `web/app/(atleta)/inicio/page.tsx`, `web/components/inicio/**`
  - DEPENDE DE: 0.1, 0.2
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/inicio-atleta/spec.md`, `screens/a07-inicio-competicao/`, `screens/a08-inicio-base/`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 1.2 [worker] Alinhar Agenda e Aniversários (`A09` e `A10`) ao Stitch: aba "Competições", calendário começando no domingo, busca textual, selo "Convocação aberta"; cartão dourado para aniversariante de hoje, seção do mês seguinte e categoria/posição sem idade, com testes Vitest cobrindo os cenários do spec.
  - ALVOS: `web/app/(atleta)/agenda/**`, `web/components/agenda/**`
  - DEPENDE DE: 0.1, 0.2
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/agenda/spec.md`, `screens/a09-agenda-competicoes/`, `screens/a10-agenda-aniversarios/`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 1.3 [worker] Alinhar Treino e Justificativa de Ausência (`A13` e `A14`) ao Stitch: faixa semanal completa de 7 dias em `390x844`, cartões de confirmação/distribuição e folha de justificativa com altura/composição do Stitch mantendo aviso à comissão, com testes Vitest cobrindo os cenários do spec.
  - ALVOS: `web/app/(atleta)/treino/page.tsx`, `web/components/treinos/**`
  - DEPENDE DE: 0.1
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/treinos-e-presenca/spec.md`, `screens/a13-treino-presenca/`, `screens/a14-treino-ausencia/`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 1.4 [worker] Alinhar O Clube (`A18` e `A19`) ao Stitch: cabeçalho institucional (cidade, fundação, total de membros), nomes completos sem truncamento, abertura da ficha do membro em bottom sheet com frequência/convocações/ano de entrada preservando a rota direta `/clube/membros/[tipo]/[id]`, com testes Vitest cobrindo os cenários do spec.
  - ALVOS: `web/app/(atleta)/clube/**`, `web/components/clube/**`
  - DEPENDE DE: 0.1, 0.2
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/diretorio-do-clube/spec.md`, `screens/a18-o-clube-membros/`, `screens/a19-o-clube-perfil/`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 1.5 [worker] Escrever testes Vitest de área sensível para Acesso, Cadastro e Recuperação (`A01`–`A06`, `A20`) a partir dos cenários de `onboarding-atleta/spec.md` (composição Stitch, data `dd/mm/aaaa`, botões bloco, preservação das regras vigentes de login/senha/campos/recuperação assistida).
  - ALVOS: `web/test/acesso-fidelidade.test.tsx`
  - DEPENDE DE: 0.1
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/onboarding-atleta/spec.md`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 1.6 [worker] Escrever testes Vitest de área sensível para Cobranças e PIX do atleta (`A11`, `A12`) a partir dos cenários de `financeiro-pix/spec.md` (escudo, total em aberto com "Pagar tudo", chave PIX copiável, abertura de `A12` em bottom sheet com QR+escudo e estado sem código).
  - ALVOS: `web/test/cobrancas-atleta-fidelidade.test.tsx`
  - DEPENDE DE: 0.1
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/financeiro-pix/spec.md`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

## Onda 2 — Implementação de áreas sensíveis do atleta, Convocações, Notificações/Perfil e testes de Admin Financeiro

- [x] 2.1 [worker] Implementar fidelidade visual de Acesso, Cadastro e Recuperação (`A01`–`A06`, `A20`) conforme Stitch preservando todas as regras vigentes e fazendo passar `web/test/acesso-fidelidade.test.tsx` sem alterar nenhum arquivo de teste.
  - ALVOS: `web/app/page.tsx`, `web/app/login/page.tsx`, `web/app/cadastro/**`, `web/app/recuperar-senha/page.tsx`
  - DEPENDE DE: 1.5
  - REF: `web/test/acesso-fidelidade.test.tsx`, `screens/a01-boas-vindas/`, `screens/a02-login/`, `screens/a03-cadastro-acesso/`, `screens/a04-cadastro-dados/`, `screens/a05-cadastro-categoria/`, `screens/a06-cadastro-analise/`, `screens/a20-recuperar-senha/`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 2.2 [worker] Implementar fidelidade visual de Cobranças e PIX do atleta (`A11` e `A12`) conforme Stitch (escudo, total em aberto com "Pagar tudo", chave PIX copiável, bottom sheet `A12` com QR+escudo mantendo rota direta `/cobrancas/[id]`), fazendo passar `web/test/cobrancas-atleta-fidelidade.test.tsx` sem alterar nenhum arquivo de teste.
  - ALVOS: `web/app/(atleta)/cobrancas/**`, `web/components/financeiro/lista-de-cobrancas.tsx`, `web/components/financeiro/pagar-com-pix.tsx`, `web/components/financeiro/detalhe-da-cobranca.tsx`, `web/components/financeiro/enviar-comprovante.tsx`, `web/components/financeiro/cobrancas-do-atleta-api.ts`, `web/components/financeiro/selo-da-cobranca.tsx`
  - DEPENDE DE: 1.6
  - REF: `web/test/cobrancas-atleta-fidelidade.test.tsx`, `screens/a11-cobrancas/`, `screens/a12-cobrancas-pix/`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 2.3 [worker] Alinhar Convocações do atleta (`A15`, `A16`, `A17`) ao Stitch: abas "Disponibilidade" e "Convocados", taxa/horário de apresentação/data de publicação e nomes sem truncamento em `A16`, ação "Lembrar quando publicar" em `A17`, com testes Vitest cobrindo os cenários do spec.
  - ALVOS: `web/app/(atleta)/convocacoes/page.tsx`, `web/components/convocacoes/**`
  - DEPENDE DE: 0.1
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/ligas-e-convocacao/spec.md`, `screens/a15-convocacoes-disponibilidade/`, `screens/a16-convocacoes-lista/`, `screens/a17-convocacoes-breve/`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 2.4 [worker] Alinhar Notificações (`A21`) e Meu Perfil (`A22`) ao Stitch: agrupamento/rodapé de `A21`, campos `dd/mm/aaaa` e espaçamento inferior em `A22` para que a barra de navegação nunca cubra as preferências nem o botão de sair, com testes Vitest cobrindo os cenários dos specs.
  - ALVOS: `web/app/(atleta)/notificacoes/page.tsx`, `web/app/(atleta)/meu-perfil/page.tsx`, `web/components/notificacoes/pagina-notificacoes.tsx`, `web/components/notificacoes/item-da-notificacao.tsx`, `web/components/notificacoes/formato.ts`, `web/components/perfil/**`
  - DEPENDE DE: 0.1
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/central-notificacoes/spec.md`, `openspec/changes/fidelidade-visual-stitch/specs/perfil-atleta/spec.md`, `screens/a21-notificacoes/`, `screens/a22-meu-perfil/`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 2.5 [worker] Escrever testes Vitest de área sensível para Admin Financeiro e Nova Cobrança (`B06`, `B07`) a partir dos cenários de `financeiro-pix/spec.md` (resumo mensal no topo antes do PIX em `B06`, controles de repetição/prévia visíveis e vencimento `dd/mm/aaaa` em `B07`).
  - ALVOS: `web/test/admin-financeiro-fidelidade.test.tsx`
  - DEPENDE DE: 0.1, 0.2
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/financeiro-pix/spec.md`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

## Onda 3 — Telas administrativas (`B01`–`B08`)

- [x] 3.1 [worker] Alinhar Admin Painel (`B01`) e Aprovar Cadastros (`B02`) ao Stitch: seletor de categorias em linha única sem quebra, indicadores de presença média e valor em aberto, grade "Lançar" (4 atalhos), bloco "Próximos" da categoria, e `B02` fiel ao Stitch preservando busca de recuperação e abas, com testes Vitest.
  - ALVOS: `web/app/admin/page.tsx`, `web/app/admin/cadastros/page.tsx`, `web/components/admin/pagina-admin-painel.tsx`, `web/components/admin/seletor-de-categoria.tsx`, `web/components/admin/painel-api.ts`
  - DEPENDE DE: 0.1, 0.2
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/painel-administrativo/spec.md`, `screens/b01-admin-painel/`, `screens/b02-admin-cadastros/`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 3.2 [worker] Alinhar Admin Treinos (`B03`), Lançar Etapa (`B04`) e Montar Convocação (`B05`) ao Stitch: faixa horizontal sem corte em `B03`, hierarquia/cartões/selos e campos `dd/mm/aaaa` / `HHhMM` em `B03`, `B04` e `B05`, com testes Vitest.
  - ALVOS: `web/app/admin/treinos/**`, `web/app/admin/etapas/**`, `web/app/admin/convocacoes/**`, `web/components/admin/treinos/**`, `web/components/admin/etapas/**`, `web/components/admin/convocacoes/**`
  - DEPENDE DE: 0.1
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/treinos-e-presenca/spec.md`, `openspec/changes/fidelidade-visual-stitch/specs/ligas-e-convocacao/spec.md`, `screens/b03-admin-treinos/`, `screens/b04-admin-etapa/`, `screens/b05-admin-convocacao/`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 3.3 [worker] Implementar fidelidade visual de Admin Financeiro (`B06`) e Nova Cobrança (`B07`) conforme Stitch (resumo mensal no topo, PIX secundário, repetição e prévia visíveis com vencimento `dd/mm/aaaa`), fazendo passar `web/test/admin-financeiro-fidelidade.test.tsx` sem alterar nenhum arquivo de teste.
  - ALVOS: `web/app/admin/financeiro/**`, `web/components/financeiro/pagina-do-financeiro.tsx`, `web/components/financeiro/configuracao-do-pix.tsx`, `web/components/financeiro/revisao-de-comprovantes.tsx`, `web/components/financeiro/nova-cobranca.tsx`, `web/components/financeiro/pagina-da-nova-cobranca.tsx`, `web/components/financeiro/cobrancas-api.ts`, `web/components/financeiro/revisao-api.ts`, `web/components/financeiro/pix-api.ts`
  - DEPENDE DE: 2.5
  - REF: `web/test/admin-financeiro-fidelidade.test.tsx`, `screens/b06-admin-financeiro/`, `screens/b07-admin-cobranca/`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

- [x] 3.4 [worker] Alinhar Admin Novo Evento (`B08`) ao Stitch em página inteira dedicada (`/admin/agenda/novo-evento`) mantendo os tipos vigentes (`Jogo`, `Amistoso`, `Seletiva`, `Confraternização`), select explícito de audiência, descrição opcional e campos `dd/mm/aaaa` / `HHhMM`, com testes Vitest.
  - ALVOS: `web/app/admin/agenda/**`, `web/components/admin/agenda/**`
  - DEPENDE DE: 0.1
  - REF: `openspec/changes/fidelidade-visual-stitch/specs/agenda/spec.md`, `screens/b08-admin-evento/`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1 -Parte web`

## Onda 4 — Verificação integrada final

- [ ] 4.1 [codex] Rodar a suíte completa de validação (`scripts/validar.ps1`), auditar a fidelidade visual das 30 telas (`A01`–`A22`, `B01`–`B08`) contra o protótipo real do Google Stitch (projeto `13847326871401280708` / `screens/`) e confirmar preservação integral das animações `siena-*` e das decisões de produto vigentes.
  - ALVOS: `openspec/changes/fidelidade-visual-stitch/tasks.md`
  - DEPENDE DE: 1.1, 1.2, 1.3, 1.4, 2.1, 2.2, 2.3, 2.4, 3.1, 3.2, 3.3, 3.4
  - REF: `openspec/changes/fidelidade-visual-stitch/proposal.md`, `openspec/changes/fidelidade-visual-stitch/design.md`
  - VALIDADOR: `powershell -NoProfile -File scripts/validar.ps1`

## Workflow follow-up

- Após o merge de todas as fatias na `dev` e a verificação final da Onda 4, arquivar o change e retomar a branch de testes E2E (`cobertura-e2e-integral`) para atualizar as baselines visuais.

Próximo passo: sessão nova de agy neste worktree, pedindo: aplicar fidelidade-visual-stitch.

# Tasks

Cada execução de `VALIDADOR` usa `powershell -NoProfile -File scripts/validar.ps1`. Nos pares de testes e implementação, o primeiro worker entrega os cenários com a falha esperada da funcionalidade ausente, e o segundo entrega a implementação com esses testes verdes sem editá-los. Para os testes Go que usam PostgreSQL, habilitar a conexão de teste do projeto e conferir que o cenário executou.

## 1. Dados e fronteiras da sessão

- [x] 1.1 [opencode] Escrever testes de migração e inicialização dos perfis. ALVOS — `api/internal/db/*_test.go`, testes de serviço em `api/internal/cadastro/`. TESTES — D3–D5 e Migration Plan, banco vazio, base da Change 2 com perfis com/sem telefone, conclusão de novo cadastro, preferências iniciais, escopo de comissão, deduplicação e reversão em banco de teste. VALIDADOR — rodar e identificar as falhas novas esperadas.
- [x] 1.2 [opencode] Entregar migrações e inicialização do contato no cadastro. ALVOS — `api/internal/db/migrations/`, finalização do cadastro em `api/internal/cadastro/`. REF — D3–D5 e Migration Plan. TESTES — 1.1. VALIDADOR — executar com PostgreSQL e conferir `migrate status` e readiness.
- [x] 1.3 [opencode] Acrescentar testes de guarda da área funcional e destino administrativo. ALVOS — `web/test/protecao-atleta.test.ts`, testes de destino, login e proteção do admin. TESTES — D1, acesso direto às novas rotas, preservação de A06 e coach, `no-store`, A01 e A02 levando admin a B01, retorno Google ao destino permitido. VALIDADOR — demonstrar a falha nos cenários que exigem as novas rotas.
- [x] 1.4 [opencode] Integrar as guardas e os destinos da sessão. ALVOS — `web/proxy.ts`, `web/lib/guarda-atleta.ts`, `web/lib/sessao-api.ts` e ponto de encaminhamento do Google se necessário. REF — D1. TESTES — 1.3. VALIDADOR — todas as variantes de conta e login existentes continuam navegando para as rotas autorizadas.

## 2. Home e navegação

- [x] 2.1 [opencode] Escrever testes da API de Início e do recorte de categoria. ALVOS — testes de `api/internal/httpapi/`. TESTES — spec `inicio-atleta`, matriz das quatro categorias, sessão ausente ou inativa, categoria fornecida pelo cliente, perfil ausente e respostas privadas. VALIDADOR — rodar e identificar as falhas novas esperadas.
- [x] 2.2 [opencode] Implementar a API de Início pelo perfil e escopo da sessão. ALVOS — `api/internal/httpapi/` e consulta de perfil. REF — D1/D2, preservando a autenticação vigente. TESTES — 2.1. VALIDADOR — testes da API passam com dados das quatro categorias.
- [x] 2.3 [opencode] Montar `BarraInferior` nas áreas funcionais com disponibilidade dos módulos e retorno nas telas auxiliares. ALVOS — `web/components/ui/barra-inferior.tsx`, layouts de atleta e admin, testes do componente. REF — D1, [A07](../../../screens/a07-inicio-competicao/InicioCompeticao.html) e [B01](../../../screens/b01-admin-painel/AdminPainel.html). VALIDADOR — verificar os links ativos, os quatro itens futuros por papel e o fim rolável do conteúdo.
- [ ] 2.4 [opencode] Montar A07/A08 com cabeçalho, escudo, resumo, sino e os quatro cards conectáveis. ALVOS — rota `/inicio`, `web/components/inicio/` e testes da Home. REF — D2, [A07](../../../screens/a07-inicio-competicao/InicioCompeticao.html) e [A08](../../../screens/a08-inicio-base/InicioBase.html). TESTES — duas variantes, quatro categorias, estados vazio, disponível com fixture e indisponível, e atalhos da Home. VALIDADOR — suíte web verde e conferência dos estados em viewport móvel.

## 3. Clube e contato

- [x] 3.1 [opencode] Escrever testes da API de elenco, comissão e redirecionamento de WhatsApp. ALVOS — testes de `api/internal/httpapi/` e testes da consulta. TESTES — spec `diretorio-do-clube`, 404 uniforme, somente dia/mês em A19, ausência de telefone nas cargas, validação do link em acesso direto, ausência de contato e mudança de visibilidade antes do clique. VALIDADOR — demonstrar falha nos cenários novos.
- [x] 3.2 [opencode] Implementar as projeções de Clube e a ação de WhatsApp. ALVOS — `api/internal/httpapi/` e consultas de clube. REF — D3. TESTES — 3.1. VALIDADOR — testes Go verdes com categoria da sessão, sem exposição de campos fora do contrato.
- [x] 3.3 [opencode] Construir A18 e A19 com busca, filtro, seção da comissão e fichas com retorno. ALVOS — rotas `/clube` e `/clube/membros/[tipo]/[id]`, componentes e testes web do Clube. REF — [A18](../../../screens/a18-o-clube-membros/OClubeMembros.html), [A19](../../../screens/a19-o-clube-perfil/OClubePerfil.html) e D3. VALIDADOR — testar buscas, vazios, categoria atual, navegação, contato condicional e ausência de histórico inicial.

## 4. Meu Perfil e preferências

- [x] 4.1 [opencode] Escrever testes da API de leitura e edição do próprio perfil. ALVOS — testes de `api/internal/httpapi/` e da persistência de perfil. TESTES — spec `perfil-atleta` e D4, titularidade, origem, campos protegidos, dados inválidos, conflito concorrente, remoção de contato, login preservado e preferências persistidas. VALIDADOR — demonstrar falha nos cenários novos.
- [x] 4.2 [opencode] Implementar leitura e edição atômica com precondições da sessão e revisão. ALVOS — `api/internal/httpapi/` e persistência/validação de perfil. REF — D4. TESTES — 4.1. VALIDADOR — cenários de sucesso, validação e concorrência verdes com PostgreSQL.
- [x] 4.3 [opencode] Entregar A22 com formulário, feedback, controles de preferências e `BotaoSair`. ALVOS — rota `/meu-perfil`, componentes e testes de perfil. REF — [A22](../../../screens/a22-meu-perfil/MeuPerfil.html) e D4. VALIDADOR — verificar persistência após recarregar, conflito com opção de recuperar, logout em A01 e ausência de prompt de push.

## 5. Central de notificações

- [x] 5.1 [opencode] Escrever testes da caixa e dos limites de leitura. ALVOS — testes de `api/internal/httpapi/` e da persistência de notificações. TESTES — spec `central-notificacoes`, destinatário, categoria antiga, paginação estável, aviso mais recente concorrente, marcas repetidas, origem inválida, deduplicação dos produtores de teste e caixa inicial vazia. VALIDADOR — demonstrar falha nos cenários novos.
- [x] 5.2 [opencode] Implementar leitura, contagem, publicação interna e marcação de leitura da caixa. ALVOS — `api/internal/httpapi/` e persistência de notificações. REF — D5. TESTES — 5.1. VALIDADOR — suíte verde com PostgreSQL e banco inicial sem eventos gerados pela aplicação.
- [ ] 5.3 [opencode] Entregar central A21 nos dois contextos e indicador no sino. ALVOS — rotas `/notificacoes` e `/admin/notificacoes`, componentes de central/cabeçalho e testes web. REF — [A21](../../../screens/a21-notificacoes/Notificacoes.html) e D5. VALIDADOR — estado vazio sem badge, erro recuperável, listagem com fixture, leitura e atualização da contagem, retorno a Início ou Painel.

## 6. Painel e fila administrativa

- [ ] 6.1 [opencode] Escrever testes de painel e fila pendente. ALVOS — testes de `api/internal/httpapi/` e `api/internal/cadastro/`. TESTES — specs `painel-administrativo` e `gestao-de-cadastros`, fronteira do admin, quatro contagens com zeros, reclassificação, aprovação/recusa, filtro válido/inválido, fila sem filtro e gestão de recusados. VALIDADOR — demonstrar falha nova e preservação dos cenários herdados.
- [ ] 6.2 [opencode] Entregar consulta agregada de B01 e filtro opcional da fila pendente em B02. ALVOS — `api/internal/httpapi/`, `api/internal/cadastro/fila.go` e consultas de painel. REF — D6, fórmula atual e pontos de extensão para comprovantes. TESTES — 6.1. VALIDADOR — resultado da API e fila coincidem após decisões com PostgreSQL.
- [ ] 6.3 [opencode] Montar B01 e categoria compartilhada com B02. ALVOS — `web/app/admin/`, componentes e testes do painel e da fila. REF — [B01](../../../screens/b01-admin-painel/AdminPainel.html) e D6. VALIDADOR — trocar categoria de uma aba e confirmar na outra, abrir a fila correspondente, simular resposta tardia, verificar chave por conta, zero sem badge e saída do admin.

## 7. Verificação integrada

- [ ] 7.1 [codex] Conferir validador com os testes PostgreSQL ativos, build web e os percursos A02/A06 → A07/A08 → A18/A19/A21/A22 e B01 ↔ B02, com duas abas administrativas. Capturar evidências das sete telas em viewport móvel e confrontar com as referências e as adaptações da proposta. Conferir foco, impressão visual sem sobreposição, alvos de toque e movimento reduzido. Registrar a execução e as evidências para a revisão Gemini.
- [ ] 7.2 [codex] Rodar `openspec validate inicio-e-clube --strict` e conferir o diff contra os cenários e contratos registrados. Verificar isolamento por papel e categoria, incompatibilidades de integração e a prontidão para revisão cruzada no fluxo do projeto.

# Design

## Context

| Área | Referência atual | Consequência para a suíte |
| --- | --- | --- |
| Jornada e visual | `PLANEJAMENTO.md`, `docs/jornada-usuario-ecossistema.html`, `docs/revisao-ux-app.md`, `docs/DESIGN.md`, 30 HTMLs em `screens/` | Há rotas compartilhadas entre telas, estados dentro de uma rota e sobreposições como A12 e A14. A URL por si só não identifica o estado. |
| Produto | `web/app`, `web/proxy.ts`, `web/next.config.ts`, `api/internal`, migrações Goose e `docker-compose.yml` | A mesma origem encaminha chamadas para Go. Sessão, uploads e jobs precisam ser exercitados com seus serviços reais. |
| Testes | Vitest em `web/test`, testes Go e de banco, integrações do financeiro com SeaweedFS | Continuam úteis para regras isoladas. As capturas anteriores que usaram API sintética podem ajudar no diagnóstico e precisam ser refeitas para a evidência E2E. |
| Execução | `scripts/dev.ps1`, `scripts/validar.ps1`, `.github/workflows/validar.yml` | O ambiente dev e o CI existente dão a base. O runner E2E sobe a stack isolada e inicia o build web em modo de produção para exercitar o service worker. |
| Agenda | Spec e rotas na branch `LucasKohler/change-7` (`fb8283d`) | A09, A10 e B08 continuam obrigatórias. Os demais lotes podem avançar, e a rodada final acontece com a Agenda integrada. |

## Goals / Non-Goals

**Goals**

- Permitir que outra pessoa reproduza uma falha pela revisão, pelo cenário, pelo navegador e pela massa registrados.
- Observar o comportamento na interface e confirmar persistência por nova leitura, pela outra sessão ou por evidência complementar do banco e do armazenamento.

**Non-Goals**

- Criação de endpoints de seed, relógio ou controle de jobs no servidor público.
- Baseline visual gerada automaticamente a partir da primeira captura do aplicativo.

## Decisions

### Ambiente e execução

- Usar Playwright em `web/e2e` e propor a entrada local `powershell -NoProfile -File scripts/testar-e2e.ps1`. O runner provisiona PostgreSQL 17 e SeaweedFS em projeto Compose próprio, migra um banco vazio, inicializa o bucket privado, semeia dados, inicia API Go e `next start` após o build, espera a prontidão dos serviços, executa a suíte e encerra os recursos que criou. Fixar versões de imagens, runtime e navegadores para a execução reproduzível.
- Navegador, Next e Go usam as rotas normais. A UI cria ou altera o objeto que o caso pretende provar. Dados prévios vêm de seed por CLI/SQL de teste ou por APIs normais e um teste de verificação confere a coerência da massa. Falhas de infraestrutura podem ser induzidas na dependência ou no transporte, com restauração no fim do caso. A execução funcional não substitui respostas da API do Siena.
- Isolar projeto Compose, portas, banco e bucket por execução. Isolar as massas mutáveis entre casos pela preparação e restauração da execução ou por bancos separados quando houver paralelismo. Cada pessoa usa um contexto de navegador próprio. Cenários de disputa usam dois contextos contra o mesmo registro e confirmam a decisão vencedora. Cada caso pode rodar de forma independente.
- Alinhar relógio do navegador e do servidor em `America/Sao_Paulo`. Reaproveitar a injeção de tempo existente na autenticação e os executores de jobs que aceitam um instante. Onde ainda há `time.Now()` direto nas regras, limitar a mudança de suporte ao ponto necessário. O runner pode compor um binário de teste usando o mesmo roteador, serviços e sessões, com relógio e disparo de ciclo controlados fora das rotas públicas. Exercitar também o binário padrão em um caso de inicialização e ciclo normal. Verificar antes, no limite e depois para treinos, ligas, vencimentos, guarda de comprovantes, recuperação e viradas de mês. Usar espera por estado observável com limite de tempo.

### Dados dos cenários

| Módulo | Massa a preparar |
| --- | --- |
| Contas e elenco | Quatro categorias com atletas ativos, pendentes e recusados. Dois admins ativos, um inativo, coach, comissão com vínculos e visitante. Nomes longos e com acentos, posições principais e secundárias, camisa opcional e contatos fictícios disponíveis e ausentes. Contas locais e identidade externa de teste. |
| Treinos | Sessões passadas, futuras, avulsas e recorrentes, com e sem elegíveis. Confirmados, ausentes com e sem observação e pendentes identificáveis. Pelo menos um treino com distribuição conhecida e outros horários para validar troca, prazo e calendário. |
| Ligas | Etapas abertas, encerradas, publicadas e canceladas, vagas em diferentes grupos, respostas positivas e negativas, atletas convocados, elegíveis fora da lista e outros inelegíveis. |
| Agenda | Treino, etapa e evento no mesmo mês. Eventos avulsos e recorrentes, locais, categorias e públicos distintos, evento geral, itens editados e cancelados, mês vazio e virada de mês. Aniversariantes de várias categorias, inativos e data de 29 de fevereiro. |
| Financeiro | PIX sintético válido e variante sem configuração. Cobranças abertas, atrasadas, em análise, pagas, recusadas com reenvio e canceladas, para a categoria ou seleção. Vencimentos e valores em centavos conhecidos, arquivos PDF, JPEG e PNG reais de teste, variantes inválidas e limites de tamanho. SeaweedFS contém os objetos correspondentes às cobranças que já começam com arquivo. |
| Notificações e PWA | Avisos lidos, não lidos e restritos a outra conta ou categoria, origens e destinos distintos, avisos gerados pelos fluxos, preferências ligadas e desligadas e múltiplas inscrições válidas ou expiradas. |

Manter cenários povoados, vazios, de validação, recuperação e fronteira. Usar uma massa visual determinística com nomes, valores, datas e quantidades coerentes com o estado de referência. Guardar no repositório apenas dados e arquivos criados para testes. O launcher fornece configuração e credenciais descartáveis por execução.

### Matriz inicial de jornadas

Expandir cada linha em entradas rastreáveis por tela, estado e cenário de spec. Registrar papel, categoria ou exceção de recorte, dados iniciais, ação, destino, asserções, identificador do teste e referência visual quando houver. Conferir a cobertura contra `openspec/specs`, o inventário e a Agenda integrada. Casos sem interface têm prova de contrato pela stack real ou integração existente identificada e executada.

| Jornada e telas | Caminho principal e verificações |
| --- | --- |
| Entrada, cadastro e decisão (A01–A06, A20, B01, B02, A07, A08) | Navegar a login e cadastro. Registrar acesso, dados e categoria, corrigir categoria e sair de A06. Admin acompanha badges, aprova, reclassifica, recusa e libera. Reabrir sessão e confirmar destino, bloqueios e recorte nas quatro categorias. Login por telefone, e-mail e Google. Validar senha e pausa de tentativas, recuperação assistida com link de uso único, vencimento, revogação e logout. |
| Home, Clube, perfil e painel (A07, A08, A18, A19, A22, B01) | Conferir cards preenchidos e vazios, escudo, sino, resumo, navegação inferior e destino por registro. Buscar elenco e comissão, filtrar posição, abrir ficha e ação de contato no WhatsApp sem envio. Editar dados e preferências, rever em nova sessão, verificar projeção dos campos e recorte. Confirmar seletor fixo, sincronização entre abas, isolamento por conta e totais do painel. |
| Treinos (B03, A07, A08, A13, A14, A21) | Criar, editar e repetir treino. Confirmar, desfazer, justificar ausência, mudar de resposta e reabrir. Conciliar distribuição, lista de confirmados, totais e acesso à justificativa. Provar prazos, disputa e lembretes automáticos de 24h e 5h e disparo manual com deduplicação e destinatários. |
| Liga (B04, A15, A17, B05, A16, A07, A08, A21, A09) | Criar etapa, ajustar logística, responder e alterar disponibilidade até o prazo. Encerrar, selecionar por posição e vagas, publicar com dois admins, observar convocado e não convocado, excluir outra categoria e conferir cancelamento e avisos nos destinos. |
| Financeiro (B07, B06, B01, A07, A08, A11, A12, A21) | Configurar PIX fixo, publicar em lote por categoria ou seleção, validar valores e vencimentos, conferir banner e aviso. Abrir sheet, decodificar QR e comparar com clipboard. Enviar arquivo, abrir na revisão, conferir bytes, confirmar ou recusar e reenviar. Cobrir revisão concorrente, autorização de leitura, vencimento, cancelamento e guarda com e sem análise. |
| Agenda (B08, A09, A10, A07, A08, A21, A22) | Publicar evento geral e por categoria, avulso ou recorrente. Editar e cancelar uma ocorrência e verificar as demais. Conferir calendário mensal integrado, ordenação, navegação por mês, links e acesso direto. Editar aniversário em A22 e validar o dia/mês na lista do clube. Conferir reflexos na Home e os avisos previstos. |
| Notificações e PWA (A06, A21, A22, B01 e destinos) | Gerar avisos pelos fluxos, verificar sino, ordem, leitura individual e em lote e persistência. Testar inscrição, preferências por instalação, invalidação, deduplicação e clique. Conferir manifest, service worker real, modo offline, retorno da conexão, ausência de cache de API e dados privados e instalação nos dispositivos previstos. |
| Plataforma e componentes compartilhados | Associar a matriz a health/readiness, migrações em banco limpo e reaplicação, formato de erros e logs, encerramento e mesma origem. Conferir catálogo só em dev, fontes, botões, cards, sheets, toasts, foco, toque, contraste, barra inferior e movimento reduzido nas jornadas. |

### Comparação com o Stitch

- Partir dos HTMLs versionados de A01–A22 e B01–B08. Usar o projeto Stitch online na revisão quando acessível. Se houver uma exportação aprovada mais recente, registrar sua versão e incorporá-la antes de aprovar as referências afetadas. Registrar o caminho da referência, revisão, viewport e estado. Fixar em ambiente de captura os recursos externos dos HTMLs, fontes, locale, relógio e viewport. Manter a fonte da exportação intacta.
- Capturar protótipo e app lado a lado em 390 × 844 CSS px e revisar a primeira baseline de cada tela e estado aplicável. Comparar hierarquia, espaçamento, cores, tipografia, textos funcionais, componentes e feedback. Anexar diferenças e justificar os desvios aceitos. Depois comparar automaticamente o app com essas baselines revisadas por imagem, com tolerância restrita a renderização e máscaras pontuais documentadas. Para estados que o HTML não representa e desktop, derivar a referência do design system e das regras aprovadas, com captura e revisão registradas.
- Rodar a matriz visual principal em Chromium no ambiente fixado de CI. Conferir jornadas em Chromium móvel e desktop (1440 × 900) e WebKit móvel. Conferir refluxo a 320 px, foco, áreas de toque de 44 × 44, conteúdo atrás das barras, navegação com teclado e redução de movimento. Sheets, toasts, transições, deep links e destinos têm asserções de interação e estado. Emulação complementa os testes de instalação e notificações em aparelho.
- Usar a spec vigente para regras e o Stitch para a apresentação e a sequência dos fluxos previstos. Exemplos de divergências já identificadas: lembretes de 24h/5h na spec de Treinos e de 24h/3h no planejamento, recuperação assistida por admin na spec de Autenticação e descrição antiga por WhatsApp/e-mail, banner financeiro que perde a pendência quando a última cobrança acionável entra em análise na spec de Início, e aniversários do clube com dia/mês na spec da Agenda. Quando a spec não resolver uma divergência com o protótipo, registrar evidência e obter decisão de produto antes de aprovar esse caso.

### Provedores, relatório e aceite

- No CI, usar provedor OAuth local de teste pela fronteira de autorização, token e chaves públicas, exercitando as validações reais do Go e as telas do Siena. Para Push, usar receptor de teste que observe o envio VAPID real da API, incluindo elegibilidade e erro de destino. Exercitar também os handlers do service worker no navegador com eventos de teste, identificados como tais. Na ação de WhatsApp, observar a navegação aprovada sem envio. A confirmação do PIX pelo admin é testada com arquivo sintético, sem transferência bancária.
- Em homologação HTTPS, usar conta Google dedicada para comprovar primeiro acesso e retorno e verificar instalação e entrega/clique reais em Android com Chrome, iOS/iPadOS com PWA instalado e desktop compatível. Cobrir os tipos de aviso previstos na spec de Push, com permissão aceita e negada, app aberto e fechado e destino autorizado. Registrar commit, data, sistema, navegador e resultado, com capturas seguras. Conta ou dispositivo indisponível mantém o caso pendente.
- No GitHub Actions, preservar o validador e o build atuais e acrescentar o gate E2E. A publicação inclui relatório por cenário e navegador e, nas falhas, screenshot e diff quando úteis, trace filtrado ou diagnóstico equivalente e logs dos serviços. Excluir de artefatos brutos os casos que exponham cookies, tokens, links de recuperação ou URLs assinadas. Exportar somente dados sintéticos e diagnóstico sanitizado.
- Para a entrega final, gerar um índice HTML navegável por jornada, tela e cenário e um ZIP com o índice e as evidências vinculadas por caminhos relativos. A primeira página identifica a run, commit, data, ambientes e navegadores e totaliza aprovados, falhas, bloqueados e não executados. Cada cenário registra papéis e dados sintéticos relevantes, roteiro, esperado, observado e artefatos. Capturar os passos que demonstram a transição e seu resultado também nos casos aprovados. Nas jornadas entre papéis, mostrar a ação e o efeito nas sessões correspondentes. Incluir comparação com o Stitch, gravação quando o movimento ou a troca de estado exigir demonstração, prova sanitizada de persistência quando aplicável e registros de homologação.
- Conferir o índice contra a matriz e abrir o pacote fora do diretório de execução para validar que os links funcionam. Disponibilizar os arquivos fora da pasta temporária e enviar links diretos ao solicitante na mensagem final da run, inclusive em caso de bloqueio, com os resultados efetivamente obtidos.
- O aceite final exige 30/30 telas com evidência funcional e visual, todos os cenários da matriz com resultado e evidência válidos, Agenda integrada, ausência de testes obrigatórios pulados ou instáveis e validação externa concluída na revisão candidata. Verificar duas execuções a partir de massa limpa. Falha ou instabilidade em uma execução permanece visível.

## Risks / Trade-offs

- Fontes da exportação via CDN, animações e antialiasing podem produzir ruído. Fixar o ambiente, aguardar fontes e estado final, e verificar motion em casos dedicados.
- Jornadas longas podem falhar cedo e esconder lacunas de outros módulos. Manter um fluxo contínuo Atleta ↔ Admin e cenários independentes com preparação por módulo.
- O Playwright emulado não comprova notificação no sistema operacional. Vincular a comprovação do provedor à rodada de homologação e manter resultados de contrato rastreáveis.
- Uma divergência existente pode impedir o aceite. Entregar a evidência com a regra de origem e encaminhar a correção pelo fluxo de regressão ou a decisão explícita de produto. Atualizar a referência após a decisão.

## Migration Plan

Introduzir runner, massa, testes e evidências em lotes deste change. Ativar o gate completo com a Agenda integrada e a matriz sem lacunas. A suíte usa banco descartável e migrações existentes, permitindo reverter a configuração de CI de forma independente.

## Paralelismo

Revisto em 15/12/2026, com a Run pausada em 10/28: cinco tarefas prontas esperavam porque todas editavam a mesma matriz, e o worker não podia rodar o E2E.

- **Arquivos que todas disputavam, agora divididos:** `matriz/cobertura.json` virou `matriz/cobertura/<lote>.json`; a revisão visual virou `baselines/<caso>--revisao.json`; caso, roteiro e teste visual novos ficam em `visual-<modulo>.spec.ts`, com `executarCasoVisual`.
- **Ainda comuns:** `seed.sql` e os objetos da massa são da 5.2. `testar-e2e.ps1` é da 5.2, depois da 6.3, da 7.2 e da 7.4, nessa ordem.
- **Em paralelo:** 3.4, 4.1, 4.2, 5.1, 6.1 e 6.4, até 4 workers. A stack de cada execução é isolada (projeto Compose, portas, banco e bucket), e o runner limita a duas execuções ao mesmo tempo.
- **Sequencial mesmo:** 4.3 e 4.4 (testes congelados, depois implementação), 5.1 e 5.2 (idem), e a integração 7.1, 7.2, 7.4, 7.5 e 7.6.
- A estabilização 7.7 pode rodar junto com a 7.4 porque altera somente os dois specs e entra antes da verificação 7.5.
- As correções da revisão R1 (8.1 a 8.5) separam gerador, runner, API, CI/matriz e specs web. As verificações já iniciadas em 7.5 conservam sua revisão de origem. Reexecute os gates afetados após integrar as correções e use o novo intervalo na segunda revisão.
- A entrega 7.6 consolida o que foi observado na 7.5. Se faltar homologação real ou decisão visual, entregue os dois arquivos verificados com esses aceites em aberto.

# Design

## Context

A base da worktree `LucasKohler/Change-3` é `c672844`, que contém a fundação, a implementação de autenticação e o arquivamento da Change 2. As telas de referência e o escopo estão na [proposta](proposal.md).

| Base existente | Aplicação nesta change |
| --- | --- |
| `web/proxy.ts`, `web/lib/guarda-atleta.ts`, `web/lib/sessao-api.ts` e `web/app/admin/layout.tsx` | O proxy já protege cinco rotas do atleta. A página `/inicio` e o índice `/admin` ainda precisam ser entregues. A sessão expõe identidade, status e papel. |
| `api/internal/httpapi/` e `api/internal/autenticacao/` | Reusar autorização, verificação de origem, erros JSON e encaminhamento pela mesma origem. |
| `users`, `athlete_profiles` e `categories` | Fonte do status, perfil e categoria. `users.phone` identifica a conta no login. Perfis de atleta já têm nome, nascimento, posições e camisa. |
| `api/internal/cadastro/fila.go`, `api/internal/httpapi/admin_cadastros.go` e `web/app/admin/cadastros/page.tsx` | B02 já lista os status pendente e recusado. A fila pendente ainda não recebe categoria. |
| `web/components/ui/barra-inferior.tsx`, `web/components/sessao/botao-sair.tsx`, tokens e motion da raiz | Reusar componentes e rotas da fundação no layout autenticado, com a densidade mobile, contraste, `tabular-nums` e movimento reduzido da revisão de UX. |

## Goals / Non-Goals

Fixar o recorte no servidor e permitir que os módulos futuros acrescentem suas próprias consultas, migrações e ações. A Change 3 entrega as superfícies de navegação, o armazenamento e as interfaces de integração. O domínio de treinos, ligas, financeiro, agenda e o transporte de push seguem o plano dos próximos changes.

## Decisions

### D1. Rotas e autorização

| Área | Rotas | Entrada e retorno |
| --- | --- | --- |
| Atleta | `/inicio` | A06, A02 e entrada já autenticada levam a A07/A08. |
| O Clube | `/clube`, `/clube/membros/[tipo]/[id]` | Escudo de 44×44 px abre A18. A19 volta a A18. |
| A21 | `/notificacoes`, `/admin/notificacoes` | Sino da Home ou de B01. Cada tela retorna ao seu contexto, com o mesmo componente de central. |
| A22 | `/meu-perfil` | Resumo pessoal abre A22. Salvar mantém o usuário na tela. Sair volta a A01. |
| Admin | `/admin`, `/admin/cadastros` | B01 torna-se o destino principal do admin ativo. B02 continua acessível pelo atalho e por endereço direto. |

- Atualizar a decisão de destino do admin em `web/lib/sessao-api.ts` e a guarda do atleta. Conferir A01, login local, callback Google e redirecionamentos diretos no fluxo existente. Atleta pendente segue a A06 e coach mantém o destino de sessão da Change 2. B01 usa `BotaoSair` para o admin sair sem abrir A22.
- Ampliar o matcher do proxy para `/clube`, `/notificacoes` e `/meu-perfil` e seus subcaminhos. No Go, recarregar o papel, status e identificador da sessão, e resolver `category_id` em `athlete_profiles`. Sem perfil/categoria válida, falhar fechado. Reaplicar escopo nas consultas por ID e nas gravações. Usar respostas privadas `Cache-Control: no-store`, origem exigida nas mutações e API pela mesma origem.
- Montar a `BarraInferior` nas áreas funcionais. Manter ordem, rotas e estados ativos da fundação. Cada shell informa a disponibilidade de seus módulos. Na Change 3, Início e Painel navegam normalmente e os destinos de Agenda, Treino(s), Convocações e Cobranças/Financeiro são itens visíveis e sem link. A barra segue `sticky` e o fim do conteúdo permanece rolável inclusive com a área segura do aparelho. Em B02 e nas telas auxiliares, preservar o retorno contextual. O botão “Modo Admin” de A22 fica fora da experiência de atleta por causa do RBAC publicado.

### D2. Home e extensão por módulo

`GET /api/atleta/inicio` devolve a identidade de apresentação e a categoria (`category_id`, `name`, `gender`, `level`). Usar o nível para A07/A08 e o naipe para rótulos. A faixa de frequência do perfil entra com o Change 4, quando houver histórico, e não faz parte dos quatro estados vazios.

A página monta quatro posições estáveis. Cada posição usa um componente próprio em `web/components/inicio/cards/`, com seu estado `empty` inicial. Os módulos futuros são donos do componente e da consulta da sua posição. O componente recebe `empty`, `ready` com o resumo tipado, ou `unavailable` com opção de tentar de novo para erros. Carregamento transitório usa estado de carregamento. A API Go de cada módulo identifica o atleta pela sessão e aplica categoria e titularidade conforme o recurso. Os caminhos da tabela são da interface web e a API de cada domínio pertence ao change correspondente.

| Posição da Home | Origem e elegibilidade | Dados mínimos e ações na integração | Vazio da Change 3 |
| --- | --- | --- | --- |
| Cobranças · 6, no topo dos cards | Cobranças do titular na categoria pertinente, com estados do financeiro | Contagem e total em centavos por estado acionável, com link para `/cobrancas`. Após consulta bem-sucedida, o Change 6 pode mostrar “Tudo em dia” quando não houver pendência. | “Cobranças ainda indisponíveis”. |
| Próximo treino · 4 | Primeiro treino futuro elegível da categoria, com desempate pelo identificador | ID, data/horário, local e resposta do próprio atleta (`pending`, `going`, `absent`). Detalhes em `/treino`. Confirmar, alterar e justificar ausência entram com o módulo de treinos. | “Nenhum treino para mostrar”. |
| Etapa aberta · 5 | Próxima etapa da categoria aberta para disponibilidade e dentro do prazo | ID, título, início, local, prazo e situação de disponibilidade do atleta. Link para `/convocacoes` com a etapa selecionada, conforme a rota definida no Change 5. | “Nenhuma etapa aberta para mostrar”. |
| Agenda · 7 | Próximos eventos acessíveis à categoria e demais itens que o Change 7 publicar para o atleta | Até três itens em ordem cronológica, com tipo, título, data e destino seguro. Link “Ver agenda” em `/agenda`. Eventos do clube podem alcançar todas as categorias quando explicitamente publicados assim. Liga e treinos podem contribuir por seus módulos sem dependência obrigatória na primeira entrega de Agenda. | “Nenhum evento para mostrar”. |

Cada módulo altera o componente da sua posição e os testes correspondentes. Isso permite o trabalho paralelo de 4 com 7 e de 5 com 6 sem acoplar a Home às tabelas futuras. Em todos os cards, instantes são armazenados em UTC e apresentados em `America/Sao_Paulo`.

### D3. Diretório e contato

- `GET /api/atleta/clube/membros` devolve somente os atletas ativos da categoria da sessão e os vínculos de comissão daquela categoria. Ordenar cada seção por nome e ID. A18 usa busca por nome (sem distinção de maiúsculas e acentos) e posição principal ou secundária sobre o elenco retornado. Exibir a categoria atual, sem seletor que consulte outras categorias e sem totais fictícios.
- Usar `category_staff` para vínculos explícitos, com `id`, FK `category_id`, `display_name` e `function_label`. O mesmo profissional pode ter um vínculo em cada categoria que atende. Os registros são provisionados com o elenco real por operação controlada de dados quando o clube fornecer os nomes e funções. Até lá, mostrar a seção vazia. Um vínculo apresenta a função do clube e não atribui o papel de login `coach` ou `admin`.
- `GET /api/atleta/clube/membros/{tipo}/{id}` aceita `atleta` ou `comissao`. Usar projeções próprias por tipo. Para atleta, projetar só ID, nome, categoria, posições, camisa, dia/mês de nascimento e `has_whatsapp_contact`. Para comissão, projetar ID, nome, categoria e função. Consultas a membros inexistentes ou fora do recorte retornam o mesmo 404.
- O link do botão A19 aponta apenas para `GET /api/atleta/clube/membros/atleta/{id}/whatsapp`. Esse destino consulta de novo a visibilidade e a disponibilidade do contato e redireciona para `https://wa.me/<digitos>` em ação explícita, com `no-store` e sem referenciador. O número fica visível no destino externo e tecnicamente no redirecionamento. O app não inclui o telefone na carga da ficha, na listagem ou na URL interna, e não abre a conversa automaticamente. Quando A22 remove o contato, o botão desaparece na próxima leitura e um link interno anterior devolve 404.

### D4. Perfil, integridade e preferências

- `GET /api/atleta/meu-perfil` devolve ao titular seus dados, categoria de leitura e revisão do perfil. `PATCH /api/atleta/meu-perfil` recebe a revisão e os campos editáveis do formulário, sem aceitar ID, papel, status, categoria ou credenciais. Usar lista explícita de campos e tratamento de erro de campo. Validar nome, nascimento como data civil, posição, camisa e normalização E.164 pelas mesmas regras de A04/A03. Permitir limpar telefone, posição secundária e número de camisa.
- Usar `athlete_profiles.contact_phone` para o WhatsApp, com valor inicial copiado de `users.phone` na migração de perfis existentes e na criação de perfis futuros. A22 informa que o contato fica disponível para membros da categoria por meio do botão e permite removê-lo. Editar esse campo preserva o identificador de autenticação. A22 mostra a data de nascimento completa só ao titular.
- Adicionar `profile_revision` à ficha. Salvar dados e preferências em uma transação, com escopo da sessão e precondições de conta ativa e revisão atual. A gravação incrementa a revisão e o conflito responde 409. Separar a revisão da ficha da revisão da análise de cadastro. Exibir feedback de salvamento confirmado e revalidar as leituras após a edição.
- Persistir duas opções por conta na ficha, `push_training_reminders` e `push_league_and_billing`, inicialmente falsas. O Change 4 consome a primeira para lembretes de treino. Changes 5 e 6 consomem a segunda para liga e cobrança. A preferência não concede permissão do navegador e não substitui inscrição por dispositivo. O Change 4 define a inscrição, a entrega de aprovação e os demais critérios do transporte quando implementar Web Push. A21 é independente dessas preferências.

### D5. Caixa de notificações e produtores posteriores

- Em PostgreSQL, `notifications` tem `id`, `recipient_user_id` (FK), `category_id` (FK, opcional para aviso administrativo sem categoria), `type`, `source_event_key`, `resource_id` opcional, `title`, `body`, `created_at` e `read_at` inicialmente nulo. Usar `timestamptz` em UTC. Índice de leitura por destinatário e ordenação `created_at DESC, id DESC`. Garantir unicidade de `(recipient_user_id, type, source_event_key)`. O produtor interno fornece uma chave estável por evento de negócio, inclusive em retries. Repetir um evento preserva o registro e sua leitura. Não há API pública de criação.
- Produtores resolvem destinatários na categoria ou titularidade aplicável. A consulta do atleta exige destinatário e a categoria vigente. A do admin exige sua própria conta ativa. A seleção de B01 não redefine a caixa pessoal do admin. A21 lista avisos do mais recente ao mais antigo, com cursor `(created_at, id)` e contagem de não lidas para todo o escopo, inclusive fora da página. Usar o agrupamento visual da referência quando houver itens. Destino é resolvido por tipo e recurso em rotas internas conhecidas, com a autorização normal do módulo. Um tipo sem destino disponível ainda pode ser lido.
- `GET /api/notificacoes` devolve a página, o cursor seguinte, a referência do item mais recente para leitura em lote e a contagem. `PATCH /api/notificacoes/{id}/ler` marca um item. `PATCH /api/notificacoes/ler-ate` recebe o ID de um aviso próprio da lista como limite superior da ordem `(created_at, id)`. Atualizar apenas registros elegíveis com `read_at` nulo e devolver a contagem atualizada. Após falha ou conflito de visibilidade, recarregar. Atualizar o sino ao abrir/voltar de A21 e ao revalidar a tela. A central inicia vazia sem dados demonstrativos ou geração retroativa pela Change 3.

| Produtor | Tipos reservados | Destinatários e destino |
| --- | --- | --- |
| 4 · Treinos e presença | `training_reminder_24h`, `training_reminder_3h`, `registration_approved` | Lembretes aos atletas da categoria ainda sem resposta, com referência do treino para `/treino`. A aprovação destina-se ao atleta aprovado e leva a `/inicio`. |
| 5 · Ligas e convocação | `league_stage_opened`, `callup_published` | Etapa aberta para a categoria, lista publicada como aviso aos convocados. Referência de etapa/lista e destino em `/convocacoes`. |
| 6 · Financeiro PIX | `charge_created` | Atleta titular da cobrança lançada, com referência e destino em `/cobrancas`. |
| 7 · Agenda | `agenda_event`, `birthday` | Contrato disponível para avisos de eventos e aniversariantes autorizados, com destino em `/agenda` conforme o tipo. Cabe ao Change 7 decidir quando gerar esses avisos e a audiência permitida. |

Os produtores escrevem a caixa pelo serviço interno. Quando um evento de domínio e seu aviso precisarem ser gravados juntos, usar a transação local ou a garantia de repetição com a chave estável. Subscrever e enviar Web Push ficam sob os módulos responsáveis e não alteram `read_at`.

### D6. B01, B02 e contrato de pendências

- B01 exibe as quatro categorias do catálogo em seletor `sticky` no topo, respeitando a ordem publicada e a seleção atual. Guardar apenas `category_id` em `localStorage` com chave por ID de admin na origem. Sincronizar o estado do layout administrativo pela escrita local e pelo evento `storage` nas demais abas. Validar sempre contra o catálogo. Preferência inválida ou ausente usa a primeira categoria. Se o armazenamento estiver indisponível, manter a seleção em memória na aba. Nenhuma seleção local concede acesso adicional.
- `GET /api/admin/painel` devolve as quatro linhas, inclusive zeros, com `category_id`, `name`, `active_athletes`, `pending_registrations` e `pending_total`. Contar no banco pela categoria declarada atual de `athlete_profiles`, juntando apenas contas de atleta com o status aplicável. Obter os totais em uma leitura consistente. O badge exibe `pending_total` quando maior que zero, e o atalho B02 usa `pending_registrations` da categoria selecionada. Atualizar os dados ao entrar, recuperar o foco e após decisões relevantes de B02, inclusive reclassificações. A sincronização entre abas recai sobre a seleção. Os totais são confirmados pela API a cada atualização, sem protocolo de tempo real.
- B02 usa `GET /api/admin/cadastros?status=pending_approval&category_id=<id>` no contexto do painel, preservando a consulta de pendentes sem `category_id` e a área de recusados/recuperação. O Go valida a categoria explicitamente fornecida e combina o filtro com os mesmos critérios de B01. Quando a seleção mudar, cancelar ou descartar respostas tardias da categoria anterior. Preservar condições de revisão e permissões nas decisões B02.
- **Change 3**. `pending_total = pending_registrations`. O painel não consulta tabela nem expõe badge de comprovantes nesta entrega. Presença, adimplência, atalhos e próximos eventos da referência B01 entram à medida que seus módulos chegarem.
- **Change 6**. Acrescentar `pending_receipts` por categoria e expor `pending_total = pending_registrations + pending_receipts`. Contar uma pendência por cobrança na categoria da própria cobrança em `receipt_under_review`, uma vez por cobrança, mesmo que existam tentativas de upload anteriores. Status aberto, pago e recusado ficam de fora. Pré-agrupar as duas fontes em separado antes da soma para evitar multiplicação de linhas. A composição preserva o contrato de `pending_total` e o atalho B02 continua exibindo somente cadastros. Exemplo testável: três cadastros e dois comprovantes em análise na categoria resultam em badge 5 e atalho B02 com 3.

## Risks / Trade-offs

- A troca na seleção de B01 pode deixar uma resposta antiga de B02 em trânsito. Conferir o recorte antes de exibir o resultado.
- A19 usa dados de contato em um destino externo. Limitar o contato àquele caminho autorizado, informar o alcance em A22 e permitir remover o número.
- A comissão depende de dados reais fornecidos pelo clube. Usar estado vazio até provisionar os vínculos de cada categoria.
- Logout, acesso direto e troca de categoria podem acontecer com uma página aberta. Validar a sessão no servidor, proteger respostas privadas e não reaproveitar conteúdo de outra conta.

## Migration Plan

1. Adicionar migrações goose por timestamp UTC único, com `Up` e `Down`, conforme o contrato publicado em `banco-de-dados`. Criar os campos de perfil, copiar telefones de contato e acrescentar as tabelas de comissão e notificações. Preservar `0001_categories.sql` e as migrações publicadas.
2. Validar banco vazio, banco já migrado pela Change 2 com contas locais e Google, integridade do catálogo, leitura do contato após o preenchimento inicial e `down/up` em base descartável. Executar `api migrate up` antes da nova versão e checar status e readiness. Aplicar dados reais da comissão somente quando fornecidos.
3. Em rollback, voltar à versão do aplicativo anterior enquanto o esquema aditivo for compatível. Se a reversão de esquema for necessária, interromper escritas e preservar dados novos de contato, preferências, comissão e avisos antes do `down`, que remove as estruturas introduzidas.

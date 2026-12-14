# Design

## Context

| Área | Ponto de partida | Risco a tratar |
| --- | --- | --- |
| API | `api/internal/httpapi/sessao.go` aplica os guards de atleta e admin, a proteção de origem e as respostas privadas. | Um filtro enviado pelo navegador não pode ampliar o acesso. |
| Ligas e treinos | `ligas.Servico.AgendaDoAtleta` já alimenta `GET /api/atleta/agenda` com `inicio`, `fim` e `etapas`. `treinos.Servico.ListarDoAtleta` consulta sessões por data civil. | O endpoint de ligas é um contrato já entregue. A Agenda precisa combinar origens sem expor dados de participação. |
| Banco, elenco e avisos | `athlete_profiles.birth_date` é um `date` editável em A22. `notificacoes.Publicar` aceita o executor da transação e a Central filtra pela categoria atual do destinatário. | Reduzir o nascimento a dia e mês na consulta e manter alterações e avisos consistentes. |
| Web | `PaginaInicio` já monta `CardDaAgenda` em estado vazio. `BarraInferior` conhece `/agenda` e `/admin/agenda`. O seletor de B01 compartilha a categoria entre abas. | As novas rotas precisam usar os layouts protegidos e mostrar separadamente falha e ausência de dados. |

## Goals / Non-Goals

**Goals**

- Reutilizar as fontes de treinos, ligas e perfis para exibir dados atuais com o recorte aprovado.
- Garantir publicação repetível em caso de falha de rede, controle de concorrência e avisos consistentes com o estado persistido.

**Non-Goals**

- Materializar cópias de treinos, ligas ou aniversários. A agenda do atleta é uma projeção de leitura e a única escrita de eventos pertence ao B08.

## Decisions

### 1. Persistência, publicação e recorrência

Criar `club_events` com UUID por ocorrência, `category_id` como FK para o catálogo, tipo, título, local, descrição, `starts_at` em `timestamptz`, revisão e instante de cancelamento. `category_id` nulo representa audiência geral no banco. O contrato de escrita exige `category_id` válido ou a opção explícita `all`. Indexar a leitura por categoria e início. Uma tabela de pedidos de publicação guarda a chave de idempotência por admin, a impressão dos dados normalizados e o identificador que vincula as ocorrências ao pedido, seguindo a criação de sessões em B03. A mesma chave com conteúdo diferente retorna conflito.

A API interpreta a data e a hora informadas no horário civil do clube. A publicação semanal gera até 52 ocorrências, contando a primeira, e avança sete dias civis até a data final inclusiva. Todas as ocorrências e a reserva da chave são inseridas na mesma transação. Materializar as datas na publicação permite consultar o calendário e tratar exceções por ocorrência com operações comuns. Cada ocorrência conserva a audiência publicada. Um cancelamento fica visível no admin e encerra as alterações daquela ocorrência.

### 2. Acesso e rotas

Em `api/internal/agenda`, implementar a leitura de eventos e aniversários e as mutações de B08. Em `api/internal/httpapi`, registrar as rotas com o middleware privado, sessão revogável, guard de papel e proteção de origem nas mutações. A leitura de atleta usa a categoria aprovada da sessão para eventos, treinos e etapas. A leitura de aniversários autoriza a sessão de atleta ativo e usa a audiência de todo o elenco ativo. O admin informa a categoria do catálogo para listar e publica para o recorte escolhido no formulário. Revalidar papel, status e versão de sessão no domínio junto das leituras e mutações, conforme os serviços existentes.

| Rotas propostas | Contrato |
| --- | --- |
| `GET /api/atleta/agenda/itens?mes=AAAA-MM` | Lista mensal unificada e metadados do mês civil. Sem `mes`, usa o mês corrente no servidor. Entrada inválida retorna 400. |
| `GET /api/atleta/agenda/proximos` | Até três atividades futuras, com tipo, UUID, título, início, local e destino interno. |
| `GET /api/atleta/agenda/eventos/{id}` | Detalhe de evento vigente. Evento inexistente, cancelado ou fora do recorte retorna o mesmo 404. |
| `GET /api/atleta/agenda/aniversarios` | Mês e dia de referência do clube com a lista do mês corrente. Cada entrada contém apenas `nome`, `dia` e `mes`. |
| `GET` e `POST /api/admin/agenda/eventos` | Listagem por `category_id` e publicação com chave de idempotência. |
| `GET` e `PATCH /api/admin/agenda/eventos/{id}` e `POST /api/admin/agenda/eventos/{id}/cancelamento` | Detalhe, edição e cancelamento. Mutações exigem a revisão exibida no formulário. |

### 3. Projeções do calendário e da Home

O agregador monta a janela mensal a partir da meia-noite do primeiro dia até a meia-noite do primeiro dia do mês seguinte em `America/Sao_Paulo`. As fontes recebem instantes com limite final exclusivo e devolvem apenas os campos do calendário. A listagem da Home usa o mesmo recorte com início estritamente futuro relativo ao relógio da API e `LIMIT 3` em cada origem antes de combinar os resultados. A ordenação final usa início, origem e UUID para desempatar. A chave da interface combina origem e UUID.

Reutilizar os filtros de liga e treino em projeções enxutas nos módulos proprietários. Compor as três origens sob a mesma visão de leitura e categoria autorizada para que uma reclassificação concorrente não misture categorias. Preservar `GET /api/atleta/agenda` da liga, incluindo resposta, parâmetros e erros, e manter as consultas de presença e disponibilidade. Se uma fonte necessária falhar, devolver falha da consulta para que A09 e o card ofereçam nova tentativa.

Resolver destinos por origem no servidor a partir de UUIDs válidos. Eventos próprios abrem `/agenda?evento=<uuid>`, treinos abrem `/treino?treino=<uuid>` e etapas abrem `/convocacoes?etapa=<uuid>`. Ao abrir um evento direto, a web usa o detalhe autorizado e sincroniza o mês ao início da ocorrência. A Home preserva o componente `CardDaAgenda` e revalida a consulta ao voltar para a tela. Aniversários ficam na sua aba.

### 4. Aniversários sem data de nascimento completa

Projetar dia e mês no banco a partir de `athlete_profiles.birth_date`. Filtrar por mês civil corrente e pelas contas `role = 'athlete'` e `status = 'active'`. Consultar o perfil atual a cada revalidação e ordenar por dia, nome e ID interno para empates. O ID serve apenas à ordenação. O destaque em A10 compara os números do dia e do mês com a referência entregue pela API. Um nascimento em 29 de fevereiro continua nessa data todos os anos.

### 5. Avisos transacionais na A21

Serializar a mutação por ocorrência e conferir a revisão em transação. Alterações efetivas e cancelamentos persistem os avisos `agenda_event` via `notificacoes.Publicar` na transação da ocorrência. Usar uma chave estável com ID da ocorrência, revisão resultante e ação. Uma gravação sem mudanças mantém a revisão. Para audiência geral, gravar um aviso por atleta ativo com a categoria atual de cada destinatário, pois as consultas da A21 aplicam esse recorte. O texto distingue alteração de cancelamento e o destino é `/agenda`, inclusive quando a ocorrência deixou de estar disponível. A criação, inclusive a recorrente, termina após persistir o pedido e suas ocorrências.

### 6. Navegação e estados

Ativar `/agenda` e `/admin/agenda` nos layouts vigentes. A09 abre calendário e lista sincronizados com o mês selecionado. A10 usa `/agenda/aniversarios` com a mesma navegação e estados próprios. B01 e a barra do admin levam à gestão, que usa a seleção compartilhada da categoria. O formulário B08 mostra o recorte ativo, a opção explícita de todas as categorias e a data final quando há repetição. Reutilizar os componentes do projeto para carregamento, erro, sucesso e confirmação de cancelamento. Na A10, aplicar o destaque de hoje com os campos autorizados pelo spec.

## Risks / Trade-offs

- Virada do mês com navegador em outro fuso → calcular limites e referência de hoje no horário civil do clube e testar meia-noite e fevereiro.
- Reenvio ou mutação simultânea → chave de publicação, revisão por ocorrência e avisos na mesma transação.
- Aviso de categoria anterior → registrar a categoria de cada destinatário e preservar a leitura com recorte da A21.
- Projeção agregada indisponível → mostrar erro recuperável na Agenda e no seu card, isolado dos demais cards.

## Migration Plan

Adicionar migração Goose por timestamp com as tabelas da Agenda e seus índices. Aplicar antes da API da change e publicar a web depois que os novos endpoints estiverem disponíveis. A consulta de aniversários passa a ler os perfis existentes assim que a rota entra no ar. Para reverter a aplicação, restaurar primeiro as versões anteriores da web e da API. A reversão da migração remove as tabelas próprias da Agenda e deve ser precedida de cópia dos eventos publicados. A Central preserva os avisos já gravados e a versão anterior os apresenta sem o destino da Agenda.

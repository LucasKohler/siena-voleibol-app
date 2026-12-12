# Design

## Context

As guardas de atleta e admin estão em `api/internal/httpapi/sessao.go` e `web/lib/guarda-atleta.ts`. A Home já possui `web/components/inicio/cards/card-da-etapa-aberta.tsx`. A central persiste eventos por destinatário em `api/internal/notificacoes/`, enquanto o dreno hoje distingue treinos de boas-vindas em `api/internal/treinos/lembretes.go`. A Change 5 depende da base arquivada de treinos e presença.

## Goals / Non-Goals

**Goals:** Entregar B04, A15/A17, B05, A16, Home e avisos com autorização por categoria e operações consistentes sob concorrência.

**Non-Goals:** Cobranças, rascunho de seleção persistido, lembrete avulso por atleta e interface da agenda.

## Decisions

1. **Banco e ciclo.** Migração goose com timestamp, ordenada depois das migrações de produção da Change 4. Tabelas `league_stages`, `stage_availabilities`, `league_stage_position_slots` e `call_ups`. A etapa tem UUID, categoria, liga, título, início, local, prazo de disponibilidade, previsão de publicação, estado, revisão e timestamps de publicação/cancelamento. Chaves estrangeiras, unicidade por etapa e atleta nas duas tabelas de participação, vagas não negativas, grupos válidos e ordem cronológica com prazo antes do evento e previsão entre prazo e início. Use os grupos estáveis `setter`, `outside_hitter`, `middle_blocker`, `opposite`, `libero` e `unassigned`. Cada etapa define as vagas de todos os grupos. Armazene o grupo da convocação no momento da publicação. Inclua índices para consultar próximos eventos e encerrar etapas vencidas.
2. **Prazo e disputa.** Horário oficial da API. Reaproveitar o agendamento periódico da API para persistir `closed_waiting_list`, com atualização condicional. Consultas e mutações consideram o encerramento efetivo desde o instante-limite, inclusive com o job atrasado. Alterações do atleta usam revisão otimista. A publicação trava a etapa em transação, revalida elegibilidade, categoria, disponibilidade e vagas, grava lista e estado uma vez e registra os eventos atomicamente. Alterações/cancelamento serializam no mesmo agregado. Uma mudança de logística não reabre prazo nem muda a lista. Vagas e prazo só podem mudar enquanto a etapa ainda estiver aberta. A previsão pode mudar até a publicação, obedecendo à ordem cronológica.
3. **Posição.** Normalizar os nomes masculino e feminino do catálogo. Se a posição principal estiver vazia, usar a secundária. Posição efetiva vazia ou não reconhecida cai em `unassigned` (“Sem posição”). B05 mostra o grupo e suas vagas antes de publicar.
4. **Leitura e telas.** B04 e B05 usam o seletor existente de categoria e guardas de admin. Rotas propostas `/admin/etapas` e `/admin/convocacoes`. O atleta usa `/convocacoes?etapa=<uuid>` e a API deriva a categoria da sessão. A lista de etapas da própria categoria permite selecionar as elegíveis. Sem resposta e com prazo aberto, A15. Com resposta ou após o prazo, A17 com previsão. Lista publicada, A16 para toda a categoria com indicação pessoal de convocação. Cancelamento tem estado explícito e preserva o histórico. A Home escolhe a etapa futura aberta de início mais próximo, desempata por UUID e mostra prazo, local e resposta do titular. Reaproveitar componentes existentes e conferir os cinco protótipos.
5. **Eventos.** Usar `league_stage_opened`, `callup_published`, `league_stage_updated` e `league_stage_cancelled`. Cada aviso usa etapa e identidade estável do evento, incluindo revisão para atualizações independentes. Abertura, mudanças de data, horário ou local e cancelamento alcançam a categoria. Na publicação o aviso e o push vão aos convocados. Revalidar titular ativo, categoria atual, estado relevante da etapa e preferência de liga/cobranças antes do push. A21 independe do opt-in. A fila precisa de origem de liga explícita para evitar enviar boas-vindas por engano. Reutilizar dedupe, inscrição VAPID e tratamento de envio incerto. Service worker valida UUID e abre destino interno autorizado; payload inválido segue fallback seguro.
6. **Agenda.** O módulo de liga fornece leitura por categoria e intervalo de início, retornando UUID, liga, título, data/hora e local das etapas não canceladas, com autorização derivada da sessão. A Change 7 usa essa projeção e o destino canônico da etapa, sem depender dos dados de disponibilidade ou da lista.

## Risks / Trade-offs

- A corrida entre prazo, resposta, publicação e cancelamento exige relógio controlado em testes e serialização na etapa em produção.
- A fila compartilhada precisa de testes de regressão para treinos e boas-vindas. Notificações externas ficam fora da transação, e a fila durável guarda a intenção de envio.
- O protótipo exibe taxa, rascunho e ações avulsas. As telas desta change seguem o fluxo aprovado e os estados do delta.
- Validar com PostgreSQL obrigatório, migrações em banco vazio e atualizado, rollback e timestamps fora de ordem. Usar referências mobile e desktop para verificar navegação e estados das telas.

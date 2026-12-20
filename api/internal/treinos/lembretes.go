package treinos

// Ciclo de lembretes de treino, disparo manual e fila durável de push (D4).
//
// A decisão transacional (fase consumida, aviso de A21 e itens da fila) fica
// separada da chamada HTTP ao provedor: o dreno reserva um item por vez com
// bloqueio de linha, grava a tentativa e só então chama o transporte. A leitura
// efetiva do destino, no próprio serviço de push, revalida o item sending e
// recalcula o TTL com o início vigente. Um envio cuja confirmação se perdeu
// vira uncertain e nunca é reenviado automaticamente.
//
// ExecutarCiclo recebe o relógio da passagem para os testes congelados. A
// produção usa ExecutarCicloAoVivo, que lê o relógio de novo depois de cada
// bloqueio e antes de cada reserva, envio e finalização.

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

// Fases do lembrete. A fase manual não tem janela automática: ela é a vaga
// única do disparo manual de B03.
const (
	FaseLembrete24h    = "24h"
	FaseLembrete5h     = "5h"
	FaseLembreteManual = "manual"
)

var (
	// ErrLembreteJaUsado indica que a vaga manual do treino já foi consumida.
	ErrLembreteJaUsado = errors.New("lembrete manual já consumido")
	// ErrSemDestinatarios indica que nenhum pendente tem opt-in e inscrição
	// ativa. A tentativa não consome a vaga manual.
	ErrSemDestinatarios = errors.New("sem destinatários elegíveis para o lembrete")
)

const (
	// prazoDaResposta é a antecedência mínima para aceitar resposta e enviar
	// qualquer lembrete de treino.
	prazoDaResposta = 3 * time.Hour
	// janelaDoLembrete24h e janelaDoLembrete5h delimitam as fases automáticas.
	janelaDoLembrete24h = 24 * time.Hour
	janelaDoLembrete5h  = 5 * time.Hour
	// loteDoDreno limita os itens reservados por passagem.
	loteDoDreno = 100
)

// JanelaDoLembrete devolve [de, ate) da fase automática. A fase manual não tem
// janela automática.
func JanelaDoLembrete(inicio time.Time, fase string) (de, ate time.Time, ok bool) {
	switch fase {
	case FaseLembrete24h:
		return inicio.Add(-janelaDoLembrete24h), inicio.Add(-janelaDoLembrete5h), true
	case FaseLembrete5h:
		return inicio.Add(-janelaDoLembrete5h), inicio.Add(-prazoDaResposta), true
	default:
		return time.Time{}, time.Time{}, false
	}
}

// TTLDoLembrete devolve o TTL de envio: o que ocorrer antes entre a expiração
// da fase e o prazo de resposta. Só é válido com agora dentro da janela e TTL
// positivo; a fase manual usa o prazo de resposta.
func TTLDoLembrete(inicio, agora time.Time, fase string) (time.Duration, bool) {
	if fase == FaseLembreteManual {
		expira := inicio.Add(-prazoDaResposta)
		if !agora.Before(expira) {
			return 0, false
		}
		return expira.Sub(agora), true
	}

	de, ate, ok := JanelaDoLembrete(inicio, fase)
	if !ok || agora.Before(de) || !agora.Before(ate) {
		return 0, false
	}
	ttl := ate.Sub(agora)
	if ttl <= 0 {
		return 0, false
	}
	return ttl, true
}

// ResumoDoCiclo agrega o resultado de uma passagem para log e métrica, sem
// qualquer dado de inscrição.
type ResumoDoCiclo struct {
	Fases          int
	Avisos         int
	Entregas       int
	Enviados       int
	Falhas         int
	Indeterminados int
}

// EnviadorDeLembretes é o transporte revalidado usado pelo dreno. O
// push.Servico o implementa e exige a geração esperada da fila na leitura que
// carrega o destino.
type EnviadorDeLembretes interface {
	Enviar(ctx context.Context, inscricaoID string, mensagem push.Mensagem, ttl time.Duration) push.Resultado
}

// ExecutorDeLembretes seleciona fases, publica avisos e drena a fila durável
// sobre o pool compartilhado pelas réplicas da API.
type ExecutorDeLembretes struct {
	pool     *pgxpool.Pool
	enviador EnviadorDeLembretes
}

// NovoExecutorDeLembretes monta o executor sobre o pool e o transporte
// revalidado.
func NovoExecutorDeLembretes(pool *pgxpool.Pool, enviador EnviadorDeLembretes) *ExecutorDeLembretes {
	return &ExecutorDeLembretes{pool: pool, enviador: enviador}
}

// ExecutarCiclo roda uma passagem com o relógio fixo recebido. É determinístico
// para os testes congelados: todos os passos usam o mesmo instante, como se a
// passagem fosse instantânea.
func (e *ExecutorDeLembretes) ExecutarCiclo(ctx context.Context, agora time.Time) (ResumoDoCiclo, error) {
	instante := agora.UTC()
	return e.executarCiclo(ctx, func() time.Time { return instante })
}

// ExecutarCicloAoVivo roda uma passagem com o relógio do processo. Cada decisão
// relê o relógio: a fase depois do lock, a reserva antes de gravar a tentativa,
// o envio antes de montar a mensagem e a finalização antes de gravar sent_at.
// Uma passagem longa não envelhece os itens do lote antes da chamada.
func (e *ExecutorDeLembretes) ExecutarCicloAoVivo(ctx context.Context) (ResumoDoCiclo, error) {
	return e.executarCiclo(ctx, func() time.Time { return time.Now().UTC() })
}

// executarCiclo compartilha seleção, reserva, envio e confirmação entre o
// relógio fixo dos testes e o relógio vivo da produção.
func (e *ExecutorDeLembretes) executarCiclo(ctx context.Context, relogio func() time.Time) (ResumoDoCiclo, error) {
	var resumo ResumoDoCiclo
	if e == nil || e.pool == nil {
		return resumo, errors.New("executor de lembretes sem banco")
	}
	if ctx.Err() != nil {
		return resumo, ctx.Err()
	}

	if err := e.recuperarReservasPerdidas(ctx, relogio, &resumo); err != nil {
		return resumo, err
	}
	if err := e.processarFases(ctx, relogio, &resumo); err != nil {
		return resumo, err
	}
	if err := e.drenarFila(ctx, relogio, &resumo); err != nil {
		return resumo, err
	}
	return resumo, nil
}

// faseAutomaticaDevida devolve a fase cuja janela contém agora. A de 24h vai
// de início−24h até antes de início−5h; a de 5h vai de início−5h até antes de
// início−3h. Depois do prazo nenhuma fase automática é devida.
func faseAutomaticaDevida(inicio, agora time.Time) (string, bool) {
	if !agora.Before(inicio.Add(-prazoDaResposta)) {
		return "", false
	}
	if !agora.Before(inicio.Add(-janelaDoLembrete24h)) && agora.Before(inicio.Add(-janelaDoLembrete5h)) {
		return FaseLembrete24h, true
	}
	if !agora.Before(inicio.Add(-janelaDoLembrete5h)) && agora.Before(inicio.Add(-prazoDaResposta)) {
		return FaseLembrete5h, true
	}
	return "", false
}

// processarFases trava os treinos candidatos em uma transação, relê o início
// vigente e o relógio depois do bloqueio e, para cada fase ainda não consumida,
// publica os avisos de A21 e registra os itens da fila para os pendentes
// elegíveis. Duas réplicas concorrentes não duplicam fase, aviso nem entrega: o
// bloqueio SKIP LOCKED separa as linhas e a restrição única da fase decide a
// corrida.
func (e *ExecutorDeLembretes) processarFases(ctx context.Context, relogio func() time.Time, resumo *ResumoDoCiclo) error {
	transacao, err := e.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("abrir a seleção de lembretes: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	agoraDaSelecao := relogio().UTC()
	linhas, err := transacao.Query(ctx, `
SELECT t.id::text, t.category_id, t.starts_at
FROM training_sessions t
WHERE t.starts_at > $1::timestamptz + interval '3 hours'
  AND t.starts_at <= $1::timestamptz + interval '24 hours'
ORDER BY t.starts_at, t.id
FOR UPDATE SKIP LOCKED`, agoraDaSelecao)
	if err != nil {
		return fmt.Errorf("selecionar os treinos com lembrete devido: %w", err)
	}

	type treinoDevido struct {
		id        string
		categoria string
		inicio    time.Time
	}
	candidatos := make([]treinoDevido, 0)
	for linhas.Next() {
		var candidato treinoDevido
		if err := linhas.Scan(&candidato.id, &candidato.categoria, &candidato.inicio); err != nil {
			linhas.Close()
			return fmt.Errorf("ler o treino com lembrete devido: %w", err)
		}
		candidatos = append(candidatos, candidato)
	}
	if err := linhas.Err(); err != nil {
		linhas.Close()
		return fmt.Errorf("percorrer os treinos com lembrete devido: %w", err)
	}
	linhas.Close()

	for _, candidato := range candidatos {
		// O relógio é relido depois do lock do treino: uma passagem longa não
		// decide a fase com o instante em que o lote foi selecionado.
		agora := relogio().UTC()
		fase, devida := faseAutomaticaDevida(candidato.inicio, agora)
		if !devida {
			continue
		}

		var faseID string
		err := transacao.QueryRow(ctx, `
INSERT INTO training_reminder_phases (training_id, phase)
VALUES ($1::uuid, $2)
ON CONFLICT (training_id, phase) DO NOTHING
RETURNING id::text`, candidato.id, fase).Scan(&faseID)
		if errors.Is(err, pgx.ErrNoRows) {
			// Outra passagem já consumiu esta fase para a sessão.
			continue
		}
		if err != nil {
			return fmt.Errorf("registrar a fase do lembrete: %w", err)
		}
		resumo.Fases++

		chave := candidato.id + ":" + fase
		tipo := tipoDoLembrete(fase)
		titulo, corpo := conteudoDoLembrete(fase)

		destinatarios, err := destinatariosPendentes(ctx, transacao, candidato.id)
		if err != nil {
			return err
		}
		for _, destinatario := range destinatarios {
			aviso := notificacoes.NovoAviso{
				DestinatarioID: destinatario,
				CategoriaID:    &candidato.categoria,
				Tipo:           tipo,
				ChaveEvento:    chave,
				RecursoID:      &candidato.id,
				Titulo:         titulo,
				Corpo:          corpo,
				CriadoEm:       agora,
			}
			if err := notificacoes.Publicar(ctx, transacao, aviso); err != nil {
				return err
			}
			resumo.Avisos++
		}

		entregas, err := enfileirarEntregasDoTreino(ctx, transacao, candidato.id, chave, fase)
		if err != nil {
			return err
		}
		resumo.Entregas += entregas
	}

	if err := transacao.Commit(ctx); err != nil {
		return fmt.Errorf("confirmar a seleção de lembretes: %w", err)
	}
	return nil
}

// destinatariosPendentes devolve os atletas ativos da categoria que ainda não
// responderam. É a mesma leitura usada pelo aviso e pela fila, então um atleta
// que respondeu entre as duas consultas não recebe metade do lembrete.
func destinatariosPendentes(ctx context.Context, leitor leitorSQL, treinoID string) ([]string, error) {
	linhas, err := leitor.Query(ctx, `
SELECT u.id::text
FROM training_sessions t
JOIN athlete_profiles p ON p.category_id = t.category_id
JOIN users u ON u.id = p.user_id
LEFT JOIN training_attendance a ON a.training_id = t.id AND a.athlete_id = u.id
WHERE t.id = $1::uuid
  AND u.role = 'athlete'
  AND u.status = 'active'
  AND COALESCE(a.status, 'pending') = 'pending'
ORDER BY u.id`, treinoID)
	if err != nil {
		return nil, fmt.Errorf("selecionar os destinatários do lembrete: %w", err)
	}
	defer linhas.Close()

	destinatarios := make([]string, 0)
	for linhas.Next() {
		var destinatario string
		if err := linhas.Scan(&destinatario); err != nil {
			return nil, fmt.Errorf("ler o destinatário do lembrete: %w", err)
		}
		destinatarios = append(destinatarios, destinatario)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("percorrer os destinatários do lembrete: %w", err)
	}
	return destinatarios, nil
}

// enfileirarEntregasDoTreino grava um item por inscrição ativa de um pendente
// com a preferência de treinos ligada. A revisão da inscrição é capturada no
// evento e a chave estável impede duplicar o item na retomada.
func enfileirarEntregasDoTreino(ctx context.Context, transacao pgx.Tx, treinoID, chave, fase string) (int, error) {
	tag, err := transacao.Exec(ctx, `
INSERT INTO push_deliveries (
  source_event_key, subscription_id, training_id, phase, subscription_revision
)
SELECT $2, s.id, t.id, $3, s.revision
FROM training_sessions t
JOIN athlete_profiles p ON p.category_id = t.category_id
JOIN users u ON u.id = p.user_id
JOIN push_subscriptions s ON s.user_id = u.id AND s.status = 'active'
LEFT JOIN training_attendance a ON a.training_id = t.id AND a.athlete_id = u.id
WHERE t.id = $1::uuid
  AND u.role = 'athlete'
  AND u.status = 'active'
  AND p.push_training_reminders
  AND COALESCE(a.status, 'pending') = 'pending'
ON CONFLICT (source_event_key, subscription_id) DO NOTHING`, treinoID, chave, fase)
	if err != nil {
		return 0, fmt.Errorf("enfileirar as entregas do lembrete: %w", err)
	}
	return int(tag.RowsAffected()), nil
}

// conteudoDoLembrete é o texto do aviso interno. Não carrega justificativa,
// contato nem qualquer dado de cadastro.
func conteudoDoLembrete(fase string) (titulo, corpo string) {
	switch fase {
	case FaseLembrete5h:
		return "Treino em 5 horas", "Você ainda não confirmou presença. A resposta fecha 3 horas antes do treino."
	default:
		return "Treino amanhã", "Você ainda não confirmou presença. A resposta fecha 3 horas antes do treino."
	}
}

// tipoDoAvisoDeLiga traduz a chave estável do evento de liga para o tipo do
// payload: a chave começa com o tipo ("<tipo>:<etapa>" e, nas atualizações,
// "<tipo>:<etapa>:<revisão>"). Qualquer outro prefixo não é um aviso de liga
// que o dreno possa afirmar, e o item falha sem sair como boas-vindas.
func tipoDoAvisoDeLiga(chaveEvento string) string {
	tipo, _, achou := strings.Cut(chaveEvento, ":")
	if !achou {
		return ""
	}
	switch tipo {
	case push.TipoEtapaAberta, push.TipoEtapaAtualizada, push.TipoEtapaCancelada, push.TipoConvocacaoPublicada:
		return tipo
	default:
		return ""
	}
}

// tipoDoLembrete traduz a fase para o tipo fechado do payload de push.
func tipoDoLembrete(fase string) string {
	switch fase {
	case FaseLembrete5h:
		return push.TipoLembrete5h
	case FaseLembreteManual:
		return push.TipoLembreteManual
	default:
		return push.TipoLembrete24h
	}
}

// recuperarReservasPerdidas transforma em uncertain os itens que ficaram em
// sending além do limite da reserva. A confirmação do provedor pode ter se
// perdido no reinício, então o item não volta para a fila.
func (e *ExecutorDeLembretes) recuperarReservasPerdidas(ctx context.Context, relogio func() time.Time, resumo *ResumoDoCiclo) error {
	agora := relogio().UTC()
	tag, err := e.pool.Exec(ctx, `
UPDATE push_deliveries
SET status = 'uncertain'
WHERE status = 'sending'
  AND last_attempt_at IS NOT NULL
  AND last_attempt_at < $1::timestamptz - interval '5 minutes'`, agora)
	if err != nil {
		return fmt.Errorf("recuperar as reservas perdidas da fila: %w", err)
	}
	resumo.Indeterminados += int(tag.RowsAffected())
	return nil
}

// entregaReservada é o item já marcado como sending, com a inscrição e a origem
// capturadas quando o evento foi criado: o treino com a sua fase, a etapa de
// liga com a chave do evento, ou nenhuma origem nas boas-vindas.
type entregaReservada struct {
	id          string
	inscricaoID string
	treinoID    string
	fase        string
	etapaID     string
	evento      string
}

// drenarFila reserva e processa um item por vez, até o limite da passagem. Cada
// reserva é uma instrução própria, confirmada antes da rede: o restante do lote
// não fica sending enquanto a primeira chamada demora. Se outra réplica detém
// todos os pendentes no instante da reserva, a passagem termina e os itens
// ficam para o próximo ciclo.
func (e *ExecutorDeLembretes) drenarFila(ctx context.Context, relogio func() time.Time, resumo *ResumoDoCiclo) error {
	for range loteDoDreno {
		entrega, reservada, err := e.reservarEntrega(ctx, relogio().UTC())
		if err != nil {
			return err
		}
		if !reservada {
			return nil
		}
		if err := e.processarEntrega(ctx, relogio, entrega, resumo); err != nil {
			return err
		}
	}
	return nil
}

// reservarEntrega marca um único item pendente como sending, com a tentativa e
// o instante gravados antes de qualquer chamada externa. O SKIP LOCKED permite
// que outra réplica reserve os demais sem esperar. A instrução é autocommit,
// então a reserva já está durável quando o transporte é chamado.
func (e *ExecutorDeLembretes) reservarEntrega(ctx context.Context, agora time.Time) (entregaReservada, bool, error) {
	var entrega entregaReservada
	err := e.pool.QueryRow(ctx, `
UPDATE push_deliveries d
SET status = 'sending',
    attempts = d.attempts + 1,
    last_attempt_at = $1::timestamptz
WHERE d.id = (
  SELECT id
  FROM push_deliveries
  WHERE status = 'pending'
  ORDER BY created_at, id
  LIMIT 1
  FOR UPDATE SKIP LOCKED
)
RETURNING d.id::text,
          d.subscription_id::text,
          COALESCE(d.training_id::text, ''),
          COALESCE(d.phase, ''),
          COALESCE(d.league_stage_id::text, ''),
          d.source_event_key`, agora).Scan(
		&entrega.id,
		&entrega.inscricaoID,
		&entrega.treinoID,
		&entrega.fase,
		&entrega.etapaID,
		&entrega.evento,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return entregaReservada{}, false, nil
	}
	if err != nil {
		return entregaReservada{}, false, fmt.Errorf("reservar a entrega de push: %w", err)
	}
	return entrega, true, nil
}

// processarEntrega monta a mensagem com o instante da tentativa e chama o
// transporte revalidado. O serviço de push relê a fila e todos os critérios do
// evento na query que carrega o destino; o TTL é recalculado lá, com o início
// vigente. Um resultado indeterminado vira uncertain e não é reenviado.
func (e *ExecutorDeLembretes) processarEntrega(ctx context.Context, relogio func() time.Time, entrega entregaReservada, resumo *ResumoDoCiclo) error {
	var mensagem push.Mensagem
	if entrega.treinoID != "" && entrega.etapaID != "" {
		// Origens misturadas não saem como nenhuma das duas: a fila de liga é
		// exclusiva do treino e das boas-vindas.
		return e.registrarDesfecho(ctx, relogio, entrega.id, "failed", resumo)
	}
	if entrega.treinoID != "" {
		fase := entrega.fase
		if fase != FaseLembrete24h && fase != FaseLembrete5h && fase != FaseLembreteManual {
			return e.registrarDesfecho(ctx, relogio, entrega.id, "failed", resumo)
		}
		mensagem = push.Mensagem{Tipo: tipoDoLembrete(fase), TreinoID: entrega.treinoID}
	} else if entrega.etapaID != "" {
		tipo := tipoDoAvisoDeLiga(entrega.evento)
		if tipo == "" {
			return e.registrarDesfecho(ctx, relogio, entrega.id, "failed", resumo)
		}
		mensagem = push.Mensagem{Tipo: tipo, EtapaID: entrega.etapaID}
	} else {
		mensagem = push.Mensagem{Tipo: push.TipoAprovacao}
	}
	mensagem.EntregaID = entrega.id
	mensagem.InstanteDaTentativa = relogio().UTC()

	if e.enviador == nil {
		return e.registrarDesfecho(ctx, relogio, entrega.id, "failed", resumo)
	}
	// O TTL é calculado na leitura efetiva do destino; o argumento não é usado
	// quando a mensagem traz a entrega da fila.
	resultado := e.enviador.Enviar(ctx, entrega.inscricaoID, mensagem, 0)
	switch {
	case resultado.Indeterminado:
		return e.registrarDesfecho(ctx, relogio, entrega.id, "uncertain", resumo)
	case resultado.Erro == nil:
		return e.registrarDesfecho(ctx, relogio, entrega.id, "sent", resumo)
	default:
		return e.registrarDesfecho(ctx, relogio, entrega.id, "failed", resumo)
	}
}

// registrarDesfecho grava o estado final do item com o relógio da finalização e
// conta o resultado agregado. Se outra passagem já recuperou a reserva como
// incerta, a atualização não casa e o resultado não entra no resumo.
func (e *ExecutorDeLembretes) registrarDesfecho(ctx context.Context, relogio func() time.Time, entregaID, status string, resumo *ResumoDoCiclo) error {
	agora := relogio().UTC()
	tag, err := e.pool.Exec(ctx, `
UPDATE push_deliveries
SET status = $2,
    sent_at = CASE WHEN $2 = 'sent' THEN $3::timestamptz ELSE sent_at END
WHERE id = $1::uuid
  AND status = 'sending'`, entregaID, status, agora)
	if err != nil {
		return fmt.Errorf("gravar o desfecho da entrega: %w", err)
	}
	if tag.RowsAffected() == 0 {
		// Outra passagem já recuperou a reserva; o resultado não entra no
		// resumo desta réplica.
		return nil
	}
	switch status {
	case "sent":
		resumo.Enviados++
	case "uncertain":
		resumo.Indeterminados++
	default:
		resumo.Falhas++
	}
	return nil
}

// AgendarLembreteManual consome a vaga manual do treino e agenda somente push
// para os pendentes da categoria com opt-in e inscrição ativa. A vaga é a fase
// manual em training_reminder_phases: pedidos concorrentes só confirmam um.
// A sessão é travada antes da revalidação da conta do admin, que fica em FOR
// SHARE contra revogação concorrente até o commit. Não publica aviso novo em
// A21. Devolve a quantidade de atletas contemplados, não de aparelhos.
func (s *Servico) AgendarLembreteManual(ctx context.Context, usuarioID string, versaoDaSessao int, treinoID, categoria string) (int, error) {
	if !idDeTreinoValido(treinoID) {
		return 0, ErrNaoEncontrado
	}
	categoria = strings.TrimSpace(categoria)
	if categoria == "" {
		return 0, ErrValidacao
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return 0, fmt.Errorf("abrir a transação do lembrete manual: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	// O lock da sessão serializa com a edição administrativa do horário e com
	// outro disparo manual do mesmo treino. A categoria e o início vigentes são
	// relidos depois do bloqueio; a conta do admin é revalidada em seguida, com
	// FOR SHARE, e permanece travada até o commit.
	var (
		categoriaDoTreino string
		inicio            time.Time
	)
	err = transacao.QueryRow(ctx, `
SELECT category_id, starts_at
FROM training_sessions
WHERE id = $1::uuid
FOR UPDATE`, treinoID).Scan(&categoriaDoTreino, &inicio)
	if errors.Is(err, pgx.ErrNoRows) {
		// Mesmo sem a linha alvo, a conta é revalidada depois da tentativa
		// de lock do treino: sessão revogada continua respondendo 401 e a
		// ordem treino→conta permanece preservada.
		if err := validarAdminComBloqueio(ctx, transacao, usuarioID, versaoDaSessao); err != nil {
			return 0, err
		}
		return 0, ErrNaoEncontrado
	}
	if err != nil {
		return 0, fmt.Errorf("travar a sessão do lembrete manual: %w", err)
	}
	if err := validarAdminComBloqueio(ctx, transacao, usuarioID, versaoDaSessao); err != nil {
		return 0, err
	}
	if categoriaDoTreino != categoria {
		return 0, ErrNaoEncontrado
	}

	// O relógio é conferido depois do lock, imediatamente antes da decisão.
	if !s.agora().Before(inicio.Add(-prazoDaResposta)) {
		return 0, ErrPrazoEncerrado
	}

	// A vaga já consumida responde como tal mesmo que a elegibilidade tenha
	// desaparecido desde o primeiro disparo. O lock do treino acima serializa
	// esta leitura com o INSERT da fase.
	var vagaUsada bool
	if err := transacao.QueryRow(ctx, `
SELECT EXISTS (
  SELECT 1
  FROM training_reminder_phases
  WHERE training_id = $1::uuid AND phase = $2
)`, treinoID, FaseLembreteManual).Scan(&vagaUsada); err != nil {
		return 0, fmt.Errorf("conferir a vaga do lembrete manual: %w", err)
	}
	if vagaUsada {
		return 0, ErrLembreteJaUsado
	}

	var faseID string
	err = transacao.QueryRow(ctx, `
INSERT INTO training_reminder_phases (training_id, phase)
VALUES ($1::uuid, $2)
ON CONFLICT (training_id, phase) DO NOTHING
RETURNING id::text`, treinoID, FaseLembreteManual).Scan(&faseID)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, ErrLembreteJaUsado
	}
	if err != nil {
		return 0, fmt.Errorf("registrar a vaga do lembrete manual: %w", err)
	}

	chave := treinoID + ":" + FaseLembreteManual
	agendados, err := enfileirarEntregasManuais(ctx, transacao, treinoID, chave)
	if err != nil {
		return 0, err
	}
	if agendados == 0 {
		// O rollback do defer desfaz a fase: a tentativa vazia não consome a
		// vaga e o próximo pedido pode agendar quando houver elegíveis.
		return 0, ErrSemDestinatarios
	}

	if err := transacao.Commit(ctx); err != nil {
		return 0, fmt.Errorf("confirmar o lembrete manual: %w", err)
	}
	return agendados, nil
}

// enfileirarEntregasManuais grava os itens e conta os atletas distintos a partir
// das linhas efetivamente inseridas, na mesma instrução. Uma preferência
// desligada entre a leitura e a gravação não pode produzir sucesso com zero
// itens; nesse caso o chamador recebe zero e desfaz a fase.
func enfileirarEntregasManuais(ctx context.Context, leitor leitorSQL, treinoID, chave string) (int, error) {
	var atletas int
	err := leitor.QueryRow(ctx, `
WITH elegiveis AS (
  SELECT s.id AS inscricao_id, s.revision, u.id AS usuario_id
  FROM training_sessions t
  JOIN athlete_profiles p ON p.category_id = t.category_id
  JOIN users u ON u.id = p.user_id
  JOIN push_subscriptions s ON s.user_id = u.id AND s.status = 'active'
  LEFT JOIN training_attendance a ON a.training_id = t.id AND a.athlete_id = u.id
  WHERE t.id = $1::uuid
    AND u.role = 'athlete'
    AND u.status = 'active'
    AND p.push_training_reminders
    AND COALESCE(a.status, 'pending') = 'pending'
), inseridas AS (
  INSERT INTO push_deliveries (
    source_event_key, subscription_id, training_id, phase, subscription_revision
  )
  SELECT $2, e.inscricao_id, $1::uuid, $3, e.revision
  FROM elegiveis e
  ON CONFLICT (source_event_key, subscription_id) DO NOTHING
  RETURNING subscription_id
)
SELECT count(DISTINCT e.usuario_id)
FROM inseridas i
JOIN elegiveis e ON e.inscricao_id = i.subscription_id`, treinoID, chave, FaseLembreteManual).Scan(&atletas)
	if err != nil {
		return 0, fmt.Errorf("enfileirar as entregas do lembrete manual: %w", err)
	}
	return atletas, nil
}

package treinos

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

// PedidoDeResposta é o corpo civil de PUT /api/atleta/treinos/{id}/resposta.
// A revisão esperada é obrigatória, inclusive zero para quem nunca respondeu;
// motivo e observação só existem em absent e usam os valores estáveis do
// contrato HTTP.
type PedidoDeResposta struct {
	Estado     string
	Revisao    *int
	Motivo     string
	Observacao string
}

// respostaValidada é a escrita já convertida para os rótulos do banco.
type respostaValidada struct {
	estado     string
	revisao    int
	motivo     sql.NullString
	observacao sql.NullString
}

// motivosDoBanco inverte o catálogo estável do contrato HTTP para os rótulos
// em inglês admitidos pelo CHECK de training_attendance.
var motivosDoBanco = func() map[string]string {
	valores := make(map[string]string, len(motivosDaAPI))
	for banco, api := range motivosDaAPI {
		valores[api] = banco
	}
	return valores
}()

// validarResposta recusa estados fora do contrato, revisão ausente ou negativa
// e uma ausência sem motivo válido ou com observação acima de 140 caracteres.
// Em going e pending, motivo e observação são descartados: o PUT substitui a
// resposta inteira e voltar de absent retira a justificativa anterior.
func validarResposta(pedido PedidoDeResposta) (respostaValidada, error) {
	if pedido.Revisao == nil || *pedido.Revisao < 0 {
		return respostaValidada{}, ErrValidacao
	}

	validada := respostaValidada{
		estado:  strings.TrimSpace(pedido.Estado),
		revisao: *pedido.Revisao,
	}

	switch validada.estado {
	case "pending", "going":
		return validada, nil
	case "absent":
		motivo, ok := motivosDoBanco[strings.TrimSpace(pedido.Motivo)]
		if !ok {
			return respostaValidada{}, ErrValidacao
		}
		validada.motivo = sql.NullString{String: motivo, Valid: true}

		if observacao := strings.TrimSpace(pedido.Observacao); observacao != "" {
			if utf8.RuneCountInString(observacao) > 140 {
				return respostaValidada{}, ErrValidacao
			}
			validada.observacao = sql.NullString{String: observacao, Valid: true}
		}
		return validada, nil
	default:
		return respostaValidada{}, ErrValidacao
	}
}

// Responder grava a resposta do titular em uma transação. A conta e a
// categoria saem da sessão; o ID do atleta nunca vem do corpo. A linha da
// sessão é travada primeiro, seguida de users e athlete_profiles com FOR SHARE,
// então uma edição administrativa concorrente do horário ou da ficha espera o
// commit. A revisão da resposta é conferida sob lock e o prazo é conferido
// depois de todos os locks, imediatamente antes da gravação. A escrita
// substitui a resposta inteira e incrementa a revisão; um desfazer grava
// pending sem apagar a linha.
func (s *Servico) Responder(ctx context.Context, usuarioID string, versaoDaSessao int, treinoID string, pedido PedidoDeResposta) (RespostaDoAtleta, error) {
	validada, err := validarResposta(pedido)
	if err != nil {
		return RespostaDoAtleta{}, err
	}
	if !idDeTreinoValido(treinoID) {
		return RespostaDoAtleta{}, ErrNaoEncontrado
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return RespostaDoAtleta{}, fmt.Errorf("abrir a transação de resposta do treino: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	// O lock da sessão serializa a gravação com a edição administrativa do
	// horário. Categoria e início são relidos depois do lock, e não no começo
	// da transação, para que a decisão use o estado mais novo da linha.
	var (
		categoriaDaSessao string
		inicio            time.Time
	)
	err = transacao.QueryRow(ctx, `
SELECT category_id, starts_at
FROM training_sessions
WHERE id = $1::uuid
FOR UPDATE`, treinoID).Scan(&categoriaDaSessao, &inicio)
	if errors.Is(err, pgx.ErrNoRows) {
		return RespostaDoAtleta{}, ErrNaoEncontrado
	}
	if err != nil {
		return RespostaDoAtleta{}, fmt.Errorf("travar a sessão de treino da resposta: %w", err)
	}

	// O titular é sempre a conta da sessão. A mesma consulta da autorização é
	// repetida com FOR SHARE em users e athlete_profiles: revogação, papel,
	// status e reclassificação de categoria concorrentes não podem mudar até o
	// commit, e o FOR SHARE preserva a ordem users antes de athlete_profiles.
	categoriaDoTitular, err := categoriaDoAtletaParaEscrita(ctx, transacao, usuarioID, versaoDaSessao)
	if err != nil {
		return RespostaDoAtleta{}, err
	}
	if categoriaDoTitular != categoriaDaSessao {
		return RespostaDoAtleta{}, ErrNaoEncontrado
	}

	var revisaoAtual int
	err = transacao.QueryRow(ctx, `
SELECT revision
FROM training_attendance
WHERE training_id = $1::uuid
  AND athlete_id = $2::uuid
FOR UPDATE`, treinoID, usuarioID).Scan(&revisaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		revisaoAtual = 0
	} else if err != nil {
		return RespostaDoAtleta{}, fmt.Errorf("consultar a resposta atual do treino: %w", err)
	}
	if revisaoAtual != validada.revisao {
		return RespostaDoAtleta{}, ErrConflitoRevisao
	}

	// O relógio e o prazo são conferidos depois de todos os locks, imediatamente
	// antes da gravação. Se a resposta esperou por uma edição do início, o
	// horário já atualizado é o que vale; se a espera foi pelo lock da própria
	// resposta, a revisão acima já decidiu o conflito.
	agora := time.Now()
	if !agora.Before(inicio.Add(-3 * time.Hour)) {
		return RespostaDoAtleta{}, ErrPrazoEncerrado
	}

	var (
		estado     string
		motivo     sql.NullString
		observacao sql.NullString
		revisao    int
	)
	err = transacao.QueryRow(ctx, `
INSERT INTO training_attendance (training_id, athlete_id, status, reason, note, revision, updated_at)
VALUES ($1::uuid, $2::uuid, $3, $4, $5, 1, now())
ON CONFLICT (training_id, athlete_id) DO UPDATE
SET status = EXCLUDED.status,
    reason = EXCLUDED.reason,
    note = EXCLUDED.note,
    revision = training_attendance.revision + 1,
    updated_at = now()
RETURNING status, reason, note, revision`,
		treinoID,
		usuarioID,
		validada.estado,
		validada.motivo,
		validada.observacao,
	).Scan(&estado, &motivo, &observacao, &revisao)
	if err != nil {
		return RespostaDoAtleta{}, fmt.Errorf("gravar a resposta do treino: %w", err)
	}

	if err := transacao.Commit(ctx); err != nil {
		return RespostaDoAtleta{}, fmt.Errorf("confirmar a resposta do treino: %w", err)
	}

	return respostaDoTitular(linhaDePresenca{
		AtletaID:   usuarioID,
		Estado:     estado,
		Motivo:     motivo,
		Observacao: observacao,
		Revisao:    revisao,
	}), nil
}

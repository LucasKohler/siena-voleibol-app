package treinos

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// pedidoValidado é a escrita já normalizada e convertida para os instantes UTC
// do banco. repeticoes contém a primeira ocorrência e as semanais até o limite
// inclusivo.
type pedidoValidado struct {
	categoria   string
	titulo      string
	local       string
	observacoes *string
	inicio      time.Time
	fim         *time.Time
	repeticoes  []time.Time
	revisao     int
}

// Criar grava a sessão avulsa ou a série semanal inteira na mesma transação,
// com identificador de série e chave de idempotência por conta. Repetir a mesma
// solicitação devolve a série já gravada; reutilizar a chave com outro conteúdo
// responde conflito sem gravar nada. A conta do admin é revalidada com FOR
// SHARE e permanece travada contra revogação concorrente até o commit.
func (s *Servico) Criar(ctx context.Context, adminID string, versaoDaSessao int, chaveDeIdempotencia string, escrita Escrita) (ListaDeTreinos, error) {
	pedido, err := validarPedido(escrita, false)
	if err != nil {
		return ListaDeTreinos{}, err
	}

	chave := strings.TrimSpace(chaveDeIdempotencia)
	if chave == "" || len(chave) > 200 {
		return ListaDeTreinos{}, ErrValidacao
	}
	hash := hashDoPedido(pedido)

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return ListaDeTreinos{}, fmt.Errorf("abrir a transação de criação do treino: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAdminComBloqueio(ctx, transacao, adminID, versaoDaSessao); err != nil {
		return ListaDeTreinos{}, err
	}
	if err := categoriaNoCatalogo(ctx, transacao, pedido.categoria); err != nil {
		return ListaDeTreinos{}, err
	}

	var serieID string
	err = transacao.QueryRow(ctx, `
INSERT INTO training_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, $2, $3)
ON CONFLICT (admin_user_id, idempotency_key) DO NOTHING
RETURNING series_id::text`, adminID, chave, hash).Scan(&serieID)
	if errors.Is(err, pgx.ErrNoRows) {
		// A chave já existe para esta conta: devolve a série original apenas se
		// o conteúdo normalizado for o mesmo.
		var hashGravado string
		if err := transacao.QueryRow(ctx, `
SELECT content_hash, series_id::text
FROM training_creation_requests
WHERE admin_user_id = $1::uuid
  AND idempotency_key = $2`, adminID, chave).Scan(&hashGravado, &serieID); err != nil {
			return ListaDeTreinos{}, fmt.Errorf("consultar o pedido de criação do treino: %w", err)
		}
		if hashGravado != hash {
			return ListaDeTreinos{}, ErrConflitoIdempotencia
		}
		sessoes, err := consultarSessoes(ctx, transacao, `WHERE series_id = $1::uuid`, []any{serieID})
		if err != nil {
			return ListaDeTreinos{}, err
		}
		return ListaDeTreinos{Treinos: sessoes}, nil
	}
	if err != nil {
		return ListaDeTreinos{}, fmt.Errorf("registrar o pedido de criação do treino: %w", err)
	}

	var duracao time.Duration
	if pedido.fim != nil {
		duracao = pedido.fim.Sub(pedido.inicio)
	}
	var observacoes any
	if pedido.observacoes != nil {
		observacoes = *pedido.observacoes
	}

	criadas := make([]Sessao, 0, len(pedido.repeticoes))
	for _, inicio := range pedido.repeticoes {
		var fim any
		if pedido.fim != nil {
			fim = inicio.Add(duracao)
		}

		sessao, err := escanearSessao(transacao.QueryRow(ctx, `
INSERT INTO training_sessions (category_id, title, starts_at, ends_at, location, notes, series_id)
VALUES ($1, $2, $3, $4, $5, $6, $7::uuid)
RETURNING id::text, category_id, title, starts_at, ends_at, location, notes, revision`,
			pedido.categoria,
			pedido.titulo,
			inicio,
			fim,
			pedido.local,
			observacoes,
			serieID,
		))
		if err != nil {
			return ListaDeTreinos{}, fmt.Errorf("gravar a sessão de treino: %w", err)
		}
		criadas = append(criadas, sessao)
	}

	if err := transacao.Commit(ctx); err != nil {
		return ListaDeTreinos{}, fmt.Errorf("confirmar a criação do treino: %w", err)
	}
	return ListaDeTreinos{Treinos: criadas}, nil
}

// Editar substitui somente a sessão escolhida. A categoria do corpo precisa ser
// a da sessão, o ID é o do caminho e a revisão esperada garante que outra
// escrita concorrente não seja sobrescrita. A série e as demais ocorrências não
// são tocadas. A linha da sessão é travada antes da revalidação da conta do
// admin, que fica em FOR SHARE até o commit.
func (s *Servico) Editar(ctx context.Context, adminID string, versaoDaSessao int, treinoID string, escrita Escrita) (Sessao, error) {
	pedido, err := validarPedido(escrita, true)
	if err != nil {
		return Sessao{}, err
	}
	if !idDeTreinoValido(treinoID) {
		return Sessao{}, ErrNaoEncontrado
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return Sessao{}, fmt.Errorf("abrir a transação de edição do treino: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	var (
		categoriaAtual string
		revisaoAtual   int
	)
	err = transacao.QueryRow(ctx, `
SELECT category_id, revision
FROM training_sessions
WHERE id = $1::uuid
FOR UPDATE`, treinoID).Scan(&categoriaAtual, &revisaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		// Mesmo sem a linha alvo, a conta é revalidada depois da tentativa
		// de lock do treino: sessão revogada continua respondendo 401 e a
		// ordem treino→conta permanece preservada.
		if err := validarAdminComBloqueio(ctx, transacao, adminID, versaoDaSessao); err != nil {
			return Sessao{}, err
		}
		return Sessao{}, ErrNaoEncontrado
	}
	if err != nil {
		return Sessao{}, fmt.Errorf("consultar a sessão a editar: %w", err)
	}
	if err := validarAdminComBloqueio(ctx, transacao, adminID, versaoDaSessao); err != nil {
		return Sessao{}, err
	}
	if categoriaAtual != pedido.categoria {
		return Sessao{}, ErrNaoEncontrado
	}
	if revisaoAtual != pedido.revisao {
		return Sessao{}, ErrConflitoRevisao
	}

	var fim any
	if pedido.fim != nil {
		fim = *pedido.fim
	}
	var observacoes any
	if pedido.observacoes != nil {
		observacoes = *pedido.observacoes
	}

	sessao, err := escanearSessao(transacao.QueryRow(ctx, `
UPDATE training_sessions
SET title = $2,
    starts_at = $3,
    ends_at = $4,
    location = $5,
    notes = $6,
    revision = revision + 1,
    updated_at = now()
WHERE id = $1::uuid
RETURNING id::text, category_id, title, starts_at, ends_at, location, notes, revision`,
		treinoID,
		pedido.titulo,
		pedido.inicio,
		fim,
		pedido.local,
		observacoes,
	))
	if err != nil {
		return Sessao{}, fmt.Errorf("editar a sessão de treino: %w", err)
	}

	if err := transacao.Commit(ctx); err != nil {
		return Sessao{}, fmt.Errorf("confirmar a edição do treino: %w", err)
	}
	return sessao, nil
}

// validarPedido normaliza as escritas civis de B03. Na edição, a repetição é
// ignorada e a revisão esperada é obrigatória; na criação, a repetição vira a
// lista inclusiva de ocorrências semanais.
func validarPedido(escrita Escrita, paraEdicao bool) (pedidoValidado, error) {
	pedido := pedidoValidado{
		categoria: strings.TrimSpace(escrita.Categoria),
		titulo:    strings.TrimSpace(escrita.Titulo),
		local:     strings.TrimSpace(escrita.Local),
	}
	if pedido.categoria == "" || pedido.titulo == "" || pedido.local == "" {
		return pedidoValidado{}, ErrValidacao
	}

	if observacoes := strings.TrimSpace(escrita.Observacoes); observacoes != "" {
		pedido.observacoes = &observacoes
	}

	inicio, err := instanteCivil(escrita.Data, escrita.HoraInicio)
	if err != nil {
		return pedidoValidado{}, ErrValidacao
	}
	pedido.inicio = inicio

	if horaFim := strings.TrimSpace(escrita.HoraFim); horaFim != "" {
		fim, err := instanteCivil(escrita.Data, horaFim)
		if err != nil {
			return pedidoValidado{}, ErrValidacao
		}
		if !fim.After(inicio) {
			return pedidoValidado{}, ErrValidacao
		}
		pedido.fim = &fim
	}

	if paraEdicao {
		if escrita.Revisao == nil || *escrita.Revisao <= 0 {
			return pedidoValidado{}, ErrValidacao
		}
		pedido.revisao = *escrita.Revisao
		return pedido, nil
	}

	pedido.repeticoes = []time.Time{inicio}
	if repetirAte := strings.TrimSpace(escrita.RepetirAte); repetirAte != "" {
		limite, err := inicioDaDataCivil(repetirAte)
		if err != nil {
			return pedidoValidado{}, ErrValidacao
		}
		if limite.Before(inicioDoDia(inicio)) {
			return pedidoValidado{}, ErrValidacao
		}
		for ocorrencia := inicio.AddDate(0, 0, 7); !inicioDoDia(ocorrencia).After(limite); ocorrencia = ocorrencia.AddDate(0, 0, 7) {
			pedido.repeticoes = append(pedido.repeticoes, ocorrencia)
		}
	}

	return pedido, nil
}

// hashDoPedido compara o conteúdo normalizado do retry de criação. A revisão
// não entra porque só existe na edição.
func hashDoPedido(pedido pedidoValidado) string {
	resumo := sha256.New()
	escrever := func(campo, valor string) {
		_, _ = fmt.Fprintf(resumo, "%s=%q\n", campo, valor)
	}

	escrever("categoria", pedido.categoria)
	escrever("titulo", pedido.titulo)
	escrever("local", pedido.local)
	if pedido.observacoes != nil {
		escrever("observacoes", *pedido.observacoes)
	} else {
		escrever("observacoes", "")
	}
	if pedido.fim != nil {
		escrever("fim", pedido.fim.UTC().Format(time.RFC3339Nano))
	} else {
		escrever("fim", "")
	}
	for _, inicio := range pedido.repeticoes {
		escrever("inicio", inicio.UTC().Format(time.RFC3339Nano))
	}

	return hex.EncodeToString(resumo.Sum(nil))
}

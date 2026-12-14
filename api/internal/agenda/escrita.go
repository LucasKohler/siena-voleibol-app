package agenda

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
)

// maximoDeOcorrencias é o teto da série semanal, contando a primeira.
const maximoDeOcorrencias = 52

// pedidoValidado é a publicação já normalizada, com as ocorrências
// semanais até a data final inclusiva.
type pedidoValidado struct {
	categoria   string // slug do catálogo ou "all"
	categoriaDB *string
	tipo        string
	titulo      string
	local       string
	descricao   *string
	repeticoes  []time.Time
}

// edicaoValidada é a edição por ocorrência já normalizada.
type edicaoValidada struct {
	tipo      string
	titulo    string
	local     string
	descricao *string
	inicio    time.Time
	revisao   int
}

// Criar grava a ocorrência avulsa ou a série semanal inteira na mesma
// transação, com o pedido de idempotência por conta. O segundo retorno
// indica repetição idempotente (mesma chave e mesmo conteúdo): a série
// original é devolvida sem gravar nada. Mesma chave com conteúdo
// diferente responde conflito sem gravar. A publicação não gera avisos.
func (s *Servico) Criar(ctx context.Context, adminID string, versaoDaSessao int, chaveDeIdempotencia string, escrita Escrita) ([]Evento, bool, error) {
	pedido, err := validarPedido(escrita)
	if err != nil {
		return nil, false, err
	}

	chave := strings.TrimSpace(chaveDeIdempotencia)
	if chave == "" || len(chave) > 200 {
		return nil, false, ErrValidacao
	}
	hash := hashDoPedido(pedido)

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, false, fmt.Errorf("abrir a transação de criação do evento: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAdminComBloqueio(ctx, transacao, adminID, versaoDaSessao, true); err != nil {
		return nil, false, err
	}
	if pedido.categoriaDB != nil {
		if err := categoriaNoCatalogo(ctx, transacao, pedido.categoria); err != nil {
			return nil, false, err
		}
	}

	var pedidoID string
	err = transacao.QueryRow(ctx, `
INSERT INTO club_event_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, $2, $3)
ON CONFLICT (admin_user_id, idempotency_key) DO NOTHING
RETURNING id::text`, adminID, chave, hash).Scan(&pedidoID)
	if errors.Is(err, pgx.ErrNoRows) {
		// A chave já existe para esta conta (inclusive a publicação
		// concorrente que acabou de confirmar): devolve a série
		// original apenas se o conteúdo normalizado for o mesmo.
		var hashGravado string
		if err := transacao.QueryRow(ctx, `
SELECT content_hash, id::text
FROM club_event_creation_requests
WHERE admin_user_id = $1::uuid
  AND idempotency_key = $2`, adminID, chave).Scan(&hashGravado, &pedidoID); err != nil {
			return nil, false, fmt.Errorf("consultar o pedido de criação do evento: %w", err)
		}
		if hashGravado != hash {
			return nil, false, ErrConflitoIdempotencia
		}
		eventos, err := consultarEventos(ctx, transacao, `WHERE creation_request_id = $1::uuid`, []any{pedidoID})
		if err != nil {
			return nil, false, err
		}
		return eventos, true, nil
	}
	if err != nil {
		return nil, false, fmt.Errorf("registrar o pedido de criação do evento: %w", err)
	}

	var categoria any
	if pedido.categoriaDB != nil {
		categoria = *pedido.categoriaDB
	}
	var descricao any
	if pedido.descricao != nil {
		descricao = *pedido.descricao
	}

	criados := make([]Evento, 0, len(pedido.repeticoes))
	for _, inicio := range pedido.repeticoes {
		evento, err := escanearEvento(transacao.QueryRow(ctx, `
INSERT INTO club_events (creation_request_id, category_id, type, title, starts_at, location, description)
VALUES ($1::uuid, $2, $3, $4, $5, $6, $7)
RETURNING id::text, category_id, type, title, starts_at, location, description, revision, cancelled_at`,
			pedidoID, categoria, pedido.tipo, pedido.titulo, inicio, pedido.local, descricao))
		if err != nil {
			return nil, false, fmt.Errorf("gravar a ocorrência do evento: %w", err)
		}
		criados = append(criados, evento)
	}

	if err := transacao.Commit(ctx); err != nil {
		return nil, false, fmt.Errorf("confirmar a criação do evento: %w", err)
	}
	return criados, false, nil
}

// Editar substitui somente a ocorrência do ID do caminho, preservando a
// audiência e as demais ocorrências da série. A linha é travada antes da
// revalidação do admin e da conferência da revisão, então edição e
// cancelamento concorrentes com a mesma revisão elegem um único vencedor.
// Gravação sem nenhuma mudança mantém a revisão e não gera aviso; uma
// alteração efetiva grava os avisos na mesma transação, sem Web Push.
func (s *Servico) Editar(ctx context.Context, adminID string, versaoDaSessao int, eventoID string, edicao Edicao) (Evento, error) {
	pedido, err := validarEdicao(edicao)
	if err != nil {
		return Evento{}, err
	}
	if !idDeEventoValido(eventoID) {
		return Evento{}, ErrNaoEncontrado
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return Evento{}, fmt.Errorf("abrir a transação de edição do evento: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	atual, err := travarEvento(ctx, transacao, eventoID)
	if err != nil {
		return Evento{}, err
	}
	if err := validarAdminComBloqueio(ctx, transacao, adminID, versaoDaSessao, true); err != nil {
		return Evento{}, err
	}
	if atual.Revisao != pedido.revisao {
		return Evento{}, ErrConflitoRevisao
	}
	if atual.CanceladoEm != nil {
		return Evento{}, ErrEventoCancelado
	}

	if !pedido.altera(atual) {
		// Gravação sem mudança: revisão preservada, nenhum aviso.
		return atual, nil
	}

	var descricao any
	if pedido.descricao != nil {
		descricao = *pedido.descricao
	}
	editado, err := escanearEvento(transacao.QueryRow(ctx, `
UPDATE club_events
SET type = $2,
    title = $3,
    starts_at = $4,
    location = $5,
    description = $6,
    revision = revision + 1,
    updated_at = now()
WHERE id = $1::uuid
RETURNING id::text, category_id, type, title, starts_at, location, description, revision, cancelled_at`,
		eventoID, pedido.tipo, pedido.titulo, pedido.inicio, pedido.local, descricao))
	if err != nil {
		return Evento{}, fmt.Errorf("editar o evento: %w", err)
	}

	if err := registrarAvisosDaMutacao(ctx, transacao, editado, "updated", time.Now().UTC()); err != nil {
		return Evento{}, err
	}

	if err := transacao.Commit(ctx); err != nil {
		return Evento{}, fmt.Errorf("confirmar a edição do evento: %w", err)
	}
	return editado, nil
}

// Cancelar marca somente a ocorrência do ID do caminho como cancelada,
// com a revisão vigente, na mesma serialização FOR UPDATE da edição.
// Cancelamento já feito ou revisão desatualizada são recusados sem tocar
// o estado. Os avisos da audiência são gravados na mesma transação.
func (s *Servico) Cancelar(ctx context.Context, adminID string, versaoDaSessao int, eventoID string, revisao int) (Evento, error) {
	if revisao <= 0 {
		return Evento{}, ErrValidacao
	}
	if !idDeEventoValido(eventoID) {
		return Evento{}, ErrNaoEncontrado
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return Evento{}, fmt.Errorf("abrir a transação de cancelamento do evento: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	atual, err := travarEvento(ctx, transacao, eventoID)
	if err != nil {
		return Evento{}, err
	}
	if err := validarAdminComBloqueio(ctx, transacao, adminID, versaoDaSessao, true); err != nil {
		return Evento{}, err
	}
	if atual.Revisao != revisao {
		return Evento{}, ErrConflitoRevisao
	}
	if atual.CanceladoEm != nil {
		return Evento{}, ErrEventoCancelado
	}

	cancelado, err := escanearEvento(transacao.QueryRow(ctx, `
UPDATE club_events
SET cancelled_at = now(),
    revision = revision + 1,
    updated_at = now()
WHERE id = $1::uuid
RETURNING id::text, category_id, type, title, starts_at, location, description, revision, cancelled_at`,
		eventoID))
	if err != nil {
		return Evento{}, fmt.Errorf("cancelar o evento: %w", err)
	}

	if err := registrarAvisosDaMutacao(ctx, transacao, cancelado, "cancelled", time.Now().UTC()); err != nil {
		return Evento{}, err
	}

	if err := transacao.Commit(ctx); err != nil {
		return Evento{}, fmt.Errorf("confirmar o cancelamento do evento: %w", err)
	}
	return cancelado, nil
}

// travarEvento lê a ocorrência em FOR UPDATE para serializar as mutações
// da mesma ocorrência até o commit.
func travarEvento(ctx context.Context, transacao pgx.Tx, eventoID string) (Evento, error) {
	evento, err := escanearEvento(transacao.QueryRow(ctx, colunasDoEvento+`
WHERE id = $1::uuid
FOR UPDATE`, eventoID))
	if errors.Is(err, pgx.ErrNoRows) {
		return Evento{}, ErrNaoEncontrado
	}
	if err != nil {
		return Evento{}, fmt.Errorf("travar o evento a alterar: %w", err)
	}
	return evento, nil
}

// altera confere se a edição normalizada difere da ocorrência persistida
// nos campos editáveis. A audiência nunca entra na comparação: o PATCH
// não a recebe e ela é preservada.
func (p edicaoValidada) altera(atual Evento) bool {
	if p.tipo != atual.Tipo || p.titulo != atual.Titulo || p.local != atual.Local {
		return true
	}
	if !p.inicio.Equal(atual.Inicio) {
		return true
	}
	if (p.descricao == nil) != (atual.Descricao == nil) {
		return true
	}
	if p.descricao != nil && atual.Descricao != nil && *p.descricao != *atual.Descricao {
		return true
	}
	return false
}

// validarPedido normaliza a publicação: tipo do catálogo, textos aparados,
// instante civil da primeira ocorrência e a série semanal inclusiva de 1 a
// 52 ocorrências. A categoria é conferida contra o catálogo na transação
// (depois da revalidação do admin); aqui ela só distingue a opção "all"
// explícita da audiência geral.
func validarPedido(escrita Escrita) (pedidoValidado, error) {
	titulo := strings.TrimSpace(escrita.Titulo)
	local := strings.TrimSpace(escrita.Local)
	if titulo == "" || local == "" || !tiposValidos[escrita.Tipo] {
		return pedidoValidado{}, ErrValidacao
	}

	inicio, err := instanteCivil(escrita.Data, escrita.Hora)
	if err != nil {
		return pedidoValidado{}, ErrValidacao
	}

	pedido := pedidoValidado{
		categoria:  escrita.CategoriaID,
		tipo:       escrita.Tipo,
		titulo:     titulo,
		local:      local,
		repeticoes: []time.Time{inicio},
	}
	if escrita.CategoriaID != "all" {
		categoria := escrita.CategoriaID
		pedido.categoriaDB = &categoria
	}
	if descricao := strings.TrimSpace(escrita.Descricao); descricao != "" {
		pedido.descricao = &descricao
	}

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
			if len(pedido.repeticoes) > maximoDeOcorrencias {
				return pedidoValidado{}, ErrValidacao
			}
		}
	}

	return pedido, nil
}

// validarEdicao normaliza o PATCH: os mesmos campos civis da publicação,
// sem categoria nem repetição, com a revisão esperada obrigatória.
func validarEdicao(edicao Edicao) (edicaoValidada, error) {
	titulo := strings.TrimSpace(edicao.Titulo)
	local := strings.TrimSpace(edicao.Local)
	if titulo == "" || local == "" || !tiposValidos[edicao.Tipo] {
		return edicaoValidada{}, ErrValidacao
	}
	if edicao.Revisao == nil || *edicao.Revisao <= 0 {
		return edicaoValidada{}, ErrValidacao
	}

	inicio, err := instanteCivil(edicao.Data, edicao.Hora)
	if err != nil {
		return edicaoValidada{}, ErrValidacao
	}

	pedido := edicaoValidada{
		tipo:    edicao.Tipo,
		titulo:  titulo,
		local:   local,
		inicio:  inicio,
		revisao: *edicao.Revisao,
	}
	if descricao := strings.TrimSpace(edicao.Descricao); descricao != "" {
		pedido.descricao = &descricao
	}
	return pedido, nil
}

// hashDoPedido compara o conteúdo normalizado do reenvio da publicação. Ele
// cobre audiência, tipo, textos e cada início da série, sem a chave.
func hashDoPedido(pedido pedidoValidado) string {
	resumo := sha256.New()
	escrever := func(campo, valor string) {
		_, _ = fmt.Fprintf(resumo, "%s=%q\n", campo, valor)
	}

	escrever("categoria", pedido.categoria)
	escrever("tipo", pedido.tipo)
	escrever("titulo", pedido.titulo)
	escrever("local", pedido.local)
	if pedido.descricao != nil {
		escrever("descricao", *pedido.descricao)
	} else {
		escrever("descricao", "")
	}
	for _, inicio := range pedido.repeticoes {
		escrever("inicio", inicio.UTC().Format(time.RFC3339Nano))
	}

	return hex.EncodeToString(resumo.Sum(nil))
}

// destinatarioDoAviso é um atleta ativo da audiência da ocorrência, já com
// a categoria vigente da ficha gravada no aviso.
type destinatarioDoAviso struct {
	id        string
	categoria string
}

// destinatariosDaAudiencia resolve os atletas ativos atingidos pela
// mutação na ordem dos IDs. Evento de categoria avisa só os ativos dela;
// evento geral ("all", category_id nulo) avisa um por atleta ativo de
// qualquer categoria, cada um na categoria vigente da própria ficha.
// Contas pendentes, recusadas, de outra categoria e o admin ficam fora.
func destinatariosDaAudiencia(ctx context.Context, transacao pgx.Tx, categoriaID string) ([]destinatarioDoAviso, error) {
	consulta := `
SELECT u.id::text, p.category_id
FROM athlete_profiles p
JOIN users u ON u.id = p.user_id
WHERE u.role = 'athlete'
  AND u.status = 'active'`
	argumentos := []any{}
	if categoriaID != "all" {
		consulta += ` AND p.category_id = $1`
		argumentos = append(argumentos, categoriaID)
	}
	consulta += `
ORDER BY u.id`

	linhas, err := transacao.Query(ctx, consulta, argumentos...)
	if err != nil {
		return nil, fmt.Errorf("selecionar os destinatários do aviso de agenda: %w", err)
	}
	defer linhas.Close()

	destinatarios := make([]destinatarioDoAviso, 0)
	for linhas.Next() {
		var destinatario destinatarioDoAviso
		if err := linhas.Scan(&destinatario.id, &destinatario.categoria); err != nil {
			return nil, fmt.Errorf("ler o destinatário do aviso de agenda: %w", err)
		}
		destinatarios = append(destinatarios, destinatario)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("percorrer os destinatários do aviso de agenda: %w", err)
	}
	return destinatarios, nil
}

// registrarAvisosDaMutacao publica, na transação da mutação, um aviso
// agenda_event por atleta ativo da audiência, com a chave estável de
// ocorrência, revisão resultante e ação. Nenhuma entrega Web Push nasce
// aqui: o aviso vive só na Central. Qualquer falha de Publicar devolve
// erro e desfaz a mutação inteira no rollback do chamador.
func registrarAvisosDaMutacao(ctx context.Context, transacao pgx.Tx, evento Evento, acao string, agora time.Time) error {
	destinatarios, err := destinatariosDaAudiencia(ctx, transacao, evento.CategoriaID)
	if err != nil {
		return err
	}

	var titulo, corpo string
	switch acao {
	case "cancelled":
		titulo = "Evento cancelado"
		corpo = fmt.Sprintf("O evento %q foi cancelado. Confira em Agenda.", evento.Titulo)
	default:
		titulo = "Evento alterado"
		corpo = fmt.Sprintf("O evento %q foi alterado. Confira em Agenda.", evento.Titulo)
	}
	chave := fmt.Sprintf("agenda_event:%s:%d:%s", evento.ID, evento.Revisao, acao)

	for _, destinatario := range destinatarios {
		categoria := destinatario.categoria
		recurso := evento.ID
		aviso := notificacoes.NovoAviso{
			DestinatarioID: destinatario.id,
			CategoriaID:    &categoria,
			Tipo:           "agenda_event",
			ChaveEvento:    chave,
			RecursoID:      &recurso,
			Titulo:         titulo,
			Corpo:          corpo,
			CriadoEm:       agora,
		}
		if err := notificacoes.Publicar(ctx, transacao, aviso); err != nil {
			return err
		}
	}
	return nil
}

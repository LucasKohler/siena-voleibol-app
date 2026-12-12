package ligas

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// escritaValidada é a escrita já normalizada, com os seis grupos copiados.
type escritaValidada struct {
	categoria string
	liga      string
	titulo    string
	local     string
	inicio    time.Time
	prazo     time.Time
	previsao  time.Time
	vagas     map[string]int
	revisao   int
}

// truncarEmMicrossegundos normaliza o instante para a granularidade que o
// pgx grava no PostgreSQL. A normalização precede a ordem estrita, a
// comparação com os valores persistidos e o DTO devolvido: instantes que
// diferem só abaixo do microssegundo colapsam no mesmo valor persistido.
func truncarEmMicrossegundos(instante time.Time) time.Time {
	return instante.Truncate(time.Microsecond)
}

// validarEscrita confere textos não vazios, instantes presentes, a ordem
// cronológica estrita prazo < previsão < início e as vagas completas:
// exatamente os seis grupos, sem desconhecidos, negativos ou acima do
// integer do PostgreSQL. Na edição, a revisão esperada é obrigatória.
func validarEscrita(escrita Escrita, paraEdicao bool) (escritaValidada, error) {
	pedido := escritaValidada{
		categoria: strings.TrimSpace(escrita.Categoria),
		liga:      strings.TrimSpace(escrita.Liga),
		titulo:    strings.TrimSpace(escrita.Titulo),
		local:     strings.TrimSpace(escrita.Local),
		inicio:    truncarEmMicrossegundos(escrita.Inicio),
		prazo:     truncarEmMicrossegundos(escrita.PrazoDisponibilidade),
		previsao:  truncarEmMicrossegundos(escrita.PrevisaoPublicacao),
	}
	if pedido.categoria == "" || pedido.liga == "" || pedido.titulo == "" || pedido.local == "" {
		return escritaValidada{}, ErrValidacao
	}
	if pedido.inicio.IsZero() || pedido.prazo.IsZero() || pedido.previsao.IsZero() {
		return escritaValidada{}, ErrValidacao
	}
	if !pedido.prazo.Before(pedido.previsao) || !pedido.previsao.Before(pedido.inicio) {
		return escritaValidada{}, ErrValidacao
	}
	if len(escrita.Vagas) != len(gruposDasPosicoes) {
		return escritaValidada{}, ErrValidacao
	}
	pedido.vagas = vagasIniciais()
	for _, grupo := range gruposDasPosicoes {
		vagas, presente := escrita.Vagas[grupo]
		if !presente || vagas < 0 || int64(vagas) > math.MaxInt32 {
			return escritaValidada{}, ErrValidacao
		}
		pedido.vagas[grupo] = vagas
	}
	if paraEdicao {
		if escrita.Revisao == nil || *escrita.Revisao <= 0 {
			return escritaValidada{}, ErrValidacao
		}
		pedido.revisao = *escrita.Revisao
	}
	return pedido, nil
}

func (p escritaValidada) paraEtapa(id, estado string, revisao int) Etapa {
	return Etapa{
		ID:                   id,
		Categoria:            p.categoria,
		Liga:                 p.liga,
		Titulo:               p.titulo,
		Inicio:               p.inicio,
		Local:                p.local,
		PrazoDisponibilidade: p.prazo,
		PrevisaoPublicacao:   p.previsao,
		Estado:               estado,
		Revisao:              revisao,
		Vagas:                copiarVagas(p.vagas),
	}
}

// Criar grava a etapa aberta e as seis vagas na mesma transação. O admin
// ativo e a categoria do catálogo são revalidados dentro da transação.
func (s *Servico) Criar(ctx context.Context, usuarioID string, versaoDaSessao int, escrita Escrita) (Etapa, error) {
	pedido, err := validarEscrita(escrita, false)
	if err != nil {
		return Etapa{}, err
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return Etapa{}, fmt.Errorf("abrir a transação de criação da etapa: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAdminComBloqueio(ctx, transacao, usuarioID, versaoDaSessao); err != nil {
		return Etapa{}, err
	}
	if err := categoriaNoCatalogo(ctx, transacao, pedido.categoria); err != nil {
		return Etapa{}, err
	}

	var id string
	err = transacao.QueryRow(ctx, `
INSERT INTO league_stages (category_id, league_name, title, starts_at, location,
                          availability_deadline_at, publication_forecast_at,
                          status, revision)
VALUES ($1, $2, $3, $4, $5, $6, $7, 'open_availability', 1)
RETURNING id::text`,
		pedido.categoria,
		pedido.liga,
		pedido.titulo,
		pedido.inicio,
		pedido.local,
		pedido.prazo,
		pedido.previsao,
	).Scan(&id)
	if err != nil {
		return Etapa{}, fmt.Errorf("gravar a etapa: %w", err)
	}
	for _, grupo := range gruposDasPosicoes {
		if _, err := transacao.Exec(ctx, `
INSERT INTO league_stage_position_slots (stage_id, position_group, vacancies)
VALUES ($1::uuid, $2, $3)`, id, grupo, pedido.vagas[grupo]); err != nil {
			return Etapa{}, fmt.Errorf("gravar as vagas da etapa: %w", err)
		}
	}

	// A abertura avisa a categoria na central e enfileira o push dos opt-ins
	// na mesma transação: uma falha em qualquer gravação desfaz a etapa.
	if err := registrarAvisoDeLigaParaCategoria(ctx, transacao, id, pedido.categoria,
		tipoEtapaAberta, tipoEtapaAberta+":"+id, pedido.titulo, s.agora()); err != nil {
		return Etapa{}, err
	}

	if err := transacao.Commit(ctx); err != nil {
		return Etapa{}, fmt.Errorf("confirmar a criação da etapa: %w", err)
	}
	return pedido.paraEtapa(id, "open_availability", 1), nil
}

// Editar substitui a etapa sob o lock da mesma linha. A categoria é fixa, a
// revisão otimista é conferida na mesma transação e o relógio oficial é
// avaliado depois do lock, imediatamente antes de decidir. Logística muda
// até o cancelamento, sem reabrir o prazo nem tocar na lista; vagas e prazo
// só mudam com a disponibilidade efetivamente aberta; a previsão só muda
// antes da publicação. Enviar os valores vigentes não é mudança.
func (s *Servico) Editar(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string, escrita Escrita) (Etapa, error) {
	pedido, err := validarEscrita(escrita, true)
	if err != nil {
		return Etapa{}, err
	}
	if !idDeEtapaValido(etapaID) {
		return Etapa{}, ErrNaoEncontrado
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return Etapa{}, fmt.Errorf("abrir a transação de edição da etapa: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	atual, err := escanearEtapa(transacao.QueryRow(ctx, colunasDaEtapa+`
WHERE id = $1::uuid
FOR UPDATE`, etapaID))
	if errors.Is(err, pgx.ErrNoRows) {
		return Etapa{}, ErrNaoEncontrado
	}
	if err != nil {
		return Etapa{}, fmt.Errorf("travar a etapa a editar: %w", err)
	}

	if err := validarAdminComBloqueio(ctx, transacao, usuarioID, versaoDaSessao); err != nil {
		return Etapa{}, err
	}
	if atual.Categoria != pedido.categoria {
		return Etapa{}, ErrNaoEncontrado
	}
	if atual.Revisao != pedido.revisao {
		return Etapa{}, ErrConflitoRevisao
	}

	if atual.Estado == "cancelled" {
		return Etapa{}, ErrAlteracaoNaoPermitida
	}
	if err := carregarVagas(ctx, transacao, atual.ID, atual.Vagas); err != nil {
		return Etapa{}, err
	}

	// O relógio oficial é lido depois do lock da etapa e depois da leitura
	// das vagas, imediatamente antes de decidir: nenhuma I/O fica entre a
	// leitura do tempo e a validação final da janela efetiva.
	agora := s.agora()

	vagasMudou := !vagasIguais(pedido.vagas, atual.Vagas)
	prazoMudou := !pedido.prazo.Equal(atual.PrazoDisponibilidade)
	previsaoMudou := !pedido.previsao.Equal(atual.PrevisaoPublicacao)
	// Só data/horário ou local alterados são eventos para a categoria;
	// vagas, prazo e previsão não geram aviso de atualização.
	logisticaMudou := !pedido.inicio.Equal(atual.Inicio) || pedido.local != atual.Local

	if (vagasMudou || prazoMudou) && !disponibilidadeAberta(atual, agora) {
		return Etapa{}, ErrAlteracaoNaoPermitida
	}
	if previsaoMudou && atual.Estado == "published" {
		return Etapa{}, ErrAlteracaoNaoPermitida
	}

	if _, err := transacao.Exec(ctx, `
UPDATE league_stages
SET league_name = $2,
    title = $3,
    starts_at = $4,
    location = $5,
    availability_deadline_at = $6,
    publication_forecast_at = $7,
    revision = revision + 1,
    updated_at = $8
WHERE id = $1::uuid`,
		atual.ID,
		pedido.liga,
		pedido.titulo,
		pedido.inicio,
		pedido.local,
		pedido.prazo,
		pedido.previsao,
		agora,
	); err != nil {
		return Etapa{}, fmt.Errorf("editar a etapa: %w", err)
	}

	if vagasMudou {
		for _, grupo := range gruposDasPosicoes {
			if _, err := transacao.Exec(ctx, `
UPDATE league_stage_position_slots
SET vacancies = $3
WHERE stage_id = $1::uuid AND position_group = $2`,
				atual.ID, grupo, pedido.vagas[grupo]); err != nil {
				return Etapa{}, fmt.Errorf("editar as vagas da etapa: %w", err)
			}
		}
	}

	// A mudança de logística é um evento distinto por revisão resultante,
	// registrado na mesma transação da edição para toda a categoria.
	if logisticaMudou {
		chave := fmt.Sprintf("league_stage_updated:%s:%d", atual.ID, atual.Revisao+1)
		if err := registrarAvisoDeLigaParaCategoria(ctx, transacao, atual.ID, atual.Categoria,
			tipoEtapaAtualizada, chave, pedido.titulo, agora); err != nil {
			return Etapa{}, err
		}
	}

	if err := transacao.Commit(ctx); err != nil {
		return Etapa{}, fmt.Errorf("confirmar a edição da etapa: %w", err)
	}
	return pedido.paraEtapa(atual.ID, atual.Estado, atual.Revisao+1), nil
}

// Cancelar preserva a linha, as disponibilidades, as vagas e uma eventual
// lista publicada, marcando o estado cancelled com a revisão vigente. Não
// existe reabertura; repetir sobre uma etapa cancelada é recusado sem tocar
// no primeiro cancelamento.
func (s *Servico) Cancelar(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string, revisao int) (Etapa, error) {
	if revisao <= 0 {
		return Etapa{}, ErrValidacao
	}
	if !idDeEtapaValido(etapaID) {
		return Etapa{}, ErrNaoEncontrado
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return Etapa{}, fmt.Errorf("abrir a transação de cancelamento da etapa: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	atual, err := escanearEtapa(transacao.QueryRow(ctx, colunasDaEtapa+`
WHERE id = $1::uuid
FOR UPDATE`, etapaID))
	if errors.Is(err, pgx.ErrNoRows) {
		return Etapa{}, ErrNaoEncontrado
	}
	if err != nil {
		return Etapa{}, fmt.Errorf("travar a etapa a cancelar: %w", err)
	}

	if err := validarAdminComBloqueio(ctx, transacao, usuarioID, versaoDaSessao); err != nil {
		return Etapa{}, err
	}
	if atual.Revisao != revisao {
		return Etapa{}, ErrConflitoRevisao
	}
	if atual.Estado == "cancelled" {
		return Etapa{}, ErrAlteracaoNaoPermitida
	}

	agora := s.agora()
	if err := carregarVagas(ctx, transacao, atual.ID, atual.Vagas); err != nil {
		return Etapa{}, err
	}

	if _, err := transacao.Exec(ctx, `
UPDATE league_stages
SET status = 'cancelled',
    cancelled_at = $2,
    revision = revision + 1,
    updated_at = $2
WHERE id = $1::uuid`, atual.ID, agora); err != nil {
		return Etapa{}, fmt.Errorf("cancelar a etapa: %w", err)
	}

	// O cancelamento avisa a categoria na mesma transação do estado novo.
	if err := registrarAvisoDeLigaParaCategoria(ctx, transacao, atual.ID, atual.Categoria,
		tipoEtapaCancelada, tipoEtapaCancelada+":"+atual.ID, atual.Titulo, agora); err != nil {
		return Etapa{}, err
	}

	if err := transacao.Commit(ctx); err != nil {
		return Etapa{}, fmt.Errorf("confirmar o cancelamento da etapa: %w", err)
	}

	atual.Estado = "cancelled"
	atual.Revisao++
	return atual, nil
}

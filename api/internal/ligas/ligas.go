// Package ligas concentra o cadastro de etapas por categoria, a
// disponibilidade do atleta e o encerramento pelo prazo (Change 5). As
// leituras do atleta usam a categoria da própria ficha; as do admin recebem
// a categoria selecionada. Toda operação revalida a conta, o papel, o status
// e a versão da sessão antes de ler ou gravar, e as mutações serializam no
// lock da mesma etapa, com o relógio oficial avaliado depois do lock.
package ligas

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	// ErrSessaoRevogada indica que a conta ou a versão de sessão mudou.
	ErrSessaoRevogada = errors.New("sessão revogada para ligas")
	// ErrPapelNaoAutorizado indica que a conta não é o papel ativo exigido.
	ErrPapelNaoAutorizado = errors.New("papel sem acesso às ligas")
	// ErrFichaAusente indica um atleta ativo sem ficha vinculada.
	ErrFichaAusente = errors.New("ficha do atleta ausente")
	// ErrNaoEncontrado cobre a etapa inexistente, a de outra categoria e o
	// ID malformado, sem revelar a etapa alheia.
	ErrNaoEncontrado = errors.New("etapa não encontrada")
	// ErrCategoriaInvalida indica categoria fora do catálogo do clube.
	ErrCategoriaInvalida = errors.New("categoria fora do catálogo")
	// ErrValidacao indica escrita ou pedido inválido.
	ErrValidacao = errors.New("pedido de etapa inválido")
	// ErrConflitoRevisao indica revisão otimista desatualizada.
	ErrConflitoRevisao = errors.New("revisão desatualizada")
	// ErrPrazoEncerrado indica resposta fora da disponibilidade aberta,
	// decidida pelo relógio oficial depois do lock da etapa.
	ErrPrazoEncerrado = errors.New("prazo de disponibilidade encerrado")
	// ErrAlteracaoNaoPermitida indica mudança de vagas, prazo, previsão ou
	// logística fora do estado permitido para a etapa.
	ErrAlteracaoNaoPermitida = errors.New("alteração não permitida neste estado")
)

// gruposDasPosicoes são os seis grupos estáveis de vagas, sempre completos.
var gruposDasPosicoes = []string{
	"setter", "outside_hitter", "middle_blocker", "opposite", "libero", "unassigned",
}

// Etapa é o DTO compartilhado pelas listas e pelos detalhes. Os instantes
// são UTC em RFC3339 no JSON e o estado usa os slugs do banco.
type Etapa struct {
	ID                   string         `json:"id"`
	Categoria            string         `json:"categoria"`
	Liga                 string         `json:"liga"`
	Titulo               string         `json:"titulo"`
	Inicio               time.Time      `json:"inicio"`
	Local                string         `json:"local"`
	PrazoDisponibilidade time.Time      `json:"prazo_disponibilidade"`
	PrevisaoPublicacao   time.Time      `json:"previsao_publicacao"`
	Estado               string         `json:"estado"`
	Revisao              int            `json:"revisao"`
	Vagas                map[string]int `json:"vagas"`
}

// Escrita é o corpo civil da criação e da edição. A revisão esperada só é
// obrigatória na edição.
type Escrita struct {
	Categoria            string
	Liga                 string
	Titulo               string
	Local                string
	Inicio               time.Time
	PrazoDisponibilidade time.Time
	PrevisaoPublicacao   time.Time
	Vagas                map[string]int
	Revisao              *int
}

// Disponibilidade é a resposta do titular a uma etapa.
type Disponibilidade struct {
	Disponivel bool `json:"disponivel"`
	Revisao    int  `json:"revisao"`
}

// PedidoDeDisponibilidade é a escrita do atleta. A revisão é obrigatória,
// inclusive zero para a ausência de resposta.
type PedidoDeDisponibilidade struct {
	Disponivel bool
	Revisao    *int
}

// DetalheDoAtleta embute os campos da etapa e acrescenta a disponibilidade
// efetiva pelo relógio oficial e a resposta somente do titular.
type DetalheDoAtleta struct {
	Etapa
	DisponibilidadeAberta bool            `json:"disponibilidade_aberta"`
	Disponibilidade       *Disponibilidade `json:"disponibilidade"`
}

// Servico atende as rotas de ligas sobre o pool da API.
type Servico struct {
	pool    *pgxpool.Pool
	relogio func() time.Time
}

// NovoServico monta o serviço com o relógio oficial da API.
func NovoServico(pool *pgxpool.Pool) *Servico {
	return NovoServicoComRelogio(pool, time.Now)
}

// NovoServicoComRelogio monta o serviço com o relógio informado; nil vale
// time.Now. O relógio decide o prazo em todas as leituras e mutações.
func NovoServicoComRelogio(pool *pgxpool.Pool, relogio func() time.Time) *Servico {
	if relogio == nil {
		relogio = time.Now
	}
	return &Servico{pool: pool, relogio: relogio}
}

func (s *Servico) agora() time.Time {
	if s.relogio == nil {
		return time.Now()
	}
	return s.relogio()
}

// disponibilidadeAberta é o encerramento efetivo: só o estado persistido
// aberto com o instante anterior ao prazo mantém a janela aberta. No
// instante exato do prazo já fechou, mesmo com o job atrasado.
func disponibilidadeAberta(etapa Etapa, agora time.Time) bool {
	return etapa.Estado == "open_availability" && agora.Before(etapa.PrazoDisponibilidade)
}

// leitorSQL é satisfeito pelo pool e pela transação.
type leitorSQL interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// scanner é satisfeito por pgx.Row e pgx.Rows.
type scanner interface {
	Scan(destino ...any) error
}

var formatoDoUUID = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

func idDeEtapaValido(id string) bool {
	return formatoDoUUID.MatchString(id)
}

// colunasDaEtapa mantém a mesma projeção do DTO em todas as leituras.
const colunasDaEtapa = `
SELECT id::text, category_id, league_name, title, starts_at, location,
       availability_deadline_at, publication_forecast_at, status, revision
FROM league_stages`

// vagasIniciais devolve os seis grupos zerados, prontos para as vagas lidas.
func vagasIniciais() map[string]int {
	vagas := make(map[string]int, len(gruposDasPosicoes))
	for _, grupo := range gruposDasPosicoes {
		vagas[grupo] = 0
	}
	return vagas
}

func copiarVagas(origem map[string]int) map[string]int {
	copia := make(map[string]int, len(origem))
	for grupo, vagas := range origem {
		copia[grupo] = vagas
	}
	return copia
}

func vagasIguais(a, b map[string]int) bool {
	if len(a) != len(b) {
		return false
	}
	for grupo, vagas := range a {
		if b[grupo] != vagas {
			return false
		}
	}
	return true
}

// escanearEtapa lê o DTO de uma linha com as dez colunas da etapa.
func escanearEtapa(linha scanner) (Etapa, error) {
	var etapa Etapa
	if err := linha.Scan(
		&etapa.ID,
		&etapa.Categoria,
		&etapa.Liga,
		&etapa.Titulo,
		&etapa.Inicio,
		&etapa.Local,
		&etapa.PrazoDisponibilidade,
		&etapa.PrevisaoPublicacao,
		&etapa.Estado,
		&etapa.Revisao,
	); err != nil {
		return Etapa{}, err
	}
	etapa.Vagas = vagasIniciais()
	return etapa, nil
}

// carregarVagas preenche o mapa de vagas de uma etapa já aberto nos seis
// grupos. A leitura roda dentro da mesma visão ou transação da etapa.
func carregarVagas(ctx context.Context, leitor leitorSQL, etapaID string, vagas map[string]int) error {
	linhas, err := leitor.Query(ctx, `
SELECT position_group, vacancies
FROM league_stage_position_slots
WHERE stage_id = $1::uuid`, etapaID)
	if err != nil {
		return fmt.Errorf("consultar as vagas da etapa: %w", err)
	}
	defer linhas.Close()

	for linhas.Next() {
		var (
			grupo  string
			quant  int
		)
		if err := linhas.Scan(&grupo, &quant); err != nil {
			return fmt.Errorf("ler a vaga de um grupo da etapa: %w", err)
		}
		vagas[grupo] = quant
	}
	if err := linhas.Err(); err != nil {
		return fmt.Errorf("ler as vagas da etapa: %w", err)
	}
	return nil
}

// numaVisaoLida executa uma leitura em uma transação repetível e somente
// leitura, sempre desfeita ao final. A autorização e as projeções enxergam o
// mesmo instantâneo do banco.
func (s *Servico) numaVisaoLida(ctx context.Context, operacao func(leitorSQL) error) error {
	transacao, err := s.pool.BeginTx(ctx, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	})
	if err != nil {
		return fmt.Errorf("abrir a visão de leitura das ligas: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	return operacao(transacao)
}

// categoriaDoAtleta resolve a categoria aprovada da ficha vinculada ao papel,
// ao status e à versão de sessão confirmados na autorização.
func categoriaDoAtleta(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) (string, error) {
	return categoriaDoAtletaComBloqueio(ctx, leitor, usuarioID, versaoDaSessao, false)
}

// categoriaDoAtletaParaEscrita compartilha a checagem da autorização com
// FOR SHARE na conta e depois na ficha. As duas linhas ficam protegidas até o
// commit, então papel, status, versão de sessão e categoria não mudam entre a
// conferência e a gravação. A ordem users antes de athlete_profiles evita
// deadlock com as decisões administrativas.
func categoriaDoAtletaParaEscrita(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) (string, error) {
	return categoriaDoAtletaComBloqueio(ctx, leitor, usuarioID, versaoDaSessao, true)
}

func categoriaDoAtletaComBloqueio(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int, travar bool) (string, error) {
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return "", ErrSessaoRevogada
	}

	const (
		contaSemBloqueio = `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid`
		contaComBloqueio = `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid
FOR SHARE`
		fichaSemBloqueio = `
SELECT category_id
FROM athlete_profiles
WHERE user_id = $1::uuid`
		fichaComBloqueio = `
SELECT category_id
FROM athlete_profiles
WHERE user_id = $1::uuid
FOR SHARE`
	)

	conta := contaSemBloqueio
	ficha := fichaSemBloqueio
	if travar {
		conta = contaComBloqueio
		ficha = fichaComBloqueio
	}

	var (
		papel       string
		status      string
		versaoAtual int
	)
	err := leitor.QueryRow(ctx, conta, usuarioID).Scan(&papel, &status, &versaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrSessaoRevogada
	}
	if err != nil {
		return "", fmt.Errorf("consultar a conta do atleta: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return "", ErrSessaoRevogada
	}
	if papel != "athlete" || status != "active" {
		return "", ErrPapelNaoAutorizado
	}

	var categoria string
	err = leitor.QueryRow(ctx, ficha, usuarioID).Scan(&categoria)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrFichaAusente
	}
	if err != nil {
		return "", fmt.Errorf("consultar a categoria do atleta: %w", err)
	}
	return categoria, nil
}

// validarAdmin revalida dentro da visão ou transação a conta que o guarda já
// autorizou no início do pedido.
func validarAdmin(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) error {
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return ErrSessaoRevogada
	}

	var autorizado bool
	err := leitor.QueryRow(ctx, `
SELECT true
FROM users
WHERE id = $1::uuid
  AND role = 'admin'
  AND status = 'active'
  AND session_version = $2`, usuarioID, versaoDaSessao).Scan(&autorizado)
	if err == nil {
		return nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("consultar a conta do admin: %w", err)
	}

	var (
		papel       string
		status      string
		versaoAtual int
	)
	err = leitor.QueryRow(ctx, `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid`, usuarioID).Scan(&papel, &status, &versaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrSessaoRevogada
	}
	if err != nil {
		return fmt.Errorf("consultar a conta do admin: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return ErrSessaoRevogada
	}
	return ErrPapelNaoAutorizado
}

// categoriaNoCatalogo confere a categoria selecionada contra o catálogo.
func categoriaNoCatalogo(ctx context.Context, leitor leitorSQL, categoria string) error {
	if strings.TrimSpace(categoria) == "" {
		return ErrValidacao
	}
	var existe bool
	if err := leitor.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM categories WHERE id = $1)`, categoria).Scan(&existe); err != nil {
		return fmt.Errorf("consultar a categoria: %w", err)
	}
	if !existe {
		return ErrCategoriaInvalida
	}
	return nil
}

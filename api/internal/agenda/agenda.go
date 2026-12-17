// Package agenda concentra a gestão administrativa de eventos do clube
// (B08): publicação avulsa ou seriada semanal, leitura por categoria,
// edição e cancelamento por ocorrência, com revisão otimista e avisos
// transacionais na Central. As leituras e mutações revalidam a conta e a
// versão da sessão; as mutações serializam na linha da ocorrência e
// publicam os avisos na mesma transação.
package agenda

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	// ErrSessaoRevogada indica que a conta ou a versão de sessão mudou depois
	// da autorização. O chamador responde 401.
	ErrSessaoRevogada = errors.New("sessão revogada para a agenda")
	// ErrPapelNaoAutorizado indica que a conta deixou de ser um admin ativo
	// ou um atleta ativo, conforme a operação. O chamador responde 403.
	ErrPapelNaoAutorizado = errors.New("papel sem acesso à agenda")
	// ErrFichaAusente indica um atleta ativo sem ficha vinculada. O
	// chamador responde 500, como nas demais leituras do atleta.
	ErrFichaAusente = errors.New("ficha do atleta ausente")
	// ErrNaoEncontrado cobre a ocorrência inexistente e o ID malformado.
	// O chamador responde 404 sem revelar presença de terceiros.
	ErrNaoEncontrado = errors.New("evento não encontrado")
	// ErrCategoriaInvalida indica category_id ausente, desconhecido ou fora
	// do catálogo. O chamador responde 400.
	ErrCategoriaInvalida = errors.New("categoria fora do catálogo")
	// ErrValidacao indica corpo, tipo, data, horário, revisão ou chave de
	// idempotência inválidos. O chamador responde 400.
	ErrValidacao = errors.New("pedido de evento inválido")
	// ErrConflitoRevisao indica que outra escrita alterou a ocorrência antes
	// desta. O chamador responde 409.
	ErrConflitoRevisao = errors.New("revisão do evento desatualizada")
	// ErrConflitoIdempotencia indica a mesma chave de publicação reutilizada
	// com conteúdo diferente. O chamador responde 409.
	ErrConflitoIdempotencia = errors.New("chave de idempotência com outro conteúdo")
	// ErrEventoCancelado indica mutação sobre ocorrência já cancelada com a
	// revisão vigente. O chamador responde 409, como a revisão desatualizada
	// já consumida.
	ErrEventoCancelado = errors.New("evento já cancelado")
)

// Evento é o DTO compartilhado pela gestão de B08. CategoriaID é o slug do
// catálogo ou "all" para a audiência geral (NULL no banco); inicio e
// cancelado_em são instantes UTC em RFC3339 no JSON.
type Evento struct {
	ID          string     `json:"id"`
	CategoriaID string     `json:"category_id"`
	Tipo        string     `json:"tipo"`
	Titulo      string     `json:"titulo"`
	Inicio      time.Time  `json:"inicio"`
	Local       string     `json:"local"`
	Descricao   *string    `json:"descricao"`
	Revisao     int        `json:"revisao"`
	CanceladoEm *time.Time `json:"cancelado_em"`
}

// Escrita é o corpo civil da publicação de B08. Data e hora são
// interpretadas em America/Sao_Paulo; CategoriaID é o slug do catálogo ou
// a opção explícita "all". Descricao e RepetirAte são opcionais.
type Escrita struct {
	CategoriaID string
	Tipo        string
	Titulo      string
	Data        string
	Hora        string
	Local       string
	Descricao   string
	RepetirAte  string
}

// Edicao é o corpo civil do PATCH de uma ocorrência. A audiência não faz
// parte da edição: categoria e série são preservadas. Revisao é a revisão
// exibida no formulário e obrigatória.
type Edicao struct {
	Tipo      string
	Titulo    string
	Data      string
	Hora      string
	Local     string
	Descricao string
	Revisao   *int
}

// Servico atende as rotas administrativas e as leituras do atleta da
// agenda sobre o pool da API.
type Servico struct {
	pool    *pgxpool.Pool
	relogio func() time.Time
}

// NovoServico monta o serviço de agenda sobre o pool da API.
func NovoServico(pool *pgxpool.Pool) *Servico {
	return NovoServicoComRelogio(pool, time.Now)
}

// NovoServicoComRelogio monta o serviço com o relógio informado; nil vale
// time.Now. O relógio decide o mês corrente, os próximos itens e a
// referência dos aniversários nas leituras do atleta.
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

// leitorSQL é satisfeito pelo pool e pela transação de leitura.
type leitorSQL interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// scanner é satisfeito por pgx.Row e pgx.Rows.
type scanner interface {
	Scan(destino ...any) error
}

// colunasDoEvento mantém a mesma projeção do DTO em todas as leituras e
// escritas.
const colunasDoEvento = `
SELECT id::text, category_id, type, title, starts_at, location, description, revision, cancelled_at
FROM club_events`

var (
	formatoDaDataCivil = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	formatoDaHoraCivil = regexp.MustCompile(`^\d{2}:\d{2}$`)
	formatoDoUUID      = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	// tiposValidos é o catálogo fechado de tipos de evento do clube.
	tiposValidos = map[string]bool{
		"game":     true,
		"friendly": true,
		"tryout":   true,
		"social":   true,
	}
)

// fusoDoClube é America/Sao_Paulo. O fallback fixo cobre ambientes sem
// banco de fusos; o Brasil não aplica horário de verão desde 2019.
var fusoDoClube = carregarFusoDoClube()

func carregarFusoDoClube() *time.Location {
	if local, err := time.LoadLocation("America/Sao_Paulo"); err == nil {
		return local
	}
	return time.FixedZone("America/Sao_Paulo", -3*60*60)
}

// inicioDaDataCivil converte uma data AAAA-MM-DD no início do dia do clube.
func inicioDaDataCivil(valor string) (time.Time, error) {
	if !formatoDaDataCivil.MatchString(valor) {
		return time.Time{}, ErrValidacao
	}
	data, err := time.ParseInLocation("2006-01-02", valor, fusoDoClube)
	if err != nil {
		return time.Time{}, ErrValidacao
	}
	return data, nil
}

// horaDoDia converte HH:MM em hora e minuto, recusando valores fora do dia.
func horaDoDia(valor string) (int, int, error) {
	if !formatoDaHoraCivil.MatchString(valor) {
		return 0, 0, ErrValidacao
	}
	instante, err := time.Parse("15:04", valor)
	if err != nil {
		return 0, 0, ErrValidacao
	}
	return instante.Hour(), instante.Minute(), nil
}

// instanteCivil combina a data e o horário civis no fuso do clube.
func instanteCivil(data, hora string) (time.Time, error) {
	dia, err := inicioDaDataCivil(data)
	if err != nil {
		return time.Time{}, err
	}
	horaDoDia, minuto, err := horaDoDia(hora)
	if err != nil {
		return time.Time{}, err
	}
	return time.Date(dia.Year(), dia.Month(), dia.Day(), horaDoDia, minuto, 0, 0, fusoDoClube), nil
}

// inicioDoDia zera o horário conservando o fuso do instante.
func inicioDoDia(instante time.Time) time.Time {
	return time.Date(instante.Year(), instante.Month(), instante.Day(), 0, 0, 0, 0, instante.Location())
}

// idDeEventoValido evita enviar um ID malformado ao cast de uuid do
// PostgreSQL; um caminho inválido é tratado como ocorrência inexistente.
func idDeEventoValido(id string) bool {
	return formatoDoUUID.MatchString(id)
}

// escanearEvento lê o DTO de uma linha com as nove colunas do evento.
// category_id nulo vira "all" e os instantes são normalizados para UTC.
func escanearEvento(linha scanner) (Evento, error) {
	var (
		evento      Evento
		categoria   sql.NullString
		descricao   sql.NullString
		canceladoEm sql.NullTime
	)
	if err := linha.Scan(
		&evento.ID,
		&categoria,
		&evento.Tipo,
		&evento.Titulo,
		&evento.Inicio,
		&evento.Local,
		&descricao,
		&evento.Revisao,
		&canceladoEm,
	); err != nil {
		return Evento{}, err
	}
	if categoria.Valid {
		evento.CategoriaID = categoria.String
	} else {
		evento.CategoriaID = "all"
	}
	evento.Inicio = evento.Inicio.UTC()
	if descricao.Valid {
		valor := descricao.String
		evento.Descricao = &valor
	}
	if canceladoEm.Valid {
		valor := canceladoEm.Time.UTC()
		evento.CanceladoEm = &valor
	}
	return evento, nil
}

// numaVisaoLida executa uma leitura em uma transação repetível e somente
// leitura, sempre desfeita ao final. A autorização e a projeção enxergam o
// mesmo instantâneo do banco.
func (s *Servico) numaVisaoLida(ctx context.Context, operacao func(leitorSQL) error) error {
	transacao, err := s.pool.BeginTx(ctx, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	})
	if err != nil {
		return fmt.Errorf("abrir a visão de leitura da agenda: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	return operacao(transacao)
}

// validarAdmin revalida a conta do admin ativo na visão ou transação
// corrente, sem travar a linha.
func validarAdmin(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) error {
	return validarAdminComBloqueio(ctx, leitor, usuarioID, versaoDaSessao, false)
}

// validarAdminComBloqueio revalida dentro da transação a conta que o
// ExigirAdmin já autorizou no início do pedido. Na escrita, a linha da
// conta fica em FOR SHARE até o commit, na mesma ordem das demais
// mutações (ocorrência primeiro, conta depois); nas leituras não trava.
func validarAdminComBloqueio(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int, travar bool) error {
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return ErrSessaoRevogada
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
	)

	conta := contaSemBloqueio
	if travar {
		conta = contaComBloqueio
	}

	var (
		papel       string
		status      string
		versaoAtual int
	)
	err := leitor.QueryRow(ctx, conta, usuarioID).Scan(&papel, &status, &versaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrSessaoRevogada
	}
	if err != nil {
		return fmt.Errorf("consultar a conta do admin: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return ErrSessaoRevogada
	}
	if papel != "admin" || status != "active" {
		return ErrPapelNaoAutorizado
	}
	return nil
}

// categoriaNoCatalogo confere o slug contra o catálogo do clube. A opção
// "all" não passa por aqui: ela é a audiência geral explícita, tratada
// pelos chamadores antes da consulta.
func categoriaNoCatalogo(ctx context.Context, leitor leitorSQL, categoria string) error {
	if categoria == "" {
		return ErrCategoriaInvalida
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

// medição do CI, descartar
// segunda
// terceira

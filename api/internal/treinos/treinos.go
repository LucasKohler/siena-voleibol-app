// Package treinos concentra o cadastro, a edição e as consultas de sessões de
// treino por categoria (D1/D2). As leituras do atleta usam a categoria da
// própria ficha; as do admin recebem a categoria selecionada em B03. Toda
// operação revalida a conta e a versão da sessão antes de ler ou gravar, e as
// projeções de uma tela saem de uma mesma visão do PostgreSQL.
package treinos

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
	// da autorização. O chamador responde 401 e nenhum treino é projetado.
	ErrSessaoRevogada = errors.New("sessão revogada para treinos")
	// ErrPapelNaoAutorizado indica que a conta deixou de ser do atleta ou do
	// admin ativo que a sessão autorizou. O chamador responde 403.
	ErrPapelNaoAutorizado = errors.New("papel sem acesso aos treinos")
	// ErrFichaAusente indica uma conta de atleta ativa sem ficha. A leitura
	// falha fechada e o chamador responde 500.
	ErrFichaAusente = errors.New("ficha do atleta ausente")
	// ErrNaoEncontrado cobre a sessão inexistente, a de outra categoria e o ID
	// malformado. O chamador responde 404 sem revelar presença de terceiros.
	ErrNaoEncontrado = errors.New("treino não encontrado")
	// ErrCategoriaInvalida indica categoria fora do catálogo do clube.
	ErrCategoriaInvalida = errors.New("categoria fora do catálogo")
	// ErrValidacao indica corpo, data, horário ou chave inválidos.
	ErrValidacao = errors.New("pedido de treino inválido")
	// ErrConflitoRevisao indica que outra escrita alterou a sessão antes desta.
	ErrConflitoRevisao = errors.New("revisão do treino desatualizada")
	// ErrConflitoIdempotencia indica a mesma chave de criação reutilizada com
	// conteúdo diferente.
	ErrConflitoIdempotencia = errors.New("chave de idempotência com outro conteúdo")
	// ErrPrazoEncerrado indica uma gravação de resposta depois de início − 3h,
	// pelo relógio do servidor derivado depois do lock da sessão. O chamador
	// responde 403.
	ErrPrazoEncerrado = errors.New("prazo da resposta encerrado")
)

// Servico atende as rotas de treino sobre o pool da API. O relógio governa a
// fronteira da resposta (início−3h), as projeções de detalhe e o próximo
// treino; sem injeção vale o relógio de parede do processo.
type Servico struct {
	pool    *pgxpool.Pool
	relogio func() time.Time
}

// NovoServico monta o serviço de treinos sobre o pool da API.
func NovoServico(pool *pgxpool.Pool) *Servico {
	return NovoServicoComRelogio(pool, time.Now)
}

// NovoServicoComRelogio monta o serviço com o relógio informado; nil vale
// time.Now. É o mesmo ponto de injeção de ligas e agenda: a composição E2E
// alimenta todos com uma única fonte controlável, sem tocar nas regras.
func NovoServicoComRelogio(pool *pgxpool.Pool, relogio func() time.Time) *Servico {
	if relogio == nil {
		relogio = time.Now
	}
	return &Servico{pool: pool, relogio: relogio}
}

// agora lê o relógio do serviço; um Servico montado por fora dos
// construtores (testes dos pacotes vizinhos) segue em relógio de parede.
func (s *Servico) agora() time.Time {
	if s.relogio == nil {
		return time.Now()
	}
	return s.relogio()
}

// Sessao é o DTO compartilhado por listas, detalhe e resposta da criação. A
// categoria é o slug do catálogo e os instantes são UTC em RFC3339.
type Sessao struct {
	ID          string     `json:"id"`
	Categoria   string     `json:"categoria"`
	Titulo      string     `json:"titulo"`
	Inicio      time.Time  `json:"inicio"`
	Fim         *time.Time `json:"fim"`
	Local       string     `json:"local"`
	Observacoes string     `json:"observacoes"`
	Revisao     int        `json:"revisao"`
}

// ProximoTreino é o objeto direto da Home, sem envelope e sem categoria: o
// recorte já vem da sessão do atleta.
type ProximoTreino struct {
	ID       string     `json:"id"`
	Inicio   time.Time  `json:"inicio"`
	Fim      *time.Time `json:"fim"`
	Local    string     `json:"local"`
	Resposta string     `json:"resposta"`
}

// ListaDeTreinos é o envelope das listas e da resposta da criação.
type ListaDeTreinos struct {
	Treinos []Sessao `json:"treinos"`
}

// Totais é a distribuição sobre os atletas ativos da categoria.
type Totais struct {
	Going   int `json:"going"`
	Absent  int `json:"absent"`
	Pending int `json:"pending"`
	Total   int `json:"total"`
}

// RespostaDoAtleta é a resposta do titular dentro do detalhe de A13/A14.
type RespostaDoAtleta struct {
	Estado     string  `json:"estado"`
	Revisao    int     `json:"revisao"`
	Motivo     *string `json:"motivo"`
	Observacao *string `json:"observacao"`
}

// Confirmado é a projeção nominal de A13: somente nome e posição, sem o
// identificador interno da ficha.
type Confirmado struct {
	Nome    string `json:"nome"`
	Posicao string `json:"posicao"`
}

// ConfirmadoDoAdmin é a projeção administrativa de B03. O id é o vínculo
// opaco e estável da ficha, que separa homônimos; o restante preserva o
// contrato nominal de A13.
type ConfirmadoDoAdmin struct {
	ID      string `json:"id"`
	Nome    string `json:"nome"`
	Posicao string `json:"posicao"`
}

// Ausente é a projeção restrita à visão administrativa de B03. O id é o
// vínculo opaco e estável da ficha; motivo e observação só existem aqui.
type Ausente struct {
	ID         string  `json:"id"`
	Nome       string  `json:"nome"`
	Motivo     *string `json:"motivo"`
	Observacao *string `json:"observacao"`
}

// Pendente é a projeção nominal da visão administrativa de B03, com o vínculo
// opaco e estável da ficha.
type Pendente struct {
	ID   string `json:"id"`
	Nome string `json:"nome"`
}

// DetalheDoAtleta é o corpo de GET /api/atleta/treinos/{id}: a sessão, o
// prazo, a distribuição, os confirmados e a resposta do titular. As ausências
// e justificativas de terceiros não existem neste DTO.
type DetalheDoAtleta struct {
	Sessao         Sessao           `json:"sessao"`
	PrazoResposta  time.Time        `json:"prazo_resposta"`
	RespostaAberta bool             `json:"resposta_aberta"`
	Totais         Totais           `json:"totais"`
	Confirmados    []Confirmado     `json:"confirmados"`
	Resposta       RespostaDoAtleta `json:"resposta"`
}

// DetalheDoAdmin é o corpo de GET /api/admin/treinos/{id}: a sessão, o prazo e
// as três listas nominais do acompanhamento de B03.
type DetalheDoAdmin struct {
	Sessao         Sessao              `json:"sessao"`
	PrazoResposta  time.Time           `json:"prazo_resposta"`
	RespostaAberta bool                `json:"resposta_aberta"`
	Totais         Totais              `json:"totais"`
	Confirmados    []ConfirmadoDoAdmin `json:"confirmados"`
	Ausentes       []Ausente           `json:"ausentes"`
	Pendentes      []Pendente          `json:"pendentes"`
}

// Escrita é o corpo civil compartilhado pelas escritas de B03. Data e horários
// são interpretados em America/Sao_Paulo; revisão e repetição são opcionais
// conforme a operação.
type Escrita struct {
	Categoria   string
	Titulo      string
	Data        string
	HoraInicio  string
	HoraFim     string
	Local       string
	Observacoes string
	RepetirAte  string
	Revisao     *int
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

var (
	formatoDaDataCivil = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	formatoDaHoraCivil = regexp.MustCompile(`^\d{2}:\d{2}$`)
	formatoDoUUID      = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
)

// fusoDoClube é America/Sao_Paulo. O fallback fixo cobre ambientes sem banco de
// fusos; o Brasil não aplica horário de verão desde 2019.
var fusoDoClube = carregarFusoDoClube()

func carregarFusoDoClube() *time.Location {
	if local, err := time.LoadLocation("America/Sao_Paulo"); err == nil {
		return local
	}
	return time.FixedZone("America/Sao_Paulo", -3*60*60)
}

// inicioDaDataCivil converte uma data YYYY-MM-DD no início do dia do clube.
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

// horaDoDia converte HH:mm em hora e minuto, recusando valores fora do dia.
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
	return time.Date(dia.Year(), dia.Month(), dia.Day(), horaDoDia, minuto, 0, 0, fusoDoClube), nil}

// inicioDoDia zera o horário conservando o fuso do instante.
func inicioDoDia(instante time.Time) time.Time {
	return time.Date(instante.Year(), instante.Month(), instante.Day(), 0, 0, 0, 0, instante.Location())
}

// idDeTreinoValido evita enviar um ID malformado ao cast de uuid do PostgreSQL;
// um caminho inválido é tratado como sessão inexistente.
func idDeTreinoValido(id string) bool {
	return formatoDoUUID.MatchString(id)
}

// escanearSessao lê o DTO de uma linha com as oito colunas da sessão.
func escanearSessao(linha scanner) (Sessao, error) {
	var (
		sessao Sessao
		fim    sql.NullTime
		notas  sql.NullString
	)
	if err := linha.Scan(
		&sessao.ID,
		&sessao.Categoria,
		&sessao.Titulo,
		&sessao.Inicio,
		&fim,
		&sessao.Local,
		&notas,
		&sessao.Revisao,
	); err != nil {
		return Sessao{}, err
	}
	if fim.Valid {
		valor := fim.Time
		sessao.Fim = &valor
	}
	if notas.Valid {
		sessao.Observacoes = notas.String
	}
	return sessao, nil
}

// numaVisaoLida executa uma leitura em uma transação repetível e somente
// leitura, sempre desfeita ao final. A autorização e as projeções enxergam o
// mesmo instantâneo do banco, então uma reclassificação concorrente não mistura
// categorias dentro da mesma resposta.
func (s *Servico) numaVisaoLida(ctx context.Context, operacao func(leitorSQL) error) error {
	transacao, err := s.pool.BeginTx(ctx, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	})
	if err != nil {
		return fmt.Errorf("abrir a visão de leitura dos treinos: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	return operacao(transacao)
}

// categoriaDoAtleta resolve a categoria aprovada da ficha vinculada ao papel,
// ao status e à versão de sessão confirmados na autorização. As leituras não
// travam as linhas; a escrita usa categoriaDoAtletaParaEscrita.
func categoriaDoAtleta(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) (string, error) {
	return categoriaDoAtletaComBloqueio(ctx, leitor, usuarioID, versaoDaSessao, false)
}

// categoriaDoAtletaParaEscrita compartilha a checagem da autorização com
// FOR SHARE na conta e depois na ficha. As duas linhas ficam protegidas até o
// commit, então papel, status, versão de sessão e categoria não mudam entre a
// conferência e a gravação da resposta. A ordem users antes de
// athlete_profiles é a mesma das decisões administrativas e evita deadlock.
func categoriaDoAtletaParaEscrita(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) (string, error) {
	return categoriaDoAtletaComBloqueio(ctx, leitor, usuarioID, versaoDaSessao, true)
}

// categoriaDoAtletaComBloqueio usa SQL estático nas duas variantes, como a
// revalidação da caixa de notificações. O modo de lock só entra na transação
// de gravação.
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

// validarAdmin revalida dentro da visão ou transação de leitura a conta que o
// guarda já autorizou no início do pedido. As escritas usam
// validarAdminComBloqueio.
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

// validarAdminComBloqueio revalida o admin ativo com a linha da conta em
// FOR SHARE. A conta fica travada contra revogação, desativação ou troca de
// papel concorrente até o commit da escrita, na mesma ordem das demais
// mutações: a linha alvo (treino) primeiro, quando existe, e a conta depois.
func validarAdminComBloqueio(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) error {
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return ErrSessaoRevogada
	}

	var (
		papel       string
		status      string
		versaoAtual int
	)
	err := leitor.QueryRow(ctx, `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid
FOR SHARE`, usuarioID).Scan(&papel, &status, &versaoAtual)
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

// categoriaNoCatalogo confere a categoria selecionada em B03.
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

// Package perfil lê a ficha do atleta autenticado. A Home usa o resumo de
// apresentação e a categoria aprovada; as edições de A22 pertencem ao change de
// perfil e reutilizam a mesma leitura.
package perfil

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	// ErrSessaoRevogada indica que a conta ou a versão de sessão mudou depois
	// da autorização. O chamador responde 401 e nenhuma ficha é devolvida.
	ErrSessaoRevogada = errors.New("sessão revogada para a Home")
	// ErrPapelNaoAutorizado indica que a conta deixou de ser do atleta ativo
	// que a sessão autorizou. O chamador responde 403.
	ErrPapelNaoAutorizado = errors.New("papel sem acesso à Home")
	// ErrFichaAusente indica uma conta de atleta ativa sem ficha ou sem
	// categoria válida. A leitura falha fechada e o chamador responde 500.
	ErrFichaAusente = errors.New("ficha do atleta ausente")
)

// AtletaDaHome é a identidade de apresentação do atleta: o que A07/A08 mostram
// antes dos cards. Posição secundária e camisa são opcionais na ficha.
type AtletaDaHome struct {
	Nome              string  `json:"name"`
	PosicaoPrincipal  string  `json:"primary_position"`
	PosicaoSecundaria *string `json:"secondary_position"`
	NumeroDaCamisa    *int    `json:"jersey_number"`
}

// CategoriaDaHome é a categoria aprovada que recorta a Home: o nível escolhe
// A07/A08 e o naipe aparece nos rótulos.
type CategoriaDaHome struct {
	ID     string `json:"id"`
	Nome   string `json:"name"`
	Genero string `json:"gender"`
	Nivel  string `json:"level"`
}

// EstadoFinanceiroDaHome é a contagem e a soma em centavos de um estado
// acionável (open ou overdue) do titular na categoria aprovada. Os dois
// inteiros JSON estão sempre presentes, inclusive zerados; o total é a soma
// exata de amount_cents (bigint), nunca um decimal em reais. TotalEmCentavos
// viaja como json.Number porque a soma de valores bigint persistíveis pode
// passar do int64 (e do inteiro seguro do JavaScript): o token JSON continua
// um número inteiro sem aspas, mas o valor exato sai do numeric do PostgreSQL
// como texto e nunca é estreitado para int64 nem para float.
type EstadoFinanceiroDaHome struct {
	Quantidade      int         `json:"count"`
	TotalEmCentavos json.Number `json:"total_cents"`
}

// CobrancasDaHome é o bloco "charges": sempre os dois estados acionáveis.
type CobrancasDaHome struct {
	EmAberto  EstadoFinanceiroDaHome `json:"open"`
	Atrasadas EstadoFinanceiroDaHome `json:"overdue"`
}

// ResumoDaHome é o corpo de GET /api/atleta/inicio.
type ResumoDaHome struct {
	Atleta    AtletaDaHome    `json:"athlete"`
	Categoria CategoriaDaHome `json:"category"`
	Cobrancas CobrancasDaHome `json:"charges"`
}

// Consulta lê a ficha no pool da API.
type Consulta struct {
	pool *pgxpool.Pool
}

// NovaConsulta monta a leitura de perfil sobre o pool da API.
func NovaConsulta(pool *pgxpool.Pool) *Consulta {
	return &Consulta{pool: pool}
}

// ResumoDaHome devolve a identidade de apresentação e a categoria da própria
// sessão, com o resumo financeiro do card Cobranças. O recorte vem sempre de
// athlete_profiles.category_id e de categories; nenhum valor enviado pelo
// cliente entra na consulta. A leitura é vinculada ao papel, ao status e à
// versão de sessão confirmados na autorização: uma recusa, reclassificação ou
// troca de senha confirmada durante a leitura responde 401/403 em vez de
// entregar a ficha. Uma conta de atleta ativa sem ficha falha fechada com
// ErrFichaAusente. Titular, categoria aprovada e os estados das cobranças são
// lidos num único comando SQL, logo no mesmo instantâneo da consulta
// autorizada: contam só as charges do titular na categoria atual da ficha em
// open/overdue, somadas em centavos exatos — sum(bigint) já é numeric no
// PostgreSQL, por isso a soma sai como texto e não é castada para bigint,
// cujo estouro derrubaria a Home inteira quando o total passa do int64.
func (c *Consulta) ResumoDaHome(ctx context.Context, usuarioID string, versaoDaSessao int) (ResumoDaHome, error) {
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return ResumoDaHome{}, ErrSessaoRevogada
	}

	var (
		resumo             ResumoDaHome
		secundaria         sql.NullString
		camisa             sql.NullInt32
		quantidadeEmAberto int64
		quantidadeAtrasada int64
		totalEmAbertoTexto string
		totalAtrasadoTexto string
	)
	err := c.pool.QueryRow(ctx, `
SELECT p.name,
       p.primary_position,
       p.secondary_position,
       p.jersey_number,
       c.id,
       c.name,
       c.gender,
       c.level,
       COALESCE(financeiro.quantidade_em_aberto, 0),
       COALESCE(financeiro.total_em_aberto_centavos, '0'),
       COALESCE(financeiro.quantidade_atrasada, 0),
       COALESCE(financeiro.total_atrasado_centavos, '0')
FROM users u
JOIN athlete_profiles p ON p.user_id = u.id
JOIN categories c ON c.id = p.category_id
LEFT JOIN LATERAL (
    SELECT count(*) FILTER (WHERE ch.status = 'open') AS quantidade_em_aberto,
           COALESCE(sum(ch.amount_cents) FILTER (WHERE ch.status = 'open'), 0)::text AS total_em_aberto_centavos,
           count(*) FILTER (WHERE ch.status = 'overdue') AS quantidade_atrasada,
           COALESCE(sum(ch.amount_cents) FILTER (WHERE ch.status = 'overdue'), 0)::text AS total_atrasado_centavos
    FROM charges ch
    WHERE ch.athlete_id = u.id
      AND ch.category_id = p.category_id
      AND ch.status IN ('open', 'overdue')
) financeiro ON true
WHERE u.id = $1::uuid
  AND u.role = 'athlete'
  AND u.status = 'active'
  AND u.session_version = $2`, usuarioID, versaoDaSessao).Scan(
		&resumo.Atleta.Nome,
		&resumo.Atleta.PosicaoPrincipal,
		&secundaria,
		&camisa,
		&resumo.Categoria.ID,
		&resumo.Categoria.Nome,
		&resumo.Categoria.Genero,
		&resumo.Categoria.Nivel,
		&quantidadeEmAberto,
		&totalEmAbertoTexto,
		&quantidadeAtrasada,
		&totalAtrasadoTexto,
	)
	if err == nil {
		totalEmAberto, errTotal := inteiroExatoEmJSON(totalEmAbertoTexto)
		if errTotal != nil {
			return ResumoDaHome{}, errTotal
		}
		totalAtrasado, errTotal := inteiroExatoEmJSON(totalAtrasadoTexto)
		if errTotal != nil {
			return ResumoDaHome{}, errTotal
		}
		resumo.Cobrancas.EmAberto.Quantidade = int(quantidadeEmAberto)
		resumo.Cobrancas.EmAberto.TotalEmCentavos = totalEmAberto
		resumo.Cobrancas.Atrasadas.Quantidade = int(quantidadeAtrasada)
		resumo.Cobrancas.Atrasadas.TotalEmCentavos = totalAtrasado
		if secundaria.Valid {
			valor := secundaria.String
			resumo.Atleta.PosicaoSecundaria = &valor
		}
		if camisa.Valid {
			valor := int(camisa.Int32)
			resumo.Atleta.NumeroDaCamisa = &valor
		}
		return resumo, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return ResumoDaHome{}, fmt.Errorf("consultar o resumo da Home: %w", err)
	}

	// Sem ficha autorizada, relê a conta para distinguir a revogação do papel
	// alterado da falha de persistência (ficha ausente). A versão vem antes do
	// papel, como na autorização: uma sessão revogada responde 401 mesmo que o
	// papel também tenha mudado.
	if err := classificarFichaAusente(ctx, c.pool, usuarioID, versaoDaSessao); err != nil {
		return ResumoDaHome{}, err
	}
	return ResumoDaHome{}, ErrFichaAusente
}

// inteiroExatoEmJSON normaliza a soma textual exata que o PostgreSQL devolve
// para sum(bigint) (numeric) como um json.Number inteiro: o token sai sem
// aspas no JSON, com todos os dígitos, mesmo acima do int64. O racional exato
// só confere a forma inteira e reconstrói a grafia decimal canônica, sem
// passar por float; qualquer texto fora dessa forma falha fechado em vez de
// virar um total aproximado.
func inteiroExatoEmJSON(texto string) (json.Number, error) {
	valor, ok := new(big.Rat).SetString(strings.TrimSpace(texto))
	if !ok || !valor.IsInt() {
		return "", fmt.Errorf("total em centavos fora do formato inteiro exato: %q", texto)
	}
	return json.Number(valor.Num().String()), nil
}

// consultadorDeConta é satisfeito pelo pool e pela transação da edição.
type consultadorDeConta interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// classificarFichaAusente relê a conta quando a consulta da ficha não achou
// linha. Devolve ErrSessaoRevogada para conta removida ou versão antiga,
// ErrPapelNaoAutorizado para conta que deixou de ser atleta ativa e nil quando
// a conta continua autorizada, mas a ficha realmente não existe.
func classificarFichaAusente(ctx context.Context, consulta consultadorDeConta, usuarioID string, versaoDaSessao int) error {
	var (
		papel       string
		status      string
		versaoAtual int
	)
	err := consulta.QueryRow(ctx, `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid`, usuarioID).Scan(&papel, &status, &versaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrSessaoRevogada
	}
	if err != nil {
		return fmt.Errorf("consultar a conta do perfil: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return ErrSessaoRevogada
	}
	if papel != "athlete" || status != "active" {
		return ErrPapelNaoAutorizado
	}
	return nil
}

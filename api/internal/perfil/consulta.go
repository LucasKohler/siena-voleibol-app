// Package perfil lê a ficha do atleta autenticado. A Home usa o resumo de
// apresentação e a categoria aprovada; as edições de A22 pertencem ao change de
// perfil e reutilizam a mesma leitura.
package perfil

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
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

// ResumoDaHome é o corpo de GET /api/atleta/inicio.
type ResumoDaHome struct {
	Atleta    AtletaDaHome    `json:"athlete"`
	Categoria CategoriaDaHome `json:"category"`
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
// sessão. O recorte vem sempre de athlete_profiles.category_id e de
// categories; nenhum valor enviado pelo cliente entra na consulta. A leitura é
// vinculada ao papel, ao status e à versão de sessão confirmados na
// autorização: uma recusa, reclassificação ou troca de senha confirmada durante
// a leitura responde 401/403 em vez de entregar a ficha. Uma conta de atleta
// ativa sem ficha falha fechada com ErrFichaAusente.
func (c *Consulta) ResumoDaHome(ctx context.Context, usuarioID string, versaoDaSessao int) (ResumoDaHome, error) {
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return ResumoDaHome{}, ErrSessaoRevogada
	}

	var (
		resumo     ResumoDaHome
		secundaria sql.NullString
		camisa     sql.NullInt32
	)
	err := c.pool.QueryRow(ctx, `
SELECT p.name,
       p.primary_position,
       p.secondary_position,
       p.jersey_number,
       c.id,
       c.name,
       c.gender,
       c.level
FROM users u
JOIN athlete_profiles p ON p.user_id = u.id
JOIN categories c ON c.id = p.category_id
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
	)
	if err == nil {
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

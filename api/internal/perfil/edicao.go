package perfil

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
)

// Campos JSON estáveis de A22 devolvidos em error.field. O handler usa o mesmo
// nome do formulário para orientar a correção no campo rejeitado.
const (
	CampoRevisao           = "revision"
	CampoNome              = "name"
	CampoNascimento        = "birth_date"
	CampoPosicaoPrincipal  = "primary_position"
	CampoPosicaoSecundaria = "secondary_position"
	CampoNumeroDaCamisa    = "jersey_number"
	CampoContato           = "contact_phone"
	CampoPushTreino        = "push_training_reminders"
	CampoPushLigaECobranca = "push_league_and_billing"
)

// ErrDadosInvalidos indica um campo de A22 fora das regras de A03/A04. Nada é
// gravado e o chamador responde 422.
var ErrDadosInvalidos = errors.New("dados do perfil inválidos")

// ErrRevisaoConflito indica que a ficha mudou depois da leitura de A22. A
// edição não sobrescreve o estado mais novo; o chamador responde 409 e orienta
// recarregar.
var ErrRevisaoConflito = errors.New("revisão do perfil desatualizada")

// ErroDeCampo identifica qual campo de A22 foi rejeitado. O handler lê Campo
// para preencher error.field e mantém errors.Is(err, ErrDadosInvalidos) para o
// status e o código existentes.
type ErroDeCampo struct {
	Campo string
}

// Error preserva a mensagem genérica do erro de dados, acrescentando o campo
// apenas para diagnóstico interno.
func (e *ErroDeCampo) Error() string {
	return fmt.Sprintf("%s: %s", ErrDadosInvalidos.Error(), e.Campo)
}

// Unwrap mantém o erro de domínio reconhecido como ErrDadosInvalidos.
func (e *ErroDeCampo) Unwrap() error {
	return ErrDadosInvalidos
}

func erroDoCampo(campo string) error {
	return &ErroDeCampo{Campo: campo}
}

// AtletaDoPerfil é o bloco editável de A22. A data de nascimento completa só é
// devolvida ao próprio titular; os três últimos campos chegam como null quando
// não informados.
type AtletaDoPerfil struct {
	Nome              string  `json:"name"`
	Nascimento        string  `json:"birth_date"`
	PosicaoPrincipal  string  `json:"primary_position"`
	PosicaoSecundaria *string `json:"secondary_position"`
	NumeroDaCamisa    *int    `json:"jersey_number"`
	Contato           *string `json:"contact_phone"`
}

// CategoriaDoPerfil é a categoria de leitura exibida no cabeçalho de A22.
type CategoriaDoPerfil struct {
	ID     string `json:"id"`
	Nome   string `json:"name"`
	Genero string `json:"gender"`
	Nivel  string `json:"level"`
}

// PreferenciasDoPerfil são as duas opções persistidas por conta. Elas não
// concedem permissão do navegador nem substituem inscrição por dispositivo.
type PreferenciasDoPerfil struct {
	LembretesDeTreino bool `json:"push_training_reminders"`
	LigaECobranca     bool `json:"push_league_and_billing"`
}

// MeuPerfil é o corpo de GET e de PATCH /api/atleta/meu-perfil.
type MeuPerfil struct {
	Atleta       AtletaDoPerfil       `json:"athlete"`
	Categoria    CategoriaDoPerfil    `json:"category"`
	Preferencias PreferenciasDoPerfil `json:"preferences"`
	Revisao      int                  `json:"revision"`
}

// Edicao é a lista fechada de campos que o titular pode gravar. O HTTP já
// garantiu a presença dos campos obrigatórios e das preferências; a validação
// de domínio normaliza os valores pelas mesmas regras de A03/A04.
type Edicao struct {
	Revisao           int
	Nome              string
	Nascimento        string
	PosicaoPrincipal  string
	PosicaoSecundaria *string
	NumeroDaCamisa    *int
	Contato           *string
	LembretesDeTreino bool
	LigaECobranca     bool
}

// LerMeuPerfil devolve os dados do próprio titular, a categoria de leitura, as
// preferências e a revisão. O recorte vem sempre da sessão; nenhum ID de conta
// ou categoria enviado pelo cliente entra na consulta. Uma conta revogada ou
// que deixou de ser atleta ativa responde 401/403, e uma conta ativa sem ficha
// falha fechada com ErrFichaAusente.
func (c *Consulta) LerMeuPerfil(ctx context.Context, usuarioID string, versaoDaSessao int) (MeuPerfil, error) {
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return MeuPerfil{}, ErrSessaoRevogada
	}

	atual, err := lerMeuPerfil(ctx, c.pool, usuarioID, versaoDaSessao)
	if err == nil {
		return atual, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return MeuPerfil{}, err
	}

	if err := classificarFichaAusente(ctx, c.pool, usuarioID, versaoDaSessao); err != nil {
		return MeuPerfil{}, err
	}
	return MeuPerfil{}, ErrFichaAusente
}

// EditarMeuPerfil grava dados e preferências na mesma transação, condicionada
// à conta ativa, à versão de sessão e à revisão informada. A conta é travada
// antes da ficha, na mesma ordem das decisões administrativas; a revisão é
// conferida depois do bloqueio, então dois salvamentos simultâneos da mesma
// revisão deixam exatamente um vencedor e o outro recebe ErrRevisaoConflito.
func (c *Consulta) EditarMeuPerfil(ctx context.Context, usuarioID string, versaoDaSessao int, edicao Edicao) (MeuPerfil, error) {
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return MeuPerfil{}, ErrSessaoRevogada
	}

	normalizada, err := normalizarEdicao(edicao)
	if err != nil {
		return MeuPerfil{}, err
	}

	// Read Committed explícito: depois de esperar o bloqueio da conta, a
	// leitura da ficha precisa enxergar o commit da edição concorrente.
	tx, err := c.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return MeuPerfil{}, fmt.Errorf("abrir a transação do perfil: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var (
		papel       string
		status      string
		versaoAtual int
	)
	err = tx.QueryRow(ctx, `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid
FOR UPDATE`, usuarioID).Scan(&papel, &status, &versaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return MeuPerfil{}, ErrSessaoRevogada
	}
	if err != nil {
		return MeuPerfil{}, fmt.Errorf("consultar a conta do perfil: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return MeuPerfil{}, ErrSessaoRevogada
	}
	if papel != "athlete" || status != "active" {
		return MeuPerfil{}, ErrPapelNaoAutorizado
	}

	var revisaoAtual int
	err = tx.QueryRow(ctx, `
SELECT profile_revision
FROM athlete_profiles
WHERE user_id = $1::uuid
FOR UPDATE`, usuarioID).Scan(&revisaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return MeuPerfil{}, ErrFichaAusente
	}
	if err != nil {
		return MeuPerfil{}, fmt.Errorf("consultar a revisão do perfil: %w", err)
	}
	if revisaoAtual != normalizada.Revisao {
		return MeuPerfil{}, ErrRevisaoConflito
	}

	if _, err := tx.Exec(ctx, `
UPDATE athlete_profiles
SET name = $2,
    birth_date = $3::date,
    primary_position = $4,
    secondary_position = $5,
    jersey_number = $6,
    contact_phone = $7,
    push_training_reminders = $8,
    push_league_and_billing = $9,
    profile_revision = profile_revision + 1,
    updated_at = now()
WHERE user_id = $1::uuid`,
		usuarioID,
		normalizada.Nome,
		normalizada.Nascimento,
		normalizada.PosicaoPrincipal,
		normalizada.PosicaoSecundaria,
		normalizada.NumeroDaCamisa,
		normalizada.Contato,
		normalizada.LembretesDeTreino,
		normalizada.LigaECobranca,
	); err != nil {
		return MeuPerfil{}, fmt.Errorf("gravar o perfil: %w", err)
	}

	atual, err := lerMeuPerfil(ctx, tx, usuarioID, versaoDaSessao)
	if err != nil {
		return MeuPerfil{}, fmt.Errorf("reler o perfil gravado: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return MeuPerfil{}, fmt.Errorf("confirmar a edição do perfil: %w", err)
	}
	return atual, nil
}

// lerMeuPerfil lê a ficha inteira na conexão ou transação indicada. A conta
// precisa continuar sendo atleta ativa e a versão de sessão precisa ser a
// atual; qualquer mudança devolve pgx.ErrNoRows para o chamador classificar.
func lerMeuPerfil(ctx context.Context, consulta consultadorDeConta, usuarioID string, versaoDaSessao int) (MeuPerfil, error) {
	var (
		atual      MeuPerfil
		secundaria sql.NullString
		camisa     sql.NullInt32
		contato    sql.NullString
	)

	err := consulta.QueryRow(ctx, `
SELECT p.name,
       p.birth_date::text,
       p.primary_position,
       p.secondary_position,
       p.jersey_number,
       p.contact_phone,
       c.id,
       c.name,
       c.gender,
       c.level,
       p.profile_revision,
       p.push_training_reminders,
       p.push_league_and_billing
FROM users u
JOIN athlete_profiles p ON p.user_id = u.id
JOIN categories c ON c.id = p.category_id
WHERE u.id = $1::uuid
  AND u.role = 'athlete'
  AND u.status = 'active'
  AND u.session_version = $2`, usuarioID, versaoDaSessao).Scan(
		&atual.Atleta.Nome,
		&atual.Atleta.Nascimento,
		&atual.Atleta.PosicaoPrincipal,
		&secundaria,
		&camisa,
		&contato,
		&atual.Categoria.ID,
		&atual.Categoria.Nome,
		&atual.Categoria.Genero,
		&atual.Categoria.Nivel,
		&atual.Revisao,
		&atual.Preferencias.LembretesDeTreino,
		&atual.Preferencias.LigaECobranca,
	)
	if err != nil {
		return MeuPerfil{}, err
	}

	if secundaria.Valid {
		valor := secundaria.String
		atual.Atleta.PosicaoSecundaria = &valor
	}
	if camisa.Valid {
		valor := int(camisa.Int32)
		atual.Atleta.NumeroDaCamisa = &valor
	}
	if contato.Valid {
		valor := contato.String
		atual.Atleta.Contato = &valor
	}
	return atual, nil
}

// normalizarEdicao aplica as regras de A03/A04 à lista fechada de A22. Um
// valor rejeitado devolve ErroDeCampo com o nome JSON estável do campo. A
// posição secundária, a camisa e o contato vazios são limpos para null, como
// uma remoção explícita do formulário.
func normalizarEdicao(edicao Edicao) (Edicao, error) {
	if edicao.Revisao <= 0 {
		return Edicao{}, erroDoCampo(CampoRevisao)
	}

	edicao.Nome = strings.TrimSpace(edicao.Nome)
	if edicao.Nome == "" {
		return Edicao{}, erroDoCampo(CampoNome)
	}

	nascimento, ok := cadastro.NormalizarNascimento(edicao.Nascimento)
	if !ok {
		return Edicao{}, erroDoCampo(CampoNascimento)
	}
	edicao.Nascimento = nascimento

	edicao.PosicaoPrincipal = strings.TrimSpace(edicao.PosicaoPrincipal)
	if !cadastro.PosicaoDaTelaValida(edicao.PosicaoPrincipal) {
		return Edicao{}, erroDoCampo(CampoPosicaoPrincipal)
	}

	if edicao.PosicaoSecundaria != nil {
		secundaria := strings.TrimSpace(*edicao.PosicaoSecundaria)
		if secundaria == "" {
			edicao.PosicaoSecundaria = nil
		} else if !cadastro.PosicaoDaTelaValida(secundaria) {
			return Edicao{}, erroDoCampo(CampoPosicaoSecundaria)
		} else {
			edicao.PosicaoSecundaria = &secundaria
		}
	}

	if !cadastro.NumeroDaCamisaValido(edicao.NumeroDaCamisa) {
		return Edicao{}, erroDoCampo(CampoNumeroDaCamisa)
	}

	if edicao.Contato != nil {
		contato := strings.TrimSpace(*edicao.Contato)
		if contato == "" {
			edicao.Contato = nil
		} else {
			normalizado := autenticacao.NormalizarTelefone(contato)
			if normalizado == "" {
				return Edicao{}, erroDoCampo(CampoContato)
			}
			edicao.Contato = &normalizado
		}
	}

	return edicao, nil
}

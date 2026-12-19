// Package clube lê o diretório do Clube de A18/A19. A leitura parte sempre da
// categoria aprovada na ficha da sessão: o cliente não escolhe a categoria, e
// cada tipo de membro tem a sua própria projeção, sem telefone nem nascimento
// completo. Os indicadores aditivos derivam de treinos, convocações e criação
// da ficha, nunca do nascimento. O contato de WhatsApp só é resolvido no
// destino explícito do botão de A19.
//
// A autorização da sessão e todas as projeções de uma operação são lidas na
// mesma visão repetível e somente leitura do PostgreSQL. Assim, uma
// reclassificação concorrente de quem consulta não combina a categoria antiga
// (usada na autorização) com o elenco ou contato de outra categoria: o
// resultado é sempre um estado que existiu de forma consistente.
package clube

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	// ErrSessaoRevogada indica que a conta ou a versão de sessão mudou depois
	// da autorização. O chamador responde 401.
	ErrSessaoRevogada = errors.New("sessão revogada para o Clube")
	// ErrPapelNaoAutorizado indica que a conta deixou de ser do atleta ativo
	// que a sessão autorizou. O chamador responde 403.
	ErrPapelNaoAutorizado = errors.New("papel sem acesso ao Clube")
	// ErrCategoriaAusente indica uma conta de atleta ativa sem ficha ou sem
	// categoria válida. A leitura falha fechada e o chamador responde 500.
	ErrCategoriaAusente = errors.New("ficha do atleta ausente para o Clube")
	// ErrMembroNaoEncontrado cobre membro inexistente, de outra categoria,
	// pendente, recusado, tipo inválido e contato ausente. O chamador responde
	// o mesmo 404 para todos, sem revelar a existência fora do recorte.
	ErrMembroNaoEncontrado = errors.New("membro fora do diretório da categoria")
)

// leitorSQL é o subconjunto comum entre o pool e a transação de leitura, para
// a autorização e as projeções rodarem na mesma visão.
type leitorSQL interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// Categoria é o recorte exibido em A18/A19.
type Categoria struct {
	ID   string `json:"id"`
	Nome string `json:"name"`
}

// Atleta é a projeção da listagem: nome e posições para a busca e o filtro de
// A18. A posição secundária é opcional na ficha.
type Atleta struct {
	ID                string  `json:"id"`
	Nome              string  `json:"name"`
	PosicaoPrincipal  string  `json:"primary_position"`
	PosicaoSecundaria *string `json:"secondary_position"`
}

// Comissao é a projeção da seção própria de A18, com a função do clube.
type Comissao struct {
	ID     string `json:"id"`
	Nome   string `json:"name"`
	Funcao string `json:"function_label"`
}

// Constantes institucionais do clube exibidas no cabeçalho de A18/A19.
const (
	cidadeDoClube   = "Porto Alegre"
	anoFundacaoClube = 2000
)

// Lista é o corpo de GET /api/atleta/clube/membros. As seções vazias chegam
// como [] para A18 distinguir a ausência do carregamento. TotalMembrosClube,
// Cidade e AnoFundacao são dados institucionais opcionais e retrocompatíveis.
type Lista struct {
	Categoria         Categoria  `json:"category"`
	Atletas           []Atleta   `json:"athletes"`
	Comissao          []Comissao `json:"staff"`
	TotalMembrosClube int        `json:"total_membros_clube"`
	Cidade            string     `json:"cidade"`
	AnoFundacao       int        `json:"ano_fundacao"`
}

// FichaDoAtleta é a projeção de A19 para atleta: dia/mês do nascimento e o
// booleano de contato, nunca a data completa ou o telefone. Indicadores
// opcionais de frequência, convocações e ano de entrada na categoria são
// adicionados sem expor nascimento nem contato.
type FichaDoAtleta struct {
	ID                         string    `json:"id"`
	Nome                       string    `json:"name"`
	Categoria                  Categoria `json:"category"`
	PosicaoPrincipal           string    `json:"primary_position"`
	PosicaoSecundaria          *string   `json:"secondary_position"`
	NumeroDaCamisa             *int      `json:"jersey_number"`
	DiaDoNascimento            int       `json:"birth_day"`
	MesDoNascimento            int       `json:"birth_month"`
	TemWhatsapp                bool      `json:"has_whatsapp_contact"`
	FrequenciaTreinosPercentual *int      `json:"frequencia_treinos_percentual"`
	TotalConvocacoes           int       `json:"total_convocacoes"`
	AnoEntrada                 *int      `json:"ano_entrada"`
}

// FichaDaComissao é a projeção de A19 para comissão: nome, categoria, função
// e o ano de entrada do vínculo, sem dados de atleta nem contato.
type FichaDaComissao struct {
	ID         string    `json:"id"`
	Nome       string    `json:"name"`
	Categoria  Categoria `json:"category"`
	Funcao     string    `json:"function_label"`
	AnoEntrada *int      `json:"ano_entrada"`
}

// Consulta lê o diretório no pool da API.
type Consulta struct {
	pool *pgxpool.Pool
}

// NovaConsulta monta a leitura do Clube sobre o pool da API.
func NovaConsulta(pool *pgxpool.Pool) *Consulta {
	return &Consulta{pool: pool}
}

// MembrosDaCategoria devolve somente os atletas ativos e os vínculos de
// comissão da categoria da própria sessão, cada seção ordenada por nome e ID.
// A categoria enviada pelo cliente não entra na assinatura nem na consulta.
func (c *Consulta) MembrosDaCategoria(ctx context.Context, usuarioID string, versaoDaSessao int) (Lista, error) {
	var lista Lista
	err := c.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDaSessao(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}
		atletas, err := atletasDaCategoria(ctx, leitor, categoria.ID)
		if err != nil {
			return err
		}
		comissao, err := comissaoDaCategoria(ctx, leitor, categoria.ID)
		if err != nil {
			return err
		}
		totalDeMembros, err := totalDeMembrosDoClube(ctx, leitor)
		if err != nil {
			return err
		}

		lista = Lista{
			Categoria:         categoria,
			Atletas:           atletas,
			Comissao:          comissao,
			TotalMembrosClube: totalDeMembros,
			Cidade:            cidadeDoClube,
			AnoFundacao:       anoFundacaoClube,
		}
		return nil
	})
	if err != nil {
		return Lista{}, err
	}
	return lista, nil
}

// FichaDoAtleta devolve a projeção de A19 para um atleta visível na categoria
// da sessão. Membro de outra categoria, pendente ou recusado não é encontrado.
func (c *Consulta) FichaDoAtleta(ctx context.Context, usuarioID string, versaoDaSessao int, membroID string) (FichaDoAtleta, error) {
	var ficha FichaDoAtleta
	err := c.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDaSessao(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}

		membro, err := identificadorDoMembro(membroID)
		if err != nil {
			return err
		}

		var (
			secundaria  sql.NullString
			camisa      sql.NullInt32
			anoEntrada  int
			frequencia  sql.NullInt32
		)
		err = leitor.QueryRow(ctx, `
SELECT p.user_id::text,
       p.name,
       c.id,
       c.name,
       p.primary_position,
       p.secondary_position,
       p.jersey_number,
       EXTRACT(DAY FROM p.birth_date)::int,
       EXTRACT(MONTH FROM p.birth_date)::int,
       p.contact_phone IS NOT NULL,
       EXTRACT(YEAR FROM p.created_at)::int,
       (SELECT CASE
                 WHEN count(*) = 0 THEN NULL
                 ELSE round(100.0 * count(*) FILTER (WHERE a.status = 'going') / count(*))::int
               END
          FROM training_sessions t
          LEFT JOIN training_attendance a
                 ON a.training_id = t.id
                AND a.athlete_id = p.user_id
         WHERE t.category_id = p.category_id
           AND COALESCE(t.ends_at, t.starts_at) < now()
           AND COALESCE(t.ends_at, t.starts_at) >= u.created_at),
       (SELECT count(*)::int
          FROM call_ups cu
          JOIN league_stages ls ON ls.id = cu.stage_id
         WHERE cu.athlete_id = p.user_id
           AND ls.category_id = p.category_id)
FROM athlete_profiles p
JOIN users u ON u.id = p.user_id
JOIN categories c ON c.id = p.category_id
WHERE p.user_id = $1
  AND p.category_id = $2
  AND u.role = 'athlete'
  AND u.status = 'active'`, membro, categoria.ID).Scan(
			&ficha.ID,
			&ficha.Nome,
			&ficha.Categoria.ID,
			&ficha.Categoria.Nome,
			&ficha.PosicaoPrincipal,
			&secundaria,
			&camisa,
			&ficha.DiaDoNascimento,
			&ficha.MesDoNascimento,
			&ficha.TemWhatsapp,
			&anoEntrada,
			&frequencia,
			&ficha.TotalConvocacoes,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrMembroNaoEncontrado
		}
		if err != nil {
			return fmt.Errorf("consultar a ficha do atleta no Clube: %w", err)
		}

		if secundaria.Valid {
			valor := secundaria.String
			ficha.PosicaoSecundaria = &valor
		}
		if camisa.Valid {
			valor := int(camisa.Int32)
			ficha.NumeroDaCamisa = &valor
		}
		ano := anoEntrada
		ficha.AnoEntrada = &ano
		if frequencia.Valid {
			valor := int(frequencia.Int32)
			ficha.FrequenciaTreinosPercentual = &valor
		}
		return nil
	})
	if err != nil {
		return FichaDoAtleta{}, err
	}
	return ficha, nil
}

// FichaDaComissao devolve a projeção de A19 para um vínculo visível na
// categoria da sessão. O vínculo não tem contato nem campos de atleta.
func (c *Consulta) FichaDaComissao(ctx context.Context, usuarioID string, versaoDaSessao int, membroID string) (FichaDaComissao, error) {
	var ficha FichaDaComissao
	err := c.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDaSessao(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}

		membro, err := identificadorDoMembro(membroID)
		if err != nil {
			return err
		}

		var anoEntrada int
		err = leitor.QueryRow(ctx, `
SELECT s.id::text,
       s.display_name,
       s.function_label,
       c.id,
       c.name,
       EXTRACT(YEAR FROM s.created_at)::int
FROM category_staff s
JOIN categories c ON c.id = s.category_id
WHERE s.id = $1
  AND s.category_id = $2`, membro, categoria.ID).Scan(
			&ficha.ID,
			&ficha.Nome,
			&ficha.Funcao,
			&ficha.Categoria.ID,
			&ficha.Categoria.Nome,
			&anoEntrada,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrMembroNaoEncontrado
		}
		if err != nil {
			return fmt.Errorf("consultar a ficha da comissão no Clube: %w", err)
		}
		ano := anoEntrada
		ficha.AnoEntrada = &ano
		return nil
	})
	if err != nil {
		return FichaDaComissao{}, err
	}
	return ficha, nil
}

// ContatoWhatsapp revalida a categoria e a visibilidade do membro e devolve os
// dígitos do contato da ficha para o redirecionamento explícito de A19.
// users.phone é identificador de login e não vale como contato; contato
// ausente, removido ou membro que deixou de ser visível não é encontrado. A
// categoria e o contato pertencem à mesma visão: remover o contato ou
// reclassificar o membro não expõe um número que não existia no estado lido.
func (c *Consulta) ContatoWhatsapp(ctx context.Context, usuarioID string, versaoDaSessao int, membroID string) (string, error) {
	var digitos string
	err := c.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDaSessao(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}

		membro, err := identificadorDoMembro(membroID)
		if err != nil {
			return err
		}

		var contato sql.NullString
		err = leitor.QueryRow(ctx, `
SELECT p.contact_phone
FROM athlete_profiles p
JOIN users u ON u.id = p.user_id
WHERE p.user_id = $1
  AND p.category_id = $2
  AND u.role = 'athlete'
  AND u.status = 'active'`, membro, categoria.ID).Scan(&contato)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrMembroNaoEncontrado
		}
		if err != nil {
			return fmt.Errorf("consultar o contato do Clube: %w", err)
		}

		digitos = apenasDigitos(contato.String)
		if !contato.Valid || digitos == "" {
			return ErrMembroNaoEncontrado
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return digitos, nil
}

// numaVisaoLida executa uma operação de leitura em uma transação repetível e
// somente leitura, sempre desfeita ao final. O primeiro comando fixa o
// instantâneo, então a autorização da sessão e as projeções enxergam o mesmo
// estado: uma reclassificação concorrente não mistura categorias dentro de uma
// resposta. A transação é só de leitura e o rollback descarta qualquer efeito,
// inclusive se um passo futuro passar a escrever.
func (c *Consulta) numaVisaoLida(ctx context.Context, operacao func(leitorSQL) error) error {
	transacao, err := c.pool.BeginTx(ctx, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	})
	if err != nil {
		return fmt.Errorf("abrir a visão de leitura do Clube: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	return operacao(transacao)
}

// categoriaDaSessao resolve a categoria aprovada da ficha vinculada ao papel,
// ao status e à versão de sessão confirmados na autorização, na mesma visão
// das projeções. Uma revogação, recusa ou reclassificação concorrente responde
// 401/403 em vez de ler o diretório; uma conta de atleta ativa sem ficha falha
// fechada.
func categoriaDaSessao(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) (Categoria, error) {
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return Categoria{}, ErrSessaoRevogada
	}

	var categoria Categoria
	err := leitor.QueryRow(ctx, `
SELECT c.id, c.name
FROM users u
JOIN athlete_profiles p ON p.user_id = u.id
JOIN categories c ON c.id = p.category_id
WHERE u.id = $1::uuid
  AND u.role = 'athlete'
  AND u.status = 'active'
  AND u.session_version = $2`, usuarioID, versaoDaSessao).Scan(&categoria.ID, &categoria.Nome)
	if err == nil {
		return categoria, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return Categoria{}, fmt.Errorf("consultar a categoria do Clube: %w", err)
	}

	// Sem ficha autorizada, relê a conta para distinguir a revogação do papel
	// alterado da falha de persistência (ficha ausente). A versão vem antes do
	// papel, como na autorização da Home.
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
		return Categoria{}, ErrSessaoRevogada
	}
	if err != nil {
		return Categoria{}, fmt.Errorf("consultar a conta do Clube: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return Categoria{}, ErrSessaoRevogada
	}
	if papel != "athlete" || status != "active" {
		return Categoria{}, ErrPapelNaoAutorizado
	}
	return Categoria{}, ErrCategoriaAusente
}

// atletasDaCategoria projeta o elenco ativo da categoria, ordenado por nome e
// ID, sem campos que pertencem só à ficha.
func atletasDaCategoria(ctx context.Context, leitor leitorSQL, categoriaID string) ([]Atleta, error) {
	linhas, err := leitor.Query(ctx, `
SELECT p.user_id::text, p.name, p.primary_position, p.secondary_position
FROM athlete_profiles p
JOIN users u ON u.id = p.user_id
WHERE p.category_id = $1
  AND u.role = 'athlete'
  AND u.status = 'active'
ORDER BY p.name, p.user_id`, categoriaID)
	if err != nil {
		return nil, fmt.Errorf("consultar o elenco do Clube: %w", err)
	}
	defer linhas.Close()

	atletas := make([]Atleta, 0)
	for linhas.Next() {
		var (
			atleta     Atleta
			secundaria sql.NullString
		)
		if err := linhas.Scan(&atleta.ID, &atleta.Nome, &atleta.PosicaoPrincipal, &secundaria); err != nil {
			return nil, fmt.Errorf("ler o elenco do Clube: %w", err)
		}
		if secundaria.Valid {
			valor := secundaria.String
			atleta.PosicaoSecundaria = &valor
		}
		atletas = append(atletas, atleta)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("percorrer o elenco do Clube: %w", err)
	}
	return atletas, nil
}

// totalDeMembrosDoClube conta os membros ativos do clube inteiro: atletas
// ativos com ficha mais as pessoas distintas da comissão de todas as
// categorias. Contas sem ficha e papéis que não são de atleta ficam fora,
// como no diretório. category_staff não tem conta de usuário (o vínculo é só
// nome/função); por isso o mesmo profissional vinculado a mais de uma
// categoria ou função é desempatado pelo display_name normalizado, sem
// duplicar a pessoa na contagem.
func totalDeMembrosDoClube(ctx context.Context, leitor leitorSQL) (int, error) {
	var total int
	err := leitor.QueryRow(ctx, `
SELECT ((SELECT count(*)
           FROM athlete_profiles p
           JOIN users u ON u.id = p.user_id
          WHERE u.role = 'athlete'
            AND u.status = 'active')
      + (SELECT count(DISTINCT lower(btrim(display_name))) FROM category_staff))::int`).Scan(&total)
	if err != nil {
		return 0, fmt.Errorf("contar os membros do Clube: %w", err)
	}
	return total, nil
}

// comissaoDaCategoria projeta os vínculos explícitos da categoria, ordenados
// por nome e ID. Categoria sem vínculos devolve uma lista vazia, nunca null.
func comissaoDaCategoria(ctx context.Context, leitor leitorSQL, categoriaID string) ([]Comissao, error) {
	linhas, err := leitor.Query(ctx, `
SELECT s.id::text, s.display_name, s.function_label
FROM category_staff s
WHERE s.category_id = $1
ORDER BY s.display_name, s.id`, categoriaID)
	if err != nil {
		return nil, fmt.Errorf("consultar a comissão do Clube: %w", err)
	}
	defer linhas.Close()

	comissao := make([]Comissao, 0)
	for linhas.Next() {
		var membro Comissao
		if err := linhas.Scan(&membro.ID, &membro.Nome, &membro.Funcao); err != nil {
			return nil, fmt.Errorf("ler a comissão do Clube: %w", err)
		}
		comissao = append(comissao, membro)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("percorrer a comissão do Clube: %w", err)
	}
	return comissao, nil
}

// identificadorDoMembro valida o identificador do caminho antes de qualquer
// cast SQL: um valor que não é UUID não vira erro 500 nem alcança a consulta.
func identificadorDoMembro(membroID string) (pgtype.UUID, error) {
	var membro pgtype.UUID
	if err := membro.Scan(membroID); err != nil || !membro.Valid {
		return pgtype.UUID{}, ErrMembroNaoEncontrado
	}
	return membro, nil
}

// apenasDigitos remove a formatação do contato E.164 para o formato do wa.me,
// que não aceita o "+". O contato da ficha já é validado pelo CHECK do banco.
func apenasDigitos(contato string) string {
	return strings.Map(func(caractere rune) rune {
		if caractere >= '0' && caractere <= '9' {
			return caractere
		}
		return -1
	}, contato)
}

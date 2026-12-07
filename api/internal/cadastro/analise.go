package cadastro

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

// StatusPendente é o único estado em que a própria pessoa corrige a categoria:
// qualquer decisão administrativa encerra a análise.
const StatusPendente = "pending_approval"

var (
	// ErrSessaoRevogada indica que a conta ou a versão de sessão mudou depois
	// da autorização (recusa, reclassificação administrativa ou troca de
	// senha). O chamador responde 401 e nenhuma ficha é devolvida.
	ErrSessaoRevogada = errors.New("sessão revogada para a análise")
	// ErrPapelNaoAutorizado indica que a conta deixou de ser do atleta que a
	// sessão autorizou. O chamador responde 403.
	ErrPapelNaoAutorizado = errors.New("papel sem acesso à análise")
	// ErrAnaliseEncerrada indica que a decisão administrativa já encerrou a
	// análise antes da correção de categoria. O chamador preserva a decisão e
	// responde conflito.
	ErrAnaliseEncerrada = errors.New("análise do cadastro já encerrada")
)

// ResumoDaAnalise é o retorno de A06 e da correção de categoria: a ficha da
// própria conta com o estado atual, sem posição nem dado interno.
type ResumoDaAnalise struct {
	UsuarioID     string `json:"user_id"`
	Nome          string `json:"name"`
	Status        string `json:"status"`
	CategoriaID   string `json:"category_id"`
	CategoriaNome string `json:"category_name"`
	Revisao       int    `json:"revision"`
}

// ResumirAnalise lê a ficha e o estado da conta autenticada. O status atual
// permite que A06 encaminhe quem já foi aprovado para /inicio e que a edição de
// A05 saiba qual é a categoria vigente.
//
// A ficha é vinculada ao papel e à versão de sessão confirmados na autorização:
// a consulta só devolve a linha enquanto a conta continua a do atleta e a
// versão da sessão confere com a do banco. Assim, uma recusa ou reclassificação
// confirmada durante a leitura não entrega o perfil. Quando a ficha não vem, a
// conta é relida para distinguir a revogação (401) da falha de persistência
// (ficha ausente, 500).
func (s *Servico) ResumirAnalise(ctx context.Context, usuarioID string, versaoDaSessao int) (ResumoDaAnalise, error) {
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return ResumoDaAnalise{}, ErrSessaoRevogada
	}

	// Read Committed explícito: a consulta vinculada é a autoridade da leitura
	// e a releitura de classificação enxerga o último commit.
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return ResumoDaAnalise{}, fmt.Errorf("abrir a leitura do resumo da análise: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	resumo, encontrado, err := lerResumoAutorizado(ctx, tx, usuarioID, versaoDaSessao)
	if err != nil {
		return ResumoDaAnalise{}, err
	}
	if encontrado {
		if err := tx.Commit(ctx); err != nil {
			return ResumoDaAnalise{}, fmt.Errorf("concluir a leitura do resumo da análise: %w", err)
		}
		return resumo, nil
	}

	// Sem ficha autorizada, relê a conta. A versão vem antes do papel, como na
	// correção: uma sessão revogada responde 401 mesmo que o papel também
	// tenha mudado.
	var (
		papel       string
		versaoAtual int
	)
	err = tx.QueryRow(ctx, `
SELECT role, session_version
FROM users
WHERE id = $1::uuid`, usuarioID).Scan(&papel, &versaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return ResumoDaAnalise{}, ErrSessaoRevogada
	}
	if err != nil {
		return ResumoDaAnalise{}, fmt.Errorf("consultar a conta do resumo da análise: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return ResumoDaAnalise{}, ErrSessaoRevogada
	}
	if papel != "athlete" {
		return ResumoDaAnalise{}, ErrPapelNaoAutorizado
	}
	return ResumoDaAnalise{}, fmt.Errorf("ler o resumo da análise: ficha do atleta ausente")
}

// lerResumoAutorizado devolve a ficha somente quando a conta ainda é do atleta
// e a versão de sessão confere. O vínculo fica na mesma consulta que lê a
// ficha e o bloqueio compartilhado da conta serializa a leitura com a decisão
// administrativa: se a recusa ou reclassificação confirmar enquanto a leitura
// espera, a versão relida não confere e nenhuma ficha é devolvida.
func lerResumoAutorizado(ctx context.Context, consulta consultadorDeLinha, usuarioID string, versaoDaSessao int) (ResumoDaAnalise, bool, error) {
	var resumo ResumoDaAnalise
	err := consulta.QueryRow(ctx, `
SELECT u.id::text, p.name, u.status, p.category_id, c.name, u.revision
FROM users u
JOIN athlete_profiles p ON p.user_id = u.id
JOIN categories c ON c.id = p.category_id
WHERE u.id = $1::uuid
  AND u.role = 'athlete'
  AND u.session_version = $2
FOR SHARE OF u`, usuarioID, versaoDaSessao).Scan(
		&resumo.UsuarioID,
		&resumo.Nome,
		&resumo.Status,
		&resumo.CategoriaID,
		&resumo.CategoriaNome,
		&resumo.Revisao,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return ResumoDaAnalise{}, false, nil
	}
	if err != nil {
		return ResumoDaAnalise{}, false, fmt.Errorf("consultar o resumo da análise: %w", err)
	}
	return resumo, true, nil
}

// resumoDaAnalise lê a conta, a ficha e o nome da categoria em uma única
// consulta. Usado depois da atualização, dentro da mesma transação e com a
// conta já bloqueada, quando a versão e o papel são os que a transação
// validou.
func resumoDaAnalise(ctx context.Context, consulta consultadorDeLinha, usuarioID string) (ResumoDaAnalise, error) {
	var resumo ResumoDaAnalise
	err := consulta.QueryRow(ctx, `
SELECT u.id::text, p.name, u.status, p.category_id, c.name, u.revision
FROM users u
JOIN athlete_profiles p ON p.user_id = u.id
JOIN categories c ON c.id = p.category_id
WHERE u.id = $1::uuid`, usuarioID).Scan(
		&resumo.UsuarioID,
		&resumo.Nome,
		&resumo.Status,
		&resumo.CategoriaID,
		&resumo.CategoriaNome,
		&resumo.Revisao,
	)
	if err != nil {
		return ResumoDaAnalise{}, err
	}
	return resumo, nil
}

// CorrigirCategoria altera somente a categoria da ficha da própria solicitação.
// A conta e a ficha continuam as mesmas: nenhuma conta ou perfil novo nasce e o
// status permanece pendente. A transação bloqueia a conta antes da ficha, relê
// papel, status e versão de sessão e só então grava: uma revogação confirmada
// depois da autorização responde 401, um papel diferente responde 403 e uma
// decisão administrativa que encerrou a análise responde 409, sempre sem
// sobrescrever a ficha. A revisão incrementada na mesma transação avisa B02 de
// que a ficha mudou depois da leitura.
func (s *Servico) CorrigirCategoria(ctx context.Context, usuarioID string, versaoDaSessao int, categoriaID string) (ResumoDaAnalise, error) {
	categoriaID = strings.TrimSpace(categoriaID)
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return ResumoDaAnalise{}, ErrSessaoRevogada
	}

	// Read Committed explícito: depois de esperar o bloqueio, a leitura precisa
	// enxergar o commit da decisão administrativa.
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return ResumoDaAnalise{}, fmt.Errorf("abrir a transação da correção de categoria: %w", err)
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
		return ResumoDaAnalise{}, ErrSessaoRevogada
	}
	if err != nil {
		return ResumoDaAnalise{}, fmt.Errorf("consultar a análise do cadastro: %w", err)
	}
	// A ordem espelha a autorização: existência e versão (401), depois papel
	// (403) e por último o estado da análise (409). A reclassificação mantém a
	// conta pendente, mas incrementa a versão de sessão na mesma transação, e
	// por isso a correção antiga não sobrevive a ela.
	if versaoAtual != versaoDaSessao {
		return ResumoDaAnalise{}, ErrSessaoRevogada
	}
	if papel != "athlete" {
		return ResumoDaAnalise{}, ErrPapelNaoAutorizado
	}
	if status != StatusPendente {
		return ResumoDaAnalise{}, ErrAnaliseEncerrada
	}

	var categoriaExiste bool
	if err := tx.QueryRow(ctx, `
SELECT EXISTS (SELECT 1 FROM categories WHERE id = $1)`, categoriaID).Scan(&categoriaExiste); err != nil {
		return ResumoDaAnalise{}, fmt.Errorf("consultar a categoria da correção: %w", err)
	}
	if !categoriaExiste {
		return ResumoDaAnalise{}, ErrCategoriaInvalida
	}

	atualizacao, err := tx.Exec(ctx, `
UPDATE athlete_profiles
SET category_id = $2, updated_at = now()
WHERE user_id = $1::uuid`, usuarioID, categoriaID)
	if err != nil {
		return ResumoDaAnalise{}, fmt.Errorf("corrigir a categoria do atleta: %w", err)
	}
	if atualizacao.RowsAffected() == 0 {
		return ResumoDaAnalise{}, fmt.Errorf("corrigir a categoria do atleta: ficha ausente")
	}

	if _, err := tx.Exec(ctx, `
UPDATE users
SET revision = revision + 1, updated_at = now()
WHERE id = $1::uuid`, usuarioID); err != nil {
		return ResumoDaAnalise{}, fmt.Errorf("incrementar a revisão da análise: %w", err)
	}

	resumo, err := resumoDaAnalise(ctx, tx, usuarioID)
	if err != nil {
		return ResumoDaAnalise{}, fmt.Errorf("ler o resumo da análise corrigida: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return ResumoDaAnalise{}, fmt.Errorf("confirmar a correção de categoria: %w", err)
	}
	return resumo, nil
}

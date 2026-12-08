package cadastro

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
)

// tipoDoAvisoDeBoasVindas é o tipo fechado do aviso de aprovação e do push de
// boas-vindas. O destino da central e o TTL do push são derivados dele.
const tipoDoAvisoDeBoasVindas = "registration_approved"

// Ações registradas na trilha de auditoria de B02.
const (
	AcaoAprovar       = "approve"
	AcaoReclassificar = "reclassify"
	AcaoRecusar       = "reject"
	AcaoLiberar       = "release"

	StatusAtivo    = "active"
	StatusRecusado = "rejected"
)

var (
	// ErrRevisaoDesatualizada indica que a ficha mudou depois da leitura do
	// admin (por exemplo, uma correção de categoria em A05). O chamador
	// responde 409 sem sobrescrever a decisão existente.
	ErrRevisaoDesatualizada = errors.New("revisão da ficha desatualizada")
	// ErrCadastroNaoEncontrado indica que o identificador do caminho não é de
	// um cadastro de atleta.
	ErrCadastroNaoEncontrado = errors.New("cadastro não encontrado")
	// ErrSessaoDoAdminRevogada indica que a conta do admin sumiu ou a versão
	// da sessão avançou depois da autorização. O chamador responde 401.
	ErrSessaoDoAdminRevogada = errors.New("sessão do administrador revogada")
	// ErrAdminSemPermissao indica que a conta ainda existe, mas deixou de ser
	// um admin ativo. O chamador responde 403.
	ErrAdminSemPermissao = errors.New("administrador sem permissão ativa")
)

// DecisaoDoCadastro é o retorno das decisões de B02: o estado e a categoria
// resultantes, com a revisão nova que a próxima decisão precisa confirmar.
type DecisaoDoCadastro struct {
	UsuarioID     string `json:"user_id"`
	Status        string `json:"status"`
	CategoriaID   string `json:"category_id"`
	CategoriaNome string `json:"category_name"`
	Revisao       int    `json:"revision"`
}

// Aprovar torna a conta pendente em ativa mantendo a categoria vigente da
// ficha, inclusive a corrigida pelo atleta em A05. A sessão emitida durante a
// análise continua válida: a aprovação libera o acesso e não revoga o nível
// pendente. A decisão revalida o admin e confere status e revisão do alvo
// dentro da transação que grava.
func (s *Servico) Aprovar(ctx context.Context, adminID string, adminVersao int, usuarioID string, revisao int) (DecisaoDoCadastro, error) {
	return s.decidir(ctx, adminID, adminVersao, usuarioID, "", "", revisao, AcaoAprovar)
}

// Reclassificar troca a categoria da ficha por uma do catálogo e mantém a
// conta pendente. A versão de sessão avança na mesma transação, revogando as
// sessões emitidas antes da decisão. A decisão revalida o admin e confere
// status e revisão do alvo dentro da transação que grava.
func (s *Servico) Reclassificar(ctx context.Context, adminID string, adminVersao int, usuarioID, categoriaID string, revisao int) (DecisaoDoCadastro, error) {
	return s.decidir(ctx, adminID, adminVersao, usuarioID, strings.TrimSpace(categoriaID), "", revisao, AcaoReclassificar)
}

// Recusar move a conta pendente para "rejected" com o motivo opcional. A
// versão de sessão avança na mesma transação, revogando imediatamente as
// sessões emitidas antes da decisão, e a ficha e a senha são preservadas. A
// conta fica bloqueada até uma liberação explícita do admin.
func (s *Servico) Recusar(ctx context.Context, adminID string, adminVersao int, usuarioID string, revisao int, motivo string) (DecisaoDoCadastro, error) {
	return s.decidir(ctx, adminID, adminVersao, usuarioID, "", strings.TrimSpace(motivo), revisao, AcaoRecusar)
}

// Liberar aprova uma conta recusada na categoria confirmada pelo admin. A
// conta passa a "active", a versão de sessão avança (o titular entra em uma
// sessão nova) e a ficha ganha a categoria revisada. A decisão revalida o
// admin e confere status e revisão do alvo dentro da transação que grava.
func (s *Servico) Liberar(ctx context.Context, adminID string, adminVersao int, usuarioID, categoriaID string, revisao int) (DecisaoDoCadastro, error) {
	return s.decidir(ctx, adminID, adminVersao, usuarioID, strings.TrimSpace(categoriaID), "", revisao, AcaoLiberar)
}

// decidir aplica uma decisão de B02 na mesma ordem de bloqueios: o admin é
// revalidado, o alvo (somente conta de atleta) é bloqueado, o status exigido
// pela ação é conferido antes da revisão e a ficha é travada antes de qualquer
// gravação. Cada ação define o estado novo, a revogação de sessões e se a
// categoria da ficha muda; a linha de auditoria e a mudança compartilham a
// transação.
func (s *Servico) decidir(ctx context.Context, adminID string, adminVersao int, usuarioID, categoriaID, motivo string, revisao int, acao string) (DecisaoDoCadastro, error) {
	adminID = strings.TrimSpace(adminID)
	usuarioID = strings.TrimSpace(usuarioID)
	if adminID == "" || adminVersao <= 0 {
		return DecisaoDoCadastro{}, ErrSessaoDoAdminRevogada
	}
	// O caminho é validado antes de qualquer cast SQL: um identificador que
	// não é UUID não pode virar erro 500 nem alcançar uma consulta.
	var (
		adminUUID pgtype.UUID
		alvoUUID  pgtype.UUID
	)
	if err := adminUUID.Scan(adminID); err != nil || !adminUUID.Valid {
		return DecisaoDoCadastro{}, ErrSessaoDoAdminRevogada
	}
	if err := alvoUUID.Scan(usuarioID); err != nil || !alvoUUID.Valid {
		return DecisaoDoCadastro{}, ErrCadastroNaoEncontrado
	}
	if len(usuarioID) == 36 && !strings.EqualFold(usuarioID, alvoUUID.String()) {
		return DecisaoDoCadastro{}, ErrCadastroNaoEncontrado
	}
	if revisao <= 0 {
		return DecisaoDoCadastro{}, ErrDadosInvalidos
	}

	// A recusa só decide sobre pendências e a liberação só sobre contas
	// recusadas; a aprovação e a reclassificação só sobre pendências.
	statusExigido := StatusPendente
	if acao == AcaoLiberar {
		statusExigido = StatusRecusado
	}
	mudaCategoria := acao == AcaoReclassificar || acao == AcaoLiberar

	// Read Committed explícito: depois de esperar o bloqueio da conta, a
	// leitura precisa enxergar o commit da decisão concorrente.
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return DecisaoDoCadastro{}, fmt.Errorf("abrir a transação da decisão do cadastro: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// O admin é bloqueado primeiro, na mesma ordem em todas as decisões. O
	// FOR SHARE preserva papel, status e versão da sessão até o commit: uma
	// revogação concorrente espera a decisão terminar, em vez de deixá-la
	// gravar com uma autorização que já não existe.
	var (
		papelDoAdmin       string
		statusDoAdmin      string
		versaoAtualDoAdmin int
	)
	err = tx.QueryRow(ctx, `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid
FOR SHARE`, adminID).Scan(&papelDoAdmin, &statusDoAdmin, &versaoAtualDoAdmin)
	if errors.Is(err, pgx.ErrNoRows) {
		return DecisaoDoCadastro{}, ErrSessaoDoAdminRevogada
	}
	if err != nil {
		return DecisaoDoCadastro{}, fmt.Errorf("consultar o admin da decisão: %w", err)
	}
	if versaoAtualDoAdmin != adminVersao {
		return DecisaoDoCadastro{}, ErrSessaoDoAdminRevogada
	}
	if papelDoAdmin != "admin" || statusDoAdmin != "active" {
		return DecisaoDoCadastro{}, ErrAdminSemPermissao
	}
	if mudaCategoria && categoriaID == "" {
		return DecisaoDoCadastro{}, ErrCategoriaInvalida
	}

	// O alvo é distinto do admin: a seleção bloqueante só considera contas de
	// atleta. Assim uma decisão nunca trava ou altera uma conta administrativa.
	var (
		status       string
		revisaoAtual int
	)
	err = tx.QueryRow(ctx, `
SELECT status, revision
FROM users
WHERE id = $1::uuid AND role = 'athlete'
FOR UPDATE`, usuarioID).Scan(&status, &revisaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return DecisaoDoCadastro{}, ErrCadastroNaoEncontrado
	}
	if err != nil {
		return DecisaoDoCadastro{}, fmt.Errorf("consultar a conta da decisão: %w", err)
	}
	// O estado exigido pela ação vem antes da revisão: uma conta já aprovada,
	// recusada ou pendente responde review_closed mesmo que a revisão também
	// tenha avançado.
	if status != statusExigido {
		return DecisaoDoCadastro{}, ErrAnaliseEncerrada
	}
	if revisaoAtual != revisao {
		return DecisaoDoCadastro{}, ErrRevisaoDesatualizada
	}

	var categoriaAtual string
	err = tx.QueryRow(ctx, `
SELECT category_id
FROM athlete_profiles
WHERE user_id = $1::uuid
FOR UPDATE`, usuarioID).Scan(&categoriaAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return DecisaoDoCadastro{}, fmt.Errorf("decidir o cadastro: ficha do atleta ausente")
	}
	if err != nil {
		return DecisaoDoCadastro{}, fmt.Errorf("consultar a ficha da decisão: %w", err)
	}

	novaCategoria := categoriaAtual
	if mudaCategoria {
		var categoriaExiste bool
		if err := tx.QueryRow(ctx, `
SELECT EXISTS (SELECT 1 FROM categories WHERE id = $1)`, categoriaID).Scan(&categoriaExiste); err != nil {
			return DecisaoDoCadastro{}, fmt.Errorf("consultar a categoria da decisão: %w", err)
		}
		if !categoriaExiste {
			return DecisaoDoCadastro{}, ErrCategoriaInvalida
		}

		if _, err := tx.Exec(ctx, `
UPDATE athlete_profiles
SET category_id = $2, updated_at = now()
WHERE user_id = $1::uuid`, usuarioID, categoriaID); err != nil {
			return DecisaoDoCadastro{}, fmt.Errorf("reclassificar a ficha do atleta: %w", err)
		}
		novaCategoria = categoriaID
	}

	// A aprovação mantém a versão de sessão e ganha acesso sem novo login. As
	// demais decisões incrementam a versão na mesma transação: a recusa e a
	// liberação invalidam imediatamente as sessões emitidas antes da decisão
	// e a reclassificação mantém a conta pendente.
	switch acao {
	case AcaoAprovar:
		if _, err := tx.Exec(ctx, `
UPDATE users
SET status = $2, revision = revision + 1, updated_at = now()
WHERE id = $1::uuid`, usuarioID, StatusAtivo); err != nil {
			return DecisaoDoCadastro{}, fmt.Errorf("aprovar a conta do cadastro: %w", err)
		}
	case AcaoRecusar:
		if _, err := tx.Exec(ctx, `
UPDATE users
SET status = $2, rejection_reason = NULLIF($3, ''),
    revision = revision + 1, session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, usuarioID, StatusRecusado, motivo); err != nil {
			return DecisaoDoCadastro{}, fmt.Errorf("recusar a conta do cadastro: %w", err)
		}
	case AcaoLiberar:
		if _, err := tx.Exec(ctx, `
UPDATE users
SET status = $2, revision = revision + 1,
    session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, usuarioID, StatusAtivo); err != nil {
			return DecisaoDoCadastro{}, fmt.Errorf("liberar a conta do cadastro: %w", err)
		}
	default:
		if _, err := tx.Exec(ctx, `
UPDATE users
SET revision = revision + 1, session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, usuarioID); err != nil {
			return DecisaoDoCadastro{}, fmt.Errorf("manter a conta pendente na reclassificação: %w", err)
		}
	}

	// A trilha e a mudança da conta/ficha compartilham a transação: uma
	// decisão confirmada sempre tem o responsável e a categoria registrados.
	if _, err := tx.Exec(ctx, `
INSERT INTO cadastro_decisions (
  user_id, admin_id, action, previous_category_id, category_id, revision
)
VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6)`,
		usuarioID, adminID, acao, categoriaAtual, novaCategoria, revisaoAtual+1,
	); err != nil {
		return DecisaoDoCadastro{}, fmt.Errorf("registrar a decisão do cadastro: %w", err)
	}

	var decisao DecisaoDoCadastro
	if err := tx.QueryRow(ctx, `
SELECT u.id::text, u.status, p.category_id, c.name, u.revision
FROM users u
JOIN athlete_profiles p ON p.user_id = u.id
JOIN categories c ON c.id = p.category_id
WHERE u.id = $1::uuid`, usuarioID).Scan(
		&decisao.UsuarioID,
		&decisao.Status,
		&decisao.CategoriaID,
		&decisao.CategoriaNome,
		&decisao.Revisao,
	); err != nil {
		return DecisaoDoCadastro{}, fmt.Errorf("ler a decisão aplicada ao cadastro: %w", err)
	}

	// A aprovação e a liberação confirmam a transição para "active": o aviso de
	// boas-vindas e a fila das instalações consentidas usam a mesma transação,
	// então uma falha em qualquer um desfaz também a decisão. Recusa e
	// reclassificação não publicam. O envio externo fica para o executor.
	if acao == AcaoAprovar || acao == AcaoLiberar {
		if err := publicarBoasVindas(ctx, tx, usuarioID, decisao.CategoriaID, decisao.Revisao); err != nil {
			return DecisaoDoCadastro{}, err
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return DecisaoDoCadastro{}, fmt.Errorf("confirmar a decisão do cadastro: %w", err)
	}
	return decisao, nil
}

// publicarBoasVindas grava, na mesma transação que confirma a ativação, o
// aviso de aprovação em A21 e um item da fila por instalação ativa que
// consentiu receber a aprovação. O aviso independe do consentimento de push e
// do resultado do envio; a chave estável do evento preserva a linha e a leitura
// em uma repetição. A entrega nasce sem treino e sem fase, que é o formato do
// executor de fila para a aprovação, com a revisão da inscrição capturada no
// evento.
func publicarBoasVindas(ctx context.Context, transacao pgx.Tx, usuarioID, categoriaID string, revisao int) error {
	chave := fmt.Sprintf("%s:%s:%d", tipoDoAvisoDeBoasVindas, usuarioID, revisao)
	aviso := notificacoes.NovoAviso{
		DestinatarioID: usuarioID,
		CategoriaID:    &categoriaID,
		Tipo:           tipoDoAvisoDeBoasVindas,
		ChaveEvento:    chave,
		Titulo:         "Cadastro aprovado",
		Corpo:          "Seu cadastro foi aprovado. Sua conta está ativa.",
	}
	if err := notificacoes.Publicar(ctx, transacao, aviso); err != nil {
		return err
	}

	// O vínculo com o aviso é lido pela chave do evento na mesma transação: o
	// ON CONFLICT do publicador preserva a linha original e a fila aponta para
	// ela mesmo quando a publicação for repetida. Inscrição desativada, de
	// outra conta ou sem o consentimento de boas-vindas não gera entrega.
	if _, err := transacao.Exec(ctx, `
INSERT INTO push_deliveries (
  source_event_key, subscription_id, notification_id, subscription_revision
)
SELECT $1, s.id, n.id, s.revision
FROM push_subscriptions s
JOIN notifications n
  ON n.recipient_user_id = s.user_id
 AND n.type = $2
 AND n.source_event_key = $1
WHERE s.user_id = $3::uuid
  AND s.status = 'active'
  AND s.welcome_consent
ON CONFLICT (source_event_key, subscription_id) DO NOTHING`,
		chave, tipoDoAvisoDeBoasVindas, usuarioID); err != nil {
		return fmt.Errorf("enfileirar os pushes de boas-vindas: %w", err)
	}
	return nil
}

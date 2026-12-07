package autenticacao

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// Parâmetros de D4: o link de A20 vale 30 minutos, é de uso único e carrega o
// segredo no fragmento da URL, fora dos caminhos registrados pelos logs. O
// segredo é aleatório e o banco guarda somente o hash.
const (
	validadeDoAcessoDeRecuperacao = 30 * time.Minute
	caminhoDaRecuperacaoA20       = "/recuperar-senha"
	parametroDoSegredoA20         = "acesso"
	tamanhoDoSegredoA20           = 32
)

var (
	// ErrRecuperacaoInvalida cobre o acesso desconhecido, vencido, já
	// consumido e o substituído por uma emissão mais nova. O chamador responde
	// 410 sem distinguir os casos.
	ErrRecuperacaoInvalida = errors.New("acesso de recuperação inválido")
	// ErrSenhaDeRecuperacaoInvalida indica uma senha fora da política de A03.
	ErrSenhaDeRecuperacaoInvalida = errors.New("nova senha fora da política")
	// ErrContaDeRecuperacaoNaoEncontrada indica que o caminho não aponta para
	// uma conta de atleta.
	ErrContaDeRecuperacaoNaoEncontrada = errors.New("conta da recuperação não encontrada")
	// ErrAdminDaRecuperacaoRevogado indica que a conta do admin sumiu ou a
	// versão da sessão avançou depois da autorização.
	ErrAdminDaRecuperacaoRevogado = errors.New("sessão do administrador revogada")
	// ErrAdminDaRecuperacaoSemPermissao indica que a conta existe, mas deixou
	// de ser um admin ativo.
	ErrAdminDaRecuperacaoSemPermissao = errors.New("administrador sem permissão ativa")
	// ErrIdentificadorDeRecuperacaoInvalido indica um e-mail ou telefone que
	// não passa na normalização.
	ErrIdentificadorDeRecuperacaoInvalido = errors.New("identificador inválido")
)

// AcessoDeRecuperacao é a resposta da emissão administrativa. A URL leva o
// segredo só no fragmento e o prazo em RFC 3339; nem o hash nem a senha saem
// no corpo.
type AcessoDeRecuperacao struct {
	UsuarioID string `json:"user_id"`
	ExpiraEm  string `json:"expires_at"`
	URL       string `json:"url"`
}

// ContaParaRecuperacao é o mínimo que B02 devolve ao localizar a conta para o
// atendimento: a identidade da conta, o nome do titular e o status atual.
type ContaParaRecuperacao struct {
	UsuarioID string `json:"user_id"`
	Nome      string `json:"name"`
	Status    string `json:"status"`
}

// EmitirAcessoDeRecuperacao cria o link manual de A20 para uma conta de atleta.
// A emissão é exclusiva de um admin ativo: a autorização já validada pelo
// ExigirAdmin é revalidada na transação, junto da conta alvo, para que uma
// revogação concorrente não permita emitir com uma permissão que já não vale.
// Emitir de novo para a mesma conta revoga o acesso anterior na mesma
// transação; emitir não altera a senha, o status nem as sessões do titular.
func (s *Sessoes) EmitirAcessoDeRecuperacao(ctx context.Context, adminID string, adminVersao int, usuarioID string) (AcessoDeRecuperacao, error) {
	adminID = strings.TrimSpace(adminID)
	usuarioID = strings.TrimSpace(usuarioID)
	if adminID == "" || adminVersao <= 0 {
		return AcessoDeRecuperacao{}, ErrAdminDaRecuperacaoRevogado
	}

	// O caminho é validado antes de qualquer cast SQL: um identificador que
	// não é UUID não pode virar erro 500 nem alcançar uma consulta.
	var (
		adminUUID pgtype.UUID
		alvoUUID  pgtype.UUID
	)
	if err := adminUUID.Scan(adminID); err != nil || !adminUUID.Valid {
		return AcessoDeRecuperacao{}, ErrAdminDaRecuperacaoRevogado
	}
	if err := alvoUUID.Scan(usuarioID); err != nil || !alvoUUID.Valid {
		return AcessoDeRecuperacao{}, ErrContaDeRecuperacaoNaoEncontrada
	}
	if len(usuarioID) == 36 && !strings.EqualFold(usuarioID, alvoUUID.String()) {
		return AcessoDeRecuperacao{}, ErrContaDeRecuperacaoNaoEncontrada
	}
	if s.origem == "" {
		return AcessoDeRecuperacao{}, errors.New("emitir o acesso de recuperação: origem web não configurada")
	}

	segredo, hashDoSegredo, err := novoAcessoDeRecuperacao()
	if err != nil {
		return AcessoDeRecuperacao{}, err
	}

	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return AcessoDeRecuperacao{}, fmt.Errorf("abrir a transação da recuperação: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// O admin é bloqueado primeiro, na mesma ordem das decisões de B02. O FOR
	// SHARE preserva papel, status e versão até o commit.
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
		return AcessoDeRecuperacao{}, ErrAdminDaRecuperacaoRevogado
	}
	if err != nil {
		return AcessoDeRecuperacao{}, fmt.Errorf("consultar o admin da recuperação: %w", err)
	}
	if versaoAtualDoAdmin != adminVersao {
		return AcessoDeRecuperacao{}, ErrAdminDaRecuperacaoRevogado
	}
	if papelDoAdmin != "admin" || statusDoAdmin != "active" {
		return AcessoDeRecuperacao{}, ErrAdminDaRecuperacaoSemPermissao
	}

	// Só contas de atleta recebem o acesso de B02; o alvo é bloqueado antes de
	// revogar o acesso anterior e gravar o novo.
	var alvoExiste int
	err = tx.QueryRow(ctx, `
SELECT 1
FROM users
WHERE id = $1::uuid AND role = 'athlete'
FOR UPDATE`, usuarioID).Scan(&alvoExiste)
	if errors.Is(err, pgx.ErrNoRows) {
		return AcessoDeRecuperacao{}, ErrContaDeRecuperacaoNaoEncontrada
	}
	if err != nil {
		return AcessoDeRecuperacao{}, fmt.Errorf("consultar a conta da recuperação: %w", err)
	}

	// A vigência começa só depois dos bloqueios e da revalidação do admin: uma
	// emissão que esperou a conta não nasce com o prazo já consumido. A mesma
	// leitura de relógio governa a criação, o vencimento e a invalidação do
	// acesso anterior, sem truncar a precisão que o banco guarda.
	agora := s.relogio().UTC()
	expiraEm := agora.Add(validadeDoAcessoDeRecuperacao)

	// A reemissão invalida o acesso anterior. O índice parcial ativo garante
	// que, mesmo com uma emissão concorrente, só exista um acesso vigente.
	if _, err := tx.Exec(ctx, `
UPDATE password_recovery_accesses
SET revoked_at = $2
WHERE user_id = $1::uuid
  AND consumed_at IS NULL
  AND revoked_at IS NULL`, usuarioID, agora); err != nil {
		return AcessoDeRecuperacao{}, fmt.Errorf("revogar o acesso anterior da recuperação: %w", err)
	}

	var expiraEmArmazenado time.Time
	if err := tx.QueryRow(ctx, `
INSERT INTO password_recovery_accesses (
  user_id, issued_by, token_hash, expires_at, created_at
)
VALUES ($1::uuid, $2::uuid, $3, $4, $5)
RETURNING expires_at`,
		usuarioID, adminID, hashDoSegredo, expiraEm, agora,
	).Scan(&expiraEmArmazenado); err != nil {
		return AcessoDeRecuperacao{}, fmt.Errorf("gravar o acesso da recuperação: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return AcessoDeRecuperacao{}, fmt.Errorf("confirmar o acesso da recuperação: %w", err)
	}

	// O fragmento é lido no cliente e vai só no corpo do POST de A20; nunca
	// entra na query, no caminho ou no log do servidor.
	return AcessoDeRecuperacao{
		UsuarioID: usuarioID,
		ExpiraEm:  expiraEmArmazenado.Format(time.RFC3339Nano),
		URL: s.origem + caminhoDaRecuperacaoA20 + "#" +
			parametroDoSegredoA20 + "=" + url.QueryEscape(segredo),
	}, nil
}

// RedefinirSenhaComAcesso consome o acesso de A20 e grava a nova senha. A senha
// é validada pela mesma política de A03 antes de qualquer consulta; o acesso
// desconhecido, vencido, já consumido ou substituído não altera nada. No
// sucesso, o hash novo, o incremento da versão de sessão (revogando as sessões
// anteriores), o consumo do acesso e a limpeza do limite por senha acontecem na
// mesma transação. O status administrativo e a revisão são preservados.
func (s *Sessoes) RedefinirSenhaComAcesso(ctx context.Context, token, senha string) error {
	// A política é checada antes do banco: uma senha inválida não consome o
	// acesso nem revela se o token existe.
	if len(ValidarSenha(senha)) > 0 {
		return ErrSenhaDeRecuperacaoInvalida
	}
	token = strings.TrimSpace(token)
	if token == "" {
		return ErrRecuperacaoInvalida
	}
	hashDoSegredo := hashDoSegredoDeRecuperacao(token)

	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return fmt.Errorf("abrir a transação do consumo da recuperação: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// A conta é bloqueada antes do acesso, na mesma ordem da emissão. Um
	// consumo concorrente do mesmo acesso espera aqui e, ao reler a linha,
	// encontra o acesso já consumido.
	var usuarioID string
	err = tx.QueryRow(ctx, `
SELECT user_id::text
FROM password_recovery_accesses
WHERE token_hash = $1`, hashDoSegredo).Scan(&usuarioID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrRecuperacaoInvalida
	}
	if err != nil {
		return fmt.Errorf("consultar a conta do acesso de recuperação: %w", err)
	}

	var contaExiste int
	err = tx.QueryRow(ctx, `
SELECT 1
FROM users
WHERE id = $1::uuid
FOR UPDATE`, usuarioID).Scan(&contaExiste)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrRecuperacaoInvalida
	}
	if err != nil {
		return fmt.Errorf("consultar a conta do acesso de recuperação: %w", err)
	}

	var (
		acessoID  string
		expiraEm  time.Time
		consumido *time.Time
		revogado  *time.Time
	)
	err = tx.QueryRow(ctx, `
SELECT id::text, expires_at, consumed_at, revoked_at
FROM password_recovery_accesses
WHERE token_hash = $1 AND user_id = $2::uuid
FOR UPDATE`, hashDoSegredo, usuarioID).Scan(&acessoID, &expiraEm, &consumido, &revogado)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrRecuperacaoInvalida
	}
	if err != nil {
		return fmt.Errorf("consultar o acesso de recuperação: %w", err)
	}

	agora := s.relogio().UTC()
	if consumido != nil || revogado != nil || !expiraEm.After(agora) {
		return ErrRecuperacaoInvalida
	}

	novoHash, err := GerarHashDeSenha(senha)
	if err != nil {
		return fmt.Errorf("gerar o hash da nova senha: %w", err)
	}

	if _, err := tx.Exec(ctx, `
UPDATE users
SET password_hash = $2,
    session_version = session_version + 1,
    updated_at = $3
WHERE id = $1::uuid`, usuarioID, novoHash, agora); err != nil {
		return fmt.Errorf("gravar a nova senha: %w", err)
	}

	if _, err := tx.Exec(ctx, `
UPDATE password_recovery_accesses
SET consumed_at = $2
WHERE id = $1::uuid
  AND consumed_at IS NULL
  AND revoked_at IS NULL`, acessoID, agora); err != nil {
		return fmt.Errorf("consumir o acesso de recuperação: %w", err)
	}

	// Um reset bem-sucedido limpa a pausa do limite por senha da conta, como
	// um login válido faria.
	if _, err := tx.Exec(ctx, `DELETE FROM login_limits WHERE subject = $1`, chaveDaConta(usuarioID)); err != nil {
		return fmt.Errorf("limpar o limite do login depois da recuperação: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("confirmar a recuperação da senha: %w", err)
	}
	return nil
}

// LocalizarContaParaRecuperacao procura a conta de atleta pelo e-mail ou
// telefone normalizado, inclusive uma conta ativa, para o atendimento de B02
// verificar a identidade do titular antes de emitir o acesso. Só o mínimo para
// identificar a pessoa é devolvido.
func (s *Sessoes) LocalizarContaParaRecuperacao(ctx context.Context, identificador string) (ContaParaRecuperacao, error) {
	normalizado := NormalizarIdentificador(identificador)
	if normalizado == "" {
		return ContaParaRecuperacao{}, ErrIdentificadorDeRecuperacaoInvalido
	}

	var conta ContaParaRecuperacao
	err := s.pool.QueryRow(ctx, `
SELECT u.id::text, COALESCE(p.name, ''), u.status
FROM users u
LEFT JOIN athlete_profiles p ON p.user_id = u.id
WHERE u.role = 'athlete' AND (u.email = $1 OR u.phone = $1)`, normalizado).Scan(
		&conta.UsuarioID,
		&conta.Nome,
		&conta.Status,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return ContaParaRecuperacao{}, ErrContaDeRecuperacaoNaoEncontrada
	}
	if err != nil {
		return ContaParaRecuperacao{}, fmt.Errorf("consultar a conta da recuperação: %w", err)
	}
	return conta, nil
}

// novoAcessoDeRecuperacao devolve o segredo aleatório do link e o hash que fica
// no banco. O segredo nunca é persistido.
func novoAcessoDeRecuperacao() (string, string, error) {
	bytesDoSegredo := make([]byte, tamanhoDoSegredoA20)
	if _, err := rand.Read(bytesDoSegredo); err != nil {
		return "", "", fmt.Errorf("gerar o segredo da recuperação: %w", err)
	}
	segredo := base64.RawURLEncoding.EncodeToString(bytesDoSegredo)
	return segredo, hashDoSegredoDeRecuperacao(segredo), nil
}

// hashDoSegredoDeRecuperacao guarda só um resumo do segredo. O hash é
// determinístico para a busca da linha pelo valor apresentado.
func hashDoSegredoDeRecuperacao(segredo string) string {
	resumo := sha256.Sum256([]byte("recuperacao:" + segredo))
	return hex.EncodeToString(resumo[:])
}

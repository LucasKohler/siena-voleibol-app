package cadastro

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// validadeDoRecibo limita por quanto tempo o reenvio de uma confirmação
// simultânea encontra o resultado já gravado.
const validadeDoRecibo = "10 minutes"

// limpezaDosRecibos limita quantos recibos vencidos cada confirmação remove,
// como na limpeza dos fluxos Google.
const limpezaDosRecibos = 50

// Servico confirma o cadastro no pool compartilhado da API.
type Servico struct {
	pool *pgxpool.Pool
}

// NovoServico usa o pool já aberto pelo servidor.
func NovoServico(pool *pgxpool.Pool) *Servico {
	return &Servico{pool: pool}
}

// IdentificadorEmUso informa se algum identificador normalizado já pertence a
// uma conta. A consulta cobre e-mail e telefone porque A03 aceita qualquer um
// como identificador principal.
func (s *Servico) IdentificadorEmUso(ctx context.Context, identificadores ...string) (bool, error) {
	valores := make([]string, 0, len(identificadores))
	for _, valor := range identificadores {
		if valor != "" {
			valores = append(valores, valor)
		}
	}
	if len(valores) == 0 {
		return false, nil
	}

	var emUso bool
	err := s.pool.QueryRow(ctx, `
SELECT EXISTS (
  SELECT 1
  FROM users
  WHERE email = ANY($1::text[]) OR phone = ANY($1::text[])
)`, valores).Scan(&emUso)
	if err != nil {
		return false, fmt.Errorf("consultar o identificador do cadastro: %w", err)
	}
	return emUso, nil
}

// Confirmar cria a conta e o perfil na mesma transação. A confirmação inteira
// é serializada no PostgreSQL pelo identificador da sessão de rascunho: a
// transação adquire o bloqueio consultivo da chave, lê o recibo e só então
// decide entre recuperar o resultado já registrado ou criar conta, perfil e
// recibo. A segunda requisição do mesmo rascunho não promove sessão; a primeira
// promove depois do commit.
func (s *Servico) Confirmar(ctx context.Context, rascunho Rascunho, categoriaID, hashDoToken string) (Confirmacao, error) {
	if err := rascunho.ValidarParaConfirmar(); err != nil {
		return Confirmacao{}, err
	}
	if strings.TrimSpace(hashDoToken) == "" {
		return Confirmacao{}, ErrEtapaIncompleta
	}
	categoriaID = strings.TrimSpace(categoriaID)
	if categoriaID == "" {
		return Confirmacao{}, ErrCategoriaInvalida
	}

	// A limpeza usa a própria conexão, fora da transação que segura a chave do
	// rascunho. Uma falha aqui não impede a confirmação do cadastro.
	_ = s.limparRecibosVencidos(ctx)

	// Read Committed explícito: depois de esperar o bloqueio, a leitura do
	// recibo precisa enxergar o commit da primeira confirmação mesmo que o
	// banco tenha Repeatable Read como padrão.
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return Confirmacao{}, fmt.Errorf("abrir a transação do cadastro: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
SELECT pg_advisory_xact_lock(hashtextextended($1, 0::bigint))`, hashDoToken); err != nil {
		return Confirmacao{}, fmt.Errorf("serializar a confirmação do cadastro: %w", err)
	}

	confirmacaoDoRecibo, encontrado, err := lerReciboNaTransacao(ctx, tx, hashDoToken)
	if err != nil {
		return Confirmacao{}, err
	}
	if encontrado {
		// Outra requisição do mesmo rascunho já confirmou. O recibo é
		// somente de leitura: devolve o estado atual da conta, sem reaplicar
		// a categoria e sem emitir sessão nova.
		if err := tx.Commit(ctx); err != nil {
			return Confirmacao{}, fmt.Errorf("confirmar a leitura do recibo: %w", err)
		}
		return confirmacaoDoRecibo, nil
	}

	var categoriaExiste bool
	if err := tx.QueryRow(ctx, `
SELECT EXISTS (SELECT 1 FROM categories WHERE id = $1)`, categoriaID).Scan(&categoriaExiste); err != nil {
		return Confirmacao{}, fmt.Errorf("consultar a categoria do cadastro: %w", err)
	}
	if !categoriaExiste {
		return Confirmacao{}, ErrCategoriaInvalida
	}

	var confirmacao Confirmacao
	err = tx.QueryRow(ctx, `
INSERT INTO users (email, phone, google_sub, password_hash, role, status)
VALUES (NULLIF($1, '')::text, NULLIF($2, '')::text, NULLIF($3, '')::text, NULLIF($4, '')::text,
        'athlete', 'pending_approval')
RETURNING id::text, role, status, revision, session_version`,
		rascunho.Email,
		rascunho.Telefone,
		rascunho.GoogleSub,
		rascunho.HashDaSenha,
	).Scan(
		&confirmacao.UsuarioID,
		&confirmacao.Papel,
		&confirmacao.Status,
		&confirmacao.Revisao,
		&confirmacao.VersaoDaSessao,
	)
	if err != nil {
		if ehViolacaoDeUnicidade(err) {
			// A unicidade de e-mail, telefone ou sub pertence a outro
			// rascunho. O mesmo rascunho já teria sido recuperado pelo
			// recibo acima; não se reconhece um cadastro por hash ou sub.
			return Confirmacao{}, ErrIdentificadorEmUso
		}
		return Confirmacao{}, fmt.Errorf("criar a conta do cadastro: %w", err)
	}

	// O contato de WhatsApp nasce copiado do identificador de login; a revisão
	// da ficha e as preferências de push usam os padrões da migração da
	// Change 3 (revisão 1 e ambas desligadas).
	if _, err := tx.Exec(ctx, `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, secondary_position, jersey_number, category_id,
  contact_phone
)
VALUES ($1::uuid, $2, $3::date, $4, NULLIF($5, '')::text, $6, $7, NULLIF($8, '')::text)`,
		confirmacao.UsuarioID,
		rascunho.Nome,
		rascunho.Nascimento,
		rascunho.PosicaoPrincipal,
		rascunho.PosicaoSecundaria,
		rascunho.NumeroDaCamisa,
		categoriaID,
		rascunho.Telefone,
	); err != nil {
		return Confirmacao{}, fmt.Errorf("criar o perfil do cadastro: %w", err)
	}

	// O recibo guarda a resposta original mínima — papel, status, revisão e
	// versão de sessão — e a própria versão original: o reenvio pela credencial
	// anterior devolve o mesmo resultado sem ler papel ou status vivos. A chave
	// já foi serializada acima; DO NOTHING preserva um recibo existente sem
	// sobrescrever o vínculo com a conta.
	if _, err := tx.Exec(ctx, `
INSERT INTO cadastro_receipts (
  token_hash, user_id, session_version, role, status, revision, expires_at
)
VALUES ($1, $2::uuid, $3, $4, $5, $6, now() + $7::interval)
ON CONFLICT (token_hash) DO NOTHING`,
		hashDoToken,
		confirmacao.UsuarioID,
		confirmacao.VersaoDaSessao,
		confirmacao.Papel,
		confirmacao.Status,
		confirmacao.Revisao,
		validadeDoRecibo,
	); err != nil {
		return Confirmacao{}, fmt.Errorf("gravar o recibo do cadastro: %w", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return Confirmacao{}, fmt.Errorf("confirmar o cadastro: %w", err)
	}
	confirmacao.Criado = true
	return confirmacao, nil
}

// Recibo devolve a confirmação ligada ao hash do cookie anterior. É o caminho
// de um reenvio cujo cookie já foi rotacionado pela primeira confirmação; a
// sessão nova não é promovida. A leitura usa o mesmo bloqueio e a mesma
// transação Read Committed da confirmação para esperar um commit em curso.
func (s *Servico) Recibo(ctx context.Context, hashDoToken string) (Confirmacao, bool, error) {
	if hashDoToken == "" {
		return Confirmacao{}, false, nil
	}

	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return Confirmacao{}, false, fmt.Errorf("abrir a leitura do recibo: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `
SELECT pg_advisory_xact_lock(hashtextextended($1, 0::bigint))`, hashDoToken); err != nil {
		return Confirmacao{}, false, fmt.Errorf("serializar a leitura do recibo: %w", err)
	}

	confirmacao, encontrado, err := lerReciboNaTransacao(ctx, tx, hashDoToken)
	if err != nil {
		return Confirmacao{}, false, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Confirmacao{}, false, fmt.Errorf("confirmar a leitura do recibo: %w", err)
	}
	return confirmacao, encontrado, nil
}

// lerReciboNaTransacao lê o recibo depois do bloqueio da chave do rascunho. A
// resposta vem do recibo original, não do estado vivo da conta: o vínculo com a
// versão de sessão original é a única checagem viva, para que recusa,
// reclassificação ou reset — que incrementam a versão — retirem o resultado
// idempotente sem reescrever o recibo. FOR SHARE bloqueia o recibo e a conta
// contra escrita concorrente durante a consulta (o logout exclui o recibo e a
// decisão atualiza a conta); o lock vale até o commit desta transação, não até a
// resposta HTTP, e não há ciclo porque nenhuma escrita segura as duas linhas.
func lerReciboNaTransacao(ctx context.Context, tx pgx.Tx, hashDoToken string) (Confirmacao, bool, error) {
	var confirmacao Confirmacao
	err := tx.QueryRow(ctx, `
SELECT r.user_id::text, r.role, r.status, r.revision, r.session_version
FROM cadastro_receipts r
JOIN users u ON u.id = r.user_id AND u.session_version = r.session_version
WHERE r.token_hash = $1 AND r.expires_at > now()
FOR SHARE OF r, u`, hashDoToken).Scan(
		&confirmacao.UsuarioID,
		&confirmacao.Papel,
		&confirmacao.Status,
		&confirmacao.Revisao,
		&confirmacao.VersaoDaSessao,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return Confirmacao{}, false, nil
	}
	if err != nil {
		return Confirmacao{}, false, fmt.Errorf("consultar o recibo do cadastro: %w", err)
	}
	return confirmacao, true, nil
}

// EstadoDaConta relê a conta em uma única linha, condicionada ao identificador e
// à versão de sessão já confirmados. FOR SHARE bloqueia escrita concorrente na
// linha durante a consulta, para a releitura não se misturar com uma decisão
// administrativa; o lock vale até o fim da transação da consulta, não até a
// resposta HTTP. Conta ausente ou versão que deixou de ser a atual devolve
// pgx.ErrNoRows, que o fluxo HTTP traduz em 401.
func (s *Servico) EstadoDaConta(ctx context.Context, usuarioID string, versaoDaSessao int) (Confirmacao, error) {
	if usuarioID == "" || versaoDaSessao <= 0 {
		return Confirmacao{}, pgx.ErrNoRows
	}

	var confirmacao Confirmacao
	err := s.pool.QueryRow(ctx, `
SELECT id::text, role, status, revision, session_version
FROM users
WHERE id = $1::uuid AND session_version = $2
FOR SHARE`, usuarioID, versaoDaSessao).Scan(
		&confirmacao.UsuarioID,
		&confirmacao.Papel,
		&confirmacao.Status,
		&confirmacao.Revisao,
		&confirmacao.VersaoDaSessao,
	)
	if err != nil {
		return Confirmacao{}, err
	}
	return confirmacao, nil
}

// consultadorDeLinha é satisfeito pelo pool e pela transação.
type consultadorDeLinha interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// RetirarRecibo remove o recibo exato que a sessão promovida criou. A própria
// deleção confere conta e versão pela chave primária: um hash de outra conta ou
// versão não apaga nada, e um recibo já removido ou vencido também não é erro.
// O logout chama este método apenas quando a sessão guarda o vínculo.
func (s *Servico) RetirarRecibo(ctx context.Context, hashDoRecibo, usuarioID string, versaoDaSessao int) error {
	if hashDoRecibo == "" || usuarioID == "" || versaoDaSessao <= 0 {
		return nil
	}
	if _, err := s.pool.Exec(ctx, `
DELETE FROM cadastro_receipts
WHERE token_hash = $1 AND user_id = $2::uuid AND session_version = $3`,
		hashDoRecibo, usuarioID, versaoDaSessao); err != nil {
		return fmt.Errorf("retirar o recibo do cadastro: %w", err)
	}
	return nil
}

// limparRecibosVencidos remove uma quantidade limitada de recibos expirados.
func (s *Servico) limparRecibosVencidos(ctx context.Context) error {
	_, err := s.pool.Exec(ctx, `
DELETE FROM cadastro_receipts
WHERE token_hash IN (
    SELECT token_hash
    FROM cadastro_receipts
    WHERE expires_at <= now()
    ORDER BY expires_at
    LIMIT $1
    FOR UPDATE SKIP LOCKED
)`, limpezaDosRecibos)
	if err != nil {
		return fmt.Errorf("limpar os recibos vencidos: %w", err)
	}
	return nil
}

func ehViolacaoDeUnicidade(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

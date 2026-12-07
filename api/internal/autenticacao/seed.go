package autenticacao

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// chaveDoSeedAdmin é a chave do lock consultivo que serializa o provisionamento
// inicial. O valor é fixo e interno do app: execuções concorrentes de
// `api seed admin`, em processos ou binários diferentes, disputam a mesma chave
// e decidem em série se já existe administrador.
const chaveDoSeedAdmin int64 = 0x5349454e41534545

// errIdentidadeDoAdminEmUso é a falha genérica do conflito de identidade. A
// mensagem não repete o identificador, a senha nem o hash de nenhuma conta,
// porque nada disso pode aparecer na saída do comando.
var errIdentidadeDoAdminEmUso = errors.New("a identidade configurada já pertence a outra conta")

// ProvisionarAdminInicial implementa `api seed admin` no módulo de autenticação:
// cria a primeira conta admin ativa a partir da identidade e da senha que a
// operação recebeu do ambiente e informa se a conta foi criada.
//
// A mesma normalização de identidade, a mesma política de senha e o mesmo hash
// Argon2id do login são aplicados antes de tocar no banco. A checagem de
// administrador existente, a de conflito de identidade e a inserção acontecem
// na mesma transação, serializada por um lock consultivo: duas execuções
// concorrentes criam no máximo uma conta.
//
// Com um administrador já existente a operação é idempotente e não altera
// contas, papéis nem senhas, mesmo que a senha do ambiente seja outra. Com a
// identidade ocupada por outra conta e sem administrador prévio, falha sem
// modificar nada. Os erros não carregam o identificador nem a senha.
func ProvisionarAdminInicial(ctx context.Context, pool *pgxpool.Pool, identificador, senha string) (bool, error) {
	if pool == nil {
		return false, errors.New("provisionar o administrador inicial: pool ausente")
	}

	normalizado := NormalizarIdentificador(identificador)
	if normalizado == "" {
		return false, errors.New("provisionar o administrador inicial: identidade inválida (use e-mail ou telefone)")
	}
	if faltando := ValidarSenha(senha); len(faltando) > 0 {
		return false, errors.New("provisionar o administrador inicial: a senha não atende à política de senha")
	}

	hash, err := GerarHashDeSenha(senha)
	if err != nil {
		return false, fmt.Errorf("provisionar o administrador inicial: %w", err)
	}

	// A consulta após o lock precisa ver o commit de outro seed concorrente.
	tx, err := pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return false, erroDeBancoDoSeed("abrir a transação", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, chaveDoSeedAdmin); err != nil {
		return false, erroDeBancoDoSeed("serializar a operação", err)
	}

	// Qualquer administrador existente torna a reexecução idempotente. A
	// recusa ou a reclassificação administrativa de uma conta não é desfeita
	// por um novo seed.
	var existeAdmin bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM users WHERE role = 'admin')`).Scan(&existeAdmin); err != nil {
		return false, erroDeBancoDoSeed("consultar o administrador existente", err)
	}
	if existeAdmin {
		if err := tx.Commit(ctx); err != nil {
			return false, erroDeBancoDoSeed("confirmar a consulta", err)
		}
		return false, nil
	}

	var emUso bool
	if err := tx.QueryRow(ctx, `
SELECT EXISTS (SELECT 1 FROM users WHERE email = $1 OR phone = $1)`, normalizado).Scan(&emUso); err != nil {
		return false, erroDeBancoDoSeed("consultar a identidade", err)
	}
	if emUso {
		return false, errIdentidadeDoAdminEmUso
	}

	// A unicidade de email/phone é a última defesa contra um cadastro
	// concorrente que não disputou este lock; a violação vira o mesmo erro
	// genérico, sem repetir a identidade.
	var email, telefone *string
	if strings.Contains(normalizado, "@") {
		email = &normalizado
	} else {
		telefone = &normalizado
	}

	_, err = tx.Exec(ctx, `
INSERT INTO users (email, phone, password_hash, role, status)
VALUES ($1, $2, $3, 'admin', 'active')`, email, telefone, hash)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return false, errIdentidadeDoAdminEmUso
		}
		return false, erroDeBancoDoSeed("criar a conta", err)
	}

	if err := tx.Commit(ctx); err != nil {
		return false, erroDeBancoDoSeed("confirmar a criação", err)
	}
	return true, nil
}

// erroDeBancoDoSeed devolve a falha sem repetir valores da operação. Mensagens
// do PostgreSQL podem carregar detalhes da linha (identidade, hash), então só o
// SQLSTATE é preservado para o diagnóstico; o contexto identifica a etapa.
// Tabela ausente recebe a orientação da migração explícita.
func erroDeBancoDoSeed(etapa string, err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		if pgErr.Code == "42P01" {
			return fmt.Errorf("provisionar o administrador inicial: %s: esquema ausente; rode `api migrate up` primeiro (SQLSTATE %s)", etapa, pgErr.Code)
		}
		return fmt.Errorf("provisionar o administrador inicial: %s (SQLSTATE %s)", etapa, pgErr.Code)
	}
	return fmt.Errorf("provisionar o administrador inicial: %s", etapa)
}

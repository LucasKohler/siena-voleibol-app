package financeiro

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
)

// Pix é a configuração global do clube (ClubSettings.pixCopyPaste de D2): um
// código só para todas as cobranças aptas, nunca um código por cobrança. Os
// campos são ponteiros porque o PIX ainda não configurado é null explícito
// nas leituras, nunca uma string vazia; atualizado_por/atualizado_em são a
// autoria da edição (updatedBy/updatedAt de D2), gravados na mesma escrita.
type Pix struct {
	CodigoPix     *string    `json:"codigo_pix"`
	AtualizadoPor *string    `json:"atualizado_por"`
	AtualizadoEm  *time.Time `json:"atualizado_em"`
}

// ConsultarPix lê a configuração singleton do clube. Sem nenhuma edição, a
// linha nasce com os três campos null e a leitura devolve exatamente isso; a
// tabela vazia (banco anterior à migração do singleton) também devolve o PIX
// não configurado, em vez de erro.
func (s *Servico) ConsultarPix(ctx context.Context) (Pix, error) {
	var (
		codigo sql.NullString
		por    sql.NullString
		em     sql.NullTime
	)
	err := s.pool.QueryRow(ctx, `
SELECT pix_copy_paste, updated_by::text, updated_at
FROM club_settings
WHERE id = 1`).Scan(&codigo, &por, &em)
	if errors.Is(err, pgx.ErrNoRows) {
		return Pix{}, nil
	}
	if err != nil {
		return Pix{}, fmt.Errorf("consultar o PIX do clube: %w", err)
	}
	return pixDaLinha(codigo, por, em), nil
}

// SalvarPix substitui o código global do clube numa transação só: apara os
// espaços das pontas, revalida dentro da transação que a conta é um admin
// ATIVO e GLOBAL (finance_category_ids NULL) na mesma versão de sessão do
// cookie e grava código, autor e horário de uma só vez. Admin restrito a
// categorias, qualquer outro papel ou sessão revogada não alteram nada — e
// nenhuma cobrança é tocada: o valor, o vencimento e o estado de cada uma
// permanecem os publicados em B07.
func (s *Servico) SalvarPix(ctx context.Context, adminID string, versaoDaSessao int, codigoBruto string) (Pix, error) {
	codigo, err := normalizarCodigoPix(codigoBruto)
	if err != nil {
		return Pix{}, err
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return Pix{}, fmt.Errorf("abrir a transação de edição do PIX: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAdminGlobalDoPix(ctx, transacao, adminID, versaoDaSessao); err != nil {
		return Pix{}, err
	}

	var salvo Pix
	var (
		codigoSalvo sql.NullString
		porSalvo    sql.NullString
		emSalvo     sql.NullTime
	)
	err = transacao.QueryRow(ctx, `
INSERT INTO club_settings (id, pix_copy_paste, updated_by, updated_at)
VALUES (1, $1, $2::uuid, now())
ON CONFLICT (id) DO UPDATE
SET pix_copy_paste = EXCLUDED.pix_copy_paste,
    updated_by = EXCLUDED.updated_by,
    updated_at = EXCLUDED.updated_at
RETURNING pix_copy_paste, updated_by::text, updated_at`, codigo, adminID).Scan(
		&codigoSalvo, &porSalvo, &emSalvo)
	if err != nil {
		return Pix{}, fmt.Errorf("gravar o PIX do clube: %w", err)
	}
	salvo = pixDaLinha(codigoSalvo, porSalvo, emSalvo)

	if err := transacao.Commit(ctx); err != nil {
		return Pix{}, fmt.Errorf("confirmar a edição do PIX: %w", err)
	}
	return salvo, nil
}

// normalizarCodigoPix apara os espaços das pontas da colagem do B06 e rejeita
// o código vazio (ou só com espaços) e qualquer espaço de controle interno
// (salto de linha, tabulação etc.): os espaços simples internos são
// preservados byte a byte, como nos campos 59/60 do BR Code ("FULANO DE TAL"
// no manual do BCB). O que fica guardado é a sequência única que A12 codifica
// no QR Code e copia para a área de transferência, byte a byte. O código não
// é validado como BR Code aqui (não há banco nem provedor, D2): guarda-se a
// sequência que o admin salvou.
func normalizarCodigoPix(bruto string) (string, error) {
	codigo := strings.TrimSpace(bruto)
	if codigo == "" {
		return "", ErrValidacao
	}
	for _, caractere := range codigo {
		if caractere == ' ' {
			continue
		}
		if unicode.IsSpace(caractere) || unicode.IsControl(caractere) {
			return "", ErrValidacao
		}
	}
	return codigo, nil
}

// validarAdminGlobalDoPix revalida dentro da transação o admin ativo da
// sessão e o seu escopo global, travando a conta com FOR SHARE até o commit
// para que papel, status, versão e escopo não mudem entre a leitura e a
// gravação. Só o admin global edita a configuração do clube inteiro
// (finance_category_ids NULL): a lista preenchida ou vazia autoriza só
// categorias, ou nenhuma, e não altera um código que vale para todas elas.
// Coach, atleta e o vínculo category_staff não concedem nada.
func validarAdminGlobalDoPix(ctx context.Context, transacao pgx.Tx, adminID string, versaoDaSessao int) error {
	if strings.TrimSpace(adminID) == "" || versaoDaSessao <= 0 {
		return ErrSessaoRevogada
	}

	var (
		papel             string
		status            string
		versaoAtual       int
		todasAsCategorias bool
	)
	err := transacao.QueryRow(ctx, `
SELECT role, status, session_version, finance_category_ids IS NULL
FROM users
WHERE id = $1::uuid
FOR SHARE`, adminID).Scan(&papel, &status, &versaoAtual, &todasAsCategorias)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrSessaoRevogada
	}
	if err != nil {
		return fmt.Errorf("consultar a conta do admin: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return ErrSessaoRevogada
	}
	if papel != "admin" || status != "active" || !todasAsCategorias {
		return ErrPapelNaoAutorizado
	}
	return nil
}

// pixDaLinha monta a configuração a partir das colunas anuláveis da linha
// singleton, preservando o null de cada campo não configurado.
func pixDaLinha(codigo, por sql.NullString, em sql.NullTime) Pix {
	pix := Pix{}
	if codigo.Valid {
		valor := codigo.String
		pix.CodigoPix = &valor
	}
	if por.Valid {
		valor := por.String
		pix.AtualizadoPor = &valor
	}
	if em.Valid {
		valor := em.Time.UTC()
		pix.AtualizadoEm = &valor
	}
	return pix
}

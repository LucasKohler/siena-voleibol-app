package financeiro

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var (
	// ErrRevisaoConflito indica cobrança fora de receipt_under_review,
	// envio já revisado, envio substituído pelo reenvio em análise ou
	// decisão concorrente perdedora. O chamador responde 409 sem efeito.
	ErrRevisaoConflito = errors.New("estado incompatível com a revisão do comprovante")
)

// maiorInteiroJSONSeguro é o maior inteiro que um number JSON
// sobrevive intacto em JavaScript (2^53-1): até ele, valor_centavos
// viaja como número, como o contrato atual da fila; acima dele, só
// como string decimal exata.
const maiorInteiroJSONSeguro = 9007199254740991

// ComprovanteDaFila é um envio pendente da fila de B06: um item por linha
// de charge_receipts ainda sem revisão, de uma cobrança em análise da
// categoria pedida. Nenhum campo expõe object_key, URL ou assinatura: o
// arquivo é lido pela rota de acesso do admin (2.8), nunca pela fila.
// O domínio segue em int64; só a serialização deste item é dual (ver
// MarshalJSON), sem tocar A11/A12 nem os demais contratos de centavos.
type ComprovanteDaFila struct {
	ID            string    `json:"id"`
	CobrancaID    string    `json:"cobranca_id"`
	Categoria     string    `json:"categoria"`
	AtletaID      string    `json:"atleta_id"`
	AtletaNome    string    `json:"atleta_nome"`
	Titulo        string    `json:"titulo"`
	ValorCentavos int64     `json:"valor_centavos"`
	Vencimento    string    `json:"vencimento"`
	Estado        string    `json:"estado"`
	EnviadoEm     time.Time `json:"enviado_em"`
}

// MarshalJSON serializa o item da fila com valor_centavos no formato
// que o JavaScript do B06 recebe sem perder o último centavo: número
// JSON até maiorInteiroJSONSeguro (inclusive) e string decimal exata
// acima dele — um number acima da faixa segura já chegaria arredondado
// ao cliente. É a serialização de abrangência mínima: só este tipo
// (a fila de B06) tem o formato dual; o int64 de domínio não muda e
// A11/A12 seguem com o seu contrato próprio em texto. Todas as demais
// chaves e a ordem dos campos são as do struct.
func (c ComprovanteDaFila) MarshalJSON() ([]byte, error) {
	var valorCentavos json.RawMessage
	if c.ValorCentavos > maiorInteiroJSONSeguro || c.ValorCentavos < -maiorInteiroJSONSeguro {
		valorCentavos = json.RawMessage(strconv.Quote(strconv.FormatInt(c.ValorCentavos, 10)))
	} else {
		valorCentavos = json.RawMessage(strconv.FormatInt(c.ValorCentavos, 10))
	}
	tipo := struct {
		ID            string          `json:"id"`
		CobrancaID    string          `json:"cobranca_id"`
		Categoria     string          `json:"categoria"`
		AtletaID      string          `json:"atleta_id"`
		AtletaNome    string          `json:"atleta_nome"`
		Titulo        string          `json:"titulo"`
		ValorCentavos json.RawMessage `json:"valor_centavos"`
		Vencimento    string          `json:"vencimento"`
		Estado        string          `json:"estado"`
		EnviadoEm     time.Time       `json:"enviado_em"`
	}{
		ID:            c.ID,
		CobrancaID:    c.CobrancaID,
		Categoria:     c.Categoria,
		AtletaID:      c.AtletaID,
		AtletaNome:    c.AtletaNome,
		Titulo:        c.Titulo,
		ValorCentavos: valorCentavos,
		Vencimento:    c.Vencimento,
		Estado:        c.Estado,
		EnviadoEm:     c.EnviadoEm,
	}
	return json.Marshal(tipo)
}

// FilaDaRevisao é o envelope exato da fila de B06. A lista é sempre não
// nula, inclusive quando a categoria não tem pendentes.
type FilaDaRevisao struct {
	Comprovantes []ComprovanteDaFila `json:"comprovantes"`
}

// DecisaoDaRevisao é a resposta exata de confirmar/recusar: o envio
// revisado, o novo estado da cobrança, o resultado e a autoria/horário
// persistidos da decisão.
type DecisaoDaRevisao struct {
	ID          string    `json:"id"`
	CobrancaID  string    `json:"cobranca_id"`
	Categoria   string    `json:"categoria"`
	Estado      string    `json:"estado"`
	Resultado   string    `json:"resultado"`
	RevisadoPor string    `json:"revisado_por"`
	RevisadoEm  time.Time `json:"revisado_em"`
}

// ListarFilaDaRevisao lista somente os envios pendentes das cobranças em
// receipt_under_review da categoria pedida, no escopo financeiro do admin.
//
// A categoria em branco é ErrValidacao (400) antes de qualquer SQL; fora do
// catálogo é ErrCategoriaInvalida (422) pelo mesmo validador do escopo. A
// conta é revalidada a cada pedido dentro da transação, travada FOR SHARE
// pela guarda de B07: versão da sessão (401), papel/status de admin ativo
// e finance_category_ids (403). Coach e o vínculo de comissão em
// category_staff jamais concedem o escopo. Ler a fila não move cobrança,
// envio nem objeto.
func (s *Servico) ListarFilaDaRevisao(
	ctx context.Context,
	adminID string,
	versaoDaSessao int,
	categoriaBruta string,
) (FilaDaRevisao, error) {
	categoria := strings.TrimSpace(categoriaBruta)
	if categoria == "" {
		return FilaDaRevisao{}, ErrValidacao
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return FilaDaRevisao{}, fmt.Errorf("abrir a transação da fila de revisão: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAdminFinanceiro(ctx, transacao, adminID, versaoDaSessao, categoria); err != nil {
		return FilaDaRevisao{}, err
	}

	linhas, err := transacao.Query(ctx, `
SELECT r.id::text, r.charge_id::text, c.category_id, c.athlete_id::text,
       p.name, c.title, c.amount_cents, c.due_date::text, c.status,
       r.submitted_at
FROM charge_receipts r
JOIN charges c ON c.id = r.charge_id
JOIN athlete_profiles p ON p.user_id = c.athlete_id
WHERE c.category_id = $1
  AND c.status = 'receipt_under_review'
  AND r.reviewed_by IS NULL
  AND r.reviewed_at IS NULL
  AND r.review_outcome IS NULL
ORDER BY r.submitted_at, r.id`, categoria)
	if err != nil {
		return FilaDaRevisao{}, fmt.Errorf("listar os comprovantes pendentes da fila: %w", err)
	}
	defer linhas.Close()

	comprovantes := make([]ComprovanteDaFila, 0)
	for linhas.Next() {
		var item ComprovanteDaFila
		if err := linhas.Scan(
			&item.ID, &item.CobrancaID, &item.Categoria, &item.AtletaID,
			&item.AtletaNome, &item.Titulo, &item.ValorCentavos,
			&item.Vencimento, &item.Estado, &item.EnviadoEm,
		); err != nil {
			return FilaDaRevisao{}, fmt.Errorf("ler o comprovante pendente da fila: %w", err)
		}
		item.EnviadoEm = item.EnviadoEm.UTC()
		comprovantes = append(comprovantes, item)
	}
	if err := linhas.Err(); err != nil {
		return FilaDaRevisao{}, fmt.Errorf("percorrer os comprovantes pendentes da fila: %w", err)
	}
	linhas.Close()

	if err := transacao.Commit(ctx); err != nil {
		return FilaDaRevisao{}, fmt.Errorf("confirmar a leitura da fila de revisão: %w", err)
	}
	return FilaDaRevisao{Comprovantes: comprovantes}, nil
}

// ConfirmarComprovante confirma o envio em análise: a cobrança passa a
// paid e a auditoria 'confirmed' fica gravada naquele envio.
func (s *Servico) ConfirmarComprovante(
	ctx context.Context,
	adminID string,
	versaoDaSessao int,
	cobrancaIDBruta, envioIDBruto string,
) (DecisaoDaRevisao, error) {
	return s.decidirComprovante(ctx, adminID, versaoDaSessao, cobrancaIDBruta, envioIDBruto, "confirmed", "paid")
}

// RecusarComprovante recusa o envio em análise: a cobrança volta a open
// (apta a novo envio) e a auditoria 'rejected' fica gravada naquele envio.
func (s *Servico) RecusarComprovante(
	ctx context.Context,
	adminID string,
	versaoDaSessao int,
	cobrancaIDBruta, envioIDBruto string,
) (DecisaoDaRevisao, error) {
	return s.decidirComprovante(ctx, adminID, versaoDaSessao, cobrancaIDBruta, envioIDBruto, "rejected", "open")
}

// decidirComprovante é a decisão de revisão numa transação só (D4/D5):
//
//  1. ids malformados são o mesmo 404 de inexistente, antes de qualquer SQL;
//  2. a cobrança do caminho é travada FOR UPDATE, serializando decisões
//     concorrentes sobre ela: a perdedora espera o commit, relê o estado
//     já decidido e recebe 409 sem escrever nada;
//  3. conta, papel, status, versão da sessão e escopo financeiro da
//     categoria da cobrança são revalidados na mesma transação pela
//     guarda de B07, com a conta travada FOR SHARE até o commit;
//  4. o envio precisa pertencer à cobrança do caminho (404, posse alheia
//     nunca vaza), a cobrança precisa estar em receipt_under_review e o
//     envio precisa ser o pendente atual dela — já revisado ou substituído
//     pelo reenvio em análise é 409;
//  5. só então a auditoria (autor, horário do serviço, resultado) e a
//     transição da cobrança são gravadas juntas, tudo ou nada.
//
// A autoria jamais vem do cliente: revisado_por é sempre o admin da
// sessão revalidado. O horário devolvido é o reviewed_at persistido
// (RETURNING), e a decisão não remove nem altera o objeto no bucket —
// envios anteriores recusados seguem legíveis como histórico.
func (s *Servico) decidirComprovante(
	ctx context.Context,
	adminID string,
	versaoDaSessao int,
	cobrancaIDBruta, envioIDBruto string,
	resultado, novoEstado string,
) (DecisaoDaRevisao, error) {
	cobrancaID, envioID, ok := normalizarIDsDoAcesso(cobrancaIDBruta, envioIDBruto)
	if !ok {
		return DecisaoDaRevisao{}, ErrComprovanteNaoEncontrado
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return DecisaoDaRevisao{}, fmt.Errorf("abrir a transação da revisão do comprovante: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	// A trava da cobrança serializa as decisões: a segunda transação
	// concorrente espera esta e volta a ler o estado já atualizado.
	var (
		categoria string
		status    string
	)
	err = transacao.QueryRow(ctx, `
SELECT category_id, status
FROM charges
WHERE id = $1::uuid
FOR UPDATE`, cobrancaID).Scan(&categoria, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return DecisaoDaRevisao{}, ErrComprovanteNaoEncontrado
	}
	if err != nil {
		return DecisaoDaRevisao{}, fmt.Errorf("travar a cobrança da revisão: %w", err)
	}

	if err := validarAdminFinanceiro(ctx, transacao, adminID, versaoDaSessao, categoria); err != nil {
		return DecisaoDaRevisao{}, err
	}

	var (
		chargeID string
		revisado bool
	)
	err = transacao.QueryRow(ctx, `
SELECT charge_id::text,
       reviewed_by IS NOT NULL OR reviewed_at IS NOT NULL OR review_outcome IS NOT NULL
FROM charge_receipts
WHERE id = $1::uuid`, envioID).Scan(&chargeID, &revisado)
	if errors.Is(err, pgx.ErrNoRows) {
		return DecisaoDaRevisao{}, ErrComprovanteNaoEncontrado
	}
	if err != nil {
		return DecisaoDaRevisao{}, fmt.Errorf("consultar o envio da revisão: %w", err)
	}
	if chargeID != cobrancaID {
		return DecisaoDaRevisao{}, ErrComprovanteNaoEncontrado
	}
	if status != "receipt_under_review" {
		return DecisaoDaRevisao{}, ErrRevisaoConflito
	}
	if revisado {
		return DecisaoDaRevisao{}, ErrRevisaoConflito
	}

	// O envio decidido precisa ser o pendente atual da cobrança: o mais
	// recente entre os ainda sem revisão. Um envio antigo jamais revisa
	// o reenvio em análise, mesmo que uma fixture o deixe pendente.
	var envioAtual string
	err = transacao.QueryRow(ctx, `
SELECT id::text
FROM charge_receipts
WHERE charge_id = $1::uuid
  AND reviewed_by IS NULL
  AND reviewed_at IS NULL
  AND review_outcome IS NULL
ORDER BY submitted_at DESC, id DESC
LIMIT 1`, cobrancaID).Scan(&envioAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return DecisaoDaRevisao{}, ErrRevisaoConflito
	}
	if err != nil {
		return DecisaoDaRevisao{}, fmt.Errorf("consultar o envio pendente atual da revisão: %w", err)
	}
	if envioAtual != envioID {
		return DecisaoDaRevisao{}, ErrRevisaoConflito
	}

	// Auditoria e transição na mesma transação: o UPDATE condicional da
	// auditoria só casa o envio ainda pendente, e o da cobrança só casa
	// o estado receipt_under_review conferido sob a trava. Qualquer
	// desencontro desfaz os dois (rollback diferido).
	var revisadoEm time.Time
	err = transacao.QueryRow(ctx, `
UPDATE charge_receipts
SET reviewed_by = $2::uuid, reviewed_at = $5, review_outcome = $3
WHERE id = $1::uuid
  AND charge_id = $4::uuid
  AND reviewed_by IS NULL
  AND reviewed_at IS NULL
  AND review_outcome IS NULL
RETURNING reviewed_at`, envioID, adminID, resultado, cobrancaID, s.agora().UTC()).Scan(&revisadoEm)
	if errors.Is(err, pgx.ErrNoRows) {
		return DecisaoDaRevisao{}, ErrRevisaoConflito
	}
	if err != nil {
		return DecisaoDaRevisao{}, fmt.Errorf("gravar a auditoria da revisão: %w", err)
	}

	transicao, err := transacao.Exec(ctx, `
UPDATE charges
SET status = $2
WHERE id = $1::uuid
  AND status = 'receipt_under_review'`, cobrancaID, novoEstado)
	if err != nil {
		return DecisaoDaRevisao{}, fmt.Errorf("mover a cobrança da revisão: %w", err)
	}
	if transicao.RowsAffected() != 1 {
		return DecisaoDaRevisao{}, ErrRevisaoConflito
	}

	if err := transacao.Commit(ctx); err != nil {
		return DecisaoDaRevisao{}, fmt.Errorf("confirmar a revisão do comprovante: %w", err)
	}
	return DecisaoDaRevisao{
		ID:          envioID,
		CobrancaID:  cobrancaID,
		Categoria:   categoria,
		Estado:      novoEstado,
		Resultado:   resultado,
		RevisadoPor: adminID,
		RevisadoEm:  revisadoEm.UTC(),
	}, nil
}

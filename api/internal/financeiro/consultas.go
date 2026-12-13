package financeiro

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// AtletaDestinatario é um item da seleção de B07: somente id e nome da
// ficha, nenhum outro dado do atleta trafega na leitura.
type AtletaDestinatario struct {
	ID   string `json:"id"`
	Nome string `json:"nome"`
}

// ListaDeDestinatarios é o envelope exato da seleção de B07. A lista é
// sempre não nula, inclusive sem atletas ativos na categoria.
type ListaDeDestinatarios struct {
	Atletas []AtletaDestinatario `json:"atletas"`
}

// CobrancaConsultada é um item das consultas do atleta (A11/A12). O valor
// viaja como string decimal exata em centavos — amount_cents é bigint e o
// texto sobrevive intacto além de MAX_SAFE_INTEGER do JavaScript — e o
// vencimento é a data civil YYYY-MM-DD de due_date, nunca um instante.
type CobrancaConsultada struct {
	ID            string `json:"id"`
	Categoria     string `json:"categoria"`
	Titulo        string `json:"titulo"`
	ValorCentavos string `json:"valor_centavos"`
	Vencimento    string `json:"vencimento"`
	Status        string `json:"status"`
}

// ListaDeCobrancasConsultadas é o envelope exato de A11. A lista é sempre
// não nula, inclusive quando o atleta nunca recebeu cobrança.
type ListaDeCobrancasConsultadas struct {
	Cobrancas []CobrancaConsultada `json:"cobrancas"`
}

// ComprovanteConsultado é um envio no histórico de A12: somente metadados
// de leitura — id, instante do envio e resultado da revisão gravado na
// coluna (null enquanto o envio está pendente de decisão). Nenhuma chave
// de objeto, URL assinada, revisor ou segredo sai por esta projeção: o
// arquivo continua na rota de acesso assinado, separada.
type ComprovanteConsultado struct {
	ID        string    `json:"id"`
	EnviadoEm time.Time `json:"enviado_em"`
	Resultado *string   `json:"resultado"`
}

// DetalheDaCobrancaConsultada é a resposta exata de A12: a cobrança de
// A11 acrescida do histórico de envios, sempre não nulo.
type DetalheDaCobrancaConsultada struct {
	ID            string                  `json:"id"`
	Categoria     string                  `json:"categoria"`
	Titulo        string                  `json:"titulo"`
	ValorCentavos string                  `json:"valor_centavos"`
	Vencimento    string                  `json:"vencimento"`
	Status        string                  `json:"status"`
	Comprovantes  []ComprovanteConsultado `json:"comprovantes"`
}

// ListarDestinatarios lista somente as contas athlete ativas cuja ficha
// está na categoria pedida, para o seletor de B07, ordenadas por nome e,
// no empate, por id — a mesma ordem estável do elenco do Clube. Ler não
// cria cobrança nem aviso.
//
// A categoria em branco é ErrValidacao (400) antes de qualquer SQL; fora
// do catálogo é ErrCategoriaInvalida (422) pelo mesmo validador do
// escopo, que confere o catálogo antes do escopo: admin restrito pedindo
// categoria desconhecida recebe 422, não 403. A conta é revalidada a cada
// pedido dentro da transação, travada FOR SHARE pela guarda de B07:
// versão da sessão (401), papel/status de admin ativo e
// finance_category_ids (403). Coach e o vínculo de comissão em
// category_staff jamais concedem a seleção.
func (s *Servico) ListarDestinatarios(
	ctx context.Context,
	adminID string,
	versaoDaSessao int,
	categoriaBruta string,
) (ListaDeDestinatarios, error) {
	categoria := strings.TrimSpace(categoriaBruta)
	if categoria == "" {
		return ListaDeDestinatarios{}, ErrValidacao
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return ListaDeDestinatarios{}, fmt.Errorf("abrir a transação dos destinatários de B07: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAdminFinanceiro(ctx, transacao, adminID, versaoDaSessao, categoria); err != nil {
		return ListaDeDestinatarios{}, err
	}

	linhas, err := transacao.Query(ctx, `
SELECT p.user_id::text, p.name
FROM athlete_profiles p
JOIN users u ON u.id = p.user_id
WHERE p.category_id = $1
  AND u.role = 'athlete'
  AND u.status = 'active'
ORDER BY p.name, p.user_id`, categoria)
	if err != nil {
		return ListaDeDestinatarios{}, fmt.Errorf("listar os atletas destinatários da categoria: %w", err)
	}
	defer linhas.Close()

	atletas := make([]AtletaDestinatario, 0)
	for linhas.Next() {
		var item AtletaDestinatario
		if err := linhas.Scan(&item.ID, &item.Nome); err != nil {
			return ListaDeDestinatarios{}, fmt.Errorf("ler o atleta destinatário da categoria: %w", err)
		}
		atletas = append(atletas, item)
	}
	if err := linhas.Err(); err != nil {
		return ListaDeDestinatarios{}, fmt.Errorf("percorrer os atletas destinatários da categoria: %w", err)
	}
	linhas.Close()

	if err := transacao.Commit(ctx); err != nil {
		return ListaDeDestinatarios{}, fmt.Errorf("confirmar a leitura dos destinatários de B07: %w", err)
	}
	return ListaDeDestinatarios{Atletas: atletas}, nil
}

// ListarCobrancasDoAtleta lista somente as cobranças do titular da
// sessão que estão no recorte da categoria aprovada da ficha, em
// qualquer estado persistido — inclusive cancelled, que permanece
// consultável no histórico enquanto a cobrança for da categoria atual.
// A conta é revalidada a cada pedido dentro da transação, travada FOR
// SHARE pela guarda do atleta ativo: versão da sessão (401) e
// papel/status de atleta ativo (403). O recorte é sempre o athlete_id
// da sessão, nunca um valor enviado pelo cliente, e a categoria vem da
// ficha (athlete_profiles.category_id) no mesmo comando: cobrança de
// categoria anterior à atual não aparece na lista, sem deixar de ser
// alcançável pelo detalhe e pelo acesso histórico por id, que guardam
// as suas próprias decisões de posse.
func (s *Servico) ListarCobrancasDoAtleta(
	ctx context.Context,
	atletaID string,
	versaoDaSessao int,
) (ListaDeCobrancasConsultadas, error) {
	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return ListaDeCobrancasConsultadas{}, fmt.Errorf("abrir a transação das cobranças do atleta: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAtletaDoEnvio(ctx, transacao, atletaID, versaoDaSessao); err != nil {
		return ListaDeCobrancasConsultadas{}, err
	}

	linhas, err := transacao.Query(ctx, `
SELECT c.id::text, c.category_id, c.title, c.amount_cents::text, c.due_date::text, c.status
FROM charges c
JOIN athlete_profiles p ON p.user_id = c.athlete_id
WHERE c.athlete_id = $1::uuid
  AND c.category_id = p.category_id
ORDER BY c.due_date, c.id`, atletaID)
	if err != nil {
		return ListaDeCobrancasConsultadas{}, fmt.Errorf("listar as cobranças do atleta: %w", err)
	}
	defer linhas.Close()

	cobrancas := make([]CobrancaConsultada, 0)
	for linhas.Next() {
		var item CobrancaConsultada
		if err := linhas.Scan(
			&item.ID, &item.Categoria, &item.Titulo,
			&item.ValorCentavos, &item.Vencimento, &item.Status,
		); err != nil {
			return ListaDeCobrancasConsultadas{}, fmt.Errorf("ler a cobrança do atleta: %w", err)
		}
		cobrancas = append(cobrancas, item)
	}
	if err := linhas.Err(); err != nil {
		return ListaDeCobrancasConsultadas{}, fmt.Errorf("percorrer as cobranças do atleta: %w", err)
	}
	linhas.Close()

	if err := transacao.Commit(ctx); err != nil {
		return ListaDeCobrancasConsultadas{}, fmt.Errorf("confirmar a leitura das cobranças do atleta: %w", err)
	}
	return ListaDeCobrancasConsultadas{Cobrancas: cobrancas}, nil
}

// ConsultarCobrancaDoAtleta devolve a cobrança do próprio atleta com o
// histórico de envios em ordem cronológica de submitted_at e id: o
// resultado é o review_outcome gravado (null enquanto pendente de
// decisão, "confirmed"/"rejected" depois dela) e nenhum metadado de
// storage acompanha a resposta.
//
// O id malformado é ErrCobrancaNaoEncontrada (404) antes de qualquer
// SQL, como no acesso ao comprovante; a consulta traz id e athlete_id
// juntos, de modo que cobrança inexistente e cobrança de outro titular
// são o mesmo 404, sem revelar a posse alheia. A conta é revalidada a
// cada pedido dentro da transação, travada FOR SHARE: versão da sessão
// (401) e papel/status de atleta ativo (403).
func (s *Servico) ConsultarCobrancaDoAtleta(
	ctx context.Context,
	atletaID string,
	versaoDaSessao int,
	cobrancaIDBruta string,
) (DetalheDaCobrancaConsultada, error) {
	cobrancaID := strings.ToLower(strings.TrimSpace(cobrancaIDBruta))
	if !formatoDoUUID.MatchString(cobrancaID) {
		return DetalheDaCobrancaConsultada{}, ErrCobrancaNaoEncontrada
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return DetalheDaCobrancaConsultada{}, fmt.Errorf("abrir a transação do detalhe da cobrança: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAtletaDoEnvio(ctx, transacao, atletaID, versaoDaSessao); err != nil {
		return DetalheDaCobrancaConsultada{}, err
	}

	detalhe := DetalheDaCobrancaConsultada{Comprovantes: make([]ComprovanteConsultado, 0)}
	err = transacao.QueryRow(ctx, `
SELECT id::text, category_id, title, amount_cents::text, due_date::text, status
FROM charges
WHERE id = $1::uuid
  AND athlete_id = $2::uuid
FOR SHARE`, cobrancaID, atletaID).Scan(
		&detalhe.ID, &detalhe.Categoria, &detalhe.Titulo,
		&detalhe.ValorCentavos, &detalhe.Vencimento, &detalhe.Status)
	if errors.Is(err, pgx.ErrNoRows) {
		return DetalheDaCobrancaConsultada{}, ErrCobrancaNaoEncontrada
	}
	if err != nil {
		return DetalheDaCobrancaConsultada{}, fmt.Errorf("consultar a cobrança do atleta: %w", err)
	}

	linhas, err := transacao.Query(ctx, `
SELECT id::text, submitted_at, review_outcome
FROM charge_receipts
WHERE charge_id = $1::uuid
  AND sender_id = $2::uuid
ORDER BY submitted_at, id`, cobrancaID, atletaID)
	if err != nil {
		return DetalheDaCobrancaConsultada{}, fmt.Errorf("listar os comprovantes da cobrança: %w", err)
	}
	defer linhas.Close()

	for linhas.Next() {
		var (
			item      ComprovanteConsultado
			resultado sql.NullString
		)
		if err := linhas.Scan(&item.ID, &item.EnviadoEm, &resultado); err != nil {
			return DetalheDaCobrancaConsultada{}, fmt.Errorf("ler o comprovante da cobrança: %w", err)
		}
		item.EnviadoEm = item.EnviadoEm.UTC()
		if resultado.Valid {
			valor := resultado.String
			item.Resultado = &valor
		}
		detalhe.Comprovantes = append(detalhe.Comprovantes, item)
	}
	if err := linhas.Err(); err != nil {
		return DetalheDaCobrancaConsultada{}, fmt.Errorf("percorrer os comprovantes da cobrança: %w", err)
	}
	linhas.Close()

	if err := transacao.Commit(ctx); err != nil {
		return DetalheDaCobrancaConsultada{}, fmt.Errorf("confirmar a leitura do detalhe da cobrança: %w", err)
	}
	return detalhe, nil
}

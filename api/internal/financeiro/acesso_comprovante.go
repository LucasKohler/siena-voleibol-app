package financeiro

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// AcessoAoComprovante é a resposta exata da leitura autorizada: a URL
// temporária assinada do arquivo daquele envio e o instante em que ela
// expira, em RFC3339. Nenhum outro campo sai: nem a chave do objeto no
// bucket, nem credencial alguma em campo avulso — a assinatura vive só
// dentro da URL, e o segredo nunca acompanha a resposta.
type AcessoAoComprovante struct {
	URL      string `json:"url"`
	ExpiraEm string `json:"expira_em"`
}

// AcessarComprovanteDoAtleta emite a leitura temporária do envio de uma
// cobrança do próprio atleta (A11/B06, desenhos D3/D5).
//
// A sequência é a da spec: ids bem-formados antes de qualquer SQL (o
// malformado é 404, nunca um erro de cast para o banco); depois, numa
// transação curta encerrada antes do storage, a conta é revalidada a cada
// requisição — papel, status e versão da sessão travados FOR SHARE pelo
// mesmo validador do envio — e o vínculo é conferido: o envio precisa
// pertencer à cobrança do caminho e ter sido enviado pela atleta da
// sessão. Outro autor, outro vínculo e inexistência são o mesmo 404, sem
// vazar a posse alheia. O envio já fora da guarda (revisão completa e
// submitted_at no limite de 90 dias ou antes, o mesmo prazo inclusivo
// da guarda) recebe o mesmo 404 decidido só no banco, antes de tocar o
// storage — o arquivo pode já ter saído, ou a URL simplesmente não é
// mais emitida para ele. Só então a disponibilidade do objeto é
// conferida no storage e a URL é assinada por 5 minutos; acesso negado
// não assina nada, e ler não muda envio nem cobrança.
func (s *Servico) AcessarComprovanteDoAtleta(
	ctx context.Context,
	atletaID string,
	versaoDaSessao int,
	cobrancaIDBruta, envioIDBruto string,
) (AcessoAoComprovante, error) {
	cobrancaID, envioID, ok := normalizarIDsDoAcesso(cobrancaIDBruta, envioIDBruto)
	if !ok {
		return AcessoAoComprovante{}, ErrComprovanteNaoEncontrado
	}
	chave, err := s.autorizarLeituraDoAtleta(ctx, atletaID, versaoDaSessao, cobrancaID, envioID)
	if err != nil {
		return AcessoAoComprovante{}, err
	}
	return s.emitirAcessoAoComprovante(ctx, chave)
}

// AcessarComprovanteDoAdmin emite a leitura temporária do envio de uma
// cobrança para o admin, dentro do escopo financeiro (D5).
//
// A sequência espelha a do atleta, com o escopo no lugar da posse: ids
// malformados são 404 antes do SQL; a categoria da cobrança nomeada no
// caminho decide o escopo — finance_category_ids NULL (admin global) ou
// lista contendo a categoria autoriza, qualquer outra lista (inclusive a
// vazia) nega com 403, e o vínculo de comissão jamais concede acesso. A
// cobrança inexistente é 404 antes do escopo, porque sem ela não há
// categoria a conferir; com ela, um admin fora do escopo é negado antes
// mesmo de o vínculo do envio ser revelado. Confirmados escopo e
// vínculo, o envio já fora da guarda (revisão completa e submitted_at
// no limite de 90 dias ou antes) recebe o mesmo 404 do atleta, decidido
// só no banco e antes de qualquer ida ao storage. Conta, papel, status
// e versão da sessão são revalidados na transação de autorização, a
// cada pedido.
func (s *Servico) AcessarComprovanteDoAdmin(
	ctx context.Context,
	adminID string,
	versaoDaSessao int,
	cobrancaIDBruta, envioIDBruto string,
) (AcessoAoComprovante, error) {
	cobrancaID, envioID, ok := normalizarIDsDoAcesso(cobrancaIDBruta, envioIDBruto)
	if !ok {
		return AcessoAoComprovante{}, ErrComprovanteNaoEncontrado
	}
	chave, err := s.autorizarLeituraDoAdmin(ctx, adminID, versaoDaSessao, cobrancaID, envioID)
	if err != nil {
		return AcessoAoComprovante{}, err
	}
	return s.emitirAcessoAoComprovante(ctx, chave)
}

// normalizarIDsDoAcesso apara e põe em minúsculas os dois ids do caminho e
// exige UUID bem-formado dos dois antes de qualquer consulta: id
// malformado é o mesmo 404 de inexistente, sem erro de cast do banco.
func normalizarIDsDoAcesso(cobrancaIDBruta, envioIDBruto string) (string, string, bool) {
	cobrancaID := strings.ToLower(strings.TrimSpace(cobrancaIDBruta))
	envioID := strings.ToLower(strings.TrimSpace(envioIDBruto))
	if !formatoDoUUID.MatchString(cobrancaID) || !formatoDoUUID.MatchString(envioID) {
		return "", "", false
	}
	return cobrancaID, envioID, true
}

// autorizarLeituraDoAtleta é a decisão de acesso da atleta, numa transação
// só e encerrada ao devolver: revalida a conta na versão da sessão e exige
// que o envio seja da cobrança do caminho e da própria atleta. Devolve a
// chave do objeto daquele envio — nunca uma chave montada pelo cliente.
func (s *Servico) autorizarLeituraDoAtleta(
	ctx context.Context,
	atletaID string,
	versaoDaSessao int,
	cobrancaID, envioID string,
) (string, error) {
	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return "", fmt.Errorf("abrir a transação de autorização do comprovante: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAtletaDoEnvio(ctx, transacao, atletaID, versaoDaSessao); err != nil {
		return "", err
	}

	var (
		chargeID         string
		senderID         string
		chave            string
		submetidoEm      time.Time
		revisaoCompleta  bool
	)
	err = transacao.QueryRow(ctx, `
SELECT charge_id::text, sender_id::text, object_key, submitted_at,
       reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND review_outcome IS NOT NULL
FROM charge_receipts
WHERE id = $1::uuid`, envioID).Scan(&chargeID, &senderID, &chave, &submetidoEm, &revisaoCompleta)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrComprovanteNaoEncontrado
	}
	if err != nil {
		return "", fmt.Errorf("consultar o envio do comprovante: %w", err)
	}
	if chargeID != cobrancaID || senderID != atletaID {
		return "", ErrComprovanteNaoEncontrado
	}
	if envioForaDaGuarda(submetidoEm, revisaoCompleta, s.agora().UTC()) {
		return "", ErrComprovanteNaoEncontrado
	}
	return chave, nil
}

// autorizarLeituraDoAdmin é a decisão de acesso do admin, numa transação só
// e encerrada ao devolver: lê a categoria da cobrança do caminho, revalida
// conta, versão e escopo financeiro contra ela e só então confere o
// vínculo do envio com aquela cobrança. Devolve a chave do objeto daquele
// envio — nunca uma chave montada pelo cliente.
func (s *Servico) autorizarLeituraDoAdmin(
	ctx context.Context,
	adminID string,
	versaoDaSessao int,
	cobrancaID, envioID string,
) (string, error) {
	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return "", fmt.Errorf("abrir a transação de autorização do comprovante: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	var categoria string
	err = transacao.QueryRow(ctx, `
SELECT category_id
FROM charges
WHERE id = $1::uuid`, cobrancaID).Scan(&categoria)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrComprovanteNaoEncontrado
	}
	if err != nil {
		return "", fmt.Errorf("consultar a cobrança do comprovante: %w", err)
	}

	if err := validarAdminFinanceiro(ctx, transacao, adminID, versaoDaSessao, categoria); err != nil {
		return "", err
	}

	var (
		chargeID        string
		chave           string
		submetidoEm     time.Time
		revisaoCompleta bool
	)
	err = transacao.QueryRow(ctx, `
SELECT charge_id::text, object_key, submitted_at,
       reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL AND review_outcome IS NOT NULL
FROM charge_receipts
WHERE id = $1::uuid`, envioID).Scan(&chargeID, &chave, &submetidoEm, &revisaoCompleta)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrComprovanteNaoEncontrado
	}
	if err != nil {
		return "", fmt.Errorf("consultar o envio do comprovante: %w", err)
	}
	if chargeID != cobrancaID {
		return "", ErrComprovanteNaoEncontrado
	}
	if envioForaDaGuarda(submetidoEm, revisaoCompleta, s.agora().UTC()) {
		return "", ErrComprovanteNaoEncontrado
	}
	return chave, nil
}

// envioForaDaGuarda é o lado de leitura do prazo da guarda (D5): um
// envio cuja revisão está completa (reviewed_by, reviewed_at e
// review_outcome presentes juntos) e cujo submitted_at chegou ao
// limite de diasDeGuardaDoComprovante ou passou dele está fora do
// período de guarda — o mesmo limite inclusivo que a passagem de
// ProcessarGuardaDeComprovantes usa para eleger o objeto, aqui com o
// relógio do pedido. Envio pendente, qualquer que seja a idade, nunca
// está fora: a guarda se estende até a decisão administrativa, e a
// autorização vigente segue valendo para ele.
//
// A leitura usa o relógio do serviço financeiro — o mesmo que a
// composição injeta no roteador —, de modo que o limite de 90 dias
// governa API e passagem da guarda com a mesma referência: esta
// decisão e ProcessarGuardaDeComprovantes elegem o envio fora da
// guarda no mesmo instante. O caso E2E da guarda restaura o relógio
// real antes de preparar a própria cobrança/envio, então o seu
// submitted_at (do relógio real do banco no upload) e esta leitura
// partem da mesma base. Preservados fora desta decisão: a validade
// real da URL assinada e a confirmação do objeto, que seguem no
// relógio real do armazenamento/transporte.
func envioForaDaGuarda(submetidoEm time.Time, revisaoCompleta bool, agora time.Time) bool {
	if !revisaoCompleta {
		return false
	}
	limite := agora.AddDate(0, 0, -diasDeGuardaDoComprovante)
	return !submetidoEm.After(limite)
}

// emitirAcessoAoComprovante fecha o acesso já autorizado: confere a
// disponibilidade do objeto no storage antes de assinar e devolve a URL
// temporária com a expiração em RFC3339. Objeto já removido da guarda é
// ErrObjetoNaoEncontrado (404); storage desligado ou falha de consulta e
// de assinatura é ErrArmazenamentoIndisponivel (500). Nenhum caminho daqui
// toca o envio nem a cobrança: a leitura preserva os dois.
func (s *Servico) emitirAcessoAoComprovante(ctx context.Context, chave string) (AcessoAoComprovante, error) {
	if s.armazenamento == nil {
		return AcessoAoComprovante{}, ErrArmazenamentoIndisponivel
	}
	if err := s.armazenamento.ConfirmarObjeto(ctx, chave); err != nil {
		return AcessoAoComprovante{}, err
	}
	urlAssinada, expiraEm, err := s.armazenamento.AssinarLeitura(ctx, chave)
	if err != nil {
		return AcessoAoComprovante{}, err
	}
	return AcessoAoComprovante{
		URL:      urlAssinada,
		ExpiraEm: expiraEm.Format(time.RFC3339),
	}, nil
}

package financeiro

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// LimiteDoArquivo é o tamanho máximo do CONTEÚDO do comprovante (10 MiB
// exatos passam; um byte acima é 413). O overhead do multipart fica fora
// deste limite e é absorvido pelo leitor do handler.
const LimiteDoArquivo = 10 << 20

var (
	// ErrComprovanteNaoEncontrado indica cobrança inexistente, id
	// malformado ou cobrança de outro atleta. O chamador responde 404
	// sem jamais revelar a posse alheia.
	ErrComprovanteNaoEncontrado = errors.New("cobrança não encontrada para o envio")
	// ErrComprovanteConflito indica cobrança em estado incompatível com
	// um novo envio (paga, cancelada ou já em análise). Responde 409.
	ErrComprovanteConflito = errors.New("estado incompatível com um novo envio")
	// ErrArquivoMuitoGrande indica conteúdo acima de LimiteDoArquivo.
	// O chamador responde 413 file_too_large.
	ErrArquivoMuitoGrande = errors.New("arquivo acima do limite")
	// ErrTipoDeArquivoInvalido indica conteúdo vazio ou fora das
	// assinaturas reais de PDF/JPEG/PNG. O chamador responde 400.
	ErrTipoDeArquivoInvalido = errors.New("tipo real do arquivo não aceito")
)

// Comprovante é a resposta exata do envio aceito: o envio criado, a
// cobrança vinculada e o novo estado. Nunca carrega chave de storage nem
// URL de leitura (a leitura assinada é de outra tarefa).
type Comprovante struct {
	ID         string `json:"id"`
	CobrancaID string `json:"cobranca_id"`
	Estado     string `json:"estado"`
}

// tipoRealDoComprovante devolve extensão e tipo do conteúdo aceito,
// decidido pela assinatura real dos bytes — nunca pelo nome enviado pelo
// cliente nem pelo Content-Type declarado da parte.
func tipoRealDoComprovante(conteudo []byte) (extensao, tipo string, ok bool) {
	switch {
	case len(conteudo) >= 8 &&
		bytes.Equal(conteudo[:5], []byte("%PDF-")) &&
		isDigito(conteudo[5]) && conteudo[6] == '.' && isDigito(conteudo[7]):
		return ".pdf", "application/pdf", true
	case len(conteudo) >= 8 &&
		bytes.Equal(conteudo[:8], []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}):
		return ".png", "image/png", true
	case len(conteudo) >= 3 &&
		conteudo[0] == 0xFF && conteudo[1] == 0xD8 && conteudo[2] == 0xFF:
		return ".jpg", "image/jpeg", true
	default:
		return "", "", false
	}
}

func isDigito(b byte) bool { return b >= '0' && b <= '9' }

// novoUUIDDoEnvio gera o identificador do envio e, a partir dele, a chave
// única do objeto no bucket. Ambos nascem no servidor: o nome que o
// cliente enviou nunca chega ao storage.
func novoUUIDDoEnvio() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	b[6] = (b[6] & 0x0f) | 0x40
	b[8] = (b[8] & 0x3f) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16]), nil
}

func chaveDoObjeto(cobrancaID, envioID, extensao string) string {
	return "cobrancas/" + cobrancaID + "/" + envioID + extensao
}

// EnviarComprovante recebe o comprovante PIX de uma cobrança do próprio
// atleta e o vincula atomicamente à transição para receipt_under_review.
//
// A sequência é a do desenho D3: o conteúdo já chegou limitado pelo
// handler (multipart) e aqui é revalidado (limite e assinatura real)
// antes de qualquer gravação; uma conferência prévia responde 404/409 sem
// PUT quando a cobrança não é do atleta, não existe ou já está
// incompatível. Só então o objeto é gravado sob chave do servidor e a
// transação definitiva roda: trava a cobrança FOR UPDATE, revalida na
// mesma transação posse, elegibilidade do estado (open/overdue) e a conta
// do atleta (papel, status e versão da sessão, FOR SHARE), grava o envio
// em charge_receipts e move a cobrança — tudo ou nada, com um único
// vencedor sob concorrência (o perdedor espera a trava, encontra o estado
// em análise e recebe 409).
//
// Falha definitiva antes do commit (inclusive o erro da própria
// transição) desfaz a transação e REMOVE sincronamente o objeto recém-
// gravado, sem vínculo. O mesmo vale quando o pgx informa rollback
// definitivo no Commit (pgx.ErrTxCommitRollback). Qualquer outra falha
// no Commit é indeterminada: um SELECT negativo sem barreira pode
// anteceder um commit em curso ainda invisível, então o objeto é
// preservado sem decidir por leitura — nunca se remove pelo SELECT.
func (s *Servico) EnviarComprovante(
	ctx context.Context,
	atletaID string,
	versaoDaSessao int,
	cobrancaIDBruta string,
	conteudo []byte,
) (Comprovante, error) {
	if len(conteudo) == 0 {
		return Comprovante{}, ErrTipoDeArquivoInvalido
	}
	if int64(len(conteudo)) > LimiteDoArquivo {
		return Comprovante{}, ErrArquivoMuitoGrande
	}
	extensao, tipo, ok := tipoRealDoComprovante(conteudo)
	if !ok {
		return Comprovante{}, ErrTipoDeArquivoInvalido
	}
	if s.armazenamento == nil {
		// Sem storage configurado o upload responde 500 sem tocar o banco.
		return Comprovante{}, ErrArmazenamentoIndisponivel
	}
	// O id malformado é 404, nunca um erro de cast para o banco.
	cobrancaID := strings.ToLower(strings.TrimSpace(cobrancaIDBruta))
	if !formatoDoUUID.MatchString(cobrancaID) {
		return Comprovante{}, ErrComprovanteNaoEncontrado
	}

	// Conferência prévia: posse e estado decidem 404/409 antes do PUT.
	// É só o corte barato — a decisão que vale é a revalidação dentro da
	// transação, sob trava, depois do upload.
	if err := s.conferirCobrancaParaEnvio(ctx, atletaID, cobrancaID); err != nil {
		return Comprovante{}, err
	}

	envioID, err := novoUUIDDoEnvio()
	if err != nil {
		return Comprovante{}, fmt.Errorf("gerar o identificador do envio: %w", err)
	}
	chave := chaveDoObjeto(cobrancaID, envioID, extensao)
	aceito := Comprovante{ID: envioID, CobrancaID: cobrancaID, Estado: "receipt_under_review"}

	if err := s.armazenamento.Gravar(ctx, chave, conteudo, tipo); err != nil {
		return Comprovante{}, err
	}

	err = s.vincularEnvio(ctx, atletaID, versaoDaSessao, cobrancaID, envioID, chave)
	if err == nil {
		return aceito, nil
	}
	// A partir daqui a decisão é sobre o objeto que já está no bucket.
	switch {
	case errors.Is(err, errCommitRollbackDefinido):
		// pgx.ErrTxCommitRollback no Commit: a transação foi desfeita
		// definitivamente pelo servidor — remoção segura, como nas
		// falhas anteriores ao commit.
		s.removerObjetoSemVinculo(ctx, chave)
		return Comprovante{}, fmt.Errorf("confirmar o envio do comprovante: %w", err)
	case errors.Is(err, errCommitAmbiguo):
		// Commit com erro de desfecho indeterminado: pode ter confirmado
		// mesmo assim, e um commit em curso pode completar depois de
		// qualquer leitura. Não remover e não decidir a partir de SELECT
		// negativo — preservar o objeto é o lado seguro.
		return Comprovante{}, fmt.Errorf("confirmar o envio do comprovante: %w", err)
	case errors.Is(err, ErrComprovanteNaoEncontrado),
		errors.Is(err, ErrComprovanteConflito),
		errors.Is(err, ErrSessaoRevogada),
		errors.Is(err, ErrPapelNaoAutorizado):
		// A transação já foi desfeita por vincularEnvio antes de
		// devolver o erro: o objeto está definitivamente sem vínculo.
		s.removerObjetoSemVinculo(ctx, chave)
		return Comprovante{}, err
	default:
		// Falha definitiva do banco depois do PUT (definitivo = a
		// transação foi encerrada sem commit): remover sincronamente.
		s.removerObjetoSemVinculo(ctx, chave)
		return Comprovante{}, err
	}
}

// errCommitAmbiguo marca a falha devolvida pelo Commit da transação de
// vínculo com desfecho indeterminado (qualquer erro que não seja o
// rollback definitivo de pgx.ErrTxCommitRollback): o objeto é preservado.
var errCommitAmbiguo = errors.New("commit do envio com desfecho incerto")

// errCommitRollbackDefinido marca o Commit em que o pgx devolveu
// pgx.ErrTxCommitRollback: o servidor desfez a transação, então não há
// vínculo possível e a remoção do objeto é segura.
var errCommitRollbackDefinido = errors.New("commit do envio desfeito definitivamente")

// conferirCobrancaParaEnvio é o corte pré-upload: a cobrança precisa
// existir, ser do atleta da sessão e estar apta (open/overdue). Outro
// dono e inexistência são o mesmo 404 — a posse alheia nunca vaza.
func (s *Servico) conferirCobrancaParaEnvio(ctx context.Context, atletaID, cobrancaID string) error {
	var (
		dono   string
		status string
	)
	err := s.pool.QueryRow(ctx, `
SELECT athlete_id::text, status
FROM charges
WHERE id = $1::uuid`, cobrancaID).Scan(&dono, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrComprovanteNaoEncontrado
	}
	if err != nil {
		return fmt.Errorf("consultar a cobrança do envio: %w", err)
	}
	if dono != atletaID {
		return ErrComprovanteNaoEncontrado
	}
	if status != "open" && status != "overdue" {
		return ErrComprovanteConflito
	}
	return nil
}

// vincularEnvio roda a transação definitiva do envio e devolve com ela
// já encerrada (confirmada ou desfeita pelo rollback) em todos os
// caminhos. Erros de instrução devolvem o erro com a transação desfeita;
// erro de Commit devolve errCommitRollbackDefinido quando o pgx confirma
// o rollback (pgx.ErrTxCommitRollback) e errCommitAmbiguo nos demais
// casos, sempre com a causa embrulhada.
func (s *Servico) vincularEnvio(
	ctx context.Context,
	atletaID string,
	versaoDaSessao int,
	cobrancaID, envioID, chave string,
) error {
	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("abrir a transação do envio do comprovante: %w", err)
	}
	// Rollback idempotente: depois do commit ele apenas devolve
	// ErrTxClosed; em todos os demais caminhos desfaz o vínculo inteiro.
	confirmada := false
	defer func() {
		if !confirmada {
			_ = transacao.Rollback(ctx)
		}
	}()

	// A trava da cobrança serializa envios concorrentes: o segundo espera
	// o commit do vencedor e volta a ler o estado já atualizado.
	var (
		dono   string
		status string
	)
	err = transacao.QueryRow(ctx, `
SELECT athlete_id::text, status
FROM charges
WHERE id = $1::uuid
FOR UPDATE`, cobrancaID).Scan(&dono, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrComprovanteNaoEncontrado
	}
	if err != nil {
		return fmt.Errorf("travar a cobrança do envio: %w", err)
	}
	if dono != atletaID {
		return ErrComprovanteNaoEncontrado
	}
	if status != "open" && status != "overdue" {
		return ErrComprovanteConflito
	}

	// Revalidação do atleta na própria transação, travada FOR SHARE até o
	// commit: papel, status e versão da sessão como as demais escritas
	// financeiras. Sessão revogada (401) e papel/status diverso (403)
	// desfazem tudo sem gravar vínculo nem transição.
	if err := validarAtletaDoEnvio(ctx, transacao, atletaID, versaoDaSessao); err != nil {
		return err
	}

	// O instante do envio é decidido pelo relógio do serviço, o mesmo das
	// demais regras financeiras e da leitura da guarda. A regra de 90 dias
	// continua comparando submitted_at com o agora explícito da passagem.
	submetidoEm := s.agora().UTC()
	var gravadoID string
	err = transacao.QueryRow(ctx, `
INSERT INTO charge_receipts (id, charge_id, sender_id, object_key, submitted_at)
VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5)
RETURNING id::text`, envioID, cobrancaID, atletaID, chave, submetidoEm).Scan(&gravadoID)
	if err != nil {
		return fmt.Errorf("vincular o envio do comprovante: %w", err)
	}

	// A transição é condicional ao estado elegível já conferido sob a
	// trava: é ela que o trigger de falha definitiva derruba no teste de
	// banco, e o rollback desfaz o insert acima junto.
	transicao, err := transacao.Exec(ctx, `
UPDATE charges
SET status = 'receipt_under_review'
WHERE id = $1::uuid
  AND athlete_id = $2::uuid
  AND status IN ('open', 'overdue')`, cobrancaID, atletaID)
	if err != nil {
		return fmt.Errorf("mover a cobrança para análise: %w", err)
	}
	if transicao.RowsAffected() != 1 {
		return ErrComprovanteConflito
	}

	if err := transacao.Commit(ctx); err != nil {
		if errors.Is(err, pgx.ErrTxCommitRollback) {
			// Rollback definitivo confirmado pelo servidor: sem vínculo.
			return fmt.Errorf("%w: %w", errCommitRollbackDefinido, err)
		}
		// O desfecho pode ser "confirmou e a resposta se perdeu" ou um
		// commit ainda em curso: quem chama preserva o objeto.
		return fmt.Errorf("%w: %w", errCommitAmbiguo, err)
	}
	confirmada = true
	return nil
}

// validarAtletaDoEnvio revalida dentro da transação a conta do atleta da
// sessão, com FOR SHARE até o commit, no mesmo padrão das guardas
// financeiras existentes.
func validarAtletaDoEnvio(ctx context.Context, transacao pgx.Tx, atletaID string, versaoDaSessao int) error {
	if strings.TrimSpace(atletaID) == "" || versaoDaSessao <= 0 {
		return ErrSessaoRevogada
	}
	var (
		papel       string
		status      string
		versaoAtual int
	)
	err := transacao.QueryRow(ctx, `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid
FOR SHARE`, atletaID).Scan(&papel, &status, &versaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrSessaoRevogada
	}
	if err != nil {
		return fmt.Errorf("consultar a conta do atleta do envio: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return ErrSessaoRevogada
	}
	if papel != "athlete" || status != "active" {
		return ErrPapelNaoAutorizado
	}
	return nil
}

// removerObjetoSemVinculo apaga sincronamente, antes da resposta, o objeto
// cuja transação morreu definitivamente sem vínculo. O contexto de
// limpeza é desvinculado do pedido (sem cancelar o cancelamento do
// cliente) e com prazo próprio; a persistência do estado anterior não
// depende do desfecho da remoção.
func (s *Servico) removerObjetoSemVinculo(ctx context.Context, chave string) {
	limpeza, cancelar := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancelar()
	_ = s.armazenamento.Remover(limpeza, chave)
}

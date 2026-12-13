package financeiro

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// diasDeGuardaDoComprovante é a retenção operacional do arquivo de cada
// envio, contada de charge_receipts.submitted_at (D5): exatamente aos
// 90 dias o envio já é elegível, um segundo antes ainda não.
const diasDeGuardaDoComprovante = 90

// prazoDaPassagemDaGuarda limita a duração inteira de uma passagem —
// lock, seleção no PostgreSQL, listagem paginada no S3 e cada DELETE —
// mesmo quando o chamador passa um contexto sem prazo. Storage
// pendurado não segura o lock nem o ciclo para sempre: ao expirar, a
// passagem devolve o que já removeu junto do erro do contexto, o lock
// é liberado (ver abaixo) e a passagem seguinte reconfere os objetos
// que restam. É o mesmo orçamento que o ciclo de main.go dá ao estágio
// da guarda, então a etapa não atrasa os jobs seguintes (vencimentos
// já rodaram, lembretes rodam na mesma passagem) além desse prazo.
const prazoDaPassagemDaGuarda = 30 * time.Second

// prazoParaLiberarLockDaGuarda é o prazo curto e próprio do rollback
// que libera a transação (e, com ela, o advisory lock) nos caminhos
// que não chegam ao commit. O contexto é desvinculado do cancelamento
// da passagem — um contexto já expirado não pode ser a única chance de
// soltar o lock — mas continua limitado, para a liberação também não
// travar para sempre num banco indisponível; se ele falhar, a conexão
// é descartada pelo pgx e a sessão morre levando o lock junto.
const prazoParaLiberarLockDaGuarda = 5 * time.Second

// namespaceDoLockDaGuarda nomeia a chave do advisory lock da guarda.
// O hashtextextended sobre este namespace próprio separa a chave da
// guarda das demais advisory locks do sistema, sem tabela nem
// migração: o lock vive só na transação que o adquire.
const namespaceDoLockDaGuarda = "siena.financeiro.guarda-de-comprovantes"

// prefixoDosObjetosDosComprovantes é o trecho inicial de toda chave de
// comprovante — chaveDoObjeto (comprovante.go) monta
// "cobrancas/<cobrança>/<envio><extensão>" e nenhum outro escritor grava
// objeto neste bucket privado (D5). A listagem da guarda se restringe a
// ele; o prefixo sozinho nunca autoriza apagar coisa alguma, porque a
// remoção exige ainda que a chave esteja no conjunto elegível lido do
// PostgreSQL.
const prefixoDosObjetosDosComprovantes = "cobrancas/"

// ProcessarGuardaDeComprovantes remove do bucket os objetos dos envios
// elegíveis e devolve quantos objetos aquela passagem efetivamente
// removeu. A elegibilidade é por envio, nunca pela cobrança como um
// todo: submitted_at com pelo menos 90 dias completos até o `agora`
// explícito (o limite é inclusivo) e revisão completa — reviewed_by,
// reviewed_at e review_outcome preenchidos juntos. O prazo conta do
// envio, não da decisão: um envio que passou dos 90 dias em análise
// fica elegível na primeira passagem depois de revisado. Envio ainda
// pendente nunca sai, com qualquer idade — a guarda se estende até a
// decisão administrativa.
//
// O único efeito é a remoção do object_key daquele envio: nenhuma
// linha muda. A passagem não escreve em charge_receipts nem em charges
// (sem coluna nova neste contrato, a presença no bucket é o estado
// observável), preservando histórico, auditoria e status da cobrança
// integralmente. Repetição ou passagem concorrente que chegou depois
// não erra nem conta de novo: o objeto já removido simplesmente não
// aparece na listagem da passagem seguinte.
//
// Duas metades, sem HEAD por chave do histórico: primeiro a transação
// seleciona no PostgreSQL as chaves de todos os envios elegíveis —
// leitura local, sem rede, materializada num conjunto em memória.
// Depois a passagem itera paginadamente apenas os objetos que EXISTEM
// no bucket sob o prefixo dos comprovantes (ListarObjetos — a
// ListObjectsIter do minio-go, Recursive) e
// remove somente a interseção exata: chave devolvida pela listagem e
// presente no conjunto elegível. Quem está no histórico elegível mas já
// foi removido não é devolvido pela listagem, logo não custa pedido
// algum ao S3 — é isso que destrava o progresso: com um HEAD por chave
// em ordem de envio, cada passagem recomeçaria confirmando as ausências
// mais antigas e poderia gastar os 30s inteiros só com objetos já
// apagados, sem nunca alcançar um elegível novo ainda presente. Aqui o
// custo de S3 é dirigido pelo que existe no bucket (páginas de até 1000
// chaves por pedido de listagem), não pelo tamanho do histórico já
// apagado. E objeto estranho ao conjunto elegível — de envio pendente,
// recente, ou chave que nenhum envio elegível referencia — quando muito
// é listado; nunca é removido, porque a interseção é por chave exata e
// a listagem não concede direitos, só enumera presença. A remoção é
// síncrona durante a iteração: cada objeto elegível encontrado é
// apagado e contado antes de a paginação pedir a página seguinte, então
// um prazo que expira no meio da listagem devolve o já removido nesta
// passagem, e a seguinte recomeça de uma listagem já sem esses objetos —
// o trabalho feito nunca é refeito nem recontado.
//
// Exclusão mútua entre passagens: réplicas distintas do processo têm
// memórias distintas, então nenhum mutex local serializa as guardas
// de duas réplicas. A serialização mora no PostgreSQL compartilhado,
// sobre o qual as réplicas já convergem: a passagem abre uma
// transação e tenta pg_try_advisory_xact_lock na chave do namespace
// da guarda. O try-lock não espera — se outra passagem (de outra
// réplica ou deste mesmo processo) está com o lock, esta desiste na
// hora com (0, nil) e os objetos ficam para a passagem vencedora ou
// para a próxima deste executor. É isso que impede a contagem em
// dobro: sem o lock, duas passagens podiam enumerar o mesmo objeto na
// listagem, a primeira remover, e a segunda receber sucesso no DELETE
// idempotente sobre o objeto que já sumiu — contando um objeto que
// não removeu. Sob o lock, só uma passagem por vez executa a sequência
// selecionar → listar → remover a interseção → contar de cada chave; a
// outra só começa depois que a transação vencedora termina, e aí a sua
// listagem já não devolve o objeto removido. Não há janela entre a
// listagem de uma passagem e o DELETE dela para outra se interpor, logo
// o mesmo objeto jamais é contado duas vezes. O lock é transacional:
// vale apenas na transação da passagem e é liberado no commit do
// caminho normal ou no rollback ao fim de todo caminho de erro
// (inclusive timeout), com contexto próprio desvinculado do
// cancelamento; se o processo morrer no meio, a sessão cai junto e o
// lock morre com ela, sem migração nenhuma.
//
// Falha parcial não para a passagem no meio: storage indisponível na
// listagem interrompe a enumeração (o iterador é cancelado na hora,
// sem pedir páginas novas) preservando o que já foi removido e contado;
// storage indisponível num DELETE marca aquele objeto como não
// removido (sem contagem) e os demais elegíveis encontrados na listagem
// seguem para a tentativa. O retorno traz a contagem do que saiu junto
// de ErrArmazenamentoIndisponivel. O erro devolvido é sanitizado — nunca
// carrega a chave do objeto, URL ou o detalhe bruto do S3, que pode
// repetir o recurso — e a passagem seguinte tenta de novo o que
// ficou, porque a presença no bucket é reenumerada a cada vez. Sem
// storage configurado (o estado degradado do bootstrap) a passagem é
// um no-op (0, nil): o restante do ciclo e das rotas segue intacto.
func (s *Servico) ProcessarGuardaDeComprovantes(ctx context.Context, agora time.Time) (int, error) {
	if s.armazenamento == nil || s.armazenamento.cliente == nil {
		return 0, nil
	}

	ctxGuarda, cancelarGuarda := context.WithTimeout(ctx, prazoDaPassagemDaGuarda)
	defer cancelarGuarda()

	transacao, err := s.pool.BeginTx(ctxGuarda, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return 0, fmt.Errorf("abrir a transação da guarda de comprovantes: %w", err)
	}
	confirmada := false
	// Liberação segura em todo caminho que não confirma: o rollback
	// encerra a transação e solta o advisory lock transacional, com
	// contexto desvinculado do cancelamento da passagem e prazo curto
	// próprio, para um storage ou contexto expirado não prender o lock.
	defer func() {
		if confirmada {
			return
		}
		liberacao, cancelarLiberacao := context.WithTimeout(context.WithoutCancel(ctxGuarda), prazoParaLiberarLockDaGuarda)
		_ = transacao.Rollback(liberacao)
		cancelarLiberacao()
	}()

	// Try-lock no namespace da guarda: não bloqueia. Outra passagem em
	// andamento é o caso esperado entre réplicas, não um erro — esta
	// devolve (0, nil) e quem está com o lock remove e conta.
	var obteveLock bool
	if err := transacao.QueryRow(ctxGuarda, `
SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0::bigint))`,
		namespaceDoLockDaGuarda).Scan(&obteveLock); err != nil {
		return 0, fmt.Errorf("adquirir o lock da guarda de comprovantes: %w", err)
	}
	if !obteveLock {
		return 0, nil
	}

	// Conjunto elegível lido do PostgreSQL, sem pedido algum ao S3: é a
	// metade "quem pode sair" da interseção. Sem ORDER BY — a ordem do
	// histórico não manda mais em nada; quem manda é a presença no
	// bucket, enumerada pela listagem.
	limite := agora.AddDate(0, 0, -diasDeGuardaDoComprovante)
	linhas, err := transacao.Query(ctxGuarda, `
SELECT object_key
FROM charge_receipts
WHERE reviewed_by IS NOT NULL
  AND reviewed_at IS NOT NULL
  AND review_outcome IS NOT NULL
  AND submitted_at <= $1`, limite)
	if err != nil {
		return 0, fmt.Errorf("listar os comprovantes elegíveis da guarda: %w", err)
	}
	elegiveis := make(map[string]struct{})
	for linhas.Next() {
		var chave string
		if err := linhas.Scan(&chave); err != nil {
			linhas.Close()
			return 0, fmt.Errorf("ler o comprovante elegível da guarda: %w", err)
		}
		elegiveis[chave] = struct{}{}
	}
	if err := linhas.Err(); err != nil {
		linhas.Close()
		return 0, fmt.Errorf("percorrer os comprovantes elegíveis da guarda: %w", err)
	}
	linhas.Close()

	removidos := 0
	falhou := false
	if len(elegiveis) > 0 {
		// Contexto próprio da enumeração: cancelar interrompe o
		// iterador paginado (nenhuma página nova é pedida) sem tocar
		// no ctxGuarda dos DELETEs que já estiverem em andamento.
		// O cancelamento explícito ao sair do laço — e o defer como
		// rede para todo retorno precoce — assegura que a listagem
		// nunca continua viva depois da passagem.
		ctxListagem, cancelarListagem := context.WithCancel(ctxGuarda)
		defer cancelarListagem()
		for objeto := range s.armazenamento.ListarObjetos(ctxListagem, prefixoDosObjetosDosComprovantes) {
			if errCtx := ctxGuarda.Err(); errCtx != nil {
				cancelarListagem()
				return removidos, fmt.Errorf("processar a guarda de comprovantes: %w", errCtx)
			}
			if objeto.Err != nil {
				if errCtx := ctxGuarda.Err(); errCtx != nil {
					cancelarListagem()
					return removidos, fmt.Errorf("processar a guarda de comprovantes: %w", errCtx)
				}
				// Storage indisponível na listagem: nada mais é
				// enumerado nesta passagem e o já removido fica
				// contado. O erro bruto pode repetir chave ou
				// recurso, por isso só marca a falha — a resposta
				// carrega apenas o marcador sanitizado.
				falhou = true
				break
			}
			if _, elegivel := elegiveis[objeto.Key]; !elegivel {
				// Estranho ao conjunto elegível (pendente, recente
				// ou sem envio elegível): a listagem só enumerou;
				// presença, sozinha, nunca autoriza a remoção.
				continue
			}
			if err := s.armazenamento.Remover(ctxGuarda, objeto.Key); err != nil {
				// Não removido (ou desfecho incerto): a próxima passagem
				// reenumera a presença e tenta de novo. O erro bruto do
				// S3 pode repetir a chave, por isso só marca a falha e
				// segue para os demais elegíveis desta listagem.
				falhou = true
				continue
			}
			removidos++
		}
		cancelarListagem()
	}

	if err := transacao.Commit(ctxGuarda); err != nil {
		// Confirmar só encerra a transação e libera o lock (nesta
		// passagem nada foi escrito); se o prazo expirou no fim, o
		// rollback desvinculado do defer libera do mesmo jeito. Os
		// objetos já removidos foram contados acima.
		if !falhou {
			return removidos, fmt.Errorf("confirmar a transação da guarda de comprovantes: %w", err)
		}
	} else {
		confirmada = true
	}
	if falhou {
		return removidos, fmt.Errorf("%w: remover os comprovantes elegíveis da guarda", ErrArmazenamentoIndisponivel)
	}
	return removidos, nil
}

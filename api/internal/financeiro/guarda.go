package financeiro

import (
	"context"
	"errors"
	"fmt"
	"regexp"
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

// prazoParaLiberarLockDaGuarda é o prazo curto e próprio das
// liberações que não podem depender do contexto da passagem: o
// rollback que libera a transação (e, com ela, o advisory lock) nos
// caminhos que não chegam ao commit e o ROLLBACK TO + RELEASE do
// SAVEPOINT que solta a barreira de cada objeto candidato. O contexto
// é desvinculado do cancelamento da passagem — um contexto já
// expirado não pode ser a única chance de soltar a trava — mas
// continua limitado, para a liberação também não travar para sempre
// num banco indisponível; se ele falhar, a conexão é descartada pelo
// pgx e a sessão morre levando o lock junto.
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
// remoção exige ainda a elegibilidade do envio ou a confirmação de
// órfão no PostgreSQL.
const prefixoDosObjetosDosComprovantes = "cobrancas/"

// formatoDaChaveDoComprovante é exatamente o formato que o upload gera
// (chaveDoObjeto em comprovante.go): o prefixo, o UUID canônico da
// cobrança, o UUID canônico do envio e uma das extensões que o upload
// aceita (.pdf, .jpg, .png) — os UUIDs em minúsculas, como o fmt %x do
// gerador e o ::text do PostgreSQL os escrevem. Qualquer desvio —
// segmento a mais ou a menos, nome avulso, extensão alheia — está fora
// do formato e nunca vira órfão elegível.
var formatoDaChaveDoComprovante = regexp.MustCompile(`^cobrancas/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:pdf|jpg|png)$`)

// cobrancaIDDaChaveDoComprovante extrai o UUID da cobrança de uma chave
// no formato exato do upload. Fora do formato devolve ("", false): a
// chave é de outro formato e a guarda a preserva.
func cobrancaIDDaChaveDoComprovante(chave string) (string, bool) {
	casamento := formatoDaChaveDoComprovante.FindStringSubmatch(chave)
	if casamento == nil {
		return "", false
	}
	return casamento[1], true
}

// existeVinculoDoObjeto relê, sem travar nada, se alguma linha de
// charge_receipts referencia a chave do objeto. É a primeira
// conferência feita sobre cada candidato antigo fora dos elegíveis:
// havendo vínculo, o objeto é preservado sem que a passagem tome
// trava alguma sobre a cobrança dele — cobrança vinculada examinada
// não fica travada pela passagem. O erro devolvido nunca carrega a
// chave: quem chama embrulha só a descrição da operação.
func existeVinculoDoObjeto(ctx context.Context, transacao pgx.Tx, chave string) (bool, error) {
	var existe bool
	if err := transacao.QueryRow(ctx, `
SELECT EXISTS (
  SELECT 1
  FROM charge_receipts
  WHERE object_key = $1
)`, chave).Scan(&existe); err != nil {
		return false, err
	}
	return existe, nil
}

// liberarBarreiraDoObjetoDaGuarda solta a trava tomada no SAVEPOINT
// nomeado da barreira de um objeto candidato: ROLLBACK TO SAVEPOINT
// desfaz o efeito da subtransação e libera as travas adquiridas
// depois dele (a do FOR SHARE sobre a cobrança) e o RELEASE SAVEPOINT
// encerra o savepoint em seguida, para não acumulá-los ao longo da
// listagem. Os dois comandos são SQL estático, de nome fixo no
// código, sem montagem alguma. A liberação roda com contexto
// desvinculado do cancelamento da passagem e prazo curto próprio: um
// contexto já expirado (o prazo da passagem durante o DELETE ou
// enquanto se esperava a trava) não pode ser a única chance de soltar
// a barreira. De propósito não se usa pgx.Tx.Begin/Rollback para
// isto: na versão do pgx instalada, o rollback de uma transação
// simulada emite só o ROLLBACK TO e deixa o savepoint aberto na
// conexão. O RELEASE evita que os savepoints se acumulem. Se
// qualquer um dos dois comandos falhar, o erro é devolvido (o do
// ROLLBACK TO tem prioridade) e quem chama encerra a passagem em vez
// de seguir com a barreira insegura; o rollback da transação longa
// ao fim da passagem é a rede final.
func liberarBarreiraDoObjetoDaGuarda(ctx context.Context, transacao pgx.Tx) error {
	liberacao, cancelar := context.WithTimeout(context.WithoutCancel(ctx), prazoParaLiberarLockDaGuarda)
	defer cancelar()
	_, erroRollback := transacao.Exec(liberacao, `ROLLBACK TO SAVEPOINT barreira_guarda`)
	_, erroRelease := transacao.Exec(liberacao, `RELEASE SAVEPOINT barreira_guarda`)
	if erroRollback != nil {
		return erroRollback
	}
	return erroRelease
}

// resultadoDoCandidatoOrfaoDaGuarda é o desfecho de um candidato
// antigo fora dos elegíveis avaliado sob a barreira por objeto.
type resultadoDoCandidatoOrfaoDaGuarda struct {
	// removido marca um DELETE bem-sucedido no S3. A contagem dele é
	// mantida mesmo quando erro != nil (a liberação da barreira
	// falhou depois do DELETE): quem chama incrementa antes de
	// encerrar a passagem com o erro.
	removido bool
	// falhou marca um DELETE recusado pelo storage, na política de
	// erro parcial: erro segue nil, a passagem marca a falha
	// sanitizada e segue para os demais objetos da listagem.
	falhou bool
	// erro, quando preenchido, encerra a passagem na hora, já
	// embrulhado e sem a chave do objeto, com a contagem do que já
	// saiu preservada por quem chama.
	erro error
}

// processarCandidatoOrfaoDaGuarda decide e, se for o caso, remove um
// candidato antigo fora dos elegíveis sem segurar a trava da cobrança
// dele durante a passagem inteira (regressão R2). A primeira
// conferência de vínculo é sem trava (existeVinculoDoObjeto): havendo
// vínculo atual, o objeto é preservado e nenhuma trava é tomada.
// Só o candidato ainda sem vínculo abre o SAVEPOINT nomeado de
// barreira, na mesma conexão e dentro da mesma transação longa que
// serializa as passagens, trava UMA linha — a da cobrança da chave,
// por chave primária — com FOR SHARE e relê a existência do vínculo.
// O FOR SHARE conflita com o FOR UPDATE de vincularEnvio (um vínculo
// em curso espera a barreira sair; um já travado faz a guarda esperar
// e, em Read Committed, a releitura depois da trava concedida enxerga
// o vínculo já confirmado), mas convive com outros FOR SHARE de leitura
// concorrente. Cobrança inexistente não trava nada — e nenhuma linha
// pode referenciá-la (a chave estrangeira do envio exige a cobrança)
// —, mas a releitura roda do mesmo jeito. O S3 só é tocado se a
// releitura confirmar a ausência, segurando a barreira até o DELETE
// voltar; em todo caminho de saída depois do SAVEPOINT — inclusive o
// sucesso — a barreira é liberada na hora (ROLLBACK TO + RELEASE,
// ver liberarBarreiraDoObjetoDaGuarda), de modo que cobrança já
// examinada, preservada ou removida, volta a estar livre antes do
// próximo objeto da listagem. Sem liberação segura a passagem
// encerra com erro em vez de seguir acumulando travas; o objeto já
// removido continua contado. O erro bruto de storage nunca é
// devolvido: pode repetir a chave ou o recurso, por isso um DELETE
// recusado vira só falhou, na política de erro parcial.
func (s *Servico) processarCandidatoOrfaoDaGuarda(ctx context.Context, transacao pgx.Tx, chave, cobrancaID string) resultadoDoCandidatoOrfaoDaGuarda {
	vinculado, err := existeVinculoDoObjeto(ctx, transacao, chave)
	if err != nil {
		if errCtx := ctx.Err(); errCtx != nil {
			return resultadoDoCandidatoOrfaoDaGuarda{erro: fmt.Errorf("processar a guarda de comprovantes: %w", errCtx)}
		}
		return resultadoDoCandidatoOrfaoDaGuarda{erro: fmt.Errorf("confirmar a ausência do vínculo do objeto na guarda: %w", err)}
	}
	if vinculado {
		return resultadoDoCandidatoOrfaoDaGuarda{}
	}

	if _, err := transacao.Exec(ctx, `SAVEPOINT barreira_guarda`); err != nil {
		if errCtx := ctx.Err(); errCtx != nil {
			return resultadoDoCandidatoOrfaoDaGuarda{erro: fmt.Errorf("processar a guarda de comprovantes: %w", errCtx)}
		}
		return resultadoDoCandidatoOrfaoDaGuarda{erro: fmt.Errorf("abrir a barreira do objeto candidato na guarda: %w", err)}
	}
	// Daqui em diante todo caminho de saída libera a barreira antes
	// de devolver; liberação que falha encerra a passagem, porque a
	// trava do objeto seguiria insegura para os próximos candidatos.
	var cobrancaTravada string
	err = transacao.QueryRow(ctx, `
SELECT id::text
FROM charges
WHERE id = $1::uuid
FOR SHARE`, cobrancaID).Scan(&cobrancaTravada)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		if erroLiberacao := liberarBarreiraDoObjetoDaGuarda(ctx, transacao); erroLiberacao != nil {
			return resultadoDoCandidatoOrfaoDaGuarda{erro: fmt.Errorf("liberar a trava do objeto candidato na guarda: %w", erroLiberacao)}
		}
		if errCtx := ctx.Err(); errCtx != nil {
			return resultadoDoCandidatoOrfaoDaGuarda{erro: fmt.Errorf("processar a guarda de comprovantes: %w", errCtx)}
		}
		return resultadoDoCandidatoOrfaoDaGuarda{erro: fmt.Errorf("travar a cobrança do objeto candidato na guarda: %w", err)}
	}

	vinculadoAgora, err := existeVinculoDoObjeto(ctx, transacao, chave)
	if err != nil {
		if erroLiberacao := liberarBarreiraDoObjetoDaGuarda(ctx, transacao); erroLiberacao != nil {
			return resultadoDoCandidatoOrfaoDaGuarda{erro: fmt.Errorf("liberar a trava do objeto candidato na guarda: %w", erroLiberacao)}
		}
		if errCtx := ctx.Err(); errCtx != nil {
			return resultadoDoCandidatoOrfaoDaGuarda{erro: fmt.Errorf("processar a guarda de comprovantes: %w", errCtx)}
		}
		return resultadoDoCandidatoOrfaoDaGuarda{erro: fmt.Errorf("confirmar a ausência do vínculo do objeto na guarda: %w", err)}
	}
	if vinculadoAgora {
		if erroLiberacao := liberarBarreiraDoObjetoDaGuarda(ctx, transacao); erroLiberacao != nil {
			return resultadoDoCandidatoOrfaoDaGuarda{erro: fmt.Errorf("liberar a trava do objeto candidato na guarda: %w", erroLiberacao)}
		}
		return resultadoDoCandidatoOrfaoDaGuarda{}
	}

	// Ausência confirmada sob a barreira: o DELETE roda segurando o
	// FOR SHARE até voltar — é esse o intervalo em que um vínculo
	// concorrente precisa esperar, e nenhum outro I/O da listagem
	// acontece com a trava tomada.
	if errRemocao := s.armazenamento.Remover(ctx, chave); errRemocao != nil {
		if erroLiberacao := liberarBarreiraDoObjetoDaGuarda(ctx, transacao); erroLiberacao != nil {
			return resultadoDoCandidatoOrfaoDaGuarda{erro: fmt.Errorf("liberar a trava do objeto candidato na guarda: %w", erroLiberacao)}
		}
		return resultadoDoCandidatoOrfaoDaGuarda{falhou: true}
	}
	if erroLiberacao := liberarBarreiraDoObjetoDaGuarda(ctx, transacao); erroLiberacao != nil {
		return resultadoDoCandidatoOrfaoDaGuarda{removido: true, erro: fmt.Errorf("liberar a trava do objeto candidato na guarda: %w", erroLiberacao)}
	}
	return resultadoDoCandidatoOrfaoDaGuarda{removido: true}
}

// ProcessarGuardaDeComprovantes remove do bucket os objetos dos envios
// elegíveis, limpa os órfãos confirmados e devolve quantos objetos
// aquela passagem efetivamente removeu. A elegibilidade é por envio,
// nunca pela cobrança como um
// todo: submitted_at com pelo menos 90 dias completos até o `agora`
// explícito (o limite é inclusivo) e revisão completa — reviewed_by,
// reviewed_at e review_outcome preenchidos juntos. O prazo conta do
// envio, não da decisão: um envio que passou dos 90 dias em análise
// fica elegível na primeira passagem depois de revisado. Envio ainda
// pendente nunca sai, com qualquer idade — a guarda se estende até a
// decisão administrativa.
//
// Além dos vinculados elegíveis, a mesma passagem limpa o órfão que
// um upload pode deixar (D3/Risks): objeto sob chave no formato exato
// gerado (dois UUIDs canônicos e extensão permitida), LastModified
// não zero com pelo menos 90 dias até o `agora` — o mesmo limite
// inclusivo — e nenhuma linha em charge_receipts com aquela
// object_key, relida no PostgreSQL depois de o objeto aparecer na
// listagem. A releitura é em duas camadas sem segurar trava pela
// passagem (processarCandidatoOrfaoDaGuarda): primeiro uma
// conferência sem trava, que preserva o vinculado sem travar nada;
// só o candidato ainda sem vínculo entra na barreira por objeto —
// SAVEPOINT nomeado na mesma transação longa, FOR SHARE sobre a
// única cobrança dele, releitura da ausência em Read Committed e
// DELETE segurando a barreira — e sai dela com ROLLBACK TO +
// RELEASE assim que o DELETE volta, inclusive no sucesso. A
// listagem paginada do prefixo roda em
// toda passagem, mesmo sem nenhum vinculado elegível — é ela que
// encontra o órfão. Pendente, recente e objeto de formato alheio
// ficam preservados, com qualquer idade.
//
// O único efeito é a remoção daqueles objetos: nenhuma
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
// remove essa interseção exata e, fora dela, somente o órfão
// confirmado na releitura atual do PostgreSQL. Quem está no histórico
// elegível mas já foi removido não é devolvido pela listagem, logo
// não custa pedido algum ao S3 — é isso que destrava o progresso:
// com um HEAD por chave
// em ordem de envio, cada passagem recomeçaria confirmando as ausências
// mais antigas e poderia gastar os 30s inteiros só com objetos já
// apagados, sem nunca alcançar um elegível novo ainda presente. Aqui o
// custo de S3 é dirigido pelo que existe no bucket (páginas de até 1000
// chaves por pedido de listagem), não pelo tamanho do histórico já
// apagado. E objeto fora do conjunto elegível quando muito é
// candidato a órfão: só sai se a chave estiver no formato exato do
// upload, o LastModified tiver pelo menos 90 dias e a releitura atual
// confirmar ausência de vínculo — presença na listagem, sozinha,
// nunca autoriza a remoção, e a ausência também não se infere do
// conjunto elegível lido no começo. A remoção é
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
// A trava sobre a cobrança de um candidato a órfão, essa, não vive
// na transação longa: ela dura só o SAVEPOINT daquele objeto, do
// FOR SHARE à liberação logo após o DELETE. Cobrança já examinada —
// preservada pela conferência sem trava ou removida nesta passagem
// — volta a estar livre para o FOR UPDATE do vínculo antes do
// objeto seguinte da listagem, em vez de ficar travada até o fim
// dos 30s da passagem bloqueando quem vincula, cancela, revisa ou
// vence aquela cobrança. Só o advisory lock da guarda dura a
// passagem inteira, e é o único que precisa durar.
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
	// A enumeração roda em toda passagem, mesmo sem nenhum vinculado
	// elegível: é a listagem que enxerga o órfão a confirmar. O bloco
	// só dá escopo ao contexto da enumeração.
	{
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
				// Fora do conjunto elegível, só a via do órfão remove,
				// e ela é completa: formato exato do upload,
				// LastModified não zero com pelo menos 90 dias
				// (o limite inclusivo da elegibilidade vinculada) e
				// ausência relida agora no PostgreSQL. Pendente,
				// recente e formato alheio ficam preservados. O
				// candidato é avaliado sem trava duradoura:
				// vinculado é preservado pela conferência sem
				// trava e, sem vínculo, a barreira FOR SHARE do
				// SAVEPOINT só vive até o DELETE deste objeto
				// (processarCandidatoOrfaoDaGuarda) — a remoção já
				// feita conta antes de qualquer erro de liberação.
				cobrancaID, formatoCanonico := cobrancaIDDaChaveDoComprovante(objeto.Key)
				if !formatoCanonico || objeto.LastModified.IsZero() || objeto.LastModified.After(limite) {
					continue
				}
				candidato := s.processarCandidatoOrfaoDaGuarda(ctxGuarda, transacao, objeto.Key, cobrancaID)
				if candidato.removido {
					removidos++
				}
				if candidato.erro != nil {
					cancelarListagem()
					return removidos, candidato.erro
				}
				if candidato.falhou {
					falhou = true
				}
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

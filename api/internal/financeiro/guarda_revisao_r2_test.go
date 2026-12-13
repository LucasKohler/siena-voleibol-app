package financeiro_test

// Regressão do achado da revisão agy API R2 sobre a guarda de
// comprovantes (ctx_108462741cec): confirmarAusenciaDeObjeto trava a
// linha da cobrança examinada (FOR UPDATE) dentro da transação única
// da passagem, e essa transação só confirma no fim de toda a
// listagem e de todos os DELETEs. Com isso a guarda retém, até o fim
// da passagem, os locks de TODAS as cobranças já examinadas — não só
// a do objeto em remoção — bloqueando quem trava a mesma linha em
// caminhos concorrentes (o vínculo de um envio em vincularEnvio, um
// cancelamento, a revisão, e podendo ainda conflitar com a
// passagem de vencimentos) pelo tempo inteiro de uma listagem
// paginada e de cada DELETE de storage, dentro do prazo de
// passagem de 30s.
// Este arquivo só ADICIONA teste (RED), reusando as fixtures
// congeladas do pacote (ambiente, contas e retratos de
// guarda_test.go/vencimento_test.go), o falso S3 de
// guarda_revisao_r1_test.go e o método público já existente
// Servico.ProcessarGuardaDeComprovantes(ctx, agora).
//
// Contrato esperado depois da correção do achado:
//
//   - Nenhum lock de cobrança examinada fica retido pela
//     passagem inteira: ao pausar a guarda num DELETE ainda não
//     concluído, as cobranças dos objetos já examinados antes dele
//     (o vinculado pendente, examinado e preservado, e o órfão já
//     removido nesta passagem) já estão livres — um
//     SELECT ... FOR UPDATE NOWAIT numa conexão separada do pool as
//     trava na hora, sem 55P03. É exatamente a trava que
//     vincularEnvio disputa ao vincular um envio (FOR UPDATE na
//     cobrança, comprovante.go).
//   - Liberado o DELETE, a passagem termina removendo só os dois
//     órfãos canônicos antigos e preservando o objeto vinculado
//     ainda pendente, com a linha do envio e as cobranças intactos.
//
// RED atual esperado (antes da correção): as duas provas NOWAIT
// falham com o SQLSTATE 55P03 (lock_not_available), porque a
// transação única da guarda mantém os FOR UPDATE das duas cobranças
// até o commit final. O restante do teste — alcançar o DELETE
// bloqueado, liberar, remover os órfãos e preservar o vinculado —
// já passa hoje, isolando a falha no desenho dos locks.
//
// Ordem determinística: as três chaves semeadas são crescentes na
// ordem lexicográfica da listagem (o falso devolve as chaves
// ordenadas e o teste confere a ordenação antes de rodar a
// passagem) — 1) vinculada pendente da cobrança 1111..., 2) órfão
// da cobrança 2222..., removido sem bloqueio, 3) órfão da cobrança
// 3333..., cujo DELETE o falso segura por canal. Quando o sinal do
// DELETE bloqueado chega, a guarda já examinou (e travou, no código
// atual) as duas primeiras cobranças e já apagou o objeto da
// segunda; falta só liberar o canal para a terceira sair.
//
// Sincronização só por canais e prazos, sem sleep algum: o falso
// bloqueante sinaliza a entrada no DELETE e espera a liberação (ou o
// cancelamento do pedido); a passagem roda em goroutine com canal de
// resultado e contexto com prazo; toda espera tem timeout e a
// liberação é garantida por Cleanup, então nenhum caminho — nem o
// RED — deixa a goroutine nem o servidor HTTP presos.
//
// Nome e comando do teste (PostgreSQL real via
// SIENA_TEST_DATABASE_URL, como nos demais testes de banco do
// pacote; o S3 é só o falso HTTP local deste arquivo, nunca o
// bucket real):
//
//	go test ./internal/financeiro/ -run '^TestGuardaR2NaoMantemLocksDasCobrancasJaExaminadasDuranteDELETEBloqueado$' -count=1 -v
//	(a partir de api/, com SIENA_TEST_DATABASE_URL e
//	SIENA_EXIGIR_BANCO_TESTE=1 definidos no ambiente; a porta é a
//	publicada pelo compose para o PostgreSQL de teste.)

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

// falsoS3BloqueanteR2 envolve o falso S3 do R1 segurando, por canal,
// o DELETE de uma única chave: sinaliza em entrou quando esse DELETE
// chega e só o delega ao falso (que apaga o objeto e responde 204)
// depois da liberação, ou quando o pedido é cancelado pelo cliente.
// Todo o resto delega direto. O bloqueio não segura nenhum lock do
// falso, então listagens e os demais DELETEs seguem livres.
type falsoS3BloqueanteR2 struct {
	base           *falsoS3DaGuardaR1
	chaveBloqueada string
	entrou         chan struct{}
	liberar        chan struct{}
	liberarUmaVez  sync.Once
}

func novoFalsoS3BloqueanteR2(base *falsoS3DaGuardaR1, chaveBloqueada string) *falsoS3BloqueanteR2 {
	return &falsoS3BloqueanteR2{
		base:           base,
		chaveBloqueada: chaveBloqueada,
		entrou:         make(chan struct{}, 1),
		liberar:        make(chan struct{}),
	}
}

// liberarBloqueio solta o DELETE bloqueado, no máximo uma vez: é a
// liberação do caminho normal e também a rede de Cleanup de todo
// caminho de erro, para a passagem em goroutine nunca ficar presa
// no falso ao fim do teste.
func (f *falsoS3BloqueanteR2) liberarBloqueio() {
	f.liberarUmaVez.Do(func() { close(f.liberar) })
}

func (f *falsoS3BloqueanteR2) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	caminho := strings.TrimPrefix(r.URL.Path, "/")
	if r.Method == http.MethodDelete && caminho == "comprovantes/"+f.chaveBloqueada {
		select {
		case f.entrou <- struct{}{}:
		default:
		}
		select {
		case <-f.liberar:
		case <-r.Context().Done():
			// O cliente desistiu (prazo da passagem): nada
			// chega ao falso e a guarda recebe o cancelamento
			// do próprio pedido, sem objeto removido por aqui.
			return
		}
	}
	f.base.ServeHTTP(w, r)
}

// inserirCobrancaR2 grava uma cobrança de fixture já com o id pedido
// e o estado pedido: ids fixos e crescentes são o que torna a ordem
// lexicográfica das três chaves determinística, sem depender da
// ordem em que o banco geraria UUIDs novos.
func inserirCobrancaR2(t *testing.T, pool *pgxpool.Pool, cobrancaID, atletaID, status string) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
INSERT INTO charges (id, category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ($1::uuid, 'fem_base', $2::uuid, 'Mensalidade da guarda R2', 2590, CURRENT_DATE + 10, $3)`,
		cobrancaID, atletaID, status); err != nil {
		t.Fatalf("criar a cobrança %q da fixture R2: %v", cobrancaID, err)
	}
}

// tentarTravarCobrancaR2 é a prova de vida do lock, numa conexão
// separada da ocupada pela passagem da guarda: adquire uma conexão
// do pool, abre transação nela e tenta travar a cobrança com
// SELECT ... FOR UPDATE NOWAIT — a mesma trava que vincularEnvio
// disputa. Sucesso devolve o id travado e confirma a transação
// (liberando a linha em seguida); lock retido por outra transação
// devolve o erro do PostgreSQL na hora, sem esperar — hoje o
// 55P03 do achado R2.
func tentarTravarCobrancaR2(ctx context.Context, pool *pgxpool.Pool, cobrancaID string) (string, error) {
	ctxProva, cancelarProva := context.WithTimeout(ctx, 5*time.Second)
	defer cancelarProva()

	conexao, err := pool.Acquire(ctxProva)
	if err != nil {
		return "", err
	}
	defer conexao.Release()

	transacao, err := conexao.Begin(ctxProva)
	if err != nil {
		return "", err
	}
	// Rollback idempotente: depois do Commit apenas devolve
	// ErrTxClosed; no caminho do NOWAIT negado desfaz a transação da
	// prova antes de a conexão voltar ao pool.
	defer func() { _ = transacao.Rollback(ctxProva) }()

	var travadaID string
	if err := transacao.QueryRow(ctxProva, `
SELECT id::text
FROM charges
WHERE id = $1::uuid
FOR UPDATE NOWAIT`, cobrancaID).Scan(&travadaID); err != nil {
		return "", err
	}
	if err := transacao.Commit(ctxProva); err != nil {
		return "", err
	}
	return travadaID, nil
}

// resultadoDaGuardaR2 carrega o desfecho da passagem em goroutine
// pelo canal, sem tocar em t depois que ela termina.
type resultadoDaGuardaR2 struct {
	removidos int
	erro      error
}

// TestGuardaR2NaoMantemLocksDasCobrancasJaExaminadasDuranteDELETEBloqueado
// cobre o achado R2: com a guarda pausada no DELETE do terceiro
// objeto (canal no falso S3), as cobranças dos dois objetos já
// examinados — o vinculado ainda pendente e o órfão já removido —
// têm de estar livres para um FOR UPDATE NOWAIT em conexão
// separada. No código atual as duas provas falham com 55P03 (RED),
// porque os FOR UPDATE de confirmarAusenciaDeObjeto vivem na
// transação única até o commit do fim da passagem. Liberado o
// DELETE, a passagem remove exatamente os dois órfãos e preserva o
// vinculado pendente, a linha do envio e as três cobranças.
func TestGuardaR2NaoMantemLocksDasCobrancasJaExaminadasDuranteDELETEBloqueado(t *testing.T) {
	falsoBase := novoFalsoS3DaGuardaR1()

	// Cobranças em ordem lexicográfica crescente de id — e, portanto,
	// de chave (o prefixo é comum e o próximo segmento é o id):
	// vinculada (examinada, preservada), órfão removido nesta
	// passagem e órfão do DELETE bloqueado.
	const (
		cobrancaVinculadaID  = "11111111-1111-4111-8111-111111111111"
		cobrancaOrfaoID      = "22222222-2222-4222-8222-222222222222"
		cobrancaBloqueadaID  = "33333333-3333-4333-8333-333333333333"
		envioVinculadoID     = "55555555-5555-4555-8555-555555555555"
		envioOrfaoID         = "66666666-6666-4666-8666-666666666666"
		envioBloqueadoID     = "77777777-7777-4777-8777-777777777777"
	)
	chaveVinculada := "cobrancas/" + cobrancaVinculadaID + "/" + envioVinculadoID + ".pdf"
	chaveOrfao := "cobrancas/" + cobrancaOrfaoID + "/" + envioOrfaoID + ".pdf"
	chaveBloqueada := "cobrancas/" + cobrancaBloqueadaID + "/" + envioBloqueadoID + ".pdf"
	if chaves := []string{chaveVinculada, chaveOrfao, chaveBloqueada}; !slices.IsSorted(chaves) {
		t.Fatalf("a fixture R2 saiu da ordem lexicográfica da listagem: %v", chaves)
	}

	// O falso bloqueante envolve o R1 só para este teste, num
	// httptest.Server descartável: a liberação do DELETE é
	// garantida por Cleanup (registrada depois do Close do servidor,
	// roda antes dele na ordem LIFO dos Cleanups).
	bloqueio := novoFalsoS3BloqueanteR2(falsoBase, chaveBloqueada)
	servidorS3 := httptest.NewServer(bloqueio)
	t.Cleanup(servidorS3.Close)
	t.Cleanup(bloqueio.liberarBloqueio)

	a := novoAmbienteDoUploadReal(t)
	armazenamento, err := financeiro.NovoArmazenamento(financeiro.ConfiguracaoS3{
		Endpoint:     servidorS3.URL,
		Bucket:       financeiro.BucketDosComprovantes,
		ChaveAcesso:  "guarda-falso-r2",
		ChaveSecreta: "guarda-falso-r2-segredo",
	})
	if err != nil || armazenamento == nil {
		t.Fatalf("montar o armazenamento sobre o falso S3: armazenamento=%v erro=%v", armazenamento, err)
	}
	servico := financeiro.NovoServicoComArmazenamento(a.pool, nil, armazenamento)

	atleta := a.criarAtletaDoUploadReal(t, "guarda.r2.autora@siena.invalid")

	// Relógio determinístico da passagem, como no R1: o estado das
	// fixtures é absoluto, nunca o da máquina.
	agora := time.Date(2026, time.April, 2, 12, 0, 0, 0, time.UTC)
	antigo := agora.AddDate(0, 0, -200)

	// Cobrança 1 (1111...): envio vinculado ainda pendente, submetido
	// há 200 dias (>= 90) — a guarda examina, confirma o vínculo pela
	// releitura e preserva o objeto. Cobranças 2 e 3 nascem para os
	// dois órfãos canônicos antigos, cada um com a sua.
	inserirCobrancaR2(t, a.pool, cobrancaVinculadaID, atleta.ID, "receipt_under_review")
	inserirCobrancaR2(t, a.pool, cobrancaOrfaoID, atleta.ID, "open")
	inserirCobrancaR2(t, a.pool, cobrancaBloqueadaID, atleta.ID, "open")

	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO charge_receipts (id, charge_id, sender_id, object_key, submitted_at)
VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5)`,
		envioVinculadoID, cobrancaVinculadaID, atleta.ID, chaveVinculada, antigo); err != nil {
		t.Fatalf("vincular o envio pendente à cobrança 1111...: %v", err)
	}

	falsoBase.semearR1(chaveVinculada, []byte("%PDF-1.4 vinculado pendente"), antigo)
	falsoBase.semearR1(chaveOrfao, []byte("%PDF-1.4 órfão examinado"), agora.AddDate(0, 0, -91))
	falsoBase.semearR1(chaveBloqueada, []byte("%PDF-1.4 órfão do DELETE bloqueado"), agora.AddDate(0, 0, -91))

	// Retratos antes da passagem: a guarda só pode remover objetos,
	// nunca tocar em linha nem em cobrança.
	envioVinculadoAntes := lerEnvioDaGuarda(t, a.pool, envioVinculadoID)
	cobrancaVinculadaAntes := lerCobrancaDoVencimento(t, a.pool, cobrancaVinculadaID)
	cobrancaOrfaoAntes := lerCobrancaDoVencimento(t, a.pool, cobrancaOrfaoID)
	cobrancaBloqueadaAntes := lerCobrancaDoVencimento(t, a.pool, cobrancaBloqueadaID)

	// A passagem roda em goroutine porque ela vai pausar no DELETE
	// bloqueado: o canal de resultado e o contexto com prazo curto
	// (abaixo dos 30s internos da guarda) garantem que nenhum
	// caminho prende a goroutine nem depende de sleep.
	ctxPassagem, cancelarPassagem := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancelarPassagem()
	resultado := make(chan resultadoDaGuardaR2, 1)
	go func() {
		removidos, erro := servico.ProcessarGuardaDeComprovantes(ctxPassagem, agora)
		resultado <- resultadoDaGuardaR2{removidos: removidos, erro: erro}
	}()

	// Daqui em diante nada é Fatalf antes de liberar o DELETE e
	// colher o resultado: qualquer falha é Errorf, registra o RED e
	// o fluxo segue para a liberação garantida.
	var desfecho *resultadoDaGuardaR2
	pausada := false
	select {
	case <-bloqueio.entrou:
		pausada = true
	case fim := <-resultado:
		desfecho = &fim
		t.Errorf("a guarda terminou (removidos=%d erro=%v) sem pausar no DELETE bloqueado da chave %q; o cenário R2 não foi exercitado",
			fim.removidos, fim.erro, chaveBloqueada)
	case <-time.After(10 * time.Second):
		t.Errorf("a guarda não alcançou o DELETE bloqueado da chave %q em 10s", chaveBloqueada)
	}

	if pausada {
		// Com a guarda parada no terceiro DELETE, os dois primeiros
		// objetos já foram examinados: o órfão da cobrança 2222...
		// já saiu do falso, e o vinculado pendente segue presente.
		exigirObjetoR1(t, falsoBase, chaveOrfao, false, "órfão já removido com a guarda pausada")
		exigirObjetoR1(t, falsoBase, chaveVinculada, true, "vinculado pendente com a guarda pausada")

		// A prova do achado: as duas cobranças já examinadas têm de
		// estar livres para a trava de quem vincula, cancela ou
		// revisa — FOR UPDATE NOWAIT em conexão separada, na hora.
		examinadas := []struct {
			rotulo     string
			cobrancaID string
		}{
			{"cobrança do objeto vinculado pendente já examinado e preservado", cobrancaVinculadaID},
			{"cobrança do órfão já examinado e removido nesta passagem", cobrancaOrfaoID},
		}
		for _, examinada := range examinadas {
			travadaID, erroTrava := tentarTravarCobrancaR2(t.Context(), a.pool, examinada.cobrancaID)
			if erroTrava != nil {
				var erroPg *pgconn.PgError
				codigo := ""
				if errors.As(erroTrava, &erroPg) {
					codigo = erroPg.Code
				}
				t.Errorf("a guarda pausada no DELETE retém o lock da %s (%s): SELECT FOR UPDATE NOWAIT falhou com erro=%v código=%s; o lock tinha de estar livre",
					examinada.rotulo, examinada.cobrancaID, erroTrava, codigo)
				continue
			}
			if travadaID != examinada.cobrancaID {
				t.Errorf("a prova NOWAIT travou a cobrança %q, quer a própria %q", travadaID, examinada.cobrancaID)
			}
		}
	}

	// Libera o DELETE bloqueado e colhe a passagem, com o prazo do
	// contexto como rede final se ainda assim ela não terminar.
	bloqueio.liberarBloqueio()
	if desfecho == nil {
		select {
		case fim := <-resultado:
			desfecho = &fim
		case <-time.After(10 * time.Second):
			t.Errorf("a guarda não terminou em 10s depois da liberação do DELETE bloqueado")
			cancelarPassagem()
			select {
			case fim := <-resultado:
				desfecho = &fim
			case <-time.After(5 * time.Second):
				t.Errorf("a guarda continuou viva 5s após o cancelamento do contexto; goroutine abandonada à limpeza")
			}
		}
	}

	if desfecho != nil {
		if desfecho.erro != nil {
			t.Errorf("ProcessarGuardaDeComprovantes(%v) depois da liberação: erro=%v, quer nil", agora, desfecho.erro)
		}
		if desfecho.removidos != 2 {
			t.Errorf("a passagem removeu %d objeto(s), quer exatamente 2 (os dois órfãos canônicos antigos)", desfecho.removidos)
		}
	}

	// Estado final: vinculado preservado com tudo, órfãos removidos,
	// nenhuma linha nem cobrança movida pela passagem.
	exigirObjetoR1(t, falsoBase, chaveVinculada, true, "vinculado pendente ao fim da passagem")
	exigirObjetoR1(t, falsoBase, chaveOrfao, false, "órfão da cobrança 2222... ao fim da passagem")
	exigirObjetoR1(t, falsoBase, chaveBloqueada, false, "órfão do DELETE bloqueado ao fim da passagem")
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioVinculadoAntes)
	conferirCobrancaDoVencimento(t, cobrancaVinculadaAntes, lerCobrancaDoVencimento(t, a.pool, cobrancaVinculadaID), "receipt_under_review")
	conferirCobrancaDoVencimento(t, cobrancaOrfaoAntes, lerCobrancaDoVencimento(t, a.pool, cobrancaOrfaoID), "open")
	conferirCobrancaDoVencimento(t, cobrancaBloqueadaAntes, lerCobrancaDoVencimento(t, a.pool, cobrancaBloqueadaID), "open")
}

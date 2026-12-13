package financeiro_test

// Prova do processamento de vencimentos (change financeiro-pix, tarefa
// 2.11; cenário "Vencer sem perder a opção de enviar" e "Reclassificar
// um vencimento após recusa" do Requirement "Atraso, cancelamento e
// imutabilidade" da spec financeiro-pix, desenho D4). Este arquivo
// exercita o JOB de vencimento — que a spec não expõe por nenhuma rota
// HTTP pública ou administrativa — com relógio controlado e datas
// determinísticas, sobre o PostgreSQL descartável das fixtures de
// upload/revisão deste pacote (ambiente, contas, upload real e recusa
// real de 2.10 reaproveitados de upload_test.go e revisao_test.go).
//
// CONTRATO CONGELADO, esperado da implementação (2.12), derivação
// mínima a partir dos padrões existentes:
//
//   - O único símbolo novo exigido é um método do serviço financeiro,
//     no mesmo molde de ligas.Servico.EncerrarVencidas(ctx) (int, error)
//     chamado pelo ciclo periódico de main.go, com o relógio explícito
//     de treinos.ExecutorDeLembretes.ExecutarCiclo(ctx, agora):
//
//         func (s *Servico) ProcessarVencimentos(
//             ctx context.Context, agora time.Time) (int, error)
//
//     devolvendo quantas cobranças aquela passagem moveu de open para
//     overdue. Nenhum executor novo, nenhum endpoint de job e nenhum
//     construtor novo: a produção (2.12) chama
//     ProcessarVencimentos(ctx, time.Now().UTC()) na mesma passagem
//     periódica que já roda lembretes e etapas vencidas em
//     api/cmd/api/main.go. Um stub mínimo que devolvesse (0, nil) já
//     faria este pacote compilar e os testes abaixo falharem pelo
//     comportamento (contagem e estado), nunca por skip. Até lá o
//     símbolo não existe e ESTE pacote não compila: é o vermelho
//     esperado da metade vencimento. A outra metade (cancelamento,
//     api/internal/httpapi/cancelamento_test.go) não referencia este
//     símbolo, então os seus testes HTTP compilam e falham
//     isoladamente pela rota ausente (404), sem edição de produção.
//
//   - Semântica da passagem, tudo numa atualização condicional e
//     repetível: o dia civil de `agora` em America/Sao_Paulo (UTC-3,
//     sem horário de verão desde 2019; meia-noite do clube =
//     03:00:00Z) decide, e só passam para overdue as cobranças ainda
//     `open` cujo due_date civil é ESTRITAMENTE anterior a esse dia —
//     ou seja, o fim do dia do vencimento no fuso do clube. Cobrança
//     que vence hoje no fuso segue open até o dia seguinte começar;
//     cobrança em receipt_under_review, paid, cancelled ou já overdue
//     fica exatamente no estado, com ou sem o prazo passado.
//   - A transição não toca título, categoria, atleta, valor em
//     centavos nem vencimento (imutabilidade), não cria aviso em A21
//     (a spec não prevê aviso de atraso) e não altera envios nem
//     objetos guardados: o efeito durável é só o status persistido.
//   - Repetir a passagem — no mesmo instante, depois dele ou em
//     concorrência com outra — devolve 0 nas chamadas seguintes e
//     não move nada mais: cada cobrança vencida é contada exatamente
//     uma vez na soma das passagens.
//
// Os instantes são UTC imediatamente antes/depois da meia-noite do
// clube para um vencimento fixo em 2026-12-20: 2026-12-21T02:59:59Z
// ainda é 2026-12-20 23:59:59 em America/Sao_Paulo (o dia civil UTC já
// virou, o do clube não) e 2026-12-21T03:00:00Z é 2026-12-21 00:00:00
// no clube (o fim do dia do vencimento). Uma implementação pelo dia
// UTC transicionaria uma hora cedo demais e cai na primeira asserção.

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

// vencimentoDaFixtureDeVencimento é o vencimento civil fixo dos testes
// deste arquivo; tudo em volta dele é determinístico.
const vencimentoDaFixtureDeVencimento = "2026-12-20"

// Instantes UTC em volta da meia-noite de America/Sao_Paulo que abre
// 2026-12-21 (03:00:00Z). logoAntesDaMeiaNoiteDoClube ainda pertence
// ao dia do vencimento no fuso; exatamenteNaMeiaNoiteDoClube já é o
// dia seguinte; logoDepoisDaMeiaNoiteDoClube é uma hora depois disso.
var (
	logoAntesDaMeiaNoiteDoClube   = time.Date(2026, 12, 21, 2, 59, 59, 0, time.UTC)
	exatamenteNaMeiaNoiteDoClube = time.Date(2026, 12, 21, 3, 0, 0, 0, time.UTC)
	logoDepoisDaMeiaNoiteDoClube  = time.Date(2026, 12, 21, 4, 0, 0, 0, time.UTC)
)

// fusoDoClubeDoVencimento replica America/Sao_Paulo como UTC-3 fixo,
// mesmo molde de fusoDoClube nos testes de treinos: o Brasil não tem
// horário de verão desde 2019 e as datas aqui são posteriores a isso.
var fusoDoClubeDoVencimento = time.FixedZone("America/Sao_Paulo", -3*60*60)

// retratoDaCobrancaDoVencimento é a cobrança de fixture lida direto de
// charges, para comparar o antes/depois de cada passagem.
type retratoDaCobrancaDoVencimento struct {
	ID            string
	Categoria     string
	Titulo        string
	ValorCentavos int64
	Vencimento    string
	AtletaID      string
	Estado        string
}

// inserirCobrancaDoVencimento grava uma cobrança de fixture com
// título, valor, vencimento e estado exatos pedidos.
func inserirCobrancaDoVencimento(
	t *testing.T,
	pool *pgxpool.Pool,
	atletaID, categoria, titulo string,
	valorCentavos int64,
	vencimento, estado string,
) string {
	t.Helper()

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ($1, $2::uuid, $3, $4, $5::date, $6)
RETURNING id::text`, categoria, atletaID, titulo, valorCentavos, vencimento, estado).Scan(&id)
	if err != nil {
		t.Fatalf("criar a cobrança de fixture do vencimento: %v", err)
	}
	return id
}

// lerCobrancaDoVencimento retrata a cobrança direto do banco.
func lerCobrancaDoVencimento(t *testing.T, pool *pgxpool.Pool, cobrancaID string) retratoDaCobrancaDoVencimento {
	t.Helper()

	var retrato retratoDaCobrancaDoVencimento
	err := pool.QueryRow(t.Context(), `
SELECT id::text, category_id, title, amount_cents, due_date::text, athlete_id::text, status
FROM charges
WHERE id = $1::uuid`, cobrancaID).Scan(
		&retrato.ID, &retrato.Categoria, &retrato.Titulo, &retrato.ValorCentavos,
		&retrato.Vencimento, &retrato.AtletaID, &retrato.Estado)
	if err != nil {
		t.Fatalf("ler a cobrança %q do vencimento: %v", cobrancaID, err)
	}
	return retrato
}

// conferirCobrancaDoVencimento confere o retrato contra o esperado:
// dados fixos idênticos ao de antes (imutabilidade) e o estado pedido.
func conferirCobrancaDoVencimento(
	t *testing.T,
	antes, depois retratoDaCobrancaDoVencimento,
	estadoEsperado string,
) {
	t.Helper()

	if depois.Categoria != antes.Categoria || depois.Titulo != antes.Titulo ||
		depois.ValorCentavos != antes.ValorCentavos || depois.Vencimento != antes.Vencimento ||
		depois.AtletaID != antes.AtletaID || depois.ID != antes.ID {
		t.Errorf("a passagem do vencimento alterou dados fixos da cobrança %q:\nantes  = %+v\ndepois = %+v",
			antes.ID, antes, depois)
	}
	if depois.Estado != estadoEsperado {
		t.Errorf("estado da cobrança %q = %q, quer %q (antes: %+v)", depois.ID, depois.Estado, estadoEsperado, antes)
	}
}

// processarVencimentosDoVencimento roda uma passagem com o relógio
// controlado e devolve quantas cobranças ela moveu.
func processarVencimentosDoVencimento(
	t *testing.T,
	servico *financeiro.Servico,
	agora time.Time,
) int {
	t.Helper()

	movidas, err := servico.ProcessarVencimentos(t.Context(), agora)
	if err != nil {
		t.Fatalf("ProcessarVencimentos(%v): %v", agora, err)
	}
	return movidas
}

// contarAvisosDoVencimento conta as notificações persistidas: o
// processamento de vencimento não publica aviso nenhum.
func contarAvisosDoVencimento(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM notifications`).Scan(&total); err != nil {
		t.Fatalf("contar os avisos persistidos: %v", err)
	}
	return total
}

// conferirInstantesDaMeiaNoiteDoVencimento prova a aritmética dos
// fixtures: os três instantes UTC estão onde os nomes dizem no fuso
// do clube, para o vencimento fixo de 2026-12-20.
func conferirInstantesDaMeiaNoiteDoVencimento(t *testing.T) {
	t.Helper()

	casos := []struct {
		instante time.Time
		quer     string
	}{
		{logoAntesDaMeiaNoiteDoClube, "2026-12-20 23:59:59"},
		{exatamenteNaMeiaNoiteDoClube, "2026-12-21 00:00:00"},
		{logoDepoisDaMeiaNoiteDoClube, "2026-12-21 01:00:00"},
	}
	for _, caso := range casos {
		if obtido := caso.instante.In(fusoDoClubeDoVencimento).Format("2006-01-02 15:04:05"); obtido != caso.quer {
			t.Fatalf("o instante %v é %q em America/Sao_Paulo, quer %q", caso.instante, obtido, caso.quer)
		}
	}
}

// TestVencimentoTransicionaSomenteAposOFimDoDiaCivilNoFusoDoClube
// cobre "Vencer sem perder a opção de enviar" na metade do job: a
// cobrança open vence somente depois do fim do seu dia civil em
// America/Sao_Paulo (não na virada UTC, não no começo do dia do
// vencimento no clube), passa a overdue com valor e vencimento
// intactos, e em análise, paga, cancelada, já atrasada e com
// vencimento no dia corrente ficam exatamente onde estavam. Repetir
// a passagem no mesmo instante ou depois não move nem conta de novo.
func TestVencimentoTransicionaSomenteAposOFimDoDiaCivilNoFusoDoClube(t *testing.T) {
	conferirInstantesDaMeiaNoiteDoVencimento(t)
	a := novoAmbienteDoUploadReal(t)
	servico := financeiro.NovoServico(a.pool, nil)

	atleta := a.criarAtletaDoUploadReal(t, "vencimento.dia.civil.atleta@siena.invalid")

	vencidaOntem := inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base",
		"Venceu ontem no clube", 2590, vencimentoDaFixtureDeVencimento, "open")
	venceHoje := inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base",
		"Vence hoje no clube", 1234, "2026-12-21", "open")
	venceAmanha := inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base",
		"Vence amanhã no clube", 777, "2026-12-22", "open")
	jaAtrasada := inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base",
		"Já atrasada", 100, "2026-12-19", "overdue")
	emAnalise := inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base",
		"Em análise e vencida", 200, "2026-12-19", "receipt_under_review")
	paga := inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base",
		"Paga e vencida", 300, "2026-12-19", "paid")
	cancelada := inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base",
		"Cancelada e vencida", 400, "2026-12-19", "cancelled")

	ids := []string{vencidaOntem, venceHoje, venceAmanha, jaAtrasada, emAnalise, paga, cancelada}
	antes := make(map[string]retratoDaCobrancaDoVencimento, len(ids))
	for _, id := range ids {
		antes[id] = lerCobrancaDoVencimento(t, a.pool, id)
	}
	if total := contarAvisosDoVencimento(t, a.pool); total != 0 {
		t.Fatalf("a fixture nasceu com %d aviso(s), quer 0", total)
	}

	// 02:59:59Z: em UTC o dia já virou para 21, no clube ainda é o fim
	// do dia do vencimento. Nenhuma cobrança se move.
	if movidas := processarVencimentosDoVencimento(t, servico, logoAntesDaMeiaNoiteDoClube); movidas != 0 {
		t.Fatalf("a passagem antes da meia-noite do clube moveu %d cobrança(s), quer 0", movidas)
	}
	conferirCobrancaDoVencimento(t, antes[vencidaOntem], lerCobrancaDoVencimento(t, a.pool, vencidaOntem), "open")

	// 03:00:00Z: o dia civil do clube virou. Só a open vencida ontem
	// passa a overdue; a que vence hoje em SP continua open.
	if movidas := processarVencimentosDoVencimento(t, servico, exatamenteNaMeiaNoiteDoClube); movidas != 1 {
		t.Fatalf("a passagem na meia-noite do clube moveu %d cobrança(s), quer exatamente 1", movidas)
	}
	esperados := map[string]string{
		vencidaOntem: "overdue",
		venceHoje:    "open",
		venceAmanha:  "open",
		jaAtrasada:   "overdue",
		emAnalise:    "receipt_under_review",
		paga:         "paid",
		cancelada:    "cancelled",
	}
	for _, id := range ids {
		conferirCobrancaDoVencimento(t, antes[id], lerCobrancaDoVencimento(t, a.pool, id), esperados[id])
	}

	// Idempotência durável: repetir no mesmo instante e uma hora
	// depois devolve 0 e não move nada — inclusive a cobrança em
	// análise, que seguia vencida durante as passagens.
	estavel := make(map[string]retratoDaCobrancaDoVencimento, len(ids))
	for _, id := range ids {
		estavel[id] = lerCobrancaDoVencimento(t, a.pool, id)
	}
	for _, instante := range []time.Time{exatamenteNaMeiaNoiteDoClube, logoDepoisDaMeiaNoiteDoClube} {
		if movidas := processarVencimentosDoVencimento(t, servico, instante); movidas != 0 {
			t.Fatalf("a passagem repetida em %v moveu %d cobrança(s), quer 0 (idempotência)", instante, movidas)
		}
		for _, id := range ids {
			conferirCobrancaDoVencimento(t, estavel[id], lerCobrancaDoVencimento(t, a.pool, id), estavel[id].Estado)
		}
	}

	if total := contarAvisosDoVencimento(t, a.pool); total != 0 {
		t.Fatalf("o processamento de vencimentos publicou %d aviso(s), quer 0", total)
	}
}

// TestVencimentoConcorrenteContaCadaTransicaoUmaUnicaVez prova a
// idempotência sob concorrência de verdade: duas passagens disputam
// as mesmas cobranças vencidas ao mesmo tempo e a soma do que elas
// contam é exatamente o número de cobranças elegíveis — cada uma
// transiciona uma única vez, e o retrato final é o mesmo da passagem
// sequencial.
func TestVencimentoConcorrenteContaCadaTransicaoUmaUnicaVez(t *testing.T) {
	a := novoAmbienteDoUploadReal(t)
	servico := financeiro.NovoServico(a.pool, nil)

	atleta := a.criarAtletaDoUploadReal(t, "vencimento.concorrente.atleta@siena.invalid")

	vencidas := []string{
		inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base", "Concorrente um", 111, vencimentoDaFixtureDeVencimento, "open"),
		inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base", "Concorrente dois", 222, "2026-12-19", "open"),
		inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base", "Concorrente três", 333, "2026-12-18", "open"),
	}
	controle := inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base",
		"Vence no dia da passagem", 444, "2026-12-21", "open")
	emAnalise := inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base",
		"Em análise na disputa", 555, "2026-12-18", "receipt_under_review")

	antes := map[string]retratoDaCobrancaDoVencimento{
		controle:  lerCobrancaDoVencimento(t, a.pool, controle),
		emAnalise: lerCobrancaDoVencimento(t, a.pool, emAnalise),
	}
	for _, id := range vencidas {
		antes[id] = lerCobrancaDoVencimento(t, a.pool, id)
	}

	type resultado struct {
		movidas int
		erro    error
	}
	resultados := make(chan resultado, 2)
	prontos := make(chan struct{}, 2)
	inicio := make(chan struct{})
	var espera sync.WaitGroup
	espera.Add(2)
	for i := 0; i < 2; i++ {
		go func() {
			defer espera.Done()
			prontos <- struct{}{}
			<-inicio
			movidas, erro := servico.ProcessarVencimentos(context.Background(), logoDepoisDaMeiaNoiteDoClube)
			resultados <- resultado{movidas: movidas, erro: erro}
		}()
	}
	<-prontos
	<-prontos
	close(inicio)

	feito := make(chan struct{})
	go func() {
		espera.Wait()
		close(feito)
	}()
	select {
	case <-feito:
	case <-time.After(15 * time.Second):
		t.Fatal("as passagens concorrentes de vencimento não terminaram em 15s (provável deadlock)")
	}
	close(resultados)

	soma := 0
	for resultado := range resultados {
		if resultado.erro != nil {
			t.Fatalf("passagem concorrente de vencimento: %v", resultado.erro)
		}
		if resultado.movidas < 0 || resultado.movidas > len(vencidas) {
			t.Fatalf("passagem contou %d transição(ões), fora do intervalo possível [0,%d]", resultado.movidas, len(vencidas))
		}
		soma += resultado.movidas
	}
	if soma != len(vencidas) {
		t.Fatalf("as duas passagens juntas contaram %d transição(ões), quer %d (uma por cobrança vencida)", soma, len(vencidas))
	}

	for _, id := range vencidas {
		conferirCobrancaDoVencimento(t, antes[id], lerCobrancaDoVencimento(t, a.pool, id), "overdue")
	}
	conferirCobrancaDoVencimento(t, antes[controle], lerCobrancaDoVencimento(t, a.pool, controle), "open")
	conferirCobrancaDoVencimento(t, antes[emAnalise], lerCobrancaDoVencimento(t, a.pool, emAnalise), "receipt_under_review")

	if movidas := processarVencimentosDoVencimento(t, servico, logoDepoisDaMeiaNoiteDoClube); movidas != 0 {
		t.Fatalf("a passagem depois da disputa moveu %d cobrança(s), quer 0", movidas)
	}
}

// TestVencimentoAposRecusaRealReclassificaEPermiteReenvioNoSeaweedFSReal
// cobre "Reclassificar um vencimento após recusa" de ponta a ponta:
// sobe um comprovante real, recusa pela rota real de 2.10 (que devolve
// a cobrança a open), processa o vencimento — que só a reclassifica
// depois do fim do dia civil do clube — e reenvia um segundo arquivo
// real sobre a cobrança atrasada. Os dois objetos seguem no bucket
// com os seus bytes, a auditoria da recusa fica intacta e a nova
// análise não é tocada por outra passagem.
func TestVencimentoAposRecusaRealReclassificaEPermiteReenvioNoSeaweedFSReal(t *testing.T) {
	exigirSeaweedFSNoAr(t)
	a := novoAmbienteDoUploadReal(t)
	servico := financeiro.NovoServico(a.pool, nil)

	atleta := a.criarAtletaDoUploadReal(t, "vencimento.recusa.autora@siena.invalid")
	admin := criarContaDaRevisaoReal(t, a.pool, "vencimento.recusa.admin@siena.invalid", "admin", "active")
	definirEscopoDaRevisaoReal(t, a.pool, admin.ID, []string{"fem_base"})
	cookieAtleta := a.abrirSessao(t, atleta)
	cookieAdmin := a.abrirSessao(t, admin)

	cobrancaID := inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base",
		"Mensalidade da recusa vencida", 2590, vencimentoDaFixtureDeVencimento, "open")
	antesDosFixos := lerCobrancaDoVencimento(t, a.pool, cobrancaID)
	antesDoBucket := listarChavesDoSeaweed(t)

	pngAntigo := pngDoUploadReal(t, 0)
	status, corpo := a.enviarComprovanteReal(t, cobrancaID, cookieAtleta,
		"comprovante-antigo.png", "image/png", pngAntigo)
	exigirEnvioAceitoReal(t, status, corpo, cobrancaID)
	envioAntigoID := idDoEnvioDaRevisaoReal(t, corpo)
	novas := novasChavesDoSeaweed(antesDoBucket, listarChavesDoSeaweed(t))
	if len(novas) != 1 {
		t.Fatalf("o primeiro upload real criou %d objeto(s) novo(s), quer 1: %v", len(novas), novas)
	}
	chaveAntiga := novas[0]
	registrarLimpezaDoSeaweed(t, chaveAntiga)

	inicioRecusa := time.Now().UTC()
	statusRecusa, corpoRecusa := executarDecisaoDaRevisaoReal(t, a,
		caminhoRecusarDaRevisaoReal(cobrancaID, envioAntigoID), cookieAdmin)
	fimRecusa := time.Now().UTC()
	exigirDecisaoDaRevisaoReal(t, statusRecusa, corpoRecusa,
		cobrancaID, envioAntigoID, "fem_base", "open", "rejected", admin.ID, inicioRecusa, fimRecusa)
	conferirCobrancaDoVencimento(t, antesDosFixos, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "open")
	auditoriaDaRecusa := exigirAuditoriaDaRevisaoReal(t, a.pool, envioAntigoID, admin.ID, "rejected", inicioRecusa, fimRecusa)

	// No fim do dia do vencimento no clube a cobrança reaberta ainda
	// é open; virada a meia-noite, a passagem seguinte a reclassifica.
	if movidas := processarVencimentosDoVencimento(t, servico, logoAntesDaMeiaNoiteDoClube); movidas != 0 {
		t.Fatalf("a passagem antes da meia-noite do clube moveu %d cobrança(s), quer 0", movidas)
	}
	conferirCobrancaDoVencimento(t, antesDosFixos, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "open")

	if movidas := processarVencimentosDoVencimento(t, servico, exatamenteNaMeiaNoiteDoClube); movidas != 1 {
		t.Fatalf("a passagem depois da recusa moveu %d cobrança(s), quer 1 (a reclassificação)", movidas)
	}
	conferirCobrancaDoVencimento(t, antesDosFixos, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "overdue")
	if movidas := processarVencimentosDoVencimento(t, servico, exatamenteNaMeiaNoiteDoClube); movidas != 0 {
		t.Fatalf("a passagem repetida moveu %d cobrança(s), quer 0 (idempotência)", movidas)
	}

	// A cobrança atrasada aceita o reenvio real, com segundo objeto, e
	// a auditoria da recusa continua intacta no primeiro envio.
	listaAntesDoReenvio := listarChavesDoSeaweed(t)
	pngNovo := pngDoUploadReal(t, 200)
	status, corpo = a.enviarComprovanteReal(t, cobrancaID, cookieAtleta,
		"comprovante-novo.png", "image/png", pngNovo)
	exigirEnvioAceitoReal(t, status, corpo, cobrancaID)
	envioNovoID := idDoEnvioDaRevisaoReal(t, corpo)
	if envioNovoID == envioAntigoID {
		t.Fatalf("o reenvio reutilizou o id %q; cada envio tem o seu", envioNovoID)
	}
	novasDoReenvio := novasChavesDoSeaweed(listaAntesDoReenvio, listarChavesDoSeaweed(t))
	if len(novasDoReenvio) != 1 {
		t.Fatalf("o reenvio real criou %d objeto(s) novo(s), quer 1: %v", len(novasDoReenvio), novasDoReenvio)
	}
	chaveNova := novasDoReenvio[0]
	registrarLimpezaDoSeaweed(t, chaveNova)

	conferirCobrancaDoVencimento(t, antesDosFixos, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "receipt_under_review")
	depoisDaRecusa := lerAuditoriaDaRevisaoReal(t, a.pool, envioAntigoID)
	if depoisDaRecusa.RevisadoPor != auditoriaDaRecusa.RevisadoPor ||
		depoisDaRecusa.Resultado != auditoriaDaRecusa.Resultado ||
		depoisDaRecusa.RevisadoEm.Valid != auditoriaDaRecusa.RevisadoEm.Valid ||
		(depoisDaRecusa.RevisadoEm.Valid && !depoisDaRecusa.RevisadoEm.Time.Equal(auditoriaDaRecusa.RevisadoEm.Time)) {
		t.Fatalf("o reenvio alterou a auditoria da recusa: antes=%+v depois=%+v", auditoriaDaRecusa, depoisDaRecusa)
	}
	exigirEnvioPendenteDaRevisaoReal(t, a.pool, envioNovoID)

	// Em análise, nenhuma passagem posterior reclassifica a cobrança
	// — nem apaga os dois arquivos guardados.
	if movidas := processarVencimentosDoVencimento(t, servico, logoDepoisDaMeiaNoiteDoClube); movidas != 0 {
		t.Fatalf("a passagem com a cobrança em análise moveu %d cobrança(s), quer 0", movidas)
	}
	conferirCobrancaDoVencimento(t, antesDosFixos, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "receipt_under_review")
	if novasGerais := novasChavesDoSeaweed(antesDoBucket, listarChavesDoSeaweed(t)); len(novasGerais) != 2 {
		t.Fatalf("o bucket tem %d chave(s) novas do teste, quer as duas dos envios: %v", len(novasGerais), novasGerais)
	}
	exigirObjetoDoSeaweedComBytes(t, chaveAntiga, pngAntigo)
	exigirObjetoDoSeaweedComBytes(t, chaveNova, pngNovo)
}

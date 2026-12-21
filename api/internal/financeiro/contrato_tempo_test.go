//go:build contrato13

package financeiro_test

// Contrato 1.3 (cobertura-e2e-integral) — vencimento e guarda de
// comprovantes nas fronteiras exatas, com os relógios explícitos que
// ProcessarVencimentos(ctx, agora) e ProcessarGuardaDeComprovantes(ctx,
// agora) já aceitam. Congela para a 1.4, sem alterar as asserções depois:
//
//   - VENCIMENTO (dia civil de America/Sao_Paulo): uma cobrança open que
//     vence em 2027-03-10 segue open em 10/03 23:59:59 no clube (a
//     passagem devolve 0 e o estado persistido não muda) e vira overdue
//     exatamente em 11/03 00:00:00 no clube (2027-03-11T03:00:00Z) — ou
//     seja, a virada UTC (03:00Z do dia 10→11 UTC) NÃO é o limite; valor e
//     vencimento ficam intactos e repetir a passagem devolve 0.
//   - GUARDA (90 dias por envio, limite INCLUSIVO): um envio revisado
//     segue no bucket um segundo antes de enviado+90d (passagem devolve
//     0, bytes intactos) e sai exatamente em enviado+90d (passagem
//     devolve 1, objeto ausente no SeaweedFS real); a linha do envio e a
//     cobrança paga ficam byte a byte intactas, e repetir devolve 0.
//
// Seleção explícita (a suíte padrão, sem a tag, nem compila este arquivo):
//
//	go test -tags contrato13 ./internal/financeiro/ -run TestContrato13 -count=1 -v
//
// (a partir de api/, com SIENA_TEST_DATABASE_URL e o SeaweedFS local de
// verdade na porta dos testes de upload/guarda; reaproveita os ambientes e
// helpers de upload_test.go, vencimento_test.go, revisao_test.go e
// guarda_test.go deste pacote.)

import (
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

func TestContrato13VencimentoTransicionaNaMeiaNoiteDoClube(t *testing.T) {
	a := novoAmbienteDoUploadReal(t)
	servico := financeiro.NovoServico(a.pool, nil)
	atleta := a.criarAtletaDoUploadReal(t, "contrato13.vencimento@siena.invalid")

	const vencimento = "2027-03-10"
	cobrancaID := inserirCobrancaDoVencimento(t, a.pool, atleta.ID, "fem_base",
		"Cobrança do Contrato de Vencimento", 2590, vencimento, "open")
	antes := lerCobrancaDoVencimento(t, a.pool, cobrancaID)

	// 2027-03-10 23:59:59 em America/Sao_Paulo (UTC−03:00): o dia civil do
	// vencimento ainda não terminou no clube — nada transiciona.
	antesDaMeiaNoite := time.Date(2027, time.March, 11, 2, 59, 59, 0, time.UTC)
	if movidas := processarVencimentosDoVencimento(t, servico, antesDaMeiaNoite); movidas != 0 {
		t.Fatalf("a passagem um segundo antes da meia-noite do clube moveu %d, quer 0", movidas)
	}
	conferirCobrancaDoVencimento(t, antes, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "open")

	// Exatamente 2027-03-11 00:00:00 no clube: o fim do dia do vencimento
	// chegou — transiciona uma vez, com valor/vencimento intactos.
	naMeiaNoite := time.Date(2027, time.March, 11, 3, 0, 0, 0, time.UTC)
	if movidas := processarVencimentosDoVencimento(t, servico, naMeiaNoite); movidas != 1 {
		t.Fatalf("a passagem na meia-noite do clube moveu %d, quer exatamente 1", movidas)
	}
	depois := lerCobrancaDoVencimento(t, a.pool, cobrancaID)
	conferirCobrancaDoVencimento(t, antes, depois, "overdue")

	// Idempotência persistida: repetir no mesmo instante e uma hora
	// depois devolve 0 e não muda retrato algum.
	for _, instante := range []time.Time{naMeiaNoite, naMeiaNoite.Add(time.Hour)} {
		if movidas := processarVencimentosDoVencimento(t, servico, instante); movidas != 0 {
			t.Fatalf("a passagem repetida em %s moveu %d, quer 0", instante.Format(time.RFC3339), movidas)
		}
		conferirCobrancaDoVencimento(t, depois, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "overdue")
	}
}

func TestContrato13GuardaRemoveExatamenteAosNoventaDias(t *testing.T) {
	exigirSeaweedFSNoAr(t)
	a := novoAmbienteDoUploadReal(t)
	servico := novoServicoDaGuarda(t, a.pool)

	atleta := a.criarAtletaDoUploadReal(t, "contrato13.guarda.autora@siena.invalid")
	admin := criarContaDaRevisaoReal(t, a.pool, "contrato13.guarda.admin@siena.invalid", "admin", "active")
	definirEscopoDaRevisaoReal(t, a.pool, admin.ID, []string{"fem_base"})
	cookieAtleta := a.abrirSessao(t, atleta)
	cookieAdmin := a.abrirSessao(t, admin)

	cobrancaID := a.inserirCobrancaDoUploadReal(t, atleta.ID)
	antesDoBucket := listarChavesDoSeaweed(t)

	png := pngDoUploadReal(t, 7)
	status, corpo := a.enviarComprovanteReal(t, cobrancaID, cookieAtleta,
		"comprovante-contrato13.png", "image/png", png)
	exigirEnvioAceitoReal(t, status, corpo, cobrancaID)
	envioID := idDoEnvioDaRevisaoReal(t, corpo)
	novas := novasChavesDoSeaweed(antesDoBucket, listarChavesDoSeaweed(t))
	if len(novas) != 1 {
		t.Fatalf("o upload real do contrato13 criou %d objeto(s), quer 1: %v", len(novas), novas)
	}
	chave := novas[0]
	registrarLimpezaDoSeaweed(t, chave)

	// Confirmação pela rota real; depois, tempos determinísticos do
	// contrato (base partilhada com guarda_test.go): enviado na base,
	// revisado um dia depois.
	inicioConfirmacao := time.Now().UTC()
	statusDecisao, corpoDecisao := executarDecisaoDaRevisaoReal(t, a,
		caminhoConfirmarDaRevisaoReal(cobrancaID, envioID), cookieAdmin)
	fimConfirmacao := time.Now().UTC()
	exigirDecisaoDaRevisaoReal(t, statusDecisao, corpoDecisao,
		cobrancaID, envioID, "fem_base", "paid", "confirmed", admin.ID, inicioConfirmacao, fimConfirmacao)
	fixarTemposDoEnvioDaGuarda(t, a.pool, envioID,
		instanteBaseDaGuarda, diasDepoisDaBaseDaGuarda(1))

	envio := lerEnvioDaGuarda(t, a.pool, envioID)
	cobrancaPaga := lerCobrancaDoVencimento(t, a.pool, cobrancaID)
	conferirCobrancaDoVencimento(t, cobrancaPaga, cobrancaPaga, "paid")

	limite := diasDepoisDaBaseDaGuarda(90)

	// Um segundo antes dos 90 dias: nada sai (limite inclusivo ainda não
	// alcançado), bytes e linhas intactos.
	if removidos := executarPassagemDaGuarda(t, servico, limite.Add(-time.Second)); removidos != 0 {
		t.Fatalf("a passagem em enviado+90d−1s removeu %d, quer 0", removidos)
	}
	exigirObjetoDoSeaweedComBytes(t, chave, png)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envio)
	conferirCobrancaDoVencimento(t, cobrancaPaga, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "paid")

	// Exatamente aos 90 dias: sai exatamente este objeto; a auditoria do
	// envio e a cobrança paga permanecem intactas.
	if removidos := executarPassagemDaGuarda(t, servico, limite); removidos != 1 {
		t.Fatalf("a passagem em enviado+90d removeu %d, quer exatamente 1", removidos)
	}
	exigirObjetoDaGuardaAusenteDoSeaweed(t, chave)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envio)
	conferirCobrancaDoVencimento(t, cobrancaPaga, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "paid")

	// Repetir no mesmo instante: zero, sem erro e sem efeito novo.
	if removidos := executarPassagemDaGuarda(t, servico, limite); removidos != 0 {
		t.Fatalf("a passagem repetida em enviado+90d removeu %d, quer 0", removidos)
	}
	exigirObjetoDaGuardaAusenteDoSeaweed(t, chave)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envio)
	conferirCobrancaDoVencimento(t, cobrancaPaga, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "paid")
}

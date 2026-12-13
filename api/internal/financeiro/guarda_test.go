package financeiro_test

// Prova da guarda operacional de comprovantes (change financeiro-pix,
// tarefa 2.13; cenários "Expirar o arquivo sem apagar a revisão" e
// "Preservar arquivo que ainda aguarda revisão" do Requirement "Acesso
// e guarda de comprovantes" da spec, desenho D5). Este arquivo
// exercita a FRONTEIRA existente e o storage real — upload de 2.6 e
// revisão de 2.10 pela rota real, PostgreSQL descartável e SeaweedFS
// local de verdade (S3_ENDPOINT=http://127.0.0.1:8333, bucket
// comprovantes) — reaproveitando as fixtures dos irmãos deste pacote
// (ambiente, contas, upload real, decisão real, listagem/leitura
// assinada do bucket e retrato da cobrança de vencimento_test.go).
//
// CONTRATO CONGELADO, esperado da implementação (2.14), derivação
// mínima a partir dos padrões existentes:
//
//   - O único símbolo novo exigido é um método do serviço financeiro,
//     no mesmo molde de ProcessarVencimentos(ctx, agora) (int, error)
//     de 2.12, com o relógio explícito:
//
//         func (s *Servico) ProcessarGuardaDeComprovantes(
//             ctx context.Context, agora time.Time) (int, error)
//
//     devolvendo quantos objetos aquela passagem efetivamente removeu
//     do bucket comprovantes. Nenhum executor novo, nenhum endpoint e
//     nenhum construtor novo: os testes montam o serviço com
//     NovoServicoComArmazenamento sobre um Armazenamento real
//     (NovoArmazenamento com o contrato S3 já existente), e a produção
//     (2.14) chama o método na mesma passagem periódica de main.go que
//     já roda ProcessarVencimentos, com time.Now().UTC() e um serviço
//     financeiro montado com o armazenamento do bootstrap. Até lá o
//     símbolo não existe e ESTE pacote não compila — é o vermelho
//     esperado: sem stub de produção neste diff, o validador para na
//     primeira checagem de api (undefined:
//     ProcessarGuardaDeComprovantes). Funcionalmente, a suíte roda
//     depois que 2.14 criar o método: com PostgreSQL em
//     127.0.0.1:55436 (SIENA_TEST_DATABASE_URL), banco obrigatório
//     (SIENA_EXIGIR_BANCO_TESTE=1), GOFLAGS=-p=1 e SeaweedFS em 8333,
//     o validador completo ou, focado, go test
//     ./internal/financeiro/ -run TestGuarda -count=1 -v a partir de
//     api/ já com os envs definidos.
//
//   - Elegibilidade POR ENVIO (nunca pela cobrança como um todo):
//     um envio é elegível quando (a) tem pelo menos 90 dias completos
//     contados de charge_receipts.submitted_at até o `agora` explícito
//     — exatamente submitted_at + 90 dias já elegível, um segundo
//     antes ainda não — e (b) já foi revisado, isto é, reviewed_by,
//     reviewed_at e review_outcome preenchidos juntos (a coerência
//     que a migração de 2.10 garante). Cada reenvio tem o seu próprio
//     relógio: o envio antigo já revisado sai da guarda mesmo com um
//     reenvio recente em análise na mesma cobrança, e o reenvio só
//     sai aos seus próprios 90 dias.
//   - Pendente nunca sai: envio com os três campos de revisão NULL
//     (ainda em análise) é preservado intacto com qualquer idade —
//     a guarda de 90 dias se estende até a decisão administrativa.
//     Depois da decisão, se a idade já passou de 90 dias, o envio
//     fica elegível na passagem seguinte: o prazo NÃO recomeça em
//     reviewed_at.
//   - Efeito: só o objeto object_key daquele envio some do bucket
//     comprovantes no SeaweedFS real. A linha de charge_receipts
//     permanece inteira (id, cobrança, remetente, object_key,
//     submitted_at e reviewed_by/reviewed_at/review_outcome) e a
//     cobrança permanece inteira, inclusive o status: a passagem
//     não apaga histórico, não limpa auditoria e não move estado —
//     como em ProcessarVencimentos, toda a alteração durável além
//     da remoção é exatamente nenhuma. As asserções comparam o
//     retrato completo lido direto do PostgreSQL antes/depois.
//   - Repetível: rodar a passagem de novo (no mesmo instante ou
//     depois) não devolve erro, não conta de novo um objeto já
//     removido (a contagem é dos objetos efetivamente removidos
//     naquela passagem; sem coluna nova neste contrato — os alvos
//     de 2.14 são financeiro/ e main.go — a presença no bucket é o
//     estado observável) e mantém objeto ausente e histórico
//     intactos.
//
// TEMPO DETERMINÍSTICO: os envios nascem pelo upload real e as
// decisões pelas rotas reais de 2.10; em seguida, UPDATEs de fixture
// (o mesmo precedente de retroagirEnvioDoComprovante em 2.7) fixam
// submitted_at — e, nos envios já revisados, reviewed_at — em
// instantes UTC absolutos em volta da base 2026-01-01T12:00:00Z. A
// passagem recebe o `agora` explícito correspondente, nunca o relógio
// da máquina. Os objetos são PNGs reais no SeaweedFS local e toda
// chave criada é removida ao fim via Cleanup.

import (
	"database/sql"
	"net/http"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

// instanteBaseDaGuarda é a meia-noite-base UTC dos testes: o envio
// antigo nasce nela, o reenvio 80 dias depois e em análise fica
// preservado; todos os limites de 90 dias contam a partir daí.
var instanteBaseDaGuarda = time.Date(2026, time.January, 1, 12, 0, 0, 0, time.UTC)

// diasDepoisDaBaseDaGuarda devolve a base mais `dias` dias civis UTC.
func diasDepoisDaBaseDaGuarda(dias int) time.Time {
	return instanteBaseDaGuarda.AddDate(0, 0, dias)
}

// novoServicoDaGuarda monta o serviço financeiro com o armazenamento
// real do SeaweedFS local, pelo construtor existente de 2.6: é sobre
// este serviço que a passagem de guarda de 2.14 deve operar.
func novoServicoDaGuarda(t *testing.T, pool *pgxpool.Pool) *financeiro.Servico {
	t.Helper()

	armazenamento, err := financeiro.NovoArmazenamento(financeiro.ConfiguracaoS3{
		Endpoint:     endpointDoSeaweedFS,
		Bucket:       financeiro.BucketDosComprovantes,
		ChaveAcesso:  chaveDeTesteDoS3,
		ChaveSecreta: segredoDeTesteDoS3,
	})
	if err != nil || armazenamento == nil {
		t.Fatalf("montar o armazenamento real da guarda: armazenamento=%v erro=%v", armazenamento, err)
	}
	return financeiro.NovoServicoComArmazenamento(pool, nil, armazenamento)
}

// executarPassagemDaGuarda roda ProcessarGuardaDeComprovantes com o
// relógio determinístico pedido e devolve quantos objetos aquela
// passagem removeu.
func executarPassagemDaGuarda(t *testing.T, servico *financeiro.Servico, agora time.Time) int {
	t.Helper()

	removidos, err := servico.ProcessarGuardaDeComprovantes(t.Context(), agora)
	if err != nil {
		t.Fatalf("ProcessarGuardaDeComprovantes(%v): %v", agora, err)
	}
	return removidos
}

// retroagirEnvioDaGuarda fixa o submitted_at de um envio ainda
// pendente no instante determinístico pedido.
func retroagirEnvioDaGuarda(t *testing.T, pool *pgxpool.Pool, envioID string, submetidoEm time.Time) {
	t.Helper()

	tag, err := pool.Exec(t.Context(), `
UPDATE charge_receipts
SET submitted_at = $2
WHERE id = $1::uuid
  AND reviewed_by IS NULL
  AND reviewed_at IS NULL
  AND review_outcome IS NULL`, envioID, submetidoEm)
	if err != nil {
		t.Fatalf("retroagir o envio pendente %q: %v", envioID, err)
	}
	if tag.RowsAffected() != 1 {
		t.Fatalf("retroagir o envio pendente %q afetou %d linha(s), quer exatamente 1", envioID, tag.RowsAffected())
	}
}

// fixarTemposDoEnvioDaGuarda fixa submitted_at e reviewed_at de um
// envio já revisado pela rota real, mantendo autor e resultado que a
// decisão gravou.
func fixarTemposDoEnvioDaGuarda(t *testing.T, pool *pgxpool.Pool, envioID string, submetidoEm, revisadoEm time.Time) {
	t.Helper()

	tag, err := pool.Exec(t.Context(), `
UPDATE charge_receipts
SET submitted_at = $2, reviewed_at = $3
WHERE id = $1::uuid
  AND reviewed_by IS NOT NULL
  AND reviewed_at IS NOT NULL
  AND review_outcome IS NOT NULL`, envioID, submetidoEm, revisadoEm)
	if err != nil {
		t.Fatalf("fixar os tempos do envio revisado %q: %v", envioID, err)
	}
	if tag.RowsAffected() != 1 {
		t.Fatalf("fixar os tempos do envio revisado %q afetou %d linha(s), quer exatamente 1", envioID, tag.RowsAffected())
	}
}

// linhaDoEnvioDaGuarda é a linha completa de um envio em
// charge_receipts lida direto do banco: a guarda só pode remover o
// objeto, nunca tocar nestes metadados nem na auditoria.
type linhaDoEnvioDaGuarda struct {
	ID            string
	CobrancaID    string
	RemetenteID   string
	ChaveDoObjeto string
	SubmetidoEm   time.Time
	RevisadoPor   sql.NullString
	RevisadoEm    sql.NullTime
	Resultado     sql.NullString
}

// lerEnvioDaGuarda retrata a linha do envio direto de charge_receipts.
func lerEnvioDaGuarda(t *testing.T, pool *pgxpool.Pool, envioID string) linhaDoEnvioDaGuarda {
	t.Helper()

	var linha linhaDoEnvioDaGuarda
	err := pool.QueryRow(t.Context(), `
SELECT id::text, charge_id::text, sender_id::text, object_key,
       submitted_at, reviewed_by::text, reviewed_at, review_outcome
FROM charge_receipts
WHERE id = $1::uuid`, envioID).Scan(
		&linha.ID, &linha.CobrancaID, &linha.RemetenteID, &linha.ChaveDoObjeto,
		&linha.SubmetidoEm, &linha.RevisadoPor, &linha.RevisadoEm, &linha.Resultado)
	if err != nil {
		t.Fatalf("ler a linha do envio %q da guarda: %v", envioID, err)
	}
	return linha
}

// conferirEnvioDaGuarda exige a linha byte a byte igual à esperada:
// a remoção do objeto não apaga nem altera metadado algum do envio.
func conferirEnvioDaGuarda(t *testing.T, esperado, obtido linhaDoEnvioDaGuarda) {
	t.Helper()

	if obtido.ID != esperado.ID || obtido.CobrancaID != esperado.CobrancaID ||
		obtido.RemetenteID != esperado.RemetenteID || obtido.ChaveDoObjeto != esperado.ChaveDoObjeto ||
		!obtido.SubmetidoEm.Equal(esperado.SubmetidoEm) {
		t.Errorf("a guarda alterou os metadados do envio %q:\nesperado = %+v\nobtido   = %+v",
			esperado.ID, esperado, obtido)
	}
	if obtido.RevisadoPor != esperado.RevisadoPor || obtido.Resultado != esperado.Resultado ||
		obtido.RevisadoEm.Valid != esperado.RevisadoEm.Valid ||
		(obtido.RevisadoEm.Valid && !obtido.RevisadoEm.Time.Equal(esperado.RevisadoEm.Time)) {
		t.Errorf("a guarda alterou a auditoria do envio %q:\nesperado = %+v\nobtido   = %+v",
			esperado.ID, esperado, obtido)
	}
}

// exigirEnvioPreservadoDaGuarda confere que a linha persistida do
// envio segue exatamente como o retrato esperado, sem passar pela API.
func exigirEnvioPreservadoDaGuarda(t *testing.T, pool *pgxpool.Pool, esperado linhaDoEnvioDaGuarda) {
	t.Helper()

	conferirEnvioDaGuarda(t, esperado, lerEnvioDaGuarda(t, pool, esperado.ID))
}

// exigirObjetoDaGuardaAusenteDoSeaweed prova nos dois lados do
// SeaweedFS real que a chave saiu da guarda operacional: o GET
// assinado responde 404 e a chave não aparece na listagem do bucket.
func exigirObjetoDaGuardaAusenteDoSeaweed(t *testing.T, chave string) {
	t.Helper()

	status, corpo := executarS3Assinado(t, http.MethodGet, "/comprovantes/"+chave, nil)
	if status != http.StatusNotFound {
		t.Fatalf("leitura assinada do objeto removido %q = %d, quer 404 (corpo: %s)", chave, status, corpo)
	}
	for _, atual := range listarChavesDoSeaweed(t) {
		if atual == chave {
			t.Fatalf("o objeto removido %q voltou à listagem do bucket comprovantes", chave)
		}
	}
}

// TestGuardaRemovePorEnvioAosNoventaDiasEPreservaHistoricoNoSeaweedFSReal
// cobre "Expirar o arquivo sem apagar a revisão" com prazo por envio:
// o primeiro envio é recusado na base e o segundo, reenviado 80 dias
// depois, nasce com o seu próprio prazo. Um segundo antes dos 90 dias
// do antigo a passagem não remove nada; exatamente aos 90 dias remove
// só o objeto antigo — mesmo com o reenvio recente em análise — e a
// linha do antigo revisado, a do reenvio e a cobrança ficam intactos.
// Repetir a passagem devolve 0 sem erro. O reenvio, depois de
// confirmado, só sai aos seus próprios 90 dias (um segundo antes fica,
// exatamente neles sai), outra vez repetível e sem apagar histórico.
func TestGuardaRemovePorEnvioAosNoventaDiasEPreservaHistoricoNoSeaweedFSReal(t *testing.T) {
	exigirSeaweedFSNoAr(t)
	a := novoAmbienteDoUploadReal(t)
	servico := novoServicoDaGuarda(t, a.pool)

	atleta := a.criarAtletaDoUploadReal(t, "guarda.por.envio.autora@siena.invalid")
	admin := criarContaDaRevisaoReal(t, a.pool, "guarda.por.envio.admin@siena.invalid", "admin", "active")
	definirEscopoDaRevisaoReal(t, a.pool, admin.ID, []string{"fem_base"})
	cookieAtleta := a.abrirSessao(t, atleta)
	cookieAdmin := a.abrirSessao(t, admin)

	cobrancaID := a.inserirCobrancaDoUploadReal(t, atleta.ID)
	antesDoBucket := listarChavesDoSeaweed(t)

	// Primeiro envio real, recusado pela rota real: nasce revisado.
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
	statusDecisao, corpoDecisao := executarDecisaoDaRevisaoReal(t, a,
		caminhoRecusarDaRevisaoReal(cobrancaID, envioAntigoID), cookieAdmin)
	fimRecusa := time.Now().UTC()
	exigirDecisaoDaRevisaoReal(t, statusDecisao, corpoDecisao,
		cobrancaID, envioAntigoID, "fem_base", "open", "rejected", admin.ID, inicioRecusa, fimRecusa)

	// Reenvio real sobre a cobrança reaberta, ainda em análise.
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

	// Linha determinística: antigo submetido na base e revisado um dia
	// depois; reenvio submetido 80 dias depois, ainda pendente.
	fixarTemposDoEnvioDaGuarda(t, a.pool, envioAntigoID,
		instanteBaseDaGuarda, diasDepoisDaBaseDaGuarda(1))
	retroagirEnvioDaGuarda(t, a.pool, envioNovoID, diasDepoisDaBaseDaGuarda(80))

	envioAntigo := lerEnvioDaGuarda(t, a.pool, envioAntigoID)
	if !envioAntigo.SubmetidoEm.Equal(instanteBaseDaGuarda) ||
		!envioAntigo.RevisadoEm.Valid || !envioAntigo.RevisadoEm.Time.Equal(diasDepoisDaBaseDaGuarda(1)) {
		t.Fatalf("a fixture do envio antigo não ficou determinística: %+v", envioAntigo)
	}
	if !envioAntigo.RevisadoPor.Valid || envioAntigo.RevisadoPor.String != admin.ID ||
		!envioAntigo.Resultado.Valid || envioAntigo.Resultado.String != "rejected" {
		t.Fatalf("a recusa real do envio antigo não ficou gravada na fixture: %+v", envioAntigo)
	}
	envioNovoPendente := lerEnvioDaGuarda(t, a.pool, envioNovoID)
	if envioNovoPendente.RevisadoPor.Valid || envioNovoPendente.RevisadoEm.Valid || envioNovoPendente.Resultado.Valid {
		t.Fatalf("o reenvio deveria estar pendente na fixture: %+v", envioNovoPendente)
	}
	cobrancaEmAnalise := lerCobrancaDoVencimento(t, a.pool, cobrancaID)
	exigirObjetoDoSeaweedComBytes(t, chaveAntiga, pngAntigo)
	exigirObjetoDoSeaweedComBytes(t, chaveNova, pngNovo)

	// Um segundo antes dos 90 dias do envio antigo: nada sai — nem o
	// antigo (faltam um segundo), nem o reenvio (faltam 80 dias).
	limiteDoAntigo := diasDepoisDaBaseDaGuarda(90)
	if removidos := executarPassagemDaGuarda(t, servico, limiteDoAntigo.Add(-time.Second)); removidos != 0 {
		t.Fatalf("a passagem um segundo antes dos 90 dias do antigo removeu %d objeto(s), quer 0", removidos)
	}
	exigirObjetoDoSeaweedComBytes(t, chaveAntiga, pngAntigo)
	exigirObjetoDoSeaweedComBytes(t, chaveNova, pngNovo)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioAntigo)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioNovoPendente)
	conferirCobrancaDoVencimento(t, cobrancaEmAnalise, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "receipt_under_review")

	// Exatamente aos 90 dias do antigo: sai só o objeto dele, mesmo
	// com a cobrança em análise pelo reenvio recente. As duas linhas
	// e a cobrança ficam intactas, byte a byte.
	if removidos := executarPassagemDaGuarda(t, servico, limiteDoAntigo); removidos != 1 {
		t.Fatalf("a passagem aos 90 dias do antigo removeu %d objeto(s), quer exatamente 1 (só o antigo)", removidos)
	}
	exigirObjetoDaGuardaAusenteDoSeaweed(t, chaveAntiga)
	exigirObjetoDoSeaweedComBytes(t, chaveNova, pngNovo)
	if novas := novasChavesDoSeaweed(antesDoBucket, listarChavesDoSeaweed(t)); len(novas) != 1 || novas[0] != chaveNova {
		t.Fatalf("depois dos 90 dias do antigo o bucket tem de novo %v, quer só a chave do reenvio", novas)
	}
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioAntigo)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioNovoPendente)
	conferirCobrancaDoVencimento(t, cobrancaEmAnalise, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "receipt_under_review")

	// Exclusão repetível: a mesma passagem de novo não erra, não
	// conta de novo e não muda objeto nem histórico.
	if removidos := executarPassagemDaGuarda(t, servico, limiteDoAntigo); removidos != 0 {
		t.Fatalf("a passagem repetida aos 90 dias do antigo removeu %d objeto(s), quer 0", removidos)
	}
	exigirObjetoDaGuardaAusenteDoSeaweed(t, chaveAntiga)
	exigirObjetoDoSeaweedComBytes(t, chaveNova, pngNovo)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioAntigo)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioNovoPendente)
	conferirCobrancaDoVencimento(t, cobrancaEmAnalise, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "receipt_under_review")

	// O reenvio é confirmado pela rota real e a sua revisão é fixada
	// duas horas depois do seu envio determinístico.
	inicioConfirmacao := time.Now().UTC()
	statusDecisao, corpoDecisao = executarDecisaoDaRevisaoReal(t, a,
		caminhoConfirmarDaRevisaoReal(cobrancaID, envioNovoID), cookieAdmin)
	fimConfirmacao := time.Now().UTC()
	exigirDecisaoDaRevisaoReal(t, statusDecisao, corpoDecisao,
		cobrancaID, envioNovoID, "fem_base", "paid", "confirmed", admin.ID, inicioConfirmacao, fimConfirmacao)
	fixarTemposDoEnvioDaGuarda(t, a.pool, envioNovoID,
		diasDepoisDaBaseDaGuarda(80), diasDepoisDaBaseDaGuarda(80).Add(2*time.Hour))

	envioNovo := lerEnvioDaGuarda(t, a.pool, envioNovoID)
	if !envioNovo.RevisadoPor.Valid || envioNovo.RevisadoPor.String != admin.ID ||
		!envioNovo.Resultado.Valid || envioNovo.Resultado.String != "confirmed" {
		t.Fatalf("a confirmação real do reenvio não ficou gravada na fixture: %+v", envioNovo)
	}
	cobrancaPaga := lerCobrancaDoVencimento(t, a.pool, cobrancaID)
	conferirCobrancaDoVencimento(t, cobrancaEmAnalise, cobrancaPaga, "paid")
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioAntigo)

	// O reenvio só sai aos seus próprios 90 dias: um segundo antes
	// fica, exatamente neles sai. O antigo já removido continua
	// ausente e com a linha intacta durante todo o resto.
	limiteDoNovo := diasDepoisDaBaseDaGuarda(170)
	if removidos := executarPassagemDaGuarda(t, servico, limiteDoNovo.Add(-time.Second)); removidos != 0 {
		t.Fatalf("a passagem um segundo antes dos 90 dias do reenvio removeu %d objeto(s), quer 0", removidos)
	}
	exigirObjetoDoSeaweedComBytes(t, chaveNova, pngNovo)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioAntigo)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioNovo)
	conferirCobrancaDoVencimento(t, cobrancaPaga, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "paid")

	if removidos := executarPassagemDaGuarda(t, servico, limiteDoNovo); removidos != 1 {
		t.Fatalf("a passagem aos 90 dias do reenvio removeu %d objeto(s), quer exatamente 1", removidos)
	}
	exigirObjetoDaGuardaAusenteDoSeaweed(t, chaveAntiga)
	exigirObjetoDaGuardaAusenteDoSeaweed(t, chaveNova)
	if novas := novasChavesDoSeaweed(antesDoBucket, listarChavesDoSeaweed(t)); len(novas) != 0 {
		t.Fatalf("depois dos 90 dias dos dois envios o bucket ainda tem %v de novo, quer nenhum", novas)
	}
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioAntigo)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioNovo)
	conferirCobrancaDoVencimento(t, cobrancaPaga, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "paid")

	// Repetição final: sem erro, sem contagem nova, sem efeito.
	if removidos := executarPassagemDaGuarda(t, servico, limiteDoNovo); removidos != 0 {
		t.Fatalf("a passagem repetida aos 90 dias do reenvio removeu %d objeto(s), quer 0", removidos)
	}
	exigirObjetoDaGuardaAusenteDoSeaweed(t, chaveAntiga)
	exigirObjetoDaGuardaAusenteDoSeaweed(t, chaveNova)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioAntigo)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioNovo)
	conferirCobrancaDoVencimento(t, cobrancaPaga, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "paid")
}

// TestGuardaPreservaEnvioEmAnaliseAposNoventaDiasEAposDecisaoRemoveNoSeaweedFSReal
// cobre "Preservar arquivo que ainda aguarda revisão": um envio
// pendente passa dos 90 dias — e muito além — sem perder objeto,
// bytes, linha pendente nem o estado receipt_under_review. Confirmado
// pela rota real já com a idade vencida, ele fica elegível na
// passagem seguinte (o prazo não recomeça na decisão): o objeto sai,
// a auditoria da confirmação e a cobrança paga permanecem intactas
// e repetir a passagem devolve 0 sem erro.
func TestGuardaPreservaEnvioEmAnaliseAposNoventaDiasEAposDecisaoRemoveNoSeaweedFSReal(t *testing.T) {
	exigirSeaweedFSNoAr(t)
	a := novoAmbienteDoUploadReal(t)
	servico := novoServicoDaGuarda(t, a.pool)

	atleta := a.criarAtletaDoUploadReal(t, "guarda.analise.autora@siena.invalid")
	admin := criarContaDaRevisaoReal(t, a.pool, "guarda.analise.admin@siena.invalid", "admin", "active")
	definirEscopoDaRevisaoReal(t, a.pool, admin.ID, []string{"fem_base"})
	cookieAtleta := a.abrirSessao(t, atleta)
	cookieAdmin := a.abrirSessao(t, admin)

	cobrancaID := a.inserirCobrancaDoUploadReal(t, atleta.ID)
	antesDoBucket := listarChavesDoSeaweed(t)

	png := pngDoUploadReal(t, 0)
	status, corpo := a.enviarComprovanteReal(t, cobrancaID, cookieAtleta,
		"comprovante-em-analise.png", "image/png", png)
	exigirEnvioAceitoReal(t, status, corpo, cobrancaID)
	envioID := idDoEnvioDaRevisaoReal(t, corpo)
	novas := novasChavesDoSeaweed(antesDoBucket, listarChavesDoSeaweed(t))
	if len(novas) != 1 {
		t.Fatalf("o upload real criou %d objeto(s) novo(s), quer exatamente 1: %v", len(novas), novas)
	}
	chave := novas[0]
	registrarLimpezaDoSeaweed(t, chave)
	exigirObjetoDoSeaweedComBytes(t, chave, png)

	// O envio pendente nasce deterministicamente na base.
	retroagirEnvioDaGuarda(t, a.pool, envioID, instanteBaseDaGuarda)
	envioPendente := lerEnvioDaGuarda(t, a.pool, envioID)
	if !envioPendente.SubmetidoEm.Equal(instanteBaseDaGuarda) {
		t.Fatalf("a fixture do envio em análise não ficou determinística: %+v", envioPendente)
	}
	if envioPendente.RevisadoPor.Valid || envioPendente.RevisadoEm.Valid || envioPendente.Resultado.Valid {
		t.Fatalf("o envio em análise deveria estar pendente na fixture: %+v", envioPendente)
	}
	cobrancaEmAnalise := lerCobrancaDoVencimento(t, a.pool, cobrancaID)

	// Aos 90 dias e um ano depois ainda em análise: a passagem não
	// remove nada, o objeto segue legível byte a byte e nem linha
	// nem cobrança se movem.
	for _, instante := range []time.Time{diasDepoisDaBaseDaGuarda(90), diasDepoisDaBaseDaGuarda(365)} {
		if removidos := executarPassagemDaGuarda(t, servico, instante); removidos != 0 {
			t.Fatalf("a passagem em %v com o envio em análise removeu %d objeto(s), quer 0", instante, removidos)
		}
		exigirObjetoDoSeaweedComBytes(t, chave, png)
		if novas := novasChavesDoSeaweed(antesDoBucket, listarChavesDoSeaweed(t)); len(novas) != 1 || novas[0] != chave {
			t.Fatalf("o bucket tem %v de novo, quer só a chave do envio em análise", novas)
		}
		exigirEnvioPreservadoDaGuarda(t, a.pool, envioPendente)
		conferirCobrancaDoVencimento(t, cobrancaEmAnalise, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "receipt_under_review")
	}

	// A decisão administrativa acontece pela rota real; a sua
	// auditoria é então fixada no instante determinístico já para
	// além dos 90 dias, mantendo autor e resultado gravados.
	inicioDecisao := time.Now().UTC()
	statusDecisao, corpoDecisao := executarDecisaoDaRevisaoReal(t, a,
		caminhoConfirmarDaRevisaoReal(cobrancaID, envioID), cookieAdmin)
	fimDecisao := time.Now().UTC()
	exigirDecisaoDaRevisaoReal(t, statusDecisao, corpoDecisao,
		cobrancaID, envioID, "fem_base", "paid", "confirmed", admin.ID, inicioDecisao, fimDecisao)
	fixarTemposDoEnvioDaGuarda(t, a.pool, envioID,
		instanteBaseDaGuarda, diasDepoisDaBaseDaGuarda(365))

	envioDecidido := lerEnvioDaGuarda(t, a.pool, envioID)
	if !envioDecidido.RevisadoPor.Valid || envioDecidido.RevisadoPor.String != admin.ID ||
		!envioDecidido.Resultado.Valid || envioDecidido.Resultado.String != "confirmed" ||
		!envioDecidido.RevisadoEm.Valid || !envioDecidido.RevisadoEm.Time.Equal(diasDepoisDaBaseDaGuarda(365)) {
		t.Fatalf("a confirmação real não ficou gravada na fixture determinística: %+v", envioDecidido)
	}
	cobrancaPaga := lerCobrancaDoVencimento(t, a.pool, cobrancaID)
	conferirCobrancaDoVencimento(t, cobrancaEmAnalise, cobrancaPaga, "paid")

	// Decidido e já além dos 90 dias do envio: a passagem no mesmo
	// instante determinístico remove o objeto — o prazo não
	// recomeçou na decisão — preservando a linha e a cobrança.
	if removidos := executarPassagemDaGuarda(t, servico, diasDepoisDaBaseDaGuarda(365)); removidos != 1 {
		t.Fatalf("a passagem depois da decisão removeu %d objeto(s), quer exatamente 1", removidos)
	}
	exigirObjetoDaGuardaAusenteDoSeaweed(t, chave)
	if novas := novasChavesDoSeaweed(antesDoBucket, listarChavesDoSeaweed(t)); len(novas) != 0 {
		t.Fatalf("depois da remoção o bucket ainda tem %v de novo, quer nenhum", novas)
	}
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioDecidido)
	conferirCobrancaDoVencimento(t, cobrancaPaga, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "paid")

	// Repetível: a mesma passagem de novo não erra, não conta de
	// novo e mantém objeto ausente e histórico intactos.
	if removidos := executarPassagemDaGuarda(t, servico, diasDepoisDaBaseDaGuarda(365)); removidos != 0 {
		t.Fatalf("a passagem repetida depois da decisão removeu %d objeto(s), quer 0", removidos)
	}
	exigirObjetoDaGuardaAusenteDoSeaweed(t, chave)
	exigirEnvioPreservadoDaGuarda(t, a.pool, envioDecidido)
	conferirCobrancaDoVencimento(t, cobrancaPaga, lerCobrancaDoVencimento(t, a.pool, cobrancaID), "paid")
}

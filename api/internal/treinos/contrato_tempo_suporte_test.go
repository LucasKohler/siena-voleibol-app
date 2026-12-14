//go:build contrato13suporte

package treinos

// Contrato 1.3 (cobertura-e2e-integral) — SUPORTE PENDENTE da tarefa 1.4:
// o relógio do Servico de treinos. Hoje o serviço lê time.Now() direto na
// resposta (resposta.go), nas projeções de detalhe (consulta.go) e no
// disparo manual (lembretes.go), e o próximo treino usa o now() do
// PostgreSQL — nenhum desses pontos é controlável no ambiente E2E.
//
// SÍMBOLO MÍNIMO EXIGIDO DA 1.4 (derivação direta de ligas/agenda, que já
// o têm com exatamente esta forma):
//
//	func NovoServicoComRelogio(pool *pgxpool.Pool, relogio func() time.Time) *Servico
//
// com nil valendo time.Now, e o relógio governando Responder,
// DetalheDoAtleta, DetalheDoAdmin, Proximo e AgendarLembreteManual. Até lá
// este arquivo NÃO COMPILA (undefined: NovoServicoComRelogio) — é a falha
// inicial explícita no ponto de integração, separada da seleção baseline
// (tag contrato13) que já passa. A 1.4 deve passar estes casos sem alterar
// as asserções:
//
//	go test -tags contrato13suporte ./internal/treinos/ -run TestContrato13Suporte -count=1 -v
//
// (a partir de api/, com SIENA_TEST_DATABASE_URL; reaproveita o ambiente de
// lembretes_test.go deste pacote.)
//
// Semântica congelada (a mesma do detalhe puro já provado em
// resposta_test.go, agora com persistência): a resposta está aberta
// somente enquanto agora < início−3h — um segundo antes grava e persiste,
// no instante exato recusa com ErrPrazoEncerrado sem tocar o banco; o
// disparo manual segue a mesma fronteira (antes agenda uma vez e a
// repetição é ErrLembreteJaUsado; no limite é ErrPrazoEncerrado e nenhuma
// fase é persistida); o próximo treino é o primeiro com início
// estritamente depois de agora.

import (
	"errors"
	"testing"
	"time"
)

// versaoDaSessaoContrato13 lê a versão de sessão corrente de uma conta de
// teste (o Servico recebe usuário/versão como a camada HTTP injeta).
func versaoDaSessaoContrato13(t *testing.T, a *ambienteDeLembretes, usuarioID string) int {
	t.Helper()
	var versao int
	if err := a.pool.QueryRow(t.Context(),
		`SELECT session_version FROM users WHERE id = $1::uuid`, usuarioID).Scan(&versao); err != nil {
		t.Fatalf("ler a versão de sessão de %q: %v", usuarioID, err)
	}
	return versao
}

// presencaPersistidaContrato13 lê status/revisão da resposta direto do banco.
func presencaPersistidaContrato13(t *testing.T, a *ambienteDeLembretes, treinoID, atletaID string) (string, int) {
	t.Helper()
	var status string
	var revisao int
	err := a.pool.QueryRow(t.Context(), `
SELECT status, revision FROM training_attendance
WHERE training_id = $1::uuid AND athlete_id = $2::uuid`, treinoID, atletaID).Scan(&status, &revisao)
	if err != nil {
		t.Fatalf("ler a presença persistida: %v", err)
	}
	return status, revisao
}

func TestContrato13SuporteRelogioDoServicoDeTreinos(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	ctx := t.Context()

	inicio := time.Date(2027, time.March, 11, 19, 30, 0, 0, fusoDoClube)
	prazo := inicio.Add(-3 * time.Hour)

	agoraAtual := prazo.Add(-time.Second)
	servico := NovoServicoComRelogio(a.pool, func() time.Time { return agoraAtual })

	atleta := a.criarAtleta(t, "contrato13.suporte.atleta@siena.invalid", "fem_base", true)
	versaoAtleta := versaoDaSessaoContrato13(t, a, atleta)
	admin := a.criarUsuario(t, "contrato13.suporte.admin@siena.invalid", "admin", "active")
	versaoAdmin := versaoDaSessaoContrato13(t, a, admin)

	treino := a.criarTreino(t, "fem_base", inicio)
	treinoDoManual := a.criarTreino(t, "fem_base", inicio)
	treinoFuturo := a.criarTreino(t, "fem_base", inicio.Add(7*24*time.Hour))

	// ANTES (prazo−1s): as projeções dizem aberta, a resposta grava e
	// persiste, e a visão do admin concorda (totais sobre o mesmo banco).
	detalhe, err := servico.DetalheDoAtleta(ctx, atleta, versaoAtleta, treino)
	if err != nil {
		t.Fatalf("DetalheDoAtleta em prazo−1s: %v", err)
	}
	if !detalhe.RespostaAberta {
		t.Fatal("RespostaAberta em prazo−1s = false, quer true")
	}
	if !detalhe.PrazoResposta.Equal(prazo) {
		t.Errorf("PrazoResposta = %s, quer início−3h (%s)",
			detalhe.PrazoResposta.Format(time.RFC3339), prazo.Format(time.RFC3339))
	}

	um := 0
	resposta, err := servico.Responder(ctx, atleta, versaoAtleta, treino,
		PedidoDeResposta{Estado: "going", Revisao: &um})
	if err != nil {
		t.Fatalf("Responder em prazo−1s: %v", err)
	}
	if resposta.Estado != "going" || resposta.Revisao != 1 {
		t.Fatalf("resposta em prazo−1s = %+v, quer going/1", resposta)
	}
	if status, revisao := presencaPersistidaContrato13(t, a, treino, atleta); status != "going" || revisao != 1 {
		t.Fatalf("presença persistida = %s/%d, quer going/1", status, revisao)
	}

	detalheAdmin, err := servico.DetalheDoAdmin(ctx, admin, versaoAdmin, treino)
	if err != nil {
		t.Fatalf("DetalheDoAdmin em prazo−1s: %v", err)
	}
	if !detalheAdmin.RespostaAberta || detalheAdmin.Totais.Going != 1 {
		t.Fatalf("detalhe do admin em prazo−1s = aberta %v, totais %+v; quer true e going=1",
			detalheAdmin.RespostaAberta, detalheAdmin.Totais)
	}

	// DISPARO MANUAL antes do prazo: uma vaga só, persistida; repetir é
	// ErrLembreteJaUsado. (Pendente com opt-in e inscrição no treino.)
	pendente := a.criarAtleta(t, "contrato13.suporte.pendente@siena.invalid", "fem_base", true)
	a.criarInscricao(t, pendente)
	agendados, err := servico.AgendarLembreteManual(ctx, admin, versaoAdmin, treino, "fem_base")
	if err != nil {
		t.Fatalf("AgendarLembreteManual em prazo−1s: %v", err)
	}
	if agendados != 1 {
		t.Fatalf("AgendarLembreteManual em prazo−1s = %d atleta(s), quer 1", agendados)
	}
	if _, err := servico.AgendarLembreteManual(ctx, admin, versaoAdmin, treino, "fem_base"); !errors.Is(err, ErrLembreteJaUsado) {
		t.Fatalf("AgendarLembreteManual repetido: erro = %v, quer ErrLembreteJaUsado", err)
	}

	// NO LIMITE EXATO (agora == início−3h): exclusiva. Projeções fecham, a
	// gravação e o disparo manual recusam, e o banco fica como estava.
	agoraAtual = prazo
	detalhe, err = servico.DetalheDoAtleta(ctx, atleta, versaoAtleta, treino)
	if err != nil {
		t.Fatalf("DetalheDoAtleta no prazo exato: %v", err)
	}
	if detalhe.RespostaAberta {
		t.Fatal("RespostaAberta no prazo exato = true, quer false (limite exclusivo)")
	}
	if detalhe.Resposta.Estado != "going" || detalhe.Resposta.Revisao != 1 {
		t.Errorf("resposta projetada no prazo exato = %+v, quer a going/1 persistida", detalhe.Resposta)
	}

	um = 1
	if _, err := servico.Responder(ctx, atleta, versaoAtleta, treino,
		PedidoDeResposta{Estado: "absent", Revisao: &um, Motivo: "trabalho"}); !errors.Is(err, ErrPrazoEncerrado) {
		t.Fatalf("Responder no prazo exato: erro = %v, quer ErrPrazoEncerrado", err)
	}
	if status, revisao := presencaPersistidaContrato13(t, a, treino, atleta); status != "going" || revisao != 1 {
		t.Fatalf("presença após a recusa no limite = %s/%d, quer going/1 preservada", status, revisao)
	}

	if _, err := servico.AgendarLembreteManual(ctx, admin, versaoAdmin, treinoDoManual, "fem_base"); !errors.Is(err, ErrPrazoEncerrado) {
		t.Fatalf("AgendarLembreteManual no prazo exato: erro = %v, quer ErrPrazoEncerrado", err)
	}
	if fases := a.fasesDoTreino(t, treinoDoManual); len(fases) != 0 {
		t.Fatalf("fases persistidas do disparo recusado no limite = %v, quer nenhuma", fases)
	}

	// PRÓXIMO TREINO pelo mesmo relógio: estritamente depois de agora.
	inicioFuturo := inicio.Add(7 * 24 * time.Hour)
	agoraAtual = inicioFuturo.Add(-time.Second)
	proximo, err := servico.Proximo(ctx, atleta, versaoAtleta)
	if err != nil {
		t.Fatalf("Proximo em início−1s: %v", err)
	}
	if proximo == nil || proximo.ID != treinoFuturo {
		t.Fatalf("próximo em início−1s = %+v, quer o treino %q", proximo, treinoFuturo)
	}

	agoraAtual = inicioFuturo
	proximo, err = servico.Proximo(ctx, atleta, versaoAtleta)
	if err != nil {
		t.Fatalf("Proximo no início exato: %v", err)
	}
	if proximo != nil {
		t.Fatalf("próximo no início exato = %+v, quer nil (estritamente futuro)", proximo)
	}
}

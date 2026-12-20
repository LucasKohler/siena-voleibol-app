package treinos

// Testes congelados de integridade de treinos (tarefa 4.3).
//
// Cobrem os efeitos e as contagens depois de repetição, conflito e falha
// parcial para série semanal, resposta de presença e lembretes. Os casos de
// trava da conta nas escritas administrativas (Criar, Editar e lembrete
// manual) são reservados à tarefa 4.4: hoje a revalidação do admin lê users
// sem FOR SHARE, então a revogação concorrente confirma enquanto a escrita
// segue parada dentro da transação. O teste falha na asserção do lock, não
// em preparação: a mutação chega ao gatilho dentro da transação e a
// revogação é observada concluindo antes do commit.

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

func revisaoPtr43(valor int) *int {
	return &valor
}

func criarAdmin43(t *testing.T, a *ambienteDeLembretes, email string) (string, int) {
	t.Helper()
	id := a.criarUsuario(t, email, "admin", "active")
	return id, versaoDaConta43(t, a, id)
}

func versaoDaConta43(t *testing.T, a *ambienteDeLembretes, usuarioID string) int {
	t.Helper()
	var versao int
	if err := a.pool.QueryRow(t.Context(), `
SELECT session_version FROM users WHERE id = $1::uuid`, usuarioID).Scan(&versao); err != nil {
		t.Fatalf("ler a versão da conta %q: %v", usuarioID, err)
	}
	return versao
}

func escrita43(categoria, titulo, data, repetirAte, local string, revisao *int) Escrita {
	return Escrita{
		Categoria:  categoria,
		Titulo:     titulo,
		Data:       data,
		HoraInicio: "19:30",
		HoraFim:    "21:00",
		Local:      local,
		RepetirAte: repetirAte,
		Revisao:    revisao,
	}
}

func criarTreinoIntegridade43(t *testing.T, a *ambienteDeLembretes, categoria, titulo string, inicio time.Time) string {
	t.Helper()
	var id string
	if err := a.pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, location)
VALUES ($1, $2, $3, 'Ginásio 4.3')
RETURNING id::text`, categoria, titulo, inicio).Scan(&id); err != nil {
		t.Fatalf("criar o treino %q: %v", titulo, err)
	}
	return id
}

func instalarFalhaSegundaOcorrencia43(t *testing.T, a *ambienteDeLembretes) {
	t.Helper()
	if _, err := a.pool.Exec(t.Context(), `
CREATE OR REPLACE FUNCTION falha_segunda_ocorrencia_43() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.starts_at = '2030-09-12 22:30:00+00'::timestamptz THEN
    RAISE EXCEPTION 'falha sintética na segunda ocorrência da série';
  END IF;
  RETURN NEW;
END;
$$`); err != nil {
		t.Fatalf("criar a função da falha parcial: %v", err)
	}
	if _, err := a.pool.Exec(t.Context(), `
CREATE TRIGGER gatilho_falha_segunda_ocorrencia_43
BEFORE INSERT ON training_sessions
FOR EACH ROW EXECUTE FUNCTION falha_segunda_ocorrencia_43()`); err != nil {
		t.Fatalf("criar o gatilho da falha parcial: %v", err)
	}
	t.Cleanup(func() {
		_, _ = a.pool.Exec(context.Background(), `DROP TRIGGER IF EXISTS gatilho_falha_segunda_ocorrencia_43 ON training_sessions`)
		_, _ = a.pool.Exec(context.Background(), `DROP FUNCTION IF EXISTS falha_segunda_ocorrencia_43()`)
	})
}

func removerFalhaSegundaOcorrencia43(t *testing.T, a *ambienteDeLembretes) {
	t.Helper()
	if _, err := a.pool.Exec(t.Context(), `DROP TRIGGER IF EXISTS gatilho_falha_segunda_ocorrencia_43 ON training_sessions`); err != nil {
		t.Fatalf("remover o gatilho da falha parcial: %v", err)
	}
}

func instalarFalhaNaFilaDeLembretes43(t *testing.T, a *ambienteDeLembretes) {
	t.Helper()
	if _, err := a.pool.Exec(t.Context(), `
CREATE OR REPLACE FUNCTION falha_fila_lembretes_43() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'falha sintética na fila de lembretes';
END;
$$`); err != nil {
		t.Fatalf("criar a função da falha da fila: %v", err)
	}
	if _, err := a.pool.Exec(t.Context(), `
CREATE TRIGGER gatilho_falha_fila_lembretes_43
BEFORE INSERT ON push_deliveries
FOR EACH ROW EXECUTE FUNCTION falha_fila_lembretes_43()`); err != nil {
		t.Fatalf("criar o gatilho da falha da fila: %v", err)
	}
	t.Cleanup(func() {
		_, _ = a.pool.Exec(context.Background(), `DROP TRIGGER IF EXISTS gatilho_falha_fila_lembretes_43 ON push_deliveries`)
		_, _ = a.pool.Exec(context.Background(), `DROP FUNCTION IF EXISTS falha_fila_lembretes_43()`)
	})
}

func removerFalhaNaFilaDeLembretes43(t *testing.T, a *ambienteDeLembretes) {
	t.Helper()
	if _, err := a.pool.Exec(t.Context(), `DROP TRIGGER IF EXISTS gatilho_falha_fila_lembretes_43 ON push_deliveries`); err != nil {
		t.Fatalf("remover o gatilho da falha da fila: %v", err)
	}
}

// TestIntegridade43SerieAtomicaIdempotenteConflitoERollback prova que repetir
// a mesma chave devolve a série original sem novas linhas, reutilizar a chave
// com outro conteúdo conflita sem gravar, uma validação inválida não consome a
// chave e a falha entre ocorrências desfaz série e pedido inteiros, permitindo
// a retentativa exata com um único conjunto de linhas.
func TestIntegridade43SerieAtomicaIdempotenteConflitoERollback(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	adminID, versao := criarAdmin43(t, a, "integridade.serie.admin@siena.invalid")
	servico := NovoServicoComRelogio(a.pool, func() time.Time {
		return time.Date(2030, time.July, 1, 12, 0, 0, 0, time.UTC)
	})
	ctx := t.Context()

	totalSessoes := func() int {
		return a.contar(t, `SELECT count(*) FROM training_sessions`)
	}
	totalPedidos := func() int {
		return a.contar(t, `SELECT count(*) FROM training_creation_requests`)
	}

	titulo := "Série integridade 4.3"
	chave := "integridade-4.3-serie"
	pedido := escrita43("masc_comp", titulo, "2030-07-04", "2030-07-18", "Ginásio 4.3", nil)
	primeira, err := servico.Criar(ctx, adminID, versao, chave, pedido)
	if err != nil {
		t.Fatalf("Criar() primeira série: %v", err)
	}
	if len(primeira.Treinos) != 3 {
		t.Fatalf("sessões da série = %d, quer 3", len(primeira.Treinos))
	}
	idsPrimeira := map[string]struct{}{}
	for _, sessao := range primeira.Treinos {
		if sessao.Titulo != titulo || sessao.Categoria != "masc_comp" {
			t.Errorf("sessão da série = %+v, quer título %q em masc_comp", sessao, titulo)
		}
		idsPrimeira[sessao.ID] = struct{}{}
	}
	if len(idsPrimeira) != 3 {
		t.Errorf("IDs distintos da série = %d, quer 3", len(idsPrimeira))
	}
	if sessoes, pedidos := totalSessoes(), totalPedidos(); sessoes != 3 || pedidos != 1 {
		t.Errorf("após primeira série: sessões=%d pedidos=%d, quer 3/1", sessoes, pedidos)
	}

	repetida, err := servico.Criar(ctx, adminID, versao, chave, pedido)
	if err != nil {
		t.Fatalf("Criar() repetição exata: %v", err)
	}
	if len(repetida.Treinos) != 3 {
		t.Fatalf("sessões da repetição = %d, quer 3", len(repetida.Treinos))
	}
	for _, sessao := range repetida.Treinos {
		if _, ok := idsPrimeira[sessao.ID]; !ok {
			t.Errorf("repetição devolveu sessão nova %q; quer somente as 3 originais", sessao.ID)
		}
	}
	if sessoes, pedidos := totalSessoes(), totalPedidos(); sessoes != 3 || pedidos != 1 {
		t.Errorf("após repetição exata: sessões=%d pedidos=%d, quer 3/1", sessoes, pedidos)
	}

	comOutroConteudo := pedido
	comOutroConteudo.Local = "Outro local 4.3"
	if _, err := servico.Criar(ctx, adminID, versao, chave, comOutroConteudo); !errors.Is(err, ErrConflitoIdempotencia) {
		t.Errorf("Criar() mesma chave com outro conteúdo: erro = %v, quer ErrConflitoIdempotencia", err)
	}
	if sessoes, pedidos := totalSessoes(), totalPedidos(); sessoes != 3 || pedidos != 1 {
		t.Errorf("após conflito de chave: sessões=%d pedidos=%d, quer 3/1", sessoes, pedidos)
	}
	var localGravado string
	if err := a.pool.QueryRow(ctx, `SELECT location FROM training_sessions WHERE id = $1::uuid`, primeira.Treinos[0].ID).Scan(&localGravado); err != nil {
		t.Fatalf("ler o local da primeira sessão: %v", err)
	}
	if localGravado != "Ginásio 4.3" {
		t.Errorf("local após conflito = %q, quer %q", localGravado, "Ginásio 4.3")
	}

	chaveInvalida := "integridade-4.3-invalida"
	invalido := escrita43("masc_comp", "Série inválida 4.3", "2030-08-01", "2030-07-31", "Ginásio 4.3", nil)
	if _, err := servico.Criar(ctx, adminID, versao, chaveInvalida, invalido); !errors.Is(err, ErrValidacao) {
		t.Errorf("Criar() limite inválido: erro = %v, quer ErrValidacao", err)
	}
	if sessoes, pedidos := totalSessoes(), totalPedidos(); sessoes != 3 || pedidos != 1 {
		t.Errorf("após limite inválido: sessões=%d pedidos=%d, quer 3/1", sessoes, pedidos)
	}
	if ocupada := a.contar(t, `SELECT count(*) FROM training_creation_requests WHERE idempotency_key = $1`, chaveInvalida); ocupada != 0 {
		t.Errorf("pedidos gravados para a chave inválida = %d, quer 0 (a validação não pode consumir a chave)", ocupada)
	}

	validoComMesmaChave := escrita43("masc_comp", "Série retomada 4.3", "2030-08-01", "2030-08-08", "Ginásio 4.3", nil)
	segunda, err := servico.Criar(ctx, adminID, versao, chaveInvalida, validoComMesmaChave)
	if err != nil {
		t.Fatalf("Criar() série válida com a chave antes inválida: %v", err)
	}
	if len(segunda.Treinos) != 2 {
		t.Fatalf("sessões da série retomada = %d, quer 2", len(segunda.Treinos))
	}
	if sessoes, pedidos := totalSessoes(), totalPedidos(); sessoes != 5 || pedidos != 2 {
		t.Errorf("após reutilizar a chave válida: sessões=%d pedidos=%d, quer 5/2", sessoes, pedidos)
	}
	repetidaSegunda, err := servico.Criar(ctx, adminID, versao, chaveInvalida, validoComMesmaChave)
	if err != nil {
		t.Fatalf("Criar() repetição da série retomada: %v", err)
	}
	if len(repetidaSegunda.Treinos) != 2 ||
		(repetidaSegunda.Treinos[0].ID != segunda.Treinos[0].ID && repetidaSegunda.Treinos[0].ID != segunda.Treinos[1].ID) {
		t.Errorf("repetição da série retomada = %+v, quer as 2 sessões originais", repetidaSegunda.Treinos)
	}
	if sessoes, pedidos := totalSessoes(), totalPedidos(); sessoes != 5 || pedidos != 2 {
		t.Errorf("após repetição da série retomada: sessões=%d pedidos=%d, quer 5/2", sessoes, pedidos)
	}

	chaveFalha := "integridade-4.3-falha"
	pedidoFalha := escrita43("masc_comp", "Série com falha 4.3", "2030-09-05", "2030-09-19", "Ginásio 4.3", nil)
	instalarFalhaSegundaOcorrencia43(t, a)
	if _, err := servico.Criar(ctx, adminID, versao, chaveFalha, pedidoFalha); err == nil {
		t.Fatal("Criar() com falha sintética na segunda ocorrência: erro = nil, quer falha da transação")
	}
	if sessoes, pedidos := totalSessoes(), totalPedidos(); sessoes != 5 || pedidos != 2 {
		t.Errorf("após falha parcial: sessões=%d pedidos=%d, quer 5/2 (nada da série falha pode ficar)", sessoes, pedidos)
	}
	if restos := a.contar(t, `SELECT count(*) FROM training_sessions WHERE title = $1`, "Série com falha 4.3"); restos != 0 {
		t.Errorf("sessões restantes da série falha = %d, quer 0", restos)
	}
	if pedidosFalha := a.contar(t, `SELECT count(*) FROM training_creation_requests WHERE idempotency_key = $1`, chaveFalha); pedidosFalha != 0 {
		t.Errorf("pedido restante da série falha = %d, quer 0", pedidosFalha)
	}
	removerFalhaSegundaOcorrencia43(t, a)

	terceira, err := servico.Criar(ctx, adminID, versao, chaveFalha, pedidoFalha)
	if err != nil {
		t.Fatalf("Criar() retentativa após remover a falha: %v", err)
	}
	if len(terceira.Treinos) != 3 {
		t.Fatalf("sessões da retentativa = %d, quer 3", len(terceira.Treinos))
	}
	if sessoes, pedidos := totalSessoes(), totalPedidos(); sessoes != 8 || pedidos != 3 {
		t.Errorf("após retentativa: sessões=%d pedidos=%d, quer 8/3", sessoes, pedidos)
	}
	repetidaTerceira, err := servico.Criar(ctx, adminID, versao, chaveFalha, pedidoFalha)
	if err != nil {
		t.Fatalf("Criar() repetição após retentativa: %v", err)
	}
	if len(repetidaTerceira.Treinos) != 3 {
		t.Fatalf("sessões da repetição final = %d, quer 3", len(repetidaTerceira.Treinos))
	}
	idsTerceira := map[string]struct{}{}
	for _, sessao := range terceira.Treinos {
		idsTerceira[sessao.ID] = struct{}{}
	}
	for _, sessao := range repetidaTerceira.Treinos {
		if _, ok := idsTerceira[sessao.ID]; !ok {
			t.Errorf("repetição final devolveu sessão nova %q; quer somente as 3 retentadas", sessao.ID)
		}
	}
	if sessoes, pedidos := totalSessoes(), totalPedidos(); sessoes != 8 || pedidos != 3 {
		t.Errorf("após repetição final: sessões=%d pedidos=%d, quer 8/3", sessoes, pedidos)
	}
}

// TestIntegridade43RespostaDisputaRevisaoPrazoEAutorizacao fixa a disputa
// pela mesma revisão (um vencedor), a repetição do perdedor sem sobrescrever
// a resposta, a troca válida incrementando a revisão sobre a única linha, o
// prazo exato recusando sem gravar e a autorização por papel, categoria e
// versão de sessão.
func TestIntegridade43RespostaDisputaRevisaoPrazoEAutorizacao(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	adminID, versaoAdmin := criarAdmin43(t, a, "integridade.resposta.admin@siena.invalid")
	atletaID := a.criarAtleta(t, "integridade.resposta.atleta@siena.invalid", "masc_comp", false)
	versaoAtleta := versaoDaConta43(t, a, atletaID)
	outraCategoriaID := a.criarAtleta(t, "integridade.resposta.outra@siena.invalid", "fem_comp", false)
	versaoOutra := versaoDaConta43(t, a, outraCategoriaID)

	inicio := time.Date(2030, time.October, 10, 22, 30, 0, 0, time.UTC)
	var mu sync.Mutex
	agora := inicio.Add(-4 * time.Hour)
	servico := NovoServicoComRelogio(a.pool, func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return agora
	})
	ctx := t.Context()
	treinoID := criarTreinoIntegridade43(t, a, "masc_comp", "Treino resposta 4.3", inicio)

	type resultadoResposta43 struct {
		rotulo   string
		resposta RespostaDoAtleta
		err      error
	}
	disparar := make(chan struct{})
	resultados := make(chan resultadoResposta43, 2)
	var espera sync.WaitGroup
	for _, caso := range []struct {
		rotulo string
		pedido PedidoDeResposta
	}{
		{"going", PedidoDeResposta{Estado: "going", Revisao: revisaoPtr43(0)}},
		{"absent", PedidoDeResposta{Estado: "absent", Revisao: revisaoPtr43(0), Motivo: "estudos"}},
	} {
		caso := caso
		espera.Add(1)
		go func() {
			defer espera.Done()
			<-disparar
			resposta, err := servico.Responder(ctx, atletaID, versaoAtleta, treinoID, caso.pedido)
			resultados <- resultadoResposta43{rotulo: caso.rotulo, resposta: resposta, err: err}
		}()
	}
	close(disparar)
	espera.Wait()
	close(resultados)

	var vencedor resultadoResposta43
	perdedores := 0
	for resultado := range resultados {
		if resultado.err == nil {
			vencedor = resultado
			continue
		}
		if !errors.Is(resultado.err, ErrConflitoRevisao) {
			t.Errorf("resposta concorrente perdedora (%s): erro = %v, quer ErrConflitoRevisao", resultado.rotulo, resultado.err)
		}
		perdedores++
	}
	if vencedor.rotulo == "" || perdedores != 1 {
		t.Fatalf("disputa de resposta: vencedor=%q perdedores=%d, quer exatamente 1 vencedor e 1 conflito", vencedor.rotulo, perdedores)
	}
	if vencedor.resposta.Revisao != 1 {
		t.Errorf("revisão do vencedor = %d, quer 1", vencedor.resposta.Revisao)
	}

	lerResposta := func() (estado, motivo, observacao string, revisao int) {
		t.Helper()
		if err := a.pool.QueryRow(ctx, `
SELECT status, COALESCE(reason, ''), COALESCE(note, ''), revision
FROM training_attendance
WHERE training_id = $1::uuid AND athlete_id = $2::uuid`, treinoID, atletaID).Scan(&estado, &motivo, &observacao, &revisao); err != nil {
			t.Fatalf("ler a resposta gravada: %v", err)
		}
		return estado, motivo, observacao, revisao
	}
	estado, motivo, observacao, revisao := lerResposta()
	if revisao != 1 || estado != vencedor.resposta.Estado {
		t.Errorf("resposta após disputa = %s/%d, quer %s/1", estado, revisao, vencedor.resposta.Estado)
	}
	if vencedor.rotulo == "absent" {
		if estado != "absent" || motivo != "studies" || observacao != "" {
			t.Errorf("resposta ausente vencedora no banco = %s/%q/%q, quer absent/studies/vazio", estado, motivo, observacao)
		}
	} else if estado != "going" || motivo != "" || observacao != "" {
		t.Errorf("resposta confirmada vencedora no banco = %s/%q/%q, quer going/vazio/vazio", estado, motivo, observacao)
	}
	if linhas := a.contar(t, `SELECT count(*) FROM training_attendance WHERE training_id = $1::uuid AND athlete_id = $2::uuid`, treinoID, atletaID); linhas != 1 {
		t.Errorf("linhas de resposta após disputa = %d, quer 1", linhas)
	}

	var pedidoPerdedor PedidoDeResposta
	if vencedor.rotulo == "going" {
		pedidoPerdedor = PedidoDeResposta{Estado: "absent", Revisao: revisaoPtr43(0), Motivo: "estudos"}
	} else {
		pedidoPerdedor = PedidoDeResposta{Estado: "going", Revisao: revisaoPtr43(0)}
	}
	if _, err := servico.Responder(ctx, atletaID, versaoAtleta, treinoID, pedidoPerdedor); !errors.Is(err, ErrConflitoRevisao) {
		t.Errorf("repetição do pedido perdedor: erro = %v, quer ErrConflitoRevisao", err)
	}
	estadoDepois, motivoDepois, _, revisaoDepois := lerResposta()
	if revisaoDepois != 1 || estadoDepois != estado || motivoDepois != motivo {
		t.Errorf("resposta após repetição perdedora = %s/%q/%d, quer preservada %s/%q/1", estadoDepois, motivoDepois, revisaoDepois, estado, motivo)
	}

	var pedidoDeTroca PedidoDeResposta
	if estado == "going" {
		pedidoDeTroca = PedidoDeResposta{Estado: "absent", Revisao: revisaoPtr43(1), Motivo: "estudos", Observacao: "Troca válida 4.3"}
	} else {
		pedidoDeTroca = PedidoDeResposta{Estado: "going", Revisao: revisaoPtr43(1)}
	}
	trocada, err := servico.Responder(ctx, atletaID, versaoAtleta, treinoID, pedidoDeTroca)
	if err != nil {
		t.Fatalf("Responder() troca com revisão 1: %v", err)
	}
	if trocada.Revisao != 2 || trocada.Estado != pedidoDeTroca.Estado {
		t.Errorf("troca = %s/%d, quer %s/2", trocada.Estado, trocada.Revisao, pedidoDeTroca.Estado)
	}
	estadoFinal, motivoFinal, observacaoFinal, revisaoFinal := lerResposta()
	if revisaoFinal != 2 || estadoFinal != pedidoDeTroca.Estado {
		t.Errorf("banco após troca = %s/%d, quer %s/2", estadoFinal, revisaoFinal, pedidoDeTroca.Estado)
	}
	if estadoFinal == "absent" && (motivoFinal != "studies" || observacaoFinal != "Troca válida 4.3") {
		t.Errorf("justificativa após troca = %q/%q, quer studies/Troca válida 4.3", motivoFinal, observacaoFinal)
	}
	if linhas := a.contar(t, `SELECT count(*) FROM training_attendance WHERE training_id = $1::uuid AND athlete_id = $2::uuid`, treinoID, atletaID); linhas != 1 {
		t.Errorf("linhas de resposta após troca = %d, quer 1", linhas)
	}

	pedidoValido := PedidoDeResposta{Estado: "going", Revisao: revisaoPtr43(2)}
	if _, err := servico.Responder(ctx, outraCategoriaID, versaoOutra, treinoID, pedidoValido); !errors.Is(err, ErrNaoEncontrado) {
		t.Errorf("resposta de atleta de outra categoria: erro = %v, quer ErrNaoEncontrado", err)
	}
	if _, err := servico.Responder(ctx, adminID, versaoAdmin, treinoID, pedidoValido); !errors.Is(err, ErrPapelNaoAutorizado) {
		t.Errorf("resposta por admin: erro = %v, quer ErrPapelNaoAutorizado", err)
	}
	if _, err := servico.Responder(ctx, atletaID, versaoAtleta+1, treinoID, pedidoValido); !errors.Is(err, ErrSessaoRevogada) {
		t.Errorf("resposta com sessão revogada: erro = %v, quer ErrSessaoRevogada", err)
	}
	if total := a.contar(t, `SELECT count(*) FROM training_attendance WHERE training_id = $1::uuid`, treinoID); total != 1 {
		t.Errorf("respostas após tentativas negadas = %d, quer 1", total)
	}
	_, _, _, revisaoAposNegadas := lerResposta()
	if revisaoAposNegadas != 2 {
		t.Errorf("revisão após tentativas negadas = %d, quer 2 preservada", revisaoAposNegadas)
	}

	mu.Lock()
	agora = inicio.Add(-3 * time.Hour)
	mu.Unlock()
	if _, err := servico.Responder(ctx, atletaID, versaoAtleta, treinoID, PedidoDeResposta{
		Estado:  "going",
		Revisao: revisaoPtr43(2),
	}); !errors.Is(err, ErrPrazoEncerrado) {
		t.Errorf("resposta no instante exato do prazo: erro = %v, quer ErrPrazoEncerrado", err)
	}
	estadoAposPrazo, _, _, revisaoAposPrazo := lerResposta()
	if revisaoAposPrazo != 2 || estadoAposPrazo != estadoFinal {
		t.Errorf("resposta após o prazo = %s/%d, quer preservada %s/2", estadoAposPrazo, revisaoAposPrazo, estadoFinal)
	}
}

// TestIntegridade43CicloAutomaticoFalhaParcialERepeticao prova que a falha ao
// enfileirar a entrega desfaz fase, avisos e fila da passagem, e que a
// retentativa grava cada fase, aviso e entrega uma única vez; repetir o ciclo
// depois não altera contagens nem chama o provedor de novo.
func TestIntegridade43CicloAutomaticoFalhaParcialERepeticao(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Date(2030, time.May, 8, 22, 30, 0, 0, time.UTC)
	treinoID := a.criarTreino(t, "masc_comp", agora.Add(10*time.Hour))

	comInscricao := a.criarAtleta(t, "integridade.ciclo.com.inscricao@siena.invalid", "masc_comp", true)
	a.criarInscricao(t, comInscricao)
	semInscricao := a.criarAtleta(t, "integridade.ciclo.sem.inscricao@siena.invalid", "masc_comp", true)
	if semInscricao == "" {
		t.Fatal("atleta sem inscrição não foi criado")
	}

	instalarFalhaNaFilaDeLembretes43(t, a)
	if _, err := a.executor.ExecutarCiclo(t.Context(), agora); err == nil {
		t.Fatal("ExecutarCiclo() com falha na fila: erro = nil, quer falha da transação")
	}
	if fases := a.fasesDoTreino(t, treinoID); len(fases) != 0 {
		t.Errorf("fases após falha na fila = %v, quer nenhuma", fases)
	}
	if avisos := a.contar(t, `SELECT count(*) FROM notifications`); avisos != 0 {
		t.Errorf("avisos após falha na fila = %d, quer 0", avisos)
	}
	if entregas := a.entregasDoTreino(t, treinoID); len(entregas) != 0 {
		t.Errorf("entregas após falha na fila = %d, quer 0", len(entregas))
	}
	removerFalhaNaFilaDeLembretes43(t, a)

	resumo, err := a.executor.ExecutarCiclo(t.Context(), agora)
	if err != nil {
		t.Fatalf("ExecutarCiclo() após remover a falha: %v", err)
	}
	if resumo.Fases != 1 || resumo.Avisos != 2 || resumo.Entregas != 1 || resumo.Enviados != 1 ||
		resumo.Falhas != 0 || resumo.Indeterminados != 0 {
		t.Errorf("primeiro ciclo bem-sucedido = %+v, quer fases=1 avisos=2 entregas=1 enviados=1 sem falhas", resumo)
	}
	if fases := a.fasesDoTreino(t, treinoID); len(fases) != 1 || fases[0] != FaseLembrete24h {
		t.Errorf("fases após sucesso = %v, quer [24h]", fases)
	}
	if avisos := a.contar(t, `SELECT count(*) FROM notifications`); avisos != 2 {
		t.Errorf("avisos após sucesso = %d, quer 2", avisos)
	}
	entregas := a.entregasDoTreino(t, treinoID)
	if len(entregas) != 1 || entregas[0].Status != "sent" || entregas[0].Tentativas != 1 {
		t.Errorf("entregas após sucesso = %+v, quer 1 sent com 1 tentativa", entregas)
	}
	if chamadas := len(a.provedor.registros()); chamadas != 1 {
		t.Errorf("chamadas ao provedor após sucesso = %d, quer 1", chamadas)
	}

	repetido, err := a.executor.ExecutarCiclo(t.Context(), agora)
	if err != nil {
		t.Fatalf("ExecutarCiclo() repetido: %v", err)
	}
	if repetido.Fases != 0 || repetido.Avisos != 0 || repetido.Entregas != 0 || repetido.Enviados != 0 {
		t.Errorf("ciclo repetido = %+v, quer tudo zero", repetido)
	}
	if fases := a.fasesDoTreino(t, treinoID); len(fases) != 1 {
		t.Errorf("fases após repetição = %v, quer 1", fases)
	}
	if avisos := a.contar(t, `SELECT count(*) FROM notifications`); avisos != 2 {
		t.Errorf("avisos após repetição = %d, quer 2", avisos)
	}
	if entregasDepois := a.entregasDoTreino(t, treinoID); len(entregasDepois) != 1 {
		t.Errorf("entregas após repetição = %d, quer 1", len(entregasDepois))
	}
	if chamadas := len(a.provedor.registros()); chamadas != 1 {
		t.Errorf("chamadas ao provedor após repetição = %d, quer 1", chamadas)
	}
}

// TestIntegridade43LembreteManualConcorrenteEVagaUnica fixa que dois pedidos
// manuais concorrentes têm um único vencedor e uma única entrega, que repetir
// responde conflito sem nova linha e que a tentativa sem destinatários não
// consome a vaga manual.
func TestIntegridade43LembreteManualConcorrenteEVagaUnica(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	admin1, versao1 := criarAdmin43(t, a, "integridade.manual.admin1@siena.invalid")
	admin2, versao2 := criarAdmin43(t, a, "integridade.manual.admin2@siena.invalid")
	atletaID := a.criarAtleta(t, "integridade.manual.atleta@siena.invalid", "masc_comp", true)
	a.criarInscricao(t, atletaID)

	inicio := time.Date(2030, time.June, 10, 22, 30, 0, 0, time.UTC)
	servico := NovoServicoComRelogio(a.pool, func() time.Time { return inicio.Add(-4 * time.Hour) })
	ctx := t.Context()
	treinoID := criarTreinoIntegridade43(t, a, "masc_comp", "Treino manual 4.3", inicio)

	type resultadoManual43 struct {
		agendados int
		err       error
	}
	disparar := make(chan struct{})
	resultados := make(chan resultadoManual43, 2)
	var espera sync.WaitGroup
	for _, admin := range []struct {
		id     string
		versao int
	}{{admin1, versao1}, {admin2, versao2}} {
		admin := admin
		espera.Add(1)
		go func() {
			defer espera.Done()
			<-disparar
			agendados, err := servico.AgendarLembreteManual(ctx, admin.id, admin.versao, treinoID, "masc_comp")
			resultados <- resultadoManual43{agendados: agendados, err: err}
		}()
	}
	close(disparar)
	espera.Wait()
	close(resultados)

	sucessos, conflitos := 0, 0
	for resultado := range resultados {
		if resultado.err == nil {
			sucessos++
			if resultado.agendados != 1 {
				t.Errorf("agendados no vencedor = %d, quer 1", resultado.agendados)
			}
			continue
		}
		if errors.Is(resultado.err, ErrLembreteJaUsado) {
			conflitos++
			continue
		}
		t.Errorf("lembrete manual concorrente: erro = %v, quer nil ou ErrLembreteJaUsado", resultado.err)
	}
	if sucessos != 1 || conflitos != 1 {
		t.Fatalf("lembrete manual concorrente: sucessos=%d conflitos=%d, quer 1/1", sucessos, conflitos)
	}
	if fases := a.fasesDoTreino(t, treinoID); len(fases) != 1 || fases[0] != FaseLembreteManual {
		t.Errorf("fases manuais após disputa = %v, quer [manual]", fases)
	}
	entregas := a.entregasDoTreino(t, treinoID)
	if len(entregas) != 1 || entregas[0].Fase.String != FaseLembreteManual || entregas[0].Evento != treinoID+":"+FaseLembreteManual {
		t.Errorf("entregas manuais após disputa = %+v, quer 1 com chave %q", entregas, treinoID+":"+FaseLembreteManual)
	}
	if avisos := a.contar(t, `SELECT count(*) FROM notifications`); avisos != 0 {
		t.Errorf("avisos criados pelo lembrete manual = %d, quer 0 (manual só agenda push)", avisos)
	}
	if _, err := servico.AgendarLembreteManual(ctx, admin1, versao1, treinoID, "masc_comp"); !errors.Is(err, ErrLembreteJaUsado) {
		t.Errorf("repetição do lembrete manual: erro = %v, quer ErrLembreteJaUsado", err)
	}
	if entregasDepois := a.entregasDoTreino(t, treinoID); len(entregasDepois) != 1 {
		t.Errorf("entregas após repetição = %d, quer 1", len(entregasDepois))
	}

	semElegiveis := criarTreinoIntegridade43(t, a, "masc_comp", "Treino manual sem elegíveis 4.3", inicio)
	if _, err := a.pool.Exec(ctx, `
INSERT INTO training_attendance (training_id, athlete_id, status)
VALUES ($1::uuid, $2::uuid, 'going')`, semElegiveis, atletaID); err != nil {
		t.Fatalf("marcar o atleta como confirmado: %v", err)
	}
	if _, err := servico.AgendarLembreteManual(ctx, admin1, versao1, semElegiveis, "masc_comp"); !errors.Is(err, ErrSemDestinatarios) {
		t.Errorf("lembrete manual sem destinatários: erro = %v, quer ErrSemDestinatarios", err)
	}
	if fases := a.fasesDoTreino(t, semElegiveis); len(fases) != 0 {
		t.Errorf("fases após tentativa sem destinatários = %v, quer nenhuma", fases)
	}
	if _, err := a.pool.Exec(ctx, `
DELETE FROM training_attendance
WHERE training_id = $1::uuid AND athlete_id = $2::uuid`, semElegiveis, atletaID); err != nil {
		t.Fatalf("voltar o atleta a pendente: %v", err)
	}
	agendados, err := servico.AgendarLembreteManual(ctx, admin1, versao1, semElegiveis, "masc_comp")
	if err != nil {
		t.Fatalf("lembrete manual após voltar a ter elegível: %v", err)
	}
	if agendados != 1 {
		t.Errorf("agendados após retentativa = %d, quer 1", agendados)
	}
	if fases := a.fasesDoTreino(t, semElegiveis); len(fases) != 1 || fases[0] != FaseLembreteManual {
		t.Errorf("fases após retentativa = %v, quer [manual]", fases)
	}
	if entregas := a.entregasDoTreino(t, semElegiveis); len(entregas) != 1 {
		t.Errorf("entregas após retentativa = %d, quer 1", len(entregas))
	}
}

// provarTravaDaContaAteCommit43 instala um gatilho que para a mutação dentro
// da transação, no ponto em que a linha alvo está sendo gravada, e dispara
// uma revogação de sessão da conta. O contrato é a revogação ficar esperando
// o lock da conta até o commit; se ela confirmar antes, a mutação não manteve
// FOR SHARE até o fim e o teste falha na asserção do lock (o vermelho
// reservado à 4.4 para Criar/Editar/lembrete manual).
func provarTravaDaContaAteCommit43(
	t *testing.T,
	a *ambienteDeLembretes,
	contexto, tabela, contaID string,
	versaoEsperada int,
	mutacao func(context.Context) error,
) {
	t.Helper()
	ctx, cancelar := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancelar()

	const (
		chave   int64 = 430043
		funcao        = "trava_conta_integridade43"
		gatilho       = "gatilho_trava_conta_integridade43"
	)
	conexao, err := a.pool.Acquire(ctx)
	if err != nil {
		t.Fatalf("%s: adquirir a conexão que segura a trava: %v", contexto, err)
	}
	defer conexao.Release()
	if _, err := conexao.Exec(ctx, `SELECT pg_advisory_lock($1)`, chave); err != nil {
		t.Fatalf("%s: segurar a trava de coordenação: %v", contexto, err)
	}
	liberada := false
	liberar := func() {
		if liberada {
			return
		}
		liberada = true
		if _, err := conexao.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, chave); err != nil {
			t.Errorf("%s: liberar a trava de coordenação: %v", contexto, err)
		}
	}
	defer liberar()

	if _, err := a.pool.Exec(ctx, `
CREATE OR REPLACE FUNCTION `+funcao+`() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(430043);
  RETURN NEW;
END;
$$`); err != nil {
		t.Fatalf("%s: criar o gatilho de pausa: %v", contexto, err)
	}
	if _, err := a.pool.Exec(ctx, `CREATE TRIGGER `+gatilho+` BEFORE INSERT OR UPDATE ON `+tabela+`
FOR EACH ROW EXECUTE FUNCTION `+funcao+`()`); err != nil {
		t.Fatalf("%s: instalar o gatilho de pausa em %s: %v", contexto, tabela, err)
	}
	defer func() {
		_, _ = a.pool.Exec(context.Background(), `DROP TRIGGER IF EXISTS `+gatilho+` ON `+tabela)
		_, _ = a.pool.Exec(context.Background(), `DROP FUNCTION IF EXISTS `+funcao+`()`)
	}()

	resultadoMutacao := make(chan error, 1)
	go func() {
		resultadoMutacao <- mutacao(ctx)
	}()

	prazoGatilho := time.Now().Add(10 * time.Second)
	for {
		var esperando int
		if err := a.pool.QueryRow(ctx, `
SELECT count(*) FROM pg_locks
WHERE locktype = 'advisory'
  AND NOT granted
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND classid = 0
  AND objid = $1
  AND objsubid = 1`, chave).Scan(&esperando); err != nil {
			t.Fatalf("%s: observar a trava de coordenação no PostgreSQL: %v", contexto, err)
		}
		if esperando > 0 {
			break
		}
		if time.Now().After(prazoGatilho) {
			t.Fatalf("%s: a mutação não chegou ao gatilho dentro da transação em 10s", contexto)
		}
		time.Sleep(20 * time.Millisecond)
	}

	revogacao := make(chan error, 1)
	go func() {
		_, err := a.pool.Exec(ctx, `
/* integridade43-revogacao */
UPDATE users
SET session_version = session_version + 1,
    updated_at = now()
WHERE id = $1::uuid`, contaID)
		revogacao <- err
	}()

	confirmouAntes := false
	bloqueadaPeloLock := false
	var erroRevogacao error
	prazoRevogacao := time.Now().Add(10 * time.Second)
	for time.Now().Before(prazoRevogacao) {
		select {
		case err := <-revogacao:
			confirmouAntes = true
			erroRevogacao = err
		default:
		}
		if confirmouAntes {
			break
		}
		var esperando int
		if err := a.pool.QueryRow(ctx, `
SELECT count(*) FROM pg_stat_activity
WHERE datname = current_database()
  AND wait_event_type = 'Lock'
  AND query ILIKE '%session_version%'`).Scan(&esperando); err != nil {
			t.Fatalf("%s: observar a revogação no PostgreSQL: %v", contexto, err)
		}
		if esperando > 0 {
			bloqueadaPeloLock = true
			break
		}
		time.Sleep(20 * time.Millisecond)
	}

	if confirmouAntes {
		if erroRevogacao != nil {
			t.Errorf("%s: a revogação retornou erro antes do commit: %v", contexto, erroRevogacao)
		} else {
			t.Errorf("%s: a revogação da sessão confirmou enquanto a escrita seguia parada depois da revalidação; a conta precisa ficar travada FOR SHARE até o commit", contexto)
		}
	} else if !bloqueadaPeloLock {
		t.Errorf("%s: a revogação não confirmou nem apareceu esperando o lock da conta em 10s", contexto)
	}

	liberar()
	select {
	case err := <-resultadoMutacao:
		if err != nil {
			t.Errorf("%s: a mutação retornou erro inesperado: %v", contexto, err)
		}
	case <-time.After(10 * time.Second):
		t.Fatalf("%s: a mutação não terminou depois de liberar o gatilho", contexto)
	}
	if !confirmouAntes {
		select {
		case err := <-revogacao:
			if err != nil {
				t.Errorf("%s: a revogação retornou erro depois do commit: %v", contexto, err)
			}
		case <-time.After(10 * time.Second):
			t.Fatalf("%s: a revogação não terminou depois do commit da mutação", contexto)
		}
	}
	var versaoAtual int
	if err := a.pool.QueryRow(ctx, `SELECT session_version FROM users WHERE id = $1::uuid`, contaID).Scan(&versaoAtual); err != nil {
		t.Fatalf("%s: ler a versão final da conta: %v", contexto, err)
	}
	if versaoAtual != versaoEsperada+1 {
		t.Errorf("%s: session_version final = %d, quer %d (uma única revogação)", contexto, versaoAtual, versaoEsperada+1)
	}
}

func TestIntegridade43CriarMantemContaAdminTravadaAteCommit(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	adminID, versao := criarAdmin43(t, a, "integridade.trava.criar@siena.invalid")
	servico := NovoServicoComRelogio(a.pool, func() time.Time {
		return time.Date(2030, time.September, 1, 12, 0, 0, 0, time.UTC)
	})
	provarTravaDaContaAteCommit43(t, a, "Criar", "training_creation_requests", adminID, versao, func(ctx context.Context) error {
		_, err := servico.Criar(ctx, adminID, versao, "integridade-4.3-trava-criar",
			escrita43("masc_comp", "Série travada 4.3", "2030-09-05", "", "Ginásio 4.3", nil))
		return err
	})
	if sessoes := a.contar(t, `SELECT count(*) FROM training_sessions`); sessoes != 1 {
		t.Errorf("sessões após a escrita travada = %d, quer 1", sessoes)
	}
	if pedidos := a.contar(t, `SELECT count(*) FROM training_creation_requests`); pedidos != 1 {
		t.Errorf("pedidos após a escrita travada = %d, quer 1", pedidos)
	}
}

func TestIntegridade43EditarMantemContaAdminTravadaAteCommit(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	adminID, versao := criarAdmin43(t, a, "integridade.trava.editar@siena.invalid")
	servico := NovoServicoComRelogio(a.pool, func() time.Time {
		return time.Date(2030, time.September, 1, 12, 0, 0, 0, time.UTC)
	})
	treinoID := criarTreinoIntegridade43(t, a, "masc_comp", "Treino travado 4.3",
		time.Date(2030, time.September, 5, 22, 30, 0, 0, time.UTC))
	provarTravaDaContaAteCommit43(t, a, "Editar", "training_sessions", adminID, versao, func(ctx context.Context) error {
		_, err := servico.Editar(ctx, adminID, versao, treinoID,
			escrita43("masc_comp", "Treino travado 4.3", "2030-09-05", "", "Local alterado 4.3", revisaoPtr43(1)))
		return err
	})
	var local string
	var revisao int
	if err := a.pool.QueryRow(t.Context(), `
SELECT location, revision FROM training_sessions WHERE id = $1::uuid`, treinoID).Scan(&local, &revisao); err != nil {
		t.Fatalf("ler a sessão editada: %v", err)
	}
	if local != "Local alterado 4.3" || revisao != 2 {
		t.Errorf("sessão editada = %q/revisão %d, quer Local alterado 4.3/2", local, revisao)
	}
}

func TestIntegridade43LembreteManualMantemContaAdminTravadaAteCommit(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	adminID, versao := criarAdmin43(t, a, "integridade.trava.manual@siena.invalid")
	atletaID := a.criarAtleta(t, "integridade.trava.manual.atleta@siena.invalid", "fem_base", true)
	a.criarInscricao(t, atletaID)
	inicio := time.Date(2030, time.November, 10, 22, 30, 0, 0, time.UTC)
	servico := NovoServicoComRelogio(a.pool, func() time.Time { return inicio.Add(-4 * time.Hour) })
	treinoID := criarTreinoIntegridade43(t, a, "fem_base", "Treino manual travado 4.3", inicio)
	agendados := 0
	provarTravaDaContaAteCommit43(t, a, "AgendarLembreteManual", "training_reminder_phases", adminID, versao, func(ctx context.Context) error {
		quantidade, err := servico.AgendarLembreteManual(ctx, adminID, versao, treinoID, "fem_base")
		agendados = quantidade
		return err
	})
	if agendados != 1 {
		t.Errorf("agendados após a escrita travada = %d, quer 1", agendados)
	}
	if fases := a.fasesDoTreino(t, treinoID); len(fases) != 1 || fases[0] != FaseLembreteManual {
		t.Errorf("fases após a escrita travada = %v, quer [manual]", fases)
	}
	if entregas := a.entregasDoTreino(t, treinoID); len(entregas) != 1 {
		t.Errorf("entregas após a escrita travada = %d, quer 1", len(entregas))
	}
}

func TestIntegridade43RespostaMantemContaAtletaTravadaAteCommit(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	atletaID := a.criarAtleta(t, "integridade.trava.resposta@siena.invalid", "masc_comp", false)
	versaoAtleta := versaoDaConta43(t, a, atletaID)
	inicio := time.Date(2030, time.December, 10, 22, 30, 0, 0, time.UTC)
	servico := NovoServicoComRelogio(a.pool, func() time.Time { return inicio.Add(-4 * time.Hour) })
	treinoID := criarTreinoIntegridade43(t, a, "masc_comp", "Treino resposta travado 4.3", inicio)
	provarTravaDaContaAteCommit43(t, a, "Responder", "training_attendance", atletaID, versaoAtleta, func(ctx context.Context) error {
		_, err := servico.Responder(ctx, atletaID, versaoAtleta, treinoID, PedidoDeResposta{
			Estado:  "going",
			Revisao: revisaoPtr43(0),
		})
		return err
	})
	var (
		estado   string
		revisao  int
	)
	if err := a.pool.QueryRow(t.Context(), `
SELECT status, revision FROM training_attendance
WHERE training_id = $1::uuid AND athlete_id = $2::uuid`, treinoID, atletaID).Scan(&estado, &revisao); err != nil {
		t.Fatalf("ler a resposta travada: %v", err)
	}
	if estado != "going" || revisao != 1 {
		t.Errorf("resposta travada = %s/revisão %d, quer going/1", estado, revisao)
	}
}

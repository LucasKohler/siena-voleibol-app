//go:build contrato13

package treinos

// Contrato 1.3 (cobertura-e2e-integral) — ciclo de lembretes de treino nas
// fronteiras 24h/5h/prazo, com o relógio explícito que
// ExecutorDeLembretes.ExecutarCiclo(ctx, agora) já aceita (o mesmo ponto que
// a 1.4 vai exercitar no ambiente descartável). Congela, com efeitos
// persistidos contados no PostgreSQL, a semântica semiaberta das janelas:
//
//   - 24h devida em [início−24h, início−5h): inclusiva no início, exclusiva
//     no fim; um segundo antes de início−24h nada é selecionado;
//   - 5h devida em [início−5h, início−3h): no instante exato de início−5h a
//     fase devida já é a de 5h, não mais a de 24h;
//   - no instante EXATO de início−3h (o prazo de resposta) nenhuma fase é
//     devida; depois dele, também não;
//   - cada fase gera no máximo um aviso de A21 por atleta pendente e um item
//     de fila por inscrição elegível: repetir a passagem no mesmo instante
//     (ou um segundo antes da fronteira seguinte) devolve zero fases/avisos
//     e não duplica linha alguma.
//
// Seleção explícita (a suíte padrão, sem a tag, nem compila este arquivo):
//
//	go test -tags contrato13 ./internal/treinos/ -run TestContrato13Lembretes -count=1 -v
//
// (a partir de api/, com SIENA_TEST_DATABASE_URL; reaproveita o ambiente de
// lembretes_test.go deste pacote.)

import (
	"testing"
	"time"
)

// avisosDeLembreteDoContrato13 conta os avisos de lembrete persistidos para
// o treino, lidos direto do PostgreSQL. notifications.resource_id é text
// (migração 20261208120200) e guarda o ID do treino como texto: sem cast
// para uuid, que o PostgreSQL recusa (SQLSTATE 42883 text = uuid).
func avisosDeLembreteDoContrato13(t *testing.T, a *ambienteDeLembretes, treinoID string) int {
	t.Helper()
	return a.contar(t, `
SELECT count(*) FROM notifications
WHERE resource_id = $1
  AND type IN ('training_reminder_24h', 'training_reminder_5h')`, treinoID)
}

func TestContrato13LembretesJanelasPersistenciaEIdempotencia(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	ctx := t.Context()

	// Quinta-feira civil do clube: 2027-03-11 é quinta-feira; o instante é
	// absoluto e o fuso só fixa a leitura civil dos comentários.
	inicio := time.Date(2027, time.March, 11, 19, 30, 0, 0, fusoDoClube)
	treino := a.criarTreino(t, "fem_base", inicio)

	pendenteComPush := a.criarAtleta(t, "contrato13.pendente.push@siena.invalid", "fem_base", true)
	a.criarInscricao(t, pendenteComPush)
	a.criarAtleta(t, "contrato13.pendente.sem@siena.invalid", "fem_base", true)
	confirmada := a.criarAtleta(t, "contrato13.confirmada@siena.invalid", "fem_base", true)
	a.criarInscricao(t, confirmada)
	a.responder(t, treino, confirmada, "going")

	// Pureza das janelas/TTL exatamente nas fronteiras (inclusivo/exclusivo).
	casosDeJanela := []struct {
		nome       string
		agora      time.Time
		fase       string
		querTTL    time.Duration
		querValido bool
	}{
		{"1s antes da janela de 24h", inicio.Add(-24*time.Hour - time.Second), FaseLembrete24h, 0, false},
		{"no início inclusivo de 24h", inicio.Add(-24 * time.Hour), FaseLembrete24h, 19 * time.Hour, true},
		{"1s antes do fim exclusivo de 24h", inicio.Add(-5*time.Hour - time.Second), FaseLembrete24h, time.Second, true},
		{"no fim exclusivo de 24h", inicio.Add(-5 * time.Hour), FaseLembrete24h, 0, false},
		{"no início inclusivo de 5h", inicio.Add(-5 * time.Hour), FaseLembrete5h, 2 * time.Hour, true},
		{"1s antes do prazo de resposta", inicio.Add(-3*time.Hour - time.Second), FaseLembrete5h, time.Second, true},
		{"no prazo exato de resposta", inicio.Add(-3 * time.Hour), FaseLembrete5h, 0, false},
		{"depois do prazo de resposta", inicio.Add(-2 * time.Hour), FaseLembrete5h, 0, false},
	}
	for _, caso := range casosDeJanela {
		ttl, ok := TTLDoLembrete(inicio, caso.agora, caso.fase)
		if ok != caso.querValido || (ok && ttl != caso.querTTL) {
			t.Errorf("TTLDoLembrete %s (fase %s em %s) = %s/%v, quer %s/%v",
				caso.nome, caso.fase, caso.agora.Format(time.RFC3339), ttl, ok, caso.querTTL, caso.querValido)
		}
	}

	executar := func(agora time.Time) ResumoDoCiclo {
		t.Helper()
		resumo, err := a.executor.ExecutarCiclo(ctx, agora)
		if err != nil {
			t.Fatalf("ExecutarCiclo(%s): %v", agora.Format(time.RFC3339), err)
		}
		return resumo
	}
	exigirPersistido := func(querFases []string, querAvisos, querEntregas int, contexto string) {
		t.Helper()
		fases := a.fasesDoTreino(t, treino)
		if len(fases) != len(querFases) {
			t.Fatalf("%s: fases persistidas = %v, quer %v", contexto, fases, querFases)
		}
		for i, fase := range querFases {
			if fases[i] != fase {
				t.Fatalf("%s: fases persistidas = %v, quer %v", contexto, fases, querFases)
			}
		}
		if avisos := avisosDeLembreteDoContrato13(t, a, treino); avisos != querAvisos {
			t.Errorf("%s: avisos persistidos = %d, quer %d", contexto, avisos, querAvisos)
		}
		if entregas := a.contar(t, `SELECT count(*) FROM push_deliveries WHERE training_id = $1::uuid`, treino); entregas != querEntregas {
			t.Errorf("%s: entregas persistidas = %d, quer %d", contexto, entregas, querEntregas)
		}
	}

	// ANTES: um segundo antes da janela de 24h o ciclo não seleciona o treino.
	if resumo := executar(inicio.Add(-24*time.Hour - time.Second)); resumo.Fases != 0 || resumo.Avisos != 0 {
		t.Fatalf("ciclo em início−24h−1s = %+v, quer zero fases/avisos", resumo)
	}
	exigirPersistido(nil, 0, 0, "antes da janela de 24h")

	// LIMITE INCLUSIVO de 24h: uma fase, um aviso por pendente (2), uma
	// entrega (só a pendente com opt-in e inscrição).
	if resumo := executar(inicio.Add(-24 * time.Hour)); resumo.Fases != 1 || resumo.Avisos != 2 {
		t.Fatalf("ciclo em início−24h = %+v, quer 1 fase e 2 avisos", resumo)
	}
	exigirPersistido([]string{FaseLembrete24h}, 2, 1, "no início da janela de 24h")

	// Idempotência no mesmo instante e um segundo antes da fronteira de 5h.
	for _, agora := range []time.Time{inicio.Add(-24 * time.Hour), inicio.Add(-5*time.Hour - time.Second)} {
		if resumo := executar(agora); resumo.Fases != 0 || resumo.Avisos != 0 {
			t.Fatalf("ciclo repetido em %s = %+v, quer zero fases/avisos", agora.Format(time.RFC3339), resumo)
		}
	}
	exigirPersistido([]string{FaseLembrete24h}, 2, 1, "após repetições na janela de 24h")

	// LIMITE INCLUSIVO de 5h (fim exclusivo de 24h): segunda fase, novos
	// avisos para quem seguiu pendente.
	if resumo := executar(inicio.Add(-5 * time.Hour)); resumo.Fases != 1 || resumo.Avisos != 2 {
		t.Fatalf("ciclo em início−5h = %+v, quer 1 fase e 2 avisos", resumo)
	}
	exigirPersistido([]string{FaseLembrete24h, FaseLembrete5h}, 4, 2, "no início da janela de 5h")

	if resumo := executar(inicio.Add(-5 * time.Hour)); resumo.Fases != 0 || resumo.Avisos != 0 {
		t.Fatalf("ciclo repetido em início−5h = %+v, quer zero fases/avisos", resumo)
	}
	exigirPersistido([]string{FaseLembrete24h, FaseLembrete5h}, 4, 2, "após repetição na janela de 5h")

	// NO LIMITE EXCLUSIVO final (início−3h) e depois: nenhuma fase nova,
	// nenhum aviso novo — o estado persistido é o retrato final.
	for _, agora := range []time.Time{inicio.Add(-3 * time.Hour), inicio.Add(-3*time.Hour + time.Second), inicio.Add(-time.Hour)} {
		if resumo := executar(agora); resumo.Fases != 0 || resumo.Avisos != 0 {
			t.Fatalf("ciclo em %s = %+v, quer zero fases/avisos no prazo ou depois", agora.Format(time.RFC3339), resumo)
		}
	}
	exigirPersistido([]string{FaseLembrete24h, FaseLembrete5h}, 4, 2, "no prazo de resposta e depois")
}

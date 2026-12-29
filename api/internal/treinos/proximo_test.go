package treinos

// Próximo instante com trabalho (change servidor-sob-demanda, D1): o agendador
// só acorda o banco nesse momento.

import (
	"testing"
	"time"
)

func exigirProximo(t *testing.T, a *ambienteDeLembretes, agora time.Time, quer *time.Time) {
	t.Helper()

	instante, ha, err := ProximoInstante(t.Context(), a.pool, agora)
	if err != nil {
		t.Fatalf("ProximoInstante: %v", err)
	}
	if ha != (quer != nil) {
		t.Fatalf("há trabalho = %v (%v), quer %v", ha, instante, quer != nil)
	}
	if quer != nil && !instante.Equal(*quer) {
		t.Errorf("próximo instante = %v, quer %v", instante, *quer)
	}
}

func TestProximoInstanteSegueAsFasesDoTreino(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	inicio := time.Date(2027, time.March, 11, 22, 30, 0, 0, time.UTC)
	antes := func(d time.Duration) *time.Time {
		instante := inicio.Add(-d)
		return &instante
	}

	exigirProximo(t, a, *antes(72 * time.Hour), nil)
	treino := a.criarTreino(t, "fem_base", inicio)

	exigirProximo(t, a, *antes(72 * time.Hour), antes(24*time.Hour))
	// Fase de 24h aberta e ainda não registrada: o trabalho é agora.
	exigirProximo(t, a, *antes(24 * time.Hour), antes(24*time.Hour))
	exigirProximo(t, a, *antes(10 * time.Hour), antes(10*time.Hour))
	a.consumirFase(t, treino, FaseLembrete24h)
	exigirProximo(t, a, *antes(10 * time.Hour), antes(5*time.Hour))
	exigirProximo(t, a, *antes(4 * time.Hour), antes(4*time.Hour))
	// Depois de início−3h nenhum lembrete é devido, mesmo sem registro.
	exigirProximo(t, a, *antes(3 * time.Hour), nil)
	a.consumirFase(t, treino, FaseLembrete5h)
	exigirProximo(t, a, *antes(4 * time.Hour), nil)

	// O menor entre vários treinos vence.
	a.criarTreino(t, "fem_base", inicio.Add(96*time.Hour))
	a.criarTreino(t, "fem_base", inicio.Add(48*time.Hour))
	exigirProximo(t, a, *antes(4 * time.Hour), antes(-24*time.Hour))
}

// Depois da passagem no instante devolvido, o próximo é outro: sem isso o
// agendador ficaria acordando à toa.
func TestProximoInstanteAvancaDepoisDaPassagem(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	inicio := time.Date(2027, time.March, 11, 22, 30, 0, 0, time.UTC)
	a.criarInscricao(t, a.criarAtleta(t, "proximo@siena.invalid", "fem_base", true))
	a.criarTreino(t, "fem_base", inicio)

	agora := inicio.Add(-72 * time.Hour)
	for _, antecedencia := range []time.Duration{24 * time.Hour, 5 * time.Hour} {
		esperado := inicio.Add(-antecedencia)
		exigirProximo(t, a, agora, &esperado)
		resumo, err := a.executor.ExecutarCiclo(t.Context(), esperado)
		if err != nil {
			t.Fatalf("passagem em início−%v: %v", antecedencia, err)
		}
		if resumo.Fases != 1 || resumo.Enviados != 1 {
			t.Fatalf("passagem em início−%v = %+v, quer 1 fase e 1 envio", antecedencia, resumo)
		}
		agora = esperado
	}
	exigirProximo(t, a, agora, nil)
}

func TestProximoInstanteConsideraAFilaDePush(t *testing.T) {
	a := novoAmbienteDeLembretes(t)
	agora := time.Date(2027, time.March, 1, 12, 0, 0, 0, time.UTC)
	// Treino passado: só a fila pode dar trabalho.
	treino := a.criarTreino(t, "fem_base", agora.Add(-time.Hour))
	inscricao, revisao, _ := a.criarInscricao(t, a.criarAtleta(t, "fila@siena.invalid", "fem_base", true))

	tentativa := agora.Add(-2 * time.Minute)
	id := a.enfileirar(t, entregaSintetica{
		TreinoID: treino, InscricaoID: inscricao, Revisao: revisao,
		Status: "sending", Tentativas: 1, UltimaTentativa: &tentativa,
	})
	recuperacao := tentativa.Add(5 * time.Minute)
	exigirProximo(t, a, agora, &recuperacao)
	depois := agora.Add(time.Hour)
	exigirProximo(t, a, depois, &depois)

	for status, quer := range map[string]*time.Time{"pending": &agora, "sent": nil, "failed": nil, "uncertain": nil} {
		if _, err := a.pool.Exec(t.Context(), `UPDATE push_deliveries SET status = $2 WHERE id = $1::uuid`, id, status); err != nil {
			t.Fatalf("mudar o item para %q: %v", status, err)
		}
		exigirProximo(t, a, agora, quer)
	}
}

package main

// Agendador das tarefas de fundo (spec tarefas-de-fundo do change
// servidor-sob-demanda; D1, D3 e D4 do design). synctest dá um relógio
// simulado: horas de espera passam na hora e nenhuma chamada fica escondida.

import (
	"context"
	"errors"
	"slices"
	"testing"
	"testing/synctest"
	"time"
)

type passagemVista struct {
	em     time.Time
	diaria bool
}

// cenarioDoAgendador registra as passagens e deixa o teste decidir o que cada
// uma encontra. Tudo roda na mesma bolha; synctest.Wait serializa as leituras.
type cenarioDoAgendador struct {
	*agendador
	passagens []passagemVista
	proximos  int
	erro      error
	devido    *time.Time
	naVez     func()
}

func comAgendador(t *testing.T, inicio time.Time, preparar func(*cenarioDoAgendador), roteiro func(*testing.T, *cenarioDoAgendador)) {
	t.Helper()
	synctest.Test(t, func(t *testing.T) {
		time.Sleep(time.Until(inicio))
		c := &cenarioDoAgendador{}
		c.agendador = novoAgendador(time.Now,
			func(_ context.Context, diaria bool) error {
				c.passagens = append(c.passagens, passagemVista{em: time.Now(), diaria: diaria})
				if c.naVez != nil {
					c.naVez()
				}
				return c.erro
			},
			func(context.Context, time.Time) (time.Time, bool, error) {
				c.proximos++
				if c.devido == nil {
					return time.Time{}, false, nil
				}
				return *c.devido, true, nil
			})
		if preparar != nil {
			preparar(c)
		}
		ctx, cancelar := context.WithCancel(t.Context())
		terminou := make(chan struct{})
		go func() { defer close(terminou); c.rodar(ctx) }()
		synctest.Wait()
		roteiro(t, c)
		cancelar()
		<-terminou
	})
}

func (c *cenarioDoAgendador) exigirPassagens(t *testing.T, quer ...passagemVista) {
	t.Helper()
	synctest.Wait()
	if !slices.EqualFunc(c.passagens, quer, func(a, b passagemVista) bool { return a.em.Equal(b.em) && a.diaria == b.diaria }) {
		t.Fatalf("passagens = %v\nquer %v", c.passagens, quer)
	}
}

// meioDiaEmSaoPaulo é o início comum dos cenários: 12:00 de 1º de março.
var meioDiaEmSaoPaulo = time.Date(2027, time.March, 1, 15, 0, 0, 0, time.UTC)

func TestAgendadorRodaADiariaAoIniciarEDepoisDaMeiaNoite(t *testing.T) {
	comAgendador(t, meioDiaEmSaoPaulo, nil, func(t *testing.T, c *cenarioDoAgendador) {
		time.Sleep(48 * time.Hour)
		c.exigirPassagens(t,
			passagemVista{meioDiaEmSaoPaulo, true},
			passagemVista{time.Date(2027, time.March, 2, 3, 1, 0, 0, time.UTC), true},
			passagemVista{time.Date(2027, time.March, 3, 3, 1, 0, 0, time.UTC), true},
		)
	})
}

func TestAgendadorFicaEmSilencioSemTrabalho(t *testing.T) {
	comAgendador(t, meioDiaEmSaoPaulo, nil, func(t *testing.T, c *cenarioDoAgendador) {
		time.Sleep(6 * time.Hour)
		c.exigirPassagens(t, passagemVista{meioDiaEmSaoPaulo, true})
		if c.proximos != 1 {
			t.Errorf("consultas do próximo instante = %d, quer 1", c.proximos)
		}
	})
}

func TestAgendadorAcordaNoInstanteDevido(t *testing.T) {
	devido := meioDiaEmSaoPaulo.Add(3*time.Hour + 17*time.Second)
	comAgendador(t, meioDiaEmSaoPaulo, func(c *cenarioDoAgendador) {
		c.devido = &devido
		c.naVez = func() {
			if !time.Now().Before(devido) {
				c.devido = nil
			}
		}
	}, func(t *testing.T, c *cenarioDoAgendador) {
		time.Sleep(8 * time.Hour)
		c.exigirPassagens(t, passagemVista{meioDiaEmSaoPaulo, true}, passagemVista{devido, false})
	})
}

func TestSinalAntecipaERecalculaOProximoInstante(t *testing.T) {
	distante := meioDiaEmSaoPaulo.Add(9 * time.Hour)
	comAgendador(t, meioDiaEmSaoPaulo, func(c *cenarioDoAgendador) { c.devido = &distante }, func(t *testing.T, c *cenarioDoAgendador) {
		time.Sleep(time.Hour)
		// O admin antecipou o prazo: a gravação avisa e o novo instante vale.
		antecipado := meioDiaEmSaoPaulo.Add(2 * time.Hour)
		c.devido = &antecipado
		c.naVez = func() {
			if !time.Now().Before(antecipado) {
				c.devido = nil
			}
		}
		c.sinalizar()
		c.exigirPassagens(t, passagemVista{meioDiaEmSaoPaulo, true}, passagemVista{meioDiaEmSaoPaulo.Add(time.Hour), false})
		time.Sleep(8 * time.Hour)
		c.exigirPassagens(t,
			passagemVista{meioDiaEmSaoPaulo, true},
			passagemVista{meioDiaEmSaoPaulo.Add(time.Hour), false},
			passagemVista{antecipado, false},
		)
	})
}

func TestSinaisJuntosViramUmaPassagem(t *testing.T) {
	comAgendador(t, meioDiaEmSaoPaulo, nil, func(t *testing.T, c *cenarioDoAgendador) {
		time.Sleep(time.Minute)
		for range 20 {
			c.sinalizar()
		}
		c.exigirPassagens(t, passagemVista{meioDiaEmSaoPaulo, true}, passagemVista{meioDiaEmSaoPaulo.Add(time.Minute), false})
	})
}

func TestSinalDuranteAPassagemGeraOutraEmSeguida(t *testing.T) {
	comAgendador(t, meioDiaEmSaoPaulo, func(c *cenarioDoAgendador) {
		c.naVez = func() { time.Sleep(10 * time.Second) }
	}, func(t *testing.T, c *cenarioDoAgendador) {
		time.Sleep(5 * time.Second)
		c.naVez = nil
		c.sinalizar()
		time.Sleep(time.Hour)
		c.exigirPassagens(t, passagemVista{meioDiaEmSaoPaulo, true}, passagemVista{meioDiaEmSaoPaulo.Add(10 * time.Second), false})
	})
}

// Trabalho que continua devido (linha travada por outra réplica) não vira laço
// apertado.
func TestAgendadorRespeitaOPisoEntrePassagens(t *testing.T) {
	devido := meioDiaEmSaoPaulo
	comAgendador(t, meioDiaEmSaoPaulo, func(c *cenarioDoAgendador) { c.devido = &devido }, func(t *testing.T, c *cenarioDoAgendador) {
		time.Sleep(12 * time.Second)
		c.exigirPassagens(t,
			passagemVista{meioDiaEmSaoPaulo, true},
			passagemVista{meioDiaEmSaoPaulo.Add(5 * time.Second), false},
			passagemVista{meioDiaEmSaoPaulo.Add(10 * time.Second), false},
		)
	})
}

func TestAgendadorEspacaAsTentativasDepoisDeFalhas(t *testing.T) {
	comAgendador(t, meioDiaEmSaoPaulo, func(c *cenarioDoAgendador) { c.erro = errors.New("banco fora do ar") }, func(t *testing.T, c *cenarioDoAgendador) {
		var quer []passagemVista
		em := meioDiaEmSaoPaulo
		for _, espera := range []time.Duration{0, 1, 2, 4, 8, 15, 15} {
			em = em.Add(espera * time.Minute)
			// A diária não concluída continua devida até dar certo.
			quer = append(quer, passagemVista{em, true})
		}
		time.Sleep(time.Until(em))
		c.exigirPassagens(t, quer...)

		// O banco volta: a tentativa seguinte conclui a diária e zera a contagem.
		c.erro = nil
		time.Sleep(15 * time.Minute)
		em = em.Add(15 * time.Minute)
		quer = append(quer, passagemVista{em, true})
		c.exigirPassagens(t, quer...)

		c.erro = errors.New("banco fora do ar de novo")
		c.sinalizar()
		quer = append(quer, passagemVista{em, false})
		c.exigirPassagens(t, quer...)
		time.Sleep(time.Minute)
		quer = append(quer, passagemVista{em.Add(time.Minute), false})
		c.exigirPassagens(t, quer...)
	})
}

func TestFalhaNoCalculoDoProximoInstanteTambemEspera(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		inicio := time.Now()
		var em []time.Duration
		a := novoAgendador(time.Now,
			func(context.Context, bool) error { em = append(em, time.Since(inicio)); return nil },
			func(context.Context, time.Time) (time.Time, bool, error) {
				return time.Time{}, false, errors.New("banco fora do ar")
			})
		ctx, cancelar := context.WithTimeout(t.Context(), 4*time.Minute)
		defer cancelar()
		a.rodar(ctx)
		if quer := []time.Duration{0, time.Minute, 3 * time.Minute}; !slices.Equal(em, quer) {
			t.Errorf("passagens em %v, quer %v", em, quer)
		}
	})
}

func TestRotinaDiariaDepoisDe(t *testing.T) {
	for _, caso := range []struct{ agora, quer string }{
		{"2027-03-01T23:59:59-03:00", "2027-03-02T00:01:00-03:00"},
		{"2027-03-02T00:00:30-03:00", "2027-03-02T00:01:00-03:00"},
		{"2027-03-02T00:01:00-03:00", "2027-03-03T00:01:00-03:00"},
		{"2027-12-31T12:00:00-03:00", "2028-01-01T00:01:00-03:00"},
	} {
		agora, _ := time.Parse(time.RFC3339, caso.agora)
		quer, _ := time.Parse(time.RFC3339, caso.quer)
		if veio := rotinaDiariaDepoisDe(agora); !veio.Equal(quer) {
			t.Errorf("rotinaDiariaDepoisDe(%s) = %v, quer %s", caso.agora, veio, caso.quer)
		}
	}
}

func TestDespertarAcompanhaOAgendador(t *testing.T) {
	devido := meioDiaEmSaoPaulo.Add(3 * time.Hour)
	comAgendador(t, meioDiaEmSaoPaulo, func(c *cenarioDoAgendador) {
		c.devido = &devido
		c.naVez = func() { time.Sleep(time.Second) }
	}, func(t *testing.T, c *cenarioDoAgendador) {
		if _, livre := c.despertar(); livre {
			t.Fatal("livre durante a passagem")
		}
		time.Sleep(2 * time.Second)
		if em, livre := c.despertar(); !livre || !em.Equal(devido) {
			t.Fatalf("despertar = %v, %v; quer %v", em, livre, devido)
		}
		c.sinalizar()
		if _, livre := c.despertar(); livre {
			t.Fatal("livre com um sinal pendente")
		}
		time.Sleep(2 * time.Second)

		// Com o banco fora do ar, quem desliga o processo não deve religá-lo antes
		// do maior intervalo, embora o agendador ligado tente em 1 minuto.
		c.erro = errors.New("banco fora do ar")
		c.sinalizar()
		time.Sleep(2 * time.Second)
		if em, livre := c.despertar(); !livre || time.Until(em) < 14*time.Minute || time.Until(em) > 15*time.Minute {
			t.Fatalf("despertar com falha = daqui a %v, %v", time.Until(em), livre)
		}
	})
}

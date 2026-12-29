package main

import (
	"context"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/treinos"
)

const (
	// pisoEntrePassagens separa duas passagens quando o trabalho devido continua
	// lá, por exemplo numa linha travada por outra réplica. O sinal não espera.
	pisoEntrePassagens = 5 * time.Second

	// conferenciaDoRelogio limita cada espera: o alvo é comparado de novo com o
	// relógio de parede, só em memória, para uma máquina suspensa ou um ajuste
	// de relógio não atrasar a tarefa.
	conferenciaDoRelogio = time.Minute
)

// esperasAposFalha são os intervalos entre tentativas com o banco fora do ar;
// a última se repete.
var esperasAposFalha = []time.Duration{
	1 * time.Minute, 2 * time.Minute, 4 * time.Minute, 8 * time.Minute, 15 * time.Minute,
}

// agendador executa as tarefas de fundo no instante em que cada uma é devida,
// em vez de perguntar ao banco em intervalos fixos: assim o banco fica sem
// consultas enquanto não há trabalho. O estado durável continua todo no
// PostgreSQL; aqui só se decide quando olhar.
type agendador struct {
	agora    func() time.Time
	passagem func(ctx context.Context, diaria bool) error
	proximo  func(ctx context.Context, agora time.Time) (time.Time, bool, error)
	sinal    chan struct{}
	// descansaAte é o próximo instante com trabalho enquanto o agendador espera;
	// nil durante uma passagem.
	descansaAte atomic.Pointer[time.Time]
}

func novoAgendador(
	agora func() time.Time,
	passagem func(context.Context, bool) error,
	proximo func(context.Context, time.Time) (time.Time, bool, error),
) *agendador {
	return &agendador{agora: agora, passagem: passagem, proximo: proximo, sinal: make(chan struct{}, 1)}
}

// sinalizar pede uma passagem assim que possível. Nunca bloqueia: sinais que
// chegam antes de a passagem começar viram uma só, e um sinal durante a
// passagem gera outra em seguida.
func (a *agendador) sinalizar() {
	a.descansaAte.Store(nil)
	select {
	case a.sinal <- struct{}{}:
	default:
	}
}

// despertar informa até quando o processo pode ser desligado sem atrasar nada.
// ok é false com uma passagem em andamento ou um sinal ainda não atendido.
func (a *agendador) despertar() (em time.Time, ok bool) {
	ate := a.descansaAte.Load()
	if ate == nil || len(a.sinal) > 0 {
		return time.Time{}, false
	}
	return *ate, true
}

// rodar executa a rotina diária ao iniciar e segue até o fim do contexto.
func (a *agendador) rodar(ctx context.Context) {
	var proximaDiaria time.Time
	falhas := 0
	for ctx.Err() == nil {
		a.descansaAte.Store(nil)
		// A passagem que começa agora já atende o sinal pendente.
		select {
		case <-a.sinal:
		default:
		}

		inicio := a.relogio()
		diaria := !inicio.Before(proximaDiaria)
		err := a.passagem(ctx, diaria)
		if err == nil && diaria {
			proximaDiaria = rotinaDiariaDepoisDe(inicio)
		}

		alvo := proximaDiaria
		if err == nil {
			var instante time.Time
			var ha bool
			agora := a.relogio()
			instante, ha, err = a.proximo(ctx, agora)
			if ha && !instante.After(agora) {
				instante = agora.Add(pisoEntrePassagens)
			}
			if ha && instante.Before(alvo) {
				alvo = instante
			}
		}
		descansaAte := alvo
		if err != nil {
			agora := a.relogio()
			alvo = agora.Add(esperasAposFalha[min(falhas, len(esperasAposFalha)-1)])
			// Desligar o processo zera a contagem de falhas: quem o religa usa
			// logo o maior intervalo, para um banco fora do ar por dias não o
			// acordar a cada minuto.
			descansaAte = agora.Add(esperasAposFalha[len(esperasAposFalha)-1])
			falhas++
		} else {
			falhas = 0
		}
		a.descansaAte.Store(&descansaAte)
		a.esperar(ctx, alvo)
	}
}

// esperar volta no alvo, num sinal ou no fim do contexto.
func (a *agendador) esperar(ctx context.Context, alvo time.Time) {
	for {
		falta := alvo.Sub(a.relogio())
		if falta <= 0 {
			return
		}
		temporizador := time.NewTimer(min(falta, conferenciaDoRelogio))
		select {
		case <-ctx.Done():
			temporizador.Stop()
			return
		case <-a.sinal:
			temporizador.Stop()
			// Devolve o sinal: quem o consome é o começo da passagem.
			a.sinalizar()
			return
		case <-temporizador.C:
		}
	}
}

// relogio descarta a leitura monotônica, que para enquanto a máquina dorme.
func (a *agendador) relogio() time.Time {
	return a.agora().Round(0)
}

// fusoDaRotina é o fuso do clube. O deslocamento fixo cobre ambientes sem banco
// de fusos, como nos pacotes de domínio.
var fusoDaRotina = func() *time.Location {
	if local, err := time.LoadLocation("America/Sao_Paulo"); err == nil {
		return local
	}
	return time.FixedZone("America/Sao_Paulo", -3*60*60)
}()

// rotinaDiariaDepoisDe devolve o próximo 00:01 de São Paulo: um minuto depois da
// virada, quando as cobranças do dia anterior já venceram.
func rotinaDiariaDepoisDe(agora time.Time) time.Time {
	local := agora.In(fusoDaRotina)
	hoje := time.Date(local.Year(), local.Month(), local.Day(), 0, 1, 0, 0, fusoDaRotina)
	if hoje.After(agora) {
		return hoje
	}
	return time.Date(local.Year(), local.Month(), local.Day()+1, 0, 1, 0, 0, fusoDaRotina)
}

// proximoTrabalho é o menor instante devido entre lembretes, fila de push e
// prazos de etapa.
func proximoTrabalho(ctx context.Context, pool *pgxpool.Pool, agora time.Time) (time.Time, bool, error) {
	instante, ha, err := treinos.ProximoInstante(ctx, pool, agora)
	if err != nil {
		return time.Time{}, false, err
	}
	prazo, haPrazo, err := ligas.NovoServicoComRelogio(pool, func() time.Time { return agora }).ProximoPrazo(ctx)
	if err != nil {
		return time.Time{}, false, err
	}
	if haPrazo && (!ha || prazo.Before(instante)) {
		return prazo, true, nil
	}
	return instante, ha, nil
}

package main

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/backup"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/treinos"
)

// dependenciasDoCiclo é a composição mínima de uma passagem do ciclo
// global: pool, canal de push do processo, armazenamento da guarda e
// limpeza das sessões vencidas. A mesma estrutura serve ao agendador do
// binário padrão e ao disparo manual do canal de controle E2E.
type dependenciasDoCiclo struct {
	pool          *pgxpool.Pool
	servicoDePush *push.Servico
	armazenamento *financeiro.Armazenamento
	// limparSessoes apaga as sessões vencidas; nil pula a etapa.
	limparSessoes func(context.Context) (int, error)
	// copia faz o backup do dia na rotina diária; nil é o backup desligado.
	copia *backup.Servico
	log   *slog.Logger
}

// resumoDoCicloGlobal agrega as contagens das quatro etapas de uma
// passagem, na forma que o canal de controle E2E devolve (tarefa 1.4).
type resumoDoCicloGlobal struct {
	EtapasEncerradas      int                      `json:"etapas_encerradas"`
	CobrancasVencidas     int                      `json:"cobrancas_vencidas"`
	ComprovantesRemovidos int                      `json:"comprovantes_removidos"`
	Lembretes             resumoDoCicloDeLembretes `json:"lembretes"`

	// falhaDaGuarda fica fora do erro da passagem: o armazenamento de
	// arquivos fora do ar não é falha de banco e só é tentado de novo na
	// próxima rotina diária.
	falhaDaGuarda error
}

// resumoDoCicloDeLembretes espelha treinos.ResumoDoCiclo na fronteira do
// canal de controle, sem expor tipos internos além das contagens.
type resumoDoCicloDeLembretes struct {
	Fases          int `json:"fases"`
	Avisos         int `json:"avisos"`
	Entregas       int `json:"entregas"`
	Enviados       int `json:"enviados"`
	Falhas         int `json:"falhas"`
	Indeterminados int `json:"indeterminados"`
}

// executorDeCicloE2E é a chamada que o canal de controle dispara: uma
// passagem do ciclo global no instante corrente do relógio controlado.
type executorDeCicloE2E func(ctx context.Context) (resumoDoCicloGlobal, error)

// executarCicloGlobal roda uma passagem — encerramento de etapas de liga,
// vencimentos e lembretes de treino — reusando os executores existentes.
// Com diaria=true ela inclui a guarda de comprovantes e a limpeza de
// sessões, que não têm hora marcada e só rodam uma vez por dia. Com
// fixo=false (binário padrão) cada etapa consulta o relógio vivo na
// sua vez, como no caminho padrão anterior, e o executor de lembretes
// relê o relógio de parede a cada decisão (ExecutarCicloAoVivo); com
// fixo=true (controle E2E) um único instantâneo do relógio serve a
// todas as etapas e ao ExecutarCiclo, determinístico. Uma etapa que
// falha é registrada no log agregado, não interrompe as demais e
// volta no erro agregado, menos a guarda, que fica em falhaDaGuarda; o
// cancelamento do contexto interrompe a passagem.
func executarCicloGlobal(ctx context.Context, dependencias dependenciasDoCiclo, relogio func() time.Time, fixo, diaria bool) (resumoDoCicloGlobal, error) {
	var resumo resumoDoCicloGlobal
	var falhas []error
	log := dependencias.log
	if log == nil {
		log = slog.Default()
	}
	pool := dependencias.pool
	// fixo=true: um único instantâneo para a passagem inteira.
	// fixo=false: cada etapa relê o relógio vivo na sua vez, preservando
	// os instantes do caminho padrão (liga, vencimentos e guarda).
	instanteFixo := time.Time{}
	if fixo {
		instanteFixo = relogio().UTC()
	}
	instanteDaEtapa := func() time.Time {
		if fixo {
			return instanteFixo
		}
		return relogio().UTC()
	}
	servicoDeLigas := ligas.NovoServicoComRelogio(pool, instanteDaEtapa)
	servicoFinanceiro := financeiro.NovoServicoComRelogio(pool, nil, dependencias.armazenamento, instanteDaEtapa)
	executor := treinos.NovoExecutorDeLembretes(pool, dependencias.servicoDePush)

	// O encerramento das etapas vencidas aproveita a mesma passagem
	// dos lembretes. A atualização é condicional e
	// repetível, e uma falha aqui não interrompe o ciclo de treinos.
	inicioEtapas := time.Now()
	encerradas, errEtapas := servicoDeLigas.EncerrarVencidas(ctx)
	if ctx.Err() != nil {
		return resumo, ctx.Err()
	}
	if errEtapas != nil {
		log.Error("encerramento de etapas de liga falhou", "erro", errEtapas)
		falhas = append(falhas, errEtapas)
	} else {
		resumo.EtapasEncerradas = encerradas
		if encerradas > 0 {
			log.Info("encerramento de etapas de liga",
				"etapas_encerradas", encerradas,
				"duracao_ms", time.Since(inicioEtapas).Milliseconds(),
			)
		}
	}

	// O processamento de vencimentos aproveita a mesma passagem:
	// só open vencidas viram overdue (uma atualização condicional
	// repetível pelo dia civil do clube), e uma falha aqui é
	// isolada — não interrompe o ciclo de treinos. Nenhuma rota de
	// job é exposta: o relógio é o do processo (ou o controlado, no
	// binário dedicado do ambiente descartável).
	inicioVencimentos := time.Now()
	vencidas, errVencimentos := servicoFinanceiro.ProcessarVencimentos(ctx, instanteDaEtapa())
	if ctx.Err() != nil {
		return resumo, ctx.Err()
	}
	if errVencimentos != nil {
		log.Error("processamento de vencimentos das cobranças falhou", "erro", errVencimentos)
		falhas = append(falhas, errVencimentos)
	} else {
		resumo.CobrancasVencidas = vencidas
		if vencidas > 0 {
			log.Info("processamento de vencimentos das cobranças",
				"cobrancas_vencidas", vencidas,
				"duracao_ms", time.Since(inicioVencimentos).Milliseconds(),
			)
		}
	}

	if diaria {
		// A guarda de comprovantes entra só na rotina diária: remove
		// os objetos dos envios revisados com 90 dias ou mais (pendente
		// nunca sai), sem tocar cobrança nem auditoria. O estágio tem
		// prazo próprio para um storage indisponível não atrasar os
		// lembretes desta passagem nem prender o ciclo; uma falha aqui
		// é isolada e o log agrega só contagens, nunca chave nem URL.
		inicioGuarda := time.Now()
		ctxGuarda, cancelarGuarda := context.WithTimeout(ctx, prazoDaGuardaNoCiclo)
		removidos, errGuarda := servicoFinanceiro.ProcessarGuardaDeComprovantes(ctxGuarda, instanteDaEtapa())
		cancelarGuarda()
		// O contador parcial da guarda é preservado mesmo quando o estágio falha
		// ou o contexto é encerrado, pois os objetos já removidos não voltam.
		resumo.ComprovantesRemovidos = removidos
		if ctx.Err() != nil {
			return resumo, ctx.Err()
		}
		if errGuarda != nil {
			log.Error("guarda de comprovantes falhou",
				"erro", errGuarda,
				"comprovantes_removidos", removidos,
				"duracao_ms", time.Since(inicioGuarda).Milliseconds(),
			)
			resumo.falhaDaGuarda = errGuarda
		} else if removidos > 0 {
			log.Info("guarda de comprovantes",
				"comprovantes_removidos", removidos,
				"duracao_ms", time.Since(inicioGuarda).Milliseconds(),
			)
		}

		if dependencias.limparSessoes != nil {
			apagadas, errSessoes := dependencias.limparSessoes(ctx)
			if ctx.Err() != nil {
				return resumo, ctx.Err()
			}
			if errSessoes != nil {
				log.Error("limpeza de sessões vencidas falhou", "erro", errSessoes)
				falhas = append(falhas, errSessoes)
			} else if apagadas > 0 {
				log.Info("limpeza de sessões vencidas", "sessoes_apagadas", apagadas)
			}
		}
	}

	inicio := time.Now()
	var resumoLembretes treinos.ResumoDoCiclo
	var errLembretes error
	if fixo {
		resumoLembretes, errLembretes = executor.ExecutarCiclo(ctx, instanteFixo)
	} else {
		resumoLembretes, errLembretes = executor.ExecutarCicloAoVivo(ctx)
	}
	if ctx.Err() != nil {
		return resumo, ctx.Err()
	}
	if errLembretes != nil {
		log.Error("ciclo de lembretes falhou", "erro", errLembretes)
		falhas = append(falhas, errLembretes)
		return resumo, errors.Join(falhas...)
	}
	resumo.Lembretes = resumoDoCicloDeLembretes{
		Fases:          resumoLembretes.Fases,
		Avisos:         resumoLembretes.Avisos,
		Entregas:       resumoLembretes.Entregas,
		Enviados:       resumoLembretes.Enviados,
		Falhas:         resumoLembretes.Falhas,
		Indeterminados: resumoLembretes.Indeterminados,
	}
	log.Info("ciclo de lembretes",
		"fases", resumoLembretes.Fases,
		"avisos", resumoLembretes.Avisos,
		"entregas", resumoLembretes.Entregas,
		"enviados", resumoLembretes.Enviados,
		"falhas", resumoLembretes.Falhas,
		"indeterminados", resumoLembretes.Indeterminados,
		"duracao_ms", time.Since(inicio).Milliseconds(),
	)
	return resumo, errors.Join(falhas...)
}

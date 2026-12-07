package autenticacao

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// Parâmetros de D3: janela móvel de quinze minutos, pausa inicial de um
// minuto na décima falha, dobra da espera até quinze minutos, progressão
// encerrada após trinta minutos sem nova falha.
const (
	janelaDoLimite       = 15 * time.Minute
	pausaInicialDoLimite = time.Minute
	pausaMaximaDoLimite  = 15 * time.Minute
	reinicioDoLimite     = 30 * time.Minute
	falhasAteAPausa      = 10
	limpezaDoLimite      = 50
)

// estadoDoLimite é o estado persistido por chave. Ele é sempre lido com a
// linha bloqueada até o fim da transação que decide a entrada.
type estadoDoLimite struct {
	falhas        []time.Time
	pausaAte      *time.Time
	pausaSegundos int
	ultimaFalha   *time.Time
}

// chaveDaConta compartilha o contador entre e-mail e telefone da mesma conta,
// como D3 exige.
func chaveDaConta(usuarioID string) string {
	return "conta:" + usuarioID
}

// chaveTransitoria deriva a chave de um identificador desconhecido com
// namespace próprio, para que o banco não guarde o e-mail ou telefone tentado.
func chaveTransitoria(identificadorNormalizado string) string {
	resumo := sha256.Sum256([]byte("login-transitorio:" + identificadorNormalizado))
	return "ident:" + hex.EncodeToString(resumo[:])
}

// SegundosDeEspera converte a espera restante no Retry-After inteiro em
// segundos, arredondando para cima (0,999 s restantes viram 1).
func SegundosDeEspera(espera time.Duration) int {
	segundos := int(espera / time.Second)
	if espera > time.Duration(segundos)*time.Second {
		segundos++
	}
	if segundos < 1 {
		segundos = 1
	}
	return segundos
}

// limparLimitesTransitorios remove entradas expiradas em instrução própria,
// fora da transação que segura a chave do pedido. O SKIP LOCKED evita esperar
// por chaves em uso.
func (s *Sessoes) limparLimitesTransitorios(ctx context.Context) error {
	_, err := s.pool.Exec(ctx, `
DELETE FROM login_limits
WHERE subject IN (
    SELECT subject
    FROM login_limits
    WHERE subject LIKE 'ident:%'
      AND updated_at < $1
    ORDER BY updated_at
    LIMIT $2
    FOR UPDATE SKIP LOCKED
)`, s.relogio().Add(-reinicioDoLimite), limpezaDoLimite)
	if err != nil {
		return fmt.Errorf("limpar os limites transitórios: %w", err)
	}
	return nil
}

// travarEstadoDoLimite devolve o estado da chave com a linha bloqueada até o
// fim da transação. A primeira leitura usa SELECT FOR UPDATE: se a linha existe,
// o bloqueio é obtido antes da consulta ao relógio e a limpeza concorrente não
// consegue removê-la (SKIP LOCKED a ignora). Se a linha ainda não existe, o
// upsert com RETURNING insere a linha ou bloqueia a que outra requisição tenha
// acabado de criar, então a decisão sempre acontece sob um bloqueio. O horário
// padrão da linha criada é só bookkeeping; a falha e o login válido o
// reescrevem ou apagam na mesma transação.
func travarEstadoDoLimite(ctx context.Context, tx pgx.Tx, chave string) (estadoDoLimite, error) {
	var estado estadoDoLimite
	err := tx.QueryRow(ctx, `
SELECT failures, pause_until, pause_seconds, last_failure_at
FROM login_limits
WHERE subject = $1
FOR UPDATE`, chave).Scan(
		&estado.falhas,
		&estado.pausaAte,
		&estado.pausaSegundos,
		&estado.ultimaFalha,
	)
	if err == nil {
		return estado, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return estadoDoLimite{}, err
	}

	// A linha não existia na primeira leitura. O upsert adquire o bloqueio da
	// linha criada agora ou da que uma requisição concorrente tiver inserido.
	err = tx.QueryRow(ctx, `
INSERT INTO login_limits (subject)
VALUES ($1)
ON CONFLICT (subject) DO UPDATE SET updated_at = login_limits.updated_at
RETURNING failures, pause_until, pause_seconds, last_failure_at`, chave).Scan(
		&estado.falhas,
		&estado.pausaAte,
		&estado.pausaSegundos,
		&estado.ultimaFalha,
	)
	if err != nil {
		return estadoDoLimite{}, err
	}
	return estado, nil
}

// atualizarFalha grava a falha e decide a pausa sob o bloqueio já obtido por
// travarEstadoDoLimite. Devolve a espera quando a falha inicia ou renova a
// pausa; zero quando a resposta continua sendo a falha genérica.
func atualizarFalha(ctx context.Context, tx pgx.Tx, chave string, limite estadoDoLimite, agora time.Time) (time.Duration, error) {
	inicioDaJanela := agora.Add(-janelaDoLimite)
	recentes := make([]time.Time, 0, len(limite.falhas)+1)
	for _, falha := range limite.falhas {
		if !falha.Before(inicioDaJanela) {
			recentes = append(recentes, falha)
		}
	}
	recentes = append(recentes, agora)

	// Sem nova falha por trinta minutos, a sequência progressiva termina e a
	// próxima pausa volta a ser a inicial.
	pausaSegundos := limite.pausaSegundos
	if limite.ultimaFalha != nil && agora.Sub(*limite.ultimaFalha) >= reinicioDoLimite {
		pausaSegundos = 0
	}

	var espera time.Duration
	switch {
	case pausaSegundos > 0:
		// Falhar depois de uma pausa dobra a espera, limitada a quinze
		// minutos, ainda que a janela móvel tenha menos de dez falhas.
		espera = min(2*time.Duration(pausaSegundos)*time.Second, pausaMaximaDoLimite)
	case len(recentes) >= falhasAteAPausa:
		espera = pausaInicialDoLimite
	}

	var pausaAte *time.Time
	if espera > 0 {
		prazo := agora.Add(espera)
		pausaAte = &prazo
		pausaSegundos = int(espera / time.Second)
	} else {
		pausaSegundos = 0
	}

	if _, err := tx.Exec(ctx, `
UPDATE login_limits
SET failures = $2,
    pause_until = $3,
    pause_seconds = $4,
    last_failure_at = $5,
    updated_at = $5
WHERE subject = $1`, chave, recentes, pausaAte, pausaSegundos, agora); err != nil {
		return 0, fmt.Errorf("gravar a falha do limite: %w", err)
	}
	return espera, nil
}

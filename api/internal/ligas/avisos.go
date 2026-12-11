package ligas

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
)

// Tipos dos eventos de liga publicados na central e enfileirados para push.
// A chave estável de cada evento é "<tipo>:<etapaID>" e, só nas atualizações
// de logística, "<tipo>:<etapaID>:<revisão resultante>".
const (
	tipoEtapaAberta         = "league_stage_opened"
	tipoEtapaAtualizada     = "league_stage_updated"
	tipoEtapaCancelada      = "league_stage_cancelled"
	tipoConvocacaoPublicada = "callup_published"
)

// destinatarioDeLiga é um atleta que recebe o aviso na central, com a
// preferência de push de liga/cobranças lida no instante da mutação. A
// preferência só decide a fila de push: a central independe dela.
type destinatarioDeLiga struct {
	id       string
	pushLiga bool
}

// destinatariosDaCategoria devolve os atletas ativos da categoria da etapa,
// na ordem dos IDs. Conta pendente ou desativada, ficha de outra categoria
// e o admin ficam fora: só atleta ativo com ficha na categoria recebe.
func destinatariosDaCategoria(ctx context.Context, transacao pgx.Tx, categoria string) ([]destinatarioDeLiga, error) {
	linhas, err := transacao.Query(ctx, `
SELECT u.id::text, p.push_league_and_billing
FROM athlete_profiles p
JOIN users u ON u.id = p.user_id
WHERE p.category_id = $1
  AND u.role = 'athlete'
  AND u.status = 'active'
ORDER BY u.id`, categoria)
	if err != nil {
		return nil, fmt.Errorf("selecionar os destinatários do aviso de liga: %w", err)
	}
	defer linhas.Close()

	destinatarios := make([]destinatarioDeLiga, 0)
	for linhas.Next() {
		var destinatario destinatarioDeLiga
		if err := linhas.Scan(&destinatario.id, &destinatario.pushLiga); err != nil {
			return nil, fmt.Errorf("ler o destinatário do aviso de liga: %w", err)
		}
		destinatarios = append(destinatarios, destinatario)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("percorrer os destinatários do aviso de liga: %w", err)
	}
	return destinatarios, nil
}

// destinatariosConvocados resolve a preferência de liga de cada atleta da
// lista oficial já revalidada na publicação. A audiência da publicação é
// exatamente essa lista: mais ninguém recebe o aviso.
func destinatariosConvocados(ctx context.Context, transacao pgx.Tx, convocados []Convocado) ([]destinatarioDeLiga, error) {
	destinatarios := make([]destinatarioDeLiga, 0, len(convocados))
	for _, convocado := range convocados {
		var pushLiga bool
		err := transacao.QueryRow(ctx, `
SELECT push_league_and_billing
FROM athlete_profiles
WHERE user_id = $1::uuid`, convocado.ID).Scan(&pushLiga)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, fmt.Errorf("ler a preferência de liga do convocado: %w", ErrFichaAusente)
		}
		if err != nil {
			return nil, fmt.Errorf("ler a preferência de liga do convocado: %w", err)
		}
		destinatarios = append(destinatarios, destinatarioDeLiga{id: convocado.ID, pushLiga: pushLiga})
	}
	return destinatarios, nil
}

// conteudoDoAvisoDeLiga é o texto legível de A21 para cada evento. Ele só
// repete o título da etapa, que toda a audiência já pode ver.
func conteudoDoAvisoDeLiga(tipo, tituloEtapa string) (titulo, corpo string) {
	switch tipo {
	case tipoEtapaAberta:
		return "Etapa de liga aberta",
			fmt.Sprintf("A etapa %q foi aberta para a sua categoria. Confira em Convocações.", tituloEtapa)
	case tipoEtapaAtualizada:
		return "Etapa de liga atualizada",
			fmt.Sprintf("A data, o horário ou o local da etapa %q foram alterados. Confira em Convocações.", tituloEtapa)
	case tipoEtapaCancelada:
		return "Etapa de liga cancelada",
			fmt.Sprintf("A etapa %q foi cancelada. Confira em Convocações.", tituloEtapa)
	case tipoConvocacaoPublicada:
		return "Convocação publicada",
			fmt.Sprintf("A lista de convocados da etapa %q foi publicada. Confira em Convocações.", tituloEtapa)
	default:
		return "Aviso de liga",
			fmt.Sprintf("Novo aviso sobre a etapa %q. Confira em Convocações.", tituloEtapa)
	}
}

// registrarAvisosDeLiga grava, na transação da mutação, um aviso de A21 por
// destinatário e um item da fila de push por inscrição ativa de quem ligou a
// preferência de liga/cobranças. O aviso independe da preferência e da
// inscrição; a fila nasce com a origem explícita de liga (league_stage_id,
// sem treino e sem fase), a revisão da inscrição capturada e a mesma chave
// estável do aviso, ao qual fica vinculada. Qualquer falha — inclusive a da
// fila — devolve erro e desfaz a mutação inteira no rollback do chamador.
func registrarAvisosDeLiga(
	ctx context.Context,
	transacao pgx.Tx,
	etapaID, categoria, tipo, chave, tituloEtapa string,
	agora time.Time,
	destinatarios []destinatarioDeLiga,
) error {
	titulo, corpo := conteudoDoAvisoDeLiga(tipo, tituloEtapa)
	for _, destinatario := range destinatarios {
		aviso := notificacoes.NovoAviso{
			DestinatarioID: destinatario.id,
			CategoriaID:    &categoria,
			Tipo:           tipo,
			ChaveEvento:    chave,
			RecursoID:      &etapaID,
			Titulo:         titulo,
			Corpo:          corpo,
			CriadoEm:       agora,
		}
		if err := notificacoes.Publicar(ctx, transacao, aviso); err != nil {
			return err
		}
		if !destinatario.pushLiga {
			continue
		}

		// O vínculo com o aviso é lido pela chave do evento na mesma
		// transação: o ON CONFLICT do publicador preserva a linha original,
		// e a entrega aponta para ela mesmo numa repetição.
		var notificacaoID string
		err := transacao.QueryRow(ctx, `
SELECT id::text
FROM notifications
WHERE recipient_user_id = $1::uuid
  AND type = $2
  AND source_event_key = $3`, destinatario.id, tipo, chave).Scan(&notificacaoID)
		if err != nil {
			return fmt.Errorf("ler o aviso de liga para enfileirar o push: %w", err)
		}
		if _, err := transacao.Exec(ctx, `
INSERT INTO push_deliveries (
  source_event_key, subscription_id, notification_id, league_stage_id, subscription_revision
)
SELECT $1, s.id, $2::uuid, $3::uuid, s.revision
FROM push_subscriptions s
WHERE s.user_id = $4::uuid
  AND s.status = 'active'
ON CONFLICT (source_event_key, subscription_id) DO NOTHING`,
			chave, notificacaoID, etapaID, destinatario.id); err != nil {
			return fmt.Errorf("enfileirar o push do aviso de liga: %w", err)
		}
	}
	return nil
}

// registrarAvisoDeLigaParaCategoria publica o evento para todos os atletas
// ativos da categoria da etapa: abertura, mudança de logística e
// cancelamento.
func registrarAvisoDeLigaParaCategoria(
	ctx context.Context,
	transacao pgx.Tx,
	etapaID, categoria, tipo, chave, tituloEtapa string,
	agora time.Time,
) error {
	destinatarios, err := destinatariosDaCategoria(ctx, transacao, categoria)
	if err != nil {
		return err
	}
	return registrarAvisosDeLiga(ctx, transacao, etapaID, categoria, tipo, chave, tituloEtapa, agora, destinatarios)
}

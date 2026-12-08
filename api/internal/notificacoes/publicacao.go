// Package notificacoes grava e lê a caixa de avisos interna de D5. A
// publicação é a única porta de escrita: cada aviso identifica destinatário,
// tipo e uma chave estável do evento de negócio, e a restrição única da tabela
// torna retries inofensivos sem sobrescrever o conteúdo nem a leitura original.
// Não há API pública de criação de avisos.
package notificacoes

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

// ExecutorDePublicacao é o subconjunto de escrita comum entre o pool da API e
// uma transação pgx. O produtor pode publicar sozinho ou junto do evento de
// domínio, na mesma transação, com a mesma chave estável.
type ExecutorDePublicacao interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
}

// NovoAviso é o contrato de publicação dos módulos produtores. Categoria e
// recurso são opcionais; recurso é a referência do próprio módulo para o
// destino interno do aviso.
type NovoAviso struct {
	DestinatarioID string
	CategoriaID    *string
	Tipo           string
	ChaveEvento    string
	RecursoID      *string
	Titulo         string
	Corpo          string
	CriadoEm       time.Time
}

// Publicar grava um aviso novo e não faz nada quando o mesmo evento do mesmo
// tipo já foi publicado para o mesmo destinatário. A chave estável é a do
// evento de negócio: repetir a publicação preserva a linha, o conteúdo e o
// read_at originais, sem devolver erro ao produtor.
//
// Tipo, chave do evento, título e corpo são obrigatórios: um valor vazio ou só
// com espaços falha antes de qualquer escrita, sem chegar à restrição única.
func Publicar(ctx context.Context, banco ExecutorDePublicacao, aviso NovoAviso) error {
	if err := exigirConteudoDoAviso(aviso); err != nil {
		return err
	}

	criadoEm := aviso.CriadoEm
	if criadoEm.IsZero() {
		criadoEm = time.Now().UTC()
	}

	// O pool e a transação recebem o valor direto: nil vira NULL, sem
	// depender da conversão de ponteiros do driver.
	var categoria, recurso any
	if aviso.CategoriaID != nil {
		categoria = *aviso.CategoriaID
	}
	if aviso.RecursoID != nil {
		recurso = *aviso.RecursoID
	}

	_, err := banco.Exec(ctx, `
INSERT INTO notifications (
  recipient_user_id, category_id, type, source_event_key, resource_id, title, body, created_at
)
VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8)
ON CONFLICT (recipient_user_id, type, source_event_key) DO NOTHING`,
		aviso.DestinatarioID,
		categoria,
		aviso.Tipo,
		aviso.ChaveEvento,
		recurso,
		aviso.Titulo,
		aviso.Corpo,
		criadoEm,
	)
	if err != nil {
		return fmt.Errorf("publicar o aviso %q: %w", aviso.Tipo, err)
	}
	return nil
}

// exigirConteudoDoAviso recusa o aviso que não tem tipo, chave do evento,
// título ou corpo legíveis. A checagem apara só para decidir a ausência: o
// conteúdo gravado é exatamente o recebido do produtor.
func exigirConteudoDoAviso(aviso NovoAviso) error {
	campos := []struct {
		nome  string
		valor string
	}{
		{"tipo", aviso.Tipo},
		{"chave do evento", aviso.ChaveEvento},
		{"título", aviso.Titulo},
		{"corpo", aviso.Corpo},
	}
	for _, campo := range campos {
		if strings.TrimSpace(campo.valor) == "" {
			return fmt.Errorf("publicar o aviso: %s obrigatório vazio", campo.nome)
		}
	}
	return nil
}

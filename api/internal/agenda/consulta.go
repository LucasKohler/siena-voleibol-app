package agenda

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// ListarDoAdmin devolve os eventos do recorte administrativo selecionado:
// um slug lista os eventos da categoria mais os gerais ("all"); "all"
// lista todos. Canceladas aparecem marcadas, em ordem de início e ID.
func (s *Servico) ListarDoAdmin(ctx context.Context, usuarioID string, versaoDaSessao int, categoriaID string) ([]Evento, error) {
	var eventos []Evento

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		if err := validarAdmin(ctx, leitor, usuarioID, versaoDaSessao); err != nil {
			return err
		}

		condicao := ""
		argumentos := []any{}
		switch categoriaID {
		case "all":
			// Audiência geral selecionada no recorte: todos os eventos.
		default:
			if err := categoriaNoCatalogo(ctx, leitor, categoriaID); err != nil {
				return err
			}
			condicao = `WHERE category_id = $1 OR category_id IS NULL`
			argumentos = []any{categoriaID}
		}

		var err error
		eventos, err = consultarEventos(ctx, leitor, condicao, argumentos)
		return err
	})
	if err != nil {
		return nil, err
	}
	return eventos, nil
}

// DetalheDoAdmin devolve a ocorrência pelo ID, vigente ou cancelada, sem
// depender da categoria selecionada no formulário.
func (s *Servico) DetalheDoAdmin(ctx context.Context, usuarioID string, versaoDaSessao int, eventoID string) (Evento, error) {
	var evento Evento

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		if err := validarAdmin(ctx, leitor, usuarioID, versaoDaSessao); err != nil {
			return err
		}
		var err error
		evento, err = consultarEvento(ctx, leitor, eventoID)
		return err
	})
	if err != nil {
		return Evento{}, err
	}
	return evento, nil
}

// consultarEventos lê o DTO completo na ordenação estável de início e ID.
func consultarEventos(ctx context.Context, leitor leitorSQL, condicao string, argumentos []any) ([]Evento, error) {
	linhas, err := leitor.Query(ctx, colunasDoEvento+"\n"+condicao+`
ORDER BY starts_at, id`, argumentos...)
	if err != nil {
		return nil, fmt.Errorf("consultar os eventos da agenda: %w", err)
	}
	defer linhas.Close()

	eventos := make([]Evento, 0)
	for linhas.Next() {
		evento, err := escanearEvento(linhas)
		if err != nil {
			return nil, fmt.Errorf("ler o evento da agenda: %w", err)
		}
		eventos = append(eventos, evento)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("ler os eventos da agenda: %w", err)
	}
	return eventos, nil
}

// consultarEvento busca uma ocorrência pelo ID na visão ou transação
// corrente. ID malformado responde como ocorrência inexistente.
func consultarEvento(ctx context.Context, leitor leitorSQL, eventoID string) (Evento, error) {
	if !idDeEventoValido(eventoID) {
		return Evento{}, ErrNaoEncontrado
	}

	evento, err := escanearEvento(leitor.QueryRow(ctx, colunasDoEvento+`
WHERE id = $1::uuid`, eventoID))
	if errors.Is(err, pgx.ErrNoRows) {
		return Evento{}, ErrNaoEncontrado
	}
	if err != nil {
		return Evento{}, fmt.Errorf("consultar o evento da agenda: %w", err)
	}
	return evento, nil
}

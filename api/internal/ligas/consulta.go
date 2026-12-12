package ligas

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

// ListarDoAdmin devolve as etapas da categoria selecionada, incluídas as
// canceladas com o estado explícito, ordenadas por início e ID.
func (s *Servico) ListarDoAdmin(ctx context.Context, usuarioID string, versaoDaSessao int, categoria string) ([]Etapa, error) {
	var etapas []Etapa

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		if err := validarAdmin(ctx, leitor, usuarioID, versaoDaSessao); err != nil {
			return err
		}
		categoria = strings.TrimSpace(categoria)
		if err := categoriaNoCatalogo(ctx, leitor, categoria); err != nil {
			return err
		}
		var err error
		etapas, err = consultarEtapasDaCategoria(ctx, leitor, categoria)
		return err
	})
	if err != nil {
		return nil, err
	}
	return etapas, nil
}

// DetalheDoAdmin devolve a etapa pelo ID, sem depender da categoria
// selecionada no formulário.
func (s *Servico) DetalheDoAdmin(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string) (Etapa, error) {
	var etapa Etapa

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		if err := validarAdmin(ctx, leitor, usuarioID, versaoDaSessao); err != nil {
			return err
		}
		var err error
		etapa, err = consultarEtapa(ctx, leitor, etapaID, nil)
		return err
	})
	if err != nil {
		return Etapa{}, err
	}
	return etapa, nil
}

// ListarDoAtleta devolve as etapas da categoria da ficha da sessão, incluídas
// as canceladas, na mesma ordenação do admin.
func (s *Servico) ListarDoAtleta(ctx context.Context, usuarioID string, versaoDaSessao int) ([]Etapa, error) {
	var etapas []Etapa

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDoAtleta(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}
		etapas, err = consultarEtapasDaCategoria(ctx, leitor, categoria)
		return err
	})
	if err != nil {
		return nil, err
	}
	return etapas, nil
}

// DetalheDoAtleta devolve a etapa da categoria da sessão com a
// disponibilidade efetiva pelo relógio oficial e a resposta somente do
// titular. Etapa de outra categoria e ID malformado respondem como
// inexistentes, sem revelar a etapa alheia.
func (s *Servico) DetalheDoAtleta(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string) (DetalheDoAtleta, error) {
	var detalhe DetalheDoAtleta

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDoAtleta(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}
		etapa, err := consultarEtapa(ctx, leitor, etapaID, &categoria)
		if err != nil {
			return err
		}

		disponibilidade, err := consultarDisponibilidadeDoTitular(ctx, leitor, etapaID, usuarioID)
		if err != nil {
			return err
		}
		detalhe = DetalheDoAtleta{
			Etapa:                 etapa,
			DisponibilidadeAberta: disponibilidadeAberta(etapa, s.agora()),
			Disponibilidade:       disponibilidade,
		}
		return nil
	})
	if err != nil {
		return DetalheDoAtleta{}, err
	}
	return detalhe, nil
}

// consultarEtapasDaCategoria lê as etapas da categoria com as vagas das seis
// posições na mesma visão, ordenadas por início e ID.
func consultarEtapasDaCategoria(ctx context.Context, leitor leitorSQL, categoria string) ([]Etapa, error) {
	linhas, err := leitor.Query(ctx, colunasDaEtapa+`
WHERE category_id = $1
ORDER BY starts_at, id`, categoria)
	if err != nil {
		return nil, fmt.Errorf("consultar as etapas: %w", err)
	}

	etapas := make([]Etapa, 0)
	indices := make(map[string]int)
	for linhas.Next() {
		etapa, err := escanearEtapa(linhas)
		if err != nil {
			linhas.Close()
			return nil, fmt.Errorf("ler a etapa: %w", err)
		}
		indices[etapa.ID] = len(etapas)
		etapas = append(etapas, etapa)
	}
	if err := linhas.Err(); err != nil {
		linhas.Close()
		return nil, fmt.Errorf("ler as etapas: %w", err)
	}
	linhas.Close()

	if len(etapas) == 0 {
		return etapas, nil
	}

	vagas, err := leitor.Query(ctx, `
SELECT s.stage_id::text, s.position_group, s.vacancies
FROM league_stage_position_slots s
JOIN league_stages st ON st.id = s.stage_id
WHERE st.category_id = $1`, categoria)
	if err != nil {
		return nil, fmt.Errorf("consultar as vagas das etapas: %w", err)
	}
	defer vagas.Close()

	for vagas.Next() {
		var (
			etapaID string
			grupo   string
			quant   int
		)
		if err := vagas.Scan(&etapaID, &grupo, &quant); err != nil {
			return nil, fmt.Errorf("ler a vaga de um grupo da etapa: %w", err)
		}
		if indice, presente := indices[etapaID]; presente {
			etapas[indice].Vagas[grupo] = quant
		}
	}
	if err := vagas.Err(); err != nil {
		return nil, fmt.Errorf("ler as vagas das etapas: %w", err)
	}
	return etapas, nil
}

// consultarEtapa busca uma etapa pelo ID, opcionalmente recortada pela
// categoria. ID malformado responde como etapa inexistente.
func consultarEtapa(ctx context.Context, leitor leitorSQL, etapaID string, categoria *string) (Etapa, error) {
	if !idDeEtapaValido(etapaID) {
		return Etapa{}, ErrNaoEncontrado
	}

	consulta := colunasDaEtapa + `
WHERE id = $1::uuid`
	argumentos := []any{etapaID}
	if categoria != nil {
		consulta += ` AND category_id = $2`
		argumentos = append(argumentos, *categoria)
	}

	etapa, err := escanearEtapa(leitor.QueryRow(ctx, consulta, argumentos...))
	if errors.Is(err, pgx.ErrNoRows) {
		return Etapa{}, ErrNaoEncontrado
	}
	if err != nil {
		return Etapa{}, fmt.Errorf("consultar a etapa: %w", err)
	}
	if err := carregarVagas(ctx, leitor, etapaID, etapa.Vagas); err != nil {
		return Etapa{}, err
	}
	return etapa, nil
}

// consultarDisponibilidadeDoTitular lê somente a resposta do atleta da
// sessão; a ausência de linha devolve nil, a revisão implícita zero.
func consultarDisponibilidadeDoTitular(ctx context.Context, leitor leitorSQL, etapaID, usuarioID string) (*Disponibilidade, error) {
	var disponibilidade Disponibilidade
	err := leitor.QueryRow(ctx, `
SELECT available, revision
FROM stage_availabilities
WHERE stage_id = $1::uuid AND athlete_id = $2::uuid`, etapaID, usuarioID).Scan(
		&disponibilidade.Disponivel, &disponibilidade.Revisao)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("consultar a disponibilidade do atleta: %w", err)
	}
	return &disponibilidade, nil
}

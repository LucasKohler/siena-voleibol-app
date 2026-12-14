package agenda_test

// Testes de domínio da projeção legada de etapas que a Agenda unificada
// precisa preservar (change agenda, tarefa 3.1): o contrato HTTP novo
// (itens do mês, próximos, detalhe e aniversários) está congelado e
// exercitado pelo roteador real em
// api/internal/httpapi/agenda_atleta_test.go; aqui fica, sem duplicar
// aquele arquivo, a semântica exata no serviço do contrato anterior de
// ligas — AgendaDoAtleta, que alimenta GET /api/atleta/agenda e cuja
// projeção enxuta a 3.2 vai reutilizar/compor sem alterar resposta,
// parâmetros nem erros.
//
// Nenhum símbolo futuro do pacote agenda é referenciado: o pacote de
// produção ainda não existe e o arquivo precisa compilar sem ele. Sem
// SIENA_TEST_DATABASE_URL o dbtest pula antes de abrir qualquer banco
// e o gate de compilação fica verde; com o banco, este legado já
// implementado passa e o vermelho esperado da tarefa fica nos testes
// HTTP das rotas novas (404 enquanto a 3.2 não existe).
//
// O serviço chamado direto é ligas.Servico.AgendaDoAtleta(ctx,
// usuarioID, versaoDaSessao, inicio, fim) ([]EtapaDaAgenda, error):
// devolve as etapas não canceladas da categoria da sessão com início
// em [inicio, fim), ordenadas por início e ID, somente com
// id/liga/título/início/local. Intervalo vazio ou invertido responde
// ErrValidacao; sessão revogada, ErrSessaoRevogada; papel/status que
// não são de atleta ativo, ErrPapelNaoAutorizado; atleta ativo sem
// ficha, ErrFichaAusente.

import (
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
)

// ambienteConsultaAgenda31 reúne o banco descartável e o serviço de
// ligas já publicado, chamado como a camada HTTP o chama.
type ambienteConsultaAgenda31 struct {
	pool    *pgxpool.Pool
	servico *ligas.Servico
}

func novoAmbienteConsultaAgenda31(t *testing.T) *ambienteConsultaAgenda31 {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}
	return &ambienteConsultaAgenda31{pool: pool, servico: ligas.NovoServico(pool)}
}

// criarContaConsulta31 grava uma conta sintética e devolve id/versão,
// como as demais fixtures de serviço deste repositório.
func (a *ambienteConsultaAgenda31) criarContaConsulta31(t *testing.T, email, papel, status string) (string, int) {
	t.Helper()

	var id string
	var versao int
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', $2, $3)
RETURNING id::text, session_version`, email, papel, status).Scan(&id, &versao)
	if err != nil {
		t.Fatalf("criar a conta sintética %q: %v", email, err)
	}
	return id, versao
}

// criarAtletaConsulta31 grava conta de atleta e a ficha que fixa a
// categoria aprovada da sessão.
func (a *ambienteConsultaAgenda31) criarAtletaConsulta31(t *testing.T, email, nome, categoria, status string) (string, int) {
	t.Helper()

	id, versao := a.criarContaConsulta31(t, email, "athlete", status)
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, $2, '1998-03-14'::date, 'Levantadora', $3)`, id, nome, categoria); err != nil {
		t.Fatalf("criar a ficha sintética %q: %v", email, err)
	}
	return id, versao
}

// inserirEtapaConsulta31 grava uma etapa sem vagas: a projeção da
// agenda lê só league_stages, e a cronologia prazo < previsão < início
// é a que o banco exige.
func (a *ambienteConsultaAgenda31) inserirEtapaConsulta31(t *testing.T, id, categoria, titulo string, inicio time.Time, cancelada bool) string {
	t.Helper()

	status := "open_availability"
	var cancelado any
	if cancelada {
		status = "cancelled"
		cancelado = inicio.AddDate(0, 0, -4)
	}
	var gravado string
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO league_stages (id, category_id, league_name, title, starts_at, location,
                           availability_deadline_at, publication_forecast_at, status, cancelled_at)
VALUES ($1::uuid, $2, 'Liga Consulta', $3, $4, 'Quadra da Consulta', $5, $6, $7, $8)
RETURNING id::text`,
		id, categoria, titulo, inicio,
		inicio.AddDate(0, 0, -10), inicio.AddDate(0, 0, -5), status, cancelado).Scan(&gravado)
	if err != nil {
		t.Fatalf("inserir a etapa sintética %q: %v", titulo, err)
	}
	return gravado
}

// idsDaEtapasConsulta31 extrai os IDs na ordem devolvida.
func idsDaEtapasConsulta31(etapas []ligas.EtapaDaAgenda) []string {
	ids := make([]string, 0, len(etapas))
	for _, etapa := range etapas {
		ids = append(ids, etapa.ID)
	}
	return ids
}

// TestAgendaConsulta31LegadoJanelaExataEAutorizacao prova a fronteira
// semiaberta [inicio, fim) do contrato anterior — início inclusivo,
// fim exclusivo —, o desempate por ID no mesmo instante, o recorte
// pela categoria/ficha da sessão (incluindo canceladas de fora) e os
// erros de autorização/validação que a rota legada traduz.
func TestAgendaConsulta31LegadoJanelaExataEAutorizacao(t *testing.T) {
	a := novoAmbienteConsultaAgenda31(t)
	ctx := t.Context()

	femID, femVersao := a.criarAtletaConsulta31(t,
		"agenda.consulta.fem@siena.invalid", "Atleta Fem da Consulta", "fem_base", "active")
	mascID, mascVersao := a.criarAtletaConsulta31(t,
		"agenda.consulta.masc@siena.invalid", "Atleta Masc da Consulta", "masc_comp", "active")
	pendenteID, pendenteVersao := a.criarAtletaConsulta31(t,
		"agenda.consulta.pendente@siena.invalid", "Pendente da Consulta", "fem_base", "pending_approval")
	adminID, adminVersao := a.criarContaConsulta31(t,
		"agenda.consulta.admin@siena.invalid", "admin", "active")
	semFichaID, semFichaVersao := a.criarContaConsulta31(t,
		"agenda.consulta.semficha@siena.invalid", "athlete", "active")

	// Janela de março civil do clube expressa nos instantes que o
	// contrato legado recebe: [01/03 00:00 -03:00, 01/04 00:00 -03:00).
	inicio := time.Date(2027, time.March, 1, 3, 0, 0, 0, time.UTC)
	fim := time.Date(2027, time.April, 1, 3, 0, 0, 0, time.UTC)

	a.inserirEtapaConsulta31(t, "00000000-0000-4000-8000-0000000000a1", "fem_base",
		"Etapa Antes da Janela", inicio.Add(-time.Second), false)
	noInicio := a.inserirEtapaConsulta31(t, "00000000-0000-4000-8000-0000000000a2", "fem_base",
		"Etapa no Inicio da Janela", inicio, false)
	// O empate entra fora de ordem de UUID de propósito.
	a.inserirEtapaConsulta31(t, "00000000-0000-4000-8000-000000000002", "fem_base",
		"Etapa do Empate Consulta B", inicio.AddDate(0, 0, 10), false)
	empateA := a.inserirEtapaConsulta31(t, "00000000-0000-4000-8000-000000000001", "fem_base",
		"Etapa do Empate Consulta A", inicio.AddDate(0, 0, 10), false)
	dentro := a.inserirEtapaConsulta31(t, "00000000-0000-4000-8000-0000000000a3", "fem_base",
		"Etapa Dentro da Janela", inicio.AddDate(0, 0, 20), false)
	a.inserirEtapaConsulta31(t, "00000000-0000-4000-8000-0000000000a4", "fem_base",
		"Etapa no Fim da Janela", fim, false)
	a.inserirEtapaConsulta31(t, "00000000-0000-4000-8000-0000000000a5", "fem_base",
		"Etapa Cancelada da Consulta", inicio.AddDate(0, 0, 5), true)
	etapaMasc := a.inserirEtapaConsulta31(t, "00000000-0000-4000-8000-0000000000a6", "masc_comp",
		"Etapa Masc da Consulta", inicio.AddDate(0, 0, 5), false)

	etapas, err := a.servico.AgendaDoAtleta(ctx, femID, femVersao, inicio, fim)
	if err != nil {
		t.Fatalf("AgendaDoAtleta da fem: %v", err)
	}
	esperadas := []string{noInicio, empateA, "00000000-0000-4000-8000-000000000002", dentro}
	obtidas := idsDaEtapasConsulta31(etapas)
	if len(obtidas) != len(esperadas) {
		t.Fatalf("etapas da janela = %v, quer %v", obtidas, esperadas)
	}
	for i, esperada := range esperadas {
		if obtidas[i] != esperada {
			t.Fatalf("etapas da janela = %v, quer %v (início, depois ID no empate)", obtidas, esperadas)
		}
	}
	primeira := etapas[0]
	if primeira.Liga != "Liga Consulta" || primeira.Titulo != "Etapa no Inicio da Janela" ||
		primeira.Local != "Quadra da Consulta" || !primeira.Inicio.Equal(inicio) {
		t.Errorf("primeira etapa = %+v, quer liga/título/local/início da fixture no início inclusivo", primeira)
	}

	etapasMasc, err := a.servico.AgendaDoAtleta(ctx, mascID, mascVersao, inicio, fim)
	if err != nil {
		t.Fatalf("AgendaDoAtleta do masc: %v", err)
	}
	if ids := idsDaEtapasConsulta31(etapasMasc); len(ids) != 1 || ids[0] != etapaMasc {
		t.Errorf("etapas do masc = %v, quer só a etapa da própria categoria %q", ids, etapaMasc)
	}

	// Intervalo vazio/invertido e autorização revalidada na leitura.
	casos := []struct {
		nome    string
		chamada func() error
		erro    error
	}{
		{"intervalo vazio", func() error {
			_, err := a.servico.AgendaDoAtleta(ctx, femID, femVersao, inicio, inicio)
			return err
		}, ligas.ErrValidacao},
		{"intervalo invertido", func() error {
			_, err := a.servico.AgendaDoAtleta(ctx, femID, femVersao, fim, inicio)
			return err
		}, ligas.ErrValidacao},
		{"versão de sessão divergente", func() error {
			_, err := a.servico.AgendaDoAtleta(ctx, femID, femVersao+99, inicio, fim)
			return err
		}, ligas.ErrSessaoRevogada},
		{"admin na leitura do atleta", func() error {
			_, err := a.servico.AgendaDoAtleta(ctx, adminID, adminVersao, inicio, fim)
			return err
		}, ligas.ErrPapelNaoAutorizado},
		{"atleta pendente", func() error {
			_, err := a.servico.AgendaDoAtleta(ctx, pendenteID, pendenteVersao, inicio, fim)
			return err
		}, ligas.ErrPapelNaoAutorizado},
		{"atleta ativo sem ficha", func() error {
			_, err := a.servico.AgendaDoAtleta(ctx, semFichaID, semFichaVersao, inicio, fim)
			return err
		}, ligas.ErrFichaAusente},
	}
	for _, caso := range casos {
		if err := caso.chamada(); !errors.Is(err, caso.erro) {
			t.Errorf("%s: erro = %v, quer %v", caso.nome, err, caso.erro)
		}
	}
}

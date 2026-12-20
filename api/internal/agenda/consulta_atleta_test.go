package agenda

import (
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
)

// TestCombinarItensPropagaConvocacaoAbertaDaEtapa confere que o sinal
// calculado na projeção de ligas chega ao item unificado de origem liga,
// mantendo-o falso nas demais origens.
func TestCombinarItensPropagaConvocacaoAbertaDaEtapa(t *testing.T) {
	inicio := time.Date(2027, time.March, 10, 20, 0, 0, 0, time.UTC)
	itens := combinarItens(
		[]ItemDaAgenda{{Origem: "evento", ID: "00000000-0000-4000-8000-000000000003", Tipo: "friendly", Titulo: "Evento", Inicio: inicio, Local: "Ginásio", Destino: "/agenda?evento=3"}},
		[]ligas.EtapaDaAgenda{
			{ID: "00000000-0000-4000-8000-000000000001", Liga: "Liga", Titulo: "Aberta", Inicio: inicio, Local: "Quadra 1", ConvocacaoAberta: true},
			{ID: "00000000-0000-4000-8000-000000000002", Liga: "Liga", Titulo: "Fechada", Inicio: inicio, Local: "Quadra 2", ConvocacaoAberta: false},
		},
		nil,
	)
	if len(itens) != 3 {
		t.Fatalf("itens = %d, quer evento e duas etapas", len(itens))
	}
	porID := make(map[string]ItemDaAgenda, len(itens))
	for _, item := range itens {
		porID[item.ID] = item
	}
	if !porID["00000000-0000-4000-8000-000000000001"].ConvocacaoAberta {
		t.Errorf("etapa aberta sem ConvocacaoAberta no item unificado: %+v", porID["00000000-0000-4000-8000-000000000001"])
	}
	if porID["00000000-0000-4000-8000-000000000002"].ConvocacaoAberta {
		t.Errorf("etapa fechada marcada como aberta: %+v", porID["00000000-0000-4000-8000-000000000002"])
	}
	if porID["00000000-0000-4000-8000-000000000003"].ConvocacaoAberta {
		t.Errorf("evento marcado como convocação aberta: %+v", porID["00000000-0000-4000-8000-000000000003"])
	}
}

// TestProximoMes confere a virada de mês usada por mes_seguinte,
// inclusive dezembro para janeiro e valores fora do intervalo.
func TestProximoMes(t *testing.T) {
	casos := []struct {
		mes  int
		quer int
	}{
		{1, 2},
		{2, 3},
		{6, 7},
		{11, 12},
		{12, 1},
		{0, 1},
		{-1, 1},
		{13, 1},
	}
	for _, caso := range casos {
		if obtido := proximoMes(caso.mes); obtido != caso.quer {
			t.Errorf("proximoMes(%d) = %d, quer %d", caso.mes, obtido, caso.quer)
		}
	}
}

// TestProximosItensBaseNaoProjetaEtapasDeLiga cobre o recorte da Home:
// etapas de liga de três etapas mais cedo não podem ocupar o limite de três
// itens e esconder o treino seguinte da atleta de Base, enquanto a categoria
// de Competição continua projetando as mesmas etapas.
func TestProximosItensBaseNaoProjetaEtapasDeLiga(t *testing.T) {
	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	agora := time.Date(2027, time.March, 10, 12, 0, 0, 0, time.UTC)

	criarAtleta := func(email, nome, categoria string) (string, int) {
		t.Helper()
		var id string
		var versao int
		if err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', 'athlete', 'active')
RETURNING id::text, session_version`, email).Scan(&id, &versao); err != nil {
			t.Fatalf("criar a conta %q: %v", email, err)
		}
		if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, $2, '1998-03-14'::date, 'Levantadora', $3)`, id, nome, categoria); err != nil {
			t.Fatalf("criar a ficha %q: %v", email, err)
		}
		return id, versao
	}

	inserirTreino := func(categoria, titulo string, inicio time.Time) string {
		t.Helper()
		var id string
		if err := pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, location)
VALUES ($1, $2, $3, 'Quadra dos Próximos')
RETURNING id::text`, categoria, titulo, inicio).Scan(&id); err != nil {
			t.Fatalf("inserir o treino %q: %v", titulo, err)
		}
		return id
	}

	inserirEtapa := func(id, categoria, titulo string, inicio time.Time) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), `
INSERT INTO league_stages (id, category_id, league_name, title, starts_at, location,
                           availability_deadline_at, publication_forecast_at, status)
VALUES ($1::uuid, $2, 'Liga dos Próximos', $3, $4, 'Ginásio dos Próximos', $5, $6, 'open_availability')`,
			id, categoria, titulo, inicio, inicio.AddDate(0, 0, -10), inicio.AddDate(0, 0, -5)); err != nil {
			t.Fatalf("inserir a etapa %q: %v", titulo, err)
		}
	}

	baseID, baseVersao := criarAtleta("proximos.base@siena.invalid", "Atleta Base dos Próximos", "fem_base")
	compID, compVersao := criarAtleta("proximos.comp@siena.invalid", "Atleta Competição dos Próximos", "fem_comp")

	for i := 1; i <= 3; i++ {
		inserirEtapa(
			"b0000000-0000-4000-8000-00000000000"+string(rune('0'+i)),
			"fem_base",
			"Etapa da Base "+string(rune('0'+i)),
			agora.Add(time.Duration(i)*time.Hour),
		)
		inserirEtapa(
			"c0000000-0000-4000-8000-00000000000"+string(rune('0'+i)),
			"fem_comp",
			"Etapa da Competição "+string(rune('0'+i)),
			agora.Add(time.Duration(i)*time.Hour),
		)
	}
	treinoDaBase := inserirTreino("fem_base", "Treino da Base depois das etapas", agora.Add(4*time.Hour))
	inserirTreino("fem_comp", "Treino da Competição depois das etapas", agora.Add(4*time.Hour))

	servico := NovoServicoComRelogio(pool, func() time.Time { return agora })

	itensBase, err := servico.ProximosItens(t.Context(), baseID, baseVersao)
	if err != nil {
		t.Fatalf("ProximosItens da Base: %v", err)
	}
	if len(itensBase) != 1 || itensBase[0].ID != treinoDaBase || itensBase[0].Tipo != "treino" {
		t.Fatalf("próximos da Base = %+v, quer só o treino %q depois das etapas ignoradas", itensBase, treinoDaBase)
	}

	itensComp, err := servico.ProximosItens(t.Context(), compID, compVersao)
	if err != nil {
		t.Fatalf("ProximosItens da Competição: %v", err)
	}
	if len(itensComp) != 3 {
		t.Fatalf("próximos da Competição = %d itens, quer o limite de três etapas: %+v", len(itensComp), itensComp)
	}
	for i, item := range itensComp {
		if item.Tipo != "competicao" {
			t.Errorf("próximo[%d] da Competição = %+v, quer etapa de liga projetada", i, item)
		}
	}
}

package agenda_test

// Cobertura determinística do nascimento em 29 de fevereiro em A10
// (change agenda, tarefa 3.2): o filtro é só pelo mês do nascimento, então
// quem nasceu em 29/02 aparece em todo fevereiro — inclusive em ano não
// bissexto, quando hoje nunca é 29 e o destaque não ativa — e coincide
// com hoje no 29/02 do ano bissexto. O relógio injetado fixa o fevereiro
// sob teste; o roteador real dos testes congelados de 3.1 não injeta
// relógio, por isso a fronteira fica aqui no serviço, com o banco de
// teste do dbtest como as demais suítes do pacote.

import (
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/agenda"
)

// TestAniversarios29DeFevereiroComRelogioInjetado fixa fevereiro de 2027
// (não bissexto) e o 29/02 de 2028 (bissexto) pelo relógio do serviço e
// confere a presença da atleta de 29/02 com dia/mês projetados, a
// exclusão da pendente e o mês corrente sem parâmetro.
func TestAniversarios29DeFevereiroComRelogioInjetado(t *testing.T) {
	a := novoAmbienteConsultaAgenda31(t)
	ctx := t.Context()

	criar := func(email, nome, categoria, status, nascimento string) (string, int) {
		t.Helper()
		var id string
		var versao int
		if err := a.pool.QueryRow(ctx, `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', 'athlete', $2)
RETURNING id::text, session_version`, email, status).Scan(&id, &versao); err != nil {
			t.Fatalf("criar a conta %q: %v", email, err)
		}
		if _, err := a.pool.Exec(ctx, `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, $2, $3::date, 'Levantadora', $4)`, id, nome, nascimento, categoria); err != nil {
			t.Fatalf("criar a ficha %q: %v", email, err)
		}
		return id, versao
	}

	consultaID, consultaVersao := criar("agenda29fev.consulta@siena.invalid",
		"Consulta Fevereiro", "fem_base", "active", "2000-02-10")
	criar("agenda29fev.bissexta@siena.invalid",
		"Bissexta VinteNove", "masc_comp", "active", "2000-02-29")
	criar("agenda29fev.pendente@siena.invalid",
		"Pendente Fevereiro", "fem_base", "pending_approval", "2000-02-01")

	// Fevereiro de 2027 (não bissexto), dia 15 no fuso do clube.
	servico2027 := agenda.NovoServicoComRelogio(a.pool, func() time.Time {
		return time.Date(2027, time.February, 15, 15, 0, 0, 0, time.UTC)
	})
	aniv, err := servico2027.Aniversarios(ctx, consultaID, consultaVersao)
	if err != nil {
		t.Fatalf("Aniversarios em fev/2027: %v", err)
	}
	if aniv.Mes != 2 || aniv.Hoje != 15 {
		t.Fatalf("referência = mes %d hoje %d, quer 2/15: %+v", aniv.Mes, aniv.Hoje, aniv)
	}
	porNome := map[string]agenda.Aniversariante{}
	for _, item := range aniv.Aniversariantes {
		porNome[item.Nome] = item
	}
	if len(aniv.Aniversariantes) != 2 {
		t.Fatalf("aniversariantes = %+v, quer só as duas ativas de fevereiro", aniv.Aniversariantes)
	}
	bissexta, ok := porNome["Bissexta VinteNove"]
	if !ok || bissexta.Dia != 29 || bissexta.Mes != 2 {
		t.Fatalf("29/02 fora da lista ou com dia/mês errados: %+v", aniv.Aniversariantes)
	}
	if bissexta.Dia == aniv.Hoje && bissexta.Mes == aniv.Mes {
		t.Errorf("destaque de hoje ativou para 29/02 em ano não bissexto: %+v", aniv)
	}
	if _, ok := porNome["Pendente Fevereiro"]; ok {
		t.Errorf("atleta pendente entrou na lista: %+v", aniv.Aniversariantes)
	}

	// O mês sem parâmetro, com o mesmo relógio, é fevereiro corrente.
	pagina, err := servico2027.ItensDoMes(ctx, consultaID, consultaVersao, "")
	if err != nil {
		t.Fatalf("ItensDoMes sem mes com relógio injetado: %v", err)
	}
	if pagina.Mes != "2027-02" || pagina.Itens == nil {
		t.Fatalf("página = %+v, quer 2027-02 com lista não nula", pagina)
	}

	// 29/02 de 2028 (bissexto): hoje é 29 e o destaque coincide.
	servico2028 := agenda.NovoServicoComRelogio(a.pool, func() time.Time {
		return time.Date(2028, time.February, 29, 15, 0, 0, 0, time.UTC)
	})
	anivBissexto, err := servico2028.Aniversarios(ctx, consultaID, consultaVersao)
	if err != nil {
		t.Fatalf("Aniversarios em fev/2028: %v", err)
	}
	if anivBissexto.Hoje != 29 {
		t.Fatalf("hoje = %d, quer 29: %+v", anivBissexto.Hoje, anivBissexto)
	}
	achou := false
	for _, item := range anivBissexto.Aniversariantes {
		if item.Nome == "Bissexta VinteNove" && item.Dia == anivBissexto.Hoje && item.Mes == anivBissexto.Mes {
			achou = true
		}
	}
	if !achou {
		t.Errorf("29/02 não coincidiu com hoje no ano bissexto: %+v", anivBissexto.Aniversariantes)
	}
}

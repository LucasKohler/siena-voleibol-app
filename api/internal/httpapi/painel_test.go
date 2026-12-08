package httpapi_test

// Testes do requisito "Painel e seletor fixo de categoria" e de "Badges e fila
// por categoria" (spec painel-administrativo) e de D6 do design: a consulta
// agregada de B01 sobre o PostgreSQL descartável do teste.
//
// O contrato mínimo usado aqui e esperado de 6.2 é:
//
//   - GET /api/admin/painel, protegido por httpapi.ExigirAdmin (3.2), responde
//     200 com {"categories":[...]} para o admin ativo, com
//     Cache-Control: no-store;
//   - há sempre quatro linhas, na ordem publicada do catálogo (masc_comp,
//     masc_base, fem_comp, fem_base), inclusive as categorias sem cadastros
//     (zeros). Cada linha traz {"category_id","name","active_athletes",
//     "pending_registrations","pending_total"}: name é o nome do catálogo e as
//     três contagens são de contas de atleta pela categoria declarada atual da
//     ficha (athlete_profiles);
//   - active_athletes conta athlete/active, pending_registrations conta
//     athlete/pending_approval e, na Change 3, pending_total =
//     pending_registrations (a Change 6 somará os comprovantes em análise,
//     mantendo o atalho de B02 e esta contagem de cadastros);
//   - contas coach/admin e contas de atleta sem ficha não entram em nenhuma
//     contagem; contas rejected ficam fora do painel e só aparecem na área de
//     gestão de recusados;
//   - sem sessão a resposta é 401; atleta ativo, coach ativo e admin inativo
//     recebem 403 sem qualquer linha do painel; a rota é de leitura (POST
//     responde 405 no mux, antes da sessão).
//
// O ambiente parte da fila real de B02 (novaFilaB02) e acrescenta fichas
// sintéticas em todas as categorias; a reclassificação, a aprovação e a recusa
// usam as rotas reais das decisões e o painel é relido depois de cada uma. Todo
// dado é sintético e isolado no banco descartável do teste.
//
// A suíte compila contra a base atual porque só usa rotas e símbolos
// existentes. Antes de 6.2 /api/admin/painel responde 404, que é a falha
// funcional esperada do gate.

import (
	"bytes"
	"net/http"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

// caminhoDoPainelB01 é a leitura agregada do painel administrativo.
const caminhoDoPainelB01 = "/api/admin/painel"

// linhaDoPainel é uma categoria de B01 com as contagens do catálogo.
type linhaDoPainel struct {
	CategoriaID        string `json:"category_id"`
	Nome               string `json:"name"`
	AtletasAtivos      int    `json:"active_athletes"`
	CadastrosPendentes int    `json:"pending_registrations"`
	TotalPendente      int    `json:"pending_total"`
}

// respostaDoPainel é o corpo de GET /api/admin/painel.
type respostaDoPainel struct {
	Categorias []linhaDoPainel `json:"categories"`
}

// ambienteDoPainel reúne o roteador com sessão, o banco descartável e as contas
// sintéticas do painel.
type ambienteDoPainel struct {
	*ambienteDaFila
	atleta        contaSintetica
	ativoBase     contaSintetica
	ativoMasc     contaSintetica
	recusadoExtra contaSintetica
}

// novoAmbienteDoPainel parte da fila de B02 e completa as quatro categorias com
// ativos, pendentes e recusados, além de uma ficha de comissão e uma conta de
// atleta sem ficha que não podem contar.
func novoAmbienteDoPainel(t *testing.T) *ambienteDoPainel {
	t.Helper()

	a := novaFilaB02(t)
	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash das contas do painel: %v", err)
	}

	p := &ambienteDoPainel{
		ambienteDaFila: a,
		// Atleta ativo com login para a matriz de papéis, em fem_comp.
		atleta: criarCadastroComLogin(t, a.pool, hash, cadastroSintetico{
			email:      "painel.atleta@siena.invalid",
			nome:       "Atleta Ativo Logado",
			nascimento: "1998-04-12",
			posicao:    "Ponteiro",
			categoria:  "fem_comp",
			status:     "active",
		}),
		ativoBase: criarCadastroSintetico(t, a.pool, cadastroSintetico{
			email:      "painel.ativo.base@siena.invalid",
			nome:       "Atleta Ativo Da Base",
			nascimento: "2005-10-03",
			posicao:    "Central",
			categoria:  "fem_base",
			status:     "active",
		}),
		ativoMasc: criarCadastroSintetico(t, a.pool, cadastroSintetico{
			email:      "painel.ativo.masc@siena.invalid",
			nome:       "Atleta Ativo Masculino",
			nascimento: "1996-02-19",
			posicao:    "Oposto",
			categoria:  "masc_comp",
			status:     "active",
		}),
		recusadoExtra: criarCadastroSintetico(t, a.pool, cadastroSintetico{
			email:      "painel.recusado.comp@siena.invalid",
			nome:       "Atleta Recusado Extra",
			nascimento: "2001-12-08",
			posicao:    "Líbero",
			categoria:  "fem_comp",
			status:     "rejected",
		}),
	}

	// Uma conta de comissão com ficha na mesma categoria de um atleta não é
	// contada: o painel junta apenas contas de atleta.
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, 'Comissão Com Ficha', '1990-01-15', 'Técnico', 'fem_base')`, a.coach.ID); err != nil {
		t.Fatalf("criar a ficha sintética da comissão: %v", err)
	}

	// Uma conta de atleta ativa sem ficha também fica fora das quatro linhas.
	_ = criarContaDeLogin(t, a.pool, "painel.sem.ficha@siena.invalid", "", "athlete", "active", hash)

	return p
}

// criarCadastroComLogin grava a conta com hash real (para entrar pela rota de
// login) e a ficha completa na categoria indicada.
func criarCadastroComLogin(t *testing.T, pool *pgxpool.Pool, hash string, c cadastroSintetico) contaSintetica {
	t.Helper()

	conta := criarContaDeLogin(t, pool, c.email, "", "athlete", c.status, hash)
	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, $2, $3::date, $4, $5)`,
		conta.ID, c.nome, c.nascimento, c.posicao, c.categoria); err != nil {
		t.Fatalf("criar a ficha sintética da conta %q: %v", c.email, err)
	}
	return conta
}

// lerPainel consulta o painel e devolve as linhas decodificadas com o corpo
// bruto, que as checagens de vazamento usam.
func (a *ambienteDoPainel) lerPainel(t *testing.T, cookie *http.Cookie) (respostaDoPainel, []byte) {
	t.Helper()

	resp := buscar(t, a.servidor, caminhoDoPainelB01, cookie)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	return decodificarCorpo[respostaDoPainel](t, corpo), corpo
}

// contagemDoPainel é a expectativa de uma das quatro linhas de B01.
type contagemDoPainel struct {
	CategoriaID string
	Nome        string
	Ativos      int
	Pendentes   int
}

// exigirContagensDoPainel confere a ordem publicada, os nomes do catálogo, as
// quatro linhas (inclusive zeros) e o contrato da Change 3 em que o total do
// badge é o total de cadastros pendentes.
func exigirContagensDoPainel(t *testing.T, painel respostaDoPainel, esperado []contagemDoPainel) {
	t.Helper()

	if len(painel.Categorias) != len(esperado) {
		t.Fatalf("categories = %d linhas, quer %d: %+v", len(painel.Categorias), len(esperado), painel.Categorias)
	}
	for i, quer := range esperado {
		linha := painel.Categorias[i]
		if linha.CategoriaID != quer.CategoriaID {
			t.Errorf("categories[%d].category_id = %q, quer %q (ordem publicada do catálogo)",
				i, linha.CategoriaID, quer.CategoriaID)
		}
		if linha.Nome != quer.Nome {
			t.Errorf("categories[%d].name = %q, quer %q", i, linha.Nome, quer.Nome)
		}
		if linha.AtletasAtivos != quer.Ativos {
			t.Errorf("%s.active_athletes = %d, quer %d", quer.CategoriaID, linha.AtletasAtivos, quer.Ativos)
		}
		if linha.CadastrosPendentes != quer.Pendentes {
			t.Errorf("%s.pending_registrations = %d, quer %d", quer.CategoriaID, linha.CadastrosPendentes, quer.Pendentes)
		}
		if linha.TotalPendente != linha.CadastrosPendentes {
			t.Errorf("%s.pending_total = %d, quer %d (Change 3 não soma comprovantes)",
				quer.CategoriaID, linha.TotalPendente, linha.CadastrosPendentes)
		}
	}
}

func TestPainelB01QuatroCategoriasComZeros(t *testing.T) {
	a := novoAmbienteDoPainel(t)
	admin := a.entrar(t, "fila.admin@siena.invalid")

	painel, corpo := a.lerPainel(t, admin)

	// A fila de B02 contribui com uma pendência em fem_comp e outra em fem_base,
	// um ativo em masc_comp e um recusado em masc_base. As fichas acrescentadas
	// deixam masc_base sem contas e masc_comp sem pendências, provando os zeros.
	exigirContagensDoPainel(t, painel, []contagemDoPainel{
		{"masc_comp", "Masculino Competição", 2, 0},
		{"masc_base", "Masculino Base", 0, 0},
		{"fem_comp", "Feminino Competição", 1, 1},
		{"fem_base", "Feminino Base", 1, 1},
	})

	// O painel é privado e não repete campos de senha.
	if bytes.Contains(corpo, []byte("password")) {
		t.Errorf("o painel expôs campo de senha: %s", corpo)
	}
	if bytes.Contains(corpo, []byte("hash-sintetico-de-teste")) {
		t.Errorf("o painel expôs o hash armazenado: %s", corpo)
	}
}

func TestPainelB01FronteiraDoAdmin(t *testing.T) {
	a := novoAmbienteDoPainel(t)

	casos := []struct {
		nome   string
		email  string
		status int
		codigo string
	}{
		{"Sem sessão", "", http.StatusUnauthorized, "unauthorized"},
		{"Atleta ativo", "painel.atleta@siena.invalid", http.StatusForbidden, "forbidden"},
		{"Coach ativo", "fila.coach@siena.invalid", http.StatusForbidden, "forbidden"},
		{"Admin inativo", "fila.admin.inativo@siena.invalid", http.StatusForbidden, "forbidden"},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			var cookie *http.Cookie
			if caso.email != "" {
				cookie = a.entrar(t, caso.email)
			}

			resp := buscar(t, a.servidor, caminhoDoPainelB01, cookie)
			exigirStatus(t, resp, caso.status)
			exigirSemCache(t, resp)
			corpo := corpoDaResposta(t, resp)

			erro := decodificarCorpo[erroDaApi](t, corpo)
			if erro.Erro.Codigo != caso.codigo {
				t.Errorf("código do erro = %q, quer %q (corpo: %s)", erro.Erro.Codigo, caso.codigo, corpo)
			}
			if bytes.Contains(corpo, []byte(`"categories"`)) {
				t.Errorf("%s recebeu as linhas do painel: %s", caso.nome, corpo)
			}
		})
	}

	// O admin ativo continua vendo as quatro linhas depois das tentativas.
	admin := a.entrar(t, "fila.admin@siena.invalid")
	painel, corpo := a.lerPainel(t, admin)
	if len(painel.Categorias) != 4 {
		t.Fatalf("painel do admin ativo = %d linhas, quer 4 (corpo: %s)", len(painel.Categorias), corpo)
	}
}

func TestPainelB01DecisoesAtualizamOsTotais(t *testing.T) {
	a := novoAmbienteDoPainel(t)
	admin := a.entrar(t, "fila.admin@siena.invalid")

	// O painel nasce coerente com a fila de B02.
	exigirContagensDoPainel(t, mustLerPainel(t, a, admin), []contagemDoPainel{
		{"masc_comp", "Masculino Competição", 2, 0},
		{"masc_base", "Masculino Base", 0, 0},
		{"fem_comp", "Feminino Competição", 1, 1},
		{"fem_base", "Feminino Base", 1, 1},
	})

	// A reclassificação da pendência de fem_base para masc_base move o badge e
	// o atalho de B02 junto.
	reclassificacao, _ := exigirDecisao(t, a.reclassificar(t, a.antigo.ID, "masc_base", 1, admin), http.StatusOK)
	if reclassificacao.CategoriaID != "masc_base" || reclassificacao.Revisao != 2 {
		t.Fatalf("decisão de reclassificação = %+v, quer masc_base na revisão 2", reclassificacao)
	}

	exigirContagensDoPainel(t, mustLerPainel(t, a, admin), []contagemDoPainel{
		{"masc_comp", "Masculino Competição", 2, 0},
		{"masc_base", "Masculino Base", 0, 1},
		{"fem_comp", "Feminino Competição", 1, 1},
		{"fem_base", "Feminino Base", 1, 0},
	})

	// A fila filtrada usada pelo atalho de B01 coincide com o painel.
	filaMascBase, corpoMascBase := a.lerFila(t, caminhoDaFilaB02+"?status=pending_approval&category_id=masc_base", admin)
	if filaMascBase.Total != 1 || len(filaMascBase.Cadastros) != 1 || filaMascBase.Cadastros[0].UsuarioID != a.antigo.ID {
		t.Fatalf("fila de masc_base = %+v, quer só a pendência reclassificada (corpo: %s)", filaMascBase.Cadastros, corpoMascBase)
	}
	filaFemBase, corpoFemBase := a.lerFila(t, caminhoDaFilaB02+"?status=pending_approval&category_id=fem_base", admin)
	if filaFemBase.Total != 0 || len(filaFemBase.Cadastros) != 0 {
		t.Fatalf("fila de fem_base = %+v, quer vazia depois da reclassificação (corpo: %s)", filaFemBase.Cadastros, corpoFemBase)
	}

	// A aprovação tira a pendência de fem_comp do badge e soma a conta ativa.
	aprovacao, _ := exigirDecisao(t, a.aprovar(t, a.recente.UsuarioID, 1, admin), http.StatusOK)
	if aprovacao.Status != "active" || aprovacao.CategoriaID != "fem_comp" {
		t.Fatalf("decisão de aprovação = %+v, quer active em fem_comp", aprovacao)
	}

	exigirContagensDoPainel(t, mustLerPainel(t, a, admin), []contagemDoPainel{
		{"masc_comp", "Masculino Competição", 2, 0},
		{"masc_base", "Masculino Base", 0, 1},
		{"fem_comp", "Feminino Competição", 2, 0},
		{"fem_base", "Feminino Base", 1, 0},
	})

	// A recusa da última pendência zera os badges e mantém a conta fora do
	// painel ativo, na área de gestão de recusados.
	recusa, _ := exigirDecisao(t, a.recusar(t, a.antigo.ID, reclassificacao.Revisao, "documento ilegível", admin), http.StatusOK)
	if recusa.Status != "rejected" {
		t.Fatalf("decisão de recusa = %+v, quer rejected", recusa)
	}

	exigirContagensDoPainel(t, mustLerPainel(t, a, admin), []contagemDoPainel{
		{"masc_comp", "Masculino Competição", 2, 0},
		{"masc_base", "Masculino Base", 0, 0},
		{"fem_comp", "Feminino Competição", 2, 0},
		{"fem_base", "Feminino Base", 1, 0},
	})

	recusados, corpoRecusados := a.lerFila(t, caminhoDosRecusados, admin)
	if recusados.Filtro != "rejected" || recusados.Total != 3 || len(recusados.Cadastros) != 3 {
		t.Fatalf("gestão de recusados = %+v, quer as três contas recusadas (corpo: %s)", recusados, corpoRecusados)
	}
	ids := make([]string, 0, len(recusados.Cadastros))
	for _, cadastro := range recusados.Cadastros {
		ids = append(ids, cadastro.UsuarioID)
	}
	for _, esperado := range []string{a.recusado.ID, a.recusadoExtra.ID, a.antigo.ID} {
		if !slices.Contains(ids, esperado) {
			t.Errorf("ids da gestão de recusados = %v, faltou %q", ids, esperado)
		}
	}
}

// mustLerPainel lê o painel em um ponto do teste em que as quatro linhas já
// foram conferidas.
func mustLerPainel(t *testing.T, a *ambienteDoPainel, cookie *http.Cookie) respostaDoPainel {
	t.Helper()
	painel, _ := a.lerPainel(t, cookie)
	return painel
}

// TestPainelB01RotaDeLeituraNoRoteadorReal confere que a rota do painel existe
// no roteador com sessão e é de leitura: um POST responde 405 no mux, sem
// alcançar a sessão nem o banco. Antes de 6.2 o caminho é desconhecido e
// responde 404, que é a falha esperada do painel ausente. Este caso não depende
// do PostgreSQL de teste.
func TestPainelB01RotaDeLeituraNoRoteadorReal(t *testing.T) {
	sessoes := autenticacao.NovasSessoes(nil, origemDaWeb, false)
	servidor := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes)

	resp := enviar(t, servidor, caminhoDoPainelB01, nil, origemDaWeb, nil)
	exigirStatus(t, resp, http.StatusMethodNotAllowed)
}

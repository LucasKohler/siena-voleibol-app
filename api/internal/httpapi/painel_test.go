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
//     athlete/pending_approval e pending_receipts conta, uma vez por
//     cobrança, as cobranças da própria categoria em receipt_under_review
//     (envios anteriores já revisados/reenvios não contam de novo);
//     pending_total = pending_registrations + pending_receipts. Sem
//     comprovante em análise, pending_receipts = 0 e o total segue sendo
//     só o de cadastros, como na Change 3;
//   - o atalho de cadastros de B01 abre B02 com a categoria selecionada
//     usando apenas pending_registrations dela: o badge pode mostrar o
//     total com comprovantes sem mudar a contagem do atalho (contrato
//     esperado da implementação de 2.16, tarefa 2.15);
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
// Nos cenários financeiros (2.15) os comprovantes nascem de INSERT direto
// em charges/charge_receipts: um envio pendente é a linha ainda sem revisão
// e um reenvio é o envio anterior já recusado ao lado do pendente atual.
// As decisões reais de 2.10 (confirmar/recusar) não tocam o bucket, então
// nenhum objeto de storage é necessário; o painel é relido depois de cada
// decisão para provar que só o recorte decidido sai da contagem.
//
// A suíte compila contra a base atual porque só usa rotas e símbolos
// existentes: o vermelho esperado é funcional (pending_receipts ausente e
// pending_total ainda só de cadastros), nunca erro de compilação.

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
	CategoriaID           string `json:"category_id"`
	Nome                  string `json:"name"`
	AtletasAtivos         int    `json:"active_athletes"`
	CadastrosPendentes    int    `json:"pending_registrations"`
	ComprovantesPendentes int    `json:"pending_receipts"`
	TotalPendente         int    `json:"pending_total"`
}

// proximoCompromissoDoPainel é um item da agenda resumida de B01.
type proximoCompromissoDoPainel struct {
	Tipo        string `json:"tipo"`
	Titulo      string `json:"titulo"`
	Inicio      string `json:"inicio"`
	Local       string `json:"local"`
	CategoriaID string `json:"categoria_id"`
}

// respostaDoPainel é o corpo de GET /api/admin/painel.
type respostaDoPainel struct {
	Categorias              []linhaDoPainel             `json:"categories"`
	PresencaMediaPercentual *int                        `json:"presenca_media_percentual"`
	ValorEmAbertoCentavos   int64                       `json:"valor_em_aberto_centavos"`
	ProximosCompromissos    []proximoCompromissoDoPainel `json:"proximos_compromissos"`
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

	// Indicadores aditivos sem dados no ambiente de cadastros apenas:
	// presença nula sem treinos encerrados, zero em aberto e lista vazia.
	if painel.PresencaMediaPercentual != nil {
		t.Errorf("presenca_media_percentual = %v, quer null sem treinos encerrados", *painel.PresencaMediaPercentual)
	}
	if painel.ValorEmAbertoCentavos != 0 {
		t.Errorf("valor_em_aberto_centavos = %d, quer 0 sem cobranças abertas", painel.ValorEmAbertoCentavos)
	}
	if painel.ProximosCompromissos == nil || len(painel.ProximosCompromissos) != 0 {
		t.Errorf("proximos_compromissos = %+v, quer lista vazia não nula", painel.ProximosCompromissos)
	}
	for _, campo := range []string{
		`"presenca_media_percentual":null`,
		`"valor_em_aberto_centavos":0`,
		`"proximos_compromissos":[]`,
	} {
		if !bytes.Contains(corpo, []byte(campo)) {
			t.Errorf("o painel não trouxe %s: %s", campo, corpo)
		}
	}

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

// contagemFinanceiraDoPainel é a expectativa de uma linha de B01 nos
// cenários com comprovantes: além dos cadastros, quantos envios atuais em
// análise a categoria soma ao badge.
type contagemFinanceiraDoPainel struct {
	CategoriaID  string
	Nome         string
	Ativos       int
	Cadastros    int
	Comprovantes int
}

// exigirContagensFinanceirasDoPainel confere ordem, nomes, ativos e as três
// contagens de cada linha, com pending_total = cadastros + comprovantes.
func exigirContagensFinanceirasDoPainel(t *testing.T, painel respostaDoPainel, esperado []contagemFinanceiraDoPainel) {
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
		if linha.CadastrosPendentes != quer.Cadastros {
			t.Errorf("%s.pending_registrations = %d, quer %d", quer.CategoriaID, linha.CadastrosPendentes, quer.Cadastros)
		}
		if linha.ComprovantesPendentes != quer.Comprovantes {
			t.Errorf("%s.pending_receipts = %d, quer %d (uma por cobrança em análise da categoria)",
				quer.CategoriaID, linha.ComprovantesPendentes, quer.Comprovantes)
		}
		totalQuer := quer.Cadastros + quer.Comprovantes
		if linha.TotalPendente != totalQuer {
			t.Errorf("%s.pending_total = %d, quer %d (pending_registrations + pending_receipts)",
				quer.CategoriaID, linha.TotalPendente, totalQuer)
		}
	}
}

// inserirEnvioPendenteDoPainel grava direto em charge_receipts o envio atual
// ainda sem revisão de uma cobrança em análise. A chave é só um rótulo
// único de fixture: a decisão de 2.10 não lê o bucket, então nenhum objeto
// precisa existir no storage.
func inserirEnvioPendenteDoPainel(
	t *testing.T,
	pool *pgxpool.Pool,
	cobrancaID, atletaID, chave string,
) string {
	t.Helper()

	var envioID string
	err := pool.QueryRow(t.Context(), `
INSERT INTO charge_receipts (charge_id, sender_id, object_key, submitted_at)
VALUES ($1::uuid, $2::uuid, $3, now() - interval '1 hour')
RETURNING id::text`, cobrancaID, atletaID, chave).Scan(&envioID)
	if err != nil {
		t.Fatalf("criar o envio pendente de fixture %q: %v", chave, err)
	}
	return envioID
}

// inserirEnvioRevisadoDoPainel grava direto em charge_receipts um envio
// anterior já decidido (reenvio histórico ou envio de cobrança fora da
// análise), com a auditoria da revisão preenchida. A chave segue sendo só
// um rótulo único de fixture, sem objeto no bucket.
func inserirEnvioRevisadoDoPainel(
	t *testing.T,
	pool *pgxpool.Pool,
	cobrancaID, atletaID, chave, adminID, resultado string,
) string {
	t.Helper()

	var envioID string
	err := pool.QueryRow(t.Context(), `
INSERT INTO charge_receipts (
  charge_id, sender_id, object_key, submitted_at,
  reviewed_by, reviewed_at, review_outcome)
VALUES ($1::uuid, $2::uuid, $3, now() - interval '2 hours',
        $4::uuid, now() - interval '90 minutes', $5)
RETURNING id::text`, cobrancaID, atletaID, chave, adminID, resultado).Scan(&envioID)
	if err != nil {
		t.Fatalf("criar o envio revisado de fixture %q: %v", chave, err)
	}
	return envioID
}

// decidirComprovanteNoPainel executa a decisão real de 2.10 sobre o envio
// indicado, com o corpo fechado {} e a Origin do admin, e confere a
// resposta exata: envio e cobrança do caminho, categoria, novo estado,
// resultado e autoria do admin da fila.
func decidirComprovanteNoPainel(
	t *testing.T,
	a *ambienteDoPainel,
	cookie *http.Cookie,
	cobrancaID, envioID, categoria string,
	confirmar bool,
) decisaoDaRevisaoNaApi {
	t.Helper()

	caminho := caminhoRecusarDaRevisao(cobrancaID, envioID)
	estadoEsperado, resultadoEsperado := "open", "rejected"
	if confirmar {
		caminho = caminhoConfirmarDaRevisao(cobrancaID, envioID)
		estadoEsperado, resultadoEsperado = "paid", "confirmed"
	}

	resp := requisitarTreino(t, a.servidor, http.MethodPost, caminho,
		struct{}{}, origemDaWeb, cookie, nil)
	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	decisao := decodificarCorpo[decisaoDaRevisaoNaApi](t, corpoDaResposta(t, resp))
	if decisao.ID != envioID || decisao.CobrancaID != cobrancaID {
		t.Errorf("decisão = envio %q cobrança %q, quer envio %q cobrança %q",
			decisao.ID, decisao.CobrancaID, envioID, cobrancaID)
	}
	if decisao.Categoria != categoria {
		t.Errorf("decisão.categoria = %q, quer %q", decisao.Categoria, categoria)
	}
	if decisao.Estado != estadoEsperado || decisao.Resultado != resultadoEsperado {
		t.Errorf("decisão = estado %q resultado %q, quer %q/%q",
			decisao.Estado, decisao.Resultado, estadoEsperado, resultadoEsperado)
	}
	if decisao.RevisadoPor != a.admin.ID {
		t.Errorf("decisão.revisado_por = %q, quer o admin %q", decisao.RevisadoPor, a.admin.ID)
	}
	return decisao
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

// TestPainelB01ComprovantesPorCategoria cobre o cenário "Contrato para o
// financeiro": pending_receipts conta uma vez por cobrança em análise da
// própria categoria — inclusive a que já teve envio recusado e reenvio — e
// pending_total soma cadastros + comprovantes, sem tocar os ativos nem a
// contagem do atalho de B02. Cobranças open, overdue, paid e cancelled, com
// ou sem envio revisado, ficam fora.
func TestPainelB01ComprovantesPorCategoria(t *testing.T) {
	a := novoAmbienteDoPainel(t)
	admin := a.entrar(t, "fila.admin@siena.invalid")

	// Um ativo em masc_base para a cobrança de controle dessa categoria.
	ativoMascBase := criarCadastroSintetico(t, a.pool, cadastroSintetico{
		email:      "painel.financeiro.mascbase@siena.invalid",
		nome:       "Ativo Masc Base Financeiro",
		nascimento: "2005-05-05",
		posicao:    "Central",
		categoria:  "masc_base",
		status:     "active",
	})

	// fem_comp: duas cobranças em análise; a primeira com reenvio (recusado
	// anterior + pendente atual), a segunda só com o pendente.
	femComReenvio := inserirCobrancaDoComprovante(t, a.pool, a.atleta.ID, "fem_comp", "receipt_under_review")
	inserirEnvioRevisadoDoPainel(t, a.pool, femComReenvio, a.atleta.ID,
		"painel-fixture/fem-reenvio-antigo.pdf", a.admin.ID, "rejected")
	inserirEnvioPendenteDoPainel(t, a.pool, femComReenvio, a.atleta.ID,
		"painel-fixture/fem-reenvio-atual.pdf")
	femPendente := inserirCobrancaDoComprovante(t, a.pool, a.atleta.ID, "fem_comp", "receipt_under_review")
	inserirEnvioPendenteDoPainel(t, a.pool, femPendente, a.atleta.ID,
		"painel-fixture/fem-pendente.pdf")

	// masc_base: uma cobrança em análise.
	mascPendente := inserirCobrancaDoComprovante(t, a.pool, ativoMascBase.ID, "masc_base", "receipt_under_review")
	inserirEnvioPendenteDoPainel(t, a.pool, mascPendente, ativoMascBase.ID,
		"painel-fixture/mascbase-pendente.pdf")

	// Fora da contagem: estados acionáveis/finais, um deles com envio já
	// revisado, nunca contam como comprovante pendente.
	_ = inserirCobrancaDoComprovante(t, a.pool, a.atleta.ID, "fem_comp", "open")
	_ = inserirCobrancaDoComprovante(t, a.pool, a.atleta.ID, "fem_comp", "overdue")
	paga := inserirCobrancaDoComprovante(t, a.pool, a.atleta.ID, "fem_comp", "paid")
	inserirEnvioRevisadoDoPainel(t, a.pool, paga, a.atleta.ID,
		"painel-fixture/fem-paga-conferida.pdf", a.admin.ID, "confirmed")
	cancelada := inserirCobrancaDoComprovante(t, a.pool, a.atleta.ID, "fem_comp", "cancelled")
	inserirEnvioRevisadoDoPainel(t, a.pool, cancelada, a.atleta.ID,
		"painel-fixture/fem-cancelada-recusada.pdf", a.admin.ID, "rejected")

	exigirContagensFinanceirasDoPainel(t, mustLerPainel(t, a, admin), []contagemFinanceiraDoPainel{
		{CategoriaID: "masc_comp", Nome: "Masculino Competição", Ativos: 2, Cadastros: 0, Comprovantes: 0},
		{CategoriaID: "masc_base", Nome: "Masculino Base", Ativos: 1, Cadastros: 0, Comprovantes: 1},
		{CategoriaID: "fem_comp", Nome: "Feminino Competição", Ativos: 1, Cadastros: 1, Comprovantes: 2},
		{CategoriaID: "fem_base", Nome: "Feminino Base", Ativos: 1, Cadastros: 1, Comprovantes: 0},
	})

	// O atalho de B02 continua lendo só pending_registrations da categoria:
	// fem_comp tem badge 3 (1 cadastro + 2 comprovantes) mas fila de 1, e
	// masc_base tem badge 1 só de comprovante com fila de cadastros vazia.
	filaFem, corpoFem := a.lerFila(t, caminhoDaFilaB02+"?status=pending_approval&category_id=fem_comp", admin)
	if filaFem.Total != 1 || len(filaFem.Cadastros) != 1 {
		t.Fatalf("fila de fem_comp = %+v, quer só o cadastro pendente (corpo: %s)", filaFem.Cadastros, corpoFem)
	}
	filaMascBase, corpoMascBase := a.lerFila(t, caminhoDaFilaB02+"?status=pending_approval&category_id=masc_base", admin)
	if filaMascBase.Total != 0 || len(filaMascBase.Cadastros) != 0 {
		t.Fatalf("fila de masc_base = %+v, quer vazia apesar do comprovante (corpo: %s)", filaMascBase.Cadastros, corpoMascBase)
	}
}

// TestPainelB01DecisaoDeComprovanteAtualizaSóOCorteDecidido cobre o cenário
// "Revisão atualiza a contagem": depois de confirmar um envio de fem_comp e
// reler o painel, só fem_comp perde um pending_receipt; ao recusar outro
// envio da mesma categoria, fem_comp volta a zero comprovantes e a outra
// categoria (masc_base), os cadastros e os ativos ficam intactos.
func TestPainelB01DecisaoDeComprovanteAtualizaSóOCorteDecidido(t *testing.T) {
	a := novoAmbienteDoPainel(t)
	admin := a.entrar(t, "fila.admin@siena.invalid")

	ativoMascBase := criarCadastroSintetico(t, a.pool, cadastroSintetico{
		email:      "painel.decisao.mascbase@siena.invalid",
		nome:       "Ativo Masc Base Decisão",
		nascimento: "2005-05-05",
		posicao:    "Central",
		categoria:  "masc_base",
		status:     "active",
	})

	// fem_comp: uma cobrança para confirmar e outra para recusar (esta com
	// um envio anterior já recusado, provando o reenvio).
	paraConfirmar := inserirCobrancaDoComprovante(t, a.pool, a.atleta.ID, "fem_comp", "receipt_under_review")
	envioConfirmar := inserirEnvioPendenteDoPainel(t, a.pool, paraConfirmar, a.atleta.ID,
		"painel-decisao/fem-confirmar.pdf")
	paraRecusar := inserirCobrancaDoComprovante(t, a.pool, a.atleta.ID, "fem_comp", "receipt_under_review")
	inserirEnvioRevisadoDoPainel(t, a.pool, paraRecusar, a.atleta.ID,
		"painel-decisao/fem-recusar-antigo.pdf", a.admin.ID, "rejected")
	envioRecusar := inserirEnvioPendenteDoPainel(t, a.pool, paraRecusar, a.atleta.ID,
		"painel-decisao/fem-recusar-atual.pdf")
	// Controle em outra categoria: sua contagem nunca pode mexer.
	controle := inserirCobrancaDoComprovante(t, a.pool, ativoMascBase.ID, "masc_base", "receipt_under_review")
	inserirEnvioPendenteDoPainel(t, a.pool, controle, ativoMascBase.ID,
		"painel-decisao/mascbase-controle.pdf")

	// Baseline relido pela API antes de qualquer decisão.
	exigirContagensFinanceirasDoPainel(t, mustLerPainel(t, a, admin), []contagemFinanceiraDoPainel{
		{CategoriaID: "masc_comp", Nome: "Masculino Competição", Ativos: 2, Cadastros: 0, Comprovantes: 0},
		{CategoriaID: "masc_base", Nome: "Masculino Base", Ativos: 1, Cadastros: 0, Comprovantes: 1},
		{CategoriaID: "fem_comp", Nome: "Feminino Competição", Ativos: 1, Cadastros: 1, Comprovantes: 2},
		{CategoriaID: "fem_base", Nome: "Feminino Base", Ativos: 1, Cadastros: 1, Comprovantes: 0},
	})

	// Confirmar tira só a cobrança confirmada da fila de fem_comp.
	decidirComprovanteNoPainel(t, a, admin, paraConfirmar, envioConfirmar, "fem_comp", true)
	exigirStatusDaCobrancaDoComprovante(t, a.pool, paraConfirmar, "paid")
	exigirStatusDaCobrancaDoComprovante(t, a.pool, paraRecusar, "receipt_under_review")
	exigirContagensFinanceirasDoPainel(t, mustLerPainel(t, a, admin), []contagemFinanceiraDoPainel{
		{CategoriaID: "masc_comp", Nome: "Masculino Competição", Ativos: 2, Cadastros: 0, Comprovantes: 0},
		{CategoriaID: "masc_base", Nome: "Masculino Base", Ativos: 1, Cadastros: 0, Comprovantes: 1},
		{CategoriaID: "fem_comp", Nome: "Feminino Competição", Ativos: 1, Cadastros: 1, Comprovantes: 1},
		{CategoriaID: "fem_base", Nome: "Feminino Base", Ativos: 1, Cadastros: 1, Comprovantes: 0},
	})

	// Recusar tira só a cobrança recusada, que volta a open apta a reenvio;
	// masc_base e os cadastros de fem_comp permanecem como estavam.
	decidirComprovanteNoPainel(t, a, admin, paraRecusar, envioRecusar, "fem_comp", false)
	exigirStatusDaCobrancaDoComprovante(t, a.pool, paraRecusar, "open")
	exigirStatusDaCobrancaDoComprovante(t, a.pool, controle, "receipt_under_review")
	exigirContagensFinanceirasDoPainel(t, mustLerPainel(t, a, admin), []contagemFinanceiraDoPainel{
		{CategoriaID: "masc_comp", Nome: "Masculino Competição", Ativos: 2, Cadastros: 0, Comprovantes: 0},
		{CategoriaID: "masc_base", Nome: "Masculino Base", Ativos: 1, Cadastros: 0, Comprovantes: 1},
		{CategoriaID: "fem_comp", Nome: "Feminino Competição", Ativos: 1, Cadastros: 1, Comprovantes: 0},
		{CategoriaID: "fem_base", Nome: "Feminino Base", Ativos: 1, Cadastros: 1, Comprovantes: 0},
	})

	// A fila de cadastros do atalho segue com o único cadastro de fem_comp.
	filaFem, corpoFem := a.lerFila(t, caminhoDaFilaB02+"?status=pending_approval&category_id=fem_comp", admin)
	if filaFem.Total != 1 || len(filaFem.Cadastros) != 1 {
		t.Fatalf("fila de fem_comp depois das decisões = %+v, quer só o cadastro pendente (corpo: %s)", filaFem.Cadastros, corpoFem)
	}
}

package ligas_test

// Testes determinísticos do serviço de convocação da Change 5, tarefa
// 3.1: agrupamento de candidatos de B05, publicação transacional no
// instante exato do prazo com o relógio injetado de 2.2, lista de A16 e
// agenda da 3.2. O contrato HTTP completo (rotas, corpos e status) é
// exercitado pelo roteador real em
// api/internal/httpapi/convocacao_test.go; aqui o serviço é chamado
// direto, sem sessão HTTP, com usuário/versão como a camada HTTP faz.
//
// ASSINATURAS MÍNIMAS DO SERVIÇO ESPERADAS DE 3.2 (pacote ligas)
//
//	type Convocado struct {
//	    ID, Nome, Grupo string
//	} // JSON: id,nome,grupo
//
//	type ListaPublicada struct {
//	    Etapa     Etapa       `json:"etapa"`
//	    Convocado bool        `json:"convocado"` // pessoal, só em ListaDoAtleta
//	    Convocados []Convocado `json:"convocados"`
//	}
//
//	type Candidato struct {
//	    ID                string  `json:"id"`
//	    Nome              string  `json:"nome"`
//	    PosicaoPrincipal  string  `json:"posicao_principal"`
//	    PosicaoSecundaria *string `json:"posicao_secundaria"`
//	    Grupo             string  `json:"grupo"`
//	}
//
//	type GrupoDeCandidatos struct {
//	    Grupo      string      `json:"grupo"`
//	    Vagas      int         `json:"vagas"`
//	    Candidatos []Candidato `json:"candidatos"`
//	}
//
//	type MontagemDeConvocacao struct {
//	    Etapa  Etapa               `json:"etapa"`
//	    Grupos []GrupoDeCandidatos `json:"grupos"` // os seis, na ordem do catálogo
//	}
//
//	type Selecionado struct {
//	    AtletaID string
//	    Grupo    string
//	}
//
//	type PedidoDePublicacao struct {
//	    Convocados []Selecionado
//	    Revisao    int // revisão vigente da etapa, obrigatória
//	}
//
//	type EtapaDaAgenda struct {
//	    ID     string    `json:"id"`
//	    Liga   string    `json:"liga"`
//	    Titulo string    `json:"titulo"`
//	    Inicio time.Time `json:"inicio"`
//	    Local  string    `json:"local"`
//	}
//
//	func (s *Servico) Candidatos(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string) (MontagemDeConvocacao, error)
//	func (s *Servico) Publicar(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string, pedido PedidoDePublicacao) (ListaPublicada, error)
//	func (s *Servico) ListaDoAtleta(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string) (ListaPublicada, error)
//	func (s *Servico) AgendaDoAtleta(ctx context.Context, usuarioID string, versaoDaSessao int, inicio, fim time.Time) ([]EtapaDaAgenda, error)
//
// Semântica congelada:
//
//   - Candidatos (admin ativo revalidado) devolve a etapa e os seis
//     grupos na ordem setter, outside_hitter, middle_blocker, opposite,
//     libero, unassigned, cada um com as vagas gravadas. Só entram
//     atletas com a conta ativa, na categoria da etapa, com
//     disponibilidade afirmativa. O grupo efetivo é o da posição
//     principal normalizada entre as variantes masculina/feminina do
//     catálogo, com prioridade para a principal válida; a secundária
//     só vale quando a principal está vazia. Principal não vazia sem
//     grupo reconhecido cai em unassigned mesmo com a secundária
//     reconhecida (ex.: Treinadora com secundária Central), e
//     principal vazia sem secundária reconhecida também cai em
//     unassigned. A produção exige primary_position não vazia
//     (NOT NULL com CHECK), então o caso da principal vazia é coberto
//     somente pela fixture isolada de
//     TestServicoConvocacaoCandidatosPrincipalVaziaUsaSecundaria31,
//     que derruba esse CHECK apenas no banco descartável daquele
//     teste, sem tocar na migração de produção nem nos demais testes.
//   - Publicar exige admin ativo, a revisão vigente da etapa e o
//     encerramento efetivo pelo relógio do serviço (estado persistido
//     open_availability com agora >= prazo já publica, inclusive no
//     instante exato, mesmo com o job atrasado; em
//     closed_waiting_list também). Antes do prazo, recusa. Na mesma
//     transação, sob o lock da etapa, revalida categoria, conta ativa,
//     disponibilidade afirmativa, grupo efetivo igual ao enviado e
//     contagem por grupo dentro das vagas; confere duplicados e que
//     todo atleta existe. Qualquer falha recusa a publicação inteira
//     (erro sobre ErrValidacao, ErrAlteracaoNaoPermitida ou
//     ErrConflitoRevisao, embrulhado), sem gravar call_ups, estado,
//     published_at ou revisão. Sucesso grava cada call_up com o grupo
//     efetivo e published_at do relógio do serviço, marca a etapa
//     published com revisão +1 uma única vez: republicar ou perder a
//     concorrência é recusado sem tocar na lista gravada.
//   - ListaDoAtleta (atleta ativo, categoria da ficha) devolve a mesma
//     lista para todos da categoria, com Convocado pessoal; etapa de
//     outra categoria, inexistente ou ainda não publicada responde
//     como não encontrada/sem lista, sem vazar convocados.
//   - AgendaDoAtleta (atleta ativo, categoria da sessão) devolve as
//     etapas não canceladas da categoria com início em [inicio, fim),
//     ordenadas por início e id, só com id/liga/título/início/local;
//     intervalo vazio ou invertido responde ErrValidacao.
//
// O vermelho esperado antes de 3.2 é a falha de compilação dos símbolos
// acima; depois dela, as asserções de estado no PostgreSQL descartável.
// O vermelho HTTP, por entradas que já compilam, está no pacote
// httpapi (404 por rota ausente).

import (
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
)

func textoPtrConvocacao31(valor string) *string {
	return &valor
}

// criarAtletaComPosicoesConvocacao31 cria conta e ficha com principal e
// secundária explícitas (a helper de 2.1 fixa a principal).
func (a *ambienteDeLigasServico) criarAtletaComPosicoesConvocacao31(
	t *testing.T,
	email, nome, categoria, status, principal string,
	secundaria *string,
) (string, int) {
	t.Helper()

	id, versao := a.criarConta(t, email, "athlete", status)
	var secundariaSQL any
	if secundaria != nil {
		secundariaSQL = *secundaria
	}
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, secondary_position, category_id)
VALUES ($1::uuid, $2, '1998-03-14'::date, $3, $4, $5)`,
		id, nome, principal, secundariaSQL, categoria); err != nil {
		t.Fatalf("criar a ficha %q: %v", email, err)
	}
	return id, versao
}

func inserirDisponibilidadeConvocacao31(t *testing.T, a *ambienteDeLigasServico, etapaID, atletaID string, disponivel bool) {
	t.Helper()

	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO stage_availabilities (stage_id, athlete_id, available, revision)
VALUES ($1::uuid, $2::uuid, $3, 1)`, etapaID, atletaID, disponivel); err != nil {
		t.Fatalf("inserir a disponibilidade do atleta %q: %v", atletaID, err)
	}
}

func vagasCompletasConvocacao31(setter, outside, middle, opposite, libero, unassigned int) map[string]int {
	return map[string]int{
		"setter":         setter,
		"outside_hitter": outside,
		"middle_blocker": middle,
		"opposite":       opposite,
		"libero":         libero,
		"unassigned":     unassigned,
	}
}

// lerConvocacoesConvocacao31 devolve atleta -> grupo persistido.
func lerConvocacoesConvocacao31(t *testing.T, pool *pgxpool.Pool, etapaID string) map[string]string {
	t.Helper()

	linhas, err := pool.Query(t.Context(), `
SELECT athlete_id::text, position_group
FROM call_ups
WHERE stage_id = $1::uuid
ORDER BY athlete_id`, etapaID)
	if err != nil {
		t.Fatalf("ler as convocações da etapa %q: %v", etapaID, err)
	}
	defer linhas.Close()

	convocados := make(map[string]string)
	for linhas.Next() {
		var (
			atletaID string
			grupo    string
		)
		if err := linhas.Scan(&atletaID, &grupo); err != nil {
			t.Fatalf("ler a convocação da etapa %q: %v", etapaID, err)
		}
		if _, duplicado := convocados[atletaID]; duplicado {
			t.Fatalf("convocação duplicada para o atleta %q na etapa %q", atletaID, etapaID)
		}
		convocados[atletaID] = grupo
	}
	if err := linhas.Err(); err != nil {
		t.Fatalf("ler as convocações da etapa %q: %v", etapaID, err)
	}
	return convocados
}

func exigirConvocacoesConvocacao31(t *testing.T, contexto string, pool *pgxpool.Pool, etapaID string, esperado map[string]string) {
	t.Helper()

	obtidas := lerConvocacoesConvocacao31(t, pool, etapaID)
	if len(obtidas) != len(esperado) {
		t.Fatalf("%s: convocações no banco = %v, quer exatamente %v", contexto, obtidas, esperado)
	}
	for atletaID, grupo := range esperado {
		if obtidas[atletaID] != grupo {
			t.Errorf("%s: grupo persistido do atleta %q = %q, quer %q", contexto, atletaID, obtidas[atletaID], grupo)
		}
	}
}

func exigirConvocadosNaLista31(t *testing.T, contexto string, lista ligas.ListaPublicada, esperado map[string]string) {
	t.Helper()

	if len(lista.Convocados) != len(esperado) {
		t.Fatalf("%s: convocados = %+v, quer exatamente %v como atleta->grupo", contexto, lista.Convocados, esperado)
	}
	for _, convocado := range lista.Convocados {
		grupo, presente := esperado[convocado.ID]
		if !presente {
			t.Errorf("%s: convocado inesperado %q (%s)", contexto, convocado.ID, convocado.Nome)
			continue
		}
		if convocado.Grupo != grupo {
			t.Errorf("%s: grupo do convocado %q = %q, quer %q", contexto, convocado.ID, convocado.Grupo, grupo)
		}
		if convocado.Nome == "" {
			t.Errorf("%s: convocado %q sem nome", contexto, convocado.ID)
		}
	}
}

// exigirPublicacaoAusenteConvocacao31 prova a rejeição integral no banco.
func exigirPublicacaoAusenteConvocacao31(t *testing.T, pool *pgxpool.Pool, etapaID, estado string, revisao int) {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(),
		`SELECT count(*) FROM call_ups WHERE stage_id = $1::uuid`, etapaID).Scan(&total); err != nil {
		t.Fatalf("contar as convocações: %v", err)
	}
	if total != 0 {
		t.Fatalf("a publicação recusada gravou %d convocação(ões) na etapa %q", total, etapaID)
	}
	gravada := exigirEstadoDeLigas(t, pool, etapaID, estado)
	if gravada.Revisao != revisao {
		t.Errorf("revisão da etapa recusada = %d, quer %d intacta", gravada.Revisao, revisao)
	}
	if gravada.Publicado.Valid {
		t.Errorf("published_at preenchido numa publicação recusada: %v", gravada.Publicado.Time)
	}
}

// exigirRecusaDePublicacaoConvocacao31 aceita os sentinelas de domínio
// que a camada HTTP já mapeia para 400/403/409; o banco é a prova estrita.
func exigirRecusaDePublicacaoConvocacao31(t *testing.T, contexto string, erro error) {
	t.Helper()

	if erro == nil {
		t.Fatalf("%s: publicação aceita, quer recusa sem efeitos", contexto)
	}
	if !errors.Is(erro, ligas.ErrValidacao) &&
		!errors.Is(erro, ligas.ErrAlteracaoNaoPermitida) &&
		!errors.Is(erro, ligas.ErrConflitoRevisao) {
		t.Errorf("%s: erro = %v, quer um de ErrValidacao/ErrAlteracaoNaoPermitida/ErrConflitoRevisao embrulhado", contexto, erro)
	}
}

func grupoDaMontagem31(t *testing.T, montagem ligas.MontagemDeConvocacao, grupo string) ligas.GrupoDeCandidatos {
	t.Helper()

	for _, g := range montagem.Grupos {
		if g.Grupo == grupo {
			return g
		}
	}
	t.Fatalf("grupo %q ausente na montagem: %+v", grupo, montagem.Grupos)
	return ligas.GrupoDeCandidatos{}
}

func exigirCandidatosConvocacao31(
	t *testing.T,
	contexto string,
	montagem ligas.MontagemDeConvocacao,
	grupo string,
	esperado map[string]string, // atleta -> nome
) {
	t.Helper()

	candidatos := grupoDaMontagem31(t, montagem, grupo).Candidatos
	if len(candidatos) != len(esperado) {
		t.Fatalf("%s: candidatos do grupo %q = %+v, quer exatamente %v como id->nome", contexto, grupo, candidatos, esperado)
	}
	for _, candidato := range candidatos {
		nome, presente := esperado[candidato.ID]
		if !presente {
			t.Errorf("%s: candidato inesperado no grupo %q: %q (%q)", contexto, grupo, candidato.ID, candidato.Nome)
			continue
		}
		if candidato.Nome != nome {
			t.Errorf("%s: candidato %q = nome %q, quer %q", contexto, candidato.ID, candidato.Nome, nome)
		}
		if candidato.Grupo != grupo {
			t.Errorf("%s: grupo do candidato %q = %q, quer %q", contexto, candidato.ID, candidato.Grupo, grupo)
		}
	}
}

func encontrarCandidatoConvocacao31(t *testing.T, montagem ligas.MontagemDeConvocacao, atletaID string) ligas.Candidato {
	t.Helper()

	for _, grupo := range montagem.Grupos {
		for _, candidato := range grupo.Candidatos {
			if candidato.ID == atletaID {
				return candidato
			}
		}
	}
	t.Fatalf("candidato %q ausente da montagem", atletaID)
	return ligas.Candidato{}
}

// TestServicoConvocacaoCandidatosAgrupamento31 prova B05 no serviço:
// ativos disponíveis da categoria, grupo efetivo com a principal
// válida prevalecendo sobre a secundária, principal não vazia sem
// grupo reconhecido em Sem posição mesmo com secundária reconhecida,
// variantes do catálogo, sempre com as vagas dos seis grupos. A
// principal vazia (secundária valendo) está isolada em
// TestServicoConvocacaoCandidatosPrincipalVaziaUsaSecundaria31.
func TestServicoConvocacaoCandidatosAgrupamento31(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)

	adminID, versaoAdmin := a.criarConta(t, "convocacao.candidatos.admin@siena.invalid", "admin", "active")

	vagas := vagasCompletasConvocacao31(2, 2, 1, 1, 1, 1)
	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa B05 do Serviço",
		Inicio:               agora.Add(48 * time.Hour),
		PrazoDisponibilidade: agora.Add(-2 * time.Hour),
		PrevisaoPublicacao:   agora.Add(-time.Hour),
		Estado:               "closed_waiting_list",
		Revisao:              2,
		Vagas:                vagas,
	})

	criar := func(email, nome, categoria, status, principal string, secundaria *string) string {
		id, _ := a.criarAtletaComPosicoesConvocacao31(t, email, nome, categoria, status, principal, secundaria)
		return id
	}
	setterPrincipal := criar("convocacao.servico.setter@siena.invalid", "Setter Principal", "fem_base", "active", "Levantadora", textoPtrConvocacao31("Central"))
	ponteiroMasc := criar("convocacao.servico.ponteiro@siena.invalid", "Ponteiro Masc", "fem_base", "active", "Ponteiro", nil)
	ponteiraFem := criar("convocacao.servico.ponteira.fem@siena.invalid", "Ponteira Fem", "fem_base", "active", "Ponteira", nil)
	opostaFem := criar("convocacao.servico.oposta@siena.invalid", "Oposta Fem", "fem_base", "active", "Oposta", nil)
	libero := criar("convocacao.servico.libero@siena.invalid", "Libero Titular", "fem_base", "active", "Líbero", nil)
	centralValida := criar("convocacao.servico.central@siena.invalid", "Central Valida", "fem_base", "active", "Central", nil)
	treinadoraComCentral := criar("convocacao.servico.treinadora.central@siena.invalid", "Treinadora Com Central", "fem_base", "active", "Treinadora", textoPtrConvocacao31("Central"))
	semPosicao := criar("convocacao.servico.sem.posicao@siena.invalid", "Sem Posicao Definida", "fem_base", "active", "Diretora", nil)
	indisponivel := criar("convocacao.servico.indisponivel@siena.invalid", "Indisponivel Setter", "fem_base", "active", "Levantadora", nil)
	// Sem Resposta Ponteira: ficha criada, nenhuma linha de disponibilidade.
	criar("convocacao.servico.sem.resposta@siena.invalid", "Sem Resposta Ponteira", "fem_base", "active", "Ponteira", nil)
	pendente := criar("convocacao.servico.pendente@siena.invalid", "Pendente Central", "fem_base", "pending_approval", "Central", nil)
	outraCategoria := criar("convocacao.servico.outra@siena.invalid", "Outra Categoria Setter", "masc_comp", "active", "Levantadora", nil)

	inserirDisponibilidadeConvocacao31(t, a, etapaID, setterPrincipal, true)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, ponteiroMasc, true)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, ponteiraFem, true)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, opostaFem, true)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, libero, true)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, centralValida, true)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, treinadoraComCentral, true)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, semPosicao, true)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, indisponivel, false)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, pendente, true)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, outraCategoria, true)

	ctx := t.Context()
	montagem, err := a.servico.Candidatos(ctx, adminID, versaoAdmin, etapaID)
	if err != nil {
		t.Fatalf("montar os candidatos de B05: %v", err)
	}
	if montagem.Etapa.ID != etapaID || montagem.Etapa.Estado != "closed_waiting_list" || montagem.Etapa.Revisao != 2 {
		t.Errorf("etapa da montagem = %+v, quer a etapa fechada com revisão 2", montagem.Etapa)
	}
	if montagem.Etapa.Categoria != "fem_base" {
		t.Errorf("categoria da montagem = %q, quer fem_base", montagem.Etapa.Categoria)
	}
	for grupo, queridas := range vagas {
		if obtidas := montagem.Etapa.Vagas[grupo]; obtidas != queridas {
			t.Errorf("vagas da etapa[%q] = %d, quer %d", grupo, obtidas, queridas)
		}
	}

	if len(montagem.Grupos) != len(gruposDoServicoDeLigas) {
		t.Fatalf("grupos = %+v, quer os seis do catálogo", montagem.Grupos)
	}
	for i, grupo := range gruposDoServicoDeLigas {
		if montagem.Grupos[i].Grupo != grupo {
			t.Errorf("grupos[%d] = %q, quer %q na ordem do catálogo", i, montagem.Grupos[i].Grupo, grupo)
		}
		if montagem.Grupos[i].Vagas != vagas[grupo] {
			t.Errorf("vagas do grupo %q = %d, quer %d", grupo, montagem.Grupos[i].Vagas, vagas[grupo])
		}
	}

	exigirCandidatosConvocacao31(t, "B05 do serviço", montagem, "setter", map[string]string{
		setterPrincipal: "Setter Principal",
	})
	exigirCandidatosConvocacao31(t, "B05 do serviço", montagem, "outside_hitter", map[string]string{
		ponteiroMasc: "Ponteiro Masc",
		ponteiraFem:  "Ponteira Fem",
	})
	exigirCandidatosConvocacao31(t, "B05 do serviço", montagem, "middle_blocker", map[string]string{
		centralValida: "Central Valida",
	})
	exigirCandidatosConvocacao31(t, "B05 do serviço", montagem, "opposite", map[string]string{
		opostaFem: "Oposta Fem",
	})
	exigirCandidatosConvocacao31(t, "B05 do serviço", montagem, "libero", map[string]string{
		libero: "Libero Titular",
	})
	exigirCandidatosConvocacao31(t, "B05 do serviço", montagem, "unassigned", map[string]string{
		semPosicao:           "Sem Posicao Definida",
		treinadoraComCentral: "Treinadora Com Central",
	})

	principal := encontrarCandidatoConvocacao31(t, montagem, setterPrincipal)
	if principal.PosicaoPrincipal != "Levantadora" || principal.PosicaoSecundaria == nil || *principal.PosicaoSecundaria != "Central" {
		t.Errorf("setter = principal %q, secundária %v; quer Levantadora/Central", principal.PosicaoPrincipal, principal.PosicaoSecundaria)
	}
	secundaria := encontrarCandidatoConvocacao31(t, montagem, treinadoraComCentral)
	if secundaria.PosicaoPrincipal != "Treinadora" || secundaria.PosicaoSecundaria == nil || *secundaria.PosicaoSecundaria != "Central" {
		t.Errorf("sem grupo = principal %q, secundária %v; quer Treinadora/Central preservadas", secundaria.PosicaoPrincipal, secundaria.PosicaoSecundaria)
	}
	if secundaria.Grupo != "unassigned" {
		t.Errorf("principal não vazia sem grupo reconhecido = grupo %q, quer unassigned (a secundária Central não vale)", secundaria.Grupo)
	}
	if principal.Grupo != "setter" {
		t.Errorf("a principal válida não teve prioridade: grupo = %q, quer setter", principal.Grupo)
	}

	// Guardas: atleta não monta B05; etapa inexistente é não encontrada.
	atletaID, versaoAtleta := a.criarAtletaComPosicoesConvocacao31(t,
		"convocacao.servico.guarda@siena.invalid", "Guarda de B05", "fem_base", "active", "Central", nil)
	if _, err := a.servico.Candidatos(ctx, atletaID, versaoAtleta, etapaID); !errors.Is(err, ligas.ErrPapelNaoAutorizado) {
		t.Errorf("candidatos como atleta: erro = %v, quer ErrPapelNaoAutorizado", err)
	}
	if _, err := a.servico.Candidatos(ctx, adminID, versaoAdmin, "00000000-0000-4000-8000-00000000e7a9"); !errors.Is(err, ligas.ErrNaoEncontrado) {
		t.Errorf("candidatos de etapa inexistente: erro = %v, quer ErrNaoEncontrado", err)
	}
}

// TestServicoConvocacaoCandidatosPrincipalVaziaUsaSecundaria31 cobre
// o único caso em que a secundária vale: a principal vazia. A produção
// exige primary_position NOT NULL com CHECK (btrim(primary_position)
// <> ''), então uma ficha assim não existe fora deste teste. Opção
// adotada, documentada: o setup existente dá a cada teste um banco
// descartável próprio (dbtest.New por teste no
// novoAmbienteDeLigasServico), então derrubar esse CHECK aqui afeta
// somente este banco temporário — a migração de produção e os demais
// testes ficam intactos, sem precisar de uma função focal de
// normalização exposta só para o teste.
func TestServicoConvocacaoCandidatosPrincipalVaziaUsaSecundaria31(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)

	adminID, versaoAdmin := a.criarConta(t, "convocacao.principal.vazia.admin@siena.invalid", "admin", "active")
	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa Principal Vazia",
		Inicio:               agora.Add(48 * time.Hour),
		PrazoDisponibilidade: agora.Add(-2 * time.Hour),
		PrevisaoPublicacao:   agora.Add(-time.Hour),
		Estado:               "closed_waiting_list",
		Revisao:              2,
		Vagas:                vagasCompletasConvocacao31(1, 1, 1, 1, 1, 1),
	})

	// Somente neste banco descartável: remove o CHECK que na produção
	// garante primary_position não vazia, para a fixture da principal
	// vazia existir. Nenhum outro teste compartilha este banco.
	if _, err := a.pool.Exec(t.Context(), `
DO $teste$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'athlete_profiles'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%btrim(primary_position%'
  LOOP
    EXECUTE 'ALTER TABLE athlete_profiles DROP CONSTRAINT ' || quote_ident(r.conname);
  END LOOP;
END;
$teste$`); err != nil {
		t.Fatalf("relaxar o CHECK de principal não vazia só neste banco de teste: %v", err)
	}

	criar := func(email, nome, principal string, secundaria *string) string {
		id, _ := a.criarAtletaComPosicoesConvocacao31(t, email, nome, "fem_base", "active", principal, secundaria)
		inserirDisponibilidadeConvocacao31(t, a, etapaID, id, true)
		return id
	}
	vaziaCentral := criar("convocacao.principal.vazia.central@siena.invalid", "Vazia Central Secundaria", "", textoPtrConvocacao31("Central"))
	vaziaEspacosOposta := criar("convocacao.principal.vazia.oposta@siena.invalid", "Espacos Oposta Secundaria", "   ", textoPtrConvocacao31("Oposta"))
	vaziaSemSecundaria := criar("convocacao.principal.vazia.sem@siena.invalid", "Vazia Sem Secundaria", "", nil)
	validaSetter := criar("convocacao.principal.vazia.setter@siena.invalid", "Setter Valida Com Central", "Levantadora", textoPtrConvocacao31("Central"))

	montagem, err := a.servico.Candidatos(t.Context(), adminID, versaoAdmin, etapaID)
	if err != nil {
		t.Fatalf("montar os candidatos com principal vazia: %v", err)
	}

	exigirCandidatosConvocacao31(t, "principal vazia do serviço", montagem, "setter", map[string]string{
		validaSetter: "Setter Valida Com Central",
	})
	exigirCandidatosConvocacao31(t, "principal vazia do serviço", montagem, "middle_blocker", map[string]string{
		vaziaCentral: "Vazia Central Secundaria",
	})
	exigirCandidatosConvocacao31(t, "principal vazia do serviço", montagem, "opposite", map[string]string{
		vaziaEspacosOposta: "Espacos Oposta Secundaria",
	})
	exigirCandidatosConvocacao31(t, "principal vazia do serviço", montagem, "unassigned", map[string]string{
		vaziaSemSecundaria: "Vazia Sem Secundaria",
	})

	// A principal válida continua prevalecendo no mesmo cenário.
	valida := encontrarCandidatoConvocacao31(t, montagem, validaSetter)
	if valida.Grupo != "setter" {
		t.Errorf("principal válida com secundária reconhecida = grupo %q, quer setter", valida.Grupo)
	}
	vazia := encontrarCandidatoConvocacao31(t, montagem, vaziaCentral)
	if vazia.PosicaoPrincipal != "" || vazia.Grupo != "middle_blocker" {
		t.Errorf("principal vazia com secundária Central = principal %q, grupo %q; quer vazia em middle_blocker", vazia.PosicaoPrincipal, vazia.Grupo)
	}
}

// TestServicoConvocacaoPublicacaoLimiteExatoDoPrazo31 fixa o relógio um
// segundo antes e no instante exato do prazo, com o estado persistido
// ainda aberto (job atrasado): antes recusa sem efeitos; no limite já
// publica, grava estado/published_at/grupos uma vez e a lista de A16
// responde igual para convocado e não convocado.
func TestServicoConvocacaoPublicacaoLimiteExatoDoPrazo31(t *testing.T) {
	prazo := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, prazo.Add(-time.Second))

	adminID, versaoAdmin := a.criarConta(t, "convocacao.limite.admin@siena.invalid", "admin", "active")
	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa do Limite",
		Inicio:               prazo.Add(48 * time.Hour),
		PrazoDisponibilidade: prazo,
		PrevisaoPublicacao:   prazo.Add(24 * time.Hour),
		Estado:               "open_availability",
		Revisao:              1,
		Vagas:                vagasCompletasConvocacao31(1, 1, 1, 1, 1, 1),
	})

	setterID, _ := a.criarAtletaComPosicoesConvocacao31(t,
		"convocacao.limite.setter@siena.invalid", "Setter do Limite", "fem_base", "active", "Levantadora", nil)
	liberoID, _ := a.criarAtletaComPosicoesConvocacao31(t,
		"convocacao.limite.libero@siena.invalid", "Libero do Limite", "fem_base", "active", "Líbero", nil)
	naoConvocadoID, versaoNaoConvocado := a.criarAtletaComPosicoesConvocacao31(t,
		"convocacao.limite.nao@siena.invalid", "Ponteira Nao Convocada", "fem_base", "active", "Ponteira", nil)
	convocadoID := setterID
	versaoDoSetter := versaoDaContaDeLigas(t, a, setterID)
	outroID, versaoOutro := a.criarAtletaComPosicoesConvocacao31(t,
		"convocacao.limite.outra@siena.invalid", "Atleta Outra Categoria", "masc_comp", "active", "Levantadora", nil)

	inserirDisponibilidadeConvocacao31(t, a, etapaID, setterID, true)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, liberoID, true)

	esperado := map[string]string{setterID: "setter", liberoID: "libero"}
	pedido := ligas.PedidoDePublicacao{
		Revisao: 1,
		Convocados: []ligas.Selecionado{
			{AtletaID: setterID, Grupo: "setter"},
			{AtletaID: liberoID, Grupo: "libero"},
		},
	}
	ctx := t.Context()

	// Um segundo antes do prazo: ainda não publica.
	_, erroAntes := a.servico.Publicar(ctx, adminID, versaoAdmin, etapaID, pedido)
	exigirRecusaDePublicacaoConvocacao31(t, "publicar em prazo-1s", erroAntes)
	exigirPublicacaoAusenteConvocacao31(t, a.pool, etapaID, "open_availability", 1)

	// No instante exato do prazo, com o job atrasado: publica.
	a.fixarAgora(prazo)
	lista, err := a.servico.Publicar(ctx, adminID, versaoAdmin, etapaID, pedido)
	if err != nil {
		t.Fatalf("publicar no instante exato do prazo: %v", err)
	}
	if lista.Etapa.ID != etapaID || lista.Etapa.Estado != "published" || lista.Etapa.Revisao != 2 {
		t.Errorf("lista publicada = etapa %+v, quer published com revisão 2", lista.Etapa)
	}
	exigirConvocadosNaLista31(t, "publicação no limite", lista, esperado)

	gravada := exigirEstadoDeLigas(t, a.pool, etapaID, "published")
	if gravada.Revisao != 2 {
		t.Errorf("revisão no banco = %d, quer 2", gravada.Revisao)
	}
	if !gravada.Publicado.Valid || !gravada.Publicado.Time.Equal(prazo) {
		t.Errorf("published_at = %v, quer o instante do relógio injetado %v", gravada.Publicado, prazo)
	}
	exigirConvocacoesConvocacao31(t, "publicação no limite", a.pool, etapaID, esperado)
	var linhasNoInstante int
	if err := a.pool.QueryRow(ctx, `
SELECT count(*) FROM call_ups WHERE stage_id = $1::uuid AND published_at = $2`, etapaID, prazo).Scan(&linhasNoInstante); err != nil {
		t.Fatalf("contar os call_ups no instante da publicação: %v", err)
	}
	if linhasNoInstante != 2 {
		t.Errorf("call_ups com published_at do relógio = %d, quer 2", linhasNoInstante)
	}

	// A16: convocado e não convocado da mesma categoria veem a mesma
	// lista, com o indicador pessoal; outra categoria não vê nada.
	listaConvocado, err := a.servico.ListaDoAtleta(ctx, convocadoID, versaoDoSetter, etapaID)
	if err != nil {
		t.Fatalf("lista A16 do convocado: %v", err)
	}
	if !listaConvocado.Convocado {
		t.Errorf("A16 do convocado sem o indicador pessoal: %+v", listaConvocado)
	}
	exigirConvocadosNaLista31(t, "A16 do convocado", listaConvocado, esperado)

	listaNaoConvocado, err := a.servico.ListaDoAtleta(ctx, naoConvocadoID, versaoNaoConvocado, etapaID)
	if err != nil {
		t.Fatalf("lista A16 do não convocado: %v", err)
	}
	if listaNaoConvocado.Convocado {
		t.Errorf("A16 do não convocado com o indicador pessoal ligado: %+v", listaNaoConvocado)
	}
	exigirConvocadosNaLista31(t, "A16 do não convocado", listaNaoConvocado, esperado)
	if len(listaNaoConvocado.Convocados) != len(listaConvocado.Convocados) {
		t.Fatalf("A16 diverge entre convocado e não convocado: %+v vs %+v",
			listaConvocado.Convocados, listaNaoConvocado.Convocados)
	}
	for i := range listaConvocado.Convocados {
		if listaConvocado.Convocados[i] != listaNaoConvocado.Convocados[i] {
			t.Errorf("A16[%d] diverge: convocado %+v, não convocado %+v",
				i, listaConvocado.Convocados[i], listaNaoConvocado.Convocados[i])
		}
	}

	if _, err := a.servico.ListaDoAtleta(ctx, outroID, versaoOutro, etapaID); !errors.Is(err, ligas.ErrNaoEncontrado) {
		t.Errorf("A16 de outra categoria: erro = %v, quer ErrNaoEncontrado", err)
	}

	// Republicar com a revisão obsoleta não toca na lista gravada.
	_, erroRepetir := a.servico.Publicar(ctx, adminID, versaoAdmin, etapaID, pedido)
	exigirRecusaDePublicacaoConvocacao31(t, "republicar no limite", erroRepetir)
	depois := exigirEstadoDeLigas(t, a.pool, etapaID, "published")
	if depois.Revisao != 2 || !depois.Publicado.Time.Equal(gravada.Publicado.Time) {
		t.Errorf("republicar alterou a etapa: antes %+v, depois %+v", gravada, depois)
	}
	exigirConvocacoesConvocacao31(t, "republicação no limite", a.pool, etapaID, esperado)
}

// versaoDaContaDeLigas lê a session_version atual de uma conta sintética.
func versaoDaContaDeLigas(t *testing.T, a *ambienteDeLigasServico, usuarioID string) int {
	t.Helper()

	var versao int
	if err := a.pool.QueryRow(t.Context(),
		`SELECT session_version FROM users WHERE id = $1::uuid`, usuarioID).Scan(&versao); err != nil {
		t.Fatalf("ler a versão da sessão da conta %q: %v", usuarioID, err)
	}
	return versao
}

// TestServicoConvocacaoPublicacaoSelecaoInvalida31 cobre a revalidação
// transacional de cada motivo de recusa, sempre sem efeitos parciais.
func TestServicoConvocacaoPublicacaoSelecaoInvalida31(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)

	adminID, versaoAdmin := a.criarConta(t, "convocacao.invalida.admin@siena.invalid", "admin", "active")
	ctx := t.Context()

	var etapaAtual string
	criarDisponivel := func(email, nome, categoria, status, principal string, disponivel bool) string {
		id, _ := a.criarAtletaComPosicoesConvocacao31(t, email, nome, categoria, status, principal, nil)
		inserirDisponibilidadeConvocacao31(t, a, etapaAtual, id, disponivel)
		return id
	}

	type caso31 struct {
		nome     string
		vagas    map[string]int
		preparar func(criarDisponivel func(email, nome, categoria, status, principal string, disponivel bool) string) []ligas.Selecionado
	}
	casos := []caso31{
		{
			nome:  "indisponível",
			vagas: vagasCompletasConvocacao31(2, 1, 1, 1, 1, 1),
			preparar: func(criar func(email, nome, categoria, status, principal string, disponivel bool) string) []ligas.Selecionado {
				valido := criar("convocacao.servico.inv.valido@siena.invalid", "Setter Valido", "fem_base", "active", "Levantadora", true)
				indisponivel := criar("convocacao.servico.inv.indisponivel@siena.invalid", "Setter Indisponivel", "fem_base", "active", "Levantadora", false)
				return []ligas.Selecionado{{AtletaID: valido, Grupo: "setter"}, {AtletaID: indisponivel, Grupo: "setter"}}
			},
		},
		{
			nome:  "outra categoria",
			vagas: vagasCompletasConvocacao31(2, 1, 1, 1, 1, 1),
			preparar: func(criar func(email, nome, categoria, status, principal string, disponivel bool) string) []ligas.Selecionado {
				valido := criar("convocacao.servico.inv.valido2@siena.invalid", "Setter Valido 2", "fem_base", "active", "Levantadora", true)
				outra := criar("convocacao.servico.inv.outra@siena.invalid", "Setter Outra", "masc_comp", "active", "Levantadora", true)
				return []ligas.Selecionado{{AtletaID: valido, Grupo: "setter"}, {AtletaID: outra, Grupo: "setter"}}
			},
		},
		{
			nome:  "duplicado",
			vagas: vagasCompletasConvocacao31(2, 1, 1, 1, 1, 1),
			preparar: func(criar func(email, nome, categoria, status, principal string, disponivel bool) string) []ligas.Selecionado {
				valido := criar("convocacao.servico.inv.valido3@siena.invalid", "Setter Valido 3", "fem_base", "active", "Levantadora", true)
				return []ligas.Selecionado{{AtletaID: valido, Grupo: "setter"}, {AtletaID: valido, Grupo: "setter"}}
			},
		},
		{
			nome:  "excesso no grupo",
			vagas: vagasCompletasConvocacao31(1, 1, 1, 1, 1, 1),
			preparar: func(criar func(email, nome, categoria, status, principal string, disponivel bool) string) []ligas.Selecionado {
				valido := criar("convocacao.servico.inv.valido4@siena.invalid", "Setter Valido 4", "fem_base", "active", "Levantadora", true)
				outro := criar("convocacao.servico.inv.outro@siena.invalid", "Outro Setter", "fem_base", "active", "Levantador", true)
				return []ligas.Selecionado{{AtletaID: valido, Grupo: "setter"}, {AtletaID: outro, Grupo: "setter"}}
			},
		},
		{
			nome:  "grupo divergente",
			vagas: vagasCompletasConvocacao31(1, 1, 1, 1, 1, 1),
			preparar: func(criar func(email, nome, categoria, status, principal string, disponivel bool) string) []ligas.Selecionado {
				valido := criar("convocacao.servico.inv.valido5@siena.invalid", "Setter Valido 5", "fem_base", "active", "Levantadora", true)
				return []ligas.Selecionado{{AtletaID: valido, Grupo: "middle_blocker"}}
			},
		},
		{
			nome:  "inexistente",
			vagas: vagasCompletasConvocacao31(2, 1, 1, 1, 1, 1),
			preparar: func(criar func(email, nome, categoria, status, principal string, disponivel bool) string) []ligas.Selecionado {
				valido := criar("convocacao.servico.inv.valido6@siena.invalid", "Setter Valido 6", "fem_base", "active", "Levantadora", true)
				return []ligas.Selecionado{
					{AtletaID: valido, Grupo: "setter"},
					{AtletaID: "00000000-0000-4000-8000-00000000e7a9", Grupo: "setter"},
				}
			},
		},
		{
			nome:  "inativo na publicação",
			vagas: vagasCompletasConvocacao31(2, 1, 1, 1, 1, 1),
			preparar: func(criar func(email, nome, categoria, status, principal string, disponivel bool) string) []ligas.Selecionado {
				valido := criar("convocacao.servico.inv.valido7@siena.invalid", "Setter Valido 7", "fem_base", "active", "Levantadora", true)
				inativo := criar("convocacao.servico.inv.inativo@siena.invalid", "Setter Inativo", "fem_base", "active", "Levantadora", true)
				if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET status = 'pending_approval' WHERE id = $1::uuid`, inativo); err != nil {
					t.Fatalf("inativar a conta de teste: %v", err)
				}
				return []ligas.Selecionado{{AtletaID: valido, Grupo: "setter"}, {AtletaID: inativo, Grupo: "setter"}}
			},
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			etapaAtual = inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
				Titulo:               "Etapa Inválida " + caso.nome,
				Inicio:               agora.Add(48 * time.Hour),
				PrazoDisponibilidade: agora.Add(-2 * time.Hour),
				PrevisaoPublicacao:   agora.Add(-time.Hour),
				Estado:               "closed_waiting_list",
				Revisao:              2,
				Vagas:                caso.vagas,
			})
			selecao := caso.preparar(criarDisponivel)

			_, erro := a.servico.Publicar(ctx, adminID, versaoAdmin, etapaAtual, ligas.PedidoDePublicacao{
				Revisao:    2,
				Convocados: selecao,
			})
			exigirRecusaDePublicacaoConvocacao31(t, caso.nome, erro)
			exigirPublicacaoAusenteConvocacao31(t, a.pool, etapaAtual, "closed_waiting_list", 2)
		})
	}
}

// TestServicoConvocacaoPublicacaoConcorrente31 dispara duas
// publicações simultâneas com o relógio fixo: um vencedor só, a lista
// gravada exatamente uma vez e published_at único do relógio.
func TestServicoConvocacaoPublicacaoConcorrente31(t *testing.T) {
	instante := time.Date(2026, time.December, 10, 13, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, instante)

	admin1ID, versaoAdmin1 := a.criarConta(t, "convocacao.corrida.admin1@siena.invalid", "admin", "active")
	admin2ID, versaoAdmin2 := a.criarConta(t, "convocacao.corrida.admin2@siena.invalid", "admin", "active")

	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa da Corrida do Serviço",
		Inicio:               instante.Add(48 * time.Hour),
		PrazoDisponibilidade: instante.Add(-time.Hour),
		PrevisaoPublicacao:   instante.Add(-30 * time.Minute),
		Estado:               "closed_waiting_list",
		Revisao:              2,
		Vagas:                vagasCompletasConvocacao31(2, 2, 1, 1, 1, 1),
	})

	criarDisponivel := func(email, nome, principal string) string {
		id, _ := a.criarAtletaComPosicoesConvocacao31(t, email, nome, "fem_base", "active", principal, nil)
		inserirDisponibilidadeConvocacao31(t, a, etapaID, id, true)
		return id
	}
	setterID := criarDisponivel("convocacao.servico.corrida.setter@siena.invalid", "Setter da Corrida", "Levantadora")
	ponteiraID := criarDisponivel("convocacao.servico.corrida.ponteira@siena.invalid", "Ponteira da Corrida", "Ponteira")
	liberoID := criarDisponivel("convocacao.servico.corrida.libero@siena.invalid", "Libero da Corrida", "Líbero")
	esperado := map[string]string{
		setterID:   "setter",
		ponteiraID: "outside_hitter",
		liberoID:   "libero",
	}
	pedido := ligas.PedidoDePublicacao{
		Revisao: 2,
		Convocados: []ligas.Selecionado{
			{AtletaID: setterID, Grupo: "setter"},
			{AtletaID: ponteiraID, Grupo: "outside_hitter"},
			{AtletaID: liberoID, Grupo: "libero"},
		},
	}

	type tentativa struct {
		usuarioID string
		versao    int
	}
	resultados := make(chan error, 2)
	inicio := make(chan struct{})
	var espera sync.WaitGroup
	for _, rodada := range []tentativa{{admin1ID, versaoAdmin1}, {admin2ID, versaoAdmin2}} {
		espera.Add(1)
		go func(tentativa tentativa) {
			defer espera.Done()
			<-inicio
			_, erro := a.servico.Publicar(t.Context(), tentativa.usuarioID, tentativa.versao, etapaID, pedido)
			resultados <- erro
		}(rodada)
	}
	close(inicio)
	espera.Wait()
	close(resultados)

	vitorias := 0
	for erro := range resultados {
		if erro == nil {
			vitorias++
		} else {
			exigirRecusaDePublicacaoConvocacao31(t, "publicação perdedora da corrida", erro)
		}
	}
	if vitorias != 1 {
		t.Fatalf("publicações vencedoras = %d, quer exatamente 1", vitorias)
	}

	gravada := exigirEstadoDeLigas(t, a.pool, etapaID, "published")
	if gravada.Revisao != 3 {
		t.Errorf("revisão após a corrida = %d, quer 3 (2 + uma única publicação)", gravada.Revisao)
	}
	if !gravada.Publicado.Valid || !gravada.Publicado.Time.Equal(instante) {
		t.Errorf("published_at = %v, quer o instante injetado %v uma única vez", gravada.Publicado, instante)
	}
	exigirConvocacoesConvocacao31(t, "corrida do serviço", a.pool, etapaID, esperado)
}

// TestServicoConvocacaoAgenda31 cobre a projeção da agenda no serviço:
// categoria da sessão, intervalo [inicio, fim) inclusivo no início e
// exclusivo no fim, canceladas fora e campos mínimos por item.
func TestServicoConvocacaoAgenda31(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)

	femID, versaoFem := a.criarAtletaComPosicoesConvocacao31(t,
		"convocacao.agenda.fem@siena.invalid", "Atleta da Agenda", "fem_base", "active", "Levantadora", nil)
	mascID, versaoMasc := a.criarAtletaComPosicoesConvocacao31(t,
		"convocacao.agenda.masc@siena.invalid", "Atleta Masc", "masc_comp", "active", "Levantador", nil)
	adminID, versaoAdmin := a.criarConta(t, "convocacao.agenda.admin@siena.invalid", "admin", "active")

	janelaInicio := time.Date(2026, time.December, 20, 0, 0, 0, 0, time.UTC)
	janelaFim := janelaInicio.Add(72 * time.Hour)

	novaEtapa := func(titulo, categoria, estado string, revisao int, inicioEtapa time.Time) string {
		return inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
			Categoria:            categoria,
			Titulo:               titulo,
			Inicio:               inicioEtapa,
			PrazoDisponibilidade: inicioEtapa.Add(-72 * time.Hour),
			PrevisaoPublicacao:   inicioEtapa.Add(-48 * time.Hour),
			Estado:               estado,
			Revisao:              revisao,
		})
	}

	noInicio := novaEtapa("Agenda No Inicio", "fem_base", "open_availability", 1, janelaInicio)
	dentro := novaEtapa("Agenda Dentro", "fem_base", "closed_waiting_list", 2, janelaInicio.Add(24*time.Hour))
	publicadoEm := agora.Add(-time.Hour)
	publicada := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Agenda Publicada",
		Inicio:               janelaInicio.Add(48 * time.Hour),
		PrazoDisponibilidade: janelaInicio.Add(-24 * time.Hour),
		PrevisaoPublicacao:   janelaInicio,
		Estado:               "published",
		Revisao:              3,
		PublicadoEm:          &publicadoEm,
	})
	canceladoEm := agora.Add(-time.Hour)
	// Cancelada, antes e depois existem no banco e ficam fora do recorte.
	inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Categoria:            "fem_base",
		Titulo:               "Agenda Cancelada",
		Inicio:               janelaInicio.Add(24 * time.Hour),
		PrazoDisponibilidade: janelaInicio.Add(24*time.Hour).Add(-72 * time.Hour),
		PrevisaoPublicacao:   janelaInicio.Add(24*time.Hour).Add(-48 * time.Hour),
		Estado:               "cancelled",
		Revisao:              2,
		CanceladoEm:          &canceladoEm,
	})
	novaEtapa("Agenda Antes", "fem_base", "open_availability", 1, janelaInicio.Add(-time.Hour))
	novaEtapa("Agenda Depois", "fem_base", "open_availability", 1, janelaFim)
	outraCategoria := novaEtapa("Agenda Outra", "masc_comp", "open_availability", 1, janelaInicio.Add(24*time.Hour))

	// Participação gravada não entra na projeção (o tipo nem tem campo).
	inserirDisponibilidadeConvocacao31(t, a, dentro, femID, true)

	ctx := t.Context()
	agenda, err := a.servico.AgendaDoAtleta(ctx, femID, versaoFem, janelaInicio, janelaFim)
	if err != nil {
		t.Fatalf("projetar a agenda da categoria: %v", err)
	}
	idsEsperados := []string{noInicio, dentro, publicada}
	if len(agenda) != len(idsEsperados) {
		t.Fatalf("agenda = %+v, quer exatamente %v", agenda, idsEsperados)
	}
	for i, esperado := range idsEsperados {
		if agenda[i].ID != esperado {
			t.Errorf("agenda[%d] = %q, quer %q na ordem por início", i, agenda[i].ID, esperado)
		}
	}
	porID := make(map[string]ligas.EtapaDaAgenda)
	for _, item := range agenda {
		porID[item.ID] = item
	}
	confere := []struct {
		id       string
		titulo   string
		local    string
		inicio   time.Time
	}{
		{noInicio, "Agenda No Inicio", "Ginásio Siena", janelaInicio},
		{dentro, "Agenda Dentro", "Ginásio Siena", janelaInicio.Add(24 * time.Hour)},
		{publicada, "Agenda Publicada", "Ginásio Siena", janelaInicio.Add(48 * time.Hour)},
	}
	for _, esperado := range confere {
		item, presente := porID[esperado.id]
		if !presente {
			t.Errorf("agenda sem a etapa %q", esperado.id)
			continue
		}
		if item.Liga != "Liga Gaúcha 2026" || item.Titulo != esperado.titulo ||
			item.Local != esperado.local || !item.Inicio.Equal(esperado.inicio) {
			t.Errorf("agenda[%q] = %+v, quer liga/título/local/início da fixture", esperado.id, item)
		}
	}

	agendaMasc, err := a.servico.AgendaDoAtleta(ctx, mascID, versaoMasc, janelaInicio, janelaFim)
	if err != nil {
		t.Fatalf("projetar a agenda de outra categoria: %v", err)
	}
	if len(agendaMasc) != 1 || agendaMasc[0].ID != outraCategoria {
		t.Fatalf("agenda masc_comp = %+v, quer só %q", agendaMasc, outraCategoria)
	}

	if _, err := a.servico.AgendaDoAtleta(ctx, femID, versaoFem, janelaFim, janelaInicio); !errors.Is(err, ligas.ErrValidacao) {
		t.Errorf("agenda com intervalo invertido: erro = %v, quer ErrValidacao", err)
	}
	if _, err := a.servico.AgendaDoAtleta(ctx, femID, versaoFem, janelaInicio, janelaInicio); !errors.Is(err, ligas.ErrValidacao) {
		t.Errorf("agenda com intervalo vazio: erro = %v, quer ErrValidacao", err)
	}
	if _, err := a.servico.AgendaDoAtleta(ctx, adminID, versaoAdmin, janelaInicio, janelaFim); !errors.Is(err, ligas.ErrPapelNaoAutorizado) {
		t.Errorf("agenda como admin: erro = %v, quer ErrPapelNaoAutorizado", err)
	}
}

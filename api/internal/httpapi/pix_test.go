package httpapi_test

// Testes do PIX fixo do clube (change financeiro-pix, tarefa 2.3; cenários
// "Copiar código fixo", "Editar PIX do clube", "Bloquear edição do PIX por
// outros papéis" e "PIX ainda não configurado" da spec financeiro-pix,
// desenho D2 e referência B06/A12). O roteador é o real, com sessão de teste
// e PostgreSQL descartável, reutilizando as fixtures de cobrancas_test.go
// (ambiente, contas, atletas, escopo financeiro e helpers de HTTP).
//
// CONTRATO CONGELADO, esperado da implementação (2.4). Este arquivo compila
// contra a base atual (não importa pacote nem símbolo novo) e falha pelo
// comportamento ausente (rotas inexistentes -> 404; depois, as asserções de
// estado):
//
//	Configuração global do clube (ClubSettings.pixCopyPaste), um código só
//	para todas as cobranças aptas — nunca um código por cobrança:
//
//	  PUT /api/admin/financeiro/pix        (B06, Configurações do financeiro)
//	    corpo fechado (DisallowUnknownFields), JSON:
//	      {"codigo_pix":"0002012658..."}   // copia-e-cola completo;
//	                                       // espaços simples internos preservados (59/60,
//	                                       // "FULANO DE TAL" no manual do BCB); só as pontas
//	                                       // são aparadas (TrimSpace) antes de gravar e de responder.
//	    sucesso: 200, Cache-Control: no-store, objeto direto exato
//	      {"codigo_pix":"...","atualizado_por":"<uuid do admin>",
//	       "atualizado_em":"<RFC3339>"}
//	      atualizado_por/atualizado_em são updatedBy/updatedAt de D2,
//	      gravados na mesma escrita do código.
//	  GET /api/admin/financeiro/pix        (pré-preenchimento do B06)
//	  GET /api/atleta/financeiro/pix       (consulta de A12)
//	    sucesso: 200, no-store, o mesmo objeto direto exato. Antes da
//	    primeira edição os três campos vêm null (código ainda não
//	    configurado: A12 mostra a indisponibilidade e mantém o valor).
//
//	Autorização (reaproveita as guardas existentes e revalida na escrita):
//	  - PUT exige origem do app (protegerOrigem) e ExigirAdmin, e o serviço
//	    revalida conta, versão de sessão e escopo na própria transação.
//	    Só admin ATIVO e GLOBAL (finance_category_ids NULL) edita o código
//	    do clube inteiro: admin restrito a categorias (lista preenchida ou
//	    vazia) não altera uma configuração que vale para todas elas.
//	    Coach, atleta e o vínculo category_staff não concedem nada.
//	  - GET do admin exige ExigirAdmin; GET do atleta exige
//	    ExigirAtletaAtivo (a leitura de A12 é do titular ativo; quem abre
//	    o sheet de uma cobrança apta é a composição de 3.2, e o código é
//	    global, não um segredo por cobrança).
//	erros no envelope único da API:
//	  401 unauthorized      sem sessão válida ou sessão revogada (versão
//	                          de sessão avançada depois do cookie emitido)
//	  403 forbidden         Origin ausente/alheia, papel != admin ativo
//	                          (PUT/GET admin), admin não global (PUT) ou
//	                          conta que não é atleta ativo (GET atleta)
//	  400 invalid_request   corpo malformado/aberto, tipo errado,
//	                          codigo_pix ausente/null/não-string, vazio ou
//	                          só com espaços, ou com salto interno
//	  500 internal          falha de persistência (nada muda no banco)
//
// Persistência esperada (migração de 2.4, nomes do banco):
//
//	club_settings(pix_copy_paste text NULL,
//	  updated_by uuid NULL REFERENCES users(id),
//	  updated_at timestamptz NULL)
//	linha única do clube (singleton): ou a migração já a cria com nulls,
//	ou a primeira edição a cria; depois da primeira edição há exatamente
//	uma linha. Editar o PIX não toca charges: valor, vencimento e estado
//	de nenhuma cobrança mudam junto.
//
// O código não é validado como BR Code aqui (não há banco nem provedor,
// D2): a API guarda e devolve a sequência que o admin salvou, e é essa
// mesma sequência que A12 renderiza no QR Code e copia (web/test/pix).
//
// Enquanto 2.4 não existe, as rotas novas respondem 404 e os testes
// falham na primeira asserção de contrato — é o vermelho funcional
// pedido pela tarefa.

import (
	"bytes"
	"database/sql"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	caminhoDoPixDoAdmin  = "/api/admin/financeiro/pix"
	caminhoDoPixDoAtleta = "/api/atleta/financeiro/pix"
)

// Códigos copia-e-cola sintéticos e distintos: se uma edição bloquear,
// sobra o código anterior, nunca um destes valores adversários.
// codigoPixComEspaco é um BR Code estático coerente em TLV/CRC, com
// chave fictícia .invalid e espaços simples internos nos campos 59
// ("FULANO DE TAL") e 60 ("SAO PAULO"): o roundtrip após o
// TrimSpace nas pontas tem de o preservar byte a byte.
const (
	codigoPixV1          = "00020126580014BR.GOV.BCB.PIX0136pix-v1@siena.invalid52040000530398654062.90"
	codigoPixV2          = "00020126580014BR.GOV.BCB.PIX0136pix-v2@siena.invalid52040000530398654072.90"
	codigoPixV3          = "00020126580014BR.GOV.BCB.PIX0136pix-v3@siena.invalid52040000530398654082.90"
	codigoPixComEspaco   = "00020126390014BR.GOV.BCB.PIX0117pix@siena.invalid5204000053039865802BR5913FULANO DE TAL6009SAO PAULO62070503***63040F3D"
	codigoPixAdversario1 = "00020126580014BR.GOV.BCB.PIX0136adversario1@siena.invalid"
	codigoPixAdversario2 = "00020126580014BR.GOV.BCB.PIX0136adversario2@siena.invalid"
)

// escritaDePix é o corpo fechado do PUT do B06.
type escritaDePix struct {
	CodigoPix string `json:"codigo_pix"`
}

// pixNaApi é o objeto direto das leituras e da resposta da edição. Os
// ponteiros distinguem o null do "ainda não configurado" do código vazio,
// que a escrita jamais produz.
type pixNaApi struct {
	CodigoPix     *string `json:"codigo_pix"`
	AtualizadoPor *string `json:"atualizado_por"`
	AtualizadoEm  *string `json:"atualizado_em"`
}

// linhaDePixPersistida é a configuração lida direto de club_settings, sem
// passar pela API.
type linhaDePixPersistida struct {
	CodigoPix     sql.NullString
	AtualizadoPor sql.NullString
	AtualizadoEm  sql.NullTime
}

// requisitarPixCru envia um corpo JSON literal (null, número, campo
// desconhecido, JSON malformado) que a escrita tipada não representaria.
func requisitarPixCru(t *testing.T, servidor http.Handler, corpo []byte, cookie *http.Cookie) *http.Response {
	t.Helper()

	req := httptest.NewRequest(http.MethodPut, caminhoDoPixDoAdmin, bytes.NewReader(corpo))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", origemDaWeb)
	return requisicao(t, servidor, req, cookie)
}

// exigirErroDePix confere status, cache privado e código exatos.
func exigirErroDePix(t *testing.T, resp *http.Response, status int, codigo string) {
	t.Helper()
	exigirErroDoCadastro(t, resp, status, codigo)
}

// exigirPixNaoConfigurado aceita só o 200 com os três campos null e o
// conjunto exato de campos do objeto.
func exigirPixNaoConfigurado(t *testing.T, resp *http.Response) []byte {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	exigirCampos(t, corpo, "codigo_pix", "atualizado_por", "atualizado_em")
	atual := decodificarCorpo[pixNaApi](t, corpo)
	if atual.CodigoPix != nil || atual.AtualizadoPor != nil || atual.AtualizadoEm != nil {
		t.Fatalf("PIX não configurado = %+v, quer os três campos null: %s", atual, corpo)
	}
	return corpo
}

// exigirPixConfigurado aceita só o 200 com o código e a autoria exatos.
func exigirPixConfigurado(t *testing.T, resp *http.Response, codigo, adminID string) (pixNaApi, []byte) {
	t.Helper()

	exigirStatus(t, resp, http.StatusOK)
	exigirSemCache(t, resp)
	corpo := corpoDaResposta(t, resp)
	exigirCampos(t, corpo, "codigo_pix", "atualizado_por", "atualizado_em")
	atual := decodificarCorpo[pixNaApi](t, corpo)
	if atual.CodigoPix == nil || *atual.CodigoPix != codigo {
		t.Fatalf("codigo_pix = %v, quer %q: %s", atual.CodigoPix, codigo, corpo)
	}
	if atual.AtualizadoPor == nil || *atual.AtualizadoPor != adminID {
		t.Fatalf("atualizado_por = %v, quer o admin %q: %s", atual.AtualizadoPor, adminID, corpo)
	}
	if atual.AtualizadoEm == nil || *atual.AtualizadoEm == "" {
		t.Fatalf("atualizado_em ausente com código configurado: %s", corpo)
	}
	if _, problema := time.Parse(time.RFC3339Nano, *atual.AtualizadoEm); problema != nil {
		t.Fatalf("atualizado_em = %q não é RFC3339: %v", *atual.AtualizadoEm, problema)
	}
	return atual, corpo
}

// lerPixPersistido lê a linha singleton direto de club_settings.
func lerPixPersistido(t *testing.T, pool *pgxpool.Pool) linhaDePixPersistida {
	t.Helper()

	var linha linhaDePixPersistida
	err := pool.QueryRow(t.Context(), `
SELECT pix_copy_paste, updated_by::text, updated_at
FROM club_settings`).Scan(&linha.CodigoPix, &linha.AtualizadoPor, &linha.AtualizadoEm)
	if err != nil {
		t.Fatalf("ler a configuração do PIX persistida: %v", err)
	}
	return linha
}

// exigirPixPersistido confere a linha única: código, autor e horário de
// D2 gravados na escrita.
func exigirPixPersistido(t *testing.T, pool *pgxpool.Pool, codigo, adminID string) linhaDePixPersistida {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM club_settings`).Scan(&total); err != nil {
		t.Fatalf("contar as linhas de club_settings: %v", err)
	}
	if total != 1 {
		t.Fatalf("club_settings tem %d linha(s), quer exatamente 1 (singleton do clube)", total)
	}
	linha := lerPixPersistido(t, pool)
	if !linha.CodigoPix.Valid || linha.CodigoPix.String != codigo {
		t.Errorf("pix_copy_paste persistido = %v, quer %q", linha.CodigoPix, codigo)
	}
	if !linha.AtualizadoPor.Valid || linha.AtualizadoPor.String != adminID {
		t.Errorf("updated_by persistido = %v, quer o admin %q", linha.AtualizadoPor, adminID)
	}
	if !linha.AtualizadoEm.Valid || linha.AtualizadoEm.Time.IsZero() {
		t.Errorf("updated_at persistido = %v, quer um instante válido", linha.AtualizadoEm)
	}
	return linha
}

// exigirPixPersistidoIgual confere que uma tentativa negada ou inválida
// não reescreveu nem a autoria nem o horário da edição vigente.
func exigirPixPersistidoIgual(t *testing.T, antes, depois linhaDePixPersistida) {
	t.Helper()

	if antes.CodigoPix != depois.CodigoPix {
		t.Errorf("pix_copy_paste mudou de %v para %v numa tentativa negada/inválida", antes.CodigoPix, depois.CodigoPix)
	}
	if antes.AtualizadoPor != depois.AtualizadoPor {
		t.Errorf("updated_by mudou de %v para %v; a autoria vigente tinha de ficar", antes.AtualizadoPor, depois.AtualizadoPor)
	}
	if antes.AtualizadoEm.Valid != depois.AtualizadoEm.Valid ||
		(antes.AtualizadoEm.Valid && !antes.AtualizadoEm.Time.Equal(depois.AtualizadoEm.Time)) {
		t.Errorf("updated_at mudou de %v para %v; o horário vigente tinha de ficar", antes.AtualizadoEm, depois.AtualizadoEm)
	}
}

// salvarPixDoClube edita o PIX global como um admin global faria em B06 e
// devolve a resposta conferida.
func salvarPixDoClube(t *testing.T, a *ambienteDeCobrancas, cookie *http.Cookie, codigo, adminID string) pixNaApi {
	t.Helper()

	resp := requisitarTreino(t, a.servidor, http.MethodPut, caminhoDoPixDoAdmin,
		escritaDePix{CodigoPix: codigo}, origemDaWeb, cookie, nil)
	_, corpo := exigirPixConfigurado(t, resp, codigo, adminID)
	// O corpo já foi conferido campo a campo pelo helper; a decodificação
	// aqui só serve para quem chama comparar horários entre edições.
	return decodificarCorpo[pixNaApi](t, corpo)
}

// inserirCobrancaDoPix grava uma cobrança apta a pagamento (open ou
// overdue) de fixture: categoria, título e valor próprios, para provar
// que o código do clube é o mesmo em todas elas.
func inserirCobrancaDoPix(t *testing.T, pool *pgxpool.Pool, atletaID, categoria, titulo string, valorCentavos int64, estado string) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ($1, $2::uuid, $3, $4, $5::date, $6)`,
		categoria, atletaID, titulo, valorCentavos, vencimentoFuturoDaCobranca(), estado); err != nil {
		t.Fatalf("criar a cobrança apta de fixture do atleta %q: %v", atletaID, err)
	}
}

// TestPixContratoAdminSalvaEConsultasRecebemMesmoCodigo cobre "Editar PIX
// do clube" e a metade consultiva de "PIX ainda não configurado": o banco
// nasce sem código (leituras com null), um admin global salva e todas as
// próximas leituras — admin e atletas de cobranças aptas distintas —
// recebem o mesmo código; uma segunda edição substitui código, autor e
// horário, sem tocar nenhuma cobrança.
func TestPixContratoAdminSalvaEConsultasRecebemMesmoCodigo(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	adminGlobal := a.criarContaDeCobranca(t, "pix.editar.global@siena.invalid", "admin", "active")
	adminGlobalDois := a.criarContaDeCobranca(t, "pix.editar.global.dois@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	definirCategoriasFinanceiras(t, a.pool, adminGlobalDois.ID, nil)
	cookieGlobal := a.abrirSessao(t, adminGlobal)
	cookieGlobalDois := a.abrirSessao(t, adminGlobalDois)

	atletaA := a.criarAtletaDeCobranca(t, "pix.editar.a@siena.invalid", "Atleta A", "fem_base", "active")
	atletaB := a.criarAtletaDeCobranca(t, "pix.editar.b@siena.invalid", "Atleta B", "masc_comp", "active")
	inserirCobrancaDoPix(t, a.pool, atletaA.ID, "fem_base", "Mensalidade de dezembro", 2590, "open")
	inserirCobrancaDoPix(t, a.pool, atletaB.ID, "masc_comp", "Taxa do torneio", 9000, "overdue")
	cookieAtletaA := a.abrirSessao(t, atletaA)
	cookieAtletaB := a.abrirSessao(t, atletaB)
	cobrancasAntes := cobrancasPersistidas(t, a.pool)

	// Sem nenhuma edição, as duas leituras respondem o código ausente
	// como null explícito — nunca como erro nem como string vazia.
	exigirPixNaoConfigurado(t, buscar(t, a.servidor, caminhoDoPixDoAdmin, cookieGlobal))
	exigirPixNaoConfigurado(t, buscar(t, a.servidor, caminhoDoPixDoAtleta, cookieAtletaA))

	// A primeira edição grava código, autor e horário de uma vez.
	primeira := salvarPixDoClube(t, a, cookieGlobal, codigoPixV1, adminGlobal.ID)
	exigirPixPersistido(t, a.pool, codigoPixV1, adminGlobal.ID)

	leituras := []struct {
		nome    string
		caminho string
		cookie  *http.Cookie
	}{
		{"leitura do admin", caminhoDoPixDoAdmin, cookieGlobal},
		{"leitura da atleta da cobrança aberta", caminhoDoPixDoAtleta, cookieAtletaA},
		{"leitura do atleta da cobrança atrasada", caminhoDoPixDoAtleta, cookieAtletaB},
	}
	for _, leitura := range leituras {
		t.Run(leitura.nome, func(t *testing.T) {
			exigirPixConfigurado(t, buscar(t, a.servidor, leitura.caminho, leitura.cookie),
				codigoPixV1, adminGlobal.ID)
		})
	}

	// A segunda edição, por outro admin global, substitui os três campos
	// e é a que as próximas consultas passam a receber.
	segunda := salvarPixDoClube(t, a, cookieGlobalDois, codigoPixV2, adminGlobalDois.ID)
	tempoPrimeira, _ := time.Parse(time.RFC3339Nano, *primeira.AtualizadoEm)
	tempoSegunda, _ := time.Parse(time.RFC3339Nano, *segunda.AtualizadoEm)
	if tempoSegunda.Before(tempoPrimeira) {
		t.Fatalf("atualizado_em da segunda edição = %q, anterior ao da primeira %q",
			*segunda.AtualizadoEm, *primeira.AtualizadoEm)
	}
	exigirPixPersistido(t, a.pool, codigoPixV2, adminGlobalDois.ID)
	exigirPixConfigurado(t, buscar(t, a.servidor, caminhoDoPixDoAtleta, cookieAtletaA),
		codigoPixV2, adminGlobalDois.ID)
	exigirPixConfigurado(t, buscar(t, a.servidor, caminhoDoPixDoAdmin, cookieGlobal),
		codigoPixV2, adminGlobalDois.ID)

	// A terceira edição volta ao primeiro admin, que é quem passa a
	// constar como autor da configuração vigente.
	salvarPixDoClube(t, a, cookieGlobal, codigoPixV3, adminGlobal.ID)
	exigirPixPersistido(t, a.pool, codigoPixV3, adminGlobal.ID)
	exigirPixConfigurado(t, buscar(t, a.servidor, caminhoDoPixDoAtleta, cookieAtletaB),
		codigoPixV3, adminGlobal.ID)

	// Editar o PIX do clube não reescreve nenhuma cobrança.
	if cobrancasDepois := cobrancasPersistidas(t, a.pool); !reflect.DeepEqual(cobrancasDepois, cobrancasAntes) {
		t.Fatalf("as edições do PIX alteraram as cobranças:\nantes = %+v\ndepois = %+v", cobrancasAntes, cobrancasDepois)
	}
}

// TestPixContratoEdicaoBloqueadaAPapelOrigemESessao cobre "Bloquear
// edição do PIX por outros papéis": atleta ativo ou pendente, coach com
// vínculo de comissão, admin pendente, admin fora do escopo global,
// origem errada, sessão revogada e falta de sessão não mudam código,
// autor nem horário persistidos.
func TestPixContratoEdicaoBloqueadaAPapelOrigemESessao(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	adminGlobal := a.criarContaDeCobranca(t, "pix.bloqueio.global@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	cookieGlobal := a.abrirSessao(t, adminGlobal)
	salvarPixDoClube(t, a, cookieGlobal, codigoPixV1, adminGlobal.ID)
	antes := lerPixPersistido(t, a.pool)

	adminRestrito := a.criarContaDeCobranca(t, "pix.bloqueio.restrito@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminRestrito.ID, []string{"fem_base"})
	adminSemEscopo := a.criarContaDeCobranca(t, "pix.bloqueio.semescopo@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminSemEscopo.ID, []string{})
	adminPendente := a.criarContaDeCobranca(t, "pix.bloqueio.pendente@siena.invalid", "admin", "pending_approval")
	adminRevogado := a.criarContaDeCobranca(t, "pix.bloqueio.revogado@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminRevogado.ID, nil)
	cookieRevogado := a.abrirSessao(t, adminRevogado)

	coach := a.criarContaDeCobranca(t, "pix.bloqueio.coach@siena.invalid", "coach", "active")
	criarVinculoDoClube(t, a.pool, "", "fem_base", "Técnica Sintética", "Técnica")
	atletaAtiva := a.criarAtletaDeCobranca(t, "pix.bloqueio.atleta@siena.invalid", "Atleta Ativa", "fem_base", "active")
	atletaPendente := a.criarAtletaDeCobranca(t, "pix.bloqueio.pendente.atleta@siena.invalid", "Atleta Pendente", "fem_base", "pending_approval")

	// A versão da sessão avança depois do cookie emitido: a escrita tem
	// de revalidar a sessão e cair com 401, como as demais mutações.
	if _, err := a.pool.Exec(t.Context(), `
UPDATE users SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, adminRevogado.ID); err != nil {
		t.Fatalf("revogar a sessão sintética do admin: %v", err)
	}

	casos := []struct {
		nome    string
		codigo  string
		origem  string
		cookie  *http.Cookie
		status  int
		erro    string
	}{
		{"sem sessão", codigoPixAdversario1, origemDaWeb, nil, http.StatusUnauthorized, "unauthorized"},
		{"atleta ativa", codigoPixAdversario1, origemDaWeb, a.abrirSessao(t, atletaAtiva), http.StatusForbidden, "forbidden"},
		{"atleta pendente", codigoPixAdversario2, origemDaWeb, a.abrirSessao(t, atletaPendente), http.StatusForbidden, "forbidden"},
		{"coach com vínculo de comissão", codigoPixAdversario1, origemDaWeb, a.abrirSessao(t, coach), http.StatusForbidden, "forbidden"},
		{"admin pendente", codigoPixAdversario2, origemDaWeb, a.abrirSessao(t, adminPendente), http.StatusForbidden, "forbidden"},
		{"admin restrito a uma categoria", codigoPixAdversario1, origemDaWeb, a.abrirSessao(t, adminRestrito), http.StatusForbidden, "forbidden"},
		{"admin sem escopo financeiro", codigoPixAdversario2, origemDaWeb, a.abrirSessao(t, adminSemEscopo), http.StatusForbidden, "forbidden"},
		{"admin global com sessão revogada", codigoPixAdversario1, origemDaWeb, cookieRevogado, http.StatusUnauthorized, "unauthorized"},
		{"admin global sem origem", codigoPixAdversario2, "", cookieGlobal, http.StatusForbidden, "forbidden"},
		{"admin global origem alheia", codigoPixAdversario1, "http://malicioso.invalid", cookieGlobal, http.StatusForbidden, "forbidden"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			resp := requisitarTreino(t, a.servidor, http.MethodPut, caminhoDoPixDoAdmin,
				escritaDePix{CodigoPix: caso.codigo}, caso.origem, caso.cookie, nil)
			exigirErroDePix(t, resp, caso.status, caso.erro)
		})
	}

	// O código em uso é o da edição válida: nem o código adversário,
	// nem a autoria, nem o horário se moveram.
	exigirPixPersistidoIgual(t, antes, lerPixPersistido(t, a.pool))
	exigirPixConfigurado(t, buscar(t, a.servidor, caminhoDoPixDoAdmin, cookieGlobal),
		codigoPixV1, adminGlobal.ID)
	exigirPixConfigurado(t, buscar(t, a.servidor, caminhoDoPixDoAtleta, a.abrirSessao(t, atletaAtiva)),
		codigoPixV1, adminGlobal.ID)
}

// TestPixContratoValidacaoNaoAlteraCodigoPersistido cobre a validação da
// escrita do B06: código ausente, nulo, de tipo errado, vazio, só com
// espaços, com salto interno, campo fora do contrato e JSON malformado
// respondem 400 e preservam a configuração vigente. Espaço simples
// interno (59/60) é válido: o seu roundtrip está no teste de
// TrimSpace nas pontas.
func TestPixContratoValidacaoNaoAlteraCodigoPersistido(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	adminGlobal := a.criarContaDeCobranca(t, "pix.validacao.global@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	cookieGlobal := a.abrirSessao(t, adminGlobal)
	salvarPixDoClube(t, a, cookieGlobal, codigoPixV1, adminGlobal.ID)
	antes := lerPixPersistido(t, a.pool)

	casos := []struct {
		nome   string
		cru    string
		pedido escritaDePix
	}{
		{"código vazio", "", escritaDePix{CodigoPix: ""}},
		{"código só com espaços", "", escritaDePix{CodigoPix: "   \t  "}},
		{"salto interno", "", escritaDePix{CodigoPix: "0002012658\n0014BR.GOV"}},
		{"campo ausente", `{}`, escritaDePix{}},
		{"código nulo", `{"codigo_pix":null}`, escritaDePix{}},
		{"código numérico", `{"codigo_pix":12345}`, escritaDePix{}},
		{"campo fora do contrato", `{"codigo_pix":"` + codigoPixAdversario1 + `","atualizado_por":"` + adminGlobal.ID + `"}`, escritaDePix{}},
		{"JSON malformado", `{"codigo_pix":`, escritaDePix{}},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			var resp *http.Response
			if caso.cru != "" {
				resp = requisitarPixCru(t, a.servidor, []byte(caso.cru), cookieGlobal)
			} else {
				resp = requisitarTreino(t, a.servidor, http.MethodPut, caminhoDoPixDoAdmin,
					caso.pedido, origemDaWeb, cookieGlobal, nil)
			}
			exigirErroDePix(t, resp, http.StatusBadRequest, "invalid_request")
		})
	}

	exigirPixPersistidoIgual(t, antes, lerPixPersistido(t, a.pool))
	exigirPixConfigurado(t, buscar(t, a.servidor, caminhoDoPixDoAdmin, cookieGlobal),
		codigoPixV1, adminGlobal.ID)
}

// TestPixContratoLeiturasExigemPapelProprio cobre as guardas das duas
// leituras: a do admin é ExigirAdmin, a de A12 é atleta ativo — sem
// sessão, 401; papel errado ou atleta pendente, 403. As tentativas não
// alteram o código lido em seguida pelo titular autorizado.
func TestPixContratoLeiturasExigemPapelProprio(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	adminGlobal := a.criarContaDeCobranca(t, "pix.leitura.global@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	cookieGlobal := a.abrirSessao(t, adminGlobal)
	salvarPixDoClube(t, a, cookieGlobal, codigoPixV1, adminGlobal.ID)

	atletaAtiva := a.criarAtletaDeCobranca(t, "pix.leitura.atleta@siena.invalid", "Atleta Ativa", "fem_base", "active")
	atletaPendente := a.criarAtletaDeCobranca(t, "pix.leitura.pendente@siena.invalid", "Atleta Pendente", "fem_base", "pending_approval")
	coach := a.criarContaDeCobranca(t, "pix.leitura.coach@siena.invalid", "coach", "active")

	casos := []struct {
		nome    string
		caminho string
		cookie  *http.Cookie
		status  int
		erro    string
	}{
		{"admin sem sessão", caminhoDoPixDoAdmin, nil, http.StatusUnauthorized, "unauthorized"},
		{"atleta na leitura do admin", caminhoDoPixDoAdmin, a.abrirSessao(t, atletaAtiva), http.StatusForbidden, "forbidden"},
		{"coach na leitura do admin", caminhoDoPixDoAdmin, a.abrirSessao(t, coach), http.StatusForbidden, "forbidden"},
		{"atleta sem sessão", caminhoDoPixDoAtleta, nil, http.StatusUnauthorized, "unauthorized"},
		{"atleta pendente na leitura de A12", caminhoDoPixDoAtleta, a.abrirSessao(t, atletaPendente), http.StatusForbidden, "forbidden"},
		{"coach na leitura de A12", caminhoDoPixDoAtleta, a.abrirSessao(t, coach), http.StatusForbidden, "forbidden"},
		{"admin na leitura de A12", caminhoDoPixDoAtleta, cookieGlobal, http.StatusForbidden, "forbidden"},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			exigirErroDePix(t, buscar(t, a.servidor, caso.caminho, caso.cookie), caso.status, caso.erro)
		})
	}

	// Os dois titulares autorizados continuam lendo o mesmo código.
	exigirPixConfigurado(t, buscar(t, a.servidor, caminhoDoPixDoAdmin, cookieGlobal),
		codigoPixV1, adminGlobal.ID)
	exigirPixConfigurado(t, buscar(t, a.servidor, caminhoDoPixDoAtleta, a.abrirSessao(t, atletaAtiva)),
		codigoPixV1, adminGlobal.ID)
}

// TestPixContratoEspacosNasPontasSaoAparados cobre a normalização da
// colagem do B06 isoladamente: espaços e salto nas pontas não entram no
// código persistido nem no devolvido pelas leituras, enquanto os espaços
// simples internos dos campos 59/60 são preservados byte a byte no
// roundtrip (resposta, persistência e leitura de A12).
func TestPixContratoEspacosNasPontasSaoAparados(t *testing.T) {
	a := novoAmbienteDeCobrancas(t)

	adminGlobal := a.criarContaDeCobranca(t, "pix.trim.global@siena.invalid", "admin", "active")
	definirCategoriasFinanceiras(t, a.pool, adminGlobal.ID, nil)
	cookieGlobal := a.abrirSessao(t, adminGlobal)
	atleta := a.criarAtletaDeCobranca(t, "pix.trim.atleta@siena.invalid", "Atleta", "fem_base", "active")

	resp := requisitarTreino(t, a.servidor, http.MethodPut, caminhoDoPixDoAdmin,
		escritaDePix{CodigoPix: "  " + codigoPixComEspaco + "\n"}, origemDaWeb, cookieGlobal, nil)
	salvo, corpo := exigirPixConfigurado(t, resp, codigoPixComEspaco, adminGlobal.ID)
	if !strings.Contains(*salvo.CodigoPix, "FULANO DE TAL") ||
		!strings.Contains(*salvo.CodigoPix, "SAO PAULO") || strings.Contains(*salvo.CodigoPix, "\n") {
		t.Fatalf("o código devolvido não preservou os espaços internos: %s", corpo)
	}
	exigirPixPersistido(t, a.pool, codigoPixComEspaco, adminGlobal.ID)
	exigirPixConfigurado(t, buscar(t, a.servidor, caminhoDoPixDoAtleta, a.abrirSessao(t, atleta)),
		codigoPixComEspaco, adminGlobal.ID)
}

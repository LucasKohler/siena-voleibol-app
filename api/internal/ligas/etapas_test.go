package ligas_test

// Testes determinísticos do serviço de ligas (Change 5, tarefa 2.1):
// o instante exato do prazo com relógio injetado, o job de encerramento
// condicional e repetível e o ciclo criar/editar/cancelar com as regras de
// estado. O contrato HTTP completo é exercitado pelo roteador real em
// api/internal/httpapi/etapas_test.go; aqui o serviço é chamado direto,
// sem sessão HTTP, com usuário/versão informados como a camada HTTP faz.
//
// ASSINATURAS MÍNIMAS DO SERVIÇO ESPERADAS DE 2.2 (pacote ligas)
//
//	var (
//	    ErrSessaoRevogada         error // conta/versão de sessão mudou      -> 401
//	    ErrPapelNaoAutorizado     error // não é o papel ativo exigido       -> 403
//	    ErrFichaAusente           error // atleta ativo sem ficha            -> 500
//	    ErrNaoEncontrado          error // etapa inexistente/outra categoria -> 404
//	    ErrCategoriaInvalida      error // categoria fora do catálogo        -> 422
//	    ErrValidacao              error // escrita/pedido inválido           -> 400
//	    ErrConflitoRevisao        error // revisão otimista desatualizada    -> 409
//	    ErrPrazoEncerrado         error // disponibilidade desde o prazo     -> 403
//	    ErrAlteracaoNaoPermitida  error // vagas/prazo/previsão/logística
//	                                    // fora do estado permitido          -> 403
//	)
//
//	type Etapa struct {
//	    ID, Categoria, Liga, Titulo, Local, Estado string
//	    Inicio, PrazoDisponibilidade, PrevisaoPublicacao time.Time
//	    Revisao int
//	    Vagas   map[string]int // os seis grupos, sempre completos
//	} // JSON: id,categoria,liga,titulo,inicio,local,
//	  // prazo_disponibilidade,previsao_publicacao,estado,revisao,vagas
//
//	type Escrita struct {
//	    Categoria, Liga, Titulo, Local string
//	    Inicio, PrazoDisponibilidade, PrevisaoPublicacao time.Time
//	    Vagas   map[string]int // seis grupos obrigatórios; zero vale
//	    Revisao *int           // obrigatório só no Editar
//	}
//
//	type Disponibilidade struct {
//	    Disponivel bool `json:"disponivel"`
//	    Revisao    int  `json:"revisao"`
//	}
//
//	type PedidoDeDisponibilidade struct {
//	    Disponivel bool
//	    Revisao    *int // obrigatório, inclusive 0 (implícita inicial)
//	}
//
//	type DetalheDoAtleta struct {
//	    Etapa                  // embutida: os campos da etapa no JSON
//	    DisponibilidadeAberta  bool           `json:"disponibilidade_aberta"`
//	    Disponibilidade        *Disponibilidade `json:"disponibilidade"` // nil = sem resposta
//	}
//
//	func NovoServico(pool *pgxpool.Pool) *Servico
//	func NovoServicoComRelogio(pool *pgxpool.Pool, relogio func() time.Time) *Servico
//	func (s *Servico) Criar(ctx context.Context, usuarioID string, versaoDaSessao int, escrita Escrita) (Etapa, error)
//	func (s *Servico) Editar(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string, escrita Escrita) (Etapa, error)
//	func (s *Servico) Cancelar(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string, revisao int) (Etapa, error)
//	func (s *Servico) ListarDoAdmin(ctx context.Context, usuarioID string, versaoDaSessao int, categoria string) ([]Etapa, error)
//	func (s *Servico) DetalheDoAdmin(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string) (Etapa, error)
//	func (s *Servico) ListarDoAtleta(ctx context.Context, usuarioID string, versaoDaSessao int) ([]Etapa, error)
//	func (s *Servico) DetalheDoAtleta(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string) (DetalheDoAtleta, error)
//	func (s *Servico) ResponderDisponibilidade(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string, pedido PedidoDeDisponibilidade) (Disponibilidade, error)
//	func (s *Servico) EncerrarVencidas(ctx context.Context) (int, error)
//
// Semântica congelada:
//
//   - O relógio do serviço (time.Now no NovoServico; o injetado no
//     NovoServicoComRelogio, com nil valendo time.Now) decide o prazo.
//     Disponibilidade está aberta somente com estado persistido
//     open_availability E agora < prazo_disponibilidade: no instante
//     exato do prazo já fechou, mesmo com o job atrasado. A decisão é
//     relida depois do lock da etapa, imediatamente antes de gravar.
//   - EncerrarVencidas persiste closed_waiting_list com atualização
//     condicional (só open_availability com prazo <= agora pelo relógio
//     do serviço), incrementando a revisão da etapa uma única vez por
//     etapa; a devolução é quantas etapas aquela chamada encerrou.
//     Repetir — inclusive em concorrência — devolve 0 nas chamadas
//     seguintes e não toca em publicada/cancelada/futura nem reabre.
//   - Criar exige admin ativo revalidado na transação; Editar/Cancelar
//     também, sob o lock da etapa e com a revisão otimista conferida na
//     mesma transação (ErrConflitoRevisao). Categoria é fixa no Editar.
//   - Vagas e prazo só mudam com a disponibilidade efetivamente aberta;
//     a previsão só muda antes da publicação; logística muda até o
//     cancelamento, sem reabrir prazo nem tocar na lista publicada.
//     Fora do permitido: ErrAlteracaoNaoPermitida, nada gravado.
//   - Cancelar preserva linha, disponibilidades, vagas e call_ups;
//     repetir sobre cancelada é ErrAlteracaoNaoPermitida.
//
// O vermelho esperado antes de 2.2 é a falha de compilação dos símbolos
// acima (o pacote ligas ainda não existe); depois dela, as asserções de
// estado no PostgreSQL descartável. Esse vermelho é separado do HTTP,
// que compila e falha por rota ausente (404).

import (
	"database/sql"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
)

// ambienteDeLigasServico reúne o banco descartável, o serviço com o
// relógio controlado pelo teste e as contas sintéticas.
type ambienteDeLigasServico struct {
	pool    *pgxpool.Pool
	servico *ligas.Servico

	mu    sync.Mutex
	agora time.Time
}

func novoAmbienteDeLigasServico(t *testing.T, agora time.Time) *ambienteDeLigasServico {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	a := &ambienteDeLigasServico{pool: pool, agora: agora}
	a.servico = ligas.NovoServicoComRelogio(pool, a.relogio)
	return a
}

func (a *ambienteDeLigasServico) relogio() time.Time {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.agora
}

func (a *ambienteDeLigasServico) fixarAgora(agora time.Time) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.agora = agora
}

func (a *ambienteDeLigasServico) criarConta(t *testing.T, email, papel, status string) (string, int) {
	t.Helper()

	var (
		id      string
		versao  int
	)
	err := a.pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', $2, $3)
RETURNING id::text, session_version`, email, papel, status).Scan(&id, &versao)
	if err != nil {
		t.Fatalf("criar a conta sintética %q: %v", email, err)
	}
	return id, versao
}

func (a *ambienteDeLigasServico) criarAtleta(t *testing.T, email, nome, categoria, status string) (string, int) {
	t.Helper()

	id, versao := a.criarConta(t, email, "athlete", status)
	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, $2, '1998-03-14'::date, 'Levantadora', $3)`, id, nome, categoria); err != nil {
		t.Fatalf("criar a ficha sintética da conta %q: %v", id, err)
	}
	return id, versao
}

var gruposDoServicoDeLigas = []string{
	"setter", "outside_hitter", "middle_blocker", "opposite", "libero", "unassigned",
}

func vagasCompletasDeLigas() map[string]int {
	return map[string]int{
		"setter":         1,
		"outside_hitter": 2,
		"middle_blocker": 2,
		"opposite":       0,
		"libero":         1,
		"unassigned":     3,
	}
}

func copiarVagasDeLigasServico(origem map[string]int) map[string]int {
	copia := make(map[string]int, len(origem))
	for grupo, vagas := range origem {
		copia[grupo] = vagas
	}
	return copia
}

type fixtureDeEtapaDeLigas struct {
	Categoria            string
	Titulo               string
	Inicio               time.Time
	Local                string
	PrazoDisponibilidade time.Time
	PrevisaoPublicacao   time.Time
	Estado               string
	Revisao              int
	PublicadoEm          *time.Time
	CanceladoEm          *time.Time
	Vagas                map[string]int
}

func inserirEtapaDeLigasServico(t *testing.T, pool *pgxpool.Pool, f fixtureDeEtapaDeLigas) string {
	t.Helper()

	if f.Categoria == "" {
		f.Categoria = "fem_base"
	}
	if f.Titulo == "" {
		f.Titulo = "Etapa de teste"
	}
	if f.Local == "" {
		f.Local = "Ginásio Siena"
	}
	if f.Estado == "" {
		f.Estado = "open_availability"
	}
	if f.Revisao == 0 {
		f.Revisao = 1
	}
	vagas := f.Vagas
	if vagas == nil {
		vagas = vagasCompletasDeLigas()
	}

	var publicado, cancelado any
	if f.PublicadoEm != nil {
		publicado = *f.PublicadoEm
	}
	if f.CanceladoEm != nil {
		cancelado = *f.CanceladoEm
	}

	var id string
	err := pool.QueryRow(t.Context(), `
INSERT INTO league_stages (category_id, league_name, title, starts_at, location,
                          availability_deadline_at, publication_forecast_at,
                          status, revision, published_at, cancelled_at)
VALUES ($1, 'Liga Gaúcha 2026', $2, $3, $4, $5, $6, $7, $8, $9, $10)
RETURNING id::text`,
		f.Categoria, f.Titulo, f.Inicio, f.Local,
		f.PrazoDisponibilidade, f.PrevisaoPublicacao,
		f.Estado, f.Revisao, publicado, cancelado).Scan(&id)
	if err != nil {
		t.Fatalf("inserir a etapa sintética: %v", err)
	}
	for _, grupo := range gruposDoServicoDeLigas {
		if _, err := pool.Exec(t.Context(), `
INSERT INTO league_stage_position_slots (stage_id, position_group, vacancies)
VALUES ($1::uuid, $2, $3)`, id, grupo, vagas[grupo]); err != nil {
			t.Fatalf("inserir as vagas do grupo %q: %v", grupo, err)
		}
	}
	return id
}

type etapaDeLigasNoBanco struct {
	Estado               string
	Revisao              int
	Inicio               time.Time
	PrazoDisponibilidade time.Time
	PrevisaoPublicacao   time.Time
	Publicado            sql.NullTime
	Cancelado            sql.NullTime
}

func lerEtapaNoBancoDeLigas(t *testing.T, pool *pgxpool.Pool, etapaID string) etapaDeLigasNoBanco {
	t.Helper()

	var linha etapaDeLigasNoBanco
	err := pool.QueryRow(t.Context(), `
SELECT status, revision, starts_at, availability_deadline_at, publication_forecast_at,
       published_at, cancelled_at
FROM league_stages
WHERE id = $1::uuid`, etapaID).Scan(
		&linha.Estado, &linha.Revisao, &linha.Inicio,
		&linha.PrazoDisponibilidade, &linha.PrevisaoPublicacao,
		&linha.Publicado, &linha.Cancelado)
	if err != nil {
		t.Fatalf("ler a etapa %q no banco: %v", etapaID, err)
	}
	return linha
}

func exigirEstadoDeLigas(t *testing.T, pool *pgxpool.Pool, etapaID, estado string) etapaDeLigasNoBanco {
	t.Helper()

	linha := lerEtapaNoBancoDeLigas(t, pool, etapaID)
	if linha.Estado != estado {
		t.Fatalf("estado no banco = %q, quer %q (etapa %s)", linha.Estado, estado, etapaID)
	}
	return linha
}

func exigirDisponibilidadeDeLigasNoBanco(t *testing.T, pool *pgxpool.Pool, etapaID, atletaID string, disponivel bool, revisao int) {
	t.Helper()

	var (
		obtida         bool
		obtidaRevisao  int
	)
	err := pool.QueryRow(t.Context(), `
SELECT available, revision
FROM stage_availabilities
WHERE stage_id = $1::uuid AND athlete_id = $2::uuid`, etapaID, atletaID).Scan(&obtida, &obtidaRevisao)
	if errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("nenhuma disponibilidade para o atleta %q na etapa %q; quer %t/%d", atletaID, etapaID, disponivel, revisao)
	}
	if err != nil {
		t.Fatalf("ler a disponibilidade gravada: %v", err)
	}
	if obtida != disponivel || obtidaRevisao != revisao {
		t.Errorf("disponibilidade no banco = %t/%d, quer %t/%d", obtida, obtidaRevisao, disponivel, revisao)
	}
}

func contarEtapasDeLigasServico(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM league_stages`).Scan(&total); err != nil {
		t.Fatalf("contar as etapas: %v", err)
	}
	return total
}

func revisaoPtrDeLigas(valor int) *int {
	return &valor
}

func exigirErroDeLigas(t *testing.T, contexto string, erro, esperado error) {
	t.Helper()

	if !errors.Is(erro, esperado) {
		t.Errorf("%s: erro = %v, quer %v", contexto, erro, esperado)
	}
}

// TestServicoLigasPrazoExatoComRelogioInjetado prova a fronteira do prazo
// sem depender do relógio da máquina: um segundo antes grava; no instante
// do prazo (e depois dele) recusa com ErrPrazoEncerrado, mesmo com o
// estado persistido ainda open_availability, e a resposta original fica.
func TestServicoLigasPrazoExatoComRelogioInjetado(t *testing.T) {
	prazo := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, prazo.Add(-time.Second))

	atletaID, versaoAtleta := a.criarAtleta(t, "ligas.prazo.atleta@siena.invalid",
		"Atleta do Prazo Exato", "fem_base", "active")
	outroID, versaoOutro := a.criarAtleta(t, "ligas.prazo.outro@siena.invalid",
		"Atleta de Outra Categoria", "masc_comp", "active")

	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Categoria:            "fem_base",
		Inicio:               prazo.Add(48 * time.Hour),
		PrazoDisponibilidade: prazo,
		PrevisaoPublicacao:   prazo.Add(24 * time.Hour),
	})

	ctx := t.Context()

	// Um segundo antes do prazo: aberta, e a primeira resposta grava.
	detalhe, err := a.servico.DetalheDoAtleta(ctx, atletaID, versaoAtleta, etapaID)
	if err != nil {
		t.Fatalf("detalhe um segundo antes do prazo: %v", err)
	}
	if !detalhe.DisponibilidadeAberta {
		t.Errorf("disponibilidade_aberta em prazo−1s = false, quer true")
	}
	if detalhe.Disponibilidade != nil {
		t.Errorf("disponibilidade inicial = %+v, quer nil (revisão implícita 0)", detalhe.Disponibilidade)
	}
	if !detalhe.PrazoDisponibilidade.Equal(prazo) {
		t.Errorf("prazo no detalhe = %v, quer %v", detalhe.PrazoDisponibilidade, prazo)
	}

	gravada, err := a.servico.ResponderDisponibilidade(ctx, atletaID, versaoAtleta, etapaID,
		ligas.PedidoDeDisponibilidade{Disponivel: true, Revisao: revisaoPtrDeLigas(0)})
	if err != nil {
		t.Fatalf("responder em prazo−1s: %v", err)
	}
	if !gravada.Disponivel || gravada.Revisao != 1 {
		t.Fatalf("gravação em prazo−1s = %+v, quer true/1", gravada)
	}
	exigirDisponibilidadeDeLigasNoBanco(t, a.pool, etapaID, atletaID, true, 1)

	// Outra categoria não lê nem responde, mesmo com o prazo aberto.
	if _, err := a.servico.DetalheDoAtleta(ctx, outroID, versaoOutro, etapaID); !errors.Is(err, ligas.ErrNaoEncontrado) {
		t.Errorf("detalhe de outra categoria: erro = %v, quer ErrNaoEncontrado", err)
	}
	if _, err := a.servico.ResponderDisponibilidade(ctx, outroID, versaoOutro, etapaID,
		ligas.PedidoDeDisponibilidade{Disponivel: true, Revisao: revisaoPtrDeLigas(0)}); !errors.Is(err, ligas.ErrNaoEncontrado) {
		t.Errorf("resposta de outra categoria: erro = %v, quer ErrNaoEncontrado", err)
	}

	// No instante exato do prazo: fechada, sem o job ter persistido nada.
	a.fixarAgora(prazo)
	detalhe, err = a.servico.DetalheDoAtleta(ctx, atletaID, versaoAtleta, etapaID)
	if err != nil {
		t.Fatalf("detalhe no instante do prazo: %v", err)
	}
	if detalhe.DisponibilidadeAberta {
		t.Errorf("disponibilidade_aberta no instante do prazo = true, quer false")
	}
	if detalhe.Estado != "open_availability" {
		t.Errorf("estado persistido no instante do prazo = %q, quer open_availability (job atrasado)", detalhe.Estado)
	}
	if detalhe.Disponibilidade == nil || !detalhe.Disponibilidade.Disponivel || detalhe.Disponibilidade.Revisao != 1 {
		t.Errorf("resposta no instante do prazo = %+v, quer a original true/1", detalhe.Disponibilidade)
	}

	if _, err := a.servico.ResponderDisponibilidade(ctx, atletaID, versaoAtleta, etapaID,
		ligas.PedidoDeDisponibilidade{Disponivel: false, Revisao: revisaoPtrDeLigas(1)}); !errors.Is(err, ligas.ErrPrazoEncerrado) {
		t.Errorf("responder no instante do prazo: erro = %v, quer ErrPrazoEncerrado", err)
	}
	exigirDisponibilidadeDeLigasNoBanco(t, a.pool, etapaID, atletaID, true, 1)

	// Um segundo depois também recusa, preservando a resposta original.
	a.fixarAgora(prazo.Add(time.Second))
	if _, err := a.servico.ResponderDisponibilidade(ctx, atletaID, versaoAtleta, etapaID,
		ligas.PedidoDeDisponibilidade{Disponivel: false, Revisao: revisaoPtrDeLigas(1)}); !errors.Is(err, ligas.ErrPrazoEncerrado) {
		t.Errorf("responder em prazo+1s: erro = %v, quer ErrPrazoEncerrado", err)
	}
	exigirDisponibilidadeDeLigasNoBanco(t, a.pool, etapaID, atletaID, true, 1)
	exigirEstadoDeLigas(t, a.pool, etapaID, "open_availability")
}

// TestServicoLigasEncerrarVencidasCondicionalERepetivel prova o job: só
// encerra etapas ainda abertas com prazo <= agora (o instante exato
// incluído), uma vez só, mesmo sob duas passagens concorrentes.
func TestServicoLigasEncerrarVencidasCondicionalERepetivel(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)

	atletaID, _ := a.criarAtleta(t, "ligas.job.atleta@siena.invalid",
		"Atleta do Job", "fem_base", "active")

	novaEtapa := func(titulo string, prazoEtapa time.Time, estado string, revisao int) string {
		return inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
			Titulo:               titulo,
			Inicio:               prazoEtapa.Add(72 * time.Hour),
			PrazoDisponibilidade: prazoEtapa,
			PrevisaoPublicacao:   prazoEtapa.Add(24 * time.Hour),
			Estado:               estado,
			Revisao:              revisao,
		})
	}

	vencida := novaEtapa("Vencida", agora.Add(-time.Hour), "open_availability", 2)
	noLimite := novaEtapa("No Limite", agora, "open_availability", 1)
	futura := novaEtapa("Futura", agora.Add(time.Hour), "open_availability", 1)
	publicadaEm := agora.Add(-48 * time.Hour)
	publicada := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo: "Publicada", Inicio: agora.Add(72 * time.Hour),
		PrazoDisponibilidade: agora.Add(-96 * time.Hour),
		PrevisaoPublicacao:   agora.Add(-72 * time.Hour),
		Estado:               "published", Revisao: 4, PublicadoEm: &publicadaEm,
	})
	canceladoEm := agora.Add(-time.Hour)
	cancelada := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo: "Cancelada", Inicio: agora.Add(72 * time.Hour),
		PrazoDisponibilidade: agora.Add(-time.Hour),
		PrevisaoPublicacao:   agora.Add(time.Hour),
		Estado:               "cancelled", Revisao: 2, CanceladoEm: &canceladoEm,
	})
	jaFechada := novaEtapa("Já Fechada", agora.Add(-2*time.Hour), "closed_waiting_list", 3)

	if _, err := a.pool.Exec(t.Context(), `
INSERT INTO stage_availabilities (stage_id, athlete_id, available, revision)
VALUES ($1::uuid, $2::uuid, true, 1)`, vencida, atletaID); err != nil {
		t.Fatalf("inserir a disponibilidade da etapa vencida: %v", err)
	}

	ctx := t.Context()

	// Duas passagens concorrentes no mesmo instante: entre elas, só as
	// duas etapas abertas e vencidas (a do prazo exato incluída) encerram.
	type resultadoDoJob struct {
		encerradas int
		erro       error
	}
	resultados := make(chan resultadoDoJob, 2)
	inicio := make(chan struct{})
	var espera sync.WaitGroup
	for i := 0; i < 2; i++ {
		espera.Add(1)
		go func() {
			defer espera.Done()
			<-inicio
			encerradas, erro := a.servico.EncerrarVencidas(ctx)
			resultados <- resultadoDoJob{encerradas: encerradas, erro: erro}
		}()
	}
	close(inicio)
	espera.Wait()
	close(resultados)

	totalEncerradas := 0
	for resultado := range resultados {
		if resultado.erro != nil {
			t.Fatalf("EncerrarVencidas concorrente: %v", resultado.erro)
		}
		totalEncerradas += resultado.encerradas
	}
	if totalEncerradas != 2 {
		t.Errorf("etapas encerradas pelas duas passagens = %d, quer 2 somadas", totalEncerradas)
	}

	vencidaDepois := exigirEstadoDeLigas(t, a.pool, vencida, "closed_waiting_list")
	if vencidaDepois.Revisao != 3 {
		t.Errorf("revisão da vencida = %d, quer 3 (2 + o encerramento, uma vez só)", vencidaDepois.Revisao)
	}
	noLimiteDepois := exigirEstadoDeLigas(t, a.pool, noLimite, "closed_waiting_list")
	if noLimiteDepois.Revisao != 2 {
		t.Errorf("revisão da etapa no limite = %d, quer 2 (1 + o encerramento)", noLimiteDepois.Revisao)
	}
	exigirEstadoDeLigas(t, a.pool, futura, "open_availability")
	exigirEstadoDeLigas(t, a.pool, publicada, "published")
	exigirEstadoDeLigas(t, a.pool, cancelada, "cancelled")
	jaFechadaDepois := exigirEstadoDeLigas(t, a.pool, jaFechada, "closed_waiting_list")
	if jaFechadaDepois.Revisao != 3 {
		t.Errorf("revisão da já fechada = %d, quer 3 preservada", jaFechadaDepois.Revisao)
	}
	publicadaDepois := lerEtapaNoBancoDeLigas(t, a.pool, publicada)
	if !publicadaDepois.Publicado.Valid || !publicadaDepois.Publicado.Time.Equal(publicadaEm) {
		t.Errorf("published_at mudou no job: %v", publicadaDepois.Publicado)
	}
	exigirDisponibilidadeDeLigasNoBanco(t, a.pool, vencida, atletaID, true, 1)

	// Repetir no mesmo instante não encerra nem incrementa de novo.
	encerradas, err := a.servico.EncerrarVencidas(ctx)
	if err != nil {
		t.Fatalf("EncerrarVencidas repetido: %v", err)
	}
	if encerradas != 0 {
		t.Errorf("segunda passagem encerrou %d etapa(s), quer 0", encerradas)
	}
	if depois := lerEtapaNoBancoDeLigas(t, a.pool, vencida); depois.Revisao != vencidaDepois.Revisao {
		t.Errorf("repetir o job incrementou a revisão da vencida: %d -> %d", vencidaDepois.Revisao, depois.Revisao)
	}

	// Avançando o relógio para depois do prazo da futura, ela encerra; as
	// demais ficam como estão.
	a.fixarAgora(agora.Add(2 * time.Hour))
	encerradas, err = a.servico.EncerrarVencidas(ctx)
	if err != nil {
		t.Fatalf("EncerrarVencidas após avançar o relógio: %v", err)
	}
	if encerradas != 1 {
		t.Errorf("passagem após o prazo da futura encerrou %d, quer 1", encerradas)
	}
	exigirEstadoDeLigas(t, a.pool, futura, "closed_waiting_list")
	if depois := lerEtapaNoBancoDeLigas(t, a.pool, vencida); depois.Revisao != vencidaDepois.Revisao {
		t.Errorf("a revisão da vencida mudou numa passagem posterior: %d", depois.Revisao)
	}
}

// TestServicoLigasCriacaoEdicaoECancelamentoComRelogio cobre o ciclo do
// serviço: criar válido, guardas de papel, escrita inválida sem gravar,
// edição de logística em publicada preservando a lista, trava de
// vagas/prazo/previsão pelo estado e cancelamento com revisão.
func TestServicoLigasCriacaoEdicaoECancelamentoComRelogio(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)

	adminID, versaoAdmin := a.criarConta(t, "ligas.ciclo.admin@siena.invalid", "admin", "active")
	adminPendenteID, versaoAdminPendente := a.criarConta(t, "ligas.ciclo.admin.pendente@siena.invalid", "admin", "pending_approval")
	atletaID, versaoAtleta := a.criarAtleta(t, "ligas.ciclo.atleta@siena.invalid",
		"Atleta do Ciclo", "fem_base", "active")

	ctx := t.Context()
	escritaValida := ligas.Escrita{
		Categoria:            "fem_base",
		Liga:                 "Liga Gaúcha 2026",
		Titulo:               "Etapa do Ciclo",
		Inicio:               agora.Add(7 * 24 * time.Hour),
		Local:                "Ginásio Siena",
		PrazoDisponibilidade: agora.Add(3 * 24 * time.Hour),
		PrevisaoPublicacao:   agora.Add(5 * 24 * time.Hour),
		Vagas:                vagasCompletasDeLigas(),
	}

	t.Run("criação e guardas", func(t *testing.T) {
		if _, err := a.servico.Criar(ctx, atletaID, versaoAtleta, escritaValida); !errors.Is(err, ligas.ErrPapelNaoAutorizado) {
			t.Errorf("criar como atleta: erro = %v, quer ErrPapelNaoAutorizado", err)
		}
		if _, err := a.servico.Criar(ctx, adminPendenteID, versaoAdminPendente, escritaValida); !errors.Is(err, ligas.ErrPapelNaoAutorizado) {
			t.Errorf("criar como admin inativo: erro = %v, quer ErrPapelNaoAutorizado", err)
		}
		if total := contarEtapasDeLigasServico(t, a.pool); total != 0 {
			t.Fatalf("as criações negadas gravaram %d etapa(s)", total)
		}

		incompleta := escritaValida
		incompleta.Vagas = copiarVagasDeLigasServico(escritaValida.Vagas)
		delete(incompleta.Vagas, "libero")
		if _, err := a.servico.Criar(ctx, adminID, versaoAdmin, incompleta); !errors.Is(err, ligas.ErrValidacao) {
			t.Errorf("criar sem um grupo: erro = %v, quer ErrValidacao", err)
		}

		quebrada := escritaValida
		quebrada.PrevisaoPublicacao = quebrada.Inicio
		if _, err := a.servico.Criar(ctx, adminID, versaoAdmin, quebrada); !errors.Is(err, ligas.ErrValidacao) {
			t.Errorf("criar com previsão no início: erro = %v, quer ErrValidacao", err)
		}
		if total := contarEtapasDeLigasServico(t, a.pool); total != 0 {
			t.Fatalf("as escritas inválidas gravaram %d etapa(s)", total)
		}

		criada, err := a.servico.Criar(ctx, adminID, versaoAdmin, escritaValida)
		if err != nil {
			t.Fatalf("criar etapa válida: %v", err)
		}
		if criada.ID == "" || criada.Estado != "open_availability" || criada.Revisao != 1 ||
			criada.Categoria != "fem_base" || !criada.Inicio.Equal(escritaValida.Inicio) {
			t.Fatalf("etapa criada = %+v, quer aberta com revisão 1", criada)
		}
		if len(criada.Vagas) != 6 || criada.Vagas["opposite"] != 0 {
			t.Errorf("vagas da criada = %v, quer os seis grupos com zero", criada.Vagas)
		}
		exigirEstadoDeLigas(t, a.pool, criada.ID, "open_availability")
	})

	// Edição de logística em etapa publicada preserva a lista; vagas,
	// prazo e previsão ficam travados pelo estado.
	publicadoEm := agora.Add(-24 * time.Hour)
	publicadaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Publicada do Serviço",
		Inicio:               agora.Add(5 * 24 * time.Hour),
		PrazoDisponibilidade: agora.Add(-48 * time.Hour),
		PrevisaoPublicacao:   agora.Add(-24 * time.Hour),
		Estado:               "published", Revisao: 3, PublicadoEm: &publicadoEm,
	})
	if _, err := a.pool.Exec(ctx, `
INSERT INTO stage_availabilities (stage_id, athlete_id, available, revision)
VALUES ($1::uuid, $2::uuid, true, 1)`, publicadaID, atletaID); err != nil {
		t.Fatalf("inserir a disponibilidade da publicada: %v", err)
	}
	if _, err := a.pool.Exec(ctx, `
INSERT INTO call_ups (stage_id, athlete_id, position_group)
VALUES ($1::uuid, $2::uuid, 'setter')`, publicadaID, atletaID); err != nil {
		t.Fatalf("inserir a convocação da publicada: %v", err)
	}

	escritaPublicada := func(revisao int) ligas.Escrita {
		atual, err := a.servico.DetalheDoAdmin(ctx, adminID, versaoAdmin, publicadaID)
		if err != nil {
			t.Fatalf("ler a publicada para editar: %v", err)
		}
		return ligas.Escrita{
			Categoria:            atual.Categoria,
			Liga:                 atual.Liga,
			Titulo:               atual.Titulo,
			Inicio:               atual.Inicio,
			Local:                atual.Local,
			PrazoDisponibilidade: atual.PrazoDisponibilidade,
			PrevisaoPublicacao:   atual.PrevisaoPublicacao,
			Vagas:                copiarVagasDeLigasServico(atual.Vagas),
			Revisao:              revisaoPtrDeLigas(revisao),
		}
	}

	t.Run("publicada: logística sim, vagas/prazo/previsão não", func(t *testing.T) {
		antes := lerEtapaNoBancoDeLigas(t, a.pool, publicadaID)

		escrita := escritaPublicada(antes.Revisao)
		escrita.Local = "Quadra Publicada Nova"
		editada, err := a.servico.Editar(ctx, adminID, versaoAdmin, publicadaID, escrita)
		if err != nil {
			t.Fatalf("editar o local da publicada: %v", err)
		}
		if editada.Estado != "published" || editada.Local != "Quadra Publicada Nova" || editada.Revisao != antes.Revisao+1 {
			t.Fatalf("publicada editada = %+v, quer published no novo local com revisão %d", editada, antes.Revisao+1)
		}
		var convocacoes int
		if err := a.pool.QueryRow(ctx, `SELECT count(*) FROM call_ups WHERE stage_id = $1::uuid`, publicadaID).Scan(&convocacoes); err != nil {
			t.Fatalf("contar as convocações: %v", err)
		}
		if convocacoes != 1 {
			t.Errorf("convocações depois da edição = %d, quer 1 preservada", convocacoes)
		}
		exigirDisponibilidadeDeLigasNoBanco(t, a.pool, publicadaID, atletaID, true, 1)

		atual := lerEtapaNoBancoDeLigas(t, a.pool, publicadaID)
		escrita = escritaPublicada(atual.Revisao)
		escrita.Vagas["setter"] = 9
		if _, err := a.servico.Editar(ctx, adminID, versaoAdmin, publicadaID, escrita); !errors.Is(err, ligas.ErrAlteracaoNaoPermitida) {
			t.Errorf("mudar vagas de publicada: erro = %v, quer ErrAlteracaoNaoPermitida", err)
		}

		escrita = escritaPublicada(atual.Revisao)
		escrita.PrazoDisponibilidade = atual.PrazoDisponibilidade.Add(time.Hour)
		if _, err := a.servico.Editar(ctx, adminID, versaoAdmin, publicadaID, escrita); !errors.Is(err, ligas.ErrAlteracaoNaoPermitida) {
			t.Errorf("mudar o prazo de publicada: erro = %v, quer ErrAlteracaoNaoPermitida", err)
		}

		escrita = escritaPublicada(atual.Revisao)
		escrita.PrevisaoPublicacao = atual.PrevisaoPublicacao.Add(time.Hour)
		if _, err := a.servico.Editar(ctx, adminID, versaoAdmin, publicadaID, escrita); !errors.Is(err, ligas.ErrAlteracaoNaoPermitida) {
			t.Errorf("mudar a previsão de publicada: erro = %v, quer ErrAlteracaoNaoPermitida", err)
		}

		depois := lerEtapaNoBancoDeLigas(t, a.pool, publicadaID)
		if depois.Revisao != atual.Revisao || !depois.Publicado.Valid || !depois.Publicado.Time.Equal(publicadoEm) {
			t.Errorf("as edições recusadas alteraram a publicada: %+v", depois)
		}
	})

	t.Run("cancelamento com revisão preserva o histórico", func(t *testing.T) {
		atual, err := a.servico.DetalheDoAdmin(ctx, adminID, versaoAdmin, publicadaID)
		if err != nil {
			t.Fatalf("ler a publicada para cancelar: %v", err)
		}
		if _, err := a.servico.Cancelar(ctx, adminID, versaoAdmin, publicadaID, atual.Revisao+99); !errors.Is(err, ligas.ErrConflitoRevisao) {
			t.Errorf("cancelar com revisão obsoleta: erro = %v, quer ErrConflitoRevisao", err)
		}
		exigirEstadoDeLigas(t, a.pool, publicadaID, "published")

		cancelada, err := a.servico.Cancelar(ctx, adminID, versaoAdmin, publicadaID, atual.Revisao)
		if err != nil {
			t.Fatalf("cancelar a publicada: %v", err)
		}
		if cancelada.Estado != "cancelled" || cancelada.Revisao != atual.Revisao+1 {
			t.Fatalf("cancelada = %+v, quer cancelled com revisão %d", cancelada, atual.Revisao+1)
		}
		gravada := exigirEstadoDeLigas(t, a.pool, publicadaID, "cancelled")
		if !gravada.Publicado.Valid || !gravada.Publicado.Time.Equal(publicadoEm) || !gravada.Cancelado.Valid {
			t.Errorf("o cancelamento apagou a publicação ou não marcou cancelled_at: %+v", gravada)
		}
		var convocacoes int
		if err := a.pool.QueryRow(ctx, `SELECT count(*) FROM call_ups WHERE stage_id = $1::uuid`, publicadaID).Scan(&convocacoes); err != nil {
			t.Fatalf("contar as convocações após cancelar: %v", err)
		}
		if convocacoes != 1 {
			t.Errorf("convocações após cancelar = %d, quer 1 preservada", convocacoes)
		}
		exigirDisponibilidadeDeLigasNoBanco(t, a.pool, publicadaID, atletaID, true, 1)

		if _, err := a.servico.Cancelar(ctx, adminID, versaoAdmin, publicadaID, cancelada.Revisao); !errors.Is(err, ligas.ErrAlteracaoNaoPermitida) {
			t.Errorf("cancelar de novo: erro = %v, quer ErrAlteracaoNaoPermitida", err)
		}
		depois := lerEtapaNoBancoDeLigas(t, a.pool, publicadaID)
		if !depois.Cancelado.Time.Equal(gravada.Cancelado.Time) || depois.Revisao != gravada.Revisao {
			t.Errorf("repetir o cancelamento alterou a etapa: antes %+v, depois %+v", gravada, depois)
		}
	})

	exigirErroDeLigas(t, "detalhe inexistente",
		erroDe(func() error {
			_, err := a.servico.DetalheDoAdmin(ctx, adminID, versaoAdmin, "00000000-0000-4000-8000-00000000e7a9")
			return err
		}()), ligas.ErrNaoEncontrado)
}

func erroDe(operacao func() error) error {
	return operacao()
}

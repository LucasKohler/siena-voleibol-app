package ligas_test

// Testes de regressão da revisão cruzada em bcf9e66 (tarefa 6.2). Só testes:
// nenhum comportamento de produção é alterado aqui, então o vermelho destes
// casos é a prova dos achados até a correção da tarefa seguinte.
//
// Achado 1 — UUID em maiúsculas. O formato aceito inclui letras maiúsculas e
// o PostgreSQL resolve o ::uuid, mas Publicar, Editar (mudança de logística)
// e Cancelar montavam a chave estável do evento e o resource_id do aviso com
// o texto cru recebido. A fila grava league_stage_id como uuid (canônico),
// então a chave e o recurso em maiúsculas divergem da revalidação do push,
// que compara d.source_event_key = tipo || ':' || league_stage_id::text e
// n.resource_id = league_stage_id::text (api/internal/push/servico.go): a
// entrega nasceria incoerente e nunca passaria na revalidação. O contrato
// esperado é o UUID canônico (minúsculas, como o id::text devolve) no DTO, no
// aviso, na entrega e nas duas chaves. Editar ainda devolvia o ID cru no DTO.
//
// Achado 2 — lock da conta admin. Criar, Editar e Cancelar revalidavam o
// admin com validarAdmin (sem lock), então uma revogação/desativação podia
// confirmar entre a revalidação e o commit. Publicar já revalida com
// validarAdminComBloqueio (FOR SHARE) e a ordem é etapa primeiro, conta
// depois. O contrato esperado é o mesmo FOR SHARE até o commit nas três
// escritas — em Criar antes de inserir (não há etapa prévia para travar),
// em Editar/Cancelar depois do FOR UPDATE da etapa, como em Publicar.
//
// Coordenação determinística do achado 2, sem tocar no schema de produção:
// o relógio injetado (NovoServicoComRelogio) é chamado dentro da transação,
// depois da revalidação do admin e antes do commit, nas três escritas. O
// teste para o relógio nesse instante, dispara a revogação concorrente
// (UPDATE users com session_version + 1, a escrita que revoga sessões) e só
// então observa o PostgreSQL: ou a revogação conclui com a escrita ainda
// parada (bug), ou a sessão dela aparece esperando lock em pg_stat_activity
// (contrato). Nada depende de um sleep solto: a parada é sinalizada pelo
// relógio e a espera pelo lock é observada no banco.

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
)

// idEtapa62Canonico é o UUID (válido em versão/variante) gravado na fixture.
// As letras garantem que a forma maiúscula difira da canônica de propósito,
// sem depender do acaso de um gen_random_uuid() sem letras.
const idEtapa62Canonico = "5d8f2a1b-6c3e-4f7a-9b0c-1d2e3f4a5b6c"

func idEtapa62Maiuscula(t *testing.T) string {
	t.Helper()

	maiuscula := strings.ToUpper(idEtapa62Canonico)
	if maiuscula == idEtapa62Canonico || !strings.EqualFold(maiuscula, idEtapa62Canonico) {
		t.Fatalf("a fixture %q não tem letras para o caso maiúsculo: %q", idEtapa62Canonico, maiuscula)
	}
	return maiuscula
}

// inserirEtapaComID62 é inserirEtapaDeLigasServico com o ID explícito da
// regressão: o helper existente gera o ID no banco e não aceita escolhê-lo.
func inserirEtapaComID62(t *testing.T, pool *pgxpool.Pool, f fixtureDeEtapaDeLigas) string {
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
INSERT INTO league_stages (id, category_id, league_name, title, starts_at, location,
                          availability_deadline_at, publication_forecast_at,
                          status, revision, published_at, cancelled_at)
VALUES ($1::uuid, $2, 'Liga Gaúcha 2026', $3, $4, $5, $6, $7, $8, $9, $10, $11)
RETURNING id::text`,
		idEtapa62Canonico, f.Categoria, f.Titulo, f.Inicio, f.Local,
		f.PrazoDisponibilidade, f.PrevisaoPublicacao,
		f.Estado, f.Revisao, publicado, cancelado).Scan(&id)
	if err != nil {
		t.Fatalf("inserir a etapa da regressão 6.2 com ID explícito: %v", err)
	}
	if id != idEtapa62Canonico {
		t.Fatalf("a etapa gravou id::text = %q, quer o canônico %q", id, idEtapa62Canonico)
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

// exigirAvisoEEntregaCanonicos62 confere o contrato do achado 1 para um
// evento: aviso e entrega com a chave canônica, resource_id canônico,
// league_stage_id canônico e nenhum resíduo em maiúsculas; e a coerência
// exata que a revalidação do push exige (mesma chave no aviso e na entrega,
// resource_id igual ao league_stage_id::text da entrega vinculada).
func exigirAvisoEEntregaCanonicos62(
	t *testing.T, contexto string, pool *pgxpool.Pool,
	destinatarioID, inscricaoID, tipo, etapaID, chave string, revisaoInscricao int,
) {
	t.Helper()

	exigirAvisoLiga41(t, contexto, pool, destinatarioID, tipo, chave, etapaID, "fem_base")
	exigirEntregaPorChave41(t, contexto, pool, inscricaoID, chave)

	chaveMaiuscula := strings.Replace(chave, etapaID, strings.ToUpper(etapaID), 1)
	var restosAviso, restosEntrega int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*) FROM notifications
WHERE recipient_user_id = $1::uuid
  AND (source_event_key = $2 OR resource_id = $3)`,
		destinatarioID, chaveMaiuscula, strings.ToUpper(etapaID)).Scan(&restosAviso); err != nil {
		t.Fatalf("%s: contar os avisos com resíduo maiúsculo: %v", contexto, err)
	}
	if restosAviso != 0 {
		t.Errorf("%s: %d aviso(s) com a chave ou o resource_id em maiúsculas, quer 0", contexto, restosAviso)
	}
	if err := pool.QueryRow(t.Context(), `
SELECT count(*) FROM push_deliveries
WHERE subscription_id = $1::uuid AND source_event_key = $2`,
		inscricaoID, chaveMaiuscula).Scan(&restosEntrega); err != nil {
		t.Fatalf("%s: contar as entregas com resíduo maiúsculo: %v", contexto, err)
	}
	if restosEntrega != 0 {
		t.Errorf("%s: %d entrega(s) com a chave em maiúsculas, quer 0", contexto, restosEntrega)
	}

	// A forma exata da revalidação do push na fila (servico.go da fila):
	// a entrega vinculada ao aviso tem a mesma chave nos dois lados e o
	// resource_id do aviso é o league_stage_id::text canônico da entrega.
	var coerentes int
	if err := pool.QueryRow(t.Context(), `
SELECT count(*)
FROM push_deliveries d
JOIN notifications n ON n.id = d.notification_id
WHERE d.subscription_id = $1::uuid
  AND d.source_event_key = $2
  AND n.type = $3
  AND n.source_event_key = d.source_event_key
  AND n.resource_id = d.league_stage_id::text
  AND d.league_stage_id::text = $4`, inscricaoID, chave, tipo, etapaID).Scan(&coerentes); err != nil {
		t.Fatalf("%s: conferir a coerência aviso/entrega: %v", contexto, err)
	}
	if coerentes != 1 {
		t.Errorf("%s: pares aviso/entrega coerentes com a revalidação do push = %d, quer 1 (chave e resource_id canônicos nos dois lados)", contexto, coerentes)
	}

	exigirOrigemLiga41(t, contexto, pool, etapaID, inscricaoID, chave, revisaoInscricao)
}

// TestServicoRevisao62PublicarComUUIDMaiusculo chama Publicar com o ID da
// etapa em maiúsculas e exige o aviso callup_published e a entrega com o
// UUID canônico e a chave coerente com a revalidação do push.
func TestServicoRevisao62PublicarComUUIDMaiusculo(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	ctx := t.Context()

	adminID, versaoAdmin := a.criarConta(t, "revisao62.publicar.admin@siena.invalid", "admin", "active")
	etapaID := inserirEtapaComID62(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa da Publicação Maiúscula",
		Inicio:               agora.Add(48 * time.Hour),
		PrazoDisponibilidade: agora.Add(-2 * time.Hour),
		PrevisaoPublicacao:   agora.Add(-time.Hour),
		Estado:               "closed_waiting_list",
		Revisao:              2,
		Vagas:                vagasCompletasConvocacao31(2, 1, 1, 1, 1, 1),
	})
	atletaID, versaoAtleta := a.criarAtletaAvisos41(t, "revisao62.publicar.atleta@siena.invalid",
		"Convocada Maiuscula", "fem_base", "active", true, false)
	subID, revSub, _ := criarInscricaoAvisos41(t, a.pool, atletaID)
	inserirDisponibilidadeConvocacao31(t, a, etapaID, atletaID, true)

	lista, err := a.servico.Publicar(ctx, adminID, versaoAdmin, idEtapa62Maiuscula(t), ligas.PedidoDePublicacao{
		Revisao:    2,
		Convocados: []ligas.Selecionado{{AtletaID: atletaID, Grupo: "setter"}},
	})
	if err != nil {
		t.Fatalf("publicar com o ID da etapa em maiúsculas: %v", err)
	}
	if lista.Etapa.ID != etapaID {
		t.Errorf("publicar/UUID maiúsculo: ID da etapa no DTO = %q, quer o canônico %q", lista.Etapa.ID, etapaID)
	}
	if lista.Etapa.Estado != "published" {
		t.Errorf("publicar/UUID maiúsculo: estado = %q, quer published", lista.Etapa.Estado)
	}

	chave := "callup_published:" + etapaID
	exigirAvisoEEntregaCanonicos62(t, "publicar/UUID maiúsculo", a.pool,
		atletaID, subID, "callup_published", etapaID, chave, revSub)
	destino41(t, a.pool, atletaID, versaoAtleta, "callup_published", etapaID)
}

// TestServicoRevisao62EditarComUUIDMaiusculo chama Editar com mudança de
// logística e o ID em maiúsculas: o DTO devolvido e o evento
// league_stage_updated (chave com a revisão resultante) têm de usar o UUID
// canônico no aviso, na entrega e nos vínculos com a revalidação do push.
func TestServicoRevisao62EditarComUUIDMaiusculo(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	ctx := t.Context()

	adminID, versaoAdmin := a.criarConta(t, "revisao62.editar.admin@siena.invalid", "admin", "active")
	etapaID := inserirEtapaComID62(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa da Edição Maiúscula",
		Inicio:               agora.Add(7 * 24 * time.Hour),
		PrazoDisponibilidade: agora.Add(3 * 24 * time.Hour),
		PrevisaoPublicacao:   agora.Add(5 * 24 * time.Hour),
		Estado:               "open_availability",
		Revisao:              1,
	})
	atletaID, _ := a.criarAtletaAvisos41(t, "revisao62.editar.atleta@siena.invalid",
		"Atleta da Edicao Maiuscula", "fem_base", "active", true, false)
	subID, revSub, _ := criarInscricaoAvisos41(t, a.pool, atletaID)

	atual, err := a.servico.DetalheDoAdmin(ctx, adminID, versaoAdmin, etapaID)
	if err != nil {
		t.Fatalf("ler a etapa da edição maiúscula: %v", err)
	}
	escrita := escritaDeEtapaAvisos41(atual, atual.Revisao)
	escrita.Local = "Ginásio Maiúsculo Novo"

	editada, err := a.servico.Editar(ctx, adminID, versaoAdmin, idEtapa62Maiuscula(t), escrita)
	if err != nil {
		t.Fatalf("editar a logística com o ID em maiúsculas: %v", err)
	}
	if editada.ID != etapaID {
		t.Errorf("editar/UUID maiúsculo: ID da etapa no DTO = %q, quer o canônico %q", editada.ID, etapaID)
	}
	if editada.Revisao != atual.Revisao+1 || editada.Local != escrita.Local {
		t.Errorf("editar/UUID maiúsculo: DTO = %+v, quer revisão %d no novo local", editada, atual.Revisao+1)
	}

	chave := fmt.Sprintf("league_stage_updated:%s:%d", etapaID, atual.Revisao+1)
	exigirAvisoEEntregaCanonicos62(t, "editar/UUID maiúsculo", a.pool,
		atletaID, subID, "league_stage_updated", etapaID, chave, revSub)
	exigirEstadoDeLigas(t, a.pool, etapaID, "open_availability")
}

// TestServicoRevisao62CancelarComUUIDMaiusculo chama Cancelar com o ID em
// maiúsculas e exige o evento league_stage_cancelled canônico no aviso, na
// entrega e na coerência com a revalidação do push.
func TestServicoRevisao62CancelarComUUIDMaiusculo(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)
	ctx := t.Context()

	adminID, versaoAdmin := a.criarConta(t, "revisao62.cancelar.admin@siena.invalid", "admin", "active")
	etapaID := inserirEtapaComID62(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa do Cancelamento Maiúsculo",
		Inicio:               agora.Add(7 * 24 * time.Hour),
		PrazoDisponibilidade: agora.Add(3 * 24 * time.Hour),
		PrevisaoPublicacao:   agora.Add(5 * 24 * time.Hour),
		Estado:               "open_availability",
		Revisao:              1,
	})
	atletaID, versaoAtleta := a.criarAtletaAvisos41(t, "revisao62.cancelar.atleta@siena.invalid",
		"Atleta do Cancelamento Maiusculo", "fem_base", "active", true, false)
	subID, revSub, _ := criarInscricaoAvisos41(t, a.pool, atletaID)

	cancelada, err := a.servico.Cancelar(ctx, adminID, versaoAdmin, idEtapa62Maiuscula(t), 1)
	if err != nil {
		t.Fatalf("cancelar com o ID em maiúsculas: %v", err)
	}
	if cancelada.ID != etapaID {
		t.Errorf("cancelar/UUID maiúsculo: ID da etapa no DTO = %q, quer o canônico %q", cancelada.ID, etapaID)
	}
	if cancelada.Estado != "cancelled" || cancelada.Revisao != 2 {
		t.Errorf("cancelar/UUID maiúsculo: DTO = %+v, quer cancelled com revisão 2", cancelada)
	}

	chave := "league_stage_cancelled:" + etapaID
	exigirAvisoEEntregaCanonicos62(t, "cancelar/UUID maiúsculo", a.pool,
		atletaID, subID, "league_stage_cancelled", etapaID, chave, revSub)
	destino41(t, a.pool, atletaID, versaoAtleta, "league_stage_cancelled", etapaID)
	exigirEstadoDeLigas(t, a.pool, etapaID, "cancelled")
}

// relogioBloqueante62 é o relógio que para a escrita dentro da transação:
// a primeira leitura sinaliza entrou62 e todas esperam liberar62 fechar.
// Nas três escritas o relógio é lido depois da revalidação do admin (e,
// em Editar, depois do lock da etapa e das vagas), então o instante da
// parada é exatamente a janela entre revalidar e confirmar.
type relogioBloqueante62 struct {
	instante time.Time
	entrou   chan struct{}
	liberar  chan struct{}

	entrouUmaVez  sync.Once
	liberarUmaVez sync.Once
}

func novoRelogioBloqueante62(instante time.Time) *relogioBloqueante62 {
	return &relogioBloqueante62{
		instante: instante,
		entrou:   make(chan struct{}),
		liberar:  make(chan struct{}),
	}
}

func (r *relogioBloqueante62) agora62() time.Time {
	r.entrouUmaVez.Do(func() { close(r.entrou) })
	<-r.liberar
	return r.instante
}

func (r *relogioBloqueante62) liberar62() {
	r.liberarUmaVez.Do(func() { close(r.liberar) })
}

type resultadoMutacao62 struct {
	etapa ligas.Etapa
	erro  error
}

// executarEscritaComRevogacaoConcorrente62 roda a mutação em uma goroutine
// com o relógio bloqueante, espera o sinal de que ela está parada dentro da
// transação (depois da revalidação do admin), dispara a revogação da sessão
// do admin em outra goroutine com um marcador no SQL e observa o banco:
// a revogação só pode confirmar depois que a escrita liberar o relógio e
// confirmar. Ao final, a versão da sessão avançou exatamente uma vez — a
// revogação foi adiada pelo lock, não perdida. O chamador confere o efeito
// da mutação já confirmada no banco.
func executarEscritaComRevogacaoConcorrente62(
	t *testing.T, contexto string, a *ambienteDeLigasServico,
	adminID string, versaoAdmin int,
	mutacao func(ctx context.Context, servico *ligas.Servico) (ligas.Etapa, error),
) ligas.Etapa {
	t.Helper()

	relogio := novoRelogioBloqueante62(a.agora)
	// Rede de segurança: se um caminho Fatal sair daqui com a escrita
	// parada, o relógio abre antes de o pool fechar (cleanup é LIFO).
	t.Cleanup(relogio.liberar62)
	servico := ligas.NovoServicoComRelogio(a.pool, relogio.agora62)

	ctxMutacao, cancelarMutacao := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancelarMutacao()
	resultados := make(chan resultadoMutacao62, 1)
	go func() {
		etapa, erro := mutacao(ctxMutacao, servico)
		resultados <- resultadoMutacao62{etapa: etapa, erro: erro}
	}()

	select {
	case <-relogio.entrou:
	case <-time.After(10 * time.Second):
		t.Fatalf("%s: a escrita não chegou ao relógio dentro da transação", contexto)
	}

	ctxRevogacao, cancelarRevogacao := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancelarRevogacao()
	revogacoes := make(chan error, 1)
	go func() {
		_, erro := a.pool.Exec(ctxRevogacao, `
/* regressao62-revogacao */
UPDATE users
SET session_version = session_version + 1, updated_at = now()
WHERE id = $1::uuid`, adminID)
		revogacoes <- erro
	}()

	// Observação no banco, sem depender de duração: ou a revogação volta
	// com a escrita ainda parada no relógio (confirmou na janela entre a
	// revalidação e o commit), ou a sessão dela aparece em pg_stat_activity
	// esperando lock — a única espera de lock possível neste banco
	// descartável é a linha da conta do admin, travada pela escrita.
	confirmouAntes := false
	bloqueada := false
	var erroRevogacao error
	prazo := time.Now().Add(10 * time.Second)
	for !confirmouAntes && !bloqueada && time.Now().Before(prazo) {
		select {
		case erroRevogacao = <-revogacoes:
			confirmouAntes = true
		default:
		}
		if confirmouAntes {
			break
		}
		var esperando int
		err := a.pool.QueryRow(t.Context(), `
SELECT count(*)
FROM pg_stat_activity
WHERE datname = current_database()
  AND pid <> pg_backend_pid()
  AND wait_event_type = 'Lock'
  AND query ILIKE '%regressao62-revogacao%'`).Scan(&esperando)
		if err != nil {
			t.Fatalf("%s: observar a revogação esperando o lock: %v", contexto, err)
		}
		if esperando > 0 {
			bloqueada = true
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if confirmouAntes {
		t.Errorf("%s: a revogação confirmou enquanto a escrita estava parada depois da revalidação e antes do commit (erro=%v); a conta do admin tem de ficar sob lock compartilhado até o commit, como em Publicar", contexto, erroRevogacao)
	} else if !bloqueada {
		t.Errorf("%s: não foi possível observar a revogação esperando o lock da conta do admin em 10s", contexto)
	}

	relogio.liberar62()

	var resultado resultadoMutacao62
	select {
	case resultado = <-resultados:
	case <-time.After(10 * time.Second):
		t.Fatalf("%s: a escrita não terminou depois da liberação do relógio", contexto)
	}
	if resultado.erro != nil {
		t.Errorf("%s: a escrita falhou: %v", contexto, resultado.erro)
	}

	if !confirmouAntes {
		select {
		case erroRevogacao = <-revogacoes:
		case <-time.After(10 * time.Second):
			t.Errorf("%s: a revogação não concluiu depois do commit da escrita", contexto)
		}
	}
	if erroRevogacao != nil {
		t.Errorf("%s: a revogação falhou depois do commit: %v", contexto, erroRevogacao)
	}
	if versao := versaoDaContaDeLigas(t, a, adminID); versao != versaoAdmin+1 {
		t.Errorf("%s: session_version depois da revogação adiada = %d, quer %d (uma única revogação, aplicada após o commit)", contexto, versao, versaoAdmin+1)
	}
	return resultado.etapa
}

// TestServicoRevisao62CriarMantemLockDaContaAteCommit: a criação não pode
// deixar a revogação do admin confirmar entre a revalidação e o commit.
func TestServicoRevisao62CriarMantemLockDaContaAteCommit(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)

	adminID, versaoAdmin := a.criarConta(t, "revisao62.criar.lock.admin@siena.invalid", "admin", "active")

	criada := executarEscritaComRevogacaoConcorrente62(t, "criar/lock da conta", a,
		adminID, versaoAdmin,
		func(ctx context.Context, servico *ligas.Servico) (ligas.Etapa, error) {
			return servico.Criar(ctx, adminID, versaoAdmin, escritaAvisos41(agora, nil))
		})
	if criada.ID == "" {
		t.Fatalf("criar/lock da conta: a criação não devolveu a etapa")
	}
	linha := exigirEstadoDeLigas(t, a.pool, criada.ID, "open_availability")
	if linha.Revisao != 1 {
		t.Errorf("criar/lock da conta: revisão no banco = %d, quer 1", linha.Revisao)
	}
	if total := contarEtapasDeLigasServico(t, a.pool); total != 1 {
		t.Errorf("criar/lock da conta: etapas no banco = %d, quer 1 confirmada antes da revogação", total)
	}
}

// TestServicoRevisao62EditarMantemLockDaContaAteCommit: a edição trava a
// etapa em FOR UPDATE e depois a conta em FOR SHARE (a ordem de Publicar);
// a revogação concorrente só confirma depois do commit da edição.
func TestServicoRevisao62EditarMantemLockDaContaAteCommit(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)

	adminID, versaoAdmin := a.criarConta(t, "revisao62.editar.lock.admin@siena.invalid", "admin", "active")
	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa da Edição Travada",
		Inicio:               agora.Add(7 * 24 * time.Hour),
		PrazoDisponibilidade: agora.Add(3 * 24 * time.Hour),
		PrevisaoPublicacao:   agora.Add(5 * 24 * time.Hour),
		Estado:               "open_availability",
		Revisao:              1,
	})
	escrita := ligas.Escrita{
		Categoria:            "fem_base",
		Liga:                 "Liga Gaúcha 2026",
		Titulo:               "Etapa da Edição Travada",
		Inicio:               agora.Add(7 * 24 * time.Hour),
		Local:                "Ginásio da Edição Travada",
		PrazoDisponibilidade: agora.Add(3 * 24 * time.Hour),
		PrevisaoPublicacao:   agora.Add(5 * 24 * time.Hour),
		Vagas:                vagasCompletasDeLigas(),
		Revisao:              revisaoPtrDeLigas(1),
	}

	editada := executarEscritaComRevogacaoConcorrente62(t, "editar/lock da conta", a,
		adminID, versaoAdmin,
		func(ctx context.Context, servico *ligas.Servico) (ligas.Etapa, error) {
			return servico.Editar(ctx, adminID, versaoAdmin, etapaID, escrita)
		})
	if editada.ID != etapaID || editada.Revisao != 2 {
		t.Errorf("editar/lock da conta: DTO = %+v, quer a etapa com revisão 2", editada)
	}
	linha := exigirEstadoDeLigas(t, a.pool, etapaID, "open_availability")
	if linha.Revisao != 2 {
		t.Errorf("editar/lock da conta: revisão no banco = %d, quer 2", linha.Revisao)
	}
	var local string
	if err := a.pool.QueryRow(t.Context(), `
SELECT location FROM league_stages WHERE id = $1::uuid`, etapaID).Scan(&local); err != nil {
		t.Fatalf("editar/lock da conta: ler o local gravado: %v", err)
	}
	if local != "Ginásio da Edição Travada" {
		t.Errorf("editar/lock da conta: local no banco = %q, quer o da edição confirmada", local)
	}
}

// TestServicoRevisao62CancelarMantemLockDaContaAteCommit: o cancelamento
// trava a etapa em FOR UPDATE e depois a conta em FOR SHARE (a ordem de
// Publicar); a revogação concorrente só confirma depois do commit.
func TestServicoRevisao62CancelarMantemLockDaContaAteCommit(t *testing.T) {
	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	a := novoAmbienteDeLigasServico(t, agora)

	adminID, versaoAdmin := a.criarConta(t, "revisao62.cancelar.lock.admin@siena.invalid", "admin", "active")
	etapaID := inserirEtapaDeLigasServico(t, a.pool, fixtureDeEtapaDeLigas{
		Titulo:               "Etapa do Cancelamento Travado",
		Inicio:               agora.Add(7 * 24 * time.Hour),
		PrazoDisponibilidade: agora.Add(3 * 24 * time.Hour),
		PrevisaoPublicacao:   agora.Add(5 * 24 * time.Hour),
		Estado:               "open_availability",
		Revisao:              2,
	})

	cancelada := executarEscritaComRevogacaoConcorrente62(t, "cancelar/lock da conta", a,
		adminID, versaoAdmin,
		func(ctx context.Context, servico *ligas.Servico) (ligas.Etapa, error) {
			return servico.Cancelar(ctx, adminID, versaoAdmin, etapaID, 2)
		})
	if cancelada.ID != etapaID || cancelada.Estado != "cancelled" || cancelada.Revisao != 3 {
		t.Errorf("cancelar/lock da conta: DTO = %+v, quer cancelled com revisão 3", cancelada)
	}
	linha := exigirEstadoDeLigas(t, a.pool, etapaID, "cancelled")
	if linha.Revisao != 3 {
		t.Errorf("cancelar/lock da conta: revisão no banco = %d, quer 3", linha.Revisao)
	}
}

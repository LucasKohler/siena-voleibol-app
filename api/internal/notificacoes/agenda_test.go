package notificacoes_test

// Testes dos avisos de Agenda na Central (change agenda, tarefa 2.1;
// Requirement "Avisos de edição e cancelamento de eventos do clube" da spec
// central-notificacoes e cenário "Alteração de evento de categoria",
// "Cancelamento de evento geral", "Publicação inicial e gravação sem
// mudança" e "Falha ao registrar o aviso").
//
// Contrato congelado para a tarefa 2.2, exercitado só pelas portas já
// existentes Publicar e Consulta (nenhum símbolo novo do pacote agenda é
// referenciado aqui — compilação preservada antes da implementação):
//
//   - O produtor de Agenda publica tipo "agenda_event" via
//     notificacoes.Publicar, na mesma transação da mutação da ocorrência,
//     com a chave estável montada de ID da ocorrência, revisão resultante e
//     ação (edição ou cancelamento). Categoria gravada no aviso é a
//     categoria vigente de cada destinatário (para audiência geral, um aviso
//     por atleta ativo com a sua própria categoria), porque a leitura da
//     caixa aplica o recorte da ficha atual.
//   - destinoDoAviso resolve "agenda_event" para "/agenda" sempre — com
//     recurso (o UUID da ocorrência), sem recurso ou com recurso inválido, e
//     inclusive depois do cancelamento, quando a ocorrência não está mais
//     disponível. É o destino incondicional, como registration_approved.
//   - Publicação inicial e gravação sem mudança não chamam Publicar; a
//     repetição da mesma alteração (mesmo destinatário, tipo e chave)
//     dedupa sem sobrescrever conteúdo nem read_at, mesmo depois que o
//     atleta leu o aviso original, e publicações concorrentes da mesma
//     chave gravam uma linha só.
//   - Se o registro do aviso falha dentro da transação da ocorrência, a
//     alteração inteira volta (título/revisão preservados, nenhum aviso).
//   - Os avisos vivem só em A21: Publicar não cria entrega Web Push, e a
//     caixa aparece para quem desligou as preferências e para quem tem
//     inscrição ativa, sem nenhuma linha em push_deliveries.
//
// Sem SIENA_TEST_DATABASE_URL os testes pulam antes de tocar o banco ou a
// caixa. Com o banco, o vermelho esperado hoje é o destino: agenda_event
// ainda resolve para destination null em caixa.go; dedupe, recorte, leitura
// e rollback já passam pelas portas existentes e ficam fixados aqui.

import (
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
)

// eventoIDAgenda21 é a ocorrência sintética dos avisos. No fluxo real é o
// UUID gerado em club_events; aqui só precisa ser estável entre publicação,
// repetição e leitura.
const eventoIDAgenda21 = "a21e0001-0001-4000-8000-000000000021"

// tipoAgenda21 é o tipo dos avisos de edição/cancelamento de evento do clube.
const tipoAgenda21 = "agenda_event"

// exigirBancoAgenda21 pula o teste sem o PostgreSQL de teste configurado,
// antes de qualquer acesso ao banco, como pede o gate de compilação da 2.1.
func exigirBancoAgenda21(t *testing.T) {
	t.Helper()
	if os.Getenv("SIENA_TEST_DATABASE_URL") == "" {
		t.Skip("SIENA_TEST_DATABASE_URL não definida; pulando teste de integração dos avisos de Agenda")
	}
}

// atletaAgenda21 é a conta com a versão de sessão que a Consulta revalida.
type atletaAgenda21 struct {
	ID     string
	Versao int
}

// criarAtletaAgenda21 grava conta e ficha na categoria e no status pedidos.
// pushLiga semeia a preferência push_league_and_billing da ficha.
func criarAtletaAgenda21(t *testing.T, pool *pgxpool.Pool, email, nome, categoria, status string, pushLiga bool) atletaAgenda21 {
	t.Helper()

	var atleta atletaAgenda21
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', 'athlete', $2)
RETURNING id::text, session_version`, email, status).Scan(&atleta.ID, &atleta.Versao)
	if err != nil {
		t.Fatalf("criar a conta de atleta de Agenda %q: %v", email, err)
	}
	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, category_id,
  push_training_reminders, push_league_and_billing
)
VALUES ($1::uuid, $2, '1998-03-14'::date, 'Levantadora', $3, false, $4)`,
		atleta.ID, nome, categoria, pushLiga); err != nil {
		t.Fatalf("criar a ficha de atleta de Agenda %q: %v", email, err)
	}
	return atleta
}

// inserirInscricaoPushAgenda21 grava uma inscrição Web Push ativa sintética
// para provar que o aviso de Agenda não gera entrega mesmo inscrito.
func inserirInscricaoPushAgenda21(t *testing.T, pool *pgxpool.Pool, usuarioID string) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth)
VALUES ($1::uuid, gen_random_uuid(), $2, 'p256dh-sintetico', 'auth-sintetico')`,
		usuarioID, "https://push.exemplo.invalid/agenda21/"+usuarioID); err != nil {
		t.Fatalf("criar a inscrição push sintética: %v", err)
	}
}

// contarEntregasPushAgenda21 conta as entregas Web Push enfileiradas.
func contarEntregasPushAgenda21(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()

	var total int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM push_deliveries`).Scan(&total); err != nil {
		t.Fatalf("contar as entregas push: %v", err)
	}
	return total
}

// chaveAgenda21 monta a chave estável do contrato: tipo, ocorrência, revisão
// resultante e ação. O teste só confere que ela carrega esses componentes e
// que revisões/ações distintas geram eventos distintos.
func chaveAgenda21(eventoID string, revisao int, acao string) string {
	return fmt.Sprintf("%s:%s:%d:%s", tipoAgenda21, eventoID, revisao, acao)
}

// novoAvisoAgenda21 monta o aviso que o domínio da Agenda publicaria para um
// destinatário já resolvido na categoria vigente dele.
func novoAvisoAgenda21(destinatario, categoria, eventoID string, revisao int, acao, titulo, corpo string, criadoEm time.Time) notificacoes.NovoAviso {
	aviso := notificacoes.NovoAviso{
		DestinatarioID: destinatario,
		Tipo:           tipoAgenda21,
		ChaveEvento:    chaveAgenda21(eventoID, revisao, acao),
		Titulo:         titulo,
		Corpo:          corpo,
		CriadoEm:       criadoEm,
	}
	if categoria != "" {
		aviso.CategoriaID = textoOpcional(categoria)
	}
	if eventoID != "" {
		aviso.RecursoID = textoOpcional(eventoID)
	}
	return aviso
}

// publicarAgenda21 publica exigindo sucesso, como o produtor faria na
// transação da ocorrência.
func publicarAgenda21(t *testing.T, pool *pgxpool.Pool, aviso notificacoes.NovoAviso) {
	t.Helper()

	if err := notificacoes.Publicar(t.Context(), pool, aviso); err != nil {
		t.Fatalf("publicar o aviso de Agenda %q: %v", aviso.ChaveEvento, err)
	}
}

// listarCaixaAgenda21 lê a caixa pela Consulta real no recorte da sessão.
func listarCaixaAgenda21(t *testing.T, pool *pgxpool.Pool, atleta atletaAgenda21) notificacoes.Caixa {
	t.Helper()

	caixa, err := notificacoes.NovaConsulta(pool).Listar(
		t.Context(), atleta.ID, atleta.Versao, notificacoes.LimiteMaximo, "")
	if err != nil {
		t.Fatalf("listar a caixa de Agenda: %v", err)
	}
	return caixa
}

// avisosAgenda21DoTipo filtra a caixa pelos avisos de Agenda, sem depender
// da ordem de entrega.
func avisosAgenda21DoTipo(caixa notificacoes.Caixa) []notificacoes.Aviso {
	avisos := make([]notificacoes.Aviso, 0, len(caixa.Avisos))
	for _, aviso := range caixa.Avisos {
		if aviso.Tipo == tipoAgenda21 {
			avisos = append(avisos, aviso)
		}
	}
	return avisos
}

// exigirDestinoAgenda21 confere o destino incondicional de A09: o aviso abre
// /agenda mesmo quando a ocorrência foi cancelada ou o recurso não veio.
func exigirDestinoAgenda21(t *testing.T, contexto string, aviso notificacoes.Aviso) {
	t.Helper()

	if aviso.Destino == nil || *aviso.Destino != "/agenda" {
		t.Errorf("%s: destino de %q = %v, quer %q", contexto, aviso.Tipo, aviso.Destino, "/agenda")
	}
	if strings.TrimSpace(aviso.Titulo) == "" || strings.TrimSpace(aviso.Corpo) == "" {
		t.Errorf("%s: aviso de Agenda sem título/corpo legível", contexto)
	}
}

// TestAgenda21DestinoAgendaParaEdicaoECancelamento cobre "O aviso SHALL
// abrir /agenda": edição e cancelamento chegam à caixa com destino /agenda
// com recurso válido, sem recurso e com recurso inválido. O vermelho de hoje
// é o mapa de destinos ainda não conhecer agenda_event.
func TestAgenda21DestinoAgendaParaEdicaoECancelamento(t *testing.T) {
	exigirBancoAgenda21(t)
	pool := bancoDaPublicacao(t)
	atleta := criarAtletaAgenda21(t, pool, "agenda21.destino@siena.invalid", "Atleta do Destino", "fem_base", "active", false)

	base := time.Date(2026, time.December, 14, 15, 0, 0, 0, time.UTC)
	edicao := novoAvisoAgenda21(atleta.ID, "fem_base", eventoIDAgenda21, 2, "updated",
		"Evento alterado", "O amistoso mudou para o Ginásio Novo.", base)
	cancelamento := novoAvisoAgenda21(atleta.ID, "fem_base", eventoIDAgenda21, 3, "cancelled",
		"Evento cancelado", "O amistoso foi cancelado.", base.Add(time.Hour))
	// Cancelamento sem recurso na carga: o destino continua /agenda, porque
	// abre a Agenda e não o detalhe da ocorrência indisponível.
	cancelamento.RecursoID = nil
	edicaoSemRecurso := novoAvisoAgenda21(atleta.ID, "fem_base", eventoIDAgenda21, 4, "updated",
		"Evento alterado de novo", "O evento mudou de horário.", base.Add(2*time.Hour))
	edicaoSemRecurso.RecursoID = nil
	edicaoRecursoInvalido := novoAvisoAgenda21(atleta.ID, "fem_base", eventoIDAgenda21, 5, "updated",
		"Evento alterado outra vez", "O evento mudou de local.", base.Add(3*time.Hour))
	edicaoRecursoInvalido.RecursoID = textoOpcional("nao-e-uuid")

	for _, aviso := range []notificacoes.NovoAviso{edicao, cancelamento, edicaoSemRecurso, edicaoRecursoInvalido} {
		publicarAgenda21(t, pool, aviso)
	}
	if total := contarAvisosDaPublicacao(t, pool); total != 4 {
		t.Fatalf("avisos de Agenda gravados = %d, quer 4", total)
	}

	// A linha persistida carrega categoria e recurso como o produtor mandou.
	gravado := lerAvisoPublicado(t, pool, atleta.ID, tipoAgenda21, edicao.ChaveEvento)
	if !gravado.Categoria.Valid || gravado.Categoria.String != "fem_base" {
		t.Errorf("category_id gravado = %v, quer fem_base", gravado.Categoria)
	}
	if !gravado.Recurso.Valid || gravado.Recurso.String != eventoIDAgenda21 {
		t.Errorf("resource_id gravado = %v, quer a ocorrência %q", gravado.Recurso, eventoIDAgenda21)
	}
	if semRecurso := lerAvisoPublicado(t, pool, atleta.ID, tipoAgenda21, cancelamento.ChaveEvento); semRecurso.Recurso.Valid {
		t.Errorf("resource_id do cancelamento sem recurso = %q, quer nulo", semRecurso.Recurso.String)
	}

	caixa := listarCaixaAgenda21(t, pool, atleta)
	avisos := avisosAgenda21DoTipo(caixa)
	if len(avisos) != 4 {
		t.Fatalf("avisos de Agenda na caixa = %d, quer os 4 publicados", len(avisos))
	}
	if caixa.NaoLidas != 4 {
		t.Errorf("não lidas = %d, quer 4", caixa.NaoLidas)
	}
	for _, aviso := range avisos {
		exigirDestinoAgenda21(t, "destino/agenda_event", aviso)
	}
	// Os textos de edição e cancelamento são avisos distintos na caixa: os
	// quatro títulos publicados continuam identificáveis.
	transcritos := make(map[string]bool, len(avisos))
	for _, aviso := range avisos {
		transcritos[aviso.Titulo] = true
	}
	for _, titulo := range []string{"Evento alterado", "Evento cancelado", "Evento alterado de novo", "Evento alterado outra vez"} {
		if !transcritos[titulo] {
			t.Errorf("a caixa não trouxe o aviso %q", titulo)
		}
	}
}

// TestAgenda21DedupeLeituraPreservadaERecorte cobre os cenários "Alteração
// de evento de categoria" repetida depois da leitura e "Cancelamento de
// evento geral": um aviso por destinatário elegível, leitura preservada na
// repetição, revisões distintas como eventos distintos e leitura recortada
// pela categoria vigente da ficha.
func TestAgenda21DedupeLeituraPreservadaERecorte(t *testing.T) {
	exigirBancoAgenda21(t)
	pool := bancoDaPublicacao(t)

	atleta := criarAtletaAgenda21(t, pool, "agenda21.dedupe@siena.invalid", "Atleta da Agenda", "fem_base", "active", false)
	colega := criarAtletaAgenda21(t, pool, "agenda21.dedupe.colega@siena.invalid", "Colega da Agenda", "fem_base", "active", false)
	outraCategoria := criarAtletaAgenda21(t, pool, "agenda21.dedupe.outra@siena.invalid", "Atleta de Outra", "masc_comp", "active", false)
	pendente := criarAtletaAgenda21(t, pool, "agenda21.dedupe.pendente@siena.invalid", "Atleta Pendente", "fem_base", "pending_approval", false)

	base := time.Date(2026, time.December, 14, 16, 0, 0, 0, time.UTC)
	chaveRev2 := chaveAgenda21(eventoIDAgenda21, 2, "updated")

	publicarAgenda21(t, pool, novoAvisoAgenda21(atleta.ID, "fem_base", eventoIDAgenda21, 2, "updated",
		"Local alterado", "O evento mudou para o Ginásio Novo.", base))
	publicarAgenda21(t, pool, novoAvisoAgenda21(colega.ID, "fem_base", eventoIDAgenda21, 2, "updated",
		"Local alterado", "O evento mudou para o Ginásio Novo.", base))
	// O mesmo evento geral chega ao atleta de outra categoria gravado na
	// categoria vigente dele.
	publicarAgenda21(t, pool, novoAvisoAgenda21(outraCategoria.ID, "masc_comp", eventoIDAgenda21, 2, "updated",
		"Local alterado", "O evento mudou para o Ginásio Novo.", base))

	original := lerAvisoPublicado(t, pool, atleta.ID, tipoAgenda21, chaveRev2)
	consulta := notificacoes.NovaConsulta(pool)
	if naoLidas, err := consulta.MarcarLida(t.Context(), atleta.ID, atleta.Versao, original.ID); err != nil || naoLidas != 0 {
		t.Fatalf("marcar o aviso como lido = %d, %v; quer 0 leitura", naoLidas, err)
	}
	// A leitura real é a gravada por MarcarLida (now() do banco), relida
	// aqui para comparar a preservação sem depender do relógio do teste.
	lida := lerAvisoPublicado(t, pool, atleta.ID, tipoAgenda21, chaveRev2)
	if !lida.Leitura.Valid {
		t.Fatal("read_at continuou nulo depois de marcar o aviso como lido")
	}
	leitura := lida.Leitura.Time

	// A mesma operação reenviada depois da leitura, com outro texto, não
	// cria linha nova nem mexe no conteúdo nem no read_at originais.
	repetido := novoAvisoAgenda21(atleta.ID, "fem_comp", eventoIDAgenda21, 2, "updated",
		"Local alterado (repetido)", "Texto que não pode prevalecer.", base.Add(2*time.Hour))
	repetido.RecursoID = textoOpcional("7a1c9e2b-3d4f-4a5b-9c8d-1e2f3a4b5c6d")
	publicarAgenda21(t, pool, repetido)
	if total := contarAvisosDoEvento(t, pool, atleta.ID, tipoAgenda21, chaveRev2); total != 1 {
		t.Fatalf("avisos da revisão 2 depois da repetição = %d, quer 1", total)
	}
	depois := lerAvisoPublicado(t, pool, atleta.ID, tipoAgenda21, chaveRev2)
	if depois.ID != original.ID || depois.Titulo != "Local alterado" || depois.Corpo != "O evento mudou para o Ginásio Novo." {
		t.Errorf("a repetição sobrescreveu o aviso: antes %+v, depois %+v", original, depois)
	}
	if !depois.Categoria.Valid || depois.Categoria.String != "fem_base" {
		t.Errorf("category_id depois da repetição = %v, quer fem_base preservada", depois.Categoria)
	}
	if !depois.Recurso.Valid || depois.Recurso.String != eventoIDAgenda21 {
		t.Errorf("resource_id depois da repetição = %v, quer %q preservado", depois.Recurso, eventoIDAgenda21)
	}
	if !depois.Leitura.Valid || !depois.Leitura.Time.Equal(leitura) {
		t.Errorf("read_at depois da repetição = %v, quer %v preservado", depois.Leitura, leitura)
	}

	// A revisão seguinte é outra alteração: novo aviso não lido. A mesma
	// chave em outro tipo também é outro evento e não colide com o aviso.
	publicarAgenda21(t, pool, novoAvisoAgenda21(atleta.ID, "fem_base", eventoIDAgenda21, 3, "updated",
		"Horário alterado", "O evento mudou para as 20h.", base.Add(3*time.Hour)))
	publicarAgenda21(t, pool, notificacoes.NovoAviso{
		DestinatarioID: atleta.ID,
		CategoriaID:    textoOpcional("fem_base"),
		Tipo:           "training_reminder_24h",
		ChaveEvento:    chaveRev2,
		RecursoID:      textoOpcional(eventoIDAgenda21),
		Titulo:         "Treino", Corpo: "Mesma chave sintética, outro tipo.",
		CriadoEm: base,
	})

	caixa := listarCaixaAgenda21(t, pool, atleta)
	avisos := avisosAgenda21DoTipo(caixa)
	if len(avisos) != 2 {
		t.Fatalf("avisos de Agenda visíveis = %d, quer revisão 2 lida e revisão 3 não lida", len(avisos))
	}
	if caixa.NaoLidas != 2 {
		// Revisão 3 de Agenda + o aviso de treino de outro tipo; a revisão
		// 2 repetida continua lida e não volta à contagem.
		t.Errorf("não lidas = %d, quer 2 (revisão 3 e o aviso de outro tipo)", caixa.NaoLidas)
	}
	for _, aviso := range avisos {
		exigirDestinoAgenda21(t, "dedupe/destino preservado", aviso)
	}
	for _, aviso := range avisos {
		if aviso.Titulo == "Local alterado" && (aviso.LidoEm == nil || !aviso.LidoEm.Equal(leitura)) {
			t.Errorf("aviso repetido perdeu a leitura: %v, quer %v", aviso.LidoEm, leitura)
		}
	}

	// O aviso gravado na categoria anterior sai do recorte: continua no
	// banco, some da caixa e da contagem da categoria vigente.
	publicarAgenda21(t, pool, novoAvisoAgenda21(atleta.ID, "masc_comp", eventoIDAgenda21, 2, "cancelled",
		"Cancelamento antigo", "Aviso de outra categoria.", base.Add(4*time.Hour)))
	if total := contarAvisosDoEvento(t, pool, atleta.ID, tipoAgenda21, chaveAgenda21(eventoIDAgenda21, 2, "cancelled")); total != 1 {
		t.Fatalf("aviso de outra categoria gravado = %d, quer 1 (filtro é de leitura)", total)
	}
	caixa = listarCaixaAgenda21(t, pool, atleta)
	if visiveis := avisosAgenda21DoTipo(caixa); len(visiveis) != 2 {
		t.Errorf("avisos visíveis depois do aviso alheio = %d, quer 2", len(visiveis))
	}

	// Cada destinatário elegível tem o seu aviso; a pendente não lê a caixa.
	caixaColega := listarCaixaAgenda21(t, pool, colega)
	if visiveis := avisosAgenda21DoTipo(caixaColega); len(visiveis) != 1 {
		t.Errorf("avisos da colega = %d, quer 1", len(visiveis))
	}
	caixaOutra := listarCaixaAgenda21(t, pool, outraCategoria)
	avisosOutra := avisosAgenda21DoTipo(caixaOutra)
	if len(avisosOutra) != 1 {
		t.Fatalf("avisos da outra categoria = %d, quer 1", len(avisosOutra))
	}
	exigirDestinoAgenda21(t, "dedupe/destino da outra categoria", avisosOutra[0])

	if _, err := consulta.Listar(t.Context(), pendente.ID, pendente.Versao, notificacoes.LimitePadrao, ""); !errors.Is(err, notificacoes.ErrPapelNaoAutorizado) {
		t.Errorf("caixa da atleta pendente = %v, quer ErrPapelNaoAutorizado", err)
	}
}

// TestAgenda21PublicacaoConcorrenteDedupe prova que republicar a mesma
// alteração de goroutines simultâneas grava um aviso só por destinatário: a
// chave estável e a restrição única absorvem a corrida sem erro ao produtor.
func TestAgenda21PublicacaoConcorrenteDedupe(t *testing.T) {
	exigirBancoAgenda21(t)
	pool := bancoDaPublicacao(t)
	atleta := criarAtletaAgenda21(t, pool, "agenda21.concorrente@siena.invalid", "Atleta Concorrente", "fem_base", "active", false)

	aviso := novoAvisoAgenda21(atleta.ID, "fem_base", eventoIDAgenda21, 2, "updated",
		"Local alterado", "O evento mudou de local.", time.Date(2026, time.December, 14, 17, 0, 0, 0, time.UTC))

	const tentativas = 8
	erros := make(chan error, tentativas)
	var grupo sync.WaitGroup
	for i := 0; i < tentativas; i++ {
		grupo.Add(1)
		go func() {
			defer grupo.Done()
			erros <- notificacoes.Publicar(t.Context(), pool, aviso)
		}()
	}
	grupo.Wait()
	close(erros)
	for err := range erros {
		if err != nil {
			t.Fatalf("publicação concorrente da mesma alteração: %v", err)
		}
	}

	if total := contarAvisosDaPublicacao(t, pool); total != 1 {
		t.Fatalf("avisos depois das %d publicações concorrentes = %d, quer 1 dedupado", tentativas, total)
	}
	caixa := listarCaixaAgenda21(t, pool, atleta)
	avisos := avisosAgenda21DoTipo(caixa)
	if len(avisos) != 1 {
		t.Fatalf("avisos visíveis = %d, quer 1", len(avisos))
	}
	exigirDestinoAgenda21(t, "concorrência/destino", avisos[0])
}

// criarEventoAgenda21Fixture grava pedido e ocorrência sintéticos e devolve
// o UUID da ocorrência, para exercitar a atomicidade alteração+aviso sobre a
// tabela real de club_events.
func criarEventoAgenda21Fixture(t *testing.T, pool *pgxpool.Pool, adminEmail string) string {
	t.Helper()

	var adminID string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', 'admin', 'active')
RETURNING id::text`, adminEmail).Scan(&adminID); err != nil {
		t.Fatalf("criar o admin da fixture de Agenda: %v", err)
	}
	var pedidoID string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO club_event_creation_requests (admin_user_id, idempotency_key, content_hash)
VALUES ($1::uuid, 'agenda21-fixture', $2)
RETURNING id::text`, adminID, strings.Repeat("a", 64)).Scan(&pedidoID); err != nil {
		t.Fatalf("criar o pedido da fixture de Agenda: %v", err)
	}
	var eventoID string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO club_events (creation_request_id, category_id, type, title, starts_at, location)
VALUES ($1::uuid, 'fem_base', 'friendly', 'Amistoso original', $2, 'Ginásio Original')
RETURNING id::text`, pedidoID, time.Date(2027, time.January, 15, 22, 30, 0, 0, time.UTC)).Scan(&eventoID); err != nil {
		t.Fatalf("criar o evento da fixture de Agenda: %v", err)
	}
	return eventoID
}

// lerEventoAgenda21Fixture relê título e revisão direto de club_events.
func lerEventoAgenda21Fixture(t *testing.T, pool *pgxpool.Pool, eventoID string) (titulo string, revisao int) {
	t.Helper()

	if err := pool.QueryRow(t.Context(), `
SELECT title, revision FROM club_events WHERE id = $1::uuid`, eventoID).Scan(&titulo, &revisao); err != nil {
		t.Fatalf("reler o evento da fixture: %v", err)
	}
	return titulo, revisao
}

// TestAgenda21RollbackQuandoOPublicarFalha cobre o cenário "Falha ao
// registrar o aviso": a alteração da ocorrência e os avisos vivem na mesma
// transação — publicação que falha ou transação desfeita preservam a versão
// anterior e não deixam aviso; o commit grava os dois juntos.
func TestAgenda21RollbackQuandoOPublicarFalha(t *testing.T) {
	exigirBancoAgenda21(t)
	pool := bancoDaPublicacao(t)
	atleta := criarAtletaAgenda21(t, pool, "agenda21.rollback@siena.invalid", "Atleta do Rollback", "fem_base", "active", false)
	eventoID := criarEventoAgenda21Fixture(t, pool, "agenda21.rollback.admin@siena.invalid")

	// Publicar um aviso inválido dentro da transação derruba a alteração:
	// o produtor recebe o erro e o rollback mantém título e revisão.
	transacao, err := pool.Begin(t.Context())
	if err != nil {
		t.Fatalf("abrir a transação da alteração: %v", err)
	}
	if _, err := transacao.Exec(t.Context(), `
UPDATE club_events SET title = 'Amistoso alterado', revision = 2 WHERE id = $1::uuid`, eventoID); err != nil {
		t.Fatalf("alterar a ocorrência na transação: %v", err)
	}
	invalido := novoAvisoAgenda21(atleta.ID, "fem_base", eventoID, 2, "updated",
		"Evento alterado", "", time.Now())
	if err := notificacoes.Publicar(t.Context(), transacao, invalido); err == nil {
		t.Fatal("Publicar aceitou aviso sem corpo dentro da transação")
	}
	if err := transacao.Rollback(t.Context()); err != nil {
		t.Fatalf("desfazer a transação da alteração: %v", err)
	}
	if titulo, revisao := lerEventoAgenda21Fixture(t, pool, eventoID); titulo != "Amistoso original" || revisao != 1 {
		t.Fatalf("depois da falha do aviso: título %q revisão %d, quer original/1", titulo, revisao)
	}
	if total := contarAvisosDaPublicacao(t, pool); total != 0 {
		t.Fatalf("avisos depois do rollback por falha = %d, quer 0", total)
	}

	// Publicação válida seguida de rollback desfaz os dois lados: nem a
	// alteração nem o aviso ficam disponíveis.
	transacao, err = pool.Begin(t.Context())
	if err != nil {
		t.Fatalf("abrir a segunda transação: %v", err)
	}
	if _, err := transacao.Exec(t.Context(), `
UPDATE club_events SET title = 'Amistoso desfeito', revision = 2 WHERE id = $1::uuid`, eventoID); err != nil {
		t.Fatalf("alterar a ocorrência na segunda transação: %v", err)
	}
	if err := notificacoes.Publicar(t.Context(), transacao, novoAvisoAgenda21(
		atleta.ID, "fem_base", eventoID, 2, "updated",
		"Evento alterado", "O amistoso mudou.", time.Now())); err != nil {
		t.Fatalf("publicar o aviso na segunda transação: %v", err)
	}
	if err := transacao.Rollback(t.Context()); err != nil {
		t.Fatalf("desfazer a segunda transação: %v", err)
	}
	if titulo, revisao := lerEventoAgenda21Fixture(t, pool, eventoID); titulo != "Amistoso original" || revisao != 1 {
		t.Fatalf("depois do rollback com aviso publicado: título %q revisão %d, quer original/1", titulo, revisao)
	}
	if total := contarAvisosDaPublicacao(t, pool); total != 0 {
		t.Fatalf("avisos depois do rollback = %d, quer 0", total)
	}

	// O commit grava alteração e aviso juntos, com destino /agenda.
	transacao, err = pool.Begin(t.Context())
	if err != nil {
		t.Fatalf("abrir a terceira transação: %v", err)
	}
	if _, err := transacao.Exec(t.Context(), `
UPDATE club_events SET title = 'Amistoso alterado', revision = 2 WHERE id = $1::uuid`, eventoID); err != nil {
		t.Fatalf("alterar a ocorrência na terceira transação: %v", err)
	}
	if err := notificacoes.Publicar(t.Context(), transacao, novoAvisoAgenda21(
		atleta.ID, "fem_base", eventoID, 2, "updated",
		"Evento alterado", "O amistoso mudou.", time.Now())); err != nil {
		t.Fatalf("publicar o aviso na terceira transação: %v", err)
	}
	if err := transacao.Commit(t.Context()); err != nil {
		t.Fatalf("confirmar a terceira transação: %v", err)
	}
	if titulo, revisao := lerEventoAgenda21Fixture(t, pool, eventoID); titulo != "Amistoso alterado" || revisao != 2 {
		t.Fatalf("depois do commit: título %q revisão %d, quer alterado/2", titulo, revisao)
	}
	if total := contarAvisosDoEvento(t, pool, atleta.ID, tipoAgenda21, chaveAgenda21(eventoID, 2, "updated")); total != 1 {
		t.Fatalf("avisos depois do commit = %d, quer 1", total)
	}
	caixa := listarCaixaAgenda21(t, pool, atleta)
	avisos := avisosAgenda21DoTipo(caixa)
	if len(avisos) != 1 {
		t.Fatalf("avisos visíveis depois do commit = %d, quer 1", len(avisos))
	}
	exigirDestinoAgenda21(t, "rollback/destino depois do commit", avisos[0])
}

// TestAgenda21SomenteCaixaSemWebPush cobre "Esses eventos SHALL ser
// comunicados apenas em A21": edição de evento geral avisa cada atleta ativo
// na categoria vigente dele, com ou sem preferência/inscrição push, e não
// enfileira nenhuma entrega Web Push.
func TestAgenda21SomenteCaixaSemWebPush(t *testing.T) {
	exigirBancoAgenda21(t)
	pool := bancoDaPublicacao(t)

	semPush := criarAtletaAgenda21(t, pool, "agenda21.push.sem@siena.invalid", "Atleta Sem Push", "fem_base", "active", false)
	comPush := criarAtletaAgenda21(t, pool, "agenda21.push.com@siena.invalid", "Atleta Com Push", "masc_comp", "active", true)
	inserirInscricaoPushAgenda21(t, pool, comPush.ID)

	base := time.Date(2026, time.December, 14, 18, 0, 0, 0, time.UTC)
	// Cancelamento de evento para todas as categorias: um aviso por atleta
	// ativo, cada um gravado na categoria vigente do destinatário.
	publicarAgenda21(t, pool, novoAvisoAgenda21(semPush.ID, "fem_base", eventoIDAgenda21, 2, "cancelled",
		"Evento cancelado", "A confraternização foi cancelada.", base))
	publicarAgenda21(t, pool, novoAvisoAgenda21(comPush.ID, "masc_comp", eventoIDAgenda21, 2, "cancelled",
		"Evento cancelado", "A confraternização foi cancelada.", base))

	for nome, atleta := range map[string]atletaAgenda21{"sem push": semPush, "com push inscrito": comPush} {
		caixa := listarCaixaAgenda21(t, pool, atleta)
		avisos := avisosAgenda21DoTipo(caixa)
		if len(avisos) != 1 {
			t.Fatalf("%s: avisos na caixa = %d, quer 1 (A21 independe do push)", nome, len(avisos))
		}
		exigirDestinoAgenda21(t, "sem-push/"+nome, avisos[0])
		if avisos[0].LidoEm != nil {
			t.Errorf("%s: aviso novo já lido", nome)
		}
	}

	if total := contarEntregasPushAgenda21(t, pool); total != 0 {
		t.Errorf("entregas Web Push enfileiradas = %d, quer 0 (agenda_event é só A21)", total)
	}
}

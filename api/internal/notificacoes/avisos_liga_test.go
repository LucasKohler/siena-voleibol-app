package notificacoes_test

// Testes da central de avisos de liga (Change 5, tarefa 4.1; spec
// central-notificacoes de ligas-e-convocacao e design, decisão 5): os
// quatro tipos de etapa chegam a A21 com destino interno para a etapa em
// Convocações, a leitura independe da preferência de push e da inscrição, e
// a repetição do mesmo evento (destinatário, tipo, chave — com a revisão nas
// atualizações) não duplica nem sobrescreve o aviso.
//
// CONTRATO CONGELADO PARA 4.2
//
//   - destinoDoAviso resolve league_stage_opened, league_stage_updated,
//     league_stage_cancelled e callup_published para
//     "/convocacoes?etapa=<resource_id>" somente quando resource_id é um
//     UUID; recurso ausente ou inválido fica legível com destination null,
//     como já acontece com os lembretes de treino.
//   - Chaves: "<tipo>:<etapaID>" e "<tipo>:<etapaID>:<revisão>" nas
//     atualizações; a mesma chave em outro destinatário ou tipo é outro
//     aviso, e revisões distintas são eventos distintos.
//   - A caixa do atleta continua recortada pela categoria vigente da ficha:
//     aviso de outra categoria (ou sem categoria) não aparece.
//
// A publicação é exercitada pela entrada existente notificacoes.Publicar e
// a leitura pela Consulta real. Antes de 4.2 as contagens e o dedupe já
// passam (o publicador existe); o vermelho são os destinos, hoje null para
// os tipos de liga. Nenhum símbolo novo é referenciado.

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
)

const (
	etapaAvisosLiga41  = "3f2c1e0a-9b8d-4c7e-8a1b-2d3e4f5a6b7c"
	etapaAvisosLiga41B = "7a1c9e2b-3d4f-4a5b-9c8d-1e2f3a4b5c6d"
)

// criarAtletaDaCaixaLiga41 cria um atleta ativo com ficha na categoria e a
// preferência de liga/cobranças desligada: a central existe para ele sem
// opt-in e sem inscrição alguma.
func criarAtletaDaCaixaLiga41(t *testing.T, pool *pgxpool.Pool, email, categoria string) (string, int) {
	t.Helper()

	var (
		id      string
		versao  int
	)
	if err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', 'athlete', 'active')
RETURNING id::text, session_version`, email).Scan(&id, &versao); err != nil {
		t.Fatalf("criar a conta da caixa de liga: %v", email)
	}
	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, category_id,
  push_training_reminders, push_league_and_billing
)
VALUES ($1::uuid, $2, '1998-03-14'::date, 'Levantadora', $3, false, false)`,
		id, email, categoria); err != nil {
		t.Fatalf("criar a ficha da caixa de liga: %v", err)
	}
	return id, versao
}

func publicarLiga41(t *testing.T, pool *pgxpool.Pool, aviso notificacoes.NovoAviso) {
	t.Helper()

	if err := notificacoes.Publicar(t.Context(), pool, aviso); err != nil {
		t.Fatalf("publicar o aviso de liga %q: %v", aviso.Tipo, err)
	}
}

func caixaLiga41(t *testing.T, pool *pgxpool.Pool, usuarioID string, versao int) notificacoes.Caixa {
	t.Helper()

	caixa, err := notificacoes.NovaConsulta(pool).Listar(t.Context(), usuarioID, versao, 50, "")
	if err != nil {
		t.Fatalf("listar a caixa da liga: %v", err)
	}
	return caixa
}

func avisosDoTipo41(caixa notificacoes.Caixa, tipo string) []notificacoes.Aviso {

	avisos := make([]notificacoes.Aviso, 0)
	for _, aviso := range caixa.Avisos {
		if aviso.Tipo == tipo {
			avisos = append(avisos, aviso)
		}
	}
	return avisos
}

func exigirDestinoLiga41(t *testing.T, contexto string, caixa notificacoes.Caixa, tipo, etapaID string) {
	t.Helper()

	avisos := avisosDoTipo41(caixa, tipo)
	if len(avisos) != 1 {
		t.Fatalf("%s: avisos %q na caixa = %d, quer 1", contexto, tipo, len(avisos))
	}
	esperado := "/convocacoes?etapa=" + etapaID
	if avisos[0].Destino == nil || *avisos[0].Destino != esperado {
		t.Errorf("%s: destino de %q = %v, quer %q", contexto, tipo, avisos[0].Destino, esperado)
	}
	if strings.TrimSpace(avisos[0].Titulo) == "" || strings.TrimSpace(avisos[0].Corpo) == "" {
		t.Errorf("%s: aviso %q sem título/corpo legível", contexto, tipo)
	}
	if avisos[0].LidoEm != nil {
		t.Errorf("%s: aviso novo %q já lido (%v)", contexto, tipo, avisos[0].LidoEm)
	}
}

// TestCaixaLiga41DestinosDaEtapaParaOsQuatroTipos prova que abertura,
// atualização, cancelamento e publicação chegam à central com o destino da
// etapa, inclusive para quem desligou as duas preferências de push e não tem
// inscrição: A21 independe do opt-in.
func TestCaixaLiga41DestinosDaEtapaParaOsQuatroTipos(t *testing.T) {
	pool := bancoDaPublicacao(t)
	atleta, versao := criarAtletaDaCaixaLiga41(t, pool, "caixa.liga.destinos@siena.invalid", "fem_base")

	agora := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	casos := []struct {
		tipo  string
		etapa string
		chave string
	}{
		{"league_stage_opened", etapaAvisosLiga41, "league_stage_opened:" + etapaAvisosLiga41},
		{"league_stage_updated", etapaAvisosLiga41, fmt.Sprintf("league_stage_updated:%s:2", etapaAvisosLiga41)},
		{"league_stage_cancelled", etapaAvisosLiga41, "league_stage_cancelled:" + etapaAvisosLiga41},
		{"callup_published", etapaAvisosLiga41B, "callup_published:" + etapaAvisosLiga41B},
	}
	for _, caso := range casos {
		publicarLiga41(t, pool, notificacoes.NovoAviso{
			DestinatarioID: atleta,
			CategoriaID:    textoOpcional("fem_base"),
			Tipo:           caso.tipo,
			ChaveEvento:    caso.chave,
			RecursoID:      textoOpcional(caso.etapa),
			Titulo:         "Título do aviso de liga",
			Corpo:          "Corpo do aviso de liga",
			CriadoEm:       agora,
		})
		// No banco, categoria e recurso gravados são os da etapa.
		gravado := lerAvisoPublicado(t, pool, atleta, caso.tipo, caso.chave)
		if !gravado.Categoria.Valid || gravado.Categoria.String != "fem_base" {
			t.Errorf("%s: category_id gravado = %v, quer fem_base", caso.tipo, gravado.Categoria)
		}
		if !gravado.Recurso.Valid || gravado.Recurso.String != caso.etapa {
			t.Errorf("%s: resource_id gravado = %v, quer a etapa %q", caso.tipo, gravado.Recurso, caso.etapa)
		}
	}

	if total := contarAvisosDaPublicacao(t, pool); total != 4 {
		t.Fatalf("avisos de liga no banco = %d, quer 4", total)
	}

	caixa := caixaLiga41(t, pool, atleta, versao)
	if len(caixa.Avisos) != 4 {
		t.Fatalf("caixa de liga = %d avisos, quer os 4 tipos visíveis", len(caixa.Avisos))
	}
	if caixa.NaoLidas != 4 {
		t.Errorf("não lidas na caixa de liga = %d, quer 4 (opt-in desligado não esconde A21)", caixa.NaoLidas)
	}
	for _, caso := range casos {
		exigirDestinoLiga41(t, "destino/"+caso.tipo, caixa, caso.tipo, caso.etapa)
	}
}

// TestCaixaLiga41RecursoInvalidoFicaLegivelSemDestino prova o fallback
// seguro da central: recurso ausente, não-UUID ou com URL embutida não vira
// link quebrado nem destino externo; o aviso continua legível.
func TestCaixaLiga41RecursoInvalidoFicaLegivelSemDestino(t *testing.T) {
	pool := bancoDaPublicacao(t)
	atleta, versao := criarAtletaDaCaixaLiga41(t, pool, "caixa.liga.invalido@siena.invalid", "fem_base")

	publicarLiga41(t, pool, notificacoes.NovoAviso{
		DestinatarioID: atleta,
		CategoriaID:    textoOpcional("fem_base"),
		Tipo:           "league_stage_opened",
		ChaveEvento:    "league_stage_opened:recurso-ausente",
		Titulo:         "Etapa sem recurso",
		Corpo:          "Aviso legível sem destino.",
	})
	publicarLiga41(t, pool, notificacoes.NovoAviso{
		DestinatarioID: atleta,
		CategoriaID:    textoOpcional("fem_base"),
		Tipo:           "league_stage_updated",
		ChaveEvento:    fmt.Sprintf("league_stage_updated:%s:2", "nao-e-uuid"),
		RecursoID:      textoOpcional("nao-e-uuid"),
		Titulo:         "Etapa com recurso inválido",
		Corpo:          "Aviso legível sem destino.",
	})
	publicarLiga41(t, pool, notificacoes.NovoAviso{
		DestinatarioID: atleta,
		CategoriaID:    textoOpcional("fem_base"),
		Tipo:           "league_stage_cancelled",
		ChaveEvento:    "league_stage_cancelled:url-embutida",
		RecursoID:      textoOpcional("https://malicioso.exemplo/convocacoes?etapa=" + etapaAvisosLiga41),
		Titulo:         "Etapa cancelada",
		Corpo:          "Aviso legível sem destino externo.",
	})
	publicarLiga41(t, pool, notificacoes.NovoAviso{
		DestinatarioID: atleta,
		CategoriaID:    textoOpcional("fem_base"),
		Tipo:           "callup_published",
		ChaveEvento:    "callup_published:uuid-com-query",
		RecursoID:      textoOpcional(etapaAvisosLiga41 + "?etapa=" + etapaAvisosLiga41B),
		Titulo:         "Convocação publicada",
		Corpo:          "Aviso legível sem destino adulterado.",
	})

	caixa := caixaLiga41(t, pool, atleta, versao)
	if len(caixa.Avisos) != 4 {
		t.Fatalf("caixa com recursos inválidos = %d avisos, quer os 4 legíveis", len(caixa.Avisos))
	}
	for _, tipo := range []string{"league_stage_opened", "league_stage_updated", "league_stage_cancelled", "callup_published"} {
		avisos := avisosDoTipo41(caixa, tipo)
		if len(avisos) != 1 {
			t.Fatalf("avisos %q = %d, quer 1", tipo, len(avisos))
		}
		if avisos[0].Destino != nil {
			t.Errorf("destino de %q com recurso inválido = %q, quer null (fallback seguro)", tipo, *avisos[0].Destino)
		}
		if strings.TrimSpace(avisos[0].Titulo) == "" {
			t.Errorf("aviso %q sem destino ficou sem título legível", tipo)
		}
	}
}

// TestCaixaLiga41DedupePorEventoDestinatarioTipoERevisao prova a repetição
// idempotente da mesma alteração, a separação por revisão e por
// destinatário/tipo, preservando conteúdo e leitura originais.
func TestCaixaLiga41DedupePorEventoDestinatarioTipoERevisao(t *testing.T) {
	pool := bancoDaPublicacao(t)
	atleta, versao := criarAtletaDaCaixaLiga41(t, pool, "caixa.liga.dedupe@siena.invalid", "fem_base")
	outro, versaoOutro := criarAtletaDaCaixaLiga41(t, pool, "caixa.liga.dedupe.outro@siena.invalid", "fem_base")

	chaveRev2 := fmt.Sprintf("league_stage_updated:%s:2", etapaAvisosLiga41)
	chaveRev3 := fmt.Sprintf("league_stage_updated:%s:3", etapaAvisosLiga41)
	base := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)

	publicarLiga41(t, pool, notificacoes.NovoAviso{
		DestinatarioID: atleta,
		CategoriaID:    textoOpcional("fem_base"),
		Tipo:           "league_stage_updated",
		ChaveEvento:    chaveRev2,
		RecursoID:      textoOpcional(etapaAvisosLiga41),
		Titulo:         "Local alterado",
		Corpo:          "A etapa mudou para o Ginásio Novo.",
		CriadoEm:       base,
	})
	original := lerAvisoPublicado(t, pool, atleta, "league_stage_updated", chaveRev2)
	leitura := base.Add(time.Hour)
	marcarLeituraDaPublicacao(t, pool, original.ID, leitura)

	// Repetir a mesma revisão, com outro texto, preserva a linha original.
	publicarLiga41(t, pool, notificacoes.NovoAviso{
		DestinatarioID: atleta,
		CategoriaID:    textoOpcional("fem_base"),
		Tipo:           "league_stage_updated",
		ChaveEvento:    chaveRev2,
		RecursoID:      textoOpcional(etapaAvisosLiga41B),
		Titulo:         "Local alterado (repetido)",
		Corpo:          "Texto da repetição que não pode prevalecer.",
		CriadoEm:       base.Add(2 * time.Hour),
	})
	if total := contarAvisosDoEvento(t, pool, atleta, "league_stage_updated", chaveRev2); total != 1 {
		t.Fatalf("avisos da revisão 2 após a repetição = %d, quer 1", total)
	}
	depois := lerAvisoPublicado(t, pool, atleta, "league_stage_updated", chaveRev2)
	if depois.ID != original.ID || depois.Titulo != "Local alterado" {
		t.Errorf("repetição sobrescreveu o aviso: antes %+v, depois %+v", original, depois)
	}
	if !depois.Leitura.Valid || !depois.Leitura.Time.Equal(leitura) {
		t.Errorf("repetição mexeu no read_at: %v, quer %v", depois.Leitura, leitura)
	}
	if !depois.Recurso.Valid || depois.Recurso.String != etapaAvisosLiga41 {
		t.Errorf("repetição trocou o recurso: %v, quer %q", depois.Recurso, etapaAvisosLiga41)
	}

	// A revisão seguinte é outra alteração: evento distinto, novo aviso.
	publicarLiga41(t, pool, notificacoes.NovoAviso{
		DestinatarioID: atleta,
		CategoriaID:    textoOpcional("fem_base"),
		Tipo:           "league_stage_updated",
		ChaveEvento:    chaveRev3,
		RecursoID:      textoOpcional(etapaAvisosLiga41),
		Titulo:         "Horário alterado",
		Corpo:          "A etapa mudou de horário.",
		CriadoEm:       base.Add(3 * time.Hour),
	})
	// A mesma chave para outro destinatário também é outro aviso...
	publicarLiga41(t, pool, notificacoes.NovoAviso{
		DestinatarioID: outro,
		CategoriaID:    textoOpcional("fem_base"),
		Tipo:           "league_stage_updated",
		ChaveEvento:    chaveRev2,
		RecursoID:      textoOpcional(etapaAvisosLiga41),
		Titulo:         "Local alterado",
		Corpo:          "A etapa mudou para o Ginásio Novo.",
		CriadoEm:       base,
	})
	// ...e a mesma chave em outro tipo não colide com a atualização.
	publicarLiga41(t, pool, notificacoes.NovoAviso{
		DestinatarioID: atleta,
		CategoriaID:    textoOpcional("fem_base"),
		Tipo:           "league_stage_opened",
		ChaveEvento:    chaveRev2,
		RecursoID:      textoOpcional(etapaAvisosLiga41),
		Titulo:         "Etapa aberta",
		Corpo:          "Mesma chave sintética, outro tipo.",
		CriadoEm:       base,
	})

	if total := contarAvisosDaPublicacao(t, pool); total != 4 {
		t.Fatalf("total de avisos após dedupe/separações = %d, quer 4", total)
	}
	caixa := caixaLiga41(t, pool, atleta, versao)
	if total := len(avisosDoTipo41(caixa, "league_stage_updated")); total != 2 {
		t.Errorf("atualizações visíveis na caixa = %d, quer revisão 2 e 3", total)
	}
	if caixa.NaoLidas != 2 {
		t.Errorf("não lidas = %d, quer 2 (a revisão 2 repetida já estava lida)", caixa.NaoLidas)
	}
	caixaOutro := caixaLiga41(t, pool, outro, versaoOutro)
	if len(caixaOutro.Avisos) != 1 || caixaOutro.NaoLidas != 1 {
		t.Errorf("caixa do outro destinatário = %+v, quer só o seu aviso não lido", caixaOutro)
	}
	exigirDestinoLiga41(t, "dedupe/destino da revisão", caixaOutro, "league_stage_updated", etapaAvisosLiga41)
}

// TestCaixaLiga41RecortePelaCategoriaDaFicha prova que a central continua
// recortada pela categoria vigente: aviso da etapa de outra categoria — ou
// sem categoria — não aparece para o atleta, mesmo sendo de liga.
func TestCaixaLiga41RecortePelaCategoriaDaFicha(t *testing.T) {
	pool := bancoDaPublicacao(t)
	atleta, versao := criarAtletaDaCaixaLiga41(t, pool, "caixa.liga.categoria@siena.invalid", "fem_base")

	chave := "league_stage_opened:" + etapaAvisosLiga41
	publicarLiga41(t, pool, notificacoes.NovoAviso{
		DestinatarioID: atleta,
		CategoriaID:    textoOpcional("fem_base"),
		Tipo:           "league_stage_opened",
		ChaveEvento:    chave,
		RecursoID:      textoOpcional(etapaAvisosLiga41),
		Titulo:         "Etapa da sua categoria",
		Corpo:          "Visível na caixa.",
	})
	publicarLiga41(t, pool, notificacoes.NovoAviso{
		DestinatarioID: atleta,
		CategoriaID:    textoOpcional("masc_comp"),
		Tipo:           "league_stage_opened",
		ChaveEvento:    "league_stage_opened:outra-categoria",
		RecursoID:      textoOpcional(etapaAvisosLiga41),
		Titulo:         "Etapa de outra categoria",
		Corpo:          "Fora do recorte vigente.",
	})
	publicarLiga41(t, pool, notificacoes.NovoAviso{
		DestinatarioID: atleta,
		Tipo:           "league_stage_opened",
		ChaveEvento:    "league_stage_opened:sem-categoria",
		RecursoID:      textoOpcional(etapaAvisosLiga41),
		Titulo:         "Etapa sem categoria",
		Corpo:          "O produtor de liga sempre grava a categoria.",
	})

	if total := contarAvisosDaPublicacao(t, pool); total != 3 {
		t.Fatalf("avisos gravados = %d, quer 3 (o filtro é de leitura, não de gravação)", total)
	}
	caixa := caixaLiga41(t, pool, atleta, versao)
	if len(caixa.Avisos) != 1 {
		t.Fatalf("caixa visível = %d avisos, quer só o da categoria vigente", len(caixa.Avisos))
	}
	if caixa.NaoLidas != 1 {
		t.Errorf("não lidas visíveis = %d, quer 1", caixa.NaoLidas)
	}
	exigirDestinoLiga41(t, "recorte/destino visível", caixa, "league_stage_opened", etapaAvisosLiga41)
}

package notificacoes_test

// Testes do lado de A21 da nova cobrança (change financeiro-pix, tarefa
// 2.1; Requirement "Aviso de nova cobrança" da spec central-notificacoes).
// O produtor financeiro de 2.2 publica cada aviso com o contrato já
// existente de Publicar/NovoAviso — nenhum símbolo novo é exigido aqui,
// então o arquivo compila antes da implementação:
//
//   NovoAviso{
//     DestinatarioID: <charges.athlete_id>,
//     CategoriaID:    <charges.category_id>,
//     Tipo:           "charge_created",
//     ChaveEvento:    <charges.id::text>,   // origem estável (D1)
//     RecursoID:      <charges.id::text>,
//     Titulo, Corpo:  texto do produtor (a redação é dele; este teste
//                     só confere que o conteúdo chega intacto),
//   }
//
// e a caixa (Consulta.Listar, destinoDoAviso) deve mapear o tipo
// charge_created para destination="/cobrancas", mantendo o recorte por
// categoria vigente da ficha, a leitura e a deduplicação por
// (destinatário, tipo, chave do evento). A preferência de Web Push não
// participa: o aviso de A21 existe mesmo para quem nunca habilitou push
// (as fichas dos fixtures nascem com push_league_and_billing desligado).
//
// O vermelho esperado antes de 2.2: destination vem null para
// charge_created, porque o mapa de destinos ainda não conhece o tipo.

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
)

// cobrancaDoAviso é o id sintético da cobrança do cenário. No fluxo real
// é o id gerado em charges; aqui ele só precisa ser estável entre a
// publicação, a repetição e a leitura.
const cobrancaDoAviso = "9f1c2a3e-4b5d-4e6f-8a9b-0c1d2e3f4050"

// outraCobrancaDoAviso é uma segunda cobrança sintética, usada como
// aviso de categoria anterior no teste de recorte.
const outraCobrancaDoAviso = "8f1c2a3e-4b5d-4e6f-8a9b-0c1d2e3f4051"

// atletaDaCobrancaNotificacao é a conta com a versão de sessão que a
// Consulta.Listar revalida, junto da ficha na categoria do recorte.
type atletaDaCobrancaNotificacao struct {
	ID     string
	Versao int
}

// criarAtletaDaCobrancaNotificacao grava conta de atleta ativa e ficha.
// As preferências de push ficam no default desligado de propósito: o
// aviso de A21 é independente delas.
func criarAtletaDaCobrancaNotificacao(t *testing.T, pool *pgxpool.Pool, email, nome, categoria string) atletaDaCobrancaNotificacao {
	t.Helper()

	var atleta atletaDaCobrancaNotificacao
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ($1, 'hash-sintetico-de-teste', 'athlete', 'active')
RETURNING id::text, session_version`, email).Scan(&atleta.ID, &atleta.Versao)
	if err != nil {
		t.Fatalf("criar a atleta sintética %q: %v", email, err)
	}
	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, $2, '1998-03-14'::date, 'Levantadora', $3)`, atleta.ID, nome, categoria); err != nil {
		t.Fatalf("criar a ficha sintética da conta %q: %v", email, err)
	}
	return atleta
}

// listarCaixaDaCobranca lê a caixa pela Consulta real, no recorte da
// sessão da atleta.
func listarCaixaDaCobranca(t *testing.T, pool *pgxpool.Pool, atleta atletaDaCobrancaNotificacao) notificacoes.Caixa {
	t.Helper()

	caixa, err := notificacoes.NovaConsulta(pool).Listar(t.Context(), atleta.ID, atleta.Versao, notificacoes.LimitePadrao, "")
	if err != nil {
		t.Fatalf("listar a caixa da atleta %q: %v", atleta.ID, err)
	}
	return caixa
}

// TestPublicarCobrancaCriadaDestinoRecorteEDeduplicacao cobre os dois
// cenários da spec central-notificacoes para o financeiro: o aviso fica
// disponível no recorte da destinatária com destino /cobrancas (mesmo
// sem Web Push habilitado) e a publicação repetida da mesma cobrança
// preserva o aviso único e o seu estado de leitura.
func TestPublicarCobrancaCriadaDestinoRecorteEDeduplicacao(t *testing.T) {
	pool := bancoDaPublicacao(t)
	atleta := criarAtletaDaCobrancaNotificacao(t, pool, "cobranca.aviso.atleta@siena.invalid", "Atleta da Cobrança", "fem_base")
	outraAtleta := criarAtletaDaCobrancaNotificacao(t, pool, "cobranca.aviso.outra@siena.invalid", "Outra Atleta", "fem_base")
	outraCategoria := criarAtletaDaCobrancaNotificacao(t, pool, "cobranca.aviso.outra.categoria@siena.invalid", "Atleta de Outra Categoria", "masc_comp")

	base := time.Date(2026, 12, 12, 15, 0, 0, 0, time.UTC)
	avisoDaCobranca := notificacoes.NovoAviso{
		DestinatarioID: atleta.ID,
		CategoriaID:    textoOpcional("fem_base"),
		Tipo:           "charge_created",
		ChaveEvento:    cobrancaDoAviso,
		RecursoID:      textoOpcional(cobrancaDoAviso),
		Titulo:         "Nova cobrança",
		Corpo:          "Você tem uma nova cobrança. Toque para ver os detalhes.",
		CriadoEm:       base,
	}
	if err := notificacoes.Publicar(t.Context(), pool, avisoDaCobranca); err != nil {
		t.Fatalf("publicar o aviso da cobrança: %v", err)
	}

	// A linha persistida carrega destinatário, categoria e a referência
	// da cobrança exatamente como o produtor publicou.
	publicado := lerAvisoPublicado(t, pool, atleta.ID, "charge_created", cobrancaDoAviso)
	if !publicado.Categoria.Valid || publicado.Categoria.String != "fem_base" {
		t.Errorf("category_id do aviso = %v, quer fem_base (a categoria da cobrança)", publicado.Categoria)
	}
	if !publicado.Recurso.Valid || publicado.Recurso.String != cobrancaDoAviso {
		t.Errorf("resource_id do aviso = %v, quer o id da cobrança %q", publicado.Recurso, cobrancaDoAviso)
	}
	if publicado.Titulo != avisoDaCobranca.Titulo || publicado.Corpo != avisoDaCobranca.Corpo {
		t.Errorf("conteúdo persistido = %q/%q, quer o publicado %q/%q",
			publicado.Titulo, publicado.Corpo, avisoDaCobranca.Titulo, avisoDaCobranca.Corpo)
	}
	if publicado.Leitura.Valid {
		t.Errorf("read_at do aviso novo = %v, quer nulo", publicado.Leitura.Time)
	}

	// Um aviso da categoria anterior (outra cobrança, categoria que a
	// ficha não tem mais) entra no banco para o recorte ser provado na
	// mesma leitura: ele não pode aparecer para esta atleta.
	avisoAntigo := avisoDaCobranca
	avisoAntigo.CategoriaID = textoOpcional("masc_comp")
	avisoAntigo.ChaveEvento = outraCobrancaDoAviso
	avisoAntigo.RecursoID = textoOpcional(outraCobrancaDoAviso)
	avisoAntigo.Titulo = "Cobrança de outra categoria"
	avisoAntigo.CriadoEm = base.Add(30 * time.Minute)
	if err := notificacoes.Publicar(t.Context(), pool, avisoAntigo); err != nil {
		t.Fatalf("publicar o aviso de outra categoria: %v", err)
	}

	caixa := listarCaixaDaCobranca(t, pool, atleta)
	if len(caixa.Avisos) != 1 {
		t.Fatalf("a caixa da destinatária tem %d aviso(s), quer 1 (o da própria categoria): %+v",
			len(caixa.Avisos), caixa.Avisos)
	}
	aviso := caixa.Avisos[0]
	if aviso.ID != publicado.ID {
		t.Errorf("id do aviso na caixa = %q, quer o persistido %q", aviso.ID, publicado.ID)
	}
	if aviso.Tipo != "charge_created" {
		t.Errorf("type na caixa = %q, quer charge_created", aviso.Tipo)
	}
	if aviso.Destino == nil || *aviso.Destino != "/cobrancas" {
		t.Errorf("destination = %v, quer /cobrancas para charge_created", aviso.Destino)
	}
	if aviso.LidoEm != nil {
		t.Errorf("read_at na caixa = %v, quer nulo", aviso.LidoEm)
	}
	if caixa.NaoLidas != 1 {
		t.Errorf("unread_count = %d, quer 1", caixa.NaoLidas)
	}

	// Nenhuma outra conta recebe o aviso: nem a colega da mesma
	// categoria, nem a atleta de outra categoria.
	for nome, outra := range map[string]atletaDaCobrancaNotificacao{
		"outra atleta da categoria": outraAtleta,
		"atleta de outra categoria": outraCategoria,
	} {
		caixaAlheia := listarCaixaDaCobranca(t, pool, outra)
		if len(caixaAlheia.Avisos) != 0 || caixaAlheia.NaoLidas != 0 {
			t.Errorf("%s: caixa = %+v, quer vazia (o aviso é só da destinatária)", nome, caixaAlheia.Avisos)
		}
	}

	// Publicação repetida da mesma cobrança para a mesma destinatária:
	// um único aviso, com o conteúdo e a leitura originais preservados.
	instanteDaLeitura := base.Add(2 * time.Hour)
	marcarLeituraDaPublicacao(t, pool, publicado.ID, instanteDaLeitura)

	repetido := avisoDaCobranca
	repetido.Titulo = "Nova cobrança (repetido)"
	repetido.Corpo = "Corpo da repetição"
	repetido.CriadoEm = base.Add(time.Hour)
	if err := notificacoes.Publicar(t.Context(), pool, repetido); err != nil {
		t.Fatalf("republicar a mesma cobrança: %v", err)
	}

	if total := contarAvisosDoEvento(t, pool, atleta.ID, "charge_created", cobrancaDoAviso); total != 1 {
		t.Fatalf("avisos da cobrança após a repetição = %d, quer 1", total)
	}
	depois := lerAvisoPublicado(t, pool, atleta.ID, "charge_created", cobrancaDoAviso)
	if depois.ID != publicado.ID {
		t.Errorf("id do aviso depois da repetição = %q, quer %q preservado", depois.ID, publicado.ID)
	}
	if depois.Titulo != avisoDaCobranca.Titulo || depois.Corpo != avisoDaCobranca.Corpo {
		t.Errorf("conteúdo depois da repetição = %q/%q, quer o original %q/%q",
			depois.Titulo, depois.Corpo, avisoDaCobranca.Titulo, avisoDaCobranca.Corpo)
	}
	if !depois.Leitura.Valid || !depois.Leitura.Time.Equal(instanteDaLeitura) {
		t.Errorf("read_at depois da repetição = %v, quer %v preservado", depois.Leitura.Time, instanteDaLeitura)
	}

	caixa = listarCaixaDaCobranca(t, pool, atleta)
	if len(caixa.Avisos) != 1 || caixa.NaoLidas != 0 {
		t.Fatalf("caixa depois da repetição = %+v, quer 1 aviso lido", caixa)
	}
	if caixa.Avisos[0].Destino == nil || *caixa.Avisos[0].Destino != "/cobrancas" {
		t.Errorf("destination depois da repetição = %v, quer /cobrancas", caixa.Avisos[0].Destino)
	}

	// Só existem os dois avisos publicados neste cenário: o da cobrança
	// da categoria vigente e o de outra categoria usado no recorte.
	if total := contarAvisosDaPublicacao(t, pool); total != 2 {
		t.Errorf("avisos no banco = %d, quer 2", total)
	}
}

//go:build contrato13suporte

package httpapi_test

// Contrato 1.3 (cobertura-e2e-integral) — SUPORTE PENDENTE da tarefa 1.4:
// o relógio compartilhado do roteador. O binário de teste da 1.4 deve
// reutilizar ESTE roteador (NovoRoteadorComSessao) com um único relógio
// controlável alimentando todos os serviços que hoje nascem com
// time.Now() dentro da montagem — treinos é o gap (NovoServico sem
// relógio); ligas e agenda já aceitam relógio nos seus construtores e
// devem receber o mesmo, pela mesma opção.
//
// SÍMBOLO MÍNIMO EXIGIDO DA 1.4 (derivação direta do padrão de opções
// existente — OpcaoDoRoteador, como ComTransporteDePush e
// ComConfiguracaoS3):
//
//	func ComRelogio(relogio func() time.Time) OpcaoDoRoteador
//
// com relógio nil (ou opção ausente) valendo o comportamento atual
// (time.Now em cada serviço). Até lá este arquivo NÃO COMPILA
// (undefined: httpapi.ComRelogio) — falha inicial explícita no ponto de
// integração, separada da seleção baseline (tag contrato13). A 1.4 deve
// passar este caso sem alterar as asserções:
//
//	go test -tags contrato13suporte ./internal/httpapi/ -run TestContrato13Suporte -count=1 -v
//
// (a partir de api/, com SIENA_TEST_DATABASE_URL.)
//
// O caso exercita a fronteira pelo HTTP real: um segundo antes de
// início−3h o detalhe projeta resposta_aberta=true e o PUT grava (200,
// revisão 1, linha persistida conferida no banco); no instante exato de
// início−3h o detalhe projeta false e o PUT é recusado com 403
// "forbidden", preservando a linha.

import (
	"net/http"
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
)

func TestContrato13SuporteRelogioDoRoteadorNosTreinos(t *testing.T) {
	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	hash, err := autenticacao.GerarHashDeSenha(senhaDeTeste)
	if err != nil {
		t.Fatalf("gerar o hash da conta sintética: %v", err)
	}
	atleta := criarContaDeLogin(t, pool, "contrato13.suporte.rota@siena.invalid", "", "athlete", "active", hash)
	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (user_id, name, birth_date, primary_position, category_id)
VALUES ($1::uuid, 'Atleta do Contrato Suporte', '1998-03-14'::date, 'Levantadora', 'fem_base')`, atleta.ID); err != nil {
		t.Fatalf("criar a ficha sintética: %v", err)
	}

	// Início absoluto do treino: 2027-03-11 19:30 em America/Sao_Paulo.
	inicio := time.Date(2027, time.March, 11, 22, 30, 0, 0, time.UTC)
	prazo := inicio.Add(-3 * time.Hour)
	var treinoID string
	if err := pool.QueryRow(t.Context(), `
INSERT INTO training_sessions (category_id, title, starts_at, location)
VALUES ('fem_base', 'Treino do Contrato Suporte', $1, 'Ginásio do Contrato')
RETURNING id::text`, inicio).Scan(&treinoID); err != nil {
		t.Fatalf("criar o treino sintético: %v", err)
	}

	agoraAtual := prazo.Add(-time.Second)
	relogio := func() time.Time { return agoraAtual }
	sessoes := autenticacao.NovasSessoes(pool, origemDaWeb, false, autenticacao.ComRelogio(relogio))
	servidor := httpapi.NovoRoteadorComSessao(registradorDeTeste(), prontoOK, sessoes,
		httpapi.ComRelogio(relogio))

	respLogin := postJSONComSessao(t, servidor, caminhoDoLogin, pedidoDeLogin{
		Identificador: "contrato13.suporte.rota@siena.invalid",
		Senha:         senhaDeTeste,
	}, origemDaWeb, nil)
	exigirStatus(t, respLogin, http.StatusOK)
	cookie := cookieDaResposta(t, respLogin, nomeDoCookie)
	if cookie == nil {
		t.Fatal("o login de teste não emitiu o cookie de sessão")
	}

	// ANTES (prazo−1s): detalhe aberto e PUT grava, com linha persistida.
	detalhe, _ := exigirDetalheDeTreino(t, buscar(t, servidor, caminhoDoTreinoDoAtleta(treinoID), cookie))
	if detalhe.RespostaAberta == nil || !*detalhe.RespostaAberta {
		t.Fatalf("resposta_aberta em prazo−1s = %v, quer true", detalhe.RespostaAberta)
	}
	prazoLido, err := time.Parse(time.RFC3339, detalhe.PrazoResposta)
	if err != nil {
		t.Fatalf("prazo_resposta = %q não é RFC3339: %v", detalhe.PrazoResposta, err)
	}
	if !prazoLido.Equal(prazo) {
		t.Errorf("prazo_resposta = %s, quer início−3h (%s)",
			prazoLido.Format(time.RFC3339), prazo.Format(time.RFC3339))
	}

	resp := requisitarRespostaDoAtleta(t, servidor, treinoID,
		pedidoDeRespostaDoAtleta{Estado: "going", Revisao: 0}, origemDaWeb, cookie)
	gravada, _ := exigirRespostaDoAtletaGravada(t, resp)
	if gravada.Estado != "going" || gravada.Revisao != 1 {
		t.Fatalf("resposta gravada em prazo−1s = %+v, quer going/1", gravada)
	}
	var statusPersistido string
	var revisaoPersistida int
	if err := pool.QueryRow(t.Context(), `
SELECT status, revision FROM training_attendance
WHERE training_id = $1::uuid AND athlete_id = $2::uuid`, treinoID, atleta.ID).Scan(&statusPersistido, &revisaoPersistida); err != nil {
		t.Fatalf("ler a presença persistida: %v", err)
	}
	if statusPersistido != "going" || revisaoPersistida != 1 {
		t.Fatalf("presença persistida = %s/%d, quer going/1", statusPersistido, revisaoPersistida)
	}

	// NO LIMITE EXATO (agora == início−3h): detalhe fechado, PUT recusado
	// com 403 e a linha persistida intacta na releitura.
	agoraAtual = prazo
	detalhe, _ = exigirDetalheDeTreino(t, buscar(t, servidor, caminhoDoTreinoDoAtleta(treinoID), cookie))
	if detalhe.RespostaAberta == nil || *detalhe.RespostaAberta {
		t.Fatalf("resposta_aberta no prazo exato = %v, quer false", detalhe.RespostaAberta)
	}
	resp = requisitarRespostaDoAtleta(t, servidor, treinoID,
		pedidoDeRespostaDoAtleta{Estado: "pending", Revisao: 1}, origemDaWeb, cookie)
	exigirErroDeTreino(t, resp, http.StatusForbidden, "forbidden")

	if err := pool.QueryRow(t.Context(), `
SELECT status, revision FROM training_attendance
WHERE training_id = $1::uuid AND athlete_id = $2::uuid`, treinoID, atleta.ID).Scan(&statusPersistido, &revisaoPersistida); err != nil {
		t.Fatalf("relêr a presença persistida: %v", err)
	}
	if statusPersistido != "going" || revisaoPersistida != 1 {
		t.Fatalf("presença após a recusa no limite = %s/%d, quer going/1 preservada", statusPersistido, revisaoPersistida)
	}
}

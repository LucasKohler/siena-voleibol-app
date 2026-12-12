package push_test

// Testes do Web Push de nova cobrança (change financeiro-pix, tarefa
// 2.1; Requirement "Web Push de nova cobrança" da spec web-push e D1 do
// desenho). O arquivo compila contra a base atual porque usa só o
// contrato existente — push.Mensagem{Tipo: "charge_created"} e o
// transporte falso de servico_test.go:
//
// CONTRATO CONGELADO, esperado da implementação (2.2):
//
//   - Mensagem válida de cobrança: Tipo "charge_created" SEM treino
//     (TreinoID vazio). Com treino preenchido, a mensagem é inválida
//     (ErrMensagemInvalida) e nada chega ao transporte. O payload é só
//     o tipo — {"type":"charge_created"}: nenhum valor em centavos,
//     vencimento, título ou dado de comprovante entra na carga; o
//     service worker mapeia o tipo para o destino /cobrancas com
//     texto genérico.
//   - Enviar revalida no banco, imediatamente antes da rede, a
//     instalação da cobrança: inscrição ativa, conta atleta ativa,
//     ficha presente e preferência push_league_and_billing habilitada.
//     Qualquer critério perdido devolve ErrInscricaoInvalida sem
//     chamada ao transporte — a seleção feita pelo chamador depois do
//     commit da cobrança não é confiável por si só, e o estado relido
//     é o commitado (uma preferência desligada entre a seleção e a
//     tentativa barra o envio; uma ligada depois da seleção o libera).
//   - A entrega é por instalação: o titular elegível com duas
//     instalações ativas recebe nas duas; instalação desativada, conta
//     pendente, conta que não é atleta, atleta sem ficha e preferência
//     desligada não recebem tentativa nenhuma.
//   - Falha do provedor depois da persistência não desfaz a cobrança
//     nem o aviso de A21 (aqui só se prova a classificação do resultado
//     sobre a inscrição, como nos demais tipos: 404/410 desativam só
//     aquela inscrição).
//
// O vermelho esperado antes de 2.2: "charge_created" ainda não é um
// tipo aceito por Mensagem.Validar, então Enviar devolve
// ErrMensagemInvalida e o transporte nunca é chamado.

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

// tipoDaCobrancaPush é o literal do payload para a nova cobrança. Os
// testes usam a string (e não uma constante nova do pacote) para
// compilar antes de 2.2 criar TipoCobrancaCriada, se criar.
const tipoDaCobrancaPush = "charge_created"

// criarAtletaDaCobrancaPush grava conta de atleta no status pedido com
// ficha na categoria e a preferência de liga e cobrança no valor
// pedido. Devolve o id da conta.
func criarAtletaDaCobrancaPush(t *testing.T, pool *pgxpool.Pool, email, categoria, status string, optIn bool) string {
	t.Helper()

	id := criarTitularPush(t, pool, email, "athlete", status)
	if _, err := pool.Exec(t.Context(), `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, category_id,
  push_training_reminders, push_league_and_billing
)
VALUES ($1::uuid, $2, '1998-03-14'::date, 'Levantadora', $3, false, $4)`,
		id, "Atleta da Cobrança", categoria, optIn); err != nil {
		t.Fatalf("criar a ficha sintética da conta %q: %v", email, err)
	}
	return id
}

// definirOptInDaCobrancaPush grava (commita) a preferência de liga e
// cobrança da ficha, como a edição de perfil faria.
func definirOptInDaCobrancaPush(t *testing.T, pool *pgxpool.Pool, atletaID string, ligada bool) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
UPDATE athlete_profiles SET push_league_and_billing = $2 WHERE user_id = $1::uuid`, atletaID, ligada); err != nil {
		t.Fatalf("definir a preferência de liga e cobrança: %v", err)
	}
}

// desativarInscricaoDaCobrancaPush desativa a inscrição commitando a
// mudança, como uma revogação faria.
func desativarInscricaoDaCobrancaPush(t *testing.T, pool *pgxpool.Pool, inscricaoID string) {
	t.Helper()

	if _, err := pool.Exec(t.Context(), `
UPDATE push_subscriptions SET status = 'disabled', revision = revision + 1, updated_at = now()
WHERE id = $1::uuid`, inscricaoID); err != nil {
		t.Fatalf("desativar a inscrição sintética: %v", err)
	}
}

// endpointsDoTransporteDaCobranca devolve o conjunto de endpoints que o
// transporte falso recebeu, sem ordem.
func endpointsDoTransporteDaCobranca(chamadas []chamadaDoTransporte) map[string]bool {
	endpoints := make(map[string]bool, len(chamadas))
	for _, chamada := range chamadas {
		endpoints[chamada.Destino.Endpoint] = true
	}
	return endpoints
}

// TestServicoCobrancaEntregaSomenteInstalacoesElegiveis cobre o cenário
// "Entregar ao titular com opt-in": as duas instalações ativas do
// titular elegível são tentadas com o payload genérico, e nenhuma
// instalação fora dos critérios (preferência desligada, conta
// pendente, conta que não é atleta, sem ficha, inscrição desativada)
// gera tentativa.
func TestServicoCobrancaEntregaSomenteInstalacoesElegiveis(t *testing.T) {
	a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))

	elegivel := criarAtletaDaCobrancaPush(t, a.pool, "cobranca.push.elegivel@siena.invalid", "fem_base", "active", true)
	endpointElegivelA := endpointPushDeTeste(t)
	endpointElegivelB := endpointPushDeTeste(t)
	inscricaoElegivelA, _ := criarInscricaoPush(t, a.pool, elegivel, endpointElegivelA)
	inscricaoElegivelB, _ := criarInscricaoPush(t, a.pool, elegivel, endpointElegivelB)
	inscricaoDesativada, _ := criarInscricaoPush(t, a.pool, elegivel, endpointPushDeTeste(t))
	desativarInscricaoDaCobrancaPush(t, a.pool, inscricaoDesativada)

	semOptIn := criarAtletaDaCobrancaPush(t, a.pool, "cobranca.push.sem.optin@siena.invalid", "fem_base", "active", false)
	inscricaoSemOptIn, _ := criarInscricaoPush(t, a.pool, semOptIn, endpointPushDeTeste(t))

	pendente := criarAtletaDaCobrancaPush(t, a.pool, "cobranca.push.pendente@siena.invalid", "fem_base", "pending_approval", true)
	inscricaoPendente, _ := criarInscricaoPush(t, a.pool, pendente, endpointPushDeTeste(t))

	admin := criarTitularPush(t, a.pool, "cobranca.push.admin@siena.invalid", "admin", "active")
	inscricaoAdmin, _ := criarInscricaoPush(t, a.pool, admin, endpointPushDeTeste(t))

	semFicha := criarTitularPush(t, a.pool, "cobranca.push.sem.ficha@siena.invalid", "athlete", "active")
	inscricaoSemFicha, _ := criarInscricaoPush(t, a.pool, semFicha, endpointPushDeTeste(t))

	tentar := func(inscricaoID string) push.Resultado {
		return a.servico.Enviar(t.Context(), inscricaoID, push.Mensagem{Tipo: tipoDaCobrancaPush}, time.Hour)
	}

	for _, inscricaoID := range []string{inscricaoElegivelA, inscricaoElegivelB} {
		resultado := tentar(inscricaoID)
		if resultado.Erro != nil {
			t.Errorf("Enviar(charge_created) na inscrição elegível %q: erro %v (status %d), quer sucesso",
				inscricaoID, resultado.Erro, resultado.Status)
		}
		if resultado.Status != http.StatusCreated {
			t.Errorf("Status = %d, quer %d do transporte falso", resultado.Status, http.StatusCreated)
		}
	}

	inelegiveis := []struct {
		nome      string
		inscricao string
	}{
		{"inscrição desativada do titular elegível", inscricaoDesativada},
		{"preferência de liga e cobrança desligada", inscricaoSemOptIn},
		{"conta pendente de aprovação", inscricaoPendente},
		{"conta de admin", inscricaoAdmin},
		{"atleta sem ficha", inscricaoSemFicha},
	}
	for _, caso := range inelegiveis {
		resultado := tentar(caso.inscricao)
		if !errors.Is(resultado.Erro, push.ErrInscricaoInvalida) {
			t.Errorf("%s: Erro = %v (status %d), quer ErrInscricaoInvalida sem tentativa",
				caso.nome, resultado.Erro, resultado.Status)
		}
	}

	chamadas := a.transporte.registros()
	if len(chamadas) != 2 {
		t.Fatalf("o transporte recebeu %d chamada(s), quer 2 (só as instalações elegíveis)", len(chamadas))
	}
	endpoints := endpointsDoTransporteDaCobranca(chamadas)
	if !endpoints[endpointElegivelA] || !endpoints[endpointElegivelB] {
		t.Errorf("endpoints tentados = %v, quer só os dois do titular elegível", endpoints)
	}
	for _, chamada := range chamadas {
		quer := push.Mensagem{Tipo: tipoDaCobrancaPush}
		if chamada.Mensagem != quer {
			t.Errorf("mensagem = %+v, quer exatamente %+v (só o tipo, sem treino)", chamada.Mensagem, quer)
		}
		if chamada.TTL != time.Hour {
			t.Errorf("TTL = %v, quer %v repassado pelo chamador", chamada.TTL, time.Hour)
		}
		carga, err := json.Marshal(chamada.Mensagem)
		if err != nil {
			t.Fatalf("serializar a mensagem tentada: %v", err)
		}
		if string(carga) != `{"type":"charge_created"}` {
			t.Errorf("payload JSON = %s, quer só o tipo genérico (nenhum valor ou dado da cobrança)", carga)
		}
	}
}

// TestServicoCobrancaObservaEstadoCommitado prova que a tentativa relê
// o estado commitado imediatamente antes da rede: ligar, desligar a
// preferência e desativar a inscrição no banco mudam o desfecho da
// tentativa seguinte, sem reconstruir o serviço.
func TestServicoCobrancaObservaEstadoCommitado(t *testing.T) {
	a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))

	atleta := criarAtletaDaCobrancaPush(t, a.pool, "cobranca.push.commitado@siena.invalid", "fem_base", "active", false)
	inscricao, _ := criarInscricaoPush(t, a.pool, atleta, endpointPushDeTeste(t))
	tentar := func() push.Resultado {
		return a.servico.Enviar(t.Context(), inscricao, push.Mensagem{Tipo: tipoDaCobrancaPush}, time.Hour)
	}
	exigirRecusaSemTentativa := func(motivo string, chamadasEsperadas int) {
		t.Helper()
		resultado := tentar()
		if !errors.Is(resultado.Erro, push.ErrInscricaoInvalida) {
			t.Errorf("%s: Erro = %v, quer ErrInscricaoInvalida", motivo, resultado.Erro)
		}
		if chamadas := a.transporte.registros(); len(chamadas) != chamadasEsperadas {
			t.Fatalf("%s: transporte com %d chamada(s), quer %d", motivo, len(chamadas), chamadasEsperadas)
		}
	}

	// Preferência desligada no banco commitado: nenhuma tentativa.
	exigirRecusaSemTentativa("opt-in desligado", 0)

	// Ligar a preferência (commit) libera a tentativa seguinte.
	definirOptInDaCobrancaPush(t, a.pool, atleta, true)
	if resultado := tentar(); resultado.Erro != nil {
		t.Errorf("após ligar o opt-in: Erro = %v, quer sucesso relendo o banco", resultado.Erro)
	}
	if chamadas := a.transporte.registros(); len(chamadas) != 1 {
		t.Fatalf("após ligar o opt-in: %d chamada(s), quer 1", len(chamadas))
	}

	// Desligar de novo barra na hora, mesmo com a inscrição ativa.
	definirOptInDaCobrancaPush(t, a.pool, atleta, false)
	exigirRecusaSemTentativa("opt-in desligado de novo", 1)

	// E revogar a inscrição barra mesmo com o opt-in ligado.
	definirOptInDaCobrancaPush(t, a.pool, atleta, true)
	desativarInscricaoDaCobrancaPush(t, a.pool, inscricao)
	exigirRecusaSemTentativa("inscrição revogada", 1)
}

// TestServicoCobrancaSoObservaEstadoCommitado é a prova estrita do
// "depois do commit": a conta, a ficha e a inscrição existem dentro de
// uma transação ainda aberta; a tentativa não as enxerga. Depois do
// COMMIT, a mesma tentativa entrega.
func TestServicoCobrancaSoObservaEstadoCommitado(t *testing.T) {
	a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))
	endpoint := endpointPushDeTeste(t)

	tx, err := a.pool.Begin(t.Context())
	if err != nil {
		t.Fatalf("abrir a transação do fixture: %v", err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var atletaID, inscricaoID string
	err = tx.QueryRow(context.Background(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ('cobranca.push.nao.commitado@siena.invalid', 'hash-sintetico-de-teste', 'athlete', 'active')
RETURNING id::text`).Scan(&atletaID)
	if err != nil {
		t.Fatalf("criar a conta dentro da transação: %v", err)
	}
	if _, err := tx.Exec(context.Background(), `
INSERT INTO athlete_profiles (
  user_id, name, birth_date, primary_position, category_id, push_league_and_billing
)
VALUES ($1::uuid, 'Atleta Não Commitada', '1998-03-14'::date, 'Levantadora', 'fem_base', true)`, atletaID); err != nil {
		t.Fatalf("criar a ficha dentro da transação: %v", err)
	}
	err = tx.QueryRow(context.Background(), `
INSERT INTO push_subscriptions (user_id, installation_id, endpoint, p256dh, auth)
VALUES ($1::uuid, $2::uuid, $3, 'p256dh-sintetico', 'auth-sintetico')
RETURNING id::text`, atletaID, novoUUIDDeTeste(t), endpoint).Scan(&inscricaoID)
	if err != nil {
		t.Fatalf("criar a inscrição dentro da transação: %v", err)
	}

	resultado := a.servico.Enviar(t.Context(), inscricaoID, push.Mensagem{Tipo: tipoDaCobrancaPush}, time.Hour)
	if !errors.Is(resultado.Erro, push.ErrInscricaoInvalida) {
		t.Errorf("antes do commit: Erro = %v, quer ErrInscricaoInvalida (nada commitado é invisível)", resultado.Erro)
	}
	if chamadas := a.transporte.registros(); len(chamadas) != 0 {
		t.Fatalf("antes do commit: %d chamada(s) ao transporte, quer 0", len(chamadas))
	}

	if err := tx.Commit(context.Background()); err != nil {
		t.Fatalf("commitar o fixture: %v", err)
	}

	resultado = a.servico.Enviar(t.Context(), inscricaoID, push.Mensagem{Tipo: tipoDaCobrancaPush}, time.Hour)
	if resultado.Erro != nil {
		t.Errorf("depois do commit: Erro = %v, quer sucesso", resultado.Erro)
	}
	chamadas := a.transporte.registros()
	if len(chamadas) != 1 {
		t.Fatalf("depois do commit: %d chamada(s), quer 1", len(chamadas))
	}
	if chamadas[0].Destino.Endpoint != endpoint {
		t.Errorf("endpoint tentado = %q, quer %q", chamadas[0].Destino.Endpoint, endpoint)
	}
}

// TestServicoValidaMensagemDeCobrancaCarregaSoOTipo cobre a validação
// do payload: charge_created não aceita treino associado (o destino é
// sempre /cobrancas, sem deep link para treino) e a única carga que
// sai é o tipo genérico.
func TestServicoValidaMensagemDeCobrancaCarregaSoOTipo(t *testing.T) {
	a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))

	atleta := criarAtletaDaCobrancaPush(t, a.pool, "cobranca.push.validacao@siena.invalid", "fem_base", "active", true)
	inscricao, _ := criarInscricaoPush(t, a.pool, atleta, endpointPushDeTeste(t))

	if resultado := a.servico.Enviar(t.Context(), inscricao, push.Mensagem{Tipo: tipoDaCobrancaPush}, time.Hour); resultado.Erro != nil {
		t.Errorf("charge_created só com o tipo: Erro = %v, quer sucesso", resultado.Erro)
	}

	invalidas := []push.Mensagem{
		{Tipo: tipoDaCobrancaPush, TreinoID: treinoDeTeste},
		{Tipo: tipoDaCobrancaPush, TreinoID: "cobranca-1"},
	}
	for _, mensagem := range invalidas {
		resultado := a.servico.Enviar(t.Context(), inscricao, mensagem, time.Hour)
		if !errors.Is(resultado.Erro, push.ErrMensagemInvalida) {
			t.Errorf("mensagem %+v: Erro = %v, quer ErrMensagemInvalida", mensagem, resultado.Erro)
		}
	}
	if chamadas := a.transporte.registros(); len(chamadas) != 1 {
		t.Errorf("o transporte recebeu %d chamada(s), quer 1 (só a mensagem válida)", len(chamadas))
	}
}

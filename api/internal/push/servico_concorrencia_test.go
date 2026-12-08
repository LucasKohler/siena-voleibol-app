package push_test

// Regressão defensiva do achado Web Push 2: duas ativações concorrentes para a
// mesma instalação, ou para o mesmo endpoint em instalações diferentes, não
// podem terminar com duas linhas ativas nem devolver o erro de unicidade dos
// índices parciais. A outra instalação do titular precisa continuar ativa e com
// a mesma revisão. A serialização por instalação também precisa reconhecer o
// mesmo UUID grafado com caixa diferente: o PostgreSQL compara installation_id
// como uuid, então a chave de coordenação não pode depender do texto bruto.
//
// A corrida é reproduzida no PostgreSQL descartável sem exigir que as duas
// transações cheguem ao INSERT ao mesmo tempo: um gatilho de teste segura cada
// INSERT antes da aplicação dos índices e a fixture libera a barreira quando as
// duas transações aparecem ou quando um prazo curto termina. A espera limitada
// permite que uma produção que serializa a ativação antes do INSERT conclua a
// primeira operação; nesse caso a segunda fica no bloqueio anterior e chega ao
// gatilho já liberado. As duas operações devem terminar com sucesso e deixar uma
// única inscrição ativa.

import (
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

const (
	chaveDaBarreiraDePush = 783214

	// esperaPelaSegundaAtivacao limita a espera conjunta: uma produção que
	// serializa antes do INSERT nunca terá as duas transações no gatilho.
	esperaPelaSegundaAtivacao = 3 * time.Second
	intervaloDaBarreira       = 10 * time.Millisecond
)

type alvoDaBarreiraDePush struct {
	Endpoint   string
	Instalacao string
}

// montarBarreiraDeInscricoes cria a barreira no banco do teste. Cada linha de
// alvos associa o endpoint ou a instalação que identifica a transação a um slot
// distinto; o gatilho só entra em espera quando o INSERT casa com um alvo.
func montarBarreiraDeInscricoes(t *testing.T, pool *pgxpool.Pool, alvos []alvoDaBarreiraDePush) {
	t.Helper()

	ctx := t.Context()
	if _, err := pool.Exec(ctx, `
CREATE TABLE push_test_barreira (
  endpoint text UNIQUE,
  installation_id uuid UNIQUE,
  slot integer NOT NULL UNIQUE,
  liberado boolean NOT NULL DEFAULT false
)`); err != nil {
		t.Fatalf("criar a barreira de inscrições: %v", err)
	}
	if _, err := pool.Exec(ctx, `
CREATE FUNCTION push_test_barreira_fn() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_slot integer;
  v_liberado boolean := false;
BEGIN
  SELECT slot INTO v_slot
  FROM push_test_barreira
  WHERE (endpoint IS NOT NULL AND endpoint = NEW.endpoint)
     OR (installation_id IS NOT NULL AND installation_id = NEW.installation_id)
  LIMIT 1;

  IF v_slot IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM pg_advisory_xact_lock(783214, v_slot);

  FOR i IN 1..2000 LOOP
    SELECT liberado INTO v_liberado
    FROM push_test_barreira
    WHERE slot = v_slot;
    EXIT WHEN v_liberado;
    PERFORM pg_sleep(0.005);
  END LOOP;

  IF NOT v_liberado THEN
    RAISE EXCEPTION 'barreira de inscrição concorrente não liberada';
  END IF;
  RETURN NEW;
END;
$$`); err != nil {
		t.Fatalf("criar a função da barreira de inscrições: %v", err)
	}
	if _, err := pool.Exec(ctx, `
CREATE TRIGGER push_test_barreira_antes_do_insert
BEFORE INSERT ON push_subscriptions
FOR EACH ROW EXECUTE FUNCTION push_test_barreira_fn()`); err != nil {
		t.Fatalf("criar o gatilho da barreira de inscrições: %v", err)
	}

	for i, alvo := range alvos {
		if _, err := pool.Exec(ctx, `
INSERT INTO push_test_barreira (endpoint, installation_id, slot)
VALUES (NULLIF($1, ''), NULLIF($2, '')::uuid, $3)`,
			alvo.Endpoint, alvo.Instalacao, i+1); err != nil {
			t.Fatalf("registrar o alvo %d da barreira: %v", i+1, err)
		}
	}
}

// liberarBarreiraDeInscricoes espera as duas transações segurarem o advisory
// lock do próprio slot e então libera o gatilho. O advisory lock é visível em
// pg_locks mesmo antes do commit, ao contrário de uma linha auxiliar escrita na
// mesma transação.
//
// A espera é limitada no tempo: se a produção serializar a ativação antes do
// INSERT, a segunda transação fica bloqueada antes do gatilho e só uma aparece.
// Nesse caso a fixture libera a primeira depois do prazo curto, em vez de
// travar; a segunda chega ao gatilho já liberado e também conclui. O caminho
// concorrente continua esperando as duas, para a corrida não depender do
// escalonamento do sistema.
func liberarBarreiraDeInscricoes(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()

	ctx := t.Context()
	prazo := time.Now().Add(esperaPelaSegundaAtivacao)
	bloqueadas := 0
	for {
		err := pool.QueryRow(ctx, `
SELECT count(DISTINCT locks.objid::integer)
FROM pg_locks locks
WHERE locks.locktype = 'advisory'
  AND locks.classid::integer = $1
  AND locks.objsubid = 2
  AND locks.granted
  AND locks.objid::integer IN (1, 2)
  AND locks.database = (
    SELECT oid FROM pg_database WHERE datname = current_database()
  )`, chaveDaBarreiraDePush).Scan(&bloqueadas)
		if err != nil {
			t.Fatalf("consultar a barreira de inscrições: %v", err)
		}
		if bloqueadas == 2 || time.Now().After(prazo) {
			break
		}
		time.Sleep(intervaloDaBarreira)
	}
	if bloqueadas == 0 {
		t.Fatalf("nenhuma ativação alcançou a barreira de inscrições")
	}
	if _, err := pool.Exec(ctx, `UPDATE push_test_barreira SET liberado = true`); err != nil {
		t.Fatalf("liberar a barreira de inscrições: %v", err)
	}
}

// aguardarAtivacoesConcorrentes espera as duas operações com prazo, para uma
// coordenação quebrada não prender o teste até o limite global.
func aguardarAtivacoesConcorrentes(t *testing.T, espera *sync.WaitGroup) {
	t.Helper()

	concluidas := make(chan struct{})
	go func() {
		espera.Wait()
		close(concluidas)
	}()

	select {
	case <-concluidas:
	case <-time.After(30 * time.Second):
		t.Fatal("as ativações concorrentes não terminaram no prazo")
	}
}

// criarEnvelopeDeInscricao prepara chaves válidas para o serviço. O endpoint é
// sintético e não é resolvido por Inscrever; só a allowlist é conferida.
func criarEnvelopeDeInscricao(t *testing.T, endpoint string) push.Destino {
	t.Helper()

	p256dh, auth := chavesDeInscricaoDeTeste(t)
	return push.Destino{Endpoint: endpoint, P256DH: p256dh, Auth: auth}
}

func exigirOutraInstalacaoPreservada(t *testing.T, pool *pgxpool.Pool, inscricaoID string, revisao int) {
	t.Helper()

	depois := consultarInscricaoPush(t, pool, inscricaoID)
	if depois.Status != "active" {
		t.Errorf("a outra instalação ficou %q; querer active", depois.Status)
	}
	if depois.Revision != revisao {
		t.Errorf("a revisão da outra instalação mudou: %d -> %d", revisao, depois.Revision)
	}
}

func TestServicoInscreverConcorrenteMantemUmaUnicaInscricaoAtiva(t *testing.T) {
	t.Run("mesma instalação", func(t *testing.T) {
		// O PostgreSQL compara installation_id como uuid, mas a chave de
		// coordenação anterior ao INSERT não pode depender do texto bruto: o
		// mesmo UUID precisa serializar igual quando escrito igual ou com as
		// letras A-F em caixa diferente.
		instalacaoFixa := "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d"
		casos := []struct {
			nome        string
			instalacaoA string
			instalacaoB string
		}{
			{"UUID escrito igual", instalacaoFixa, instalacaoFixa},
			{"UUID em caixa diferente", instalacaoFixa, "A1B2C3D4-E5F6-4A7B-8C9D-0E1F2A3B4C5D"},
		}

		for _, caso := range casos {
			t.Run(caso.nome, func(t *testing.T) {
				a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))
				titular := criarTitularPush(t, a.pool,
					"push.concorrencia.instalacao."+novoUUIDDeTeste(t)+"@siena.invalid", "athlete", "active")

				// Outra instalação do mesmo titular fica fora da corrida e deve ser
				// preservada, inclusive a geração já preparada para a fila.
				outraInstalacao := novoUUIDDeTeste(t)
				outroDestino := criarEnvelopeDeInscricao(t, endpointPushDeTeste(t))
				if err := a.servico.Inscrever(t.Context(), titular, outraInstalacao, "vinculo-outra",
					outroDestino, false); err != nil {
					t.Fatalf("preparar a outra instalação: %v", err)
				}
				var outraInscricao string
				var outraRevisao int
				if err := a.pool.QueryRow(t.Context(), `
SELECT id::text, revision
FROM push_subscriptions
WHERE installation_id = $1::uuid AND status = 'active'`,
					outraInstalacao).Scan(&outraInscricao, &outraRevisao); err != nil {
					t.Fatalf("consultar a outra instalação: %v", err)
				}

				endpointA := endpointPushDeTeste(t)
				endpointB := endpointPushDeTeste(t)
				destinoA := criarEnvelopeDeInscricao(t, endpointA)
				destinoB := criarEnvelopeDeInscricao(t, endpointB)
				montarBarreiraDeInscricoes(t, a.pool, []alvoDaBarreiraDePush{
					{Endpoint: endpointA},
					{Endpoint: endpointB},
				})

				ctx := t.Context()
				erros := make([]error, 2)
				var espera sync.WaitGroup
				largada := make(chan struct{})
				espera.Add(2)
				go func() {
					defer espera.Done()
					<-largada
					erros[0] = a.servico.Inscrever(ctx, titular, caso.instalacaoA, "", destinoA, false)
				}()
				go func() {
					defer espera.Done()
					<-largada
					erros[1] = a.servico.Inscrever(ctx, titular, caso.instalacaoB, "", destinoB, false)
				}()
				close(largada)
				liberarBarreiraDeInscricoes(t, a.pool)
				aguardarAtivacoesConcorrentes(t, &espera)

				if erros[0] != nil {
					t.Errorf("primeira ativação concorrente devolveu erro interno: %v", erros[0])
				}
				if erros[1] != nil {
					t.Errorf("segunda ativação concorrente devolveu erro interno: %v", erros[1])
				}

				var ativas int
				var revisaoAtiva int
				if err := a.pool.QueryRow(t.Context(), `
SELECT count(*), COALESCE(max(revision), 0)
FROM push_subscriptions
WHERE installation_id = $1::uuid AND status = 'active'`,
					caso.instalacaoA).Scan(&ativas, &revisaoAtiva); err != nil {
					t.Fatalf("consultar a instalação da corrida: %v", err)
				}
				if ativas != 1 {
					t.Errorf("a instalação da corrida ficou com %d inscrições ativas; querer 1", ativas)
				}
				if revisaoAtiva <= 0 {
					t.Errorf("a inscrição ativa da corrida ficou com revision = %d; querer positiva", revisaoAtiva)
				}
				var titularAtivo string
				if err := a.pool.QueryRow(t.Context(), `
SELECT user_id::text
FROM push_subscriptions
WHERE installation_id = $1::uuid AND status = 'active'`,
					caso.instalacaoA).Scan(&titularAtivo); err != nil {
					t.Fatalf("consultar o titular ativo da instalação da corrida: %v", err)
				}
				if titularAtivo != titular {
					t.Errorf("o titular ativo da instalação da corrida = %s; querer %s", titularAtivo, titular)
				}
				exigirOutraInstalacaoPreservada(t, a.pool, outraInscricao, outraRevisao)
			})
		}
	})

	t.Run("mesmo endpoint", func(t *testing.T) {
		a := novoAmbienteDeServico(t, configuracaoDeTeste(t, "fcm.googleapis.com"))
		titular := criarTitularPush(t, a.pool,
			"push.concorrencia.endpoint."+novoUUIDDeTeste(t)+"@siena.invalid", "athlete", "active")

		outraInstalacao := novoUUIDDeTeste(t)
		outroDestino := criarEnvelopeDeInscricao(t, endpointPushDeTeste(t))
		if err := a.servico.Inscrever(t.Context(), titular, outraInstalacao, "vinculo-outra",
			outroDestino, false); err != nil {
			t.Fatalf("preparar a outra instalação: %v", err)
		}
		var outraInscricao string
		var outraRevisao int
		if err := a.pool.QueryRow(t.Context(), `
SELECT id::text, revision
FROM push_subscriptions
WHERE installation_id = $1::uuid AND status = 'active'`,
			outraInstalacao).Scan(&outraInscricao, &outraRevisao); err != nil {
			t.Fatalf("consultar a outra instalação: %v", err)
		}

		endpointDaCorrida := endpointPushDeTeste(t)
		destino := criarEnvelopeDeInscricao(t, endpointDaCorrida)
		instalacaoA := novoUUIDDeTeste(t)
		instalacaoB := novoUUIDDeTeste(t)
		montarBarreiraDeInscricoes(t, a.pool, []alvoDaBarreiraDePush{
			{Instalacao: instalacaoA},
			{Instalacao: instalacaoB},
		})

		ctx := t.Context()
		erros := make([]error, 2)
		var espera sync.WaitGroup
		largada := make(chan struct{})
		espera.Add(2)
		go func() {
			defer espera.Done()
			<-largada
			erros[0] = a.servico.Inscrever(ctx, titular, instalacaoA, "", destino, false)
		}()
		go func() {
			defer espera.Done()
			<-largada
			erros[1] = a.servico.Inscrever(ctx, titular, instalacaoB, "", destino, false)
		}()
		close(largada)
		liberarBarreiraDeInscricoes(t, a.pool)
		aguardarAtivacoesConcorrentes(t, &espera)

		if erros[0] != nil {
			t.Errorf("primeira ativação concorrente devolveu erro interno: %v", erros[0])
		}
		if erros[1] != nil {
			t.Errorf("segunda ativação concorrente devolveu erro interno: %v", erros[1])
		}

		var ativas int
		var revisaoAtiva int
		if err := a.pool.QueryRow(t.Context(), `
SELECT count(*), COALESCE(max(revision), 0)
FROM push_subscriptions
WHERE endpoint = $1 AND status = 'active'`,
			endpointDaCorrida).Scan(&ativas, &revisaoAtiva); err != nil {
			t.Fatalf("consultar o endpoint da corrida: %v", err)
		}
		if ativas != 1 {
			t.Errorf("o endpoint da corrida ficou com %d inscrições ativas; querer 1", ativas)
		}
		if revisaoAtiva <= 0 {
			t.Errorf("a inscrição ativa da corrida ficou com revision = %d; querer positiva", revisaoAtiva)
		}

		var ativasNasDuasInstalacoes int
		if err := a.pool.QueryRow(t.Context(), `
SELECT count(*)
FROM push_subscriptions
WHERE status = 'active' AND installation_id IN ($1::uuid, $2::uuid)`,
			instalacaoA, instalacaoB).Scan(&ativasNasDuasInstalacoes); err != nil {
			t.Fatalf("consultar as instalações da corrida: %v", err)
		}
		if ativasNasDuasInstalacoes != 1 {
			t.Errorf("as duas instalações da corrida ficaram com %d inscrições ativas; querer 1",
				ativasNasDuasInstalacoes)
		}
		var titularAtivo string
		if err := a.pool.QueryRow(t.Context(), `
SELECT user_id::text
FROM push_subscriptions
WHERE endpoint = $1 AND status = 'active'`,
			endpointDaCorrida).Scan(&titularAtivo); err != nil {
			t.Fatalf("consultar o titular ativo do endpoint da corrida: %v", err)
		}
		if titularAtivo != titular {
			t.Errorf("o titular ativo do endpoint da corrida = %s; querer %s", titularAtivo, titular)
		}
		exigirOutraInstalacaoPreservada(t, a.pool, outraInscricao, outraRevisao)
	})
}

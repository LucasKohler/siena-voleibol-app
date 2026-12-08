package cadastro_test

// Testes defensivos do achado de API 3 da revisão de autenticacao-e-onboarding:
// a releitura autenticada usada no reenvio de A05 precisa ler o estado da conta
// em uma única consulta, condicionada ao identificador e à versão de sessão já
// confirmados. Uma versão diferente ou uma conta ausente devolve pgx.ErrNoRows,
// que o fluxo HTTP traduz em 401 em vez de 500.
//
// O teste compila antes da implementação porque conversa com o serviço por uma
// interface declarada aqui e só exige o contrato em tempo de execução.
//
// Todo o estado é sintético e isolado no banco descartável do dbtest.

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
)

// leitorDoEstadoDaConta é o contrato mínimo esperado do serviço de cadastro
// para a releitura autenticada do reenvio. A asserção de interface abaixo é a
// única referência ao método, então o arquivo compila mesmo antes de a
// assinatura nova existir.
type leitorDoEstadoDaConta interface {
	EstadoDaConta(ctx context.Context, usuarioID string, versaoDaSessao int) (cadastro.Confirmacao, error)
}

func TestEstadoDaContaExigeIdentificadorEVersaoConfirmados(t *testing.T) {
	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)

	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}

	servico := cadastro.NovoServico(pool)
	leitor, ok := any(servico).(leitorDoEstadoDaConta)
	if !ok {
		t.Fatalf("cadastro.Servico.EstadoDaConta deve aceitar (ctx context.Context, usuarioID string, versaoDaSessao int) e devolver (cadastro.Confirmacao, error)")
	}

	usuarioID := criarContaParaEstadoDaConta(t, pool)

	// A versão confirmada e o identificador corretos devolvem o estado atual.
	estado, err := leitor.EstadoDaConta(t.Context(), usuarioID, 1)
	if err != nil {
		t.Fatalf("ler o estado com identificador e versão confirmados: %v", err)
	}
	if estado.UsuarioID != usuarioID {
		t.Errorf("user_id = %q, quer %q", estado.UsuarioID, usuarioID)
	}
	if estado.Papel != "athlete" {
		t.Errorf("role = %q, quer athlete", estado.Papel)
	}
	if estado.Status != "pending_approval" {
		t.Errorf("status = %q, quer pending_approval", estado.Status)
	}
	if estado.Revisao != 1 {
		t.Errorf("revision = %d, quer 1", estado.Revisao)
	}
	if estado.VersaoDaSessao != 1 {
		t.Errorf("session_version = %d, quer 1", estado.VersaoDaSessao)
	}

	// A leitura devolve os campos da mesma consulta: uma decisão que muda
	// apenas papel/status/revisão aparece no retorno sem trocar a versão.
	if _, err := pool.Exec(t.Context(), `
UPDATE users
SET status = 'active', revision = revision + 1
WHERE id = $1::uuid`, usuarioID); err != nil {
		t.Fatalf("atualizar o estado sintético da conta: %v", err)
	}
	estado, err = leitor.EstadoDaConta(t.Context(), usuarioID, 1)
	if err != nil {
		t.Fatalf("reler o estado atualizado com a mesma versão: %v", err)
	}
	if estado.Status != "active" || estado.Revisao != 2 || estado.VersaoDaSessao != 1 {
		t.Errorf("estado relido = %+v, quer active/revisão 2/versão 1", estado)
	}

	// Versão diferente da confirmada não autoriza a leitura: o chamador
	// distingue a sessão revogada pelo pgx.ErrNoRows.
	if _, err := leitor.EstadoDaConta(t.Context(), usuarioID, 2); !errors.Is(err, pgx.ErrNoRows) {
		t.Errorf("versão divergente devolveu erro %v, quer pgx.ErrNoRows", err)
	}

	// Conta ausente segue o mesmo contrato, sem erro de banco cru.
	contaAusente := "00000000-0000-0000-0000-000000000000"
	if _, err := leitor.EstadoDaConta(t.Context(), contaAusente, 1); !errors.Is(err, pgx.ErrNoRows) {
		t.Errorf("conta ausente devolveu erro %v, quer pgx.ErrNoRows", err)
	}

	// Depois de uma revogação real, a versão antiga deixa de ler e a nova
	// versão continua lendo a mesma conta.
	if _, err := pool.Exec(t.Context(), `
UPDATE users
SET session_version = session_version + 1
WHERE id = $1::uuid`, usuarioID); err != nil {
		t.Fatalf("avançar a versão sintética da conta: %v", err)
	}
	if _, err := leitor.EstadoDaConta(t.Context(), usuarioID, 1); !errors.Is(err, pgx.ErrNoRows) {
		t.Errorf("versão anterior à revogação devolveu erro %v, quer pgx.ErrNoRows", err)
	}
	estado, err = leitor.EstadoDaConta(t.Context(), usuarioID, 2)
	if err != nil {
		t.Fatalf("ler o estado com a versão nova: %v", err)
	}
	if estado.UsuarioID != usuarioID || estado.VersaoDaSessao != 2 {
		t.Errorf("estado da versão nova = %+v, quer a mesma conta na versão 2", estado)
	}
}

func criarContaParaEstadoDaConta(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()

	var usuarioID string
	err := pool.QueryRow(t.Context(), `
INSERT INTO users (email, password_hash, role, status)
VALUES ('atleta.estado.da.conta@siena.invalid', 'hash-sintetico-de-teste', 'athlete', 'pending_approval')
RETURNING id::text`).Scan(&usuarioID)
	if err != nil {
		t.Fatalf("criar a conta sintética da releitura: %v", err)
	}
	return usuarioID
}

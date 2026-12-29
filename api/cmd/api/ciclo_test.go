package main

// Passagem leve × rotina diária (D3) e as tarefas de fundo ligadas ao banco
// real, com o armazenamento de arquivos simulado fora do ar.

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

type cicloDeTeste struct {
	dependencias  dependenciasDoCiclo
	pedidosAoS3   atomic.Int64
	limpezas      atomic.Int64
	erroDaLimpeza error
}

func novoCicloDeTeste(t *testing.T) *cicloDeTeste {
	t.Helper()

	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações: %v", err)
	}

	c := &cicloDeTeste{}
	s3 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		c.pedidosAoS3.Add(1)
		w.WriteHeader(http.StatusForbidden)
	}))
	t.Cleanup(s3.Close)
	armazenamento, err := financeiro.NovoArmazenamento(financeiro.ConfiguracaoS3{
		Endpoint: s3.URL, Bucket: financeiro.BucketDosComprovantes,
		ChaveAcesso: "acesso-sintetico", ChaveSecreta: "sintetica",
	})
	if err != nil {
		t.Fatalf("montar o armazenamento simulado: %v", err)
	}
	c.dependencias = dependenciasDoCiclo{
		pool:          pool,
		armazenamento: armazenamento,
		limparSessoes: func(context.Context) (int, error) { c.limpezas.Add(1); return 0, c.erroDaLimpeza },
		log:           slog.New(slog.NewJSONHandler(io.Discard, nil)),
	}
	return c
}

func (c *cicloDeTeste) criarEtapaAberta(t *testing.T, prazo time.Time) string {
	t.Helper()
	var id string
	if err := c.dependencias.pool.QueryRow(t.Context(), `
INSERT INTO league_stages (category_id, league_name, title, starts_at, location,
                           availability_deadline_at, publication_forecast_at)
VALUES ('fem_base', 'Liga', 'Etapa', $1::timestamptz + interval '2 days', 'Ginásio',
        $1, $1::timestamptz + interval '1 day')
RETURNING id::text`, prazo).Scan(&id); err != nil {
		t.Fatalf("criar a etapa: %v", err)
	}
	return id
}

func (c *cicloDeTeste) estadoDaEtapa(t *testing.T, id string) (estado string, revisao int) {
	t.Helper()
	if err := c.dependencias.pool.QueryRow(t.Context(),
		`SELECT status, revision FROM league_stages WHERE id = $1::uuid`, id).Scan(&estado, &revisao); err != nil {
		t.Fatalf("ler a etapa: %v", err)
	}
	return estado, revisao
}

func TestPassagemLeveNaoTocaNoArmazenamentoNemNasSessoes(t *testing.T) {
	c := novoCicloDeTeste(t)
	c.criarEtapaAberta(t, time.Now().Add(-time.Minute))

	resumo, err := executarCicloGlobal(t.Context(), c.dependencias, time.Now, false, false)
	if err != nil {
		t.Fatalf("passagem leve: %v", err)
	}
	if resumo.EtapasEncerradas != 1 {
		t.Errorf("etapas encerradas = %d, quer 1", resumo.EtapasEncerradas)
	}
	if c.pedidosAoS3.Load() != 0 || c.limpezas.Load() != 0 {
		t.Errorf("passagem leve fez %d pedidos ao S3 e %d limpezas; quer zero", c.pedidosAoS3.Load(), c.limpezas.Load())
	}
}

func TestRotinaDiariaIsolaAFalhaDoArmazenamento(t *testing.T) {
	c := novoCicloDeTeste(t)
	c.criarEtapaAberta(t, time.Now().Add(-time.Minute))

	resumo, err := executarCicloGlobal(t.Context(), c.dependencias, time.Now, false, true)
	if err != nil {
		t.Fatalf("a falha do armazenamento contou como erro da passagem: %v", err)
	}
	if resumo.falhaDaGuarda == nil || c.pedidosAoS3.Load() == 0 {
		t.Errorf("falha da guarda = %v com %d pedidos; quer a falha registrada", resumo.falhaDaGuarda, c.pedidosAoS3.Load())
	}
	if resumo.EtapasEncerradas != 1 || c.limpezas.Load() != 1 {
		t.Errorf("etapas = %d, limpezas = %d; quer 1 e 1", resumo.EtapasEncerradas, c.limpezas.Load())
	}

	c.erroDaLimpeza = context.DeadlineExceeded
	if _, err := executarCicloGlobal(t.Context(), c.dependencias, time.Now, false, true); err == nil {
		t.Error("a falha da limpeza de sessões é de banco e devia voltar no erro")
	}
}

// O caminho inteiro sobre o banco real: o prazo é cumprido na hora, sem ninguém
// chamar a API, e uma etapa antecipada vale assim que a gravação avisa.
func TestTarefasDeFundoEncerramEtapaNoPrazo(t *testing.T) {
	c := novoCicloDeTeste(t)
	c.dependencias.armazenamento = nil
	perto := c.criarEtapaAberta(t, time.Now().Add(2*time.Second))
	longe := c.criarEtapaAberta(t, time.Now().Add(48*time.Hour))

	ctx, parar := context.WithCancel(t.Context())
	sinalizar, _, encerrou := iniciarTarefasDeFundo(ctx, c.dependencias)
	defer func() { parar(); <-encerrou }()

	exigirEncerrada := func(id string) {
		t.Helper()
		limite := time.Now().Add(7 * time.Second)
		for {
			estado, revisao := c.estadoDaEtapa(t, id)
			if estado == "closed_waiting_list" {
				if revisao != 2 {
					t.Errorf("revisão = %d, quer 2", revisao)
				}
				return
			}
			if time.Now().After(limite) {
				t.Fatalf("a etapa continua %q depois do prazo", estado)
			}
			time.Sleep(50 * time.Millisecond)
		}
	}
	exigirEncerrada(perto)
	if estado, _ := c.estadoDaEtapa(t, longe); estado != "open_availability" {
		t.Fatalf("a etapa distante está %q", estado)
	}

	if _, err := c.dependencias.pool.Exec(t.Context(), `
UPDATE league_stages SET availability_deadline_at = now() + interval '1 second' WHERE id = $1::uuid`, longe); err != nil {
		t.Fatalf("antecipar o prazo: %v", err)
	}
	sinalizar()
	exigirEncerrada(longe)
}

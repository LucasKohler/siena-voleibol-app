package treinos

// Testes determinísticos da resposta do atleta (Change 4, tarefa 2.3).
//
// O Router não injeta relógio no serviço de treinos; o único ponto de tempo
// controlável hoje é o parâmetro `agora` de montarDetalheDoAtleta. Ele permite
// exercitar o último segundo aberto e o instante exato de fechamento em
// America/Sao_Paulo sem depender do relógio da máquina. A gravação em si é
// coberta pelo HTTP em api/internal/httpapi/treinos_resposta_test.go, com
// fixtures relativas ao relógio real.
//
// O fechamento é estrito: `agora < início − 3h` mantém a resposta aberta e
// `agora == início − 3h` já a encerra. O prazo devolvido é sempre o início da
// sessão menos três horas, no mesmo instante absoluto (o DTO serializa em UTC).

import (
	"database/sql"
	"testing"
	"time"
)

const atletaDoTesteDeResposta = "00000000-0000-4000-8000-00000000a7a7"

func TestMontarDetalheDoAtletaFechaEmInicioMenosTresHoras(t *testing.T) {
	inicio := time.Date(2026, time.December, 10, 19, 30, 0, 0, fusoDoClube)
	sessao := Sessao{
		ID:        "00000000-0000-4000-8000-0000000000aa",
		Categoria: "fem_base",
		Inicio:    inicio,
	}
	presencas := []linhaDePresenca{{
		AtletaID: atletaDoTesteDeResposta,
		Nome:     "Atleta do Teste",
		Posicao:  "Levantadora",
		Estado:   "going",
		Revisao:  1,
	}}

	prazoEsperado := time.Date(2026, time.December, 10, 16, 30, 0, 0, fusoDoClube)

	// 16h29min59s em São Paulo: o último instante aceito pela regra.
	ultimoInstanteAberto := time.Date(2026, time.December, 10, 16, 29, 59, 0, fusoDoClube)
	aberto := montarDetalheDoAtleta(sessao, presencas, atletaDoTesteDeResposta, ultimoInstanteAberto)
	if !aberto.RespostaAberta {
		t.Errorf("resposta_aberta às 16:29:59 = false, quer true (início 19:30)")
	}
	if !aberto.PrazoResposta.Equal(prazoEsperado) {
		t.Errorf("prazo às 16:29:59 = %s, quer %s",
			aberto.PrazoResposta.Format(time.RFC3339), prazoEsperado.Format(time.RFC3339))
	}
	if !aberto.PrazoResposta.Equal(inicio.Add(-3 * time.Hour)) {
		t.Errorf("prazo = %s, quer início − 3h (%s)",
			aberto.PrazoResposta.Format(time.RFC3339),
			inicio.Add(-3*time.Hour).Format(time.RFC3339))
	}

	// 16h30 exatas: o prazo já fechou e a resposta válida continua projetada.
	fechado := montarDetalheDoAtleta(sessao, presencas, atletaDoTesteDeResposta, prazoEsperado)
	if fechado.RespostaAberta {
		t.Errorf("resposta_aberta às 16:30 = true, quer false")
	}
	if fechado.Resposta.Estado != "going" || fechado.Resposta.Revisao != 1 {
		t.Errorf("resposta no fechamento = %+v, quer going com revisão 1", fechado.Resposta)
	}
	if fechado.Totais != (Totais{Going: 1, Absent: 0, Pending: 0, Total: 1}) {
		t.Errorf("totais no fechamento = %+v, quer 1/0/0/1", fechado.Totais)
	}
}

func TestRespostaDoTitularTraduzMotivosDaAplicacao(t *testing.T) {
	// O banco guarda os rótulos em inglês, mas o contrato HTTP é estável em
	// português: trabalho, estudos, saude, viagem, lesao e outro.
	casos := []struct {
		banco string
		api   string
	}{
		{"work", "trabalho"},
		{"studies", "estudos"},
		{"health", "saude"},
		{"travel", "viagem"},
		{"injury", "lesao"},
		{"other", "outro"},
	}

	for _, caso := range casos {
		t.Run(caso.api, func(t *testing.T) {
			resposta := respostaDoTitular(linhaDePresenca{
				Estado:     "absent",
				Motivo:     sql.NullString{String: caso.banco, Valid: true},
				Observacao: sql.NullString{String: "Consulta médica", Valid: true},
				Revisao:    7,
			})
			if resposta.Estado != "absent" || resposta.Revisao != 7 {
				t.Errorf("resposta = %+v, quer absent com revisão 7", resposta)
			}
			if resposta.Motivo == nil || *resposta.Motivo != caso.api {
				t.Errorf("motivo = %v, quer %q (banco %q)", resposta.Motivo, caso.api, caso.banco)
			}
			if resposta.Observacao == nil || *resposta.Observacao != "Consulta médica" {
				t.Errorf("observacao = %v, quer Consulta médica", resposta.Observacao)
			}
		})
	}

	t.Run("estado sem ausência não carrega justificativa", func(t *testing.T) {
		// Defensivo: mesmo que uma linha antiga trouxesse motivo, a projeção de
		// going/pending não pode expor justificativa.
		for _, estado := range []string{"going", "pending"} {
			resposta := respostaDoTitular(linhaDePresenca{
				Estado:     estado,
				Motivo:     sql.NullString{String: "work", Valid: true},
				Observacao: sql.NullString{String: "Texto antigo", Valid: true},
				Revisao:    3,
			})
			if resposta.Motivo != nil || resposta.Observacao != nil {
				t.Errorf("resposta %q expôs justificativa: %+v", estado, resposta)
			}
		}
	})
}

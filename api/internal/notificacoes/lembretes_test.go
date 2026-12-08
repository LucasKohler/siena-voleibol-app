package notificacoes_test

// Testes do lado de A21 dos lembretes de treino (Change 4, tarefa 5.1; D4).
//
// O executor de 5.2 publica, para cada atleta pendente, um aviso por sessão e
// fase com chave estável "<treino>:<fase>". Aqui se congela o que o publicador
// já garante para esse formato: as fases 24h e 5h do mesmo treino são eventos
// distintos, a repetição da mesma fase não duplica o aviso e a categoria e o
// recurso do treino chegam ao destino da central.
//
// O SQL do teste só prepara a conta e observa o resultado; nenhum símbolo novo
// é exigido além do contrato público de notificacoes.Publicar.

import (
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
)

func TestPublicarLembretesDeTreinoPorSessaoEFase(t *testing.T) {
	pool := bancoDaPublicacao(t)
	atleta := criarContaDaPublicacao(t, pool, "lembretes.publicacao@siena.invalid")
	const treino = "5c9f1e0a-7b2d-4a6c-9d10-8f3b2a1c0d4e"

	publicar := func(tipo, chave, titulo string) {
		t.Helper()
		aviso := notificacoes.NovoAviso{
			DestinatarioID: atleta,
			CategoriaID:    textoOpcional("fem_base"),
			Tipo:           tipo,
			ChaveEvento:    chave,
			RecursoID:      textoOpcional(treino),
			Titulo:         titulo,
			Corpo:          "Treino de quinta às 19h30. Confirme sua presença.",
		}
		if err := notificacoes.Publicar(t.Context(), pool, aviso); err != nil {
			t.Fatalf("publicar o lembrete %q: %v", tipo, err)
		}
	}

	publicar("training_reminder_24h", treino+":24h", "Treino amanhã")
	publicar("training_reminder_5h", treino+":5h", "Treino em 5 horas")

	// Cada fase tem o próprio aviso, ainda que o recurso seja o mesmo treino.
	for _, caso := range []struct {
		tipo, chave, titulo string
	}{
		{"training_reminder_24h", treino + ":24h", "Treino amanhã"},
		{"training_reminder_5h", treino + ":5h", "Treino em 5 horas"},
	} {
		aviso := lerAvisoPublicado(t, pool, atleta, caso.tipo, caso.chave)
		if aviso.Titulo != caso.titulo {
			t.Errorf("título de %q = %q, quer %q", caso.chave, aviso.Titulo, caso.titulo)
		}
		if !aviso.Categoria.Valid || aviso.Categoria.String != "fem_base" {
			t.Errorf("categoria de %q = %v, quer fem_base", caso.chave, aviso.Categoria)
		}
		if !aviso.Recurso.Valid || aviso.Recurso.String != treino {
			t.Errorf("recurso de %q = %v, quer o ID do treino", caso.chave, aviso.Recurso)
		}
	}

	// Repetir uma fase já publicada, inclusive com outro conteúdo, preserva o
	// aviso original: é a mesma garantia que o ciclo usa na retomada.
	publicar("training_reminder_24h", treino+":24h", "Treino amanhã (repetido)")
	if total := contarAvisosDoEvento(t, pool, atleta, "training_reminder_24h", treino+":24h"); total != 1 {
		t.Errorf("avisos de 24h após a repetição = %d, quer 1", total)
	}
	if original := lerAvisoPublicado(t, pool, atleta, "training_reminder_24h", treino+":24h"); original.Titulo != "Treino amanhã" {
		t.Errorf("título após a repetição = %q, quer o original", original.Titulo)
	}

	if total := contarAvisosDaPublicacao(t, pool); total != 2 {
		t.Errorf("avisos no banco = %d, quer 2 (uma fase de cada)", total)
	}
}

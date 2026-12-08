package cadastro_test

// TestConfirmacaoInicializaFichaDoAtleta cobre a conclusão de um novo cadastro
// (D4 e Migration Plan): o telefone de contato nasce copiado do identificador
// de login, a revisão da ficha começa em 1 e as preferências de push começam
// desligadas. O identificador de login não é alterado pela ficha.

import (
	"database/sql"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/dbtest"
)

func TestConfirmacaoInicializaFichaDoAtleta(t *testing.T) {
	t.Run("Cadastro por telefone copia o contato", func(t *testing.T) {
		pool := abrirBancoDoCadastro(t)
		telefone := "+5511999990001"

		confirmacao := confirmarCadastro(t, cadastro.NovoServico(pool), cadastro.Rascunho{
			Etapa:            cadastro.EtapaCategoria,
			Telefone:         telefone,
			Nome:             "Atleta Por Telefone",
			Nascimento:       "2004-03-10",
			PosicaoPrincipal: "Ponteiro",
			HashDaSenha:      "hash-sintetico-de-teste",
		}, "hash-do-rascunho-telefone")

		ficha := lerFichaDoCadastro(t, pool, confirmacao.UsuarioID)
		if !ficha.Contato.Valid || ficha.Contato.String != telefone {
			t.Errorf("contact_phone = %q (nulável=%t); esperado %q copiado do login", ficha.Contato.String, ficha.Contato.Valid, telefone)
		}
		if !ficha.TelefoneDaConta.Valid || ficha.TelefoneDaConta.String != telefone {
			t.Errorf("users.phone = %q; esperado %q preservado", ficha.TelefoneDaConta.String, telefone)
		}
		exigirPreferenciasIniciais(t, ficha)
	})

	t.Run("Cadastro por e-mail mantém o contato vazio", func(t *testing.T) {
		pool := abrirBancoDoCadastro(t)

		confirmacao := confirmarCadastro(t, cadastro.NovoServico(pool), cadastro.Rascunho{
			Etapa:            cadastro.EtapaCategoria,
			Email:            "atleta.por.email@siena.invalid",
			Nome:             "Atleta Por E-mail",
			Nascimento:       "2006-07-22",
			PosicaoPrincipal: "Central",
			HashDaSenha:      "hash-sintetico-de-teste",
		}, "hash-do-rascunho-email")

		ficha := lerFichaDoCadastro(t, pool, confirmacao.UsuarioID)
		if ficha.Contato.Valid {
			t.Errorf("contact_phone = %q; esperado nulo sem telefone no cadastro", ficha.Contato.String)
		}
		if ficha.TelefoneDaConta.Valid {
			t.Errorf("users.phone = %q; esperado nulo na conta por e-mail", ficha.TelefoneDaConta.String)
		}
		exigirPreferenciasIniciais(t, ficha)
	})

	t.Run("Cadastro com e-mail e telefone usa o telefone como contato", func(t *testing.T) {
		pool := abrirBancoDoCadastro(t)
		telefone := "+5511977776666"

		confirmacao := confirmarCadastro(t, cadastro.NovoServico(pool), cadastro.Rascunho{
			Etapa:                cadastro.EtapaCategoria,
			Identificador:        "atleta.dois.contatos@siena.invalid",
			SegundoIdentificador: telefone,
			Email:                "atleta.dois.contatos@siena.invalid",
			Telefone:             telefone,
			Nome:                 "Atleta Com Dois Contatos",
			Nascimento:           "2003-11-05",
			PosicaoPrincipal:     "Líbero",
			HashDaSenha:          "hash-sintetico-de-teste",
		}, "hash-do-rascunho-dois-contatos")

		ficha := lerFichaDoCadastro(t, pool, confirmacao.UsuarioID)
		if !ficha.Contato.Valid || ficha.Contato.String != telefone {
			t.Errorf("contact_phone = %q; esperado %q, o telefone da conta", ficha.Contato.String, telefone)
		}
		if !ficha.TelefoneDaConta.Valid || ficha.TelefoneDaConta.String != telefone {
			t.Errorf("users.phone = %q; esperado %q preservado", ficha.TelefoneDaConta.String, telefone)
		}
		exigirPreferenciasIniciais(t, ficha)
	})
}

func abrirBancoDoCadastro(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool, err := db.Abrir(t.Context(), dbtest.New(t))
	if err != nil {
		t.Fatalf("abrir o banco de teste: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := db.MigrarSubir(t.Context(), pool); err != nil {
		t.Fatalf("aplicar as migrações no banco de teste: %v", err)
	}
	return pool
}

func confirmarCadastro(t *testing.T, servico *cadastro.Servico, rascunho cadastro.Rascunho, hashDoRascunho string) cadastro.Confirmacao {
	t.Helper()
	confirmacao, err := servico.Confirmar(t.Context(), rascunho, "masc_comp", hashDoRascunho)
	if err != nil {
		t.Fatalf("confirmar o cadastro: %v", err)
	}
	if !confirmacao.Criado {
		t.Fatalf("a primeira confirmação não foi marcada como criada: %+v", confirmacao)
	}
	return confirmacao
}

type fichaDoCadastro struct {
	Contato               sql.NullString
	Revisao               int
	LembreteDeTreino      bool
	AvisosDeLigaECobranca bool
	TelefoneDaConta       sql.NullString
}

func lerFichaDoCadastro(t *testing.T, pool *pgxpool.Pool, usuarioID string) fichaDoCadastro {
	t.Helper()
	var ficha fichaDoCadastro
	err := pool.QueryRow(t.Context(), `
SELECT p.contact_phone,
       p.profile_revision,
       p.push_training_reminders,
       p.push_league_and_billing,
       u.phone
FROM athlete_profiles p
JOIN users u ON u.id = p.user_id
WHERE p.user_id = $1::uuid`, usuarioID).Scan(
		&ficha.Contato,
		&ficha.Revisao,
		&ficha.LembreteDeTreino,
		&ficha.AvisosDeLigaECobranca,
		&ficha.TelefoneDaConta,
	)
	if err != nil {
		t.Fatalf("ler a ficha inicial do cadastro: %v", err)
	}
	return ficha
}

func exigirPreferenciasIniciais(t *testing.T, ficha fichaDoCadastro) {
	t.Helper()
	if ficha.Revisao != 1 {
		t.Errorf("profile_revision = %d; esperada 1 na primeira versão da ficha", ficha.Revisao)
	}
	if ficha.LembreteDeTreino || ficha.AvisosDeLigaECobranca {
		t.Errorf("preferências iniciais = treino:%t liga/cobrança:%t; esperadas ambas falsas",
			ficha.LembreteDeTreino, ficha.AvisosDeLigaECobranca)
	}
}

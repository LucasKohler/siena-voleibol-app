package autenticacao_test

// Testes da normalização de telefone exportada para o contato do perfil (A22):
// a regra de login continua a mesma, mas os espaços externos são aparados antes
// da validação. Todo valor é sintético.

import (
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
)

func TestNormalizarTelefoneAparaEspacosExternos(t *testing.T) {
	casos := []struct {
		nome    string
		entrada string
		quer    string
	}{
		{"formatação brasileira sem espaços externos", "(51) 99812-4407", "+5551998124407"},
		{"formatação brasileira com espaços externos", "  (51) 99812-4407  ", "+5551998124407"},
		{"prefixo internacional com espaço antes do mais", " +55 51 99812-4407 ", "+5551998124407"},
		{"E.164 já normalizado com tabulações externas", "\t+5551998124407\n", "+5551998124407"},
		{"espaços externos ao redor do DDD e número", "\t(51) 99812-4407\t", "+5551998124407"},
		{"somente espaços", "   \t\n ", ""},
		{"vazio", "", ""},
		{"letras continuam inválidas", " (51) 99812-440a ", ""},
		{"DDD iniciado por zero continua inválido", " 05199812440 ", ""},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			if obtido := autenticacao.NormalizarTelefone(caso.entrada); obtido != caso.quer {
				t.Errorf("NormalizarTelefone(%q) = %q, quer %q", caso.entrada, obtido, caso.quer)
			}
		})
	}
}

func TestNormalizarIdentificadorMantemAsRegrasDoLogin(t *testing.T) {
	casos := []struct {
		nome    string
		entrada string
		quer    string
	}{
		{"telefone com espaços externos", "  (51) 99812-4407  ", "+5551998124407"},
		{"telefone internacional com espaço antes do mais", " +55 51 99812-4407 ", "+5551998124407"},
		{"e-mail com espaços externos", "  Atleta@Siena.Invalid  ", "atleta@siena.invalid"},
		{"telefone inválido", "  (51) 99812 44a  ", ""},
		{"identificador vazio", "   ", ""},
	}
	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			if obtido := autenticacao.NormalizarIdentificador(caso.entrada); obtido != caso.quer {
				t.Errorf("NormalizarIdentificador(%q) = %q, quer %q", caso.entrada, obtido, caso.quer)
			}
		})
	}
}

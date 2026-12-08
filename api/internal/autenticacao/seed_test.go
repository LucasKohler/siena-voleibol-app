package autenticacao_test

// Testes do requisito "Seed do primeiro administrador" (spec
// gestao-de-cadastros) e da decisão D5 que ficam no módulo de autenticação: a
// operação `api seed admin` de 7.2 reutiliza a normalização de identidade, a
// política de senha e o mesmo hash Argon2id do login. Este arquivo fixa esse
// contrato com os símbolos públicos já existentes, para compilar antes do
// subcomando existir; o gate funcional da tarefa é o teste de api/cmd/api.
//
// As credenciais abaixo são sintéticas; nenhum dado real é usado.

import (
	"strings"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
)

const senhaDoSeedSintetica = "Siena@2026"

// TestIdentidadeDoSeedEhNormalizadaComoNoLogin cobre o formato canônico que o
// seed grava em users e que a reexecução e o conflito de identidade comparam.
// A mesma função atende o login, então a conta criada entra pelo valor digitado.
func TestIdentidadeDoSeedEhNormalizadaComoNoLogin(t *testing.T) {
	casos := []struct {
		nome     string
		entrada  string
		esperado string
	}{
		{
			nome:     "e-mail com maiúsculas e espaços",
			entrada:  "  Seed.Admin@Siena.Invalid  ",
			esperado: "seed.admin@siena.invalid",
		},
		{
			nome:     "e-mail já canônico",
			entrada:  "seed.admin@siena.invalid",
			esperado: "seed.admin@siena.invalid",
		},
		{
			nome:     "telefone no formato brasileiro da A02",
			entrada:  "(51) 99812-4407",
			esperado: "+5551998124407",
		},
		{
			nome:     "telefone com código do país e espaços",
			entrada:  "+55 (51) 99812-4407",
			esperado: "+5551998124407",
		},
		{
			nome:     "telefone só com dígitos",
			entrada:  "51998124407",
			esperado: "+5551998124407",
		},
		{
			nome:     "identificador vazio",
			entrada:  "   ",
			esperado: "",
		},
		{
			nome:     "e-mail com nome de exibição",
			entrada:  "Admin <seed.admin@siena.invalid>",
			esperado: "",
		},
		{
			nome:     "texto sem sintaxe de e-mail nem de telefone",
			entrada:  "admin-sem-arroba",
			esperado: "",
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			normalizado := autenticacao.NormalizarIdentificador(caso.entrada)
			if normalizado != caso.esperado {
				t.Fatalf("NormalizarIdentificador(%q) = %q, quer %q", caso.entrada, normalizado, caso.esperado)
			}
			if normalizado == "" {
				return
			}
			// A forma gravada é estável: normalizar de novo não muda o valor que
			// a reexecução e o conflito comparam.
			if repetido := autenticacao.NormalizarIdentificador(normalizado); repetido != normalizado {
				t.Errorf("a normalização não é idempotente: %q -> %q", normalizado, repetido)
			}
		})
	}
}

// TestSenhaDoSeedAplicaPoliticaDoLogin garante que o seed aplique a mesma
// política de A03/A20: a senha do administrador inicial precisa dos quatro
// critérios e uma senha fraca não pode ser aceita.
func TestSenhaDoSeedAplicaPoliticaDoLogin(t *testing.T) {
	if faltando := autenticacao.ValidarSenha(senhaDoSeedSintetica); len(faltando) != 0 {
		t.Fatalf("ValidarSenha(%q) = %v, quer nenhum critério faltando", senhaDoSeedSintetica, faltando)
	}

	casos := []struct {
		nome  string
		senha string
	}{
		{"vazia", ""},
		{"curta", "Siena@20"},
		{"sem maiúscula", "siena@2026"},
		{"sem número", "Siena@abc"},
		{"sem símbolo", "Siena2026x"},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			if faltando := autenticacao.ValidarSenha(caso.senha); len(faltando) == 0 {
				t.Errorf("a política do login aceitou a senha fraca %q", caso.senha)
			}
		})
	}
}

// TestHashDoSeedConferePelaOperacaoDoLogin fixa o formato Argon2id que o seed
// grava e a conferência usada pelo login, sem reescrever a senha em claro.
func TestHashDoSeedConferePelaOperacaoDoLogin(t *testing.T) {
	hash, err := autenticacao.GerarHashDeSenha(senhaDoSeedSintetica)
	if err != nil {
		t.Fatalf("gerar o hash da senha sintética do seed: %v", err)
	}
	if !strings.HasPrefix(hash, "$argon2id$") {
		t.Errorf("hash = %q, quer o PHC Argon2id do login", hash)
	}
	if strings.Contains(hash, senhaDoSeedSintetica) {
		t.Errorf("o hash do seed contém a senha em claro: %q", hash)
	}
	if !autenticacao.ConferirSenha(senhaDoSeedSintetica, hash) {
		t.Error("o hash gravado pelo seed não confere com a senha fornecida")
	}
	if autenticacao.ConferirSenha("Siena@2027", hash) {
		t.Error("o hash gravado pelo seed aceitou uma senha diferente")
	}
}

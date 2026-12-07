package autenticacao_test

// Testes do requisito "Credenciais locais e política de senha" (spec
// autenticacao, cenário "Critério de senha não atendido") e de D1: a mesma
// política vale para A03 e A20 e o servidor guarda somente o hash Argon2id.
//
// O contrato mínimo usado aqui e esperado de 4.2 no pacote autenticacao é:
//
//   - type CriterioDeSenha string, com as constantes
//     CriterioComprimento = "comprimento", CriterioMaiuscula = "maiuscula",
//     CriterioNumero = "numero" e CriterioSimbolo = "simbolo";
//   - ValidarSenha(senha string) []CriterioDeSenha devolve os critérios não
//     atendidos na ordem comprimento, maiuscula, numero, simbolo, e um slice
//     vazio quando a senha atende à política (pelo menos nove caracteres, uma
//     letra maiúscula, um número e um símbolo);
//   - GerarHashDeSenha(senha string) (string, error) devolve o hash Argon2id
//     em formato PHC ($argon2id$v=19$m=...,t=...,p=...$salt$hash), com salt
//     aleatório por chamada e sem guardar a senha em claro; a política é
//     validada separadamente (ValidarSenha), então gerar o hash não a aplica;
//   - ConferirSenha(senha, hash string) bool informa se a senha corresponde ao
//     hash armazenado e é falso para hash vazio ou malformado.
//
// As senhas abaixo são sintéticas; nenhum dado real é usado.

import (
	"slices"
	"strings"
	"testing"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
)

const senhaSintetica = "Siena@2026"

func TestPoliticaDeSenha(t *testing.T) {
	casos := []struct {
		nome     string
		senha    string
		faltando []autenticacao.CriterioDeSenha
	}{
		{
			nome:  "atende aos quatro critérios",
			senha: senhaSintetica,
		},
		{
			nome:  "atende no limite mínimo de nove caracteres",
			senha: "Siena@202",
		},
		{
			nome:     "menos de nove caracteres",
			senha:    "Siena@20",
			faltando: []autenticacao.CriterioDeSenha{autenticacao.CriterioComprimento},
		},
		{
			nome:     "sem letra maiúscula",
			senha:    "siena@2026",
			faltando: []autenticacao.CriterioDeSenha{autenticacao.CriterioMaiuscula},
		},
		{
			nome:     "sem número",
			senha:    "Siena@abc",
			faltando: []autenticacao.CriterioDeSenha{autenticacao.CriterioNumero},
		},
		{
			nome:     "sem símbolo",
			senha:    "Siena2026x",
			faltando: []autenticacao.CriterioDeSenha{autenticacao.CriterioSimbolo},
		},
		{
			nome:  "todos os critérios faltando",
			senha: "siena",
			faltando: []autenticacao.CriterioDeSenha{
				autenticacao.CriterioComprimento,
				autenticacao.CriterioMaiuscula,
				autenticacao.CriterioNumero,
				autenticacao.CriterioSimbolo,
			},
		},
	}

	for _, caso := range casos {
		t.Run(caso.nome, func(t *testing.T) {
			faltando := autenticacao.ValidarSenha(caso.senha)
			if !slices.Equal(faltando, caso.faltando) {
				t.Errorf("ValidarSenha(%q) = %v, quer %v", caso.senha, faltando, caso.faltando)
			}
		})
	}
}

func TestHashDeSenha(t *testing.T) {
	hash, err := autenticacao.GerarHashDeSenha(senhaSintetica)
	if err != nil {
		t.Fatalf("gerar o hash da senha sintética: %v", err)
	}
	if hash == "" {
		t.Fatal("o hash gerado veio vazio")
	}
	if strings.Contains(hash, senhaSintetica) {
		t.Errorf("o hash contém a senha em claro: %q", hash)
	}

	partes := strings.Split(hash, "$")
	if len(partes) != 6 || partes[1] != "argon2id" || partes[2] != "v=19" {
		t.Fatalf("hash = %q, quer o formato PHC do Argon2id ($argon2id$v=19$...)", hash)
	}
	for _, parametro := range []string{"m=", "t=", "p="} {
		if !strings.Contains(partes[3], parametro) {
			t.Errorf("parâmetros do Argon2id = %q, quer conter %q", partes[3], parametro)
		}
	}
	if partes[4] == "" || partes[5] == "" {
		t.Errorf("hash = %q, quer salt e resumo não vazios", hash)
	}

	outroHash, err := autenticacao.GerarHashDeSenha(senhaSintetica)
	if err != nil {
		t.Fatalf("gerar um segundo hash da mesma senha: %v", err)
	}
	if outroHash == hash {
		t.Error("duas gerações da mesma senha devolveram o mesmo hash; o salt deve ser aleatório por senha")
	}

	conferencias := []struct {
		nome  string
		senha string
		hash  string
		quer  bool
	}{
		{"senha correta", senhaSintetica, hash, true},
		{"senha correta no segundo hash", senhaSintetica, outroHash, true},
		{"senha incorreta", "Siena@2027", hash, false},
		{"senha vazia", "", hash, false},
		{"hash vazio", senhaSintetica, "", false},
		{"hash fora do formato", senhaSintetica, "hash-sintetico-de-teste", false},
		{"hash truncado", senhaSintetica, "$argon2id$v=19$m=65536,t=3,p=2$salt", false},
	}
	for _, caso := range conferencias {
		t.Run(caso.nome, func(t *testing.T) {
			if conferida := autenticacao.ConferirSenha(caso.senha, caso.hash); conferida != caso.quer {
				t.Errorf("ConferirSenha(%q, %q) = %v, quer %v", caso.senha, caso.hash, conferida, caso.quer)
			}
		})
	}
}

// TestHashNaoAplicaPoliticaDeSenha garante a separação usada por A03/A20:
// validar é uma decisão explícita; gerar o hash de uma senha antiga (fora dos
// critérios atuais) continua possível para não travar contas existentes.
func TestHashNaoAplicaPoliticaDeSenha(t *testing.T) {
	const senhaAntiga = "Siena@20" // oito caracteres: falha só no comprimento

	if faltando := autenticacao.ValidarSenha(senhaAntiga); !slices.Equal(faltando, []autenticacao.CriterioDeSenha{autenticacao.CriterioComprimento}) {
		t.Fatalf("ValidarSenha(%q) = %v, quer só o critério de comprimento", senhaAntiga, faltando)
	}

	hash, err := autenticacao.GerarHashDeSenha(senhaAntiga)
	if err != nil {
		t.Fatalf("gerar o hash de uma senha fora da política atual: %v", err)
	}
	if !autenticacao.ConferirSenha(senhaAntiga, hash) {
		t.Error("o hash gerado não confere com a senha que o originou")
	}
}

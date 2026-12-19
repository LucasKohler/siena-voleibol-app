package clube

import (
	"encoding/json"
	"testing"
)

// TestProjecoesDoClubeTemCamposInstitucionaisEIndicadores confere os
// campos aditivos do diretório e das fichas sem banco: dados
// institucionais, indicadores opcionais e ausência de ano de nascimento.
func TestProjecoesDoClubeTemCamposInstitucionaisEIndicadores(t *testing.T) {
	if cidadeDoClube != "Porto Alegre" || anoFundacaoClube != 2000 {
		t.Fatalf("constantes do clube = %q/%d, quer Porto Alegre/2000", cidadeDoClube, anoFundacaoClube)
	}

	bruto, err := json.Marshal(Lista{
		Categoria:         Categoria{ID: "masc_comp", Nome: "Masculino Competição"},
		Atletas:           []Atleta{},
		Comissao:          []Comissao{},
		TotalMembrosClube: 12,
		Cidade:            cidadeDoClube,
		AnoFundacao:       anoFundacaoClube,
	})
	if err != nil {
		t.Fatalf("serializar a lista do Clube: %v", err)
	}
	var lista map[string]json.RawMessage
	if err := json.Unmarshal(bruto, &lista); err != nil {
		t.Fatalf("ler os campos da lista: %v", err)
	}
	for _, campo := range []string{"total_membros_clube", "cidade", "ano_fundacao"} {
		if _, ok := lista[campo]; !ok {
			t.Errorf("a lista não trouxe %q: %s", campo, bruto)
		}
	}

	ano := 2024
	frequencia := 75
	ficha, err := json.Marshal(FichaDoAtleta{
		ID:                          "id-sintetico",
		Nome:                        "Atleta",
		Categoria:                   Categoria{ID: "masc_comp", Nome: "Masculino Competição"},
		PosicaoPrincipal:            "Levantadora",
		DiaDoNascimento:             14,
		MesDoNascimento:             3,
		TemWhatsapp:                 true,
		FrequenciaTreinosPercentual: &frequencia,
		TotalConvocacoes:            2,
		AnoEntrada:                  &ano,
	})
	if err != nil {
		t.Fatalf("serializar a ficha do atleta: %v", err)
	}
	var campos map[string]json.RawMessage
	if err := json.Unmarshal(ficha, &campos); err != nil {
		t.Fatalf("ler os campos da ficha do atleta: %v", err)
	}
	if string(campos["frequencia_treinos_percentual"]) != "75" ||
		string(campos["total_convocacoes"]) != "2" ||
		string(campos["ano_entrada"]) != "2024" {
		t.Errorf("indicadores da ficha = %s, quer 75/2/2024", ficha)
	}
	if _, ok := campos["birth_year"]; ok {
		t.Errorf("a ficha expôs ano de nascimento: %s", ficha)
	}

	semTreinos, err := json.Marshal(FichaDoAtleta{
		ID:               "id-sintetico",
		Nome:             "Atleta sem treinos",
		Categoria:        Categoria{ID: "masc_comp", Nome: "Masculino Competição"},
		PosicaoPrincipal: "Levantadora",
		AnoEntrada:       &ano,
	})
	if err != nil {
		t.Fatalf("serializar a ficha sem treinos: %v", err)
	}
	if !json.Valid(semTreinos) {
		t.Fatalf("ficha sem treinos inválida: %s", semTreinos)
	}
	var semTreinosCampos map[string]json.RawMessage
	if err := json.Unmarshal(semTreinos, &semTreinosCampos); err != nil {
		t.Fatalf("ler a ficha sem treinos: %v", err)
	}
	if string(semTreinosCampos["frequencia_treinos_percentual"]) != "null" ||
		string(semTreinosCampos["total_convocacoes"]) != "0" {
		t.Errorf("ficha sem treinos = %s, quer frequência null e convocações 0", semTreinos)
	}

	comissao, err := json.Marshal(FichaDaComissao{
		ID:         "id-comissao",
		Nome:       "Técnica",
		Categoria:  Categoria{ID: "fem_comp", Nome: "Feminino Competição"},
		Funcao:     "Técnica",
		AnoEntrada: &ano,
	})
	if err != nil {
		t.Fatalf("serializar a ficha da comissão: %v", err)
	}
	var camposComissao map[string]json.RawMessage
	if err := json.Unmarshal(comissao, &camposComissao); err != nil {
		t.Fatalf("ler a ficha da comissão: %v", err)
	}
	if string(camposComissao["ano_entrada"]) != "2024" {
		t.Errorf("ano_entrada da comissão = %s, quer 2024", camposComissao["ano_entrada"])
	}
}

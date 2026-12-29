package httpapi

import (
	"net/http"
	"time"
)

// caminhoDoSono fica fora de /api/ de propósito: o site e o Worker só repassam
// /api/, então a rota é visível apenas para quem hospeda o processo.
const caminhoDoSono = "GET /interno/sono"

// ComDespertar expõe até quando a API pode ser desligada sem atrasar lembrete,
// push ou rotina diária. despertar devolve false com trabalho em andamento. nil
// — ou a opção ausente — deixa a rota inexistente.
func ComDespertar(despertar func() (time.Time, bool)) OpcaoDoRoteador {
	return func(opcoes *opcoesDoRoteador) {
		opcoes.despertar = despertar
	}
}

type respostaDoSono struct {
	Ocupada  bool       `json:"ocupada"`
	AcordaEm *time.Time `json:"acorda_em,omitempty"`
}

// consultarSono responde da memória, sem tocar no banco.
func consultarSono(despertar func() (time.Time, bool)) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		em, livre := despertar()
		if !livre {
			escreverJSON(w, http.StatusOK, respostaDoSono{Ocupada: true})
			return
		}
		em = em.UTC()
		escreverJSON(w, http.StatusOK, respostaDoSono{AcordaEm: &em})
	}
}

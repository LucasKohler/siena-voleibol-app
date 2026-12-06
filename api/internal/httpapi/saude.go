package httpapi

import (
	"context"
	"net/http"
	"time"
)

const prazoDeProntidao = 2 * time.Second

func saude(w http.ResponseWriter, _ *http.Request) {
	escreverJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func prontidao(pronto func(context.Context) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancelar := context.WithTimeout(r.Context(), prazoDeProntidao)
		defer cancelar()
		if err := pronto(ctx); err != nil {
			EscreverErro(w, http.StatusServiceUnavailable, "not_ready", "serviço não está pronto")
			return
		}
		escreverJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	}
}

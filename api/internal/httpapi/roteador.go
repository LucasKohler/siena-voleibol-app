package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
)

// NovoRoteador monta as rotas da API com o formato de erro padronizado e os middlewares.
func NovoRoteador(log *slog.Logger, pronto func(context.Context) error) http.Handler {
	return ComMiddlewares(comErrosJSON(novoMux(pronto)), log)
}

// novoMux registra as rotas que não dependem de sessão. O roteador com sessão
// parte deste mesmo conjunto e acrescenta as rotas de autenticação.
func novoMux(pronto func(context.Context) error) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/healthz", saude)
	mux.HandleFunc("GET /api/readyz", prontidao(pronto))
	return mux
}

// comErrosJSON troca o texto puro do ServeMux nos 404 e 405 pelo erro JSON da API.
func comErrosJSON(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		interceptador := &interceptadorErros{ResponseWriter: w}
		next.ServeHTTP(interceptador, r)
		if !interceptador.suprimir {
			return
		}
		switch interceptador.status {
		case http.StatusNotFound:
			interceptador.reescrever(http.StatusNotFound, "not_found", "recurso não encontrado")
		case http.StatusMethodNotAllowed:
			interceptador.reescrever(http.StatusMethodNotAllowed, "method_not_allowed", "método não permitido")
		}
	})
}

type interceptadorErros struct {
	http.ResponseWriter
	status   int
	suprimir bool
}

func (i *interceptadorErros) Unwrap() http.ResponseWriter {
	return i.ResponseWriter
}

func (i *interceptadorErros) WriteHeader(status int) {
	if i.status != 0 {
		return
	}
	i.status = status
	// Só o 404/405 em texto puro do ServeMux é trocado; um handler que já
	// responde em JSON (ex.: recurso de domínio não encontrado) passa direto.
	jaJSON := strings.HasPrefix(i.Header().Get("Content-Type"), "application/json")
	if !jaJSON && (status == http.StatusNotFound || status == http.StatusMethodNotAllowed) {
		i.suprimir = true
		return
	}
	i.ResponseWriter.WriteHeader(status)
}

func (i *interceptadorErros) Write(b []byte) (int, error) {
	if i.suprimir {
		return len(b), nil
	}
	if i.status == 0 {
		i.status = http.StatusOK
	}
	return i.ResponseWriter.Write(b)
}

func (i *interceptadorErros) reescrever(status int, code, message string) {
	i.Header().Del("Content-Type")
	i.Header().Del("X-Content-Type-Options")
	i.Header().Del("Content-Length")
	EscreverErro(i.ResponseWriter, status, code, message)
}

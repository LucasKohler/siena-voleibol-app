package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"log/slog"
	"net/http"
	"strconv"
	"time"
)

type chaveContexto int

const chaveRequestID chaveContexto = iota

// ComMiddlewares encadeia request id, log e recover, nesta ordem.
func ComMiddlewares(h http.Handler, log *slog.Logger) http.Handler {
	if log == nil {
		log = slog.Default()
	}
	return comRequestID(comLog(comRecover(h, log), log))
}

func comRequestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get("X-Request-Id")
		if id == "" {
			id = novoRequestID()
		}
		w.Header().Set("X-Request-Id", id)
		ctx := context.WithValue(r.Context(), chaveRequestID, id)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func comLog(next http.Handler, log *slog.Logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		inicio := time.Now()
		registro := &registradorStatus{ResponseWriter: w}
		next.ServeHTTP(registro, r)
		log.LogAttrs(r.Context(), slog.LevelInfo, "requisição",
			slog.String("metodo", r.Method),
			slog.String("caminho", r.URL.Path),
			slog.Int("status", registro.statusResposta()),
			slog.Duration("duracao", time.Since(inicio)),
			slog.String("request_id", requestIDDoContexto(r.Context())),
		)
	})
}

func comRecover(next http.Handler, log *slog.Logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		escrita := &registradorEscrita{ResponseWriter: w}
		defer func() {
			panico := recover()
			if panico == nil {
				return
			}
			// http.ErrAbortHandler é sinal de aborto proposital: o servidor
			// cuida dele, então precisa continuar propagando.
			if panico == http.ErrAbortHandler {
				panic(http.ErrAbortHandler)
			}
			log.ErrorContext(r.Context(), "pânico em handler", "panico", panico)
			// Se a resposta já começou, anexar o JSON de erro corromperia o corpo.
			if escrita.escreveu {
				return
			}
			EscreverErro(w, http.StatusInternalServerError, "internal", "erro interno")
		}()
		next.ServeHTTP(escrita, r)
	})
}

// registradorEscrita marca se o handler já começou a responder, para o
// comRecover não anexar o JSON de erro a um corpo já iniciado.
type registradorEscrita struct {
	http.ResponseWriter
	escreveu bool
}

func (r *registradorEscrita) WriteHeader(status int) {
	r.escreveu = true
	r.ResponseWriter.WriteHeader(status)
}

func (r *registradorEscrita) Write(b []byte) (int, error) {
	r.escreveu = true
	return r.ResponseWriter.Write(b)
}

// FlushError marca a resposta como iniciada: um Flush já envia o status 200.
func (r *registradorEscrita) FlushError() error {
	r.escreveu = true
	return http.NewResponseController(r.ResponseWriter).Flush()
}

func (r *registradorEscrita) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}

type registradorStatus struct {
	http.ResponseWriter
	status int
}

func (r *registradorStatus) WriteHeader(status int) {
	if r.status != 0 {
		return
	}
	r.status = status
	r.ResponseWriter.WriteHeader(status)
}

func (r *registradorStatus) Write(b []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	return r.ResponseWriter.Write(b)
}

func (r *registradorStatus) FlushError() error {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	return http.NewResponseController(r.ResponseWriter).Flush()
}

func (r *registradorStatus) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}

func (r *registradorStatus) statusResposta() int {
	if r.status == 0 {
		return http.StatusOK
	}
	return r.status
}

func requestIDDoContexto(ctx context.Context) string {
	id, _ := ctx.Value(chaveRequestID).(string)
	return id
}

func novoRequestID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	return hex.EncodeToString(b[:])
}

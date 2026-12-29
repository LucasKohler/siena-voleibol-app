package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSonoInformaQuandoAcordar(t *testing.T) {
	em := time.Date(2027, time.March, 2, 0, 1, 0, 0, time.FixedZone("-03", -3*60*60))
	for _, caso := range []struct {
		nome, quer string
		livre      bool
	}{
		{"livre", `{"ocupada":false,"acorda_em":"2027-03-02T03:01:00Z"}`, true},
		{"ocupada", `{"ocupada":true}`, false},
	} {
		t.Run(caso.nome, func(t *testing.T) {
			rec := httptest.NewRecorder()
			consultarSono(func() (time.Time, bool) { return em, caso.livre })(rec, httptest.NewRequest(http.MethodGet, "/interno/sono", nil))
			if corpo := strings.TrimSpace(rec.Body.String()); rec.Code != http.StatusOK || corpo != caso.quer {
				t.Fatalf("resposta = %d %s, quer %s", rec.Code, corpo, caso.quer)
			}
		})
	}
}

package httpapi

import "net/http"

// ComSinalDeGravacao liga o aviso ao agendador das tarefas de fundo: sinalizar
// é chamado depois de cada gravação concluída com status 2xx, porque ela pode
// ter criado um item na fila de push ou mudado o próximo instante devido. A
// função não pode bloquear. nil — ou a opção ausente — desliga o aviso.
func ComSinalDeGravacao(sinalizar func()) OpcaoDoRoteador {
	return func(opcoes *opcoesDoRoteador) {
		opcoes.sinalizarGravacao = sinalizar
	}
}

// comSinalDeGravacao avisa só depois que o handler termina, com a transação já
// confirmada. Leituras, pedidos rejeitados e pânicos não avisam.
func comSinalDeGravacao(proximo http.Handler, sinalizar func()) http.Handler {
	if sinalizar == nil {
		return proximo
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		registro := &registradorStatus{ResponseWriter: w}
		proximo.ServeHTTP(registro, r)
		switch r.Method {
		case http.MethodGet, http.MethodHead, http.MethodOptions:
			return
		}
		if status := registro.statusResposta(); status >= 200 && status < 300 {
			sinalizar()
		}
	})
}

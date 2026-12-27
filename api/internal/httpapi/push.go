package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"time"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

// Caminhos do canal Web Push. As leituras só devolvem disponibilidade e status;
// o endpoint e o material da inscrição nunca são projetados.
const (
	caminhoPushConfig       = "/api/push/config"
	caminhoPushSubscription = "/api/push/subscription"
	cabecalhoPushInstalacao = "X-Push-Installation"

	limiteDoCorpoDePush = 8 << 10
)

type chaveDoEstadoPush struct{}

// estadoPushDoContexto devolve o estado validado pelo ExigirAtletaDePush. A
// ausência indica que o handler foi montado fora da proteção esperada.
func estadoPushDoContexto(ctx context.Context) (autenticacao.Estado, bool) {
	estado, ok := ctx.Value(chaveDoEstadoPush{}).(autenticacao.Estado)
	return estado, ok
}

// ExigirAtletaDePush permite o atleta pendente durante o opt-in de A06 e o
// atleta ativo em A22. Coach, admin, conta recusada e sessão sem identidade são
// recusados antes de qualquer leitura ou gravação.
func ExigirAtletaDePush(sessoes *autenticacao.Sessoes, proximo http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")

		estado, autenticado, err := sessoes.Estado(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão")
			return
		}
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}
		if estado.Papel != "athlete" || (estado.Status != "active" && estado.Status != "pending_approval") {
			EscreverErro(w, http.StatusForbidden, "forbidden", "operação reservada ao atleta")
			return
		}

		ctx := context.WithValue(r.Context(), chaveDoEstadoPush{}, estado)
		proximo.ServeHTTP(w, r.WithContext(ctx))
	})
}

type respostaConfiguracaoPush struct {
	Disponivel   bool   `json:"available"`
	ChavePublica string `json:"public_key,omitempty"`
}

type respostaStatusPush struct {
	Inscrito bool `json:"subscribed"`
}

type pedidoDeInscricao struct {
	Endpoint string `json:"endpoint"`
	Keys     struct {
		P256DH string `json:"p256dh"`
		Auth   string `json:"auth"`
	} `json:"keys"`
	Approval *bool `json:"approval"`
}

// consultarConfiguracaoPush responde só a disponibilidade e a chave pública.
// Com o canal desligado, available=false e nenhuma informação de configuração
// é inventada.
func consultarConfiguracaoPush(servico *push.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		escreverJSON(w, http.StatusOK, respostaConfiguracaoPush{
			Disponivel:   servico.Habilitado(),
			ChavePublica: servico.ChavePublica(),
		})
	})
}

// consultarInscricaoPush informa se a instalação do cabeçalho tem inscrição
// ativa da conta da sessão. Outra conta ou instalação inexistente responde
// false sem revelar o titular.
func consultarInscricaoPush(servico *push.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, ok := estadoPushDoContexto(r.Context())
		if !ok {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a inscrição")
			return
		}
		instalacao, ok := instalacaoDoPedido(r)
		if !ok {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "instalação inválida")
			return
		}
		inscrito, err := servico.Inscrito(r.Context(), estado.UsuarioID, instalacao)
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a inscrição")
			return
		}
		escreverJSON(w, http.StatusOK, respostaStatusPush{Inscrito: inscrito})
	})
}

// inscreverPush grava ou reativa a inscrição da instalação para a conta da
// sessão. O endpoint é tratado como dado externo: allowlist exata, HTTPS, IP
// público e chaves válidas antes da transação.
func inscreverPush(servico *push.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, ok := estadoPushDoContexto(r.Context())
		if !ok {
			EscreverErro(w, http.StatusInternalServerError, "internal", "gravar a inscrição")
			return
		}
		if !servico.Habilitado() {
			EscreverErro(w, http.StatusServiceUnavailable, "push_unavailable", "canal de push indisponível")
			return
		}
		instalacao, ok := instalacaoDoPedido(r)
		if !ok {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "instalação inválida")
			return
		}

		var pedido pedidoDeInscricao
		corpo := http.MaxBytesReader(w, r.Body, limiteDoCorpoDePush)
		if err := json.NewDecoder(corpo).Decode(&pedido); err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
			return
		}
		if pedido.Approval == nil {
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_data", "inscrição incompleta")
			return
		}
		if err := push.ValidarDestinoPublico(r.Context(), pedido.Endpoint, servico.Provedores()); err != nil {
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_data", "endpoint de push inválido")
			return
		}
		if err := push.ValidarChavesDeInscricao(pedido.Keys.P256DH, pedido.Keys.Auth); err != nil {
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_data", "chaves da inscrição inválidas")
			return
		}

		destino := push.Destino{
			Endpoint: pedido.Endpoint,
			P256DH:   pedido.Keys.P256DH,
			Auth:     pedido.Keys.Auth,
		}
		if err := servico.InscreverComSessao(r.Context(), estado.UsuarioID, instalacao,
			vinculoDaSessao(r), hashDoTokenDaSessao(r), estado.VersaoDaSessao,
			destino, *pedido.Approval); err != nil {
			if errors.Is(err, push.ErrSessaoInvalida) {
				EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
				return
			}
			EscreverErro(w, http.StatusInternalServerError, "internal", "gravar a inscrição")
			return
		}
		escreverJSON(w, http.StatusOK, respostaStatusPush{Inscrito: true})
	})
}

// revogarPush desativa somente a inscrição da instalação da sessão. Repetir a
// operação responde 204 e não altera os outros dispositivos do titular.
func revogarPush(servico *push.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, ok := estadoPushDoContexto(r.Context())
		if !ok {
			EscreverErro(w, http.StatusInternalServerError, "internal", "revogar a inscrição")
			return
		}
		if !servico.Habilitado() {
			EscreverErro(w, http.StatusServiceUnavailable, "push_unavailable", "canal de push indisponível")
			return
		}
		instalacao, ok := instalacaoDoPedido(r)
		if !ok {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "instalação inválida")
			return
		}
		if err := servico.RevogarDaInstalacao(r.Context(), estado.UsuarioID, instalacao); err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "revogar a inscrição")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}

// instalacaoDoPedido exige o UUID opaco da instalação. O valor não é gravado em
// log nem repetido na resposta de erro.
func instalacaoDoPedido(r *http.Request) (string, bool) {
	valor := r.Header.Get(cabecalhoPushInstalacao)
	if !push.UUIDValido(valor) {
		return "", false
	}
	return valor, true
}

// OpcaoDoRoteador ajusta a montagem do roteador com sessão. As chamadas
// atuais de NovoRoteadorComSessao, sem opções, compilam sem mudança.
type OpcaoDoRoteador func(*opcoesDoRoteador)

type opcoesDoRoteador struct {
	transporteDePush push.Transporte
	// configuracaoS3 é a configuração S3 fixada pelo bootstrap via
	// ComConfiguracaoS3; nil significa "ler do ambiente na montagem",
	// como o serviço de push.
	configuracaoS3 *financeiro.ConfiguracaoS3
	// relogio é a fonte única de tempo dos serviços montados pelo roteador
	// que aceitam relógio (treinos, ligas, agenda e financeiro), fixada via
	// ComRelogio; nil vale o relógio de parede de cada serviço.
	relogio func() time.Time
	// sinalizarGravacao avisa o agendador depois de cada gravação concluída,
	// fixado via ComSinalDeGravacao; nil desliga o aviso.
	sinalizarGravacao func()
	// despertar responde a rota interna do sono, fixado via ComDespertar.
	despertar func() (time.Time, bool)
}

// ComTransporteDePush substitui somente o push.Transporte do serviço de push
// montado pelo roteador: mesmo pool, mesma configuração VAPID do ambiente e
// as mesmas revalidações reais em push.Servico.Enviar. A opção sozinha não
// habilita canal nenhum: sem o trio VAPID no ambiente, Enviar segue
// devolvendo ErrIndisponivel. ComTransporteDePush(nil) equivale a omitir a
// opção e usar o transporte VAPID real.
func ComTransporteDePush(transporte push.Transporte) OpcaoDoRoteador {
	return func(opcoes *opcoesDoRoteador) {
		opcoes.transporteDePush = transporte
	}
}

// ComRelogio alimenta treinos, ligas, agenda e financeiro com a mesma
// fonte de tempo na montagem do roteador. Serve à composição E2E
// descartável (binário dedicado): o relógio das sessões de autenticação
// continua o seu próprio, montado pelo chamador com o mesmo relógio.
// ComRelogio(nil) — ou a opção ausente — preserva o comportamento atual:
// cada serviço nasce com time.Now.
func ComRelogio(relogio func() time.Time) OpcaoDoRoteador {
	return func(opcoes *opcoesDoRoteador) {
		opcoes.relogio = relogio
	}
}

// novoServicoDePush monta o canal no momento em que o roteador é construído.
// Uma configuração parcial ou malformada deixa o canal desligado, sem derrubar
// as demais rotas; a API já recusou esse ambiente em config.Load no start.
func novoServicoDePush(sessoes *autenticacao.Sessoes) *push.Servico {
	return novoServicoDePushComTransporte(sessoes, nil)
}

func novoServicoDePushComTransporte(sessoes *autenticacao.Sessoes, transporte push.Transporte) *push.Servico {
	if configuracao, err := push.ConfiguracaoDoAmbiente(os.Getenv); err == nil {
		if servico, erro := push.NovoServico(sessoes.Pool(), configuracao, transporte); erro == nil {
			return servico
		}
	}
	servico, _ := push.NovoServico(sessoes.Pool(), push.Configuracao{}, nil)
	return servico
}

// NovoServicoDePush monta o mesmo canal do roteador para o ciclo de lembretes
// do processo. As duas instâncias compartilham o pool e a configuração lida do
// ambiente, sem estado mutável próprio.
func NovoServicoDePush(sessoes *autenticacao.Sessoes) *push.Servico {
	return novoServicoDePush(sessoes)
}

// vinculoDaSessao deriva o vínculo opaco usado no logout. O hash do token do
// cookie permite desativar só as inscrições registradas por esta sessão sem
// guardar o valor da credencial no banco.
func vinculoDaSessao(r *http.Request) string {
	cookie, err := r.Cookie(autenticacao.NomeDoCookie)
	if err != nil || cookie.Value == "" {
		return ""
	}
	resumo := sha256.Sum256([]byte(cookie.Value))
	return hex.EncodeToString(resumo[:])
}

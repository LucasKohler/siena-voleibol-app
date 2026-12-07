// Package autenticacao concentra as sessões, a identidade e as decisões de
// acesso do app: o cookie opaco e revogável do SCS, a proteção de origem das
// mutações e o estado da conta usado pelo Next.
package autenticacao

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/alexedwards/scs/pgxstore"
	"github.com/alexedwards/scs/v2"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	// NomeDoCookie é o nome do cookie de sessão definido no spec.
	NomeDoCookie = "siena_sessao"

	// chaveUsuario e chaveVersao são as únicas chaves gravadas na sessão: a
	// identidade da conta e a versão de sessão. Papel e status são lidos da
	// conta no banco a cada requisição protegida, para que recusa,
	// reclassificação administrativa e troca de senha valham imediatamente.
	chaveUsuario = "usuario_id"
	chaveVersao  = "sessao_versao"

	// duracaoDaSessao é a validade absoluta de uma sessão, renovada na rotação
	// do token (login, mudança de nível e conclusão do cadastro).
	duracaoDaSessao = 24 * time.Hour
)

// Estado é o que o Next precisa para decidir a etapa do usuário: identidade,
// papel e status administrativo da conta.
type Estado struct {
	UsuarioID string `json:"user_id"`
	Papel     string `json:"role"`
	Status    string `json:"status"`
}

// Sessoes guarda o gerenciador de sessões do SCS ligado ao pool PostgreSQL e à
// origem do app web, já no formato canônico do cabeçalho Origin. O relógio
// governa a janela e a pausa do limite de tentativas, com time.Now por padrão.
type Sessoes struct {
	gerenciador *scs.SessionManager
	pool        *pgxpool.Pool
	origem      string
	relogio     func() time.Time

	// google é a configuração validada da entrada com Google; nil mantém o
	// fluxo indisponível e preserva o login local.
	google *googleConfigurado
}

// OpcaoDeSessao ajusta o gerenciador de sessões na construção. Os testes usam
// o relógio controlável para exercitar o limite sem espera real.
type OpcaoDeSessao func(*Sessoes)

// ComRelogio troca a fonte de tempo do limite de tentativas. Serve aos testes
// determinísticos; em produção o padrão é time.Now.
func ComRelogio(agora func() time.Time) OpcaoDeSessao {
	return func(s *Sessoes) {
		if agora != nil {
			s.relogio = agora
		}
	}
}

// NovasSessoes monta o gerenciador de sessões sobre o pool e configura o cookie
// siena_sessao conforme D2/D4. origemWeb é a origem pública do app (ex.:
// "https://app.exemplo"); seguro liga o atributo Secure do cookie.
func NovasSessoes(pool *pgxpool.Pool, origemWeb string, seguro bool, opcoes ...OpcaoDeSessao) *Sessoes {
	gerenciador := scs.New()
	gerenciador.Store = pgxstore.New(pool)
	gerenciador.Lifetime = duracaoDaSessao
	// Guarda só o hash do token na tabela sessions: um vazamento do banco não
	// entrega sessões válidas.
	gerenciador.HashTokenInStore = true
	// Cookie de sessão do spec: HttpOnly, SameSite=Lax, Path=/ e Secure fora
	// de localhost. Sem Persist ele é de sessão do navegador; o logout revoga a
	// sessão no servidor e manda o navegador apagar o cookie.
	gerenciador.Cookie = scs.SessionCookie{
		Name:     NomeDoCookie,
		HttpOnly: true,
		Path:     "/",
		SameSite: http.SameSiteLaxMode,
		Secure:   seguro,
		Persist:  false,
	}
	// A falha de armazenamento acontece antes do handler: responde no formato
	// de erro da API e sem cache compartilhado, como as demais respostas de
	// autenticação.
	gerenciador.ErrorFunc = func(w http.ResponseWriter, _ *http.Request, _ error) {
		escreverErroInterno(w)
	}

	// A origem é guardada como o navegador serializa o cabeçalho Origin. Uma
	// configuração inválida não autoriza mutação nenhuma.
	origem, _, err := normalizarOrigem(origemWeb)
	if err != nil {
		origem = ""
	}
	sessoes := &Sessoes{gerenciador: gerenciador, pool: pool, origem: origem, relogio: time.Now}
	for _, opcao := range opcoes {
		if opcao != nil {
			opcao(sessoes)
		}
	}
	return sessoes
}

// Carregar carrega e salva a sessão do pedido (o LoadAndSave do SCS), inclusive
// emitindo o Set-Cookie quando a sessão muda.
func (s *Sessoes) Carregar(proximo http.Handler) http.Handler {
	return s.gerenciador.LoadAndSave(proximo)
}

// Promover grava a identidade e a versão da conta na sessão atual e renova o
// token, invalidando o anterior. É a mesma operação que o login e a conclusão
// do cadastro usam para trocar o nível da sessão. A rotação vem primeiro: o
// SCS pode persistir uma sessão marcada como Modified numa resposta de erro,
// então uma falha na rotação não pode deixar a identidade gravada.
func (s *Sessoes) Promover(ctx context.Context, usuarioID string, versao int) error {
	if usuarioID == "" {
		return errors.New("promover a sessão: identidade vazia")
	}
	if versao <= 0 {
		return errors.New("promover a sessão: versão de sessão inválida")
	}
	if err := s.gerenciador.RenewToken(ctx); err != nil {
		return fmt.Errorf("promover a sessão: renovar o token: %w", err)
	}
	s.gerenciador.Put(ctx, chaveUsuario, usuarioID)
	s.gerenciador.Put(ctx, chaveVersao, strconv.Itoa(versao))
	return nil
}

// Autenticado informa se o pedido tem uma sessão com identidade gravada. A
// validade da identidade (conta existente e versão atual) é do Estado.
func (s *Sessoes) Autenticado(ctx context.Context) bool {
	return s.gerenciador.GetString(ctx, chaveUsuario) != ""
}

// Encerrar revoga a sessão atual no servidor e manda o navegador apagar o
// cookie. As outras sessões da mesma conta seguem válidas.
func (s *Sessoes) Encerrar(ctx context.Context) error {
	if err := s.gerenciador.Destroy(ctx); err != nil {
		return fmt.Errorf("encerrar a sessão: %w", err)
	}
	return nil
}

// Estado devolve o estado da conta da sessão atual. O papel, o status e a
// versão são lidos do banco: uma versão anterior à gravada na sessão (recusa,
// reclassificação ou troca de senha) revoga a sessão na hora. O segundo retorno
// indica se há sessão válida.
func (s *Sessoes) Estado(ctx context.Context) (Estado, bool, error) {
	usuarioID := s.gerenciador.GetString(ctx, chaveUsuario)
	if usuarioID == "" {
		return Estado{}, false, nil
	}

	versaoDaSessao, err := strconv.Atoi(s.gerenciador.GetString(ctx, chaveVersao))
	if err != nil {
		// Sessão sem versão legível não autoriza nada.
		_ = s.gerenciador.Destroy(ctx)
		return Estado{}, false, nil
	}

	var (
		papel       string
		status      string
		versaoAtual int
	)
	err = s.pool.QueryRow(ctx, `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid`, usuarioID).Scan(&papel, &status, &versaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		_ = s.gerenciador.Destroy(ctx)
		return Estado{}, false, nil
	}
	if err != nil {
		return Estado{}, false, fmt.Errorf("consultar a conta da sessão: %w", err)
	}
	if versaoDaSessao != versaoAtual {
		_ = s.gerenciador.Destroy(ctx)
		return Estado{}, false, nil
	}

	return Estado{UsuarioID: usuarioID, Papel: papel, Status: status}, true, nil
}

// OrigemPermitida exige exatamente um cabeçalho Origin com o valor completo da
// origem web configurada, já na forma canônica em que o navegador o envia.
// Requisições sem Origin, com mais de um ou com valor divergente não passam;
// os métodos seguros seguem sem checagem.
func (s *Sessoes) OrigemPermitida(r *http.Request) bool {
	if metodoSeguro(r.Method) {
		return true
	}
	if s.origem == "" {
		return false
	}
	valores := r.Header.Values("Origin")
	return len(valores) == 1 && valores[0] == s.origem
}

func metodoSeguro(metodo string) bool {
	switch metodo {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	default:
		return false
	}
}

// escreverErroInterno responde no formato de erro da API para as falhas do
// armazenamento de sessão, que acontecem antes do handler.
func escreverErroInterno(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusInternalServerError)
	_, _ = w.Write([]byte("{\"error\":{\"code\":\"internal\",\"message\":\"erro interno\"}}\n"))
}

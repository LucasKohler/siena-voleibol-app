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

	// chaveCadastro guarda o rascunho de A03–A05 na mesma sessão opaca. O
	// conteúdo é JSON montado pelo módulo de cadastro, sem senha em claro.
	chaveCadastro = "cadastro_rascunho"

	// chaveRecibo guarda só o hash do recibo de A05 que esta sessão promoveu.
	// O logout usa o valor para retirar exatamente esse recibo, sem afetar as
	// outras sessões da mesma conta. Não é credencial: o banco já indexa o
	// recibo por esse mesmo hash do token anterior.
	chaveRecibo = "cadastro_recibo"

	// duracaoSemConta é a validade da sessão que ainda não tem conta confirmada,
	// como o rascunho de cadastro. Ela também termina com o navegador.
	duracaoSemConta = 24 * time.Hour

	// duracaoDaConta é a validade absoluta da sessão autenticada, contada da
	// entrada e igual para todos os papéis. O uso não a estende.
	duracaoDaConta = 30 * 24 * time.Hour
)

// Estado é o que o Next precisa para decidir a etapa do usuário: identidade,
// papel e status administrativo da conta. A versão validada da sessão acompanha
// o estado para as operações que precisam revalidá-la dentro da própria
// transação, como a correção de categoria de A05 (D2); ela nunca sai no corpo
// público da sessão.
type Estado struct {
	UsuarioID      string `json:"user_id"`
	Papel          string `json:"role"`
	Status         string `json:"status"`
	VersaoDaSessao int    `json:"-"`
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

// RevogacaoNoLogout é a escrita que acompanha a exclusão da sessão no logout
// explícito, na mesma transação. O pacote de sessões não conhece Web Push: o
// chamador fornece a função, que roda depois do DELETE de sessions e antes do
// commit.
type RevogacaoNoLogout func(context.Context, pgx.Tx) error

// chaveDeRevogacaoNoLogout marca o contexto do logout explícito. O tipo vazio
// evita colisão com qualquer outra chave de contexto.
type chaveDeRevogacaoNoLogout struct{}

// ComRevogacaoNoLogout devolve o contexto marcado para que o DeleteCtx do
// armazenamento, chamado pelo Destroy do SCS, faça a exclusão da sessão e a
// revogação no mesmo commit. Fora desse contexto o armazenamento mantém o
// comportamento padrão, inclusive no RenewToken.
func ComRevogacaoNoLogout(ctx context.Context, revogar RevogacaoNoLogout) context.Context {
	if revogar == nil {
		return ctx
	}
	return context.WithValue(ctx, chaveDeRevogacaoNoLogout{}, revogar)
}

// NovasSessoes monta o gerenciador de sessões sobre o pool e configura o cookie
// siena_sessao conforme D2/D4. origemWeb é a origem pública do app (ex.:
// "https://app.exemplo"); seguro liga o atributo Secure do cookie.
func NovasSessoes(pool *pgxpool.Pool, origemWeb string, seguro bool, opcoes ...OpcaoDeSessao) *Sessoes {
	gerenciador := scs.New()
	gerenciador.Store = novoArmazenamentoDeSessoes(pool)
	gerenciador.Lifetime = duracaoSemConta
	// Guarda só o hash do token na tabela sessions: um vazamento do banco não
	// entrega sessões válidas.
	gerenciador.HashTokenInStore = true
	// Cookie de sessão do spec: HttpOnly, SameSite=Lax, Path=/ e Secure fora
	// de localhost. Sem Persist ele é de sessão do navegador até Promover ligar
	// a validade da conta; o logout revoga a sessão no servidor e manda o
	// navegador apagar o cookie.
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

	// A origem é guardada como o navegador serializa o cabeçalho Origin. A
	// mesma regra da inicialização vale aqui: configuração inválida, inclusive
	// HTTP fora de loopback, não autoriza mutação nenhuma.
	origem, _, err := InterpretarOrigemWeb(origemWeb)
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

// armazenamentoDeSessoes envolve o pgxstore para o logout explícito agrupar a
// remoção da sessão e a revogação de inscrições. Os demais métodos seguem o
// pgxstore sem alteração.
type armazenamentoDeSessoes struct {
	*pgxstore.PostgresStore
	pool *pgxpool.Pool
}

// A limpeza periódica da biblioteca fica desligada: ela consultaria o banco a
// cada 5 minutos mesmo sem uso. LimparVencidas faz o trabalho na rotina diária.
func novoArmazenamentoDeSessoes(pool *pgxpool.Pool) *armazenamentoDeSessoes {
	return &armazenamentoDeSessoes{PostgresStore: pgxstore.NewWithCleanupInterval(pool, 0), pool: pool}
}

// LimparVencidas apaga as sessões fora da validade e devolve quantas eram. É só
// higiene: a leitura da sessão já ignora as vencidas.
func (s *Sessoes) LimparVencidas(ctx context.Context) (int, error) {
	resultado, err := s.pool.Exec(ctx, `DELETE FROM sessions WHERE expiry < now()`)
	if err != nil {
		return 0, fmt.Errorf("limpar as sessões vencidas: %w", err)
	}
	return int(resultado.RowsAffected()), nil
}

// DeleteCtx substitui a exclusão padrão quando o contexto traz uma revogação
// de logout. Nesse caminho a linha de sessions é apagada primeiro, a revogação
// usa a mesma transação e o commit único deixa o SCS responsável por emitir o
// cookie de exclusão. Sem a marca, delega ao pgxstore: Destroy fora do logout
// e RenewToken continuam com uma única escrita e o mesmo comportamento.
func (a *armazenamentoDeSessoes) DeleteCtx(ctx context.Context, token string) error {
	revogar, _ := ctx.Value(chaveDeRevogacaoNoLogout{}).(RevogacaoNoLogout)
	if revogar == nil {
		return a.PostgresStore.DeleteCtx(ctx, token)
	}
	if a.pool == nil {
		return errors.New("encerrar a sessão: pool ausente")
	}
	tx, err := a.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `DELETE FROM sessions WHERE token = $1`, token); err != nil {
		return err
	}
	if err := revogar(ctx, tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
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
// então uma falha na rotação não pode deixar a identidade gravada. Depois do
// token novo, qualquer rascunho de cadastro ou vínculo OAuth anterior é
// descartado; A05 regrava só o marcador mínimo de conclusão. A sessão passa a
// valer duracaoDaConta e o cookie sobrevive ao fechamento do navegador.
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
	s.limparEstadoDeCadastro(ctx)
	s.gerenciador.Put(ctx, chaveUsuario, usuarioID)
	s.gerenciador.Put(ctx, chaveVersao, strconv.Itoa(versao))
	s.gerenciador.SetDeadline(ctx, time.Now().Add(duracaoDaConta))
	s.gerenciador.RememberMe(ctx, true)
	return nil
}

// AbrirRascunhoLocal inicia A03 em uma sessão anônima: descarta o rascunho e o
// fluxo Google anteriores, remove qualquer identidade não confirmada e rotaciona
// o token antes de gravar o novo rascunho. A checagem de sessão autenticada é do
// chamador, que deve recusar o cadastro antes de abrir o rascunho.
func (s *Sessoes) AbrirRascunhoLocal(ctx context.Context, valor string) error {
	if err := s.gerenciador.RenewToken(ctx); err != nil {
		return fmt.Errorf("abrir o rascunho local: renovar o token: %w", err)
	}
	// O token novo volta o prazo a duracaoSemConta, mas preserva os valores da
	// sessão, inclusive a persistência de uma conta anterior.
	s.gerenciador.RememberMe(ctx, false)
	s.limparEstadoDeCadastro(ctx)
	s.gerenciador.Remove(ctx, chaveUsuario)
	s.gerenciador.Remove(ctx, chaveVersao)
	s.gerenciador.Put(ctx, chaveCadastro, valor)
	return nil
}

// limparEstadoDeCadastro descarta rascunhos de A03–A05, o vínculo com o
// recibo que a sessão promoveu e o vínculo OAuth que ainda não produziu sessão
// autenticada.
func (s *Sessoes) limparEstadoDeCadastro(ctx context.Context) {
	s.gerenciador.Remove(ctx, chaveCadastro)
	s.gerenciador.Remove(ctx, chaveRecibo)
	s.gerenciador.Remove(ctx, chaveRascunhoGoogle)
	s.descartarFluxoGoogle(ctx)
}

// RascunhoDeCadastro devolve o JSON do rascunho de A03–A05 gravado na sessão.
// O módulo de cadastro decide o formato; a sessão só guarda o valor opaco.
func (s *Sessoes) RascunhoDeCadastro(ctx context.Context) (string, bool) {
	valor := s.gerenciador.GetString(ctx, chaveCadastro)
	return valor, valor != ""
}

// GuardarRascunhoDeCadastro grava o rascunho de A03–A05 na sessão atual.
func (s *Sessoes) GuardarRascunhoDeCadastro(ctx context.Context, valor string) {
	s.gerenciador.Put(ctx, chaveCadastro, valor)
}

// GuardarReciboDeCadastro vincula à sessão promovida o hash do recibo que ela
// acabou de criar. O logout só apaga esse recibo; o valor é privado e nunca sai
// no corpo público da sessão.
func (s *Sessoes) GuardarReciboDeCadastro(ctx context.Context, hashDoRecibo string) {
	if hashDoRecibo == "" {
		return
	}
	s.gerenciador.Put(ctx, chaveRecibo, hashDoRecibo)
}

// ReciboDeCadastro devolve o hash do recibo vinculado a esta sessão, se houver.
func (s *Sessoes) ReciboDeCadastro(ctx context.Context) (string, bool) {
	valor := s.gerenciador.GetString(ctx, chaveRecibo)
	return valor, valor != ""
}

// Pool devolve o pool PostgreSQL compartilhado com os módulos de domínio que
// são montados a partir das mesmas sessões, como o cadastro.
func (s *Sessoes) Pool() *pgxpool.Pool {
	return s.pool
}

// Autenticado informa se o pedido tem uma sessão com identidade gravada. A
// validade da identidade (conta existente e versão atual) é do Estado.
func (s *Sessoes) Autenticado(ctx context.Context) bool {
	return s.gerenciador.GetString(ctx, chaveUsuario) != ""
}

// IdentidadeDaSessao devolve o usuário e a versão gravados na sessão atual, sem
// consultar a conta. O logout usa o par para validar a retirada do recibo que
// esta sessão promoveu antes de destruí-la; a validade continua sendo do Estado.
// Uma sessão sem versão legível ainda tem identidade para o logout, mas não
// retira recibo (versão zero).
func (s *Sessoes) IdentidadeDaSessao(ctx context.Context) (string, int, bool) {
	usuarioID := s.gerenciador.GetString(ctx, chaveUsuario)
	if usuarioID == "" {
		return "", 0, false
	}
	versao, err := strconv.Atoi(s.gerenciador.GetString(ctx, chaveVersao))
	if err != nil || versao < 1 {
		return usuarioID, 0, true
	}
	return usuarioID, versao, true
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

	return Estado{
		UsuarioID:      usuarioID,
		Papel:          papel,
		Status:         status,
		VersaoDaSessao: versaoDaSessao,
	}, true, nil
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

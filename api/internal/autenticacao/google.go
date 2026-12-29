package autenticacao

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/jackc/pgx/v5"
	"golang.org/x/oauth2"
)

// CaminhoGoogleRetorno é a rota pública que o provedor chama de volta. O
// bootstrap também a usa para derivar o redirect_uri da origem web.
const CaminhoGoogleRetorno = "/api/auth/google/callback"

const (
	// Endpoints oficiais do Google usados em produção, com RS256 no ID token.
	enderecoAutorizacaoGoogle = "https://accounts.google.com/o/oauth2/v2/auth"
	enderecoTokenGoogle       = "https://oauth2.googleapis.com/token"
	emissorGoogle             = "https://accounts.google.com"
	jwksGoogle                = "https://www.googleapis.com/oauth2/v3/certs"

	// chaveFluxoGoogle guarda state, nonce e verificador PKCE na sessão do
	// fluxo; chaveRascunhoGoogle guarda o primeiro acesso válido para A04.
	chaveFluxoGoogle    = "google_fluxo"
	chaveRascunhoGoogle = "google_rascunho"

	// validadeDoFluxoGoogle limita o tempo em que o retorno guardado pode ser
	// usado. Depois disso o fluxo é recomeçado.
	validadeDoFluxoGoogle = 10 * time.Minute

	// prazoDoProvedorGoogle limita cada chamada de rede ao token e ao JWKS.
	prazoDoProvedorGoogle = 10 * time.Second

	// limpezaDosFluxosGoogle limita quantos registros expirados cada início de
	// fluxo remove, como na limpeza do limite de tentativas.
	limpezaDosFluxosGoogle = 50

	// Destinos decididos em D1. A Home recebe a conta vinculada até 15.2 e o
	// primeiro acesso segue para A04 com o rascunho em andamento. A conta
	// recusada volta ao login com a orientação própria da recusa.
	caminhoLoginComErroGoogle  = "/login?erro=google"
	caminhoLoginContaRecusada  = "/login?erro=recusado"
	caminhoInicioGoogle        = "/"
	caminhoCadastroDadosGoogle = "/cadastro/dados"
)

// ConfigGoogle reúne o cliente OAuth e os endpoints confiáveis do provedor. Os
// endpoints são injetados na construção para que os testes usem um provedor
// OIDC simulado em httptest, com chaves e respostas efêmeras e sem credenciais
// reais. Em produção os valores vêm dos endpoints oficiais do Google.
type ConfigGoogle struct {
	ClientID     string
	ClientSecret string
	RedirectURL  string
	AuthURL      string
	TokenURL     string
	Issuer       string
	JWKSURL      string
}

// RascunhoGoogle é o primeiro acesso válido ainda sem conta: o identificador
// estável do provedor, o e-mail verificado e o nome disponível para A04. Ele
// fica na sessão do fluxo, nunca em uma conta criada antes da confirmação.
type RascunhoGoogle struct {
	Sub   string `json:"sub"`
	Email string `json:"email"`
	Nome  string `json:"nome"`
}

// fluxoGoogle é o vínculo guardado na sessão ao iniciar o fluxo. State, nonce e
// verificador PKCE são consumidos no retorno; CriadoEm limita a validade.
type fluxoGoogle struct {
	State       string `json:"state"`
	Nonce       string `json:"nonce"`
	Verificador string `json:"verificador"`
	CriadoEm    int64  `json:"criado_em"`
}

// googleConfigurado é a configuração validada do fluxo, montada por ComGoogle.
// Sem ela o login local continua funcionando e o início do Google responde
// indisponível.
type googleConfigurado struct {
	oauth       *oauth2.Config
	cliente     *http.Client
	verificador *oidc.IDTokenVerifier
}

// ResultadoGoogle é a decisão do retorno: o caminho relativo de volta ao app e,
// quando a conta já estava vinculada ao sub, o estado autenticado.
type ResultadoGoogle struct {
	Destino     string
	Estado      Estado
	Autenticado bool
}

// ComGoogle habilita a entrada com Google nas sessões. Uma configuração
// incompleta não habilita o fluxo e não impede o login local.
func ComGoogle(config ConfigGoogle) OpcaoDeSessao {
	return func(s *Sessoes) {
		s.configurarGoogle(config)
	}
}

// ConfigGoogleDoAmbiente monta a configuração de produção a partir de
// SIENA_GOOGLE_CLIENT_ID e SIENA_GOOGLE_CLIENT_SECRET, com o redirect derivado
// da origem web e os endpoints oficiais do Google. As duas variáveis do cliente
// são obrigatórias; sem elas, devolve false e o app mantém só o login local. As
// credenciais nunca são registradas nem repetidas em erro.
func ConfigGoogleDoAmbiente(getenv func(string) string, origemWeb string) (ConfigGoogle, bool) {
	cliente := strings.TrimSpace(getenv("SIENA_GOOGLE_CLIENT_ID"))
	segredo := strings.TrimSpace(getenv("SIENA_GOOGLE_CLIENT_SECRET"))
	if cliente == "" || segredo == "" {
		return ConfigGoogle{}, false
	}
	return ConfigGoogle{
		ClientID:     cliente,
		ClientSecret: segredo,
		RedirectURL:  strings.TrimRight(origemWeb, "/") + CaminhoGoogleRetorno,
		AuthURL:      enderecoAutorizacaoGoogle,
		TokenURL:     enderecoTokenGoogle,
		Issuer:       emissorGoogle,
		JWKSURL:      jwksGoogle,
	}, true
}

// configurarGoogle valida a configuração e prepara o cliente OAuth e o
// verificador OIDC reutilizáveis. O JWKS e as chaves ficam em memória entre
// requisições; o cliente HTTP e o contexto do verificador impõem prazo às
// chamadas de token e de JWKS. RS256 é o único algoritmo aceito.
func (s *Sessoes) configurarGoogle(config ConfigGoogle) {
	if config.ClientID == "" || config.RedirectURL == "" ||
		config.AuthURL == "" || config.TokenURL == "" ||
		config.Issuer == "" || config.JWKSURL == "" {
		s.google = nil
		return
	}

	cliente := &http.Client{Timeout: prazoDoProvedorGoogle}
	chaves := oidc.NewRemoteKeySet(
		oidc.ClientContext(context.Background(), cliente),
		config.JWKSURL,
	)
	s.google = &googleConfigurado{
		oauth: &oauth2.Config{
			ClientID:     config.ClientID,
			ClientSecret: config.ClientSecret,
			RedirectURL:  config.RedirectURL,
			Endpoint: oauth2.Endpoint{
				AuthURL:  config.AuthURL,
				TokenURL: config.TokenURL,
			},
			Scopes: []string{"openid", "email", "profile"},
		},
		cliente: cliente,
		verificador: oidc.NewVerifier(config.Issuer, chaves, &oidc.Config{
			ClientID:             config.ClientID,
			SupportedSigningAlgs: []string{"RS256"},
		}),
	}
}

// IniciarGoogle cria state, nonce e PKCE, registra o state no PostgreSQL e
// grava o vínculo na sessão do fluxo. O segredo do cliente e o verificador PKCE
// ficam no servidor; a URL pública só leva o desafio S256. O registro no banco
// permite que dois retornos simultâneos disputem a mesma chave de forma atômica.
func (s *Sessoes) IniciarGoogle(ctx context.Context) (string, error) {
	if s.google == nil {
		return "", errors.New("entrada com Google não configurada")
	}

	state, err := segredoDoFluxoGoogle()
	if err != nil {
		return "", err
	}
	nonce, err := segredoDoFluxoGoogle()
	if err != nil {
		return "", err
	}
	verificador := oauth2.GenerateVerifier()

	// O mesmo instante decide o prazo do registro e o CriadoEm da sessão.
	agora := s.relogio()
	expiraEm := agora.Add(validadeDoFluxoGoogle)
	if err := s.limparFluxosGoogleExpirados(ctx, agora); err != nil {
		return "", err
	}
	resumo := sha256.Sum256([]byte(state))
	if _, err := s.pool.Exec(ctx, `
INSERT INTO google_flows (state_hash, expires_at)
VALUES ($1, $2)`, resumo[:], expiraEm); err != nil {
		return "", fmt.Errorf("registrar o fluxo do Google: %w", err)
	}

	fluxo := fluxoGoogle{
		State:       state,
		Nonce:       nonce,
		Verificador: verificador,
		CriadoEm:    agora.UnixNano(),
	}
	serializado, err := json.Marshal(fluxo)
	if err != nil {
		return "", fmt.Errorf("guardar o fluxo do Google: %w", err)
	}
	s.gerenciador.Put(ctx, chaveFluxoGoogle, string(serializado))

	return s.google.oauth.AuthCodeURL(
		state,
		oidc.Nonce(nonce),
		oauth2.S256ChallengeOption(verificador),
	), nil
}

// ConcluirGoogle confere o vínculo com a sessão do cookie e reivindica o uso
// único no PostgreSQL antes de trocar o código. Depois valida assinatura,
// emissor, audiência, validade, nonce e email_verified. A conta recorrente é
// identificada pelo sub. Um e-mail coincidente nunca vincula uma conta
// preexistente: nesse caso o retorno orienta a voltar ao login. Um primeiro
// acesso válido rotaciona a sessão, retira qualquer identidade anterior e
// guarda o rascunho sem emitir sessão autenticada.
func (s *Sessoes) ConcluirGoogle(ctx context.Context, codigo, state string) (ResultadoGoogle, error) {
	if s.google == nil {
		return resultadoErroGoogle(), nil
	}

	fluxo, existe := s.fluxoGoogleAtual(ctx)
	if !existe || state == "" {
		return resultadoErroGoogle(), nil
	}
	if subtle.ConstantTimeCompare([]byte(fluxo.State), []byte(state)) != 1 {
		// State divergente não consome o fluxo real nem altera a sessão.
		return resultadoErroGoogle(), nil
	}

	// O mesmo instante governa a validade do vínculo e a reivindicação.
	agora := s.relogio()
	criadoEm := time.Unix(0, fluxo.CriadoEm)
	if criadoEm.After(agora) || agora.Sub(criadoEm) > validadeDoFluxoGoogle {
		return resultadoErroGoogle(), nil
	}
	reivindicado, err := s.reivindicarFluxoGoogle(ctx, state, agora)
	if err != nil {
		return ResultadoGoogle{}, err
	}
	if !reivindicado {
		// Outro retorno simultâneo já reivindicou este state.
		return resultadoErroGoogle(), nil
	}

	// Consome também o vínculo da sessão depois da reivindicação. Um retorno
	// duplicado chega sem fluxo e não altera a sessão.
	s.gerenciador.Remove(ctx, chaveFluxoGoogle)
	if codigo == "" {
		return resultadoErroGoogle(), nil
	}

	// A troca do código e o JWKS compartilham o cliente com prazo próprio.
	ctxProvedor, cancelar := context.WithTimeout(
		oidc.ClientContext(ctx, s.google.cliente),
		prazoDoProvedorGoogle,
	)
	defer cancelar()

	token, err := s.google.oauth.Exchange(ctxProvedor, codigo, oauth2.VerifierOption(fluxo.Verificador))
	if err != nil {
		return resultadoErroGoogle(), nil
	}
	bruto, ok := token.Extra("id_token").(string)
	if !ok || bruto == "" {
		return resultadoErroGoogle(), nil
	}

	idToken, err := s.google.verificador.Verify(ctxProvedor, bruto)
	if err != nil {
		return resultadoErroGoogle(), nil
	}
	if idToken.Subject == "" || idToken.Nonce != fluxo.Nonce {
		return resultadoErroGoogle(), nil
	}

	var claims struct {
		Email           string `json:"email"`
		EmailVerificado bool   `json:"email_verified"`
		Nome            string `json:"name"`
	}
	if err := idToken.Claims(&claims); err != nil {
		return resultadoErroGoogle(), nil
	}
	email := normalizarEmail(strings.TrimSpace(claims.Email))
	if !claims.EmailVerificado || email == "" {
		return resultadoErroGoogle(), nil
	}

	// A autoridade da conta recorrente é o sub do provedor; o e-mail atual do
	// token pode ter mudado sem trocar a conta do app.
	var (
		estado Estado
		versao int
	)
	err = s.pool.QueryRow(ctx, `
SELECT id::text, role, status, session_version
FROM users
WHERE google_sub = $1`, idToken.Subject).Scan(
		&estado.UsuarioID,
		&estado.Papel,
		&estado.Status,
		&versao,
	)
	switch {
	case err == nil:
		// Conta recusada nunca recebe sessão; o retorno volta ao login com a
		// orientação de procurar a administração, sem alterar o vínculo.
		if estado.Status == "rejected" {
			return resultadoContaRecusadaGoogle(), nil
		}
		// Sub vinculado só promove depois da verificação, substituindo a
		// identidade da sessão e limpando um rascunho anterior.
		s.gerenciador.Remove(ctx, chaveRascunhoGoogle)
		if err := s.Promover(ctx, estado.UsuarioID, versao); err != nil {
			return ResultadoGoogle{}, fmt.Errorf("emitir a sessão do Google: %w", err)
		}
		estado.VersaoDaSessao = versao
		return ResultadoGoogle{
			Destino:     caminhoInicioGoogle,
			Estado:      estado,
			Autenticado: true,
		}, nil
	case !errors.Is(err, pgx.ErrNoRows):
		return ResultadoGoogle{}, fmt.Errorf("consultar a conta do Google: %w", err)
	}

	// E-mail já registrado por outro método: não vincula e não cria conta. A
	// sessão anterior fica como estava, sem rotação nem rascunho novo.
	var existente string
	err = s.pool.QueryRow(ctx, `
SELECT id::text
FROM users
WHERE email = $1`, email).Scan(&existente)
	switch {
	case err == nil:
		return resultadoErroGoogle(), nil
	case !errors.Is(err, pgx.ErrNoRows):
		return ResultadoGoogle{}, fmt.Errorf("consultar o e-mail do Google: %w", err)
	}

	// Primeiro acesso válido: a sessão passa a um token novo, sem identidade
	// autenticada anterior, e só então recebe o rascunho de A04. Um rascunho
	// local anterior, inclusive já concluído, é substituído pelo fluxo Google.
	if err := s.gerenciador.RenewToken(ctx); err != nil {
		return ResultadoGoogle{}, fmt.Errorf("rotacionar a sessão do rascunho Google: %w", err)
	}
	s.gerenciador.RememberMe(ctx, false)
	s.gerenciador.Remove(ctx, chaveUsuario)
	s.gerenciador.Remove(ctx, chaveVersao)
	s.gerenciador.Remove(ctx, chaveCadastro)

	rascunho := RascunhoGoogle{
		Sub:   idToken.Subject,
		Email: email,
		Nome:  strings.TrimSpace(claims.Nome),
	}
	serializado, err := json.Marshal(rascunho)
	if err != nil {
		return ResultadoGoogle{}, fmt.Errorf("guardar o rascunho do Google: %w", err)
	}
	s.gerenciador.Put(ctx, chaveRascunhoGoogle, string(serializado))

	return ResultadoGoogle{Destino: caminhoCadastroDadosGoogle}, nil
}

// RascunhoGoogle devolve o primeiro acesso guardado na sessão do fluxo, como
// A04 lerá depois. Sem rascunho válido, devolve o valor zero e false.
func (s *Sessoes) RascunhoGoogle(ctx context.Context) (RascunhoGoogle, bool) {
	valor := s.gerenciador.GetString(ctx, chaveRascunhoGoogle)
	if valor == "" {
		return RascunhoGoogle{}, false
	}
	var rascunho RascunhoGoogle
	if err := json.Unmarshal([]byte(valor), &rascunho); err != nil || rascunho.Sub == "" {
		return RascunhoGoogle{}, false
	}
	return rascunho, true
}

// descartarFluxoGoogle remove o vínculo da sessão e, quando existe, o registro
// de uso único correspondente no PostgreSQL. É usado ao trocar de fluxo ou
// promover a sessão. A remoção do banco é best-effort: o vínculo da sessão já
// deixa o state inutilizável e o registro expira sozinho.
func (s *Sessoes) descartarFluxoGoogle(ctx context.Context) {
	fluxo, existe := s.fluxoGoogleAtual(ctx)
	if existe {
		resumo := sha256.Sum256([]byte(fluxo.State))
		_, _ = s.pool.Exec(ctx, `DELETE FROM google_flows WHERE state_hash = $1`, resumo[:])
	}
	s.gerenciador.Remove(ctx, chaveFluxoGoogle)
}

// fluxoGoogleAtual decodifica o vínculo gravado na sessão. Um valor
// incompleto é tratado como fluxo ausente.
func (s *Sessoes) fluxoGoogleAtual(ctx context.Context) (fluxoGoogle, bool) {
	valor := s.gerenciador.GetString(ctx, chaveFluxoGoogle)
	if valor == "" {
		return fluxoGoogle{}, false
	}
	var fluxo fluxoGoogle
	if err := json.Unmarshal([]byte(valor), &fluxo); err != nil {
		return fluxoGoogle{}, false
	}
	if fluxo.State == "" || fluxo.Nonce == "" || fluxo.Verificador == "" {
		return fluxoGoogle{}, false
	}
	return fluxo, true
}

// reivindicarFluxoGoogle apaga atomicamente o registro não expirado do state.
// Só uma requisição recebe RowsAffected == 1; as demais perdem a corrida. O
// limite superior recusa um expires_at anômalo além do prazo de dez minutos.
func (s *Sessoes) reivindicarFluxoGoogle(ctx context.Context, state string, agora time.Time) (bool, error) {
	resumo := sha256.Sum256([]byte(state))
	resultado, err := s.pool.Exec(ctx, `
DELETE FROM google_flows
WHERE state_hash = $1
  AND expires_at > $2
  AND expires_at <= $3`, resumo[:], agora, agora.Add(validadeDoFluxoGoogle))
	if err != nil {
		return false, fmt.Errorf("reivindicar o fluxo do Google: %w", err)
	}
	return resultado.RowsAffected() == 1, nil
}

// limparFluxosGoogleExpirados remove uma quantidade limitada de registros
// vencidos, sem esperar por chaves em uso por outro fluxo.
func (s *Sessoes) limparFluxosGoogleExpirados(ctx context.Context, agora time.Time) error {
	_, err := s.pool.Exec(ctx, `
DELETE FROM google_flows
WHERE state_hash IN (
    SELECT state_hash
    FROM google_flows
    WHERE expires_at <= $1
    ORDER BY expires_at
    LIMIT $2
    FOR UPDATE SKIP LOCKED
)`, agora, limpezaDosFluxosGoogle)
	if err != nil {
		return fmt.Errorf("limpar os fluxos Google expirados: %w", err)
	}
	return nil
}

// resultadoErroGoogle é a orientação única de falha ou conflito: voltar ao
// login sem detalhes e sem sessão autenticada.
func resultadoErroGoogle() ResultadoGoogle {
	return ResultadoGoogle{Destino: caminhoLoginComErroGoogle}
}

// resultadoContaRecusadaGoogle separa a conta recusada da falha genérica do
// provedor: o login apresenta a orientação de procurar a administração, sem
// sessão autenticada e sem alterar o vínculo da identidade.
func resultadoContaRecusadaGoogle() ResultadoGoogle {
	return ResultadoGoogle{Destino: caminhoLoginContaRecusada}
}

// segredoDoFluxoGoogle gera um valor aleatório de 32 bytes em base64url, usado
// como state e nonce do fluxo.
func segredoDoFluxoGoogle() (string, error) {
	valor := make([]byte, 32)
	if _, err := rand.Read(valor); err != nil {
		return "", fmt.Errorf("gerar o segredo do fluxo Google: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(valor), nil
}

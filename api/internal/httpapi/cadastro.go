package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/cadastro"
)

const (
	caminhoDoCadastroAcesso     = "/api/cadastro/acesso"
	caminhoDoCadastroRascunho   = "/api/cadastro/rascunho"
	caminhoDoCadastroDados      = "/api/cadastro/dados"
	caminhoDoCadastroCategorias = "/api/cadastro/categorias"
	caminhoDoCadastroCategoria  = "/api/cadastro/categoria"
)

// pedidoDeAcesso é o corpo de A03. O segundo identificador é opcional.
type pedidoDeAcesso struct {
	Identificador        string `json:"identifier"`
	SegundoIdentificador string `json:"secondary_identifier"`
	Senha                string `json:"password"`
}

// pedidoDeDados é o corpo de A04. Posição secundária e número da camisa são
// opcionais.
type pedidoDeDados struct {
	Nome              string `json:"name"`
	Nascimento        string `json:"birth_date"`
	PosicaoPrincipal  string `json:"primary_position"`
	PosicaoSecundaria string `json:"secondary_position"`
	NumeroDaCamisa    *int   `json:"jersey_number"`
}

// pedidoDeCategoria é o corpo de A05.
type pedidoDeCategoria struct {
	CategoriaID string `json:"category_id"`
}

// iniciarCadastroAcesso normaliza o identificador, valida a política de senha,
// recusa identidade já registrada e abre o rascunho de A04. Nenhuma conta nasce
// antes de A05; a sessão guarda somente o hash Argon2id da senha.
func iniciarCadastroAcesso(sessoes *autenticacao.Sessoes, servico *cadastro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Uma sessão autenticada não pode acumular outro cadastro local. A
		// decisão reutiliza a consulta de sessão que lê a conta e a versão no
		// banco. Sessão ausente ou obsoleta segue para o rascunho anônimo.
		_, autenticado, err := sessoes.Estado(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão do cadastro")
			return
		}
		if autenticado {
			EscreverErro(w, http.StatusConflict, "session_active", "encerre a sessão atual antes de criar outro acesso")
			return
		}

		r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
		var pedido pedidoDeAcesso
		if err := json.NewDecoder(r.Body).Decode(&pedido); err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
			return
		}

		identificador := autenticacao.NormalizarIdentificador(pedido.Identificador)
		if identificador == "" {
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_data", "identificador inválido")
			return
		}
		segundo := ""
		if strings.TrimSpace(pedido.SegundoIdentificador) != "" {
			segundo = autenticacao.NormalizarIdentificador(pedido.SegundoIdentificador)
			if segundo == "" || segundo == identificador {
				EscreverErro(w, http.StatusUnprocessableEntity, "invalid_data", "segundo contato inválido")
				return
			}
		}

		email, telefone, ok := separarIdentificadores(identificador, segundo)
		if !ok {
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_data", "informe um e-mail e um telefone")
			return
		}

		if faltando := autenticacao.ValidarSenha(pedido.Senha); len(faltando) > 0 {
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_password", "a senha não atende à política")
			return
		}

		emUso, err := servico.IdentificadorEmUso(r.Context(), email, telefone)
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar o identificador do cadastro")
			return
		}
		if emUso {
			EscreverErro(w, http.StatusConflict, "identifier_in_use", "identificador já registrado")
			return
		}

		hash, err := autenticacao.GerarHashDeSenha(pedido.Senha)
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "preparar a senha do cadastro")
			return
		}

		rascunho := cadastro.Rascunho{
			Etapa:                cadastro.EtapaDados,
			Identificador:        identificador,
			SegundoIdentificador: segundo,
			Email:                email,
			Telefone:             telefone,
			HashDaSenha:          hash,
		}
		if err := abrirRascunhoLocal(r.Context(), sessoes, rascunho); err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "abrir o rascunho do cadastro")
			return
		}

		escreverJSON(w, http.StatusOK, rascunho.Publico())
	})
}

// consultarRascunhoCadastro devolve a etapa atual e os campos permitidos. Sem
// rascunho, A03 começa em "acesso"; depois de A03, em "dados"; depois de A04,
// em "categoria". O rascunho Google do callback entra como A04.
func consultarRascunhoCadastro(sessoes *autenticacao.Sessoes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rascunho, existe := lerRascunhoDeCadastro(r.Context(), sessoes)
		if !existe {
			rascunho = cadastro.Rascunho{Etapa: cadastro.EtapaAcesso}
		}
		if rascunho.Etapa == cadastro.EtapaConcluido && rascunho.UsuarioID != "" {
			// O token autenticado guarda só o marcador mínimo. A identidade
			// atual é confirmada pela sessão, nunca pelo rascunho.
			estado, autenticado, err := sessoes.Estado(r.Context())
			if err != nil {
				EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão do cadastro")
				return
			}
			if !autenticado || estado.UsuarioID != rascunho.UsuarioID {
				EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
				return
			}
			escreverJSON(w, http.StatusOK, cadastro.Rascunho{
				Etapa:     cadastro.EtapaConcluido,
				UsuarioID: estado.UsuarioID,
			}.Publico())
			return
		}
		escreverJSON(w, http.StatusOK, rascunho.Publico())
	})
}

// salvarDadosCadastro valida A04 e avança o rascunho para A05. A etapa anterior
// precisa existir; um valor inválido mantém a mesma etapa e não cria conta.
func salvarDadosCadastro(sessoes *autenticacao.Sessoes) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rascunho, existe := lerRascunhoDeCadastro(r.Context(), sessoes)
		if !existe || (rascunho.Etapa != cadastro.EtapaDados && rascunho.Etapa != cadastro.EtapaCategoria) {
			EscreverErro(w, http.StatusConflict, "incomplete_step", "conclua a etapa de acesso antes dos dados")
			return
		}

		r.Body = http.MaxBytesReader(w, r.Body, 8<<10)
		var pedido pedidoDeDados
		if err := json.NewDecoder(r.Body).Decode(&pedido); err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
			return
		}

		dados := cadastro.Dados{
			Nome:              pedido.Nome,
			Nascimento:        pedido.Nascimento,
			PosicaoPrincipal:  pedido.PosicaoPrincipal,
			PosicaoSecundaria: pedido.PosicaoSecundaria,
			NumeroDaCamisa:    pedido.NumeroDaCamisa,
		}
		if err := rascunho.AplicarDados(dados); err != nil {
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_data", "confira os dados do atleta")
			return
		}
		if err := guardarRascunhoDeCadastro(r.Context(), sessoes, rascunho); err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "guardar o rascunho do cadastro")
			return
		}

		escreverJSON(w, http.StatusOK, rascunho.Publico())
	})
}

// listarCategoriasCadastro lê o catálogo persistido na ordem de A05.
func listarCategoriasCadastro(servico *cadastro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		categorias, err := servico.ListarCategorias(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar o catálogo de categorias")
			return
		}
		escreverJSON(w, http.StatusOK, struct {
			Categorias []cadastro.Categoria `json:"categories"`
		}{Categorias: categorias})
	})
}

// confirmarCadastroCategoria conclui A05. A conta, o perfil e o recibo do
// cookie anterior nascem na mesma transação; a sessão só é promovida depois do
// commit. O reenvio do mesmo rascunho devolve o atleta já registrado com 200,
// inclusive quando o cookie anterior já foi rotacionado por outra requisição.
func confirmarCadastroCategoria(sessoes *autenticacao.Sessoes, servico *cadastro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hashDoToken := hashDoTokenDaSessao(r)
		rascunho, existe := lerRascunhoDeCadastro(r.Context(), sessoes)
		if !existe {
			if confirmacao, encontrado, err := servico.Recibo(r.Context(), hashDoToken); err != nil {
				EscreverErro(w, http.StatusInternalServerError, "internal", "consultar o recibo do cadastro")
				return
			} else if encontrado {
				escreverJSON(w, http.StatusOK, confirmacao.Publico())
				return
			}
			EscreverErro(w, http.StatusConflict, "incomplete_step", "conclua as etapas anteriores do cadastro")
			return
		}

		if rascunho.Etapa == cadastro.EtapaConcluido && rascunho.UsuarioID != "" {
			// O token autenticado guarda só o marcador mínimo. A sessão atual
			// confirma a identidade e a versão; a conta é relida em uma única
			// linha condicionada às duas, sem fundir o snapshot do rascunho.
			estado, autenticado, err := sessoes.Estado(r.Context())
			if err != nil {
				EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão do cadastro")
				return
			}
			if !autenticado || estado.UsuarioID != rascunho.UsuarioID {
				EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
				return
			}
			confirmacao, err := servico.EstadoDaConta(r.Context(), estado.UsuarioID, estado.VersaoDaSessao)
			switch {
			case errors.Is(err, pgx.ErrNoRows):
				// A versão confirmada deixou de ser a atual: a sessão foi
				// revogada por recusa, reclassificação ou troca de senha.
				EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
				return
			case err != nil:
				EscreverErro(w, http.StatusInternalServerError, "internal", "consultar o cadastro concluído")
				return
			}
			escreverJSON(w, http.StatusOK, confirmacao.Publico())
			return
		}

		if rascunho.Etapa != cadastro.EtapaCategoria {
			EscreverErro(w, http.StatusConflict, "incomplete_step", "conclua a etapa de dados antes da categoria")
			return
		}

		r.Body = http.MaxBytesReader(w, r.Body, 4<<10)
		var pedido pedidoDeCategoria
		if err := json.NewDecoder(r.Body).Decode(&pedido); err != nil {
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo inválido")
			return
		}

		confirmacao, err := servico.Confirmar(r.Context(), rascunho, pedido.CategoriaID, hashDoToken)
		switch {
		case errors.Is(err, cadastro.ErrEtapaIncompleta):
			EscreverErro(w, http.StatusConflict, "incomplete_step", "conclua as etapas anteriores do cadastro")
			return
		case errors.Is(err, cadastro.ErrCategoriaInvalida):
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_category", "categoria fora do catálogo")
			return
		case errors.Is(err, cadastro.ErrIdentificadorEmUso):
			EscreverErro(w, http.StatusConflict, "identifier_in_use", "identificador já registrado")
			return
		case errors.Is(err, cadastro.ErrDadosInvalidos):
			EscreverErro(w, http.StatusUnprocessableEntity, "invalid_data", "confira os dados do atleta")
			return
		case err != nil:
			EscreverErro(w, http.StatusInternalServerError, "internal", "confirmar o cadastro")
			return
		}

		if confirmacao.Criado {
			if err := sessoes.Promover(r.Context(), confirmacao.UsuarioID, confirmacao.VersaoDaSessao); err != nil {
				EscreverErro(w, http.StatusInternalServerError, "internal", "emitir a sessão do cadastro")
				return
			}
			// Só a sessão que promoveu guarda o vínculo com o recibo; o valor é
			// o hash da chave primária, não o token em claro. Promover já
			// descartou o rascunho, o recibo anterior e o estado OAuth.
			sessoes.GuardarReciboDeCadastro(r.Context(), hashDoToken)
			// Depois da promoção, o token autenticado retém apenas o
			// marcador mínimo de conclusão vinculado ao ID.
			marcador := cadastro.Rascunho{
				Etapa:     cadastro.EtapaConcluido,
				UsuarioID: confirmacao.UsuarioID,
			}
			if err := guardarRascunhoDeCadastro(r.Context(), sessoes, marcador); err != nil {
				EscreverErro(w, http.StatusInternalServerError, "internal", "guardar o cadastro concluído")
				return
			}
			escreverJSON(w, http.StatusCreated, confirmacao.Publico())
			return
		}

		escreverJSON(w, http.StatusOK, confirmacao.Publico())
	})
}

// lerRascunhoDeCadastro devolve o rascunho local ou, quando A03 foi cumprido
// pelo Google, o primeiro acesso guardado pelo callback como estágio de A04.
func lerRascunhoDeCadastro(ctx context.Context, sessoes *autenticacao.Sessoes) (cadastro.Rascunho, bool) {
	if valor, existe := sessoes.RascunhoDeCadastro(ctx); existe {
		var rascunho cadastro.Rascunho
		if err := json.Unmarshal([]byte(valor), &rascunho); err == nil && rascunho.Etapa != "" {
			return rascunho, true
		}
	}

	google, existe := sessoes.RascunhoGoogle(ctx)
	if !existe {
		return cadastro.Rascunho{Etapa: cadastro.EtapaAcesso}, false
	}
	return cadastro.Rascunho{
		Etapa:         cadastro.EtapaDados,
		Identificador: google.Email,
		Email:         google.Email,
		Nome:          google.Nome,
		GoogleSub:     google.Sub,
	}, true
}

// guardarRascunhoDeCadastro serializa o rascunho na sessão opaca.
func guardarRascunhoDeCadastro(ctx context.Context, sessoes *autenticacao.Sessoes, rascunho cadastro.Rascunho) error {
	serializado, err := json.Marshal(rascunho)
	if err != nil {
		return err
	}
	sessoes.GuardarRascunhoDeCadastro(ctx, string(serializado))
	return nil
}

// abrirRascunhoLocal serializa o rascunho e inicia uma sessão anônima nova,
// descartando rascunhos e fluxo Google anteriores.
func abrirRascunhoLocal(ctx context.Context, sessoes *autenticacao.Sessoes, rascunho cadastro.Rascunho) error {
	serializado, err := json.Marshal(rascunho)
	if err != nil {
		return err
	}
	return sessoes.AbrirRascunhoLocal(ctx, string(serializado))
}

// separarIdentificadores exige no máximo um e-mail e um telefone, que são as
// duas colunas de identidade local de users.
func separarIdentificadores(identificador, segundo string) (email, telefone string, ok bool) {
	for _, valor := range []string{identificador, segundo} {
		if valor == "" {
			continue
		}
		if strings.Contains(valor, "@") {
			if email != "" {
				return "", "", false
			}
			email = valor
			continue
		}
		if telefone != "" {
			return "", "", false
		}
		telefone = valor
	}
	return email, telefone, email != "" || telefone != ""
}

// hashDoTokenDaSessao reproduz o hash usado pelo SCS no armazenamento. O token
// em claro não é gravado no recibo.
func hashDoTokenDaSessao(r *http.Request) string {
	cookie, err := r.Cookie(autenticacao.NomeDoCookie)
	if err != nil || cookie.Value == "" {
		return ""
	}
	resumo := sha256.Sum256([]byte(cookie.Value))
	return base64.RawURLEncoding.EncodeToString(resumo[:])
}

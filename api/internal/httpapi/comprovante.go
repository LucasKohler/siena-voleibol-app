package httpapi

import (
	"errors"
	"io"
	"net/http"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
)

// caminhoDoComprovanteDoAtleta é o envio de comprovante PIX de A12: o
// atleta ativo envia exatamente um arquivo para a própria cobrança, e a
// rota inteira é uma mutação (origem do app + sessão + ExigirAtletaAtivo
// na montagem; posse, elegibilidade e versão são revalidados na transação
// do serviço).
const caminhoDoComprovanteDoAtleta = "/api/atleta/cobrancas/{id}/comprovante"

// enviarComprovante lê o multipart, entrega os bytes ao serviço financeiro
// e responde o objeto exato do envio aceito. Nenhuma leitura de ambiente
// acontece aqui: o storage foi montado no bootstrap, como o serviço de
// push. A cobrança alheia e a inexistente são o mesmo 404 — a posse de
// outra atleta nunca vaza por esta resposta.
func enviarComprovante(sessoes *autenticacao.Sessoes, servico *financeiro.Servico) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		estado, autenticado, err := sessoes.Estado(r.Context())
		if err != nil {
			EscreverErro(w, http.StatusInternalServerError, "internal", "consultar a sessão")
			return
		}
		if !autenticado {
			EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
			return
		}

		conteudo, ok := lerArquivoDoComprovante(w, r)
		if !ok {
			return
		}

		envio, err := servico.EnviarComprovante(r.Context(),
			estado.UsuarioID, estado.VersaoDaSessao, r.PathValue("id"), conteudo)
		if err != nil {
			falhaDoComprovante(w, err)
			return
		}
		escreverJSON(w, http.StatusCreated, envio)
	})
}

// lerArquivoDoComprovante decodifica o corpo multipart estrito do envio:
// exatamente um arquivo no campo "arquivo", com o limite medido no
// CONTEÚDO (10 MiB exatos passam; um byte acima é 413) — o MaxBytesReader
// do corpo inteiro tem folga de 1 MiB sobre o limite para o overhead do
// multipart nunca virar o limite do arquivo. Campo errado ou de texto,
// dois arquivos, Content-Type não multipart, corpo truncado e arquivo
// vazio são 400 antes de qualquer gravação; o tipo real é decidido pelo
// serviço, pela assinatura do conteúdo, no mesmo corte pré-storage.
func lerArquivoDoComprovante(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	limite := int64(financeiro.LimiteDoArquivo)
	r.Body = http.MaxBytesReader(w, r.Body, limite+(1<<20))

	leitor, err := r.MultipartReader()
	if err != nil {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo multipart inválido")
		return nil, false
	}

	var conteudo []byte
	arquivos := 0
	for {
		parte, err := leitor.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			escreverErroDeLeituraDoComprovante(w, err)
			return nil, false
		}
		if parte.FormName() != "arquivo" || parte.FileName() == "" {
			_ = parte.Close()
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "campo de arquivo inválido")
			return nil, false
		}
		arquivos++
		if arquivos > 1 {
			_ = parte.Close()
			EscreverErro(w, http.StatusBadRequest, "invalid_request", "exatamente um arquivo é aceito")
			return nil, false
		}
		dados, err := io.ReadAll(io.LimitReader(parte, limite+1))
		_ = parte.Close()
		if err != nil {
			escreverErroDeLeituraDoComprovante(w, err)
			return nil, false
		}
		if int64(len(dados)) > limite {
			EscreverErro(w, http.StatusRequestEntityTooLarge, "file_too_large", "arquivo acima do limite")
			return nil, false
		}
		conteudo = dados
	}
	if arquivos != 1 || len(conteudo) == 0 {
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "arquivo ausente ou vazio")
		return nil, false
	}
	return conteudo, true
}

// escreverErroDeLeituraDoComprovante distingue o estouro do corpo (413)
// do multipart truncado/malformado (400) sem repetir detalhes da leitura.
func escreverErroDeLeituraDoComprovante(w http.ResponseWriter, err error) {
	var erroLimite *http.MaxBytesError
	if errors.As(err, &erroLimite) {
		EscreverErro(w, http.StatusRequestEntityTooLarge, "file_too_large", "arquivo acima do limite")
		return
	}
	EscreverErro(w, http.StatusBadRequest, "invalid_request", "corpo multipart inválido")
}

// ComConfiguracaoS3 fixa no roteador a configuração S3 lida pelo bootstrap
// (config.Load) em vez da leitura do ambiente na montagem. Sem a opção, a
// montagem lê S3_* do ambiente como o serviço de push; com ela — inclusive
// a configuração vazia do bootstrap — vale exatamente o que foi passado.
// O storage continua degradado sem contrato completo: só o envio responde
// 500 e nenhuma outra rota muda.
func ComConfiguracaoS3(cfg financeiro.ConfiguracaoS3) OpcaoDoRoteador {
	return func(opcoes *opcoesDoRoteador) {
		copia := cfg
		opcoes.configuracaoS3 = &copia
	}
}

// falhaDoComprovante traduz os erros do envio para o formato único da API.
func falhaDoComprovante(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, financeiro.ErrSessaoRevogada):
		EscreverErro(w, http.StatusUnauthorized, "unauthorized", "sessão ausente ou expirada")
	case errors.Is(err, financeiro.ErrPapelNaoAutorizado):
		EscreverErro(w, http.StatusForbidden, "forbidden", "operação não permitida")
	case errors.Is(err, financeiro.ErrArquivoMuitoGrande):
		EscreverErro(w, http.StatusRequestEntityTooLarge, "file_too_large", "arquivo acima do limite")
	case errors.Is(err, financeiro.ErrTipoDeArquivoInvalido), errors.Is(err, financeiro.ErrValidacao):
		EscreverErro(w, http.StatusBadRequest, "invalid_request", "arquivo inválido")
	case errors.Is(err, financeiro.ErrComprovanteNaoEncontrado):
		EscreverErro(w, http.StatusNotFound, "not_found", "cobrança não encontrada")
	case errors.Is(err, financeiro.ErrComprovanteConflito):
		EscreverErro(w, http.StatusConflict, "conflict", "estado incompatível com um novo envio")
	default:
		EscreverErro(w, http.StatusInternalServerError, "internal", "enviar o comprovante")
	}
}

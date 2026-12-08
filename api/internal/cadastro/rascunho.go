// Package cadastro mantém o rascunho de A03–A05 na sessão e confirma, em uma
// transação, a conta do atleta pendente e a ficha do clube.
package cadastro

import (
	"errors"
	"strings"
	"time"
)

const (
	// EtapaAcesso é o início de A03, antes de qualquer rascunho.
	EtapaAcesso = "acesso"
	// EtapaDados é A04, depois das credenciais de A03.
	EtapaDados = "dados"
	// EtapaCategoria é A05, depois dos dados obrigatórios do atleta.
	EtapaCategoria = "categoria"
	// EtapaConcluido é o resultado já registrado de A05.
	EtapaConcluido = "concluido"
)

var (
	// ErrEtapaIncompleta indica que a conclusão chegou antes dos dados
	// obrigatórios da etapa anterior.
	ErrEtapaIncompleta = errors.New("etapa do cadastro incompleta")
	// ErrDadosInvalidos indica um campo de A04 ou uma identidade inválida.
	ErrDadosInvalidos = errors.New("dados do cadastro inválidos")
	// ErrCategoriaInvalida indica categoria fora do catálogo persistido.
	ErrCategoriaInvalida = errors.New("categoria fora do catálogo")
	// ErrIdentificadorEmUso indica colisão com uma conta existente.
	ErrIdentificadorEmUso = errors.New("identificador já registrado")
)

// Rascunho é o cadastro em andamento guardado na sessão SCS. A senha local é
// representada somente pelo hash Argon2id de A03; o Google é representado pelo
// sub verificado e pelo e-mail do ID token. Nenhum campo secreto é devolvido
// pela API: as respostas usam Publico.
type Rascunho struct {
	Etapa                string `json:"stage"`
	Identificador        string `json:"identifier,omitempty"`
	SegundoIdentificador string `json:"secondary_identifier,omitempty"`
	Email                string `json:"email,omitempty"`
	Telefone             string `json:"phone,omitempty"`
	Nome                 string `json:"name,omitempty"`
	Nascimento           string `json:"birth_date,omitempty"`
	PosicaoPrincipal     string `json:"primary_position,omitempty"`
	PosicaoSecundaria    string `json:"secondary_position,omitempty"`
	NumeroDaCamisa       *int   `json:"jersey_number,omitempty"`
	HashDaSenha          string `json:"senha_hash,omitempty"`
	GoogleSub            string `json:"google_sub,omitempty"`
	UsuarioID            string `json:"user_id,omitempty"`
}

// Dados é o corpo de A04, com os campos opcionais já no formato do banco.
type Dados struct {
	Nome              string
	Nascimento        string
	PosicaoPrincipal  string
	PosicaoSecundaria string
	NumeroDaCamisa    *int
}

// posicoesDaTela são os valores apresentados em A04. A API não aceita posição
// fora deles nem grava texto livre.
var posicoesDaTela = map[string]struct{}{
	"Levantador": {},
	"Ponteiro":   {},
	"Oposto":     {},
	"Central":    {},
	"Líbero":     {},
}

func posicaoDaTelaValida(posicao string) bool {
	_, existe := posicoesDaTela[posicao]
	return existe
}

// PosicaoDaTelaValida informa se a posição é uma das opções de A04. A ficha de
// A22 reutiliza a mesma lista para não aceitar texto livre.
func PosicaoDaTelaValida(posicao string) bool {
	return posicaoDaTelaValida(posicao)
}

// NormalizarNascimento valida uma data civil de A04 e devolve a forma canônica
// YYYY-MM-DD. O formato do Go aceita o ano zero, que não é uma data de
// nascimento e também não é representável no domínio do PostgreSQL; uma data
// futura também não pertence ao domínio do atleta. A ficha de A22 reutiliza a
// mesma regra.
func NormalizarNascimento(valor string) (string, bool) {
	nascimento := strings.TrimSpace(valor)
	data, err := time.Parse("2006-01-02", nascimento)
	if err != nil || data.Format("2006-01-02") != nascimento {
		return "", false
	}
	if data.Year() < 1 || data.After(time.Now()) {
		return "", false
	}
	return data.Format("2006-01-02"), true
}

// NumeroDaCamisaValido confere o intervalo de 0 a 99 aceito pela ficha. O
// ponteiro nulo representa a camisa não informada.
func NumeroDaCamisaValido(numero *int) bool {
	return numero == nil || (*numero >= 0 && *numero <= 99)
}

// AplicarDados valida A04 e avança o rascunho para A05. Um valor inválido não
// altera o rascunho, para a mesma sessão continuar na etapa anterior.
func (r *Rascunho) AplicarDados(d Dados) error {
	nome := strings.TrimSpace(d.Nome)
	posicao := strings.TrimSpace(d.PosicaoPrincipal)
	nascimento, nascimentoValido := NormalizarNascimento(d.Nascimento)
	if nome == "" || posicao == "" || !nascimentoValido {
		return ErrDadosInvalidos
	}
	if !posicaoDaTelaValida(posicao) {
		return ErrDadosInvalidos
	}
	secundaria := strings.TrimSpace(d.PosicaoSecundaria)
	if secundaria != "" && !posicaoDaTelaValida(secundaria) {
		return ErrDadosInvalidos
	}
	if !NumeroDaCamisaValido(d.NumeroDaCamisa) {
		return ErrDadosInvalidos
	}

	r.Nome = nome
	r.Nascimento = nascimento
	r.PosicaoPrincipal = posicao
	r.PosicaoSecundaria = secundaria
	r.NumeroDaCamisa = d.NumeroDaCamisa
	r.Etapa = EtapaCategoria
	return nil
}

// ValidarParaConfirmar confere que A05 tem os dados obrigatórios de A04 e uma
// identidade local ou Google pronta para a transação.
func (r Rascunho) ValidarParaConfirmar() error {
	if r.Etapa != EtapaCategoria {
		return ErrEtapaIncompleta
	}
	if strings.TrimSpace(r.Nome) == "" ||
		strings.TrimSpace(r.Nascimento) == "" ||
		strings.TrimSpace(r.PosicaoPrincipal) == "" {
		return ErrEtapaIncompleta
	}
	if r.Email == "" && r.Telefone == "" {
		return ErrEtapaIncompleta
	}
	if r.HashDaSenha == "" && r.GoogleSub == "" {
		return ErrEtapaIncompleta
	}
	return nil
}

// EtapaPublica é a única forma do rascunho que sai na resposta HTTP. Não há
// senha, hash, token nem sub do Google.
type EtapaPublica struct {
	Etapa                string `json:"stage"`
	Identificador        string `json:"identifier,omitempty"`
	SegundoIdentificador string `json:"secondary_identifier,omitempty"`
	Email                string `json:"email,omitempty"`
	Nome                 string `json:"name,omitempty"`
	Nascimento           string `json:"birth_date,omitempty"`
	PosicaoPrincipal     string `json:"primary_position,omitempty"`
	PosicaoSecundaria    string `json:"secondary_position,omitempty"`
	NumeroDaCamisa       *int   `json:"jersey_number,omitempty"`
	UsuarioID            string `json:"user_id,omitempty"`
	Papel                string `json:"role,omitempty"`
	Status               string `json:"status,omitempty"`
	Revisao              int    `json:"revision,omitempty"`
}

// Publico devolve os campos permitidos do rascunho.
func (r Rascunho) Publico() EtapaPublica {
	return EtapaPublica{
		Etapa:                r.Etapa,
		Identificador:        r.Identificador,
		SegundoIdentificador: r.SegundoIdentificador,
		Email:                r.Email,
		Nome:                 r.Nome,
		Nascimento:           r.Nascimento,
		PosicaoPrincipal:     r.PosicaoPrincipal,
		PosicaoSecundaria:    r.PosicaoSecundaria,
		NumeroDaCamisa:       r.NumeroDaCamisa,
		UsuarioID:            r.UsuarioID,
	}
}

// Confirmacao é o resultado de A05. Criado diferencia a primeira confirmação
// (201) do reenvio idempotente (200).
type Confirmacao struct {
	UsuarioID      string
	Papel          string
	Status         string
	Revisao        int
	VersaoDaSessao int
	Criado         bool
}

// Publico devolve o corpo de A05 sem dados internos.
func (c Confirmacao) Publico() EtapaPublica {
	return EtapaPublica{
		Etapa:     EtapaConcluido,
		UsuarioID: c.UsuarioID,
		Papel:     c.Papel,
		Status:    c.Status,
		Revisao:   c.Revisao,
	}
}

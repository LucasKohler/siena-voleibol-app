package autenticacao

import (
	"context"
	"errors"
	"fmt"
	"net/mail"
	"strings"

	"github.com/jackc/pgx/v5"
)

// NormalizarIdentificador converte o identificador digitado em A02 para a
// forma canônica gravada em users: e-mail em minúsculas ou telefone em E.164
// com o Brasil como padrão (DDD + número sem o código do país vira +55...).
// Identificador que não passa na sintaxe de e-mail nem na de telefone volta
// vazio e não autentica ninguém.
func NormalizarIdentificador(valor string) string {
	valor = strings.TrimSpace(valor)
	if valor == "" {
		return ""
	}
	if strings.Contains(valor, "@") {
		return normalizarEmail(valor)
	}
	return normalizarTelefone(valor)
}

// normalizarEmail valida a sintaxe básica com net/mail e só aceita o endereço
// simples, sem nome de exibição nem comentários. A forma canônica é minúscula,
// como o CHECK de users e D1 exigem.
func normalizarEmail(valor string) string {
	endereco, err := mail.ParseAddress(valor)
	if err != nil {
		return ""
	}
	if endereco.Name != "" || endereco.Address != valor {
		return ""
	}
	return strings.ToLower(endereco.Address)
}

// normalizarTelefone descarta a formatação brasileira usual e devolve o número
// em E.164. Só aceita dígitos ASCII, espaços e os separadores de telefone; o
// primeiro dígito internacional precisa ser diferente de zero.
func normalizarTelefone(valor string) string {
	digitos := make([]byte, 0, len(valor))
	prefixoInternacional := false

	for posicao, caractere := range valor {
		switch {
		case caractere == '+' && posicao == 0 && len(digitos) == 0:
			prefixoInternacional = true
		case caractere >= '0' && caractere <= '9':
			digitos = append(digitos, byte(caractere))
		case caractere == ' ', caractere == '(', caractere == ')', caractere == '.', caractere == '-':
			// Formatação aceita: (51) 99812-4407, +55 51 99812-4407 etc.
		default:
			return ""
		}
	}

	numero := string(digitos)
	if numero == "" {
		return ""
	}

	if prefixoInternacional {
		if len(numero) < 8 || len(numero) > 15 || numero[0] == '0' {
			return ""
		}
		return "+" + numero
	}

	if strings.HasPrefix(numero, "55") && (len(numero) == 12 || len(numero) == 13) {
		return "+" + numero
	}

	// DDD + número brasileiro: 10 dígitos (fixo) ou 11 (celular). O DDD não
	// começa com zero.
	if len(numero) == 10 || len(numero) == 11 {
		if numero[0] == '0' {
			return ""
		}
		return "+55" + numero
	}
	return ""
}

// Entrar confere o identificador normalizado e a senha contra a conta local e,
// somente quando as credenciais são válidas e a conta não está recusada, grava
// a identidade na sessão atual e renova o token. Identificador desconhecido,
// conta sem hash local, hash ilegível e senha incorreta devolvem o mesmo
// resultado, com uma derivação Argon2id do mesmo perfil, sem permitir enumerar
// contas.
func (s *Sessoes) Entrar(ctx context.Context, identificador, senha string) (Estado, bool, error) {
	normalizado := NormalizarIdentificador(identificador)
	if normalizado == "" {
		conferirSenhaDeReferencia(senha)
		return Estado{}, false, nil
	}

	var (
		estado Estado
		versao int
		hash   *string
	)
	err := s.pool.QueryRow(ctx, `
SELECT id::text, role, status, session_version, password_hash
FROM users
WHERE email = $1 OR phone = $1`, normalizado).Scan(
		&estado.UsuarioID,
		&estado.Papel,
		&estado.Status,
		&versao,
		&hash,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		conferirSenhaDeReferencia(senha)
		return Estado{}, false, nil
	}
	if err != nil {
		return Estado{}, false, fmt.Errorf("consultar a conta do login: %w", err)
	}

	// Contas só com Google não têm senha local; um hash ilegível ou fora do
	// perfil também não autoriza nada. Os dois caminhos gastam a mesma
	// derivação de referência para não revelar o estado da conta.
	if hash == nil || *hash == "" {
		conferirSenhaDeReferencia(senha)
		return Estado{}, false, nil
	}
	analisado, legivel := analisarHashDeSenha(*hash)
	if !legivel {
		conferirSenhaDeReferencia(senha)
		return Estado{}, false, nil
	}
	// Senha vazia nunca autentica, mas ainda consome a derivação para manter o
	// caminho de falha comparável ao de credenciais inválidas.
	if senha == "" {
		_ = senhaConfere(senha, analisado)
		return Estado{}, false, nil
	}
	if !senhaConfere(senha, analisado) {
		return Estado{}, false, nil
	}

	// Conta recusada nunca recebe sessão. A orientação específica para a
	// recusa chega em 13.2; por ora a resposta é a mesma falha genérica.
	if estado.Status == "rejected" {
		return Estado{}, false, nil
	}

	if err := s.Promover(ctx, estado.UsuarioID, versao); err != nil {
		return Estado{}, false, fmt.Errorf("emitir a sessão do login: %w", err)
	}
	return estado, true, nil
}

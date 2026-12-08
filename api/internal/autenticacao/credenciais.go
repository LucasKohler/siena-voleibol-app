package autenticacao

import (
	"context"
	"errors"
	"fmt"
	"net/mail"
	"strings"
	"time"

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

// NormalizarTelefone valida um telefone de contato e devolve a forma E.164
// usada em athlete_profiles.contact_phone. É a mesma regra do identificador de
// login: aceita a formatação brasileira usual, exige um número com 8 a 15
// dígitos e devolve vazio quando a entrada não é um telefone válido. Os espaços
// externos são aparados antes da normalização, sem mudar as regras do login.
func NormalizarTelefone(valor string) string {
	return normalizarTelefone(strings.TrimSpace(valor))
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

// ResultadoDeEntrada reúne a decisão do login: a conta autenticada, a falha
// genérica, a conta recusada ou a espera da pausa de D3. Espera maior que zero
// responde 429 com Retry-After e nunca emite sessão; Recusada responde 403 com
// a orientação específica e também não emite sessão.
type ResultadoDeEntrada struct {
	Estado      Estado
	Autenticado bool
	Recusada    bool
	Espera      time.Duration
}

// Entrar confere o identificador normalizado e a senha contra a conta local,
// aplica o limite de tentativas por conta e, somente quando as credenciais são
// válidas e a conta não está recusada, grava a identidade na sessão atual e
// renova o token. Identificador desconhecido, conta sem hash local, hash
// ilegível e senha incorreta devolvem o mesmo resultado, com uma derivação
// Argon2id do mesmo perfil, sem permitir enumerar contas.
//
// A decisão inteira acontece em uma única transação com a linha da chave
// bloqueada: pausa, derivação da senha e atualização ou reset. Assim um login
// válido concorrente com a décima falha não apaga uma pausa recém-gravada e
// vice-versa. Durante a pausa a senha não é derivada nem o prazo é reescrito.
// A transação é confirmada antes de Sessoes.Promover para não segurar uma
// conexão do pool enquanto o armazenamento da sessão usa o pool.
func (s *Sessoes) Entrar(ctx context.Context, identificador, senha string) (ResultadoDeEntrada, error) {
	normalizado := NormalizarIdentificador(identificador)
	if normalizado == "" {
		conferirSenhaDeReferencia(senha)
		return ResultadoDeEntrada{}, nil
	}

	var (
		estado     Estado
		versao     int
		hash       *string
		encontrada = true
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
		encontrada = false
	} else if err != nil {
		return ResultadoDeEntrada{}, fmt.Errorf("consultar a conta do login: %w", err)
	}

	// A chave é a conta para identificadores cadastrados; para os desconhecidos,
	// a forma derivada compartilha a contagem entre grafias do mesmo valor.
	chave := chaveTransitoria(normalizado)
	if encontrada {
		chave = chaveDaConta(estado.UsuarioID)
	}

	// A limpeza das entradas transitórias expiradas usa a própria conexão, em
	// instrução separada da transação que segura a chave do pedido.
	if err := s.limparLimitesTransitorios(ctx); err != nil {
		return ResultadoDeEntrada{}, err
	}

	// Read Committed explícito: depois de esperar a linha do limite, a
	// releitura da conta precisa enxergar o commit de uma troca de senha
	// concorrente, mesmo que outra configuração de banco seja o padrão.
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return ResultadoDeEntrada{}, fmt.Errorf("abrir a transação do limite: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	limite, err := travarEstadoDoLimite(ctx, tx, chave)
	if err != nil {
		return ResultadoDeEntrada{}, fmt.Errorf("consultar o limite do login: %w", err)
	}

	// A conta pode ter mudado enquanto a requisição esperava a linha do
	// limite: uma redefinição de senha de A20 grava o hash novo e incrementa a
	// versão antes de limpar o limite. Relemos o estado atual, sem bloquear a
	// conta, para manter a ordem de bloqueios do reset (conta antes do limite)
	// e ainda assim conferir a senha e emitir a sessão com a versão vigente.
	if encontrada {
		estado, versao, hash, encontrada, err = relerContaDoLogin(ctx, tx, estado.UsuarioID)
		if err != nil {
			return ResultadoDeEntrada{}, err
		}
	}

	// O relógio é consultado depois do bloqueio. Até o prazo exato a pausa
	// ainda vale; durante ela nada é escrito e a senha não é derivada.
	agora := s.relogio()
	if limite.pausaAte != nil && limite.pausaAte.After(agora) {
		espera := limite.pausaAte.Sub(agora)
		if err := tx.Commit(ctx); err != nil {
			return ResultadoDeEntrada{}, fmt.Errorf("confirmar a pausa do login: %w", err)
		}
		return ResultadoDeEntrada{Espera: espera}, nil
	}

	// Contas só com Google não têm senha local; um hash ilegível ou fora do
	// perfil também não autoriza nada. Os caminhos de falha gastam a mesma
	// derivação de referência para não revelar o estado da conta.
	credenciaisValidas := false
	switch {
	case !encontrada || hash == nil || *hash == "":
		conferirSenhaDeReferencia(senha)
	case senha == "":
		conferirSenhaDeReferencia(senha)
	default:
		analisado, legivel := analisarHashDeSenha(*hash)
		if !legivel {
			conferirSenhaDeReferencia(senha)
			break
		}
		credenciaisValidas = senhaConfere(senha, analisado)
	}

	if encontrada && credenciaisValidas {
		// Conta recusada nunca recebe sessão. A orientação específica para a
		// recusa volta ao chamador; o acesso barrado não zera o limite de
		// tentativas.
		if estado.Status == "rejected" {
			if err := tx.Commit(ctx); err != nil {
				return ResultadoDeEntrada{}, fmt.Errorf("confirmar a recusa do login: %w", err)
			}
			return ResultadoDeEntrada{Recusada: true}, nil
		}

		// O reset do limite e a confirmação da transação acontecem antes de
		// Sessoes.Promover, que usa o pool pelo armazenamento da sessão.
		if _, err := tx.Exec(ctx, `DELETE FROM login_limits WHERE subject = $1`, chave); err != nil {
			return ResultadoDeEntrada{}, fmt.Errorf("zerar o limite do login: %w", err)
		}
		if err := tx.Commit(ctx); err != nil {
			return ResultadoDeEntrada{}, fmt.Errorf("confirmar o login: %w", err)
		}
		if err := s.Promover(ctx, estado.UsuarioID, versao); err != nil {
			return ResultadoDeEntrada{}, fmt.Errorf("emitir a sessão do login: %w", err)
		}
		estado.VersaoDaSessao = versao
		return ResultadoDeEntrada{Estado: estado, Autenticado: true}, nil
	}

	espera, err := atualizarFalha(ctx, tx, chave, limite, agora)
	if err != nil {
		return ResultadoDeEntrada{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return ResultadoDeEntrada{}, fmt.Errorf("confirmar a falha do limite: %w", err)
	}
	return ResultadoDeEntrada{Espera: espera}, nil
}

// relerContaDoLogin devolve papel, status, versão e hash atuais da conta depois
// que a requisição adquiriu o bloqueio da linha do limite. A consulta é uma
// leitura simples, sem bloqueio da conta: o reset de A20 segura a conta antes
// de limpar o limite e a ordem inversa poderia formar um ciclo. Em Read
// Committed, cada instrução enxerga o último commit, então uma troca de senha
// concluída durante a espera já aparece aqui.
func relerContaDoLogin(ctx context.Context, tx pgx.Tx, usuarioID string) (Estado, int, *string, bool, error) {
	var (
		estado Estado
		versao int
		hash   *string
	)
	err := tx.QueryRow(ctx, `
SELECT role, status, session_version, password_hash
FROM users
WHERE id = $1::uuid`, usuarioID).Scan(
		&estado.Papel,
		&estado.Status,
		&versao,
		&hash,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return Estado{}, 0, nil, false, nil
	}
	if err != nil {
		return Estado{}, 0, nil, false, fmt.Errorf("reler a conta do login: %w", err)
	}
	estado.UsuarioID = usuarioID
	return estado, versao, hash, true, nil
}

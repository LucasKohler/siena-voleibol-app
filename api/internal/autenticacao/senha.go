package autenticacao

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"strconv"
	"strings"
	"unicode"

	"golang.org/x/crypto/argon2"
)

// CriterioDeSenha identifica um critério da política de senha aprovada em D1.
type CriterioDeSenha string

const (
	// CriterioComprimento exige pelo menos nove caracteres.
	CriterioComprimento CriterioDeSenha = "comprimento"
	// CriterioMaiuscula exige ao menos uma letra maiúscula.
	CriterioMaiuscula CriterioDeSenha = "maiuscula"
	// CriterioNumero exige ao menos um dígito.
	CriterioNumero CriterioDeSenha = "numero"
	// CriterioSimbolo exige ao menos uma pontuação ou símbolo Unicode.
	CriterioSimbolo CriterioDeSenha = "simbolo"
)

const (
	comprimentoMinimoDaSenha = 9

	// Perfil Argon2id do app, o segundo recomendado pelo OWASP Password
	// Storage Cheat Sheet: 19 MiB de memória, duas iterações e um grau de
	// paralelismo. O perfil fica gravado no hash PHC e é o único aceito na
	// conferência; qualquer custo diferente é recusado antes de derivar.
	memoriaDoArgon2id     uint32 = 19456
	iteracoesDoArgon2id   uint32 = 2
	paralelismoDoArgon2id uint8  = 1
	tamanhoDoSalt                = 16
	tamanhoDoResumo              = 32

	// tamanhoMaximoDoHash limita o PHC aceito antes de dividir, decodificar ou
	// derivar. O hash gerado pelo app tem menos de 100 bytes.
	tamanhoMaximoDoHash = 256

	// hashDeReferencia é um PHC sintético, sem senha real, conferido quando a
	// conta não existe ou não tem hash local legível. Assim todo caminho de
	// falha gasta uma derivação Argon2id do mesmo perfil e não denuncia o
	// identificador nem o estado do hash.
	hashDeReferencia = "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
)

// ValidarSenha devolve os critérios não atendidos, na ordem comprimento,
// maiuscula, numero e simbolo, ou um slice vazio quando a senha atende à
// política. A mesma função é usada pelas operações de senha (A03/A20) e pelo
// login, sem aplicar a política no hash: contas antigas continuam entrando.
func ValidarSenha(senha string) []CriterioDeSenha {
	var (
		temComprimento = len([]rune(senha)) >= comprimentoMinimoDaSenha
		temMaiuscula   bool
		temNumero      bool
		temSimbolo     bool
	)
	for _, caractere := range senha {
		switch {
		case unicode.IsUpper(caractere):
			temMaiuscula = true
		case unicode.IsDigit(caractere):
			temNumero = true
		case unicode.IsPunct(caractere) || unicode.IsSymbol(caractere):
			// Símbolo é pontuação ou símbolo Unicode. Caracteres de controle,
			// marcas combinantes, espaços e letras não contam.
			temSimbolo = true
		}
	}

	faltando := make([]CriterioDeSenha, 0, 4)
	if !temComprimento {
		faltando = append(faltando, CriterioComprimento)
	}
	if !temMaiuscula {
		faltando = append(faltando, CriterioMaiuscula)
	}
	if !temNumero {
		faltando = append(faltando, CriterioNumero)
	}
	if !temSimbolo {
		faltando = append(faltando, CriterioSimbolo)
	}
	return faltando
}

// GerarHashDeSenha devolve o hash Argon2id da senha em formato PHC, com salt
// aleatório por chamada. A política é validada separadamente por ValidarSenha:
// gerar o hash de uma senha anterior aos critérios atuais continua possível.
func GerarHashDeSenha(senha string) (string, error) {
	salt := make([]byte, tamanhoDoSalt)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("gerar o salt da senha: %w", err)
	}

	resumo := argon2.IDKey([]byte(senha), salt, iteracoesDoArgon2id, memoriaDoArgon2id, paralelismoDoArgon2id, tamanhoDoResumo)

	return fmt.Sprintf(
		"$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version,
		memoriaDoArgon2id,
		iteracoesDoArgon2id,
		paralelismoDoArgon2id,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(resumo),
	), nil
}

// hashAnalisado é o PHC já validado, pronto para derivar sem alocar nada fora
// do perfil suportado.
type hashAnalisado struct {
	salt   []byte
	resumo []byte
}

// ConferirSenha informa se a senha corresponde ao hash PHC armazenado. Senha
// ou hash vazio, hash longo demais, malformado, de outro algoritmo, fora do
// perfil Argon2id do app ou com salt/digest de tamanho inesperado é recusado.
func ConferirSenha(senha, hashArmazenado string) bool {
	if senha == "" || hashArmazenado == "" {
		return false
	}
	analisado, ok := analisarHashDeSenha(hashArmazenado)
	if !ok {
		return false
	}
	return senhaConfere(senha, analisado)
}

// analisarHashDeSenha valida e decodifica o PHC. Toda checagem de tamanho e de
// custo acontece aqui, antes da derivação de chave.
func analisarHashDeSenha(hashArmazenado string) (hashAnalisado, bool) {
	if len(hashArmazenado) < 40 || len(hashArmazenado) > tamanhoMaximoDoHash {
		return hashAnalisado{}, false
	}

	partes := strings.Split(hashArmazenado, "$")
	if len(partes) != 6 || partes[0] != "" || partes[1] != "argon2id" {
		return hashAnalisado{}, false
	}

	if !strings.HasPrefix(partes[2], "v=") {
		return hashAnalisado{}, false
	}
	versao, err := strconv.Atoi(strings.TrimPrefix(partes[2], "v="))
	if err != nil || versao != argon2.Version {
		return hashAnalisado{}, false
	}

	memoria, iteracoes, paralelismo, ok := lerParametrosDoArgon2id(partes[3])
	if !ok {
		return hashAnalisado{}, false
	}
	// Só o perfil suportado pelo app é aceito. Um custo maior nunca chega a
	// consumir memória ou tempo na verificação.
	if memoria != memoriaDoArgon2id || iteracoes != iteracoesDoArgon2id || paralelismo != paralelismoDoArgon2id {
		return hashAnalisado{}, false
	}

	salt, err := decodificarBase64(partes[4])
	if err != nil || len(salt) != tamanhoDoSalt {
		return hashAnalisado{}, false
	}
	resumo, err := decodificarBase64(partes[5])
	if err != nil || len(resumo) != tamanhoDoResumo {
		return hashAnalisado{}, false
	}

	return hashAnalisado{salt: salt, resumo: resumo}, true
}

// senhaConfere deriva com o perfil do app e compara em tempo constante. Recebe
// o hash já validado para poder ser usado também pelo caminho de referência.
func senhaConfere(senha string, analisado hashAnalisado) bool {
	calculado := argon2.IDKey([]byte(senha), analisado.salt, iteracoesDoArgon2id, memoriaDoArgon2id, paralelismoDoArgon2id, uint32(len(analisado.resumo)))
	return subtle.ConstantTimeCompare(calculado, analisado.resumo) == 1
}

// lerParametrosDoArgon2id aceita exatamente m, t e p, cada um uma vez.
func lerParametrosDoArgon2id(valor string) (uint32, uint32, uint8, bool) {
	var (
		memoria     uint32
		iteracoes   uint32
		paralelismo uint8
	)
	chaves := strings.Split(valor, ",")
	if len(chaves) != 3 {
		return 0, 0, 0, false
	}

	for _, chave := range chaves {
		nome, numero, achou := strings.Cut(chave, "=")
		if !achou {
			return 0, 0, 0, false
		}
		switch nome {
		case "m":
			if memoria != 0 {
				return 0, 0, 0, false
			}
			convertido, err := strconv.ParseUint(numero, 10, 32)
			if err != nil {
				return 0, 0, 0, false
			}
			memoria = uint32(convertido)
		case "t":
			if iteracoes != 0 {
				return 0, 0, 0, false
			}
			convertido, err := strconv.ParseUint(numero, 10, 32)
			if err != nil {
				return 0, 0, 0, false
			}
			iteracoes = uint32(convertido)
		case "p":
			if paralelismo != 0 {
				return 0, 0, 0, false
			}
			convertido, err := strconv.ParseUint(numero, 10, 8)
			if err != nil {
				return 0, 0, 0, false
			}
			paralelismo = uint8(convertido)
		default:
			return 0, 0, 0, false
		}
	}

	if memoria == 0 || iteracoes == 0 || paralelismo == 0 {
		return 0, 0, 0, false
	}
	return memoria, iteracoes, paralelismo, true
}

// decodificarBase64 aceita o formato PHC sem padding e, por compatibilidade,
// o base64 padrão com padding.
func decodificarBase64(valor string) ([]byte, error) {
	if decodificado, err := base64.RawStdEncoding.DecodeString(valor); err == nil {
		return decodificado, nil
	}
	return base64.StdEncoding.DecodeString(valor)
}

// conferirSenhaDeReferencia gasta uma derivação completa do perfil do app sem
// revelar se o identificador existe, se a conta tem hash local ou se o hash é
// legível. Deriva mesmo para senha vazia, para não encurtar o caminho de falha.
func conferirSenhaDeReferencia(senha string) {
	analisado, ok := analisarHashDeSenha(hashDeReferencia)
	if !ok {
		return
	}
	_ = senhaConfere(senha, analisado)
}

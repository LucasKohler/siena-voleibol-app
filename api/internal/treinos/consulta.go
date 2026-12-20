package treinos

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// colunasDaSessao mantém a mesma projeção do DTO em todas as leituras.
const colunasDaSessao = `
SELECT id::text, category_id, title, starts_at, ends_at, location, notes, revision
FROM training_sessions`

// SessaoDaAgenda é a projeção enxuta do treino para a agenda unificada:
// somente identidade, título, início e local, sem categoria, revisão,
// observações nem resposta de presença.
type SessaoDaAgenda struct {
	ID     string    `json:"id"`
	Titulo string    `json:"titulo"`
	Inicio time.Time `json:"inicio"`
	Local  string    `json:"local"`
}

// truncarEmMicrossegundos normaliza o instante para a granularidade que o
// pgx grava e compara no PostgreSQL.
func truncarEmMicrossegundos(instante time.Time) time.Time {
	return instante.Truncate(time.Microsecond)
}

// Proximo devolve o primeiro treino futuro da categoria do atleta, com a
// resposta do próprio titular. Empates de início são desempatados pelo ID, a
// mesma ordenação usada pela Home e por A13. Sem sessão elegível devolve nil,
// que o handler escreve como null.
func (s *Servico) Proximo(ctx context.Context, usuarioID string, versaoDaSessao int) (*ProximoTreino, error) {
	var proximo *ProximoTreino

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDoAtleta(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}

		var (
			item ProximoTreino
			fim  sql.NullTime
		)
		err = leitor.QueryRow(ctx, `
SELECT t.id::text,
       t.starts_at,
       t.ends_at,
       t.location,
       COALESCE(a.status, 'pending')
FROM training_sessions t
LEFT JOIN training_attendance a
       ON a.training_id = t.id
      AND a.athlete_id = $2::uuid
WHERE t.category_id = $1
  AND t.starts_at > $3
ORDER BY t.starts_at, t.id
LIMIT 1`, categoria, usuarioID, truncarEmMicrossegundos(s.agora())).Scan(
			&item.ID,
			&item.Inicio,
			&fim,
			&item.Local,
			&item.Resposta,
		)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("consultar o próximo treino: %w", err)
		}
		if fim.Valid {
			valor := fim.Time
			item.Fim = &valor
		}
		proximo = &item
		return nil
	})
	if err != nil {
		return nil, err
	}
	return proximo, nil
}

// ListarDoAtleta devolve as sessões da categoria do atleta no recorte civil
// recebido. `de` e `ate` são inclusivos e opcionais; sem eles, a faixa é
// aberta. A lista sai ordenada por início e ID.
func (s *Servico) ListarDoAtleta(ctx context.Context, usuarioID string, versaoDaSessao int, de, ate string) ([]Sessao, error) {
	var sessoes []Sessao

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDoAtleta(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}

		condicao, argumentos, err := filtrosDaFaixaCivil(categoria, de, ate)
		if err != nil {
			return err
		}
		sessoes, err = consultarSessoes(ctx, leitor, condicao, argumentos)
		return err
	})
	if err != nil {
		return nil, err
	}
	return sessoes, nil
}

// ProjetarSessoesDaAgenda projeta as sessões da categoria já autorizada,
// com início no intervalo semiaberto [inicio, fim), na visão já aberta
// pelo chamador. A agenda unificada compõe esta projeção na mesma
// transação em que valida a sessão, para que uma reclassificação
// concorrente não misture categorias; a autorização é responsabilidade
// do chamador e não é refeita aqui.
func ProjetarSessoesDaAgenda(ctx context.Context, leitor leitorSQL, categoria string, inicio, fim time.Time) ([]SessaoDaAgenda, error) {
	return consultarSessoesDaAgenda(ctx, leitor,
		`AND starts_at >= $2 AND starts_at < $3`,
		[]any{categoria, truncarEmMicrossegundos(inicio), truncarEmMicrossegundos(fim)}, 0)
}

// ProjetarProximasSessoesDaAgenda projeta, na visão já aberta pelo
// chamador, as primeiras sessões da categoria já autorizada com início
// estritamente depois do instante informado, com o limite por origem
// aplicado antes da combinação das fontes. A autorização é
// responsabilidade do chamador.
func ProjetarProximasSessoesDaAgenda(ctx context.Context, leitor leitorSQL, categoria string, depois time.Time, limite int) ([]SessaoDaAgenda, error) {
	return consultarSessoesDaAgenda(ctx, leitor,
		`AND starts_at > $2`,
		[]any{categoria, truncarEmMicrossegundos(depois)}, limite)
}

// consultarSessoesDaAgenda lê a projeção enxuta da agenda na condição e
// nos argumentos recebidos, sempre com a categoria como primeiro
// argumento. Limite positivo acrescenta LIMIT ao final da ordenação.
func consultarSessoesDaAgenda(ctx context.Context, leitor leitorSQL, condicao string, argumentos []any, limite int) ([]SessaoDaAgenda, error) {
	consulta := `
SELECT id::text, title, starts_at, location
FROM training_sessions
WHERE category_id = $1
` + condicao + `
ORDER BY starts_at, id`
	if limite > 0 {
		argumentos = append(argumentos, limite)
		consulta += fmt.Sprintf(" LIMIT $%d", len(argumentos))
	}

	linhas, err := leitor.Query(ctx, consulta, argumentos...)
	if err != nil {
		return nil, fmt.Errorf("consultar as sessões da agenda: %w", err)
	}
	defer linhas.Close()

	sessoes := make([]SessaoDaAgenda, 0)
	for linhas.Next() {
		var sessao SessaoDaAgenda
		if err := linhas.Scan(&sessao.ID, &sessao.Titulo, &sessao.Inicio, &sessao.Local); err != nil {
			return nil, fmt.Errorf("ler a sessão da agenda: %w", err)
		}
		sessoes = append(sessoes, sessao)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("ler as sessões da agenda: %w", err)
	}
	return sessoes, nil
}

// ListarDoAdmin devolve todas as sessões da categoria selecionada em B03. A
// categoria é obrigatória e precisa existir no catálogo.
func (s *Servico) ListarDoAdmin(ctx context.Context, usuarioID string, versaoDaSessao int, categoria string) ([]Sessao, error) {
	var sessoes []Sessao

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		if err := validarAdmin(ctx, leitor, usuarioID, versaoDaSessao); err != nil {
			return err
		}
		if err := categoriaNoCatalogo(ctx, leitor, categoria); err != nil {
			return err
		}

		var err error
		sessoes, err = consultarSessoes(ctx, leitor, `WHERE category_id = $1`, []any{categoria})
		return err
	})
	if err != nil {
		return nil, err
	}
	return sessoes, nil
}

// DetalheDoAtleta devolve a sessão da categoria do titular, o prazo, a
// distribuição e os confirmados. A identidade e a justificativa das ausências
// de terceiros nunca entram neste DTO.
func (s *Servico) DetalheDoAtleta(ctx context.Context, usuarioID string, versaoDaSessao int, treinoID string) (DetalheDoAtleta, error) {
	var detalhe DetalheDoAtleta

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDoAtleta(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}
		sessao, err := consultarSessao(ctx, leitor, treinoID, &categoria)
		if err != nil {
			return err
		}
		presencas, err := projetarPresencas(ctx, leitor, sessao, categoria)
		if err != nil {
			return err
		}
		detalhe = montarDetalheDoAtleta(sessao, presencas, usuarioID, s.agora())
		return nil
	})
	if err != nil {
		return DetalheDoAtleta{}, err
	}
	return detalhe, nil
}

// DetalheDoAdmin devolve a sessão pelo ID e as três listas nominais. Só a
// visão administrativa projeta motivo e observação das ausências.
func (s *Servico) DetalheDoAdmin(ctx context.Context, usuarioID string, versaoDaSessao int, treinoID string) (DetalheDoAdmin, error) {
	var detalhe DetalheDoAdmin

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		if err := validarAdmin(ctx, leitor, usuarioID, versaoDaSessao); err != nil {
			return err
		}
		sessao, err := consultarSessao(ctx, leitor, treinoID, nil)
		if err != nil {
			return err
		}
		presencas, err := projetarPresencas(ctx, leitor, sessao, sessao.Categoria)
		if err != nil {
			return err
		}
		detalhe = montarDetalheDoAdmin(sessao, presencas, s.agora())
		return nil
	})
	if err != nil {
		return DetalheDoAdmin{}, err
	}
	return detalhe, nil
}

// filtrosDaFaixaCivil monta a condição da lista do atleta, sempre com a
// categoria como primeiro argumento.
func filtrosDaFaixaCivil(categoria, de, ate string) (string, []any, error) {
	condicao := `WHERE category_id = $1`
	argumentos := []any{categoria}

	if de != "" {
		inicio, err := inicioDaDataCivil(de)
		if err != nil {
			return "", nil, err
		}
		argumentos = append(argumentos, inicio)
		condicao += fmt.Sprintf(" AND starts_at >= $%d", len(argumentos))
	}

	if ate != "" {
		dia, err := inicioDaDataCivil(ate)
		if err != nil {
			return "", nil, err
		}
		argumentos = append(argumentos, dia.AddDate(0, 0, 1))
		condicao += fmt.Sprintf(" AND starts_at < $%d", len(argumentos))
	}

	return condicao, argumentos, nil
}

// consultarSessoes lê o DTO completo na ordenação estável de início e ID.
func consultarSessoes(ctx context.Context, leitor leitorSQL, condicao string, argumentos []any) ([]Sessao, error) {
	linhas, err := leitor.Query(ctx, colunasDaSessao+"\n"+condicao+`
ORDER BY starts_at, id`, argumentos...)
	if err != nil {
		return nil, fmt.Errorf("consultar as sessões de treino: %w", err)
	}
	defer linhas.Close()

	sessoes := make([]Sessao, 0)
	for linhas.Next() {
		sessao, err := escanearSessao(linhas)
		if err != nil {
			return nil, fmt.Errorf("ler a sessão de treino: %w", err)
		}
		sessoes = append(sessoes, sessao)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("ler as sessões de treino: %w", err)
	}
	return sessoes, nil
}

// consultarSessao busca uma sessão pelo ID, opcionalmente recortada pela
// categoria. ID malformado responde como sessão inexistente.
func consultarSessao(ctx context.Context, leitor leitorSQL, treinoID string, categoria *string) (Sessao, error) {
	if !idDeTreinoValido(treinoID) {
		return Sessao{}, ErrNaoEncontrado
	}

	consulta := colunasDaSessao + `
WHERE id = $1::uuid`
	argumentos := []any{treinoID}
	if categoria != nil {
		consulta += ` AND category_id = $2`
		argumentos = append(argumentos, *categoria)
	}

	sessao, err := escanearSessao(leitor.QueryRow(ctx, consulta, argumentos...))
	if errors.Is(err, pgx.ErrNoRows) {
		return Sessao{}, ErrNaoEncontrado
	}
	if err != nil {
		return Sessao{}, fmt.Errorf("consultar a sessão de treino: %w", err)
	}
	return sessao, nil
}

// linhaDePresenca é uma linha da única consulta que cruza o elenco ativo com
// as respostas da sessão. Ela evita N+1 e mantém denominador e listas sobre a
// mesma leitura.
type linhaDePresenca struct {
	AtletaID   string
	Nome       string
	Posicao    string
	Estado     string
	Motivo     sql.NullString
	Observacao sql.NullString
	Revisao    int
}

// projetarPresencas devolve todos os atletas ativos da categoria da sessão,
// com estado pending implícito para quem não tem linha de resposta.
func projetarPresencas(ctx context.Context, leitor leitorSQL, sessao Sessao, categoria string) ([]linhaDePresenca, error) {
	linhas, err := leitor.Query(ctx, `
SELECT u.id::text,
       p.name,
       p.primary_position,
       COALESCE(a.status, 'pending'),
       a.reason,
       a.note,
       COALESCE(a.revision, 0)
FROM users u
JOIN athlete_profiles p ON p.user_id = u.id
LEFT JOIN training_attendance a
       ON a.athlete_id = u.id
      AND a.training_id = $2::uuid
WHERE u.role = 'athlete'
  AND u.status = 'active'
  AND p.category_id = $1
ORDER BY p.name, u.id`, categoria, sessao.ID)
	if err != nil {
		return nil, fmt.Errorf("consultar as presenças do treino: %w", err)
	}
	defer linhas.Close()

	presencas := make([]linhaDePresenca, 0)
	for linhas.Next() {
		var linha linhaDePresenca
		if err := linhas.Scan(
			&linha.AtletaID,
			&linha.Nome,
			&linha.Posicao,
			&linha.Estado,
			&linha.Motivo,
			&linha.Observacao,
			&linha.Revisao,
		); err != nil {
			return nil, fmt.Errorf("ler a presença do treino: %w", err)
		}
		presencas = append(presencas, linha)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("ler as presenças do treino: %w", err)
	}
	return presencas, nil
}

// montarDetalheDoAtleta separa a distribuição dos confirmados e localiza a
// resposta do titular.
func montarDetalheDoAtleta(sessao Sessao, presencas []linhaDePresenca, usuarioID string, agora time.Time) DetalheDoAtleta {
	prazo := sessao.Inicio.Add(-3 * time.Hour)
	detalhe := DetalheDoAtleta{
		Sessao:         sessao,
		PrazoResposta:  prazo,
		RespostaAberta: agora.Before(prazo),
		Totais:         Totais{Total: len(presencas)},
		Confirmados:    make([]Confirmado, 0),
		Resposta:       RespostaDoAtleta{Estado: "pending"},
	}

	for _, presenca := range presencas {
		switch presenca.Estado {
		case "going":
			detalhe.Totais.Going++
			detalhe.Confirmados = append(detalhe.Confirmados, Confirmado{
				Nome:    presenca.Nome,
				Posicao: presenca.Posicao,
			})
		case "absent":
			detalhe.Totais.Absent++
		default:
			detalhe.Totais.Pending++
		}
		if presenca.AtletaID == usuarioID {
			detalhe.Resposta = respostaDoTitular(presenca)
		}
	}

	return detalhe
}

// montarDetalheDoAdmin separa as três listas nominais do acompanhamento.
func montarDetalheDoAdmin(sessao Sessao, presencas []linhaDePresenca, agora time.Time) DetalheDoAdmin {
	prazo := sessao.Inicio.Add(-3 * time.Hour)
	detalhe := DetalheDoAdmin{
		Sessao:         sessao,
		PrazoResposta:  prazo,
		RespostaAberta: agora.Before(prazo),
		Totais:         Totais{Total: len(presencas)},
		Confirmados:    make([]ConfirmadoDoAdmin, 0),
		Ausentes:       make([]Ausente, 0),
		Pendentes:      make([]Pendente, 0),
	}

	for _, presenca := range presencas {
		switch presenca.Estado {
		case "going":
			detalhe.Totais.Going++
			detalhe.Confirmados = append(detalhe.Confirmados, ConfirmadoDoAdmin{
				ID:      presenca.AtletaID,
				Nome:    presenca.Nome,
				Posicao: presenca.Posicao,
			})
		case "absent":
			detalhe.Totais.Absent++
			ausente := Ausente{
				ID:     presenca.AtletaID,
				Nome:   presenca.Nome,
				Motivo: motivoDaAPI(presenca.Motivo),
			}
			if presenca.Observacao.Valid {
				valor := presenca.Observacao.String
				ausente.Observacao = &valor
			}
			detalhe.Ausentes = append(detalhe.Ausentes, ausente)
		default:
			detalhe.Totais.Pending++
			detalhe.Pendentes = append(detalhe.Pendentes, Pendente{
				ID:   presenca.AtletaID,
				Nome: presenca.Nome,
			})
		}
	}

	return detalhe
}

// respostaDoTitular traduz a linha do próprio atleta para o DTO de A13/A14.
func respostaDoTitular(presenca linhaDePresenca) RespostaDoAtleta {
	resposta := RespostaDoAtleta{
		Estado:  presenca.Estado,
		Revisao: presenca.Revisao,
	}
	if presenca.Estado != "absent" {
		return resposta
	}
	resposta.Motivo = motivoDaAPI(presenca.Motivo)
	if presenca.Observacao.Valid {
		valor := presenca.Observacao.String
		resposta.Observacao = &valor
	}
	return resposta
}

// motivosDaAPI mantém os valores estáveis do contrato HTTP, independentes dos
// rótulos em inglês gravados no banco.
var motivosDaAPI = map[string]string{
	"work":    "trabalho",
	"studies": "estudos",
	"health":  "saude",
	"travel":  "viagem",
	"injury":  "lesao",
	"other":   "outro",
}

func motivoDaAPI(motivo sql.NullString) *string {
	if !motivo.Valid {
		return nil
	}
	valor, ok := motivosDaAPI[motivo.String]
	if !ok {
		return nil
	}
	return &valor
}

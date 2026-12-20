package agenda

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/ligas"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/treinos"
)

// ItemDaAgenda é um item do calendário mensal unificado. A origem
// distingue a fonte; o tipo é o slug de B08 para o evento do clube,
// "competicao" para a etapa de liga e "treino" para a sessão de treino.
// O destino interno é resolvido no servidor a partir do UUID.
type ItemDaAgenda struct {
	Origem           string    `json:"origem"`
	ID               string    `json:"id"`
	Tipo             string    `json:"tipo"`
	Titulo           string    `json:"titulo"`
	Inicio           time.Time `json:"inicio"`
	Local            string    `json:"local"`
	Destino          string    `json:"destino"`
	ConvocacaoAberta bool      `json:"convocacao_aberta,omitempty"`
}

// ItemProximoDaAgenda é um item no contrato do card Agenda da Home:
// sem a origem, com o tipo "evento" para o evento do clube,
// "competicao" para a etapa de liga e "treino" para a sessão.
type ItemProximoDaAgenda struct {
	ID      string    `json:"id"`
	Tipo    string    `json:"tipo"`
	Titulo  string    `json:"titulo"`
	Inicio  time.Time `json:"inicio"`
	Local   string    `json:"local"`
	Destino string    `json:"destino"`
}

// ItensDoMes é a página mensal devolvida ao calendário de A09: o mês
// civil do clube normalizado e os itens das três origens na janela.
type ItensDoMes struct {
	Mes   string
	Itens []ItemDaAgenda
}

// DetalheDoAtleta é a leitura direta de A10 de um evento vigente visível
// à sessão. Descrição omitida quando nula; nenhum campo interno (categoria,
// revisão ou cancelamento) entra na projeção.
type DetalheDoAtleta struct {
	ID        string    `json:"id"`
	Tipo      string    `json:"tipo"`
	Titulo    string    `json:"titulo"`
	Inicio    time.Time `json:"inicio"`
	Local     string    `json:"local"`
	Descricao *string   `json:"descricao,omitempty"`
}

// Aniversariante é a projeção de A10: nome, dia e mês do nascimento, sem
// ano, idade ou contato. Categoria e posição principal são opcionais e
// ajudam a identificar o aniversariante sem revelar dados de nascimento.
type Aniversariante struct {
	Nome             string `json:"nome"`
	Dia              int    `json:"dia"`
	Mes              int    `json:"mes"`
	CategoriaNome    string `json:"categoria_nome"`
	PosicaoPrincipal string `json:"posicao_principal"`
}

// Aniversarios é a resposta de A10: o mês e o dia correntes no fuso do
// clube, numéricos, os aniversariantes ativos do mês em todo o clube e a
// lista do mês seguinte, já tratando a virada de dezembro para janeiro.
type Aniversarios struct {
	Mes             int              `json:"mes"`
	Hoje            int              `json:"hoje"`
	Aniversariantes []Aniversariante `json:"aniversariantes"`
	MesSeguinte     []Aniversariante `json:"mes_seguinte"`
}

// proximoMes devolve o mês civil seguinte, com dezembro voltando para
// janeiro. Valor fora de 1–12 vale janeiro, sem pânico.
func proximoMes(mes int) int {
	if mes < 1 || mes > 12 {
		return 1
	}
	return mes%12 + 1
}

// maximoDeProximosPorOrigem é o limite aplicado em cada fonte antes da
// combinação dos próximos itens da Home.
const maximoDeProximosPorOrigem = 3

var formatoDoMesCivil = regexp.MustCompile(`^\d{4}-\d{2}$`)

// truncarEmMicrossegundos normaliza o instante para a granularidade que o
// pgx compara no PostgreSQL.
func truncarEmMicrossegundos(instante time.Time) time.Time {
	return instante.Truncate(time.Microsecond)
}

// janelaDoMes converte o mês AAAA-MM na janela civil semiaberta do clube
// [dia 1 às 00:00, dia 1 do mês seguinte às 00:00). Mês vazio vale o mês
// corrente do relógio informado; forma fora de AAAA-MM ou mês fora de
// 01–12 responde ErrValidacao.
func janelaDoMes(mes string, agora time.Time) (string, time.Time, time.Time, error) {
	texto := strings.TrimSpace(mes)
	if texto == "" {
		texto = agora.In(fusoDoClube).Format("2006-01")
	}
	if !formatoDoMesCivil.MatchString(texto) {
		return "", time.Time{}, time.Time{}, ErrValidacao
	}
	inicio, err := time.ParseInLocation("2006-01", texto, fusoDoClube)
	if err != nil {
		return "", time.Time{}, time.Time{}, ErrValidacao
	}
	return inicio.Format("2006-01"), inicio, inicio.AddDate(0, 1, 0), nil
}

// ItensDoMes projeta o calendário mensal unificado de A09 na categoria
// aprovada da ficha da sessão: eventos vigentes da categoria ou gerais,
// etapas não canceladas e treinos da própria categoria, ordenados por
// início, origem e UUID. A categoria é revalidada e as três fontes são
// lidas na mesma visão repetível somente leitura, então uma
// reclassificação concorrente não mistura categorias na resposta e a
// falha de qualquer fonte devolve erro sem lista parcial.
func (s *Servico) ItensDoMes(ctx context.Context, usuarioID string, versaoDaSessao int, mes string) (ItensDoMes, error) {
	agora := s.agora()
	texto, inicio, fim, err := janelaDoMes(mes, agora)
	if err != nil {
		return ItensDoMes{}, err
	}

	var itens []ItemDaAgenda
	err = s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDoAtleta(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}
		eventos, err := consultarEventosDoAtleta(ctx, leitor,
			`AND starts_at >= $2 AND starts_at < $3`, []any{categoria, inicio, fim}, 0)
		if err != nil {
			return err
		}
		etapas, err := ligas.ProjetarEtapasDaAgenda(ctx, leitor, categoria, inicio, fim, agora)
		if err != nil {
			return err
		}
		sessoes, err := treinos.ProjetarSessoesDaAgenda(ctx, leitor, categoria, inicio, fim)
		if err != nil {
			return err
		}
		itens = combinarItens(eventos, etapas, sessoes)
		return nil
	})
	if err != nil {
		return ItensDoMes{}, err
	}
	return ItensDoMes{Mes: texto, Itens: itens}, nil
}

// ProximosItens projeta até três atividades com início estritamente
// futuro em relação ao relógio da API, no mesmo recorte da sessão do
// calendário. O limite de três é aplicado em cada origem antes da
// combinação; categoria e fontes leem o mesmo instantâneo. Em A08 (Base)
// o bloco de liga não existe: as etapas não são projetadas antes do
// limite, para não esconderem treinos e eventos seguintes.
func (s *Servico) ProximosItens(ctx context.Context, usuarioID string, versaoDaSessao int) ([]ItemProximoDaAgenda, error) {
	var proximos []ItemProximoDaAgenda
	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, nivel, err := categoriaENivelDoAtleta(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}
		agora := truncarEmMicrossegundos(s.agora().UTC())
		eventos, err := consultarEventosDoAtleta(ctx, leitor,
			`AND starts_at > $2`, []any{categoria, agora}, maximoDeProximosPorOrigem)
		if err != nil {
			return err
		}
		var etapas []ligas.EtapaDaAgenda
		if !strings.EqualFold(nivel, "base") {
			etapas, err = ligas.ProjetarProximasEtapasDaAgenda(ctx, leitor, categoria, agora, maximoDeProximosPorOrigem, agora)
			if err != nil {
				return err
			}
		}
		sessoes, err := treinos.ProjetarProximasSessoesDaAgenda(ctx, leitor, categoria, agora, maximoDeProximosPorOrigem)
		if err != nil {
			return err
		}

		itens := combinarItens(eventos, etapas, sessoes)
		if len(itens) > maximoDeProximosPorOrigem {
			itens = itens[:maximoDeProximosPorOrigem]
		}
		proximos = make([]ItemProximoDaAgenda, 0, len(itens))
		for _, item := range itens {
			proximos = append(proximos, ItemProximoDaAgenda{
				ID:      item.ID,
				Tipo:    tipoDoProximo(item.Origem),
				Titulo:  item.Titulo,
				Inicio:  item.Inicio,
				Local:   item.Local,
				Destino: item.Destino,
			})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	if proximos == nil {
		proximos = make([]ItemProximoDaAgenda, 0)
	}
	return proximos, nil
}

// tipoDoProximo traduz a origem unificada para o tipo do card da Home.
func tipoDoProximo(origem string) string {
	switch origem {
	case "evento":
		return "evento"
	case "liga":
		return "competicao"
	default:
		return "treino"
	}
}

// DetalheDoAtleta devolve o evento vigente visível à categoria da sessão
// ou a toda a categoria (audiência geral). Inexistente, malformado,
// cancelado ou de outra categoria responde ErrNaoEncontrado, sem revelar
// a ocorrência alheia.
func (s *Servico) DetalheDoAtleta(ctx context.Context, usuarioID string, versaoDaSessao int, eventoID string) (DetalheDoAtleta, error) {
	var detalhe DetalheDoAtleta
	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDoAtleta(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}
		evento, err := consultarEvento(ctx, leitor, eventoID)
		if err != nil {
			return err
		}
		if evento.CanceladoEm != nil || (evento.CategoriaID != "all" && evento.CategoriaID != categoria) {
			return ErrNaoEncontrado
		}
		detalhe = DetalheDoAtleta{
			ID:        evento.ID,
			Tipo:      evento.Tipo,
			Titulo:    evento.Titulo,
			Inicio:    evento.Inicio,
			Local:     evento.Local,
			Descricao: evento.Descricao,
		}
		return nil
	})
	if err != nil {
		return DetalheDoAtleta{}, err
	}
	return detalhe, nil
}

// Aniversarios projeta os aniversariantes do mês corrente no fuso do
// clube e os do mês seguinte entre todos os atletas ativos, de qualquer
// categoria, ordenados por mês, dia, nome e ID interno. A sessão de
// atleta ativo é revalidada na mesma visão; a categoria da própria ficha
// não recorta a lista. O filtro é só pelo mês do nascimento projetado de
// birth_date: quem nasceu em 29 de fevereiro aparece em todo fevereiro,
// e em ano não bissexto o dia de hoje nunca é 29, então o destaque não
// ativa para ela.
func (s *Servico) Aniversarios(ctx context.Context, usuarioID string, versaoDaSessao int) (Aniversarios, error) {
	var resultado Aniversarios
	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		if err := validarAtletaAtivo(ctx, leitor, usuarioID, versaoDaSessao); err != nil {
			return err
		}

		referencia := s.agora().In(fusoDoClube)
		resultado.Mes = int(referencia.Month())
		resultado.Hoje = referencia.Day()
		mesSeguinte := proximoMes(resultado.Mes)

		linhas, err := leitor.Query(ctx, `
SELECT p.name,
       EXTRACT(DAY FROM p.birth_date)::int,
       EXTRACT(MONTH FROM p.birth_date)::int,
       c.name,
       p.primary_position
FROM athlete_profiles p
JOIN users u ON u.id = p.user_id
JOIN categories c ON c.id = p.category_id
WHERE u.role = 'athlete'
  AND u.status = 'active'
  AND EXTRACT(MONTH FROM p.birth_date)::int IN ($1::int, $2::int)
ORDER BY EXTRACT(MONTH FROM p.birth_date),
         EXTRACT(DAY FROM p.birth_date),
         p.name,
         u.id`, resultado.Mes, mesSeguinte)
		if err != nil {
			return fmt.Errorf("consultar os aniversariantes do mês: %w", err)
		}
		defer linhas.Close()

		aniversariantes := make([]Aniversariante, 0)
		doMesSeguinte := make([]Aniversariante, 0)
		for linhas.Next() {
			var aniversariante Aniversariante
			if err := linhas.Scan(
				&aniversariante.Nome,
				&aniversariante.Dia,
				&aniversariante.Mes,
				&aniversariante.CategoriaNome,
				&aniversariante.PosicaoPrincipal,
			); err != nil {
				return fmt.Errorf("ler o aniversariante do mês: %w", err)
			}
			if aniversariante.Mes == resultado.Mes {
				aniversariantes = append(aniversariantes, aniversariante)
			} else {
				doMesSeguinte = append(doMesSeguinte, aniversariante)
			}
		}
		if err := linhas.Err(); err != nil {
			return fmt.Errorf("ler os aniversariantes do mês: %w", err)
		}
		resultado.Aniversariantes = aniversariantes
		resultado.MesSeguinte = doMesSeguinte
		return nil
	})
	if err != nil {
		return Aniversarios{}, err
	}
	if resultado.Aniversariantes == nil {
		resultado.Aniversariantes = make([]Aniversariante, 0)
	}
	if resultado.MesSeguinte == nil {
		resultado.MesSeguinte = make([]Aniversariante, 0)
	}
	return resultado, nil
}

// consultarEventosDoAtleta lê os eventos vigentes visíveis à categoria na
// condição e nos argumentos recebidos, sempre com a categoria como
// primeiro argumento. Limite positivo acrescenta LIMIT ao final da
// ordenação. Cada linha sai já como item unificado de origem evento.
func consultarEventosDoAtleta(ctx context.Context, leitor leitorSQL, condicao string, argumentos []any, limite int) ([]ItemDaAgenda, error) {
	consulta := `
SELECT id::text, type, title, starts_at, location
FROM club_events
WHERE cancelled_at IS NULL
  AND (category_id = $1 OR category_id IS NULL)
` + condicao + `
ORDER BY starts_at, id`
	if limite > 0 {
		argumentos = append(argumentos, limite)
		consulta += fmt.Sprintf(" LIMIT $%d", len(argumentos))
	}

	linhas, err := leitor.Query(ctx, consulta, argumentos...)
	if err != nil {
		return nil, fmt.Errorf("consultar os eventos da agenda do atleta: %w", err)
	}
	defer linhas.Close()

	itens := make([]ItemDaAgenda, 0)
	for linhas.Next() {
		var item ItemDaAgenda
		if err := linhas.Scan(&item.ID, &item.Tipo, &item.Titulo, &item.Inicio, &item.Local); err != nil {
			return nil, fmt.Errorf("ler o evento da agenda do atleta: %w", err)
		}
		item.Origem = "evento"
		item.Inicio = item.Inicio.UTC()
		item.Destino = "/agenda?evento=" + item.ID
		itens = append(itens, item)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("ler os eventos da agenda do atleta: %w", err)
	}
	return itens, nil
}

// combinarItens monta a lista unificada das três origens, já resolvendo
// tipo e destino de ligas e treinos, e ordena por início, origem
// crescente e UUID para o desempate estável.
func combinarItens(eventos []ItemDaAgenda, etapas []ligas.EtapaDaAgenda, sessoes []treinos.SessaoDaAgenda) []ItemDaAgenda {
	itens := make([]ItemDaAgenda, 0, len(eventos)+len(etapas)+len(sessoes))
	itens = append(itens, eventos...)
	for _, etapa := range etapas {
		itens = append(itens, ItemDaAgenda{
			Origem:           "liga",
			ID:               etapa.ID,
			Tipo:             "competicao",
			Titulo:           etapa.Titulo,
			Inicio:           etapa.Inicio.UTC(),
			Local:            etapa.Local,
			Destino:          "/convocacoes?etapa=" + etapa.ID,
			ConvocacaoAberta: etapa.ConvocacaoAberta,
		})
	}
	for _, sessao := range sessoes {
		itens = append(itens, ItemDaAgenda{
			Origem:  "treino",
			ID:      sessao.ID,
			Tipo:    "treino",
			Titulo:  sessao.Titulo,
			Inicio:  sessao.Inicio.UTC(),
			Local:   sessao.Local,
			Destino: "/treino?treino=" + sessao.ID,
		})
	}
	sort.Slice(itens, func(i, j int) bool {
		a, b := itens[i], itens[j]
		if !a.Inicio.Equal(b.Inicio) {
			return a.Inicio.Before(b.Inicio)
		}
		if a.Origem != b.Origem {
			return a.Origem < b.Origem
		}
		return a.ID < b.ID
	})
	return itens
}

// categoriaDoAtleta resolve a categoria aprovada da ficha vinculada ao
// papel, ao status e à versão de sessão confirmados na autorização, na
// visão corrente do chamador.
func categoriaDoAtleta(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) (string, error) {
	categoria, _, err := categoriaENivelDoAtleta(ctx, leitor, usuarioID, versaoDaSessao)
	return categoria, err
}

// categoriaENivelDoAtleta devolve também o nível do catálogo para que as
// leituras da Home apliquem o recorte de A08 (Base) sem depender do cliente.
func categoriaENivelDoAtleta(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) (string, string, error) {
	if err := validarAtletaAtivo(ctx, leitor, usuarioID, versaoDaSessao); err != nil {
		return "", "", err
	}
	var categoria, nivel string
	err := leitor.QueryRow(ctx, `
SELECT p.category_id, c.level
FROM athlete_profiles p
JOIN categories c ON c.id = p.category_id
WHERE p.user_id = $1::uuid`, usuarioID).Scan(&categoria, &nivel)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", ErrFichaAusente
	}
	if err != nil {
		return "", "", fmt.Errorf("consultar a categoria do atleta: %w", err)
	}
	return categoria, nivel, nil
}

// validarAtletaAtivo revalida a conta de atleta ativo e a versão da
// sessão na visão corrente, sem exigir ficha: os aniversários de todo o
// clube não dependem da categoria do titular.
func validarAtletaAtivo(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) error {
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return ErrSessaoRevogada
	}
	var (
		papel       string
		status      string
		versaoAtual int
	)
	err := leitor.QueryRow(ctx, `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid`, usuarioID).Scan(&papel, &status, &versaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrSessaoRevogada
	}
	if err != nil {
		return fmt.Errorf("consultar a conta do atleta: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return ErrSessaoRevogada
	}
	if papel != "athlete" || status != "active" {
		return ErrPapelNaoAutorizado
	}
	return nil
}

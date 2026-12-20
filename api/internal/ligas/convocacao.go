package ligas

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Convocado é um atleta da lista publicada, com o grupo congelado no
// momento da publicação.
type Convocado struct {
	ID    string `json:"id"`
	Nome  string `json:"nome"`
	Grupo string `json:"grupo"`
}

// ListaPublicada é a resposta da publicação e da leitura de A16. O campo
// Convocado é pessoal — verdadeiro somente para o titular convocado — e só
// é preenchido em ListaDoAtleta.
type ListaPublicada struct {
	Etapa      Etapa       `json:"etapa"`
	Convocado  bool        `json:"convocado"`
	Convocados []Convocado `json:"convocados"`
}

// Candidato é um atleta elegível de B05, com as posições como gravadas na
// ficha e o grupo efetivo calculado delas.
type Candidato struct {
	ID                string  `json:"id"`
	Nome              string  `json:"nome"`
	PosicaoPrincipal  string  `json:"posicao_principal"`
	PosicaoSecundaria *string `json:"posicao_secundaria"`
	Grupo             string  `json:"grupo"`
}

// GrupoDeCandidatos reúne os elegíveis de um dos seis grupos com as vagas
// gravadas na etapa.
type GrupoDeCandidatos struct {
	Grupo      string      `json:"grupo"`
	Vagas      int         `json:"vagas"`
	Candidatos []Candidato `json:"candidatos"`
}

// MontagemDeConvocacao é a etapa com os seis grupos na ordem do catálogo.
type MontagemDeConvocacao struct {
	Etapa  Etapa               `json:"etapa"`
	Grupos []GrupoDeCandidatos `json:"grupos"`
}

// Selecionado é um convocado escolhido pelo admin, com o grupo que ele
// declara para o atleta — conferido contra o grupo efetivo da ficha.
type Selecionado struct {
	AtletaID string
	Grupo    string
}

// PedidoDePublicacao é a escrita do admin. A revisão é a vigente da etapa
// e é obrigatória.
type PedidoDePublicacao struct {
	Convocados []Selecionado
	Revisao    int
}

// EtapaDaAgenda é o item da projeção da agenda: somente identidade, liga,
// título, início e local, sem nenhum dado de participação. O sinal de
// convocação aberta é interno para a composição da agenda unificada e não
// altera o contrato JSON legado de GET /api/atleta/agenda.
type EtapaDaAgenda struct {
	ID               string    `json:"id"`
	Liga             string    `json:"liga"`
	Titulo           string    `json:"titulo"`
	Inicio           time.Time `json:"inicio"`
	Local            string    `json:"local"`
	ConvocacaoAberta bool      `json:"-"`
}

// grupoDaPosicao normaliza uma posição do catálogo — variantes masculina,
// feminina e "Ponta" para outside_hitter — para o grupo estável. O segundo
// retorno é falso para posição vazia ou não reconhecida.
func grupoDaPosicao(posicao string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(posicao)) {
	case "levantador", "levantadora":
		return "setter", true
	case "ponta", "ponteiro", "ponteira":
		return "outside_hitter", true
	case "central":
		return "middle_blocker", true
	case "oposto", "oposta":
		return "opposite", true
	case "líbero", "libero", "líbera", "libera":
		return "libero", true
	default:
		return "", false
	}
}

// grupoEfetivo é o grupo da posição principal normalizada, com prioridade
// para ela quando válida. A secundária só vale quando a principal está
// vazia (aparada); principal não vazia sem grupo reconhecido cai em
// unassigned mesmo com a secundária reconhecida, e principal vazia sem
// secundária reconhecida também.
func grupoEfetivo(principal string, secundaria *string) string {
	if strings.TrimSpace(principal) != "" {
		if grupo, reconhecido := grupoDaPosicao(principal); reconhecido {
			return grupo
		}
		return "unassigned"
	}
	if secundaria != nil {
		if grupo, reconhecido := grupoDaPosicao(*secundaria); reconhecido {
			return grupo
		}
	}
	return "unassigned"
}

// grupoNoCatalogo confere o grupo declarado contra os seis estáveis.
func grupoNoCatalogo(grupo string) bool {
	for _, candidato := range gruposDasPosicoes {
		if grupo == candidato {
			return true
		}
	}
	return false
}

// Candidatos monta B05 em uma visão repetível somente leitura: o admin
// ativo é revalidado e a etapa, as vagas e os candidatos são lidos no mesmo
// instantâneo. Só entram atletas ativos da categoria da etapa com
// disponibilidade afirmativa, agrupados pelo grupo efetivo, sempre com os
// seis grupos na ordem do catálogo e as vagas gravadas.
func (s *Servico) Candidatos(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string) (MontagemDeConvocacao, error) {
	var montagem MontagemDeConvocacao

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		if err := validarAdmin(ctx, leitor, usuarioID, versaoDaSessao); err != nil {
			return err
		}
		etapa, err := consultarEtapa(ctx, leitor, etapaID, nil)
		if err != nil {
			return err
		}

		linhas, err := leitor.Query(ctx, `
SELECT u.id::text, ap.name, ap.primary_position, ap.secondary_position
FROM stage_availabilities sa
JOIN athlete_profiles ap ON ap.user_id = sa.athlete_id
JOIN users u ON u.id = ap.user_id
WHERE sa.stage_id = $1::uuid
  AND sa.available
  AND u.role = 'athlete'
  AND u.status = 'active'
  AND ap.category_id = $2
ORDER BY ap.name, u.id`, etapaID, etapa.Categoria)
		if err != nil {
			return fmt.Errorf("consultar os candidatos da etapa: %w", err)
		}
		defer linhas.Close()

		grupos := make([]GrupoDeCandidatos, 0, len(gruposDasPosicoes))
		indices := make(map[string]int, len(gruposDasPosicoes))
		for _, grupo := range gruposDasPosicoes {
			indices[grupo] = len(grupos)
			grupos = append(grupos, GrupoDeCandidatos{
				Grupo:      grupo,
				Vagas:      etapa.Vagas[grupo],
				Candidatos: make([]Candidato, 0),
			})
		}

		for linhas.Next() {
			var (
				candidato  Candidato
				secundaria sql.NullString
			)
			if err := linhas.Scan(&candidato.ID, &candidato.Nome,
				&candidato.PosicaoPrincipal, &secundaria); err != nil {
				return fmt.Errorf("ler o candidato da etapa: %w", err)
			}
			if secundaria.Valid {
				valor := secundaria.String
				candidato.PosicaoSecundaria = &valor
			}
			candidato.Grupo = grupoEfetivo(candidato.PosicaoPrincipal, candidato.PosicaoSecundaria)
			indice := indices[candidato.Grupo]
			grupos[indice].Candidatos = append(grupos[indice].Candidatos, candidato)
		}
		if err := linhas.Err(); err != nil {
			return fmt.Errorf("ler os candidatos da etapa: %w", err)
		}

		montagem = MontagemDeConvocacao{Etapa: etapa, Grupos: grupos}
		return nil
	})
	if err != nil {
		return MontagemDeConvocacao{}, err
	}
	return montagem, nil
}

// validarAdminComBloqueio revalida o admin ativo com a linha da conta em
// FOR SHARE. A conta fica travada contra escrita concorrente até o commit
// da publicação, na mesma ordem das demais mutações: etapa primeiro, conta
// depois.
func validarAdminComBloqueio(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) error {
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
WHERE id = $1::uuid
FOR SHARE`, usuarioID).Scan(&papel, &status, &versaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrSessaoRevogada
	}
	if err != nil {
		return fmt.Errorf("consultar a conta do admin: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return ErrSessaoRevogada
	}
	if papel != "admin" || status != "active" {
		return ErrPapelNaoAutorizado
	}
	return nil
}

// contaDeSelecionado é a linha de users travada de um selecionado.
type contaDeSelecionado struct {
	papel  string
	status string
}

// fichaDeSelecionado é a linha de athlete_profiles travada de um
// selecionado, com a secundária como gravada.
type fichaDeSelecionado struct {
	nome       string
	categoria  string
	principal  string
	secundaria *string
	disponivel bool
}

// Publicar grava a lista oficial uma única vez, na mesma transação. A
// ordem dos locks é a das mutações de 2.2: a etapa em FOR UPDATE primeiro,
// depois as contas em FOR SHARE — admin e selecionados em ordem de ID —,
// as fichas em FOR SHARE e as disponibilidades em FOR SHARE, todas até o
// commit. Revisão, estado e o encerramento efetivo pelo relógio são
// conferidos depois desses locks: a partir do instante do prazo, inclusive
// com o estado ainda open_availability (job atrasado), a etapa já está
// encerrada para publicar; antes do prazo, recusa. Categoria, conta ativa,
// disponibilidade afirmativa, grupo efetivo e vagas são revalidados na
// mesma transação; qualquer falha recusa a publicação inteira sem gravar
// call_ups, estado, published_at ou revisão.
func (s *Servico) Publicar(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string, pedido PedidoDePublicacao) (ListaPublicada, error) {
	if !idDeEtapaValido(etapaID) {
		return ListaPublicada{}, ErrNaoEncontrado
	}
	if pedido.Revisao <= 0 {
		return ListaPublicada{}, ErrValidacao
	}

	// O pedido é normalizado e conferido por inteiro antes da transação:
	// identificadores UUID canônicos, grupos do catálogo e nenhum atleta
	// repetido na seleção.
	selecionados := make([]Selecionado, 0, len(pedido.Convocados))
	vistos := make(map[string]struct{}, len(pedido.Convocados))
	for _, selecionado := range pedido.Convocados {
		atletaID := strings.ToLower(selecionado.AtletaID)
		if !formatoDoUUID.MatchString(atletaID) {
			return ListaPublicada{}, fmt.Errorf("%w: atleta selecionado inválido", ErrValidacao)
		}
		if !grupoNoCatalogo(selecionado.Grupo) {
			return ListaPublicada{}, fmt.Errorf("%w: grupo fora do catálogo", ErrValidacao)
		}
		if _, duplicado := vistos[atletaID]; duplicado {
			return ListaPublicada{}, fmt.Errorf("%w: atleta repetido na seleção", ErrValidacao)
		}
		vistos[atletaID] = struct{}{}
		selecionados = append(selecionados, Selecionado{AtletaID: atletaID, Grupo: selecionado.Grupo})
	}
	idsOrdenados := make([]string, 0, len(vistos))
	for id := range vistos {
		idsOrdenados = append(idsOrdenados, id)
	}
	sort.Strings(idsOrdenados)

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return ListaPublicada{}, fmt.Errorf("abrir a transação de publicação: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	etapa, err := escanearEtapa(transacao.QueryRow(ctx, colunasDaEtapa+`
WHERE id = $1::uuid
FOR UPDATE`, etapaID))
	if errors.Is(err, pgx.ErrNoRows) {
		return ListaPublicada{}, ErrNaoEncontrado
	}
	if err != nil {
		return ListaPublicada{}, fmt.Errorf("travar a etapa a publicar: %w", err)
	}

	if err := validarAdminComBloqueio(ctx, transacao, usuarioID, versaoDaSessao); err != nil {
		return ListaPublicada{}, err
	}

	// Contas dos selecionados em FOR SHARE, em ordem de ID: a linha fica
	// protegida até o commit, então papel e status não mudam entre a
	// revalidação e a gravação.
	contas := make(map[string]contaDeSelecionado, len(idsOrdenados))
	for _, atletaID := range idsOrdenados {
		var conta contaDeSelecionado
		err := transacao.QueryRow(ctx, `
SELECT role, status
FROM users
WHERE id = $1::uuid
FOR SHARE`, atletaID).Scan(&conta.papel, &conta.status)
		if errors.Is(err, pgx.ErrNoRows) {
			return ListaPublicada{}, fmt.Errorf("%w: atleta selecionado inexistente", ErrValidacao)
		}
		if err != nil {
			return ListaPublicada{}, fmt.Errorf("travar a conta do atleta selecionado: %w", err)
		}
		contas[atletaID] = conta
	}

	// Fichas na mesma ordem: categoria, nome e posições travados até o
	// commit, na ordem users antes de athlete_profiles das demais
	// mutações.
	fichas := make(map[string]fichaDeSelecionado, len(idsOrdenados))
	for _, atletaID := range idsOrdenados {
		var (
			ficha      fichaDeSelecionado
			secundaria sql.NullString
		)
		err := transacao.QueryRow(ctx, `
SELECT name, category_id, primary_position, secondary_position
FROM athlete_profiles
WHERE user_id = $1::uuid
FOR SHARE`, atletaID).Scan(&ficha.nome, &ficha.categoria, &ficha.principal, &secundaria)
		if errors.Is(err, pgx.ErrNoRows) {
			return ListaPublicada{}, fmt.Errorf("%w: atleta selecionado sem ficha", ErrValidacao)
		}
		if err != nil {
			return ListaPublicada{}, fmt.Errorf("travar a ficha do atleta selecionado: %w", err)
		}
		if secundaria.Valid {
			valor := secundaria.String
			ficha.secundaria = &valor
		}
		fichas[atletaID] = ficha
	}

	// Disponibilidades na mesma ordem, em FOR SHARE: a resposta afirmativa
	// que valida a seleção não muda até o commit.
	for _, atletaID := range idsOrdenados {
		var disponivel bool
		err := transacao.QueryRow(ctx, `
SELECT available
FROM stage_availabilities
WHERE stage_id = $1::uuid AND athlete_id = $2::uuid
FOR SHARE`, etapa.ID, atletaID).Scan(&disponivel)
		if errors.Is(err, pgx.ErrNoRows) {
			disponivel = false
		} else if err != nil {
			return ListaPublicada{}, fmt.Errorf("travar a disponibilidade do atleta selecionado: %w", err)
		}
		ficha := fichas[atletaID]
		ficha.disponivel = disponivel
		fichas[atletaID] = ficha
	}

	if err := carregarVagas(ctx, transacao, etapa.ID, etapa.Vagas); err != nil {
		return ListaPublicada{}, err
	}

	// Revisão, estado e encerramento efetivo são decididos depois de todos
	// os locks, com o relógio relido imediatamente antes. O instante exato
	// do prazo já encerrou: open_availability com agora >= prazo publica
	// mesmo com o job atrasado, e closed_waiting_list também; antes do
	// prazo recusa.
	agora := truncarEmMicrossegundos(s.agora())
	if etapa.Revisao != pedido.Revisao {
		return ListaPublicada{}, ErrConflitoRevisao
	}
	if etapa.Estado == "published" || etapa.Estado == "cancelled" {
		return ListaPublicada{}, ErrAlteracaoNaoPermitida
	}
	if etapa.Estado != "open_availability" && etapa.Estado != "closed_waiting_list" {
		return ListaPublicada{}, ErrAlteracaoNaoPermitida
	}
	if agora.Before(etapa.PrazoDisponibilidade) {
		return ListaPublicada{}, ErrAlteracaoNaoPermitida
	}

	// Revalidação integral da seleção sobre as linhas travadas: conta de
	// atleta ativa, categoria da etapa, disponibilidade afirmativa, grupo
	// efetivo igual ao enviado e contagem por grupo dentro das vagas.
	convocados := make([]Convocado, 0, len(selecionados))
	contagem := vagasIniciais()
	for _, selecionado := range selecionados {
		conta, presente := contas[selecionado.AtletaID]
		if !presente || conta.papel != "athlete" || conta.status != "active" {
			return ListaPublicada{}, fmt.Errorf("%w: atleta selecionado sem conta ativa", ErrValidacao)
		}
		ficha := fichas[selecionado.AtletaID]
		if ficha.categoria != etapa.Categoria {
			return ListaPublicada{}, fmt.Errorf("%w: atleta selecionado de outra categoria", ErrValidacao)
		}
		if !ficha.disponivel {
			return ListaPublicada{}, fmt.Errorf("%w: atleta selecionado indisponível", ErrValidacao)
		}
		grupoEfetivo := grupoEfetivo(ficha.principal, ficha.secundaria)
		if grupoEfetivo != selecionado.Grupo {
			return ListaPublicada{}, fmt.Errorf("%w: grupo divergente do grupo efetivo do atleta", ErrValidacao)
		}
		contagem[selecionado.Grupo]++
		if contagem[selecionado.Grupo] > etapa.Vagas[selecionado.Grupo] {
			return ListaPublicada{}, fmt.Errorf("%w: grupo acima das vagas da etapa", ErrValidacao)
		}
		convocados = append(convocados, Convocado{
			ID:    selecionado.AtletaID,
			Nome:  ficha.nome,
			Grupo: grupoEfetivo,
		})
	}

	for _, convocado := range convocados {
		if _, err := transacao.Exec(ctx, `
INSERT INTO call_ups (stage_id, athlete_id, position_group, published_at)
VALUES ($1::uuid, $2::uuid, $3, $4)`,
			etapa.ID, convocado.ID, convocado.Grupo, agora); err != nil {
			return ListaPublicada{}, fmt.Errorf("gravar a convocação: %w", err)
		}
	}

	// A transição é condicional à revisão e ao estado conferidos sob o
	// lock: um único vencedor grava a etapa published com revisão +1.
	tag, err := transacao.Exec(ctx, `
UPDATE league_stages
SET status = 'published',
    published_at = $2,
    revision = revision + 1,
    updated_at = $2
WHERE id = $1::uuid
  AND status IN ('open_availability', 'closed_waiting_list')
  AND revision = $3`, etapa.ID, agora, pedido.Revisao)
	if err != nil {
		return ListaPublicada{}, fmt.Errorf("publicar a etapa: %w", err)
	}
	if tag.RowsAffected() != 1 {
		return ListaPublicada{}, ErrConflitoRevisao
	}

	// A publicação avisa somente os convocados da lista oficial, na mesma
	// transação da gravação da lista e do estado: central para todos eles e
	// push enfileirado para os opt-ins de liga. Ninguém fora da lista —
	// nem da mesma categoria — recebe a publicação.
	destinatarios, err := destinatariosConvocados(ctx, transacao, convocados)
	if err != nil {
		return ListaPublicada{}, err
	}
	if err := registrarAvisosDeLiga(ctx, transacao, etapa.ID, etapa.Categoria,
		tipoConvocacaoPublicada, tipoConvocacaoPublicada+":"+etapa.ID, etapa.Titulo, agora, destinatarios); err != nil {
		return ListaPublicada{}, err
	}

	if err := transacao.Commit(ctx); err != nil {
		return ListaPublicada{}, fmt.Errorf("confirmar a publicação: %w", err)
	}

	etapa.Estado = "published"
	etapa.Revisao++
	return ListaPublicada{Etapa: etapa, Convocado: false, Convocados: convocados}, nil
}

// ListaDoAtleta devolve, em uma visão repetível somente leitura, a lista
// publicada da categoria da ficha da sessão: a mesma para todos da
// categoria, com grupo congelado e o indicador pessoal de convocado.
// Etapa de outra categoria, inexistente, não publicada ou cancelada
// responde como não encontrada, sem vazar convocados.
func (s *Servico) ListaDoAtleta(ctx context.Context, usuarioID string, versaoDaSessao int, etapaID string) (ListaPublicada, error) {
	var lista ListaPublicada

	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDoAtleta(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}
		etapa, err := consultarEtapa(ctx, leitor, etapaID, &categoria)
		if err != nil {
			return err
		}
		if etapa.Estado != "published" {
			return ErrNaoEncontrado
		}

		linhas, err := leitor.Query(ctx, `
SELECT cu.athlete_id::text, ap.name, cu.position_group
FROM call_ups cu
JOIN athlete_profiles ap ON ap.user_id = cu.athlete_id
WHERE cu.stage_id = $1::uuid
ORDER BY ap.name, cu.athlete_id`, etapaID)
		if err != nil {
			return fmt.Errorf("consultar a lista publicada: %w", err)
		}
		defer linhas.Close()

		convocados := make([]Convocado, 0)
		pessoal := false
		for linhas.Next() {
			var convocado Convocado
			if err := linhas.Scan(&convocado.ID, &convocado.Nome, &convocado.Grupo); err != nil {
				return fmt.Errorf("ler o convocado da lista: %w", err)
			}
			if strings.EqualFold(convocado.ID, usuarioID) {
				pessoal = true
			}
			convocados = append(convocados, convocado)
		}
		if err := linhas.Err(); err != nil {
			return fmt.Errorf("ler a lista publicada: %w", err)
		}

		lista = ListaPublicada{Etapa: etapa, Convocado: pessoal, Convocados: convocados}
		return nil
	})
	if err != nil {
		return ListaPublicada{}, err
	}
	return lista, nil
}

// AgendaDoAtleta projeta as etapas não canceladas da categoria da sessão
// com início no intervalo semiaberto [inicio, fim), ordenadas por início e
// ID, somente com id/liga/título/início/local. Intervalo vazio ou invertido
// responde ErrValidacao. A autorização e a projeção leem o mesmo
// instantâneo.
func (s *Servico) AgendaDoAtleta(ctx context.Context, usuarioID string, versaoDaSessao int, inicio, fim time.Time) ([]EtapaDaAgenda, error) {
	inicio = truncarEmMicrossegundos(inicio)
	fim = truncarEmMicrossegundos(fim)
	if !fim.After(inicio) {
		return nil, ErrValidacao
	}

	var etapas []EtapaDaAgenda
	err := s.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		categoria, err := categoriaDoAtleta(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}

		etapas, err = consultarEtapasDaAgenda(ctx, leitor,
			`AND starts_at >= $2 AND starts_at < $3`, []any{categoria, inicio, fim}, 0, s.agora())
		return err
	})
	if err != nil {
		return nil, err
	}
	if etapas == nil {
		etapas = make([]EtapaDaAgenda, 0)
	}
	return etapas, nil
}

// ProjetarEtapasDaAgenda projeta as etapas não canceladas da categoria já
// autorizada, com início no intervalo semiaberto [inicio, fim), na visão
// já aberta pelo chamador. A agenda unificada compõe esta projeção na
// mesma transação em que valida a sessão, para que uma reclassificação
// concorrente não misture categorias; a autorização é responsabilidade
// do chamador e não é refeita aqui.
func ProjetarEtapasDaAgenda(ctx context.Context, leitor leitorSQL, categoria string, inicio, fim time.Time, agora ...time.Time) ([]EtapaDaAgenda, error) {
	instante := time.Now()
	if len(agora) > 0 {
		instante = agora[0]
	}
	return consultarEtapasDaAgenda(ctx, leitor,
		`AND starts_at >= $2 AND starts_at < $3`,
		[]any{categoria, truncarEmMicrossegundos(inicio), truncarEmMicrossegundos(fim)}, 0, instante)
}

// ProjetarProximasEtapasDaAgenda projeta, na visão já aberta pelo
// chamador, as primeiras etapas não canceladas da categoria já autorizada
// com início estritamente depois do instante informado, com o limite por
// origem aplicado antes da combinação das fontes. A autorização é
// responsabilidade do chamador.
func ProjetarProximasEtapasDaAgenda(ctx context.Context, leitor leitorSQL, categoria string, depois time.Time, limite int, agora ...time.Time) ([]EtapaDaAgenda, error) {
	instante := time.Now()
	if len(agora) > 0 {
		instante = agora[0]
	}
	return consultarEtapasDaAgenda(ctx, leitor,
		`AND starts_at > $2`,
		[]any{categoria, truncarEmMicrossegundos(depois)}, limite, instante)
}

// consultarEtapasDaAgenda lê a projeção enxuta da agenda na condição e
// nos argumentos recebidos, sempre com a categoria como primeiro
// argumento. ConvocacaoAberta segue a regra de disponibilidade efetiva do
// pacote (open_availability antes do prazo). Limite positivo acrescenta
// LIMIT ao final da ordenação.
func consultarEtapasDaAgenda(ctx context.Context, leitor leitorSQL, condicao string, argumentos []any, limite int, agora time.Time) ([]EtapaDaAgenda, error) {
	consulta := `
SELECT id::text, league_name, title, starts_at, location, status, availability_deadline_at
FROM league_stages
WHERE category_id = $1
  AND status <> 'cancelled'
` + condicao + `
ORDER BY starts_at, id`
	if limite > 0 {
		argumentos = append(argumentos, limite)
		consulta += fmt.Sprintf(" LIMIT $%d", len(argumentos))
	}

	linhas, err := leitor.Query(ctx, consulta, argumentos...)
	if err != nil {
		return nil, fmt.Errorf("consultar a agenda da categoria: %w", err)
	}
	defer linhas.Close()

	etapas := make([]EtapaDaAgenda, 0)
	for linhas.Next() {
		var (
			etapa                EtapaDaAgenda
			estado               string
			prazoDisponibilidade time.Time
		)
		if err := linhas.Scan(&etapa.ID, &etapa.Liga, &etapa.Titulo, &etapa.Inicio, &etapa.Local, &estado, &prazoDisponibilidade); err != nil {
			return nil, fmt.Errorf("ler a etapa da agenda: %w", err)
		}
		etapa.ConvocacaoAberta = disponibilidadeAberta(Etapa{
			Estado:               estado,
			PrazoDisponibilidade: prazoDisponibilidade,
		}, agora)
		etapas = append(etapas, etapa)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("ler a agenda da categoria: %w", err)
	}
	return etapas, nil
}

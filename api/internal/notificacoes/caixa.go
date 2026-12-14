package notificacoes

import (
	"context"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	// LimitePadrao é o tamanho de página quando a consulta não informa limit.
	LimitePadrao = 20
	// LimiteMaximo é o maior tamanho de página aceito por A21.
	LimiteMaximo = 50
)

var (
	// ErrSessaoRevogada indica que a conta ou a versão de sessão mudou depois
	// da autorização. O chamador responde 401.
	ErrSessaoRevogada = errors.New("sessão revogada para as notificações")
	// ErrPapelNaoAutorizado indica que a conta deixou de ser um atleta ou admin
	// ativo. O chamador responde 403.
	ErrPapelNaoAutorizado = errors.New("papel sem acesso à caixa de notificações")
	// ErrFichaAusente indica uma conta de atleta ativa sem ficha ou sem
	// categoria válida. A leitura falha fechada e o chamador responde 500.
	ErrFichaAusente = errors.New("ficha do atleta ausente para as notificações")
	// ErrAvisoNaoEncontrado cobre aviso inexistente, de outra conta ou fora da
	// categoria vigente. O chamador responde o mesmo 404 para todos.
	ErrAvisoNaoEncontrado = errors.New("aviso fora da caixa da sessão")
	// ErrCursorInvalido indica um cursor de paginação malformado.
	ErrCursorInvalido = errors.New("cursor da caixa inválido")
)

// Aviso é a projeção de A21. A chave do evento, o destinatário e a categoria
// não saem na carga; o destino é a rota interna do módulo quando ela já existe.
type Aviso struct {
	ID       string     `json:"id"`
	Tipo     string     `json:"type"`
	Titulo   string     `json:"title"`
	Corpo    string     `json:"body"`
	CriadoEm time.Time  `json:"created_at"`
	LidoEm   *time.Time `json:"read_at"`
	Destino  *string    `json:"destination"`
}

// Caixa é o corpo de GET /api/notificacoes. A lista vazia chega como [] e a
// contagem considera todo o escopo, não apenas a página.
type Caixa struct {
	Avisos      []Aviso `json:"notifications"`
	Proximo     *string `json:"next_cursor"`
	MaisRecente *string `json:"latest_id"`
	NaoLidas    int     `json:"unread_count"`
}

// Consulta lê e marca a caixa no pool da API.
type Consulta struct {
	pool *pgxpool.Pool
}

// NovaConsulta monta a caixa sobre o pool da API.
func NovaConsulta(pool *pgxpool.Pool) *Consulta {
	return &Consulta{pool: pool}
}

// leitorSQL é o subconjunto comum entre o pool e a transação de leitura, para
// a autorização e a página rodarem na mesma visão.
type leitorSQL interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// recorte é o escopo de visibilidade confirmado na sessão. Categoria nil é a
// caixa pessoal do admin, que inclui avisos com e sem categoria.
type recorte struct {
	usuarioID   string
	categoriaID *string
}

// cursorDaCaixa é a posição (created_at, id) da última linha de uma página.
type cursorDaCaixa struct {
	criadoEm time.Time
	id       pgtype.UUID
}

// Listar devolve uma página da caixa do próprio destinatário. O atleta vê
// somente a categoria vigente da ficha; o admin vê a própria caixa pessoal,
// sem recorte de categoria e sem a seleção de B01. A ordem é estável por
// created_at DESC, id DESC; o cursor continua exatamente após a última linha
// da página anterior e a contagem de não lidas cobre todo o escopo.
func (c *Consulta) Listar(ctx context.Context, usuarioID string, versaoDaSessao, limite int, cursor string) (Caixa, error) {
	if limite < 1 || limite > LimiteMaximo {
		return Caixa{}, fmt.Errorf("limite da caixa fora de 1..%d", LimiteMaximo)
	}

	var posicao *cursorDaCaixa
	if cursor != "" {
		lida, err := decodificarCursor(cursor)
		if err != nil {
			return Caixa{}, err
		}
		posicao = &lida
	}

	var caixa Caixa
	err := c.numaVisaoLida(ctx, func(leitor leitorSQL) error {
		escopo, err := recorteDaSessao(ctx, leitor, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}

		avisos, proximo, err := listarPagina(ctx, leitor, escopo, posicao, limite)
		if err != nil {
			return err
		}
		naoLidas, err := contarNaoLidas(ctx, leitor, escopo)
		if err != nil {
			return err
		}

		caixa = Caixa{Avisos: avisos, Proximo: proximo, NaoLidas: naoLidas}
		if len(avisos) > 0 {
			maisRecente := avisos[0].ID
			caixa.MaisRecente = &maisRecente
		}
		return nil
	})
	if err != nil {
		return Caixa{}, err
	}
	return caixa, nil
}

// MarcarLida confirma que o aviso pertence ao escopo da sessão e grava a
// primeira leitura. A conta é travada antes da releitura da versão e da
// categoria, serializando com as decisões administrativas; repetir a marcação
// responde sem alterar o read_at já gravado e devolve a contagem recalculada
// no escopo.
func (c *Consulta) MarcarLida(ctx context.Context, usuarioID string, versaoDaSessao int, avisoID string) (int, error) {
	aviso, err := identificadorDoAviso(avisoID)
	if err != nil {
		return 0, err
	}

	var naoLidas int
	err = c.numaTransacao(ctx, func(transacao pgx.Tx) error {
		escopo, err := recorteDaSessaoParaEscrita(ctx, transacao, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}
		if err := exigirAvisoNoEscopo(ctx, transacao, escopo, aviso); err != nil {
			return err
		}

		if _, err := transacao.Exec(ctx, `
UPDATE notifications
SET read_at = now()
WHERE id = $1::uuid
  AND recipient_user_id = $2::uuid
  AND ($3::text IS NULL OR category_id = $3)
  AND read_at IS NULL`, aviso, escopo.usuarioID, escopo.categoriaID); err != nil {
			return fmt.Errorf("marcar o aviso como lido: %w", err)
		}

		naoLidas, err = contarNaoLidas(ctx, transacao, escopo)
		if err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return naoLidas, nil
}

// MarcarAte marca somente os avisos do escopo até o limite informado, na ordem
// (created_at, id), e preserva o read_at das linhas já lidas. O aviso limite é
// resolvido dentro do escopo já travado, então uma decisão administrativa
// concorrente não troca a categoria no meio da gravação. Os avisos mais
// recentes que o limite continuam não lidos.
func (c *Consulta) MarcarAte(ctx context.Context, usuarioID string, versaoDaSessao int, avisoID string) (int, error) {
	limite, err := identificadorDoAviso(avisoID)
	if err != nil {
		return 0, err
	}

	var naoLidas int
	err = c.numaTransacao(ctx, func(transacao pgx.Tx) error {
		escopo, err := recorteDaSessaoParaEscrita(ctx, transacao, usuarioID, versaoDaSessao)
		if err != nil {
			return err
		}

		var criadoEm time.Time
		err = transacao.QueryRow(ctx, `
SELECT created_at
FROM notifications
WHERE id = $1::uuid
  AND recipient_user_id = $2::uuid
  AND ($3::text IS NULL OR category_id = $3)`, limite, escopo.usuarioID, escopo.categoriaID).Scan(&criadoEm)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrAvisoNaoEncontrado
		}
		if err != nil {
			return fmt.Errorf("consultar o limite da leitura em lote: %w", err)
		}

		if _, err := transacao.Exec(ctx, `
UPDATE notifications
SET read_at = now()
WHERE recipient_user_id = $1::uuid
  AND ($2::text IS NULL OR category_id = $2)
  AND read_at IS NULL
  AND (created_at, id) <= ($3::timestamptz, $4::uuid)`, escopo.usuarioID, escopo.categoriaID, criadoEm, limite); err != nil {
			return fmt.Errorf("marcar a caixa até o aviso limite: %w", err)
		}

		naoLidas, err = contarNaoLidas(ctx, transacao, escopo)
		if err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return naoLidas, nil
}

// listarPagina lê uma linha além do limite para saber se há próxima página.
// O cursor usa o instante e o id exatos da última linha entregue. A primeira
// página e a página com cursor são consultas estáticas distintas; nenhum valor
// do cliente entra no texto do SQL.
func listarPagina(ctx context.Context, leitor leitorSQL, escopo recorte, posicao *cursorDaCaixa, limite int) ([]Aviso, *string, error) {
	const paginaInicial = `
SELECT id::text, type, title, body, resource_id, created_at, read_at
FROM notifications
WHERE recipient_user_id = $1::uuid
  AND ($2::text IS NULL OR category_id = $2)
ORDER BY created_at DESC, id DESC
LIMIT $3`

	const paginaComCursor = `
SELECT id::text, type, title, body, resource_id, created_at, read_at
FROM notifications
WHERE recipient_user_id = $1::uuid
  AND ($2::text IS NULL OR category_id = $2)
  AND (created_at, id) < ($3::timestamptz, $4::uuid)
ORDER BY created_at DESC, id DESC
LIMIT $5`

	var (
		linhas pgx.Rows
		err    error
	)
	if posicao == nil {
		linhas, err = leitor.Query(ctx, paginaInicial, escopo.usuarioID, escopo.categoriaID, limite+1)
	} else {
		linhas, err = leitor.Query(ctx, paginaComCursor, escopo.usuarioID, escopo.categoriaID, posicao.criadoEm, posicao.id, limite+1)
	}
	if err != nil {
		return nil, nil, fmt.Errorf("consultar a caixa de notificações: %w", err)
	}
	defer linhas.Close()

	avisos := make([]Aviso, 0, limite+1)
	for linhas.Next() {
		var (
			aviso    Aviso
			recurso  sql.NullString
			criadoEm time.Time
			lidoEm   sql.NullTime
		)
		if err := linhas.Scan(&aviso.ID, &aviso.Tipo, &aviso.Titulo, &aviso.Corpo, &recurso, &criadoEm, &lidoEm); err != nil {
			return nil, nil, fmt.Errorf("ler a caixa de notificações: %w", err)
		}
		aviso.CriadoEm = criadoEm.UTC()
		if lidoEm.Valid {
			instante := lidoEm.Time.UTC()
			aviso.LidoEm = &instante
		}
		aviso.Destino = destinoDoAviso(aviso.Tipo, recurso)
		avisos = append(avisos, aviso)
	}
	if err := linhas.Err(); err != nil {
		return nil, nil, fmt.Errorf("percorrer a caixa de notificações: %w", err)
	}

	var proximo *string
	if len(avisos) > limite {
		avisos = avisos[:limite]
		ultimo := avisos[len(avisos)-1]
		cursor := codificarCursor(ultimo.CriadoEm, ultimo.ID)
		proximo = &cursor
	}
	return avisos, proximo, nil
}

// contarNaoLidas considera todo o escopo da sessão, inclusive fora da página.
func contarNaoLidas(ctx context.Context, leitor leitorSQL, escopo recorte) (int, error) {
	var total int
	err := leitor.QueryRow(ctx, `
SELECT count(*)
FROM notifications
WHERE recipient_user_id = $1::uuid
  AND ($2::text IS NULL OR category_id = $2)
  AND read_at IS NULL`, escopo.usuarioID, escopo.categoriaID).Scan(&total)
	if err != nil {
		return 0, fmt.Errorf("contar as notificações não lidas: %w", err)
	}
	return total, nil
}

// recorteDaSessao revalida papel, status e versão da conta na mesma visão da
// leitura. Atleta ativo usa a categoria da própria ficha, nunca um valor do
// cliente; admin ativo usa a caixa pessoal sem recorte. Revogação responde 401,
// papel sem acesso 403 e atleta sem ficha falha fechado.
func recorteDaSessao(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) (recorte, error) {
	return recorteDaSessaoCom(ctx, leitor, usuarioID, versaoDaSessao, false)
}

// recorteDaSessaoParaEscrita revalida o escopo travando a própria conta. As
// decisões administrativas travam users com FOR UPDATE antes de
// athlete_profiles; o FOR SHARE espera a decisão concorrente e, em Read
// Committed, relê a versão e a categoria já confirmadas. A ordem users antes
// de athlete_profiles é a mesma dos fluxos administrativos, sem deadlock.
func recorteDaSessaoParaEscrita(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int) (recorte, error) {
	return recorteDaSessaoCom(ctx, leitor, usuarioID, versaoDaSessao, true)
}

func recorteDaSessaoCom(ctx context.Context, leitor leitorSQL, usuarioID string, versaoDaSessao int, bloquear bool) (recorte, error) {
	if strings.TrimSpace(usuarioID) == "" || versaoDaSessao <= 0 {
		return recorte{}, ErrSessaoRevogada
	}
	var identificador pgtype.UUID
	if err := identificador.Scan(usuarioID); err != nil || !identificador.Valid {
		return recorte{}, ErrSessaoRevogada
	}

	// As variantes com bloqueio são SQL estático, não texto montado em tempo
	// de execução: a sessão só escolhe uma das duas consultas parametrizadas.
	const (
		contaSemBloqueio = `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid`
		contaComBloqueio = `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid
FOR SHARE`
		fichaSemBloqueio = `
SELECT category_id
FROM athlete_profiles
WHERE user_id = $1::uuid`
		fichaComBloqueio = `
SELECT category_id
FROM athlete_profiles
WHERE user_id = $1::uuid
FOR SHARE`
	)

	conta := contaSemBloqueio
	if bloquear {
		conta = contaComBloqueio
	}
	var (
		papel       string
		status      string
		versaoAtual int
	)
	err := leitor.QueryRow(ctx, conta, usuarioID).Scan(&papel, &status, &versaoAtual)
	if errors.Is(err, pgx.ErrNoRows) {
		return recorte{}, ErrSessaoRevogada
	}
	if err != nil {
		return recorte{}, fmt.Errorf("consultar a conta das notificações: %w", err)
	}
	if versaoAtual != versaoDaSessao {
		return recorte{}, ErrSessaoRevogada
	}

	switch {
	case papel == "admin" && status == "active":
		return recorte{usuarioID: usuarioID}, nil
	case papel == "athlete" && status == "active":
		ficha := fichaSemBloqueio
		if bloquear {
			ficha = fichaComBloqueio
		}
		var categoria string
		err := leitor.QueryRow(ctx, ficha, usuarioID).Scan(&categoria)
		if errors.Is(err, pgx.ErrNoRows) {
			return recorte{}, ErrFichaAusente
		}
		if err != nil {
			return recorte{}, fmt.Errorf("consultar a categoria das notificações: %w", err)
		}
		return recorte{usuarioID: usuarioID, categoriaID: &categoria}, nil
	default:
		return recorte{}, ErrPapelNaoAutorizado
	}
}

// exigirAvisoNoEscopo garante que o aviso existe para o destinatário e para a
// categoria vigente antes de qualquer gravação de leitura.
func exigirAvisoNoEscopo(ctx context.Context, transacao pgx.Tx, escopo recorte, aviso pgtype.UUID) error {
	var encontrado pgtype.UUID
	err := transacao.QueryRow(ctx, `
SELECT id
FROM notifications
WHERE id = $1::uuid
  AND recipient_user_id = $2::uuid
  AND ($3::text IS NULL OR category_id = $3)`, aviso, escopo.usuarioID, escopo.categoriaID).Scan(&encontrado)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrAvisoNaoEncontrado
	}
	if err != nil {
		return fmt.Errorf("confirmar o aviso na caixa: %w", err)
	}
	return nil
}

// numaVisaoLida executa a autorização e a página na mesma visão repetível e
// somente leitura, sempre desfeita ao final.
func (c *Consulta) numaVisaoLida(ctx context.Context, operacao func(leitorSQL) error) error {
	transacao, err := c.pool.BeginTx(ctx, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	})
	if err != nil {
		return fmt.Errorf("abrir a visão de leitura das notificações: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	return operacao(transacao)
}

// numaTransacao executa a revalidação, a gravação e a contagem no mesmo
// commit, para a resposta refletir exatamente o estado persistido. O Read
// Committed explícito garante que, depois de esperar os locks da conta e da
// ficha, a releitura enxergue a decisão administrativa já confirmada.
func (c *Consulta) numaTransacao(ctx context.Context, operacao func(pgx.Tx) error) error {
	transacao, err := c.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return fmt.Errorf("abrir a transação das notificações: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := operacao(transacao); err != nil {
		return err
	}
	if err := transacao.Commit(ctx); err != nil {
		return fmt.Errorf("confirmar a leitura das notificações: %w", err)
	}
	return nil
}

// identificadorDoAviso valida o identificador antes do cast SQL: um valor que
// não é UUID responde o mesmo 404 de um aviso inexistente.
func identificadorDoAviso(avisoID string) (pgtype.UUID, error) {
	var aviso pgtype.UUID
	if err := aviso.Scan(avisoID); err != nil || !aviso.Valid {
		return pgtype.UUID{}, ErrAvisoNaoEncontrado
	}
	return aviso, nil
}

// codificarCursor guarda a posição (created_at, id) em base64 URL-safe. O
// cursor é opaco para o cliente e mantém a ordenação estável inclusive com
// created_at iguais.
func codificarCursor(criadoEm time.Time, id string) string {
	conteudo := criadoEm.UTC().Format(time.RFC3339Nano) + "|" + id
	return base64.RawURLEncoding.EncodeToString([]byte(conteudo))
}

func decodificarCursor(valor string) (cursorDaCaixa, error) {
	conteudo, err := base64.RawURLEncoding.DecodeString(valor)
	if err != nil {
		return cursorDaCaixa{}, ErrCursorInvalido
	}
	instante, id, encontrado := strings.Cut(string(conteudo), "|")
	if !encontrado || instante == "" || id == "" {
		return cursorDaCaixa{}, ErrCursorInvalido
	}
	criadoEm, err := time.Parse(time.RFC3339Nano, instante)
	if err != nil {
		return cursorDaCaixa{}, ErrCursorInvalido
	}
	var identificador pgtype.UUID
	if err := identificador.Scan(id); err != nil || !identificador.Valid {
		return cursorDaCaixa{}, ErrCursorInvalido
	}
	return cursorDaCaixa{criadoEm: criadoEm, id: identificador}, nil
}

// destinoDoAviso resolve somente as rotas internas conhecidas do app. Os
// lembretes automáticos de treino levam à sessão referenciada quando o recurso
// é um UUID; a aprovação leva à Home; os avisos de liga levam à etapa em
// Convocações quando o recurso é um UUID. Uma nova cobrança leva a /cobrancas.
// Um aviso de evento do clube leva sempre à Agenda, com ou sem recurso válido,
// inclusive depois do cancelamento, quando a ocorrência não está mais
// disponível. Tipos sem rota, recurso ausente ou fora do formato
// ficam legíveis com destination null, sem link quebrado. O recurso é interno
// e não sai na carga de A21.
func destinoDoAviso(tipo string, recurso sql.NullString) *string {
	switch tipo {
	case "registration_approved":
		destino := "/inicio"
		return &destino
	case "league_stage_opened", "league_stage_updated", "league_stage_cancelled", "callup_published":
		if !recurso.Valid {
			return nil
		}
		var etapaID pgtype.UUID
		if err := etapaID.Scan(recurso.String); err != nil || !etapaID.Valid {
			return nil
		}
		destino := "/convocacoes?etapa=" + etapaID.String()
		return &destino
	case "charge_created":
		destino := "/cobrancas"
		return &destino
	case "agenda_event":
		destino := "/agenda"
		return &destino
	case "training_reminder_24h", "training_reminder_5h":
		if !recurso.Valid {
			return nil
		}
		var treinoID pgtype.UUID
		if err := treinoID.Scan(recurso.String); err != nil || !treinoID.Valid {
			return nil
		}
		destino := "/treino?treino=" + treinoID.String()
		return &destino
	default:
		return nil
	}
}

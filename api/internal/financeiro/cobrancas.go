// Package financeiro concentra as cobranças publicadas em B07 (change
// financeiro-pix, D1): uma cobrança por atleta destinatário, com valor em
// centavos e vencimento como data civil. A criação do lote, os avisos
// charge_created em A21 e a validação dos destinatários acontecem numa
// transação só; o Web Push sai depois do commit e a sua falha nunca desfaz
// a cobrança persistida.
package financeiro

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/notificacoes"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
)

var (
	// ErrSessaoRevogada indica que a conta ou a versão de sessão mudou depois
	// da autorização. O chamador responde 401.
	ErrSessaoRevogada = errors.New("sessão revogada para o financeiro")
	// ErrPapelNaoAutorizado indica papel sem acesso ou admin fora do escopo
	// financeiro da categoria. O chamador responde 403. O seletor de
	// categoria de B01 é só filtro de trabalho: jamais substitui esta guarda.
	ErrPapelNaoAutorizado = errors.New("papel sem acesso ao financeiro")
	// ErrCategoriaInvalida indica categoria fora do catálogo do clube.
	ErrCategoriaInvalida = errors.New("categoria fora do catálogo")
	// ErrValidacao indica corpo, valor, vencimento ou seleção inválidos.
	ErrValidacao = errors.New("pedido de cobrança inválido")
	// ErrDadosInvalidos indica seleção com atleta inelegível: inexistente,
	// conta que não é atleta, atleta não ativo ou de outra categoria.
	ErrDadosInvalidos = errors.New("seleção de atletas inválida")
	// ErrSemDestinatarios indica categoria inteira sem atleta ativo elegível.
	ErrSemDestinatarios = errors.New("sem destinatários elegíveis")
)

// Cobranca é um item da resposta de criação de B07. Vencimento é a data
// civil YYYY-MM-DD e o valor é sempre em centavos de real.
type Cobranca struct {
	ID            string `json:"id"`
	Categoria     string `json:"categoria"`
	Titulo        string `json:"titulo"`
	ValorCentavos int64  `json:"valor_centavos"`
	Vencimento    string `json:"vencimento"`
	AtletaID      string `json:"atleta_id"`
	Estado        string `json:"estado"`
}

// ListaDeCobrancas é o envelope exato da criação.
type ListaDeCobrancas struct {
	Cobrancas []Cobranca `json:"cobrancas"`
}

// Escrita é o corpo civil de B07. AtletaIDs é ponteiro para distinguir o
// campo ausente (categoria inteira, ponteiro nil) da lista presente; a lista
// explicitamente vazia é inválida, assim como o null explícito, sinalizado
// por AtletaIDsNulo (só o campo ausente significa a categoria inteira).
type Escrita struct {
	Categoria     string
	Titulo        string
	ValorCentavos int64
	Vencimento    string
	AtletaIDs     *[]string
	AtletaIDsNulo bool
}

// EnviadorDePush é o despacho revalidado usado depois do commit. O
// push.Servico o implementa e relê inscrição, conta, ficha e preferência
// imediatamente antes da rede.
type EnviadorDePush interface {
	Enviar(ctx context.Context, inscricaoID string, mensagem push.Mensagem, ttl time.Duration) push.Resultado
	Habilitado() bool
}

// ttlDaCobranca é a validade do aviso de nova cobrança no provedor.
const ttlDaCobranca = 24 * time.Hour

// prazoAgregadoDoPushDaCobranca limita o despacho inteiro feito em
// segundo plano depois do commit — seleção das inscrições e todos os
// envios — contado de um contexto desvinculado do pedido. É um prazo
// agregado, não por inscrição: ao vencer, as tentativas que restam são
// abandonadas sem retry e sem desfazer nada do que já foi persistido.
// O valor cobre com folga o prazo HTTP de cada envio do transporte
// real, sem deixar um provedor pendurado segurar a goroutine para
// sempre.
const prazoAgregadoDoPushDaCobranca = 30 * time.Second

// enviosSimultaneosDoPushDaCobranca é o teto de envios em voo do
// despacho em segundo plano. O número de workers é fixo: o lote nunca
// vira uma goroutine por inscrição sem limite.
const enviosSimultaneosDoPushDaCobranca = 4

var (
	formatoDaDataCivil = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	formatoDoUUID      = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
)

// Servico atende as operações financeiras sobre o pool da API. O relógio
// governa o instante de negócio da criação (o aviso de nova cobrança) e
// a decisão de leitura da guarda nas consultas do atleta e do admin
// (envioForaDaGuarda) — o mesmo limite inclusivo de 90 dias que a
// passagem da guarda usa para remover o objeto; vencimento e guarda
// recebem o instante de cada passagem nos seus executores. Sem injeção
// vale o relógio de parede do processo. A confirmação do objeto e a
// validade real da URL assinada seguem no relógio real do
// armazenamento/transporte, e o submitted_at é o do banco no upload.
type Servico struct {
	pool          *pgxpool.Pool
	enviador      EnviadorDePush
	armazenamento *Armazenamento
	relogio       func() time.Time
}

// agora lê o relógio do serviço; nil vale o relógio de parede.
func (s *Servico) agora() time.Time {
	if s.relogio == nil {
		return time.Now()
	}
	return s.relogio()
}

// NovoServico monta o serviço financeiro sobre o pool. O enviador pode ser
// nil (sem Web Push); com o canal desligado, Criar persiste cobrança e aviso
// sem nenhuma tentativa de envio. Sem armazenamento, o envio de comprovante
// responde indisponível sem tocar o banco; as demais operações não mudam.
func NovoServico(pool *pgxpool.Pool, enviador EnviadorDePush) *Servico {
	return &Servico{pool: pool, enviador: enviador, relogio: time.Now}
}

// NovoServicoComArmazenamento monta o serviço com o storage dos
// comprovantes montado no bootstrap a partir do contrato S3_*. Um
// armazenamento nil mantém o envio degradado (500) e as demais rotas
// intactas, como na montagem sem S3_*.
func NovoServicoComArmazenamento(pool *pgxpool.Pool, enviador EnviadorDePush, armazenamento *Armazenamento) *Servico {
	return NovoServicoComRelogio(pool, enviador, armazenamento, time.Now)
}

// NovoServicoComRelogio monta o serviço com o relógio informado; nil vale
// time.Now. Vencimento e guarda continuam recebendo o instante da passagem
// nos seus executores; este relógio governa a criação e a decisão de
// leitura de comprovantes.
func NovoServicoComRelogio(pool *pgxpool.Pool, enviador EnviadorDePush, armazenamento *Armazenamento, relogio func() time.Time) *Servico {
	if relogio == nil {
		relogio = time.Now
	}
	return &Servico{pool: pool, enviador: enviador, armazenamento: armazenamento, relogio: relogio}
}

// pedidoValidado é a escrita já normalizada de B07.
type pedidoValidado struct {
	categoria       string
	titulo          string
	valorCentavos   int64
	vencimento      string
	selecionarTodos bool
	atletaIDs       []string
}

// Criar publica o lote de cobranças numa transação só: valida o admin e o
// escopo financeiro da categoria, confere os destinatários, grava uma
// cobrança por destinatário e publica o aviso charge_created de cada uma
// com o id da cobrança como chave estável. Qualquer falha desfaz charges e
// notifications inteiros. Só depois do commit o Web Push de nova cobrança
// é disparado em segundo plano para as instalações elegíveis dos
// titulares; a resposta não espera o provedor e falha do push não desfaz
// a publicação.
func (s *Servico) Criar(ctx context.Context, adminID string, versaoDaSessao int, escrita Escrita) ([]Cobranca, error) {
	pedido, err := validarPedido(escrita)
	if err != nil {
		return nil, err
	}

	transacao, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("abrir a transação de criação das cobranças: %w", err)
	}
	defer func() { _ = transacao.Rollback(ctx) }()

	if err := validarAdminFinanceiro(ctx, transacao, adminID, versaoDaSessao, pedido.categoria); err != nil {
		return nil, err
	}

	destinatarios, err := resolverDestinatarios(ctx, transacao, pedido)
	if err != nil {
		return nil, err
	}

	agora := s.agora().UTC()
	criadas := make([]Cobranca, 0, len(destinatarios))
	for _, atletaID := range destinatarios {
		var cobranca Cobranca
		err := transacao.QueryRow(ctx, `
INSERT INTO charges (category_id, athlete_id, title, amount_cents, due_date, status)
VALUES ($1, $2::uuid, $3, $4, $5::date, 'open')
RETURNING id::text, category_id, title, amount_cents, due_date::text, athlete_id::text, status`,
			pedido.categoria, atletaID, pedido.titulo, pedido.valorCentavos, pedido.vencimento).Scan(
			&cobranca.ID, &cobranca.Categoria, &cobranca.Titulo,
			&cobranca.ValorCentavos, &cobranca.Vencimento, &cobranca.AtletaID, &cobranca.Estado)
		if err != nil {
			return nil, fmt.Errorf("gravar a cobrança do atleta: %w", err)
		}

		categoria := pedido.categoria
		recursoID := cobranca.ID
		aviso := notificacoes.NovoAviso{
			DestinatarioID: atletaID,
			CategoriaID:    &categoria,
			Tipo:           "charge_created",
			ChaveEvento:    cobranca.ID,
			RecursoID:      &recursoID,
			Titulo:         "Nova cobrança",
			Corpo:          "Você tem uma nova cobrança. Toque para ver os detalhes.",
			CriadoEm:       agora,
		}
		if err := notificacoes.Publicar(ctx, transacao, aviso); err != nil {
			return nil, err
		}
		criadas = append(criadas, cobranca)
	}

	if err := transacao.Commit(ctx); err != nil {
		return nil, fmt.Errorf("confirmar a criação das cobranças: %w", err)
	}

	// Depois do commit, o estado persistido já é visível a qualquer conexão:
	// só agora o push é disparado, em segundo plano e desvinculado do
	// pedido, e o seu desfecho não altera a resposta — a publicação
	// retorna sem esperar o provedor.
	s.despacharPushEmSegundoPlano(ctx, destinatarios)

	return criadas, nil
}

// validarPedido normaliza e confere os campos civis de B07 antes de tocar o
// banco: categoria e título presentes, valor positivo em centavos,
// vencimento como data civil estrita e, na seleção manual, lista não vazia,
// sem duplicatas e só com UUIDs bem-formados.
func validarPedido(escrita Escrita) (pedidoValidado, error) {
	pedido := pedidoValidado{
		categoria:     strings.TrimSpace(escrita.Categoria),
		titulo:        strings.TrimSpace(escrita.Titulo),
		valorCentavos: escrita.ValorCentavos,
	}
	if pedido.categoria == "" || pedido.titulo == "" {
		return pedidoValidado{}, ErrValidacao
	}
	if pedido.valorCentavos <= 0 {
		return pedidoValidado{}, ErrValidacao
	}
	if !formatoDaDataCivil.MatchString(escrita.Vencimento) {
		return pedidoValidado{}, ErrValidacao
	}
	data, err := time.Parse("2006-01-02", escrita.Vencimento)
	if err != nil {
		return pedidoValidado{}, ErrValidacao
	}
	if data.Year() == 0 {
		return pedidoValidado{}, ErrValidacao
	}
	pedido.vencimento = data.Format("2006-01-02")

	if escrita.AtletaIDsNulo {
		return pedidoValidado{}, ErrValidacao
	}
	if escrita.AtletaIDs == nil {
		pedido.selecionarTodos = true
		return pedido, nil
	}
	if len(*escrita.AtletaIDs) == 0 {
		return pedidoValidado{}, ErrValidacao
	}
	vistos := make(map[string]bool, len(*escrita.AtletaIDs))
	pedido.atletaIDs = make([]string, 0, len(*escrita.AtletaIDs))
	for _, bruto := range *escrita.AtletaIDs {
		id := strings.ToLower(strings.TrimSpace(bruto))
		if !formatoDoUUID.MatchString(id) {
			return pedidoValidado{}, ErrValidacao
		}
		if vistos[id] {
			return pedidoValidado{}, ErrValidacao
		}
		vistos[id] = true
		pedido.atletaIDs = append(pedido.atletaIDs, id)
	}
	return pedido, nil
}

// validarAdminFinanceiro revalida dentro da transação o admin ativo da
// sessão e o seu escopo financeiro, travando a conta com FOR SHARE até o
// commit para que papel, status, versão e escopo não mudem entre a leitura
// e a gravação. users.finance_category_ids NULL é o
// admin global preservado (todas as categorias), a lista preenchida autoriza
// só as indicadas e a lista vazia não autoriza nenhuma. Categoria fora do
// catálogo responde antes do escopo. Nenhum outro vínculo (comissão, coach,
// categoria selecionada em B01) concede acesso financeiro.
func validarAdminFinanceiro(ctx context.Context, transacao pgx.Tx, adminID string, versaoDaSessao int, categoria string) error {
	if strings.TrimSpace(adminID) == "" || versaoDaSessao <= 0 {
		return ErrSessaoRevogada
	}

	var (
		papel             string
		status            string
		versaoAtual       int
		todasAsCategorias bool
		categorias        []string
	)
	err := transacao.QueryRow(ctx, `
SELECT role, status, session_version, finance_category_ids IS NULL,
       COALESCE(finance_category_ids, ARRAY[]::text[])
FROM users
WHERE id = $1::uuid
FOR SHARE`, adminID).Scan(&papel, &status, &versaoAtual, &todasAsCategorias, &categorias)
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

	var existe bool
	if err := transacao.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM categories WHERE id = $1)`, categoria).Scan(&existe); err != nil {
		return fmt.Errorf("consultar a categoria: %w", err)
	}
	if !existe {
		return ErrCategoriaInvalida
	}

	if !todasAsCategorias {
		for _, autorizada := range categorias {
			if autorizada == categoria {
				return nil
			}
		}
		return ErrPapelNaoAutorizado
	}
	return nil
}

// resolverDestinatarios devolve os atletas que recebem o lote já travados
// com FOR SHARE nas contas e nas fichas até o commit, para que papel,
// status e categoria conferidos não mudem entre a resolução e a gravação.
// Sem seleção, são os atletas ativos da categoria no momento da criação;
// com seleção, cada id precisa ser de atleta ativo da categoria indicada —
// qualquer inelegível derruba o lote inteiro sem gravar nada. A ordem das
// travas é a de user_id crescente, estável entre transações concorrentes
// sobrepostas, independente da ordem da seleção manual.
func resolverDestinatarios(ctx context.Context, transacao pgx.Tx, pedido pedidoValidado) ([]string, error) {
	if !pedido.selecionarTodos {
		// Uma consulta só resolve e trava os selecionados: o ORDER BY fixa a
		// ordem das travas FOR SHARE de contas e fichas, estável entre
		// transações concorrentes, sem depender da ordem da seleção. Quem não
		// volta elegível (inexistente, não atleta, inativo ou de outra
		// categoria) faz o conjunto voltar menor e derruba o lote inteiro. A
		// resposta preserva a ordem da seleção, como o contrato já previa.
		marcadores := make([]string, len(pedido.atletaIDs))
		argumentos := make([]any, 0, len(pedido.atletaIDs)+1)
		for indice, atletaID := range pedido.atletaIDs {
			marcadores[indice] = "$" + strconv.Itoa(indice+1) + "::uuid"
			argumentos = append(argumentos, atletaID)
		}
		argumentos = append(argumentos, pedido.categoria)
		consulta := `
SELECT p.user_id::text
FROM athlete_profiles p
JOIN users u ON u.id = p.user_id
WHERE p.user_id IN (` + strings.Join(marcadores, ", ") + `)
  AND p.category_id = $` + strconv.Itoa(len(argumentos)) + `
  AND u.role = 'athlete'
  AND u.status = 'active'
ORDER BY p.user_id
FOR SHARE OF u, p`
		linhas, err := transacao.Query(ctx, consulta, argumentos...)
		if err != nil {
			return nil, fmt.Errorf("conferir os atletas selecionados: %w", err)
		}
		elegiveis := make(map[string]bool, len(pedido.atletaIDs))
		for linhas.Next() {
			var atletaID string
			if err := linhas.Scan(&atletaID); err != nil {
				linhas.Close()
				return nil, fmt.Errorf("ler o atleta selecionado: %w", err)
			}
			elegiveis[atletaID] = true
		}
		if err := linhas.Err(); err != nil {
			linhas.Close()
			return nil, fmt.Errorf("percorrer os atletas selecionados: %w", err)
		}
		linhas.Close()
		if len(elegiveis) != len(pedido.atletaIDs) {
			return nil, ErrDadosInvalidos
		}
		return pedido.atletaIDs, nil
	}

	linhas, err := transacao.Query(ctx, `
SELECT p.user_id::text
FROM athlete_profiles p
JOIN users u ON u.id = p.user_id
WHERE p.category_id = $1
  AND u.role = 'athlete'
  AND u.status = 'active'
ORDER BY p.user_id
FOR SHARE OF u, p`, pedido.categoria)
	if err != nil {
		return nil, fmt.Errorf("selecionar os atletas da categoria: %w", err)
	}
	defer linhas.Close()

	destinatarios := make([]string, 0)
	for linhas.Next() {
		var atletaID string
		if err := linhas.Scan(&atletaID); err != nil {
			return nil, fmt.Errorf("ler o atleta da categoria: %w", err)
		}
		destinatarios = append(destinatarios, atletaID)
	}
	if err := linhas.Err(); err != nil {
		return nil, fmt.Errorf("percorrer os atletas da categoria: %w", err)
	}
	if len(destinatarios) == 0 {
		return nil, ErrSemDestinatarios
	}
	return destinatarios, nil
}

// despacharPushEmSegundoPlano dispara o despacho pós-commit sem segurar a
// resposta. Com o canal desligado (enviador nil ou Habilitado falso) nem
// goroutine nasce: sem push configurado, a publicação persiste cobrança
// e aviso sem nenhuma tentativa, como antes. A goroutine única recebe
// uma cópia dos destinatários e deriva o seu próprio contexto dentro de
// despacharPush, desvinculado do cancelamento do pedido.
func (s *Servico) despacharPushEmSegundoPlano(ctx context.Context, destinatarios []string) {
	if s.enviador == nil || !s.enviador.Habilitado() {
		return
	}
	copia := append([]string(nil), destinatarios...)
	go s.despacharPush(ctx, copia)
}

// despacharPush avisa, depois do commit e já fora do caminho do pedido,
// cada instalação ativa dos titulares com a preferência de liga e
// cobrança habilitada. A seleção é só o ponto de partida: o Enviador relê
// inscrição, conta, ficha e preferência na chamada, e qualquer falha é
// ignorada — a cobrança e o aviso já estão persistidos e o payload é o
// mesmo de sempre (só o tipo genérico), sem promessa de entrega durável.
// O contexto do despacho nasce de WithoutCancel sobre o do pedido, com o
// prazo agregado explícito de prazoAgregadoDoPushDaCobranca cobrindo a
// seleção e todos os envios: o fim do HTTP não cancela a tentativa, mas
// um provedor pendurado não segura o despacho para sempre. Os envios
// rodam em workers fixos (enviosSimultaneosDoPushDaCobranca), nunca numa
// goroutine por inscrição sem limite.
func (s *Servico) despacharPush(ctx context.Context, destinatarios []string) {
	if s.enviador == nil || !s.enviador.Habilitado() {
		return
	}
	ctxPush, cancelarPush := context.WithTimeout(context.WithoutCancel(ctx), prazoAgregadoDoPushDaCobranca)
	defer cancelarPush()

	inscricoes := make([]string, 0)
	for _, atletaID := range destinatarios {
		if ctxPush.Err() != nil {
			return
		}
		linhas, err := s.pool.Query(ctxPush, `
SELECT s.id::text
FROM push_subscriptions s
JOIN users u ON u.id = s.user_id
JOIN athlete_profiles p ON p.user_id = s.user_id
WHERE s.user_id = $1::uuid
  AND s.status = 'active'
  AND u.role = 'athlete'
  AND u.status = 'active'
  AND p.push_league_and_billing
ORDER BY s.id`, atletaID)
		if err != nil {
			continue
		}
		if err := func() error {
			defer linhas.Close()
			for linhas.Next() {
				var inscricaoID string
				if err := linhas.Scan(&inscricaoID); err != nil {
					return err
				}
				inscricoes = append(inscricoes, inscricaoID)
			}
			return linhas.Err()
		}(); err != nil {
			continue
		}
	}

	if len(inscricoes) == 0 {
		return
	}

	// Workers fixos puxando índices de um contador atômico: no máximo
	// enviosSimultaneosDoPushDaCobranca envios em voo, com o prazo
	// agregado cobrindo o conjunto inteiro. Cada envio revalida o
	// destino no Enviador antes da rede, como no despacho síncrono.
	var proximo atomic.Int64
	var grupo sync.WaitGroup
	trabalhadores := enviosSimultaneosDoPushDaCobranca
	if len(inscricoes) < trabalhadores {
		trabalhadores = len(inscricoes)
	}
	grupo.Add(trabalhadores)
	for i := 0; i < trabalhadores; i++ {
		go func() {
			defer grupo.Done()
			for ctxPush.Err() == nil {
				indice := int(proximo.Add(1) - 1)
				if indice >= len(inscricoes) {
					return
				}
				_ = s.enviador.Enviar(ctxPush, inscricoes[indice],
					push.Mensagem{Tipo: push.TipoCobrancaCriada}, ttlDaCobranca)
			}
		}()
	}
	grupo.Wait()
}

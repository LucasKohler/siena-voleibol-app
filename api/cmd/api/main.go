// Command api sobe o servidor HTTP da API e roda as operações explícitas de
// manutenção do banco.
//
// Uso:
//
//	api                  sobe o servidor
//	api migrate up       aplica as migrações pendentes
//	api migrate down     reverte a última migração aplicada
//	api migrate status   lista as migrações aplicadas e pendentes
//	api seed admin       cria a primeira conta admin ativa
//
// O servidor não migra ao subir. A preparação de um banco novo é
// `api migrate up` e depois `api seed admin`.
//
// `api seed admin` não recebe credenciais na linha de comando: a identidade e a
// senha vêm somente do ambiente da própria operação, e o banco apontado por
// DATABASE_URL precisa estar migrado.
//
//	SIENA_ADMIN_IDENTIFIER  e-mail ou telefone do administrador, como digitado em A02
//	SIENA_ADMIN_PASSWORD    senha inicial, sujeita à política de senha do app
//	DATABASE_URL            banco já migrado por `api migrate up`
//
// A conta criada é `admin`, `active`, com a identidade normalizada e o mesmo
// hash Argon2id do login. Com um administrador já existente a operação é
// idempotente e não altera contas, papéis nem senhas; sem administrador prévio,
// uma identidade já usada por outra conta faz a operação falhar sem modificar
// nada. A saída nunca repete a senha nem o hash gravado. `api seed help` mostra
// a ajuda da operação.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/LucasKohler/siena-voleibol-app/api/internal/autenticacao"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/config"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/db"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/financeiro"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/httpapi"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/push"
	"github.com/LucasKohler/siena-voleibol-app/api/internal/servidor"
)

func main() {
	if len(os.Args) > 1 {
		var err error
		switch os.Args[1] {
		case "migrate":
			err = migrar(os.Args[2:])
		case "seed":
			err = semear(os.Args[2:])
		default:
			fmt.Fprintln(os.Stderr, "uso: api [migrate up|down|status] | api seed admin")
			os.Exit(2)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}

	if err := servir(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// servir roda o servidor HTTP. O banco é aberto, mas as migrações não são
// aplicadas ao subir: migrar é passo explícito do comando `migrate`.
func servir() error {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}

	// A origem do Next é a única aceita nas mutações e decide o Secure do
	// cookie: fora de localhost o cookie só trafega por https.
	origemWeb, seguro, err := autenticacao.InterpretarOrigemWeb(os.Getenv("SIENA_WEB_ORIGIN"))
	if err != nil {
		return err
	}

	ctx, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer parar()

	pool, err := db.Abrir(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	pronto := func(ctx context.Context) error { return db.Pronto(ctx, pool) }

	// A entrada com Google é opcional no bootstrap: sem as variáveis do
	// cliente, o fluxo fica indisponível e o login local segue funcionando.
	// Quem monta a configuração é a composição deste binário
	// (googleDaComposicao em oauth_padrao.go/oauth_e2e.go): no padrão,
	// só os endpoints oficiais do Google; no dedicado E2E
	// (-tags e2econtrole) com SIENA_E2E_OAUTH_BASE_URL de loopback, o
	// provedor OAuth local da execução (tarefa 3.2), sempre pela mesma
	// validação real de ComGoogle.
	opcoes := make([]autenticacao.OpcaoDeSessao, 0, 1)
	google, googleOk, errGoogle := googleDaComposicao(os.Getenv, origemWeb)
	if errGoogle != nil {
		return errGoogle
	}
	if googleOk {
		opcoes = append(opcoes, autenticacao.ComGoogle(google))
	}
	// Composição E2E (tarefa 1.4): só o binário dedicado (-tags e2econtrole)
	// com SIENA_E2E_CONTROLE_ADDR de loopback liga o relógio compartilhado e
	// o canal de controle; o binário padrão nem lê a variável como comando —
	// com ela presente, a subida falha em vez de expor qualquer superfície.
	// No modo controlado, sessões e roteador abaixo compartilham a mesma
	// função relogioE2E.Agora; sem endereço (dedicado ou padrão) ela é o
	// relógio de parede permanente, e com endereço vale a parede até o
	// primeiro PUT explícito do canal.
	relogioE2E, modoControlado, errRelogio := prepararRelogioE2E(os.Getenv)
	if errRelogio != nil {
		return errRelogio
	}
	if modoControlado {
		opcoes = append(opcoes, autenticacao.ComRelogio(relogioE2E.Agora))
	}
	sessoes := autenticacao.NovasSessoes(pool, origemWeb, seguro, opcoes...)

	// O ciclo de lembretes acompanha o processo da API: uma passagem ao iniciar
	// e outra aproximadamente a cada minuto, ambas interrompidas pelo mesmo
	// contexto de desligamento. O canal de push é montado fora do roteador para
	// compartilhar a configuração VAPID e o pool com o dreno da fila.
	servicoDePush, opcoesDePush, encerrarPush, errPush := montarPushDaComposicao(sessoes, os.Getenv, log)
	if errPush != nil {
		return errPush
	}
	defer encerrarPush()
	// A guarda de comprovantes usa o mesmo contrato S3_* do bootstrap já
	// validado pelo config.Load. Sem ele completo o armazenamento é nil e a
	// guarda degrada em no-op, sem derrubar o ciclo nem as demais rotas.
	armazenamentoDaGuarda, errArmazenamento := financeiro.NovoArmazenamento(cfg.S3)
	if errArmazenamento != nil {
		log.Error("armazenamento dos comprovantes indisponível para a guarda", "erro", errArmazenamento)
		armazenamentoDaGuarda = nil
	}
	dependencias := dependenciasDoCiclo{pool: pool, servicoDePush: servicoDePush, armazenamento: armazenamentoDaGuarda, log: log}
	executarCicloControlado := func(ctxCiclo context.Context) (resumoDoCicloGlobal, error) {
		return executarCicloGlobal(ctxCiclo, dependencias, relogioE2E.Agora, true)
	}
	encerrarControle, errControle := subirControleE2E(os.Getenv("SIENA_E2E_CONTROLE_ADDR"), log, relogioE2E, executarCicloControlado)
	if errControle != nil {
		return errControle
	}
	defer encerrarControle()

	var pararJob func()
	var encerrouJob <-chan struct{}
	if modoControlado {
		// Sem passagem periódica: um disparo automático no instante fixado
		// disputaria as contagens que o caso congelado lê do ciclo manual.
		// O runner encerra o processo (e com ele o listener) ao fim da run.
		pararJob = func() {}
		encerrado := make(chan struct{})
		close(encerrado)
		encerrouJob = encerrado
	} else {
		jobCtx, parar := context.WithCancel(ctx)
		pararJob = parar
		encerrouJob = iniciarCicloDeLembretes(jobCtx, pool, servicoDePush, armazenamentoDaGuarda, log)
	}

	// O contrato S3_* já validado pelo config.Load é fixado na montagem do
	// roteador: sem ele completo, só o envio de comprovante degrada (500) e
	// as demais rotas seguem intactas. ComRelogio recebe o mesmo relógio das
	// sessões; no binário padrão é o relógio de parede, como antes.
	opcoesDoRoteador := []httpapi.OpcaoDoRoteador{
		httpapi.ComConfiguracaoS3(cfg.S3),
		httpapi.ComRelogio(relogioE2E.Agora),
	}
	opcoesDoRoteador = append(opcoesDoRoteador, opcoesDePush...)
	err = servidor.Rodar(ctx, cfg.Addr, httpapi.NovoRoteadorComSessao(log, pronto, sessoes, opcoesDoRoteador...), log)

	// O desligamento para o job antes de fechar o pool. Uma passagem em
	// andamento termina ou é cancelada junto do contexto do processo.
	pararJob()
	<-encerrouJob
	return err
}

// intervaloDoCicloDeLembretes é o período aproximado entre passagens do job.
const intervaloDoCicloDeLembretes = time.Minute

// prazoDaGuardaNoCiclo é o orçamento do estágio da guarda dentro de uma
// passagem do ciclo: o mesmo prazo interno de ProcessarGuardaDeComprovantes.
// Com contexto próprio, um storage pendurado encerra só o estágio — o
// `ctx` do ciclo segue vivo, os jobs seguintes da mesma passagem rodam
// e o lock transacional da guarda é liberado no fim da tentativa.
const prazoDaGuardaNoCiclo = 30 * time.Second

// iniciarCicloDeLembretes sobe a goroutine do job e devolve o canal que fecha
// quando ela termina. A prontidão das tabelas é conferida antes de cada
// passagem; enquanto o banco não estiver migrado, o ciclo é adiado sem derrubar
// a API. O log agrega apenas contagens e duração, nunca material de inscrição.
func iniciarCicloDeLembretes(ctx context.Context, pool *pgxpool.Pool, servico *push.Servico, armazenamento *financeiro.Armazenamento, log *slog.Logger) <-chan struct{} {
	encerrou := make(chan struct{})
	go func() {
		defer close(encerrou)

		executar := func() {
			_, _ = executarCicloGlobal(ctx, dependenciasDoCiclo{pool: pool, servicoDePush: servico, armazenamento: armazenamento, log: log}, time.Now, false)
		}
		prontoParaExecutar := func() bool {
			if err := db.Pronto(ctx, pool); err != nil {
				if ctx.Err() == nil {
					log.Warn("ciclo de lembretes adiado até o banco ficar pronto", "erro", err)
				}
				return false
			}
			return true
		}

		if prontoParaExecutar() {
			executar()
		}

		relogio := time.NewTicker(intervaloDoCicloDeLembretes)
		defer relogio.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-relogio.C:
				if prontoParaExecutar() {
					executar()
				}
			}
		}
	}()
	return encerrou
}

// migrar roda o subcomando de migração com a mesma configuração do servidor.
func migrar(args []string) error {
	if len(args) != 1 {
		return errors.New("uso: api migrate up|down|status")
	}

	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}

	ctx, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer parar()

	pool, err := db.Abrir(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	switch args[0] {
	case "up":
		return db.MigrarSubir(ctx, pool)
	case "down":
		return db.MigrarDescer(ctx, pool)
	case "status":
		return db.MigrarStatus(ctx, pool, os.Stdout)
	default:
		return fmt.Errorf("subcomando desconhecido: %q (use up, down ou status)", args[0])
	}
}

// ajudaDoSeed é a ajuda de `api seed admin`, também disponível no binário por
// `api seed help`. Ela documenta as variáveis de ambiente e a ordem em relação
// às migrações sem sugerir credenciais em argumentos.
const ajudaDoSeed = `uso: api seed admin

Cria a primeira conta admin ativa em um banco já migrado por api migrate up.
A operação não aceita credenciais na linha de comando: elas vêm do ambiente
do próprio processo.

  SIENA_ADMIN_IDENTIFIER  e-mail ou telefone do administrador
  SIENA_ADMIN_PASSWORD    senha inicial, sujeita à política de senha
  DATABASE_URL            banco já migrado

Reexecutar com um administrador existente não duplica contas, não muda papéis
e não redefine senhas. A saída nunca repete a senha nem o hash gravado.
`

// semear roda o subcomando de seed. `seed admin` é a única forma de criar a
// primeira conta administradora: a operação fica fora das rotas públicas e das
// migrações de esquema, e as credenciais chegam somente pelo ambiente.
func semear(args []string) error {
	if len(args) == 1 && (args[0] == "help" || args[0] == "-h" || args[0] == "--help") {
		fmt.Fprint(os.Stdout, ajudaDoSeed)
		return nil
	}
	if len(args) != 1 || args[0] != "admin" {
		return errors.New("uso: api seed admin (consulte api seed help)")
	}

	identificador := os.Getenv("SIENA_ADMIN_IDENTIFIER")
	if identificador == "" {
		return errors.New("variável obrigatória ausente: SIENA_ADMIN_IDENTIFIER")
	}
	senha := os.Getenv("SIENA_ADMIN_PASSWORD")
	if senha == "" {
		return errors.New("variável obrigatória ausente: SIENA_ADMIN_PASSWORD")
	}

	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return err
	}

	ctx, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer parar()

	pool, err := db.Abrir(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	criado, err := autenticacao.ProvisionarAdminInicial(ctx, pool, identificador, senha)
	if err != nil {
		return fmt.Errorf("seed admin: %w", err)
	}

	if criado {
		fmt.Fprintln(os.Stdout, "seed admin: administrador inicial criado")
	} else {
		fmt.Fprintln(os.Stdout, "seed admin: administrador já existe")
	}
	return nil
}

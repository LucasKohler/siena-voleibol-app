package push

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Servico reúne a configuração do canal, o transporte e o pool usado para
// revalidar a inscrição e a conta imediatamente antes de cada envio. Os
// handlers HTTP também usam o serviço para inscrição, consulta e revogação.
type Servico struct {
	pool         *pgxpool.Pool
	configuracao Configuracao
	transporte   Transporte
}

// NovoServico monta o serviço sobre o pool. Configuração zero deixa o canal
// desligado, sem erro, para a API continuar funcionando sem VAPID. Configuração
// parcial ou malformada falha; transporte nil usa o transporte VAPID real.
func NovoServico(pool *pgxpool.Pool, cfg Configuracao, transporte Transporte) (*Servico, error) {
	if !cfg.Habilitada() {
		if cfg.ChavePublica != "" || cfg.ChavePrivada != "" || cfg.Contato != "" {
			return nil, errors.New("configuração Web Push incompleta")
		}
		return &Servico{pool: pool}, nil
	}
	if err := cfg.Validar(); err != nil {
		return nil, err
	}
	if transporte == nil {
		var err error
		transporte, err = NovoTransporteVAPID(cfg, nil)
		if err != nil {
			return nil, err
		}
	}
	return &Servico{pool: pool, configuracao: cfg, transporte: transporte}, nil
}

// Habilitado informa se o trio VAPID foi configurado e validado.
func (s *Servico) Habilitado() bool {
	return s != nil && s.configuracao.Habilitada() && s.transporte != nil
}

// ChavePublica devolve a chave pública VAPID para o cliente. Com o canal
// desligado devolve vazio.
func (s *Servico) ChavePublica() string {
	if s == nil || !s.Habilitado() {
		return ""
	}
	return s.configuracao.ChavePublica
}

// Provedores devolve a allowlist usada na validação do endpoint recebido.
func (s *Servico) Provedores() []string {
	if s == nil {
		return nil
	}
	return s.configuracao.Provedores
}

// Enviar revalida a inscrição ativa e a conta ativa no banco antes da rede.
// A nova cobrança (charge_created, sem fila durável) revalida ainda, na mesma
// leitura, o titular atleta ativo, a ficha presente e a preferência de liga e
// cobrança habilitada: qualquer critério perdido devolve ErrInscricaoInvalida
// sem chamada ao transporte, relendo o estado commitado no instante da
// tentativa. Uma inscrição removida pelo provedor (404/410) é desativada com
// incremento de
// revisão; os demais erros preservam a inscrição. Quando a mensagem vem da fila
// durável, a leitura do destino exige o item sending e repete, na mesma query,
// todos os critérios do evento: titular e geração da inscrição, conta ativa,
// ficha na categoria, opt-in, resposta pendente, janela da fase,
// consentimento de boas-vindas ou, nos avisos de liga, correspondência com
// a etapa, a preferência de liga/cobranças e o estado pertinente da etapa
// (na publicação, também a presença do titular na lista oficial).
// O TTL é recalculado com o início vigente e o instante da tentativa, nunca
// com a leitura anterior à reserva. Um aviso de liga sem item da fila é
// recusado antes da rede: sem o item não há o vínculo titular×etapa para
// revalidar os critérios acima.
func (s *Servico) Enviar(ctx context.Context, inscricaoID string, mensagem Mensagem, ttl time.Duration) Resultado {
	if !s.Habilitado() {
		return Resultado{Erro: ErrIndisponivel}
	}
	if err := mensagem.Validar(); err != nil {
		return Resultado{Erro: ErrMensagemInvalida}
	}
	if !UUIDValido(inscricaoID) || s.pool == nil {
		return Resultado{Erro: ErrInscricaoInvalida}
	}
	if (mensagem.EntregaID == "") != mensagem.InstanteDaTentativa.IsZero() {
		return Resultado{Erro: ErrMensagemInvalida}
	}
	if mensagem.EntregaID != "" && !UUIDValido(mensagem.EntregaID) {
		return Resultado{Erro: ErrMensagemInvalida}
	}
	if mensagem.EntregaID == "" && tipoDeLiga(mensagem.Tipo) {
		return Resultado{Erro: ErrInscricaoInvalida}
	}

	const consultaDoDestino = `
SELECT s.user_id::text, s.endpoint, s.p256dh, s.auth, s.revision
FROM push_subscriptions s
JOIN users u ON u.id = s.user_id
WHERE s.id = $1::uuid
  AND s.status = 'active'
  AND u.status = 'active'`
	const consultaDoDestinoDaCobranca = `
SELECT s.user_id::text, s.endpoint, s.p256dh, s.auth, s.revision
FROM push_subscriptions s
JOIN users u ON u.id = s.user_id
JOIN athlete_profiles p ON p.user_id = s.user_id
WHERE s.id = $1::uuid
  AND s.status = 'active'
  AND u.role = 'athlete'
  AND u.status = 'active'
  AND p.push_league_and_billing`
	const consultaDoDestinoDaFila = `
SELECT s.user_id::text, s.endpoint, s.p256dh, s.auth, s.revision,
       CASE
         WHEN d.training_id IS NULL THEN d.created_at + interval '24 hours'
         WHEN d.phase = '24h' THEN t.starts_at - interval '5 hours'
         ELSE t.starts_at - interval '3 hours'
       END
FROM push_deliveries d
JOIN push_subscriptions s ON s.id = d.subscription_id
JOIN users u ON u.id = s.user_id
LEFT JOIN athlete_profiles p ON p.user_id = s.user_id
LEFT JOIN training_sessions t ON t.id = d.training_id
LEFT JOIN training_attendance a
       ON a.training_id = d.training_id
      AND a.athlete_id = s.user_id
LEFT JOIN league_stages ls ON ls.id = d.league_stage_id
LEFT JOIN notifications n ON n.id = d.notification_id
WHERE d.id = $1::uuid
  AND d.subscription_id = $2::uuid
  AND d.status = 'sending'
  AND d.subscription_revision = s.revision
  AND s.status = 'active'
  AND u.role = 'athlete'
  AND u.status = 'active'
  AND (
    (
      d.training_id IS NULL
      AND d.phase IS NULL
      AND d.league_stage_id IS NULL
      AND s.welcome_consent
      AND $3 = 'registration_approved'
      AND $4::timestamptz < d.created_at + interval '24 hours'
    )
    OR (
      d.training_id IS NOT NULL
      AND d.phase IS NOT NULL
      AND d.league_stage_id IS NULL
      AND d.training_id::text = $5
      AND (
        (d.phase = '24h' AND $3 = 'training_reminder_24h'
          AND $4::timestamptz >= t.starts_at - interval '24 hours'
          AND $4::timestamptz < t.starts_at - interval '5 hours')
        OR (d.phase = '5h' AND $3 = 'training_reminder_5h'
          AND $4::timestamptz >= t.starts_at - interval '5 hours'
          AND $4::timestamptz < t.starts_at - interval '3 hours')
        OR (d.phase = 'manual' AND $3 = 'training_reminder_manual'
          AND $4::timestamptz < t.starts_at - interval '3 hours')
      )
      AND p.category_id = t.category_id
      AND p.push_training_reminders
      AND COALESCE(a.status, 'pending') = 'pending'
    )
    OR (
      d.league_stage_id IS NOT NULL
      AND d.training_id IS NULL
      AND d.phase IS NULL
      AND d.league_stage_id::text = $6
      AND $3 IN ('league_stage_opened', 'league_stage_updated', 'league_stage_cancelled', 'callup_published')
      AND p.category_id = ls.category_id
      AND p.push_league_and_billing
      AND (
        ($3 <> 'league_stage_updated'
          AND d.source_event_key = $3 || ':' || $6)
        OR ($3 = 'league_stage_updated'
          AND d.source_event_key ~ ('^league_stage_updated:' || $6 || ':[0-9]+$'))
      )
      AND (
        d.notification_id IS NULL
        OR (
          n.recipient_user_id = s.user_id
          AND n.type = $3
          AND n.source_event_key = d.source_event_key
          AND n.resource_id = $6
        )
      )
      AND (
        (($3 = 'league_stage_opened' OR $3 = 'league_stage_updated') AND ls.status <> 'cancelled')
        OR ($3 = 'league_stage_cancelled' AND ls.status = 'cancelled')
        OR ($3 = 'callup_published' AND ls.status = 'published'
          AND EXISTS (
            SELECT 1 FROM call_ups cu
            WHERE cu.stage_id = ls.id AND cu.athlete_id = s.user_id
          ))
      )
      AND $4::timestamptz < d.created_at + interval '24 hours'
    )
  )`

	// O titular e a revisão são lidos junto com o material enviado. A resposta
	// 404/410 só desativa a mesma geração: uma resposta tardia de uma inscrição
	// anterior não pode derrubar a reinscrição nem a inscrição de outro titular.
	var destino Destino
	var usuarioID string
	var revisao int
	var err error
	// A tentativa durável recebe um prazo próprio para a rede. O TTL continua
	// sendo calculado com o instante fixo da mensagem, mas a consulta pode ter
	// consumido parte da validade: o prazo desconta esse tempo e impede que
	// DNS, cifragem ou assinatura atravessem a expiração antes do POST. O
	// contexto original fica para a limpeza da inscrição depois da resposta.
	ctxDaTentativa := ctx
	if mensagem.EntregaID != "" {
		inicioDaConsulta := time.Now()
		var expiraEm time.Time
		err = s.pool.QueryRow(ctx, consultaDoDestinoDaFila,
			mensagem.EntregaID, inscricaoID, mensagem.Tipo,
			mensagem.InstanteDaTentativa.UTC(), mensagem.TreinoID, mensagem.EtapaID).
			Scan(&usuarioID, &destino.Endpoint, &destino.P256DH, &destino.Auth, &revisao, &expiraEm)
		if err == nil {
			validade := expiraEm.Sub(mensagem.InstanteDaTentativa)
			if validade <= 0 {
				return Resultado{Erro: ErrInscricaoInvalida}
			}
			ttl = validade
			restante := validade - time.Since(inicioDaConsulta)
			if restante <= 0 {
				// A consulta consumiu toda a validade: a expiração é
				// comprovadamente anterior à rede, então não é indeterminada.
				return Resultado{Erro: ErrEnvioTemporario}
			}
			var cancelar context.CancelFunc
			ctxDaTentativa, cancelar = context.WithTimeout(ctx, restante)
			defer cancelar()
		}
	} else if mensagem.Tipo == TipoCobrancaCriada {
		err = s.pool.QueryRow(ctx, consultaDoDestinoDaCobranca, inscricaoID).
			Scan(&usuarioID, &destino.Endpoint, &destino.P256DH, &destino.Auth, &revisao)
	} else {
		err = s.pool.QueryRow(ctx, consultaDoDestino, inscricaoID).
			Scan(&usuarioID, &destino.Endpoint, &destino.P256DH, &destino.Auth, &revisao)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return Resultado{Erro: ErrInscricaoInvalida}
	}
	if err != nil {
		return Resultado{Erro: ErrEnvioTemporario}
	}

	resultado := s.transporte.Enviar(ctxDaTentativa, destino, mensagem, ttl)
	if errors.Is(resultado.Erro, ErrInscricaoExpirada) {
		_, _ = s.pool.Exec(ctx, `
UPDATE push_subscriptions
SET status = 'disabled', revision = revision + 1, updated_at = now()
WHERE id = $1::uuid
  AND user_id = $2::uuid
  AND revision = $3
  AND status = 'active'`, inscricaoID, usuarioID, revisao)
	}
	return resultado
}

// Inscrito informa se a instalação tem inscrição ativa da conta. A leitura é
// sempre recortada por usuário e instalação; outra conta responde false.
func (s *Servico) Inscrito(ctx context.Context, usuarioID, instalacao string) (bool, error) {
	if s == nil || s.pool == nil {
		return false, nil
	}
	var inscrito bool
	err := s.pool.QueryRow(ctx, `
SELECT EXISTS (
  SELECT 1
  FROM push_subscriptions
  WHERE user_id = $1::uuid
    AND installation_id = $2::uuid
    AND status = 'active'
)`, usuarioID, instalacao).Scan(&inscrito)
	return inscrito, err
}

// Inscrever ativa uma única inscrição para a combinação endpoint+instalação.
// Antes, desativa a inscrição ativa da mesma instalação, de outro titular, e a
// do mesmo endpoint em outra instalação; as outras inscrições do titular ficam
// intactas. O vínculo é o hash opaco da sessão que registrou a instalação.
//
// Esta entrada preserva os chamadores que já validaram a sessão fora do
// serviço. O caminho HTTP usa InscreverComSessao, que revalida a sessão
// persistida dentro da mesma transação da inscrição.
func (s *Servico) Inscrever(ctx context.Context, usuarioID, instalacao, vinculo string, destino Destino, consentimento bool) error {
	return s.inscrever(ctx, usuarioID, instalacao, vinculo, "", 0, destino, consentimento)
}

// InscreverComSessao grava a inscrição depois de revalidar, na própria
// transação, a linha de sessions, a versão da sessão e o papel/estado da conta.
// A sessão é conferida antes de qualquer escrita e o lock da linha de sessions
// é o mesmo ponto de encontro usado pelo logout: uma sessão encerrada não
// consegue deixar inscrição ativa para o vínculo que acabou de sair.
//
// O hash é o token opaco já convertido para o formato do SCS (SHA-256 em
// base64url sem padding). Nenhum material novo de sessão é persistido; o valor
// só participa da consulta e não aparece em log.
func (s *Servico) InscreverComSessao(ctx context.Context, usuarioID, instalacao, vinculo, hashDaSessao string, versaoDaSessao int, destino Destino, consentimento bool) error {
	if hashDaSessao == "" || versaoDaSessao <= 0 {
		return ErrSessaoInvalida
	}
	return s.inscrever(ctx, usuarioID, instalacao, vinculo, hashDaSessao, versaoDaSessao, destino, consentimento)
}

func (s *Servico) inscrever(ctx context.Context, usuarioID, instalacao, vinculo, hashDaSessao string, versaoDaSessao int, destino Destino, consentimento bool) error {
	if s == nil || s.pool == nil {
		return ErrIndisponivel
	}
	if err := ValidarDestino(destino.Endpoint, s.configuracao.Provedores); err != nil {
		return err
	}
	if err := ValidarChavesDeInscricao(destino.P256DH, destino.Auth); err != nil {
		return err
	}

	// Read Committed explícito: depois de esperar um lock, a leitura precisa
	// enxergar o commit da operação concorrente mesmo que o banco tenha outro
	// nível como padrão.
	tx, err := s.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if hashDaSessao != "" {
		// A linha de sessions é o primeiro lock, tanto aqui quanto no logout.
		// Assim a ativação e o encerramento da mesma sessão não se cruzam:
		// quem chega depois relê o estado já confirmado pelo commit anterior.
		var vigente bool
		err := tx.QueryRow(ctx, `
SELECT expiry > current_timestamp
FROM sessions
WHERE token = $1
FOR UPDATE`, hashDaSessao).Scan(&vigente)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrSessaoInvalida
		}
		if err != nil {
			return err
		}
		if !vigente {
			return ErrSessaoInvalida
		}

		var papel, status string
		var versaoAtual int
		err = tx.QueryRow(ctx, `
SELECT role, status, session_version
FROM users
WHERE id = $1::uuid
FOR SHARE`, usuarioID).Scan(&papel, &status, &versaoAtual)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrSessaoInvalida
		}
		if err != nil {
			return err
		}
		if papel != "athlete" ||
			(status != "active" && status != "pending_approval") ||
			versaoAtual != versaoDaSessao {
			return ErrSessaoInvalida
		}
	}

	// Serializa a ativação por instalação e por endpoint, inclusive quando
	// ainda não existe linha ativa: os índices parciais só enxergam o conflito
	// no INSERT, tarde demais para as duas transações concluírem. As chaves têm
	// namespaces explícitos e são adquiridas em ordem crescente do valor, para
	// caminhos que bloqueiam os dois recursos nunca formarem ciclo. A
	// instalação passa pelo cast para uuid antes do hash: o banco compara a
	// coluna como uuid, então grafias diferentes do mesmo UUID precisam
	// compartilhar a mesma chave de coordenação.
	var chaveInstalacao, chaveEndpoint int64
	if err := tx.QueryRow(ctx, `
SELECT hashtextextended('siena.push.instalacao:' || $1::uuid::text, 0),
       hashtextextended('siena.push.endpoint:' || $2::text, 0)`,
		instalacao, destino.Endpoint).Scan(&chaveInstalacao, &chaveEndpoint); err != nil {
		return err
	}
	if chaveInstalacao > chaveEndpoint {
		chaveInstalacao, chaveEndpoint = chaveEndpoint, chaveInstalacao
	}
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, chaveInstalacao); err != nil {
		return err
	}
	if chaveEndpoint != chaveInstalacao {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, chaveEndpoint); err != nil {
			return err
		}
	}

	if _, err := tx.Exec(ctx, `
UPDATE push_subscriptions
SET status = 'disabled', revision = revision + 1, updated_at = now()
WHERE status = 'active'
  AND (installation_id = $2::uuid OR endpoint = $3)
  AND NOT (installation_id = $2::uuid AND endpoint = $3 AND user_id = $1::uuid)`,
		usuarioID, instalacao, destino.Endpoint); err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `
INSERT INTO push_subscriptions (
  user_id, installation_id, endpoint, p256dh, auth, status, welcome_consent, session_binding, revision
)
VALUES ($1::uuid, $2::uuid, $3, $4, $5, 'active', $6, NULLIF($7, ''), 1)
ON CONFLICT (endpoint, installation_id) DO UPDATE
SET user_id = EXCLUDED.user_id,
    p256dh = EXCLUDED.p256dh,
    auth = EXCLUDED.auth,
    status = 'active',
    welcome_consent = EXCLUDED.welcome_consent,
    session_binding = EXCLUDED.session_binding,
    -- Reativar o mesmo destino com a mesma sessão e as mesmas chaves não é uma
    -- nova geração: a entrega já preparada continua válida. Qualquer troca de
    -- titular, destino, chaves ou vínculo incrementa a revisão.
    revision = CASE
      WHEN push_subscriptions.status = 'active'
       AND push_subscriptions.user_id = EXCLUDED.user_id
       AND push_subscriptions.p256dh = EXCLUDED.p256dh
       AND push_subscriptions.auth = EXCLUDED.auth
       AND push_subscriptions.session_binding IS NOT DISTINCT FROM EXCLUDED.session_binding
      THEN push_subscriptions.revision
      ELSE push_subscriptions.revision + 1
    END,
    updated_at = now()`,
		usuarioID, instalacao, destino.Endpoint, destino.P256DH, destino.Auth, consentimento, vinculo); err != nil {
		return err
	}

	return tx.Commit(ctx)
}

// RevogarDaInstalacao desativa somente a inscrição ativa da própria conta
// naquela instalação. É idempotente e não toca nas outras instalações.
func (s *Servico) RevogarDaInstalacao(ctx context.Context, usuarioID, instalacao string) error {
	if s == nil || s.pool == nil {
		return ErrIndisponivel
	}
	_, err := s.pool.Exec(ctx, `
UPDATE push_subscriptions
SET status = 'disabled', revision = revision + 1, updated_at = now()
WHERE user_id = $1::uuid
  AND installation_id = $2::uuid
  AND status = 'active'`, usuarioID, instalacao)
	return err
}

// RevogarPorVinculo desativa as inscrições registradas pela sessão que está
// saindo. Como o vínculo é o hash do cookie da própria sessão, as demais
// sessões e dispositivos do titular são preservados.
func (s *Servico) RevogarPorVinculo(ctx context.Context, vinculo string) error {
	if s == nil || s.pool == nil || vinculo == "" {
		return nil
	}
	_, err := s.pool.Exec(ctx, `
UPDATE push_subscriptions
SET status = 'disabled', revision = revision + 1, updated_at = now()
WHERE session_binding = $1
  AND status = 'active'`, vinculo)
	return err
}

// RevogarPorVinculoNaTransacao faz a mesma revogação usando a transação do
// chamador. O logout combina esta escrita com a remoção da linha de sessions na
// mesma transação, na ordem sessions -> push_subscriptions, compatível com a
// ordem de locks da ativação.
func (s *Servico) RevogarPorVinculoNaTransacao(ctx context.Context, tx pgx.Tx, vinculo string) error {
	if s == nil || tx == nil || vinculo == "" {
		return nil
	}
	_, err := tx.Exec(ctx, `
UPDATE push_subscriptions
SET status = 'disabled', revision = revision + 1, updated_at = now()
WHERE session_binding = $1
  AND status = 'active'`, vinculo)
	return err
}

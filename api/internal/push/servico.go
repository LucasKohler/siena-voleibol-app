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

// Enviar revalida a inscrição ativa e a conta ativa no banco antes da rede. Uma
// inscrição removida pelo provedor (404/410) é desativada com incremento de
// revisão; os demais erros preservam a inscrição.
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

	// O titular e a revisão são lidos junto com o material enviado. A resposta
	// 404/410 só desativa a mesma geração: uma resposta tardia de uma inscrição
	// anterior não pode derrubar a reinscrição nem a inscrição de outro titular.
	var destino Destino
	var usuarioID string
	var revisao int
	err := s.pool.QueryRow(ctx, `
SELECT s.user_id::text, s.endpoint, s.p256dh, s.auth, s.revision
FROM push_subscriptions s
JOIN users u ON u.id = s.user_id
WHERE s.id = $1::uuid
  AND s.status = 'active'
  AND u.status = 'active'`, inscricaoID).Scan(&usuarioID, &destino.Endpoint, &destino.P256DH, &destino.Auth, &revisao)
	if errors.Is(err, pgx.ErrNoRows) {
		return Resultado{Erro: ErrInscricaoInvalida}
	}
	if err != nil {
		return Resultado{Erro: ErrEnvioTemporario}
	}

	resultado := s.transporte.Enviar(ctx, destino, mensagem, ttl)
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
func (s *Servico) Inscrever(ctx context.Context, usuarioID, instalacao, vinculo string, destino Destino, consentimento bool) error {
	if s == nil || s.pool == nil {
		return ErrIndisponivel
	}
	if err := ValidarDestino(destino.Endpoint, s.configuracao.Provedores); err != nil {
		return err
	}
	if err := ValidarChavesDeInscricao(destino.P256DH, destino.Auth); err != nil {
		return err
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()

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

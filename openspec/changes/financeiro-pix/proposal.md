Orquestrador: Codex · Revisor: agy

# Proposal

## Why

O Siena precisa publicar cobranças para atletas e acompanhar pagamentos PIX com conferência manual do extrato do clube.

## What Changes

- B07 cria cobranças para uma categoria ou para atletas selecionados. Cada destinatário recebe um aviso em A21 e, se tiver opt-in e inscrição ativa, o Web Push de nova cobrança.
- A Home sinaliza pendências e A11 lista as cobranças do atleta. A12 destaca o valor e oferece QR Code e cópia de `ClubSettings.pixCopyPaste`, configurado pelo admin no B06. A cópia exibe toast e anima o ícone para um check.
- O upload de PDF, JPEG ou PNG de até 10 MB para o bucket privado `comprovantes` move a cobrança para `receipt_under_review`. O acesso é temporário e restrito ao atleta autor e aos admins autorizados na categoria. A guarda é de 90 dias a partir de cada envio, com extensão até a decisão se o arquivo ainda estiver em análise.
- B06 reúne comprovantes em análise. O admin confere o extrato e escolhe Confirmar PIX ou Recusar. A revisão registra `reviewedBy` e `reviewedAt`. A recusa reabre a cobrança e permite reenvio. B01 soma comprovantes em análise aos cadastros pendentes da categoria.
- O vencimento classifica cobranças abertas como Atrasadas. O admin pode cancelar uma cobrança aberta ou atrasada com motivo registrado. Correções de valor ou vencimento usam cancelamento e nova emissão.

### Referências visuais

- [A11](../../../screens/a11-cobrancas/Cobrancas.html) e [A12](../../../screens/a12-cobrancas-pix/CobrancasPix.html)
- [B06](../../../screens/b06-admin-financeiro/AdminFinanceiro.html) e [B07](../../../screens/b07-admin-cobranca/AdminCobranca.html)

### Fora de escopo

- Geração de código PIX por cobrança, integração com banco ou provedor de pagamento e conciliação automática.
- Ligas (change 5) e agenda (change 7).

## Capabilities

### New Capabilities

- `financeiro-pix` — Cobranças, PIX fixo, upload, acesso, guarda e revisão manual dos comprovantes.

### Modified Capabilities

- `inicio-atleta` — Banner e resumo das cobranças do titular na Home.
- `painel-administrativo` — Soma de comprovantes em análise por categoria no B01.
- `central-notificacoes` — Aviso persistido de nova cobrança.
- `web-push` — Notificação de nova cobrança e clique para A11.

## Impact

A API Go recebe operações financeiras e cliente S3. O PostgreSQL recebe migrações Goose por timestamp. A web integra as rotas de cobrança, a Home, os destinos de navegação e os badges de B01. O pré-requisito de Web Push está em `origin/main`, com `treinos-e-presenca` integrado no PR #8 e arquivado pelo PR #9. O change 5 pode avançar em paralelo.

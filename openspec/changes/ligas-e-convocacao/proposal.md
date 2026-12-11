Orquestrador: Codex · Revisor: Gemini

# Proposal

## Why

O clube precisa reunir disponibilidade e convocação por categoria em um fluxo único. A infraestrutura de notificações e Web Push da Change 4 permite avisar atletas sobre as etapas no próprio app.

## What Changes

- B04 cadastra etapas, prazos, previsão de publicação e vagas por posição. O admin pode atualizar a logística ou cancelar a etapa com histórico e aviso à categoria.
- A15/A17 permitem responder e alterar disponibilidade até o prazo. A Home mostra a etapa aberta da categoria.
- B05 reúne os disponíveis por posição e publica a lista após o encerramento. A16 exibe a lista à categoria, e o push de publicação vai aos convocados.
- Referências visuais em `screens/a15-convocacoes-disponibilidade/`, `screens/a16-convocacoes-lista/`, `screens/a17-convocacoes-breve/`, `screens/b04-admin-etapa/` e `screens/b05-admin-convocacao/`. O fluxo e os estados seguem os requisitos desta change.
- Fora de escopo ficam taxas, cobranças, rascunho persistido de convocação, histórico navegável no A15, assinatura de lembrete no A17 e renderização de etapas na agenda. A Change 7 recebe um contrato de leitura.

## Capabilities

### New Capabilities

- `ligas-e-convocacao` — cadastro de etapas, disponibilidade, publicação e cancelamento.

### Modified Capabilities

- `inicio-atleta` — projeção da etapa aberta com link para a convocação.
- `central-notificacoes` — avisos na caixa de entrada para abertura, publicação, mudança relevante e cancelamento.
- `web-push` — entrega de avisos de liga e navegação para a etapa.

## Impact

API Go e PostgreSQL, fila de notificações, service worker, área do atleta e painel administrativo. Migrações por timestamp para permitir trabalho paralelo na Change 6.

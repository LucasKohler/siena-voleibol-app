Orquestrador: Codex · Revisor: Gemini

# Proposal

## Why

A Change 4 de 7 dá aos atletas um meio de responder aos treinos e ao clube uma lista atualizada para organizar a sessão. Ela aproveita o card da Home e a central de avisos publicados pela Change 3, integrada pelo PR #6 e arquivada pelo PR #7 em `origin/main` (`6475c67`).

## What Changes

- Em B03, criar e editar treinos por categoria, com recorrência semanal opcional até uma data final informada no cadastro. Mostrar confirmados, ausentes, pendentes e as justificativas de ausência.
- Em A13, confirmar com um toque em “Eu vou” e oferecer “Alterar” no toast. “Não vou” abre A14, com motivo obrigatório e observação opcional. O prazo para responder, editar ou desfazer termina 3h antes do início.
- Em A13, mostrar a distribuição das respostas do treino selecionado sobre o total de atletas elegíveis. A lista nominal de confirmados fica disponível para atletas ativos da categoria e na visão administrativa de B03.
- Preencher o card Próximo treino de A07/A08 com o primeiro treino futuro elegível, a resposta do atleta e o acesso a `/treino`, conforme o contrato da Change 3.
- Habilitar Web Push com VAPID, inscrição por dispositivo, opt-in em A06 e A22 e suporte a iOS e iPadOS 16.4+ para o PWA instalado. Estender o service worker com os handlers `push` e `notificationclick`.
- Enviar lembretes automáticos 24h e 5h antes, somente a pendentes e sem duplicação, com job na API Go coordenado no PostgreSQL. Usar `America/Sao_Paulo` para horários do clube. B03 oferece um disparo manual de push por treino para pendentes com opt-in. A aprovação gera aviso de boas-vindas e push para dispositivos inscritos para esse fim.

Referências visuais. [A13](../../../screens/a13-treino-presenca/TreinoPresenca.html), [A14](../../../screens/a14-treino-ausencia/TreinoAusencia.html), [B03](../../../screens/b03-admin-treinos/AdminTreinos.html), [A06](../../../screens/a06-cadastro-analise/CadastroAnalise.html) e [A22](../../../screens/a22-meu-perfil/MeuPerfil.html). Em B03, o botão de lembrete passa a indicar push. Em A13, vale o rótulo “Eu vou” do Fluxo 3.

## Capabilities

### New Capabilities

- `treinos-e-presenca` — Sessões, recorrência, respostas, acompanhamento administrativo e regras dos lembretes.
- `web-push` — Consentimento e inscrições por dispositivo, envio VAPID e navegação a partir da notificação.

### Modified Capabilities

- `inicio-atleta` — Preenche o card Próximo treino com dados do módulo e a resposta do titular.
- `perfil-atleta` — Usa a preferência de treino para entrega a dispositivos inscritos e permite gerir o canal push em A22.
- `onboarding-atleta` — Permite ativar o aviso de aprovação em A06 e registra as boas-vindas após a aprovação em B02.
- `central-notificacoes` — Recebe os avisos automáticos de treino e aprovação e resolve seus destinos.
- `design-system-web` — Habilita Treino e Treinos nas respectivas barras inferiores.

## Impact

- API Go e PostgreSQL. Entram sessões, respostas, inscrições Web Push e registros de disparo. Migrações Goose usam timestamps UTC únicos, preservando as versões publicadas e permitindo trabalho paralelo com a Change 7.
- Next.js, `web/public/sw.js` e contratos de Home, perfil, onboarding e central. A execução dos jobs requer pelo menos uma instância da API em funcionamento. A ativação do canal requer configuração VAPID no servidor e um navegador que suporte Web Push.

## Fora de escopo

- Geração de pushes de etapa, convocação e cobrança.
- Agenda, financeiro e frequência histórica. A13 apresenta a distribuição do treino selecionado.

Orquestrador: Codex · Revisor: Gemini

# Proposal

## Why

O onboarding já direciona atletas aprovados a `/inicio` e administradores à fila de cadastros. A Change 3 de 7 entrega a entrada funcional de cada papel, com identidade e dados da categoria aprovada, e define como os próximos módulos alimentam a Home, as notificações e o painel.

## What Changes

- Entregar A07 e A08 em `/inicio` para as quatro categorias, com resumo do atleta e um estado vazio por card de treino, etapa, cobrança e agenda até o respectivo módulo fornecer conteúdo.
- Entregar B01 em `/admin`, com seletor fixo de quatro categorias sincronizado entre abas, badges de cadastros pendentes e atalho para a fila B02 na categoria selecionada.
- Montar a `BarraInferior` do atleta e do admin nos fluxos correspondentes. Os destinos já entregues funcionam e as posições de módulos futuros ficam visíveis como indisponíveis.
- Abrir O Clube pelo escudo do cabeçalho. A18 lista atletas e destaca a comissão técnica da mesma categoria em seção própria. A19 mostra nome, categoria, posição, camisa, aniversário em dia/mês e o botão de WhatsApp quando houver contato. Presença e histórico ficam ocultos até haver dados.
- Entregar A21 com estado vazio, contagem de não lidas e suporte à leitura de notificações persistidas pelos changes seguintes. Entregar A22 com edição de dados, preferências de push persistidas e logout.
- Definir os contratos de encaixe dos cards (4 a 7), produção de notificações (4 a 7) e soma de comprovantes em análise aos badges (6).

### Referências visuais

| Tela | Referência |
| --- | --- |
| Home Competição e Base | [A07](../../../screens/a07-inicio-competicao/InicioCompeticao.html) e [A08](../../../screens/a08-inicio-base/InicioBase.html) |
| O Clube | [A18](../../../screens/a18-o-clube-membros/OClubeMembros.html) e [A19](../../../screens/a19-o-clube-perfil/OClubePerfil.html) |
| Notificações e perfil | [A21](../../../screens/a21-notificacoes/Notificacoes.html) e [A22](../../../screens/a22-meu-perfil/MeuPerfil.html) |
| Painel administrativo | [B01](../../../screens/b01-admin-painel/AdminPainel.html) |

### Fora de escopo

Treinos, presença e entrega de Web Push (4), ligas e convocações (5), financeiro, PIX e comprovantes (6), agenda e aniversariantes na agenda (7), incluindo os cards funcionais que dependem dessas entregas. O diretório também fica fora da administração da comissão técnica e da gestão de papéis.

## Capabilities

### New Capabilities

- `inicio-atleta` — Home autenticada, recorte pela categoria aprovada e estados dos cards.
- `diretorio-do-clube` — A18 e A19, com visibilidade por categoria e acesso ao contato autorizado.
- `perfil-atleta` — A22, dados próprios, preferências de push e encerramento da sessão.
- `central-notificacoes` — A21, caixa por destinatário e estado de leitura.
- `painel-administrativo` — B01, categoria entre abas e composição dos badges.

### Modified Capabilities

- `design-system-web` — Representação acessível dos destinos ainda indisponíveis na barra inferior.
- `gestao-de-cadastros` — Filtro opcional por categoria para a fila pendente de B02.

## Impact

Next.js, componentes da fundação, guarda de rotas da Change 2 e destino do admin passam a compor os fluxos das novas telas. A API Go consulta os perfis e as categorias existentes e acrescenta operações de perfil, diretório, notificações e painel. PostgreSQL recebe migrações para contato, preferências, comissão e notificações.

Base verificada em `origin/main` no commit `c672844`. O PR #4 integrou a Change 2 e o PR #5 publicou suas specs e o [design arquivado](../archive/2026-12-08-autenticacao-e-onboarding/design.md). O [design da fundação](../archive/2026-12-06-fundacao/design.md), o [planejamento](../../../PLANEJAMENTO.md) e a [revisão de UX](../../../docs/revisao-ux-app.md) orientam a proposta.

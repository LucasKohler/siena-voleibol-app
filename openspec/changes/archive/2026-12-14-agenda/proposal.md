Orquestrador: Codex · Revisor: agy

# Proposal

## Why

O Siena precisa reunir as atividades do clube em um calendário e dar ao admin um lugar para publicar e corrigir eventos. Os atletas também precisam consultar os aniversários do mês sem expor a data de nascimento completa.

## What Changes

- A09 reúne em um calendário mensal os eventos do clube visíveis para a categoria do atleta, as etapas de liga e os treinos da própria categoria. Cada item abre a Agenda ou o detalhe no módulo de origem.
- A10 mostra nome, dia e mês dos aniversariantes ativos de todo o clube, com base no cadastro e nas edições feitas em Meu Perfil.
- B08 permite ao admin publicar jogo, amistoso, seletiva ou confraternização para uma categoria ou para todas, como evento avulso ou com recorrência semanal. O admin também pode editar e cancelar ocorrências publicadas.
- A publicação aparece na Agenda e pode preencher o card da Home. Alterações e cancelamentos de eventos do clube geram aviso na Central de Notificações (A21) para os atletas atingidos. O card da Home mostra até três itens futuros do calendário.
- A navegação inferior abre a Agenda do atleta e a gestão de eventos. O painel administrativo oferece acesso à Agenda com a categoria atual selecionada.

### Referências visuais

- [A09](../../../screens/a09-agenda-competicoes/AgendaCompeticoes.html) e [A10](../../../screens/a10-agenda-aniversarios/AgendaAniversarios.html) orientam a navegação entre calendário e aniversários, a grade mensal e o destaque de quem faz aniversário hoje. A A10 usa apenas os campos aprovados.
- [B08](../../../screens/b08-admin-evento/AdminEvento.html) orienta o formulário. Os tipos e o recorte de audiência seguem as regras desta proposta.

### Fora de escopo

- Integração com calendários externos, exportação `.ics` e Web Push de eventos do clube.
- Avisos automáticos de aniversário, edição ou cancelamento de séries inteiras e recorrências além da semanal.
- Alterações nos fluxos de presença, disponibilidade, convocação ou financeiro.

## Capabilities

### New Capabilities

- `agenda` — Publicação e manutenção de eventos, calendário integrado do atleta e aniversários do clube.

### Modified Capabilities

- `inicio-atleta` — Próximas atividades autorizadas no card Agenda de A07 e A08.
- `painel-administrativo` — Atalho do B01 à gestão de eventos no recorte selecionado.
- `central-notificacoes` — Avisos de alterações e cancelamentos de eventos do clube.

## Impact

O Change 3 já está integrado e arquivado e oferece os contratos de categoria, navegação e Home. As mudanças de treinos e ligas também estão integradas. A API Go combina suas consultas autorizadas com o domínio próprio de eventos. O PostgreSQL recebe uma migração Goose por timestamp e os aniversários são consultados no perfil de atleta existente. A web ativa as rotas de Agenda e integra os destinos existentes da Home e da Central.

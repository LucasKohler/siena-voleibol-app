# Proposal

Orquestrador: Claude · Revisor: agy
Trilha: Completa
Dependências novas: nenhuma
Migração: nenhuma

## Why

A API consulta o banco a cada minuto e limpa sessões a cada 5 minutos, mesmo sem ninguém usando o app. Assim um PostgreSQL que hiberna quando fica parado (como o Neon) nunca dorme, e o clube paga por madrugadas vazias. No navegador há desperdícios parecidos: telas do admin que consultam a API mesmo em segundo plano, buscas repetidas ao voltar para o app e uma fonte de ícones de 4 MB para usar 60 ícones. Além disso, todos precisam entrar de novo toda vez que fecha o navegador ou a cada 24 horas.

## What Changes

- **Tarefas de fundo sob demanda.** O ciclo de 1 minuto deixa de existir. A API calcula o próximo instante com trabalho (lembrete de 24h ou 5h, prazo de etapa, rotina diária) e só acorda nele ou logo depois de uma gravação feita pelo app.
- **Push da fila sai logo.** Aprovação, liga, convocação e lembrete manual são enviados logo depois da gravação, sem esperar até um minuto.
- **Rotina diária.** Remoção de comprovantes com 90 dias e limpeza de sessões vencidas rodam ao iniciar e uma vez por dia, depois da meia-noite de São Paulo. Cobrança vencida é conferida nessa rotina e também após cada gravação, para a recusa de um comprovante atrasado voltar a "Atrasada" sem espera.
- **Telas do admin.** Treinos, Etapas e Convocações continuam atualizando a cada 60 s, mas só com a tela visível e em uso; param depois de 10 minutos sem interação e atualizam na hora em que o admin volta.
- **Volta ao app.** Os vários eventos do navegador na mesma volta geram uma busca só por informação.
- **Fonte de ícones.** Passa a conter só os ícones usados. Medido em 25/12/2026: de 4.029.180 bytes para cerca de 15 KB, com o mesmo desenho e ajuste de traço por tamanho. Usar um ícone fora da lista quebra a checagem de tipos.
- **Login de 30 dias.** A sessão de atleta, professor e admin dura 30 dias a partir da entrada e sobrevive ao fechamento do navegador.

### Aprovação

Aprovada pelo Lucas em 25/12/2026, com 30 dias de login para todos os perfis: atleta, professor e admin.

Envio autorizado pelo Lucas em 25/12/2026: cada fatia entra na `dev` por `merge_seguro` assim que o CI estiver verde e a revisão cruzada passar sem achado aberto. Achado que sobrar da 2ª rodada, ou recusa com `[Lucas]`, volta para ele. A `main` não está incluída.

Execução decidida pelo Lucas em 25/12/2026: o Claude implementa nesta sessão, sem orquestrador nem workers, e o agy revisa no lugar do Codex. Por ser uma sessão só, as fatias viram commits de um único PR para a `dev`.

### Fora de escopo

- Publicar o app na Cloudflare, criar o banco no Neon ou qualquer mudança de infraestrutura.
- Voltar à tela pedida depois do login (com 30 dias de sessão ficou pouco útil; pode virar outra proposta).
- Renovar os 30 dias a cada uso: o prazo conta da entrada.
- Botão "Sair de todos os aparelhos": oferecido e dispensado pelo Lucas em 25/12/2026.
- O push de nova cobrança, que já sai na hora por caminho próprio.
- Tempo real (WebSocket ou SSE) e qualquer mudança visual nas telas.

Referência visual: nenhuma tela muda de aparência; os ícones devem continuar iguais aos atuais.

## Capabilities

### New Capabilities

- `tarefas-de-fundo`: quando a API executa trabalho sem pedido do usuário, como se recupera de falhas e a garantia de não consultar o banco sem necessidade.

### Modified Capabilities

- `autenticacao`: duração da sessão autenticada e limpeza das sessões vencidas.
- `app-shell-pwa`: regras de atualização dos dados conforme o uso da tela.
- `treinos-e-presenca`: B03 revalida enquanto está visível e em uso.
- `design-system-web`: fonte de ícones reduzida, com checagem de ícone ausente.

## Impact

- **API:** `api/cmd/api` (agendador no lugar do ciclo), `api/internal/httpapi` (aviso após gravação), `api/internal/autenticacao` (duração e limpeza), `api/internal/treinos` e `api/internal/ligas` (consulta do próximo instante).
- **Web:** gancho novo de revalidação, três telas do admin, Agenda e Painel do admin, Home, sino, Treino e Convocações; ícones e fonte.
- **Contratos HTTP e banco:** sem mudança. Nenhuma rota, tabela ou variável de ambiente nova.
- **Dependências:** nenhuma nova. `material-symbols` passa a ser só de desenvolvimento, pois a comparação visual ainda o usa.
- **Como desfazer:** `git revert` do PR da fatia. Sessões de 30 dias já emitidas continuam válidas até vencer ou serem revogadas.

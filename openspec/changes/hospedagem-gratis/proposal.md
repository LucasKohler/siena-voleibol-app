# Hospedagem grátis

Trilha: Completa
Dependências novas: `@opennextjs/cloudflare`, `wrangler`, `@cloudflare/workers-types` (só de desenvolvimento)
Migração: nenhuma

## Contrato

**Problema:** o Lucas já paga US$ 5 por mês à Cloudflare e quer hospedar o app sem gastar mais nada. Uma API ligada o mês inteiro passa da cota incluída, e o banco grátis tem horas contadas.

**Pedido do Lucas (27/12/2026):** refatorar o que for necessário para focar na economia, pensando principalmente no grátis.

**Cenários:**

1. WHEN ninguém usa o app por 2 minutos e não há lembrete perto THEN a API desliga.
2. WHEN chega a hora de um lembrete, prazo ou rotina diária THEN a API é religada antes dela.
3. WHEN alguém abre o app com a API desligada THEN o pedido espera a API ligar e é atendido.
4. WHEN um robô ou visitante sem sessão chama uma rota protegida THEN recebe 401 sem ligar nada.
5. WHEN a rotina diária roda com o bucket de backup configurado THEN uma cópia do banco é guardada por 30 dias.
6. WHEN o admin deixa Treinos, Etapas ou Convocações abertas sem mexer por 3 minutos (antes eram 10) THEN a busca automática para.

**Fora de escopo:** publicar, criar contas, buckets ou banco; trocar o banco ou a linguagem da API; nova tentativa de push que falhou.

**Risco e como desfazer:** `git revert`. Fora da Cloudflare nada muda: sem `S3_BACKUP_BUCKET` não há cópia, e `next dev`, `next build` e `scripts/dev.ps1` funcionam como antes. O adaptador trata o `proxy.ts` do Next como experimental: conferir as telas protegidas a cada atualização dele.

Os requisitos ficam em `openspec/changes/servidor-sob-demanda/specs`, que ainda não foi arquivado. Operação: `docs/hospedagem-cloudflare.md`.

## Notas técnicas

- Um Worker só (`web/cloudflare/worker.ts`) atende o site e `/api/`. Um Durable Object guarda o contêiner da API e um alarme.
- Antes de desligar, o Worker pergunta `GET /interno/sono` à API e marca o alarme 20 s antes do instante devolvido.
- Com o banco fora do ar, a API pede para ser religada só a cada 15 minutos.
- O backup roda na própria API porque o GitHub Actions gastaria a cota de minutos e deixaria a senha do banco em mais um lugar.

# Hospedagem na Cloudflare, sem gasto extra

Meta: nada além dos US$ 5 por mês que o Lucas já paga pelo plano da Cloudflare.
Preços e cotas conferidos em 27/12/2026.

## Como funciona

| Parte | Onde | O que segura o custo |
| :--- | :--- | :--- |
| Site | Worker `siena-app` | Arquivos estáticos não são cobrados |
| API | Contêiner `lite` ligado pelo Worker | Desliga após 2 minutos sem uso |
| Hora dos lembretes | Alarme do Durable Object | Religa a API só quando há o que enviar |
| Banco | Neon grátis, PostgreSQL 17 | Dorme após 5 minutos sem consultas |
| Comprovantes e backup | R2 | 10 GB grátis |

A primeira pessoa a abrir o app depois de uma pausa espera alguns segundos: a API e o
banco estão acordando. Quem chega em seguida não espera.

## Cotas para acompanhar

| Cota | Incluído por mês | O que gasta |
| :--- | :--- | :--- |
| Memória do contêiner | 25 GB-hora, cerca de 100 horas de API ligada | Cada visita isolada liga a API por uns 2 minutos |
| Processador do contêiner | 375 minutos | Login com senha é o mais pesado |
| Neon | 100 horas de computação, cerca de 400 horas acordado no tamanho mínimo | Cada visita isolada o acorda por uns 5 minutos |
| Neon, tamanho | 1 GB | Comprovantes não contam, ficam no R2 |

Se passar da cota, a Cloudflare **cobra** o excedente: cada 100 horas extras da API
custam perto de US$ 0,23 de memória, mais o processador. O Neon grátis não cobra:
**para** até o mês seguinte, e o app fica fora do ar. Ligue o aviso de gasto nas
notificações de cobrança da Cloudflare e mantenha a sonda de saúde, se usar uma, em
`/api/healthz`, que não liga a API. `/api/readyz` liga a API e o banco.

## Preparar (uma vez)

Os valores secretos são digitados pelo Lucas. Não os coloque em arquivo do repositório,
em conversa nem em comando.

1. **Endereço do site.** Escolha o domínio definitivo antes de convidar as atletas.
   Trocar depois obriga todas a instalar o app e ativar as notificações de novo.
2. **Neon.** Projeto no plano grátis, **PostgreSQL 17**, região no leste dos EUA
   (`us-east-1`). A Cloudflare não roda esse tipo de serviço na América do Sul, e um
   banco em São Paulo ficaria longe da API. Use a conexão **direta**, sem `-pooler`.
   Limite a computação ao mínimo (0,25).
3. **R2.** Dois buckets privados: `comprovantes` e `siena-backup`. Crie uma chave de
   acesso com leitura e escrita só nesses dois.
4. **Preparar o banco.** Na pasta `api`, com `DATABASE_URL` definida só na janela do
   terminal, rode `go run ./cmd/api migrate up` e depois `go run ./cmd/api seed admin`
   (que lê `SIENA_ADMIN_IDENTIFIER` e `SIENA_ADMIN_PASSWORD`).
5. **Segredos.** Na pasta `web`, `npx wrangler login` e um
   `npx wrangler secret put NOME` para cada nome abaixo.

| Nome | Valor |
| :--- | :--- |
| `DATABASE_URL` | Conexão direta do Neon |
| `SIENA_WEB_ORIGIN` | Endereço do site, com `https://` e sem barra no fim |
| `S3_ENDPOINT` | `https://<id da conta>.r2.cloudflarestorage.com` |
| `S3_BUCKET` | `comprovantes` |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | Chave do R2 |
| `S3_BACKUP_BUCKET` | `siena-backup`; sem ele não há backup |
| `SIENA_PUSH_VAPID_PUBLIC_KEY`, `SIENA_PUSH_VAPID_PRIVATE_KEY`, `SIENA_PUSH_VAPID_CONTACT` | Chaves das notificações. **Nunca troque**: todas teriam de ativar de novo |
| `SIENA_GOOGLE_CLIENT_ID`, `SIENA_GOOGLE_CLIENT_SECRET` | Login com Google, se usado. O botão fica escondido: para mostrar, troque `NEXT_PUBLIC_LOGIN_GOOGLE` para `ligado` em `web/scripts/compilar-next-cloudflare.mjs` e publique |

## Publicar

Com o Docker aberto, na pasta `web`: `npm run publicar`. A compilação e a simulação de
publicação passaram no Windows em 27/12/2026, mas o adaptador não garante suporte a
ele; se falhar, use o WSL. Sempre por esse comando: `wrangler deploy` sozinho não envia
as páginas prontas. `wrangler dev` com a API junto só roda em Linux ou WSL.

- **Migração nova:** rode `migrate up` antes de publicar. A API não migra sozinha.
- **Depois de publicar:** entre uma vez no app. O primeiro acesso liga a API e marca o
  alarme dos lembretes. Uma API que já estava ligada só troca de versão ao dormir, em
  uns 2 minutos sem uso.
- **Primeira vez:** faça com dados de teste. Confira login, envio de comprovante e um
  lembrete com o app fechado, e veja no R2 a cópia do banco.

## Backup

Na rotina diária, logo depois da meia-noite, a API guarda no `siena-backup` o arquivo
`siena-AAAA-MM-DD.dump` e apaga os que têm mais de 30 dias. As sessões ficam de fora:
depois de restaurar, todos entram de novo. Os comprovantes não entram na cópia, porque
já estão no R2. Falha aparece no log como `backup diário falhou`.

O Neon grátis só volta 6 horas no tempo, então esta é a cópia que vale. Para
restaurar, baixe o arquivo, crie um banco **vazio** e rode
`pg_restore --no-owner --dbname "<conexão do banco novo>" siena-AAAA-MM-DD.dump`.
Confira os dados antes de apontar a API para ele. Faça esse ensaio uma vez antes do
lançamento.

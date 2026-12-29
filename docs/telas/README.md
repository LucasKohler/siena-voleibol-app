# Captura local das telas (gate visual da fábrica)

As 31 baselines em `web/e2e/visual/baselines/` continuam sendo a referência
revisada do E2E visual. Esse E2E só roda sob demanda (`workflow_dispatch` ou
label `e2e` no PR, quando o Lucas autoriza). O CI de `validar` não dispara
essas capturas.

Para mudança de tela, a fábrica usa o comando local barato:

```bash
# na pasta web/, com Node 24+
npm run telas:captura
```

O script `web/scripts/capturar-telas.mjs`:

1. Usa o servidor já no ar em `http://127.0.0.1:3000`, ou sobe `next start`
   (se já houver build) / `next dev`. No `next dev` o overlay de compilação
   é removido antes da foto.
2. Abre o Chromium do Playwright em 390×844, locale `pt-BR`, fuso
   `America/Sao_Paulo` e relógio fixo `2025-01-06T12:00:00-03:00`.
3. Fotografa cada caso do `manifesto.json` das baselines.
4. Grava `app.png` e os pares lado a lado com as baselines do app e do
   Stitch em `web/.telas-captura/<caso>/`, mais `relatorio.json`.

## Sessão

Telas públicas (A01, A02, A03, A20) não pedem login. As demais precisam da
API local e de contas:

```bash
export SIENA_TELAS_ATLETA='...'
export SIENA_TELAS_ATLETA_SENHA='...'
export SIENA_TELAS_ADMIN='...'
export SIENA_TELAS_ADMIN_SENHA='...'
npm run telas:captura
```

Só as públicas:

```bash
npm run telas:captura -- --somente-publicas
```

`--comparar` falha se a captura divergir mais de 0,1% da baseline do app.
Use só com a mesma massa e o mesmo estado da baseline; o E2E visual
continua sendo a comparação com máscaras.

`--sem-subir` exige o servidor já escutando. `SIENA_TELAS_BASE_URL` troca a
origem (HTTP de loopback). `SIENA_TELAS_SAIDA` troca a pasta de saída.

## O que este comando não faz

- Não sobe PostgreSQL, API nem a massa E2E.
- Não entra no workflow `validar` nem no E2E.
- Não regenera baselines. Gerar baseline continua sendo o E2E visual com
  `SIENA_E2E_VISUAL_ATUALIZAR=1` e revisão humana.

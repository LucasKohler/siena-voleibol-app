# Validação de autenticação e onboarding

Validado em 7 de dezembro de 2026, no commit de implementação `9ed3bca`. A jornada usou dados sintéticos em PostgreSQL 17 descartável e o navegador acessou a API pela fachada `/api/*` do Next em loopback.

## Checagens

- `scripts/validar.ps1` passou com `SIENA_EXIGIR_BANCO_TESTE=1`, incluindo Go vet, Go test, ESLint, TypeScript e 148 testes Vitest em 32 arquivos.
- `go test -v -count=1 ./...` registrou 275 aprovações, contando subtestes. A execução principal pulou apenas o helper `TestCenarioMigracoesFixture`, que roda com o overlay de `TestMigracoesForaDeOrdem`. O teste de migrações fora de ordem passou, assim como os cenários de banco de sessão, credenciais, Google simulado, cadastro, decisões e recuperação.
- `npm run build` e `openspec validate autenticacao-e-onboarding --strict` passaram.

## Jornada no navegador

| Etapa | Resultado observado |
| --- | --- |
| Cadastro | A03, A04 e A05 criaram uma solicitação em Masculino Competição. A06 mostrou o mesmo cadastro pendente na revisão 1. |
| Correção e saída | A05 em modo de edição mudou a categoria para Feminino Base e manteve o identificador da solicitação, agora na revisão 2. A saída em A06 voltou a `/` e a consulta de sessão devolveu `401`. |
| Aprovação | O admin entrou por A02 e chegou a B02. A aprovação retirou o cadastro da fila. O PostgreSQL registrou `approve`, categoria `fem_base`, revisão 3 e conta `active`. |
| Recuperação | B02 emitiu o acesso e A20 removeu o fragmento da URL ao abrir o formulário. O banco confirmou um acesso emitido e consumido, com validade de 30 minutos. A senha anterior recebeu `401` e a nova abriu uma sessão de atleta ativo. |
| Limite de login | Um identificador sintético recebeu nove respostas `401` e `429` na décima tentativa, com `Retry-After: 60`. A02 exibiu a espera e manteve o link para A20. |
| Destino após aprovação | O login do atleta ativo por A02 e a atualização de A06 chegaram a `/inicio`. O navegador exibiu o 404 do Next nesse caminho. A tela Início pertence ao change seguinte. Os testes Vitest cobrem os dois destinos nas quatro categorias, e a aprovação sem envio automático. |

## Validação das correções de interface

- ESLint, TypeScript, build e os 167 testes web passaram após a revisão.
- A04 destacou o campo da camisa ao receber `12.5` e manteve o formulário aberto. A05 agrupou o Naipe com alvos de 44 px.
- Em uma viewport de 390 px, a barra de B02 ocupou toda a largura e os dois últimos rótulos ficaram separados. A saída do admin voltou a A01 e a consulta de sessão respondeu `401`.
- Em A20, um acesso recebido com a página já aberta ativou o formulário e retirou o fragmento do endereço. A senha foi alterada com sucesso.

## Validação das correções da API

- O login independente e a sessão criada em A05 foram exercitados com PostgreSQL. Sair do login independente preservou o recibo. Sair da sessão que concluiu A05 retirou o recibo e manteve o outro login válido.
- Os testes de confirmação concorrente e reenvio passaram em três execuções. A releitura do cadastro exige o identificador e a versão atual da sessão. A configuração da API rejeita HTTP fora de loopback.
- O upgrade, a reversão e a reaplicação da migração dos recibos preservaram a conta sintética e descartaram os recibos transitórios nas duas direções.

## Capturas

As capturas foram feitas no servidor local de desenvolvimento do Next, com viewport móvel de 390 × 844 no navegador Orca. O indicador no canto inferior esquerdo é do Next em desenvolvimento. A03–A05, A20 e B02 foram atualizadas após a revisão, em uma nova jornada com dados sintéticos. A06 mostra a categoria enviada na jornada original. A20 mostra o formulário após retirar o fragmento da URL.

| Tela | Captura | Referência no repositório |
| --- | --- | --- |
| A01 · Boas-vindas | [Abrir PNG](a01.png) | `screens/a01-boas-vindas/BoasVindas.html` |
| A02 · Login | [Abrir PNG](a02.png) | `screens/a02-login/Login.html` |
| A03 · Acesso | [Abrir PNG](a03.png) | `screens/a03-cadastro-acesso/CadastroAcesso.html` |
| A04 · Dados | [Abrir PNG](a04.png) | `screens/a04-cadastro-dados/CadastroDados.html` |
| A05 · Categoria | [Abrir PNG](a05.png) | `screens/a05-cadastro-categoria/CadastroCategoria.html` |
| A06 · Em análise | [Abrir PNG](a06.png) | `screens/a06-cadastro-analise/CadastroAnalise.html` |
| A20 · Recuperar senha | [Abrir PNG](a20.png) | `screens/a20-recuperar-senha/RecuperarSenha.html` |
| B02 · Cadastros | [Abrir PNG](b02.png) | `screens/b02-admin-cadastros/AdminCadastros.html` |

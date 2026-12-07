# Tasks

Cada par começa com um worker `[opencode]` que escreve os testes do requisito e comprova a falha esperada. Outro worker `[opencode]` implementa e executa o mesmo conjunto sem editar esses testes. As tarefas de implementação começam após a entrega do teste correspondente. `VALIDADOR` abaixo significa `powershell -NoProfile -File scripts/validar.ps1` na raiz, com PostgreSQL de teste disponível nos pares de persistência, além da verificação indicada na tarefa. Usar `api/internal/dbtest/` e os harnesses de HTTP e Vitest existentes. Os `REF` de requisitos apontam para os [deltas deste change](specs/), e os de tela, para as [referências da proposta](proposal.md).

## 1. Migrações e esquema inicial

- [x] 1.1 [opencode] **ALVOS** `api/internal/db/*_test.go` e fixtures de migração de teste. **REF** `banco-de-dados` → Migrações versionadas e embutidas, D6. Testar banco vazio, caminho a partir de `0001`, repetição de `up`, reversão e lacuna em que a versão mais alta já foi aplicada. **VALIDADOR** comprovar a falha no cenário da lacuna.
- [x] 1.2 [opencode] **ALVOS** `api/internal/db/db.go` e `api/internal/db/migrations/`. **REF** testes 1.1, D1, D2 e D6. Implementar a convenção por timestamp, a aplicação fora de ordem para migrações independentes e o readiness de todas as versões. Criar o esquema base de contas, perfis e sessões com migrações reversíveis. **VALIDADOR** testes 1.1 verdes e `0001_categories.sql` preservada.

## 2. Sessão e proteção de origem

- [x] 2.1 [opencode] **ALVOS** `api/internal/httpapi/*_test.go` e testes de sessão em `api/internal/`. **REF** `autenticacao` → Sessão revogável e proteção de origem, D2. Cobrir atributos do cookie, rotação, logout, versão obsoleta, cache privado e cheque de `Origin`, usando contas de teste. **VALIDADOR** comprovar falhas nos cenários novos de sessão.
- [x] 2.2 [opencode] **ALVOS** `api/cmd/api/main.go`, `api/go.mod`, `api/go.sum`, `api/internal/httpapi/` e módulo de autenticação. **REF** testes 2.1 e D2. Ligar SCS e pgxstore às rotas de sessão, CSRF e logout e expor a consulta do estado da sessão ao Next. **VALIDADOR** testes 2.1 verdes e rotas de saúde preservadas.

## 3. Papéis e fronteira administrativa

- [x] 3.1 [opencode] **ALVOS** testes HTTP em `api/internal/httpapi/` e `web/test/`. **REF** `autenticacao` → Acesso administrativo por papel, D2 e D5. Testar a matriz sem sessão, `athlete`, `coach`, `admin` inativo e `admin` ativo em uma rota administrativa de teste e na proteção do grupo Next. **VALIDADOR** comprovar falhas nos casos de autorização ainda ausentes.
- [x] 3.2 [opencode] **ALVOS** `api/internal/httpapi/`, módulo de autenticação e `web/app/admin/`. **REF** testes 3.1 e D2. Implementar a proteção administrativa no Go e no Next, reutilizando a consulta de sessão. **VALIDADOR** testes 3.1 verdes e 401/403 preservados pela fachada `/api/*`.

## 4. Credenciais e login por senha

- [x] 4.1 [opencode] **ALVOS** testes de autenticação em `api/internal/` e testes de A02 em `web/test/`. **REF** `autenticacao` → Credenciais locais e política de senha, D1 e A02. Cobrir login com e-mail e telefone, falha genérica, persistência de hash e cada critério de senha, incluindo submissão direta à API. **VALIDADOR** comprovar falhas nos caminhos novos.
- [x] 4.2 [opencode] **ALVOS** módulo de autenticação, `api/internal/httpapi/`, `api/go.mod`, `api/go.sum` e `web/app/login/`. **REF** testes 4.1 e D1. Implementar normalização, Argon2id, validação compartilhada pelas operações de senha e login A02 pela mesma origem. **VALIDADOR** testes 4.1 verdes e sessão emitida só após credenciais válidas.

## 5. Limite de tentativas

- [x] 5.1 [opencode] **ALVOS** testes de autenticação em `api/internal/` e testes de A02 em `web/test/`. **REF** `autenticacao` → Limite de tentativas com recuperação automática e D3. Usar relógio controlado e PostgreSQL de teste para janela móvel, alternância de identificador, concorrência, `Retry-After`, progressão, teto e reset. **VALIDADOR** comprovar a falha no limite e na progressão.
- [x] 5.2 [opencode] **ALVOS** módulo de autenticação, `api/internal/db/migrations/`, `api/internal/httpapi/` e `web/app/login/`. **REF** testes 5.1 e D3. Implementar persistência e decisão atômica do limite e mostrar a espera em A02. **VALIDADOR** testes 5.1 verdes, com prazo inalterado durante a pausa.

## 6. Login Google

- [x] 6.1 [opencode] **ALVOS** testes em `api/internal/httpapi/`, módulo de autenticação e `web/test/`. **REF** `autenticacao` → Entrada com Google e D1. Simular código e ID token válidos, retorno inválido, sessão de fluxo ausente e colisão com conta existente. **VALIDADOR** comprovar falhas nos caminhos novos sem credenciais reais.
- [x] 6.2 [opencode] **ALVOS** módulo de autenticação, `api/internal/httpapi/`, `api/internal/db/migrations/`, `api/cmd/api/main.go`, `api/go.mod`, `api/go.sum` e `web/app/login/`. **REF** testes 6.1 e D1. Implementar início e retorno do fluxo, verificação de vínculo e ID token, autenticação por `sub` e encaminhamento de rascunho a A04. **VALIDADOR** testes 6.1 verdes com provedor simulado.

## 7. Seed do primeiro admin

- [x] 7.1 [opencode] **ALVOS** testes em `api/cmd/api/` e no módulo de autenticação. **REF** `gestao-de-cadastros` → Seed do primeiro administrador, D5. Cobrir criação, login da conta criada, reexecução, conflito de identidade e execução concorrente com dados efêmeros. **VALIDADOR** comprovar falha na criação pelo comando ainda ausente.
- [x] 7.2 [opencode] **ALVOS** `api/cmd/api/` e módulo de autenticação. **REF** testes 7.1 e D5. Implementar e documentar o uso de `api seed admin` com o mesmo hash do login e sem redefinir contas existentes. **VALIDADOR** testes 7.1 verdes e execução sem exposição das credenciais.

## 8. Entrada A01

- [x] 8.1 [opencode] **ALVOS** `web/test/pagina-inicial.test.tsx` e testes de navegação em `web/test/`. **REF** `onboarding-atleta` → Boas-vindas A01, delta `app-shell-pwa` e tela A01. Substituir a expectativa provisória pelos cenários das ações e dos destinos de visitantes e atletas. **VALIDADOR** comprovar a falha nas novas ações de entrada.
- [ ] 8.2 [opencode] **ALVOS** `web/app/page.tsx` e integração de sessão no web. **REF** testes 8.1 e D7. Implementar A01 e seus destinos preservando o escudo, a identidade do clube e as referências do design system. **VALIDADOR** testes 8.1 verdes e manifest com entrada em `/`.

## 9. Cadastro A03–A05 e criação da pendência

- [ ] 9.1 [opencode] **ALVOS** testes de cadastro em `api/internal/` e `web/test/`. **REF** `onboarding-atleta` → Cadastro do atleta em quatro etapas, D1 e telas A03–A05. Cobrir rascunho local e Google, etapa omitida, senha inválida, catálogo, reenvio e colisão de identificador. **VALIDADOR** comprovar falha na jornada até a criação da pendência.
- [ ] 9.2 [opencode] **ALVOS** módulo de autenticação, persistência do atleta, `api/internal/httpapi/` e `web/app/cadastro/`. **REF** testes 9.1, D1 e D7. Implementar as etapas e a confirmação transacional do atleta pendente, com encaminhamento a A06. **VALIDADOR** testes 9.1 verdes e um único item de revisão criado.

## 10. A06 e proteção do atleta pendente

- [ ] 10.1 [opencode] **ALVOS** testes de autorização e cadastro em `api/internal/` e `web/test/`. **REF** `onboarding-atleta` → Acesso durante a análise e saída de A06, D2 e tela A06. Cobrir redirecionamento de rota protegida, API em 403, edição de categoria, conflito com decisão concorrente e logout. **VALIDADOR** comprovar falhas nos caminhos novos a partir de A06.
- [ ] 10.2 [opencode] **ALVOS** `web/app/cadastro/`, proteção compartilhada das rotas de atleta, módulo de cadastro e `api/internal/httpapi/`. **REF** testes 10.1 e D2/D7. Implementar A06, correção em A05, saída a A01 e bloqueio de páginas e API fora das ações permitidas ao pendente. **VALIDADOR** testes 10.1 verdes e cadastro editado conserva o mesmo identificador.

## 11. Fila B02

- [ ] 11.1 [opencode] **ALVOS** testes em `api/internal/httpapi/` e `web/test/`. **REF** `gestao-de-cadastros` → Fila administrativa B02, D5 e tela B02. Cobrir cadastro recém-enviado, filtragem por pendência, acesso do `admin` e negação ao `coach` na página e API reais. **VALIDADOR** comprovar falha na fila ainda ausente.
- [ ] 11.2 [opencode] **ALVOS** `api/internal/httpapi/`, persistência de cadastros e `web/app/admin/cadastros/`. **REF** testes 11.1 e D5/D7. Implementar listagem B02 e seus controles de revisão e usar a autorização construída em 3.2. **VALIDADOR** testes 11.1 verdes e a fila não inclui estados finais.

## 12. Aprovação e reclassificação

- [ ] 12.1 [opencode] **ALVOS** testes administrativos em `api/internal/` e `web/test/`. **REF** `gestao-de-cadastros` → Aprovação e reclassificação de cadastro pendente, D2 e D5. Cobrir aprovação, categoria alterada com pendência, revogação e conflito de versão, inclusive duas decisões concorrentes. **VALIDADOR** comprovar falhas nas decisões novas.
- [ ] 12.2 [opencode] **ALVOS** persistência de cadastros, `api/internal/httpapi/` e `web/app/admin/cadastros/`. **REF** testes 12.1 e D5. Implementar as duas transições e confirmação de versão com retorno de conflito e atualização da ficha. **VALIDADOR** testes 12.1 verdes e categoria da revisão preservada na aprovação.

## 13. Recusa e liberação

- [ ] 13.1 [opencode] **ALVOS** testes administrativos e de autenticação em `api/internal/` e `web/test/`. **REF** `gestao-de-cadastros` → Recusa e liberação de conta, D2 e D5. Cobrir motivo opcional, sessão revogada, bloqueio por senha e Google, tentativa de recadastro e retorno após liberação por `admin`. **VALIDADOR** comprovar a falha no bloqueio e na liberação ainda ausentes.
- [ ] 13.2 [opencode] **ALVOS** persistência de cadastros, módulo de autenticação, `api/internal/httpapi/`, `web/app/login/` e `web/app/admin/cadastros/`. **REF** testes 13.1 e D5. Implementar recusa e liberação, orientação ao titular e área para localizar a conta recusada. **VALIDADOR** testes 13.1 verdes e a conta liberada entra em sessão nova.

## 14. Recuperação assistida A20

- [ ] 14.1 [opencode] **ALVOS** testes de recuperação em `api/internal/` e `web/test/`. **REF** `autenticacao` → Recuperação de senha assistida em A20, D4 e telas A20/B02. Cobrir emissão exclusiva do `admin`, expiração, reemissão, uso concorrente, critérios da nova senha, revogação e preservação do status. **VALIDADOR** comprovar falhas antes da implementação.
- [ ] 14.2 [opencode] **ALVOS** `api/internal/db/migrations/`, módulo de autenticação, `api/internal/httpapi/`, `web/app/recuperar-senha/` e `web/app/admin/cadastros/`. **REF** testes 14.1 e D4. Implementar emissão, entrega manual pelo admin e redefinição pelo titular em A20. **VALIDADOR** testes 14.1 verdes, reset em transação e retorno a A02.

## 15. Destino pós-aprovação

- [ ] 15.1 [opencode] **ALVOS** testes de navegação em `web/test/`. **REF** `onboarding-atleta` → Destino após a aprovação, D7. Cobrir login e atualização de A06 nas quatro categorias e ausência de mecanismo de envio automático no fluxo de aprovação. **VALIDADOR** comprovar falha do destino ainda ausente.
- [ ] 15.2 [opencode] **ALVOS** fluxo de sessão web, `web/app/login/`, `web/app/cadastro/em-analise/` e retorno do Google. **REF** testes 15.1 e D7. Conectar a aprovação ao redirecionamento para `/inicio` e os retornos de autenticação a seus destinos. **VALIDADOR** testes 15.1 verdes com destino `/inicio` nas quatro categorias.

## 16. Verificação integrada

- [ ] 16.1 [codex] Executar o validador com PostgreSQL de teste, confirmar que os cenários de banco executaram e rodar `openspec validate autenticacao-e-onboarding --strict`. Conferir no app pela origem do Next o cadastro, a edição e a saída por A06, a decisão de B02, o limite de login e a recuperação por A20. Registrar a evidência do redirecionamento para `/inicio` e capturas das oito telas de referência.

## Workflow follow-up

- Registrar delegações e resultados no fluxo de orquestração do projeto. Encaminhar o diff ao Gemini após os gates de implementação.
- Arquivar somente após a implementação e a aprovação da revisão do change.

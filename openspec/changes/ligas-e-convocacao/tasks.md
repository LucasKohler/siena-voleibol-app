# Tasks

## 1. Banco

- [x] 1.1 [opencode] Testar a migração de ligas e as restrições de integridade. ALVOS `api/internal/db/migracoes_ligas_convocacao_test.go` e, se necessário, uma fixture exclusiva em `api/internal/db/testdata/`.. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF [Banco e ciclo](design.md). Cobrir migração sobre base anterior e banco vazio, reexecução, rollback, ordem independente, chaves estrangeiras, grupos, vagas, prazos e unicidade por etapa e atleta. Registrar a falha esperada pela ausência da migração.
- [x] 1.2 [opencode] Implementar a migração goose e executar os testes de 1.1. ALVOS uma migração nova em `api/internal/db/migrations/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF [Banco e ciclo](design.md) e testes de 1.1. Preservar os testes e as migrações existentes.

## 2. Etapas e disponibilidade

- [x] 2.1 [opencode] Escrever testes de autorização, cadastro, atualização, cancelamento, prazo e disponibilidade. ALVOS testes novos em `api/internal/ligas/` e `api/internal/httpapi/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF [Spec de liga](specs/ligas-e-convocacao/spec.md). Cobrir concorrência, categoria alheia e relógio controlado.
- [x] 2.2 [opencode] Implementar API de etapas, disponibilidade e job de encerramento. ALVOS produção em `api/internal/ligas/`, arquivos de rotas e guards necessários em `api/internal/httpapi/`, composição em `api/cmd/api/main.go`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF testes de 2.1 e [prazo e disputa](design.md). Preservar os testes.

## 3. Convocação

- [x] 3.1 [opencode] Testar candidatos por grupo, publicação e projeção da lista. ALVOS testes novos em `api/internal/ligas/` e `api/internal/httpapi/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF [Spec de liga](specs/ligas-e-convocacao/spec.md). Cobrir posição, vagas, concorrência, categoria e rollback.
- [x] 3.2 [opencode] Implementar montagem, publicação e leitura autorizada, incluindo contrato da agenda. ALVOS produção em `api/internal/ligas/`, handlers e rotas correspondentes em `api/internal/httpapi/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF testes de 3.1 e [contrato da agenda](design.md). Preservar os testes.

## 4. Avisos

- [x] 4.1 [opencode] Testar audiências, preferências, dedupe e navegação. ALVOS testes de liga em `api/internal/push/`, `api/internal/notificacoes/`, `api/internal/ligas/`, `api/internal/treinos/` e `web/test/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF [Central](specs/central-notificacoes/spec.md) e [Push](specs/web-push/spec.md). Cobrir também regressão de treinos e boas-vindas.
- [x] 4.2 [opencode] Implementar avisos e push de liga. ALVOS produção em `api/internal/push/`, `api/internal/notificacoes/`, `api/internal/ligas/`, dreno em `api/internal/treinos/lembretes.go`, migração da fila se necessária e `web/public/sw.js`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF testes de 4.1. Registrar os eventos com a mutação; preservar os testes.

## 5. Telas

- [x] 5.1 [opencode] Implementar B04 e navegação administrativa para etapas. ALVOS `web/app/admin/etapas/`, componentes de etapa e links do painel admin. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF protótipo B04, layout do admin e [decisões de tela](design.md).
- [x] 5.2 [opencode] Implementar B05 e navegação para a seleção de convocados. ALVOS `web/app/admin/convocacoes/` e componentes de convocação administrativa. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF protótipo B05 e API de 3.2.
- [x] 5.3 [opencode] Implementar A15 e A17. ALVOS `web/app/(atleta)/convocacoes/` e componentes de disponibilidade do atleta. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF protótipos A15/A17 e API de 2.2. Cobrir prazo, falha, envio e alteração.
- [x] 5.4 [opencode] Implementar A16 e estados de publicação e cancelamento. ALVOS `web/app/(atleta)/convocacoes/` e componentes de lista publicada. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF protótipo A16, com as variantes de convocado e não convocado. Depende de 5.3 e 3.2.
- [x] 5.5 [opencode] Integrar card da etapa na Home e habilitar acesso a Convocações. ALVOS `web/components/inicio/`, layout do atleta e testes relacionados em `web/test/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL quando aplicável. REF [Delta da Home](specs/inicio-atleta/spec.md), card existente e rotas de 5.3/5.4.

## 6. Verificação

- [ ] 6.1 [codex] Rodar a suíte com PostgreSQL obrigatório, builds de produção e verificar as cinco telas em dimensões mobile e desktop. Registrar evidência de telas, isolamento de categoria e regressão dos fluxos de Home e push.
- [ ] 6.2 [codex] Encaminhar para revisão cruzada pelo Gemini conforme o fluxo do projeto, com foco em integridade de publicação, autorização e fila de avisos.

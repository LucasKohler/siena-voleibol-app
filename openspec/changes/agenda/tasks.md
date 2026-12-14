# Tasks

## 1. Banco de dados

- [x] 1.1 [worker] Escrever testes de migração e restrições de integridade. ALVOS `api/internal/db/migracoes_agenda_test.go` e fixture própria em `api/internal/db/testdata/` se necessária. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL. REF [persistência e migração](design.md). Cobrir aplicação em base vazia e na base publicada, reexecução e reversão isolada, FK de categoria, audiência geral, tipos, revisão e unicidade da chave por admin. Registrar a falha esperada pela migração ausente.
- [ ] 1.2 [worker] Implementar a migração Goose com timestamp e conferir aplicação e reversão. ALVOS uma nova migração em `api/internal/db/migrations/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL. REF [persistência e migração](design.md) e testes de 1.1. Rodar os testes de 1.1 sem alterá-los.

## 2. Gestão e avisos

- [ ] 2.1 [worker] Escrever testes da escrita e dos avisos. ALVOS testes novos em `api/internal/agenda/`, `api/internal/httpapi/` e `api/internal/notificacoes/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL. REF [Agenda](specs/agenda/spec.md) e [A21](specs/central-notificacoes/spec.md). Cobrir admin, origem, audiência, recorrência inclusiva e limite, idempotência concorrente, edição contra cancelamento, gravação sem mudança, escopo da Central, deduplicação, leitura e rollback da alteração se o aviso falhar. Registrar as falhas esperadas da funcionalidade ausente.
- [ ] 2.2 [worker] Implementar a gestão de ocorrências e os avisos transacionais. ALVOS arquivos de produção em `api/internal/agenda/`, rotas da Agenda em `api/internal/httpapi/` e a resolução de destino em `api/internal/notificacoes/caixa.go`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL. REF [persistência, rotas e avisos](design.md). Rodar os testes de 2.1 sem alterá-los.

## 3. Consultas de atleta

- [ ] 3.1 [worker] Escrever testes das projeções de calendário, próximos itens, detalhe e aniversários. ALVOS testes novos em `api/internal/agenda/` e `api/internal/httpapi/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL. REF [A09 e A10](specs/agenda/spec.md) e [Home](specs/inicio-atleta/spec.md). Cobrir três origens, isolamento na sessão e acesso direto, fronteiras do mês, desempate, máximo de três, falha de fonte, contrato anterior de etapas e payload de aniversários com somente os campos autorizados. Registrar as falhas esperadas da funcionalidade ausente.
- [ ] 3.2 [worker] Implementar o calendário, o detalhe de ocorrência, os próximos itens e os aniversários. ALVOS consultas de produção em `api/internal/agenda/`, projeções de leitura em `api/internal/ligas/` e `api/internal/treinos/` e rotas de Agenda em `api/internal/httpapi/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL. REF [rotas e projeções](design.md). Rodar os testes de 3.1 sem alterá-los e conferir as suítes existentes de ligas e treinos.

## 4. Web

- [ ] 4.1 [worker] Implementar A09 e A10, com navegação inferior ativa e troca de mês em A09. ALVOS `web/app/(atleta)/agenda/`, `web/app/(atleta)/layout.tsx`, `web/components/agenda/` e testes próprios em `web/test/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1`. REF [A09 e A10](specs/agenda/spec.md) e [protótipos](proposal.md). Testar troca de mês, destinos, foco de navegação, estados de vazio e falha, ordem e campos dos aniversários.
- [ ] 4.2 [worker] Integrar os próximos itens no card existente da Home. ALVOS `web/components/inicio/` e testes de Home em `web/test/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1`. REF [card Agenda](specs/inicio-atleta/spec.md). Testar revalidação, lista limitada, destinos, vazio com link, erro com nova tentativa e indisponibilidade isolada dos demais cards.
- [ ] 4.3 [worker] Implementar gestão de eventos, formulário de B08, confirmação de cancelamento e atalhos administrativos. ALVOS `web/app/admin/agenda/`, `web/app/admin/layout.tsx`, `web/components/admin/agenda/`, `web/components/admin/pagina-admin-painel.tsx` e testes próprios em `web/test/`. VALIDADOR `powershell -NoProfile -File scripts/validar.ps1`. REF [B08](specs/agenda/spec.md), [B01](specs/painel-administrativo/spec.md) e [protótipo](proposal.md). Testar uso da categoria selecionada, publicação geral explícita, data final, chave preservada no reenvio, edição, cancelamento e recuperação de conflito.

## 5. Verificação integrada

- [ ] 5.1 [codex] Executar `powershell -NoProfile -File scripts/validar.ps1` com PostgreSQL configurado e os builds de produção. Verificar em navegador A09, A10, B08 e a Home em tela estreita e larga. Confirmar de ponta a ponta entre duas categorias a publicação sem aviso, a edição e o cancelamento com aviso em A21, o calendário integrado e os campos de aniversário. Registrar os resultados e as evidências visuais.
- [ ] 5.2 [codex] Solicitar a revisão cruzada do diff pelo agy no fluxo do projeto, com foco em autorização das projeções, privacidade de A10 e atomicidade de publicação e avisos. Registrar o resultado e revalidar as correções apontadas.

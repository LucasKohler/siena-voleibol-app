Orquestrador: agy · Revisor: Codex
Trilha: completa
Dependências novas: @playwright/test

# Proposal

## Why

O Siena já valida componentes e serviços, e alguns changes usaram Playwright com respostas sintéticas. Falta uma suíte reproduzível que prove a jornada completa entre atleta e administração, com dados persistidos e comparação com as telas que o clube planejou.

## What Changes

- Cobrir as 30 telas do produto (A01–A22 e B01–B08) e as regras dos módulos transversais. Uma matriz relacionará tela e estado, jornada, cenário OpenSpec, papel, categoria, dados, teste e evidência. A conclusão exige cobertura dos estados e regras aplicáveis, incluindo erros, ausência de dados, permissões e limites de prazo.
- Exercitar o navegador contra o build de produção do Next.js, a API Go, o PostgreSQL migrado e o SeaweedFS. Os fluxos críticos começam na interface e terminam com o efeito observado pela outra pessoa ou por uma nova sessão, com confirmação de persistência quando aplicável.
- Usar dados sintéticos completos e coerentes entre os módulos. Incluir quatro categorias, contas em diferentes estados, elenco e comissão, treinos e presenças, ligas e convocações, agenda, cobranças em todos os estados, comprovantes e avisos.
- Verificar fidelidade à exportação local do Google Stitch com capturas de referência revisadas, comparação visual automatizada e verificações de navegação, interação e responsividade. Registrar diferenças aprovadas em specs posteriores e tratar divergências sem decisão como pendências de aceite.
- Entregar execução local e em CI com relatório por cenário e evidências de falha. Complementar a automação com verificação de Google OAuth e Web Push em ambiente de homologação e dispositivos reais. Registrar a fronteira efetivamente verificada em cada execução.

### Entrega das evidências no encerramento da run

- Na mensagem final da run de implementação e validação, entregar ao solicitante o relatório navegável e o pacote completo de evidências para download. Incluir todos os fluxos da matriz, as 30 telas e a homologação externa.
- Documentar, por cenário, a referência do planejamento ou do Stitch, os papéis e dados de teste, os passos, o resultado esperado, o resultado observado e os links para as provas. Incluir capturas dos passos decisivos dos fluxos aprovados, comparações com o Stitch, gravações quando a interação precisar ser demonstrada e provas do efeito persistido quando aplicável.
- Apresentar falhas, casos não executados e bloqueios com seus motivos e evidências disponíveis. Considerar a run concluída com sucesso somente depois de conferir a cobertura e entregar o pacote ao solicitante.

### Referências

- [Inventário e jornadas](../../../PLANEJAMENTO.md), [mapa visual da jornada](../../../docs/jornada-usuario-ecossistema.html) e [revisão de UX e motion](../../../docs/revisao-ux-app.md).
- [Projeto original no Google Stitch](https://stitch.google.com/u/5/projects/13847326871401280708?pli=1), [30 exportações versionadas](../../../screens) e [Siena Design System](../../../docs/DESIGN.md). As exportações são a referência reproduzível. A paridade com eventuais revisões posteriores no projeto online precisa ser conferida durante a revisão das referências.
- [Specs vigentes](../../specs) e spec de Agenda da Change 7. A Agenda (A09, A10 e B08) integra o escopo obrigatório. A implementação e a spec arquivada foram localizadas na branch `LucasKohler/change-7` (`fb8283d`), em paralelo à base desta proposta. O aceite da suíte depende da integração da Agenda na base testada.

### Fora de escopo

- Landing Page e CMS do `siena-landing`.
- Transferências PIX, consulta automatizada de extrato, envio de mensagens pelo WhatsApp e uso de cadastros, credenciais ou comprovantes de produção.
- Novas funcionalidades de produto e redesign. Correções de divergências confirmadas seguem a regra aprovada do produto, com regressão e revisão próprias.

## Capabilities

### New Capabilities

- `verificacao-ponta-a-ponta` — Evidência reproduzível do funcionamento integrado e da fidelidade visual e de navegação do Siena.

### Modified Capabilities

## Impact

O change acrescenta Playwright e dados de teste ao projeto web, orquestração do ambiente em `scripts/` e execução no GitHub Actions. Reutiliza o build, a API, as migrações, os jobs e a infraestrutura local existentes. O aceite final reúne relatório de cobertura por requisito, capturas comparativas revisadas, resultados da suíte automatizada e registros das integrações externas em homologação.

## ADDED Requirements

### Requirement: Fidelidade visual de Cobranças e pagamento PIX em folha (A11 e A12)
A tela Cobranças (`A11`) SHALL exibir escudo no cabeçalho, total em aberto com botão "Pagar tudo" e bloco copiável da chave PIX do clube. Ao pagar uma cobrança (`A12`), o fluxo SHALL abrir em bottom sheet sobre Cobranças (mantendo `/cobrancas/[id]` funcional), com QR code exibindo escudo central, código copiável legível e estado explícito sem código.

#### Scenario: Resumo em aberto e chave PIX em A11
- **WHEN** o atleta abre `/cobrancas` com cobranças em aberto e chave PIX configurada
- **THEN** a tela mostra o escudo no cabeçalho, o total em aberto com ação "Pagar tudo" e o bloco copiável da chave PIX do clube

#### Scenario: Pagamento PIX em bottom sheet com QR e escudo
- **WHEN** o atleta aciona pagar uma cobrança em `/cobrancas`
- **THEN** um bottom sheet (`A12`) abre sobre a lista com QR code exibindo o escudo central, código copia e cola legível e acesso ao envio de comprovante

### Requirement: Fidelidade visual do Financeiro administrativo (B06 e B07)
A gestão financeira (`B06`) SHALL priorizar no topo o resumo mensal da categoria (recebido, em aberto, pendentes de revisão) antes da configuração secundária do PIX. A tela de nova cobrança (`B07`) SHALL manter repetição mensal e prévia do lançamento visíveis conforme o Stitch, com vencimento em formato `dd/mm/aaaa`.

#### Scenario: Resumo mensal no topo de B06
- **WHEN** o administrador abre `/admin/financeiro`
- **THEN** o topo da página apresenta os indicadores de resumo mensal da categoria selecionada antes da configuração da chave PIX

#### Scenario: Repetição e prévia visíveis em B07
- **WHEN** o administrador abre `/admin/financeiro/nova-cobranca`
- **THEN** os controles de repetição e o bloco de prévia do lançamento aparecem visíveis com o layout do Stitch e campo de vencimento em `dd/mm/aaaa`

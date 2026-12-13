# Spec Delta

## ADDED Requirements

### Requirement: Pendências financeiras na Home
O card Cobranças de A07 e A08 SHALL mostrar um banner com contagem e valor total em centavos por estado acionável, Em aberto e Atrasada, das cobranças do titular na categoria aprovada. O banner SHALL abrir `/cobrancas`. A Home SHALL preservar seus estados de carregamento, vazio e indisponibilidade.

#### Scenario: Pendências no recorte da sessão
- **WHEN** há cobranças Em aberto e Atrasadas do atleta e cobranças de outros atletas ou categorias
- **THEN** o banner conta e soma somente as cobranças elegíveis do titular e abre A11

#### Scenario: Última pendência resolvida
- **WHEN** a última cobrança acionável entra em análise ou é cancelada e o card é revalidado
- **THEN** a Home não exibe o banner de pendência

#### Scenario: Falha no resumo financeiro
- **WHEN** a consulta das cobranças falha
- **THEN** o card comunica indisponibilidade e oferece nova tentativa

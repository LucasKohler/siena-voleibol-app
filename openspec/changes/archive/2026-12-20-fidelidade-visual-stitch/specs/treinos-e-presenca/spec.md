## ADDED Requirements

### Requirement: Fidelidade visual de Treino e Ausência (A13, A14 e B03)
A tela de Treino (`A13`) SHALL exibir a faixa semanal completa de 7 dias sem corte em viewport `390x844`; a folha de justificativa (`A14`) SHALL seguir a altura e composição do Stitch preservando o aviso à comissão; a gestão administrativa (`B03`) SHALL exibir a faixa horizontal sem corte e campos `dd/mm/aaaa` / `HHhMM`.

#### Scenario: Faixa semanal de 7 dias em A13
- **WHEN** o atleta abre `/treino` em viewport mobile (`390x844`)
- **THEN** a faixa semanal exibe os 7 dias completos da semana sem corte horizontal

#### Scenario: Folha de justificativa fiel ao Stitch em A14
- **WHEN** o atleta seleciona "Não vou" para justificar ausência
- **THEN** a bottom sheet abre com a composição e altura do Stitch preservando o aviso de visibilidade restrita à comissão técnica

#### Scenario: Faixa horizontal sem corte em B03
- **WHEN** o administrador abre `/admin/treinos` em viewport mobile (`390x844`)
- **THEN** os controles horizontais e indicadores de resposta de presença ficam totalmente legíveis sem corte lateral

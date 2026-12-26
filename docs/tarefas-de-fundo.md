# Tarefas de fundo da API

A API faz sozinha quatro trabalhos: envia lembretes e avisos por push, encerra
etapas de liga no prazo, marca cobranças como atrasadas e faz a limpeza diária
(comprovantes com 90 dias e sessões vencidas). Ela não fica consultando o banco:
dorme até o próximo instante com trabalho, para um banco que hiberna parado
poder dormir também.

## Quando ela acorda

- **Ao iniciar:** uma passagem completa, com a rotina diária.
- **No instante devido:** próximo lembrete (24h ou 5h), nova tentativa de push ou
  prazo de etapa. O cálculo está em `treinos.ProximoInstante` e
  `ligas.ProximoPrazo`.
- **Depois de cada gravação pelo app:** aviso novo sai em segundos, e o próximo
  instante é recalculado.
- **Todo dia às 00:01 de São Paulo:** rotina diária.

Se o banco falhar, ela tenta de novo em 1, 2, 4, 8 e depois a cada 15 minutos. O
código fica em `api/cmd/api/agendador.go` e `api/cmd/api/ciclo.go`.

## Cuidados na hospedagem

- **Sonda de saúde:** aponte a sonda periódica para `/api/healthz`, que não usa o
  banco. `/api/readyz` consulta o banco e, em uma sonda frequente, não o deixa
  dormir.
- **O processo da API precisa ficar ligado.** Se a hospedagem o desligar por falta
  de acesso, os lembretes só saem quando ele voltar.
- **Alteração direta no banco:** mudar treino, etapa ou cobrança por SQL não avisa a
  API. Reinicie-a, ou espere a próxima gravação ou rotina diária.

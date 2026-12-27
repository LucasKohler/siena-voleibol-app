# Tarefas de fundo da API

A API faz sozinha quatro trabalhos: envia lembretes e avisos por push, encerra
etapas de liga no prazo, marca cobranças como atrasadas e faz a limpeza diária
(comprovantes com 90 dias, sessões vencidas e cópia do banco). Ela não fica consultando o banco:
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
- **A API só pode ser desligada por quem a religa na hora certa.** `GET /interno/sono`
  diz se ela está ocupada e até quando pode dormir. Na Cloudflare quem cuida disso é
  o Worker ([hospedagem](hospedagem-cloudflare.md)). Uma hospedagem que apenas desliga
  por falta de acesso atrasa os lembretes. A rota não deve ficar pública.
- **Alteração direta no banco:** mudar treino, etapa ou cobrança por SQL não avisa a
  API. Reinicie-a, ou espere a próxima gravação ou rotina diária.

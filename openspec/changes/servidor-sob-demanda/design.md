# Design

## Context

Motivação em `proposal.md`. Mapa do que existe hoje na `dev` (2d9afcc):

| Assunto | Onde | Hoje | Risco |
| :--- | :--- | :--- | :--- |
| Ciclo | `api/cmd/api/main.go`, `ciclo.go` | `time.NewTicker(1 min)`; cada passagem confere o esquema, fecha etapas, vence cobranças, lista o S3 e processa lembretes e fila | O E2E usa `executarCicloGlobal` pelo canal de controle |
| Fila de push | `api/internal/treinos/lembretes.go` | Só o ciclo drena; até 100 itens por passagem; `sending` com mais de 5 min vira `uncertain` | Quem grava na fila está em `cadastro`, `ligas` e `treinos` |
| Etapas | `api/internal/ligas/disponibilidade.go` | `EncerrarVencidas` sobe a revisão | Fechar tarde causa 409 ao admin que já abriu B05 |
| Cobranças | `api/internal/financeiro/vencimento.go` | `open` vira `overdue` pelo dia civil de São Paulo | A tela mostra o estado gravado; recusa reabre como `open` |
| Sessão | `api/internal/autenticacao/sessoes.go` | `Lifetime` de 24h, `Persist: false`; `pgxstore.New` apaga vencidas a cada 5 min | `Promover` atende senha, Google e cadastro |
| Telas | `web/app/admin/*`, `web/components/**` | Cada tela registra `focus`, `visibilitychange`, `pageshow` e `popstate` por conta própria | Mutação em andamento bloqueia revalidação na Home |
| Ícones | `web/app/globals.css`, `icone.tsx` | Pacote `material-symbols` inteiro; o service worker guarda o arquivo na instalação | `nome: string` aceita qualquer texto |

## Goals / Non-Goals

**Goals:**
- Zero consultas de fundo entre um trabalho e o próximo.
- Manter o estado durável no PostgreSQL como única fonte de verdade: o agendador em memória só decide *quando* olhar.
- Não mexer na lógica de seleção, idempotência e envio que já existe.

**Non-Goals:**
- Fila externa, `LISTEN/NOTIFY` ou cron do provedor. `LISTEN` manteria uma conexão ativa e o cron separaria a regra do código.
- Fazer o próprio processo da API hibernar. A proposta exige a API no ar para cumprir os horários.

## Decisions

### D1. Agendador por próximo instante
Novo `api/cmd/api/agendador.go` com um laço único: executa a passagem, pergunta o próximo instante e espera por ele, por um sinal ou pelo desligamento. O próximo instante é o menor entre `treinos.ProximoInstante`, `ligas.ProximoPrazo` e a próxima rotina diária.

- A espera compara o relógio de parede em memória a cada 1 minuto no máximo, sem tocar no banco. Isso evita atraso quando a máquina é suspensa ou o relógio é ajustado.
- Entre duas passagens causadas por instante já devido há um piso de 5 segundos, para uma linha travada por outra réplica não virar laço apertado. O sinal não espera esse piso.
- `db.Pronto` só é conferido até o primeiro sucesso.
- Alternativa descartada: aumentar o intervalo para 15 minutos. O banco ainda acordaria 96 vezes por dia, e lembretes e push atrasariam.

### D2. Sinal único depois de gravações
Um middleware em `httpapi` chama `sinalizar()` quando um pedido que não é `GET`, `HEAD` nem `OPTIONS` termina com status 2xx. O sinal é um canal de tamanho 1 com envio que não bloqueia: várias gravações viram uma passagem, e um sinal recebido durante a passagem gera outra em seguida.

- Cobre aprovação, liga, convocação, lembrete manual, edição de treino ou etapa, recusa de comprovante e desfazer resposta, sem tocar em `cadastro`, `ligas` e `financeiro`.
- O custo é uma passagem leve por gravação, quando o banco já está acordado por causa dela.
- Alternativa descartada: avisar em cada serviço após o commit. Seriam vários pontos em área de risco e fácil de esquecer no próximo.

### D3. Passagem leve e rotina diária
`executarCicloGlobal` ganha o parâmetro `diaria bool`:

| Trabalho | Leve | Diária |
| :--- | :---: | :---: |
| Encerrar etapas, vencer cobranças, lembretes, fila | sim | sim |
| Guarda de comprovantes (S3) e limpeza de sessões | não | sim |

A diária roda ao iniciar e às 00:01 de São Paulo. O canal de controle E2E chama sempre com `diaria=true` e recebe o mesmo resumo de hoje; a limpeza de sessões não entra no resumo. A mensagem de log `ciclo de lembretes` permanece, porque `scripts/testar-e2e.ps1` a procura.

### D4. Falhas
Erro de banco em qualquer tarefa ou no cálculo do próximo instante agenda nova tentativa em 1, 2, 4, 8 e depois 15 minutos; um sucesso zera a contagem. Um sinal durante a espera tenta na hora. Falha só da guarda (S3) não entra nessa contagem: fica para a próxima diária.

### D5. Duração da sessão
`Lifetime` continua em 24h e `Persist` em `false`, que valem para as sessões sem conta confirmada (rascunho de cadastro, local ou por Google). `Promover`, por onde passam senha, Google e conclusão do cadastro, mantém a assinatura e, depois de renovar o token, chama `SetDeadline(agora + 30 dias)` e `RememberMe(true)`, que faz o SCS gravar a validade no cookie. A regra é a mesma para todos os papéis.

`AbrirRascunhoLocal` e o rascunho do primeiro acesso com Google (`google.go`, depois do `RenewToken`) chamam `RememberMe(false)`, porque a renovação do token volta o prazo para 24h mas preserva os outros valores da sessão.

Prazo fixo, e não renovado pelo uso, evita uma gravação no banco por pedido.

### D6. Limpeza de sessões
`pgxstore.NewWithCleanupInterval(pool, 0)` desliga a limpeza da biblioteca. `(*Sessoes).LimparVencidas(ctx) (int, error)` apaga as vencidas e é chamada pela rotina diária. A leitura do SCS já ignora sessão vencida, então a limpeza é só higiene.

### D7. Gancho de revalidação no web
`web/lib/use-revalidacao.ts` concentra os eventos. O primeiro evento da volta dispara na hora; os seguintes, dentro de 1 segundo, são ignorados. Evento com a página escondida é ignorado. Com `intervaloMs`, cuida também do ciclo periódico e da pausa por inatividade.

O agrupamento vale só para eventos do navegador: busca depois de gravação e "Tentar novamente" continuam imediatas. Telas que usam `popstate` para a própria navegação (Agenda, Clube, seleção em Treino e Convocações) mantêm esse ouvinte.

### D8. Fonte reduzida
`web/components/ui/icones-usados.ts` exporta a lista e o tipo `NomeDeIcone`; `Icone`, `Botao` e os mapas de ícones usam esse tipo, então `tsc` barra nome desconhecido. `web/scripts/gerar-fonte-icones.mjs` baixa do Google Fonts o subconjunto da lista (`icon_names`, eixo `opsz` 20..48, peso 400) e grava o `.woff2` e um `.json` com a lista usada. Os dois são versionados; build e app não acessam a rede.

- O eixo `opsz` fica porque o navegador ajusta o traço ao tamanho do ícone. Sem ele a fonte teria 9 KB, mas os ícones mudariam de aparência.
- O teste compara a lista com o `.json` e limita o arquivo a 60 KB.
- Alternativa descartada: gerar no build com uma biblioteca de fontes. Traria dependência nova.
- `VERSAO` do service worker sobe para `4`, para apagar o cache que guarda os 4 MB.

## Paralelismo

**Arquivos por módulo**

| Módulo | Arquivos |
| :--- | :--- |
| Sessão | `api/internal/autenticacao/{sessoes,google}.go` e testes novos |
| Próximo instante | `api/internal/treinos/proximo.go`, `api/internal/ligas/proximo.go` e testes novos |
| Agendador | `api/cmd/api/{agendador,ciclo,main}.go`, `api/internal/httpapi/{sinal,push,sessao}.go` e testes novos |
| Ícones | `web/components/ui/*`, `globals.css`, `sw.js`, script, fonte e telas que declaram `icone: string` |
| Revalidação | `web/lib/use-revalidacao.ts` e as telas que ouvem eventos |

**Arquivos disputados:** `web/components/admin/pagina-admin-painel.tsx` recebe o tipo dos ícones (0.4) e o gancho (1.3), por isso 1.3 depende de 0.4. `main.go` e `ciclo.go` ficam só com 2.1, que também liga a limpeza de sessões.

**Contratos fechados**

```go
// treinos: menor instante futuro com fase de lembrete a processar ou reserva
// de push a recuperar. Trabalho já devido devolve o próprio agora.
func ProximoInstante(ctx context.Context, pool *pgxpool.Pool, agora time.Time) (time.Time, bool, error)
// ligas: menor prazo de etapa aberta. Prazo já vencido devolve agora.
func (s *Servico) ProximoPrazo(ctx context.Context) (time.Time, bool, error)
// autenticacao
func (s *Sessoes) LimparVencidas(ctx context.Context) (int, error)
// httpapi: chamado depois de cada gravação com status 2xx; nil desliga.
func ComSinalDeGravacao(sinalizar func()) OpcaoDoRoteador
```

```go
// cmd/api: dependências injetadas para testar com testing/synctest.
type agendador struct {
	agora    func() time.Time
	passagem func(ctx context.Context, diaria bool) error
	proximo  func(ctx context.Context, agora time.Time) (time.Time, bool, error)
	sinal    chan struct{} // tamanho 1
}
func novoAgendador(agora func() time.Time, passagem func(context.Context, bool) error, proximo func(context.Context, time.Time) (time.Time, bool, error)) *agendador
func (a *agendador) sinalizar()              // nunca bloqueia
func (a *agendador) rodar(ctx context.Context) // volta quando ctx termina
```

```ts
export function useRevalidacao(revalidar: () => void, opcoes?: {
  intervaloMs?: number;   // ausente: sem ciclo periódico
  ociosoMs?: number;      // padrão 600_000, só com intervaloMs
  historico?: boolean;    // também ouve pageshow e popstate
}): void;
```

**Sequencial de verdade:** a Onda 2 tem só a 2.1, porque o agendador junta o próximo instante, a limpeza de sessões e o sinal nos mesmos arquivos de composição. Os testes de 1.4 vêm antes por ser área de risco. A Onda 3 confere tudo junto.

**Fatias (um PR cada):** sessão (0.3 + 1.1) · próximo instante (0.2) · ícones (0.4) · gancho (0.1) · telas do admin (1.2) · demais telas (1.3) · agendador (1.4 + 2.1) · integração (3.1).

## Risks / Trade-offs

- [Gravação direta no banco, fora do app, não gera sinal] → é percebida na próxima passagem, no máximo na rotina diária. O app não tem esse caminho em produção; o E2E que grava direto usa o canal de controle ou uma ação pela API.
- [Com mais de uma réplica, só a que recebeu a gravação acorda] → ela mesma faz o trabalho; as travas e chaves únicas atuais impedem duplicação.
- [Conta de admin aberta por 30 dias em aparelho perdido ou compartilhado, com acesso a dados pessoais e financeiros] → decisão do Lucas. "Sair da conta" revoga a sessão naquele aparelho. A troca de senha do app (A20) só atende atletas: para admin e professor não há hoje como encerrar à distância a sessão de um aparelho perdido, a não ser subindo `session_version` direto no banco.
- [Entre 1.1 e 2.1 ninguém limpa sessões vencidas] → elas já não autorizam nada; a primeira rotina diária apaga todas.
- [Desenho de algum ícone diferente entre o pacote e o Google Fonts] → 0.4 compara as telas antes e depois em imagem.
- [Sonda de saúde apontada para `/readyz` manteria o banco acordado] → registrar na documentação que a sonda periódica deve usar `/healthz`.

## Migration Plan

Sem migração de dados. Cada fatia entra sozinha na `dev`. Sessões emitidas antes da mudança vencem nas 24h originais; cada pessoa entra mais uma vez e passa a ter 30 dias. Para voltar atrás, reverter o PR da fatia; o ciclo antigo não depende de nada novo no banco.

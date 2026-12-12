# Design

## Context

O change 6 depende de `treinos-e-presenca` mergeado e arquivado. Reutiliza o Web Push por instalação e os escopos administrativos existentes. Pode avançar em paralelo com o change 5. As migrações Goose novas usam timestamp.

O card `web/components/inicio/cards/card-de-cobrancas.tsx` já reserva o destino `/cobrancas`. B01 obtém os totais de `api/internal/cadastro/painel.go` via `api/internal/httpapi/painel.go`. A central já tem um produtor idempotente em `api/internal/notificacoes/publicacao.go`. O serviço de push e `web/public/sw.js` restringem tipos e destinos. A guarda administrativa atual exige admin ativo. A categoria do painel é um filtro de trabalho e as operações financeiras devem verificar a permissão no servidor.

## Goals / Non-Goals

Representar cobranças e tentativas de envio separadamente para preservar a revisão sem manter o arquivo indefinidamente. Reusar sessão, seleção de categoria, caixa de avisos, infraestrutura de push e contrato S3 existentes. Sistemas bancários ficam fora do desenho.

## Decisions

### D1. Criação e armazenamento da cobrança

B07 registra uma cobrança por atleta destinatário, com a categoria da cobrança, título, valor em centavos de real e vencimento como data civil. A criação para uma categoria resolve os atletas ativos no momento da criação. Na seleção manual, a API confere que os destinatários são ativos e pertencem à categoria autorizada. Validação, gravação do lote e avisos `charge_created` em A21 ocorrem em uma transação, com o ID da cobrança como origem estável do aviso. Depois do commit, o fluxo existente de Web Push avisa os titulares com `push_league_and_billing` habilitado e inscrição ativa. Mapear o novo tipo no Go e no service worker para abrir `/cobrancas`. O payload carrega o tipo e usa texto genérico. A cobrança fica disponível na Home e em A11 mesmo se o push falhar.

### D2. PIX fixo e QR Code

B06 oferece Configurações do financeiro a admins para editar o código global do clube em `ClubSettings.pixCopyPaste`, com `updatedBy` e `updatedAt`. Usar a guarda de escrita do admin e a verificação de origem já existentes. Em A12, `QRCodeSVG`, de `qrcode.react`, renderiza a mesma sequência copiada para a área de transferência. O valor da cobrança aparece em destaque no sheet. A cópia bem-sucedida exibe toast e anima o ícone para um check.

### D3. Arquivos no bucket privado

A API Go usa `minio-go/v7` para upload, remoção e URLs de leitura assinadas. As operações S3 necessárias estão disponíveis diretamente no cliente e o endpoint pode ser configurado para SeaweedFS e para o storage de produção. O AWS SDK for Go v2 atende ao mesmo conjunto de operações. A opção escolhida mantém o uso restrito a um cliente S3 compatível. Reutilizar o contrato D5 da fundação, com bucket privado `comprovantes`, SeaweedFS local na porta 8333 e configuração `S3_*`. Validar upload, leitura assinada e remoção contra o SeaweedFS local.

A API recebe o upload autenticado, limita o arquivo a 10 MB e valida o conteúdo como PDF, JPEG ou PNG. Cada envio usa uma chave própria gerada pelo servidor. A API só publica o objeto para consulta depois de vincular o envio e atualizar a cobrança no banco. Se a gravação do objeto falhar, a cobrança segue apta a receber um comprovante. Se a gravação no banco falhar definitivamente após upload, a API remove o objeto sem vínculo ou o deixa elegível para limpeza. O acesso exige autorização a cada emissão de URL assinada e usa expiração curta. A API e o service worker devem evitar cache das respostas com links e arquivos.

### D4. Estados e concorrência

| Ação | Estado anterior | Resultado |
| --- | --- | --- |
| Criar no B07 | Cobrança inexistente | Em aberto |
| Processar o vencimento após o fim do dia em America/Sao_Paulo | Em aberto com vencimento passado | Atrasada |
| Enviar comprovante com sucesso | Em aberto ou Atrasada | `receipt_under_review` |
| Confirmar PIX após conferir o extrato | `receipt_under_review` | Paga |
| Recusar comprovante | `receipt_under_review` | Em aberto e apta a novo envio |
| Cancelar com motivo | Em aberto ou Atrasada | Cancelada |

O próximo processamento de vencimento volta a classificar como Atrasada uma cobrança reaberta cujo prazo já passou. Em aberto e Atrasada aceitam novo envio. Persistir `open`, `overdue`, `receipt_under_review`, `paid` e `cancelled` na cobrança. O `rejected` previsto no planejamento descreve o resultado do envio, com retorno da cobrança a `open` conforme a decisão aprovada. A revisão confere também a identidade do envio em análise, para uma ação sobre um envio antigo jamais revisar um reenvio. A revisão grava `reviewedBy` e `reviewedAt` no envio analisado e preserva o histórico quando houver reenvio. O cancelamento registra motivo, autor e horário. Para corrigir valor ou data, o admin cancela a cobrança elegível e emite outra. Paga e Cancelada são estados finais. Upload, revisão, vencimento e cancelamento verificam o estado anterior na transação para evitar que ações concorrentes gravem resultados incompatíveis. A confirmação depende sempre da ação explícita do admin.

### D5. Acesso e guarda

O atleta acessa apenas arquivos que ele enviou, na cobrança correspondente. O admin acessa comprovantes das categorias que pode gerenciar. A condição de integrante da equipe técnica da categoria não concede acesso. Após 90 dias do envio, o arquivo pode ser removido assim que estiver revisado. Se ainda estiver em análise na data de expiração, a remoção fica pendente até a decisão administrativa. Cada reenvio tem prazo próprio. Preservar dados da cobrança, resultado, autor e horário da revisão após excluir o arquivo. O processamento de exclusão é repetível e não altera o status da cobrança.

### D6. Home e B01

A Home sinaliza as cobranças Em aberto ou Atrasadas do atleta no recorte da categoria aprovada. Alimentar seu card com contagem e valor total em centavos por estado acionável, com destino `/cobrancas`. A11 e o acesso a comprovantes usam as guardas normais de atleta ativo, com a posse do arquivo verificada separadamente. O badge de cada categoria no B01 soma aos cadastros pendentes os envios atuais em `receipt_under_review` daquela categoria. Confirmar ou recusar tira o envio da fila e da contagem. B06 permite consultar o arquivo revisado enquanto estiver guardado.

## Risks / Trade-offs

- Commit do PostgreSQL e upload S3 são operações distintas. Usar chaves por tentativa e limpeza repetível de objetos sem vínculo, preservando objetos cujo resultado no banco ainda precise ser reconciliado.
- A data que aciona atraso pertence ao fuso do clube. Guardar o vencimento como data civil e processar o atraso de forma repetível no ciclo coordenado pelo PostgreSQL, inclusive depois de reinício.
- O host que assina a URL deve ser alcançável pelo navegador e preservar a assinatura. Validar o acesso assinado a partir da origem web com o storage local. O serviço de limpeza deve revogar novas URLs antes de remover o arquivo elegível e repetir remoções interrompidas.

## Migration Plan

Criar o esquema financeiro em migração separada por timestamp, sem dependência de ligas. Verificar migração limpa e atualização de um banco do change 4. Antes de disponibilizar as telas, confirmar o bucket privado e configurar o PIX pelo B06. Em reversão de aplicação, preservar as tabelas e os objetos já gravados.

## Referências

- A11, A12, B06 e B07 em `screens/`.
- `PLANEJAMENTO.md`, Fluxo 5, `ClubSettings`, `Charge` e item 3 da seção 8.
- D5 de `fundacao`, contratos da Home e dos badges de `inicio-e-clube`, Web Push de `treinos-e-presenca`.

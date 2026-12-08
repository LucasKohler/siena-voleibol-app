# Design

## Context

A base é `457ab64`, com a [fundação arquivada](../archive/2026-12-06-fundacao/design.md) e seus quatro specs publicados. A API registra liveness e readiness em `api/internal/httpapi/roteador.go`. O banco usa pgx e migrações goose embutidas em `api/internal/db/`. Os novos módulos de autenticação e cadastro ficam em `api/internal/autenticacao/` e `api/internal/cadastro/`, usando o pool existente. O Next expõe `/api/*` pela origem do app em `web/next.config.ts`. O layout, o service worker e os componentes em `web/components/ui/` já estão disponíveis. As referências das oito telas estão na [proposta](proposal.md).

## Goals / Non-Goals

Centralizar as decisões de identidade e acesso na API e usar o Next para apresentar a etapa permitida pela sessão. Atender ao cadastro e à recuperação com a infraestrutura do app e o atendimento direto do clube. As permissões funcionais do `coach` e a tela de destino `/inicio` ficam para os changes de suas próprias funcionalidades.

## Decisions

### D1. Identidade local, Google e cadastro em andamento

- Representar contas em `users`, com papel, status, revisão de decisão e versão de sessão. Guardar os dados do atleta associados à conta com FK para `categories`. Usar `uuid`, nomes em inglês, `text` com `CHECK` para papéis e status e `timestamptz` em UTC, conforme D3 da fundação. Usar índices únicos de identificadores normalizados e de `sub` do Google.
- A03 aceita um identificador primário obrigatório e permite informar o segundo. Normalizar e-mail para minúsculas e telefone para E.164, usando Brasil como padrão da interface. O rótulo WhatsApp identifica o telefone cadastrado. O login usa senha nos dois casos. Validar a política aprovada no cliente e na API, com Argon2id no servidor e salt aleatório por senha.
- Preservar o rascunho do cadastro pelo identificador opaco da sessão. Guardar só o hash quando o fluxo parte de uma senha e limitar a duração do rascunho à sessão de cadastro. Criar a conta, o perfil do atleta e a pendência em uma transação ao confirmar A05. Se o cliente repetir a confirmação do mesmo rascunho, devolver o resultado já registrado. Restrições de unicidade impedem que cadastros concorrentes reutilizem uma identidade.
- Seguir D4 com `golang.org/x/oauth2` e validação do ID token. Vincular `state`, PKCE e `nonce` ao fluxo iniciado e consumi-los no retorno. Verificar assinatura, emissor, audiência, validade, `nonce` e `email_verified`. Identificar contas recorrentes pelo `sub`. Para uma identidade Google nova cujo e-mail já esteja registrado, orientar o titular a entrar com o método existente e manter a identidade preexistente. Um fluxo novo e válido segue para A04. Contas Google podem terminar o onboarding sem senha local.

### D2. Sessão, CSRF e autorização

- Usar `github.com/alexedwards/scs/v2` com `pgxstore`, conectado ao pool PostgreSQL. Adotar o cookie `siena_sessao` e os atributos de D4. Renovar o token quando a sessão muda de nível, como na autenticação ou na conclusão do cadastro. Encerrar a sessão do navegador no logout.
- Carregar papel, status e versão da sessão a partir da conta na API a cada requisição protegida. Incrementar a versão na mesma transação que recusa, reclassifica administrativamente ou redefine a senha. Tokens anteriores ficam inválidos imediatamente após a confirmação, inclusive de outros dispositivos. Para mutações do atleta ou do admin, checar as precondições relevantes dentro da transação que grava a mudança.
- Comparar `Origin` de métodos não seguros com a origem web configurada. O retorno GET do OAuth usa os dados de vínculo de D1. Manter a fachada `/api/*` do Next e reutilizar os middlewares de request ID e erros JSON. A API é a autoridade para 401, 403, 409 e 429. A proteção de página usa a sessão da API do lado do servidor. Respostas privadas e de identidade usam `Cache-Control: no-store`. O service worker continua usando a rede para API e navegações.
- Atleta pendente pode consultar o estado, editar a própria categoria e sair. As demais operações de atleta exigem `active`. O acesso de `coach` termina em A01 com ação de sair, até que exista uma área funcional do papel. O `admin` ativo segue para B02. Um cadastro recusado recebe a orientação de procurar o `admin` após credenciais válidas, antes da emissão de sessão.

### D3. Limite de tentativas de login

- Persistir a contagem no PostgreSQL e serializar a decisão por conta. E-mail e telefone da mesma conta usam o mesmo contador. Para identificadores desconhecidos, usar contagem transitória por identificador normalizado e resposta equivalente à de uma conta existente com senha incorreta. Usar chaves derivadas para a contagem transitória e remover entradas expiradas.
- Aplicar janela móvel de 15 minutos, com pausa de 60 segundos na décima falha. Ao falhar logo depois de uma pausa, dobrar a espera até 15 minutos. Encerrar a sequência progressiva após 30 minutos sem nova falha ou após login válido. Durante a pausa, retornar 429 e `Retry-After` sem repetir a verificação da senha ou aumentar o prazo. A02 exibe a espera e mantém A20 acessível. Um teste com relógio controlável define os limites, sem depender de espera real.

### D4. Recuperação direta com o admin

- Em A20, mostrar orientação de contato direto com a administração do clube e retorno ao login. Na área de gestão de B02, um `admin` autenticado localiza a conta e verifica a identidade do titular pelos meios que o clube já usa antes de emitir o acesso. O atendimento faz a entrega manual. A API registra quem emitiu e para qual conta, sem registrar o conteúdo do acesso.
- Usar um link para A20 de uso único e com validade de 30 minutos. Colocar o segredo no fragmento da URL, ler no cliente e enviar somente no corpo do POST, para mantê-lo fora dos caminhos registrados pelos logs. Armazenar somente o hash do segredo. Emitir um novo acesso invalida o anterior.
- Consumir o acesso, gravar o novo hash da senha, revogar sessões anteriores e limpar o limite por senha em uma transação. O titular volta a A02 para entrar. O status administrativo da conta é preservado. Um reset jamais substitui a liberação explícita de uma conta recusada. Esse fluxo permite definir a nova senha diretamente com o app sem contratar serviço de e-mail ou WhatsApp.

### D5. B02 e seed

- Proteger todos os caminhos administrativos, inclusive os de escrita, com papel `admin` e conta ativa. A fila exibe apenas `pending_approval`, com área de gestão para localizar contas recusadas e iniciar recuperação. `coach` é distinto de `admin` e fica fora dessas operações.
- Reclassificar mantém a conta pendente. Aprovar muda para `active`. Recusar muda para `rejected`, com motivo opcional. Liberar exige que o `admin` confirme a categoria e passa a conta de `rejected` para `active`. A API condiciona cada atualização ao status e à revisão exibidos ao administrador. A alteração de categoria pelo atleta também incrementa a revisão, para que o admin veja o dado recente antes de decidir. Atualizar a conta e o perfil e revogar sessões na mesma transação, quando necessário. Registrar a ação e o responsável com os dados mínimos para auditá-la.
- Expor `api seed admin` como operação explícita da CLI da API após as migrações. Ler credenciais somente do ambiente da operação, aplicar a política de senha e usar o mesmo hash do login. Serializar o provisionamento inicial e verificar se já existe administrador e se o identificador conflita. Repetir a operação preserva as contas. O seed fica fora das rotas públicas e das migrações de esquema.

### D6. Migrações por timestamp

- Esta decisão atualiza a numeração sequencial de D3 da fundação para as migrações novas. Usar `YYYYMMDDHHMMSS_descricao.sql` (UTC), com versão única entre os arquivos embutidos. Manter `0001_categories.sql` intacta. Os Changes 4 e 7, e os Changes 5 e 6, serão desenvolvidos em paralelo. Cada migração deve depender exclusivamente de esquema já disponível na sua base ou de migração anterior da mesma série.
- Manter `api migrate up`, `down` e `status`. Configurar o provider do goose para aplicar migrações independentes pendentes que chegaram fora da ordem de versão. Antes de integrar branches paralelos, verificar duplicatas no conjunto. O readiness deve verificar todas as versões embutidas na tabela de versões, inclusive lacunas abaixo do maior timestamp. Preservar a checagem de versão máxima e a leitura sem efeitos colaterais de `db.Pronto`.

### D7. Telas e navegação

| Tela | Rota | Adaptação da referência |
| --- | --- | --- |
| A01 | `/` | Boas-vindas com identidade do clube e ações de login, Google e cadastro. |
| A02 | `/login` | Campo para e-mail ou telefone, senha, Google, espera após limite e link a A20. |
| A03 | `/cadastro/acesso` | Critérios de senha aprovados, confirmação e alternativa Google. |
| A04 | `/cadastro/dados` | Nome, data de nascimento, posição principal, posição secundária opcional e número da camisa quando informado. |
| A05 | `/cadastro/categoria` | Naipe e nível a partir do catálogo, com modo de correção para o atleta pendente. |
| A06 | `/cadastro/em-analise` | Resumo e estado atual, link de edição, saída e encaminhamento a `/inicio` ao constatar a aprovação. |
| A20 | `/recuperar-senha` | Orientação de contato e formulário de nova senha quando aberto pelo link manual do admin. |
| B02 | `/admin/cadastros` | Fila e decisões de cadastro, com gestão de liberação e recuperação assistida. |

Reusar `Botao`, `Card`, `BottomSheet`, `Toast` e `BarraInferior` onde correspondem à referência. Aplicar a proteção de entrada do Next antes da resolução da página para que um atleta pendente que abra `/inicio` seja redirecionado a A06 mesmo enquanto a Home estiver ausente. Os changes seguintes reutilizam essa proteção para suas rotas do atleta. A entrega de A07/A08 fica no Change 3. A ação de ativar notificações em A06 e o envio do push de boas-vindas entram no Change 4.

## Risks / Trade-offs

- Contagem distribuída entre requisições simultâneas → registrar as falhas atomicamente no banco e testar concorrência e a troca de identificador.
- Aprovação sobre uma categoria já corrigida → exigir a revisão atual da ficha e responder conflito quando a revisão divergir.
- Vazamento de acesso de recuperação → segredo de uso único, prazo curto, hash em repouso, exclusão de segredos dos logs e revogação de sessões na troca.
- Duas bases com ordens de aplicação diferentes → cobrir banco vazio, atualização a partir de `0001`, `down`/`up` e migração independente com timestamp anterior à maior versão aplicada.

## Migration Plan

1. Aplicar as migrações com `api migrate up` sobre a base atual. Conferir `api migrate status`, readiness e a integridade de `categories`.
2. Executar `api seed admin` e validar B02 com a conta criada. No desenvolvimento e nos testes, usar credenciais efêmeras. Cobrir o Google com provedor simulado nos testes.
3. Validar o fluxo pela origem do Next. Se for necessário reverter as novas migrações, encerrar a escrita, preservar os dados de contas e usar `api migrate down` em ordem reversa antes de voltar à versão anterior. Os passos `down` removem as tabelas introduzidas neste change.

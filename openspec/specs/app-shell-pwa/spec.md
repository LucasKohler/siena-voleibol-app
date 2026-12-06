# app-shell-pwa Specification

## Purpose

Define a casca do app web do siena-app: layout raiz mobile-first, instalação como PWA na tela inicial (manifest, ícones e service worker), comportamento offline e o acesso à API pela mesma origem.

## Requirements

### Requirement: Layout raiz mobile-first em pt-BR
Toda página SHALL ser servida com `<html lang="pt-BR">`, viewport `width=device-width, initial-scale=1`, `theme-color` `#F7F3EF`, fundo `surface` e o conteúdo numa coluna centralizada de largura máxima 390px que ocupa pelo menos a altura da tela.

#### Scenario: Atributos do documento
- **WHEN** a página `/` é renderizada
- **THEN** o HTML tem `lang="pt-BR"`, a meta `viewport` com `width=device-width` e a meta `theme-color` com `#F7F3EF`

#### Scenario: Coluna mobile
- **WHEN** a página `/` é renderizada numa tela de 1280px
- **THEN** o conteúdo fica num contêiner com `max-w-[390px]` e `mx-auto`

### Requirement: Página inicial provisória
Enquanto as telas do change de autenticação não existem, a rota `/` SHALL mostrar o escudo do clube com texto alternativo "Escudo do A.E. Siena Voleibol" e o nome "A.E. Siena Voleibol".

#### Scenario: Página inicial
- **WHEN** o usuário abre `/`
- **THEN** a página mostra uma imagem com texto alternativo "Escudo do A.E. Siena Voleibol" e o texto "A.E. Siena Voleibol"

### Requirement: Manifest do PWA
O app SHALL publicar um web app manifest com `name` "A.E. Siena Voleibol", `short_name` "Siena", `lang` "pt-BR", `start_url` "/", `scope` "/", `display` "standalone", `background_color` "#F7F3EF", `theme_color` "#F7F3EF" e ícones PNG de 192×192 e 512×512, sendo o de 512 também `maskable`.

#### Scenario: Conteúdo do manifest
- **WHEN** o cliente busca o manifest referenciado pelo HTML
- **THEN** a resposta é JSON com os campos e valores acima
- **AND** a lista de ícones tem entradas `192x192` e `512x512` do tipo `image/png`, e uma delas com `purpose` contendo `maskable`

#### Scenario: Ícones servidos no tamanho declarado
- **WHEN** o cliente busca cada ícone listado no manifest
- **THEN** a resposta é 200 com `Content-Type: image/png` e a imagem tem exatamente as dimensões declaradas

#### Scenario: Ícone para iOS
- **WHEN** a página `/` é renderizada
- **THEN** o HTML tem um `link rel="apple-touch-icon"` que aponta para um PNG de 180×180

### Requirement: Service worker registrado em produção
Em build de produção, o app SHALL registrar um service worker com escopo `/` na primeira carga. Em desenvolvimento, o app MUST NOT registrar service worker.

#### Scenario: Registro em produção
- **WHEN** a página carrega num build de produção num navegador com suporte a service worker
- **THEN** `navigator.serviceWorker.register` é chamado uma vez com o script do service worker e escopo `/`

#### Scenario: Sem registro em desenvolvimento
- **WHEN** a página carrega em modo de desenvolvimento
- **THEN** `navigator.serviceWorker.register` não é chamado

#### Scenario: Navegador sem suporte
- **WHEN** a página carrega num navegador sem `navigator.serviceWorker`
- **THEN** a página funciona sem erro no console

### Requirement: Página offline
Quando uma navegação falhar por falta de rede, o service worker SHALL responder com a página offline pré-armazenada, em pt-BR, que explica que o app está sem conexão e oferece o botão "Tentar de novo" para recarregar.

#### Scenario: Navegação sem rede
- **WHEN** o service worker está ativo, a rede falha e o usuário navega para qualquer página
- **THEN** a resposta é a página offline com o texto "Sem conexão" e o botão "Tentar de novo"

#### Scenario: Navegação com rede
- **WHEN** o service worker está ativo e a rede responde
- **THEN** a resposta é a da rede, não a cópia em cache

### Requirement: API e páginas fora do cache
O service worker MUST NOT armazenar nem servir do cache respostas de `/api/*` nem documentos HTML de páginas, para não expor dados de uma sessão a outra. Ele SHALL armazenar só a página offline, os ícones e os arquivos estáticos versionados do build.

#### Scenario: Requisição à API
- **WHEN** o service worker intercepta um `GET /api/healthz`
- **THEN** a requisição segue direto para a rede
- **AND** nada é gravado no cache

#### Scenario: Nova versão limpa caches antigos
- **WHEN** um service worker de versão nova é ativado
- **THEN** os caches criados por versões anteriores são apagados

### Requirement: API pela mesma origem
O app web SHALL encaminhar toda requisição a `/api/*` da sua própria origem para a API, preservando caminho, query, método, corpo e cabeçalhos, para que o navegador fale com uma origem só.

#### Scenario: Health pela origem do app
- **WHEN** a API está de pé e o navegador chama `GET /api/healthz` na origem do app web
- **THEN** a resposta é a da API: 200 com `{"status":"ok"}`

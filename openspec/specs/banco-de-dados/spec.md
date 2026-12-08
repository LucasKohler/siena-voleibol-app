# banco-de-dados Specification

## Purpose

Define como o esquema PostgreSQL do siena-app evolui por migrações e garante o catálogo fixo das 4 categorias do clube, base do filtro por categoria de todo o app.

## Requirements

### Requirement: Migrações versionadas e embutidas
O esquema SHALL evoluir só por migrações SQL versionadas e distribuídas no binário da API. A migração `0001_categories.sql` MUST manter sua versão original. A partir de autenticação e onboarding, novas migrações SHALL usar timestamps únicos no padrão do goose. Cada migração MUST ter passo de subida e de descida.

#### Scenario: Banco vazio recebe todas as migrações
- **WHEN** o comando de migração `up` roda contra um banco PostgreSQL vazio
- **THEN** todas as migrações são aplicadas em ordem de versão
- **AND** a versão registrada no banco é a da última migração

#### Scenario: Toda migração é reversível
- **WHEN** todas as migrações são aplicadas, depois todas são revertidas com `down` uma a uma, e depois aplicadas de novo
- **THEN** cada passo termina sem erro
- **AND** o esquema final é igual ao da primeira aplicação

#### Scenario: Banco mantém o catálogo anteriormente aplicado
- **WHEN** o banco tem a versão `0001` aplicada e recebe as novas migrações por timestamp
- **THEN** a versão `0001` permanece aplicada e as categorias cadastradas conservam seus dados

#### Scenario: Migrações independentes chegam em ordem diferente da criação
- **WHEN** o banco já aplicou uma migração de timestamp mais recente e o binário recebe outra anterior e independente
- **THEN** `/api/readyz` responde 503 enquanto a anterior estiver pendente
- **AND** `api migrate up` aplica a anterior sem repetir a mais recente, e `/api/readyz` volta a responder 200

### Requirement: Migração idempotente
Rodar o comando `up` quando o banco já está na versão mais recente SHALL ser uma operação sem efeito e sem erro.

#### Scenario: Segunda execução do up
- **WHEN** o comando `up` roda duas vezes seguidas
- **THEN** a segunda execução termina com sucesso sem aplicar nada
- **AND** os dados existentes permanecem iguais

### Requirement: Comando de migração da API
A API SHALL oferecer um comando de linha de comando para aplicar (`up`), reverter a última (`down`) e listar (`status`) as migrações, usando a mesma `DATABASE_URL` do servidor. O servidor MUST NOT aplicar migrações sozinho ao subir.

#### Scenario: Status lista as migrações
- **WHEN** o comando `status` roda num banco com parte das migrações aplicadas
- **THEN** a saída lista cada migração com a indicação de aplicada ou pendente

#### Scenario: Servidor não migra ao subir
- **WHEN** o servidor sobe contra um banco vazio
- **THEN** nenhuma tabela da aplicação é criada
- **AND** `GET /api/readyz` responde 503

### Requirement: Catálogo das 4 categorias
O banco SHALL conter, após as migrações, exatamente 4 categorias com estes identificadores e nomes: `masc_comp` "Masculino Competição", `masc_base` "Masculino Base", `fem_comp` "Feminino Competição" e `fem_base` "Feminino Base". Cada categoria MUST registrar o naipe (`gender`: `male`/`female`), o nível (`level`: `competition`/`base`) e a ordem de exibição, nesta ordem: `masc_comp`, `masc_base`, `fem_comp`, `fem_base`.

#### Scenario: Categorias presentes após migrar
- **WHEN** as migrações são aplicadas num banco vazio
- **THEN** a tabela de categorias tem 4 linhas com os identificadores, nomes, naipes e níveis acima
- **AND** ordenadas pela ordem de exibição, saem `masc_comp`, `masc_base`, `fem_comp`, `fem_base`

#### Scenario: Identificador de categoria é único
- **WHEN** alguém tenta inserir outra categoria com o identificador `masc_comp`
- **THEN** o banco rejeita a inserção

#### Scenario: Naipe e nível restritos
- **WHEN** alguém tenta inserir uma categoria com `level` igual a `juvenil`
- **THEN** o banco rejeita a inserção

### Requirement: Datas e horas em UTC
Toda coluna de data e hora com instante SHALL usar tipo com fuso (`timestamptz`), e a conexão da API MUST operar em UTC. A conversão para `America/Sao_Paulo` acontece só na exibição.

#### Scenario: Sessão da conexão em UTC
- **WHEN** a API abre uma conexão com o banco
- **THEN** `SHOW timezone` nessa conexão retorna `UTC`

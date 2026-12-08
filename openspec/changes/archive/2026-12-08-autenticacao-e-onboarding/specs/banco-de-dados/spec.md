# Spec Delta

## MODIFIED Requirements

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

Orquestrador: Codex · Revisor: Gemini

# Proposal

## Why

A fundação já serve a PWA e a API. O Siena precisa identificar o atleta, validar seu cadastro e confirmar sua categoria antes de liberar o acesso às áreas do clube.

## What Changes

- Entregar boas-vindas, login por e-mail ou telefone (WhatsApp) com senha, login com Google e cadastro em quatro etapas. A senha exige pelo menos nove caracteres, uma letra maiúscula, um número e um símbolo.
- Limitar o login por senha a dez falhas por conta em quinze minutos, com pausa inicial de um minuto e espera progressiva de até quinze minutos. A recuperação de senha em A20 será assistida pelo `admin`, sem envio automático por e-mail ou WhatsApp.
- Direcionar atletas `pending_approval` a A06, com os atalhos “Errei minha categoria · editar” e “Sair da conta”. Encaminhar atletas ativos a `/inicio`, destino do Change 3.
- Proteger as rotas administrativas e as operações da API por papel. O `admin` faz a triagem em B02, recupera senhas e é o único que pode liberar contas recusadas. `coach` é um papel separado, sem acesso ao B02 neste change. O primeiro `admin` é criado por seed.
- Adotar timestamps do goose nas novas migrações e manter `0001_categories.sql` com sua versão original.

## Capabilities

### New Capabilities

- `autenticacao` — credenciais, autenticação Google, sessão, controle de acesso e recuperação assistida.
- `onboarding-atleta` — entrada A01, cadastro A03–A06 e acesso de acordo com o status do atleta.
- `gestao-de-cadastros` — fila B02, decisões sobre cadastros, liberação de contas recusadas e seed do primeiro administrador.

### Modified Capabilities

- `app-shell-pwa` — a página provisória em `/` dá lugar à entrada A01, definida em `onboarding-atleta`.
- `banco-de-dados` — timestamp como versão das novas migrações, com compatibilidade com o catálogo existente.

## Impact

- API Go em `api/`, incluindo roteamento HTTP, autenticação, autorização e persistência PostgreSQL de contas, sessões e decisões de cadastro. O Next continua encaminhando `/api/*` pela mesma origem.
- Rotas Next em `web/app/`, com reaproveitamento de `Botao`, `Card`, `BottomSheet`, `Toast` e `BarraInferior` em `web/components/ui/`.
- Referência visual local em `screens/` — [A01](../../../../screens/a01-boas-vindas/BoasVindas.html), [A02](../../../../screens/a02-login/Login.html), [A03](../../../../screens/a03-cadastro-acesso/CadastroAcesso.html), [A04](../../../../screens/a04-cadastro-dados/CadastroDados.html), [A05](../../../../screens/a05-cadastro-categoria/CadastroCategoria.html), [A06](../../../../screens/a06-cadastro-analise/CadastroAnalise.html), [A20](../../../../screens/a20-recuperar-senha/RecuperarSenha.html) e [B02](../../../../screens/b02-admin-cadastros/AdminCadastros.html). O design detalha os ajustes de conteúdo necessários para as regras aprovadas.

## Out of Scope

- Home A07/A08 e demais entregas dos Changes 3 a 7. O Change 2 define apenas o redirecionamento pós-aprovação para `/inicio`.
- Web Push, incluindo ativação em A06 e mensagem de boas-vindas na aprovação. O envio nasce no Change 4.
- Mensagens automáticas por e-mail ou WhatsApp, contratação de provedor e hospedagem.

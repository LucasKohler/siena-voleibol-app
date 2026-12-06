# Siena App: Web App PWA (Atleta + Painel do Técnico/Admin)

> **Projeto 1 de 2** do ecossistema digital do A.E. Siena Voleibol. Tem deploy próprio, independente da Landing Page.
> O projeto irmão é o `siena-landing` (Landing Page pública + CMS). Os dois compartilham só a identidade visual (Siena Design System v1.1), não código, backend nem deploy.
>
> Este documento é o guia mestre de produto e engenharia do app. Foi separado de `arquitetura-fluxos-siena.md` e usa como referência visual a exportação do Google Stitch que está em `screens/`.

---

## 1. O que é

Aplicativo Web (PWA, mobile-first 390pt) acessado pelo navegador, sem loja, com atalho na tela inicial no Android e no iOS. Ele tem duas visões dentro do mesmo app:

1. **Visão do Atleta (`A01`–`A22`)**: onboarding com aprovação por categoria, confirmação de presença em treinos, justificativa de ausência, disponibilidade e lista de convocação para ligas, mensalidades e cotas via PIX com envio de comprovante, agenda de competições e aniversários, diretório do clube, perfil e notificações.
2. **Painel do Técnico/Admin (`B01`–`B08`)**: acesso pelo perfil `admin`/`coach`, com a mesma identidade visual e um **seletor fixo de 4 categorias** no topo (`Masculino Competição`, `Masculino Base`, `Feminino Competição`, `Feminino Base`) com **badges de pendência** em tempo real. O admin aprova atletas (`B02`), gerencia treinos e presença (`B03`), lança etapas de liga (`B04`), monta e publica convocações (`B05`), audita comprovantes PIX e lança cobranças (`B06`, `B07`) e cria eventos na agenda (`B08`).

**Fora deste projeto:** Landing Page pública (LP01–LP05: landing, CMS e login do CMS). Estão no `siena-landing`.

### Stack (decidida)
- **Front-end:** Next.js com React e TypeScript. É o PWA das telas `A01`–`A22` e `B01`–`B08`, usando `tailwind.config.js` e `styles/siena-motion.css`.
- **Back-end:** Go (Golang). É a API do app: autenticação e RBAC, categorias, treinos e presença, ligas e convocações, cobranças e comprovantes PIX, agenda, Web Push e jobs de lembrete.
- **Ainda em aberto:** banco de dados, storage dos comprovantes, hospedagem e domínios.

---

## 2. Estrutura do projeto

```text
siena-app/
├── PLANEJAMENTO.md                  ← este documento
├── tailwind.config.js               ← config consolidada do Siena Design System (entregue pelo Stitch)
├── styles/
│   └── siena-motion.css             ← camada de motion (entregue pelo Stitch)
├── assets/
│   └── images/escudo_ae_siena.png   ← escudo do clube (150×150)
├── docs/
│   ├── DESIGN.md                    ← Siena Design System v1.1 (cópia; o original é compartilhado com o siena-landing)
│   ├── revisao-ux-app.md            ← revisão de UX, jornada e motion do app (Stitch)
│   └── jornada-usuario-ecossistema.html  ← mapa visual da jornada (cobre app e landing; ver só a parte App/Admin)
└── screens/                         ← referência visual exportada do Stitch (30 telas)
    ├── a01-boas-vindas/BoasVindas.html
    ├── …
    └── b08-admin-evento/AdminEvento.html
```

As pastas de `screens/` seguem o padrão de nomes que as próprias telas usam nos links (`../a02-login/Login.html`). Por isso a navegação entre telas funciona ao abrir os HTML localmente.

### Sobre os arquivos exportados (o que o Stitch entregou e o que não entregou)
- Cada tela é um HTML autocontido: Tailwind via CDN (`cdn.tailwindcss.com`), fontes Google (Plus Jakarta Sans e Material Symbols) e **imagens embutidas em base64** (por isso várias telas têm cerca de 800 KB).
- A **config do Tailwind** vem embutida em cada tela, com pequenas variações. O Stitch entregou depois a versão consolidada em `tailwind.config.js`, que é **a fonte oficial**. Ela funciona tanto no Tailwind CDN quanto como `module.exports` num build.
- A **camada de motion** vem embutida em cada tela, e a versão oficial está em `styles/siena-motion.css`. Ela cobre todas as classes `siena-*` usadas nas telas. O cabeçalho do arquivo diz "v1.2", mas o design system é a v1.1; é só o rótulo.
- **Escudo:** `assets/images/escudo_ae_siena.png` tem só 150×150. Serve na interface, mas os **ícones do PWA** (192×192 e 512×512) e a splash precisam de uma versão do escudo em alta resolução ou vetor (SVG).
- **Ainda não veio:** o protótipo navegável `html/PrototipoSiena.html`. Não faz falta, porque as telas de `screens/` já se linkam entre si.

---

## 3. Design System, tokens e motion

Referência completa em `docs/DESIGN.md`. Resumo:

- **Paleta principal:**
  - Fundo base: `Osso` (`#F7F3EF` / `bg-surface`)
  - Cards e superfícies elevadas: `Branco` (`#FFFFFF` / `bg-surface-container`) com borda 1pt `Linha` (`#ECE5E0` / `border-outline`)
  - Superfície secundária: `#F1ECE7` (`bg-surface-container-low`)
  - Cards de destaque / header escuro: `Noite` (`#1A1311` / `bg-noite`)
  - Ação primária, navegação ativa e alerta crítico: `Carmim 600` (`#B3122E`) e `Carmim 800` (`#8C0D23`)
  - Texto principal: `Tinta 900` (`#16110F` / `text-on-surface`)
  - Texto auxiliar (WCAG AA sobre Osso): `Pedra 500` (`#6B625D` / `text-on-surface-variant`)
  - Semânticos (sempre par sólido + suave + ícone/rótulo): `sucesso`/`sucesso-suave`, `atencao`/`atencao-suave`, `info`/`info-suave`, `ouro`/`ouro-suave`.
- **Tipografia:** `Plus Jakarta Sans` (pesos 500, 600, 700 e 800). Usar `tabular-nums` em valores monetários (`R$ 140,00`), datas, horários, porcentagens e contadores.
- **Grid e toque:** base de 4pt (`space-1` = 4px até `space-10` = 40px); área mínima de toque de `44×44px` em todos os botões, pills e links interativos; barra inferior `sticky` com `backdrop-blur`, sem sobrepor o último card.
- **Motion:** `micro` (`120ms ease-out`), `padrao` (`220ms cubic-bezier(.2,.8,.2,1)`), `enfase` (`320ms`), `sheet-spring` (`380ms cubic-bezier(.18,.89,.32,1.12)`). Animar apenas `transform`, `opacity` e `color`, e respeitar `@media (prefers-reduced-motion: reduce)`.

---

## 4. Inventário de telas

### 4.1 Atleta (`A01`–`A22`)

| Código | Tela | Arquivo | Função principal |
| :--- | :--- | :--- | :--- |
| **A01** | Boas-vindas | `screens/a01-boas-vindas/BoasVindas.html` | Entrada do app com escudo e slogan; leva ao Login (`A02`) ou ao Cadastro (`A03`). |
| **A02** | Login | `screens/a02-login/Login.html` | Login por WhatsApp/e-mail + senha, login com Google e link para `A20`. |
| **A03** | Cadastro · Acesso | `screens/a03-cadastro-acesso/CadastroAcesso.html` | Etapa 1/4: WhatsApp/e-mail e criação de senha com indicador de força (ou OAuth Google). |
| **A04** | Cadastro · Dados | `screens/a04-cadastro-dados/CadastroDados.html` | Etapa 2/4: nome completo, data de nascimento (alimenta aniversários), posição principal/secundária e número da camisa. |
| **A05** | Cadastro · Categoria | `screens/a05-cadastro-categoria/CadastroCategoria.html` | Etapa 3/4: escolha da categoria (Masc/Fem · Competição ou Base), com explicação do impacto no app. |
| **A06** | Cadastro · Em Análise | `screens/a06-cadastro-analise/CadastroAnalise.html` | Etapa 4/4 (aguardando o admin em `B02`): resumo da categoria, ativar push, **"Errei minha categoria · editar"** (`A05`) e **"Sair da conta"** (`A01`). |
| **A07** | Início · Competição | `screens/a07-inicio-competicao/InicioCompeticao.html` | Home do atleta de Competição: banner de cobrança pendente, próximo treino (1 toque `Eu vou` / `Não vou`), etapa de liga aberta e atalho para `O Clube`. |
| **A08** | Início · Base | `screens/a08-inicio-base/InicioBase.html` | Home do atleta de Base Adulta: status em dia, próximo treino dominical, avisos e atalhos filtrados para Base. |
| **A09** | Agenda · Competições | `screens/a09-agenda-competicoes/AgendaCompeticoes.html` | Calendário de jogos, etapas das ligas, amistosos e eventos oficiais da categoria. |
| **A10** | Agenda · Aniversários | `screens/a10-agenda-aniversarios/AgendaAniversarios.html` | Aniversariantes do mês no elenco, a partir da data de nascimento de `A04`. |
| **A11** | Cobranças | `screens/a11-cobrancas/Cobrancas.html` | Mensalidades e cotas (`Em aberto`, `Comprovante em análise`, `Pago`), com abertura do sheet PIX (`A12`). |
| **A12** | Pagar com PIX | `screens/a12-cobrancas-pix/CobrancasPix.html` | Bottom sheet com QR Code, `Copiar código PIX` (toast + morph para check) e `Já paguei · enviar comprovante`. |
| **A13** | Treino · Presença | `screens/a13-treino-presenca/TreinoPresenca.html` | Detalhes do próximo treino, barra de frequência, confirmação em 1 toque (`Eu vou` → `Confirmado` + toast `Alterar`) e lista de confirmados. |
| **A14** | Treino · Ausência | `screens/a14-treino-ausencia/TreinoAusencia.html` | Aberto ao tocar em `Não vou`: motivo rápido (Trabalho, Saúde, Viagem, Outro) + observação opcional. |
| **A15** | Convocações · Disponibilidade | `screens/a15-convocacoes-disponibilidade/ConvocacoesDisponibilidade.html` | Etapa aberta: prazo de encerramento em destaque e escolha `Posso ir` / `Não posso`. |
| **A16** | Convocações · Lista Publicada | `screens/a16-convocacoes-lista/ConvocacoesLista.html` | Lista oficial publicada pelo admin (`B05`), agrupada por posição (Levantadores, Ponteiros, Centrais, Opostos, Líberos) + local/horário. |
| **A17** | Convocações · Em Breve | `screens/a17-convocacoes-breve/ConvocacoesBreve.html` | Estado vazio depois do envio da disponibilidade, com a data exata de publicação da lista. |
| **A18** | O Clube · Membros | `screens/a18-o-clube-membros/OClubeMembros.html` | Diretório do elenco e da comissão técnica, com busca e filtro por posição. |
| **A19** | O Clube · Perfil do Membro | `screens/a19-o-clube-perfil/OClubePerfil.html` | Ficha pública do atleta/técnico: posição, número da camisa, categoria e presença/histórico. |
| **A20** | Recuperar Senha | `screens/a20-recuperar-senha/RecuperarSenha.html` | Redefinição de senha via WhatsApp/e-mail, com retorno para `A02`. |
| **A21** | Notificações | `screens/a21-notificacoes/Notificacoes.html` | Central de alertas (lembretes de treino 24h/3h, cobranças, convocação publicada, aprovação de cadastro). |
| **A22** | Meu Perfil | `screens/a22-meu-perfil/MeuPerfil.html` | Edição de dados pessoais, posição, número da camisa, preferências de push e logout. |

### 4.2 Admin / Técnico (`B01`–`B08`)

| Código | Tela | Arquivo | Função principal |
| :--- | :--- | :--- | :--- |
| **B01** | Admin Painel | `screens/b01-admin-painel/AdminPainel.html` | Cockpit do técnico/diretoria: seletor de 4 categorias + badges de pendência + atalhos para B02–B08. |
| **B02** | Aprovar Cadastros | `screens/b02-admin-cadastros/AdminCadastros.html` | Fila de atletas em `A06`: aprovar, ajustar categoria ou recusar. |
| **B03** | Treinos e Presença | `screens/b03-admin-treinos/AdminTreinos.html` | Criar/editar treinos; ver confirmados, ausentes com justificativa (`A14`) e pendentes; disparar lembrete. |
| **B04** | Lançar Etapa da Liga | `screens/b04-admin-etapa/AdminEtapa.html` | Cadastrar etapa/jogo de liga, local, data e prazo-limite da disponibilidade (`A15`). |
| **B05** | Montar Convocação | `screens/b05-admin-convocacao/AdminConvocacao.html` | Selecionar atletas disponíveis por posição com contador de vagas e `Publicar` (libera `A16` + push). |
| **B06** | Financeiro Admin | `screens/b06-admin-financeiro/AdminFinanceiro.html` | Visão de adimplência, fila de `Comprovante em análise` com `Confirmar PIX` e acesso a `B07`. |
| **B07** | Nova Cobrança | `screens/b07-admin-cobranca/AdminCobranca.html` | Criar cobrança (mensalidade, taxa de liga, uniforme) para a categoria ou atletas específicos, com prévia do valor/PIX. |
| **B08** | Novo Evento na Agenda | `screens/b08-admin-evento/AdminEvento.html` | Publicar jogo, amistoso, seletiva ou confraternização na Agenda (`A09`). |

---

## 5. Fluxos e regras de negócio

### Fluxo 1: Entrada, autenticação e onboarding com aprovação (`A01`–`A06`, `A20`, `B02`)
1. Usuário não autenticado começa em **A01** e escolhe **Entrar (`A02`)** ou **Criar conta (`A03`)**.
2. Em **A02**, entra com telefone/e-mail + senha ou **Google OAuth**. Se esqueceu a senha, vai para **A20** e volta para `A02`.
3. Cadastro (**A03 → A04 → A05**):
   - **A03:** credenciais de acesso (ou preenchimento automático via Google), com validação da força da senha em tempo real.
   - **A04:** dados pessoais (`nome`, `data de nascimento`, `posição principal`, `número da camisa`).
   - **A05:** seleção obrigatória de **1 categoria** (`Masculino Competição`, `Masculino Base`, `Feminino Competição`, `Feminino Base`).
4. Ao concluir **A05**, a conta fica com status `pending_approval` e abre **A06**:
   - O atleta **não acessa** Home, Treinos nem Cobranças enquanto estiver `pending_approval`.
   - **Regra anti-beco sem saída:** `A06` oferece *"Errei minha categoria · editar"* (volta a `A05`) e *"Sair da conta"* (volta a `A01`), além do botão para ativar notificações push.
5. Em **B02**, o admin recebe badge de pendência e pode:
   - **Aprovar**: status passa a `active`, dispara push de boas-vindas e libera `A07` ou `A08` conforme a categoria;
   - **Reclassificar a categoria** antes de aprovar;
   - **Recusar**, com motivo opcional.

### Fluxo 2: Home por categoria e diretório do clube (`A07`, `A08`, `A18`, `A19`, `A21`, `A22`)
- **Filtragem global:** toda a experiência do atleta (`Início`, `Agenda`, `Treino`, `Convocações`, `Cobranças`) é **filtrada pela categoria aprovada** (`Competição` → `A07`; `Base` → `A08`).
- **O Clube (`A18` → `A19`):** o escudo do Siena no canto superior direito do cabeçalho (área de toque `44×44px`) abre o diretório (`A18`). Tocar em um membro abre `A19`.
- **Notificações (`A21`) e Meu Perfil (`A22`):** acessíveis pelo topo e pelos atalhos da Home.

### Fluxo 3: Rotina semanal de treinos e presença (`B03` → push → `A07/A08` / `A13` → `A14` → `B03`)
1. O admin cria ou agenda o treino em **B03** (categoria, data, horário, ginásio, por exemplo Coelhão ou Ginásio Municipal).
2. O sistema dispara push **24h antes** e reforço **3h antes** para os atletas da categoria ainda com status `pendente`.
3. Na Home (`A07`/`A08`) ou na aba Treino (`A13`):
   - **Eu vou** confirma a presença em **1 toque**: o botão vira `Confirmado` com check animado e aparece um toast com **Alterar** para desfazer.
   - **Não vou** abre **A14**, que exige um motivo (`Trabalho`, `Saúde/Lesão`, `Viagem`, `Outro`) + observação opcional antes de registrar a ausência.
4. Em **B03**, o admin acompanha em tempo real os contadores `Confirmados / Ausentes / Pendentes` e lê as justificativas.

### Fluxo 4: Ligas, disponibilidade e convocação (`B04` → `A15` → `B05` → `A16` / `A17`)
1. O admin cadastra a etapa/jogo em **B04**: liga, local, data, horário e **prazo de encerramento da disponibilidade**.
2. O sistema notifica os atletas da categoria e libera **A15**.
3. O atleta responde `Posso ir` ou `Não posso` até o prazo-limite.
   - Depois de responder `Posso ir`, e enquanto a lista não é publicada, a tela passa para **A17 (Em Breve)** com a data prevista de publicação.
4. O admin abre **B05**, vê só os atletas disponíveis agrupados por posição com contador de vagas, seleciona os convocados e clica em **Publicar (N)**.
5. Ao publicar, todos os atletas da categoria passam a ver **A16 (Lista Publicada)**, agrupada por posição + endereço/horário do jogo, e os convocados recebem push.

### Fluxo 5: Financeiro, cobranças e PIX (`B07` → `A07/A08` → `A11` → `A12` → `B06`)
> **Decisão (PIX fixo + conferência manual):** o clube usa **um único código PIX copia-e-cola fixo** para todas as cobranças. Não há geração de código por cobrança nem integração com provedor de pagamento. Quem confirma o pagamento é o admin, conferindo cada comprovante manualmente.

1. O admin cria a cobrança em **B07**: título, valor, vencimento e destinatários (categoria inteira ou atletas selecionados). O código PIX não é digitado por cobrança: é sempre o código fixo do clube.
2. A Home (`A07`/`A08`) passa a mostrar o **banner de pendência financeira**, com acesso em 1 toque a **A11**.
3. Em **A11**, o atleta toca na cobrança `Em aberto` e abre o bottom sheet **A12**:
   - O sheet mostra **em destaque o valor da cobrança**, já que o código fixo é o mesmo para todas as cobranças.
   - **Copiar código PIX** copia o código fixo do clube, anima o ícone para check e mostra toast de confirmação.
   - **Já paguei · enviar comprovante** permite anexar imagem/PDF e muda **na hora** o status para o badge azul **`Comprovante em análise`**.
4. Em **B06**, a cobrança aparece na fila de comprovantes. O admin **abre cada comprovante, confere no extrato do banco, um a um**, e lança no sistema com **Confirmar PIX** (ou **Recusar**). Nada é confirmado automaticamente. Ao confirmar, o status vira **`Pago`** (verde) e o banner da Home some se não houver outras pendências.

### Fluxo 6: Agenda de competições e aniversários (`B08` → `A09` / `A10`)
- Eventos criados em **B08** alimentam **A09** por categoria.
- Datas de nascimento cadastradas em **A04** (editáveis em **A22**) alimentam **A10** com os aniversariantes do mês corrente.

---

## 6. Jornada ponta a ponta (Atleta ↔ Admin)

```text
[A01 Boas-vindas] ─▶ [A02 Login] ◀──────────────────── [A20 Recuperar Senha]
        │                 │
        ▼                 ▼ (autenticado)
[A03 Acesso ─▶ A04 Dados ─▶ A05 Categoria]
                                  │
                                  ▼
[B02 Aprovar Cadastros] ◀─(push)─ [A06 Em Análise (Editar Categoria / Sair)]
         │
         ▼ (aprovado: tudo filtrado pela categoria)
[A07 Início Competição / A08 Início Base] ──▶ [A21 Notificações] / [A22 Meu Perfil]
         │
         ├──▶ [A13 Treino] ──(Eu vou: 1 toque + toast Alterar)
         │         └──(Não vou)──▶ [A14 Justificar Ausência] ──▶ [B03 Admin Treinos]
         │
         ├──▶ [A11 Cobranças] ──▶ [A12 Sheet PIX] ──(Comprovante)──▶ [B06 Financeiro Admin]
         │         ▲                                                        │
         │         └──────────────────(nova cobrança)────────────────── [B07 Nova Cobrança]
         │
         ├──▶ [A15 Disponibilidade] ──▶ [A17 Em Breve] ──▶ [A16 Lista Publicada]
         │         ▲                                              ▲
         │    [B04 Lançar Etapa] ──────────────────────────▶ [B05 Montar Convocação]
         │
         ├──▶ [A09 Agenda Competições / A10 Aniversários] ◀── [B08 Novo Evento Admin]
         │
         └──▶ [A18 O Clube (Escudo no topo)] ──▶ [A19 Perfil do Membro]
```

---

## 7. Modelo de dados (backend do app)

- **`User / Athlete`:** `id`, `name`, `phone`, `email`, `passwordHash` / `googleId`, `birthDate`, `primaryPosition`, `secondaryPosition`, `jerseyNumber`, `categoryId`, `role` (`athlete` | `admin`), `status` (`pending_approval` | `active` | `rejected`), `pushSubscription`.
- **`Category`:** `id` (`masc_comp`, `masc_base`, `fem_comp`, `fem_base`), `name`.
- **`TrainingSession`:** `id`, `categoryId`, `title`, `dateTime`, `location`, `notes`, `reminder24hSent`, `reminder3hSent`.
- **`TrainingAttendance`:** `trainingId`, `athleteId`, `status` (`pending` | `going` | `absent`), `absenceReason`, `absenceNote`, `updatedAt`.
- **`LeagueStage`:** `id`, `categoryId`, `leagueName`, `stageTitle`, `dateTime`, `location`, `availabilityDeadline`, `status` (`open_availability` | `closed_waiting_list` | `published`).
- **`StageAvailability`:** `stageId`, `athleteId`, `available` (boolean), `updatedAt`.
- **`CallUp`:** `stageId`, `athleteId`, `positionGroup`, `publishedAt`.
- **`ClubSettings`:** `pixCopyPaste` (código PIX fixo do clube, usado em todas as cobranças), `updatedBy`, `updatedAt`.
- **`Charge`:** `id`, `categoryId`, `athleteId`, `title`, `amountCents`, `dueDate`, `status` (`open` | `receipt_under_review` | `paid` | `rejected`), `receiptUrl`, `reviewedBy`, `reviewedAt`.
- **`ClubEvent`:** `id`, `categoryId` (ou `all`), `title`, `type` (`game` | `friendly` | `tryout` | `social`), `dateTime`, `location`, `description`.

> `LandingCMSConfig` **não** pertence a este projeto: está no `siena-landing`.

---

## 8. Checklist técnico de implementação

1. **Autenticação e RBAC:** proteger as rotas `/admin/*` (`B01–B08`) para `role === 'admin'`. Bloquear as rotas principais do atleta enquanto `status === 'pending_approval'`, sempre redirecionando para `A06`.
2. **Isolamento por categoria:** todas as queries do atleta filtram por `user.categoryId`. No admin (`B01–B08`), manter a categoria selecionada sincronizada entre abas e mostrar os contadores de pendência (`pendingUsers + pendingReceipts`) por categoria.
3. **Upload e PIX:** copiar o código PIX fixo do clube (`ClubSettings.pixCopyPaste`), sem geração por cobrança e sem provedor de pagamento; upload do comprovante (imagem/PDF) para storage seguro. A transição `open → receipt_under_review` acontece no envio do comprovante; `receipt_under_review → paid` (ou `rejected`) só acontece pela ação manual do admin em `B06`, registrando `reviewedBy` e `reviewedAt`.
4. **Notificações (Web Push):** jobs agendados para os lembretes de treino (`-24h` e `-3h`, só para `status === 'pending'`) e disparos imediatos em: aprovação (`B02`), nova etapa (`B04`), lista publicada (`B05`) e nova cobrança (`B07`).
5. **PWA:** manifest, ícones e service worker para instalar na tela inicial (Android/iOS) e receber Web Push.
6. **Fidelidade visual:** usar `tailwind.config.js` e `styles/siena-motion.css` da raiz do projeto, em vez da config e do `<style>` embutidos em cada tela; manter `tabular-nums`, alvos de toque `>= 44px`, bottom sheets com `sheet-spring` e contraste AA.

---

## 9. Pontos em aberto (efeito da separação)

- **Design system duplicado:** `docs/DESIGN.md`, `tailwind.config.js` e `styles/siena-motion.css` são cópias; os mesmos arquivos estão no `siena-landing`. Qualquer mudança de token deve ser repetida nos dois projetos, ou o design system vira um pacote compartilhado no futuro.
- **Ligação com a landing:** a seção `#aplicativo` da landing mostra prints do app, mas o export não tem link da landing para o app. Se a landing ganhar um CTA "Abrir o app", a única dependência entre os projetos será a URL pública deste app.
- **Onde o admin edita o código PIX fixo:** nenhuma tela do export tem esse campo. Definir onde fica (por exemplo, um ajuste em `B06`).
- **Hospedagem e domínios:** ficam para depois.
- **Revisão UX:** `docs/revisao-ux-app.md` lista os ajustes que o Stitch diz já ter aplicado nas telas. Conferir durante a implementação.

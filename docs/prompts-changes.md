# Prompts das propostas (changes 2 a 7)

Prompts para o `/openspec-propose` de cada change que vem depois da `fundacao`.

## Como usar

- Uma sessão nova por proposta, com Opus, num worktree novo criado a partir do `main` atualizado.
- Só proponha um change depois que o anterior foi mergeado e arquivado: o arquivamento põe os specs em `openspec/specs/`, que cada prompt manda ler.
- A proposta do change N+1 pode ser escrita enquanto o change N está em implementação.
- Ordem:

| Quando | Implementação | Proposta em paralelo |
| :--- | :--- | :--- |
| Depois do merge do 1 | 2 | 3 |
| Depois do merge do 2 | 3 | 4 e 7 |
| Depois do merge do 3 | 4 ∥ 7 | 5 e 6 |
| Depois do merge do 4 | 5 ∥ 6 | — |

- O prompt 2 troca a numeração das migrações para timestamp: com 4 ∥ 7 e 5 ∥ 6, a numeração sequencial colide.

---

## Change 2: autenticacao-e-onboarding

```text
/openspec-propose
Projeto: siena-app (PWA do A.E. Siena Voleibol). Change 2 de 7: autenticacao-e-onboarding.
Pré-requisito: change fundacao mergeado e arquivado.
Leia antes: openspec/specs/ (api-plataforma, banco-de-dados, design-system-web, app-shell-pwa), o design arquivado da fundacao (openspec/changes/archive/*fundacao*/design.md, em especial D3, D4, D6 e D8), PLANEJAMENTO.md seções 4, 5 (Fluxo 1), 7 (User/Athlete) e 8 (item 1), e as telas screens/a01 a a06, a20 e b02.

Escopo: A01–A06, A20 e B02.
- Cadastro em 4 etapas (acesso, dados, categoria, em análise) e login por e-mail ou WhatsApp + senha, e com Google.
- Recuperação de senha, status pending_approval, e aprovar/reclassificar/recusar no B02.
- RBAC em /admin/* e bloqueio das rotas do atleta enquanto pending_approval (sempre redirecionando para A06).
- Regra anti-beco sem saída do A06: "Errei minha categoria · editar" e "Sair da conta".

Decisões já tomadas (design D4 da fundação):
- Sessão com alexedwards/scs e store no PostgreSQL, cookie siena_sessao (HttpOnly, SameSite=Lax), CSRF por SameSite + checagem de Origin.
- Senha com argon2id; Google com golang.org/x/oauth2 + validação do ID token.
- A API fica atrás do proxy /api/* do Next.
- Use os componentes base existentes (Botao, Card, BottomSheet, Toast, BarraInferior).

Ajuste de convenção neste change: a partir dele, migrações versionadas por timestamp (padrão do goose), mantendo a 0001_categories. Os changes 4∥7 e 5∥6 vão rodar em paralelo, e a numeração sequencial colide. Atualize a convenção no design.

Auth é área sensível: nas tasks, um par por regra (um worker escreve os testes a partir dos cenários, outro implementa sem tocar neles).

Não assuma o que está em aberto. Antes de fechar, me pergunte sobre:
- o provedor de e-mail (recuperação e avisos);
- se a recuperação por WhatsApp entra agora (exige provedor pago) ou só por e-mail;
- se login por WhatsApp é telefone + senha ou código por mensagem;
- como nasce o primeiro admin (seed, comando da API ou outro);
- se existe o papel coach separado de admin (o PLANEJAMENTO cita os dois, o modelo só tem admin);
- o que acontece com a conta recusada;
- a política de senha do A03 (quais critérios são obrigatórios);
- limite de tentativas de login.
Registre também que o push de boas-vindas na aprovação fica para o change 4 (lá nasce o Web Push).

Fora de escopo:
- Home A07/A08: depois de aprovar, redireciona para /inicio, que o change 3 implementa.
- Push (change 4).
- Changes 3 a 7.
- Hospedagem.
```

## Change 3: inicio-e-clube

```text
/openspec-propose
Projeto: siena-app (PWA do A.E. Siena Voleibol). Change 3 de 7: inicio-e-clube.
Pré-requisito: autenticacao-e-onboarding mergeado e arquivado.
Leia antes: openspec/specs/ (todos), os designs arquivados de fundacao e autenticacao-e-onboarding, PLANEJAMENTO.md seções 4, 5 (Fluxo 2) e 8 (item 2), docs/revisao-ux-app.md, e as telas screens/a07, a08, a18, a19, a21, a22 e b01.

Escopo: A07, A08, A18, A19, A21, A22 e B01.
- Filtro global por categoria: toda consulta do atleta filtra por user.categoryId.
- Seletor fixo das 4 categorias no admin, com badges de pendência e a categoria sincronizada entre abas.
- Navegação real da BarraInferior (atleta e admin).
- Escudo no topo abrindo O Clube (A18 → A19).
- Central de notificações (A21) e Meu Perfil (A22) com edição de dados e logout.

O que este change define para os próximos:
- O contrato da Home: como os changes 4 (próximo treino), 5 (etapa aberta), 6 (banner de cobrança) e 7 (agenda) encaixam seus cards na A07/A08.
- O modelo de notificações que esses changes vão alimentar.
- O contrato dos badges do B01: aqui conta só cadastros pendentes, e o change 6 soma os comprovantes.

Não assuma o que está em aberto. Antes de fechar, me pergunte sobre:
- o que a Home mostra nos cards cujos dados ainda não existem (esconder ou estado vazio);
- quais campos do membro são públicos no A19 (telefone, data de nascimento; LGPD);
- como a comissão técnica aparece no diretório;
- o que o A19 mostra de presença/histórico antes do change 4;
- se as preferências de push do A22 entram aqui ou no change 4;
- quais tipos de notificação o A21 mostra já neste change.

Fora de escopo:
- Treinos e push (4), ligas (5), financeiro (6) e agenda (7), além dos cards da Home que dependem deles.
```

## Change 4: treinos-e-presenca

```text
/openspec-propose
Projeto: siena-app (PWA do A.E. Siena Voleibol). Change 4 de 7: treinos-e-presenca.
Pré-requisito: inicio-e-clube mergeado e arquivado. Este change pode ser implementado em paralelo com o change 7 (agenda); por isso, migrações por timestamp.
Leia antes: openspec/specs/ (todos), os designs arquivados dos changes anteriores (em especial o app-shell-pwa e o sw.js da fundação, o contrato da Home e o modelo de notificações do change 3), PLANEJAMENTO.md seções 5 (Fluxo 3), 7 (TrainingSession, TrainingAttendance) e 8 (item 4), e as telas screens/a13, a14 e b03.

Escopo: A13, A14 e B03.
- Presença: "Eu vou" em 1 toque, com toast "Alterar"; "Não vou" abre a justificativa com motivo obrigatório; o B03 mostra os contadores confirmados/ausentes/pendentes e as justificativas.
- Card do próximo treino na Home, pelo contrato do change 3.
- Infraestrutura de Web Push:
  - chaves VAPID, inscrições por dispositivo, opt-in (botão do A06 e preferências do A22);
  - handlers push e notificationclick no service worker;
  - o limite do iOS (só PWA instalado, 16.4+).
- Lembretes de treino -24h e -3h só para quem está com status pending, sem disparo duplicado (reminder24hSent/reminder3hSent), no fuso America/Sao_Paulo.
- O push de boas-vindas na aprovação, que ficou pendente no change 2.

Não assuma o que está em aberto. Antes de fechar, me pergunte sobre:
- como rodar os jobs agendados (goroutine na API com trava no banco, cron externo ou outro);
- se treinos se repetem toda semana (recorrência) ou são criados um a um;
- como calcular a barra de frequência do A13 (período e fórmula);
- o lembrete manual do B03 (para quem e com que limite);
- até quando o atleta pode mudar a resposta;
- quem vê a lista de confirmados.

Fora de escopo:
- Pushes de etapa e convocação (5) e de cobrança (6): eles só usam a infraestrutura criada aqui.
- Agenda (7) e financeiro (6).
```

## Change 5: ligas-e-convocacao

```text
/openspec-propose
Projeto: siena-app (PWA do A.E. Siena Voleibol). Change 5 de 7: ligas-e-convocacao.
Pré-requisito: treinos-e-presenca mergeado e arquivado (usa a infraestrutura de Web Push). Pode ser implementado em paralelo com o change 6; migrações por timestamp.
Leia antes: openspec/specs/ (todos), os designs arquivados (contrato da Home e notificações do change 3, Web Push e jobs do change 4), PLANEJAMENTO.md seções 5 (Fluxo 4) e 7 (LeagueStage, StageAvailability, CallUp), e as telas screens/a15, a16, a17, b04 e b05.

Escopo: A15, A16, A17, B04 e B05.
- Etapa: o admin lança liga, local, data/hora e prazo da disponibilidade.
- Push "etapa aberta" para a categoria.
- Disponibilidade "Posso ir"/"Não posso" até o prazo; depois de responder, o estado "Em breve" (A17).
- Montagem da convocação: só os disponíveis, agrupados por posição, com contador de vagas e "Publicar (N)".
- Lista publicada (A16) para a categoria inteira e push para os convocados.
- Card da etapa aberta na Home.
- Status da etapa: open_availability → closed_waiting_list → published.

Não assuma o que está em aberto. Antes de fechar, me pergunte sobre:
- se o fim do prazo muda o status sozinho (job) ou só quando o admin abre o B05;
- se o atleta pode mudar a resposta antes do prazo;
- se as vagas por posição são configuráveis e onde;
- como a posição do atleta vira o grupo da lista (levantador, ponteiro, central, oposto, líbero);
- de onde sai a "data prevista de publicação" do A17;
- se dá para editar ou despublicar a lista depois de publicada;
- quem é avisado se a etapa mudar ou for cancelada.

Fora de escopo:
- A agenda A09 mostrando etapas (change 7: registre o contrato que ele vai consumir).
- Financeiro (6), como a taxa de liga: ela é uma cobrança comum do change 6.
```

## Change 6: financeiro-pix

```text
/openspec-propose
Projeto: siena-app (PWA do A.E. Siena Voleibol). Change 6 de 7: financeiro-pix.
Pré-requisito: treinos-e-presenca mergeado e arquivado (usa Web Push). Pode ser implementado em paralelo com o change 5; migrações por timestamp.
Leia antes: openspec/specs/ (todos), o design arquivado da fundacao (D5: storage S3 compatível, bucket privado comprovantes, SeaweedFS local na porta 8333, variáveis S3_*), os contratos da Home e dos badges do B01 (change 3) e o Web Push (change 4), PLANEJAMENTO.md seções 5 (Fluxo 5), 7 (ClubSettings, Charge) e 8 (item 3), e as telas screens/a11, a12, b06 e b07.

Decisão já tomada: um único código PIX copia-e-cola fixo do clube (ClubSettings.pixCopyPaste) para todas as cobranças, sem geração por cobrança e sem provedor de pagamento. O admin confere cada comprovante no extrato e confirma à mão; nada é confirmado automaticamente.

Escopo: A11, A12, B06 e B07.
- Criação da cobrança para a categoria ou para atletas escolhidos, com push "nova cobrança".
- Banner de pendência na Home e lista de cobranças.
- Sheet PIX com o valor em destaque e "Copiar código PIX" (toast + morph para check).
- Upload do comprovante (imagem/PDF) para o S3, mudando na hora para receipt_under_review.
- Fila do B06 com "Confirmar PIX"/"Recusar", registrando reviewedBy/reviewedAt.
- O B01 passa a somar os comprovantes pendentes nos badges.
- O cliente S3 da API: escolha entre minio-go e aws-sdk-go-v2 no design.

Dinheiro e comprovante são área sensível: um par de tasks por regra (testes a partir dos cenários, depois a implementação sem tocar neles). As transições de status só acontecem pelas ações previstas.

Não assuma o que está em aberto. Antes de fechar, me pergunte sobre:
- onde o admin edita o código PIX fixo (nenhuma tela tem esse campo);
- se o QR Code do A12 é gerado a partir do copia-e-cola e por qual biblioteca;
- tipos, tamanho máximo e tempo de guarda dos comprovantes (LGPD);
- quem pode ver o comprovante;
- se a cobrança recusada volta para "Em aberto" com novo envio;
- se existe status de atraso ou cancelamento de cobrança;
- se valores e vencimentos mudam depois de criados.

Fora de escopo:
- Integração com banco ou provedor de pagamento.
- Conciliação automática.
- Ligas (5) e agenda (7).
```

## Change 7: agenda

```text
/openspec-propose
Projeto: siena-app (PWA do A.E. Siena Voleibol). Change 7 de 7: agenda.
Pré-requisito: inicio-e-clube mergeado e arquivado. Pode ser implementado em paralelo com o change 4 (treinos-e-presenca); migrações por timestamp.
Leia antes: openspec/specs/ (todos), os designs arquivados (contrato da Home e filtro por categoria do change 3), PLANEJAMENTO.md seções 5 (Fluxo 6) e 7 (ClubEvent; birthDate do User), e as telas screens/a09, a10 e b08.

Escopo: A09, A10 e B08.
- O admin publica jogo, amistoso, seletiva ou confraternização para uma categoria ou para todas.
- A09: calendário da categoria do atleta.
- A10: aniversariantes do mês a partir da data de nascimento.
- O card de agenda na Home, se o contrato do change 3 previr.

Não assuma o que está em aberto. Antes de fechar, me pergunte sobre:
- se a A09 já mostra as etapas de liga e os treinos (se o change 5 ainda não existir, como fica o contrato para ele plugar depois);
- se eventos são editáveis e canceláveis, e se o atleta é avisado;
- se B08 dispara push (o PLANEJAMENTO não prevê);
- o que a A10 mostra (dia e mês, sem ano nem idade? só do elenco da categoria ou do clube todo?; LGPD);
- se eventos têm recorrência.

Fora de escopo:
- Treinos e push (4), ligas (5) e financeiro (6).
- Integração com calendário externo (Google Calendar ou .ics).
```

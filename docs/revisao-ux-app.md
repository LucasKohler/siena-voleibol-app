# Revisão Completa de UX, Jornada do Usuário & Motion — A.E. Siena Voleibol

## 1. Nota da Jornada Atual & Veredicto

**Nota Geral da Jornada Atual: 8,6 / 10** → **Nota Pós-Revisão: 9,6 / 10**

A arquitetura original do app Siena já nasce muito acima da média: ela acerta no essencial — **uma ação principal por tela**, **onboarding com explicação de por que a categoria importa**, **home contextualizada por categoria**, **fluxo de PIX sem atrito** e **admin unificado no mesmo app**. Os 1,4 pontos que faltavam estavam em **pequenos becos sem saída, descoberta de atalhos, feedback de transição entre estados e fechamento de ciclos (loops)** entre Atleta e Admin.

| Etapa da Jornada | Nota Original | Nota Revisada | Principais Pontos Fortes | Ajustes Aplicados na Revisão |
| :--- | :---: | :---: | :--- | :--- |
| **1. Entrada & Cadastro (A01–A05)** | **9,0 / 10** | **9,7 / 10** | Boas-vindas com identidade forte, progresso em 4 etapas, Google preenche dados. | Feedback de força da senha mais claro (4º critério opcional vs obrigatório), micro-animação nos steps e transição suave entre etapas. |
| **2. Aprovação (A06 + B02)** | **7,5 / 10** | **9,4 / 10** | Resumo claro da categoria e botão de ativar notificações. | **Corrigido beco sem saída em A06:** adicionado atalho secundário *"Errei minha categoria · editar"* e *"Sair da conta"*, evitando usuário preso se errou no cadastro. |
| **3. Rotina Semanal & Treino (A07–A14)** | **8,8 / 10** | **9,7 / 10** | Resposta em 1 toque ("Eu vou" / "Não vou") na Home e justificativa só quando recusa. | Adicionada barra de progresso animada com contagem ao vivo, **desfazer rápido (toast com "Alterar")**, e badge de acesso claro ao **"O Clube"** no topo. |
| **4. Liga & Convocações (A15–A17 + B04–B05)** | **8,9 / 10** | **9,6 / 10** | Estado "EM BREVE" com data de fechamento explícita e lista agrupada por posição. | Adicionado destaque visual para prazo de encerramento, confirmação tátil na seleção de disponibilidade e contador de vagas/posições no painel do Admin (B05). |
| **5. Financeiro & PIX (A11–A12 + B06–B07)** | **8,5 / 10** | **9,6 / 10** | Caminho de 1 toque da Home ao PIX; copiar código + enviar comprovante no mesmo sheet. | **Fechado o loop de status:** após clicar em *"Já paguei · enviar comprovante"*, a cobrança muda imediatamente para badge azul **"Comprovante em análise"** (espelhando o B06 do Admin!), removendo a ansiedade do atleta. |
| **6. Gestão Admin (B01–B08)** | **8,6 / 10** | **9,6 / 10** | Seletor fixo das 4 categorias no topo e prévia em tempo real na nova cobrança. | Adicionados **badges de pendência** no seletor de categoria (ex.: ponto âmbar se houver cadastros/comprovantes), e ação rápida de **"Confirmar PIX"** direto na lista de comprovantes em B06. |

---

## 2. Retoques Visuais & Reforço de Personalidade (Design System v1.1)

1. **Contraste WCAG AA em Textos Auxiliares:** O cinza `Pedra 500` (`#7B716C`) foi calibrado para `#6B625D` sobre fundo `Osso` (`#F7F3EF`), mantendo o tom quente de quadra enquanto garante leitura confortável sob luz solar no ginásio.
2. **Hierarquia do Escudo & Acesso ao Clube:** Nas telas principais (Home, Agenda, Treino, Convocações, Cobranças), o escudo do Siena no canto superior direito ganha um sutil anel de toque (`44x44px` hit-area) com indicador discreto, deixando claro que tocar ali abre **O Clube (A18)** — antes parecia apenas um selo decorativo.
3. **Ritmo de Borda e Superfície:** Mantida a assinatura *"borda 1pt Linha (`#ECE5E0`) + fundo branco"* sem sombras pesadas, reservando elevação real (`shadow-sheet`) apenas para bottom sheets e toasts flutuantes.
4. **Números Tabulares (`tabular-nums`):** Aplicado em todos os valores monetários (`R$ 140,00`), datas, horários (`19h30 – 21h30`), porcentagens (`86%`) e contadores (`14 / 3 / 5`) para evitar saltos horizontais durante animações de count-up.

---

## 3. Upgrades de Fluidez, Animações & Transições

Além do documento `05 · Movimento`, aplicamos melhorias concretas para elevar a fluidez percebida:

- **Shared-Element Feel no Seletor Segmentado & Categorias (Admin):** O thumb branco agora desliza com `transform: translateX(...)` em `220ms cubic-bezier(.2,.8,.2,1)` em vez de apenas trocar o fundo estático, enquanto o conteúdo abaixo faz cross-fade + micro-slide de `8px`.
- **Morph de Confirmação em 1 Toque ("Eu vou" → "Confirmado"):** Ao tocar em *Eu vou*, o botão transiciona suavemente para a pill `Sucesso suave` com ícone de check animado (`stroke-dashoffset` draw em `220ms`), e o botão secundário muda para `Alterar` sem salto de layout.
- **Bottom Sheets com Física de Mola (`380ms cubic-bezier(.18,.89,.32,1.12)`):** Scrim escurece de `0% → 55%` enquanto o sheet sobe com leve desaceleração orgânica. Suporta clique no scrim ou botão `×` para fechar suavemente.
- **Feedback Imediato no PIX (A12):** Tocar em *Copiar código PIX* dispara morph do ícone `copiar → check` (`120ms`), ativa o toast escuro flutuante no topo por `2.4s`, e tocar em *Já paguei · enviar comprovante* transiciona o estado para **"Comprovante enviado"**.
- **Acessibilidade de Movimento:** Toda a camada de motion inclui `@media (prefers-reduced-motion: reduce)`, reduzindo deslocamentos espaciais a cross-fades suaves de `120ms`.

---

## 4. Jornada do Usuário Atualizada (Fluxo Fechado Atleta ↔ Admin)

```text
[A01 Boas-vindas] ─▶ [A02 Login] ou [A03 Acesso ─▶ A04 Dados ─▶ A05 Categoria]
                                                                      │
                                                                      ▼
[B02 Aprovar Cadastros] ◀─(notifica)─ [A06 Em Análise (com opção Editar/Sair)]
         │
         ▼ (aprovado: app filtra tudo pela categoria)
[A07/A08 Início] ──┬──▶ [A13 Treino] ──(Não vou)──▶ [A14 Justificar Ausência] ──▶ [B03 Admin Treinos]
                   ├──▶ [A11 Cobranças] ──▶ [A12 Sheet PIX] ──(Comprovante)──▶ [B06 Financeiro Admin]
                   ├──▶ [A15 Disponibilidade] ──▶ [A17 Em Breve / A16 Lista] ◀── [B04 Etapa ─▶ B05 Convocar]
                   ├──▶ [A09/A10 Agenda] ◀── [B08 Novo Evento Admin]
                   └──▶ [A18 O Clube] ──▶ [A19 Perfil do Membro]
```

---

## 5. Checagem Final vs. Planejamento Inicial (2ª Revisão)

Validamos ponta a ponta o fluxo revisado contra o mapa original da **Jornada do Usuário** (`5 etapas`), confirmando 100% de aderência e corrigindo os últimos detalhes de posicionamento e fluidez:

- **Etapa 1 · Entrada (`A01 → A02` ou `A03 → A05`):** Cadastro em etapas curtas, validação clara de senha e retorno direto ao login sem becos sem saída.
- **Etapa 2 · Aprovação (`A06 ↔ B01 → B02`):** Após aprovação do Admin em B02, toda a experiência do atleta (`A07` Competição ou `A08` Base) filtra automaticamente treinos, agenda, cobranças e convocações pela categoria aprovada.
- **Etapa 3 · Rotina Semanal (`B03 → Push 24h / 3h antes → A13 / A14`):** Treino criado em B03 dispara lembrete **24h antes** e reforço **3h antes** para quem ainda não respondeu; na Home (`A07`/`A08`) ou em Treino (`A13`), a resposta *"Eu vou"* acontece em 1 toque e *"Não vou"* abre a justificativa (`A14`).
- **Etapa 4 · Liga & Convocações (`B04 → Push etapa aberta → A15 → B05 → Push lista publicada → A16 / A17`):** O ciclo completo de disponibilidade até a publicação da lista agrupada por posição está conectado sem lacunas.
- **Etapa 5 · Financeiro & Agenda (`B06–B07 → A07 → A11–A12 → B06` e `B08 → A09–A10`):** Cobrança lançada gera alerta na Home, pagamento via PIX fecha com envio de comprovante e confirmação no painel Admin; eventos de `B08` e aniversários dos atletas alimentam a Agenda (`A09`/`A10`) automaticamente.

### Ajustes da 2ª Passada (Posicionamento & Fluidez)
1. **Barra Inferior sem Sobreposição:** A navegação inferior passou a usar posicionamento `sticky` com fundo translúcido (`backdrop-blur`), eliminando qualquer sobreposição sobre o último card das listas em `Início`, `Agenda`, `Convocações`, `Cobranças` e `Painel Admin`.
2. **Quebra de Texto & Palavras Órfãs:** Ajustada a escala dos títulos de banners e listas curtas (`"Há pendências em seu nome"`, `"3 cadastros aguardando você"`, `"Etapa 2 · Santa Maria"`) para permanecerem em **1 linha limpa**.
3. **Cascata de Entrada & Troca de Categoria:** Adicionada entrada escalonada (`siena-stagger`) entre seções, animação de preenchimento nas barras de frequência (`siena-bar-fill`) e cross-fade suave (`siena-tab-swap`) ao alternar entre as 4 categorias no Painel Admin.


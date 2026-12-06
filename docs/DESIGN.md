---
name: "Siena Design System v1.1"
description: "Sistema visual oficial do app A.E. Siena Voleibol — Lobo, quadra e vermelho, com tokens de movimento de alta fluidez."
---

## Overview

O **Siena Design System** traduz a identidade do **A.E. Siena Voleibol Club** ("Lobo, quadra e vermelho") em uma interface mobile-first acolhedora, direta e esportiva. A base clara e quente (**Osso** `#F7F3EF`) evita a frieza clínica de apps corporativos, enquanto a tipografia quase preta (**Tinta 900** `#16110F`), o **Carmim** (`#B3122E`) reservado estritamente para ação primária e alertas críticos, e os cards noturnos (**Noite** `#1A1311`) criam ritmo visual claro entre rotina e momentos de destaque.

A versão **1.1** preserva 100% da personalidade do lote original e reforça a **fluidez de interação**, o **contraste AA** em textos auxiliares e a **consistência de estados** entre as jornadas do Atleta (A01–A19) e do Admin (B01–B08).

## Colors

Carmim é reservado exclusivamente para ação primária, navegação ativa e alertas urgentes. Status semânticos sempre combinam par sólido + suave (`sucesso` + `sucesso-suave`, `atencao` + `atencao-suave`, `info` + `info-suave`, `ouro` + `ouro-suave`), e nunca usam cor isolada sem ícone ou rótulo textual.

```yaml
colors:
  carmim-600: "#B3122E"
  carmim-800: "#8C0D23"
  carmim-100: "#FBE9EC"
  carmim-200: "#F3C6CE"
  tinta-900: "#16110F"
  tinta-700: "#3B3330"
  pedra-500: "#6B625D"
  pedra-300: "#A89D97"
  linha: "#ECE5E0"
  osso: "#F7F3EF"
  noite: "#1A1311"
  sucesso: "#12704F"
  on-sucesso: "#FFFFFF"
  sucesso-suave: "#E3F3EB"
  avatar-roxo: "#6D28D9"
  avatar-laranja: "#C2410C"
  avatar-petroleo: "#136F7D"
  atencao: "#9E5E00"
  on-atencao: "#FFFFFF"
  atencao-suave: "#FDF0DA"
  info: "#2454C7"
  on-info: "#FFFFFF"
  info-suave: "#E8EEFC"
  ouro: "#785C16"
  on-ouro: "#FFFFFF"
  ouro-suave: "#F8F0DD"
  primary: "#B3122E"
  on-primary: "#FFFFFF"
  primary-container: "#FBE9EC"
  on-primary-container: "#8C0D23"
  secondary: "#1A1311"
  on-secondary: "#FFFFFF"
  surface: "#F7F3EF"
  on-surface: "#16110F"
  surface-container: "#FFFFFF"
  on-surface-container: "#16110F"
  surface-container-low: "#F1ECE7"
  on-surface-variant: "#6B625D"
  outline: "#ECE5E0"
  outline-variant: "#D9CFC9"
```

## Typography

**Plus Jakarta Sans** é a única família tipográfica do ecossistema Siena, garantindo legibilidade imediata em quadra e contraste sólido com pesos 500, 600, 700 e 800. Números financeiros, datas, horários e contadores usam `tabular-nums`.

```yaml
typography:
  display-lg:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 34px
    fontWeight: 800
    lineHeight: 44px
    letterSpacing: -0.7px
  display-lg-mobile:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 30px
    fontWeight: 800
    lineHeight: 38px
    letterSpacing: -0.6px
  headline-lg:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 26px
    fontWeight: 800
    lineHeight: 34px
    letterSpacing: -0.5px
  headline-md:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 20px
    fontWeight: 800
    lineHeight: 28px
    letterSpacing: -0.3px
  title-lg:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 17px
    fontWeight: 800
    lineHeight: 24px
    letterSpacing: -0.2px
  body-lg:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 15px
    fontWeight: 500
    lineHeight: 22px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 13px
    fontWeight: 700
    lineHeight: 18px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 12.5px
    fontWeight: 600
    lineHeight: 18px
    letterSpacing: 0px
  label-sm:
    fontFamily: "Plus Jakarta Sans"
    fontSize: 11px
    fontWeight: 800
    lineHeight: 15px
    letterSpacing: 0.6px
```

## Layout & Spacing

Arquitetura **mobile-first (390pt)** baseada em **grid de 4pt** e margem lateral padrão de **20px**. Alvos de toque respeitam o mínimo de **44x44px** em todos os botões, seletores de dia, abas e chips interativos.

```yaml
spacing:
  space-1: 4px
  space-2: 8px
  space-3: 12px
  space-4: 16px
  space-5: 20px
  space-6: 24px
  space-8: 32px
  space-10: 40px
```

## Elevation & Depth

Preferência por **borda 1pt (`#ECE5E0` Linha) + fundo branco sólido** sobre o fundo Osso (`#F7F3EF`). Sombras são reservadas exclusivamente para **bottom sheets** e **toasts flutuantes** (`0 8px 24px rgba(22, 17, 15, 0.12)`). Cards de destaque utilizam superfície **Noite (`#1A1311`)** com gradiente sutil carmim no canto superior direito.

## Shapes

Raios proporcionais ao aninhamento: quando um elemento interno está dentro de um card com padding, seu raio acompanha a redução (`r18` ou `r24` externo → `r12` ou `r14` interno).

```yaml
rounded:
  sm: 12px
  DEFAULT: 14px
  md: 14px
  lg: 18px
  xl: 24px
  full: 9999px
```

## Motion & Micro-interaction

O movimento no Siena serve para **orientar e confirmar**, nunca para enfeitar. Todas as animações animam apenas `transform`, `opacity` e `color` para manter 60fps constantes em dispositivos móveis, e respeitam `prefers-reduced-motion: reduce` (convertendo transições espaciais em cross-fade de `120ms`).

```yaml
motion:
  micro:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  padrao:
    duration: 220ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0.8, 0.2, 1)
  enfase:
    duration: 320ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0.8, 0.2, 1)
  sheet-spring:
    duration: 380ms
    delay: 0ms
    timingFunction: cubic-bezier(0.18, 0.89, 0.32, 1.12)
```

## Voice & Content Strategy

Tom direto, próximo e esportivo ("em quadra"): frases curtas, verbos de ação nos botões (`Eu vou`, `Copiar código PIX`, `Publicar (12)`, `Enviar justificativa`), datas em português compacto (`Qui, 12/11 · 19h30`) e estados vazios que sempre explicam o próximo passo e quando ele acontece (`Em breve · lista publicada após sex, 16/11`).

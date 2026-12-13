import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentType } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../components/ui/toast';

// Testes de A12 · Pagar com PIX (change financeiro-pix, tarefa 2.3;
// cenários "Copiar código fixo", "PIX ainda não configurado" e a metade
// de leitura de "Editar PIX do clube" da spec financeiro-pix, desenho
// D2 e tela screens/a12-cobrancas-pix/CobrancasPix.html):
//
//   - o QR Code codifica exatamente o conteúdo copiado para a área de
//     transferência: o componente passa a MESMA string (codigoPix) ao
//     QRCodeSVG de qrcode.react e a navigator.clipboard.writeText,
//     inclusive os espaços simples internos (59/60), sem truncar;
//   - a cópia bem-sucedida exibe o toast "Código PIX copiado" (via
//     ToastProvider/useToast, já existente) e troca o ícone do botão de
//     content_copy para check; a falha da cópia não faz nenhum dos dois;
//   - o valor da cobrança aparece em destaque, formatado em reais a
//     partir dos centavos, mesmo quando o código não está configurado;
//   - sem código configurado, A12 informa a indisponibilidade e não
//     renderiza QR Code nem botão de cópia.
//
// O jsdom não decodifica QR Code, então a identidade é provada pela
// fronteira observável com igualdade exata: os `path` do SVG do componente
// têm de ser iguais aos `path` de um QRCodeSVG de referência renderizado
// neste teste com a string copiada inteira (e, no outro render, com o
// outro codigoPix inteiro), usando as opções explícitas do contrato
// abaixo. Comparar só "o QR do código A é diferente do QR do código B"
// aceitaria um payload truncado ou com prefixo, contanto que ele ainda
// variasse entre os dois códigos; a referência produzida com a string
// inteira rejeita qualquer truncamento ou prefixo, porque os módulos do
// QR — e portanto os `path` — só coincidem com o payload completo.
// Variando só codigoPix, a saída do QR também muda e, com o mesmo
// codigoPix, se repete; e a cópia recebe a string exata.
//
// CONTRATO CONGELADO, esperado da implementação (2.4). O import é
// dinâmico (caminho montado em variável, como em
// recuperacao-senha.test.tsx) porque o componente só nasce em 2.4: antes
// disso o teste "existe" falha por asserção e os cenários são pulados,
// sem quebrar lint, typecheck nem a coleta dos demais arquivos. A lib
// qrcode.react é importada do mesmo jeito dinâmico, pelo mesmo motivo:
// sem ela, nada aqui vira erro de resolução de módulo na coleta.
//
//	Componente: web/components/financeiro/pagar-com-pix.tsx
//	  'use client', export nomeado `PagarComPix` (sem default).
//	  Presentacional e controlado: não busca API, não conhece cobrança
//	  nem upload (a composição da página A11/A12 é a tarefa 3.2, e o
//	  pai monta o BottomSheet "Pagar com PIX" à volta dele; o estado
//	  aberto/fechado do sheet não faz parte deste contrato).
//	  Props exatas:
//	    titulo: string            // título da cobrança, visível no sheet
//	    valorCentavos: number     // inteiro em centavos; o destaque é
//	                              // formatarMoeda-equivalente pt-BR/BRL
//	                              // (2590 -> "R$ 25,90"), nunca um decimal
//	                              // em reais vindo da prop
//	    codigoPix: string | null  // ClubSettings.pixCopyPaste vindo de
//	                              // GET /api/atleta/financeiro/pix; null =
//	                              // clube ainda sem PIX configurado
//	  Com codigoPix não nulo: renderiza QRCodeSVG (qrcode.react) com
//	  value === codigoPix (a string inteira, sem truncar nem prefixar),
//	  size={128}, level="M", includeMargin={false}, fgColor="#000000"
//	  e bgColor="#FFFFFF", exposto com aria-label="QR Code PIX", e um
//	  botão "Copiar código PIX" com ícone material content_copy que, só
//	  depois de writeText(codigoPix) resolver, dispara o toast pelo
//	  useToast e troca o ícone para check. Nenhuma prévia truncada do
//	  código substitui a string copiada nem a do QR. As opções acima
//	  são as mesmas do QRCodeSVG de referência deste teste e são parte
//	  do contrato: level e includeMargin mudam os módulos e os `path`
//	  do SVG, então não são valores livres da implementação.
//	  Com codigoPix null: nenhum QR, nenhum botão de cópia; mensagem de
//	  indisponibilidade/não configurado e o valor continuam visíveis.
//
// As respostas de API são sintéticas; a API não é chamada de verdade.

type PropriedadesDoPix = {
  titulo: string;
  valorCentavos: number;
  codigoPix: string | null;
};

type PropriedadesDoQrDeReferencia = {
  value: string;
  size: number;
  level: 'M';
  includeMargin: boolean;
  fgColor: string;
  bgColor: string;
};

const CAMINHO_DO_COMPONENTE = [
  '..',
  'components',
  'financeiro',
  'pagar-com-pix',
].join('/');
const CAMINHO_DA_LIB_DO_QR = ['qrcode', '.react'].join('');

// CODIGO_PIX é o BR Code estático (TLV/CRC coerentes, chave .invalid)
// com espaços simples internos nos campos 59 ("FULANO DE TAL") e 60
// ("SAO PAULO"): QR e cópia têm de receber esses espaços inteiros,
// sem truncar nos espaços.
const CODIGO_PIX =
  '00020126390014BR.GOV.BCB.PIX0117pix@siena.invalid5204000053039865802BR5913FULANO DE TAL6009SAO PAULO62070503***63040F3D';
const OUTRO_CODIGO_PIX =
  '00020126580014BR.GOV.BCB.PIX0136pix-v2@siena.invalid52040000530398654072.90';
const TITULO_DA_COBRANCA = 'Mensalidade de dezembro';
const VALOR_EM_CENTAVOS = 2590;

let PagarComPix: ComponentType<PropriedadesDoPix> | null = null;
try {
  const modulo = (await import(/* @vite-ignore */ CAMINHO_DO_COMPONENTE)) as {
    PagarComPix?: ComponentType<PropriedadesDoPix>;
  };
  PagarComPix = modulo.PagarComPix ?? null;
} catch {
  PagarComPix = null;
}

let QRCodeSVGDeReferencia: ComponentType<
  PropriedadesDoQrDeReferencia
> | null = null;
try {
  const modulo = (await import(/* @vite-ignore */ CAMINHO_DA_LIB_DO_QR)) as {
    QRCodeSVG?: ComponentType<PropriedadesDoQrDeReferencia>;
  };
  QRCodeSVGDeReferencia = modulo.QRCodeSVG ?? null;
} catch {
  QRCodeSVGDeReferencia = null;
}

function instalarAreaDeTransferencia(rejeitar = false) {
  const escrever = vi.fn(async (texto: string): Promise<void> => {
    void texto;
    if (rejeitar) {
      throw new Error('área de transferência indisponível (fixture)');
    }
  });
  Object.defineProperty(window.navigator, 'clipboard', {
    configurable: true,
    value: { writeText: escrever },
  });
  return { escrever };
}

function montar(codigoPix: string | null) {
  if (PagarComPix === null) {
    throw new Error(
      'web/components/financeiro/pagar-com-pix.tsx ainda não existe',
    );
  }
  return render(
    <ToastProvider>
      <PagarComPix
        titulo={TITULO_DA_COBRANCA}
        valorCentavos={VALOR_EM_CENTAVOS}
        codigoPix={codigoPix}
      />
    </ToastProvider>,
  );
}

function elementoDoQr(): Element | null {
  return document.querySelector('[aria-label="QR Code PIX"]');
}

function conteudoDoQr(): string {
  const elemento = elementoDoQr();
  if (elemento === null) {
    throw new Error('QR Code PIX não renderizado com aria-label');
  }
  return elemento.outerHTML;
}

function caminhosDoQr(): (string | null)[] {
  const elemento = elementoDoQr();
  if (elemento === null) {
    throw new Error('QR Code PIX não renderizado com aria-label');
  }
  return Array.from(elemento.querySelectorAll('path'), (path) =>
    path.getAttribute('d'),
  );
}

function caminhosDaReferencia(codigoPix: string): (string | null)[] {
  if (QRCodeSVGDeReferencia === null) {
    throw new Error(
      'qrcode.react ainda não está instalado para a referência do QR',
    );
  }
  const referencia = render(
    <QRCodeSVGDeReferencia
      value={codigoPix}
      size={128}
      level="M"
      includeMargin={false}
      fgColor="#000000"
      bgColor="#FFFFFF"
    />,
  );
  try {
    const svg = referencia.container.querySelector('svg');
    if (svg === null) {
      throw new Error('QRCodeSVG de referência não renderizou um SVG');
    }
    return Array.from(svg.querySelectorAll('path'), (path) =>
      path.getAttribute('d'),
    );
  } finally {
    referencia.unmount();
  }
}

function botaoDeCopia(): HTMLElement {
  return screen.getByRole('button', {
    name: /Copiar código PIX|Código PIX copiado/,
  });
}

function nomeDoIconeDoBotao(): string | null {
  return (
    botaoDeCopia().querySelector('.material-symbols-outlined')?.textContent ??
    null
  );
}

describe('A12 existe no app', () => {
  it('web/components/financeiro/pagar-com-pix.tsx exporta PagarComPix', () => {
    expect(
      PagarComPix,
      'o componente A12 deve existir em web/components/financeiro/pagar-com-pix.tsx',
    ).not.toBeNull();
  });
});

describe.skipIf(PagarComPix === null)('A12 · Pagar com PIX', () => {
  it('QR codifica exatamente o conteúdo copiado, com toast e ícone de check', async () => {
    // userEvent.setup() substitui navigator.clipboard pelo stub dele,
    // então o setup vem ANTES do mock de clipboard: instalar o mock
    // antes faria o clique escrever no stub do userEvent, e não neste
    // mock, mesmo com a implementação certa.
    const usuario = userEvent.setup();
    const copia = instalarAreaDeTransferencia();

    const primeira = montar(CODIGO_PIX);
    expect(screen.getByText(TITULO_DA_COBRANCA)).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*25,90/)).toBeInTheDocument();
    const qrDoCodigo = conteudoDoQr();
    const caminhosDoCodigo = caminhosDoQr();
    expect(nomeDoIconeDoBotao()).toBe('content_copy');

    await usuario.click(botaoDeCopia());

    // A string copiada é o codigoPix inteiro, byte a byte — a mesma que
    // alimenta o QRCodeSVG variado logo abaixo.
    expect(copia.escrever).toHaveBeenCalledTimes(1);
    expect(copia.escrever).toHaveBeenCalledWith(CODIGO_PIX);
    const textoCopiado = copia.escrever.mock.calls[0][0];
    expect(textoCopiado).toBe(CODIGO_PIX);

    // Igualdade exata do payload do QR com o código copiado: os `path`
    // do QR do componente são os mesmos do QRCodeSVG de referência
    // produzido com a string copiada INTEIRA, nas opções explícitas do
    // contrato. Um QR truncado ou prefixado — mesmo que ainda varie
    // entre dois códigos — gera outros módulos/`path` e falha aqui.
    expect(caminhosDoCodigo).toEqual(caminhosDaReferencia(textoCopiado));

    expect(screen.getByText('Código PIX copiado')).toBeInTheDocument();
    await waitFor(() => {
      expect(nomeDoIconeDoBotao()).toBe('check');
    });
    primeira.unmount();

    // Mesmo código, mesma saída de QR (determinística, sem relógio nem
    // aleatoriedade), com titulo e valor idênticos ao render anterior.
    const repeticao = montar(CODIGO_PIX);
    expect(conteudoDoQr()).toBe(qrDoCodigo);
    repeticao.unmount();

    // Outro código (só codigoPix muda) muda a saída do QR: o desenho é
    // função do conteúdo, não um QR fixo do clube. E ela é exatamente
    // a referência daquele código inteiro, sem truncamento nem prefixo.
    const outro = montar(OUTRO_CODIGO_PIX);
    expect(screen.getByText(/R\$\s*25,90/)).toBeInTheDocument();
    expect(conteudoDoQr()).not.toBe(qrDoCodigo);
    expect(caminhosDoQr()).toEqual(caminhosDaReferencia(OUTRO_CODIGO_PIX));
    outro.unmount();
  });

  it('falha ao copiar não exibe o toast de sucesso nem troca o ícone', async () => {
    // Setup antes do mock, como no cenário de sucesso: o setup do
    // userEvent substituiria o clipboard, e este mock nunca seria chamado.
    const usuario = userEvent.setup();
    const copia = instalarAreaDeTransferencia(true);

    montar(CODIGO_PIX);
    expect(nomeDoIconeDoBotao()).toBe('content_copy');

    await usuario.click(botaoDeCopia());

    expect(copia.escrever).toHaveBeenCalledTimes(1);
    expect(copia.escrever).toHaveBeenCalledWith(CODIGO_PIX);
    expect(screen.queryByText('Código PIX copiado')).toBeNull();
    expect(nomeDoIconeDoBotao()).toBe('content_copy');
  });

  it('sem código configurado mostra a indisponibilidade e mantém o valor visível', () => {
    const copia = instalarAreaDeTransferencia();

    montar(null);

    expect(screen.getByText(TITULO_DA_COBRANCA)).toBeInTheDocument();
    expect(screen.getByText(/R\$\s*25,90/)).toBeInTheDocument();
    expect(screen.getByText(/indisponível|não configurado/i)).toBeInTheDocument();
    expect(elementoDoQr()).toBeNull();
    expect(
      screen.queryByRole('button', { name: /Copiar código PIX/ }),
    ).toBeNull();
    expect(copia.escrever).not.toHaveBeenCalled();
  });
});

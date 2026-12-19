'use client';

import Image from 'next/image';
import { QRCodeSVG } from 'qrcode.react';
import { useEffect, useId, useState } from 'react';
import escudo from '../../../assets/images/escudo_ae_siena.png';
import { formatarMoeda } from '../inicio/formato';
import { Botao } from '../ui/botao';
import { useToast } from '../ui/toast';

export type PropriedadesDoPagarComPix = {
  titulo: string;
  // Centavos inteiros exatos: number para os valores usuais e bigint
  // quando a cobrança passa do inteiro seguro do JavaScript — a API
  // transporta valor_centavos como texto decimal (bigint no banco) e
  // formatarMoeda apresenta os dois sem arredondar a divisão.
  valorCentavos: number | bigint;
  codigoPix: string | null;
};

// A12 · Pagar com PIX (change financeiro-pix, D2). Componente apresentacional
// e controlado: não busca a API nem conhece a cobrança além das props — a
// composição do sheet (título "Pagar com PIX", upload e retorno) é da tarefa
// 3.2. Com o código do clube, o QR Code e o botão de cópia recebem exatamente
// a mesma string: o codigoPix inteiro, byte a byte, sem truncar nem prefixar.
// Sem código configurado, o valor continua em destaque, nenhum QR ou botão é
// renderizado e a indisponibilidade é informada.
//
// Além do botão de cópia automática, o código exato fica num campo
// somente leitura, selecionável e rotulado, para a cópia manual quando o
// navegador nega o clipboard: a falha mostra um aviso visível que aponta
// para esse campo, sem toast de sucesso nem troca de ícone.
export function PagarComPix({
  titulo,
  valorCentavos,
  codigoPix,
}: PropriedadesDoPagarComPix) {
  const { mostrar } = useToast();
  const [copiado, setCopiado] = useState(false);
  const [falhaNaCopia, setFalhaNaCopia] = useState(false);
  const idDoCampoManual = useId();
  const idDaInstrucaoManual = useId();

  // O check é o retorno visual da cópia; a referência A12 o troca de volta
  // para content_copy ao fim do toast.
  useEffect(() => {
    if (!copiado) {
      return;
    }
    const temporizador = window.setTimeout(() => setCopiado(false), 2400);
    return () => window.clearTimeout(temporizador);
  }, [copiado]);

  async function copiarCodigoPix() {
    if (codigoPix === null) {
      return;
    }
    try {
      await navigator.clipboard.writeText(codigoPix);
    } catch {
      // A falha da cópia não exibe o toast de sucesso nem troca o ícone:
      // o aviso visível abaixo orienta a cópia manual no campo rotulado.
      setCopiado(false);
      setFalhaNaCopia(true);
      return;
    }
    setFalhaNaCopia(false);
    setCopiado(true);
    mostrar({ mensagem: 'Código PIX copiado' });
  }

  // As opções explícitas são o contrato congelado de A12: as mesmas com que
  // se confere que o QR codifica exatamente a string copiada para a área de
  // transferência (level e includeMargin mudam os módulos do desenho).
  const propriedadesDoQr = {
    value: codigoPix ?? '',
    size: 128,
    level: 'M' as const,
    includeMargin: false,
    fgColor: '#000000',
    bgColor: '#FFFFFF',
    'aria-label': 'QR Code PIX',
  };

  return (
    <div className="flex flex-col gap-space-4">
      <div className="flex flex-col gap-space-1">
        <span className="font-body text-body-sm text-on-surface-variant">
          {titulo}
        </span>
        <span className="font-display text-display-lg-mobile text-on-surface tabular-nums">
          {formatarMoeda(valorCentavos)}
        </span>
      </div>

      {codigoPix === null ? (
        <p
          role="status"
          className="rounded-sm bg-atencao-suave px-space-3 py-space-2 font-body text-body-lg text-atencao"
        >
          Código PIX indisponível: o clube ainda não configurou o PIX.
        </p>
      ) : (
        <>
          <div className="relative mx-auto flex w-fit items-center justify-center rounded-lg border border-outline bg-surface-container p-space-4">
            <QRCodeSVG {...propriedadesDoQr} />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-full border border-outline bg-surface-container p-0.5">
                <Image
                  src={escudo}
                  alt=""
                  className="h-full w-full rounded-full object-contain"
                />
              </span>
            </div>
          </div>
          <div className="flex flex-col gap-space-1">
            <label
              htmlFor={idDoCampoManual}
              className="font-label text-label-lg text-on-surface"
            >
              Código PIX para cópia manual
            </label>
            <textarea
              id={idDoCampoManual}
              readOnly
              rows={3}
              value={codigoPix}
              autoComplete="off"
              spellCheck={false}
              aria-describedby={idDaInstrucaoManual}
              onFocus={(evento) => evento.currentTarget.select()}
              className="w-full rounded bg-surface-container border border-outline px-space-3 py-space-2 font-body text-body-sm break-all focus:outline-none focus:border-carmim-600"
            />
            <span
              id={idDaInstrucaoManual}
              className="font-body text-body-sm text-on-surface-variant"
            >
              Selecione o código e copie manualmente se o botão de cópia
              falhar.
            </span>
          </div>
          <Botao
            variante="primario"
            type="button"
            icone={copiado ? 'check' : 'content_copy'}
            onClick={() => void copiarCodigoPix()}
            className="w-full rounded"
          >
            {copiado ? 'Código PIX copiado!' : 'Copiar código PIX'}
          </Botao>
          {falhaNaCopia && (
            <p
              role="alert"
              className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
            >
              Não foi possível copiar automaticamente. Copie manualmente
              selecionando o código no campo acima.
            </p>
          )}
        </>
      )}
    </div>
  );
}

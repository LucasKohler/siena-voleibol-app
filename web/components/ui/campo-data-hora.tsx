'use client';

import type { ChangeEvent, InputHTMLAttributes } from 'react';
import { useId, useState } from 'react';
import { cx } from '../../lib/cx';
import {
  aplicarMascaraDataBR,
  aplicarMascaraHoraBR,
  dataBRParaIso,
  ehDataBRValida,
  ehHoraBRValida,
  horaBRParaIso,
  horaIsoParaHoraBR,
  isoParaDataBR,
} from '../../lib/formato-data-hora';

type PropsCampoBase = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'value' | 'onChange' | 'inputMode'
> & {
  valor: string;
  aoMudar: (iso: string) => void;
  label?: string;
  erro?: string;
};

export type PropsCampoDataBR = PropsCampoBase;
export type PropsCampoHoraBR = PropsCampoBase;

const CLASSES_INPUT =
  'min-h-[44px] w-full rounded-md border border-outline bg-surface-container px-space-3 font-body text-body-lg text-on-surface placeholder:text-on-surface-variant focus:border-carmim-600 focus:outline-none focus:ring-2 focus:ring-carmim-600/20 aria-invalid:border-carmim-600 disabled:cursor-not-allowed disabled:opacity-60';

type PropsCampoMascarado = PropsCampoBase & {
  formatarValor: (valor: string) => string;
  aplicarMascara: (texto: string) => string;
  converterParaIso: (mascarado: string) => string;
  ehValido: (mascarado: string) => boolean;
  placeholderPadrao: string;
};

function CampoMascarado({
  valor,
  aoMudar,
  label,
  erro,
  id,
  className,
  placeholder,
  required,
  disabled,
  name,
  'aria-describedby': ariaDescritoPor,
  formatarValor,
  aplicarMascara,
  converterParaIso,
  ehValido,
  placeholderPadrao,
  ...resto
}: PropsCampoMascarado) {
  const idGerado = useId();
  const idCampo = id ?? idGerado;
  const idErro = `${idCampo}-erro`;
  const [valorAnterior, setValorAnterior] = useState(valor);
  const [texto, setTexto] = useState(() => formatarValor(valor));

  if (valor !== valorAnterior) {
    setValorAnterior(valor);
    setTexto(formatarValor(valor));
  }

  function aoDigitar(evento: ChangeEvent<HTMLInputElement>) {
    const mascarado = aplicarMascara(evento.target.value);
    setTexto(mascarado);

    if (mascarado === '') {
      if (valor !== '') aoMudar('');
      return;
    }

    if (ehValido(mascarado)) {
      const iso = converterParaIso(mascarado);
      if (iso !== valor) aoMudar(iso);
    }
  }

  const descricao = [ariaDescritoPor, erro ? idErro : undefined].filter(Boolean).join(' ');

  return (
    <div className="flex flex-col gap-space-1">
      {label ? (
        <label htmlFor={idCampo} className="font-label text-label-lg text-on-surface">
          {label}
        </label>
      ) : null}
      <input
        {...resto}
        id={idCampo}
        name={name}
        type="text"
        inputMode="numeric"
        value={texto}
        onChange={aoDigitar}
        placeholder={placeholder ?? placeholderPadrao}
        required={required}
        disabled={disabled}
        aria-describedby={descricao || undefined}
        aria-invalid={erro ? true : undefined}
        className={cx(CLASSES_INPUT, className)}
      />
      {erro ? (
        <p id={idErro} role="alert" className="font-body text-body-sm text-carmim-600">
          {erro}
        </p>
      ) : null}
    </div>
  );
}

export function CampoDataBR(props: PropsCampoDataBR) {
  return (
    <CampoMascarado
      {...props}
      formatarValor={isoParaDataBR}
      aplicarMascara={aplicarMascaraDataBR}
      converterParaIso={dataBRParaIso}
      ehValido={ehDataBRValida}
      placeholderPadrao="dd/mm/aaaa"
    />
  );
}

export function CampoHoraBR(props: PropsCampoHoraBR) {
  return (
    <CampoMascarado
      {...props}
      formatarValor={horaIsoParaHoraBR}
      aplicarMascara={aplicarMascaraHoraBR}
      converterParaIso={horaBRParaIso}
      ehValido={ehHoraBRValida}
      placeholderPadrao="HHhMM"
    />
  );
}

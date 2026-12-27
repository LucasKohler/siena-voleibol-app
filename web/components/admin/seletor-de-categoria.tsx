'use client';

import { useEffect, useRef } from 'react';
import { cx } from '@/lib/cx';
import type { CategoriaDoPainel } from './categoria-compartilhada';

export type CategoriaComContagem = CategoriaDoPainel & {
  atletasAtivos: number;
  pendentes: number;
};

// Rótulos compactos das quatro categorias publicadas, como na referência B01:
// quatro colunas em 390 px não comportam o nome completo com contagem.
function rotuloCurto(nome: string): string {
  const feminino = /feminino/i.test(nome);
  const masculino = /masculino/i.test(nome);
  const genero = feminino ? 'Fem' : masculino ? 'Masc' : '';
  if (genero !== '' && /competi/i.test(nome)) {
    return `Comp. ${genero}`;
  }
  if (genero !== '' && /base/i.test(nome)) {
    return `Base ${genero}`;
  }
  return nome;
}

type Props = {
  categorias: readonly CategoriaComContagem[];
  selecionada: string | null;
  aoSelecionar: (categoriaId: string) => void;
};

// Seletor compartilhado por B01 e B02. A ordem é a do catálogo devolvido pela
// API, a seleção atual é anunciada por aria-pressed e o badge de pendências só
// existe quando o total da categoria é maior que zero.
export function SeletorDeCategoria({
  categorias,
  selecionada,
  aoSelecionar,
}: Props) {
  const faixaRef = useRef<HTMLDivElement>(null);

  // Quando as categorias não cabem, a faixa rola até a escolhida.
  useEffect(() => {
    const faixa = faixaRef.current;
    const ativa = faixa?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!faixa || !ativa) return;
    faixa.scrollLeft =
      ativa.offsetLeft - (faixa.clientWidth - ativa.offsetWidth) / 2;
  }, [selecionada, categorias.length]);

  return (
    <div
      ref={faixaRef}
      role="group"
      aria-label="Categorias"
      className="no-scrollbar relative flex w-full flex-nowrap items-stretch gap-1 overflow-x-auto rounded-full bg-noite p-1 text-on-secondary"
    >
      {categorias.map((categoria) => {
        const ativa = categoria.id === selecionada;
        const atletas =
          categoria.atletasAtivos === 1
            ? '1 atleta'
            : `${categoria.atletasAtivos} atletas`;
        const atletasAtivos =
          categoria.atletasAtivos === 1
            ? '1 atleta ativo'
            : `${categoria.atletasAtivos} atletas ativos`;
        const pendencia =
          categoria.pendentes === 1
            ? '1 pendência'
            : `${categoria.pendentes} pendências`;
        // A descrição reúne os mesmos números exibidos no controle. O nome
        // acessível continua sendo só a categoria e o estado é anunciado por
        // aria-pressed; o badge visual só aparece quando há pendência.
        const descricaoId = `seletor-categoria-${categoria.id}-descricao`;

        return (
          <button
            key={categoria.id}
            type="button"
            aria-label={categoria.nome}
            aria-pressed={ativa}
            aria-describedby={descricaoId}
            onClick={() => aoSelecionar(categoria.id)}
            className={cx(
              'siena-press relative z-10 flex min-h-[52px] shrink-0 grow flex-col items-center justify-center gap-0.5 whitespace-nowrap rounded-full px-2.5 py-1.5 max-[374px]:px-1.5 text-center transition-colors duration-micro',
              ativa
                ? 'bg-surface-container text-on-surface shadow-sm'
                : 'text-pedra-300',
            )}
          >
            <span className="whitespace-nowrap font-label text-[11px] font-bold leading-tight">
              {rotuloCurto(categoria.nome)}
            </span>
            <span
              className={cx(
                'whitespace-nowrap font-body text-[10px] leading-tight tabular-nums',
                ativa ? 'text-on-surface-variant' : 'text-pedra-300',
              )}
            >
              {atletas}
            </span>
            {categoria.pendentes > 0 && (
              <span
                aria-label={pendencia}
                className="absolute -top-1 right-0 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-carmim-600 px-1 font-label text-[10px] font-bold leading-none text-on-primary"
              >
                {categoria.pendentes}
              </span>
            )}
            <span id={descricaoId} className="sr-only">
              {atletasAtivos} e {pendencia}
            </span>
          </button>
        );
      })}
    </div>
  );
}

'use client';

import { useId, useState } from 'react';
import { cx } from '@/lib/cx';
import { iniciaisDoNome } from './formato';
import type { ConfirmadoNoTreino } from './treino-api';

const PALETA_DE_AVATAR = [
  'bg-info text-on-info',
  'bg-sucesso text-on-sucesso',
  'bg-carmim-600 text-on-primary',
  'bg-noite text-on-secondary',
  'bg-atencao text-on-atencao',
];

function corDoAvatar(nome: string): string {
  let soma = 0;
  for (const caractere of nome) {
    soma += caractere.charCodeAt(0);
  }
  return PALETA_DE_AVATAR[soma % PALETA_DE_AVATAR.length] ?? PALETA_DE_AVATAR[0];
}

// Lista nominal de A13. Só nomes e posições de quem confirmou chegam aqui; a
// API não projeta identidade nem justificativa de ausências de terceiros. O
// botão expande ou recolhe sem trocar a sessão exibida.
export function ListaDeConfirmados({
  confirmados,
}: {
  confirmados: ConfirmadoNoTreino[];
}) {
  const [expandida, setExpandida] = useState(false);
  const idDaLista = useId();
  const podeExpandir = confirmados.length > 2;
  const visiveis = expandida ? confirmados : confirmados.slice(0, 2);

  return (
    <section
      aria-label="Quem vai"
      className="flex flex-col gap-space-2"
    >
      <div className="flex items-center justify-between gap-space-2">
        <h2 className="font-headline text-headline-md text-on-surface">
          Quem vai
        </h2>
        {podeExpandir && (
          <button
            type="button"
            aria-expanded={expandida}
            aria-controls={idDaLista}
            onClick={() => setExpandida((valor) => !valor)}
            className="siena-press min-h-[44px] font-label text-label-lg text-carmim-600"
          >
            {expandida ? 'Recolher' : 'Ver lista'}
          </button>
        )}
      </div>

      {confirmados.length === 0 ? (
        <p className="rounded-lg border border-outline bg-surface-container p-space-4 font-body text-body-lg text-on-surface-variant">
          Ninguém confirmou ainda.
        </p>
      ) : (
        <ul
          id={idDaLista}
          className="divide-y divide-outline overflow-hidden rounded-lg border border-outline bg-surface-container"
        >
          {visiveis.map((confirmado, indice) => (
            <li
              key={`${confirmado.nome}-${indice}`}
              className="siena-fade-slide flex items-center gap-space-3 p-space-4"
            >
              <span
                aria-hidden="true"
                className={cx(
                  'flex h-11 w-11 shrink-0 items-center justify-center rounded-full font-label text-label-lg',
                  corDoAvatar(confirmado.nome),
                )}
              >
                {iniciaisDoNome(confirmado.nome)}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-title text-title-lg text-on-surface">
                  {confirmado.nome}
                </span>
                {confirmado.posicao !== null && (
                  <span className="truncate font-body text-body-sm text-on-surface-variant">
                    {confirmado.posicao}
                  </span>
                )}
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-sucesso-suave px-2.5 py-1 font-label text-[12px] font-bold text-sucesso">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 rounded-full bg-sucesso"
                />
                Confirmado
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

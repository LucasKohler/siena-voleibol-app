'use client';

import { cx } from '@/lib/cx';
import { Icone } from '@/components/ui/icone';
import {
  GRUPOS_DAS_POSICOES,
  type GrupoDasPosicoes,
} from '../etapas/etapa-admin-api';
import type {
  CandidatoDaConvocacao,
  MontagemDeConvocacao,
} from './convocacao-admin-api';

// Os seis grupos da montagem de B05, cada um com suas vagas e a contagem de
// selecionados. O candidato aparece no grupo devolvido pela API (nunca
// recalculado das posições da ficha) e marcado só dentro da cota: com o
// grupo cheio, os demais ficam desabilitados e a seção anuncia "Vagas
// preenchidas". Nenhum grupo fica de fora, mesmo sem candidato ou sem vaga.

const CORES_DO_AVATAR = [
  'bg-carmim-600 text-on-primary',
  'bg-tinta-700 text-on-primary',
  'bg-info text-on-info',
  'bg-avatar-laranja text-on-primary',
  'bg-avatar-roxo text-on-primary',
  'bg-avatar-petroleo text-on-primary',
];

type Props = {
  montagem: MontagemDeConvocacao;
  selecionados: ReadonlySet<string>;
  aoAlternar: (candidato: CandidatoDaConvocacao) => void;
};

function rotuloDoGrupo(grupo: GrupoDasPosicoes): string {
  return (
    GRUPOS_DAS_POSICOES.find((item) => item.valor === grupo)?.rotulo ?? grupo
  );
}

function iniciaisDoNome(nome: string): string {
  const partes = nome.trim().split(/\s+/);
  const primeira = partes[0]?.[0] ?? '';
  const ultima =
    partes.length > 1 ? (partes[partes.length - 1]?.[0] ?? '') : '';
  return `${primeira}${ultima}`.toUpperCase();
}

// Texto de apoio da linha: a posição como gravada na ficha (a principal ou,
// quando vazia, a secundária). É só leitura — o grupo da seção acima é o do
// servidor e não sai deste texto.
function posicaoExibida(candidato: CandidatoDaConvocacao): string {
  if (candidato.posicaoPrincipal.trim() !== '') {
    return candidato.posicaoPrincipal;
  }
  if (
    candidato.posicaoSecundaria !== null &&
    candidato.posicaoSecundaria.trim() !== ''
  ) {
    return candidato.posicaoSecundaria;
  }
  return rotuloDoGrupo(candidato.grupo);
}

export function ListaDeGrupos({ montagem, selecionados, aoAlternar }: Props) {
  const corPorAtleta = new Map(
    montagem.grupos
      .flatMap((grupo) => grupo.candidatos)
      .map((candidato, indice) => [
        candidato.id,
        CORES_DO_AVATAR[indice % CORES_DO_AVATAR.length] ??
          'bg-carmim-600 text-on-primary',
      ]),
  );

  return (
    <div className="flex flex-col gap-space-4">
      {montagem.grupos.map((grupo) => {
        const rotulo = rotuloDoGrupo(grupo.grupo);
        const selecionadosNoGrupo = grupo.candidatos.filter((candidato) =>
          selecionados.has(candidato.id),
        ).length;
        const cheio = selecionadosNoGrupo >= grupo.vagas;

        return (
          <section
            key={grupo.grupo}
            aria-label={`Grupo ${rotulo}`}
            className="flex flex-col gap-space-2"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-x-space-3 gap-y-1">
              <h3 className="flex items-center gap-space-2 font-title text-title-lg text-on-surface">
                <Icone
                  nome="groups"
                  className="text-[20px] text-on-surface-variant"
                />
                {rotulo}
              </h3>
              <span className="font-label text-label-lg text-carmim-600 tabular-nums">
                {selecionadosNoGrupo} de {grupo.vagas}{' '}
                {grupo.vagas === 1 ? 'vaga' : 'vagas'}
              </span>
            </div>
            <p className="font-body text-body-sm text-on-surface-variant tabular-nums">
              {selecionadosNoGrupo === 1
                ? '1 selecionado'
                : `${selecionadosNoGrupo} selecionados`}{' '}
              neste grupo
              {grupo.vagas === 0
                ? ' · sem vagas neste grupo'
                : cheio
                  ? ' · vagas preenchidas'
                  : ''}
            </p>

            {grupo.candidatos.length === 0 ? (
              <p className="rounded-lg border border-outline bg-surface-container p-space-4 font-body text-body-sm text-on-surface-variant">
                Nenhum candidato disponível neste grupo.
              </p>
            ) : (
              <div className="divide-y divide-outline overflow-hidden rounded-lg border border-outline bg-surface-container">
                {grupo.candidatos.map((candidato) => {
                  const marcado = selecionados.has(candidato.id);
                  const desabilitado = !marcado && cheio;
                  const corDoAvatar =
                    corPorAtleta.get(candidato.id) ??
                    'bg-carmim-600 text-on-primary';

                  return (
                    <label
                      key={candidato.id}
                      className={cx(
                        'flex min-h-[52px] items-center justify-between gap-space-3 p-space-4',
                        desabilitado
                          ? 'cursor-not-allowed opacity-60'
                          : 'cursor-pointer',
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-space-3">
                        <input
                          type="checkbox"
                          checked={marcado}
                          disabled={desabilitado}
                          onChange={() => aoAlternar(candidato)}
                          className="h-5 w-5 shrink-0 rounded-sm text-carmim-600 accent-carmim-600 focus:ring-carmim-600"
                        />
                        <span
                          aria-hidden="true"
                          className={cx(
                            'flex h-10 w-10 shrink-0 items-center justify-center rounded-full font-label text-label-lg',
                            corDoAvatar,
                          )}
                        >
                          {iniciaisDoNome(candidato.nome)}
                        </span>
                        <span className="flex min-w-0 flex-col">
                          <span className="break-words font-title text-title-lg text-on-surface">
                            {candidato.nome}
                          </span>
                          <span className="font-body text-body-sm text-on-surface-variant">
                            {posicaoExibida(candidato)}
                          </span>
                        </span>
                      </span>
                      <span className="shrink-0 rounded-full bg-sucesso-suave px-2.5 py-1 font-label text-[12px] font-bold text-sucesso">
                        Disponível
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

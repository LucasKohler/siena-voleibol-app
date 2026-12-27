import Link from 'next/link';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import {
  iniciaisDoNome,
  rotuloDaCategoria,
} from './formato';

// Identidade de apresentação de GET /api/atleta/inicio (D2). Posição
// secundária e camisa são opcionais na ficha; a categoria manda na variante e
// no rótulo de A07/A08. A frequência de treinos é opcional: quando a API não
// tem sessões encerradas elegíveis para calcular, o bloco some sem simular
// percentual nem barra.
export type AtletaDaHome = {
  name: string;
  primary_position: string;
  secondary_position: string | null;
  jersey_number: number | null;
};

export type CategoriaDaHome = {
  id: string;
  name: string;
  gender: string;
  level: string;
};

// Resumo financeiro de um estado acionável (open/overdue) da Home: contagem
// e soma inteira em centavos. O corpo atual sempre traz os dois estados,
// inclusive zerados; respostas antigas sem `charges` são lidas sem o bloco.
// O total continua um número no JSON, mas acima do inteiro seguro do
// JavaScript ele só é exato como bigint — a leitura da Home preserva o token
// bruto nesse caso; números pequenos (e os mocks legados) seguem `number`.
export type EstadoFinanceiroDaHome = {
  count: number;
  total_cents: number | bigint;
};

export type CobrancasDaHome = {
  open: EstadoFinanceiroDaHome;
  overdue: EstadoFinanceiroDaHome;
};

export type ResumoDaHome = {
  athlete: AtletaDaHome;
  category: CategoriaDaHome;
  charges?: CobrancasDaHome;
  frequencia_treinos_percentual?: number | null;
};

type Props = {
  atleta: AtletaDaHome;
  categoria: CategoriaDaHome;
  frequenciaTreinosPercentual?: number | null;
};

function frequenciaValida(valor: number | null | undefined): valor is number {
  return (
    typeof valor === 'number' &&
    Number.isInteger(valor) &&
    valor >= 0 &&
    valor <= 100
  );
}

export function ResumoDoAtleta({
  atleta,
  categoria,
  frequenciaTreinosPercentual,
}: Props) {
  const variante = categoria.level === 'base' ? 'base' : 'competicao';
  const mostrarFrequencia = frequenciaValida(frequenciaTreinosPercentual);
  const posicoes = [atleta.primary_position, atleta.secondary_position]
    .filter(
      (posicao): posicao is string =>
        typeof posicao === 'string' && posicao.trim() !== '',
    )
    .join(' · ');
  const camisa =
    atleta.jersey_number === null ? '' : ` · #${atleta.jersey_number}`;
  const numeroDeFundo =
    atleta.jersey_number === null ? null : String(atleta.jersey_number);

  return (
    <section
      aria-labelledby="titulo-resumo-do-atleta"
      data-variante={variante}
      className="relative flex flex-col gap-space-4 overflow-hidden rounded-xl bg-noite p-space-5 text-on-primary"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -right-10 -top-10 h-44 w-44 rounded-full bg-carmim-800/45 blur-2xl"
      />
      {numeroDeFundo !== null ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-4 top-2 select-none font-display text-[96px] font-extrabold leading-none text-on-primary/[0.06] tabular-nums"
        >
          {numeroDeFundo}
        </span>
      ) : null}

      <Link
        href="/meu-perfil"
        aria-label="Abrir Meu Perfil"
        className="siena-press relative z-10 flex items-center gap-space-4 max-[374px]:gap-space-3"
      >
        <span
          className={cx(
            'flex h-16 w-16 shrink-0 items-center justify-center rounded-full font-headline text-headline-md text-on-primary ring-2 ring-on-primary/20',
            variante === 'base' ? 'bg-avatar-petroleo' : 'bg-carmim-600',
          )}
        >
          {iniciaisDoNome(atleta.name)}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-space-1">
          <h2
            id="titulo-resumo-do-atleta"
            className="line-clamp-2 break-words font-headline text-headline-md text-on-primary max-[374px]:text-[20px]"
          >
            {atleta.name}
          </h2>
          <span className="truncate font-body text-body-sm text-pedra-300 tabular-nums">
            {posicoes}
            {camisa}
          </span>
          <span className="mt-0.5 inline-flex w-fit items-center gap-1.5 whitespace-nowrap rounded-full bg-on-primary/10 px-space-3 py-1 font-label text-[12px] font-bold text-on-primary max-[374px]:gap-1 max-[374px]:px-space-2 max-[374px]:text-[11px]">
            <Icone nome="shield" className="text-[14px]" />
            {rotuloDaCategoria(categoria)}
          </span>
        </span>
        <Icone
          nome="chevron_right"
          className="mt-1 self-start text-[18px] text-pedra-300"
        />
      </Link>

      {mostrarFrequencia ? (
        <div className="relative z-10 flex flex-col gap-space-2 border-t border-on-primary/10 pt-space-3">
          <div className="flex items-center justify-between gap-space-3">
            <span className="font-body text-body-sm text-pedra-300">
              Frequência em treinos
            </span>
            <div
              role="progressbar"
              aria-label="Frequência em treinos"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={frequenciaTreinosPercentual}
              aria-valuetext={`${frequenciaTreinosPercentual}%`}
              className="h-2 w-24 shrink-0 overflow-hidden rounded-full bg-on-primary/15"
            >
              <div
                className="siena-bar-fill h-full rounded-full bg-carmim-600"
                style={{ width: `${frequenciaTreinosPercentual}%` }}
              />
            </div>
          </div>
          <span className="font-title text-title-lg text-on-primary tabular-nums">
            {frequenciaTreinosPercentual}%
          </span>
        </div>
      ) : null}
    </section>
  );
}

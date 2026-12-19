'use client';

import { cx } from '@/lib/cx';
import type { ItemDaAgenda } from './agenda-do-atleta-api';
import {
  dataCivilDoInstante,
  diasDoMes,
  rotuloDaDataCivil,
  rotulosDaSemana,
} from './formato';

// Cor da marcação de cada origem na grade. A lista ordenada continua sendo
// a fonte textual dos itens; o ponto só anuncia, visualmente, que o dia tem
// atividade — e o nome acessível do botão diz quantas são.
const COR_DA_ORIGEM: Record<ItemDaAgenda['origem'], string> = {
  evento: 'bg-carmim-600',
  treino: 'bg-info',
  liga: 'bg-ouro',
};

type Props = {
  mes: string;
  itens: readonly ItemDaAgenda[];
  diaSelecionado: string | null;
  hoje: string;
  aoSelecionarDia: (dataCivil: string) => void;
};

// Grade mensal de A09 (DOM..SÁB, com os rótulos D S T Q Q S S). As
// marcações e a lista representam os mesmos itens do mês: selecionar um dia
// filtra a lista para aquele dia civil em America/Sao_Paulo, e selecionar
// de novo volta ao mês inteiro. Dias sem item também são focáveis e
// anunciam a própria data, para a leitura do calendário não depender de
// haver atividade.
export function CalendarioDoMes({
  mes,
  itens,
  diaSelecionado,
  hoje,
  aoSelecionarDia,
}: Props) {
  const dias = diasDoMes(mes);

  const itensPorDia = new Map<string, ItemDaAgenda[]>();
  for (const item of itens) {
    const civil = dataCivilDoInstante(item.inicio);
    if (civil === null) {
      continue;
    }
    const doDia = itensPorDia.get(civil) ?? [];
    doDia.push(item);
    itensPorDia.set(civil, doDia);
  }

  const primeiroDeslocamento = dias[0]?.deslocamento ?? 0;

  return (
    <section
      aria-label="Calendário do mês"
      className="flex flex-col gap-space-2 rounded-lg border border-outline bg-surface-container p-space-3"
    >
      <div aria-hidden="true" className="grid grid-cols-7">
        {rotulosDaSemana().map((rotulo, indice) => (
          <span
            key={`rotulo-${indice}`}
            className="flex items-center justify-center py-space-1 font-label text-[11px] font-bold tracking-wide text-on-surface-variant"
          >
            {rotulo}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-space-1">
        {Array.from({ length: primeiroDeslocamento }, (_, indice) => (
          <span key={`vazio-${indice}`} aria-hidden="true" />
        ))}
        {dias.map((dia) => {
          const doDia = itensPorDia.get(dia.data) ?? [];
          const selecionado = diaSelecionado === dia.data;
          const eHoje = dia.data === hoje;
          const rotuloData = rotuloDaDataCivil(dia.data);
          const nomeAcessivel =
            doDia.length === 0
              ? rotuloData
              : doDia.length === 1
                ? `${rotuloData}, 1 item`
                : `${rotuloData}, ${doDia.length} itens`;
          return (
            <button
              key={dia.data}
              type="button"
              aria-label={nomeAcessivel}
              aria-current={eHoje ? 'date' : undefined}
              aria-pressed={selecionado}
              onClick={() => aoSelecionarDia(dia.data)}
              className={cx(
                'siena-press relative flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-sm py-space-1 font-label text-label-lg tabular-nums',
                selecionado
                  ? 'bg-carmim-600 font-bold text-on-primary'
                  : eHoje
                    ? 'border border-carmim-600 font-bold text-carmim-600'
                    : 'text-on-surface',
              )}
            >
              <span>{dia.dia}</span>
              {doDia.length > 0 && (
                <span aria-hidden="true" className="flex items-center gap-0.5">
                  {doDia.slice(0, 3).map((item, indice) => (
                    <span
                      key={`${item.origem}-${item.id}-${indice}`}
                      className={cx(
                        'h-1.5 w-1.5 rounded-full',
                        selecionado ? 'bg-on-primary' : COR_DA_ORIGEM[item.origem],
                      )}
                    />
                  ))}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
}

import { cx } from '@/lib/cx';
import {
  estadoEfetivoDaEtapa,
  rotuloDoEstadoEfetivo,
  type EstadoEfetivoDaEtapa,
  type EtapaDoAdmin,
} from '../admin/etapas/etapa-admin-api';

// Selo da situação efetiva da etapa no seletor do atleta: disponibilidade
// aberta, aguardando a lista depois do prazo (inclusive com o job
// atrasado), lista publicada ou etapa cancelada. Os rótulos e a derivação
// são os de B04 por decisão 4 — a mesma etapa não muda de nome entre as
// telas — e só a apresentação é própria de A15/A16/A17.

const CLASSES_DO_ESTADO: Record<EstadoEfetivoDaEtapa, string> = {
  aberta: 'bg-sucesso-suave text-sucesso',
  aguardando_lista: 'bg-atencao-suave text-atencao',
  publicada: 'bg-info-suave text-info',
  cancelada: 'bg-surface-container-low text-on-surface-variant',
};

type Props = {
  etapa: EtapaDoAdmin;
  agora: Date;
};

export function SeloDeEstado({ etapa, agora }: Props) {
  const estado = estadoEfetivoDaEtapa(etapa, agora);

  return (
    <span
      className={cx(
        'inline-flex min-h-[28px] w-fit shrink-0 items-center rounded-full px-space-3 font-label text-label-sm',
        CLASSES_DO_ESTADO[estado],
      )}
    >
      {rotuloDoEstadoEfetivo(estado)}
    </span>
  );
}

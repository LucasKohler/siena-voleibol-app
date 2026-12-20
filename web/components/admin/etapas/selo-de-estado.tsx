import { cx } from '@/lib/cx';
import {
  estadoEfetivoDaEtapa,
  rotuloDoEstadoEfetivo,
  type EstadoEfetivoDaEtapa,
  type EtapaDoAdmin,
} from './etapa-admin-api';

// Selo da situação efetiva da etapa, compartilhado pela lista e pelo detalhe:
// disponibilidade aberta, aguardando a lista após o prazo, lista publicada ou
// etapa cancelada com o histórico preservado.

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
        'inline-flex min-h-[28px] w-fit items-center rounded-full px-space-3 font-label text-[12px] font-bold',
        CLASSES_DO_ESTADO[estado],
      )}
    >
      {rotuloDoEstadoEfetivo(estado)}
    </span>
  );
}

import Link from 'next/link';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';

// Sino do cabeçalho de A07/A08 e de B01 (D5). O alvo tem 44×44 px e a contagem
// só vira badge quando há aviso não lido; zero ou falha da contagem não simula
// pendência. O rótulo acessível anuncia o número quando ele existe.
export function rotuloDoSino(naoLidas: number | null): string {
  if (naoLidas === null || naoLidas === 0) {
    return 'Notificações';
  }
  return `Notificações, ${naoLidas} ${naoLidas === 1 ? 'não lida' : 'não lidas'}`;
}

export function SinoDeNotificacoes({
  href,
  naoLidas,
  className,
}: {
  href: string;
  naoLidas: number | null;
  className?: string;
}) {
  const contagem =
    naoLidas !== null && naoLidas > 0 ? naoLidas : null;

  return (
    <Link
      href={href}
      aria-label={rotuloDoSino(contagem)}
      className={cx(
        'siena-press relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-outline bg-surface-container text-on-surface',
        className,
      )}
    >
      <Icone nome="notifications" className="text-[22px]" />
      {contagem !== null ? (
        <span
          aria-hidden="true"
          className="absolute -right-0.5 -top-0.5 flex h-5 min-w-[20px] items-center justify-center rounded-full bg-carmim-600 px-1 font-label text-[11px] font-bold text-on-primary tabular-nums ring-2 ring-surface-container"
        >
          {contagem > 99 ? '99+' : contagem}
        </span>
      ) : null}
    </Link>
  );
}

import Link from 'next/link';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';

// Sino do cabeçalho de A07/A08 e de B01 (D5). O alvo tem 44×44 px e um ponto
// discreto marca a existência de avisos não lidos; zero ou falha da contagem
// não simula pendência. O rótulo acessível anuncia a contagem exata.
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
  const temNaoLidas = naoLidas !== null && naoLidas > 0;

  return (
    <Link
      href={href}
      aria-label={rotuloDoSino(temNaoLidas ? naoLidas : null)}
      className={cx(
        'siena-press relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-outline bg-surface-container text-on-surface',
        className,
      )}
    >
      <Icone nome="notifications" className="text-[22px]" />
      {temNaoLidas ? (
        <span
          aria-hidden="true"
          data-testid="ponto-de-nao-lidas"
          className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-carmim-600 ring-2 ring-surface-container"
        />
      ) : null}
    </Link>
  );
}

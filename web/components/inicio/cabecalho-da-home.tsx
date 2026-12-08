import Image from 'next/image';
import Link from 'next/link';
import escudo from '../../../assets/images/escudo_ae_siena.png';
import { Icone } from '@/components/ui/icone';
import { primeiroNome, saudacaoDoDia } from './formato';

// Cabeçalho de A07/A08: saudação e primeiro nome, sino para A21 e escudo para
// A18. Os dois alvos têm 44×44 px, como o cabeçalho da referência e a revisão
// de UX. O sino usa a contagem de não lidas do contrato de A21; quando a
// contagem é zero ou ainda não foi lida, não há badge nem pendência simulada.
function rotuloDoSino(naoLidas: number | null): string {
  if (naoLidas === null || naoLidas === 0) {
    return 'Notificações';
  }
  return `Notificações, ${naoLidas} ${naoLidas === 1 ? 'não lida' : 'não lidas'}`;
}

export function CabecalhoDaHome({
  nome,
  naoLidas,
}: {
  nome: string;
  naoLidas: number | null;
}) {
  const contagem = naoLidas !== null && naoLidas > 0 ? naoLidas : null;

  return (
    <header className="flex items-center justify-between gap-space-3">
      <div className="flex min-w-0 flex-col">
        <span className="font-body text-body-sm text-on-surface-variant">
          {saudacaoDoDia()}
        </span>
        <h1 className="truncate font-headline text-headline-lg text-on-surface">
          {primeiroNome(nome)}
        </h1>
      </div>
      <div className="flex shrink-0 items-center gap-space-2">
        <Link
          href="/notificacoes"
          aria-label={rotuloDoSino(contagem)}
          className="siena-press relative flex h-11 w-11 items-center justify-center rounded-full border border-outline bg-surface-container text-on-surface"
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
        <Link
          href="/clube"
          aria-label="Abrir O Clube"
          className="siena-press flex h-11 w-11 items-center justify-center rounded-full border border-outline bg-surface-container p-0.5"
        >
          <Image
            src={escudo}
            alt=""
            className="h-full w-full rounded-full object-contain"
          />
        </Link>
      </div>
    </header>
  );
}

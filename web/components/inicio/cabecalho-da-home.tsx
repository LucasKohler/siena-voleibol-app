import Image from 'next/image';
import Link from 'next/link';
import escudo from '../../../assets/images/escudo_ae_siena.png';
import { Icone } from '@/components/ui/icone';
import { primeiroNome, saudacaoDoDia } from './formato';

// Cabeçalho de A07/A08: saudação e primeiro nome, sino para A21 e escudo para
// A18. Os dois alvos têm 44×44 px, como o cabeçalho da referência e a revisão
// de UX. O indicador do sino é responsabilidade da central (Change 5); nesta
// entrega o sino é um atalho sem contagem simulada.
export function CabecalhoDaHome({ nome }: { nome: string }) {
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
          aria-label="Notificações"
          className="siena-press flex h-11 w-11 items-center justify-center rounded-full border border-outline bg-surface-container text-on-surface"
        >
          <Icone nome="notifications" className="text-[22px]" />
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

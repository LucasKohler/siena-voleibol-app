/// <reference types="next/image-types/global" />
import Image from 'next/image';
import escudo from '../../assets/images/escudo_ae_siena.png';

export default function PaginaInicial() {
  return (
    <main className="min-h-dvh flex flex-col items-center justify-center gap-space-6 px-space-6">
      <Image src={escudo} alt="Escudo do A.E. Siena Voleibol" />
      <h1 className="font-headline text-headline-lg text-on-surface text-center">
        A.E. Siena Voleibol
      </h1>
    </main>
  );
}

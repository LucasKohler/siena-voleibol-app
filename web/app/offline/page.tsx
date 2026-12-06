'use client';

/// <reference types="next/image-types/global" />
import Image from 'next/image';
import { Botao } from '../../components/ui/botao';
import escudo from '../../../assets/images/escudo_ae_siena.png';

export default function PaginaOffline() {
  return (
    <main className="min-h-dvh flex flex-col items-center justify-center gap-space-6 px-space-6 text-center">
      <Image src={escudo} alt="Escudo do A.E. Siena Voleibol" unoptimized />
      <h1 className="font-headline text-headline-lg text-on-surface">Sem conexão</h1>
      <p className="font-body text-body-lg text-on-surface-variant">
        Você está sem internet. Confira sua conexão e tente de novo.
      </p>
      <Botao variante="primario" onClick={() => window.location.reload()}>
        Tentar de novo
      </Botao>
    </main>
  );
}

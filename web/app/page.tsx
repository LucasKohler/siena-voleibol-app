/// <reference types="next/image-types/global" />
import Image from 'next/image';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import escudo from '../../assets/images/escudo_ae_siena.png';
import { BotaoSair } from '@/components/sessao/botao-sair';
import { Icone } from '@/components/ui/icone';
import { consultarSessao } from '@/lib/sessao';

// A01 · Boas-vindas, conforme screens/a01-boas-vindas/BoasVindas.html e D7.
// A proteção roda no servidor antes de renderizar a entrada: a API é a
// autoridade sobre a sessão e decide o destino de atletas e do admin. Um
// visitante, um cookie recusado e uma falha da API continuam vendo A01, sem
// depender da disponibilidade da API para a entrada do clube.

export default async function PaginaInicial() {
  const estado = await consultarSessao();

  if (estado?.role === 'athlete') {
    // Somente os estados com destino definido saem de A01. Atleta recusado
    // (sem área liberada) permanece na entrada com o controle de saída.
    if (estado.status === 'pending_approval') {
      redirect('/cadastro/em-analise');
    }
    if (estado.status === 'active') {
      redirect('/inicio');
    }
  }
  if (estado?.role === 'admin' && estado.status === 'active') {
    redirect('/admin/cadastros');
  }

  return (
    <div className="relative min-h-dvh bg-noite">
      {/* O layout raiz limita a coluna a 390 px; esta camada fixa estende o
          fundo noite por toda a viewport sem interferir na rolagem. */}
      <div
        className="pointer-events-none fixed inset-0 z-0 bg-noite"
        aria-hidden="true"
      />

      <main className="relative z-10 min-h-dvh md:min-h-[min(884px,100dvh)] w-full max-w-[390px] mx-auto px-space-5 py-space-8 flex flex-col justify-between overflow-hidden bg-noite text-on-primary">
        <div
          className="pointer-events-none absolute inset-0 overflow-hidden"
          aria-hidden="true"
        >
          <div className="absolute -top-24 left-1/2 -translate-x-1/2 w-[420px] h-[420px] rounded-full bg-carmim-800/35 blur-3xl" />
          <div className="absolute top-[116px] left-1/2 -translate-x-1/2 w-[236px] h-[236px] rounded-full border border-on-primary/10" />
          <div className="absolute top-20 left-1/2 -translate-x-1/2 w-[296px] h-[296px] rounded-full border border-on-primary/[0.06]" />
          <div className="absolute top-[56px] left-1/2 -translate-x-1/2 w-[356px] h-[356px] rounded-full border border-on-primary/[0.03]" />
        </div>

        <div className="h-space-4" />

        <section className="relative z-10 flex flex-col items-center text-center gap-space-6 siena-fade-slide">
          <div className="w-[152px] h-[152px] rounded-full bg-surface-container p-1 shadow-xl flex items-center justify-center ring-4 ring-on-primary/10">
            <Image
              src={escudo}
              alt="Escudo do A.E. Siena Voleibol"
              priority
              className="h-full w-full rounded-full object-contain"
            />
          </div>

          <div className="flex flex-col items-center gap-space-3">
            <span className="font-label text-label-sm uppercase text-carmim-200 tracking-widest">
              A.E. Siena · desde 2000
            </span>
            <h1 className="font-display text-display-lg-mobile text-on-primary text-balance">
              Seu time inteiro na palma da mão.
            </h1>
            <p className="font-body text-body-lg text-pedra-300 max-w-[300px] text-pretty">
              Treinos, convocações, agenda e cobranças do Siena Voleibol em um
              só lugar.
            </p>
          </div>
        </section>

        <section className="relative z-10 flex flex-col gap-space-3 pt-space-6 siena-fade-slide">
          {estado === null ? (
            <>
              <Link
                href="/login"
                className="siena-press min-h-[52px] w-full rounded-md bg-carmim-600 hover:bg-carmim-800 text-on-primary flex items-center justify-center gap-space-2 px-space-5"
              >
                <Icone nome="arrow_forward" className="text-[20px]" />
                <span className="font-label text-label-lg">Entrar</span>
              </Link>

              <form action="/api/auth/google/start" method="post">
                <button
                  type="submit"
                  className="siena-press min-h-[52px] w-full rounded-md bg-on-primary/10 hover:bg-on-primary/15 border border-on-primary/15 text-on-primary flex items-center justify-center gap-space-3 px-space-5"
                >
                  <svg
                    className="h-5 w-5 shrink-0"
                    viewBox="0 0 24 24"
                    aria-hidden="true"
                  >
                    <path
                      fill="#EA4335"
                      d="M12 5c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 1.09 14.97 0 12 0 7.39 0 3.44 2.64 1.54 6.5l3.66 2.84C6.06 6.73 8.79 5 12 5z"
                    />
                    <path
                      fill="#4285F4"
                      d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58l3.71 2.88c2.17-2 3.71-4.94 3.71-8.7z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.2 14.66A7.2 7.2 0 0 1 4.82 12c0-.93.16-1.83.38-2.66L1.54 6.5A11.96 11.96 0 0 0 0 12c0 1.93.46 3.75 1.54 5.5l3.66-2.84z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.71-2.88c-1.08.72-2.45 1.16-4.22 1.16-3.21 0-5.94-1.73-6.8-4.34L1.54 17.5C3.44 21.36 7.39 24 12 24z"
                    />
                  </svg>
                  <span className="font-label text-label-lg text-[15px]">
                    Continuar com Google
                  </span>
                </button>
              </form>

              <div className="pt-space-2 flex items-center justify-center gap-space-2">
                <span className="font-body text-body-sm text-pedra-300">
                  Sou novo no Siena ·
                </span>
                <Link
                  href="/cadastro/acesso"
                  className="siena-press min-h-[44px] inline-flex items-center px-space-1"
                >
                  <span className="font-label text-label-lg text-on-primary underline underline-offset-4 decoration-on-primary/40">
                    Criar conta
                  </span>
                </Link>
              </div>
            </>
          ) : (
            <div className="flex flex-col items-center gap-space-4">
              <p className="font-body text-body-lg text-pedra-300 text-center">
                Sua sessão está ativa. Saia para voltar à entrada do clube.
              </p>
              <BotaoSair className="w-full" />
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

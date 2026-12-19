'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ControleDePush } from '@/components/pwa/controle-de-push';
import { BotaoSair } from '@/components/sessao/botao-sair';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { DESTINO_DO_INICIO } from '@/lib/sessao-api';

// A06 · Cadastro em análise, conforme screens/a06-cadastro-analise/
// CadastroAnalise.html e D2/D7. A página lê o resumo da própria conta em
// GET /api/cadastro/em-analise, de mesma origem e sem cache. Enquanto o
// cadastro está pendente, A06 é a única tela funcional do atleta: a edição
// reabre A05 no modo de correção, a saída encerra a sessão e volta a A01 e o
// estado aprovado encaminha a /inicio. O opt-in de push do Change 4 aparece
// como ação explícita e independente, sem bloquear a tela quando o canal não
// está disponível.

type Resumo = {
  user_id: string;
  name: string;
  status: string;
  category_id: string;
  category_name: string;
  revision: number;
};

type Tela = 'carregando' | 'pronto' | 'erro' | 'sessao' | 'bloqueado';

const mensagemDeFalha =
  'Não foi possível carregar o cadastro agora. Tente novamente.';

export default function PaginaEmAnalise() {
  const router = useRouter();
  const [tela, setTela] = useState<Tela>('carregando');
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let ativo = true;

    async function carregar() {
      try {
        const resposta = await fetch('/api/cadastro/em-analise', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo) {
          return;
        }

        // Sessão recusada: nenhum dado de outra conta é renderizado e o
        // visitante volta ao login para autenticar de novo.
        if (resposta.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        // Papel diferente de atleta não tem A06: a tela apresenta o bloqueio
        // sem dados da conta e sem sugerir que há um cadastro enviado. A
        // entrada A01 encaminha cada papel ao seu destino.
        if (resposta.status === 403) {
          setTela('bloqueado');
          return;
        }
        if (!resposta.ok) {
          setTela('erro');
          return;
        }

        const dados = (await resposta.json().catch(() => null)) as
          | Resumo
          | null;
        if (!ativo) {
          return;
        }
        if (
          dados === null ||
          typeof dados.status !== 'string' ||
          typeof dados.category_name !== 'string'
        ) {
          setTela('erro');
          return;
        }

        // A aprovação é constatada no resumo e o atleta segue para a área
        // funcional pelo mesmo destino do login. O caminho é o mesmo nas
        // quatro categorias.
        if (dados.status === 'active') {
          router.replace(DESTINO_DO_INICIO);
          return;
        }
        if (dados.status !== 'pending_approval') {
          // Recusa ou estado desconhecido não pertencem a A06: a sessão não
          // autoriza nada além da análise pendente.
          setTela('sessao');
          router.replace('/login');
          return;
        }
        setResumo(dados);
        setTela('pronto');
      } catch {
        if (ativo) {
          setTela('erro');
        }
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // A releitura só acontece pelo botão "Tentar novamente"; o router não
    // entra nas dependências para não repetir a consulta a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tentativa]);

  function tentarNovamente() {
    setResumo(null);
    setTela('carregando');
    setTentativa((valor) => valor + 1);
  }

  if (tela === 'carregando') {
    return (
      <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex items-center justify-center bg-surface">
        <p role="status" className="font-body text-body-lg text-on-surface-variant">
          Carregando o seu cadastro…
        </p>
      </main>
    );
  }

  if (tela === 'sessao') {
    return (
      <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-8 flex flex-col items-center justify-center gap-space-4 bg-surface text-center">
        <h1 className="font-headline text-headline-lg text-on-surface">
          Sua sessão expirou
        </h1>
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Entre novamente para acompanhar a análise do seu cadastro.
        </p>
        <Link
          href="/login"
          className="siena-press min-h-[52px] w-full rounded-md bg-carmim-600 hover:bg-carmim-800 text-on-primary flex items-center justify-center gap-space-2 px-space-5 font-label text-label-lg"
        >
          Entrar
        </Link>
      </main>
    );
  }

  if (tela === 'bloqueado') {
    return (
      <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-8 flex flex-col items-center justify-center gap-space-4 bg-surface text-center">
        <h1 className="font-headline text-headline-lg text-on-surface">
          Área do atleta em análise
        </h1>
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Esta tela acompanha a análise do cadastro de atleta. A sua sessão
          pertence a outro papel, então não há ficha para mostrar aqui.
        </p>
        <Link
          href="/"
          className="siena-press min-h-[52px] w-full rounded-md border border-outline bg-surface-container text-carmim-600 flex items-center justify-center gap-space-2 px-space-5 font-label text-label-lg"
        >
          Voltar à entrada
        </Link>
        <BotaoSair className="w-full rounded" />
      </main>
    );
  }

  if (tela === 'erro' || resumo === null) {
    return (
      <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex flex-col justify-center gap-space-5 bg-surface">
        <h1 className="font-headline text-headline-lg text-on-surface">
          Não foi possível carregar o seu cadastro
        </h1>
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          {mensagemDeFalha}
        </p>
        <Botao
          variante="secundario"
          type="button"
          onClick={tentarNovamente}
          className="w-full rounded"
        >
          Tentar novamente
        </Botao>
        <BotaoSair className="w-full rounded" />
      </main>
    );
  }

  return (
    <main className="min-h-dvh w-full max-w-[390px] mx-auto px-space-5 py-space-5 flex flex-col justify-between gap-space-5 bg-surface siena-fade-slide">
      <div className="flex flex-col gap-space-5">
        <header className="flex flex-col gap-space-2 pt-space-4">
          <div className="grid grid-cols-4 gap-space-2" aria-hidden="true">
            <div className="h-1 rounded-full bg-carmim-600" />
            <div className="h-1 rounded-full bg-carmim-600" />
            <div className="h-1 rounded-full bg-carmim-600" />
            <div className="h-1 rounded-full bg-carmim-600" />
          </div>
          <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
            Etapa 4 de 4
          </span>
        </header>

        <section className="flex flex-col items-center text-center gap-space-5 py-space-6">
          <div className="w-24 h-24 rounded-full bg-sucesso-suave flex items-center justify-center">
            <div className="w-16 h-16 rounded-full bg-sucesso flex items-center justify-center">
              <svg
                className="w-8 h-8 text-on-sucesso"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={3}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path className="siena-check-draw" d="M5 13l4 4L19 7" />
              </svg>
            </div>
          </div>

          <div className="flex flex-col gap-space-2">
            <h1 className="font-headline text-headline-lg text-on-surface">
              Cadastro enviado!
            </h1>
            <p className="font-body text-body-lg text-on-surface-variant max-w-[300px] text-pretty">
              A comissão do Siena vai confirmar sua categoria. Acompanhe o
              estado por aqui: esta tela mostra a etapa atual da análise.
            </p>
          </div>

          <Card className="w-full flex flex-col gap-space-3 text-left">
            <span className="font-label text-label-sm uppercase text-on-surface-variant">
              Resumo
            </span>
            <div className="flex items-center justify-between gap-space-3">
              <span className="font-body text-body-lg text-on-surface-variant">
                Atleta
              </span>
              <span className="font-label text-label-lg text-on-surface text-right">
                {resumo.name}
              </span>
            </div>
            <div className="flex items-center justify-between gap-space-3">
              <span className="font-body text-body-lg text-on-surface-variant">
                Categoria
              </span>
              <span className="font-label text-label-lg text-on-surface text-right">
                {resumo.category_name}
              </span>
            </div>
            <div className="flex items-center justify-between gap-space-3">
              <span className="font-body text-body-lg text-on-surface-variant">
                Status
              </span>
              <span className="inline-flex items-center gap-1.5 px-space-3 py-1 rounded-full bg-info-suave text-info font-label text-[12px] font-bold">
                <span className="w-1.5 h-1.5 rounded-full bg-info" aria-hidden="true" />
                Em análise
              </span>
            </div>
          </Card>

          <ControleDePush finalidade="aprovacao" className="w-full text-left" />
        </section>
      </div>

      <footer className="flex flex-col gap-space-3">
        <div className="flex flex-col items-center gap-space-2">
          <Link
            href="/cadastro/categoria?editar=1"
            className="siena-press min-h-[52px] w-full rounded-md border border-outline bg-surface-container text-carmim-600 flex items-center justify-center gap-space-2 px-space-5 font-label text-label-lg"
          >
            Errei minha categoria · editar
          </Link>
          <p className="font-body text-body-sm text-on-surface-variant text-center text-pretty">
            A correção mantém a mesma solicitação na fila de aprovação.
          </p>
        </div>
        <BotaoSair className="w-full rounded" />
      </footer>
    </main>
  );
}

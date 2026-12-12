'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { useContagemDeNaoLidas } from '@/components/notificacoes/use-contagem-de-nao-lidas';
import { CabecalhoDaHome } from './cabecalho-da-home';
import { ResumoDoAtleta, type ResumoDaHome } from './resumo-do-atleta';
import { useEtapaAberta } from './use-etapa-aberta';
import { useProximoTreino } from './use-proximo-treino';
import {
  CardDaAgenda,
  CardDaEtapaAberta,
  CardDeCobrancas,
  CardDoProximoTreino,
} from './cards';

// A07/A08 · Início da categoria aprovada (D2). A página cliente lê a
// identidade de apresentação em GET /api/atleta/inicio, de mesma origem e sem
// cache. O recorte da categoria é sempre o da sessão na API; a Home não envia
// categoria na URL nem no corpo. Cada posição consulta a própria fonte e só
// substitui o conteúdo interno do seu card, sem acoplar os módulos entre si.
type Tela = 'carregando' | 'conteudo' | 'restrito' | 'sessao' | 'erro';

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

function texto(valor: unknown): valor is string {
  return typeof valor === 'string' && valor.trim() !== '';
}

function resumoValido(dados: unknown): dados is ResumoDaHome {
  if (!ehRegistro(dados)) {
    return false;
  }
  const atleta = dados.athlete;
  const categoria = dados.category;
  if (!ehRegistro(atleta) || !ehRegistro(categoria)) {
    return false;
  }
  return (
    texto(atleta.name) &&
    texto(atleta.primary_position) &&
    (atleta.secondary_position === null ||
      typeof atleta.secondary_position === 'string') &&
    (atleta.jersey_number === null ||
      (typeof atleta.jersey_number === 'number' &&
        Number.isInteger(atleta.jersey_number))) &&
    texto(categoria.id) &&
    texto(categoria.name) &&
    texto(categoria.gender) &&
    texto(categoria.level)
  );
}

export function PaginaInicio() {
  const router = useRouter();
  const [tela, setTela] = useState<Tela>('carregando');
  const [resumo, setResumo] = useState<ResumoDaHome | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const naoLidas = useContagemDeNaoLidas();
  // As posições 2 e 3 consultam as próprias fontes; as demais seguem o
  // vazio até o seu módulo substituir apenas o conteúdo do respectivo card.
  // A etapa aberta só consulta depois do resumo, recortada pela categoria
  // autorizada da sessão que ele devolveu.
  const proximoTreino = useProximoTreino();
  const etapaAberta = useEtapaAberta(resumo?.category.id ?? null);

  useEffect(() => {
    let ativo = true;

    async function carregar() {
      try {
        const resposta = await fetch('/api/atleta/inicio', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo) {
          return;
        }

        // Sessão recusada: nenhum dado da Home é renderizado e o atleta volta
        // ao login para autenticar de novo.
        if (resposta.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        // Sessão válida sem o papel de atleta ativo: a tela apresenta o
        // bloqueio sem exibir identidade ou categoria.
        if (resposta.status === 403) {
          setTela('restrito');
          return;
        }
        if (!resposta.ok) {
          setTela('erro');
          return;
        }

        const dados: unknown = await resposta.json().catch(() => null);
        if (!ativo) {
          return;
        }
        if (!resumoValido(dados)) {
          setTela('erro');
          return;
        }

        setResumo(dados);
        setTela('conteudo');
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
    // A releitura acontece pelo botão "Tentar novamente"; o router não entra
    // nas dependências para não repetir a consulta a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tentativa]);

  function tentarNovamente() {
    setTela('carregando');
    setTentativa((valor) => valor + 1);
  }

  if (tela === 'carregando') {
    return (
      <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <p
          role="status"
          className="font-body text-body-lg text-on-surface-variant"
        >
          Carregando sua Home…
        </p>
      </main>
    );
  }

  if (tela === 'erro') {
    return (
      <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
            <h1 className="font-title text-title-lg">
              Não foi possível carregar sua Home
            </h1>
          </div>
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            Tente novamente em instantes.
          </p>
          <Botao
            variante="secundario"
            type="button"
            onClick={tentarNovamente}
            className="rounded"
          >
            Tentar novamente
          </Botao>
        </Card>
      </main>
    );
  }

  if (tela === 'sessao') {
    return (
      <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <Card className="flex flex-col gap-space-3">
          <h1 className="font-title text-title-lg text-on-surface">
            Sua sessão expirou
          </h1>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Entre novamente para ver a sua Home.
          </p>
          <Link
            href="/login"
            className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
          >
            Entrar
          </Link>
        </Card>
      </main>
    );
  }

  if (tela === 'restrito' || resumo === null) {
    return (
      <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="lock" className="text-[22px] text-carmim-600" />
            <h1 className="font-title text-title-lg">Acesso restrito à Home</h1>
          </div>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Esta área é reservada aos atletas ativos do clube.
          </p>
          <Link
            href="/"
            className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
          >
            Voltar à entrada
          </Link>
        </Card>
      </main>
    );
  }

  return (
    <main className="siena-stagger flex w-full flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
      <CabecalhoDaHome nome={resumo.athlete.name} naoLidas={naoLidas} />
      <ResumoDoAtleta
        atleta={resumo.athlete}
        categoria={resumo.category}
      />
      <section
        aria-label="Módulos do Início"
        className="flex flex-col gap-space-3"
      >
        <CardDeCobrancas estado={{ estado: 'vazio' }} />
        <CardDoProximoTreino estado={proximoTreino} />
        <CardDaEtapaAberta estado={etapaAberta} />
        <CardDaAgenda estado={{ estado: 'vazio' }} />
      </section>
    </main>
  );
}

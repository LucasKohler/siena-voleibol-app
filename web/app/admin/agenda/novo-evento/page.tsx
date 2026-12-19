'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useCategoriaDoAdmin } from '@/components/admin/categoria-compartilhada';
import { useAdminId } from '@/components/admin/contexto-admin';
import {
  lerLinhasDoPainel,
  type LinhaDoPainel,
} from '@/components/admin/painel-api';
import { FormularioDeEvento } from '@/components/admin/agenda/formulario-de-evento';
import type { ResultadoDaMutacaoDeEvento } from '@/components/admin/agenda/agenda-admin-api';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { useToastOpcional } from '@/components/ui/toast';

// B08 · Admin Novo evento, conforme screens/b08-admin-evento/AdminEvento.html:
// a criação de evento é uma página inteira dedicada em vez de bottom sheet,
// com cabeçalho de retorno a /admin/agenda, seção clara do formulário e o
// botão de publicação visível no fluxo. O catálogo de categorias vem de
// GET /api/admin/painel e a categoria inicial é a compartilhada com B01/B02/
// B03/B04/B05/B06/B07; a API revalida sessão, papel e recorte em cada leitura
// e mutação. Publicar com sucesso confirma na tela e volta para a agenda.

type Tela = 'carregando' | 'pronto' | 'restrito' | 'sessao' | 'erro';

export default function PaginaAdminNovoEvento() {
  const router = useRouter();
  const adminId = useAdminId();
  const notificacao = useToastOpcional();
  const [tela, setTela] = useState<Tela>('carregando');
  const [linhas, setLinhas] = useState<LinhaDoPainel[] | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [sucesso, setSucesso] = useState<string | null>(null);
  const montado = useRef(true);

  useLayoutEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
    };
  }, []);

  useEffect(() => {
    let ativo = true;

    async function carregarPainel() {
      try {
        const resposta = await fetch('/api/admin/painel', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo) {
          return;
        }
        if (resposta.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        if (resposta.status === 403) {
          setTela('restrito');
          return;
        }
        if (!resposta.ok) {
          setTela('erro');
          return;
        }

        const dados = (await resposta.json().catch(() => null)) as unknown;
        if (!ativo) {
          return;
        }
        const lidas = lerLinhasDoPainel(dados);
        if (lidas === null) {
          setTela('erro');
          return;
        }
        setLinhas(lidas);
        setTela('pronto');
      } catch {
        if (ativo) {
          setTela('erro');
        }
      }
    }

    void carregarPainel();
    return () => {
      ativo = false;
    };
    // A consulta é refeita pela retentativa; o router não entra nas
    // dependências para não repetir a leitura a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tentativa]);

  const categorias = useMemo(
    () =>
      (linhas ?? []).map((linha) => ({
        id: linha.id,
        nome: linha.nome,
      })),
    [linhas],
  );

  const { categoriaId, pronta } = useCategoriaDoAdmin({
    adminId,
    categorias,
  });

  const nomeDaCategoriaInicial =
    categorias.find((categoria) => categoria.id === categoriaId)?.nome ??
    categoriaId ??
    '';

  function voltarParaAgenda() {
    router.push('/admin/agenda');
  }

  function concluirPublicacao(resultado: ResultadoDaMutacaoDeEvento) {
    if (!montado.current) {
      return;
    }
    if (resultado.tipo === 'criado') {
      const mensagem = 'Evento publicado na agenda.';
      setSucesso(mensagem);
      notificacao?.mostrar({ mensagem });
    }
    voltarParaAgenda();
  }

  function perderAcesso(status: number) {
    if (!montado.current) {
      return;
    }
    if (status === 401) {
      setTela('sessao');
      router.replace('/login');
      return;
    }
    setTela('restrito');
  }

  return (
    <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
      <main className="siena-fade-slide flex w-full flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-8">
        <header className="flex items-center justify-between">
          <Link
            href="/admin/agenda"
            aria-label="Voltar para a agenda"
            className="siena-press flex h-11 w-11 items-center justify-center rounded-full border border-outline bg-surface-container text-on-surface"
          >
            <Icone nome="close" className="text-[20px]" />
          </Link>
          <h1 className="font-title text-title-lg text-on-surface">
            Novo evento
          </h1>
          <div className="h-11 w-11" aria-hidden="true" />
        </header>

        {tela === 'carregando' && (
          <p
            role="status"
            className="font-body text-body-lg text-on-surface-variant"
          >
            Carregando as categorias…
          </p>
        )}

        {tela === 'restrito' && (
          <Card className="flex flex-col gap-space-3">
            <div className="flex items-center gap-space-2 text-on-surface">
              <Icone nome="lock" className="text-[22px] text-carmim-600" />
              <h2 className="font-title text-title-lg">
                Acesso restrito à administração
              </h2>
            </div>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Esta área é reservada aos administradores ativos do clube. A sua
              sessão não tem permissão para publicar eventos na agenda.
            </p>
          </Card>
        )}

        {tela === 'sessao' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Sua sessão expirou
            </h2>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Entre novamente para publicar eventos do clube.
            </p>
          </Card>
        )}

        {tela === 'erro' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Não foi possível carregar as categorias
            </h2>
            <p
              role="alert"
              className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
            >
              Tente novamente em instantes.
            </p>
            <Botao
              variante="secundario"
              type="button"
              onClick={() => {
                setTela('carregando');
                setLinhas(null);
                setTentativa((valor) => valor + 1);
              }}
              className="w-full"
            >
              Tentar novamente
            </Botao>
          </Card>
        )}

        {tela === 'pronto' && pronta && categoriaId !== null && (
          <section
            aria-label="Formulário de novo evento"
            className="flex flex-1 flex-col gap-space-4"
          >
            {sucesso !== null && notificacao === null && (
              <p
                role="status"
                className="rounded-md bg-sucesso-suave px-space-3 py-space-2 font-body text-body-sm text-sucesso"
              >
                {sucesso}
              </p>
            )}
            <FormularioDeEvento
              key={`criar-${categoriaId}`}
              categorias={categorias}
              categoriaInicial={categoriaId}
              nomeDaCategoriaInicial={nomeDaCategoriaInicial}
              emPaginaInteira
              aoFechar={voltarParaAgenda}
              aoAtualizar={voltarParaAgenda}
              aoConcluir={concluirPublicacao}
              aoPerderAcesso={perderAcesso}
            />
          </section>
        )}
      </main>
    </div>
  );
}

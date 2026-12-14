'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { BotaoSair } from '@/components/sessao/botao-sair';
import { SinoDeNotificacoes } from '@/components/notificacoes/sino-de-notificacoes';
import { useContagemDeNaoLidas } from '@/components/notificacoes/use-contagem-de-nao-lidas';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { useCategoriaDoAdmin } from './categoria-compartilhada';
import { useAdminId } from './contexto-admin';
import { lerLinhasDoPainel, type LinhaDoPainel } from './painel-api';
import { SeletorDeCategoria } from './seletor-de-categoria';

// B01 · Painel administrativo, conforme screens/b01-admin-painel/AdminPainel.html
// e D6. A API devolve as quatro categorias na ordem publicada, com zeros; a
// tela mantém o seletor fixo no topo, sincroniza a categoria por conta entre
// B01 e B02 e usa os totais confirmados pela API ao entrar e ao recuperar o
// foco. Presença, adimplência, atalhos de lançamento e próximos eventos da
// referência entram quando os módulos correspondentes chegarem.

type Tela = 'carregando' | 'painel' | 'restrito' | 'sessao' | 'erro';

export function PaginaAdminPainel() {
  const router = useRouter();
  const adminId = useAdminId();
  const naoLidas = useContagemDeNaoLidas();
  const [tela, setTela] = useState<Tela>('carregando');
  const [linhas, setLinhas] = useState<LinhaDoPainel[]>([]);
  const [tentativa, setTentativa] = useState(0);
  const [atualizando, setAtualizando] = useState(false);
  const [erroDaAtualizacao, setErroDaAtualizacao] = useState<string | null>(
    null,
  );
  const pedidoAtual = useRef(0);
  const linhasAtuais = useRef<LinhaDoPainel[]>([]);

  useEffect(() => {
    let ativo = true;
    const pedido = pedidoAtual.current + 1;
    pedidoAtual.current = pedido;

    async function carregar() {
      if (linhasAtuais.current.length > 0) {
        setAtualizando(true);
      }
      setErroDaAtualizacao(null);

      try {
        const resposta = await fetch('/api/admin/painel', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo || pedido !== pedidoAtual.current) {
          return;
        }

        // Sessão revogada ou papel perdido entre a renderização do layout e a
        // consulta: a tela não exibe totais e a API continua sendo a
        // autoridade sobre o acesso.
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
          throw new Error('painel indisponível');
        }

        const dados = (await resposta.json().catch(() => null)) as unknown;
        if (!ativo || pedido !== pedidoAtual.current) {
          return;
        }
        const lidas = lerLinhasDoPainel(dados);
        if (lidas === null) {
          throw new Error('resposta do painel inválida');
        }

        linhasAtuais.current = lidas;
        setLinhas(lidas);
        setTela('painel');
        setErroDaAtualizacao(null);
      } catch {
        if (!ativo || pedido !== pedidoAtual.current) {
          return;
        }
        if (linhasAtuais.current.length === 0) {
          setTela('erro');
        } else {
          setErroDaAtualizacao('Não foi possível atualizar o painel.');
        }
      } finally {
        if (ativo && pedido === pedidoAtual.current) {
          setAtualizando(false);
        }
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // A consulta é refeita pela retentativa e pelo foco/visibilidade; o router
    // não entra nas dependências para não repetir a leitura a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tentativa]);

  // Atualização ao recuperar o foco, como D6 exige: os totais são confirmados
  // pela API sem protocolo de tempo real, inclusive depois de decisões de B02.
  useEffect(() => {
    function aoRecuperarFoco() {
      setTentativa((valor) => valor + 1);
    }
    function aoMudarVisibilidade() {
      if (document.visibilityState === 'visible') {
        setTentativa((valor) => valor + 1);
      }
    }

    window.addEventListener('focus', aoRecuperarFoco);
    document.addEventListener('visibilitychange', aoMudarVisibilidade);
    return () => {
      window.removeEventListener('focus', aoRecuperarFoco);
      document.removeEventListener('visibilitychange', aoMudarVisibilidade);
    };
  }, []);

  const categorias = useMemo(
    () => linhas.map((linha) => ({ id: linha.id, nome: linha.nome })),
    [linhas],
  );
  const { categoriaId, selecionar } = useCategoriaDoAdmin({
    adminId,
    categorias,
  });
  const idSelecionada = categoriaId ?? categorias[0]?.id ?? null;
  const selecionada =
    linhas.find((linha) => linha.id === idSelecionada) ?? linhas[0] ?? null;
  const categoriasComContagem = useMemo(
    () =>
      linhas.map((linha) => ({
        id: linha.id,
        nome: linha.nome,
        atletasAtivos: linha.atletasAtivos,
        pendentes: linha.pendingTotal,
      })),
    [linhas],
  );

  function tentarNovamente() {
    linhasAtuais.current = [];
    setLinhas([]);
    setErroDaAtualizacao(null);
    setTela('carregando');
    setTentativa((valor) => valor + 1);
  }

  const pendentes = selecionada?.cadastrosPendentes ?? 0;
  const textoDoAtalho =
    pendentes === 0
      ? 'Nenhum cadastro aguardando você'
      : pendentes === 1
        ? '1 cadastro aguardando você'
        : `${pendentes} cadastros aguardando você`;

  return (
    <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
      <main className="flex w-full flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
        <header className="flex items-center justify-between gap-space-3">
          <div className="flex min-w-0 flex-col">
            <span className="font-label text-label-sm uppercase text-carmim-600">
              Olá · Admin
            </span>
            <h1 className="font-headline text-headline-lg text-on-surface">
              Painel
            </h1>
          </div>
          <div className="flex shrink-0 items-center gap-space-2">
            <div
              aria-hidden="true"
              className="flex h-11 w-11 items-center justify-center rounded-full bg-noite text-on-secondary"
            >
              <Icone nome="admin_panel_settings" className="text-[22px]" />
            </div>
            <SinoDeNotificacoes
              href="/admin/notificacoes"
              naoLidas={naoLidas}
            />
          </div>
        </header>

        {tela === 'carregando' && (
          <p
            role="status"
            className="font-body text-body-lg text-on-surface-variant"
          >
            Carregando o painel…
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
            <p className="text-pretty font-body text-body-lg text-on-surface-variant">
              Esta área é reservada aos administradores ativos do clube. A sua
              sessão não tem permissão para consultar o painel.
            </p>
            <Link
              href="/"
              className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
            >
              Voltar à entrada
            </Link>
          </Card>
        )}

        {tela === 'sessao' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Sua sessão expirou
            </h2>
            <p className="text-pretty font-body text-body-lg text-on-surface-variant">
              Entre novamente para consultar o painel do clube.
            </p>
            <Link
              href="/login"
              className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
            >
              Entrar
            </Link>
          </Card>
        )}

        {tela === 'erro' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Não foi possível carregar o painel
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
              onClick={tentarNovamente}
              className="rounded"
            >
              Tentar novamente
            </Botao>
          </Card>
        )}

        {tela === 'painel' && selecionada !== null && (
          <>
            <div
              data-testid="seletor-sticky"
              className="sticky top-0 z-20 -mx-space-5 border-b border-outline/60 bg-surface/95 px-space-5 py-space-2 backdrop-blur-md"
            >
              <SeletorDeCategoria
                categorias={categoriasComContagem}
                selecionada={idSelecionada}
                aoSelecionar={selecionar}
              />
            </div>

            {atualizando && (
              <p
                role="status"
                className="font-body text-body-sm text-on-surface-variant"
              >
                Atualizando o painel…
              </p>
            )}

            {erroDaAtualizacao !== null && (
              <div className="flex flex-col gap-space-2">
                <p
                  role="alert"
                  className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                >
                  {erroDaAtualizacao}
                </p>
                <Botao
                  variante="secundario"
                  type="button"
                  onClick={tentarNovamente}
                  className="rounded"
                >
                  Tentar novamente
                </Botao>
              </div>
            )}

            <section
              aria-label={`Resumo de ${selecionada.nome}`}
              className="siena-tab-swap grid grid-cols-2 gap-space-3"
            >
              <Card className="flex flex-col gap-space-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-sm bg-sucesso-suave text-sucesso">
                  <Icone nome="groups" className="text-[20px]" />
                </div>
                <div className="flex flex-col">
                  <span className="font-headline text-headline-lg text-on-surface tabular-nums">
                    {selecionada.atletasAtivos}
                  </span>
                  <span className="font-label text-[13px] text-on-surface">
                    Atletas ativos
                  </span>
                  <span className="font-body text-[12px] text-on-surface-variant">
                    {selecionada.nome}
                  </span>
                </div>
              </Card>

              <Card className="flex flex-col gap-space-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-sm bg-atencao-suave text-atencao">
                  <Icone nome="person_add" className="text-[20px]" />
                </div>
                <div className="flex flex-col">
                  <span className="font-headline text-headline-lg text-carmim-600 tabular-nums">
                    {pendentes}
                  </span>
                  <span className="font-label text-[13px] text-on-surface">
                    Cadastros pendentes
                  </span>
                  <span className="font-body text-[12px] text-on-surface-variant">
                    aguardando análise
                  </span>
                </div>
              </Card>
            </section>

            <Link
              href={`/admin/cadastros?category_id=${encodeURIComponent(selecionada.id)}`}
              className="siena-press flex items-center gap-space-3 rounded-lg border border-atencao/25 bg-atencao-suave p-space-4"
            >
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm bg-atencao text-on-atencao">
                <Icone nome="person_add" className="text-[22px]" />
              </div>
              <div className="flex flex-1 flex-col">
                <span className="font-label text-[15px] font-bold leading-snug text-on-surface">
                  {textoDoAtalho}
                </span>
                <span className="font-body text-body-sm text-atencao">
                  {pendentes === 0
                    ? 'Abrir a fila desta categoria'
                    : 'Confira categoria e aprove'}
                </span>
              </div>
              <Icone
                nome="chevron_right"
                className="text-[20px] text-atencao"
              />
            </Link>

            <Link
              href={`/admin/etapas?category_id=${encodeURIComponent(selecionada.id)}`}
              className="siena-press flex items-center gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4"
            >
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm bg-carmim-100 text-carmim-600">
                <Icone nome="emoji_events" className="text-[22px]" />
              </div>
              <div className="flex flex-1 flex-col">
                <span className="font-label text-[15px] font-bold leading-snug text-on-surface">
                  Etapas da liga
                </span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  Consultar as etapas desta categoria
                </span>
              </div>
              <Icone
                nome="chevron_right"
                className="text-[20px] text-on-surface-variant"
              />
            </Link>

            <Link
              href={`/admin/agenda?category_id=${encodeURIComponent(selecionada.id)}`}
              className="siena-press flex items-center gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4"
            >
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm bg-carmim-100 text-carmim-600">
                <Icone nome="calendar_today" className="text-[20px]" />
              </div>
              <div className="flex flex-1 flex-col">
                <span className="font-label text-[15px] font-bold leading-snug text-on-surface">
                  Agenda de eventos
                </span>
                <span className="font-body text-body-sm text-on-surface-variant">
                  Publicar e corrigir eventos desta categoria
                </span>
              </div>
              <Icone
                nome="chevron_right"
                className="text-[20px] text-on-surface-variant"
              />
            </Link>

            <BotaoSair className="w-full rounded" />
          </>
        )}
      </main>
    </div>
  );
}

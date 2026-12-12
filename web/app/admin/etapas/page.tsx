'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useCategoriaDoAdmin } from '@/components/admin/categoria-compartilhada';
import { useAdminId } from '@/components/admin/contexto-admin';
import {
  lerLinhasDoPainel,
  type LinhaDoPainel,
} from '@/components/admin/painel-api';
import { SeletorDeCategoria } from '@/components/admin/seletor-de-categoria';
import { DetalheDaEtapa } from '@/components/admin/etapas/detalhe-da-etapa';
import {
  escolherEtapaPadrao,
  lerEtapa,
  lerListaDeEtapas,
  type EtapaDoAdmin,
} from '@/components/admin/etapas/etapa-admin-api';
import { ListaDeEtapas } from '@/components/admin/etapas/lista-de-etapas';
import { SinoDeNotificacoes } from '@/components/notificacoes/sino-de-notificacoes';
import { useContagemDeNaoLidas } from '@/components/notificacoes/use-contagem-de-nao-lidas';
import { BotaoSair } from '@/components/sessao/botao-sair';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';

// B04 · Consulta administrativa de etapas (primeira parte da 5.1), conforme
// screens/b04-admin-etapa/AdminEtapa.html para a identidade e a decisão 4 do
// design: o seletor é o compartilhado por conta com B01/B02/B03, a lista vem
// de GET /api/admin/etapas?categoria=<slug> na categoria selecionada e o
// detalhe segue a seleção em GET /api/admin/etapas/{id}. Cada leitura carrega
// a categoria/ID que a originou e respostas tardias de outro recorte são
// descartadas, então trocar de categoria ou de etapa nunca mostra dado antigo.
// Sem taxa, rascunho ou ações de formulário nesta entrega: o slot de ações do
// detalhe fica pronto para o lote seguinte ligar criação, edição e
// cancelamento à revisão devolvida pela API.

type Tela = 'carregando' | 'pronto' | 'restrito' | 'sessao' | 'erro';

type ListaCarregada = {
  categoria: string;
  etapas: EtapaDoAdmin[];
};

type DetalheCarregado = {
  categoria: string;
  etapaId: string;
  etapa: EtapaDoAdmin;
};

const INTERVALO_DE_REVALIDACAO_MS = 60_000;

function ConteudoDasEtapas() {
  const router = useRouter();
  const parametrosDaUrl = useSearchParams();
  const adminId = useAdminId();
  const categoriaDaUrl = parametrosDaUrl.get('category_id');
  const naoLidas = useContagemDeNaoLidas();

  const [tela, setTela] = useState<Tela>('carregando');
  const [linhasDoPainel, setLinhasDoPainel] = useState<LinhaDoPainel[] | null>(
    null,
  );
  const [tentativaDoPainel, setTentativaDoPainel] = useState(0);

  const [tentativa, setTentativa] = useState(0);
  const [carregandoLista, setCarregandoLista] = useState(false);
  const [respostaDaLista, setRespostaDaLista] =
    useState<ListaCarregada | null>(null);
  const [erroDaLista, setErroDaLista] = useState<{
    categoria: string;
  } | null>(null);

  const [idSelecionado, setIdSelecionado] = useState<string | null>(null);
  const [carregandoDetalhe, setCarregandoDetalhe] = useState(false);
  const [respostaDoDetalhe, setRespostaDoDetalhe] =
    useState<DetalheCarregado | null>(null);
  const [erroDoDetalhe, setErroDoDetalhe] = useState<{
    categoria: string;
    etapaId: string;
  } | null>(null);

  const pedidoDoPainel = useRef(0);
  const pedidoDaLista = useRef(0);
  const pedidoDoDetalhe = useRef(0);

  // O catálogo de categorias vem do painel, como em B01 e B03: é ele que
  // alimenta o seletor compartilhado, inclusive os zeros de atletas e
  // pendências exibidos no controle.
  useEffect(() => {
    let ativo = true;
    const pedido = pedidoDoPainel.current + 1;
    pedidoDoPainel.current = pedido;

    async function carregarPainel() {
      try {
        const resposta = await fetch('/api/admin/painel', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo || pedido !== pedidoDoPainel.current) {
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
        if (!ativo || pedido !== pedidoDoPainel.current) {
          return;
        }
        const lidas = lerLinhasDoPainel(dados);
        if (lidas === null) {
          setTela('erro');
          return;
        }
        setLinhasDoPainel(lidas);
        setTela('pronto');
      } catch {
        if (ativo && pedido === pedidoDoPainel.current) {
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
  }, [tentativaDoPainel]);

  const categorias = useMemo(
    () =>
      (linhasDoPainel ?? []).map((linha) => ({
        id: linha.id,
        nome: linha.nome,
      })),
    [linhasDoPainel],
  );

  const {
    categoriaId: categoriaDaPagina,
    pronta: categoriaPronta,
    selecionar: selecionarCategoria,
  } = useCategoriaDoAdmin({
    adminId,
    categorias,
    inicial: categoriaDaUrl,
  });

  const categoriasComContagem = useMemo(
    () =>
      (linhasDoPainel ?? []).map((linha) => ({
        id: linha.id,
        nome: linha.nome,
        atletasAtivos: linha.atletasAtivos,
        pendentes: linha.pendingTotal,
      })),
    [linhasDoPainel],
  );

  // A lista pertence ao recorte que a originou. Trocar de categoria já esconde
  // os dados anteriores na derivação, sem esperar a nova consulta terminar.
  const listaDaCategoria =
    respostaDaLista !== null &&
    categoriaDaPagina !== null &&
    respostaDaLista.categoria === categoriaDaPagina
      ? respostaDaLista.etapas
      : [];
  const erroDaListaDaCategoria =
    erroDaLista !== null && erroDaLista.categoria === categoriaDaPagina;

  useEffect(() => {
    if (categoriaDaPagina === null) {
      return;
    }

    let ativo = true;
    const categoria = categoriaDaPagina;
    const pedido = pedidoDaLista.current + 1;
    pedidoDaLista.current = pedido;
    const vigente = () => ativo && pedido === pedidoDaLista.current;

    async function carregarLista() {
      setCarregandoLista(true);

      function registrarFalha() {
        setErroDaLista({ categoria });
      }

      try {
        const parametros = new URLSearchParams({ categoria });
        const resposta = await fetch(
          `/api/admin/etapas?${parametros.toString()}`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
          },
        );
        if (!vigente()) {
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
          registrarFalha();
          return;
        }

        const dados = (await resposta.json().catch(() => null)) as unknown;
        if (!vigente()) {
          return;
        }
        const etapas = lerListaDeEtapas(dados);
        if (etapas.some((etapa) => etapa.categoria !== categoria)) {
          // A API devolveu uma etapa fora do recorte pedido; a tela não mistura
          // categorias nem aproveita uma leitura inconsistente.
          registrarFalha();
          return;
        }
        setRespostaDaLista({ categoria, etapas });
        setErroDaLista(null);
      } catch {
        if (vigente()) {
          registrarFalha();
        }
      } finally {
        if (pedido === pedidoDaLista.current) {
          setCarregandoLista(false);
        }
      }
    }

    void carregarLista();
    return () => {
      ativo = false;
    };
    // A categoria compartilhada, a retentativa e a revalidação disparam a
    // consulta; o router não entra para não repetir a leitura a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoriaDaPagina, tentativa]);

  // A seleção é estável durante a revalidação: o ID escolhido permanece
  // enquanto existir na categoria. Quando some ou a categoria muda, a tela cai
  // na próxima etapa não cancelada (ou na última, se todas já passaram). A
  // escolha é derivada da lista atual, sem estado sincronizado por efeito.
  const idPadrao =
    escolherEtapaPadrao(listaDaCategoria, new Date())?.id ?? null;
  const idVisivel =
    idSelecionado !== null &&
    listaDaCategoria.some((etapa) => etapa.id === idSelecionado)
      ? idSelecionado
      : idPadrao;

  useEffect(() => {
    if (categoriaDaPagina === null || idVisivel === null) {
      // Invalida qualquer leitura em voo; o indicador de carregamento só é
      // exibido quando há uma etapa selecionada, então não precisa de estado
      // síncrono aqui.
      pedidoDoDetalhe.current += 1;
      return;
    }

    let ativo = true;
    const categoria = categoriaDaPagina;
    const etapaId = idVisivel;
    const pedido = pedidoDoDetalhe.current + 1;
    pedidoDoDetalhe.current = pedido;
    const vigente = () => ativo && pedido === pedidoDoDetalhe.current;

    async function carregarDetalhe() {
      setCarregandoDetalhe(true);

      function registrarFalha() {
        setErroDoDetalhe({ categoria, etapaId });
      }

      try {
        const resposta = await fetch(
          `/api/admin/etapas/${encodeURIComponent(etapaId)}`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
          },
        );
        if (!vigente()) {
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
          registrarFalha();
          return;
        }

        const dados = (await resposta.json().catch(() => null)) as unknown;
        if (!vigente()) {
          return;
        }
        const etapa = lerEtapa(dados);
        if (etapa.id !== etapaId || etapa.categoria !== categoria) {
          registrarFalha();
          return;
        }
        setRespostaDoDetalhe({ categoria, etapaId, etapa });
        setErroDoDetalhe(null);
      } catch {
        if (vigente()) {
          registrarFalha();
        }
      } finally {
        if (pedido === pedidoDoDetalhe.current) {
          setCarregandoDetalhe(false);
        }
      }
    }

    void carregarDetalhe();
    return () => {
      ativo = false;
    };
    // O detalhe acompanha a seleção e a revalidação; a identidade devolvida é
    // conferida antes de qualquer resultado tardio ser aceito.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoriaDaPagina, idVisivel, tentativa]);

  // Revalidação sem canal de tempo real: foco, retorno à aba visível e um
  // intervalo enquanto B04 está aberta, como em B03. É ela que apresenta a
  // transição para "aguardando lista" quando o prazo é atingido.
  useEffect(() => {
    function revalidar() {
      setTentativa((valor) => valor + 1);
    }
    function aoMudarVisibilidade() {
      if (document.visibilityState === 'visible') {
        revalidar();
      }
    }

    window.addEventListener('focus', revalidar);
    document.addEventListener('visibilitychange', aoMudarVisibilidade);
    const intervalo = window.setInterval(
      revalidar,
      INTERVALO_DE_REVALIDACAO_MS,
    );

    return () => {
      window.removeEventListener('focus', revalidar);
      document.removeEventListener('visibilitychange', aoMudarVisibilidade);
      window.clearInterval(intervalo);
    };
  }, []);

  const detalheDaSelecao =
    respostaDoDetalhe !== null &&
    respostaDoDetalhe.categoria === categoriaDaPagina &&
    respostaDoDetalhe.etapaId === idVisivel
      ? respostaDoDetalhe.etapa
      : null;
  const erroDoDetalheDaSelecao =
    erroDoDetalhe !== null &&
    erroDoDetalhe.categoria === categoriaDaPagina &&
    erroDoDetalhe.etapaId === idVisivel;

  function tentarNovamentePainel() {
    setTela('carregando');
    setLinhasDoPainel(null);
    setTentativaDoPainel((valor) => valor + 1);
  }

  function tentarNovamente() {
    setErroDaLista(null);
    setErroDoDetalhe(null);
    setTentativa((valor) => valor + 1);
  }

  const categoriaSelecionada =
    linhasDoPainel?.find((linha) => linha.id === categoriaDaPagina) ?? null;
  const mostrarConteudo = tela === 'pronto';
  const agora = new Date();

  return (
    <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
      <main className="flex w-full flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
        <header className="flex items-center justify-between gap-space-3">
          <div className="flex min-w-0 flex-col">
            <span className="font-label text-label-sm uppercase text-carmim-600">
              Gestão · Liga
            </span>
            <h1 className="font-headline text-headline-lg text-on-surface">
              Etapas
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
            Carregando as etapas…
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
              sessão não tem permissão para consultar as etapas.
            </p>
          </Card>
        )}

        {tela === 'sessao' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Sua sessão expirou
            </h2>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Entre novamente para consultar as etapas do clube.
            </p>
          </Card>
        )}

        {tela === 'erro' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Não foi possível carregar as etapas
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
              onClick={tentarNovamentePainel}
              className="rounded"
            >
              Tentar novamente
            </Botao>
          </Card>
        )}

        {mostrarConteudo && (
          <>
            {categoriaPronta &&
              categoriaDaPagina !== null &&
              categoriasComContagem.length > 0 && (
                <div className="flex flex-col gap-space-2">
                  <SeletorDeCategoria
                    categorias={categoriasComContagem}
                    selecionada={categoriaDaPagina}
                    aoSelecionar={selecionarCategoria}
                  />
                  <span className="font-body text-body-sm text-on-surface-variant">
                    A categoria selecionada também vale para o Painel, os
                    Cadastros e os Treinos.
                  </span>
                </div>
              )}

            {erroDaListaDaCategoria && (
              <Card className="flex flex-col gap-space-3">
                <p
                  role="alert"
                  className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                >
                  Não foi possível carregar as etapas desta categoria.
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

            {carregandoLista &&
              listaDaCategoria.length === 0 &&
              !erroDaListaDaCategoria && (
                <p
                  role="status"
                  className="font-body text-body-lg text-on-surface-variant"
                >
                  Carregando as etapas da categoria…
                </p>
              )}

            {!carregandoLista &&
              !erroDaListaDaCategoria &&
              listaDaCategoria.length === 0 &&
              categoriaPronta && (
                <Card className="flex flex-col items-center gap-space-3 text-center">
                  <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low">
                    <Icone
                      nome="emoji_events"
                      className="text-[26px] text-on-surface-variant"
                    />
                  </div>
                  <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                    Nenhuma etapa cadastrada nesta categoria.
                  </p>
                </Card>
              )}

            {listaDaCategoria.length > 0 && (
              <ListaDeEtapas
                etapas={listaDaCategoria}
                selecionadaId={idVisivel}
                agora={agora}
                aoSelecionar={setIdSelecionado}
              />
            )}

            {idVisivel !== null && detalheDaSelecao !== null && (
              <DetalheDaEtapa etapa={detalheDaSelecao} agora={agora} />
            )}

            {idVisivel !== null &&
              detalheDaSelecao === null &&
              erroDoDetalheDaSelecao &&
              !carregandoDetalhe && (
                <Card className="flex flex-col gap-space-3">
                  <p
                    role="alert"
                    className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                  >
                    Não foi possível carregar o detalhe desta etapa.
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

            {idVisivel !== null &&
              detalheDaSelecao === null &&
              !erroDoDetalheDaSelecao && (
                <p
                  role="status"
                  className="font-body text-body-lg text-on-surface-variant"
                >
                  Carregando a etapa…
                </p>
              )}

            {categoriaSelecionada !== null && (
              <p className="font-body text-body-sm text-on-surface-variant">
                Categoria: {categoriaSelecionada.nome}
              </p>
            )}
          </>
        )}

        <BotaoSair className="w-full rounded" />
      </main>
    </div>
  );
}

// useSearchParams exige um limite de Suspense para a pré-renderização da rota;
// o conteúdo continua inteiro no componente cliente acima.
export default function PaginaAdminEtapas() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
          <main className="w-full flex-1 px-space-5 pt-space-5 pb-space-5">
            <p
              role="status"
              className="font-body text-body-lg text-on-surface-variant"
            >
              Carregando as etapas…
            </p>
          </main>
        </div>
      }
    >
      <ConteudoDasEtapas />
    </Suspense>
  );
}

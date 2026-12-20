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
import { SinoDeNotificacoes } from '@/components/notificacoes/sino-de-notificacoes';
import { useContagemDeNaoLidas } from '@/components/notificacoes/use-contagem-de-nao-lidas';
import { BotaoSair } from '@/components/sessao/botao-sair';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { AbasDePresenca } from '@/components/admin/treinos/abas-de-presenca';
import {
  FormularioDeTreino,
  type ResultadoDoFormulario,
} from '@/components/admin/treinos/formulario-de-treino';
import { ResumoDoTreino } from '@/components/admin/treinos/resumo-do-treino';
import {
  escolherTreinoPadrao,
  lerDetalheDoTreino,
  lerListaDeTreinos,
  mesclarSessoes,
  type DetalheDoTreino,
  type SessaoDeTreino,
} from '@/components/admin/treinos/treino-admin-api';
import {
  formatarDataDoTreino,
  formatarHora,
} from '@/components/admin/treinos/formato';
import { BotaoDeLembrete } from './botao-de-lembrete';

// B03 · Administração de treinos, conforme screens/b03-admin-treinos/
// AdminTreinos.html e D1/D2. A página parte da categoria compartilhada com
// B01/B02 (a mesma chave por conta), lê GET /api/admin/treinos?categoria=<slug>,
// escolhe um treino de forma estável e acompanha o detalhe em
// GET /api/admin/treinos/{id}. Criação e edição usam datas e horas civis de São
// Paulo; a edição atua só no ID selecionado e respeita a revisão devolvida pela
// API. Ao recuperar o foco e periodicamente, listas e detalhe são relidos. Cada
// leitura carrega a categoria/ID que a originou e respostas tardias de outro
// recorte são descartadas, como D2 exige. O lembrete manual usa o contrato
// compartilhado da API e pertence ao treino/categoria que originou o pedido; o
// CTA da seleção atual informa a quantidade de atletas agendados. O sino usa a
// mesma contagem de não lidas de B01 e o anúncio padrão do componente.

type Tela = 'carregando' | 'pronto' | 'restrito' | 'sessao' | 'erro';

type ListaCarregada = {
  categoria: string;
  treinos: SessaoDeTreino[];
};

type DetalheCarregado = {
  categoria: string;
  treinoId: string;
  detalhe: DetalheDoTreino;
};

type FormularioAberto =
  | { modo: 'criar' }
  | { modo: 'editar'; sessao: SessaoDeTreino };

const INTERVALO_DE_REVALIDACAO_MS = 60_000;

function ConteudoDosTreinos() {
  const router = useRouter();
  const parametrosDaUrl = useSearchParams();
  const adminId = useAdminId();
  const categoriaDaUrl = parametrosDaUrl.get('category_id');
  // O sino de B03 usa a mesma contagem e o mesmo anúncio padrão de B01: a
  // leitura de GET /api/notificacoes?limit=1 não bloqueia a tela e zero ou
  // falha não simulam pendência.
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
    treinoId: string;
  } | null>(null);

  const [formulario, setFormulario] = useState<FormularioAberto | null>(null);

  const pedidoDoPainel = useRef(0);
  const pedidoDaLista = useRef(0);
  const pedidoDoDetalhe = useRef(0);
  const categoriaDoFormulario = useRef<string | null>(null);

  // O seletor de B03 é o mesmo de B01/B02 e usa o catálogo publicado pelo
  // painel, inclusive quando a categoria não tem treino ou cadastro.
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
      ? respostaDaLista.treinos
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
          `/api/admin/treinos?${parametros.toString()}`,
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
        const treinos = lerListaDeTreinos(dados);
        if (treinos.some((treino) => treino.categoria !== categoria)) {
          // A API devolveu uma sessão fora do recorte pedido; a tela não mistura
          // categorias nem aproveita uma leitura inconsistente.
          registrarFalha();
          return;
        }
        setRespostaDaLista({ categoria, treinos });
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
  // no primeiro treino ainda não encerrado (ou no último, se todos já
  // passaram). A escolha é derivada da lista atual, sem estado sincronizado por
  // efeito e sem repetir a leitura a cada render.
  const idPadrao =
    escolherTreinoPadrao(listaDaCategoria, new Date())?.id ?? null;
  const idVisivel =
    idSelecionado !== null &&
    listaDaCategoria.some((treino) => treino.id === idSelecionado)
      ? idSelecionado
      : idPadrao;
  const treinoSelecionado =
    listaDaCategoria.find((treino) => treino.id === idVisivel) ?? null;

  useEffect(() => {
    if (categoriaDaPagina === null || idVisivel === null) {
      // Invalida qualquer leitura em voo; o indicador de carregamento só é
      // exibido quando há uma sessão selecionada, então não precisa de estado
      // síncrono aqui.
      pedidoDoDetalhe.current += 1;
      return;
    }

    let ativo = true;
    const categoria = categoriaDaPagina;
    const treinoId = idVisivel;
    const pedido = pedidoDoDetalhe.current + 1;
    pedidoDoDetalhe.current = pedido;
    const vigente = () => ativo && pedido === pedidoDoDetalhe.current;

    async function carregarDetalhe() {
      setCarregandoDetalhe(true);

      function registrarFalha() {
        setErroDoDetalhe({ categoria, treinoId });
      }

      try {
        const resposta = await fetch(
          `/api/admin/treinos/${encodeURIComponent(treinoId)}`,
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
        const detalhe = lerDetalheDoTreino(dados);
        if (
          detalhe.sessao.id !== treinoId ||
          detalhe.sessao.categoria !== categoria
        ) {
          registrarFalha();
          return;
        }
        setRespostaDoDetalhe({ categoria, treinoId, detalhe });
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
  // intervalo enquanto B03 está aberta, como D2 pede.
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

  // Trocar a categoria compartilhada (inclusive por outra aba) fecha o
  // formulário, que pertence ao recorte em que foi aberto.
  useEffect(() => {
    if (categoriaDoFormulario.current !== categoriaDaPagina) {
      categoriaDoFormulario.current = categoriaDaPagina;
      setFormulario(null);
    }
  }, [categoriaDaPagina]);

  const detalheDaSelecao =
    respostaDoDetalhe !== null &&
    respostaDoDetalhe.categoria === categoriaDaPagina &&
    respostaDoDetalhe.treinoId === idVisivel
      ? respostaDoDetalhe.detalhe
      : null;
  const erroDoDetalheDaSelecao =
    erroDoDetalhe !== null &&
    erroDoDetalhe.categoria === categoriaDaPagina &&
    erroDoDetalhe.treinoId === idVisivel;
  const sessaoParaResumo = detalheDaSelecao?.sessao ?? treinoSelecionado;

  function tentarNovamentePainel() {
    setTela('carregando');
    setLinhasDoPainel(null);
    setTentativaDoPainel((valor) => valor + 1);
  }

  function tentarNovamenteLista() {
    setErroDaLista(null);
    setTentativa((valor) => valor + 1);
  }

  function perderAcesso(status: number) {
    setFormulario(null);
    if (status === 401) {
      setTela('sessao');
      router.replace('/login');
      return;
    }
    setTela('restrito');
  }

  function concluirFormulario(resultado: ResultadoDoFormulario) {
    if (resultado.tipo === 'criado') {
      const categoria = categoriaDaPagina;
      setRespostaDaLista((atual) =>
        atual !== null && atual.categoria === categoria
          ? {
              categoria: atual.categoria,
              treinos: mesclarSessoes(atual.treinos, resultado.treinos),
            }
          : atual,
      );
      const primeiro = resultado.treinos[0];
      if (primeiro !== undefined) {
        setIdSelecionado(primeiro.id);
      }
      setFormulario(null);
      setTentativa((valor) => valor + 1);
      return;
    }

    if (resultado.treino !== null) {
      const atualizado = resultado.treino;
      setRespostaDaLista((atual) =>
        atual !== null && atual.categoria === atualizado.categoria
          ? {
              categoria: atual.categoria,
              treinos: mesclarSessoes(atual.treinos, [atualizado]),
            }
          : atual,
      );
    }
    setFormulario(null);
    // A lista e o detalhe são relidos para confirmar a revisão devolvida pela
    // edição; a resposta imediata não substitui a leitura autoritativa.
    setTentativa((valor) => valor + 1);
  }

  function abrirEdicao() {
    const sessao = detalheDaSelecao?.sessao ?? treinoSelecionado;
    if (sessao === null) {
      return;
    }
    setFormulario({ modo: 'editar', sessao });
  }

  function atualizarDepoisDoConflito() {
    setFormulario(null);
    setTentativa((valor) => valor + 1);
  }

  const categoriaSelecionada =
    linhasDoPainel?.find((linha) => linha.id === categoriaDaPagina) ?? null;
  const mostrarConteudo = tela === 'pronto';

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-[390px] flex-1 flex-col bg-surface">
      <main className="siena-stagger flex w-full min-w-0 flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-8">
        <header className="flex items-center justify-between gap-space-3">
          <div className="flex min-w-0 flex-col">
            <span className="font-label text-label-sm uppercase text-carmim-600">
              Gestão
            </span>
            <h1 className="font-headline text-headline-lg text-on-surface">
              Treinos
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
            Carregando os treinos…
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
              sessão não tem permissão para administrar treinos.
            </p>
          </Card>
        )}

        {tela === 'sessao' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Sua sessão expirou
            </h2>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Entre novamente para administrar os treinos do clube.
            </p>
          </Card>
        )}

        {tela === 'erro' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Não foi possível carregar os treinos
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
              className="w-full min-h-[52px] rounded-lg"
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
                <div className="flex min-w-0 max-w-full flex-col gap-space-2">
                  <SeletorDeCategoria
                    categorias={categoriasComContagem}
                    selecionada={categoriaDaPagina}
                    aoSelecionar={selecionarCategoria}
                  />
                  <span className="font-body text-body-sm text-on-surface-variant">
                    A categoria selecionada também vale para o Painel e os
                    Cadastros.
                  </span>
                </div>
              )}

            <Botao
              variante="secundario"
              type="button"
              icone="add"
              onClick={() => setFormulario({ modo: 'criar' })}
              disabled={categoriaDaPagina === null}
              className="w-full min-h-[52px] rounded-lg"
            >
              Novo treino
            </Botao>

            {erroDaListaDaCategoria && (
              <Card className="flex flex-col gap-space-3">
                <p
                  role="alert"
                  className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                >
                  Não foi possível carregar os treinos desta categoria.
                </p>
                <Botao
                  variante="secundario"
                  type="button"
                  onClick={tentarNovamenteLista}
                  className="w-full min-h-[52px] rounded-lg"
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
                  Carregando os treinos da categoria…
                </p>
              )}

            {!carregandoLista &&
              !erroDaListaDaCategoria &&
              listaDaCategoria.length === 0 &&
              categoriaPronta && (
                <Card className="flex flex-col items-center gap-space-3 text-center">
                  <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low">
                    <Icone
                      nome="event_busy"
                      className="text-[26px] text-on-surface-variant"
                    />
                  </div>
                  <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                    Nenhum treino cadastrado nesta categoria. Crie o primeiro
                    treino para começar o acompanhamento.
                  </p>
                </Card>
              )}

            {listaDaCategoria.length > 0 && (
              <div
                role="group"
                aria-label="Treinos da categoria"
                className="flex w-full min-w-0 max-w-full gap-space-2 overflow-x-auto pb-1"
              >
                {listaDaCategoria.map((treino) => {
                  const rotulo = formatarDataDoTreino(treino.inicio, new Date());
                  const hora = formatarHora(treino.inicio);
                  const ativo = treino.id === idVisivel;
                  return (
                    <button
                      key={treino.id}
                      type="button"
                      aria-pressed={ativo}
                      aria-label={`${treino.titulo} · ${rotulo ?? ''} ${hora ?? ''}`}
                      onClick={() => setIdSelecionado(treino.id)}
                      className={`siena-press min-h-[44px] shrink-0 rounded-full border px-space-3 font-label text-label-lg tabular-nums ${
                        ativo
                          ? 'border-carmim-600 bg-carmim-100 text-carmim-800'
                          : 'border-outline bg-surface-container text-on-surface'
                      }`}
                    >
                      {rotulo ?? 'Treino'} · {hora ?? '--h--'}
                    </button>
                  );
                })}
              </div>
            )}

            {sessaoParaResumo !== null && (
              <ResumoDoTreino
                sessao={sessaoParaResumo}
                detalhe={detalheDaSelecao}
                carregando={idVisivel !== null && carregandoDetalhe}
                agora={new Date()}
                aoEditar={abrirEdicao}
              />
            )}

            {erroDoDetalheDaSelecao && (
              <Card className="flex flex-col gap-space-3">
                <p
                  role="alert"
                  className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                >
                  Não foi possível carregar os contadores e as justificativas
                  deste treino.
                </p>
                <Botao
                  variante="secundario"
                  type="button"
                  onClick={tentarNovamenteLista}
                  className="w-full min-h-[52px] rounded-lg"
                >
                  Tentar novamente
                </Botao>
              </Card>
            )}

            {detalheDaSelecao !== null && (
              <AbasDePresenca
                key={detalheDaSelecao.sessao.id}
                detalhe={detalheDaSelecao}
              />
            )}

            {detalheDaSelecao !== null && (
              // A chave remonta o CTA ao trocar de treino ou categoria; o
              // resultado de um POST antigo não altera a nova seleção. A
              // revisão e o início acompanham o detalhe sem remontar o botão,
              // para um 409 de prazo não sobreviver ao treino adiado.
              <BotaoDeLembrete
                key={`${detalheDaSelecao.sessao.categoria}:${detalheDaSelecao.sessao.id}`}
                treinoId={detalheDaSelecao.sessao.id}
                categoria={detalheDaSelecao.sessao.categoria}
                revisao={detalheDaSelecao.sessao.revisao}
                inicio={detalheDaSelecao.sessao.inicio}
                pendentes={detalheDaSelecao.totais.pending}
                respostaAberta={detalheDaSelecao.respostaAberta}
                aoPerderAcesso={perderAcesso}
              />
            )}

            {categoriaSelecionada !== null && (
              <p className="font-body text-body-sm text-on-surface-variant">
                Categoria: {categoriaSelecionada.nome}
              </p>
            )}
          </>
        )}

        <BotaoSair className="w-full min-h-[52px] rounded-lg" />
      </main>

      {formulario !== null && categoriaDaPagina !== null && (
        <FormularioDeTreino
          key={
            formulario.modo === 'editar'
              ? `editar-${formulario.sessao.id}`
              : 'criar'
          }
          categoria={categoriaDaPagina}
          nomeDaCategoria={categoriaSelecionada?.nome ?? categoriaDaPagina}
          sessao={formulario.modo === 'editar' ? formulario.sessao : undefined}
          aoFechar={() => setFormulario(null)}
          aoAtualizar={atualizarDepoisDoConflito}
          aoConcluir={concluirFormulario}
          aoPerderAcesso={perderAcesso}
        />
      )}
    </div>
  );
}

// useSearchParams exige um limite de Suspense para a pré-renderização da rota;
// o conteúdo continua inteiro no componente cliente acima.
export default function PaginaAdminTreinos() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
          <main className="w-full flex-1 px-space-5 pt-space-5 pb-space-5">
            <p
              role="status"
              className="font-body text-body-lg text-on-surface-variant"
            >
              Carregando os treinos…
            </p>
          </main>
        </div>
      }
    >
      <ConteudoDosTreinos />
    </Suspense>
  );
}

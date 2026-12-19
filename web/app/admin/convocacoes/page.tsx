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
import {
  escolherEtapaPadrao,
  estadoEfetivoDaEtapa,
  lerListaDeEtapas,
  mesclarEtapas,
  type EtapaDoAdmin,
} from '@/components/admin/etapas/etapa-admin-api';
import { ListaDeEtapas } from '@/components/admin/etapas/lista-de-etapas';
import {
  alternarSelecao,
  lerMontagemDeConvocacao,
  montarSelecionadosDaPublicacao,
  payloadDePublicacao,
  permiteSelecao,
  selecionadosEfetivosDaMontagem,
  totalDeVagas,
  type CandidatoDaConvocacao,
  type MontagemDeConvocacao,
  type ResultadoDaPublicacao,
  type SelecionadoConfirmadoDaPublicacao,
} from '@/components/admin/convocacoes/convocacao-admin-api';
import { ConfirmacaoDePublicacao } from '@/components/admin/convocacoes/confirmacao-de-publicacao';
import { ContextoDaEtapa } from '@/components/admin/convocacoes/contexto-da-etapa';
import { ListaDeGrupos } from '@/components/admin/convocacoes/lista-de-grupos';
import { SinoDeNotificacoes } from '@/components/notificacoes/sino-de-notificacoes';
import { useContagemDeNaoLidas } from '@/components/notificacoes/use-contagem-de-nao-lidas';
import { BotaoSair } from '@/components/sessao/botao-sair';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';

// B05 · Montar convocação, conforme screens/b05-admin-convocacao/
// AdminConvocacao.html para a organização visual e a decisão 4 do design:
// o seletor é o compartilhado com B01/B02/B03/B04, a etapa vem da lista da
// categoria (GET /api/admin/etapas?categoria=<slug>, a mesma de B04) e os
// seis grupos com vagas e disponíveis chegam de GET
// /api/admin/etapas/{id}/candidatos. A entrada pode trazer categoria e etapa
// na URL (?category_id=<slug>&etapa=<uuid>, como no link do detalhe de B04);
// etapa de outra categoria cai na etapa padrão da categoria vigente. Cada
// leitura carrega o recorte que a originou (categoria, etapa e revisão) e
// respostas tardias de outro recorte são descartadas pelo contador do
// pedido, inclusive numa volta A-B-A: a seleção também é rotulada pelo
// recorte e é limpa ao trocar etapa ou categoria, então nunca mistura
// montagens. Com disponibilidade aberta ou encerrada aguardando a lista, o
// admin prepara a seleção dentro das vagas de cada grupo; publicada e
// cancelada mostram o estado explícito sem oferecer seleção. A publicação
// (segunda parte da 5.2) só é oferecida com a etapa aguardando a lista
// pelo estado efetivo — inclusive com o job de encerramento atrasado —
// sobre uma leitura válida da montagem, e confirma em BottomSheet a
// seleção e a contagem capturadas na abertura antes do POST
// /api/admin/etapas/{id}/publicacao. Não há rascunho nem releitura
// administrativa da lista oficial neste recorte.

type Tela = 'carregando' | 'pronto' | 'restrito' | 'sessao' | 'erro';

type ListaCarregada = {
  categoria: string;
  etapas: EtapaDoAdmin[];
};

type MontagemCarregada = {
  categoria: string;
  etapaId: string;
  revisao: number;
  montagem: MontagemDeConvocacao;
};

type SelecaoGuardada = {
  categoria: string;
  etapaId: string;
  revisao: number;
  ids: string[];
};

// Confirmação de publicação aberta: etapa, revisão e convocados são os
// exibidos na abertura, e cada abertura tem um `acaoId` novo. Só a ação
// vigente pode concluir, perder acesso ou fechar; a resposta tardia de
// uma ação substituída — inclusive numa volta A-B-A à mesma etapa — não
// toca na tela, embora a gravação possa ter ocorrido no servidor, que
// nunca é revertido daqui.
type PublicacaoAberta = {
  categoria: string;
  etapa: EtapaDoAdmin;
  convocados: SelecionadoConfirmadoDaPublicacao[];
  acaoId: number;
};

const INTERVALO_DE_REVALIDACAO_MS = 60_000;

function ConteudoDasConvocacoes() {
  const router = useRouter();
  const parametrosDaUrl = useSearchParams();
  const adminId = useAdminId();
  // B04 usa `category_id` e o link do detalhe dela para cá também; a etapa
  // viaja em `etapa`. Os nomes antigos `categoria`/`etapa_id` continuam
  // aceitos para a mesma navegação.
  const categoriaDaUrl =
    parametrosDaUrl.get('categoria') ?? parametrosDaUrl.get('category_id');
  const etapaDaUrl =
    parametrosDaUrl.get('etapa') ?? parametrosDaUrl.get('etapa_id');
  const naoLidas = useContagemDeNaoLidas();

  const [tela, setTela] = useState<Tela>('carregando');
  const [linhasDoPainel, setLinhasDoPainel] =
    useState<LinhaDoPainel[] | null>(null);
  const [tentativaDoPainel, setTentativaDoPainel] = useState(0);

  const [tentativa, setTentativa] = useState(0);
  const [listaEmAndamento, setCarregandoLista] = useState(false);
  const [respostaDaLista, setRespostaDaLista] =
    useState<ListaCarregada | null>(null);
  const [erroDaLista, setErroDaLista] = useState<{
    categoria: string;
  } | null>(null);

  const [idSelecionado, setIdSelecionado] = useState<string | null>(
    etapaDaUrl,
  );
  const [montagemEmAndamento, setCarregandoMontagem] = useState(false);
  const [respostaDaMontagem, setRespostaDaMontagem] =
    useState<MontagemCarregada | null>(null);
  const [erroDaMontagem, setErroDaMontagem] = useState<{
    categoria: string;
    etapaId: string;
    revisao: number;
  } | null>(null);
  const [selecao, setSelecao] = useState<SelecaoGuardada | null>(null);
  const [publicacao, setPublicacao] = useState<PublicacaoAberta | null>(null);

  const pedidoDoPainel = useRef(0);
  const pedidoDaLista = useRef(0);
  const pedidoDaMontagem = useRef(0);
  const categoriaAnterior = useRef<string | null>(null);
  const etapaAnterior = useRef<string | null>(null);
  const categoriaAtual = useRef<string | null>(null);
  const proximaAcaoId = useRef(0);
  const acaoVigenteId = useRef<number | null>(null);

  // O catálogo de categorias vem do painel, como em B04: é ele que alimenta
  // o seletor compartilhado, inclusive os zeros exibidos no controle.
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
  const carregandoLista = categoriaDaPagina !== null && listaEmAndamento;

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
  // enquanto existir na categoria (a etapa da URL vale como escolha inicial
  // quando é desta categoria). Quando some ou a categoria muda, a tela cai
  // na próxima etapa não cancelada (ou na última, se todas já passaram).
  const idPadrao =
    escolherEtapaPadrao(listaDaCategoria, new Date())?.id ?? null;
  const idVisivel =
    idSelecionado !== null &&
    listaDaCategoria.some((etapa) => etapa.id === idSelecionado)
      ? idSelecionado
      : idPadrao;
  const etapaSelecionada =
    listaDaCategoria.find((etapa) => etapa.id === idVisivel) ?? null;

  const categoriaParaMontagem = categoriaDaPagina;
  const etapaIdParaMontagem = etapaSelecionada?.id ?? null;
  const revisaoParaMontagem = etapaSelecionada?.revisao ?? null;
  const estadoParaMontagem = etapaSelecionada?.estado ?? null;
  const carregandoMontagem =
    etapaIdParaMontagem !== null &&
    estadoParaMontagem !== 'published' &&
    estadoParaMontagem !== 'cancelled' &&
    montagemEmAndamento;

  useEffect(() => {
    if (
      categoriaParaMontagem === null ||
      etapaIdParaMontagem === null ||
      revisaoParaMontagem === null ||
      estadoParaMontagem === null
    ) {
      // Invalida qualquer leitura em voo. Sem etapa selecionada, o
      // indicador é omitido pela derivação acima.
      pedidoDaMontagem.current += 1;
      return;
    }
    if (estadoParaMontagem === 'published' || estadoParaMontagem === 'cancelled') {
      // Publicada e cancelada não montam seleção: nenhuma leitura de
      // candidatos é feita para oferecê-la, e uma resposta anterior em voo
      // é invalidada.
      pedidoDaMontagem.current += 1;
      return;
    }

    let ativo = true;
    const categoria = categoriaParaMontagem;
    const etapaId = etapaIdParaMontagem;
    const revisao = revisaoParaMontagem;
    const estadoPersistido = estadoParaMontagem;
    const pedido = pedidoDaMontagem.current + 1;
    pedidoDaMontagem.current = pedido;
    const vigente = () => ativo && pedido === pedidoDaMontagem.current;

    async function carregarMontagem() {
      setCarregandoMontagem(true);

      function registrarFalha() {
        setErroDaMontagem({ categoria, etapaId, revisao });
      }

      try {
        const resposta = await fetch(
          `/api/admin/etapas/${encodeURIComponent(etapaId)}/candidatos`,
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
        const montagem = lerMontagemDeConvocacao(dados);
        if (
          montagem.categoria !== categoria ||
          montagem.estado !== estadoPersistido ||
          montagem.revisao !== revisao
        ) {
          // A montagem não é do recorte pedido (a etapa mudou entre as duas
          // leituras): a tela não mistura contexto de uma revisão com
          // candidatos de outra.
          registrarFalha();
          return;
        }
        setRespostaDaMontagem({ categoria, etapaId, revisao, montagem });
        setErroDaMontagem(null);
        // A leitura válida na mesma revisão é a autoridade sobre quem
        // continua elegível: quem saiu das listas (ou ficou fora das vagas)
        // é removido do estado guardado já aqui, para não voltar sozinho se
        // a disponibilidade retornar; os demais marcados são preservados.
        setSelecao((anterior) => {
          if (
            anterior === null ||
            anterior.categoria !== categoria ||
            anterior.etapaId !== etapaId ||
            anterior.revisao !== revisao
          ) {
            return anterior;
          }
          const efetivos = selecionadosEfetivosDaMontagem(
            montagem,
            anterior.ids,
          );
          const iguais =
            efetivos.length === anterior.ids.length &&
            efetivos.every((id) => anterior.ids.includes(id));
          return iguais ? anterior : { ...anterior, ids: efetivos };
        });
      } catch {
        if (vigente()) {
          registrarFalha();
        }
      } finally {
        if (pedido === pedidoDaMontagem.current) {
          setCarregandoMontagem(false);
        }
      }
    }

    void carregarMontagem();
    return () => {
      ativo = false;
    };
    // A montagem acompanha categoria, etapa, revisão da lista e revalidação;
    // a identidade devolvida é conferida antes de qualquer resultado tardio
    // ser aceito.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    categoriaParaMontagem,
    etapaIdParaMontagem,
    revisaoParaMontagem,
    estadoParaMontagem,
    tentativa,
  ]);

  // Revalidação sem canal de tempo real: foco, retorno à aba visível e um
  // intervalo enquanto B05 está aberta, como em B04. É ela que apresenta a
  // transição pelo prazo e relê os disponíveis.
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

  // Trocar de etapa ou de categoria limpa a seleção preparada, inclusive
  // quando a troca vem de outra aba ou a etapa some da lista na revalidação:
  // voltar ao recorte anterior não ressuscita os marcados de antes. A
  // revisão entra pela derivação rotulada abaixo (revisão nova, seleção
  // invisível até o próximo toque).
  useEffect(() => {
    categoriaAtual.current = categoriaDaPagina;
    if (
      categoriaAnterior.current !== null &&
      categoriaAnterior.current !== categoriaDaPagina
    ) {
      setSelecao(null);
      acaoVigenteId.current = null;
      setPublicacao(null);
    }
    categoriaAnterior.current = categoriaDaPagina;
  }, [categoriaDaPagina]);

  useEffect(() => {
    if (
      etapaAnterior.current !== null &&
      etapaAnterior.current !== idVisivel
    ) {
      setSelecao(null);
      acaoVigenteId.current = null;
      setPublicacao(null);
    }
    etapaAnterior.current = idVisivel;
  }, [idVisivel]);

  const montagemDaSelecao =
    respostaDaMontagem !== null &&
    respostaDaMontagem.categoria === categoriaDaPagina &&
    respostaDaMontagem.etapaId === idVisivel &&
    etapaSelecionada !== null &&
    respostaDaMontagem.revisao === etapaSelecionada.revisao
      ? respostaDaMontagem.montagem
      : null;
  const erroDaMontagemDaSelecao =
    erroDaMontagem !== null &&
    erroDaMontagem.categoria === categoriaDaPagina &&
    erroDaMontagem.etapaId === idVisivel &&
    etapaSelecionada !== null &&
    erroDaMontagem.revisao === etapaSelecionada.revisao;

  const idsGuardados =
    selecao !== null &&
    selecao.categoria === categoriaDaPagina &&
    selecao.etapaId === idVisivel &&
    etapaSelecionada !== null &&
    selecao.revisao === etapaSelecionada.revisao
      ? selecao.ids
      : [];
  const selecionadosEfetivos =
    montagemDaSelecao !== null
      ? selecionadosEfetivosDaMontagem(montagemDaSelecao, idsGuardados)
      : [];
  const conjuntoSelecionados = new Set(selecionadosEfetivos);
  // Publicar exige leitura válida e assentada da etapa e da montagem:
  // revalidando qualquer uma das duas, com erro assentado em qualquer
  // uma ou sem montagem, nada é oferecido nem comparado como atual. É
  // esta mesma derivação que mantém o CTA bloqueado enquanto a releitura
  // disparada ao dispensar uma confirmação não assentar — e reabre só
  // depois de uma leitura válida, com a etapa ainda elegível.
  const leituraValidaParaPublicacao =
    montagemDaSelecao !== null &&
    !erroDaMontagemDaSelecao &&
    !carregandoMontagem &&
    !carregandoLista &&
    !erroDaListaDaCategoria;
  const convocadosAtuaisParaPublicacao =
    leituraValidaParaPublicacao && montagemDaSelecao !== null
      ? payloadDePublicacao(
          montarSelecionadosDaPublicacao(
            montagemDaSelecao,
            selecionadosEfetivos,
          ),
        )
      : null;

  function tentarNovamentePainel() {
    setTela('carregando');
    setLinhasDoPainel(null);
    setTentativaDoPainel((valor) => valor + 1);
  }

  function tentarNovamente() {
    setErroDaLista(null);
    // O erro da montagem não é limpo no clique: ele só sai quando uma
    // leitura válida chega. Até lá o snapshot com falha continua sem
    // oferecer seleção, mesmo que já exista uma montagem anterior.
    setTentativa((valor) => valor + 1);
  }

  // Abertura da confirmação: identidade nova que substitui qualquer ação
  // anterior ainda em voo. Trocar etapa ou categoria invalida a ação
  // vigente e fecha a confirmação do recorte anterior.
  function novaAcaoVigente(): number {
    proximaAcaoId.current += 1;
    acaoVigenteId.current = proximaAcaoId.current;
    return proximaAcaoId.current;
  }

  function invalidarAcaoVigente() {
    acaoVigenteId.current = null;
    setPublicacao(null);
  }

  function fecharPublicacao(acaoId: number) {
    if (acaoVigenteId.current !== acaoId) {
      return;
    }
    acaoVigenteId.current = null;
    setPublicacao(null);
  }

  function atualizarDepoisDeRetorno(acaoId: number) {
    if (acaoVigenteId.current !== acaoId) {
      return;
    }
    acaoVigenteId.current = null;
    setPublicacao(null);
    // A releitura é disparada já com os indicadores erguidos neste mesmo
    // commit: assim o CTA não reaparece habilitado entre o fechamento da
    // confirmação e o efeito que relê etapa e montagem. Os efeitos
    // limpam as flags ao assentarem esse par de leituras.
    setCarregandoLista(true);
    setCarregandoMontagem(true);
    setTentativa((valor) => valor + 1);
  }

  function perderAcesso(acaoId: number, status: number) {
    if (acaoVigenteId.current !== acaoId) {
      return;
    }
    acaoVigenteId.current = null;
    setPublicacao(null);
    if (status === 401) {
      setTela('sessao');
      router.replace('/login');
      return;
    }
    setTela('restrito');
  }

  // A publicação aceita entra na lista do recorte que a originou antes da
  // releitura autoritativa. As leituras já em voo são invalidadas antes
  // da reconciliação, para um snapshot anterior nunca reabrir a etapa
  // publicada nem ressuscitar a seleção escondida.
  function concluirPublicacao(
    acaoId: number,
    resultado: ResultadoDaPublicacao,
  ) {
    if (acaoVigenteId.current !== acaoId) {
      return;
    }
    acaoVigenteId.current = null;
    setPublicacao(null);
    if (categoriaAtual.current !== resultado.categoria) {
      return;
    }
    pedidoDaLista.current += 1;
    pedidoDaMontagem.current += 1;
    setCarregandoLista(false);
    setCarregandoMontagem(false);
    setSelecao(null);
    setRespostaDaMontagem(null);
    setErroDaMontagem(null);
    setRespostaDaLista((atual) =>
      atual !== null && atual.categoria === resultado.categoria
        ? {
            categoria: atual.categoria,
            etapas: mesclarEtapas(atual.etapas, [resultado.etapa]),
          }
        : { categoria: resultado.categoria, etapas: [resultado.etapa] },
    );
    setErroDaLista(null);
    setIdSelecionado(resultado.etapa.id);
    setTentativa((valor) => valor + 1);
  }

  function selecionarEtapa(etapaId: string) {
    setSelecao(null);
    invalidarAcaoVigente();
    setIdSelecionado(etapaId);
    setCarregandoLista(true);
    setCarregandoMontagem(true);
    setTentativa((valor) => valor + 1);
  }

  function alternarCandidato(candidato: CandidatoDaConvocacao) {
    if (
      categoriaDaPagina === null ||
      etapaSelecionada === null ||
      montagemDaSelecao === null ||
      erroDaMontagemDaSelecao
    ) {
      return;
    }
    const novos = alternarSelecao(
      montagemDaSelecao,
      idsGuardados,
      candidato,
    );
    setSelecao({
      categoria: categoriaDaPagina,
      etapaId: etapaSelecionada.id,
      revisao: montagemDaSelecao.revisao,
      ids: novos,
    });
  }

  const mostrarConteudo = tela === 'pronto';
  const agora = new Date();
  const estadoEfetivoSelecionada =
    etapaSelecionada !== null
      ? estadoEfetivoDaEtapa(etapaSelecionada, agora)
      : null;
  const selecaoPermitida =
    estadoEfetivoSelecionada !== null &&
    permiteSelecao(estadoEfetivoSelecionada);
  const totalSelecionados = selecionadosEfetivos.length;
  const vagasTotais =
    montagemDaSelecao !== null ? totalDeVagas(montagemDaSelecao) : 0;
  const totalDeCandidatos =
    montagemDaSelecao !== null
      ? montagemDaSelecao.grupos.reduce(
          (total, grupo) => total + grupo.candidatos.length,
          0,
        )
      : 0;

  // Só com a etapa aguardando a lista pelo estado efetivo (prazo atingido
  // inclusive com o estado persistido ainda aberto) e sobre leitura
  // válida: a seleção exibida vira o retrato confirmado na abertura.
  function abrirPublicacao() {
    if (
      categoriaDaPagina === null ||
      etapaSelecionada === null ||
      montagemDaSelecao === null ||
      !leituraValidaParaPublicacao ||
      estadoEfetivoSelecionada !== 'aguardando_lista' ||
      publicacao !== null
    ) {
      return;
    }
    const acaoId = novaAcaoVigente();
    setPublicacao({
      categoria: categoriaDaPagina,
      etapa: etapaSelecionada,
      convocados: montarSelecionadosDaPublicacao(
        montagemDaSelecao,
        selecionadosEfetivos,
      ),
      acaoId,
    });
  }

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-[390px] flex-1 flex-col bg-surface">
      <main className="siena-stagger flex w-full min-w-0 flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-8">
        <header className="flex items-center justify-between gap-space-3">
          <div className="flex min-w-0 flex-col">
            <span className="font-label text-label-sm uppercase text-carmim-600">
              Gestão · Liga
            </span>
            <h1 className="font-headline text-headline-lg text-on-surface">
              Convocações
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
            Carregando as convocações…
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
              sessão não tem permissão para consultar as convocações.
            </p>
          </Card>
        )}

        {tela === 'sessao' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Sua sessão expirou
            </h2>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Entre novamente para consultar as convocações do clube.
            </p>
          </Card>
        )}

        {tela === 'erro' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Não foi possível carregar as convocações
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
                    aoSelecionar={(categoriaId) => {
                      if (categoriaId !== categoriaDaPagina) {
                        setSelecao(null);
                        invalidarAcaoVigente();
                      }
                      selecionarCategoria(categoriaId);
                    }}
                  />
                  <span className="font-body text-body-sm text-on-surface-variant">
                    A categoria selecionada também vale para o Painel, os
                    Cadastros, os Treinos e as Etapas.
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
                formatoDoInicio="absoluto"
                aoSelecionar={selecionarEtapa}
              />
            )}

            {etapaSelecionada !== null && (
              <ContextoDaEtapa etapa={etapaSelecionada} agora={agora} />
            )}

            {etapaSelecionada !== null &&
              selecaoPermitida &&
              erroDaMontagemDaSelecao &&
              !carregandoMontagem && (
                <Card className="flex flex-col gap-space-3">
                  <p
                    role="alert"
                    className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                  >
                    Não foi possível carregar os candidatos desta etapa.
                  </p>
                  <Botao
                    variante="secundario"
                    type="button"
                    onClick={tentarNovamente}
                    className="w-full min-h-[52px] rounded-lg"
                  >
                    Tentar novamente
                  </Botao>
                </Card>
              )}

            {etapaSelecionada !== null &&
              selecaoPermitida &&
              ((montagemDaSelecao === null &&
                !erroDaMontagemDaSelecao) ||
                (erroDaMontagemDaSelecao && carregandoMontagem)) && (
                <p
                  role="status"
                  className="font-body text-body-lg text-on-surface-variant"
                >
                  Carregando os candidatos da etapa…
                </p>
              )}

            {etapaSelecionada !== null &&
              selecaoPermitida &&
              montagemDaSelecao !== null &&
              !erroDaMontagemDaSelecao && (
                <div className="flex flex-col gap-space-3">
                  <div className="flex items-baseline justify-between gap-space-3">
                    <h2 className="font-title text-title-lg text-on-surface">
                      Selecione os convocados
                    </h2>
                    <span
                      aria-hidden="true"
                      className="font-label text-label-lg text-carmim-600 tabular-nums"
                    >
                      {totalSelecionados} / {vagasTotais}
                    </span>
                  </div>
                  <p className="sr-only">
                    {totalSelecionados === 1
                      ? '1 selecionado'
                      : `${totalSelecionados} selecionados`}{' '}
                    de {vagasTotais} vagas no total
                  </p>

                  {totalDeCandidatos === 0 && (
                    <Card className="flex flex-col items-center gap-space-3 text-center">
                      <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low">
                        <Icone
                          nome="group_off"
                          className="text-[26px] text-on-surface-variant"
                        />
                      </div>
                      <p className="font-body text-body-lg text-on-surface-variant text-pretty">
                        Nenhum atleta disponível nesta etapa.
                      </p>
                    </Card>
                  )}

                  <ListaDeGrupos
                    montagem={montagemDaSelecao}
                    selecionados={conjuntoSelecionados}
                    aoAlternar={alternarCandidato}
                  />

                  {estadoEfetivoSelecionada === 'aguardando_lista' && (
                    <>
                      <Botao
                        variante="primario"
                        type="button"
                        icone="campaign"
                        disabled={
                          !leituraValidaParaPublicacao || publicacao !== null
                        }
                        onClick={abrirPublicacao}
                        className="w-full min-h-[52px] rounded-lg"
                      >
                        Publicar ({totalSelecionados})
                      </Botao>
                      {(carregandoLista || carregandoMontagem) && (
                        <p className="font-body text-body-sm text-on-surface-variant">
                          Atualizando os candidatos… aguarde a leitura atual
                          para publicar.
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

          </>
        )}

        <BotaoSair className="w-full min-h-[52px] rounded-lg" />
      </main>

      {publicacao !== null &&
        categoriaDaPagina === publicacao.categoria &&
        etapaSelecionada?.id === publicacao.etapa.id && (
          <ConfirmacaoDePublicacao
            key={`publicar-${publicacao.acaoId}-${publicacao.etapa.id}`}
            categoria={publicacao.categoria}
            nomeDaCategoria={
              linhasDoPainel?.find(
                (linha) => linha.id === publicacao.categoria,
              )?.nome ?? publicacao.categoria
            }
            etapa={publicacao.etapa}
            convocados={publicacao.convocados}
            categoriaAtual={categoriaDaPagina}
            etapaAtual={etapaSelecionada}
            estadoEfetivoAtual={estadoEfetivoSelecionada}
            convocadosAtuais={convocadosAtuaisParaPublicacao}
            leituraComErro={
              (erroDaMontagemDaSelecao || erroDaListaDaCategoria) &&
              !carregandoMontagem &&
              !carregandoLista
            }
            aoFechar={() => fecharPublicacao(publicacao.acaoId)}
            aoAtualizar={() => atualizarDepoisDeRetorno(publicacao.acaoId)}
            aoConcluir={(resultado) =>
              concluirPublicacao(publicacao.acaoId, resultado)
            }
            aoPerderAcesso={(status) =>
              perderAcesso(publicacao.acaoId, status)
            }
          />
        )}
    </div>
  );
}

// useSearchParams exige um limite de Suspense para a pré-renderização da rota;
// o conteúdo continua inteiro no componente cliente acima.
export default function PaginaAdminConvocacoes() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
          <main className="w-full flex-1 px-space-5 pt-space-5 pb-space-5">
            <p
              role="status"
              className="font-body text-body-lg text-on-surface-variant"
            >
              Carregando as convocações…
            </p>
          </main>
        </div>
      }
    >
      <ConteudoDasConvocacoes />
    </Suspense>
  );
}

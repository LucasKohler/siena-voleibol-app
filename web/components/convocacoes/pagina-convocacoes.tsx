'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import escudo from '../../../assets/images/escudo_ae_siena.png';
import { cx } from '@/lib/cx';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { useToast } from '@/components/ui/toast';
import { CartaoDaEtapa } from './cartao-da-etapa';
import { EstadoEmBreve } from './estado-em-breve';
import { EstadoCancelado } from './estados-da-etapa';
import { ListaPublicada } from './lista-publicada';
import { FormularioDeDisponibilidade } from './formulario-de-disponibilidade';
import { SeletorDeEtapas } from './seletor-de-etapas';
import {
  disponibilidadeEstaAberta,
  escolherEtapaInicial,
  lerListaDeEtapasDoAtleta,
  lerDetalheDoAtleta,
  lerDisponibilidadeDoAtleta,
  lerListaPublicadaDoAtleta,
  lerRespostaDeErro,
  telaDaEtapa,
  type DisponibilidadeDoAtleta,
  type DetalheDaEtapaDoAtleta,
  type EtapaDoAdmin,
  type ListaPublicadaDoAtleta,
} from './convocacoes-api';

type Tela = 'carregando' | 'conteudo' | 'restrito' | 'sessao';
type AbaDeConvocacoes = 'disponibilidade' | 'convocados';

function lerEtapaDaUrl(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const valor = new URLSearchParams(window.location.search).get('etapa');
  return valor !== null && valor.trim() !== '' ? valor : null;
}

const TEXTO_DA_RESPOSTA_INCERTA =
  'Não foi possível salvar sua disponibilidade. Confirme de novo somente depois que a leitura dos dados atuais voltar com sucesso.';

function textoDaRespostaRegistrada(
  disponibilidade: DisponibilidadeDoAtleta | null,
): string {
  if (disponibilidade === null) {
    return 'Você não registrou resposta para esta etapa.';
  }
  return disponibilidade.disponivel
    ? 'Sua resposta registrada: disponível'
    : 'Sua resposta registrada: indisponível';
}

// /convocacoes?etapa=<uuid> (decisão 4): a categoria, a elegibilidade e o
// estado efetivo vêm da sessão na API — a lista e o detalhe são lidos dela
// e a tela só decide A15/A17/publicada/cancelada a partir do que voltou,
// com o relógio local apenas fechando a janela no prazo entre releituras.
// Sem etapa na URL, a lista da categoria escolhe a aberta mais próxima. A
// seleção e a resposta são revalidadas ao recuperar o foco e depois de
// cada gravação (conflito ou resposta incerta inclusive); cada pedido
// carrega um número e o ID corrente, e o resultado tardio de outra etapa
// nunca altera a tela — o mesmo descarte vale para o PUT em voo.
// Publicada lê A16 do endpoint próprio (3.2) com o mesmo descarte por
// número, ID e categoria conferida contra o detalhe: trocar de etapa,
// cancelar na releitura ou falhar nunca deixa a lista anterior na tela.
export function PaginaConvocacoes() {
  const router = useRouter();
  const { mostrar } = useToast();
  // A query da rota é observada pelo hook do Next (não só pelo
  // popstate): a navegação cliente na mesma rota — o Link da barra para
  // /convocacoes já estando nela — rerenderiza esta mesma árvore com a
  // nova busca, sem remontar nem emitir popstate. A fronteira de
  // Suspense fica na página da rota, como nas demais telas com a query.
  const parametrosDaUrl = useSearchParams();
  const etapaDaUrlBruta = parametrosDaUrl.get('etapa');
  const etapaDaUrl =
    etapaDaUrlBruta !== null && etapaDaUrlBruta.trim() !== ''
      ? etapaDaUrlBruta
      : null;

  const [tela, setTela] = useState<Tela>('carregando');
  const [etapas, setEtapas] = useState<EtapaDoAdmin[] | null>(null);
  const [carregandoLista, setCarregandoLista] = useState(false);
  const [erroDaLista, setErroDaLista] = useState(false);
  const [tentativaDaLista, setTentativaDaLista] = useState(0);
  const [idSelecionado, setIdSelecionado] = useState<string | null>(
    etapaDaUrl,
  );
  const [idIndisponivel, setIdIndisponivel] = useState<string | null>(null);
  const [abaManual, setAbaManual] = useState<AbaDeConvocacoes | null>(null);
  const [lembretesPorEtapa, setLembretesPorEtapa] = useState<
    Record<string, boolean>
  >({});
  const [detalhe, setDetalhe] = useState<DetalheDaEtapaDoAtleta | null>(null);
  const [carregandoDetalhe, setCarregandoDetalhe] = useState(false);
  const [erroDoDetalhe, setErroDoDetalhe] = useState<string | null>(null);
  const [tentativaDoDetalhe, setTentativaDoDetalhe] = useState(0);
  const [listaPublicada, setListaPublicada] =
    useState<ListaPublicadaDoAtleta | null>(null);
  const [carregandoListaPublicada, setCarregandoListaPublicada] =
    useState(false);
  const [erroDaListaPublicada, setErroDaListaPublicada] = useState(false);
  const [tentativaDaListaPublicada, setTentativaDaListaPublicada] =
    useState(0);
  const [agora, setAgora] = useState<Date>(() => new Date());
  const [escolha, setEscolha] = useState<boolean | null>(null);
  const [alterando, setAlterando] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erroDaAcao, setErroDaAcao] = useState<string | null>(null);
  // Depois de resposta incerta, 409 ou 403 (prazo) a gravação fica
  // bloqueada até uma releitura bem-sucedida confirmar o estado canônico:
  // sem ela o formulário não aceita um novo PUT com a revisão capturada.
  // Se a releitura falhar, o bloqueio permanece e a recuperação é a nova
  // leitura pelo botão existente de tentar novamente.
  const [confirmacaoPendente, setConfirmacaoPendente] = useState(false);

  const idSelecionadoRef = useRef<string | null>(idSelecionado);
  const abaDisponibilidadeRef = useRef<HTMLButtonElement>(null);
  const abaConvocadosRef = useRef<HTMLButtonElement>(null);
  const idIndisponivelRef = useRef<string | null>(null);
  const etapasRef = useRef<EtapaDoAdmin[] | null>(null);
  // Último valor da query já aplicado à seleção: voltar/avançar e a
  // navegação cliente chegam pelos dois caminhos (popstate e
  // useSearchParams), e o eco da própria seleção manual — que grava a
  // query via replaceState — não pode reaplicar a troca nem limpar a
  // etapa que ela mesma acabou de selecionar.
  const ultimaEtapaDaUrl = useRef<string | null>(etapaDaUrl);
  const pedidoDaLista = useRef(0);
  const pedidoDoDetalhe = useRef(0);
  const pedidoDaListaPublicada = useRef(0);
  const mutacaoEmAndamento = useRef(false);
  const ultimaRevalidacao = useRef(0);
  // Último detalhe aplicado à tela: quando uma releitura traz outra etapa
  // ou outra revisão da disponibilidade, o formulário em curso é
  // descartado porque a revisão capturada já não vale.
  const ultimoDetalheAplicado = useRef<{
    id: string;
    revisao: number | null;
  } | null>(null);

  function definirSelecao(id: string | null) {
    idSelecionadoRef.current = id;
    setIdSelecionado(id);
  }

  function definirIndisponivel(id: string | null) {
    idIndisponivelRef.current = id;
    setIdIndisponivel(id);
  }

  // A lista de A16 pertence à etapa selecionada: trocar de etapa, voltar
  // no histórico ou aplicar um detalhe não publicado invalida o pedido em
  // voo e apaga a lista anterior antes de qualquer releitura.
  function limparListaPublicada() {
    pedidoDaListaPublicada.current += 1;
    setListaPublicada(null);
    setCarregandoListaPublicada(false);
    setErroDaListaPublicada(false);
  }

  function limparFormulario() {
    setEscolha(null);
    setAlterando(false);
    setConfirmacaoPendente(false);
    ultimoDetalheAplicado.current = null;
  }

  // Etapa cuja lista de A16 deve estar (ou vir a estar) na tela: só o
  // detalhe aplicado como publicado da seleção corrente dispara a leitura.
  const etapaPublicadaId =
    detalhe !== null && detalhe.etapa.estado === 'published'
      ? detalhe.etapa.id
      : null;

  function atualizarUrlDaEtapa(id: string | null) {
    if (typeof window === 'undefined') {
      return;
    }
    const url = new URL(window.location.href);
    if (id === null) {
      url.searchParams.delete('etapa');
    } else {
      url.searchParams.set('etapa', id);
    }
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );
  }

  function selecionarEtapa(id: string) {
    atualizarUrlDaEtapa(id);
    setAbaManual(null);
    if (
      idSelecionadoRef.current === id &&
      idIndisponivelRef.current === null
    ) {
      return;
    }
    definirIndisponivel(null);
    setCarregandoDetalhe(true);
    setErroDoDetalhe(null);
    setErroDaAcao(null);
    setDetalhe(null);
    limparFormulario();
    limparListaPublicada();
    definirSelecao(id);
  }

  // Aplica à seleção uma etapa vinda da URL por navegação externa
  // (query do Next ou popstate): remover o parâmetro sai da etapa
  // corrente — inclusive da lista publicada e do erro de link direto
  // para etapa indisponível — para a inicial da categoria já conhecida,
  // ou relê a lista para escolhê-la; um ID novo troca a etapa no ato,
  // sem conviver com detalhe, formulário ou lista da etapa anterior. O
  // ID que já é o selecionado é o eco da seleção manual (ou da escolha
  // automática da inicial) e não toca em nada.
  function aplicarEtapaDaUrl(id: string | null) {
    ultimaEtapaDaUrl.current = id;
    if (id !== null && id === idSelecionadoRef.current) {
      return;
    }
    if (
      id === null &&
      idSelecionadoRef.current === null &&
      idIndisponivelRef.current === null
    ) {
      return;
    }
    definirIndisponivel(null);
    setAbaManual(null);
    setErroDoDetalhe(null);
    setErroDaAcao(null);
    setDetalhe(null);
    limparFormulario();
    limparListaPublicada();
    definirSelecao(id);
    setCarregandoDetalhe(id !== null);
    if (id === null) {
      const conhecidas = etapasRef.current;
      if (conhecidas !== null) {
        const inicial = escolherEtapaInicial(conhecidas, new Date());
        if (inicial !== null) {
          selecionarEtapa(inicial.id);
        }
        return;
      }
      setCarregandoLista(true);
      setErroDaLista(false);
      setTentativaDaLista((valor) => valor + 1);
    }
  }

  function verEtapasDaCategoria() {
    definirIndisponivel(null);
    setAbaManual(null);
    setErroDoDetalhe(null);
    setErroDaAcao(null);
    setDetalhe(null);
    limparFormulario();
    limparListaPublicada();
    definirSelecao(null);
    setCarregandoDetalhe(false);
    atualizarUrlDaEtapa(null);

    if (etapas !== null) {
      const inicial = escolherEtapaInicial(etapas, new Date());
      if (inicial !== null) {
        selecionarEtapa(inicial.id);
      }
      return;
    }
    setCarregandoLista(true);
    setErroDaLista(false);
    setTentativaDaLista((valor) => valor + 1);
  }

  // Lista da categoria da sessão. Com um destino na URL ele continua
  // valendo mesmo fora da lista (o detalhe decide 404); sem destino, a
  // lista escolhe a etapa inicial. Numa releitura da mesma sessão, a
  // seleção corrente é preservada.
  useEffect(() => {
    let ativo = true;
    const pedido = pedidoDaLista.current + 1;
    pedidoDaLista.current = pedido;

    async function carregar() {
      try {
        const resposta = await fetch('/api/atleta/etapas', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo || pedido !== pedidoDaLista.current) {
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
          setErroDaLista(true);
          setTela('conteudo');
          return;
        }

        const lidas = lerListaDeEtapasDoAtleta(
          await resposta.json().catch(() => null),
        );
        if (!ativo || pedido !== pedidoDaLista.current) {
          return;
        }

        setEtapas(lidas);
        etapasRef.current = lidas;
        setErroDaLista(false);
        setCarregandoLista(false);
        setTela('conteudo');

        if (idIndisponivelRef.current !== null) {
          return;
        }
        if (idSelecionadoRef.current !== null) {
          return;
        }

        const inicial = escolherEtapaInicial(lidas, new Date());
        if (inicial === null) {
          setDetalhe(null);
          setCarregandoDetalhe(false);
          return;
        }
        selecionarEtapa(inicial.id);
      } catch {
        if (ativo && pedido === pedidoDaLista.current) {
          setErroDaLista(true);
          setCarregandoLista(false);
          setTela('conteudo');
        }
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tentativaDaLista]);

  // Detalhe da etapa selecionada. Cada pedido tem um número e um ID; a
  // resposta de outra etapa que chegue depois é descartada.
  useEffect(() => {
    if (idSelecionado === null) {
      return;
    }

    let ativo = true;
    const pedido = pedidoDoDetalhe.current + 1;
    pedidoDoDetalhe.current = pedido;
    const alvo = idSelecionado;

    async function carregar() {
      try {
        const resposta = await fetch(
          `/api/atleta/etapas/${encodeURIComponent(alvo)}`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
          },
        );
        if (
          !ativo ||
          pedido !== pedidoDoDetalhe.current ||
          idSelecionadoRef.current !== alvo
        ) {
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
        if (resposta.status === 404) {
          definirIndisponivel(alvo);
          setDetalhe(null);
          limparFormulario();
          limparListaPublicada();
          setTela('conteudo');
          return;
        }
        if (!resposta.ok) {
          setErroDoDetalhe('Não foi possível carregar esta etapa.');
          setTela('conteudo');
          return;
        }

        const lido = lerDetalheDoAtleta(
          await resposta.json().catch(() => null),
        );
        if (
          !ativo ||
          pedido !== pedidoDoDetalhe.current ||
          idSelecionadoRef.current !== alvo
        ) {
          return;
        }

        const anterior = ultimoDetalheAplicado.current;
        const revisaoLida = lido.disponibilidade?.revisao ?? null;
        // A escolha só sobrevive à releitura se ela ainda vale: mesma
        // revisão e disponibilidade ainda aberta. Com a disponibilidade
        // fechada (mesmo revisao igual) ou outra revisão, o formulário em
        // curso é descartado; o sucesso desta leitura sempre libera uma
        // nova gravação, porque o estado exibido é o canônico relido.
        if (
          anterior === null ||
          anterior.id !== lido.etapa.id ||
          anterior.revisao !== revisaoLida ||
          !disponibilidadeEstaAberta(lido, new Date())
        ) {
          setEscolha(null);
          setAlterando(false);
        }
        ultimoDetalheAplicado.current = {
          id: lido.etapa.id,
          revisao: revisaoLida,
        };
        setDetalhe(lido);
        // Releitura que deixa de ser publicada (cancelamento inclusive)
        // apaga a lista e invalida o pedido dela em voo: o estado
        // explícito novo nunca convive com nomes da leitura anterior.
        if (lido.etapa.estado !== 'published') {
          limparListaPublicada();
        }
        setConfirmacaoPendente(false);
        setErroDoDetalhe(null);
        setTela('conteudo');
      } catch {
        if (
          ativo &&
          pedido === pedidoDoDetalhe.current &&
          idSelecionadoRef.current === alvo
        ) {
          setErroDoDetalhe('Não foi possível carregar esta etapa.');
          setTela('conteudo');
        }
      } finally {
        if (
          ativo &&
          pedido === pedidoDoDetalhe.current &&
          idSelecionadoRef.current === alvo
        ) {
          setCarregandoDetalhe(false);
        }
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idSelecionado, tentativaDoDetalhe]);

  // Lista publicada de A16, lida somente quando o detalhe aplicado é a
  // etapa publicada da seleção corrente. Cada pedido tem número e ID e a
  // resposta é conferida contra o detalhe (mesmo ID e mesma categoria da
  // sessão) antes de valer: resultado tardio de outra etapa, cancelamento
  // entretanto aplicado ou etapa alheia nunca aparecem. Falha, resposta
  // inválida ou divergente na releitura (o 404 de etapa que deixou de ser
  // publicada ou de outra categoria inclusive) apaga a lista já lida no
  // ato: o detalhe paralelo, atrasado ou falho, nunca a ressuscita, e ela
  // só volta com uma leitura válida. A releitura pelo foco entra por
  // `tentativaDoDetalhe`; o botão de tentar de novo relê o
  // detalhe e a lista juntos, então uma corrida de cancelamento se resolve
  // no estado explícito em vez de insistir só na lista.
  useEffect(() => {
    if (etapaPublicadaId === null) {
      return;
    }

    let ativo = true;
    const pedido = pedidoDaListaPublicada.current + 1;
    pedidoDaListaPublicada.current = pedido;
    const alvo = etapaPublicadaId;
    const categoriaEsperada = detalhe?.etapa.categoria;

    async function carregar() {
      // Sem estado síncrono na abertura do efeito: sem lista lida a própria
      // A16 já se apresenta como carregando, e a limpeza de erro/
      // carregando da nova tentativa vem dos disparos (seleção, foco e
      // botão de tentar de novo) e do fim desta leitura.
      try {
        const resposta = await fetch(
          `/api/atleta/etapas/${encodeURIComponent(alvo)}/lista`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
          },
        );
        if (
          !ativo ||
          pedido !== pedidoDaListaPublicada.current ||
          idSelecionadoRef.current !== alvo
        ) {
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
          setListaPublicada(null);
          setErroDaListaPublicada(true);
          return;
        }

        const lida = lerListaPublicadaDoAtleta(
          await resposta.json().catch(() => null),
        );
        if (
          !ativo ||
          pedido !== pedidoDaListaPublicada.current ||
          idSelecionadoRef.current !== alvo
        ) {
          return;
        }
        if (
          lida.etapa.id !== alvo ||
          lida.etapa.categoria !== categoriaEsperada
        ) {
          setListaPublicada(null);
          setErroDaListaPublicada(true);
          return;
        }

        setListaPublicada(lida);
        setErroDaListaPublicada(false);
      } catch {
        if (
          ativo &&
          pedido === pedidoDaListaPublicada.current &&
          idSelecionadoRef.current === alvo
        ) {
          setListaPublicada(null);
          setErroDaListaPublicada(true);
        }
      } finally {
        if (
          ativo &&
          pedido === pedidoDaListaPublicada.current &&
          idSelecionadoRef.current === alvo
        ) {
          setCarregandoListaPublicada(false);
        }
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [etapaPublicadaId, tentativaDoDetalhe, tentativaDaListaPublicada]);

  // A URL também é lida no histórico: o link direto continua valendo ao
  // voltar e ao avançar, e uma alteração em curso é descartada na troca.
  // O mesmo destino aplicado entra pela query do Next logo abaixo; o
  // valor guardado em aplicarEtapaDaUrl impede a troca em dose dupla.
  useEffect(() => {
    function aoNavegarNoHistorico() {
      aplicarEtapaDaUrl(lerEtapaDaUrl());
    }

    window.addEventListener('popstate', aoNavegarNoHistorico);
    return () => {
      window.removeEventListener('popstate', aoNavegarNoHistorico);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Mudança da query pela navegação cliente do Next na mesma rota (sem
  // remontar nem popstate, como o toque na barra para /convocacoes): o
  // valor novo é aplicado uma vez; o valor já aplicado — inclusive o
  // eco da seleção manual gravada via replaceState — não reaplica nada.
  useEffect(() => {
    if (etapaDaUrl === ultimaEtapaDaUrl.current) {
      return;
    }
    aplicarEtapaDaUrl(etapaDaUrl);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [etapaDaUrl]);

  // Recuperar o foco revalida a lista e o detalhe (conflito e prazo
  // alheios entram pela releitura).
  useEffect(() => {
    function revalidar() {
      const instante = Date.now();
      if (instante - ultimaRevalidacao.current < 500) {
        return;
      }
      ultimaRevalidacao.current = instante;
      setAgora(new Date());
      setCarregandoListaPublicada(true);
      setTentativaDaLista((valor) => valor + 1);
      setTentativaDoDetalhe((valor) => valor + 1);
    }

    function aoMudarVisibilidade() {
      if (document.visibilityState === 'visible') {
        revalidar();
      }
    }

    document.addEventListener('visibilitychange', aoMudarVisibilidade);
    window.addEventListener('focus', revalidar);

    return () => {
      document.removeEventListener('visibilitychange', aoMudarVisibilidade);
      window.removeEventListener('focus', revalidar);
    };
  }, []);

  // O relógio local fecha a janela no instante exato do prazo da etapa
  // carregada: um timeout agendado para a fronteira, em vez de esperar o
  // próximo tick de um intervalo. Ao disparar, `agora` avança e o efeito
  // reagenda apenas se o novo prazo carregado ainda estiver por vir
  // (inclusive no teto de um timeout para prazos muito distantes). Se o
  // timer disparar antes da fronteira, `agora` ainda está anterior ao
  // prazo e o efeito reagenda pelo relógio atual (restante zero nesse
  // caso); só encerra quando o próprio `agora` já atinge o prazo.
  useEffect(() => {
    if (detalhe === null) {
      return;
    }
    const prazo = Date.parse(detalhe.etapa.prazoDisponibilidade);
    if (!Number.isFinite(prazo)) {
      return;
    }
    if (agora.getTime() >= prazo) {
      return;
    }
    const restante = Math.max(0, prazo - Date.now());
    const limiteDoTimeout = 2_147_483_647;
    const temporizador = window.setTimeout(() => {
      setAgora(new Date());
    }, Math.min(restante, limiteDoTimeout));
    return () => {
      window.clearTimeout(temporizador);
    };
  }, [detalhe, agora]);

  const aberta =
    detalhe !== null && disponibilidadeEstaAberta(detalhe, agora);
  const telaEtapa = detalhe !== null ? telaDaEtapa(detalhe, agora) : null;
  const abaPadrao: AbaDeConvocacoes =
    telaEtapa === 'publicada' ? 'convocados' : 'disponibilidade';
  const abaAtiva: AbaDeConvocacoes = abaManual ?? abaPadrao;

  // As abas são visões da mesma etapa selecionada: alternar entre
  // Disponibilidade e Convocados nunca troca a etapa. Em Convocados, uma
  // etapa publicada mostra A16 e uma etapa ainda não publicada mostra A17.
  function selecionarAba(aba: AbaDeConvocacoes) {
    setAbaManual(aba);
  }

  function aoTeclarNaAba(
    evento: KeyboardEvent<HTMLButtonElement>,
    abaDeOrigem: AbaDeConvocacoes,
  ) {
    if (evento.key !== 'ArrowLeft' && evento.key !== 'ArrowRight') {
      return;
    }
    evento.preventDefault();
    const proxima: AbaDeConvocacoes =
      abaDeOrigem === 'disponibilidade' ? 'convocados' : 'disponibilidade';
    setAbaManual(proxima);
    const alvo =
      proxima === 'convocados'
        ? abaConvocadosRef.current
        : abaDisponibilidadeRef.current;
    alvo?.focus();
  }

  function alternarLembrete(etapaId: string) {
    setLembretesPorEtapa((atuais) => ({
      ...atuais,
      [etapaId]: atuais[etapaId] !== true,
    }));
  }

  async function enviarDisponibilidade() {
    if (
      detalhe === null ||
      escolha === null ||
      mutacaoEmAndamento.current ||
      confirmacaoPendente
    ) {
      return;
    }

    const alvo = detalhe.etapa.id;
    const desejado = escolha;
    const revisaoEsperada = detalhe.disponibilidade?.revisao ?? 0;
    const aindaAtual = () => idSelecionadoRef.current === alvo;

    if (!disponibilidadeEstaAberta(detalhe, new Date())) {
      setAgora(new Date());
      setErroDaAcao(
        'O prazo para responder terminou. Confirme de novo somente depois que a leitura dos dados atuais voltar com sucesso.',
      );
      setConfirmacaoPendente(true);
      setTentativaDoDetalhe((valor) => valor + 1);
      return;
    }

    mutacaoEmAndamento.current = true;
    setSalvando(true);
    setErroDaAcao(null);

    try {
      const resposta = await fetch(
        `/api/atleta/etapas/${encodeURIComponent(alvo)}/disponibilidade`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            disponivel: desejado,
            revisao: revisaoEsperada,
          }),
          cache: 'no-store',
          credentials: 'same-origin',
        },
      );

      if (resposta.status === 401) {
        if (aindaAtual()) {
          setTela('sessao');
          router.replace('/login');
        }
        return;
      }

      if (!resposta.ok) {
        const erro = await lerRespostaDeErro(resposta);
        if (
          resposta.status === 403 &&
          erro.mensagem === 'operação não permitida'
        ) {
          if (aindaAtual()) {
            setTela('restrito');
          }
          return;
        }
        if (!aindaAtual()) {
          return;
        }
        if (resposta.status === 409) {
          // A escolha fica preservada e a gravação bloqueada até a
          // releitura confirmar a revisão canônica (que então descarta
          // a escolha); nada afirma que os dados já foram atualizados.
          setErroDaAcao(
            'Sua disponibilidade foi alterada em outro dispositivo. Confirme de novo somente depois que a leitura dos dados atuais voltar com sucesso.',
          );
          setConfirmacaoPendente(true);
          setTentativaDoDetalhe((valor) => valor + 1);
          return;
        }
        if (resposta.status === 403) {
          setErroDaAcao(
            'O prazo para responder terminou. Confirme de novo somente depois que a leitura dos dados atuais voltar com sucesso.',
          );
          setConfirmacaoPendente(true);
          setTentativaDoDetalhe((valor) => valor + 1);
          return;
        }
        // Falha recuperável ou resposta incerta: nada é confirmado ao
        // atleta — a etapa é relida e ele decide de novo sobre os dados
        // canônicos, com a escolha preservada quando a revisão não mudou.
        // Até essa leitura voltar, confirmar de novo fica bloqueado.
        setErroDaAcao(TEXTO_DA_RESPOSTA_INCERTA);
        setConfirmacaoPendente(true);
        setTentativaDoDetalhe((valor) => valor + 1);
        return;
      }

      let gravada: DisponibilidadeDoAtleta;
      try {
        gravada = lerDisponibilidadeDoAtleta(
          await resposta.json().catch(() => null),
        );
      } catch {
        if (aindaAtual()) {
          setErroDaAcao(TEXTO_DA_RESPOSTA_INCERTA);
          setConfirmacaoPendente(true);
          setTentativaDoDetalhe((valor) => valor + 1);
        }
        return;
      }

      if (!aindaAtual()) {
        return;
      }
      setDetalhe((atual) =>
        atual === null || atual.etapa.id !== alvo
          ? atual
          : { ...atual, disponibilidade: gravada },
      );
      ultimoDetalheAplicado.current = {
        id: alvo,
        revisao: gravada.revisao,
      };
      setAlterando(false);
      setEscolha(null);
      setErroDaAcao(null);
      mostrar({
        mensagem: gravada.disponivel
          ? 'Disponibilidade registrada'
          : 'Indisponibilidade registrada',
      });
      setTentativaDoDetalhe((valor) => valor + 1);
    } catch {
      if (aindaAtual()) {
        setErroDaAcao(TEXTO_DA_RESPOSTA_INCERTA);
        setConfirmacaoPendente(true);
        setTentativaDoDetalhe((valor) => valor + 1);
      }
    } finally {
      mutacaoEmAndamento.current = false;
      setSalvando(false);
    }
  }

  function abrirAlteracao() {
    if (
      detalhe === null ||
      detalhe.disponibilidade === null ||
      confirmacaoPendente
    ) {
      return;
    }
    if (!disponibilidadeEstaAberta(detalhe, new Date())) {
      setAgora(new Date());
      return;
    }
    setErroDaAcao(null);
    setAbaManual('disponibilidade');
    setEscolha(detalhe.disponibilidade.disponivel);
    setAlterando(true);
  }

  function cancelarAlteracao() {
    setErroDaAcao(null);
    setEscolha(null);
    setAlterando(false);
  }

  function tentarListaNovamente() {
    setErroDaLista(false);
    setCarregandoLista(true);
    setTentativaDaLista((valor) => valor + 1);
  }

  function tentarListaPublicadaNovamente() {
    setErroDaListaPublicada(false);
    setCarregandoListaPublicada(true);
    setTentativaDaListaPublicada((valor) => valor + 1);
    setTentativaDoDetalhe((valor) => valor + 1);
  }

  function tentarDetalheNovamente() {
    setErroDoDetalhe(null);
    setCarregandoDetalhe(true);
    setTentativaDoDetalhe((valor) => valor + 1);
  }

  if (tela === 'sessao') {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-6">
        <Card className="flex flex-col gap-space-3">
          <h1 className="font-title text-title-lg text-on-surface">
            Sua sessão expirou
          </h1>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Entre novamente para ver as suas convocações.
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

  if (tela === 'restrito') {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-6">
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="lock" className="text-[22px] text-carmim-600" />
            <h1 className="font-title text-title-lg">
              Acesso restrito às convocações
            </h1>
          </div>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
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

  if (tela === 'carregando') {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-6">
        <p role="status" className="font-body text-body-lg text-on-surface-variant">
          Carregando as suas convocações…
        </p>
      </main>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-6">
      <header className="flex items-center justify-between">
        <h1 className="font-headline text-headline-lg text-on-surface">
          Convocações
        </h1>
        <Link
          href="/clube"
          aria-label="Abrir O Clube"
          className="siena-press flex h-11 w-11 items-center justify-center rounded-full border border-outline bg-surface-container p-0.5"
        >
          <Image
            src={escudo}
            alt=""
            className="h-full w-full rounded-full object-contain"
          />
        </Link>
      </header>

      <div
        role="tablist"
        aria-label="Seções de convocações"
        className="relative grid grid-cols-2 rounded-full border border-outline bg-surface-container-low p-1"
      >
        <span
          aria-hidden="true"
          className={cx(
            'siena-pill-thumb pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-4px)] rounded-full border border-outline bg-surface-container',
            abaAtiva === 'convocados' && 'translate-x-full',
          )}
        />
        <button
          ref={abaDisponibilidadeRef}
          type="button"
          role="tab"
          id="aba-disponibilidade"
          aria-selected={abaAtiva === 'disponibilidade'}
          aria-controls="conteudo-convocacoes"
          tabIndex={abaAtiva === 'disponibilidade' ? 0 : -1}
          onClick={() => selecionarAba('disponibilidade')}
          onKeyDown={(evento) =>
            aoTeclarNaAba(evento, 'disponibilidade')
          }
          className={cx(
            'siena-press relative z-10 min-h-[44px] rounded-full font-label text-label-lg transition-colors duration-padrao',
            abaAtiva === 'disponibilidade'
              ? 'text-on-surface'
              : 'text-on-surface-variant',
          )}
        >
          Disponibilidade
        </button>
        <button
          ref={abaConvocadosRef}
          type="button"
          role="tab"
          id="aba-convocados"
          aria-selected={abaAtiva === 'convocados'}
          aria-controls="conteudo-convocacoes"
          tabIndex={abaAtiva === 'convocados' ? 0 : -1}
          onClick={() => selecionarAba('convocados')}
          onKeyDown={(evento) => aoTeclarNaAba(evento, 'convocados')}
          className={cx(
            'siena-press relative z-10 min-h-[44px] rounded-full font-label text-label-lg transition-colors duration-padrao',
            abaAtiva === 'convocados'
              ? 'text-on-surface'
              : 'text-on-surface-variant',
          )}
        >
          Convocados
        </button>
      </div>

      {erroDaLista && etapas === null && detalhe !== null && (
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          Não foi possível atualizar a lista de etapas.{' '}
          <button
            type="button"
            onClick={tentarListaNovamente}
            className="siena-press min-h-[32px] font-label text-label-lg underline"
          >
            Tentar novamente
          </button>
        </p>
      )}

      {erroDoDetalhe !== null && detalhe !== null && (
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          {erroDoDetalhe}{' '}
          <button
            type="button"
            onClick={tentarDetalheNovamente}
            className="siena-press min-h-[32px] font-label text-label-lg underline"
          >
            Tentar novamente
          </button>
        </p>
      )}

      {carregandoDetalhe && detalhe !== null && (
        <p role="status" className="sr-only">
          Atualizando a etapa…
        </p>
      )}

      <div id="conteudo-convocacoes" role="tabpanel" aria-labelledby={`aba-${abaAtiva}`} className="flex flex-col gap-space-4">
      {detalhe !== null && telaEtapa !== null ? (
        <>
          <CartaoDaEtapa
            etapa={detalhe.etapa}
            agora={agora}
            respostaAberta={aberta}
            mostrarPrevisao={
              telaEtapa === 'disponibilidade' || telaEtapa === 'em_breve'
            }
          />
          {abaAtiva === 'convocados' && telaEtapa === 'publicada' && (
            <ListaPublicada
              etapa={detalhe.etapa}
              disponibilidade={detalhe.disponibilidade}
              lista={
                listaPublicada !== null &&
                listaPublicada.etapa.id === detalhe.etapa.id &&
                listaPublicada.etapa.categoria === detalhe.etapa.categoria
                  ? listaPublicada
                  : null
              }
              carregando={carregandoListaPublicada}
              erro={erroDaListaPublicada}
              aoTentarNovamente={tentarListaPublicadaNovamente}
            />
          )}
          {abaAtiva === 'disponibilidade' && telaEtapa === 'publicada' && (
            <Card className="flex flex-col gap-space-3">
              <div className="flex items-center gap-space-2 text-on-surface">
                <Icone
                  nome="event_available"
                  className="text-[22px] text-carmim-600"
                />
                <h2 className="font-title text-title-lg">
                  Disponibilidade encerrada
                </h2>
              </div>
              <p className="font-body text-body-lg text-pretty text-on-surface-variant">
                A disponibilidade de {detalhe.etapa.titulo} já foi encerrada.
                A lista oficial está na aba Convocados.
              </p>
              <p
                role="status"
                className="font-body text-body-sm text-on-surface-variant"
              >
                {textoDaRespostaRegistrada(detalhe.disponibilidade)}
              </p>
            </Card>
          )}
          {telaEtapa === 'cancelada' && (
            <EstadoCancelado
              etapa={detalhe.etapa}
              disponibilidade={detalhe.disponibilidade}
            />
          )}
          {abaAtiva === 'disponibilidade' &&
            telaEtapa === 'em_breve' &&
            (!alterando || !aberta) && (
            <EstadoEmBreve
              key={`${detalhe.etapa.id}-disponibilidade`}
              etapa={detalhe.etapa}
              disponibilidade={detalhe.disponibilidade}
              podeAlterar={aberta}
              erro={erroDaAcao}
              aoAlterar={abrirAlteracao}
              lembreteAtivado={lembretesPorEtapa[detalhe.etapa.id] === true}
              aoAlternarLembrete={() => alternarLembrete(detalhe.etapa.id)}
            />
          )}
          {abaAtiva === 'convocados' &&
            telaEtapa !== 'publicada' &&
            telaEtapa !== 'cancelada' && (
            <EstadoEmBreve
              key={`${detalhe.etapa.id}-convocados`}
              etapa={detalhe.etapa}
              disponibilidade={detalhe.disponibilidade}
              podeAlterar={aberta}
              erro={erroDaAcao}
              aoAlterar={abrirAlteracao}
              lembreteAtivado={lembretesPorEtapa[detalhe.etapa.id] === true}
              aoAlternarLembrete={() => alternarLembrete(detalhe.etapa.id)}
            />
          )}
          {abaAtiva === 'disponibilidade' &&
            aberta &&
            (telaEtapa === 'disponibilidade' ||
              (telaEtapa === 'em_breve' && alterando)) && (
            <FormularioDeDisponibilidade
              modo={telaEtapa === 'disponibilidade' ? 'responder' : 'alterar'}
              escolha={escolha}
              respostaAtual={detalhe.disponibilidade?.disponivel ?? null}
              salvando={salvando}
              confirmacaoPendente={confirmacaoPendente}
              erro={erroDaAcao}
              aoEscolher={setEscolha}
              aoConfirmar={() => {
                void enviarDisponibilidade();
              }}
              aoCancelarAlteracao={
                telaEtapa === 'em_breve' ? cancelarAlteracao : null
              }
            />
          )}
        </>
      ) : idIndisponivel !== null ? (
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="search_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">Etapa não encontrada</h2>
          </div>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Esta etapa não está disponível para a sua categoria ou não
            existe. Escolha outra etapa para ver a disponibilidade dela.
          </p>
          <Botao
            variante="secundario"
            type="button"
            onClick={verEtapasDaCategoria}
          >
            Ver etapas da categoria
          </Botao>
        </Card>
      ) : erroDoDetalhe !== null ? (
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Não foi possível carregar esta etapa
            </h2>
          </div>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            {erroDoDetalhe}
          </p>
          <Botao
            variante="secundario"
            type="button"
            onClick={tentarDetalheNovamente}
          >
            Tentar novamente
          </Botao>
        </Card>
      ) : carregandoDetalhe || idSelecionado !== null ? (
        <p role="status" className="font-body text-body-lg text-on-surface-variant">
          Carregando a etapa…
        </p>
      ) : erroDaLista && etapas === null ? (
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Não foi possível carregar as etapas
            </h2>
          </div>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Tente novamente em instantes.
          </p>
          <Botao
            variante="secundario"
            type="button"
            onClick={tentarListaNovamente}
          >
            Tentar novamente
          </Botao>
        </Card>
      ) : carregandoLista || etapas === null ? (
        <p role="status" className="font-body text-body-lg text-on-surface-variant">
          Carregando as etapas…
        </p>
      ) : etapas.length === 0 ? (
        <Card className="flex flex-col items-center gap-space-3 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant">
            <Icone nome="emoji_events" className="text-[26px]" />
          </div>
          <h2 className="font-title text-title-lg text-on-surface">
            Nenhuma etapa na sua categoria
          </h2>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Quando a comissão abrir uma etapa, ela aparece aqui.
          </p>
        </Card>
      ) : (
        <p role="status" className="font-body text-body-lg text-on-surface-variant">
          Carregando a etapa…
        </p>
      )}
      </div>

      {etapas !== null && etapas.length > 0 && (
        <section className="flex flex-col gap-space-2">
          <h2 className="font-headline text-headline-md text-on-surface">
            Etapas da sua categoria
          </h2>
          <SeletorDeEtapas
            etapas={etapas}
            selecionadaId={idSelecionado}
            agora={agora}
            desabilitada={salvando}
            aoSelecionar={selecionarEtapa}
          />
        </section>
      )}
    </main>
  );
}

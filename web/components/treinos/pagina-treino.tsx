'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import escudo from '../../../assets/images/escudo_ae_siena.png';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { useToast } from '@/components/ui/toast';
import { CartaoDoTreino } from './cartao-do-treino';
import { DistribuicaoDoTreino } from './distribuicao-do-treino';
import { FaixaSemanal } from './faixa-semanal';
import {
  FolhaDeAusencia,
  type ResultadoDoEnvio,
} from './folha-de-ausencia';
import { ListaDeConfirmados } from './lista-de-confirmados';
import {
  dataCivilDe,
  deslocarSemana,
  respostaEstaAberta,
  semanaAtual,
  semanaDeInstante,
  type SemanaCivil,
} from './formato';
import {
  escolherTreinoDaSemana,
  lerDetalheDoTreino,
  lerListaDeTreinos,
  lerProximoTreino,
  lerRespostaDoTreino,
  type DetalheDoTreino,
  type MotivoDaAusencia,
  type PedidoDeResposta,
  type RespostaDoTreino,
  type TreinoDaSemana,
} from './treino-api';

type Tela = 'carregando' | 'conteudo' | 'restrito' | 'sessao';

type EstadoDeGravacao = 'going' | 'absent' | 'pending' | null;

function lerTreinoDaUrl(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const valor = new URLSearchParams(window.location.search).get('treino');
  return valor !== null && valor.trim() !== '' ? valor : null;
}

// A13 · Treino do atleta, com A14 como bottom sheet (screens/a13-...,
// screens/a14-... e D2). A semana inicial acompanha o treino selecionado ou a
// semana atual; a seleção e a resposta são revalidadas ao recuperar o foco e
// antes de cada gravação. Respostas de uma seleção anterior são descartadas
// pelo número de pedido e pelo ID corrente, e nenhuma distribuição é estimada
// no cliente. Com mais de uma sessão no dia, a faixa permite escolher cada uma
// pelo ID; trocar de treino pelo histórico fecha A14 em vez de reabri-la.
export function PaginaTreino() {
  const router = useRouter();
  const { mostrar } = useToast();

  const [tela, setTela] = useState<Tela>('carregando');
  const [semana, setSemana] = useState<SemanaCivil>(() =>
    semanaAtual(new Date()),
  );
  const [semanaResolvida, setSemanaResolvida] = useState(false);
  const [treinos, setTreinos] = useState<TreinoDaSemana[] | null>(null);
  const [carregandoLista, setCarregandoLista] = useState(false);
  const [erroDaLista, setErroDaLista] = useState(false);
  const [tentativaDaLista, setTentativaDaLista] = useState(0);
  const [idSelecionado, setIdSelecionado] = useState<string | null>(() =>
    lerTreinoDaUrl(),
  );
  const [idIndisponivel, setIdIndisponivel] = useState<string | null>(null);
  const [diaSelecionado, setDiaSelecionado] = useState<string | null>(null);
  const [detalhe, setDetalhe] = useState<DetalheDoTreino | null>(null);
  const [carregandoDetalhe, setCarregandoDetalhe] = useState(false);
  const [erroDoDetalhe, setErroDoDetalhe] = useState<string | null>(null);
  const [tentativaDoDetalhe, setTentativaDoDetalhe] = useState(0);
  const [agora, setAgora] = useState<Date>(() => new Date());
  const [salvando, setSalvando] = useState<EstadoDeGravacao>(null);
  const [erroDaAcao, setErroDaAcao] = useState<string | null>(null);
  const [ausenciaAberta, setAusenciaAberta] = useState(false);

  const idSelecionadoRef = useRef<string | null>(idSelecionado);
  const idIndisponivelRef = useRef<string | null>(null);
  const ausenciaAbertaRef = useRef(false);
  const deveFocarStatus = useRef(false);
  const deveFocarTitulo = useRef(false);
  const pedidoDaLista = useRef(0);
  const pedidoDoDetalhe = useRef(0);
  const pedidoInicial = useRef(0);
  const autoSelecao = useRef(false);
  const mutacaoEmAndamento = useRef(false);
  const statusRef = useRef<HTMLParagraphElement | null>(null);
  const tituloRef = useRef<HTMLHeadingElement | null>(null);
  const ultimaRevalidacao = useRef(0);

  function definirSelecao(id: string | null) {
    idSelecionadoRef.current = id;
    setIdSelecionado(id);
  }

  function definirIndisponivel(id: string | null) {
    idIndisponivelRef.current = id;
    setIdIndisponivel(id);
  }

  function definirAusenciaAberta(aberta: boolean) {
    ausenciaAbertaRef.current = aberta;
    setAusenciaAberta(aberta);
  }

  // Ao trocar de treino com A14 aberta (inclusive pelo histórico), a folha
  // fecha em vez de reaparecer sobre o novo treino. O foco vai para o título
  // da página, um destino estável, e não para uma ação da sessão anterior.
  function fecharAusenciaNaNavegacao() {
    if (!ausenciaAbertaRef.current) {
      return;
    }
    ausenciaAbertaRef.current = false;
    setAusenciaAberta(false);
    deveFocarTitulo.current = true;
  }

  function atualizarUrlDoTreino(id: string | null) {
    if (typeof window === 'undefined') {
      return;
    }
    const url = new URL(window.location.href);
    if (id === null) {
      url.searchParams.delete('treino');
    } else {
      url.searchParams.set('treino', id);
    }
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );
  }

  function selecionarTreino(id: string) {
    atualizarUrlDoTreino(id);
    if (
      idSelecionadoRef.current === id &&
      idIndisponivelRef.current === null
    ) {
      return;
    }
    fecharAusenciaNaNavegacao();
    definirIndisponivel(null);
    setCarregandoDetalhe(true);
    setErroDoDetalhe(null);
    setErroDaAcao(null);
    setDetalhe(null);
    definirSelecao(id);
  }

  function mudarSemana(delta: -1 | 1) {
    autoSelecao.current = true;
    setSemana((atual) => deslocarSemana(atual, delta));
    setTreinos(null);
    setCarregandoLista(true);
    setErroDaLista(false);
    setDiaSelecionado(null);
    definirSelecao(null);
    definirIndisponivel(null);
    setDetalhe(null);
    setCarregandoDetalhe(false);
    setErroDoDetalhe(null);
    setErroDaAcao(null);
    fecharAusenciaNaNavegacao();
    atualizarUrlDoTreino(null);
  }

  function selecionarDia(dia: string) {
    setDiaSelecionado(dia);
    definirIndisponivel(null);
    setErroDoDetalhe(null);
    setErroDaAcao(null);
    autoSelecao.current = false;

    const doDia = (treinos ?? []).filter(
      (treino) => dataCivilDe(treino.inicio) === dia,
    );

    if (doDia.length === 0) {
      fecharAusenciaNaNavegacao();
      definirSelecao(null);
      setDetalhe(null);
      setCarregandoDetalhe(false);
      atualizarUrlDoTreino(null);
      return;
    }

    // A sessão já selecionada no dia (deep link ou escolha explícita) tem
    // prioridade sobre a escolha automática; assim abrir outra sessão da mesma
    // faixa não é desfeito ao tocar novamente no dia.
    const atual = idSelecionadoRef.current;
    if (atual !== null && doDia.some((treino) => treino.id === atual)) {
      if (detalhe === null && !carregandoDetalhe) {
        setCarregandoDetalhe(true);
        setTentativaDoDetalhe((valor) => valor + 1);
      }
      return;
    }

    const escolhido = escolherTreinoDaSemana(doDia, new Date());
    if (escolhido !== null) {
      selecionarTreino(escolhido.id);
    }
  }

  // Resolve a seleção inicial: o ID do deep link tem prioridade; sem ele, o
  // próximo treino da categoria define também a semana exibida. Só depois de
  // resolver a semana a lista é consultada, evitando buscar a semana errada.
  useEffect(() => {
    let ativo = true;
    const pedido = pedidoInicial.current + 1;
    pedidoInicial.current = pedido;

    if (idSelecionadoRef.current !== null) {
      autoSelecao.current = false;
      return () => {
        ativo = false;
      };
    }

    async function carregar() {
      try {
        const resposta = await fetch('/api/atleta/treinos/proximo', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo || pedido !== pedidoInicial.current) {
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
          autoSelecao.current = true;
          setSemanaResolvida(true);
          return;
        }

        const proximo = lerProximoTreino(
          await resposta.json().catch(() => null),
        );
        if (!ativo || pedido !== pedidoInicial.current) {
          return;
        }
        if (proximo === null) {
          autoSelecao.current = true;
          setSemanaResolvida(true);
          return;
        }

        const semanaDoTreino = semanaDeInstante(proximo.inicio);
        if (semanaDoTreino !== null) {
          setSemana(semanaDoTreino);
        }
        const dia = dataCivilDe(proximo.inicio);
        if (dia !== null) {
          setDiaSelecionado(dia);
        }
        selecionarTreino(proximo.id);
        setSemanaResolvida(true);
      } catch {
        if (ativo && pedido === pedidoInicial.current) {
          autoSelecao.current = true;
          setSemanaResolvida(true);
        }
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A URL também é lida no histórico: o deep link continua valendo ao voltar e
  // ao avançar, sem depender do roteador para interpretar a query. Se o
  // histórico mantém o treino já selecionado (por exemplo, só o hash mudou), o
  // detalhe carregado continua válido; limpá-lo deixaria a tela presa, pois o
  // efeito do detalhe depende apenas do ID e da tentativa. Se a seleção mudar,
  // A14 aberta é fechada e a folha nunca reaparece sobre o novo treino.
  useEffect(() => {
    function aoNavegarNoHistorico() {
      const id = lerTreinoDaUrl();
      if (id !== null && id === idSelecionadoRef.current) {
        return;
      }
      fecharAusenciaNaNavegacao();
      definirIndisponivel(null);
      setErroDoDetalhe(null);
      setErroDaAcao(null);
      setDetalhe(null);
      definirSelecao(id);
      setCarregandoDetalhe(id !== null);
      autoSelecao.current = id === null;
      if (id === null) {
        setCarregandoLista(true);
        setErroDaLista(false);
        setTentativaDaLista((valor) => valor + 1);
      }
    }

    window.addEventListener('popstate', aoNavegarNoHistorico);
    return () => {
      window.removeEventListener('popstate', aoNavegarNoHistorico);
    };
  }, []);

  // Detalhe do treino selecionado. Cada pedido tem um número e um ID; uma
  // resposta de outra seleção que chegue depois não altera a tela.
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
          `/api/atleta/treinos/${encodeURIComponent(alvo)}`,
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
          setTela('conteudo');
          setSemanaResolvida(true);
          return;
        }
        if (!resposta.ok) {
          setErroDoDetalhe('Não foi possível carregar este treino.');
          setTela('conteudo');
          setSemanaResolvida(true);
          return;
        }

        const lido = lerDetalheDoTreino(
          await resposta.json().catch(() => null),
        );
        if (
          !ativo ||
          pedido !== pedidoDoDetalhe.current ||
          idSelecionadoRef.current !== alvo
        ) {
          return;
        }

        setDetalhe(lido);
        setErroDoDetalhe(null);
        setTela('conteudo');
        const semanaDoTreino = semanaDeInstante(lido.sessao.inicio);
        if (semanaDoTreino !== null) {
          setSemana((atual) =>
            atual.de === semanaDoTreino.de ? atual : semanaDoTreino,
          );
        }
        const dia = dataCivilDe(lido.sessao.inicio);
        if (dia !== null) {
          setDiaSelecionado(dia);
        }
        setSemanaResolvida(true);
      } catch {
        if (ativo && pedido === pedidoDoDetalhe.current) {
          setErroDoDetalhe('Não foi possível carregar este treino.');
          setTela('conteudo');
          setSemanaResolvida(true);
        }
      } finally {
        if (ativo && pedido === pedidoDoDetalhe.current) {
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

  // Lista da semana exibida. Ao trocar de semana, a seleção é refeita a partir
  // dos dados recebidos; numa revalidação da mesma semana, a seleção corrente é
  // preservada e uma resposta antiga de outra semana é descartada pelo pedido.
  useEffect(() => {
    if (!semanaResolvida) {
      return;
    }

    let ativo = true;
    const pedido = pedidoDaLista.current + 1;
    pedidoDaLista.current = pedido;

    async function carregar() {
      try {
        const resposta = await fetch(
          `/api/atleta/treinos?de=${semana.de}&ate=${semana.ate}`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
          },
        );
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

        const lidos = lerListaDeTreinos(
          await resposta.json().catch(() => null),
        );
        if (!ativo || pedido !== pedidoDaLista.current) {
          return;
        }

        setTreinos(lidos);
        setErroDaLista(false);
        setTela('conteudo');

        const deveEscolher = autoSelecao.current;
        autoSelecao.current = false;
        if (idIndisponivelRef.current !== null) {
          return;
        }

        const idAtual = idSelecionadoRef.current;
        if (
          idAtual !== null &&
          lidos.some((treino) => treino.id === idAtual)
        ) {
          return;
        }
        if (!deveEscolher) {
          return;
        }

        const escolhido = escolherTreinoDaSemana(lidos, new Date());
        if (escolhido === null) {
          definirSelecao(null);
          setDetalhe(null);
          setCarregandoDetalhe(false);
          setDiaSelecionado(null);
          atualizarUrlDoTreino(null);
          return;
        }
        const dia = dataCivilDe(escolhido.inicio);
        if (dia !== null) {
          setDiaSelecionado(dia);
        }
        selecionarTreino(escolhido.id);
      } catch {
        if (ativo && pedido === pedidoDaLista.current) {
          setErroDaLista(true);
          setTela('conteudo');
        }
      } finally {
        if (ativo && pedido === pedidoDaLista.current) {
          setCarregandoLista(false);
        }
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [semana.de, semana.ate, semanaResolvida, tentativaDaLista]);

  // Recuperar o foco revalida a carga e o prazo; o intervalo só atualiza o
  // relógio local para fechar as ações no instante `início − 3h`.
  useEffect(() => {
    function revalidar() {
      const instante = Date.now();
      if (instante - ultimaRevalidacao.current < 500) {
        return;
      }
      ultimaRevalidacao.current = instante;
      setAgora(new Date());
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
    const intervalo = window.setInterval(() => setAgora(new Date()), 30_000);

    return () => {
      document.removeEventListener('visibilitychange', aoMudarVisibilidade);
      window.removeEventListener('focus', revalidar);
      window.clearInterval(intervalo);
    };
  }, []);

  useEffect(() => {
    if (!deveFocarTitulo.current) {
      return;
    }
    deveFocarTitulo.current = false;
    tituloRef.current?.focus();
  }, [idSelecionado, detalhe]);

  useEffect(() => {
    if (!deveFocarStatus.current) {
      return;
    }
    deveFocarStatus.current = false;
    statusRef.current?.focus();
  }, [detalhe]);

  const podeResponder =
    detalhe !== null &&
    respostaEstaAberta(
      detalhe.prazoResposta,
      detalhe.respostaAberta,
      agora,
    );

  function prazoAindaAberto(atual: DetalheDoTreino | null): boolean {
    return (
      atual !== null &&
      respostaEstaAberta(
        atual.prazoResposta,
        atual.respostaAberta,
        new Date(),
      )
    );
  }

  async function gravarResposta(
    alvo: string,
    pedido: PedidoDeResposta,
  ): Promise<{
    resultado: ResultadoDoEnvio;
    resposta: RespostaDoTreino | null;
  }> {
    if (mutacaoEmAndamento.current) {
      return { resultado: 'erro', resposta: null };
    }

    mutacaoEmAndamento.current = true;
    setSalvando(pedido.estado);
    setErroDaAcao(null);

    try {
      const resposta = await fetch(
        `/api/atleta/treinos/${encodeURIComponent(alvo)}/resposta`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(pedido),
          cache: 'no-store',
          credentials: 'same-origin',
        },
      );

      if (resposta.status === 401) {
        setTela('sessao');
        router.replace('/login');
        return { resultado: 'sessao', resposta: null };
      }

      if (resposta.status === 409) {
        if (idSelecionadoRef.current === alvo) {
          setErroDaAcao(
            'Sua resposta foi alterada em outro dispositivo. Os dados foram atualizados.',
          );
        }
        setTentativaDoDetalhe((valor) => valor + 1);
        return { resultado: 'conflito', resposta: null };
      }

      if (resposta.status === 403) {
        if (idSelecionadoRef.current === alvo) {
          setErroDaAcao(
            'Não foi possível salvar sua resposta. O prazo pode ter encerrado.',
          );
        }
        setTentativaDoDetalhe((valor) => valor + 1);
        return { resultado: 'prazo', resposta: null };
      }

      if (!resposta.ok) {
        if (idSelecionadoRef.current === alvo) {
          setErroDaAcao(
            'Não foi possível salvar sua resposta. Tente novamente.',
          );
        }
        setTentativaDoDetalhe((valor) => valor + 1);
        return { resultado: 'erro', resposta: null };
      }

      const atualizada = lerRespostaDoTreino(
        await resposta.json().catch(() => null),
      );
      if (idSelecionadoRef.current === alvo) {
        setDetalhe((atual) =>
          atual === null || atual.sessao.id !== alvo
            ? atual
            : { ...atual, resposta: atualizada },
        );
        setTentativaDoDetalhe((valor) => valor + 1);
      }
      return { resultado: 'ok', resposta: atualizada };
    } catch {
      if (idSelecionadoRef.current === alvo) {
        setErroDaAcao(
          'Não foi possível salvar sua resposta. Tente novamente.',
        );
      }
      setTentativaDoDetalhe((valor) => valor + 1);
      return { resultado: 'erro', resposta: null };
    } finally {
      mutacaoEmAndamento.current = false;
      setSalvando(null);
    }
  }

  async function confirmarPresenca() {
    if (detalhe === null || !podeResponder || salvando !== null) {
      return;
    }
    if (!prazoAindaAberto(detalhe)) {
      setAgora(new Date());
      setTentativaDoDetalhe((valor) => valor + 1);
      setErroDaAcao('O prazo para responder terminou.');
      return;
    }

    const alvo = detalhe.sessao.id;
    const resultado = await gravarResposta(alvo, {
      estado: 'going',
      revisao: detalhe.resposta.revisao,
    });

    if (resultado.resultado !== 'ok' || resultado.resposta === null) {
      return;
    }
    if (idSelecionadoRef.current !== alvo) {
      return;
    }

    deveFocarStatus.current = true;
    const revisao = resultado.resposta.revisao;
    mostrar({
      mensagem: 'Confirmado',
      acao: {
        rotulo: 'Alterar',
        aoAcionar: () => {
          void desfazerPresenca(alvo, revisao);
        },
      },
    });
  }

  async function desfazerPresenca(alvo: string, revisao: number) {
    // Um toast antigo não pode alterar um treino que já não está selecionado.
    if (idSelecionadoRef.current !== alvo) {
      return;
    }
    if (detalhe !== null && !prazoAindaAberto(detalhe)) {
      setAgora(new Date());
      setTentativaDoDetalhe((valor) => valor + 1);
      mostrar({ mensagem: 'O prazo para responder terminou' });
      return;
    }

    const resultado = await gravarResposta(alvo, {
      estado: 'pending',
      revisao,
    });
    if (resultado.resultado === 'ok' && idSelecionadoRef.current === alvo) {
      mostrar({ mensagem: 'Resposta desfeita' });
    }
  }

  async function enviarAusencia(
    motivo: MotivoDaAusencia,
    observacao: string | null,
  ): Promise<ResultadoDoEnvio> {
    if (detalhe === null) {
      return 'erro';
    }
    if (!prazoAindaAberto(detalhe)) {
      setAgora(new Date());
      setTentativaDoDetalhe((valor) => valor + 1);
      return 'prazo';
    }

    const alvo = detalhe.sessao.id;
    const pedido: PedidoDeResposta = {
      estado: 'absent',
      revisao: detalhe.resposta.revisao,
      motivo,
    };
    if (observacao !== null) {
      pedido.observacao = observacao;
    }

    const resultado = await gravarResposta(alvo, pedido);
    if (
      resultado.resultado === 'ok' &&
      idSelecionadoRef.current === alvo
    ) {
      definirAusenciaAberta(false);
      deveFocarStatus.current = true;
      mostrar({ mensagem: 'Ausência justificada' });
    }
    return resultado.resultado;
  }

  function tentarListaNovamente() {
    setErroDaLista(false);
    setCarregandoLista(true);
    setTentativaDaLista((valor) => valor + 1);
  }

  function tentarDetalheNovamente() {
    setErroDoDetalhe(null);
    setCarregandoDetalhe(true);
    setTentativaDoDetalhe((valor) => valor + 1);
  }

  function verTreinosDaSemana() {
    fecharAusenciaNaNavegacao();
    definirIndisponivel(null);
    definirSelecao(null);
    setDetalhe(null);
    setCarregandoDetalhe(false);
    autoSelecao.current = true;
    tentarListaNovamente();
  }

  function abrirAusencia() {
    setErroDaAcao(null);
    definirAusenciaAberta(true);
  }

  function revisarAusencia() {
    setErroDaAcao(null);
    definirAusenciaAberta(true);
  }

  function desfazerDaTela() {
    if (detalhe === null) {
      return;
    }
    void desfazerPresenca(
      detalhe.sessao.id,
      detalhe.resposta.revisao,
    );
  }

  if (tela === 'sessao') {
    return (
      <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <Card className="flex flex-col gap-space-3">
          <h1 className="font-title text-title-lg text-on-surface">
            Sua sessão expirou
          </h1>
          <p className="text-pretty font-body text-body-lg text-on-surface-variant">
            Entre novamente para ver o seu treino.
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
      <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="lock" className="text-[22px] text-carmim-600" />
            <h1 className="font-title text-title-lg">Acesso restrito ao treino</h1>
          </div>
          <p className="text-pretty font-body text-body-lg text-on-surface-variant">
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
      <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <p
          role="status"
          className="font-body text-body-lg text-on-surface-variant"
        >
          Carregando o seu treino…
        </p>
      </main>
    );
  }

  const semanaSemTreino =
    treinos !== null && treinos.length === 0;
  const diaSemTreino =
    treinos !== null &&
    treinos.length > 0 &&
    detalhe === null &&
    idSelecionado === null &&
    diaSelecionado !== null;

  return (
    <main className="siena-stagger flex w-full min-w-0 flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
      <header className="flex items-center justify-between">
        <h1
          ref={tituloRef}
          tabIndex={-1}
          className="font-headline text-headline-lg text-on-surface focus:outline-2 focus:-outline-offset-2 focus:outline-carmim-600"
        >
          Treino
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

      <FaixaSemanal
        semana={semana}
        treinos={treinos}
        diaSelecionado={diaSelecionado}
        idSelecionado={idSelecionado}
        aoSelecionarDia={selecionarDia}
        aoSelecionarTreino={selecionarTreino}
        aoMudarSemana={mudarSemana}
        carregando={carregandoLista}
      />

      {erroDaLista && treinos !== null && (
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          Não foi possível atualizar a semana.{' '}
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
          Atualizando o treino…
        </p>
      )}

      {detalhe !== null ? (
        <>
          <CartaoDoTreino
            treino={detalhe.sessao}
            resposta={detalhe.resposta}
            prazoResposta={detalhe.prazoResposta}
            agora={agora}
            aberta={podeResponder}
            salvando={salvando}
            erro={erroDaAcao}
            statusRef={statusRef}
            aoConfirmar={() => {
              void confirmarPresenca();
            }}
            aoAbrirAusencia={abrirAusencia}
            aoDesfazer={desfazerDaTela}
            aoRevisarAusencia={revisarAusencia}
          />
          <DistribuicaoDoTreino totais={detalhe.totais} />
          <ListaDeConfirmados
            key={detalhe.sessao.id}
            confirmados={detalhe.confirmados}
          />
        </>
      ) : erroDaLista && treinos === null ? (
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Não foi possível carregar os treinos
            </h2>
          </div>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Tente novamente em instantes.
          </p>
          <Botao
            variante="secundario"
            type="button"
            onClick={tentarListaNovamente}
            className="rounded"
          >
            Tentar novamente
          </Botao>
        </Card>
      ) : idIndisponivel !== null ? (
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="search_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Treino não encontrado
            </h2>
          </div>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Este treino não está disponível para a sua categoria. Ele pode ter
            sido cancelado ou estar fora da semana exibida.
          </p>
          <Botao
            variante="secundario"
            type="button"
            onClick={verTreinosDaSemana}
            className="rounded"
          >
            Ver treinos da semana
          </Botao>
        </Card>
      ) : erroDoDetalhe !== null ? (
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Não foi possível carregar este treino
            </h2>
          </div>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            {erroDoDetalhe}
          </p>
          <Botao
            variante="secundario"
            type="button"
            onClick={tentarDetalheNovamente}
            className="rounded"
          >
            Tentar novamente
          </Botao>
        </Card>
      ) : carregandoDetalhe || idSelecionado !== null ? (
        <p
          role="status"
          className="font-body text-body-lg text-on-surface-variant"
        >
          Carregando o treino…
        </p>
      ) : treinos === null ? (
        <p
          role="status"
          className="font-body text-body-lg text-on-surface-variant"
        >
          Carregando os treinos…
        </p>
      ) : semanaSemTreino ? (
        <Card className="flex flex-col items-center gap-space-3 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant">
            <Icone nome="event_busy" className="text-[26px]" />
          </div>
          <h2 className="font-title text-title-lg text-on-surface">
            Nenhum treino nesta semana
          </h2>
          <p className="text-pretty font-body text-body-lg text-on-surface-variant">
            Quando a comissão agendar um treino, ele aparece aqui.
          </p>
        </Card>
      ) : diaSemTreino ? (
        <Card className="flex flex-col items-center gap-space-3 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant">
            <Icone nome="event_busy" className="text-[26px]" />
          </div>
          <h2 className="font-title text-title-lg text-on-surface">
            Nenhum treino neste dia
          </h2>
          <p className="text-pretty font-body text-body-lg text-on-surface-variant">
            Escolha outro dia da semana para ver os treinos disponíveis.
          </p>
        </Card>
      ) : (
        <Card className="text-center">
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Escolha um treino na semana para ver os detalhes.
          </p>
        </Card>
      )}

      {ausenciaAberta && detalhe !== null && (
        <FolhaDeAusencia
          aberta
          treino={detalhe.sessao}
          podeResponder={podeResponder}
          aoFechar={() => definirAusenciaAberta(false)}
          aoEnviar={enviarAusencia}
        />
      )}
    </main>
  );
}

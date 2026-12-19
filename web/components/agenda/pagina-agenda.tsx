'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import {
  consultarEventoDoAtleta,
  ErroDaConsultaDaAgenda,
  listarItensDoMes,
  type ItemDaAgenda,
} from './agenda-do-atleta-api';
import { CabecalhoDaAgenda } from './cabecalho-da-agenda';
import { CalendarioDoMes } from './calendario-do-mes';
import {
  FolhaDeDetalheDoEvento,
  type EstadoDaFolha,
} from './folha-de-detalhe-do-evento';
import {
  dataCivilDoInstante,
  deslocarMes,
  destinoSeguro,
  diaDoInstante,
  horaDoInstante,
  hojeCivil,
  iconeDoItem,
  mesAtualCivil,
  mesCivilDe,
  rotuloCurtoDoDia,
  rotuloDaDataCivil,
  rotuloDoItem,
  rotuloDoMes,
} from './formato';

// A09 · Agenda do atleta (design, decisões 2, 3 e 6): o calendário mensal
// unificado da categoria da sessão — eventos do clube, treinos e etapas de
// liga — com a grade e a lista sincronizadas pelo mês selecionado. Abrir no
// mês corrente no fuso do clube, trocar de mês e selecionar um dia são
// ações da tela; o recorte e os destinos vêm da sessão e da API, nunca de
// um parâmetro escolhido aqui. Evento abre a folha de detalhe
// (/agenda?evento=<uuid>) e sincroniza o mês ao início da ocorrência;
// treino e etapa abrem os módulos de origem pelos destinos da API. Vazio e
// falha são estados distintos: sem itens mostramos o vazio, com falha de
// fonte oferecemos nova tentativa sem lista parcial.

type Tela = 'carregando' | 'conteudo' | 'restrito' | 'sessao';

function lerEventoDaUrl(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const valor = new URLSearchParams(window.location.search).get('evento');
  return valor !== null && valor.trim() !== '' ? valor : null;
}

function normalizarParaBusca(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function itemCombinaComBusca(item: ItemDaAgenda, termo: string): boolean {
  if (termo === '') {
    return true;
  }
  const conteudo = normalizarParaBusca(
    `${item.titulo} ${item.local} ${rotuloDoItem(item)} ${item.tipo}`,
  );
  return conteudo.includes(termo);
}

export function PaginaAgenda() {
  const router = useRouter();
  const parametrosDaUrl = useSearchParams();
  const eventoDaUrlBruta = parametrosDaUrl.get('evento');
  const eventoDaUrl =
    eventoDaUrlBruta !== null && eventoDaUrlBruta.trim() !== ''
      ? eventoDaUrlBruta
      : null;

  const [tela, setTela] = useState<Tela>('carregando');
  const [mes, setMes] = useState<string>(() => mesAtualCivil());
  const [itens, setItens] = useState<ItemDaAgenda[] | null>(null);
  const [carregandoLista, setCarregandoLista] = useState(false);
  const [erroDaLista, setErroDaLista] = useState(false);
  const [tentativaDaLista, setTentativaDaLista] = useState(0);
  const [busca, setBusca] = useState('');
  const [diaSelecionado, setDiaSelecionado] = useState<string | null>(null);
  const [eventoSelecionado, setEventoSelecionado] = useState<string | null>(
    eventoDaUrl,
  );
  // Resultado da folha chaveado pela seleção e pela tentativa que o
  // produziu: trocar de evento ou pedir nova tentativa volta ao
  // carregamento derivado, sem sincronizar estado dentro de efeito. Só a
  // resposta assíncrona grava um resultado, e o tardio é descartado pelo
  // número do pedido.
  const [folha, setFolha] = useState<{
    eventoId: string;
    tentativa: number;
    estado: EstadoDaFolha;
  } | null>(null);
  const [tentativaDoDetalhe, setTentativaDoDetalhe] = useState(0);

  const mesRef = useRef(mes);
  const eventoSelecionadoRef = useRef<string | null>(eventoSelecionado);
  const ultimaEventoDaUrl = useRef<string | null>(eventoDaUrl);
  const pedidoDaLista = useRef(0);
  const pedidoDoDetalhe = useRef(0);

  function definirMes(novoMes: string) {
    mesRef.current = novoMes;
    setMes(novoMes);
  }

  function definirEventoSelecionado(id: string | null) {
    eventoSelecionadoRef.current = id;
    if (id === null) {
      // Fechar invalida a folha: reabrir o mesmo evento não reaproveita o
      // estado anterior (nem a falha) — a nova seleção volta ao carregando
      // derivado até a resposta nova chegar.
      setFolha(null);
    }
    setEventoSelecionado(id);
  }

  function atualizarUrlDoEvento(id: string | null) {
    ultimaEventoDaUrl.current = id;
    if (typeof window === 'undefined') {
      return;
    }
    const url = new URL(window.location.href);
    if (id === null) {
      url.searchParams.delete('evento');
    } else {
      url.searchParams.set('evento', id);
    }
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );
  }

  // Acesso externo ao mesmo endereço (notificação, link da Home ou
  // voltar/avançar) chega pela query do Next e pelo popstate: um evento
  // novo abre a folha na hora; removê-lo fecha a folha aberta.
  useEffect(() => {
    if (eventoDaUrl === ultimaEventoDaUrl.current) {
      return;
    }
    ultimaEventoDaUrl.current = eventoDaUrl;
    if (eventoDaUrl === eventoSelecionadoRef.current) {
      return;
    }
    definirEventoSelecionado(eventoDaUrl);
  }, [eventoDaUrl]);

  useEffect(() => {
    function aoVoltar() {
      const daUrl = lerEventoDaUrl();
      if (daUrl === ultimaEventoDaUrl.current) {
        return;
      }
      ultimaEventoDaUrl.current = daUrl;
      definirEventoSelecionado(daUrl);
    }
    window.addEventListener('popstate', aoVoltar);
    return () => window.removeEventListener('popstate', aoVoltar);
  }, []);

  useEffect(() => {
    const pedido = ++pedidoDaLista.current;
    let ativo = true;

    async function carregar() {
      setCarregandoLista(true);
      setErroDaLista(false);
      try {
        const lidos = await listarItensDoMes(mes);
        if (!ativo || pedido !== pedidoDaLista.current) {
          return;
        }
        setItens(lidos.itens);
        setTela('conteudo');
      } catch (erro) {
        if (!ativo || pedido !== pedidoDaLista.current) {
          return;
        }
        if (erro instanceof ErroDaConsultaDaAgenda && erro.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        if (erro instanceof ErroDaConsultaDaAgenda && erro.status === 403) {
          setTela('restrito');
          return;
        }
        setItens(null);
        setErroDaLista(true);
        setTela('conteudo');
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
    // A releitura pelo botão entra pela tentativa; o roteador não entra nas
    // dependências para não repetir a consulta a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mes, tentativaDaLista]);

  useEffect(() => {
    if (eventoSelecionado === null) {
      return;
    }
    const pedido = ++pedidoDoDetalhe.current;
    let ativo = true;
    const eventoId = eventoSelecionado;

    async function carregar() {
      try {
        const detalhe = await consultarEventoDoAtleta(eventoId);
        if (!ativo || pedido !== pedidoDoDetalhe.current) {
          return;
        }
        // O mês exibido acompanha o início da ocorrência aberta, inclusive
        // no acesso direto a um evento de outro mês.
        const mesDoEvento = mesCivilDe(detalhe.inicio);
        if (mesDoEvento !== null && mesDoEvento !== mesRef.current) {
          definirMes(mesDoEvento);
          setDiaSelecionado(null);
          setItens(null);
          setErroDaLista(false);
        }
        setFolha({
          eventoId: eventoId,
          tentativa: tentativaDoDetalhe,
          estado: { tipo: 'disponivel', evento: detalhe },
        });
      } catch (erro) {
        if (!ativo || pedido !== pedidoDoDetalhe.current) {
          return;
        }
        if (erro instanceof ErroDaConsultaDaAgenda && erro.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        if (erro instanceof ErroDaConsultaDaAgenda && erro.status === 403) {
          pedidoDaLista.current += 1;
          definirEventoSelecionado(null);
          setTela('restrito');
          return;
        }
        if (erro instanceof ErroDaConsultaDaAgenda && erro.status === 404) {
          setFolha({
            eventoId: eventoId,
            tentativa: tentativaDoDetalhe,
            estado: { tipo: 'indisponivel' },
          });
          return;
        }
        setFolha({
          eventoId: eventoId,
          tentativa: tentativaDoDetalhe,
          estado: { tipo: 'falha' },
        });
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventoSelecionado, tentativaDoDetalhe]);

  function mudarMes(delta: -1 | 1) {
    definirMes(deslocarMes(mesRef.current, delta));
    setDiaSelecionado(null);
    setItens(null);
    setErroDaLista(false);
  }

  function irParaMesAtual() {
    const atual = mesAtualCivil();
    if (atual === mesRef.current) {
      return;
    }
    definirMes(atual);
    setDiaSelecionado(null);
    setItens(null);
    setErroDaLista(false);
  }

  function selecionarDia(dataCivil: string) {
    setDiaSelecionado((atual) => (atual === dataCivil ? null : dataCivil));
  }

  function selecionarEvento(id: string) {
    atualizarUrlDoEvento(id);
    if (eventoSelecionadoRef.current === id) {
      return;
    }
    definirEventoSelecionado(id);
  }

  function fecharFolha() {
    atualizarUrlDoEvento(null);
    pedidoDoDetalhe.current += 1;
    definirEventoSelecionado(null);
  }

  function aoClicarEvento(
    evento: MouseEvent<HTMLAnchorElement>,
    id: string,
  ) {
    // O destino do item é a própria rota com ?evento=<uuid>: interceptar o
    // clique abre a folha sem remontar a tela nem perder o mês exibido.
    evento.preventDefault();
    selecionarEvento(id);
  }

  if (tela === 'sessao') {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <CabecalhoDaAgenda aba="calendario" />
        <Card className="mt-space-4 flex flex-col gap-space-3">
          <h2 className="font-title text-title-lg">Sua sessão expirou</h2>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Entre novamente para ver a sua agenda.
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
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <CabecalhoDaAgenda aba="calendario" />
        <Card className="mt-space-4 flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="lock" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">Acesso restrito à agenda</h2>
          </div>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Esta área é reservada aos atletas ativos do clube.
          </p>
        </Card>
      </main>
    );
  }

  const mesCorrente = mesAtualCivil();
  const termoDaBusca = normalizarParaBusca(busca);
  const itensFiltrados =
    itens === null
      ? null
      : itens.filter((item) => itemCombinaComBusca(item, termoDaBusca));
  const itensDoDia =
    itensFiltrados === null || diaSelecionado === null
      ? itensFiltrados
      : itensFiltrados.filter(
          (item) => dataCivilDoInstante(item.inicio) === diaSelecionado,
        );
  const buscaSemResultados =
    termoDaBusca !== '' &&
    itens !== null &&
    itens.length > 0 &&
    itensFiltrados !== null &&
    itensFiltrados.length === 0;

  return (
    <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
      <CabecalhoDaAgenda aba="calendario" />

      <div className="flex items-center gap-space-2 rounded-full border border-outline bg-surface-container px-space-3">
        <Icone
          nome="search"
          className="shrink-0 text-[20px] text-on-surface-variant"
        />
        <input
          type="search"
          aria-label="Buscar evento"
          placeholder="Buscar evento"
          value={busca}
          onChange={(evento) => setBusca(evento.target.value)}
          className="min-h-[44px] min-w-0 flex-1 bg-transparent font-body text-body-lg text-on-surface outline-none placeholder:text-on-surface-variant"
        />
        {busca !== '' && !buscaSemResultados && (
          <button
            type="button"
            aria-label="Limpar busca"
            onClick={() => setBusca('')}
            className="siena-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-on-surface-variant"
          >
            <Icone nome="close" className="text-[20px]" />
          </button>
        )}
      </div>

      <div className="flex items-center justify-between gap-space-2">
        <button
          type="button"
          aria-label="Mês anterior"
          onClick={() => mudarMes(-1)}
          className="siena-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-outline bg-surface-container text-on-surface"
        >
          <Icone nome="chevron_left" className="text-[22px]" />
        </button>
        <div className="flex min-w-0 flex-col items-center">
          <h2 className="truncate font-headline text-headline-md text-on-surface">
            {rotuloDoMes(mes)}
          </h2>
          {mes !== mesCorrente && (
            <button
              type="button"
              onClick={irParaMesAtual}
              className="siena-press inline-flex min-h-[44px] items-center justify-center font-label text-label-sm font-bold text-carmim-600"
            >
              Ir para o mês atual
            </button>
          )}
        </div>
        <button
          type="button"
          aria-label="Próximo mês"
          onClick={() => mudarMes(1)}
          className="siena-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-outline bg-surface-container text-on-surface"
        >
          <Icone nome="chevron_right" className="text-[22px]" />
        </button>
      </div>

      {tela === 'carregando' && itens === null && !erroDaLista && (
        <p
          role="status"
          className="font-body text-body-lg text-on-surface-variant"
        >
          Carregando a agenda…
        </p>
      )}

      {erroDaLista && (
        <Card className="flex flex-col items-start gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Não foi possível carregar a agenda
            </h2>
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
            onClick={() => setTentativaDaLista((valor) => valor + 1)}
          >
            Tentar novamente
          </Botao>
        </Card>
      )}

      {!erroDaLista && itens !== null && (
        <>
          <CalendarioDoMes
            mes={mes}
            itens={itensFiltrados ?? []}
            diaSelecionado={diaSelecionado}
            hoje={hojeCivil()}
            aoSelecionarDia={selecionarDia}
          />

          {diaSelecionado !== null && (
            <div className="flex items-center justify-between gap-space-2">
              <p className="font-body text-body-sm text-on-surface-variant">
                Itens de {rotuloDaDataCivil(diaSelecionado)}
              </p>
              <button
                type="button"
                onClick={() => setDiaSelecionado(null)}
                className="siena-press inline-flex min-h-[44px] shrink-0 items-center gap-space-1 font-label text-label-lg text-carmim-600"
              >
                <Icone nome="close" className="text-[18px]" />
                Ver mês inteiro
              </button>
            </div>
          )}

          {itensDoDia !== null &&
          (buscaSemResultados || itensDoDia.length === 0) ? (
            buscaSemResultados ? (
              <Card className="flex flex-col items-center gap-space-3 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant">
                  <Icone nome="search" className="text-[26px]" />
                </div>
                <h2 className="font-title text-title-lg text-on-surface">
                  Nenhum evento encontrado para essa busca
                </h2>
                <p className="font-body text-body-lg text-pretty text-on-surface-variant">
                  Tente outro termo ou limpe a busca para ver todos os itens
                  do mês.
                </p>
                <Botao
                  variante="secundario"
                  type="button"
                  onClick={() => setBusca('')}
                >
                  Limpar busca
                </Botao>
              </Card>
            ) : (
              <Card className="flex flex-col items-center gap-space-3 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant">
                  <Icone nome="calendar_today" className="text-[26px]" />
                </div>
                <h2 className="font-title text-title-lg text-on-surface">
                  {diaSelecionado === null
                    ? 'Nenhum item neste mês'
                    : 'Nenhum item neste dia'}
                </h2>
                <p className="font-body text-body-lg text-pretty text-on-surface-variant">
                  {diaSelecionado === null
                    ? 'Quando houver evento, treino ou competição neste mês, ele aparece aqui.'
                    : 'Nenhum evento, treino ou competição nesta data.'}
                </p>
              </Card>
            )
          ) : (
            <ul
              aria-label={
                diaSelecionado === null ? 'Itens do mês' : 'Itens do dia'
              }
              className="flex flex-col divide-y divide-outline rounded-lg border border-outline bg-surface-container px-space-3"
            >
              {(itensDoDia ?? []).map((item) => {
                const destino = destinoSeguro(item.destino);
                const hora = horaDoInstante(item.inicio);
                const conteudo = (
                  <>
                    <span className="flex min-w-[52px] flex-col items-center justify-center rounded-sm bg-surface-container-low px-space-1 py-space-1 text-on-surface">
                      <Icone
                        nome={iconeDoItem(item)}
                        className="text-[16px] text-carmim-600"
                      />
                      <span className="font-label text-[11px] font-bold tracking-wide text-on-surface-variant">
                        {rotuloCurtoDoDia(item.inicio)}
                      </span>
                      <span className="font-label text-[15px] font-bold tabular-nums">
                        {diaDoInstante(item.inicio)}
                      </span>
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex flex-wrap items-center gap-space-2">
                        <span className="truncate font-label text-label-lg text-on-surface">
                          {item.titulo}
                        </span>
                        {item.origem === 'liga' &&
                          item.convocacaoAberta === true && (
                            <span className="inline-flex shrink-0 items-center gap-space-1 rounded-full bg-info-suave px-space-2 py-space-1 font-label text-[11px] font-bold tracking-wide text-info">
                              <span
                                aria-hidden="true"
                                className="h-1.5 w-1.5 rounded-full bg-info"
                              />
                              Convocação aberta
                            </span>
                          )}
                      </span>
                      <span className="truncate font-body text-body-sm text-on-surface-variant">
                        {rotuloDoItem(item)}
                        {hora ? ` · ${hora}` : ''}
                        {item.local ? ` · ${item.local}` : ''}
                      </span>
                    </span>
                    <Icone
                      nome="chevron_right"
                      className="ml-auto shrink-0 text-[20px] text-on-surface-variant"
                    />
                  </>
                );
                const classe =
                  'siena-press flex min-h-[56px] items-center gap-space-3 py-space-2';
                return (
                  <li key={`${item.origem}-${item.id}`}>
                    {item.origem === 'evento' && destino !== null ? (
                      <Link
                        href={destino}
                        onClick={(evento) => aoClicarEvento(evento, item.id)}
                        className={classe}
                      >
                        {conteudo}
                      </Link>
                    ) : destino !== null ? (
                      <Link href={destino} className={classe}>
                        {conteudo}
                      </Link>
                    ) : (
                      <span className={classe}>{conteudo}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {carregandoLista && itens === null && !erroDaLista && (
        <p role="status" className="sr-only">
          Atualizando a agenda…
        </p>
      )}

      <FolhaDeDetalheDoEvento
        aberto={eventoSelecionado !== null}
        estado={
          folha !== null &&
          folha.eventoId === eventoSelecionado &&
          folha.tentativa === tentativaDoDetalhe
            ? folha.estado
            : { tipo: 'carregando' }
        }
        aoFechar={fecharFolha}
        aoTentarNovamente={() =>
          setTentativaDoDetalhe((valor) => valor + 1)
        }
      />
    </main>
  );
}

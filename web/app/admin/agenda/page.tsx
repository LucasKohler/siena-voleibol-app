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
import { ConfirmacaoDeCancelamento } from '@/components/admin/agenda/confirmacao-de-cancelamento';
import { FormularioDeEvento } from '@/components/admin/agenda/formulario-de-evento';
import {
  AUDIENCIA_GERAL,
  mesclarEventos,
  lerListaDeEventos,
  ordenarEventos,
  rotuloDoTipo,
  type EventoDoAdmin,
  type ResultadoDaMutacaoDeEvento,
} from '@/components/admin/agenda/agenda-admin-api';
import { formatarDataEHoraDoEvento } from '@/components/admin/agenda/formato';
import { SinoDeNotificacoes } from '@/components/notificacoes/sino-de-notificacoes';
import { useContagemDeNaoLidas } from '@/components/notificacoes/use-contagem-de-nao-lidas';
import { BotaoSair } from '@/components/sessao/botao-sair';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';

// B08 · Gestão de eventos da agenda. A página parte da categoria
// compartilhada com B01/B02/B03/B04 (a mesma chave por conta, com o
// category_id da URL do atalho do painel como valor inicial), lê
// GET /api/admin/agenda/eventos?category_id=<slug> — que devolve os eventos
// da categoria selecionada e os gerais, cancelados marcados — e abre
// criação, edição e confirmação de cancelamento sobre a ocorrência
// escolhida, com a revisão capturada na abertura. Cada leitura carrega a
// categoria que a originou e respostas tardias de outro recorte são
// descartadas. A audiência de uma ocorrência nunca muda na edição.

type Tela = 'carregando' | 'pronto' | 'restrito' | 'sessao' | 'erro';

type ListaCarregada = {
  categoria: string;
  eventos: EventoDoAdmin[];
};

// O formulário e a confirmação pertencem à categoria em que foram abertos:
// trocar o recorte os fecha, e a resposta de uma mutação concluída nesse
// intervalo é descartada em vez de apresentada na categoria nova. Cada
// abertura recebe um `acaoId` novo e só essa ação vigente pode concluir,
// perder acesso ou fechar o formulário.
type FormularioAberto =
  | { modo: 'criar'; categoria: string; acaoId: number }
  | {
      modo: 'editar';
      categoria: string;
      evento: EventoDoAdmin;
      acaoId: number;
    };

type CancelamentoAberto = {
  categoria: string;
  evento: EventoDoAdmin;
  acaoId: number;
};

function ConteudoDaAgenda() {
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

  const [formulario, setFormulario] = useState<FormularioAberto | null>(null);
  const [cancelamento, setCancelamento] =
    useState<CancelamentoAberto | null>(null);
  const [sucesso, setSucesso] = useState<string | null>(null);

  const [tentativa, setTentativa] = useState(0);
  const [carregandoLista, setCarregandoLista] = useState(false);
  const [respostaDaLista, setRespostaDaLista] =
    useState<ListaCarregada | null>(null);
  const [erroDaLista, setErroDaLista] = useState<{
    categoria: string;
  } | null>(null);

  const pedidoDoPainel = useRef(0);
  const pedidoDaLista = useRef(0);
  const categoriaDoFormulario = useRef<string | null>(null);
  const categoriaAtual = useRef<string | null>(null);
  const proximaAcaoId = useRef(0);
  const acaoVigenteId = useRef<number | null>(null);

  // O catálogo de categorias vem do painel, como em B01 e B03: é ele que
  // alimenta o seletor compartilhado e nomeia a audiência dos eventos.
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
      ? respostaDaLista.eventos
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
        const parametros = new URLSearchParams({
          category_id: categoria,
        });
        const resposta = await fetch(
          `/api/admin/agenda/eventos?${parametros.toString()}`,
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
        const eventos = lerListaDeEventos(dados);
        if (
          eventos.some(
            (evento) =>
              evento.categoriaId !== categoria &&
              evento.categoriaId !== AUDIENCIA_GERAL,
          )
        ) {
          // A API devolveu uma ocorrência fora do recorte pedido (nem a
          // categoria selecionada, nem a geral); a tela não mistura recortes
          // nem aproveita uma leitura inconsistente.
          registrarFalha();
          return;
        }
        setRespostaDaLista({ categoria, eventos: ordenarEventos(eventos) });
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
    // A categoria compartilhada e a retentativa disparam a consulta; o router
    // não entra para não repetir a leitura a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoriaDaPagina, tentativa]);

  // Revalidação ao recuperar o foco ou voltar à aba visível, sem canal de
  // tempo real: a lista relê o estado confirmado pela API.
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
    return () => {
      window.removeEventListener('focus', revalidar);
      document.removeEventListener('visibilitychange', aoMudarVisibilidade);
    };
  }, []);

  // Trocar a categoria compartilhada (inclusive por outra aba) fecha o
  // formulário e a confirmação, que pertencem ao recorte em que foram
  // abertos. A referência da categoria vigente guarda a conclusão de uma
  // mutação em voo para o recorte que a originou.
  useEffect(() => {
    categoriaAtual.current = categoriaDaPagina;
    if (categoriaDoFormulario.current !== categoriaDaPagina) {
      categoriaDoFormulario.current = categoriaDaPagina;
      acaoVigenteId.current = null;
      setSucesso(null);
      setFormulario(null);
      setCancelamento(null);
    }
  }, [categoriaDaPagina]);

  function tentarNovamentePainel() {
    setTela('carregando');
    setLinhasDoPainel(null);
    setTentativaDoPainel((valor) => valor + 1);
  }

  function tentarNovamente() {
    setErroDaLista(null);
    setTentativa((valor) => valor + 1);
  }

  // Abertura de ação (criação, edição ou cancelamento): identidade nova que
  // substitui qualquer ação anterior ainda em voo.
  function novaAcaoVigente(): number {
    proximaAcaoId.current += 1;
    acaoVigenteId.current = proximaAcaoId.current;
    return proximaAcaoId.current;
  }

  function fecharFormulario(acaoId: number) {
    if (acaoVigenteId.current !== acaoId) {
      return;
    }
    acaoVigenteId.current = null;
    setFormulario(null);
  }

  function fecharCancelamento(acaoId: number) {
    if (acaoVigenteId.current !== acaoId) {
      return;
    }
    acaoVigenteId.current = null;
    setCancelamento(null);
  }

  // Só a ação vigente perde acesso ou conclui: o retorno tardio de uma ação
  // substituída não fecha formulário, não muda a lista nem o estado.
  function perderAcesso(acaoId: number, status: number) {
    if (acaoVigenteId.current !== acaoId) {
      return;
    }
    acaoVigenteId.current = null;
    setFormulario(null);
    setCancelamento(null);
    if (status === 401) {
      setTela('sessao');
      router.replace('/login');
      return;
    }
    setTela('restrito');
  }

  function concluirMutacao(
    acaoId: number,
    resultado: ResultadoDaMutacaoDeEvento,
  ) {
    if (acaoVigenteId.current !== acaoId) {
      return;
    }
    acaoVigenteId.current = null;
    setFormulario(null);
    setCancelamento(null);
    if (categoriaAtual.current !== categoriaDaPagina) {
      return;
    }

    // As leituras já em voo são invalidadas antes da reconciliação, para um
    // snapshot anterior nunca substituir o resultado confirmado.
    pedidoDaLista.current += 1;
    const recebidos =
      resultado.tipo === 'criado' ? resultado.eventos : [resultado.evento];
    setRespostaDaLista((atual) =>
      atual !== null && atual.categoria === categoriaDaPagina
        ? {
            categoria: atual.categoria,
            eventos: mesclarEventos(atual.eventos, recebidos),
          }
        : atual,
    );
    setErroDaLista(null);
    setSucesso(
      resultado.tipo === 'criado'
        ? 'Evento publicado na agenda.'
        : resultado.tipo === 'editado'
          ? 'Evento atualizado.'
          : 'Evento cancelado.',
    );
    // A lista é relida para confirmar o estado autoritativo depois da mutação.
    setTentativa((valor) => valor + 1);
  }

  function atualizarDepoisDeRetorno(acaoId: number) {
    if (acaoVigenteId.current !== acaoId) {
      return;
    }
    acaoVigenteId.current = null;
    setFormulario(null);
    setCancelamento(null);
    setSucesso(null);
    setTentativa((valor) => valor + 1);
  }

  function abrirCriacao() {
    if (categoriaDaPagina === null) {
      return;
    }
    const acaoId = novaAcaoVigente();
    setCancelamento(null);
    setFormulario({ modo: 'criar', categoria: categoriaDaPagina, acaoId });
  }

  function abrirEdicao(evento: EventoDoAdmin) {
    if (categoriaDaPagina === null) {
      return;
    }
    const acaoId = novaAcaoVigente();
    setCancelamento(null);
    setFormulario({
      modo: 'editar',
      categoria: categoriaDaPagina,
      evento,
      acaoId,
    });
  }

  function abrirCancelamento(evento: EventoDoAdmin) {
    if (categoriaDaPagina === null) {
      return;
    }
    const acaoId = novaAcaoVigente();
    setFormulario(null);
    setCancelamento({ categoria: categoriaDaPagina, evento, acaoId });
  }

  function nomeDaCategoria(categoriaId: string): string {
    if (categoriaId === AUDIENCIA_GERAL) {
      return 'Todas as categorias';
    }
    return (
      categorias.find((categoria) => categoria.id === categoriaId)?.nome ??
      categoriaId
    );
  }

  const categoriaSelecionada =
    linhasDoPainel?.find((linha) => linha.id === categoriaDaPagina) ?? null;
  const mostrarConteudo = tela === 'pronto';

  return (
    <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
      <main className="flex w-full flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
        <header className="flex items-center justify-between gap-space-3">
          <div className="flex min-w-0 flex-col">
            <span className="font-label text-label-sm uppercase text-carmim-600">
              Gestão
            </span>
            <h1 className="font-headline text-headline-lg text-on-surface">
              Agenda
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
            Carregando a agenda…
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
              sessão não tem permissão para gerir os eventos da agenda.
            </p>
          </Card>
        )}

        {tela === 'sessao' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Sua sessão expirou
            </h2>
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Entre novamente para gerir os eventos do clube.
            </p>
          </Card>
        )}

        {tela === 'erro' && (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Não foi possível carregar a agenda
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

            {sucesso !== null && (
              <p
                role="status"
                className="rounded-sm bg-sucesso-suave px-space-3 py-space-2 font-body text-body-sm text-sucesso"
              >
                {sucesso}
              </p>
            )}

            {categoriaPronta && categoriaDaPagina !== null && (
              <Botao
                variante="primario"
                type="button"
                icone="add"
                onClick={abrirCriacao}
                className="w-full rounded"
              >
                Novo evento
              </Botao>
            )}

            {erroDaListaDaCategoria && (
              <Card className="flex flex-col gap-space-3">
                <p
                  role="alert"
                  className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                >
                  Não foi possível carregar os eventos desta categoria.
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
                  Carregando os eventos da categoria…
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
                    Nenhum evento nesta categoria. Crie o primeiro evento para
                    publicar na agenda.
                  </p>
                </Card>
              )}

            {listaDaCategoria.length > 0 && (
              <div
                role="group"
                aria-label="Eventos da agenda"
                className="flex flex-col gap-space-2"
              >
                {listaDaCategoria.map((evento) => {
                  const cancelado = evento.canceladoEm !== null;
                  const dataEHora = formatarDataEHoraDoEvento(evento.inicio);
                  return (
                    <Card
                      key={evento.id}
                      as="article"
                      aria-label={evento.titulo}
                      className="flex flex-col gap-space-3"
                    >
                      <div className="flex flex-wrap items-center gap-space-2">
                        <span className="rounded-full bg-carmim-100 px-space-2 py-space-1 font-label text-[11px] font-bold uppercase text-carmim-800">
                          {rotuloDoTipo(evento.tipo)}
                        </span>
                        <span className="rounded-full bg-surface-container-low px-space-2 py-space-1 font-label text-[11px] font-bold text-on-surface-variant">
                          {nomeDaCategoria(evento.categoriaId)}
                        </span>
                        {cancelado && (
                          <span className="rounded-full bg-noite px-space-2 py-space-1 font-label text-[11px] font-bold uppercase text-on-secondary">
                            Cancelado
                          </span>
                        )}
                      </div>

                      <h2 className="font-headline text-headline-md text-on-surface">
                        {evento.titulo}
                      </h2>

                      <div className="flex flex-col gap-space-1 font-body text-body-sm text-on-surface-variant">
                        {dataEHora !== null && (
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <Icone
                              nome="calendar_today"
                              className="text-[16px]"
                            />
                            {dataEHora}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1">
                          <Icone nome="location_on" className="text-[16px]" />
                          {evento.local}
                        </span>
                      </div>

                      {evento.descricao !== null && (
                        <p className="font-body text-body-sm text-on-surface-variant text-pretty">
                          {evento.descricao}
                        </p>
                      )}

                      {!cancelado && (
                        <div className="flex flex-col gap-space-2 border-t border-outline pt-space-3">
                          <Botao
                            variante="secundario"
                            type="button"
                            icone="edit"
                            aria-label={`Editar evento ${evento.titulo}`}
                            onClick={() => abrirEdicao(evento)}
                            className="w-full rounded"
                          >
                            Editar evento
                          </Botao>
                          <Botao
                            variante="fantasma"
                            type="button"
                            icone="cancel"
                            aria-label={`Cancelar evento ${evento.titulo}`}
                            onClick={() => abrirCancelamento(evento)}
                            className="w-full rounded text-carmim-600"
                          >
                            Cancelar evento
                          </Botao>
                        </div>
                      )}
                    </Card>
                  );
                })}
              </div>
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

      {formulario !== null &&
        categoriaDaPagina !== null &&
        formulario.categoria === categoriaDaPagina && (
          <FormularioDeEvento
            key={
              formulario.modo === 'editar'
                ? `editar-${formulario.evento.id}`
                : `criar-${formulario.categoria}`
            }
            categorias={categorias}
            categoriaInicial={formulario.categoria}
            nomeDaCategoriaInicial={nomeDaCategoria(formulario.categoria)}
            evento={
              formulario.modo === 'editar' ? formulario.evento : undefined
            }
            aoFechar={() => fecharFormulario(formulario.acaoId)}
            aoAtualizar={() => atualizarDepoisDeRetorno(formulario.acaoId)}
            aoConcluir={(resultado) =>
              concluirMutacao(formulario.acaoId, resultado)
            }
            aoPerderAcesso={(status) =>
              perderAcesso(formulario.acaoId, status)
            }
          />
        )}

      {cancelamento !== null &&
        categoriaDaPagina !== null &&
        cancelamento.categoria === categoriaDaPagina && (
          <ConfirmacaoDeCancelamento
            key={`cancelar-${cancelamento.evento.id}`}
            categorias={categorias}
            evento={cancelamento.evento}
            aoFechar={() => fecharCancelamento(cancelamento.acaoId)}
            aoAtualizar={() => atualizarDepoisDeRetorno(cancelamento.acaoId)}
            aoConcluir={(resultado) =>
              concluirMutacao(cancelamento.acaoId, resultado)
            }
            aoPerderAcesso={(status) =>
              perderAcesso(cancelamento.acaoId, status)
            }
          />
        )}
    </div>
  );
}

// useSearchParams exige um limite de Suspense para a pré-renderização da rota;
// o conteúdo continua inteiro no componente cliente acima.
export default function PaginaAdminAgenda() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
          <main className="w-full flex-1 px-space-5 pt-space-5 pb-space-5">
            <p
              role="status"
              className="font-body text-body-lg text-on-surface-variant"
            >
              Carregando a agenda…
            </p>
          </main>
        </div>
      }
    >
      <ConteudoDaAgenda />
    </Suspense>
  );
}

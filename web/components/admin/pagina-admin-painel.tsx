'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatarMoeda } from '@/components/inicio/formato';
import { SinoDeNotificacoes } from '@/components/notificacoes/sino-de-notificacoes';
import { useContagemDeNaoLidas } from '@/components/notificacoes/use-contagem-de-nao-lidas';
import { BotaoSair } from '@/components/sessao/botao-sair';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { horaIsoParaHoraBR, isoParaDataBR } from '@/lib/formato-data-hora';
import { useCategoriaDoAdmin } from './categoria-compartilhada';
import { useAdminId } from './contexto-admin';
import {
  lerPainelDoAdmin,
  type CompromissoDoPainel,
  type LinhaDoPainel,
  type PainelDoAdmin,
} from './painel-api';
import { SeletorDeCategoria } from './seletor-de-categoria';
import { dataCivilDe, horaCivilDe } from './treinos/formato';
import type { NomeDeIcone } from '@/components/ui/icones-usados';

// B01 · Painel administrativo, conforme screens/b01-admin-painel/AdminPainel.html
// e D6. A API devolve as quatro categorias na ordem publicada, com zeros, e os
// indicadores opcionais do clube (presença média, valor em aberto e próximos
// compromissos). A tela mantém o seletor fixo no topo com chips em linha única
// rolável, sincroniza a categoria por conta entre B01 e B02 e usa os totais
// confirmados pela API ao entrar e ao recuperar o foco.

type Tela = 'carregando' | 'painel' | 'restrito' | 'sessao' | 'erro';

const LINHAS_VAZIAS: LinhaDoPainel[] = [];
const COMPROMISSOS_VAZIOS: CompromissoDoPainel[] = [];

const ESTILO_DO_COMPROMISSO: Record<
  string,
  { icone: NomeDeIcone; rotulo: string; cor: string; fundo: string }
> = {
  treino: {
    icone: 'assignment',
    rotulo: 'Treino',
    cor: 'text-sucesso',
    fundo: 'bg-sucesso-suave',
  },
  evento: {
    icone: 'calendar_today',
    rotulo: 'Evento',
    cor: 'text-info',
    fundo: 'bg-info-suave',
  },
  etapa: {
    icone: 'emoji_events',
    rotulo: 'Etapa',
    cor: 'text-carmim-600',
    fundo: 'bg-carmim-100',
  },
};

const ESTILO_PADRAO_DO_COMPROMISSO = {
  icone: 'event',
  rotulo: 'Compromisso',
  cor: 'text-on-surface-variant',
  fundo: 'bg-surface-container-low',
};

// A API devolve instantes UTC; o clube lê na data civil de São Paulo e o
// painel apresenta dd/mm/aaaa e HHhMM, como o restante do app.
function formatarInicioDoCompromisso(inicio: string): string | null {
  const civil = dataCivilDe(inicio);
  const hora = horaCivilDe(inicio);
  if (civil === null || hora === null) {
    return null;
  }
  const data = isoParaDataBR(civil);
  const horario = horaIsoParaHoraBR(hora);
  if (data === '' || horario === '') {
    return null;
  }
  return `${data} · ${horario}`;
}

export function PaginaAdminPainel() {
  const router = useRouter();
  const adminId = useAdminId();
  const naoLidas = useContagemDeNaoLidas();
  const [tela, setTela] = useState<Tela>('carregando');
  const [painel, setPainel] = useState<PainelDoAdmin | null>(null);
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
        const lido = lerPainelDoAdmin(dados);
        if (lido === null) {
          throw new Error('resposta do painel inválida');
        }

        linhasAtuais.current = lido.categorias;
        setPainel(lido);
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

  const linhas = painel?.categorias ?? LINHAS_VAZIAS;
  const presencaMediaPercentual = painel?.presencaMediaPercentual ?? null;
  const valorEmAbertoCentavos = painel?.valorEmAbertoCentavos ?? 0;
  const proximosCompromissos =
    painel?.proximosCompromissos ?? COMPROMISSOS_VAZIOS;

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
  const compromissosDaCategoria = useMemo(() => {
    if (idSelecionada === null) {
      return COMPROMISSOS_VAZIOS;
    }
    return proximosCompromissos
      .filter(
        (compromisso) =>
          compromisso.categoriaId === idSelecionada ||
          compromisso.categoriaId === 'all',
      )
      .slice(0, 3);
  }, [idSelecionada, proximosCompromissos]);

  function tentarNovamente() {
    linhasAtuais.current = [];
    setPainel(null);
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
      <main className="siena-stagger flex w-full flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-24">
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
              className="rounded-md bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
            >
              Tente novamente em instantes.
            </p>
            <Botao
              variante="secundario"
              type="button"
              onClick={tentarNovamente}
              className="rounded-md"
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
                  className="rounded-md bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                >
                  {erroDaAtualizacao}
                </p>
                <Botao
                  variante="secundario"
                  type="button"
                  onClick={tentarNovamente}
                  className="rounded-md"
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
                <div className="flex h-10 w-10 items-center justify-center rounded-md bg-sucesso-suave text-sucesso">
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
                <div className="flex h-10 w-10 items-center justify-center rounded-md bg-atencao-suave text-atencao">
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

              <Card className="flex flex-col gap-space-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-md bg-sucesso-suave text-sucesso">
                  <Icone nome="assignment_turned_in" className="text-[20px]" />
                </div>
                <div className="flex flex-col">
                  <span className="font-headline text-headline-lg text-on-surface tabular-nums">
                    {presencaMediaPercentual === null
                      ? 'Sem dados'
                      : `${presencaMediaPercentual}%`}
                  </span>
                  <span className="font-label text-[13px] text-on-surface">
                    Presença média
                  </span>
                  <span className="font-body text-[12px] text-on-surface-variant">
                    Geral do clube ·{' '}
                    {presencaMediaPercentual === null
                      ? 'sem treinos encerrados'
                      : 'treinos encerrados'}
                  </span>
                </div>
              </Card>

              <Card className="flex flex-col gap-space-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-md bg-carmim-100 text-carmim-600">
                  <Icone
                    nome="account_balance_wallet"
                    className="text-[20px]"
                  />
                </div>
                <div className="flex flex-col">
                  <span className="font-headline text-headline-lg text-carmim-600 tabular-nums">
                    {formatarMoeda(valorEmAbertoCentavos)}
                  </span>
                  <span className="font-label text-[13px] text-on-surface">
                    Em aberto
                  </span>
                  <span className="font-body text-[12px] text-on-surface-variant">
                    Geral do clube · Valor em aberto
                  </span>
                </div>
              </Card>
            </section>

            <Link
              href={`/admin/cadastros?category_id=${encodeURIComponent(selecionada.id)}`}
              className="siena-press flex items-center gap-space-3 rounded-lg border border-atencao/25 bg-atencao-suave p-space-4"
            >
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-atencao text-on-atencao">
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

            <section
              aria-labelledby="lancar-titulo"
              className="flex flex-col gap-space-2"
            >
              <h2
                id="lancar-titulo"
                className="font-headline text-headline-md text-on-surface"
              >
                Lançar
              </h2>
              <div className="grid grid-cols-4 gap-space-2">
                <Link
                  href="/admin/treinos"
                  className="siena-press flex min-h-[44px] flex-col items-center justify-center gap-space-2 rounded-md border border-outline bg-surface-container p-space-3 text-center"
                >
                  <span className="flex h-10 w-10 items-center justify-center rounded-md bg-sucesso-suave text-sucesso">
                    <Icone nome="assignment" className="text-[20px]" />
                  </span>
                  <span className="font-label text-[12px] leading-tight text-on-surface">
                    Novo treino
                  </span>
                </Link>
                <Link
                  href="/admin/etapas"
                  className="siena-press flex min-h-[44px] flex-col items-center justify-center gap-space-2 rounded-md border border-outline bg-surface-container p-space-3 text-center"
                >
                  <span className="flex h-10 w-10 items-center justify-center rounded-md bg-carmim-100 text-carmim-600">
                    <Icone nome="emoji_events" className="text-[20px]" />
                  </span>
                  <span className="font-label text-[12px] leading-tight text-on-surface">
                    Lançar etapa
                  </span>
                </Link>
                <Link
                  href="/admin/financeiro/nova-cobranca"
                  className="siena-press flex min-h-[44px] flex-col items-center justify-center gap-space-2 rounded-md border border-outline bg-surface-container p-space-3 text-center"
                >
                  <span className="flex h-10 w-10 items-center justify-center rounded-md bg-atencao-suave text-atencao">
                    <Icone nome="payments" className="text-[20px]" />
                  </span>
                  <span className="font-label text-[12px] leading-tight text-on-surface">
                    Nova cobrança
                  </span>
                </Link>
                <Link
                  href="/admin/agenda/novo-evento"
                  className="siena-press flex min-h-[44px] flex-col items-center justify-center gap-space-2 rounded-md border border-outline bg-surface-container p-space-3 text-center"
                >
                  <span className="flex h-10 w-10 items-center justify-center rounded-md bg-info-suave text-info">
                    <Icone nome="calendar_today" className="text-[20px]" />
                  </span>
                  <span className="font-label text-[12px] leading-tight text-on-surface">
                    Novo evento
                  </span>
                </Link>
              </div>
            </section>

            <section
              aria-labelledby="proximos-titulo"
              className="flex flex-col gap-space-2"
            >
              <div className="flex items-center justify-between gap-space-3">
                <h2
                  id="proximos-titulo"
                  className="font-headline text-headline-md text-on-surface"
                >
                  Próximos da {selecionada.nome}
                </h2>
                <Link
                  href={`/admin/agenda?category_id=${encodeURIComponent(selecionada.id)}`}
                  className="siena-press inline-flex min-h-[44px] shrink-0 items-center font-label text-label-lg text-carmim-600"
                >
                  Agenda de eventos
                </Link>
              </div>
              <div className="siena-fade-slide flex flex-col divide-y divide-outline rounded-lg border border-outline bg-surface-container">
                {compromissosDaCategoria.length === 0 ? (
                  <p className="text-pretty p-space-4 font-body text-body-sm text-on-surface-variant">
                    Nenhum compromisso próximo para {selecionada.nome}. Os
                    próximos treinos, eventos e etapas aparecerão aqui.
                  </p>
                ) : (
                  compromissosDaCategoria.map((compromisso) => {
                    const inicioFormatado = formatarInicioDoCompromisso(
                      compromisso.inicio,
                    );
                    const estilo =
                      ESTILO_DO_COMPROMISSO[compromisso.tipo] ??
                      ESTILO_PADRAO_DO_COMPROMISSO;
                    return (
                      <div
                        key={`${compromisso.tipo}-${compromisso.titulo}-${compromisso.inicio}`}
                        className="flex items-center gap-space-3 p-space-4"
                      >
                        <div
                          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-md ${estilo.fundo} ${estilo.cor}`}
                        >
                          <Icone nome={estilo.icone} className="text-[20px]" />
                        </div>
                        <div className="flex min-w-0 flex-1 flex-col">
                          <span className="font-title text-title-lg text-on-surface">
                            {compromisso.titulo}
                          </span>
                          <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                            {inicioFormatado ?? 'Data a confirmar'}
                            {compromisso.local !== undefined
                              ? ` · ${compromisso.local}`
                              : ''}
                          </span>
                          <span className="font-label text-[11px] font-bold uppercase text-on-surface-variant">
                            {estilo.rotulo}
                          </span>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>

            <BotaoSair className="w-full" />
          </>
        )}
      </main>
    </div>
  );
}

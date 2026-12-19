'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import {
  lerContagem,
  lerPaginaDaCentral,
  type PaginaDaCentral,
} from './central-api';
import { avisarAtualizacaoDeNotificacoes } from './eventos';
import { agruparAvisos } from './formato';
import { ItemDaNotificacao } from './item-da-notificacao';

// A21 · Central de notificações, conforme screens/a21-notificacoes/
// Notificacoes.html e D5. O mesmo componente atende os dois contextos: o
// atleta entra pelo sino da Home e volta a /inicio; o admin ativo entra pelo
// sino de B01 e volta a /admin. O recorte de destinatário e categoria é sempre
// da sessão na API; a tela não envia categoria.
//
// A central inicia vazia na Change 3, sem dados demonstrativos. Uma leitura
// bem-sucedida libera o estado vazio; falha de consulta é distinguível do vazio
// e oferece nova tentativa. "Marcar lidas" usa o aviso mais recente carregado
// como limite e a contagem devolvida pela API substitui a local. Sem destino
// interno disponível, o aviso continua legível e acionável, sem link quebrado.

type ContextoDaCentral = 'atleta' | 'admin';

type Tela = 'carregando' | 'conteudo' | 'restrito' | 'sessao' | 'erro';

const VOLTA: Record<
  ContextoDaCentral,
  { href: string; rotulo: string }
> = {
  atleta: {
    href: '/inicio',
    rotulo: 'Voltar para Início',
  },
  admin: {
    href: '/admin',
    rotulo: 'Voltar para Painel',
  },
};

const LIMITE_DA_PAGINA = 20;

// Cada pedido da próxima página pertence a uma geração da primeira página e a
// um cursor. O token diferencia requisições sobrepostas: só a atual pode
// atualizar a lista, o erro e o indicador de carregamento.
type PedidoDePagina = {
  token: number;
  cursor: string;
  geracao: number;
};

export function PaginaNotificacoes({
  contexto,
}: {
  contexto: ContextoDaCentral;
}) {
  const router = useRouter();
  const volta = VOLTA[contexto];
  const [tela, setTela] = useState<Tela>('carregando');
  const [pagina, setPagina] = useState<PaginaDaCentral | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [marcandoTudo, setMarcandoTudo] = useState(false);
  const [marcandoId, setMarcandoId] = useState<string | null>(null);
  const [carregandoMais, setCarregandoMais] = useState(false);
  const [erroDeMais, setErroDeMais] = useState<string | null>(null);
  const [carregandoPrimeiraPagina, setCarregandoPrimeiraPagina] =
    useState(false);
  const geracaoDaConsulta = useRef(0);
  const pedidoDaPrimeiraPagina = useRef(0);
  const primeiraPaginaEmAndamento = useRef(false);
  const mutacaoEmAndamento = useRef(false);
  const paginacaoEmAndamento = useRef<PedidoDePagina | null>(null);
  const proximoTokenDePaginacao = useRef(0);
  const botaoMarcarTudo = useRef<HTMLButtonElement | null>(null);
  const statusDaContagem = useRef<HTMLParagraphElement | null>(null);
  const focoNoMarcarTudo = useRef(false);

  // Abandona a paginação anterior e libera a trava para uma lista nova. O
  // token invalida a resposta e o finally antigos, que não podem mais tocar
  // página, contagem, cursor, erro nem o carregamento da requisição atual.
  const invalidarPaginacao = useCallback(() => {
    proximoTokenDePaginacao.current += 1;
    paginacaoEmAndamento.current = null;
    setCarregandoMais(false);
  }, []);

  // Marca a primeira página como em voo já no evento que agenda a releitura,
  // antes de o efeito da consulta rodar. Sem isso, um clique entre a mudança
  // de aba e o início da consulta usaria o cursor da lista anterior.
  const agendarLeituraDaPrimeiraPagina = useCallback(() => {
    pedidoDaPrimeiraPagina.current += 1;
    primeiraPaginaEmAndamento.current = true;
    setCarregandoPrimeiraPagina(true);
    setTentativa((valor) => valor + 1);
  }, []);

  // Uma mutação bem-sucedida avança a geração e descarta a releitura em voo.
  // A paginação da lista visível volta a valer sem esperar por uma resposta
  // que já não será aplicada.
  const liberarPrimeiraPagina = useCallback(() => {
    pedidoDaPrimeiraPagina.current += 1;
    primeiraPaginaEmAndamento.current = false;
    setCarregandoPrimeiraPagina(false);
  }, []);

  useEffect(() => {
    let ativo = true;
    const geracao = geracaoDaConsulta.current + 1;
    geracaoDaConsulta.current = geracao;
    const pedido = pedidoDaPrimeiraPagina.current + 1;
    pedidoDaPrimeiraPagina.current = pedido;
    primeiraPaginaEmAndamento.current = true;

    async function carregar() {
      try {
        const resposta = await fetch(
          `/api/notificacoes?limit=${LIMITE_DA_PAGINA}`,
          {
            cache: 'no-store',
            credentials: 'same-origin',
          },
        );
        if (!ativo || geracao !== geracaoDaConsulta.current) {
          return;
        }

        // Sessão revogada: nenhum aviso é renderizado e o usuário volta ao
        // login. Sessão sem papel autorizado apresenta o bloqueio.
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

        const dados: unknown = await resposta.json().catch(() => null);
        if (!ativo || geracao !== geracaoDaConsulta.current) {
          return;
        }
        const lida = lerPaginaDaCentral(dados);
        if (lida === null) {
          setTela('erro');
          return;
        }

        setPagina(lida);
        setErroDeMais(null);
        setTela('conteudo');
      } catch {
        if (ativo && geracao === geracaoDaConsulta.current) {
          setTela('erro');
        }
      } finally {
        // Só a leitura corrente libera a trava; uma releitura mais nova
        // mantém a primeira página bloqueada até responder. Falha ou sucesso
        // desta leitura devolvem a paginação ao estado atual.
        if (ativo && pedidoDaPrimeiraPagina.current === pedido) {
          primeiraPaginaEmAndamento.current = false;
          setCarregandoPrimeiraPagina(false);
        }
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // A releitura acontece pelo botão de nova tentativa e depois de uma falha
    // de leitura. O router não entra nas dependências para não repetir a
    // consulta a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tentativa]);

  // Ao voltar para a aba, a caixa é relida: outra aba pode ter marcado avisos
  // ou o administrador pode ter mudado a visibilidade de um recurso. A
  // contagem integral volta a vir do servidor.
  useEffect(() => {
    function aoMudarVisibilidade() {
      if (document.visibilityState === 'visible') {
        invalidarPaginacao();
        agendarLeituraDaPrimeiraPagina();
      }
    }

    document.addEventListener('visibilitychange', aoMudarVisibilidade);
    return () => {
      document.removeEventListener('visibilitychange', aoMudarVisibilidade);
    };
  }, [invalidarPaginacao, agendarLeituraDaPrimeiraPagina]);

  const grupos = useMemo(
    () => agruparAvisos(pagina?.avisos ?? []),
    [pagina],
  );

  // O limite da leitura em lote é o aviso mais recente da primeira página
  // carregada. As páginas seguintes não substituem esse limite; avisos criados
  // depois dele continuam não lidos, como a API garante.
  const maisRecenteDaPagina =
    pagina?.maisRecente ?? pagina?.avisos[0]?.id ?? null;

  function tentarNovamente() {
    invalidarPaginacao();
    setTela('carregando');
    setErroDeMais(null);
    agendarLeituraDaPrimeiraPagina();
  }

  // Uma falha ou um conflito de visibilidade na marcação não deixa a tela com
  // estado de leitura incerto: a consulta é refeita e o servidor volta a ser a
  // autoridade. A resposta 401/403 segue o mesmo tratamento da leitura.
  function recarregarDepoisDeFalha() {
    invalidarPaginacao();
    agendarLeituraDaPrimeiraPagina();
  }

  function tratarSessaoRecusada(status: number): boolean {
    if (status === 401) {
      setTela('sessao');
      router.replace('/login');
      return true;
    }
    if (status === 403) {
      setTela('restrito');
      return true;
    }
    return false;
  }

  function aplicarLeituraIndividual(id: string, contagem: number) {
    setPagina((atual) =>
      atual === null
        ? atual
        : {
            ...atual,
            naoLidas: contagem,
            avisos: atual.avisos.map((aviso) =>
              aviso.id === id && aviso.lidoEm === null
                ? { ...aviso, lidoEm: new Date() }
                : aviso,
            ),
          },
    );
  }

  // A fronteira enviada é o aviso mais recente da listagem no momento do
  // clique. Se um aviso novo entrou na lista enquanto o PATCH estava em
  // trânsito, ele fica antes da fronteira e continua não lido; só os avisos na
  // fronteira ou mais antigos são marcados. Sem a fronteira na lista atual,
  // não há como inferir o corte: a contagem do servidor é aplicada e os pontos
  // de leitura ficam para a próxima consulta.
  function aplicarLeituraEmLote(limite: string, contagem: number) {
    setPagina((atual) => {
      if (atual === null) {
        return atual;
      }
      const fronteira = atual.avisos.findIndex(
        (aviso) => aviso.id === limite,
      );
      return {
        ...atual,
        naoLidas: contagem,
        avisos:
          fronteira < 0
            ? atual.avisos
            : atual.avisos.map((aviso, posicao) =>
                posicao >= fronteira && aviso.lidoEm === null
                  ? { ...aviso, lidoEm: new Date() }
                  : aviso,
              ),
      };
    });
  }

  async function marcarAviso(id: string): Promise<boolean> {
    if (mutacaoEmAndamento.current) {
      return false;
    }

    mutacaoEmAndamento.current = true;
    invalidarPaginacao();
    setMarcandoId(id);
    try {
      const resposta = await fetch(
        `/api/notificacoes/${encodeURIComponent(id)}/ler`,
        {
          method: 'PATCH',
          cache: 'no-store',
          credentials: 'same-origin',
          // A navegação do link espera a confirmação, mas o keepalive protege
          // o pedido se a tela for fechada por outro caminho.
          keepalive: true,
        },
      );
      if (tratarSessaoRecusada(resposta.status)) {
        return false;
      }
      if (!resposta.ok) {
        recarregarDepoisDeFalha();
        return false;
      }

      const contagem = lerContagem(
        await resposta.json().catch(() => null),
      );
      if (contagem === null) {
        recarregarDepoisDeFalha();
        return false;
      }

      // Uma consulta iniciada antes desta mutação não pode repintar a lista
      // com o estado anterior à leitura.
      geracaoDaConsulta.current += 1;
      liberarPrimeiraPagina();
      aplicarLeituraIndividual(id, contagem);
      avisarAtualizacaoDeNotificacoes();
      return true;
    } catch {
      recarregarDepoisDeFalha();
      return false;
    } finally {
      mutacaoEmAndamento.current = false;
      setMarcandoId(null);
    }
  }

  async function marcarTudo() {
    const limite = maisRecenteDaPagina;
    if (limite === null || mutacaoEmAndamento.current) {
      focoNoMarcarTudo.current = false;
      return;
    }

    mutacaoEmAndamento.current = true;
    invalidarPaginacao();
    setMarcandoTudo(true);
    try {
      const resposta = await fetch('/api/notificacoes/ler-ate', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: limite }),
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (tratarSessaoRecusada(resposta.status)) {
        return;
      }
      if (!resposta.ok) {
        recarregarDepoisDeFalha();
        return;
      }

      const contagem = lerContagem(
        await resposta.json().catch(() => null),
      );
      if (contagem === null) {
        recarregarDepoisDeFalha();
        return;
      }

      // A lista é atualizada só até a fronteira enviada. Qualquer resposta de
      // consulta anterior a esta mutação é descartada pela geração.
      geracaoDaConsulta.current += 1;
      liberarPrimeiraPagina();
      aplicarLeituraEmLote(limite, contagem);
      avisarAtualizacaoDeNotificacoes();
    } catch {
      recarregarDepoisDeFalha();
    } finally {
      mutacaoEmAndamento.current = false;
      setMarcandoTudo(false);
    }
  }

  async function carregarMais() {
    const cursor = pagina?.proximoCursor;
    if (
      cursor === null ||
      cursor === undefined ||
      primeiraPaginaEmAndamento.current ||
      paginacaoEmAndamento.current !== null ||
      mutacaoEmAndamento.current
    ) {
      return;
    }

    // A trava é síncrona: dois cliques antes do próximo render não disparam
    // duas requisições. A página seguinte pertence à geração e ao cursor que a
    // pediu; uma releitura da primeira página ou uma mutação invalida ambos.
    const pedido: PedidoDePagina = {
      token: proximoTokenDePaginacao.current + 1,
      cursor,
      geracao: geracaoDaConsulta.current,
    };
    proximoTokenDePaginacao.current = pedido.token;
    paginacaoEmAndamento.current = pedido;
    setCarregandoMais(true);
    setErroDeMais(null);

    // A validade não depende da trava: o finally pode liberá-la antes de o
    // React executar o atualizador de estado. O token só muda com uma
    // requisição nova ou uma invalidação, então ele protege o atualizador.
    const aindaVale = () =>
      proximoTokenDePaginacao.current === pedido.token &&
      pedido.geracao === geracaoDaConsulta.current;

    try {
      const resposta = await fetch(
        `/api/notificacoes?limit=${LIMITE_DA_PAGINA}&cursor=${encodeURIComponent(cursor)}`,
        {
          cache: 'no-store',
          credentials: 'same-origin',
        },
      );
      if (!aindaVale()) {
        return;
      }
      if (tratarSessaoRecusada(resposta.status)) {
        return;
      }
      if (!resposta.ok) {
        setErroDeMais('Não foi possível carregar mais avisos.');
        return;
      }

      const lida = lerPaginaDaCentral(
        await resposta.json().catch(() => null),
      );
      if (!aindaVale()) {
        return;
      }
      if (lida === null) {
        setErroDeMais('Não foi possível carregar mais avisos.');
        return;
      }

      setPagina((atual) => {
        if (!aindaVale()) {
          return atual;
        }
        if (atual === null) {
          return lida;
        }
        if (atual.proximoCursor !== pedido.cursor) {
          return atual;
        }
        const conhecidos = new Set(atual.avisos.map((aviso) => aviso.id));
        return {
          ...atual,
          avisos: [
            ...atual.avisos,
            ...lida.avisos.filter((aviso) => !conhecidos.has(aviso.id)),
          ],
          proximoCursor: lida.proximoCursor,
          naoLidas: lida.naoLidas,
        };
      });
    } catch {
      if (aindaVale()) {
        setErroDeMais('Não foi possível carregar mais avisos.');
      }
    } finally {
      if (paginacaoEmAndamento.current === pedido) {
        paginacaoEmAndamento.current = null;
        setCarregandoMais(false);
      }
    }
  }

  const podeMarcarTudo =
    tela === 'conteudo' &&
    pagina !== null &&
    pagina.avisos.length > 0 &&
    pagina.naoLidas > 0 &&
    maisRecenteDaPagina !== null;

  // Quando o lote termina, "Marcar lidas" pode sair da tela. Se o foco estava
  // nesse botão e não foi movido pelo usuário, ele continua na própria ação
  // (se ainda houver o que marcar) ou no status estável da lista.
  useEffect(() => {
    if (marcandoTudo || !focoNoMarcarTudo.current) {
      return;
    }
    focoNoMarcarTudo.current = false;
    const ativo = document.activeElement;
    if (ativo !== null && ativo !== document.body) {
      return;
    }
    const alvo = podeMarcarTudo
      ? botaoMarcarTudo.current
      : statusDaContagem.current;
    alvo?.focus();
  }, [marcandoTudo, podeMarcarTudo]);

  return (
    <div className="mx-auto flex w-full max-w-[390px] flex-1 flex-col bg-surface">
      <main className="siena-stagger flex w-full flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
        <header className="flex items-center justify-between gap-space-2">
          <div className="flex min-w-0 items-center gap-space-3">
            <Link
              href={volta.href}
              aria-label={volta.rotulo}
              className="siena-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-outline bg-surface-container text-on-surface"
            >
              <Icone nome="chevron_left" className="text-[20px]" />
            </Link>
            <h1 className="truncate font-headline text-headline-lg text-on-surface">
              Notificações
            </h1>
          </div>
          {podeMarcarTudo ? (
            <button
              ref={botaoMarcarTudo}
              type="button"
              onClick={() => {
                focoNoMarcarTudo.current = true;
                void marcarTudo();
              }}
              disabled={marcandoTudo || marcandoId !== null}
              aria-busy={marcandoTudo || undefined}
              className="siena-press min-h-[44px] shrink-0 rounded-full border border-outline bg-surface-container px-space-3 font-label text-[12px] font-bold whitespace-nowrap text-carmim-600 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {marcandoTudo ? 'Marcando…' : 'Marcar lidas'}
            </button>
          ) : null}
        </header>

        {tela === 'carregando' ? (
          <p
            role="status"
            className="font-body text-body-lg text-on-surface-variant"
          >
            Carregando as notificações…
          </p>
        ) : null}

        {tela === 'sessao' ? (
          <Card className="flex flex-col gap-space-3">
            <h2 className="font-title text-title-lg text-on-surface">
              Sua sessão expirou
            </h2>
            <p className="text-pretty font-body text-body-lg text-on-surface-variant">
              Entre novamente para ver as suas notificações.
            </p>
            <Link
              href="/login"
              className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
            >
              Entrar
            </Link>
          </Card>
        ) : null}

        {tela === 'restrito' ? (
          <Card className="flex flex-col gap-space-3">
            <div className="flex items-center gap-space-2 text-on-surface">
              <Icone nome="lock" className="text-[22px] text-carmim-600" />
              <h2 className="font-title text-title-lg">
                Acesso restrito às notificações
              </h2>
            </div>
            <p className="text-pretty font-body text-body-lg text-on-surface-variant">
              Esta área é reservada às contas ativas do clube.
            </p>
            <Link
              href="/"
              className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
            >
              Voltar à entrada
            </Link>
          </Card>
        ) : null}

        {tela === 'erro' ? (
          <Card className="flex flex-col gap-space-3">
            <div className="flex items-center gap-space-2 text-on-surface">
              <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
              <h2 className="font-title text-title-lg">
                Não foi possível carregar as notificações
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
              onClick={tentarNovamente}
              className="rounded"
            >
              Tentar novamente
            </Botao>
          </Card>
        ) : null}

        {tela === 'conteudo' && pagina !== null ? (
          pagina.avisos.length === 0 ? (
            <Card className="flex flex-col items-center gap-space-3 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant">
                <Icone nome="notifications_none" className="text-[28px]" />
              </div>
              <h2 className="font-title text-title-lg text-on-surface">
                Nenhuma notificação por aqui
              </h2>
              <p className="text-pretty font-body text-body-lg text-on-surface-variant">
                Quando houver um aviso para você, ele aparece nesta central.
              </p>
            </Card>
          ) : (
            <>
              {grupos.map((grupo) => (
                <section
                  key={grupo.rotulo}
                  aria-label={grupo.rotulo}
                  className="flex flex-col gap-space-2"
                >
                  <h2 className="font-label text-label-sm uppercase text-on-surface-variant">
                    {grupo.rotulo}
                  </h2>
                  <ul className="divide-y divide-outline overflow-hidden rounded-lg border border-outline bg-surface-container">
                    {grupo.avisos.map((aviso) => (
                      <ItemDaNotificacao
                        key={aviso.id}
                        aviso={aviso}
                        marcando={marcandoId === aviso.id}
                        bloqueado={marcandoTudo || marcandoId !== null}
                        aoMarcar={marcarAviso}
                      />
                    ))}
                  </ul>
                </section>
              ))}

              <footer className="flex flex-col gap-space-3 pt-space-1 text-center">
                {erroDeMais !== null ? (
                  <p
                    role="alert"
                    className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                  >
                    {erroDeMais}
                  </p>
                ) : null}

                {pagina.proximoCursor !== null ? (
                  <Botao
                    variante="secundario"
                    type="button"
                    onClick={() => void carregarMais()}
                    carregando={carregandoMais || carregandoPrimeiraPagina}
                    className="w-full rounded"
                  >
                    Carregar mais avisos
                  </Botao>
                ) : null}

                <p
                  ref={statusDaContagem}
                  tabIndex={-1}
                  aria-live="polite"
                  className="text-center font-body text-body-sm text-on-surface-variant tabular-nums focus:outline-2 focus:-outline-offset-2 focus:outline-carmim-600"
                >
                  {pagina.naoLidas === 0
                    ? 'Tudo lido por aqui.'
                    : pagina.naoLidas === 1
                      ? '1 aviso não lido.'
                      : `${pagina.naoLidas} avisos não lidos.`}
                </p>
              </footer>
            </>
          )
        ) : null}
      </main>
    </div>
  );
}

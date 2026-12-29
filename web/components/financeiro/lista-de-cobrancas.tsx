'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import escudo from '../../../assets/images/escudo_ae_siena.png';
import { formatarMoeda } from '../inicio/formato';
import { BottomSheet } from '../ui/bottom-sheet';
import { Botao } from '../ui/botao';
import { Card } from '../ui/card';
import { Icone } from '../ui/icone';
import {
  centavosTextoParaBigInt,
  cobrancaAceitaEnvio,
  consultarCobrancaDoAtleta,
  consultarCodigoPixDoAtleta,
  ErroDaConsultaDoAtleta,
  formatarVencimentoCivil,
  listarCobrancasDoAtleta,
  type CobrancaDoAtleta,
  type DetalheDaCobrancaDoAtleta,
  type EnvioAceito,
} from './cobrancas-do-atleta-api';
import { EnviarComprovante } from './enviar-comprovante';
import { PagarComPix } from './pagar-com-pix';
import { SeloDaCobranca } from './selo-da-cobranca';

// A11 · Cobranças (change financeiro-pix, tarefa 3.2; fidelidade
// visual): a lista própria do atleta autenticado, em qualquer estado
// persistido, na ordem da API (vencimento, id). Cada item mostra título,
// vencimento civil, valor exato em reais a partir do texto de centavos e
// o selo do estado. Na rota /cobrancas a tela monta o cabeçalho com o
// escudo do clube, o total em aberto com "Pagar tudo", o bloco copiável
// da chave PIX e abre A12 em BottomSheet sobre a própria lista, sem
// tirar o atleta de /cobrancas; a rota direta /cobrancas/{id} continua
// funcionando pelo próprio link de cada item. Carregamento, vazio, erro
// com retentativa, sessão expirada (401 → login) e acesso restrito (403)
// são estados próprios da lista; nenhum valor inventado preenche item
// ou total — a soma "em aberto" da Home não se repete aqui.
//
// A folha A12 sempre revalida, em paralelo, o detalhe da cobrança e o
// código PIX do clube ao abrir ou trocar de cobrança: o status pode ter
// mudado desde a leitura de A11 e o admin pode ter trocado a chave. Só
// a resposta da cobrança ainda ativa vale; fechar a folha ou trocar de
// cobrança descarta o que chegar depois.

type Tela = 'carregando' | 'pronto' | 'sessao' | 'restrito' | 'erro';
type EstadoDoPix = 'carregando' | 'pronto' | 'erro';
type EstadoDaFolha = 'carregando' | 'pronto' | 'erro';
type FolhaAberta = { cobranca: CobrancaDoAtleta; emLote: boolean };

export type PropriedadesDaListaDeCobrancas = {
  // A rota /cobrancas monta a A11 completa (escudo, resumo, chave PIX e
  // folha A12 sobre a lista). Sem o modo, o componente isola a leitura e
  // a apresentação da lista de cobranças.
  modoA11?: boolean;
};

function linhaDoVencimento(cobranca: CobrancaDoAtleta): string {
  const vencimento = formatarVencimentoCivil(cobranca.vencimento);
  if (cobranca.status === 'overdue') {
    return `Venceu em ${vencimento}`;
  }
  if (cobranca.status === 'open') {
    return `Vence em ${vencimento}`;
  }
  return `Vencimento em ${vencimento}`;
}

function tituloDoEstadoAtual(status: string): string {
  if (status === 'paid') {
    return 'Pagamento confirmado';
  }
  if (status === 'receipt_under_review') {
    return 'Comprovante em análise';
  }
  if (status === 'cancelled') {
    return 'Cobrança cancelada';
  }
  return 'Pagamento indisponível';
}

function explicacaoDoEstadoAtual(status: string): string {
  if (status === 'paid') {
    return 'O clube confirmou o PIX desta cobrança.';
  }
  if (status === 'receipt_under_review') {
    return 'O comprovante já está em análise pelo clube. Assim que houver uma decisão, esta cobrança é atualizada.';
  }
  if (status === 'cancelled') {
    return 'Esta cobrança foi cancelada e não aceita pagamento pelo aplicativo.';
  }
  return 'Esta cobrança não aceita mais pagamento pelo aplicativo.';
}

export function TelaDeCobrancasDoAtleta() {
  return <ListaDeCobrancas modoA11 />;
}

export function ListaDeCobrancas({
  modoA11 = false,
}: PropriedadesDaListaDeCobrancas = {}) {
  const router = useRouter();
  const [tela, setTela] = useState<Tela>('carregando');
  const [cobrancas, setCobrancas] = useState<CobrancaDoAtleta[]>([]);
  const [tentativa, setTentativa] = useState(0);
  const [estadoDoPix, setEstadoDoPix] = useState<EstadoDoPix>('carregando');
  const [codigoPix, setCodigoPix] = useState<string | null>(null);
  const [folhaAberta, setFolhaAberta] = useState<FolhaAberta | null>(null);
  const [estadoDaFolha, setEstadoDaFolha] = useState<EstadoDaFolha>('carregando');
  const [detalheDaFolha, setDetalheDaFolha] = useState<DetalheDaCobrancaDoAtleta | null>(null);
  const [codigoPixDaFolha, setCodigoPixDaFolha] = useState<string | null>(null);
  const [erroDaFolha, setErroDaFolha] = useState<string | null>(null);
  const [tentativaDaFolha, setTentativaDaFolha] = useState(0);
  const [chaveCopiada, setChaveCopiada] = useState(false);
  const geracaoDaListaRef = useRef(0);
  const versaoDoPixRef = useRef(0);

  const cobrancaNaFolha = folhaAberta?.cobranca ?? null;
  const folhaEmLote = folhaAberta?.emLote ?? false;
  const idDaFolha = cobrancaNaFolha?.id ?? null;

  useEffect(() => {
    let ativo = true;

    async function carregar() {
      try {
        const lidas = await listarCobrancasDoAtleta();
        if (!ativo) {
          return;
        }
        geracaoDaListaRef.current += 1;
        setCobrancas(lidas);
        setTela('pronto');
      } catch (erro) {
        if (!ativo) {
          return;
        }
        if (erro instanceof ErroDaConsultaDoAtleta && erro.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        if (erro instanceof ErroDaConsultaDoAtleta && erro.status === 403) {
          setTela('restrito');
          return;
        }
        setTela('erro');
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
  }, [router, tentativa]);

  useEffect(() => {
    if (!modoA11) {
      return;
    }
    let ativo = true;
    const versao = versaoDoPixRef.current;

    async function carregarPix() {
      try {
        const codigo = await consultarCodigoPixDoAtleta();
        if (!ativo || versao !== versaoDoPixRef.current) {
          return;
        }
        setCodigoPix(codigo);
        setEstadoDoPix('pronto');
      } catch (erro) {
        if (!ativo) {
          return;
        }
        if (erro instanceof ErroDaConsultaDoAtleta && erro.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        setEstadoDoPix('erro');
      }
    }

    void carregarPix();
    return () => {
      ativo = false;
    };
  }, [modoA11, router]);

  useEffect(() => {
    if (!modoA11 || idDaFolha === null) {
      return;
    }
    let ativo = true;

    async function revalidarFolha() {
      const id = idDaFolha as string;
      const geracaoNoInicio = geracaoDaListaRef.current;
      const [respostaDetalhe, respostaPix] = await Promise.allSettled([
        consultarCobrancaDoAtleta(id),
        consultarCodigoPixDoAtleta(),
      ]);
      if (!ativo) {
        return;
      }

      const erroDetalhe =
        respostaDetalhe.status === 'rejected' ? respostaDetalhe.reason : null;
      const erroPix =
        respostaPix.status === 'rejected' ? respostaPix.reason : null;
      if (
        (erroDetalhe instanceof ErroDaConsultaDoAtleta && erroDetalhe.status === 401) ||
        (erroPix instanceof ErroDaConsultaDoAtleta && erroPix.status === 401)
      ) {
        setTela('sessao');
        router.replace('/login');
        return;
      }
      if (respostaPix.status === 'fulfilled') {
        versaoDoPixRef.current += 1;
        setCodigoPix(respostaPix.value);
        setEstadoDoPix('pronto');
      }
      if (respostaDetalhe.status === 'rejected') {
        setErroDaFolha(
          'Não foi possível carregar a cobrança. Tente novamente em instantes.',
        );
        setEstadoDaFolha('erro');
        return;
      }

      const detalhe = respostaDetalhe.value;
      if (geracaoDaListaRef.current !== geracaoNoInicio) {
        setTentativaDaFolha((valor) => valor + 1);
        return;
      }
      if (respostaPix.status === 'rejected') {
        setErroDaFolha(
          'Não foi possível carregar o código PIX. Tente novamente em instantes.',
        );
        setEstadoDaFolha('erro');
        return;
      }
      setDetalheDaFolha(detalhe);
      setCobrancas((atuais) =>
        atuais.map((item) =>
          item.id === detalhe.id
            ? {
                id: item.id,
                categoria: detalhe.categoria,
                titulo: detalhe.titulo,
                valorCentavos: detalhe.valorCentavos,
                vencimento: detalhe.vencimento,
                status: detalhe.status,
              }
            : item,
        ),
      );
      setCodigoPixDaFolha(respostaPix.value);
      setEstadoDaFolha('pronto');
    }

    void revalidarFolha();
    return () => {
      ativo = false;
    };
  }, [modoA11, idDaFolha, tentativaDaFolha, router]);

  useEffect(() => {
    if (!chaveCopiada) {
      return;
    }
    const temporizador = window.setTimeout(() => setChaveCopiada(false), 2400);
    return () => window.clearTimeout(temporizador);
  }, [chaveCopiada]);

  async function copiarChavePix() {
    if (codigoPix === null) {
      return;
    }
    try {
      await navigator.clipboard.writeText(codigoPix);
      setChaveCopiada(true);
    } catch {
      setChaveCopiada(false);
    }
  }

  function fecharFolha() {
    setFolhaAberta(null);
  }

  function abrirFolha(cobranca: CobrancaDoAtleta, emLote: boolean) {
    setEstadoDaFolha('carregando');
    setDetalheDaFolha(null);
    setCodigoPixDaFolha(null);
    setErroDaFolha(null);
    setFolhaAberta({ cobranca, emLote });
  }

  function trocarCobrancaDaFolha(cobranca: CobrancaDoAtleta) {
    if (cobranca.id === cobrancaNaFolha?.id) {
      return;
    }
    setEstadoDaFolha('carregando');
    setDetalheDaFolha(null);
    setCodigoPixDaFolha(null);
    setErroDaFolha(null);
    setFolhaAberta((atual) =>
      atual === null ? null : { ...atual, cobranca },
    );
  }

  function abrirCobrancaNaFolha(
    evento: MouseEvent<HTMLAnchorElement>,
    cobranca: CobrancaDoAtleta,
  ) {
    if (!modoA11 || !cobrancaAceitaEnvio(cobranca.status)) {
      return;
    }
    if (
      evento.metaKey ||
      evento.ctrlKey ||
      evento.shiftKey ||
      evento.altKey ||
      evento.button !== 0
    ) {
      return;
    }
    evento.preventDefault();
    abrirFolha(cobranca, false);
  }

  function abrirPagarTudo(cobrancasEmAberto: CobrancaDoAtleta[]) {
    const primeira = cobrancasEmAberto[0];
    if (primeira === undefined) {
      return;
    }
    abrirFolha(primeira, cobrancasEmAberto.length >= 2);
  }

  function aoEnviarComprovante(cobrancaId: string, envio: EnvioAceito) {
    setCobrancas((atuais) =>
      atuais.map((item) =>
        item.id === envio.cobrancaId ? { ...item, status: envio.estado } : item,
      ),
    );
    setFolhaAberta((atual) =>
      atual !== null && atual.cobranca.id === cobrancaId ? null : atual,
    );
    setTentativa((valor) => valor + 1);
  }

  function aoConflitoNoEnvio(cobrancaId: string) {
    setFolhaAberta((atual) =>
      atual !== null && atual.cobranca.id === cobrancaId ? null : atual,
    );
    setTentativa((valor) => valor + 1);
  }

  function cabecalho() {
    return (
      <header className="flex items-center justify-between">
        <h1 className="font-headline text-headline-lg text-on-surface">Cobranças</h1>
        {modoA11 && (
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
        )}
      </header>
    );
  }

  if (tela === 'carregando') {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        {cabecalho()}
        <p
          role="status"
          className="mt-space-4 font-body text-body-lg text-on-surface-variant"
        >
          Carregando as suas cobranças…
        </p>
      </main>
    );
  }

  if (tela === 'sessao') {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        {cabecalho()}
        <Card className="mt-space-4 flex flex-col gap-space-3">
          <h2 className="font-title text-title-lg">Sua sessão expirou</h2>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Entre novamente para ver as suas cobranças.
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
        {cabecalho()}
        <Card className="mt-space-4 flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="lock" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Acesso restrito às cobranças
            </h2>
          </div>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Esta área é reservada aos atletas ativos do clube.
          </p>
        </Card>
      </main>
    );
  }

  if (tela === 'erro') {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        {cabecalho()}
        <Card className="mt-space-4 flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Não foi possível carregar as cobranças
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
            onClick={() => {
              setTela('carregando');
              setTentativa((valor) => valor + 1);
            }}
            className="rounded"
          >
            Tentar novamente
          </Botao>
        </Card>
      </main>
    );
  }

  const cobrancasEmAberto = cobrancas.filter((item) =>
    cobrancaAceitaEnvio(item.status),
  );
  const totalEmAberto = cobrancasEmAberto.reduce((total, item) => {
    const valor = centavosTextoParaBigInt(item.valorCentavos);
    return valor === null ? total : total + valor;
  }, BigInt(0));
  const vencidas = cobrancasEmAberto.filter((item) => item.status === 'overdue').length;
  const primeiraEmAberto = cobrancasEmAberto[0];
  const valorDaFolha =
    cobrancaNaFolha === null
      ? null
      : centavosTextoParaBigInt(cobrancaNaFolha.valorCentavos);
  const valorDaCobrancaAtiva =
    detalheDaFolha !== null
      ? centavosTextoParaBigInt(detalheDaFolha.valorCentavos) ?? valorDaFolha
      : valorDaFolha;
  const indiceDaAtiva =
    cobrancaNaFolha === null
      ? -1
      : cobrancasEmAberto.findIndex((item) => item.id === cobrancaNaFolha.id);
  const mostrarSeletor =
    modoA11 &&
    folhaEmLote &&
    cobrancaNaFolha !== null &&
    cobrancasEmAberto.some((item) => item.id !== cobrancaNaFolha.id);

  return (
    <>
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
        {cabecalho()}

        {modoA11 && cobrancas.length > 0 && (
          <>
            <section className="relative flex items-end justify-between gap-space-3 overflow-hidden rounded-xl bg-gradient-to-br from-carmim-600 to-carmim-800 p-space-5 text-on-primary">
              <div className="flex flex-col gap-space-1">
                <span className="font-body text-body-sm text-carmim-100">
                  Total em aberto
                </span>
                <span className="font-display text-display-lg-mobile text-on-primary tabular-nums">
                  {formatarMoeda(totalEmAberto)}
                </span>
                <span className="font-body text-body-sm text-carmim-100 tabular-nums">
                  {cobrancasEmAberto.length}{' '}
                  {cobrancasEmAberto.length === 1 ? 'cobrança' : 'cobranças'}
                  {vencidas > 0
                    ? ` · ${vencidas} ${vencidas === 1 ? 'vencida' : 'vencidas'}`
                    : ''}
                </span>
              </div>
              {primeiraEmAberto !== undefined && (
                <button
                  type="button"
                  onClick={() => abrirPagarTudo(cobrancasEmAberto)}
                  className="siena-press flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-full bg-surface-container px-space-4 font-label text-label-lg text-carmim-800"
                >
                  <Icone nome="qr_code_2" className="text-[18px]" />
                  Pagar tudo
                </button>
              )}
            </section>

            <section className="flex items-center gap-space-3 rounded-lg border border-outline bg-surface-container p-space-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm bg-surface-container-low text-on-surface">
                <Icone nome="qr_code_2" className="text-[22px]" />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-space-1">
                <span className="font-body text-body-sm text-on-surface-variant">
                  Código PIX do clube
                </span>
                {estadoDoPix === 'carregando' ? (
                  <span
                    role="status"
                    className="font-body text-body-sm text-on-surface-variant"
                  >
                    Carregando o código PIX…
                  </span>
                ) : estadoDoPix === 'erro' ? (
                  <span
                    role="alert"
                    className="font-body text-body-sm text-carmim-800"
                  >
                    Não foi possível carregar o código PIX do clube.
                  </span>
                ) : codigoPix === null ? (
                  <span
                    role="status"
                    className="font-body text-body-sm text-on-surface-variant"
                  >
                    Código PIX indisponível: o clube ainda não configurou o PIX.
                  </span>
                ) : (
                  <textarea
                    readOnly
                    rows={2}
                    value={codigoPix}
                    aria-label="Código PIX do clube"
                    spellCheck={false}
                    onFocus={(evento) => evento.currentTarget.select()}
                    className="w-full resize-none rounded border border-outline bg-surface-container px-space-2 py-space-1 font-body text-body-sm break-all text-on-surface focus:border-carmim-600 focus:outline-none"
                  />
                )}
              </div>
              {estadoDoPix === 'pronto' && codigoPix !== null && (
                <button
                  type="button"
                  onClick={() => void copiarChavePix()}
                  aria-label="Copiar código PIX do clube"
                  className="siena-press flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full bg-carmim-100 px-space-3 font-label text-label-lg text-carmim-600"
                >
                  <Icone
                    nome={chaveCopiada ? 'check' : 'content_copy'}
                    className="text-[16px]"
                  />
                  <span>{chaveCopiada ? 'Copiado' : 'Copiar'}</span>
                </button>
              )}
            </section>
          </>
        )}

        {cobrancas.length === 0 ? (
          <Card className="flex flex-col items-center gap-space-3 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant">
              <Icone nome="account_balance_wallet" className="text-[26px]" />
            </div>
            <h2 className="font-title text-title-lg text-on-surface">
              Nenhuma cobrança por aqui
            </h2>
            <p className="font-body text-body-lg text-pretty text-on-surface-variant">
              Quando o clube publicar uma cobrança para você, ela aparece
              nesta lista.
            </p>
          </Card>
        ) : (
          <ul className="flex flex-col gap-space-3" aria-label="Suas cobranças">
            {cobrancas.map((cobranca) => {
              const valor = centavosTextoParaBigInt(cobranca.valorCentavos);
              return (
                <li key={cobranca.id}>
                  <Link
                    href={`/cobrancas/${cobranca.id}`}
                    onClick={(evento) => abrirCobrancaNaFolha(evento, cobranca)}
                    className="siena-press flex items-center gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4"
                  >
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm bg-surface-container-low text-on-surface-variant">
                      <Icone
                        nome={cobranca.status === 'overdue' ? 'event_busy' : 'calendar_today'}
                        className="text-[20px]"
                      />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col gap-space-1">
                      <span className="font-title text-title-lg text-on-surface">
                        {cobranca.titulo}
                      </span>
                      <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                        {linhaDoVencimento(cobranca)}
                      </span>
                      <SeloDaCobranca status={cobranca.status} />
                    </span>
                    <span className="font-display text-title-lg text-on-surface tabular-nums">
                      {valor === null ? cobranca.valorCentavos : formatarMoeda(valor)}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </main>

      {modoA11 && (
        <BottomSheet
          aberto={cobrancaNaFolha !== null}
          titulo="Pagar com PIX"
          aoFechar={fecharFolha}
        >
          {cobrancaNaFolha !== null && (
            <div className="flex flex-col gap-space-4">
              {mostrarSeletor && (
                <div className="flex flex-col gap-space-2 rounded-lg border border-outline bg-surface-container-low p-space-3">
                  <p
                    role="status"
                    className="font-body text-body-sm text-on-surface-variant"
                  >
                    Cada cobrança exige um comprovante individual.
                  </p>
                  <span className="font-label text-label-lg text-on-surface tabular-nums">
                    {indiceDaAtiva >= 0 ? indiceDaAtiva + 1 : 1} de{' '}
                    {cobrancasEmAberto.length}
                  </span>
                  <div
                    role="group"
                    aria-label="Cobranças em aberto"
                    className="flex flex-wrap gap-space-2"
                  >
                    {cobrancasEmAberto.map((item, indice) => {
                      const ativa = item.id === cobrancaNaFolha.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={ativa}
                          aria-label={`Selecionar ${item.titulo}`}
                          onClick={() => trocarCobrancaDaFolha(item)}
                          className={`siena-press flex min-h-[44px] items-center rounded-full px-space-3 font-label text-label-lg ${
                            ativa
                              ? 'bg-carmim-600 text-on-primary'
                              : 'border border-outline bg-surface-container text-on-surface'
                          }`}
                        >
                          <span className="tabular-nums">{indice + 1}</span>
                          <span className="ml-1.5">{item.titulo}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {estadoDaFolha === 'carregando' ? (
                <>
                  <div className="flex flex-col gap-space-1">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      {cobrancaNaFolha.titulo}
                    </span>
                    <span className="font-display text-display-lg-mobile text-on-surface tabular-nums">
                      {valorDaFolha === null
                        ? cobrancaNaFolha.valorCentavos
                        : formatarMoeda(valorDaFolha)}
                    </span>
                  </div>
                  <p
                    role="status"
                    className="font-body text-body-lg text-on-surface-variant"
                  >
                    Carregando a cobrança e o código PIX…
                  </p>
                </>
              ) : estadoDaFolha === 'erro' ? (
                <>
                  <div className="flex flex-col gap-space-1">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      {cobrancaNaFolha.titulo}
                    </span>
                    <span className="font-display text-display-lg-mobile text-on-surface tabular-nums">
                      {valorDaFolha === null
                        ? cobrancaNaFolha.valorCentavos
                        : formatarMoeda(valorDaFolha)}
                    </span>
                  </div>
                  <p
                    role="alert"
                    className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
                  >
                    {erroDaFolha ??
                      'Não foi possível carregar a cobrança. Tente novamente em instantes.'}
                  </p>
                  <Botao
                    variante="secundario"
                    type="button"
                    onClick={() => {
                      setEstadoDaFolha('carregando');
                      setDetalheDaFolha(null);
                      setCodigoPixDaFolha(null);
                      setErroDaFolha(null);
                      setTentativaDaFolha((valor) => valor + 1);
                    }}
                    className="rounded"
                  >
                    Tentar novamente
                  </Botao>
                </>
              ) : detalheDaFolha !== null &&
                !cobrancaAceitaEnvio(detalheDaFolha.status) ? (
                <div className="flex flex-col gap-space-3">
                  <div className="flex flex-col gap-space-1">
                    <span className="font-body text-body-sm text-on-surface-variant">
                      {detalheDaFolha.titulo}
                    </span>
                    <span className="font-display text-display-lg-mobile text-on-surface tabular-nums">
                      {valorDaCobrancaAtiva === null
                        ? detalheDaFolha.valorCentavos
                        : formatarMoeda(valorDaCobrancaAtiva)}
                    </span>
                  </div>
                  <div className="flex items-center gap-space-2">
                    <SeloDaCobranca status={detalheDaFolha.status} />
                  </div>
                  <Card className="flex flex-col gap-space-2">
                    <h3 className="font-title text-title-lg text-on-surface">
                      {tituloDoEstadoAtual(detalheDaFolha.status)}
                    </h3>
                    <p className="font-body text-body-lg text-pretty text-on-surface-variant">
                      {explicacaoDoEstadoAtual(detalheDaFolha.status)}
                    </p>
                  </Card>
                </div>
              ) : (
                <>
                  <PagarComPix
                    key={`pagar-${cobrancaNaFolha.id}`}
                    titulo={detalheDaFolha?.titulo ?? cobrancaNaFolha.titulo}
                    valorCentavos={valorDaCobrancaAtiva ?? BigInt(0)}
                    codigoPix={codigoPixDaFolha}
                  />
                  <EnviarComprovante
                    key={`enviar-${cobrancaNaFolha.id}`}
                    cobrancaId={cobrancaNaFolha.id}
                    aoSucesso={(envio) =>
                      aoEnviarComprovante(cobrancaNaFolha.id, envio)
                    }
                    aoConflito={() => aoConflitoNoEnvio(cobrancaNaFolha.id)}
                  />
                </>
              )}
            </div>
          )}
        </BottomSheet>
      )}
    </>
  );
}

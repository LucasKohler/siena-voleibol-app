'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type MouseEvent } from 'react';
import escudo from '../../../assets/images/escudo_ae_siena.png';
import { formatarMoeda } from '../inicio/formato';
import { BottomSheet } from '../ui/bottom-sheet';
import { Botao } from '../ui/botao';
import { Card } from '../ui/card';
import { Icone } from '../ui/icone';
import {
  centavosTextoParaBigInt,
  cobrancaAceitaEnvio,
  consultarCodigoPixDoAtleta,
  ErroDaConsultaDoAtleta,
  formatarVencimentoCivil,
  listarCobrancasDoAtleta,
  type CobrancaDoAtleta,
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

type Tela = 'carregando' | 'pronto' | 'sessao' | 'restrito' | 'erro';
type EstadoDoPix = 'carregando' | 'pronto' | 'erro';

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
  const [tentativaDoPix, setTentativaDoPix] = useState(0);
  const [cobrancaNaFolha, setCobrancaNaFolha] = useState<CobrancaDoAtleta | null>(null);
  const [chaveCopiada, setChaveCopiada] = useState(false);

  useEffect(() => {
    let ativo = true;

    async function carregar() {
      try {
        const lidas = await listarCobrancasDoAtleta();
        if (!ativo) {
          return;
        }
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

    async function carregarPix() {
      try {
        const codigo = await consultarCodigoPixDoAtleta();
        if (!ativo) {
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
  }, [modoA11, router, tentativaDoPix]);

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
    setCobrancaNaFolha(cobranca);
  }

  function aoEnviarComprovante(envio: EnvioAceito) {
    setCobrancas((atuais) =>
      atuais.map((item) =>
        item.id === envio.cobrancaId ? { ...item, status: envio.estado } : item,
      ),
    );
    setCobrancaNaFolha(null);
    setTentativa((valor) => valor + 1);
  }

  function aoConflitoNoEnvio() {
    setCobrancaNaFolha(null);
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
                  onClick={() => setCobrancaNaFolha(primeiraEmAberto)}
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
                  Chave PIX do clube (CNPJ)
                </span>
                {estadoDoPix === 'carregando' ? (
                  <span
                    role="status"
                    className="font-body text-body-sm text-on-surface-variant"
                  >
                    Carregando a chave PIX…
                  </span>
                ) : estadoDoPix === 'erro' ? (
                  <span
                    role="alert"
                    className="font-body text-body-sm text-carmim-800"
                  >
                    Não foi possível carregar a chave PIX do clube.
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
                    aria-label="Chave PIX do clube"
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
                  aria-label="Copiar chave PIX"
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
          aoFechar={() => setCobrancaNaFolha(null)}
        >
          {cobrancaNaFolha !== null && (
            <div className="flex flex-col gap-space-4">
              {estadoDoPix === 'carregando' ? (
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
                    Carregando o código PIX…
                  </p>
                </>
              ) : estadoDoPix === 'erro' ? (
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
                    Não foi possível carregar o código PIX. Tente novamente em
                    instantes.
                  </p>
                  <Botao
                    variante="secundario"
                    type="button"
                    onClick={() => {
                      setEstadoDoPix('carregando');
                      setTentativaDoPix((valor) => valor + 1);
                    }}
                    className="rounded"
                  >
                    Tentar novamente
                  </Botao>
                </>
              ) : (
                <PagarComPix
                  titulo={cobrancaNaFolha.titulo}
                  valorCentavos={valorDaFolha ?? BigInt(0)}
                  codigoPix={codigoPix}
                />
              )}
              <EnviarComprovante
                cobrancaId={cobrancaNaFolha.id}
                aoSucesso={aoEnviarComprovante}
                aoConflito={aoConflitoNoEnvio}
              />
            </div>
          )}
        </BottomSheet>
      )}
    </>
  );
}

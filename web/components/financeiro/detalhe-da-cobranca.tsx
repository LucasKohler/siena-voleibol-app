'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { formatarMoeda } from '../inicio/formato';
import { Botao } from '../ui/botao';
import { Card } from '../ui/card';
import { Icone } from '../ui/icone';
import { useToast } from '../ui/toast';
import {
  acessarComprovanteDoAtleta,
  centavosTextoParaBigInt,
  cobrancaAceitaEnvio,
  consultarCobrancaDoAtleta,
  consultarCodigoPixDoAtleta,
  ErroDaConsultaDoAtleta,
  formatarVencimentoCivil,
  type ComprovanteConsultado,
  type DetalheDaCobrancaDoAtleta,
  type EnvioAceito,
} from './cobrancas-do-atleta-api';
import { EnviarComprovante } from './enviar-comprovante';
import { PagarComPix } from './pagar-com-pix';
import { SeloDaCobranca } from './selo-da-cobranca';

// A12 · Detalhe da cobrança (change financeiro-pix, D2/D4/D5; tarefa
// 3.2). Em aberto ou atrasada, a tela destaca o valor exato e monta o
// PagarComPix com o código global do clube — o QR Code e a cópia
// recebem exatamente a mesma string vinda de
// GET /api/atleta/financeiro/pix (null = PIX ainda não configurado, e o
// valor continua visível) — ao lado do envio do comprovante. Em
// análise, paga ou cancelada não há PIX nem novo envio: a tela mostra
// o estado, explica o próximo passo e lista o histórico de envios,
// cada um abrível só pela emissão temporária autorizada do próprio
// envio. Recusar um envio devolve a cobrança a aberta/atrasada: a
// recusa anterior aparece no histórico e o novo envio é oferecido de
// novo. Um envio aceito atualiza o detalhe para "em análise" na hora,
// exibe o toast e volta para A11, que relê a lista já atualizada.

export type PropriedadesDoDetalheDaCobranca = {
  cobrancaId: string;
};

type Tela =
  | 'carregando'
  | 'pronto'
  | 'sessao'
  | 'restrito'
  | 'naoEncontrada'
  | 'erro';

type EstadoDoPix = 'carregando' | 'pronto' | 'erro';

// A URL temporária buscada num clique, presa ao envio que a pediu e
// ao instante em que deixa de valer (5 minutos na API).
type AcessoPreparado = {
  envioId: string;
  url: string;
  expiraEmMs: number;
};

const INSTANTE_DO_ENVIO = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'America/Sao_Paulo',
});

function formatarEnvio(instante: string): string {
  const data = new Date(instante);
  return Number.isNaN(data.getTime()) ? instante : INSTANTE_DO_ENVIO.format(data);
}

function rotuloDoResultado(resultado: ComprovanteConsultado['resultado']): string {
  if (resultado === 'confirmed') {
    return 'Confirmado';
  }
  if (resultado === 'rejected') {
    return 'Recusado';
  }
  return 'Em análise';
}

export function DetalheDaCobranca({ cobrancaId }: PropriedadesDoDetalheDaCobranca) {
  const router = useRouter();
  const { mostrar } = useToast();
  const [tela, setTela] = useState<Tela>('carregando');
  const [detalhe, setDetalhe] = useState<DetalheDaCobrancaDoAtleta | null>(null);
  const [tentativaDoDetalhe, setTentativaDoDetalhe] = useState(0);
  const [estadoDoPix, setEstadoDoPix] = useState<EstadoDoPix>('carregando');
  const [codigoPix, setCodigoPix] = useState<string | null>(null);
  const [tentativaDoPix, setTentativaDoPix] = useState(0);
  const [acesso, setAcesso] = useState<AcessoPreparado | null>(null);
  const [abrindoId, setAbrindoId] = useState<string | null>(null);
  const [erroDoAcesso, setErroDoAcesso] = useState<string | null>(null);

  const pedidoDoDetalhe = useRef(0);
  const operacaoDeAcessoRef = useRef<string | null>(null);
  // Foco do link preparado: quem ativou o botão, de que jeito e onde o
  // foco estava. Só segue para o link quando a ativação foi por teclado
  // e o foco ainda está no botão (ou órfão, porque o botão saiu da tela
  // ao virar link); se o usuário já moveu o foco, ele fica onde está.
  const linkPreparadoRef = useRef<HTMLAnchorElement | null>(null);
  const focoPendenteRef = useRef<{
    envioId: string;
    elemento: HTMLElement | null;
    porTeclado: boolean;
  } | null>(null);
  const ativacaoPorTecladoRef = useRef<string | null>(null);

  // O timer remove o link expirado. O clique confere o prazo se o timer atrasar.
  useEffect(() => {
    if (acesso === null) {
      return;
    }
    const restante = acesso.expiraEmMs - Date.now();
    const temporizador = setTimeout(
      () => {
        setAcesso((atual) =>
          atual !== null && atual.expiraEmMs <= Date.now() ? null : atual,
        );
      },
      Math.min(Math.max(restante, 0), 2147483647),
    );
    return () => clearTimeout(temporizador);
  }, [acesso]);

  // O botão de preparação some quando o link entra (e fica desabilitado
  // durante a busca): sem este passo, o foco de quem ativou pelo teclado
  // cairia no documento e o próximo Tab recomeçaria do topo. O link
  // recebe o foco só quando a ativação foi por teclado e o usuário não
  // o moveu para outro controle enquanto a URL era buscada.
  useEffect(() => {
    if (acesso === null) {
      return;
    }
    const pendente = focoPendenteRef.current;
    focoPendenteRef.current = null;
    if (
      pendente === null ||
      pendente.envioId !== acesso.envioId ||
      !pendente.porTeclado
    ) {
      return;
    }
    const ativo = document.activeElement;
    const focoPermaneceNoBotao =
      pendente.elemento !== null && ativo === pendente.elemento;
    const focoOrfao = ativo === null || ativo === document.body;
    if (!focoPermaneceNoBotao && !focoOrfao) {
      return;
    }
    linkPreparadoRef.current?.focus();
  }, [acesso]);

  useEffect(() => {
    let ativo = true;
    const pedido = pedidoDoDetalhe.current + 1;
    pedidoDoDetalhe.current = pedido;

    async function carregar() {
      try {
        const lido = await consultarCobrancaDoAtleta(cobrancaId);
        if (!ativo || pedido !== pedidoDoDetalhe.current) {
          return;
        }
        // O histórico relido é a autoridade: um link preparado de uma
        // leitura anterior não sobrevive à nova.
        setAcesso(null);
        setDetalhe(lido);
        setTela('pronto');
      } catch (erro) {
        if (!ativo || pedido !== pedidoDoDetalhe.current) {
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
        if (erro instanceof ErroDaConsultaDoAtleta && erro.status === 404) {
          setTela('naoEncontrada');
          return;
        }
        setTela('erro');
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
  }, [cobrancaId, router, tentativaDoDetalhe]);

  const podePagar = detalhe !== null && cobrancaAceitaEnvio(detalhe.status);
  // O código do clube só é consultado para cobrança apta a pagamento:
  // em análise/paga/cancelada a tela nem pede o PIX.
  const statusConsultado = podePagar ? detalhe.status : null;
  const idConsultado = podePagar ? detalhe.id : null;

  useEffect(() => {
    if (statusConsultado === null || idConsultado === null) {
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
  }, [statusConsultado, idConsultado, router, tentativaDoPix]);

  // Abertura do arquivo guardado: busca a emissão temporária daquele
  // envio e só então expõe o link real, como na fila de B06 — nenhum
  // window.open depois do await e nenhuma URL reutilizada entre
  // aberturas. Negada ou expirada, nada é inventado: o aviso fica ao
  // lado do histórico e o resultado da revisão continua visível.
  async function prepararAcessoDoComprovante(
    item: ComprovanteConsultado,
    origem?: { elemento: HTMLElement | null; porTeclado: boolean },
  ) {
    if (operacaoDeAcessoRef.current !== null) {
      return;
    }
    operacaoDeAcessoRef.current = item.id;
    focoPendenteRef.current =
      origem === undefined
        ? null
        : { envioId: item.id, elemento: origem.elemento, porTeclado: origem.porTeclado };
    let preparou = false;
    setAbrindoId(item.id);
    setErroDoAcesso(null);
    try {
      const resposta = await acessarComprovanteDoAtleta(cobrancaId, item.id);
      const expiraEmMs = Date.parse(resposta.expiraEm);
      if (Number.isNaN(expiraEmMs)) {
        setErroDoAcesso(
          'Não foi possível abrir o comprovante. Tente novamente em instantes.',
        );
        return;
      }
      preparou = true;
      setAcesso({ envioId: item.id, url: resposta.url, expiraEmMs });
    } catch (erro) {
      if (erro instanceof ErroDaConsultaDoAtleta && erro.status === 401) {
        setTela('sessao');
        router.replace('/login');
        return;
      }
      if (erro instanceof ErroDaConsultaDoAtleta && erro.status === 404) {
        setErroDoAcesso(
          'Este comprovante não está mais disponível para consulta.',
        );
        return;
      }
      setErroDoAcesso(
        'Não foi possível abrir o comprovante. Tente novamente em instantes.',
      );
    } finally {
      if (!preparou) {
        // Sem link novo, o pedido de foco expira com a tentativa.
        focoPendenteRef.current = null;
      }
      if (operacaoDeAcessoRef.current === item.id) {
        operacaoDeAcessoRef.current = null;
      }
      setAbrindoId(null);
    }
  }

  function aoEnviarComSucesso(envio: EnvioAceito) {
    // A resposta de sucesso é a autoridade do novo estado: o detalhe
    // passa a em análise com o envio no histórico antes do retorno, e
    // A11 relê a lista já com o selo atualizado.
    setDetalhe((atual) =>
      atual === null
        ? atual
        : {
            ...atual,
            status: envio.estado,
            comprovantes: [
              ...atual.comprovantes,
              {
                id: envio.id,
                enviadoEm: new Date().toISOString(),
                resultado: null,
              },
            ],
          },
    );
    mostrar({ mensagem: 'Comprovante enviado · Em análise' });
    router.push('/cobrancas');
  }

  function cabecalho(titulo: string) {
    return (
      <header className="flex items-center gap-space-2">
        <Link
          href="/cobrancas"
          aria-label="Voltar para a lista de cobranças"
          className="siena-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-surface-container border border-outline text-on-surface"
        >
          <Icone nome="arrow_back" className="text-[20px]" />
        </Link>
        <h1 className="font-headline text-headline-lg text-on-surface">{titulo}</h1>
      </header>
    );
  }

  function moldura(conteudo: ReactNode) {
    return (
      <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
        {conteudo}
      </main>
    );
  }

  if (tela === 'carregando') {
    return moldura(
      <>
        {cabecalho('Cobrança')}
        <p role="status" className="font-body text-body-lg text-on-surface-variant">
          Carregando a cobrança…
        </p>
      </>,
    );
  }

  if (tela === 'sessao') {
    return moldura(
      <>
        {cabecalho('Cobrança')}
        <Card className="flex flex-col gap-space-3">
          <h2 className="font-title text-title-lg">Sua sessão expirou</h2>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Entre novamente para ver esta cobrança.
          </p>
          <Link
            href="/login"
            className="siena-press inline-flex min-h-[44px] items-center font-label text-label-lg text-carmim-600"
          >
            Entrar
          </Link>
        </Card>
      </>,
    );
  }

  if (tela === 'restrito') {
    return moldura(
      <>
        {cabecalho('Cobrança')}
        <Card className="flex flex-col gap-space-3">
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
      </>,
    );
  }

  if (tela === 'naoEncontrada') {
    return moldura(
      <>
        {cabecalho('Cobrança')}
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="search_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">Cobrança não encontrada</h2>
          </div>
          <p className="font-body text-body-lg text-pretty text-on-surface-variant">
            Esta cobrança não existe ou não pertence a você. Volte para a
            lista para ver as suas cobranças.
          </p>
          <Botao
            variante="secundario"
            type="button"
            onClick={() => router.push('/cobrancas')}
            className="rounded"
          >
            Voltar para Cobranças
          </Botao>
        </Card>
      </>,
    );
  }

  if (tela === 'erro' || detalhe === null) {
    return moldura(
      <>
        {cabecalho('Cobrança')}
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
            <h2 className="font-title text-title-lg">
              Não foi possível carregar a cobrança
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
              setTentativaDoDetalhe((valor) => valor + 1);
            }}
            className="rounded"
          >
            Tentar novamente
          </Botao>
        </Card>
      </>,
    );
  }

  const valorCentavos = centavosTextoParaBigInt(detalhe.valorCentavos);
  const ultimoComprovante = detalhe.comprovantes[detalhe.comprovantes.length - 1];
  const houveRecusa =
    podePagar && ultimoComprovante !== undefined && ultimoComprovante.resultado === 'rejected';

  return (
    <main className="mx-auto flex w-full max-w-[390px] flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
      <header className="flex items-center gap-space-2">
        <Link
          href="/cobrancas"
          aria-label="Voltar para a lista de cobranças"
          className="siena-press flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-surface-container border border-outline text-on-surface"
        >
          <Icone nome="arrow_back" className="text-[20px]" />
        </Link>
        <div className="flex min-w-0 flex-col">
          <h1 className="font-headline text-headline-lg text-on-surface">
            {podePagar ? 'Pagar com PIX' : detalhe.titulo}
          </h1>
          {podePagar && (
            <span className="font-body text-body-sm text-on-surface-variant">
              {detalhe.titulo}
            </span>
          )}
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-space-2">
        <SeloDaCobranca status={detalhe.status} />
        <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
          {detalhe.status === 'overdue' ? 'Venceu em ' : 'Vencimento em '}
          {formatarVencimentoCivil(detalhe.vencimento)}
        </span>
      </div>

      {houveRecusa && (
        <p
          role="status"
          className="rounded-sm bg-atencao-suave px-space-3 py-space-2 font-body text-body-sm text-atencao"
        >
          O comprovante anterior foi recusado. Envie um novo arquivo para
          continuar.
        </p>
      )}

      {podePagar ? (
        <>
          {estadoDoPix === 'carregando' ? (
            <>
              <span className="font-display text-display-lg-mobile text-on-surface tabular-nums">
                {valorCentavos === null
                  ? detalhe.valorCentavos
                  : formatarMoeda(valorCentavos)}
              </span>
              <p role="status" className="font-body text-body-lg text-on-surface-variant">
                Carregando o código PIX…
              </p>
            </>
          ) : estadoDoPix === 'erro' ? (
            <>
              <span className="font-display text-display-lg-mobile text-on-surface tabular-nums">
                {valorCentavos === null
                  ? detalhe.valorCentavos
                  : formatarMoeda(valorCentavos)}
              </span>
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
              titulo={detalhe.titulo}
              valorCentavos={valorCentavos ?? BigInt(0)}
              codigoPix={codigoPix}
            />
          )}

          <EnviarComprovante
            cobrancaId={detalhe.id}
            aoSucesso={aoEnviarComSucesso}
            aoConflito={() => setTentativaDoDetalhe((valor) => valor + 1)}
          />
        </>
      ) : (
        <>
          <span className="font-display text-display-lg-mobile text-on-surface tabular-nums">
            {valorCentavos === null
              ? detalhe.valorCentavos
              : formatarMoeda(valorCentavos)}
          </span>
          <Card className="flex flex-col gap-space-2">
            {detalhe.status === 'receipt_under_review' && (
              <>
                <h2 className="font-title text-title-lg text-on-surface">
                  Comprovante em análise
                </h2>
                <p className="font-body text-body-lg text-pretty text-on-surface-variant">
                  O clube ainda vai conferir o seu envio no extrato. Assim
                  que houver uma decisão, esta cobrança é atualizada.
                </p>
              </>
            )}
            {detalhe.status === 'paid' && (
              <>
                <h2 className="font-title text-title-lg text-on-surface">
                  Pagamento confirmado
                </h2>
                <p className="font-body text-body-lg text-pretty text-on-surface-variant">
                  O clube confirmou o PIX desta cobrança.
                </p>
              </>
            )}
            {detalhe.status === 'cancelled' && (
              <>
                <h2 className="font-title text-title-lg text-on-surface">
                  Cobrança cancelada
                </h2>
                <p className="font-body text-body-lg text-pretty text-on-surface-variant">
                  Esta cobrança foi cancelada e não aceita pagamento pelo
                  aplicativo.
                </p>
              </>
            )}
            {detalhe.status !== 'receipt_under_review' &&
              detalhe.status !== 'paid' &&
              detalhe.status !== 'cancelled' && (
                <p className="font-body text-body-lg text-pretty text-on-surface-variant">
                  Esta cobrança não aceita pagamento pelo aplicativo agora.
                </p>
              )}
          </Card>
        </>
      )}

      {detalhe.comprovantes.length > 0 && (
        <section className="flex flex-col gap-space-3">
          <h2 className="font-headline text-headline-md text-on-surface">
            Comprovantes enviados
          </h2>
          {erroDoAcesso !== null && (
            <p
              role="alert"
              className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
            >
              {erroDoAcesso}
            </p>
          )}
          <ul className="flex flex-col gap-space-3" aria-label="Histórico de comprovantes">
            {detalhe.comprovantes.map((comprovante) => {
              const acessoDoItem =
                acesso !== null && acesso.envioId === comprovante.id ? acesso : null;
              const ocupado = abrindoId !== null;
              return (
                <li
                  key={comprovante.id}
                  className="flex flex-col gap-space-2 rounded border border-outline px-space-3 py-space-2"
                >
                  <div className="flex flex-col gap-space-1">
                    <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                      Enviado em {formatarEnvio(comprovante.enviadoEm)}
                    </span>
                    <span className="font-title text-title-lg text-on-surface">
                      {rotuloDoResultado(comprovante.resultado)}
                    </span>
                  </div>
                  {abrindoId === comprovante.id && (
                    <p
                      role="status"
                      className="font-body text-body-sm text-on-surface-variant"
                    >
                      Preparando o comprovante…
                    </p>
                  )}
                  {acessoDoItem !== null && !ocupado ? (
                    <>
                      <a
                        ref={linkPreparadoRef}
                        href={acessoDoItem.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        referrerPolicy="no-referrer"
                        onClick={(evento) => {
                          if (acessoDoItem.expiraEmMs <= Date.now()) {
                            evento.preventDefault();
                            void prepararAcessoDoComprovante(comprovante, {
                              elemento: evento.currentTarget,
                              porTeclado: evento.detail === 0,
                            });
                          }
                        }}
                        className="siena-press min-h-[44px] rounded-full inline-flex w-full items-center justify-center gap-1.5 font-label text-label-lg px-space-4 bg-surface-container border border-outline text-on-surface rounded"
                      >
                        <Icone nome="visibility" className="text-[18px]" />
                        Ver comprovante
                      </a>
                      <p
                        role="status"
                        className="font-body text-body-sm text-on-surface-variant"
                      >
                        Comprovante pronto. Ative “Ver comprovante” para
                        abrir em uma nova aba.
                      </p>
                    </>
                  ) : (
                    <Botao
                      variante="secundario"
                      type="button"
                      icone="visibility"
                      carregando={abrindoId === comprovante.id}
                      disabled={ocupado}
                      onKeyDown={(evento) => {
                        if (evento.key === 'Enter' || evento.key === ' ') {
                          ativacaoPorTecladoRef.current = comprovante.id;
                        }
                      }}
                      onClick={(evento) => {
                        const porTeclado =
                          evento.detail === 0 ||
                          ativacaoPorTecladoRef.current === comprovante.id;
                        ativacaoPorTecladoRef.current = null;
                        void prepararAcessoDoComprovante(comprovante, {
                          elemento: evento.currentTarget,
                          porTeclado,
                        });
                      }}
                      className="w-full rounded"
                    >
                      Ver comprovante
                    </Botao>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </main>
  );
}

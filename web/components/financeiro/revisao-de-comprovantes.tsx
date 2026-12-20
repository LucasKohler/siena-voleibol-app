'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { formatarMoeda } from '../inicio/formato';
import { Botao } from '../ui/botao';
import { Card } from '../ui/card';
import { Icone } from '../ui/icone';
import { useToast } from '../ui/toast';
import {
  acessarComprovante,
  confirmarComprovante,
  ErroDaRevisao,
  listarComprovantesDaFila,
  recusarComprovante,
  type ComprovanteDaFila,
} from './revisao-api';

// B06 · Revisão manual de comprovantes (change financeiro-pix, D4/D5;
// tarefa 2.10). Componente reutilizável e dono do seu carregamento: lista
// por categoria os envios ainda pendentes das cobranças em análise, abre o
// arquivo pela emissão temporária do acesso do admin (2.8) e oferece
// Confirmar PIX e Recusar. A montagem na página (seletor de categoria e
// composição do B06) é da tarefa 3.1: aqui a categoria chega por prop e
// trocar a prop recarrega a fila da nova categoria.
//
// A abertura do arquivo não usa window.open depois do await (o navegador
// pode bloquear como popup, e com noopener o retorno seria sempre nulo):
// o clique busca a emissão temporária e só então um link real, preso ao
// envio, à categoria e à expiração da URL, abre o arquivo em nova aba. A
// fila renderizada é sempre a da categoria e da tentativa atuais — trocar
// a categoria ou revalidar após um 409 tira os itens anteriores da tela e
// das ações antes de qualquer resposta nova chegar.
//
// Confirmar/recusar só atualizam a tela depois do 200 da API — o envio
// sai da lista local com toast de feedback. Um 409 (outro admin decidiu
// antes, envio já revisado ou substituído) não inventa sucesso: avisa o
// conflito e recarrega a fila do servidor. A API continua sendo a
// autoridade sobre sessão, escopo financeiro e estado a cada pedido.
//
// `aoAtualizarContagem`, quando presente, avisa o pai (a página de B06,
// que soma os pendentes de todas as categorias) depois de um confirmar/
// recusar bem-sucedido ou de um 409 que recarrega a fila — inclusive se
// a categoria trocou durante a operação, porque a contagem global pode
// ter mudado mesmo sem mexer na fila exibida.

export type PropriedadesDaRevisaoDeComprovantes = {
  categoria: string;
  aoAtualizarContagem?: () => void;
};

type DecisaoEmCurso = {
  envioId: string;
  acao: 'confirmar' | 'recusar';
} | null;

// A fila carrega a categoria e a tentativa que a pediram: só é renderizada
// (e só tem ações) enquanto for exatamente a fila pedida pela prop atual.
type EstadoDaFila =
  | { estado: 'carregando'; categoria: string; tentativa: number }
  | {
      estado: 'pronto';
      categoria: string;
      tentativa: number;
      itens: ComprovanteDaFila[];
    }
  | { estado: 'restrito'; categoria: string; tentativa: number }
  | { estado: 'sessao'; categoria: string; tentativa: number }
  | { estado: 'erro'; categoria: string; tentativa: number };

// A URL temporária buscada num clique, presa ao envio e à categoria que a
// pediram e ao instante em que deixa de valer.
type AcessoPreparado = {
  envioId: string;
  categoria: string;
  url: string;
  expiraEm: string;
  expiraEmMs: number;
};

// Guarda síncrona da operação em curso: registrada antes de qualquer
// await, ela barra um segundo clique no mesmo tick, quando o estado
// React da primeira operação ainda não foi aplicado.
type OperacaoEmCurso = {
  tipo: 'abrir' | 'decidir';
  envioId: string;
};

const INSTANTE_DO_ENVIO = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'America/Sao_Paulo',
});

// O vencimento chega como data civil YYYY-MM-DD: formatar por partes evita
// que um parse em UTC desloque o dia no fuso do clube.
function formatarVencimento(dataCivil: string): string {
  const partes = dataCivil.split('-');
  if (partes.length !== 3 || partes.some((parte) => parte === '')) {
    return dataCivil;
  }
  return `${partes[2]}/${partes[1]}/${partes[0]}`;
}

function formatarEnvio(instante: string): string {
  const data = new Date(instante);
  return Number.isNaN(data.getTime())
    ? instante
    : INSTANTE_DO_ENVIO.format(data);
}

export function RevisaoDeComprovantes({
  categoria,
  aoAtualizarContagem,
}: PropriedadesDaRevisaoDeComprovantes) {
  const router = useRouter();
  const { mostrar } = useToast();
  const [fila, setFila] = useState<EstadoDaFila>({
    estado: 'carregando',
    categoria: '',
    tentativa: 0,
  });
  const [decidindo, setDecidindo] = useState<DecisaoEmCurso>(null);
  const [abrindoId, setAbrindoId] = useState<string | null>(null);
  // O erro de ação mora junto da categoria que o produziu: trocar a
  // categoria esconde o erro da anterior sem apagar o aviso de um 409
  // enquanto a mesma categoria recarrega a fila.
  const [erroDaAcao, setErroDaAcao] = useState<{
    categoria: string;
    mensagem: string;
  } | null>(null);
  const [acesso, setAcesso] = useState<AcessoPreparado | null>(null);
  const [tentativa, setTentativa] = useState(0);

  const categoriaPedida = categoria.trim();

  const operacaoRef = useRef<OperacaoEmCurso | null>(null);
  // Foco do link preparado: quem ativou o botão, de que jeito e onde o
  // foco estava. Só segue para o link quando a ativação foi por teclado
  // e o foco ainda está no botão (ou órfão, porque o botão saiu da tela
  // ao virar link); se o usuário já moveu o foco, ele fica onde está.
  const linkPreparadoRef = useRef<HTMLAnchorElement | null>(null);
  const focoPendenteRef = useRef<{
    envioId: string;
    categoria: string;
    elemento: HTMLElement | null;
    porTeclado: boolean;
  } | null>(null);
  const ativacaoPorTecladoRef = useRef<string | null>(null);
  const categoriaAtualRef = useRef(categoriaPedida);
  // Última categoria para a qual o carregamento já limpou aviso e acesso:
  // a releitura da mesma categoria (retry ou 409) não apaga o aviso dela.
  const categoriaLimpaRef = useRef('');

  useEffect(() => {
    categoriaAtualRef.current = categoriaPedida;
  });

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
  // recebe o foco só quando a ativação foi por teclado, ainda é da
  // categoria atual e o usuário não o moveu para outro controle enquanto
  // a URL era buscada.
  useEffect(() => {
    if (acesso === null) {
      return;
    }
    const pendente = focoPendenteRef.current;
    focoPendenteRef.current = null;
    if (
      pendente === null ||
      pendente.envioId !== acesso.envioId ||
      pendente.categoria !== acesso.categoria ||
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
    if (categoriaPedida === '') {
      return;
    }

    let ativo = true;

    async function carregarFila() {
      if (categoriaLimpaRef.current !== categoriaPedida) {
        categoriaLimpaRef.current = categoriaPedida;
        setErroDaAcao(null);
      }
      // Toda (re)leitura derruba o link preparado: a fila nova é que
      // decide o que pode ser aberto a partir daqui.
      setAcesso(null);
      setFila({ estado: 'carregando', categoria: categoriaPedida, tentativa });
      try {
        const lidos = await listarComprovantesDaFila(categoriaPedida);
        if (!ativo) {
          return;
        }
        setFila({
          estado: 'pronto',
          categoria: categoriaPedida,
          tentativa,
          itens: lidos,
        });
      } catch (erro) {
        if (!ativo) {
          return;
        }
        if (erro instanceof ErroDaRevisao && erro.status === 401) {
          setFila({ estado: 'sessao', categoria: categoriaPedida, tentativa });
          router.replace('/login');
          return;
        }
        if (erro instanceof ErroDaRevisao && erro.status === 403) {
          setFila({
            estado: 'restrito',
            categoria: categoriaPedida,
            tentativa,
          });
          return;
        }
        setFila({ estado: 'erro', categoria: categoriaPedida, tentativa });
      }
    }

    void carregarFila();
    return () => {
      ativo = false;
    };
  }, [categoriaPedida, router, tentativa]);

  function mostrarErroDaAcao(mensagem: string, categoriaDaAcao: string) {
    setErroDaAcao({ categoria: categoriaDaAcao, mensagem });
  }

  // Uma resposta que chega depois que a categoria trocou pertence à fila
  // anterior: não vira link, aviso nem toque na fila nova.
  function operacaoEhDaCategoriaAtual(categoriaDaOperacao: string) {
    return categoriaAtualRef.current === categoriaDaOperacao;
  }

  // Busca a emissão temporária do arquivo e a guarda como link real do
  // item: nenhum window.open depois do await, então nada de popup
  // bloqueado nem de retorno nulo disfarçando sucesso. O clique seguinte
  // no link abre a URL em nova aba, com noopener/noreferrer.
  async function prepararAcessoDoComprovante(
    item: ComprovanteDaFila,
    origem?: { elemento: HTMLElement | null; porTeclado: boolean },
  ) {
    if (operacaoRef.current !== null) {
      return;
    }
    const operacao: OperacaoEmCurso = { tipo: 'abrir', envioId: item.id };
    operacaoRef.current = operacao;
    const categoriaDaOperacao = categoriaPedida;
    focoPendenteRef.current =
      origem === undefined
        ? null
        : {
            envioId: item.id,
            categoria: categoriaDaOperacao,
            elemento: origem.elemento,
            porTeclado: origem.porTeclado,
          };
    let preparou = false;
    setAbrindoId(item.id);
    setErroDaAcao(null);
    try {
      const resposta = await acessarComprovante(item.cobrancaId, item.id);
      if (!operacaoEhDaCategoriaAtual(categoriaDaOperacao)) {
        return;
      }
      const expiraEmMs = Date.parse(resposta.expiraEm);
      if (Number.isNaN(expiraEmMs)) {
        mostrarErroDaAcao(
          'Não foi possível abrir o comprovante. Tente novamente em instantes.',
          categoriaDaOperacao,
        );
        return;
      }
      preparou = true;
      setAcesso({
        envioId: item.id,
        categoria: categoriaDaOperacao,
        url: resposta.url,
        expiraEm: resposta.expiraEm,
        expiraEmMs,
      });
    } catch (erro) {
      if (!operacaoEhDaCategoriaAtual(categoriaDaOperacao)) {
        return;
      }
      if (erro instanceof ErroDaRevisao && erro.status === 401) {
        setFila({
          estado: 'sessao',
          categoria: categoriaDaOperacao,
          tentativa,
        });
        router.replace('/login');
        return;
      }
      if (erro instanceof ErroDaRevisao && erro.status === 403) {
        mostrarErroDaAcao(
          'Você não tem acesso ao arquivo deste comprovante nesta categoria.',
          categoriaDaOperacao,
        );
        return;
      }
      mostrarErroDaAcao(
        'Não foi possível abrir o comprovante. Tente novamente em instantes.',
        categoriaDaOperacao,
      );
    } finally {
      if (!preparou) {
        // Sem link novo, o pedido de foco expira com a tentativa.
        focoPendenteRef.current = null;
      }
      if (operacaoRef.current === operacao) {
        operacaoRef.current = null;
      }
      setAbrindoId(null);
    }
  }

  async function decidir(item: ComprovanteDaFila, acao: 'confirmar' | 'recusar') {
    // A guarda é o ref, não o estado: dois cliques no mesmo tick enxergam
    // o ref já ocupado e o segundo nem chega à rede.
    if (operacaoRef.current !== null) {
      return;
    }
    const operacao: OperacaoEmCurso = { tipo: 'decidir', envioId: item.id };
    operacaoRef.current = operacao;
    const categoriaDaOperacao = categoriaPedida;
    const tentativaDaOperacao = tentativa;
    setDecidindo({ envioId: item.id, acao });
    setErroDaAcao(null);
    try {
      const decisao =
        acao === 'confirmar'
          ? await confirmarComprovante(item.cobrancaId, item.id)
          : await recusarComprovante(item.cobrancaId, item.id);
      // O servidor gravou a decisão: a contagem global de pendentes
      // mudou mesmo se a categoria exibida já trocou durante a
      // operação, então o pai é avisado antes da guarda de categoria
      // que protege a fila exibida.
      aoAtualizarContagem?.();
      if (!operacaoEhDaCategoriaAtual(categoriaDaOperacao)) {
        return;
      }
      // O 200 é a autoridade: o envio revisado sai da fila local e o
      // feedback confirma o resultado gravado pelo servidor.
      setFila((atual) =>
        atual.estado === 'pronto' &&
        atual.categoria === categoriaDaOperacao &&
        atual.tentativa === tentativaDaOperacao
          ? {
              ...atual,
              itens: atual.itens.filter((itemDaFila) => itemDaFila.id !== decisao.id),
            }
          : atual,
      );
      setAcesso((atual) => (atual?.envioId === decisao.id ? null : atual));
      mostrar({
        mensagem:
          decisao.resultado === 'confirmed'
            ? 'PIX confirmado'
            : 'Comprovante recusado',
      });
    } catch (erro) {
      // Um 409 também muda a contagem global (outro admin decidiu) e a
      // fila será relida: avisar o pai mesmo se a categoria já trocou.
      if (erro instanceof ErroDaRevisao && erro.status === 409) {
        aoAtualizarContagem?.();
      }
      if (!operacaoEhDaCategoriaAtual(categoriaDaOperacao)) {
        return;
      }
      if (erro instanceof ErroDaRevisao && erro.status === 401) {
        setFila({
          estado: 'sessao',
          categoria: categoriaDaOperacao,
          tentativa: tentativaDaOperacao,
        });
        router.replace('/login');
        return;
      }
      if (erro instanceof ErroDaRevisao && erro.status === 409) {
        // Outro admin decidiu antes (ou o envio não é mais o pendente
        // atual): nada foi gravado por este clique. Avisar e recarregar
        // a fila real em vez de tirar o item por conta própria. Subir a
        // tentativa já tira a fila atual da tela até a releitura chegar;
        // o aviso, preso à categoria, reaparece sobre a fila nova.
        mostrarErroDaAcao(
          'Este comprovante já foi decidido. A fila foi atualizada.',
          categoriaDaOperacao,
        );
        setTentativa((valor) => valor + 1);
        return;
      }
      if (erro instanceof ErroDaRevisao && erro.status === 403) {
        mostrarErroDaAcao(
          'Você não tem permissão para revisar comprovantes desta categoria.',
          categoriaDaOperacao,
        );
        return;
      }
      mostrarErroDaAcao(
        'Não foi possível concluir a revisão. Tente novamente em instantes.',
        categoriaDaOperacao,
      );
    } finally {
      if (operacaoRef.current === operacao) {
        operacaoRef.current = null;
      }
      setDecidindo(null);
    }
  }

  // Só a fila pedida pela categoria e pela tentativa atuais existe para o
  // usuário: a da categoria anterior, ou de uma tentativa já superada por
  // uma releitura, não renderiza nem oferece ações.
  const filaAtual =
    fila.categoria === categoriaPedida && fila.tentativa === tentativa
      ? fila
      : null;

  if (categoriaPedida === '') {
    return (
      <Card className="flex flex-col gap-space-3">
        <h2 className="font-title text-title-lg">Comprovantes em análise</h2>
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Selecione uma categoria para ver os comprovantes pendentes de
          revisão.
        </p>
      </Card>
    );
  }

  if (filaAtual === null || filaAtual.estado === 'carregando') {
    return (
      <p role="status" className="font-body text-body-lg text-on-surface-variant">
        Carregando os comprovantes em análise…
      </p>
    );
  }

  if (filaAtual.estado === 'restrito') {
    return (
      <Card className="flex flex-col gap-space-3">
        <div className="flex items-center gap-space-2 text-on-surface">
          <Icone nome="lock" className="text-[22px] text-carmim-600" />
          <h2 className="font-title text-title-lg">
            Acesso restrito à administração
          </h2>
        </div>
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Esta área é reservada aos administradores ativos do clube, dentro
          do escopo financeiro da categoria. A sua sessão não pode revisar
          os comprovantes desta categoria.
        </p>
      </Card>
    );
  }

  if (filaAtual.estado === 'sessao') {
    return (
      <Card className="flex flex-col gap-space-3">
        <h2 className="font-title text-title-lg">Sua sessão expirou</h2>
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Entre novamente para revisar os comprovantes do financeiro.
        </p>
      </Card>
    );
  }

  if (filaAtual.estado === 'erro') {
    return (
      <Card className="flex flex-col gap-space-3">
        <h2 className="font-title text-title-lg">
          Não foi possível carregar a fila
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
          onClick={() => setTentativa((valor) => valor + 1)}
          className="rounded-md"
        >
          Tentar novamente
        </Botao>
      </Card>
    );
  }

  return (
    <Card className="flex flex-col gap-space-3">
      <div className="flex items-center gap-space-2 text-on-surface">
        <Icone nome="receipt_long" className="text-[22px] text-carmim-600" />
        <h2 className="font-title text-title-lg">Comprovantes em análise</h2>
      </div>

      {erroDaAcao !== null && erroDaAcao.categoria === categoriaPedida && (
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          {erroDaAcao.mensagem}
        </p>
      )}

      {filaAtual.itens.length === 0 ? (
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Nenhum comprovante em análise nesta categoria.
        </p>
      ) : (
        <ul className="flex flex-col gap-space-3" aria-label="Fila de revisão">
          {filaAtual.itens.map((item) => {
            const emDecisao = decidindo?.envioId === item.id;
            const ocupado = decidindo !== null || abrindoId !== null;
            // O link só existe para o envio e a categoria que buscaram a
            // URL, e só enquanto ela não expira.
            const acessoDoItem =
              acesso !== null &&
              acesso.envioId === item.id &&
              acesso.categoria === categoriaPedida
                ? acesso
                : null;
            return (
              <li
                key={item.id}
                className="flex flex-col gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4"
              >
                <div className="flex flex-col gap-space-1">
                  <div className="flex items-center justify-between gap-space-2">
                    <span className="font-title text-title-lg text-on-surface">
                      {item.atletaNome}
                    </span>
                    <span className="shrink-0 rounded-full bg-atencao-suave px-space-2 py-0.5 font-label text-[11px] font-bold text-atencao">
                      Em análise
                    </span>
                  </div>
                  <span className="font-body text-body-sm text-on-surface-variant">
                    {item.titulo}
                  </span>
                  <span className="font-display text-display-lg-mobile text-on-surface tabular-nums">
                    {formatarMoeda(item.valorCentavos)}
                  </span>
                  <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                    Vencimento {formatarVencimento(item.vencimento)} · Enviado
                    em {formatarEnvio(item.enviadoEm)}
                  </span>
                </div>

                {abrindoId === item.id && (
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
                          void prepararAcessoDoComprovante(item, {
                            elemento: evento.currentTarget,
                            porTeclado: evento.detail === 0,
                          });
                        }
                      }}
                      className="siena-press inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-md border border-outline bg-surface-container px-space-4 font-label text-label-lg text-on-surface"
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
                    carregando={abrindoId === item.id}
                    disabled={ocupado}
                    onKeyDown={(evento) => {
                      if (evento.key === 'Enter' || evento.key === ' ') {
                        ativacaoPorTecladoRef.current = item.id;
                      }
                    }}
                    onClick={(evento) => {
                      const porTeclado =
                        evento.detail === 0 ||
                        ativacaoPorTecladoRef.current === item.id;
                      ativacaoPorTecladoRef.current = null;
                      void prepararAcessoDoComprovante(item, {
                        elemento: evento.currentTarget,
                        porTeclado,
                      });
                    }}
                    className="w-full rounded-md"
                  >
                    Ver comprovante
                  </Botao>
                )}
                <Botao
                  variante="primario"
                  type="button"
                  icone="check"
                  carregando={emDecisao && decidindo?.acao === 'confirmar'}
                  disabled={ocupado}
                  onClick={() => void decidir(item, 'confirmar')}
                  className="w-full rounded-md"
                >
                  Confirmar PIX
                </Botao>
                <Botao
                  variante="fantasma"
                  type="button"
                  icone="close"
                  carregando={emDecisao && decidindo?.acao === 'recusar'}
                  disabled={ocupado}
                  onClick={() => void decidir(item, 'recusar')}
                  className="w-full rounded-md"
                >
                  Recusar
                </Botao>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

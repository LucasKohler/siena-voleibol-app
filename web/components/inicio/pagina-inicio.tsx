'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Botao } from '@/components/ui/botao';
import { Card } from '@/components/ui/card';
import { Icone } from '@/components/ui/icone';
import { useContagemDeNaoLidas } from '@/components/notificacoes/use-contagem-de-nao-lidas';
import { FolhaDeAusencia } from '../treinos/folha-de-ausencia';
import type {
  MotivoDaAusencia,
  SessaoDeTreino,
} from '../treinos/treino-api';
import { CabecalhoDaHome } from './cabecalho-da-home';
import {
  prazoDaRespostaDoTreino,
  respostaDoTreinoEstaAberta,
} from './formato';
import { ResumoDoAtleta, type ResumoDaHome } from './resumo-do-atleta';
import { useEtapaAberta } from './use-etapa-aberta';
import {
  useProximosItensDaAgenda,
  type EstadoDosProximosItensDaAgenda,
} from './use-proximos-itens-da-agenda';
import { useProximoTreino } from './use-proximo-treino';
import {
  CardDaAgenda,
  CardDaEtapaAberta,
  CardDeCobrancas,
  CardDoProximoTreino,
  type EstadoDoCard,
  type ItemDaAgendaDoInicio,
  type ProximoTreinoDoInicio,
  type ResumoDeCobrancas,
} from './cards';

// A07/A08 · Início da categoria aprovada (D2). A página cliente lê a
// identidade de apresentação em GET /api/atleta/inicio, de mesma origem e sem
// cache. O recorte da categoria é sempre o da sessão na API; a Home não envia
// categoria na URL nem no corpo. Cada posição consulta a própria fonte e só
// substitui o conteúdo interno do seu card, sem acoplar os módulos entre si.
type Tela = 'carregando' | 'conteudo' | 'restrito' | 'sessao' | 'erro';

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

function texto(valor: unknown): valor is string {
  return typeof valor === 'string' && valor.trim() !== '';
}

function inteiroNaoNegativo(valor: unknown): valor is number {
  return (
    typeof valor === 'number' && Number.isSafeInteger(valor) && valor >= 0
  );
}

// O total em centavos é o único campo que pode exceder o inteiro seguro:
// aceito como number seguro (legado e valores pequenos) ou como bigint exato
// preservado pelo reviver abaixo. Um number fora do inteiro seguro já foi
// arredondado na conversão para double e não é exibido.
function totalEmCentavosValido(
  valor: unknown,
): valor is number | bigint {
  return (
    inteiroNaoNegativo(valor) ||
    (typeof valor === 'bigint' && valor >= BigInt(0))
  );
}

function estadoFinanceiroValido(valor: unknown): boolean {
  return (
    ehRegistro(valor) &&
    inteiroNaoNegativo(valor.count) &&
    totalEmCentavosValido(valor.total_cents)
  );
}

// O resumo financeiro chega no mesmo payload da identidade, recortado no
// servidor pela sessão. Resposta antiga sem `charges` mantém o card vazio;
// bloco presente fora do contrato falha fechado neste card (indisponível,
// com nova tentativa da Home), sem derrubar identidade nem os demais cards.
function estadoDeCobrancasDaHome(
  resumo: ResumoDaHome,
  aoTentarNovamente: () => void,
): EstadoDoCard<ResumoDeCobrancas> {
  if (!('charges' in resumo) || resumo.charges === undefined) {
    return { estado: 'vazio' };
  }
  const charges: unknown = resumo.charges;
  const abertoBruto = ehRegistro(charges) ? charges.open : undefined;
  const atrasadoBruto = ehRegistro(charges) ? charges.overdue : undefined;
  if (
    !estadoFinanceiroValido(abertoBruto) ||
    !estadoFinanceiroValido(atrasadoBruto)
  ) {
    return { estado: 'indisponivel', aoTentarNovamente };
  }
  const emAberto = abertoBruto as {
    count: number;
    total_cents: number | bigint;
  };
  const atrasadas = atrasadoBruto as {
    count: number;
    total_cents: number | bigint;
  };
  return {
    estado: 'disponivel',
    dados: {
      quantidadeEmAberto: emAberto.count,
      totalEmCentavos: emAberto.total_cents,
      quantidadeAtrasada: atrasadas.count,
      totalAtrasadoEmCentavos: atrasadas.total_cents,
    },
  };
}

// A soma em centavos pode passar do int64 e do inteiro seguro do JavaScript.
// `resposta.json()` converteria o token inteiro para double
// (9007199254740993 viraria 9007199254740992) e arredondaria centavos sem
// avisar, então o corpo é lido como texto e o reviver do JSON.parse usa
// `context.source` — o token bruto — só para `total_cents` acima do inteiro
// seguro: nesse caso devolve bigint exato; abaixo disso, e em qualquer outro
// número, devolve o number de sempre. Um motor sem o terceiro argumento do
// reviver devolve o number já arredondado, que a validação acima rejeita
// como indisponível em vez de exibir um valor errado — a Home continua
// disponível. Respostas simuladas só com `.json()` seguem pela leitura antiga.
async function lerResumoDaHome(resposta: Response): Promise<unknown> {
  if (typeof resposta.text !== 'function') {
    return resposta.json().catch(() => null);
  }
  const textoCorpo = await resposta.text();
  try {
    return JSON.parse(textoCorpo, (
      chave: string,
      valor: unknown,
      contexto?: { source?: string },
    ) => {
      const fonte = contexto?.source;
      if (
        chave !== 'total_cents' ||
        typeof valor !== 'number' ||
        fonte === undefined ||
        !/^-?\d+$/.test(fonte)
      ) {
        return valor;
      }
      const exato = BigInt(fonte);
      const limite = BigInt(Number.MAX_SAFE_INTEGER);
      return exato > limite || exato < -limite ? exato : valor;
    });
  } catch {
    return null;
  }
}

function frequenciaValida(valor: unknown): boolean {
  return (
    valor === undefined ||
    valor === null ||
    (typeof valor === 'number' &&
      Number.isInteger(valor) &&
      valor >= 0 &&
      valor <= 100)
  );
}

function resumoValido(dados: unknown): dados is ResumoDaHome {
  if (!ehRegistro(dados)) {
    return false;
  }
  const atleta = dados.athlete;
  const categoria = dados.category;
  if (!ehRegistro(atleta) || !ehRegistro(categoria)) {
    return false;
  }
  return (
    texto(atleta.name) &&
    texto(atleta.primary_position) &&
    (atleta.secondary_position === null ||
      typeof atleta.secondary_position === 'string') &&
    (atleta.jersey_number === null ||
      (typeof atleta.jersey_number === 'number' &&
        Number.isInteger(atleta.jersey_number))) &&
    texto(categoria.id) &&
    texto(categoria.name) &&
    texto(categoria.gender) &&
    texto(categoria.level) &&
    frequenciaValida(dados.frequencia_treinos_percentual)
  );
}

function comotreinoParaAusencia(
  resumo: ResumoDaHome,
  treino: ProximoTreinoDoInicio,
): SessaoDeTreino {
  return {
    id: treino.id,
    categoria: resumo.category.id,
    titulo: 'Próximo treino',
    inicio: treino.inicio,
    fim: treino.fim,
    local: treino.local,
    observacoes: null,
    revisao: treino.revisao ?? 0,
  };
}

function ehItemDeLigaOuConvocacao(item: ItemDaAgendaDoInicio): boolean {
  return (
    item.tipo === 'competicao' || item.destino.startsWith('/convocacoes')
  );
}

// Em A08 (Base) o bloco de liga não existe; itens de etapa que ainda cheguem
// pela fonte da Agenda são omitidos, inclusive os que só apontam para
// /convocacoes.
function estadoDaAgendaParaExibir(
  estado: EstadoDosProximosItensDaAgenda,
  ehBase: boolean,
): EstadoDosProximosItensDaAgenda {
  if (!ehBase || estado.estado !== 'disponivel') {
    return estado;
  }
  const itens = estado.dados.itens.filter(
    (item) => !ehItemDeLigaOuConvocacao(item),
  );
  if (itens.length === estado.dados.itens.length) {
    return estado;
  }
  if (itens.length === 0) {
    return { estado: 'vazio' };
  }
  return { estado: 'disponivel', dados: { itens } };
}

export function PaginaInicio() {
  const router = useRouter();
  const [tela, setTela] = useState<Tela>('carregando');
  const [resumo, setResumo] = useState<ResumoDaHome | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const [aviso, setAviso] = useState<string | null>(null);
  const [erroDaResposta, setErroDaResposta] = useState<string | null>(null);
  const [ausenciaAberta, setAusenciaAberta] = useState(false);
  const [treinoDaFolha, setTreinoDaFolha] =
    useState<ProximoTreinoDoInicio | null>(null);
  const [agoraDaFolha, setAgoraDaFolha] = useState(() => new Date());
  const naoLidas = useContagemDeNaoLidas();
  // As posições 2, 3 e 4 consultam as próprias fontes; a posição 1 vem no
  // resumo financeiro do payload da Home. A etapa aberta só consulta depois
  // do resumo, recortada pela categoria autorizada da sessão que ele
  // devolveu; em A08 (Base) o bloco de liga é omitido e não há consulta de
  // etapas. O próximo treino e os próximos itens da Agenda leem o recorte da
  // sessão direto na API, como nas demais consultas próprias.
  const proximoTreino = useProximoTreino();
  const categoriaDaEtapa =
    resumo === null || resumo.category.level === 'base'
      ? null
      : resumo.category.id;
  const etapaAberta = useEtapaAberta(categoriaDaEtapa);
  const proximosItensDaAgenda = useProximosItensDaAgenda();

  useEffect(() => {
    if (aviso === null) {
      return;
    }
    const temporizador = window.setTimeout(() => setAviso(null), 2400);
    return () => window.clearTimeout(temporizador);
  }, [aviso]);

  useEffect(() => {
    if (!ausenciaAberta || treinoDaFolha === null) {
      return;
    }
    const prazo = prazoDaRespostaDoTreino(treinoDaFolha);
    if (prazo === null) {
      return;
    }
    const restante = Date.parse(prazo) - agoraDaFolha.getTime();
    if (!Number.isFinite(restante) || restante <= 0) {
      return;
    }
    const temporizador = window.setTimeout(
      () => setAgoraDaFolha(new Date()),
      Math.min(restante, 2_147_483_647),
    );
    return () => window.clearTimeout(temporizador);
  }, [ausenciaAberta, treinoDaFolha, agoraDaFolha]);

  useEffect(() => {
    let ativo = true;

    async function carregar() {
      try {
        const resposta = await fetch('/api/atleta/inicio', {
          cache: 'no-store',
          credentials: 'same-origin',
        });
        if (!ativo) {
          return;
        }

        // Sessão recusada: nenhum dado da Home é renderizado e o atleta volta
        // ao login para autenticar de novo.
        if (resposta.status === 401) {
          setTela('sessao');
          router.replace('/login');
          return;
        }
        // Sessão válida sem o papel de atleta ativo: a tela apresenta o
        // bloqueio sem exibir identidade ou categoria.
        if (resposta.status === 403) {
          setTela('restrito');
          return;
        }
        if (!resposta.ok) {
          setTela('erro');
          return;
        }

        const dados: unknown = await lerResumoDaHome(resposta).catch(
          () => null,
        );
        if (!ativo) {
          return;
        }
        if (!resumoValido(dados)) {
          setTela('erro');
          return;
        }

        setResumo(dados);
        setTela('conteudo');
      } catch {
        if (ativo) {
          setTela('erro');
        }
      }
    }

    void carregar();
    return () => {
      ativo = false;
    };
    // A releitura acontece pelo botão "Tentar novamente"; o router não entra
    // nas dependências para não repetir a consulta a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tentativa]);

  function tentarNovamente() {
    setTela('carregando');
    setTentativa((valor) => valor + 1);
  }

  async function confirmarPresenca() {
    setErroDaResposta(null);
    const resultado = await proximoTreino.aoConfirmarPresenca();
    if (resultado === 'ok') {
      setAviso('Presença confirmada');
      return;
    }
    if (resultado === 'sessao') {
      setTela('sessao');
      router.replace('/login');
      return;
    }
    if (resultado === 'prazo') {
      setErroDaResposta('O prazo para responder terminou.');
      return;
    }
    if (resultado === 'conflito') {
      setErroDaResposta(
        'Sua resposta mudou em outro dispositivo. Confira os dados e tente de novo.',
      );
      return;
    }
    setErroDaResposta('Não foi possível salvar sua resposta. Tente novamente.');
  }

  function abrirAusencia() {
    if (proximoTreino.estado.estado !== 'disponivel') {
      return;
    }
    const dados = proximoTreino.estado.dados;
    const agora = new Date();
    if (!respostaDoTreinoEstaAberta(dados, agora)) {
      return;
    }
    setErroDaResposta(null);
    setAgoraDaFolha(agora);
    setTreinoDaFolha({
      ...dados,
      revisao: dados.revisao ?? 0,
      prazoResposta:
        dados.prazoResposta ?? prazoDaRespostaDoTreino(dados) ?? null,
    });
    setAusenciaAberta(true);
  }

  function fecharAusencia() {
    setAusenciaAberta(false);
    setTreinoDaFolha(null);
  }

  async function enviarAusencia(
    treino: ProximoTreinoDoInicio,
    motivo: MotivoDaAusencia,
    observacao: string | null,
  ) {
    const resultado = await proximoTreino.aoEnviarAusencia(
      motivo,
      observacao,
      { id: treino.id, revisao: treino.revisao },
    );
    if (resultado === 'ok') {
      setAusenciaAberta(false);
      setTreinoDaFolha(null);
      setErroDaResposta(null);
      setAviso('Ausência justificada');
    } else if (resultado === 'sessao') {
      setTela('sessao');
      router.replace('/login');
    }
    return resultado;
  }

  if (tela === 'carregando') {
    return (
      <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <p
          role="status"
          className="font-body text-body-lg text-on-surface-variant"
        >
          Carregando sua Home…
        </p>
      </main>
    );
  }

  if (tela === 'erro') {
    return (
      <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="cloud_off" className="text-[22px] text-carmim-600" />
            <h1 className="font-title text-title-lg">
              Não foi possível carregar sua Home
            </h1>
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
          >
            Tentar novamente
          </Botao>
        </Card>
      </main>
    );
  }

  if (tela === 'sessao') {
    return (
      <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <Card className="flex flex-col gap-space-3">
          <h1 className="font-title text-title-lg text-on-surface">
            Sua sessão expirou
          </h1>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
            Entre novamente para ver a sua Home.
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

  if (tela === 'restrito' || resumo === null) {
    return (
      <main className="flex w-full flex-1 flex-col px-space-5 pt-space-5 pb-space-5">
        <Card className="flex flex-col gap-space-3">
          <div className="flex items-center gap-space-2 text-on-surface">
            <Icone nome="lock" className="text-[22px] text-carmim-600" />
            <h1 className="font-title text-title-lg">Acesso restrito à Home</h1>
          </div>
          <p className="font-body text-body-lg text-on-surface-variant text-pretty">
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

  const agendaDaHome = estadoDaAgendaParaExibir(
    proximosItensDaAgenda,
    resumo.category.level === 'base',
  );

  return (
    <main className="siena-stagger flex w-full flex-1 flex-col gap-space-4 px-space-5 pt-space-5 pb-space-5">
      <CabecalhoDaHome nome={resumo.athlete.name} naoLidas={naoLidas} />
      <ResumoDoAtleta
        atleta={resumo.athlete}
        categoria={resumo.category}
        frequenciaTreinosPercentual={
          resumo.frequencia_treinos_percentual ?? null
        }
      />
      <section
        aria-label="Módulos do Início"
        className="flex flex-col gap-space-3"
      >
        <CardDeCobrancas
          estado={estadoDeCobrancasDaHome(resumo, tentarNovamente)}
        />
        <CardDoProximoTreino
          estado={proximoTreino.estado}
          salvando={proximoTreino.salvando}
          aoConfirmarPresenca={confirmarPresenca}
          aoAbrirAusencia={abrirAusencia}
          erro={erroDaResposta}
        />
        {resumo.category.level !== 'base' ? (
          <CardDaEtapaAberta estado={etapaAberta} />
        ) : null}
        <CardDaAgenda estado={agendaDaHome} />
      </section>

      {ausenciaAberta && treinoDaFolha !== null ? (
        <FolhaDeAusencia
          key={treinoDaFolha.id}
          aberta={ausenciaAberta}
          treino={comotreinoParaAusencia(resumo, treinoDaFolha)}
          podeResponder={respostaDoTreinoEstaAberta(
            treinoDaFolha,
            agoraDaFolha,
          )}
          aoFechar={fecharAusencia}
          aoEnviar={(motivo, observacao) =>
            enviarAusencia(treinoDaFolha, motivo, observacao)
          }
        />
      ) : null}

      {aviso !== null ? (
        <div
          role="status"
          aria-live="polite"
          className="siena-toast fixed top-4 left-1/2 z-[60] flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-space-2 rounded-full border border-on-primary/15 bg-noite px-space-4 py-space-3 text-on-primary shadow-sheet"
        >
          <span
            className="material-symbols-outlined shrink-0 text-[18px] text-sucesso"
            aria-hidden="true"
          >
            check_circle
          </span>
          <span className="min-w-0 font-label text-label-lg">{aviso}</span>
        </div>
      ) : null}
    </main>
  );
}

'use client';

import { useRouter } from 'next/navigation';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { formatarMoeda } from '../inicio/formato';
import { Botao } from '../ui/botao';
import { CampoDataBR } from '../ui/campo-data-hora';
import { Card } from '../ui/card';
import { Icone } from '../ui/icone';
import { useToast } from '../ui/toast';
import {
  converterValorParaCentavos,
  criarCobrancas,
  dataCivilValida,
  ErroDaCobranca,
  listarDestinatarios,
  type AtletaDestinatario,
  type CobrancaCriada,
} from './cobrancas-api';

// B07 · Nova cobrança (change financeiro-pix, D1; tarefa 3.1).
// Componente dono do seu carregamento de destinatários e do envio:
// publica para a categoria inteira (sem atleta_ids; a API resolve os
// atletas ativos no momento da criação) ou para os atletas selecionados
// dela, sempre com título, valor em centavos e vencimento informados. A
// categoria chega por prop do seletor compartilhado de B01/B06 e trocar a
// prop limpa a seleção e relê os destinatários do novo recorte — uma
// seleção da categoria anterior jamais é enviada na nova. A lista de
// destinatários vem de GET /api/admin/cobrancas/destinatarios e falhas
// dela só bloqueiam o modo de seleção, nunca a categoria inteira. A API
// revalida papel, sessão e escopo financeiro a cada pedido: o seletor é
// só o recorte de trabalho e o 403 do servidor é apenas traduzido aqui.
//
// A validação local espelha o contrato do lote (título presente, valor
// positivo em reais convertido para centavos inteiros, vencimento como
// data civil e, na seleção, ao menos um atleta) e bloqueia o envio: campo
// inválido não chega à rede. O envio guarda um ref síncrono contra clique
// duplo no mesmo tick, como a revisão de B06. O sucesso só é afirmado
// depois do 201 com a lista persistida; aoConcluir deixa a navegação com
// a página (o destino é o B06).
//
// O feedback mora junto da categoria que o produziu (como o aviso da
// revisão de B06): trocar de categoria zera erros de campo, erro da API
// e sucesso da anterior — voltar a ela não ressuscita o feedback antigo.
// A conclusão ou o erro de um POST iniciado em outra categoria é
// ignorado por completo ao chegar (sem sucesso, toast, navegação nem
// limpeza da seleção nova), mas a guarda de envio não é liberada pela
// troca de categoria: enquanto o POST não termina, o formulário segue
// travado em qualquer recorte, então ir e voltar (A→B→A) não duplica o
// envio da categoria do POST. É por isso que a troca não remonta o
// formulário por chave: remontar perderia o preenchimento compartilhado
// entre recortes e apagaria a guarda do envio ainda em curso.
export type PropriedadesDaNovaCobranca = {
  categoria: string;
  nomeDaCategoria: string;
  atletasAtivos?: number;
  aoConcluir?: (cobrancas: CobrancaCriada[]) => void;
};

type Modo = 'categoria' | 'selecionados';

type ErrosDoFormulario = {
  titulo?: string;
  valor?: string;
  vencimento?: string;
  selecao?: string;
};

// A lista carrega a categoria e a tentativa que a pediram: só é mostrada
// (e só oferece seleção) enquanto for exatamente a lista pedida pela prop
// atual, como a fila de B06.
type EstadoDosDestinatarios =
  | { estado: 'carregando'; categoria: string; tentativa: number }
  | {
      estado: 'pronto';
      categoria: string;
      tentativa: number;
      atletas: AtletaDestinatario[];
    }
  | { estado: 'erro'; categoria: string; tentativa: number }
  | { estado: 'restrito'; categoria: string; tentativa: number };

// A seleção mora junto da categoria que a escolheu: trocar de categoria
// limpa os marcados dela na leitura do novo recorte, para que voltar à
// categoria anterior não reative o conjunto antigo.
type Selecao = {
  categoria: string;
  ids: string[];
};

// Feedback de API (erro ou sucesso) preso à categoria que o produziu:
// só é exibido enquanto essa for a categoria pedida, e a leitura da
// categoria nova o apaga de vez (voltar à anterior não o reexibe).
type FeedbackDaCategoria = {
  categoria: string;
  mensagem: string;
} | null;

function formatarVencimento(dataCivil: string): string {
  const partes = dataCivil.split('-');
  if (partes.length !== 3 || partes.some((parte) => parte === '')) {
    return dataCivil;
  }
  return `${partes[2]}/${partes[1]}/${partes[0]}`;
}

const MENSAGEM_DE_VENCIMENTO_INVALIDO = 'Informe o vencimento da cobrança.';
const AVISO_DE_REPETICAO_MENSAL_NO_CONTROLE =
  'A recorrência automática ainda não está ativa: este envio publica apenas a cobrança do vencimento informado.';
const AVISO_DE_REPETICAO_MENSAL_NA_PREVIA =
  'Repetição mensal selecionada: a recorrência automática ainda não está ativa e este envio publica apenas a cobrança do vencimento informado.';

function mensagemDaFalha(erro: unknown): string {
  if (erro instanceof ErroDaCobranca) {
    if (erro.status === 403) {
      return 'Você não tem permissão para publicar cobranças nesta categoria.';
    }
    if (erro.status === 400) {
      return 'Confira título, valor e vencimento e tente novamente.';
    }
    if (erro.status === 422) {
      switch (erro.codigo) {
        case 'invalid_category':
          return 'Categoria inválida. Escolha uma categoria publicada e tente novamente.';
        case 'invalid_data':
          return 'A seleção inclui um atleta inelegível. Confira os destinatários selecionados e tente novamente.';
        case 'no_eligible_recipients':
          return 'Nenhum atleta ativo nesta categoria pode receber esta cobrança.';
        default:
          return 'Confira a categoria e os destinatários e tente novamente.';
      }
    }
  }
  return 'Não foi possível publicar a cobrança. Tente novamente em instantes.';
}

export function NovaCobranca({
  categoria,
  nomeDaCategoria,
  atletasAtivos,
  aoConcluir,
}: PropriedadesDaNovaCobranca) {
  const router = useRouter();
  const { mostrar } = useToast();
  const idBase = useId();
  const categoriaPedida = categoria.trim();
  const [titulo, setTitulo] = useState('');
  const [valorTexto, setValorTexto] = useState('');
  const [vencimento, setVencimento] = useState('');
  const [repeticao, setRepeticao] = useState<'unica' | 'mensal'>('unica');
  const [modo, setModo] = useState<Modo>('categoria');
  const [selecao, setSelecao] = useState<Selecao>({
    categoria: categoria.trim(),
    ids: [],
  });
  const [errosDaCategoria, setErrosDaCategoria] = useState<{
    categoria: string;
    erros: ErrosDoFormulario;
  }>({ categoria: categoriaPedida, erros: {} });
  const [erroDaApi, setErroDaApi] =
    useState<FeedbackDaCategoria>(null);
  const [sucesso, setSucesso] = useState<FeedbackDaCategoria>(null);
  const [enviando, setEnviando] = useState(false);
  const [sessaoExpirada, setSessaoExpirada] = useState(false);
  const [destinatarios, setDestinatarios] = useState<EstadoDosDestinatarios>({
    estado: 'carregando',
    categoria: '',
    tentativa: 0,
  });
  const [tentativaDosDestinatarios, setTentativaDosDestinatarios] = useState(0);

  // Guarda síncrona do envio em curso: registrada antes de qualquer
  // await, barra um segundo submit no mesmo tick, quando o estado React
  // do primeiro ainda não foi aplicado.
  const enviandoRef = useRef(false);
  // Última categoria para a qual o carregamento já limpou a seleção: a
  // releitura da mesma categoria (retentativa) não apaga os marcados
  // dela, como a fila de B06 faz com o aviso e o acesso.
  const categoriaLimpaRef = useRef('');
  const categoriaAtualRef = useRef(categoriaPedida);

  useEffect(() => {
    categoriaAtualRef.current = categoriaPedida;
  });

  useEffect(() => {
    let ativo = true;

    async function carregarDestinatarios() {
      // Trocar de categoria mata a seleção e o feedback da anterior já
      // nesta leitura: só escondê-los não basta, porque voltar à
      // categoria anterior os reexibiria.
      if (categoriaLimpaRef.current !== categoriaPedida) {
        categoriaLimpaRef.current = categoriaPedida;
        setSelecao({ categoria: categoriaPedida, ids: [] });
        setErrosDaCategoria({ categoria: categoriaPedida, erros: {} });
        setErroDaApi(null);
        setSucesso(null);
      }
      if (categoriaPedida === '') {
        return;
      }
      setDestinatarios({
        estado: 'carregando',
        categoria: categoriaPedida,
        tentativa: tentativaDosDestinatarios,
      });
      try {
        const atletas = await listarDestinatarios(categoriaPedida);
        if (!ativo) {
          return;
        }
        setDestinatarios({
          estado: 'pronto',
          categoria: categoriaPedida,
          tentativa: tentativaDosDestinatarios,
          atletas,
        });
      } catch (erro) {
        if (!ativo) {
          return;
        }
        if (erro instanceof ErroDaCobranca && erro.status === 401) {
          setSessaoExpirada(true);
          router.replace('/login');
          return;
        }
        if (erro instanceof ErroDaCobranca && erro.status === 403) {
          setDestinatarios({
            estado: 'restrito',
            categoria: categoriaPedida,
            tentativa: tentativaDosDestinatarios,
          });
          return;
        }
        setDestinatarios({
          estado: 'erro',
          categoria: categoriaPedida,
          tentativa: tentativaDosDestinatarios,
        });
      }
    }

    void carregarDestinatarios();
    return () => {
      ativo = false;
    };
    // A consulta é refeita pela troca de categoria e pela retentativa;
    // o router não entra nas dependências para não repetir a leitura a
    // cada render (o redirecionamento do 401 usa o router do render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoriaPedida, tentativaDosDestinatarios]);

  // Só a lista pedida pela categoria e pela tentativa atuais existe para o
  // usuário: a da categoria anterior não renderiza nem oferece seleção.
  const destinatariosAtuais =
    destinatarios.categoria === categoriaPedida &&
    destinatarios.tentativa === tentativaDosDestinatarios
      ? destinatarios
      : null;

  const idsDaCategoria =
    selecao.categoria === categoriaPedida ? selecao.ids : [];
  // Sem lista pronta não há como podar marcados de outro recorte; com ela,
  // os marcados são derivados na ordem da lista retornada (não na do
  // clique), e só quem continua destinatário ativo pode ser enviado.
  const selecionados =
    destinatariosAtuais?.estado === 'pronto'
      ? destinatariosAtuais.atletas
          .map((atleta) => atleta.id)
          .filter((id) => idsDaCategoria.includes(id))
      : idsDaCategoria;
  const nomesSelecionados =
    destinatariosAtuais?.estado === 'pronto'
      ? destinatariosAtuais.atletas
          .filter((atleta) => selecionados.includes(atleta.id))
          .map((atleta) => atleta.nome)
      : [];
  const textoDosDestinatarios =
    modo === 'categoria'
      ? atletasAtivos === undefined
        ? `Toda a categoria · ${nomeDaCategoria}`
        : atletasAtivos === 1
          ? 'Toda a categoria · 1 atleta ativo'
          : `Toda a categoria · ${atletasAtivos} atletas ativos`
      : selecionados.length === 0
        ? 'Selecionar atletas · 0 selecionados'
        : selecionados.length === 1
          ? `1 atleta selecionado${
              nomesSelecionados.length > 0
                ? ` · ${nomesSelecionados[0]}`
                : ''
            }`
          : `${selecionados.length} atletas selecionados${
              nomesSelecionados.length > 0
                ? ` · ${nomesSelecionados.join(', ')}`
                : ''
            }`;

  // Só os erros produzidos pela categoria atual existem para o
  // usuário; os da anterior somem já na renderização da troca, antes
  // mesmo de a limpeza acima rodar no efeito.
  const erros =
    errosDaCategoria.categoria === categoriaPedida
      ? errosDaCategoria.erros
      : {};

  const valorCentavos = converterValorParaCentavos(valorTexto);
  const vencimentoValido = dataCivilValida(vencimento);

  const tituloId = `${idBase}-titulo`;
  const valorId = `${idBase}-valor`;
  const vencimentoId = `${idBase}-vencimento`;
  const repeticaoId = `${idBase}-repeticao`;

  // Aceita também a data civil ISO disparada por fluxos legados no mesmo
  // campo; o caminho normal continua sendo a máscara dd/mm/aaaa do
  // CampoDataBR, que emite o ISO em aoMudar. Um ISO que não seja data
  // civil real é barrado aqui para não cair na máscara brasileira (por
  // exemplo, 2012-20-26 viraria 20/12/2026) e deixa o campo vazio, com
  // o erro de vencimento já visível.
  function aoCapturarVencimento(evento: ChangeEvent<HTMLDivElement>) {
    const alvo = evento.target as HTMLElement;
    if (!(alvo instanceof HTMLInputElement) || alvo.name !== 'vencimento') {
      return;
    }
    const valor = alvo.value.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
      return;
    }
    evento.stopPropagation();
    if (dataCivilValida(valor)) {
      setVencimento(valor);
      limparErro('vencimento');
      return;
    }
    setVencimento('');
    setErrosDaCategoria((atual) => ({
      categoria: categoriaPedida,
      erros: {
        ...(atual.categoria === categoriaPedida ? atual.erros : {}),
        vencimento: MENSAGEM_DE_VENCIMENTO_INVALIDO,
      },
    }));
    setSucesso(null);
  }

  function limparErro(campo: keyof ErrosDoFormulario) {
    setErrosDaCategoria((atual) => {
      const base =
        atual.categoria === categoriaPedida ? atual.erros : {};
      return base[campo] === undefined
        ? atual
        : {
            categoria: categoriaPedida,
            erros: { ...base, [campo]: undefined },
          };
    });
    setSucesso(null);
  }

  function alternarAtleta(atletaId: string) {
    setSelecao((atual) => {
      const base = atual.categoria === categoriaPedida ? atual.ids : [];
      const ids = base.includes(atletaId)
        ? base.filter((id) => id !== atletaId)
        : [...base, atletaId];
      return { categoria: categoriaPedida, ids };
    });
    limparErro('selecao');
  }

  function validar(): ErrosDoFormulario {
    const encontrados: ErrosDoFormulario = {};
    if (titulo.trim() === '') {
      encontrados.titulo = 'Informe o título da cobrança.';
    }
    if (valorCentavos === null || valorCentavos <= 0) {
      encontrados.valor =
        'Informe um valor maior que zero, como R$ 90,00.';
    }
    if (!vencimentoValido) {
      encontrados.vencimento = MENSAGEM_DE_VENCIMENTO_INVALIDO;
    }
    if (modo === 'selecionados') {
      if (destinatariosAtuais?.estado !== 'pronto') {
        encontrados.selecao =
          'Aguarde a lista de atletas desta categoria para selecionar.';
      } else if (selecionados.length === 0) {
        encontrados.selecao = 'Selecione pelo menos um atleta.';
      }
    }
    return encontrados;
  }

  async function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviandoRef.current || categoriaPedida === '') {
      return;
    }
    const encontrados = validar();
    setErrosDaCategoria({ categoria: categoriaPedida, erros: encontrados });
    if (Object.keys(encontrados).length > 0) {
      return;
    }
    // validar() já garantiu valor e vencimento; a reconversão local mantém
    // o corpo exato sem depender do estado renderizado.
    const centavos = converterValorParaCentavos(valorTexto);
    if (centavos === null || centavos <= 0) {
      return;
    }

    const categoriaDaOperacao = categoriaPedida;
    enviandoRef.current = true;
    setEnviando(true);
    setErroDaApi(null);
    setSucesso(null);
    try {
      const criadas = await criarCobrancas({
        categoria: categoriaDaOperacao,
        titulo: titulo.trim(),
        valorCentavos: centavos,
        vencimento,
        ...(modo === 'selecionados' ? { atletaIds: selecionados } : {}),
      });
      // Uma resposta que chega depois que a categoria trocou pertence
      // ao envio da categoria anterior: não vira sucesso, toast nem
      // navegação na nova. O finally libera a guarda — era ela, sem
      // folga pela troca, que impedia um segundo envio concorrente.
      if (categoriaAtualRef.current !== categoriaDaOperacao) {
        return;
      }
      const mensagem =
        criadas.length === 1
          ? 'Cobrança publicada para 1 atleta'
          : `Cobranças publicadas para ${criadas.length} atletas`;
      setSucesso({ categoria: categoriaDaOperacao, mensagem });
      mostrar({ mensagem });
      if (modo === 'selecionados') {
        setSelecao({ categoria: categoriaDaOperacao, ids: [] });
      }
      aoConcluir?.(criadas);
    } catch (erro) {
      if (categoriaAtualRef.current !== categoriaDaOperacao) {
        return;
      }
      if (erro instanceof ErroDaCobranca && erro.status === 401) {
        setSessaoExpirada(true);
        router.replace('/login');
        return;
      }
      setErroDaApi({
        categoria: categoriaDaOperacao,
        mensagem: mensagemDaFalha(erro),
      });
    } finally {
      enviandoRef.current = false;
      setEnviando(false);
    }
  }

  if (sessaoExpirada) {
    return (
      <Card className="flex flex-col gap-space-3">
        <h2 className="font-title text-title-lg">Sua sessão expirou</h2>
        <p className="font-body text-body-lg text-on-surface-variant text-pretty">
          Entre novamente para publicar cobranças do clube.
        </p>
      </Card>
    );
  }

  const categoriaSemAtletas = modo === 'categoria' && atletasAtivos === 0;

  const rotuloDoEnvio =
    modo === 'categoria'
      ? atletasAtivos === undefined || categoriaSemAtletas
        ? 'Lançar cobrança'
        : atletasAtivos === 1
          ? 'Lançar para 1 atleta'
          : `Lançar para ${atletasAtivos} atletas`
      : selecionados.length === 0
        ? 'Lançar cobrança'
        : selecionados.length === 1
          ? 'Lançar para 1 atleta selecionado'
          : `Lançar para ${selecionados.length} atletas selecionados`;

  return (
    <form
      className="flex flex-col gap-space-4"
      onSubmit={(evento) => void aoEnviar(evento)}
      noValidate
    >
      <div className="flex flex-col gap-space-2">
        <label
          htmlFor={tituloId}
          className="font-label text-label-lg text-on-surface"
        >
          Título da cobrança
        </label>
        <input
          id={tituloId}
          name="titulo"
          type="text"
          autoComplete="off"
          value={titulo}
          disabled={enviando}
          onChange={(evento) => {
            setTitulo(evento.target.value);
            limparErro('titulo');
          }}
          className="w-full rounded bg-surface-container border border-outline px-space-3 py-space-2 font-body text-body-lg text-on-surface focus:outline-none focus:border-carmim-600"
        />
        {erros.titulo !== undefined && (
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            {erros.titulo}
          </p>
        )}
      </div>

      <div className="flex flex-col gap-space-2">
        <label
          htmlFor={valorId}
          className="font-label text-label-lg text-on-surface"
        >
          Valor por atleta
        </label>
        <input
          id={valorId}
          name="valor"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="R$ 0,00"
          value={valorTexto}
          disabled={enviando}
          onChange={(evento) => {
            setValorTexto(evento.target.value);
            limparErro('valor');
          }}
          className="w-full rounded bg-surface-container border border-outline px-space-3 py-space-2 font-display text-display-lg-mobile text-on-surface tabular-nums focus:outline-none focus:border-carmim-600"
        />
        <span className="font-body text-body-sm text-on-surface-variant">
          Em reais, como R$ 90,00.
        </span>
        {erros.valor !== undefined && (
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            {erros.valor}
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 items-start gap-space-3">
        <div className="flex flex-col" onChangeCapture={aoCapturarVencimento}>
          <CampoDataBR
            id={vencimentoId}
            name="vencimento"
            label="Vencimento"
            valor={vencimento}
            aoMudar={(dataIso) => {
              setVencimento(dataIso);
              limparErro('vencimento');
            }}
            placeholder="dd/mm/aaaa"
            disabled={enviando}
            erro={erros.vencimento}
          />
        </div>
        <div className="flex flex-col gap-space-1">
          <label
            htmlFor={repeticaoId}
            className="font-label text-label-lg text-on-surface"
          >
            Repetir
          </label>
          <select
            id={repeticaoId}
            name="repeticao"
            value={repeticao}
            disabled={enviando}
            onChange={(evento) =>
              setRepeticao(
                evento.target.value === 'mensal' ? 'mensal' : 'unica',
              )
            }
            className="min-h-[44px] w-full rounded-md border border-outline bg-surface-container px-space-3 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none disabled:cursor-not-allowed disabled:opacity-60"
          >
            <option value="unica">Não repetir</option>
            <option value="mensal">Todo mês</option>
          </select>
          {repeticao === 'mensal' && (
            <p className="rounded-sm bg-atencao-suave px-space-3 py-space-2 font-body text-body-sm text-atencao text-pretty">
              {AVISO_DE_REPETICAO_MENSAL_NO_CONTROLE}
            </p>
          )}
        </div>
      </div>

      <fieldset className="flex flex-col gap-space-2">
        <legend className="font-label text-label-lg text-on-surface">
          Quem paga
        </legend>
        <div className="mt-space-2 flex flex-col gap-space-2">
          <label
            className={`flex cursor-pointer items-center gap-space-3 rounded-lg border p-space-4 ${
              modo === 'categoria'
                ? 'border-2 border-carmim-600 bg-carmim-100'
                : 'border-outline bg-surface-container'
            }`}
          >
            <input
              type="radio"
              name="destinatarios-da-cobranca"
              value="categoria"
              checked={modo === 'categoria'}
              disabled={enviando}
              onChange={() => {
                setModo('categoria');
                limparErro('selecao');
              }}
            />
            <span className="flex flex-col">
              <span className="font-title text-title-lg text-on-surface">
                Toda a categoria · {nomeDaCategoria}
              </span>
              {atletasAtivos !== undefined && (
                <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                  {atletasAtivos === 1
                    ? '1 atleta ativo'
                    : `${atletasAtivos} atletas ativos`}
                </span>
              )}
            </span>
          </label>
          <label
            className={`flex cursor-pointer items-center gap-space-3 rounded-lg border p-space-4 ${
              modo === 'selecionados'
                ? 'border-2 border-carmim-600 bg-carmim-100'
                : 'border-outline bg-surface-container'
            }`}
          >
            <input
              type="radio"
              name="destinatarios-da-cobranca"
              value="selecionados"
              checked={modo === 'selecionados'}
              disabled={enviando}
              onChange={() => setModo('selecionados')}
            />
            <span className="font-title text-title-lg text-on-surface">
              Selecionar atletas
            </span>
          </label>
        </div>

        {modo === 'categoria' && (
          <p className="font-body text-body-sm text-on-surface-variant text-pretty">
            {categoriaSemAtletas
              ? `${nomeDaCategoria} ainda não tem atletas ativos para cobrar.`
              : `Todos os atletas ativos de ${nomeDaCategoria} recebem uma cobrança com este título, valor e vencimento.`}
          </p>
        )}

        {modo === 'selecionados' &&
          (destinatariosAtuais === null ||
          destinatariosAtuais.estado === 'carregando' ? (
            <p
              role="status"
              className="font-body text-body-lg text-on-surface-variant"
            >
              Carregando os atletas da categoria…
            </p>
          ) : destinatariosAtuais.estado === 'restrito' ? (
            <p
              role="alert"
              className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
            >
              Você não tem acesso aos destinatários desta categoria.
            </p>
          ) : destinatariosAtuais.estado === 'erro' ? (
            <div className="flex flex-col gap-space-2">
              <p
                role="alert"
                className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
              >
                Não foi possível carregar os atletas desta categoria.
              </p>
              <Botao
                variante="secundario"
                type="button"
                disabled={enviando}
                onClick={() =>
                  setTentativaDosDestinatarios((valor) => valor + 1)
                }
                className="rounded-md"
              >
                Tentar novamente
              </Botao>
            </div>
          ) : destinatariosAtuais.atletas.length === 0 ? (
            <p className="font-body text-body-lg text-on-surface-variant text-pretty">
              Nenhum atleta ativo nesta categoria.
            </p>
          ) : (
            <div className="flex flex-col gap-space-2">
              <ul
                aria-label="Atletas da categoria"
                className="flex flex-col gap-space-2"
              >
                {destinatariosAtuais.atletas.map((atleta) => (
                  <li
                    key={atleta.id}
                    className="flex items-center gap-space-3 rounded-lg border border-outline bg-surface-container px-space-3 py-space-2"
                  >
                    <label className="flex min-h-[44px] w-full cursor-pointer items-center gap-space-3">
                      <input
                        type="checkbox"
                        checked={selecionados.includes(atleta.id)}
                        disabled={enviando}
                        onChange={() => alternarAtleta(atleta.id)}
                      />
                      <span className="font-body text-body-lg text-on-surface">
                        {atleta.nome}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <p className="font-body text-body-sm text-on-surface-variant tabular-nums">
                {selecionados.length === 1
                  ? '1 selecionado'
                  : `${selecionados.length} selecionados`}
              </p>
            </div>
          ))}

        {erros.selecao !== undefined && (
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            {erros.selecao}
          </p>
        )}
      </fieldset>

      <section
        aria-label="Prévia no app do atleta"
        className="flex flex-col gap-space-2"
      >
        <span className="font-label text-label-sm uppercase text-on-surface-variant">
          Prévia no app do atleta
        </span>
        <div className="flex items-center justify-between gap-space-3 rounded-lg border border-outline bg-surface-container p-space-4">
          <div className="flex min-w-0 items-center gap-space-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-sm bg-atencao-suave text-atencao">
              <Icone nome="calendar_today" className="text-[20px]" />
            </div>
            <div className="flex min-w-0 flex-col">
              <span className="truncate font-title text-title-lg text-on-surface">
                {titulo.trim() === '' ? 'Nova cobrança' : titulo.trim()}
              </span>
              <span className="font-body text-body-sm text-on-surface-variant tabular-nums">
                Vence em {vencimentoValido ? formatarVencimento(vencimento) : '—'} ·
                PIX
              </span>
              <span className="font-body text-body-sm text-on-surface-variant">
                {textoDosDestinatarios}
              </span>
            </div>
          </div>
          <span className="shrink-0 font-title text-title-lg text-on-surface tabular-nums">
            {valorCentavos !== null
              ? formatarMoeda(valorCentavos)
              : 'R$ 0,00'}
          </span>
        </div>
        {repeticao === 'mensal' && (
          <p className="rounded-sm bg-atencao-suave px-space-3 py-space-2 font-body text-body-sm text-atencao text-pretty">
            {AVISO_DE_REPETICAO_MENSAL_NA_PREVIA}
          </p>
        )}
      </section>

      {erroDaApi !== null && erroDaApi.categoria === categoriaPedida && (
        <p
          role="alert"
          className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
        >
          {erroDaApi.mensagem}
        </p>
      )}

      {sucesso !== null && sucesso.categoria === categoriaPedida && (
        <p
          role="status"
          className="rounded-sm bg-sucesso-suave px-space-3 py-space-2 font-body text-body-sm text-sucesso"
        >
          {sucesso.mensagem}
        </p>
      )}

      <Botao
        variante="primario"
        type="submit"
        icone="send"
        carregando={enviando}
        disabled={categoriaPedida === '' || categoriaSemAtletas}
        className="w-full rounded-md"
      >
        {rotuloDoEnvio}
      </Botao>
    </form>
  );
}

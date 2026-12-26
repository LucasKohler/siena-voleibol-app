'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Botao } from '@/components/ui/botao';
import { CampoDataBR, CampoHoraBR } from '@/components/ui/campo-data-hora';
import { Icone } from '@/components/ui/icone';
import {
  ContratoInvalido,
  GRUPOS_DAS_POSICOES,
  ehRespostaDePerdaDeAcesso,
  estadoEfetivoDaEtapa,
  lerEtapa,
  lerRespostaDeErro,
  type EtapaDoAdmin,
  type GrupoDasPosicoes,
  type PedidoDeEscritaDeEtapa,
  type ResultadoDaMutacaoDeEtapa,
} from './etapa-admin-api';
import {
  converterCivilParaInstante,
  dataCivilDe,
  dataCivilValida,
  horaCivilDe,
  horaCivilValida,
} from './formato';
import type { NomeDeIcone } from '@/components/ui/icones-usados';

// Formulário de lançamento e edição de B04, na hierarquia do protótipo
// AdminEtapa.html (liga, título, data e hora, local, prazo, previsão e vagas)
// sem rascunho, taxa nem multisseleção de categorias: a categoria é a do
// seletor do admin e fica fixa. Data e hora são civis de São Paulo e viram
// RFC3339 pela conversão do clube; na edição, o campo não alterado reenvia o
// instante original exato, e a revisão capturada na abertura vai no PATCH.
// Conflito de revisão, etapa sumida ou alteração fora do estado param a tela
// e pedem a atualização antes de uma nova edição, sem regravar sozinhos; o
// rascunho permanece visível até essa saída explícita.

type Props = {
  categoria: string;
  nomeDaCategoria: string;
  /** Etapa capturada na abertura; presente só na edição. */
  etapa?: EtapaDoAdmin;
  aoFechar: () => void;
  /** Relê lista e detalhe antes de uma nova edição depois de um retorno acionável. */
  aoAtualizar: () => void;
  aoConcluir: (resultado: ResultadoDaMutacaoDeEtapa) => void;
  aoPerderAcesso: (status: number) => void;
};

const CLASSE_DE_ENTRADA =
  'min-h-[52px] w-full min-w-0 rounded-lg border border-outline bg-surface-container px-space-4 font-label text-[15px] text-on-surface tabular-nums focus:border-carmim-600 focus:outline-none disabled:opacity-60';

const MENSAGEM_DE_CONFLITO_DE_EDICAO =
  'A etapa mudou desde a abertura. Atualize a etapa para ver a revisão atual antes de editar de novo.';
const MENSAGEM_DE_CONFLITO_DE_CRIACAO =
  'Houve um conflito ao lançar a etapa. Atualize a lista para conferir as etapas atuais antes de enviar de novo.';
const MENSAGEM_DE_CRIACAO_INCERTA =
  'Não foi possível confirmar a criação da etapa. O rascunho foi preservado; atualize a lista para conferir se ela foi criada antes de enviar de novo.';
const MENSAGEM_NAO_ENCONTRADA =
  'A etapa não foi encontrada nesta categoria. Atualize a lista para ver as etapas atuais.';
const MENSAGEM_ALTERACAO_NAO_PERMITIDA =
  'Esta alteração não é permitida neste estado. Atualize a etapa para ver o estado atual antes de editar de novo.';

type CivilInicial = { data: string; hora: string };

function civilDe(instante: string | undefined): CivilInicial {
  if (instante === undefined) {
    return { data: '', hora: '' };
  }
  return {
    data: dataCivilDe(instante) ?? '',
    hora: horaCivilDe(instante) ?? '',
  };
}

function vagasIniciais(
  etapa: EtapaDoAdmin | undefined,
): Record<GrupoDasPosicoes, string> {
  const valores = {} as Record<GrupoDasPosicoes, string>;
  for (const grupo of GRUPOS_DAS_POSICOES) {
    valores[grupo.valor] =
      etapa === undefined ? '' : String(etapa.vagas[grupo.valor]);
  }
  return valores;
}

type CampoComIconeProps = {
  id: string;
  nome: string;
  rotulo: string;
  icone: NomeDeIcone;
  valor: string;
  desabilitado: boolean;
  aoDigitar: (valor: string) => void;
};

function CampoComIcone({
  id,
  nome,
  rotulo,
  icone,
  valor,
  desabilitado,
  aoDigitar,
}: CampoComIconeProps) {
  return (
    <div className="flex flex-col gap-space-2">
      <label
        htmlFor={id}
        className="font-label text-label-lg text-on-surface"
      >
        {rotulo}
      </label>
      <div className="flex min-h-[52px] items-center gap-space-3 rounded-lg border border-outline bg-surface-container px-space-4 focus-within:border-carmim-600">
        <Icone
          nome={icone}
          className="shrink-0 text-[20px] text-on-surface-variant"
        />
        <input
          id={id}
          name={nome}
          type="text"
          value={valor}
          disabled={desabilitado}
          onChange={(evento) => aoDigitar(evento.target.value)}
          className="w-full min-w-0 bg-transparent p-0 font-label text-[15px] text-on-surface focus:outline-none disabled:opacity-60"
        />
      </div>
    </div>
  );
}

type GrupoDeDataEHoraProps = {
  titulo: string;
  tituloId: string;
  dataId: string;
  horaId: string;
  nomeData: string;
  nomeHora: string;
  dataValor: string;
  horaValor: string;
  desabilitado: boolean;
  ajuda: string | null;
  ajudaId: string;
  aoMudarData: (valor: string) => void;
  aoMudarHora: (valor: string) => void;
};

function GrupoDeDataEHora({
  titulo,
  tituloId,
  dataId,
  horaId,
  nomeData,
  nomeHora,
  dataValor,
  horaValor,
  desabilitado,
  ajuda,
  ajudaId,
  aoMudarData,
  aoMudarHora,
}: GrupoDeDataEHoraProps) {
  return (
    <div
      role="group"
      aria-labelledby={tituloId}
      className="flex flex-col gap-space-2"
    >
      <span
        id={tituloId}
        className="font-label text-label-lg text-on-surface"
      >
        {titulo}
      </span>
      <div className="grid grid-cols-2 gap-space-3">
        <div className="flex min-w-0 flex-col gap-space-1">
          <label
            htmlFor={dataId}
            className="font-body text-body-sm text-on-surface-variant"
          >
            Data
          </label>
          <CampoDataBR
            id={dataId}
            name={nomeData}
            valor={dataValor}
            aoMudar={aoMudarData}
            disabled={desabilitado}
            aria-describedby={ajuda !== null ? ajudaId : undefined}
            className={CLASSE_DE_ENTRADA}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-space-1">
          <label
            htmlFor={horaId}
            className="font-body text-body-sm text-on-surface-variant"
          >
            Hora
          </label>
          <CampoHoraBR
            id={horaId}
            name={nomeHora}
            valor={horaValor}
            aoMudar={aoMudarHora}
            disabled={desabilitado}
            aria-describedby={ajuda !== null ? ajudaId : undefined}
            className={CLASSE_DE_ENTRADA}
          />
        </div>
      </div>
      {ajuda !== null && (
        <p
          id={ajudaId}
          className="font-body text-body-sm text-on-surface-variant"
        >
          {ajuda}
        </p>
      )}
    </div>
  );
}

export function FormularioDeEtapa({
  categoria,
  nomeDaCategoria,
  etapa,
  aoFechar,
  aoAtualizar,
  aoConcluir,
  aoPerderAcesso,
}: Props) {
  const editando = etapa !== undefined;
  const idBase = useId();
  const inicioCivilInicial = civilDe(etapa?.inicio);
  const prazoCivilInicial = civilDe(etapa?.prazoDisponibilidade);
  const previsaoCivilInicial = civilDe(etapa?.previsaoPublicacao);

  const [revisaoCapturada] = useState(() => etapa?.revisao ?? null);
  // A janela de edição é decidida na abertura, como no serviço: vagas e
  // prazo só mudam com a disponibilidade aberta; a previsão, até publicar.
  const [vagasEPrazoEditaveis] = useState(
    () =>
      !editando ||
      (etapa !== undefined &&
        estadoEfetivoDaEtapa(etapa, new Date()) === 'aberta'),
  );
  const [previsaoEditavel] = useState(
    () => !editando || etapa?.estado !== 'published',
  );

  const [liga, setLiga] = useState(etapa?.liga ?? '');
  const [titulo, setTitulo] = useState(etapa?.titulo ?? '');
  const [inicioData, setInicioData] = useState(inicioCivilInicial.data);
  const [inicioHora, setInicioHora] = useState(inicioCivilInicial.hora);
  const [local, setLocal] = useState(etapa?.local ?? '');
  const [prazoData, setPrazoData] = useState(prazoCivilInicial.data);
  const [prazoHora, setPrazoHora] = useState(prazoCivilInicial.hora);
  const [previsaoData, setPrevisaoData] = useState(
    previsaoCivilInicial.data,
  );
  const [previsaoHora, setPrevisaoHora] = useState(
    previsaoCivilInicial.hora,
  );
  const [vagas, setVagas] = useState(() => vagasIniciais(etapa));

  const [erro, setErro] = useState<string | null>(null);
  const [precisaAtualizar, setPrecisaAtualizar] = useState(false);
  const [enviando, setEnviando] = useState(false);
  // Trava síncrona do envio: o estado acima só muda no próximo render,
  // então dois submits no mesmo tick enxergariam o mesmo `enviando`
  // falso. A referência é erguida antes de qualquer await e só cai no
  // fim da mutação, então o segundo envio concorrente nem chega à rede.
  const envioEmAndamento = useRef(false);

  const camposBloqueados = enviando || precisaAtualizar;
  const prazoBloqueadoPorEstado = editando && !vagasEPrazoEditaveis;
  const previsaoBloqueadaPorEstado = editando && !previsaoEditavel;

  const ligaId = `${idBase}-liga`;
  const tituloId = `${idBase}-titulo`;
  const inicioGrupoId = `${idBase}-inicio-grupo`;
  const inicioDataId = `${idBase}-inicio-data`;
  const inicioHoraId = `${idBase}-inicio-hora`;
  const localId = `${idBase}-local`;
  const prazoGrupoId = `${idBase}-prazo-grupo`;
  const prazoDataId = `${idBase}-prazo-data`;
  const prazoHoraId = `${idBase}-prazo-hora`;
  const prazoAjudaId = `${idBase}-prazo-ajuda`;
  const previsaoGrupoId = `${idBase}-previsao-grupo`;
  const previsaoDataId = `${idBase}-previsao-data`;
  const previsaoHoraId = `${idBase}-previsao-hora`;
  const previsaoAjudaId = `${idBase}-previsao-ajuda`;
  const vagasGrupoId = `${idBase}-vagas-grupo`;
  const vagasAjudaId = `${idBase}-vagas-ajuda`;

  // Campo civil intacto reenvia o instante original exato do DTO, inclusive
  // segundos que o preenchimento em HH:mm não representa; só o campo
  // alterado passa pela conversão civil de São Paulo.
  function instanteDoCampo(
    data: string,
    hora: string,
    original: string | undefined,
    inicial: CivilInicial,
  ): string | null {
    if (
      editando &&
      original !== undefined &&
      data === inicial.data &&
      hora === inicial.hora
    ) {
      return original;
    }
    return converterCivilParaInstante(data, hora);
  }

  function instantesDoFormulario(): {
    inicio: string;
    prazo: string;
    previsao: string;
  } | null {
    const inicio = instanteDoCampo(
      inicioData,
      inicioHora,
      etapa?.inicio,
      inicioCivilInicial,
    );
    const prazo = instanteDoCampo(
      prazoData,
      prazoHora,
      etapa?.prazoDisponibilidade,
      prazoCivilInicial,
    );
    const previsao = instanteDoCampo(
      previsaoData,
      previsaoHora,
      etapa?.previsaoPublicacao,
      previsaoCivilInicial,
    );
    if (inicio === null || prazo === null || previsao === null) {
      return null;
    }
    return { inicio, prazo, previsao };
  }

  function validar(): string | null {
    if (liga.trim() === '') {
      return 'Informe a liga.';
    }
    if (titulo.trim() === '') {
      return 'Informe o título da etapa.';
    }
    if (!dataCivilValida(inicioData) || !horaCivilValida(inicioHora)) {
      return 'Informe a data e a hora do início.';
    }
    if (local.trim() === '') {
      return 'Informe o local.';
    }
    if (!dataCivilValida(prazoData) || !horaCivilValida(prazoHora)) {
      return 'Informe a data e a hora do prazo da disponibilidade.';
    }
    if (!dataCivilValida(previsaoData) || !horaCivilValida(previsaoHora)) {
      return 'Informe a data e a hora da previsão de publicação.';
    }
    for (const grupo of GRUPOS_DAS_POSICOES) {
      const bruto = vagas[grupo.valor].trim();
      if (!/^\d+$/.test(bruto) || Number(bruto) > 2_147_483_647) {
        return 'Informe as seis vagas como números inteiros não negativos.';
      }
    }
    const instantes = instantesDoFormulario();
    if (instantes === null) {
      return 'Confira a data e a hora dos campos de data e hora.';
    }
    const prazo = Date.parse(instantes.prazo);
    const previsao = Date.parse(instantes.previsao);
    const inicio = Date.parse(instantes.inicio);
    if (!(prazo < previsao && previsao < inicio)) {
      return 'O prazo da disponibilidade precisa ser anterior à previsão de publicação, e a previsão precisa ser anterior ao início.';
    }
    return null;
  }

  function montarPedido(): PedidoDeEscritaDeEtapa | null {
    const instantes = instantesDoFormulario();
    if (instantes === null) {
      return null;
    }
    if (editando && revisaoCapturada === null) {
      return null;
    }
    const vagasNumericas = {} as Record<GrupoDasPosicoes, number>;
    for (const grupo of GRUPOS_DAS_POSICOES) {
      vagasNumericas[grupo.valor] = Number(vagas[grupo.valor].trim());
    }
    const pedido: PedidoDeEscritaDeEtapa = {
      categoria,
      liga: liga.trim(),
      titulo: titulo.trim(),
      inicio: instantes.inicio,
      local: local.trim(),
      prazo_disponibilidade: instantes.prazo,
      previsao_publicacao: instantes.previsao,
      vagas: vagasNumericas,
    };
    if (editando && revisaoCapturada !== null) {
      pedido.revisao = revisaoCapturada;
    }
    return pedido;
  }

  async function enviarMutacao(pedido: PedidoDeEscritaDeEtapa) {
    const etapaId = etapa?.id;
    if (editando && etapaId === undefined) {
      return;
    }
    if (envioEmAndamento.current) {
      return;
    }
    envioEmAndamento.current = true;

    setEnviando(true);
    setErro(null);

    try {
      const resposta = await fetch(
        editando
          ? `/api/admin/etapas/${encodeURIComponent(etapaId ?? '')}`
          : '/api/admin/etapas',
        {
          method: editando ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(pedido),
          cache: 'no-store',
          credentials: 'same-origin',
        },
      );

      if (!resposta.ok) {
        const erroApi = await lerRespostaDeErro(resposta);
        if (ehRespostaDePerdaDeAcesso(resposta.status, erroApi)) {
          aoPerderAcesso(resposta.status);
          return;
        }
        if (resposta.status === 409) {
          setPrecisaAtualizar(true);
          setErro(
            editando
              ? MENSAGEM_DE_CONFLITO_DE_EDICAO
              : MENSAGEM_DE_CONFLITO_DE_CRIACAO,
          );
          return;
        }
        if (resposta.status === 404) {
          setPrecisaAtualizar(true);
          setErro(MENSAGEM_NAO_ENCONTRADA);
          return;
        }
        if (resposta.status === 403) {
          setPrecisaAtualizar(true);
          setErro(MENSAGEM_ALTERACAO_NAO_PERMITIDA);
          return;
        }
        if (!editando && resposta.status >= 500) {
          // Sem chave de idempotência no POST de etapas, um 5xx pode ter
          // gravado: o caminho acionável é reler a lista antes de enviar
          // de novo, nunca repetir a criação sozinho.
          setPrecisaAtualizar(true);
          setErro(MENSAGEM_DE_CRIACAO_INCERTA);
          return;
        }
        setErro(
          editando
            ? 'Não foi possível salvar a etapa. Tente novamente.'
            : 'Não foi possível salvar a etapa. Confira os dados e tente novamente.',
        );
        return;
      }

      const dados = (await resposta.json().catch(() => null)) as unknown;
      let atual: EtapaDoAdmin;
      try {
        atual = lerEtapa(dados);
      } catch (falha) {
        if (falha instanceof ContratoInvalido && !editando) {
          setPrecisaAtualizar(true);
          setErro(MENSAGEM_DE_CRIACAO_INCERTA);
          return;
        }
        if (falha instanceof ContratoInvalido) {
          setErro('A resposta do servidor não pôde ser lida. Tente novamente.');
          return;
        }
        throw falha;
      }
      if (
        atual.categoria !== categoria ||
        (editando && etapaId !== undefined && atual.id !== etapaId)
      ) {
        setPrecisaAtualizar(true);
        setErro(
          editando
            ? MENSAGEM_DE_CONFLITO_DE_EDICAO
            : MENSAGEM_DE_CRIACAO_INCERTA,
        );
        return;
      }
      aoConcluir({
        tipo: editando ? 'editada' : 'criada',
        categoria,
        etapa: atual,
      });
    } catch {
      if (!editando) {
        setPrecisaAtualizar(true);
        setErro(MENSAGEM_DE_CRIACAO_INCERTA);
        return;
      }
      setErro('Não foi possível salvar a etapa. Tente novamente.');
    } finally {
      envioEmAndamento.current = false;
      setEnviando(false);
    }
  }

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviando || envioEmAndamento.current || precisaAtualizar) {
      return;
    }
    const erroDeValidacao = validar();
    if (erroDeValidacao !== null) {
      setErro(erroDeValidacao);
      return;
    }
    const pedido = montarPedido();
    if (pedido === null) {
      setErro('Confira a data e a hora dos campos de data e hora.');
      return;
    }
    await enviarMutacao(pedido);
  }

  // Saída comum do botão Cancelar, do Escape, do backdrop e do X da
  // folha: com uma pendência acionável (conflito ou criação incerta) o
  // fechamento relê lista e detalhe de imediato, sem reenviar a mutação;
  // sem pendência, fechar basta, como antes. Em envio, nada fecha.
  function fechar() {
    if (enviando || envioEmAndamento.current) {
      return;
    }
    if (precisaAtualizar) {
      aoAtualizar();
      return;
    }
    aoFechar();
  }

  return (
    <BottomSheet
      aberto
      titulo={editando ? 'Editar etapa' : 'Lançar etapa'}
      aoFechar={fechar}
    >
      <p className="font-body text-body-sm text-on-surface-variant">
        Categoria:{' '}
        <strong className="text-on-surface">{nomeDaCategoria}</strong>
        {editando
          ? ' · a categoria não muda depois da criação.'
          : ' · a categoria fica fixa depois da criação.'}
      </p>

      <form className="flex flex-col gap-space-4" onSubmit={enviar} noValidate>
        <CampoComIcone
          id={ligaId}
          nome="liga"
          rotulo="Liga"
          icone="emoji_events"
          valor={liga}
          desabilitado={camposBloqueados}
          aoDigitar={setLiga}
        />

        <div className="flex flex-col gap-space-2">
          <label
            htmlFor={tituloId}
            className="font-label text-label-lg text-on-surface"
          >
            Título
          </label>
          <input
            id={tituloId}
            name="titulo"
            type="text"
            value={titulo}
            disabled={camposBloqueados}
            onChange={(evento) => setTitulo(evento.target.value)}
            className={CLASSE_DE_ENTRADA}
          />
        </div>

        <GrupoDeDataEHora
          titulo="Data e hora"
          tituloId={inicioGrupoId}
          dataId={inicioDataId}
          horaId={inicioHoraId}
          nomeData="inicio_data"
          nomeHora="inicio_hora"
          dataValor={inicioData}
          horaValor={inicioHora}
          desabilitado={camposBloqueados}
          ajuda={null}
          ajudaId={`${inicioGrupoId}-ajuda`}
          aoMudarData={setInicioData}
          aoMudarHora={setInicioHora}
        />

        <CampoComIcone
          id={localId}
          nome="local"
          rotulo="Local"
          icone="location_on"
          valor={local}
          desabilitado={camposBloqueados}
          aoDigitar={setLocal}
        />

        <GrupoDeDataEHora
          titulo="Prazo da disponibilidade"
          tituloId={prazoGrupoId}
          dataId={prazoDataId}
          horaId={prazoHoraId}
          nomeData="prazo_data"
          nomeHora="prazo_hora"
          dataValor={prazoData}
          horaValor={prazoHora}
          desabilitado={camposBloqueados || prazoBloqueadoPorEstado}
          ajuda={
            prazoBloqueadoPorEstado
              ? 'O prazo só pode mudar enquanto a disponibilidade estiver aberta.'
              : null
          }
          ajudaId={prazoAjudaId}
          aoMudarData={setPrazoData}
          aoMudarHora={setPrazoHora}
        />

        <GrupoDeDataEHora
          titulo="Previsão de publicação"
          tituloId={previsaoGrupoId}
          dataId={previsaoDataId}
          horaId={previsaoHoraId}
          nomeData="previsao_data"
          nomeHora="previsao_hora"
          dataValor={previsaoData}
          horaValor={previsaoHora}
          desabilitado={camposBloqueados || previsaoBloqueadaPorEstado}
          ajuda={
            previsaoBloqueadaPorEstado
              ? 'A previsão só pode mudar antes da publicação.'
              : null
          }
          ajudaId={previsaoAjudaId}
          aoMudarData={setPrevisaoData}
          aoMudarHora={setPrevisaoHora}
        />

        <div
          role="group"
          aria-labelledby={vagasGrupoId}
          className="flex flex-col gap-space-2"
        >
          <span
            id={vagasGrupoId}
            className="font-label text-label-lg text-on-surface"
          >
            Vagas por grupo
          </span>
          <div className="grid grid-cols-2 gap-x-space-3 gap-y-space-3">
            {GRUPOS_DAS_POSICOES.map((grupo) => {
              const vagaId = `${idBase}-vaga-${grupo.valor}`;
              return (
                <div
                  key={grupo.valor}
                  className="flex min-w-0 flex-col gap-space-1"
                >
                  <label
                    htmlFor={vagaId}
                    className="font-body text-body-sm text-on-surface-variant"
                  >
                    {grupo.rotulo}
                  </label>
                  <input
                    id={vagaId}
                    name={`vagas_${grupo.valor}`}
                    type="number"
                    min={0}
                    step={1}
                    inputMode="numeric"
                    placeholder="0"
                    value={vagas[grupo.valor]}
                    disabled={camposBloqueados || prazoBloqueadoPorEstado}
                    aria-describedby={
                      prazoBloqueadoPorEstado ? vagasAjudaId : undefined
                    }
                    onChange={(evento) =>
                      setVagas((atual) => ({
                        ...atual,
                        [grupo.valor]: evento.target.value,
                      }))
                    }
                    className={CLASSE_DE_ENTRADA}
                  />
                </div>
              );
            })}
          </div>
          {prazoBloqueadoPorEstado && (
            <p
              id={vagasAjudaId}
              className="font-body text-body-sm text-on-surface-variant"
            >
              As vagas só podem mudar enquanto a disponibilidade estiver
              aberta.
            </p>
          )}
        </div>

        {erro !== null && (
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            {erro}
          </p>
        )}

        {precisaAtualizar ? (
          <Botao
            variante="secundario"
            type="button"
            onClick={aoAtualizar}
            className="w-full min-h-[52px] rounded-lg"
          >
            Atualizar etapa
          </Botao>
        ) : (
          <Botao
            variante="primario"
            type="submit"
            icone={editando ? undefined : 'send'}
            carregando={enviando}
            className="w-full min-h-[52px] rounded-lg"
          >
            {editando ? 'Salvar alterações' : 'Lançar e abrir disponibilidade'}
          </Botao>
        )}

        <Botao
          variante="fantasma"
          type="button"
          onClick={fechar}
          disabled={enviando}
          className="w-full min-h-[52px] rounded-lg"
        >
          Cancelar
        </Botao>
      </form>
    </BottomSheet>
  );
}

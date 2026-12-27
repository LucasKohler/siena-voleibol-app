'use client';

import { useId, useRef, useState, type FormEvent } from 'react';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Botao } from '@/components/ui/botao';
import { CampoDataBR, CampoHoraBR } from '@/components/ui/campo-data-hora';
import { Icone } from '@/components/ui/icone';
import { cx } from '@/lib/cx';
import { ehDataBRValida } from '@/lib/formato-data-hora';
import {
  AUDIENCIA_GERAL,
  ContratoInvalido,
  TIPOS_DO_EVENTO,
  ehRespostaDePerdaDeAcesso,
  lerEvento,
  lerEventosCriados,
  lerRespostaDeErro,
  type EventoDoAdmin,
  type PedidoDeCriacaoDeEvento,
  type PedidoDeEdicaoDeEvento,
  type ResultadoDaMutacaoDeEvento,
  type TipoDoEvento,
} from './agenda-admin-api';
import {
  dataCivilDe,
  dataCivilValida,
  horaCivilDe,
  horaCivilValida,
} from './formato';
import type { NomeDeIcone } from '@/components/ui/icones-usados';

// Formulário de publicação e edição de B08. A data e a hora são civis de
// São Paulo e seguem como texto para a API. Na criação, a audiência começa
// na categoria compartilhada do seletor administrativo e publicar para
// todas exige a escolha explícita da opção geral; a data final da
// repetição semanal é inclusiva. Na edição, a audiência e a série ficam de
// fora: o PATCH atua só na ocorrência aberta, com a revisão capturada na
// abertura. Um resultado incerto da criação (rede, 5xx ou 2xx fora do
// contrato) congela a chave de idempotência e o corpo da tentativa: o
// retry explícito reenvia exatamente a mesma gravação.

type Props = {
  /** Categorias do catálogo publicado, para nomear a audiência. */
  categorias: readonly { id: string; nome: string }[];
  /** Categoria compartilhada selecionada, audiência inicial da criação. */
  categoriaInicial: string;
  nomeDaCategoriaInicial: string;
  /** Ocorrência capturada na abertura; presente só na edição. */
  evento?: EventoDoAdmin;
  /** Na rota dedicada o formulário é a própria página, sem BottomSheet. */
  emPaginaInteira?: boolean;
  aoFechar: () => void;
  /** Relê a lista antes de uma nova edição depois de um conflito. */
  aoAtualizar: () => void;
  aoConcluir: (resultado: ResultadoDaMutacaoDeEvento) => void;
  aoPerderAcesso: (status: number) => void;
};

const CLASSE_DE_ENTRADA =
  'min-h-[52px] w-full min-w-0 rounded-md border border-outline bg-surface-container px-space-4 font-label text-[15px] text-on-surface tabular-nums focus:border-carmim-600 focus:outline-none focus:ring-2 focus:ring-carmim-600/20 disabled:opacity-60';

const ICONES_DO_TIPO: Record<TipoDoEvento, NomeDeIcone> = {
  game: 'emoji_events',
  friendly: 'sports_volleyball',
  tryout: 'person_search',
  social: 'groups',
};

const CLASSES_DO_ICONE_DO_TIPO: Record<TipoDoEvento, string> = {
  game: 'bg-surface-container text-carmim-600',
  friendly: 'bg-info-suave text-info',
  tryout: 'bg-sucesso-suave text-sucesso',
  social: 'bg-ouro-suave text-ouro',
};

const MENSAGEM_DE_CRIACAO_INCERTA =
  'Não foi possível confirmar a publicação do evento. O rascunho foi preservado; tente novamente para reenviar a mesma tentativa.';
const MENSAGEM_DE_CONFLITO_DE_CRIACAO =
  'Esta tentativa tem um conflito com uma publicação já registrada. Nenhum evento novo foi criado e o rascunho foi preservado.';
const MENSAGEM_DE_CONFLITO_DE_EDICAO =
  'O evento mudou desde a abertura. Atualize o evento para ver a revisão atual antes de editar de novo.';
const MENSAGEM_NAO_ENCONTRADO =
  'O evento não foi encontrado. Atualize a lista para ver os eventos atuais.';
const MENSAGEM_ALTERACAO_NAO_PERMITIDA =
  'Esta alteração não é permitida neste estado. Atualize o evento para ver o estado atual.';

type TentativaDeCriacao = {
  chave: string;
  pedido: PedidoDeCriacaoDeEvento;
};

type ErroDeValidacao = {
  mensagem: string;
  campo?: 'repeticao';
};

function criarChaveDeIdempotencia(): string {
  const aleatoria = globalThis.crypto?.randomUUID?.();
  if (typeof aleatoria === 'string' && aleatoria !== '') {
    return aleatoria;
  }
  return `evento-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function nomeDaAudiencia(
  categoriaId: string,
  categorias: readonly { id: string; nome: string }[],
): string {
  if (categoriaId === AUDIENCIA_GERAL) {
    return 'Todas as categorias';
  }
  return (
    categorias.find((categoria) => categoria.id === categoriaId)?.nome ??
    categoriaId
  );
}

export function FormularioDeEvento({
  categorias,
  categoriaInicial,
  nomeDaCategoriaInicial,
  evento,
  emPaginaInteira = false,
  aoFechar,
  aoAtualizar,
  aoConcluir,
  aoPerderAcesso,
}: Props) {
  const editando = evento !== undefined;
  const idBase = useId();
  const [revisaoCapturada] = useState(() => evento?.revisao ?? null);

  const [tipo, setTipo] = useState<TipoDoEvento>(evento?.tipo ?? 'game');
  const [titulo, setTitulo] = useState(evento?.titulo ?? '');
  const [data, setData] = useState(
    evento === undefined ? '' : (dataCivilDe(evento.inicio) ?? ''),
  );
  const [hora, setHora] = useState(
    evento === undefined ? '' : (horaCivilDe(evento.inicio) ?? ''),
  );
  const [local, setLocal] = useState(evento?.local ?? '');
  const [descricao, setDescricao] = useState(evento?.descricao ?? '');
  const [repetirAte, setRepetirAte] = useState('');
  const [audiencia, setAudiencia] = useState(categoriaInicial);
  const [chaveDeIdempotencia, setChaveDeIdempotencia] =
    useState(criarChaveDeIdempotencia);
  const [tentativaIncerta, setTentativaIncerta] =
    useState<TentativaDeCriacao | null>(null);
  const [conflitoDeCriacao, setConflitoDeCriacao] = useState(false);
  const [precisaAtualizar, setPrecisaAtualizar] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [erroDeRepeticao, setErroDeRepeticao] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  // Trava síncrona do envio: dois submits no mesmo tick enxergam o mesmo
  // `enviando` falso antes do render, então a referência — erguida antes
  // do await e liberada só no fim — é quem barra o segundo POST concorrente.
  const envioEmAndamento = useRef(false);

  // Na criação, depois de um resultado incerto ou de um conflito de chave os
  // campos ficam travados: o retry precisa reenviar exatamente o que já
  // pode ter sido gravado, e o rascunho continua visível até uma saída
  // explícita. Em conflito acionável, os campos também param.
  const camposBloqueados =
    enviando ||
    precisaAtualizar ||
    (!editando && (tentativaIncerta !== null || conflitoDeCriacao));

  const tipoGrupoId = `${idBase}-tipo`;
  const tituloId = `${idBase}-titulo`;
  const dataId = `${idBase}-data`;
  const horaId = `${idBase}-hora`;
  const localId = `${idBase}-local`;
  const descricaoId = `${idBase}-descricao`;
  const audienciaId = `${idBase}-audiencia`;
  const repeticaoId = `${idBase}-repeticao`;
  const repeticaoAjudaId = `${idBase}-repeticao-ajuda`;

  function validar(formulario: HTMLFormElement | null): ErroDeValidacao | null {
    if (titulo.trim() === '') {
      return { mensagem: 'Informe o título do evento.' };
    }
    if (!dataCivilValida(data)) {
      return { mensagem: 'Informe a data do evento.' };
    }
    if (!horaCivilValida(hora)) {
      return { mensagem: 'Informe o horário do evento.' };
    }
    if (local.trim() === '') {
      return { mensagem: 'Informe o local do evento.' };
    }
    if (!editando) {
      // O CampoDataBR só emite ISO quando o texto mascarado é uma data real;
      // um texto inválido (ex.: 31/02/2030) zera o estado sem apagar o que
      // está digitado. Conferir o valor exibido no input impede que esse
      // rascunho inválido seja publicado sem repetir_ate.
      const repeticaoDigitada =
        formulario
          ?.querySelector<HTMLInputElement>('input[name="repetir_ate"]')
          ?.value.trim() ?? '';
      if (repeticaoDigitada !== '' && !ehDataBRValida(repeticaoDigitada)) {
        return {
          campo: 'repeticao',
          mensagem: 'Informe uma data final de repetição válida.',
        };
      }
      if (repetirAte !== '') {
        if (!dataCivilValida(repetirAte)) {
          return {
            campo: 'repeticao',
            mensagem: 'Informe uma data final de repetição válida.',
          };
        }
        if (repetirAte < data) {
          return {
            campo: 'repeticao',
            mensagem:
              'A data final da repetição precisa ser igual ou posterior à data do evento.',
          };
        }
      }
    }
    return null;
  }

  function montarCriacao(): PedidoDeCriacaoDeEvento {
    const pedido: PedidoDeCriacaoDeEvento = {
      category_id: audiencia,
      tipo,
      titulo: titulo.trim(),
      data,
      hora,
      local: local.trim(),
    };
    if (descricao.trim() !== '') {
      pedido.descricao = descricao.trim();
    }
    if (repetirAte !== '') {
      pedido.repetir_ate = repetirAte;
    }
    return pedido;
  }

  function montarEdicao(): PedidoDeEdicaoDeEvento | null {
    if (evento === undefined || revisaoCapturada === null) {
      return null;
    }
    // Sem category_id e sem repetir_ate: o PATCH preserva audiência e
    // série. A descrição vazia limpa o campo na ocorrência.
    return {
      tipo,
      titulo: titulo.trim(),
      data,
      hora,
      local: local.trim(),
      descricao: descricao.trim(),
      revisao: revisaoCapturada,
    };
  }

  async function enviarCriacao(
    pedido: PedidoDeCriacaoDeEvento,
    chave: string,
    retentativa: boolean,
  ) {
    if (envioEmAndamento.current) {
      return;
    }
    envioEmAndamento.current = true;
    setEnviando(true);
    setErro(null);
    if (!retentativa) {
      setConflitoDeCriacao(false);
    }

    try {
      const resposta = await fetch('/api/admin/agenda/eventos', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': chave,
        },
        body: JSON.stringify(pedido),
        cache: 'no-store',
        credentials: 'same-origin',
      });

      if (!resposta.ok) {
        const erroApi = await lerRespostaDeErro(resposta);
        if (ehRespostaDePerdaDeAcesso(resposta.status, erroApi)) {
          aoPerderAcesso(resposta.status);
          return;
        }
        if (resposta.status === 409) {
          // A chave já pertence a outro conteúdo: este POST não gravou
          // nada. O rascunho fica na tela até uma saída explícita, sem
          // trocar a chave por baixo da tentativa registrada.
          setTentativaIncerta(null);
          setConflitoDeCriacao(true);
          setErro(MENSAGEM_DE_CONFLITO_DE_CRIACAO);
          return;
        }
        if (resposta.status >= 500) {
          // 5xx pode ter gravado antes da falha: congela chave e corpo
          // para o retry recuperar a publicação original.
          setTentativaIncerta({ chave, pedido });
          setErro(MENSAGEM_DE_CRIACAO_INCERTA);
          return;
        }
        if (retentativa) {
          // O resultado da tentativa original continua incerto; nem uma
          // rejeição posterior autoriza trocar a chave e publicar de novo.
          setErro(MENSAGEM_DE_CRIACAO_INCERTA);
          return;
        }
        // Rejeição inequívoca (400): a API recusou antes de gravar. Um
        // envio corrigido é uma tentativa nova, com chave nova.
        setTentativaIncerta(null);
        setConflitoDeCriacao(false);
        setChaveDeIdempotencia(criarChaveDeIdempotencia());
        setErro('Não foi possível publicar o evento. Confira os dados e tente novamente.');
        return;
      }

      const dados = (await resposta.json().catch(() => null)) as unknown;
      let criados: EventoDoAdmin[] = [];
      try {
        criados = lerEventosCriados(dados);
      } catch {
        criados = [];
      }
      if (criados.length === 0) {
        // 2xx sem o contrato da publicação: a gravação pode ter sido aceita.
        setTentativaIncerta({ chave, pedido });
        setErro(MENSAGEM_DE_CRIACAO_INCERTA);
        return;
      }
      aoConcluir({
        tipo: 'criado',
        audiencia: pedido.category_id,
        eventos: criados,
      });
    } catch {
      // Falha de rede: o servidor pode ter aceitado a gravação, então o
      // retry reenvia a mesma chave e o mesmo corpo.
      setTentativaIncerta({ chave, pedido });
      setErro(MENSAGEM_DE_CRIACAO_INCERTA);
    } finally {
      envioEmAndamento.current = false;
      setEnviando(false);
    }
  }

  async function enviarEdicao(pedido: PedidoDeEdicaoDeEvento) {
    if (evento === undefined || envioEmAndamento.current) {
      return;
    }
    envioEmAndamento.current = true;
    setEnviando(true);
    setErro(null);
    setPrecisaAtualizar(false);

    try {
      const resposta = await fetch(
        `/api/admin/agenda/eventos/${encodeURIComponent(evento.id)}`,
        {
          method: 'PATCH',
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
          setErro(MENSAGEM_DE_CONFLITO_DE_EDICAO);
          return;
        }
        if (resposta.status === 404) {
          setPrecisaAtualizar(true);
          setErro(MENSAGEM_NAO_ENCONTRADO);
          return;
        }
        if (resposta.status === 403) {
          setPrecisaAtualizar(true);
          setErro(MENSAGEM_ALTERACAO_NAO_PERMITIDA);
          return;
        }
        setErro('Não foi possível salvar o evento. Tente novamente.');
        return;
      }

      const dados = (await resposta.json().catch(() => null)) as unknown;
      let atualizado: EventoDoAdmin;
      try {
        atualizado = lerEvento(dados);
      } catch (falha) {
        if (falha instanceof ContratoInvalido) {
          setErro('A resposta do servidor não pôde ser lida. Tente novamente.');
          return;
        }
        throw falha;
      }
      if (atualizado.id !== evento.id) {
        setPrecisaAtualizar(true);
        setErro(MENSAGEM_DE_CONFLITO_DE_EDICAO);
        return;
      }
      aoConcluir({ tipo: 'editado', evento: atualizado });
    } catch {
      setErro('Não foi possível salvar o evento. Tente novamente.');
    } finally {
      envioEmAndamento.current = false;
      setEnviando(false);
    }
  }

  async function enviarFormulario(eventoDoForm: FormEvent<HTMLFormElement>) {
    eventoDoForm.preventDefault();
    if (enviando || envioEmAndamento.current || precisaAtualizar) {
      return;
    }
    if (!editando && (tentativaIncerta !== null || conflitoDeCriacao)) {
      // A única saída depois de um resultado incerto é o retry explícito,
      // que reenvia a tentativa congelada; o formulário não cria outra chave.
      return;
    }

    const erroDeValidacao = validar(eventoDoForm.currentTarget);
    if (erroDeValidacao !== null) {
      if (erroDeValidacao.campo === 'repeticao') {
        setErroDeRepeticao(erroDeValidacao.mensagem);
        setErro(null);
      } else {
        setErroDeRepeticao(null);
        setErro(erroDeValidacao.mensagem);
      }
      return;
    }
    setErroDeRepeticao(null);

    if (editando) {
      const pedido = montarEdicao();
      if (pedido === null) {
        setErro('Não foi possível salvar o evento. Tente novamente.');
        return;
      }
      await enviarEdicao(pedido);
      return;
    }
    await enviarCriacao(montarCriacao(), chaveDeIdempotencia, false);
  }

  async function tentarNovamenteCriacao() {
    if (enviando || envioEmAndamento.current || tentativaIncerta === null) {
      return;
    }
    await enviarCriacao(
      tentativaIncerta.pedido,
      tentativaIncerta.chave,
      true,
    );
  }

  // Saída comum do botão Cancelar, do Escape, do backdrop e do X da folha:
  // com uma pendência acionável (conflito ou criação incerta) o fechamento
  // relê a lista de imediato, sem reenviar a mutação; sem pendência, fechar
  // basta. Em envio, nada fecha.
  function fechar() {
    if (enviando || envioEmAndamento.current) {
      return;
    }
    if (precisaAtualizar || tentativaIncerta !== null) {
      aoAtualizar();
      return;
    }
    aoFechar();
  }

  const audienciaExibida = editando
    ? nomeDaAudiencia(evento.categoriaId, categorias)
    : null;

  const conteudoDoFormulario = (
    <form
      className="flex flex-col gap-space-4"
      aria-label={editando ? 'Editar evento' : 'Novo evento'}
      onSubmit={enviarFormulario}
      noValidate
    >
        <div
          role="group"
          aria-labelledby={tipoGrupoId}
          className="flex flex-col gap-space-2"
        >
          <span id={tipoGrupoId} className="font-label text-label-lg text-on-surface">
            Tipo de evento
          </span>
          <div className="grid grid-cols-2 gap-space-2">
            {TIPOS_DO_EVENTO.map((item) => {
              const ativo = item.valor === tipo;
              return (
                <button
                  key={item.valor}
                  type="button"
                  aria-pressed={ativo}
                  disabled={camposBloqueados}
                  onClick={() => setTipo(item.valor)}
                  className={cx(
                    'siena-press flex min-h-[52px] items-center gap-space-2 max-[374px]:gap-1.5 rounded-lg border-2 px-space-2 py-space-3 text-left',
                    ativo
                      ? 'border-carmim-600 bg-carmim-100'
                      : 'border-outline bg-surface-container',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cx(
                      'flex h-9 w-9 shrink-0 items-center justify-center rounded-sm max-[374px]:h-7 max-[374px]:w-7',
                      CLASSES_DO_ICONE_DO_TIPO[item.valor],
                    )}
                  >
                    <Icone
                      nome={ICONES_DO_TIPO[item.valor]}
                      className="text-[18px]"
                    />
                  </span>
                  <span className="font-label text-label-lg text-on-surface max-[374px]:text-[12px]">
                    {item.rotulo}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-space-1">
          <label htmlFor={tituloId} className="font-label text-label-lg text-on-surface">
            Título
          </label>
          <input
            id={tituloId}
            name="titulo"
            type="text"
            value={titulo}
            disabled={camposBloqueados}
            onChange={(eventoDoForm) => setTitulo(eventoDoForm.target.value)}
            className={CLASSE_DE_ENTRADA}
          />
        </div>

        <div className="grid grid-cols-2 gap-space-3">
          <div className="min-w-0">
            <CampoDataBR
              id={dataId}
              name="data"
              label="Data"
              valor={data}
              aoMudar={setData}
              disabled={camposBloqueados}
              className="min-h-[52px] font-label text-[15px]"
            />
          </div>
          <div className="min-w-0">
            <CampoHoraBR
              id={horaId}
              name="hora"
              label="Horário"
              valor={hora}
              aoMudar={setHora}
              disabled={camposBloqueados}
              className="min-h-[52px] font-label text-[15px]"
            />
          </div>
        </div>

        <div className="flex flex-col gap-space-1">
          <label htmlFor={localId} className="font-label text-label-lg text-on-surface">
            Local
          </label>
          <input
            id={localId}
            name="local"
            type="text"
            value={local}
            disabled={camposBloqueados}
            onChange={(eventoDoForm) => setLocal(eventoDoForm.target.value)}
            className={CLASSE_DE_ENTRADA}
          />
        </div>

        <div className="flex flex-col gap-space-1">
          <label htmlFor={descricaoId} className="font-label text-label-lg text-on-surface">
            Descrição (opcional)
          </label>
          <textarea
            id={descricaoId}
            name="descricao"
            rows={3}
            value={descricao}
            disabled={camposBloqueados}
            onChange={(eventoDoForm) => setDescricao(eventoDoForm.target.value)}
            className="min-h-[104px] w-full rounded-md border border-outline bg-surface-container px-space-4 py-space-3 font-label text-[15px] text-on-surface focus:border-carmim-600 focus:outline-none focus:ring-2 focus:ring-carmim-600/20 disabled:opacity-60"
          />
        </div>

        {!editando && (
          <>
            <div className="flex flex-col gap-space-1 rounded-lg border border-outline bg-surface-container p-space-4">
              <label
                htmlFor={audienciaId}
                className="font-body text-body-sm text-on-surface-variant"
              >
                Mostrar para
              </label>
              <select
                id={audienciaId}
                name="category_id"
                value={audiencia}
                disabled={camposBloqueados}
                onChange={(eventoDoForm) => setAudiencia(eventoDoForm.target.value)}
                className="min-h-[44px] w-full min-w-0 rounded-md border border-outline bg-surface-container px-space-3 font-title text-title-lg text-on-surface focus:border-carmim-600 focus:outline-none disabled:opacity-60"
              >
                <option value={categoriaInicial}>{nomeDaCategoriaInicial}</option>
                <option value={AUDIENCIA_GERAL}>Todas as categorias</option>
              </select>
              <span className="font-body text-body-sm text-on-surface-variant">
                A categoria selecionada já vem escolhida; publicar para todas
                exige escolher a opção geral.
              </span>
            </div>

            <div className="min-w-0">
              <CampoDataBR
                id={repeticaoId}
                name="repetir_ate"
                label="Repetir semanalmente até (opcional)"
                valor={repetirAte}
                aoMudar={(iso) => {
                  setRepetirAte(iso);
                  setErroDeRepeticao(null);
                }}
                onInput={() => {
                  if (erroDeRepeticao !== null) {
                    setErroDeRepeticao(null);
                  }
                }}
                erro={erroDeRepeticao ?? undefined}
                disabled={camposBloqueados}
                aria-describedby={repeticaoAjudaId}
                className="min-h-[52px] font-label text-[15px]"
              />
              <span
                id={repeticaoAjudaId}
                className="mt-space-1 block font-body text-body-sm text-on-surface-variant"
              >
                A data final inclui esse dia. Cada semana vira uma ocorrência
                própria, no mesmo dia da semana e horário.
              </span>
            </div>

            <div className="flex items-center gap-space-3 rounded-lg bg-ouro-suave p-space-4 text-ouro">
              <Icone nome="cake" className="shrink-0 text-[22px]" />
              <span className="font-body text-body-sm text-on-surface">
                Aniversários entram sozinhos na agenda a partir do cadastro dos
                atletas.
              </span>
            </div>
          </>
        )}

        {editando && audienciaExibida !== null && (
          <p className="font-body text-body-sm text-on-surface-variant">
            Mostrar para: <strong className="text-on-surface">{audienciaExibida}</strong>{' '}
            · a audiência não muda depois da criação.
          </p>
        )}

        {erro !== null && (
          <p
            role="alert"
            className="rounded-sm bg-carmim-100 px-space-3 py-space-2 font-body text-body-sm text-carmim-800"
          >
            {erro}
          </p>
        )}

        {tentativaIncerta !== null && (
          <Botao
            variante="primario"
            type="button"
            onClick={tentarNovamenteCriacao}
            carregando={enviando}
            className="w-full min-h-[52px]"
          >
            Tentar novamente
          </Botao>
        )}

        {precisaAtualizar ? (
          <Botao
            variante="secundario"
            type="button"
            onClick={aoAtualizar}
            className="w-full min-h-[52px]"
          >
            Atualizar evento
          </Botao>
        ) : (
          tentativaIncerta === null &&
          !conflitoDeCriacao && (
            <Botao
              variante="primario"
              type="submit"
              icone={editando ? undefined : 'send'}
              carregando={enviando}
              className="mt-space-2 w-full min-h-[52px] text-[15px] hover:bg-carmim-800"
            >
              {editando ? 'Salvar alterações' : 'Publicar na agenda'}
            </Botao>
          )
        )}

        <Botao
          variante="fantasma"
          type="button"
          onClick={fechar}
          disabled={enviando}
          className="w-full"
        >
          Cancelar
        </Botao>
    </form>
  );

  if (emPaginaInteira) {
    return conteudoDoFormulario;
  }

  return (
    <BottomSheet
      aberto
      titulo={editando ? 'Editar evento' : 'Novo evento'}
      aoFechar={fechar}
    >
      {conteudoDoFormulario}
    </BottomSheet>
  );
}

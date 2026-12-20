'use client';

import { useId, useState, type FormEvent } from 'react';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Botao } from '@/components/ui/botao';
import { CampoDataBR, CampoHoraBR } from '@/components/ui/campo-data-hora';
import {
  ContratoInvalido,
  lerSessaoAtualizada,
  lerTreinosCriados,
  type PedidoDeEscrita,
  type SessaoDeTreino,
} from './treino-admin-api';
import {
  dataCivilDe,
  dataCivilValida,
  horaCivilDe,
  horaCivilValida,
} from './formato';

// Formulário de criação e edição de B03 (D1/D2). A data e a hora são civis de
// São Paulo e seguem como texto para a API, que faz a conversão. A criação
// envia a data final inclusiva da série semanal; a edição atua somente na
// sessão aberta, com a revisão exibida como precondição. Em conflito de edição
// a tela para e pede a releitura, sem repetir a gravação por cima da alteração
// nova. Na criação, uma resposta incerta (rede, 5xx ou 2xx fora do contrato)
// congela a chave e o corpo da tentativa: o retry explícito reenvia exatamente
// a mesma gravação, sem transformar a intenção em uma segunda série.

export type ResultadoDoFormulario =
  | { tipo: 'criado'; treinos: SessaoDeTreino[] }
  | { tipo: 'editado'; treino: SessaoDeTreino | null };

// Chave e corpo exatos de um POST que pode ter sido aceito. Reenviar esta
// tentativa recupera a série original em vez de criar outra.
type TentativaDeCriacao = {
  chave: string;
  pedido: PedidoDeEscrita;
};

type Props = {
  categoria: string;
  nomeDaCategoria: string;
  /** Presente na edição; ausente na criação. */
  sessao?: SessaoDeTreino;
  aoFechar: () => void;
  /** Relê a sessão e a lista antes de uma nova edição depois de um conflito. */
  aoAtualizar: () => void;
  aoConcluir: (resultado: ResultadoDoFormulario) => void;
  aoPerderAcesso: (status: number) => void;
};

function criarChaveDeIdempotencia(): string {
  const aleatoria = globalThis.crypto?.randomUUID?.();
  if (typeof aleatoria === 'string' && aleatoria !== '') {
    return aleatoria;
  }
  return `treino-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function mensagemDeFalha(): string {
  return 'Não foi possível salvar o treino. Tente novamente.';
}

const MENSAGEM_DE_CRIACAO_INCERTA =
  'Não foi possível confirmar a criação do treino. O rascunho foi preservado; tente novamente para reenviar a mesma tentativa.';
const MENSAGEM_DE_CONFLITO_DE_CRIACAO =
  'Esta tentativa tem um conflito com uma criação já registrada. Nenhum treino novo foi criado e o rascunho foi preservado.';
const MENSAGEM_DE_CONFLITO_DE_EDICAO =
  'O treino mudou desde a abertura. Atualize o treino para ver a revisão atual antes de editar de novo.';

export function FormularioDeTreino({
  categoria,
  nomeDaCategoria,
  sessao,
  aoFechar,
  aoAtualizar,
  aoConcluir,
  aoPerderAcesso,
}: Props) {
  const editando = sessao !== undefined;
  const idBase = useId();
  const fimInicial = sessao?.fim ?? null;
  const [titulo, setTitulo] = useState(sessao?.titulo ?? '');
  const [data, setData] = useState(
    sessao === undefined ? '' : (dataCivilDe(sessao.inicio) ?? ''),
  );
  const [horaInicio, setHoraInicio] = useState(
    sessao === undefined ? '' : (horaCivilDe(sessao.inicio) ?? ''),
  );
  const [horaFim, setHoraFim] = useState(
    fimInicial === null ? '' : (horaCivilDe(fimInicial) ?? ''),
  );
  const [local, setLocal] = useState(sessao?.local ?? '');
  const [observacoes, setObservacoes] = useState(sessao?.observacoes ?? '');
  const [repetirAte, setRepetirAte] = useState('');
  // Os campos opcionais com máscara emitem string vazia quando o texto
  // digitado é inválido. O texto bruto é rastreado para distinguir "vazio"
  // de "preenchido com valor inválido" e impedir que o POST omita o campo.
  const [textoBrutoTermino, setTextoBrutoTermino] = useState('');
  const [textoBrutoRepeticao, setTextoBrutoRepeticao] = useState('');
  const [chaveDeIdempotencia, setChaveDeIdempotencia] = useState(
    criarChaveDeIdempotencia,
  );
  const [tentativaIncerta, setTentativaIncerta] =
    useState<TentativaDeCriacao | null>(null);
  const [conflitoDeCriacao, setConflitoDeCriacao] = useState(false);
  const [conflitoDeEdicao, setConflitoDeEdicao] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  // Na criação, depois de um resultado incerto ou de um conflito de chave os
  // campos ficam travados: o retry precisa reenviar exatamente o que já pode
  // ter sido gravado, e o rascunho continua visível até uma saída explícita.
  const camposBloqueados =
    !editando &&
    (enviando || tentativaIncerta !== null || conflitoDeCriacao);

  const tituloId = `${idBase}-titulo`;
  const dataId = `${idBase}-data`;
  const inicioId = `${idBase}-inicio`;
  const fimId = `${idBase}-fim`;
  const localId = `${idBase}-local`;
  const observacoesId = `${idBase}-observacoes`;
  const repeticaoId = `${idBase}-repeticao`;

  function validar(): string | null {
    if (titulo.trim() === '') {
      return 'Informe o título do treino.';
    }
    if (!dataCivilValida(data)) {
      return 'Informe a data do treino.';
    }
    if (!horaCivilValida(horaInicio)) {
      return 'Informe o horário de início.';
    }
    if (horaFim !== '' || textoBrutoTermino.trim() !== '') {
      if (!horaCivilValida(horaFim)) {
        return 'Informe um horário de término válido.';
      }
      if (horaFim <= horaInicio) {
        return 'O término precisa ser posterior ao início.';
      }
    }
    if (local.trim() === '') {
      return 'Informe o local do treino.';
    }
    if (
      !editando &&
      (repetirAte !== '' || textoBrutoRepeticao.trim() !== '')
    ) {
      if (!dataCivilValida(repetirAte)) {
        return 'Informe uma data final de repetição válida.';
      }
      if (repetirAte < data) {
        return 'A data final da repetição precisa ser igual ou posterior à data do treino.';
      }
    }
    return null;
  }

  function montarPedido(): PedidoDeEscrita {
    const pedido: PedidoDeEscrita = {
      categoria,
      titulo: titulo.trim(),
      data,
      hora_inicio: horaInicio,
      local: local.trim(),
    };
    if (horaFim !== '') {
      pedido.hora_fim = horaFim;
    }
    if (observacoes.trim() !== '') {
      pedido.observacoes = observacoes.trim();
    } else if (editando && observacoes !== (sessao?.observacoes ?? '')) {
      // O admin apagou a observação existente; o texto vazio sinaliza a
      // remoção na escrita de substituição da sessão escolhida.
      pedido.observacoes = '';
    }
    if (!editando && repetirAte !== '') {
      pedido.repetir_ate = repetirAte;
    }
    if (editando && sessao !== undefined) {
      pedido.revisao = sessao.revisao;
    }
    return pedido;
  }

  // A tentativa de criação é imutável depois de sair do cliente. `retentativa`
  // distingue o retry explícito de uma nova submissão: só a rejeição
  // inequívoca de uma primeira tentativa pode liberar outra chave.
  async function enviarCriacao(
    pedido: PedidoDeEscrita,
    chave: string,
    retentativa: boolean,
  ) {
    setEnviando(true);
    setErro(null);
    if (!retentativa) {
      setConflitoDeCriacao(false);
    }

    try {
      const resposta = await fetch('/api/admin/treinos', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': chave,
        },
        body: JSON.stringify(pedido),
        cache: 'no-store',
        credentials: 'same-origin',
      });

      if (resposta.status === 401 || resposta.status === 403) {
        aoPerderAcesso(resposta.status);
        return;
      }
      if (resposta.status === 409) {
        // A chave já pertence a outro conteúdo: este POST não gravou nada. O
        // tratamento é próprio da criação, sem o CTA de releitura da edição, e
        // o rascunho permanece na tela até uma saída explícita.
        setTentativaIncerta(null);
        setConflitoDeCriacao(true);
        setErro(MENSAGEM_DE_CONFLITO_DE_CRIACAO);
        return;
      }
      if (!resposta.ok) {
        if (resposta.status >= 500) {
          setTentativaIncerta({ chave, pedido });
          setErro(MENSAGEM_DE_CRIACAO_INCERTA);
          return;
        }
        if (retentativa) {
          // O resultado da tentativa original continua incerto; nem uma
          // rejeição posterior autoriza trocar a chave e criar de novo.
          setErro(MENSAGEM_DE_CRIACAO_INCERTA);
          return;
        }
        // Rejeição inequívoca: a API recusou a criação antes de gravar. Um
        // novo envio corrigido é uma tentativa nova, com chave nova.
        setTentativaIncerta(null);
        setConflitoDeCriacao(false);
        setChaveDeIdempotencia(criarChaveDeIdempotencia());
        setErro(mensagemDeFalha());
        return;
      }

      const dados = (await resposta.json().catch(() => null)) as unknown;
      let criados: SessaoDeTreino[] = [];
      try {
        criados = lerTreinosCriados(dados);
      } catch {
        criados = [];
      }
      if (criados.length === 0) {
        // 2xx sem o contrato da criação: a gravação pode ter sido aceita.
        setTentativaIncerta({ chave, pedido });
        setErro(MENSAGEM_DE_CRIACAO_INCERTA);
        return;
      }
      aoConcluir({ tipo: 'criado', treinos: criados });
    } catch {
      // Falha de rede ou contrato ilegível: o servidor pode ter aceitado a
      // gravação, então o retry reenvia a mesma chave e o mesmo corpo.
      setTentativaIncerta({ chave, pedido });
      setErro(MENSAGEM_DE_CRIACAO_INCERTA);
    } finally {
      setEnviando(false);
    }
  }

  async function enviarEdicao(pedido: PedidoDeEscrita) {
    if (sessao === undefined) {
      return;
    }

    setEnviando(true);
    setErro(null);
    setConflitoDeEdicao(false);

    try {
      const resposta = await fetch(
        `/api/admin/treinos/${encodeURIComponent(sessao.id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(pedido),
          cache: 'no-store',
          credentials: 'same-origin',
        },
      );

      if (resposta.status === 401 || resposta.status === 403) {
        aoPerderAcesso(resposta.status);
        return;
      }
      if (resposta.status === 409) {
        setConflitoDeEdicao(true);
        setErro(MENSAGEM_DE_CONFLITO_DE_EDICAO);
        return;
      }
      if (!resposta.ok) {
        setErro(mensagemDeFalha());
        return;
      }

      const dados = (await resposta.json().catch(() => null)) as unknown;
      aoConcluir({
        tipo: 'editado',
        treino: lerSessaoAtualizada(dados),
      });
    } catch (falha) {
      setErro(
        falha instanceof ContratoInvalido
          ? 'A resposta do servidor não pôde ser lida. Tente novamente.'
          : mensagemDeFalha(),
      );
    } finally {
      setEnviando(false);
    }
  }

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviando) {
      return;
    }
    if (editando) {
      if (conflitoDeEdicao) {
        return;
      }
    } else if (tentativaIncerta !== null || conflitoDeCriacao) {
      // A única saída depois de um resultado incerto é o retry explícito, que
      // reenvia a tentativa congelada; o formulário não cria outra chave.
      return;
    }

    const erroDeValidacao = validar();
    if (erroDeValidacao !== null) {
      setErro(erroDeValidacao);
      return;
    }

    const pedido = montarPedido();
    if (editando) {
      await enviarEdicao(pedido);
      return;
    }
    await enviarCriacao(pedido, chaveDeIdempotencia, false);
  }

  async function tentarNovamenteCriacao() {
    if (enviando || tentativaIncerta === null) {
      return;
    }
    await enviarCriacao(
      tentativaIncerta.pedido,
      tentativaIncerta.chave,
      true,
    );
  }

  return (
    <BottomSheet
      aberto
      titulo={editando ? 'Editar treino' : 'Novo treino'}
      aoFechar={aoFechar}
    >
      <p className="font-body text-body-sm text-on-surface-variant">
        Categoria:{' '}
        <strong className="text-on-surface">{nomeDaCategoria}</strong>
        {editando
          ? ' · a categoria não muda depois da criação.'
          : ' · a categoria fica fixa depois da criação.'}
      </p>

      <form className="flex flex-col gap-space-3" onSubmit={enviar} noValidate>
        <div className="flex flex-col gap-space-1">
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
            className="min-h-[52px] w-full rounded-lg border border-outline bg-surface-container px-space-4 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none disabled:opacity-60"
          />
        </div>

        <div className="grid grid-cols-2 gap-space-3">
          <div className="flex min-w-0 flex-col gap-space-1">
            <label
              htmlFor={dataId}
              className="font-label text-label-lg text-on-surface"
            >
              Data
            </label>
            <CampoDataBR
              id={dataId}
              name="data"
              valor={data}
              aoMudar={setData}
              disabled={camposBloqueados}
              className="min-h-[52px] rounded-lg tabular-nums"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-space-1">
            <label
              htmlFor={inicioId}
              className="font-label text-label-lg text-on-surface"
            >
              Início
            </label>
            <CampoHoraBR
              id={inicioId}
              name="hora_inicio"
              valor={horaInicio}
              aoMudar={setHoraInicio}
              disabled={camposBloqueados}
              className="min-h-[52px] rounded-lg tabular-nums"
            />
          </div>
        </div>

        <div
          className="flex flex-col gap-space-1"
          onChange={(evento) => {
            const alvo = evento.target;
            if (alvo instanceof HTMLInputElement) {
              setTextoBrutoTermino(alvo.value);
            }
          }}
        >
          <label
            htmlFor={fimId}
            className="font-label text-label-lg text-on-surface"
          >
            Término (opcional)
          </label>
          <CampoHoraBR
            id={fimId}
            name="hora_fim"
            valor={horaFim}
            aoMudar={setHoraFim}
            disabled={camposBloqueados}
            className="min-h-[52px] rounded-lg tabular-nums"
          />
          <span className="font-body text-body-sm text-on-surface-variant">
            Se informado, precisa ser depois do início.
          </span>
        </div>

        <div className="flex flex-col gap-space-1">
          <label
            htmlFor={localId}
            className="font-label text-label-lg text-on-surface"
          >
            Local
          </label>
          <input
            id={localId}
            name="local"
            type="text"
            value={local}
            disabled={camposBloqueados}
            onChange={(evento) => setLocal(evento.target.value)}
            className="min-h-[52px] w-full rounded-lg border border-outline bg-surface-container px-space-4 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none disabled:opacity-60"
          />
        </div>

        <div className="flex flex-col gap-space-1">
          <label
            htmlFor={observacoesId}
            className="font-label text-label-lg text-on-surface"
          >
            Observações (opcional)
          </label>
          <textarea
            id={observacoesId}
            name="observacoes"
            rows={3}
            value={observacoes}
            disabled={camposBloqueados}
            onChange={(evento) => setObservacoes(evento.target.value)}
            className="min-h-[96px] w-full rounded-lg border border-outline bg-surface-container px-space-4 py-space-3 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none disabled:opacity-60"
          />
        </div>

        {!editando && (
          <div
            className="flex flex-col gap-space-1"
            onChange={(evento) => {
              const alvo = evento.target;
              if (alvo instanceof HTMLInputElement) {
                setTextoBrutoRepeticao(alvo.value);
              }
            }}
          >
            <label
              htmlFor={repeticaoId}
              className="font-label text-label-lg text-on-surface"
            >
              Repetir semanalmente até (opcional)
            </label>
            <CampoDataBR
              id={repeticaoId}
              name="repetir_ate"
              valor={repetirAte}
              aoMudar={setRepetirAte}
              disabled={camposBloqueados}
              className="min-h-[52px] rounded-lg tabular-nums"
            />
            <span className="font-body text-body-sm text-on-surface-variant">
              A data final inclui esse dia. Cada semana vira uma sessão própria,
              no mesmo dia da semana e horário.
            </span>
          </div>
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
            className="w-full min-h-[52px] rounded-lg"
          >
            Tentar novamente
          </Botao>
        )}

        {tentativaIncerta === null && !conflitoDeCriacao && (
          <Botao
            variante="primario"
            type="submit"
            carregando={enviando}
            disabled={conflitoDeEdicao}
            className="w-full min-h-[52px] rounded-lg"
          >
            {editando ? 'Salvar alterações' : 'Criar treino'}
          </Botao>
        )}

        {editando && conflitoDeEdicao && (
          <Botao
            variante="secundario"
            type="button"
            onClick={aoAtualizar}
            className="w-full min-h-[52px] rounded-lg"
          >
            Atualizar treino
          </Botao>
        )}

        <Botao
          variante="fantasma"
          type="button"
          onClick={aoFechar}
          className="w-full min-h-[52px] rounded-lg"
        >
          Cancelar
        </Botao>
      </form>
    </BottomSheet>
  );
}

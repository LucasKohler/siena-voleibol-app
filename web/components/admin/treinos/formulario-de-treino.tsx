'use client';

import { useId, useState, type FormEvent } from 'react';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { Botao } from '@/components/ui/botao';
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
// sessão aberta, com a revisão exibida como precondição. Em conflito a tela
// para e pede a releitura, sem repetir a gravação por cima da alteração nova.

export type ResultadoDoFormulario =
  | { tipo: 'criado'; treinos: SessaoDeTreino[] }
  | { tipo: 'editado'; treino: SessaoDeTreino | null };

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
  const [chaveDeIdempotencia] = useState(criarChaveDeIdempotencia);
  const [erro, setErro] = useState<string | null>(null);
  const [conflito, setConflito] = useState(false);
  const [enviando, setEnviando] = useState(false);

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
    if (horaFim !== '') {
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
    if (!editando && repetirAte !== '') {
      if (!dataCivilValida(repetirAte)) {
        return 'Informe uma data final de repetição válida.';
      }
      if (repetirAte < data) {
        return 'A data final da repetição precisa ser igual ou posterior à data do treino.';
      }
    }
    return null;
  }

  async function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (enviando || conflito) {
      return;
    }

    const erroDeValidacao = validar();
    if (erroDeValidacao !== null) {
      setErro(erroDeValidacao);
      return;
    }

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

    setEnviando(true);
    setErro(null);
    setConflito(false);

    try {
      const resposta = await fetch(
        editando && sessao !== undefined
          ? `/api/admin/treinos/${encodeURIComponent(sessao.id)}`
          : '/api/admin/treinos',
        {
          method: editando ? 'PATCH' : 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(editando
              ? {}
              : { 'Idempotency-Key': chaveDeIdempotencia }),
          },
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
        setConflito(true);
        setErro(
          'O treino mudou desde a abertura. Atualize o treino para ver a revisão atual antes de editar de novo.',
        );
        return;
      }
      if (!resposta.ok) {
        setErro(mensagemDeFalha());
        return;
      }

      const dados = (await resposta.json().catch(() => null)) as unknown;

      if (!editando) {
        const criados = lerTreinosCriados(dados);
        if (criados.length === 0) {
          setErro('A criação não devolveu os treinos gravados. Tente novamente.');
          return;
        }
        aoConcluir({ tipo: 'criado', treinos: criados });
        return;
      }

      aoConcluir({
        tipo: 'editado',
        treino: lerSessaoAtualizada(dados),
      });
    } catch (falha) {
      // Contrato inválido é diferente de falha de rede: nos dois casos nada é
      // confirmado na tela e a mesma chave de idempotência protege o retry.
      setErro(
        falha instanceof ContratoInvalido
          ? 'A resposta do servidor não pôde ser lida. Tente novamente.'
          : mensagemDeFalha(),
      );
    } finally {
      setEnviando(false);
    }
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
            onChange={(evento) => setTitulo(evento.target.value)}
            className="min-h-[44px] w-full rounded border border-outline bg-surface-container px-space-3 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-2 gap-space-3">
          <div className="flex flex-col gap-space-1">
            <label
              htmlFor={dataId}
              className="font-label text-label-lg text-on-surface"
            >
              Data
            </label>
            <input
              id={dataId}
              name="data"
              type="date"
              value={data}
              onChange={(evento) => setData(evento.target.value)}
              className="min-h-[44px] w-full rounded border border-outline bg-surface-container px-space-3 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none"
            />
          </div>
          <div className="flex flex-col gap-space-1">
            <label
              htmlFor={inicioId}
              className="font-label text-label-lg text-on-surface"
            >
              Início
            </label>
            <input
              id={inicioId}
              name="hora_inicio"
              type="time"
              value={horaInicio}
              onChange={(evento) => setHoraInicio(evento.target.value)}
              className="min-h-[44px] w-full rounded border border-outline bg-surface-container px-space-3 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-col gap-space-1">
          <label
            htmlFor={fimId}
            className="font-label text-label-lg text-on-surface"
          >
            Término (opcional)
          </label>
          <input
            id={fimId}
            name="hora_fim"
            type="time"
            value={horaFim}
            onChange={(evento) => setHoraFim(evento.target.value)}
            className="min-h-[44px] w-full rounded border border-outline bg-surface-container px-space-3 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none"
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
            onChange={(evento) => setLocal(evento.target.value)}
            className="min-h-[44px] w-full rounded border border-outline bg-surface-container px-space-3 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none"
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
            onChange={(evento) => setObservacoes(evento.target.value)}
            className="w-full rounded border border-outline bg-surface-container px-space-3 py-space-2 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none"
          />
        </div>

        {!editando && (
          <div className="flex flex-col gap-space-1">
            <label
              htmlFor={repeticaoId}
              className="font-label text-label-lg text-on-surface"
            >
              Repetir semanalmente até (opcional)
            </label>
            <input
              id={repeticaoId}
              name="repetir_ate"
              type="date"
              value={repetirAte}
              onChange={(evento) => setRepetirAte(evento.target.value)}
              className="min-h-[44px] w-full rounded border border-outline bg-surface-container px-space-3 font-body text-body-lg text-on-surface focus:border-carmim-600 focus:outline-none"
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

        <Botao
          variante="primario"
          type="submit"
          carregando={enviando}
          disabled={conflito}
          className="w-full rounded"
        >
          {editando ? 'Salvar alterações' : 'Criar treino'}
        </Botao>

        {conflito && (
          <Botao
            variante="secundario"
            type="button"
            onClick={aoAtualizar}
            className="w-full rounded"
          >
            Atualizar treino
          </Botao>
        )}

        <Botao
          variante="fantasma"
          type="button"
          onClick={aoFechar}
          className="w-full rounded"
        >
          Cancelar
        </Botao>
      </form>
    </BottomSheet>
  );
}

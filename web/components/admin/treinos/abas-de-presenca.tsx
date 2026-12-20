'use client';

import { useState } from 'react';
import type {
  AusenteDoTreino,
  ConfirmadoNoTreino,
  DetalheDoTreino,
  PendenteDoTreino,
} from './treino-admin-api';
import { rotuloDoMotivo } from './treino-admin-api';
import { iniciaisDoNome } from './formato';

// Abas de acompanhamento de B03, como a referência: Vão, Não vão e Sem resp.
// A visão de ausentes mostra o motivo e a observação, que só existem no
// recorte administrativo. Cada aba apresenta exatamente a lista que a API
// confirmou no detalhe; lista vazia tem texto próprio, nunca dado fictício.

type Aba = 'going' | 'absent' | 'pending';

// Selos da referência: confirmados usam os tokens de sucesso, ausentes usam o
// âmbar de atenção e pendentes ficam neutros. O tom não altera a identidade do
// item, que continua sendo a lista confirmada pela API.
type TomDoSelo = 'confirmado' | 'ausente' | 'pendente';

const CLASSES_DO_SELO: Record<TomDoSelo, string> = {
  confirmado: 'bg-sucesso-suave text-sucesso',
  ausente: 'bg-atencao-suave text-atencao',
  pendente: 'bg-surface-container-low text-on-surface-variant',
};

const CORES_DO_AVATAR = [
  'bg-avatar-roxo text-on-primary',
  'bg-atencao text-on-atencao',
  'bg-avatar-petroleo text-on-primary',
  'bg-carmim-600 text-on-primary',
  'bg-tinta-700 text-on-primary',
  'bg-avatar-laranja text-on-primary',
];

function corDoAvatar(nome: string): string {
  const soma = Array.from(nome).reduce(
    (total, letra) => total + letra.codePointAt(0)!,
    0,
  );
  return CORES_DO_AVATAR[soma % CORES_DO_AVATAR.length] ?? CORES_DO_AVATAR[0];
}

function Atleta({
  nome,
  selo,
  descricao,
  tom,
}: {
  nome: string;
  selo: string;
  descricao: string | null;
  tom: TomDoSelo;
}) {
  return (
    <li className="flex flex-col gap-space-2 p-space-4">
      <div className="flex items-center justify-between gap-space-2">
        <div className="flex min-w-0 items-center gap-space-3">
          <div
            aria-hidden="true"
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full font-label text-label-lg ${corDoAvatar(nome)}`}
          >
            {iniciaisDoNome(nome)}
          </div>
          <span className="font-title text-title-lg text-on-surface">
            {nome}
          </span>
        </div>
        <span
          className={`shrink-0 rounded-full px-2.5 py-0.5 font-label text-[12px] font-bold ${CLASSES_DO_SELO[tom]}`}
        >
          {selo}
        </span>
      </div>
      {descricao !== null && (
        <p className="pl-[52px] font-body text-body-sm text-on-surface-variant text-pretty">
          “{descricao}”
        </p>
      )}
    </li>
  );
}

function descricaoDoConfirmado(): string | null {
  // O contrato de A13 projeta nome e posição; não há horário de confirmação na
  // lista administrativa, então o cartão não inventa o texto da referência.
  return null;
}

function descricaoDoAusente(ausente: AusenteDoTreino): string | null {
  return ausente.observacao;
}

function seloDoConfirmado(confirmado: ConfirmadoNoTreino): string {
  return confirmado.posicao ?? 'Confirmado';
}

function seloDoPendente(): string {
  return 'Pendente';
}

function ListaDeConfirmados({ confirmados }: { confirmados: ConfirmadoNoTreino[] }) {
  if (confirmados.length === 0) {
    return (
      <p className="p-space-4 font-body text-body-sm text-on-surface-variant">
        Ninguém confirmou presença ainda.
      </p>
    );
  }
  return (
    <ul aria-label="Confirmados" className="divide-y divide-outline">
      {confirmados.map((confirmado) => (
        <Atleta
          key={confirmado.id}
          nome={confirmado.nome}
          selo={seloDoConfirmado(confirmado)}
          descricao={descricaoDoConfirmado()}
          tom="confirmado"
        />
      ))}
    </ul>
  );
}

function ListaDeAusentes({ ausentes }: { ausentes: AusenteDoTreino[] }) {
  if (ausentes.length === 0) {
    return (
      <p className="p-space-4 font-body text-body-sm text-on-surface-variant">
        Nenhuma ausência registrada.
      </p>
    );
  }
  return (
    <ul aria-label="Ausentes" className="divide-y divide-outline">
      {ausentes.map((ausente) => (
        <Atleta
          key={ausente.id}
          nome={ausente.nome}
          selo={rotuloDoMotivo(ausente.motivo)}
          descricao={descricaoDoAusente(ausente)}
          tom="ausente"
        />
      ))}
    </ul>
  );
}

function ListaDePendentes({ pendentes }: { pendentes: PendenteDoTreino[] }) {
  if (pendentes.length === 0) {
    return (
      <p className="p-space-4 font-body text-body-sm text-on-surface-variant">
        Todos os atletas já responderam.
      </p>
    );
  }
  return (
    <ul aria-label="Sem resposta" className="divide-y divide-outline">
      {pendentes.map((pendente) => (
        <Atleta
          key={pendente.id}
          nome={pendente.nome}
          selo={seloDoPendente()}
          descricao={null}
          tom="pendente"
        />
      ))}
    </ul>
  );
}

export function AbasDePresenca({ detalhe }: { detalhe: DetalheDoTreino }) {
  // A referência abre em "Não vão", a leitura mais usada pela administração
  // para acompanhar justificativas.
  const [aba, setAba] = useState<Aba>('absent');
  const { totais } = detalhe;

  const abas: Array<{ chave: Aba; rotulo: string }> = [
    { chave: 'going', rotulo: `Vão (${totais.going})` },
    { chave: 'absent', rotulo: `Não vão (${totais.absent})` },
    { chave: 'pending', rotulo: `Sem resp. (${totais.pending})` },
  ];

  return (
    <div className="flex flex-col gap-space-3">
      <div
        role="group"
        aria-label="Presença no treino"
        className="grid w-full min-w-0 max-w-full grid-cols-3 gap-1 rounded-full border border-outline bg-surface-container-low p-1"
      >
        {abas.map((item) => (
          <button
            key={item.chave}
            type="button"
            aria-pressed={aba === item.chave}
            onClick={() => setAba(item.chave)}
            className={`siena-press min-h-[44px] min-w-0 rounded-full px-2 leading-tight font-label text-label-lg ${
              aba === item.chave
                ? 'bg-surface-container text-on-surface shadow-sm'
                : 'text-on-surface-variant'
            }`}
          >
            {item.rotulo}
          </button>
        ))}
      </div>

      <section
        aria-label={
          aba === 'going'
            ? 'Lista de confirmados'
            : aba === 'absent'
              ? 'Lista de ausentes'
              : 'Lista de sem resposta'
        }
        className="rounded-lg border border-outline bg-surface-container"
      >
        {aba === 'going' && (
          <ListaDeConfirmados confirmados={detalhe.confirmados} />
        )}
        {aba === 'absent' && <ListaDeAusentes ausentes={detalhe.ausentes} />}
        {aba === 'pending' && (
          <ListaDePendentes pendentes={detalhe.pendentes} />
        )}
      </section>
    </div>
  );
}

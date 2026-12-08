import { describe, expect, it } from 'vitest';
import {
  ContratoInvalido,
  escolherTreinoPadrao,
  lerDetalheDoTreino,
  lerListaDeTreinos,
  lerSessaoAtualizada,
  mesclarSessoes,
  type SessaoDeTreino,
} from '../components/admin/treinos/treino-admin-api';
import {
  dataCivilDe,
  formatarDataDoTreino,
  formatarHora,
  formatarHorario,
  formatarTextoDoPrazo,
  horaCivilDe,
  textoDosContadores,
} from '../components/admin/treinos/formato';

// Contrato e datas de B03. Os instantes são UTC e a data civil é sempre a de
// America/Sao_Paulo; o formulário reenvia as strings civis sem conversão.

const SEXTA_AS_2230_UTC = '2026-12-11T22:30:00Z';
const AGORA_DE_DEZEMBRO = new Date('2026-12-10T15:00:00Z');

function sessao(over: Partial<SessaoDeTreino> = {}): SessaoDeTreino {
  return {
    id: 'treino-1',
    categoria: 'fem_base',
    titulo: 'Treino técnico-tático',
    inicio: '2026-12-10T22:30:00Z',
    fim: '2026-12-11T00:30:00Z',
    local: 'Ginásio Siena',
    observacoes: null,
    revisao: 2,
    ...over,
  };
}

describe('datas civis de São Paulo', () => {
  it('projeta o instante UTC na data e hora do clube', () => {
    expect(dataCivilDe('2026-12-09T00:30:00Z')).toBe('2026-12-08');
    expect(horaCivilDe('2026-12-09T00:30:00Z')).toBe('21:30');
    expect(formatarHora('2026-12-09T00:30:00Z')).toBe('21h30');
    expect(
      formatarHorario('2026-12-10T22:30:00Z', '2026-12-11T00:30:00Z'),
    ).toBe('19h30 – 21h30');
  });

  it('rotula hoje, amanhã e outra data no calendário do clube', () => {
    expect(formatarDataDoTreino('2026-12-10T22:30:00Z', AGORA_DE_DEZEMBRO)).toBe(
      'HOJE · QUI 10/12',
    );
    expect(formatarDataDoTreino('2026-12-11T22:30:00Z', AGORA_DE_DEZEMBRO)).toBe(
      'AMANHÃ · SEX 11/12',
    );
    expect(formatarDataDoTreino('2026-12-17T22:30:00Z', AGORA_DE_DEZEMBRO)).toBe(
      'QUI 17/12',
    );
  });

  it('formata o prazo e o encerra com o relógio local e o estado do servidor', () => {
    expect(
      formatarTextoDoPrazo(
        '2026-12-10T19:30:00Z',
        true,
        new Date('2026-12-10T12:00:00Z'),
      ),
    ).toBe('Respostas até 16h30 de hoje');
    expect(
      formatarTextoDoPrazo(
        SEXTA_AS_2230_UTC,
        true,
        new Date('2026-12-10T15:00:00Z'),
      ),
    ).toBe('Respostas até 19h30 de amanhã');
    expect(
      formatarTextoDoPrazo(
        '2026-12-17T19:30:00Z',
        true,
        new Date('2026-12-10T15:00:00Z'),
      ),
    ).toBe('Respostas até 16h30 de 17/12');
    expect(
      formatarTextoDoPrazo(
        '2026-12-10T19:30:00Z',
        true,
        new Date('2026-12-10T19:30:00Z'),
      ),
    ).toBe('Respostas encerradas');
    expect(
      formatarTextoDoPrazo(
        '2026-12-10T19:30:00Z',
        false,
        new Date('2026-12-10T12:00:00Z'),
      ),
    ).toBe('Respostas encerradas');
  });

  it('descreve os contadores no singular e no plural', () => {
    expect(
      textoDosContadores({ going: 2, absent: 1, pending: 1, total: 4 }),
    ).toBe('2 vão · 1 não vai · 1 sem resposta');
    expect(
      textoDosContadores({ going: 1, absent: 0, pending: 5, total: 6 }),
    ).toBe('1 vai · 0 não vão · 5 sem resposta');
  });
});

describe('contrato de treinos do admin', () => {
  it('lê a lista em { treinos } e ordena por início e ID', () => {
    const lista = lerListaDeTreinos({
      treinos: [
        sessao({ id: 'b', inicio: '2026-12-12T22:30:00Z' }),
        sessao({ id: 'a', inicio: '2026-12-10T22:30:00Z' }),
      ],
    });
    expect(lista.map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('lê o detalhe com o envelope da sessão, totais e justificativas', () => {
    const detalhe = lerDetalheDoTreino({
      sessao: sessao(),
      prazo_resposta: '2026-12-10T19:30:00Z',
      resposta_aberta: true,
      totais: { going: 2, absent: 1, pending: 1, total: 4 },
      confirmados: [
        {
          id: '00000000-0000-4000-8000-000000000201',
          nome: 'Bruno Reis',
          posicao: 'Ponteiro',
        },
      ],
      ausentes: [
        {
          id: '00000000-0000-4000-8000-000000000202',
          nome: 'Pedro Henrique',
          motivo: 'estudos',
          observacao: 'Prova final da faculdade.',
        },
      ],
      pendentes: [
        {
          id: '00000000-0000-4000-8000-000000000203',
          nome: 'Rafael Moura',
        },
      ],
    });

    expect(detalhe.sessao.id).toBe('treino-1');
    expect(detalhe.totais.total).toBe(4);
    expect(detalhe.confirmados[0]).toMatchObject({
      id: '00000000-0000-4000-8000-000000000201',
    });
    expect(detalhe.ausentes[0]).toEqual({
      id: '00000000-0000-4000-8000-000000000202',
      nome: 'Pedro Henrique',
      motivo: 'estudos',
      observacao: 'Prova final da faculdade.',
    });
    expect(detalhe.pendentes[0]).toEqual({
      id: '00000000-0000-4000-8000-000000000203',
      nome: 'Rafael Moura',
    });
  });

  it('exige o identificador estável da ficha nas três listas do admin', () => {
    const base = {
      sessao: sessao(),
      prazo_resposta: '2026-12-10T19:30:00Z',
      resposta_aberta: true,
      totais: { going: 1, absent: 1, pending: 1, total: 3 },
    };

    expect(() =>
      lerDetalheDoTreino({
        ...base,
        confirmados: [{ nome: 'Alex Homônimo', posicao: 'Ponteiro' }],
        ausentes: [
          {
            id: '00000000-0000-4000-8000-000000000302',
            nome: 'Alex Homônimo',
            motivo: 'trabalho',
            observacao: 'Plantão até 21h.',
          },
        ],
        pendentes: [
          { id: '00000000-0000-4000-8000-000000000303', nome: 'Alex Homônimo' },
        ],
      }),
    ).toThrow(ContratoInvalido);

    expect(() =>
      lerDetalheDoTreino({
        ...base,
        confirmados: [
          { id: '00000000-0000-4000-8000-000000000301', nome: 'Alex Homônimo' },
        ],
        ausentes: [
          { nome: 'Alex Homônimo', motivo: 'trabalho', observacao: 'Plantão.' },
        ],
        pendentes: [
          { id: '00000000-0000-4000-8000-000000000303', nome: 'Alex Homônimo' },
        ],
      }),
    ).toThrow(ContratoInvalido);

    expect(() =>
      lerDetalheDoTreino({
        ...base,
        confirmados: [
          { id: '00000000-0000-4000-8000-000000000301', nome: 'Alex Homônimo' },
        ],
        ausentes: [
          {
            id: '00000000-0000-4000-8000-000000000302',
            nome: 'Alex Homônimo',
            motivo: 'trabalho',
            observacao: 'Plantão até 21h.',
          },
        ],
        pendentes: [{ nome: 'Alex Homônimo' }],
      }),
    ).toThrow(ContratoInvalido);
  });

  it('recusa detalhe com denominador inconsistente e lista fora do contrato', () => {
    expect(() =>
      lerDetalheDoTreino({
        sessao: sessao(),
        prazo_resposta: '2026-12-10T19:30:00Z',
        resposta_aberta: true,
        totais: { going: 2, absent: 1, pending: 4, total: 4 },
        confirmados: [],
        ausentes: [],
        pendentes: [],
      }),
    ).toThrow(ContratoInvalido);
    expect(() => lerListaDeTreinos({})).toThrow(ContratoInvalido);
  });

  it('aceita a sessão editada em forma direta ou envelopada', () => {
    expect(lerSessaoAtualizada({ treino: sessao({ local: 'Quadra 2' }) })?.local).toBe(
      'Quadra 2',
    );
    expect(lerSessaoAtualizada({ treinos: [sessao()] })?.id).toBe('treino-1');
    expect(lerSessaoAtualizada({})).toBeNull();
  });

  it('mantém a seleção existente e escolhe o próximo treino quando necessário', () => {
    const primeiro = sessao({ id: 'a', inicio: '2026-12-10T22:30:00Z' });
    const segundo = sessao({ id: 'b', inicio: '2026-12-12T22:30:00Z' });
    expect(
      escolherTreinoPadrao(
        [primeiro, segundo],
        new Date('2026-12-10T15:00:00Z'),
      )?.id,
    ).toBe('a');
    expect(
      escolherTreinoPadrao(
        [primeiro, segundo],
        new Date('2026-12-11T15:00:00Z'),
      )?.id,
    ).toBe('b');
    expect(
      escolherTreinoPadrao(
        [primeiro, segundo],
        new Date('2026-12-20T15:00:00Z'),
      )?.id,
    ).toBe('b');

    const mescladas = mesclarSessoes(
      [primeiro, segundo],
      [{ ...primeiro, local: 'Quadra 2' }],
    );
    expect(mescladas).toHaveLength(2);
    expect(mescladas[0]?.local).toBe('Quadra 2');
  });
});

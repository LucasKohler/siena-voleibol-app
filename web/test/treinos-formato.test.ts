import { describe, expect, it } from 'vitest';

import {
  adicionarDiasCivis,
  criarSemanaDeDataCivil,
  dataCivilDe,
  deslocarSemana,
  formatarDataLonga,
  formatarDiaDoPrazo,
  formatarHora,
  formatarHorario,
  formatarResumoDoTreino,
  formatarRotuloDaSemana,
  formatarTextoDoPrazo,
  respostaEstaAberta,
} from '../components/treinos/formato';
import {
  horaIsoParaHoraBR,
  isoParaDataBR,
} from '../lib/formato-data-hora';
import {
  ContratoInvalido,
  escolherTreinoDaSemana,
  lerDetalheDoTreino,
  lerListaDeTreinos,
  lerProximoTreino,
  lerRespostaDoTreino,
} from '../components/treinos/treino-api';

// Testes de apoio de A13/A14: a semana civil e o prazo são de São Paulo, o
// parser recusa respostas incompletas em vez de completar a tela com dados de
// exemplo, e a escolha do treino não depende da ordem bruta da API.

const INICIO = '2026-11-12T22:30:00Z';
const FIM = '2026-11-13T00:30:00Z';
// 16h30 em São Paulo, três horas antes do início do treino.
const PRAZO = '2026-11-12T19:30:00Z';

function sessao(ajustes: Record<string, unknown> = {}) {
  return {
    id: 'treino-1',
    categoria: 'Feminino Base',
    titulo: 'Treino técnico',
    inicio: INICIO,
    fim: FIM,
    local: 'Ginásio do Siena',
    observacoes: null,
    revisao: 4,
    ...ajustes,
  };
}

function detalhe(ajustes: Record<string, unknown> = {}) {
  return {
    sessao: sessao(),
    prazo_resposta: '2026-11-12T19:30:00Z',
    resposta_aberta: true,
    totais: { going: 6, absent: 1, pending: 3, total: 10 },
    confirmados: [{ nome: 'Ana Souza', posicao: 'Levantadora' }],
    resposta: {
      estado: 'absent',
      revisao: 4,
      motivo: 'saude',
      observacao: 'Consulta médica',
    },
    ...ajustes,
  };
}

describe('A13/A14 · datas e prazo em São Paulo', () => {
  it('converte o instante UTC para a data civil do clube', () => {
    expect(dataCivilDe('2026-11-13T01:30:00Z')).toBe('2026-11-12');
    expect(dataCivilDe('2026-11-13T02:59:59Z')).toBe('2026-11-12');
    expect(dataCivilDe('2026-11-13T03:00:00Z')).toBe('2026-11-13');
  });

  it('monta a semana de segunda a domingo e permite deslocá-la', () => {
    const semana = criarSemanaDeDataCivil('2026-11-12');
    expect(semana).not.toBeNull();
    if (semana === null) throw new Error('semana ausente');

    expect(semana).toMatchObject({
      de: '2026-11-09',
      ate: '2026-11-15',
    });
    expect(semana.dias.map((dia) => dia.rotulo)).toEqual([
      'SEG',
      'TER',
      'QUA',
      'QUI',
      'SEX',
      'SÁB',
      'DOM',
    ]);
    expect(semana.dias.map((dia) => dia.dia)).toEqual([
      '9',
      '10',
      '11',
      '12',
      '13',
      '14',
      '15',
    ]);
    expect(formatarRotuloDaSemana(semana)).toBe('9 a 15 de novembro');

    const seguinte = deslocarSemana(semana, 1);
    expect(seguinte.de).toBe('2026-11-16');
    expect(seguinte.ate).toBe('2026-11-22');
    expect(adicionarDiasCivis('2026-11-15', 1)).toBe('2026-11-16');
  });

  it('apresenta horário e resumo no fuso do clube, com fim opcional', () => {
    expect(formatarHora(INICIO)).toBe('19h30');
    expect(formatarHora('2026-11-12T11:05:00Z')).toBe('08h05');
    expect(formatarHorario(INICIO, FIM)).toBe('19h30 – 21h30');
    expect(formatarHorario(INICIO, null)).toBe('19h30');
    expect(formatarDataLonga(INICIO)).toBe('QUINTA · 12 DE NOVEMBRO');
    expect(formatarResumoDoTreino(INICIO)).toBe(
      'Treino de quinta, 12/11 · 19h30',
    );
    expect(formatarTextoDoPrazo(PRAZO, new Date('2026-11-12T15:00:00Z'))).toBe(
      'Responda até 16h30 de hoje',
    );
  });

  it('usa dd/mm/aaaa em datas completas e HHhMM consistente com o restante do app', () => {
    const agora = new Date('2026-11-12T15:00:00Z');
    expect(formatarDiaDoPrazo('2026-11-12T19:30:00Z', agora)).toBe('hoje');
    expect(formatarDiaDoPrazo('2026-11-13T19:30:00Z', agora)).toBe('amanhã');
    expect(formatarDiaDoPrazo('2026-11-15T19:30:00Z', agora)).toBe(
      '15/11/2026',
    );
    expect(
      formatarTextoDoPrazo('2026-11-15T19:30:00Z', agora),
    ).toBe('Responda até 16h30 de 15/11/2026');

    // O mesmo formato canônico de data e hora usado pelos campos do app.
    expect(isoParaDataBR('2026-11-15')).toBe('15/11/2026');
    expect(horaIsoParaHoraBR('16:30')).toBe('16h30');
  });

  it('fecha o prazo no instante exato e quando o servidor já o fechou', () => {
    expect(
      respostaEstaAberta(PRAZO, true, new Date('2026-11-12T19:29:59Z')),
    ).toBe(true);
    expect(
      respostaEstaAberta(PRAZO, true, new Date('2026-11-12T19:30:00Z')),
    ).toBe(false);
    expect(
      respostaEstaAberta(PRAZO, false, new Date('2026-11-12T19:29:59Z')),
    ).toBe(false);
  });
});

describe('A13/A14 · contrato de treinos', () => {
  it('aceita o próximo treino e o nulo documentado, recusando o resto', () => {
    expect(lerProximoTreino(null)).toBeNull();

    const proximo = {
      id: 'treino-1',
      inicio: INICIO,
      fim: FIM,
      local: 'Ginásio do Siena',
      resposta: 'going',
    };
    expect(lerProximoTreino(proximo)).toEqual(proximo);

    expect(() => lerProximoTreino({ ...proximo, local: '' })).toThrow(
      ContratoInvalido,
    );
    expect(() => lerProximoTreino({ ...proximo, resposta: 'talvez' })).toThrow(
      ContratoInvalido,
    );
  });

  it('ordena a lista por início e, no empate, por ID', () => {
    const lidos = lerListaDeTreinos({
      treinos: [
        { id: 'b', inicio: '2026-11-13T22:30:00Z', fim: null },
        { id: 'a', inicio: INICIO, fim: FIM },
        { id: 'c', inicio: INICIO, fim: null },
      ],
    });

    expect(lidos.map((treino) => treino.id)).toEqual(['a', 'c', 'b']);
    expect(() => lerListaDeTreinos({})).toThrow(ContratoInvalido);
  });

  it('lê o detalhe estrito e mantém a justificativa apenas em absent', () => {
    const lido = lerDetalheDoTreino(detalhe());
    expect(lido.sessao.id).toBe('treino-1');
    expect(lido.prazoResposta).toBe('2026-11-12T19:30:00Z');
    expect(lido.totais).toEqual({
      going: 6,
      absent: 1,
      pending: 3,
      total: 10,
    });
    expect(lido.resposta).toEqual({
      estado: 'absent',
      revisao: 4,
      motivo: 'saude',
      observacao: 'Consulta médica',
    });

    const semJustificativa = lerDetalheDoTreino(
      detalhe({
        resposta: {
          estado: 'going',
          revisao: 5,
          motivo: 'saude',
          observacao: 'Texto antigo',
        },
      }),
    );
    expect(semJustificativa.resposta).toEqual({
      estado: 'going',
      revisao: 5,
      motivo: null,
      observacao: null,
    });
  });

  it('recusa totais incoerentes e motivo fora do catálogo', () => {
    expect(() =>
      lerDetalheDoTreino(
        detalhe({ totais: { going: 6, absent: 1, pending: 2, total: 10 } }),
      ),
    ).toThrow(ContratoInvalido);

    expect(() =>
      lerDetalheDoTreino(
        detalhe({
          resposta: {
            estado: 'absent',
            revisao: 4,
            motivo: 'inventado',
            observacao: null,
          },
        }),
      ),
    ).toThrow(ContratoInvalido);
  });

  it('aceita a resposta direta ou envelopada na mutação', () => {
    const resposta = {
      estado: 'going',
      revisao: 8,
      motivo: null,
      observacao: null,
    };
    expect(lerRespostaDoTreino(resposta)).toEqual(resposta);
    expect(lerRespostaDoTreino({ resposta })).toEqual(resposta);
    expect(() =>
      lerRespostaDoTreino({ ...resposta, estado: 'confirmado' }),
    ).toThrow(ContratoInvalido);
  });

  it('escolhe o primeiro treino futuro ou o último da semana', () => {
    const treinos = [
      { id: 'a', inicio: '2026-11-12T22:30:00Z', fim: null },
      { id: 'b', inicio: '2026-11-13T22:30:00Z', fim: null },
    ];

    expect(
      escolherTreinoDaSemana(treinos, new Date('2026-11-12T23:00:00Z'))?.id,
    ).toBe('b');
    expect(
      escolherTreinoDaSemana(treinos, new Date('2026-11-14T00:00:00Z'))?.id,
    ).toBe('b');
    expect(
      escolherTreinoDaSemana(
        [...treinos].reverse(),
        new Date('2026-11-12T23:00:00Z'),
      )?.id,
    ).toBe('b');
    expect(
      escolherTreinoDaSemana([], new Date('2026-11-12T23:00:00Z')),
    ).toBeNull();
  });
});

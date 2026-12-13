import { describe, expect, it } from 'vitest';

import {
  lerComprovanteDaFila,
  lerFilaDeRevisao,
} from '../components/financeiro/revisao-api';
import { formatarMoeda } from '../components/inicio/formato';

// Teste focal do parser de B06 (R1): a fila transporta valor_centavos
// como número JSON quando o inteiro é seguro e como string decimal
// canônica acima de MAX_SAFE_INTEGER, até o int64 do banco. Os dois
// tipos chegam ao componente como number | bigint compatível com
// formatarMoeda; número JSON inseguro já perdeu precisão no parse e é
// irrecuperável, então a leitura fecha em null.

function comprovante(valorCentavos: unknown) {
  return {
    id: 'envio-1',
    cobranca_id: 'cobranca-1',
    categoria: 'masc_comp',
    atleta_id: 'atleta-1',
    atleta_nome: 'Ana Atleta',
    titulo: 'Mensalidade de dezembro',
    valor_centavos: valorCentavos,
    vencimento: '2026-12-20',
    estado: 'receipt_under_review',
    enviado_em: '2026-12-01T15:30:00.000Z',
  };
}

function lerItemValido(valorCentavos: unknown) {
  const lido = lerComprovanteDaFila(comprovante(valorCentavos));
  if (lido === null) throw new Error('item válido recusado pela fila');
  return lido;
}

describe('B06 · valor_centavos exato na fila de revisão', () => {
  it('aceita número JSON inteiro seguro e o mantém como number', () => {
    const comum = lerItemValido(9000);
    expect(comum.valorCentavos).toBe(9000);
    expect(typeof comum.valorCentavos).toBe('number');
    expect(formatarMoeda(comum.valorCentavos)).toContain('90,00');

    // O teto seguro ainda é number exato.
    const teto = lerItemValido(Number.MAX_SAFE_INTEGER);
    expect(teto.valorCentavos).toBe(9007199254740991);
    expect(typeof teto.valorCentavos).toBe('number');
  });

  it('aceita string decimal canônica até o int64 e a mantém como bigint exato', () => {
    // Acima de MAX_SAFE_INTEGER o mesmo valor só sobrevive como texto.
    const acimaDoTeto = lerItemValido('9007199254740993');
    expect(acimaDoTeto.valorCentavos).toBe(BigInt('9007199254740993'));
    expect(typeof acimaDoTeto.valorCentavos).toBe('bigint');

    const int64Maximo = lerItemValido('9223372036854775807');
    expect(int64Maximo.valorCentavos).toBe(BigInt('9223372036854775807'));
    expect(typeof int64Maximo.valorCentavos).toBe('bigint');
    expect(formatarMoeda(int64Maximo.valorCentavos)).toContain(
      '92.233.720.368.547.758,07',
    );
  });

  it('recusa número JSON inseguro em vez de apresentar valor arredondado', () => {
    // JSON.parse de "9007199254740993" já entrega 9007199254740992: o
    // último centavo se perdeu no parse e não há como recuperar.
    const inseguro = JSON.parse('9007199254740993') as unknown;
    expect(lerComprovanteDaFila(comprovante(inseguro))).toBeNull();
    expect(
      lerComprovanteDaFila(comprovante(Number.MAX_SAFE_INTEGER + 1)),
    ).toBeNull();

    // Um item inseguro invalida a leitura da fila inteira.
    expect(
      lerFilaDeRevisao({ comprovantes: [comprovante(inseguro)] }),
    ).toBeNull();
  });

  it('recusa as demais formas fora do contrato de centavos', () => {
    expect(lerComprovanteDaFila(comprovante(-1))).toBeNull();
    expect(lerComprovanteDaFila(comprovante(90.5))).toBeNull();
    expect(lerComprovanteDaFila(comprovante('90.00'))).toBeNull();
    expect(lerComprovanteDaFila(comprovante('-9000'))).toBeNull();
    expect(lerComprovanteDaFila(comprovante(''))).toBeNull();
    // Um centavo acima do int64 máximo também fecha a leitura.
    expect(
      lerComprovanteDaFila(comprovante('9223372036854775808')),
    ).toBeNull();
    expect(lerComprovanteDaFila(comprovante(null))).toBeNull();
  });
});

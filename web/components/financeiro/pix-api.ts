// Leitura estrita da configuração global do PIX (D2) devolvida pela API:
// objeto direto com os três campos, cada um string ou null — antes da
// primeira edição do B06, os três vêm null (PIX ainda não configurado).

export type ConfiguracaoDoPix = {
  codigoPix: string | null;
  atualizadoPor: string | null;
  atualizadoEm: string | null;
};

function campoDoPix(dados: Record<string, unknown>, campo: string): string | null | undefined {
  const valor = dados[campo];
  return valor === null || typeof valor === 'string' ? valor : undefined;
}

export function lerConfiguracaoDoPix(dados: unknown): ConfiguracaoDoPix | null {
  if (dados === null || typeof dados !== 'object' || Array.isArray(dados)) {
    return null;
  }
  const registro = dados as Record<string, unknown>;
  const codigoPix = campoDoPix(registro, 'codigo_pix');
  const atualizadoPor = campoDoPix(registro, 'atualizado_por');
  const atualizadoEm = campoDoPix(registro, 'atualizado_em');
  if (codigoPix === undefined || atualizadoPor === undefined || atualizadoEm === undefined) {
    return null;
  }
  return { codigoPix, atualizadoPor, atualizadoEm };
}

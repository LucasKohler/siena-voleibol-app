// Contrato de GET /api/admin/painel (D6): as quatro categorias na ordem
// publicada, inclusive com zeros, e as três contagens. O total do badge é
// pending_total (cadastros + comprovantes em análise); o atalho de B02 usa
// apenas pending_registrations. `pending_receipts` ausente é lido como 0 nas
// respostas anteriores ao financeiro, mas presente e não numérico invalida a
// resposta inteira — a tela falha fechada, sem painel nem totais.
export type LinhaDoPainel = {
  id: string;
  nome: string;
  atletasAtivos: number;
  cadastrosPendentes: number;
  comprovantesPendentes: number;
  pendingTotal: number;
};

export function lerLinhasDoPainel(dados: unknown): LinhaDoPainel[] | null {
  if (typeof dados !== 'object' || dados === null) {
    return null;
  }
  const categorias = (dados as { categories?: unknown }).categories;
  if (!Array.isArray(categorias) || categorias.length === 0) {
    return null;
  }

  const linhas: LinhaDoPainel[] = [];
  for (const item of categorias) {
    if (typeof item !== 'object' || item === null) {
      return null;
    }
    const linha = item as Record<string, unknown>;
    if (
      typeof linha.category_id !== 'string' ||
      typeof linha.name !== 'string' ||
      typeof linha.active_athletes !== 'number' ||
      typeof linha.pending_registrations !== 'number'
    ) {
      return null;
    }
    // Ausente vale zero (legado); presente precisa ser número — texto, null
    // ou qualquer outro tipo invalida o payload inteiro.
    if (
      'pending_receipts' in linha &&
      typeof linha.pending_receipts !== 'number'
    ) {
      return null;
    }

    const id = linha.category_id as string;
    const nome = linha.name as string;
    const atletasAtivos = linha.active_athletes as number;
    const cadastrosPendentes = linha.pending_registrations as number;
    const comprovantesPendentes =
      typeof linha.pending_receipts === 'number'
        ? linha.pending_receipts
        : 0;
    const pendingTotal =
      typeof linha.pending_total === 'number'
        ? linha.pending_total
        : cadastrosPendentes + comprovantesPendentes;

    linhas.push({
      id,
      nome,
      atletasAtivos,
      cadastrosPendentes,
      comprovantesPendentes,
      pendingTotal,
    });
  }
  return linhas;
}

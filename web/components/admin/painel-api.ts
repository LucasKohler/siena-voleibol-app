// Contrato de GET /api/admin/painel (D6): as quatro categorias na ordem
// publicada, inclusive com zeros, e as duas contagens da Change 3. O total do
// badge é pending_total; o atalho de B02 usa pending_registrations.
export type LinhaDoPainel = {
  id: string;
  nome: string;
  atletasAtivos: number;
  cadastrosPendentes: number;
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

    const id = linha.category_id as string;
    const nome = linha.name as string;
    const atletasAtivos = linha.active_athletes as number;
    const cadastrosPendentes = linha.pending_registrations as number;
    const pendingTotal =
      typeof linha.pending_total === 'number'
        ? linha.pending_total
        : cadastrosPendentes;

    linhas.push({
      id,
      nome,
      atletasAtivos,
      cadastrosPendentes,
      pendingTotal,
    });
  }
  return linhas;
}

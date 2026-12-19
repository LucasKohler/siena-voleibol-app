// Contrato de GET /api/admin/painel (D6): as quatro categorias na ordem
// publicada, inclusive com zeros, e as três contagens. O total do badge é
// pending_total (cadastros + comprovantes em análise); o atalho de B02 usa
// apenas pending_registrations. `pending_receipts` ausente é lido como 0 nas
// respostas anteriores ao financeiro, mas presente e não numérico invalida a
// resposta inteira — a tela falha fechada, sem painel nem totais.
//
// Os indicadores do clube (presença média, valor em aberto e próximos
// compromissos) são opcionais para manter compatibilidade com respostas
// anteriores: quando omitidos ou nulos (slices nil em Go serializam como
// null), presença fica nula, o valor em aberto fica em zero e a agenda do
// painel fica vazia. Quando presentes com outro tipo, o payload inteiro é
// recusado como antes. As categorias continuam sendo validadas de forma
// independente por lerLinhasDoPainel, para não quebrar B02/B03.
export type LinhaDoPainel = {
  id: string;
  nome: string;
  atletasAtivos: number;
  cadastrosPendentes: number;
  comprovantesPendentes: number;
  pendingTotal: number;
};

export type CompromissoDoPainel = {
  tipo: string;
  titulo: string;
  inicio: string;
  local?: string;
  categoriaId: string;
};

export type PainelDoAdmin = {
  categorias: LinhaDoPainel[];
  presencaMediaPercentual: number | null;
  valorEmAbertoCentavos: number;
  proximosCompromissos: CompromissoDoPainel[];
};

function lerCategorias(categorias: unknown): LinhaDoPainel[] | null {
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

function lerCompromissos(
  lista: unknown,
): CompromissoDoPainel[] | null {
  if (!Array.isArray(lista)) {
    return null;
  }

  const compromissos: CompromissoDoPainel[] = [];
  for (const item of lista) {
    if (typeof item !== 'object' || item === null) {
      return null;
    }
    const compromisso = item as Record<string, unknown>;
    if (
      typeof compromisso.tipo !== 'string' ||
      typeof compromisso.titulo !== 'string' ||
      typeof compromisso.inicio !== 'string' ||
      typeof compromisso.categoria_id !== 'string' ||
      Number.isNaN(Date.parse(compromisso.inicio))
    ) {
      return null;
    }
    if (
      'local' in compromisso &&
      compromisso.local !== undefined &&
      compromisso.local !== null &&
      typeof compromisso.local !== 'string'
    ) {
      return null;
    }
    const local =
      typeof compromisso.local === 'string' && compromisso.local !== ''
        ? compromisso.local
        : undefined;
    compromissos.push({
      tipo: compromisso.tipo,
      titulo: compromisso.titulo,
      inicio: compromisso.inicio,
      ...(local === undefined ? {} : { local }),
      categoriaId: compromisso.categoria_id,
    });
  }
  return compromissos;
}

export function lerPainelDoAdmin(dados: unknown): PainelDoAdmin | null {
  if (typeof dados !== 'object' || dados === null) {
    return null;
  }
  const corpo = dados as Record<string, unknown>;
  const categorias = lerCategorias(corpo.categories);
  if (categorias === null) {
    return null;
  }

  let presencaMediaPercentual: number | null = null;
  if ('presenca_media_percentual' in corpo) {
    const presenca = corpo.presenca_media_percentual;
    if (presenca === null || presenca === undefined) {
      presencaMediaPercentual = null;
    } else if (typeof presenca === 'number' && Number.isFinite(presenca)) {
      presencaMediaPercentual = presenca;
    } else {
      return null;
    }
  }

  let valorEmAbertoCentavos = 0;
  if ('valor_em_aberto_centavos' in corpo) {
    const valor = corpo.valor_em_aberto_centavos;
    if (valor === null || valor === undefined) {
      valorEmAbertoCentavos = 0;
    } else if (typeof valor !== 'number' || !Number.isFinite(valor)) {
      return null;
    } else {
      valorEmAbertoCentavos = valor;
    }
  }

  let proximosCompromissos: CompromissoDoPainel[] = [];
  if ('proximos_compromissos' in corpo) {
    const brutos = corpo.proximos_compromissos;
    if (brutos === null || brutos === undefined) {
      proximosCompromissos = [];
    } else {
      const compromissos = lerCompromissos(brutos);
      if (compromissos === null) {
        return null;
      }
      proximosCompromissos = compromissos;
    }
  }

  return {
    categorias,
    presencaMediaPercentual,
    valorEmAbertoCentavos,
    proximosCompromissos,
  };
}

export function lerLinhasDoPainel(dados: unknown): LinhaDoPainel[] | null {
  if (typeof dados !== 'object' || dados === null) {
    return null;
  }
  return lerCategorias((dados as Record<string, unknown>).categories);
}

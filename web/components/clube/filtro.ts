// Busca e filtro locais de A18 (D3). A listagem já chega recortada pela
// categoria aprovada da sessão; aqui só se aplica o nome digitado e a posição
// principal ou secundária sobre esse elenco, sem consultar outras categorias.

export type AtletaDoClube = {
  id: string;
  name: string;
  primary_position: string;
  secondary_position: string | null;
};

// Ordem de apresentação das posições do voleibol. Posições fora da lista
// (dados novos do clube) entram depois, em ordem alfabética.
const ORDEM_DAS_POSICOES = [
  'Levantador',
  'Oposto',
  'Ponteiro',
  'Central',
  'Líbero',
];

// normalizarTexto remove acentos e diferenças de caixa para a busca por nome.
export function normalizarTexto(texto: string): string {
  return texto
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

// posicoesDoElenco devolve as posições presentes no elenco, sem repetição.
export function posicoesDoElenco(
  atletas: readonly AtletaDoClube[],
): string[] {
  const presentes = new Set<string>();
  for (const atleta of atletas) {
    if (atleta.primary_position !== '') {
      presentes.add(atleta.primary_position);
    }
    if (atleta.secondary_position !== null && atleta.secondary_position !== '') {
      presentes.add(atleta.secondary_position);
    }
  }

  return [...presentes].sort((a, b) => {
    const indiceA = ORDEM_DAS_POSICOES.indexOf(a);
    const indiceB = ORDEM_DAS_POSICOES.indexOf(b);
    if (indiceA !== -1 && indiceB !== -1) {
      return indiceA - indiceB;
    }
    if (indiceA !== -1) {
      return -1;
    }
    if (indiceB !== -1) {
      return 1;
    }
    return a.localeCompare(b, 'pt-BR');
  });
}

// filtrarAtletas combina a busca por nome com a posição escolhida. A posição
// vale tanto para o vínculo principal quanto para o secundário.
export function filtrarAtletas(
  atletas: readonly AtletaDoClube[],
  busca: string,
  posicao: string | null,
): AtletaDoClube[] {
  const termo = normalizarTexto(busca);

  return atletas.filter((atleta) => {
    const combinaNome =
      termo === '' || normalizarTexto(atleta.name).includes(termo);
    const combinaPosicao =
      posicao === null ||
      atleta.primary_position === posicao ||
      atleta.secondary_position === posicao;

    return combinaNome && combinaPosicao;
  });
}

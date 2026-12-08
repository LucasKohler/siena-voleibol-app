// Contrato de GET /api/notificacoes e das duas mutações de leitura (D5). A API
// devolve somente avisos do escopo confirmado da sessão; a central não envia
// categoria nem identificador de destinatário. O destino chega resolvido pelo
// servidor ou nulo quando a rota do módulo ainda não existe.

export type Aviso = {
  id: string;
  tipo: string;
  titulo: string;
  corpo: string;
  criadoEm: Date;
  lidoEm: Date | null;
  destino: string | null;
};

export type PaginaDaCentral = {
  avisos: Aviso[];
  proximoCursor: string | null;
  maisRecente: string | null;
  naoLidas: number;
};

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

function comoTexto(valor: unknown): string | null {
  return typeof valor === 'string' ? valor : null;
}

function comoTextoOpcional(valor: unknown): string | null {
  return typeof valor === 'string' && valor !== '' ? valor : null;
}

function comoInstante(valor: unknown): Date | null {
  if (typeof valor !== 'string' || valor === '') {
    return null;
  }
  const instante = new Date(valor);
  return Number.isNaN(instante.getTime()) ? null : instante;
}

function comoInteiroNaoNegativo(valor: unknown): number | null {
  return typeof valor === 'number' &&
    Number.isInteger(valor) &&
    valor >= 0
    ? valor
    : null;
}

// Só rotas internas da própria origem viram link. Um destino externo ou
// malformado é tratado como ausente: o aviso continua legível, sem abrir uma
// URL fora do app nem renderizar link quebrado.
//
// A checagem de prefixo não basta: o parser de URL do navegador remove
// tabulações e quebras de linha e trata a barra invertida como barra, então
// "/\t/fora.invalid" viraria "//fora.invalid", de outra origem. Validamos a
// URL já normalizada contra uma origem interna fixa e recusamos os caracteres
// que podem mudar a autoridade antes mesmo da normalização.
const ORIGEM_INTERNA = 'http://interno.siena.invalid';

function temCaractereDeControle(valor: string): boolean {
  for (const caractere of valor) {
    const codigo = caractere.charCodeAt(0);
    if (codigo < 0x20 || codigo === 0x7f) {
      return true;
    }
  }
  return false;
}

export function destinoInterno(valor: unknown): string | null {
  if (typeof valor !== 'string' || valor === '') {
    return null;
  }
  if (!valor.startsWith('/') || valor.startsWith('//')) {
    return null;
  }
  if (temCaractereDeControle(valor) || valor.includes('\\')) {
    return null;
  }

  let url: URL;
  try {
    url = new URL(valor, ORIGEM_INTERNA);
  } catch {
    return null;
  }
  if (url.origin !== ORIGEM_INTERNA) {
    return null;
  }
  // ".." normalizado pode deixar o caminho começando com "//"; usado como
  // href, isso vira URL relativa ao protocolo, de outra origem.
  if (url.pathname.startsWith('//')) {
    return null;
  }
  // Separadores codificados no caminho não são uma autoridade para o parser
  // de URL, mas também não pertencem a nenhuma rota conhecida do app.
  if (/%2f|%5c/i.test(url.pathname)) {
    return null;
  }

  // Devolve a forma que o navegador vai abrir, já sem os caracteres que o
  // parser descarta, para que o link renderizado e a validação coincidam.
  return `${url.pathname}${url.search}${url.hash}`;
}

function lerAviso(valor: unknown): Aviso | null {
  if (!ehRegistro(valor)) {
    return null;
  }

  const id = comoTexto(valor.id);
  const tipo = comoTexto(valor.type);
  const titulo = comoTexto(valor.title);
  const corpo = comoTexto(valor.body);
  const criadoEm = comoInstante(valor.created_at);
  if (
    id === null ||
    id === '' ||
    tipo === null ||
    titulo === null ||
    corpo === null ||
    criadoEm === null
  ) {
    return null;
  }

  const lidoEm =
    valor.read_at === null ? null : comoInstante(valor.read_at);
  if (valor.read_at !== null && lidoEm === null) {
    return null;
  }

  return {
    id,
    tipo,
    titulo,
    corpo,
    criadoEm,
    lidoEm,
    destino: destinoInterno(valor.destination),
  };
}

export function lerPaginaDaCentral(dados: unknown): PaginaDaCentral | null {
  if (!ehRegistro(dados) || !Array.isArray(dados.notifications)) {
    return null;
  }

  const avisos: Aviso[] = [];
  for (const item of dados.notifications) {
    const aviso = lerAviso(item);
    if (aviso === null) {
      return null;
    }
    avisos.push(aviso);
  }

  const naoLidas = comoInteiroNaoNegativo(dados.unread_count);
  if (naoLidas === null) {
    return null;
  }

  return {
    avisos,
    proximoCursor: comoTextoOpcional(dados.next_cursor),
    maisRecente: comoTextoOpcional(dados.latest_id),
    naoLidas,
  };
}

// Corpo das mutações PATCH /api/notificacoes/{id}/ler e
// PATCH /api/notificacoes/ler-ate. A contagem devolvida cobre todo o escopo,
// inclusive avisos fora da página carregada.
export function lerContagem(dados: unknown): number | null {
  if (!ehRegistro(dados)) {
    return null;
  }
  return comoInteiroNaoNegativo(dados.unread_count);
}

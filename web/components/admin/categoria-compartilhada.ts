'use client';

import { useCallback, useEffect, useSyncExternalStore } from 'react';

// A preferência é local à origem e à conta administrativa: guardamos apenas o
// category_id em uma chave que inclui o ID confirmado da sessão. A leitura é
// feita por useSyncExternalStore: o localStorage é a fonte persistida, o evento
// `storage` avisa as outras abas e, quando o localStorage não está disponível,
// uma memória por conta nesta aba mantém a seleção inclusive ao navegar entre
// B01 e B02 (o layout administrativo permanece montado). Nenhum outro
// armazenamento é lido ou gravado. O catálogo publicado é sempre a autoridade sobre
// o valor: uma preferência ausente ou inválida usa a primeira categoria da
// ordem publicada. Nada aqui concede acesso, porque a API revalida a sessão e
// o recorte em cada leitura.

export type CategoriaDoPainel = {
  id: string;
  nome: string;
};

const PREFIXO_DA_CHAVE = 'siena.admin.painel.categoria.';

export function chaveDaCategoriaDoAdmin(adminId: string): string {
  return `${PREFIXO_DA_CHAVE}${adminId}`;
}

// Memória da mesma aba, por conta. Serve de fallback quando o localStorage
// está indisponível; nesse caso a seleção sobrevive à navegação entre B01 e
// B02 sem depender de outro armazenamento.
const memoriaPorConta = new Map<string, string>();
const gravacaoBloqueada = new Set<string>();
const ouvintes = new Set<() => void>();
let escutandoStorage = false;

function notificar(): void {
  for (const ouvinte of ouvintes) {
    ouvinte();
  }
}

function adminIdDaChave(chave: string): string | null {
  return chave.startsWith(PREFIXO_DA_CHAVE)
    ? chave.slice(PREFIXO_DA_CHAVE.length)
    : null;
}

function aoMudarEmOutraAba(evento: StorageEvent): void {
  if (evento.key === null) {
    memoriaPorConta.clear();
    gravacaoBloqueada.clear();
    notificar();
    return;
  }

  const adminId = adminIdDaChave(evento.key);
  if (adminId === null) {
    return;
  }

  gravacaoBloqueada.delete(adminId);
  if (evento.newValue === null) {
    memoriaPorConta.delete(adminId);
  } else {
    memoriaPorConta.set(adminId, evento.newValue);
  }
  notificar();
}

function inscrever(ouvinte: () => void): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }

  ouvintes.add(ouvinte);
  if (!escutandoStorage) {
    window.addEventListener('storage', aoMudarEmOutraAba);
    escutandoStorage = true;
  }

  return () => {
    ouvintes.delete(ouvinte);
    if (ouvintes.size === 0 && escutandoStorage) {
      window.removeEventListener('storage', aoMudarEmOutraAba);
      escutandoStorage = false;
    }
  };
}

function lerValor(adminId: string): string | null {
  if (typeof window === 'undefined') {
    return null;
  }

  if (gravacaoBloqueada.has(adminId)) {
    return memoriaPorConta.get(adminId) ?? null;
  }

  try {
    return window.localStorage.getItem(chaveDaCategoriaDoAdmin(adminId));
  } catch {
    return memoriaPorConta.get(adminId) ?? null;
  }
}

function gravar(
  adminId: string,
  valor: string,
  avisarOuvintes: boolean,
): void {
  const chave = chaveDaCategoriaDoAdmin(adminId);
  memoriaPorConta.set(adminId, valor);

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(chave, valor);
      gravacaoBloqueada.delete(adminId);
    } catch {
      gravacaoBloqueada.add(adminId);
    }
  }

  if (avisarOuvintes) {
    notificar();
  }
}

function validarNoCatalogo(
  categorias: readonly CategoriaDoPainel[],
  valor: string | null,
): string | null {
  if (categorias.length === 0) {
    return null;
  }
  return categorias.some((categoria) => categoria.id === valor)
    ? valor
    : categorias[0].id;
}

type Opcoes = {
  adminId: string | null;
  categorias: readonly CategoriaDoPainel[];
  /** Valor da consulta quando a conta ainda não tem preferência gravada. */
  inicial?: string | null;
};

export function useCategoriaDoAdmin({
  adminId,
  categorias,
  inicial = null,
}: Opcoes): {
  categoriaId: string | null;
  pronta: boolean;
  selecionar: (categoriaId: string) => void;
} {
  const bruta = useSyncExternalStore(
    inscrever,
    () => (adminId === null ? null : lerValor(adminId)),
    () => null,
  );
  // O catálogo é aplicado a cada leitura; uma preferência ausente ou fora da
  // ordem publicada cai na primeira categoria.
  const categoriaId =
    categorias.length === 0
      ? null
      : validarNoCatalogo(categorias, bruta ?? inicial);
  const pronta = categoriaId !== null;

  // A primeira categoria (ou o valor inicial válido) também fica gravada para
  // a próxima aba da mesma conta partir do mesmo recorte. A gravação não
  // atualiza estado: a seleção já é derivada acima.
  useEffect(() => {
    if (adminId === null || categoriaId === null) {
      return;
    }

    const atual = lerValor(adminId);
    if (
      atual === null ||
      !categorias.some((categoria) => categoria.id === atual)
    ) {
      gravar(adminId, categoriaId, false);
    }
  }, [adminId, categorias, categoriaId]);

  const selecionar = useCallback(
    (novoId: string) => {
      if (adminId === null) {
        return;
      }
      if (!categorias.some((categoria) => categoria.id === novoId)) {
        return;
      }
      gravar(adminId, novoId, true);
    },
    [adminId, categorias],
  );

  return { categoriaId, pronta, selecionar };
}

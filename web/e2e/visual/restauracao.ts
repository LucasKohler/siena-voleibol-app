function mensagemDeErro(erro: unknown): string {
  return erro instanceof Error ? erro.message : String(erro);
}

/**
 * Executa todas as restaurações em ordem, mesmo que alguma falhe, e lança
 * um AggregateError com todos os erros acumulados ao final.
 */
export async function restaurarAcumulando<T>(
  itens: readonly T[],
  rotulo: (item: T) => string,
  restaurar: (item: T) => Promise<void>,
): Promise<void> {
  const erros: unknown[] = [];
  for (const item of itens) {
    try {
      await restaurar(item);
    } catch (erro) {
      erros.push(new Error(`${rotulo(item)}: ${mensagemDeErro(erro)}`, { cause: erro }));
    }
  }
  if (erros.length > 0) {
    throw new AggregateError(erros, `falha ao restaurar ${erros.length} item(ns)`);
  }
}

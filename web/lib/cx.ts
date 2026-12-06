export type Classe = string | false | null | undefined;

/**
 * Junta nomes de classe, descartando valores falsos.
 * Substitui bibliotecas como clsx sem adicionar dependência.
 */
export function cx(...classes: Classe[]): string {
  return classes.filter(Boolean).join(' ');
}

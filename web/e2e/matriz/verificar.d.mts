// Tipos públicos de verificar.mjs para a spec do runner (e2e/matriz.spec.mts).
// A implementação é JavaScript puro reutilizado pela CLI e pelo Playwright.

export interface ErroMatriz {
  tipo: string;
  detalhe: string;
}

export interface LacunaMatriz {
  tipo: string;
  detalhe: string;
  entradaId?: string;
  cenario?: string;
  lote?: string;
}

export interface ResumoMatriz {
  telasInventario: number;
  telasNaMatriz: number;
  entradas: number;
  cenariosSpec: number;
  // Cenários DISTINTOS com ao menos um vínculo (nunca contagem de vínculos):
  comTeste: number;
  // Desses, os com vínculo parcial (`observacao` presente no vínculo):
  comTesteParcial: number;
  // Cenários cobertos APENAS por vínculos parciais (todos com observacao):
  // lacuna COBERTURA_PARCIAL que reprova no modo estrito.
  coberturaParcial: number;
  // Cenários de entrada `+homologacao` ainda sem vínculo homologacao:true:
  homologacaoPendente: number;
  vinculos: number;
  semTeste: number;
  orfaos: number;
  erros: number;
  resultados: { escopo: 'parcial' | 'integral' | 'indefinido'; selecao: string | null; itens: number } | null;
  porLote: Record<
    string,
    {
      entradas: number;
      cenarios: number;
      comTeste: number;
      comTesteParcial: number;
      coberturaParcial: number;
      homologacaoPendente: number;
      vinculos: number;
    }
  >;
  porTela: Record<string, number>;
}

export interface FalhaColeta {
  selecao: string;
  codigo: string | number;
  diagnostico: string;
}

export interface ResultadoAnalise {
  erros: ErroMatriz[];
  lacunas: LacunaMatriz[];
  modoDescoberta: string;
  descobertaReal: boolean;
  resumo: ResumoMatriz;
}

export function analisarMatriz(entrada: unknown): ResultadoAnalise;

export function montarEntrada(opcoes: {
  raiz: string;
  matriz: unknown;
  testesDescobertos?: unknown;
  resultados?: unknown;
  falhasColeta?: FalhaColeta[] | null;
}): Record<string, unknown>;

export function analisarListagem(texto: string): Array<{ arquivo: string; titulo: string; tituloCompleto: string }>;

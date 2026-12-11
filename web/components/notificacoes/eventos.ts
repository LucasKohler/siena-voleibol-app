// Sincronização leve do indicador do sino depois de uma leitura em A21. A
// navegação de volta já remonta a tela e relê a contagem; o evento e a chave
// de armazenamento também atualizam outra aba administrativa aberta, sem
// protocolo de tempo real. A leitura em si continua vindo da API.
export const EVENTO_DE_NOTIFICACOES = 'siena:notificacoes-atualizadas';
export const CHAVE_DE_NOTIFICACOES = 'siena:notificacoes:atualizadas';

export function avisarAtualizacaoDeNotificacoes(): void {
  if (typeof window === 'undefined') {
    return;
  }

  window.dispatchEvent(new Event(EVENTO_DE_NOTIFICACOES));
  try {
    window.localStorage.setItem(CHAVE_DE_NOTIFICACOES, String(Date.now()));
  } catch {
    // O armazenamento é opcional; o evento local já avisa esta aba.
  }
}

// Responde na borda o que não precisa da API. Robôs que varrem a internet pedem
// /api/ o dia inteiro; sem isto, cada um ligaria a API e o banco.

/** Rotas de quem ainda não entrou: login, Google, recuperação e cadastro. */
const SEM_SESSAO = [
  '/api/auth/google/callback',
  '/api/auth/google/start',
  '/api/auth/login',
  '/api/auth/recuperacao',
  '/api/cadastro/acesso',
  '/api/cadastro/categoria',
  '/api/cadastro/categorias',
  '/api/cadastro/dados',
  '/api/cadastro/em-analise',
  '/api/cadastro/rascunho',
  '/api/readyz',
];

export function ehDaApi(caminho: string): boolean {
  return caminho === '/api' || caminho.startsWith('/api/');
}

/** Resposta pronta para o pedido, ou null quando a API precisa atendê-lo. */
export function responderNaBorda(pedido: Request): Response | null {
  const { pathname } = new URL(pedido.url);
  if (pathname === '/api/healthz') {
    return Response.json({ status: 'ok' });
  }
  if (SEM_SESSAO.includes(pathname) || temCookieDaSessao(pedido)) {
    return null;
  }
  // O mesmo corpo da API para sessão ausente.
  return Response.json(
    { error: { code: 'unauthorized', message: 'sessão ausente ou expirada' } },
    { status: 401, headers: { 'Cache-Control': 'no-store' } },
  );
}

function temCookieDaSessao(pedido: Request): boolean {
  return /(?:^|;)\s*siena_sessao=[^;\s]/.test(pedido.headers.get('cookie') ?? '');
}

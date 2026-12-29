/**
 * O valor é fixado na compilação. A da Cloudflare desliga enquanto o clube não
 * tiver as chaves do Google: sem elas, o botão levaria a uma página de erro.
 */
export function loginComGoogleLigado(): boolean {
  return process.env.NEXT_PUBLIC_LOGIN_GOOGLE !== 'desligado';
}

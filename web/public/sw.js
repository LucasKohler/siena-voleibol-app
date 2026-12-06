// Service worker do A.E. Siena Voleibol, escrito à mão (design D9).
// Trocar a VERSAO invalida o cache das versões anteriores no activate.
const VERSAO = '1';
const CACHE = `siena-v${VERSAO}`;
const ESTATICOS = '/_next/static/';
const PAGINA_OFFLINE = '/offline';
const PRECACHE = [
  PAGINA_OFFLINE,
  '/icons/icon-180.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (evento) => {
  evento.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)));
});

self.addEventListener('activate', (evento) => {
  evento.waitUntil(
    caches
      .keys()
      .then((nomes) =>
        Promise.all(nomes.filter((nome) => nome !== CACHE).map((nome) => caches.delete(nome))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (evento) => {
  const { request } = evento;

  // Não-GET, outra origem e API seguem direto para a rede sem passar pelo cache.
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // Navegação: rede primeiro; sem rede, a página offline pré-armazenada.
  if (request.mode === 'navigate') {
    evento.respondWith(
      fetch(request).catch(() =>
        caches.match(PAGINA_OFFLINE).then((resposta) => resposta ?? Response.error()),
      ),
    );
    return;
  }

  // Arquivos do build com hash: cache-first.
  if (url.pathname.startsWith(ESTATICOS)) {
    evento.respondWith(
      caches.match(request).then((cacheada) => {
        if (cacheada) return cacheada;
        return fetch(request).then((resposta) => {
          if (resposta.ok) {
            const copia = resposta.clone();
            evento.waitUntil(caches.open(CACHE).then((cache) => cache.put(request, copia)));
          }
          return resposta;
        });
      }),
    );
  }

  // O resto (incluindo documentos HTML) vai à rede sem gravar.
});

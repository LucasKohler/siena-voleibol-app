// Service worker do A.E. Siena Voleibol, escrito à mão (design D9).
// Trocar a VERSAO invalida o cache das versões anteriores no activate.
const VERSAO = '2';
const CACHE = `siena-v${VERSAO}`;
const ESTATICOS = '/_next/static/';
const PAGINA_OFFLINE = '/offline';
const PRECACHE = [
  PAGINA_OFFLINE,
  '/icons/icon-180.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

// Resolve o valor de um atributo ou de um url(...) e devolve só o caminho
// estático de mesma origem, que é o que o cache guarda.
function caminhoEstatico(valor, base) {
  const url = new URL(valor, base);
  if (url.origin !== self.location.origin) return undefined;
  if (!url.pathname.startsWith(ESTATICOS)) return undefined;
  return url.pathname;
}

function extrairEstaticos(conteudo, padrao, base) {
  const urls = new Set();
  let encontrado;
  while ((encontrado = padrao.exec(conteudo))) {
    const caminho = caminhoEstatico(encontrado[1].trim(), base);
    if (caminho) urls.add(caminho);
  }
  return [...urls];
}

function extrairEstaticosDoHtml(html) {
  return extrairEstaticos(html, /(?:src|href)\s*=\s*["']([^"']+)["']/g, self.location.origin);
}

// O Next escreve url(../media/...) relativo ao próprio CSS.
function extrairEstaticosDoCss(css, urlDoCss) {
  return extrairEstaticos(css, /url\(\s*["']?([^"')]+)["']?\s*\)/g, new URL(urlDoCss, self.location.origin));
}

self.addEventListener('install', (evento) => {
  evento.waitUntil(
    caches.open(CACHE).then(async (cache) => {
      await cache.addAll(PRECACHE);

      // O HTML de /offline referencia o JS e o CSS da própria página; sem rede,
      // eles também precisam estar no cache para a página hidratar.
      const html = await cache.match(PAGINA_OFFLINE);
      if (!html) return;
      const estaticos = extrairEstaticosDoHtml(await html.text());
      await cache.addAll(estaticos);

      // O CSS referencia as fontes .woff2 e as imagens; guarda também.
      const midias = new Set();
      for (const url of estaticos) {
        if (!url.endsWith('.css')) continue;
        const css = await cache.match(url);
        if (!css) continue;
        for (const midia of extrairEstaticosDoCss(await css.text(), url)) midias.add(midia);
      }
      await cache.addAll([...midias]);
    }),
  );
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

  // Ícones pré-armazenados: cache-first; sem cópia no cache, rede.
  if (url.pathname.startsWith('/icons/')) {
    evento.respondWith(caches.match(request).then((cacheada) => cacheada ?? fetch(request)));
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

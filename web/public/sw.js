// Service worker do A.E. Siena Voleibol, escrito à mão (design D9).
// Trocar a VERSAO invalida o cache das versões anteriores no activate.
const VERSAO = '3';
const CACHE = `siena-v${VERSAO}`;
const ESTATICOS = '/_next/static/';
const PAGINA_OFFLINE = '/offline';
const PRECACHE = [
  PAGINA_OFFLINE,
  '/icons/icon-180.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];
const ICONE = '/icons/icon-192.png';
const INICIO = '/inicio';
const TREINO = '/treino';
const CONVOCACOES = '/convocacoes';
const COBRANCAS = '/cobrancas';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// O payload do push é dado externo e só traz type e o ID da origem
// (training_id ou league_stage_id). O texto é mínimo e o destino é montado
// aqui, nunca copiado do payload (D3).
const LEMBRETES = {
  training_reminder_24h: {
    titulo: 'Treino amanhã',
    corpo: 'Confirme sua presença no treino de amanhã.',
  },
  training_reminder_5h: {
    titulo: 'Treino em 5 horas',
    corpo: 'Confirme sua presença antes do treino.',
  },
  training_reminder_manual: {
    titulo: 'Lembrete de treino',
    corpo: 'Seu professor enviou um lembrete do treino.',
  },
};
const AVISO_PADRAO = {
  titulo: 'A.E. Siena Voleibol',
  corpo: 'Você tem uma nova notificação.',
  tag: 'aviso',
  destino: INICIO,
};
// A cobrança reaproveita a mesma tag (uma única notificação na bandeja,
// sempre genérica e sem ID/valor do payload), mas com renotify: cada
// nova cobrança volta a alertar em vez de trocar a bandeja em silêncio.
const COBRANCA = {
  titulo: 'Nova cobrança',
  corpo: 'Você tem uma nova cobrança. Toque para ver os detalhes.',
  tag: 'charge_created',
  renotify: true,
  destino: COBRANCAS,
};
const APROVACAO = {
  titulo: 'Cadastro aprovado',
  corpo: 'Seu cadastro foi aprovado. Toque para começar.',
  tag: 'registration_approved',
  destino: INICIO,
};
const LIGA = {
  league_stage_opened: {
    titulo: 'Nova etapa de liga',
    corpo: 'Uma nova etapa foi aberta. Veja em Convocações.',
  },
  league_stage_updated: {
    titulo: 'Etapa de liga atualizada',
    corpo: 'Data, horário ou local de uma etapa foram alterados.',
  },
  league_stage_cancelled: {
    titulo: 'Etapa de liga cancelada',
    corpo: 'Uma etapa foi cancelada. Veja em Convocações.',
  },
  callup_published: {
    titulo: 'Convocação publicada',
    corpo: 'A lista de convocados foi publicada. Confira em Convocações.',
  },
};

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

// Lê somente o JSON do push. Ausente, ilegível ou de outro formato vira um
// aviso genérico, sem interromper a exibição.
function lerPayload(dados) {
  if (!dados) return {};
  let texto;
  try {
    texto = dados.text();
  } catch {
    return {};
  }
  if (typeof texto !== 'string' || texto === '') return {};
  try {
    const payload = JSON.parse(texto);
    if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return {};
    return payload;
  } catch {
    return {};
  }
}

// Resolve o tipo conhecido e a rota interna correspondente. Um training_id
// ou um league_stage_id que não seja UUID não vira destino: o aviso abre a
// tela correspondente sem seleção, em vez de aceitar qualquer URL ou
// caminho externo. O destino é montado aqui a partir do UUID validado,
// nunca copiado do payload.
function resolverAviso(payload) {
  const tipo = typeof payload.type === 'string' ? payload.type : '';

  if (tipo === 'registration_approved') return APROVACAO;
  if (Object.prototype.hasOwnProperty.call(LIGA, tipo)) {
    const etapaId = typeof payload.league_stage_id === 'string' ? payload.league_stage_id.toLowerCase() : '';
    if (!UUID.test(etapaId)) {
      return { ...LIGA[tipo], tag: tipo, destino: CONVOCACOES };
    }
    return { ...LIGA[tipo], tag: `${tipo}:${etapaId}`, destino: `${CONVOCACOES}?etapa=${etapaId}` };
  }
  // Só charge_created abre /cobrancas, sem query nem ID no destino: o payload
  // carrega apenas o tipo genérico, nunca valor, vencimento ou comprovante.
  if (tipo === 'charge_created') return COBRANCA;
  if (!Object.prototype.hasOwnProperty.call(LEMBRETES, tipo)) return AVISO_PADRAO;

  const id = typeof payload.training_id === 'string' ? payload.training_id.toLowerCase() : '';
  if (!UUID.test(id)) {
    return { ...LEMBRETES[tipo], tag: tipo, destino: TREINO };
  }
  return { ...LEMBRETES[tipo], tag: `${tipo}:${id}`, destino: `${TREINO}?treino=${id}` };
}

// Revalida o destino guardado na notificação antes de abrir qualquer janela.
// Aceita as rotas internas de início, treino, convocações e a lista de cobranças.
// Normaliza os destinos válidos e envia os demais à Home.
function destinoPermitido(valor) {
  if (typeof valor !== 'string' || valor === '') return INICIO;

  let url;
  try {
    url = new URL(valor, self.location.origin);
  } catch {
    return INICIO;
  }
  if (url.origin !== self.location.origin) return INICIO;
  if (url.pathname === INICIO) return INICIO;
  if (url.pathname === CONVOCACOES) {
    if (url.search === '') return CONVOCACOES;
    const etapas = url.searchParams.getAll('etapa');
    if (etapas.length !== 1 || !UUID.test(etapas[0])) return INICIO;
    return `${CONVOCACOES}?etapa=${etapas[0].toLowerCase()}`;
  }
  if (url.pathname === COBRANCAS) {
    // O destino de cobrança é a lista exata, sem query: qualquer parâmetro
    // adulterado na notificação cai na Home em vez de virar deep link.
    return url.search === '' ? COBRANCAS : INICIO;
  }
  if (url.pathname !== TREINO) return INICIO;
  if (url.search === '') return TREINO;

  const ids = url.searchParams.getAll('treino');
  if (ids.length !== 1 || !UUID.test(ids[0])) return INICIO;
  return `${TREINO}?treino=${ids[0].toLowerCase()}`;
}

// Normaliza o caminho de uma URL interna para comparar janela e destino:
// sem barra final e sem hash, preservando a query.
function caminhoNormalizado(url) {
  const caminho = url.pathname.replace(/\/+$/, '') || '/';
  return `${caminho}${url.search}`;
}

// Foca a primeira janela já no destino e navega uma janela em outra rota.
// Focar sem navegar perderia o deep link, então uma janela que não pode ser
// navegada (sem WindowClient.navigate ou com falha) é ignorada; sem nenhuma
// janela elegível, o destino interno é aberto em uma nova.
async function abrirNoDestino(destino) {
  const url = new URL(destino, self.location.origin);
  const alvo = caminhoNormalizado(url);

  let janelas = [];
  try {
    janelas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  } catch {
    janelas = [];
  }

  for (const janela of janelas) {
    let urlDaJanela;
    try {
      urlDaJanela = new URL(janela.url);
    } catch {
      continue;
    }
    if (urlDaJanela.origin !== self.location.origin) continue;

    // Já está no destino: trazer para frente basta.
    if (caminhoNormalizado(urlDaJanela) === alvo) {
      try {
        if (typeof janela.focus === 'function') await janela.focus();
      } catch {
        // A janela fechou no meio do caminho; tenta a próxima.
        continue;
      }
      return;
    }

    // Em outra rota, só foca depois de uma navegação bem-sucedida.
    if (typeof janela.navigate !== 'function') continue;
    let navegada;
    try {
      navegada = await janela.navigate(url.href);
    } catch {
      continue;
    }
    if (navegada === null) continue;
    try {
      if (typeof janela.focus === 'function') await janela.focus();
    } catch {
      // A navegação já aconteceu; o foco é melhor esforço.
    }
    return;
  }

  await self.clients.openWindow(url.href);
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

self.addEventListener('push', (evento) => {
  const aviso = resolverAviso(lerPayload(evento.data));
  evento.waitUntil(
    self.registration.showNotification(aviso.titulo, {
      body: aviso.corpo,
      icon: ICONE,
      lang: 'pt-BR',
      tag: aviso.tag,
      // Só a cobrança pede renotify (com a tag acima); os demais avisos
      // seguem sem a opção, como antes.
      ...(aviso.renotify ? { renotify: true } : {}),
      data: { destino: aviso.destino },
    }),
  );
});

self.addEventListener('notificationclick', (evento) => {
  evento.notification.close();
  const dados = evento.notification.data;
  evento.waitUntil(abrirNoDestino(destinoPermitido(dados && dados.destino)));
});

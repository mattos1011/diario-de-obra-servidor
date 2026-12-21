/* ============================================================
   Diário de Obra · sw.js
   Guarda os arquivos do aplicativo no aparelho para ele abrir
   rápido e funcionar sem internet. Só cuida dos arquivos do site:
   os endereços /api (o servidor) passam direto, sem cache.
   Para forçar uma atualização nos aparelhos, troque o número da VERSAO.
   ============================================================ */
const VERSAO = 'diario-obra-servidor-26';
const CACHE = `app-${VERSAO}`;

const ARQUIVOS_BASE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/css/base.css',
  './assets/css/app.css',
  './assets/js/app.js',
  './assets/js/armazem.js',
  './assets/js/efetivo.js',
  './assets/js/efetivo-pdf.js',
  './assets/js/pdf.js',
  './assets/js/regras.js',
  './assets/js/servidor.js',
  './assets/js/util.js',
  './assets/fontes/fira-sans-400.woff',
  './assets/fontes/fira-sans-500.woff',
  './assets/fontes/fira-sans-600.woff',
  './assets/fontes/fira-sans-700.woff',
  './icones/favicon.svg',
  './icones/icone-192.png',
  './icones/icone-512.png',
  './icones/icone-maskable-512.png',
  './icones/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(ARQUIVOS_BASE); // tudo ou nada: uma versão incompleta não substitui a anterior
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const nomes = await caches.keys();
    await Promise.all(nomes.filter(n => n !== CACHE).map(n => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'ATUALIZAR') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // ex.: viacep.com.br — sempre direto na rede
  if (url.pathname.startsWith('/api/')) return;     // servidor: sempre direto na rede, nunca do cache
  if (url.pathname.endsWith('/painel.html') || url.pathname.endsWith('/painel')) return; // painel: sempre a versão nova

  // Navegação (abrir o aplicativo): serve o app-shell do cache e atualiza por trás.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const rede = await fetch(req);
        const cache = await caches.open(CACHE);
        cache.put('./index.html', rede.clone());
        return rede;
      } catch {
        const cache = await caches.open(CACHE);
        return (await cache.match('./index.html')) || Response.error();
      }
    })());
    return;
  }

  // Demais arquivos do próprio site: cache primeiro, com atualização silenciosa por trás.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const emCache = await cache.match(req);
    const rede = fetch(req).then(resp => { if (resp.ok) cache.put(req, resp.clone()); return resp; }).catch(() => null);
    return emCache || (await rede) || Response.error();
  })());
});

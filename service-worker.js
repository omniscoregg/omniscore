// ============================================================
//  service-worker.js — Omniscore PWA (v1)
//
//  Règles volontairement prudentes :
//  - Seules les requêtes GET vers le domaine du site sont traitées.
//    Tout le reste (Firebase, Workers Cloudflare, PandaScore, CDN,
//    reCAPTCHA, analytics…) passe directement au réseau, sans cache :
//    on ne sert jamais de vieux scores ni de vieilles données.
//  - HTML, JS, CSS, JSON : réseau d'abord, le cache ne sert que hors ligne.
//    Une mise en ligne sur Cloudflare Pages est donc visible tout de suite.
//  - Images de /assets/ : cache d'abord (elles changent rarement).
//
//  Pour forcer le nettoyage des caches, augmenter CACHE_VERSION.
// ============================================================

const CACHE_VERSION = 'omniscore-v1';

const PRECACHE = [
  '/',
  '/style.css',
  '/manifest.json',
  '/api.js', '/i18n.js', '/firebase.js', '/ranks.js', '/predictions.js',
  '/match-detail.js', '/favorites.js', '/team-detail.js', '/profile.js',
  '/leagues.js', '/landing.js', '/home.js', '/blog.js', '/esport-info.js',
  '/champions.js', '/seasons.js', '/notifications.js', '/tournaments.js',
  '/share.js', '/app.js', '/pwa.js',
  '/assets/brand/site/logo.png',
  '/assets/brand/site/logo-440.png',
  '/assets/brand/pwa/icon-192.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    // Un fichier manquant ne doit pas faire échouer toute l'installation.
    await Promise.all(PRECACHE.map(url =>
      cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
    ));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== CACHE_VERSION).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

function isCacheable(response) {
  return response && response.ok && response.type === 'basic' && !response.redirected;
}

async function networkFirst(request, fallbackUrl) {
  const cache = await caches.open(CACHE_VERSION);
  try {
    const response = await fetch(request);
    if (isCacheable(response)) cache.put(fallbackUrl || request, response.clone());
    return response;
  } catch (err) {
    const cached = await cache.match(fallbackUrl || request, { ignoreSearch: !!fallbackUrl });
    if (cached) return cached;
    throw err;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (isCacheable(response)) cache.put(request, response.clone());
  return response;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // Firebase, Workers, CDN… : jamais touchés

  // Application monopage : toute navigation retombe sur la page d'accueil hors ligne.
  if (request.mode === 'navigate') {
    event.respondWith(networkFirst(request, '/'));
    return;
  }

  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(request));
    return;
  }

  if (/\.(js|css|json|html)$/.test(url.pathname)) {
    event.respondWith(networkFirst(request));
  }
  // Tout le reste : comportement normal du navigateur.
});

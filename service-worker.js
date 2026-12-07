// Service worker Volako — mode hors ligne.
// - Page (index.html) : réseau d'abord (avec délai max), cache en secours.
// - Bibliothèques externes (Firebase, Chart.js, polices) : mises en cache une fois, puis servies hors ligne.
// - Appels Firebase (Firestore, Auth) : jamais interceptés (le SDK gère son propre cache).

const CACHE_NAME = "volako-shell-v3"; // changer ce nom force un cache neuf
const NETWORK_TIMEOUT_MS = 3500;       // réseau trop lent => on sert la copie en cache

const APP_SHELL = [
  "./",
  "./index.html",
  "./manifest.json",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-512-maskable.png"
];

// Doivent correspondre EXACTEMENT aux <script src> de index.html
const CDN_LIBS = [
  "https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js",
  "https://cdn.jsdelivr.net/npm/firebase@10.12.2/firebase-app-compat.js",
  "https://cdn.jsdelivr.net/npm/firebase@10.12.2/firebase-auth-compat.js",
  "https://cdn.jsdelivr.net/npm/firebase@10.12.2/firebase-firestore-compat.js"
];

const FONT_CSS = "https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,600;9..144,700&family=IBM+Plex+Sans:wght@400;500;600&display=swap";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Fichiers de l'app : un échec ici annule l'installation (ils doivent exister)
    await cache.addAll(APP_SHELL);
    // Bibliothèques externes : en mode CORS pour obtenir une réponse réellement utilisable.
    await Promise.allSettled(
      [...CDN_LIBS, FONT_CSS].map(async (url) => {
        const res = await fetch(url, { mode: "cors" });
        if (res.ok) await cache.put(url, res);
      })
    );
  })());
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

function isFirebaseApi(url) {
  const h = url.hostname;
  return (
    h.endsWith("firestore.googleapis.com") ||
    h.endsWith("identitytoolkit.googleapis.com") ||
    h.endsWith("securetoken.googleapis.com") ||
    h.endsWith("firebaseio.com") ||
    h.endsWith("firebaseapp.com") ||
    h === "www.googleapis.com" ||
    h === "apis.google.com"
  );
}

function isStaticExternal(url) {
  return (
    url.hostname === "cdn.jsdelivr.net" ||
    url.hostname === "cdnjs.cloudflare.com" ||
    url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com"
  );
}

function fetchWithTimeout(req, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    fetch(req).then(
      (r) => { clearTimeout(t); resolve(r); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (isFirebaseApi(url)) return; // réseau direct

  // Page HTML : réseau d'abord (version à jour), cache si hors ligne ou trop lent.
  const isPage = req.mode === "navigate" || url.pathname.endsWith("index.html");
  if (isPage) {
    event.respondWith((async () => {
      try {
        const res = await fetchWithTimeout(req, NETWORK_TIMEOUT_MS);
        const clone = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put("./index.html", clone));
        return res;
      } catch (e) {
        const cache = await caches.open(CACHE_NAME);
        return (
          (await cache.match("./index.html")) ||
          (await cache.match("./")) ||
          Response.error()
        );
      }
    })());
    return;
  }

  // Bibliothèques et polices externes : cache d'abord. S'il manque, on le récupère
  // en mode CORS (réponse utilisable) puis on le garde.
  if (isStaticExternal(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req.url);
      if (cached) return cached;
      try {
        const res = await fetch(req.url, { mode: "cors" });
        if (res.ok) cache.put(req.url, res.clone());
        return res;
      } catch (e) {
        return Response.error();
      }
    })());
    return;
  }

  // Fichiers du site (icônes, manifeste…) : cache d'abord, mise à jour en arrière-plan.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(req, { ignoreSearch: true });
    const network = fetch(req).then((res) => {
      if (res.ok) cache.put(req, res.clone());
      return res;
    }).catch(() => cached);
    return cached || network;
  })());
});

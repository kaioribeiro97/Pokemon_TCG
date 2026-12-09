const CACHE = "tcg-v12"; // troque (tcg-v8...) para forçar atualização do app
const SHELL = ["./", "index.html", "tw.css", "style.css", "script.js", "manifest.webmanifest", "icon-192.png", "icon-512.png", "data/index.json"];
// pokedex.json (~1 MB) NÃO entra no SHELL: só é baixado quando a aba Pokédex abre e, daí em diante, vem do cache.
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => clients.claim())));

// Estratégias:
//  • Arquivos do app (html, css, js, ícones) e do Firebase SDK: CACHE PRIMEIRO e atualiza em segundo plano.
//    O app abre na hora, mesmo com 4G ruim; a versão nova vale a partir da próxima abertura.
//  • data/*.json (lista de coleções e cartas): REDE PRIMEIRO, mas desiste em 2,5 s e usa o cache.
//  • Imagens e fontes de outros sites: cache primeiro e atualiza em segundo plano.
self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url), h = u.hostname;
  if (!/^https?:$/.test(u.protocol) || r.method !== "GET") return;
  // APIs do Firebase (login, banco) nunca passam pelo cache; o SDK em si (gstatic) pode
  if (h.endsWith("googleapis.com") && !h.startsWith("fonts.")) return;
  if (h.includes("firestore") || h.includes("identitytoolkit") || h.includes("securetoken")) return;

  const mesmoSite = u.origin === location.origin;
  const dados = mesmoSite && u.pathname.includes("/data/");

  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(r, { ignoreSearch: mesmoSite && !dados });
    const net = fetch(r).then(res => { if (res.ok || res.type === "opaque") c.put(r, res.clone()).catch(() => {}); return res; });

    if (dados) {
      const timeout = new Promise(res => setTimeout(() => res(null), 2500));
      const fresh = await Promise.race([net.catch(() => null), hit ? timeout : new Promise(() => {})]);
      return fresh || hit || net;
    }
    // Resposta "opaca" (imagem de outro site) não dá para verificar: pode ser um erro guardado. Só serve de reserva offline.
    if (hit && (mesmoSite || hit.type !== "opaque")) { e.waitUntil(net.catch(() => {})); return hit; }
    return net.catch(() => hit || Response.error());
  }));
});

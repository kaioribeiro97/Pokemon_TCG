const CACHE = "tcg-v6"; // troque (tcg-v5...) para forçar atualização do app
const SHELL = ["./", "index.html", "tw.css", "style.css", "script.js", "manifest.webmanifest", "icon-192.png", "icon-512.png"];
// pokedex.json (~1 MB) NÃO entra no SHELL: só é baixado quando a aba Pokédex abre e, daí em diante, vem do cache.
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => clients.claim())));
// Arquivos do próprio site: rede primeiro (sempre atualizado), cache só se estiver offline.
// Recursos externos (imagens, fontes): cache primeiro e atualiza em segundo plano.
self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url), h = u.hostname;
  if (!/^https?:$/.test(u.protocol) || r.method !== "GET" || h.endsWith("googleapis.com") || h.includes("firestore") || h.includes("identitytoolkit")) return;
  const mesmoSite = u.origin === location.origin;
  // Dados estáticos grandes: cache primeiro e atualiza em segundo plano (não rebaixa 1 MB a cada abertura)
  const estatico = mesmoSite && u.pathname.endsWith("/pokedex.json");
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(r);
    const net = fetch(r).then(res => { if (res.ok || res.type === "opaque") c.put(r, res.clone()).catch(() => {}); return res; }).catch(() => hit);
    // Resposta "opaca" (imagem de outro site) não dá para verificar: pode ser um erro guardado. Só serve de reserva offline.
    return mesmoSite && !estatico ? net.then(res => res || hit) : (hit && hit.type !== "opaque" ? hit : net.then(res => res || hit));
  }));
});
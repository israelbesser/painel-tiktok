/* Deixa o app instalável e faz ele abrir mesmo sem sinal (mostra a última leitura; gravar pede internet).
   Sempre tenta a rede primeiro: versão nova no ar aparece no próximo abrir, sem limpar nada.
   Só guarda os arquivos do próprio app; nada do Supabase passa por aqui. */
const CACHE = "tarefas-v1";
const CASCA = ["./", "app.css?v=1", "app.js?v=1", "config.js", "vendor/supabase.js", "manifest.webmanifest",
               "icones/favicon.png", "icones/icone-192.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CASCA)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET" || new URL(r.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(r).then(resp => {
      if (resp.ok) { const copia = resp.clone(); caches.open(CACHE).then(c => c.put(r, copia)).catch(() => {}); }
      return resp;
    }).catch(() => caches.match(r).then(m => m || (r.mode === "navigate" ? caches.match("./") : Response.error())))
  );
});

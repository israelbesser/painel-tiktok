/* App de tarefas do Israel. A página só fala com o Supabase: login + funções public.tarefas_* (skill `tarefas`).
   Um código, dois desenhos (celular e PC, decididos pelo CSS). Nada de dado nem de chave secreta aqui. */
"use strict";

const CFG = window.TAREFAS_CONFIG;
const sb = CFG && window.supabase ? window.supabase.createClient(CFG.url, CFG.chave,
  { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } }) : null;

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const semAcento = s => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const d2 = n => String(n).padStart(2, "0");
const iso = d => `${d.getFullYear()}-${d2(d.getMonth() + 1)}-${d2(d.getDate())}`;
const hoje = () => iso(new Date());
const maisDias = (n, base) => { const d = new Date((base || hoje()) + "T12:00"); d.setDate(d.getDate() + n); return iso(d); };
const diasEntre = (a, b) => Math.round((new Date(b + "T12:00") - new Date(a + "T12:00")) / 864e5);
const diaDe = ts => ts ? iso(new Date(ts)) : null;
const dataCurta = s => !s ? "" : `${s.slice(8, 10)}/${s.slice(5, 7)}` + (s.slice(0, 4) !== hoje().slice(0, 4) ? "/" + s.slice(2, 4) : "");
const horaCurta = ts => { const d = new Date(ts); return `${d2(d.getDate())}/${d2(d.getMonth() + 1)} ${d2(d.getHours())}:${d2(d.getMinutes())}`; };
const pl = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const haDias = dia => { const n = diasEntre(dia, hoje()); return n <= 0 ? "hoje" : n === 1 ? "ontem" : `há ${n} dias`; };
const celular = () => matchMedia("(max-width: 859px)").matches;
const corta = (s, n = 140) => { s = String(s || "").trim().replace(/\s+/g, " "); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

const ESTADO = { aberta: "Aberta", code_fazendo: "Code fazendo", esperando_israel: "Esperando por mim", feita: "Feita",
                 ativo: "Ativo", pausado: "Pausado", encerrado: "Encerrado" };
const REP = { diaria: "todo dia", uteis: "dias úteis", semanal: "toda semana", mensal: "todo mês" };
const TIPO = { tarefa: "Tarefa", projeto: "Projeto", olho: "De olho" };
const CAMPO = { titulo: "título", obs: "observação", data: "data", repeticao: "repetição", projeto_id: "projeto", onde_parou: "onde parou",
                proximo_passo: "próximo passo", com_quem: "com quem", mudou: "o que mudou", mudou_em: "data da mudança", rever_em: "data de rever",
                resultado: "resultado", arquivo: "arquivo", esperando: "o que espera de você", movimento_em: "último movimento" };
const ABAS = { hoje: "Hoje", tarefas: "Tarefas", projetos: "Projetos", olho: "De olho", mais: "Mais" };
const PARADO = 7;                                      // dias sem movimento para o projeto subir como "parado"

const S = { itens: new Map(), hist: [], pronto: false, aba: "hoje", tela: null, histModo: "feitas", busca: "", aberto: null, sel: null,
            tipoNovo: "tarefa", dataNova: "", ultimoHist: null, anexos: new Map(), fila: [], novos: new Set(), pilha: [], ignoraPop: 0, email: "" };

/* ------------------------------------------------------------------ entrada e saída */
function mostrarLogin(msg) {
  $("#app").hidden = true; $("#login").hidden = false;
  $("#login-erro").textContent = msg || (sb ? "" : "O app não achou a configuração do banco (config.js).");
}

function traduz(e) {
  const m = String((e && (e.message || e.error_description)) || e || "");
  if (/Invalid login credentials/i.test(m)) return "E-mail ou senha errados.";
  if (/sem acesso/i.test(m)) return "Esta conta não tem acesso ao app de tarefas.";
  if (/Failed to fetch|NetworkError|Load failed|network/i.test(m)) return "Sem conexão com o banco: não gravou. Tente de novo.";
  if (/JWT|token is expired|not authenticated|permission denied/i.test(m)) return "A entrada venceu. Entre de novo.";
  if (/Email not confirmed/i.test(m)) return "Este e-mail ainda não foi confirmado.";
  if (/should be different/i.test(m)) return "A senha nova tem de ser diferente da atual.";
  return m || "Não deu certo.";
}

$("#login").addEventListener("submit", async e => {
  e.preventDefault();
  if (!sb) return mostrarLogin();
  const bt = $("#login button"); bt.disabled = true; $("#login-erro").textContent = "";
  const { error } = await sb.auth.signInWithPassword({ email: $("#login-email").value.trim(), password: $("#login-senha").value });
  bt.disabled = false;
  if (error) return mostrarLogin(traduz(error));
  $("#login-senha").value = "";
  entrar();
});

async function sair(msg) {
  try { localStorage.removeItem("tarefas_cache"); } catch (e) {}
  geracao++; clearTimeout(religar);
  if (canal) { try { sb.removeChannel(canal); } catch (e) {} canal = null; }
  try { await sb.auth.signOut({ scope: "local" }); } catch (e) {}
  S.itens = new Map(); S.hist = []; S.pronto = false; S.aberto = null;
  $("#detalhe").hidden = true;
  mostrarLogin(msg);
}

async function entrar() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return mostrarLogin();
  S.email = session.user.email || "";
  $("#login").hidden = true; $("#app").hidden = false;
  try {                                                  // pinta na hora com a última leitura; o banco confirma em seguida
    const c = JSON.parse(localStorage.getItem("tarefas_cache") || "null");
    if (c && c.email === S.email) aplicar(c.dados, true);
  } catch (e) {}
  await carregar();
  ligarAoVivo();
}

/* ------------------------------------------------------------------ ler do banco e escutar mudanças */
let carregando = null, deNovo = false, relogio = null, canal = null, pendentes = 0;

function aplicar(dados, doCache) {
  if (!dados) return;
  S.itens = new Map(dados.itens.map(i => [i.id, i]));
  S.hist = dados.historico || [];
  S.anexos = new Map();
  for (const x of dados.anexos || []) { if (!S.anexos.has(x.item_id)) S.anexos.set(x.item_id, []); S.anexos.get(x.item_id).push(x); }
  S.pronto = true;
  if (!doCache) { try { localStorage.setItem("tarefas_cache", JSON.stringify({ email: S.email, dados })); } catch (e) {} }
  render();
}

function carregar() {
  if (carregando) { deNovo = true; return carregando; }
  carregando = (async () => {
    const { data, error } = await sb.rpc("tarefas_dados");
    if (error) {
      if (/sem acesso/i.test(error.message)) return sair(traduz(error));
      if (/JWT|expired|permission denied/i.test(error.message)) {
        const { data: s } = await sb.auth.refreshSession();
        if (!s || !s.session) return sair("A entrada venceu. Entre de novo.");
        deNovo = true; return;
      }
      aviso("Sem conexão com o banco. Mostrando a última leitura; o que você mudar agora pode não gravar.");
      return;
    }
    aviso("");
    if (pendentes > 0) { deNovo = true; return; }       // tem gravação no meio do caminho: lê de novo quando ela voltar
    aplicar(data);
  })().finally(() => { carregando = null; if (deNovo) { deNovo = false; agendar(200); } });
  return carregando;
}
function agendar(ms = 150) { clearTimeout(relogio); relogio = setTimeout(carregar, ms); }
function aviso(t) { const el = $("#aviso"); el.hidden = !t; el.textContent = t; }
function vivo(sim) { $("#vivo").classList.toggle("on", !!sim); $("#vivo").title = sim ? "ao vivo: o que muda em outra tela aparece aqui" : "religando ao banco…"; }

let geracao = 0, religar = null, tentativas = 0;
async function ligarAoVivo() {
  const minha = ++geracao;
  clearTimeout(religar);
  if (canal) { const velho = canal; canal = null; try { await sb.removeChannel(velho); } catch (e) {} }
  const { data: { session } } = await sb.auth.getSession();
  if (!session || minha !== geracao) return;
  try { await sb.realtime.setAuth(session.access_token); } catch (e) {}
  canal = sb.channel("tarefas", { config: { private: true } });
  canal.on("broadcast", { event: "mudou" }, () => agendar(120))
       .subscribe(st => {
         if (minha !== geracao) return;
         vivo(st === "SUBSCRIBED");
         if (st === "SUBSCRIBED") { tentativas = 0; agendar(0); }
         else if (st === "CHANNEL_ERROR" || st === "TIMED_OUT" || st === "CLOSED")       // caiu ou o serviço estava dormindo: tenta de novo
           religar = setTimeout(ligarAoVivo, Math.min(60000, 3000 * 2 ** tentativas++));
       });
}
if (sb) sb.auth.onAuthStateChange((ev, sess) => setTimeout(() => {
  if (ev === "SIGNED_OUT" && !$("#app").hidden) mostrarLogin();
  if (ev === "TOKEN_REFRESHED" && sess) { try { sb.realtime.setAuth(sess.access_token); } catch (e) {} }
}, 0));
const aoVivo = () => $("#vivo").classList.contains("on");
document.addEventListener("visibilitychange", () => { if (!document.hidden && S.pronto) { agendar(0); if (!aoVivo()) ligarAoVivo(); } });
addEventListener("online", () => S.pronto && agendar(0));
addEventListener("focus", () => S.pronto && agendar(300));
let batida = 0;                                        // rede de segurança: relê de 1 em 1 min; sem o aviso ao vivo, de 20 em 20 s
setInterval(() => { if (document.hidden || !S.pronto) return; if (aoVivo() && ++batida % 3) return; carregar(); }, 20000);

/* ------------------------------------------------------------------ gravar (com desfazer) */
async function gravar(nome, args, o = {}) {
  pendentes++;
  const volta = o.otimista ? o.otimista() : null;
  render();
  let r;
  try { r = await sb.rpc(nome, args); } catch (e) { r = { error: e }; }
  pendentes--;
  if (r.error) {
    if (volta) volta();
    render();
    toast(traduz(r.error), { erro: true });
    return null;
  }
  const d = r.data || {};
  if (d.item) { if (d.item.apagado_em) S.itens.delete(d.item.id); else S.itens.set(d.item.id, d.item); }
  if (d.anexo) { const l = (S.anexos.get(d.anexo.item_id) || []).filter(x => x.id !== d.anexo.id); S.anexos.set(d.anexo.item_id, [...l, d.anexo]); }
  if (d.anexo_tirado) for (const [k, l] of S.anexos) S.anexos.set(k, l.filter(x => x.id !== d.anexo_tirado));
  if (d.hist) { S.ultimoHist = d.hist; if (o.msg) toast(o.msg, { hist: d.hist }); }
  render();
  agendar(400);
  return d;
}

async function criar(campos, o = {}) {
  const d = await gravar("tarefas_criar", { p: campos }, o);
  if (d && d.item) { S.novos.add(d.item.id); render(); setTimeout(() => S.novos.delete(d.item.id), 2500); }
  return d;
}
function mudar(id, campos, o = {}) {
  const i = S.itens.get(id);
  if (!i) return Promise.resolve(null);
  const local = { ...campos };
  if (campos.estado === "feita") local.feita_em = new Date().toISOString();
  return gravar("tarefas_mudar", { p_id: id, p: campos },
    { ...o, otimista: () => { S.itens.set(id, { ...i, ...local }); return () => S.itens.set(id, i); } });
}
function apagar(id) {
  const i = S.itens.get(id);
  if (!i) return;
  if (S.aberto === id) fecharDetalhe();
  return gravar("tarefas_apagar", { p_id: id }, { msg: `${TIPO[i.tipo]} apagad${i.tipo === "tarefa" ? "a" : "o"}`,
    otimista: () => { S.itens.delete(id); return () => S.itens.set(id, i); } });
}
async function desfazer(hist) {
  if (!hist) return toast("Nada para desfazer.");
  const d = await gravar("tarefas_desfazer", { p_hist: hist });
  if (d) { S.ultimoHist = d.hist; toast("Desfeito", { hist: d.hist, rotulo: "Refazer" }); carregar(); }
}
function marcar(id) {
  const i = S.itens.get(id);
  if (!i || i.tipo !== "tarefa") return;
  if (i.estado === "feita") return mudar(id, { estado: "aberta" }, { msg: "Reaberta" });
  return mudar(id, { estado: "feita" }, { msg: i.repeticao ? `Feita ✓  volta ${REP[i.repeticao]}` : "Feita ✓" });
}

let relogioToast = null;
function toast(texto, o = {}) {
  const el = $("#toast");
  el.className = o.erro ? "erro" : "";
  el.innerHTML = `<span>${esc(texto)}</span>` + (o.hist ? `<button type="button" data-desfaz="${o.hist}">${o.rotulo || "Desfazer"}</button>` : "");
  el.hidden = false;
  clearTimeout(relogioToast);
  relogioToast = setTimeout(() => { el.hidden = true; }, o.erro ? 7000 : 6000);
}
$("#toast").addEventListener("click", e => { const b = e.target.closest("[data-desfaz]"); if (b) { $("#toast").hidden = true; desfazer(Number(b.dataset.desfaz)); } });

/* ------------------------------------------------------------------ anexos: foto e áudio */
const anexosDe = id => S.anexos.get(id) || [];
const ehFoto = x => /^image\//.test(x.tipo), ehAudio = x => /^audio\//.test(x.tipo);
const duracao = s => { s = Math.max(0, Math.round(Number(s) || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const tipoLimpo = t => String(t || "").split(";")[0].trim().toLowerCase();
const agoraCurto = () => new Date().toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", "");
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic", "image/heif": "heif",
              "audio/webm": "webm", "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "audio/mpeg": "mp3", "audio/ogg": "ogg",
              "audio/wav": "wav", "audio/x-wav": "wav", "audio/3gpp": "3gp", "audio/amr": "amr" };
const POR_EXT = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", heif: "image/heif",
                  m4a: "audio/mp4", mp3: "audio/mpeg", ogg: "audio/ogg", opus: "audio/ogg", wav: "audio/wav", webm: "audio/webm", aac: "audio/aac", amr: "audio/amr" };
const LIMITE_ANEXO = 25 * 1024 * 1024;
const resumoAnexos = l => { const f = l.filter(ehFoto).length, a = l.length - f; return [f ? "📷 " + f : "", a ? "🎤 " + a : ""].filter(Boolean).join("  "); };

// O arquivo é privado: a tela pede ao banco um endereço que vale 1 hora e guarda por 50 minutos.
const enderecos = new Map();
function enderecoDe(caminho) {
  const c = enderecos.get(caminho);
  if (c && c.ate > Date.now()) return c.p;
  const p = sb.storage.from("tarefas").createSignedUrl(caminho, 3600).then(r => { if (r.error || !r.data) throw r.error || new Error("sem endereço"); return r.data.signedUrl; });
  enderecos.set(caminho, { p, ate: Date.now() + 50 * 60000 });
  p.catch(() => enderecos.delete(caminho));
  return p;
}
function hidratar(raiz) {
  for (const el of $$("[data-cam]", raiz)) {
    if (el.dataset.pronto === el.dataset.cam) continue;
    el.dataset.pronto = el.dataset.cam;
    enderecoDe(el.dataset.cam).then(u => { el.src = u; }).catch(() => { el.dataset.pronto = ""; el.closest(".foto, .audio").classList.add("falhou"); });
  }
}

async function prepararFoto(arq, tipo) {                // foto de celular vem enorme: reduz para 1600 px antes de enviar
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(tipo) || !self.createImageBitmap) return { blob: arq, tipo };
  try {
    const bmp = await createImageBitmap(arq, { imageOrientation: "from-image" });
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise(r => c.toBlob(r, "image/jpeg", 0.82));
    if (blob && (blob.size < arq.size || !/^image\/(jpeg|png|webp)$/.test(tipo))) return { blob, tipo: "image/jpeg" };
  } catch (e) {}
  return { blob: arq, tipo };
}
async function arquivoParaAnexo(arq) {
  const tipo = tipoLimpo(arq.type) || POR_EXT[(arq.name.split(".").pop() || "").toLowerCase()] || "";
  if (!/^(image|audio)\//.test(tipo)) { toast("Só dá para anexar foto ou áudio.", { erro: true }); return null; }
  const a = tipo.startsWith("image/") ? await prepararFoto(arq, tipo) : { blob: arq, tipo };
  if (a.blob.size > LIMITE_ANEXO) { toast("Arquivo grande demais (o limite é 25 MB).", { erro: true }); return null; }
  return { ...a, nome: tipo.startsWith("image/") ? "Foto de " + agoraCurto() : (arq.name || "Áudio de " + agoraCurto()) };
}

async function anexar(id, a, o = {}) {
  const tipo = tipoLimpo(a.tipo), ext = EXT[tipo] || (tipo.startsWith("image/") ? "jpg" : "m4a");
  const sorte = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(16) + Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2)).replace(/-/g, "").slice(0, 24);
  const caminho = `${id}/${sorte}.${ext}`;
  toast(tipo.startsWith("image/") ? "Enviando a foto…" : "Enviando o áudio…");
  let r;
  try { r = await sb.storage.from("tarefas").upload(caminho, a.blob, { contentType: tipo, upsert: false, cacheControl: "3600" }); } catch (e) { r = { error: e }; }
  if (r.error) { toast("O arquivo não subiu. " + traduz(r.error), { erro: true }); return null; }
  try { enderecos.set(caminho, { p: Promise.resolve(URL.createObjectURL(a.blob)), ate: Date.now() + 50 * 60000 }); } catch (e) {}
  return gravar("tarefas_anexar", { p_id: id, p: { caminho, tipo, nome: a.nome || "", tamanho: a.blob.size, segundos: a.segundos || null } },
    { msg: o.msg || (tipo.startsWith("image/") ? "Foto anexada" : "Áudio anexado") });
}
function tirarAnexo(id) {
  return gravar("tarefas_tirar_anexo", { p_anexo: id }, { msg: "Anexo tirado",
    otimista: () => { const antes = new Map(S.anexos); for (const [k, l] of S.anexos) S.anexos.set(k, l.filter(x => x.id !== id)); return () => { S.anexos = antes; }; } });
}

function htmlAnexos(id) {
  const l = anexosDe(id), fotos = l.filter(ehFoto), audios = l.filter(ehAudio);
  return (fotos.length ? `<div class="fotos">${fotos.map(x => `<span class="foto"><img data-cam="${esc(x.caminho)}" data-ver alt="${esc(x.nome || "foto")}">
      <button type="button" data-tira-anexo="${x.id}" aria-label="Tirar a foto">✕</button></span>`).join("")}</div>` : "")
    + audios.map(x => `<div class="audio"><audio controls preload="none" data-cam="${esc(x.caminho)}"></audio>
      <span class="quando">${x.segundos ? duracao(x.segundos) + " · " : ""}${horaCurta(x.criado_em)}</span>
      <button type="button" data-tira-anexo="${x.id}" aria-label="Tirar o áudio">✕</button></div>`).join("");
}
const htmlBotoesAnexo = destino => `<div class="bts-anexo"><label class="bt-anexo">📷 Foto<input type="file" accept="image/*" multiple hidden data-foto="${destino}"></label>
  <button type="button" class="bt-anexo" data-gravar="${destino}">🎤 Gravar áudio</button><input type="file" accept="audio/*" hidden data-audio="${destino}"></div>`;

// Gravar áudio pelo microfone. Uma gravação por vez; para sozinha em 10 minutos.
let grav = null;
const podeGravar = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && self.MediaRecorder);
async function comecarGravacao(destino) {              // destino: o número do item, ou "novo" (a tarefa que ainda vai nascer)
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { return toast(e && e.name === "NotFoundError" ? "Não achei microfone neste aparelho." : "O navegador não liberou o microfone. Libere e tente de novo.", { erro: true }); }
  if (grav) { stream.getTracks().forEach(t => t.stop()); return; }
  const mime = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find(m => MediaRecorder.isTypeSupported(m));
  let rec;
  try { rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); }
  catch (e) { stream.getTracks().forEach(t => t.stop()); return toast("Este navegador não grava áudio.", { erro: true }); }
  const g = grav = { rec, destino, pedacos: [], t0: Date.now(), relogio: null, descartar: false };
  g.fim = new Promise(pronto => {
    rec.ondataavailable = e => { if (e.data && e.data.size) g.pedacos.push(e.data); };
    rec.onstop = async () => {
      clearInterval(g.relogio); stream.getTracks().forEach(t => t.stop());
      if (grav === g) grav = null;
      const tipo = tipoLimpo(rec.mimeType || mime || "audio/webm"), segundos = (Date.now() - g.t0) / 1000;
      const blob = new Blob(g.pedacos, { type: tipo });
      pintaGravacao();
      if (!g.descartar && blob.size && segundos >= 0.7) {
        const a = { blob, tipo, nome: "Áudio de " + agoraCurto(), segundos };
        if (destino === "novo") { S.fila.push(a); pintaFila(); } else await anexar(destino, a);
      } else if (!g.descartar) toast("Gravação curta demais: não guardei.");
      pronto();
    };
  });
  rec.start(1000);
  g.relogio = setInterval(() => { pintaGravacao(); if (Date.now() - g.t0 > 10 * 60000) pararGravacao(); }, 500);
  pintaGravacao(); pintaFila();
}
async function pararGravacao(descartar) { const g = grav; if (!g) return; g.descartar = !!descartar; try { g.rec.stop(); } catch (e) {} await g.fim; }
function pintaGravacao() {
  for (const b of $$("[data-gravar]")) {
    const meu = !!grav && String(grav.destino) === b.dataset.gravar;
    b.classList.toggle("gravando", meu);
    b.textContent = meu ? `■ Parar  ${duracao((Date.now() - grav.t0) / 1000)}` : "🎤 Gravar áudio";
    b.disabled = !!grav && !meu;
  }
}
function pintaFila() {
  $("#novo-fila").innerHTML = S.fila.map((a, n) => `<span class="et azul">${a.tipo.startsWith("image/") ? "📷 foto" : "🎤 áudio" + (a.segundos ? " " + duracao(a.segundos) : "")}
    <button type="button" data-tira-fila="${n}" aria-label="Tirar">✕</button></span>`).join("");
  $("#novo").classList.toggle("cheio", !!$("#novo-titulo").value || S.fila.length > 0 || !!(grav && grav.destino === "novo"));
}
document.addEventListener("change", async e => {
  const el = e.target;
  if (!el.matches || !el.matches("[data-foto], [data-audio]")) return;
  const destino = el.dataset.foto || el.dataset.audio, arqs = [...el.files];
  el.value = "";
  for (const arq of arqs) {
    const a = await arquivoParaAnexo(arq);
    if (!a) continue;
    if (destino === "novo") { S.fila.push(a); pintaFila(); } else await anexar(Number(destino), a);
  }
});
document.addEventListener("click", e => {
  let b;
  if ((b = e.target.closest("[data-gravar]"))) {
    if (grav) return pararGravacao();
    if (!podeGravar()) { const arq = $("[data-audio]", b.parentElement); return arq && arq.click(); }   // aparelho que não grava na página: escolhe um arquivo
    return comecarGravacao(b.dataset.gravar === "novo" ? "novo" : Number(b.dataset.gravar));
  }
  if ((b = e.target.closest("[data-tira-anexo]"))) return tirarAnexo(Number(b.dataset.tiraAnexo));
  if ((b = e.target.closest("[data-tira-fila]"))) { S.fila.splice(Number(b.dataset.tiraFila), 1); return pintaFila(); }
  if ((b = e.target.closest("img[data-ver]")) && b.src) return abrirCaixa(`<img class="foto-grande" src="${esc(b.src)}" alt="">
    <p style="margin-top:10px;text-align:right"><button type="button" data-fecha-caixa>Fechar</button></p>`);
});

/* ------------------------------------------------------------------ as listas */
const todos = () => [...S.itens.values()];
const projetoParado = p => p.estado === "ativo" && (!p.movimento_em || diasEntre(diaDe(p.movimento_em), hoje()) >= PARADO);
const olhoVence = o => o.estado === "ativo" && o.rever_em && o.rever_em <= hoje();
const emTriagem = () => todos().filter(i => i.triagem);

function grupos() {
  const H = hoje(), t = todos().filter(i => i.tipo === "tarefa");
  const porData = (a, b) => (a.data || "").localeCompare(b.data || "") || a.id - b.id;
  return {
    esperando: t.filter(i => i.estado === "esperando_israel").sort((a, b) => a.id - b.id),
    hoje: t.filter(i => i.estado === "aberta" && i.data && i.data <= H).sort(porData),
    rever: todos().filter(i => i.tipo === "olho" && !i.triagem && olhoVence(i)).sort((a, b) => a.rever_em.localeCompare(b.rever_em)),
    code: t.filter(i => i.estado === "code_fazendo"),
    semData: t.filter(i => i.estado === "aberta" && !i.data).sort((a, b) => a.id - b.id),
    proximas: t.filter(i => i.estado === "aberta" && i.data && i.data > H).sort(porData),
    feitasHoje: t.filter(i => i.estado === "feita" && diaDe(i.feita_em) === H).sort((a, b) => (b.feita_em || "").localeCompare(a.feita_em || "")),
  };
}

function etiquetasTarefa(i) {
  const H = hoje(), et = [];
  if (i.estado === "code_fazendo") et.push(["azul", "Code fazendo"]);
  if (i.estado === "esperando_israel") et.push(["ambar", "esperando por mim"]);
  if (i.estado !== "feita") {
    const atraso = i.data ? diasEntre(i.data, H) : null;
    if (atraso > 0) et.push(["verm", `atrasada ${pl(atraso, "dia", "dias")}`]);
    else if (atraso === 0) et.push(["azul", "hoje"]);
    else if (atraso === -1) et.push(["", "amanhã"]);
    else if (i.data) et.push(["", dataCurta(i.data)]);
    const nasceu = diaDe(i.criado_em), desde = i.data && i.data > nasceu ? i.data : nasceu;
    const aberta = diasEntre(desde, H);
    if (aberta > 0 && !(atraso > 0)) et.push([aberta >= 14 ? "verm" : aberta >= 7 ? "ambar" : "", `aberta há ${pl(aberta, "dia", "dias")}`]);
  } else if (i.feita_em) et.push(["verde", "feita " + horaCurta(i.feita_em)]);
  if (i.repeticao) et.push(["", "↻ " + REP[i.repeticao]]);
  const p = i.projeto_id && S.itens.get(i.projeto_id);
  if (p) et.push(["", "▤ " + corta(p.titulo, 28)]);
  if (anexosDe(i.id).length) et.push(["", resumoAnexos(anexosDe(i.id))]);
  return et;
}
const htmlEt = et => et.length ? `<div class="meta">${et.map(([c, t]) => `<span class="et ${c}">${esc(t)}</span>`).join("")}</div>` : "";
const classes = i => `item${S.sel === i.id ? " sel" : ""}${S.novos.has(i.id) ? " novo" : ""}${i.estado === "feita" ? " feita" : ""}`;

function htmlTarefa(i) {
  let lin = "";
  if (i.estado === "esperando_israel" && i.esperando) lin += `<div class="lin espera"><b>Esperando você:</b> ${esc(i.esperando)}</div>`;
  if (i.estado !== "feita" && i.onde_parou) lin += `<div class="lin"><b>Parou em:</b> ${esc(corta(i.onde_parou, 200))}</div>`;
  if (i.estado !== "feita" && i.proximo_passo) lin += `<div class="lin"><b>Falta:</b> ${esc(corta(i.proximo_passo, 200))}</div>`;
  if (i.estado === "feita" && i.resultado) lin += `<div class="lin"><b>Resultado:</b> ${esc(corta(i.resultado, 220))}${i.arquivo ? " · " + esc(i.arquivo) : ""}</div>`;
  if (i.obs && i.estado !== "feita") lin += `<div class="lin">${esc(corta(i.obs))}</div>`;
  return `<div class="${classes(i)}" data-id="${i.id}" tabindex="-1">
    <button type="button" class="marcar${i.estado === "feita" ? " ok" : ""}" data-marcar="${i.id}" aria-label="${i.estado === "feita" ? "Reabrir" : "Marcar feita"}"></button>
    <div class="corpo"><div class="tit">${esc(i.titulo)}</div>${lin}${htmlEt(etiquetasTarefa(i))}</div></div>`;
}

function htmlProjeto(i) {
  const H = hoje(), et = [];
  if (i.estado === "ativo" && !i.triagem) {
    if (!i.movimento_em) et.push(["verm", "parado: sem data de movimento"]);
    else { const n = diasEntre(diaDe(i.movimento_em), H); if (n >= PARADO) et.push(["verm", `parado há ${pl(n, "dia", "dias")}`]); }
  }
  if (i.estado !== "ativo") et.push(["", ESTADO[i.estado]]);
  if (i.code_sessao) et.push(["azul", "Code mexendo agora"]);
  if (i.com_quem) et.push([i.com_quem === "eu" ? "ambar" : i.com_quem === "Code" ? "azul" : "", "com " + (i.com_quem === "eu" ? "você" : i.com_quem)]);
  if (i.movimento_em) et.push(["", "mov. " + dataCurta(diaDe(i.movimento_em))]);
  const n = todos().filter(t => t.tipo === "tarefa" && t.projeto_id === i.id && t.estado !== "feita").length;
  if (n) et.push(["", pl(n, "tarefa aberta", "tarefas abertas")]);
  if (anexosDe(i.id).length) et.push(["", resumoAnexos(anexosDe(i.id))]);
  const duv = s => /^a confirmar/i.test(s || "") ? " duvida" : "";
  return `<div class="${classes(i)}" data-id="${i.id}" tabindex="-1"><span class="sinal">▤</span>
    <div class="corpo"><div class="tit">${esc(i.titulo)}</div>
    ${i.onde_parou ? `<div class="lin${duv(i.onde_parou)}"><b>Parou em:</b> ${esc(corta(i.onde_parou, 220))}</div>` : ""}
    ${i.proximo_passo ? `<div class="lin${duv(i.proximo_passo)}"><b>Próximo:</b> ${esc(corta(i.proximo_passo, 200))}</div>` : ""}
    ${htmlEt(et)}</div></div>`;
}

function htmlOlho(i, comBotao) {
  const H = hoje(), et = [];
  if (i.estado !== "ativo") et.push(["", ESTADO[i.estado]]);
  else if (i.rever_em) { const n = diasEntre(H, i.rever_em); et.push(n < 0 ? ["verm", `rever: venceu há ${pl(-n, "dia", "dias")}`] : n === 0 ? ["azul", "rever hoje"] : ["", "rever em " + dataCurta(i.rever_em)]); }
  else et.push(["ambar", "sem data de rever"]);
  return `<div class="${classes(i)}" data-id="${i.id}" tabindex="-1"><span class="sinal">◉</span>
    <div class="corpo"><div class="tit">${comBotao ? "Rever: " : ""}${esc(i.titulo)}</div>
    ${i.mudou ? `<div class="lin"><b>Mudou${i.mudou_em ? " em " + dataCurta(i.mudou_em) : ""}:</b> ${esc(corta(i.mudou, 200))}</div>` : ""}
    ${htmlEt(et)}</div>${comBotao ? `<button type="button" class="acao" data-revi="${i.id}">Revi</button>` : ""}</div>`;
}
const htmlItem = i => i.tipo === "tarefa" ? htmlTarefa(i) : i.tipo === "projeto" ? htmlProjeto(i) : htmlOlho(i);

function grupo(titulo, itens, o = {}) {
  if (!itens.length && !o.vazio) return "";
  const corpo = itens.length ? itens.map(o.html || htmlItem).join("") : `<div class="vazio">${esc(o.vazio)}</div>`;
  if (o.fechado) return `<details class="grupo"><summary>${esc(titulo)} (${itens.length})</summary>${corpo}</details>`;
  return `<div class="grupo ${o.classe || ""}"><h3>${esc(titulo)}<b>${itens.length}</b></h3>${corpo}</div>`;
}

function renderTarefas() {
  const g = grupos(), soHoje = celular() && S.aba === "hoje", tri = emTriagem().length;
  const paraHoje = g.hoje.map(htmlTarefa).join("") + g.rever.map(i => htmlOlho(i, true)).join("");
  let h = `<div class="col-titulo">Tarefas <small>hoje e o que espera por você primeiro</small></div>`;
  if (tri) h += `<div class="grupo"><button type="button" class="primario" data-tela="triagem" style="width:100%;padding:11px">Triagem: ${pl(tri, "projeto esperando", "projetos esperando")} você escolher</button></div>`;
  h += grupo("Esperando por mim", g.esperando, { classe: "alerta" });
  h += `<div class="grupo"><h3>Para hoje<b>${g.hoje.length + g.rever.length}</b></h3>${paraHoje || `<div class="vazio">Nada com data para hoje.</div>`}</div>`;
  h += grupo("Sem data", g.semData);
  h += grupo("Code fazendo", g.code);
  if (soHoje) {
    const parados = todos().filter(i => i.tipo === "projeto" && !i.triagem && projetoParado(i));
    if (parados.length) h += `<div class="grupo parado"><h3>Projetos parados<b>${parados.length}</b></h3>${parados.slice(0, 3).map(htmlProjeto).join("")}${parados.length > 3 ? `<div class="vazio">e mais ${parados.length - 3} na aba Projetos</div>` : ""}</div>`;
  } else h += grupo("Próximas", g.proximas, { fechado: !celular() ? false : true });
  h += grupo("Feitas hoje", g.feitasHoje, { fechado: true });
  if (!g.esperando.length && !g.hoje.length && !g.rever.length && !g.semData.length && !g.code.length && !g.proximas.length && !tri)
    h += `<div class="vazio">Nenhuma tarefa aberta. ${celular() ? "Toque no + para criar." : "Digite ali em cima e aperte Enter."}</div>`;
  $("#col-tarefas").innerHTML = h;
}

function renderProjetos() {
  const p = todos().filter(i => i.tipo === "projeto" && !i.triagem);
  const mov = (a, b) => (a.movimento_em || "").localeCompare(b.movimento_em || "");
  const parados = p.filter(projetoParado).sort(mov), ativos = p.filter(i => i.estado === "ativo" && !projetoParado(i)).sort((a, b) => -mov(a, b));
  let h = `<div class="col-titulo">Projetos <small>parado = ${PARADO} dias sem movimento</small></div>`;
  h += grupo("Parados", parados, { classe: "parado" });
  h += grupo("Andando", ativos, { vazio: parados.length ? "" : "Nenhum projeto ativo." });
  h += grupo("Pausados", p.filter(i => i.estado === "pausado"), { fechado: true });
  $("#col-projetos").innerHTML = h;
}

function renderOlho() {
  const o = todos().filter(i => i.tipo === "olho" && !i.triagem && i.estado === "ativo");
  const rev = (a, b) => (a.rever_em || "9999").localeCompare(b.rever_em || "9999");
  let h = `<div class="col-titulo">De olho <small>o que você decidiu acompanhar</small></div>`;
  h += grupo("Rever agora", o.filter(olhoVence).sort(rev), { classe: "alerta" });
  h += grupo("Acompanhando", o.filter(i => !olhoVence(i)).sort(rev), { vazio: "Nada em acompanhamento." });
  $("#col-olho").innerHTML = h;
}

function renderMais() {
  const tri = emTriagem().length;
  $("#col-mais").innerHTML = `<div class="mais-lista">
    <button type="button" data-tela="triagem">Triagem dos projetos <b>${tri || ""}</b></button>
    <button type="button" data-tela="historico">Histórico e feitas</button>
    <button type="button" id="mais-busca">Buscar</button>
    <button type="button" data-conta="senha">Trocar a senha</button>
    <button type="button" data-conta="sair">Sair</button>
    <div class="vazio">${esc(S.email)}</div></div>`;
}

function contadores() {
  const g = grupos(), tri = emTriagem().length, p = todos().filter(i => i.tipo === "projeto" && !i.triagem && projetoParado(i)).length;
  const poe = (id, n) => { const el = $(id); if (el) el.textContent = n ? String(n) : ""; };
  poe("#n-triagem", tri); poe("#n-mais", tri); poe("#n-hoje", g.esperando.length + g.hoje.length + g.rever.length);
  poe("#n-parados", p); poe("#n-rever", g.rever.length);
  $("#bt-triagem").hidden = !tri && S.tela !== "triagem";
}

/* ------------------------------------------------------------------ busca, histórico, triagem */
function acha(i, termos) {
  const p = i.projeto_id && S.itens.get(i.projeto_id);
  const t = semAcento([i.titulo, i.obs, i.onde_parou, i.proximo_passo, i.mudou, i.resultado, i.arquivo, i.esperando, i.com_quem, p && p.titulo].join(" "));
  return termos.every(x => t.includes(x));
}
function renderBusca() {
  const termos = semAcento(S.busca).split(/\s+/).filter(Boolean), r = todos().filter(i => acha(i, termos));
  const ab = i => !["feita", "encerrado"].includes(i.estado);
  let h = `<div class="tela-cab"><h2>Busca: “${esc(S.busca)}”</h2><button type="button" data-limpa-busca>Limpar</button></div>`;
  h += grupo("Tarefas abertas", r.filter(i => i.tipo === "tarefa" && ab(i)));
  h += grupo("Projetos", r.filter(i => i.tipo === "projeto" && ab(i)));
  h += grupo("De olho", r.filter(i => i.tipo === "olho" && ab(i)));
  h += grupo("Feitas e encerrados", r.filter(i => !ab(i)).sort((a, b) => (b.mexido_em || "").localeCompare(a.mexido_em || "")));
  if (!r.length) h += `<div class="vazio">Nada encontrado.</div>`;
  $("#tela").innerHTML = h;
}

function descreve(h) {
  const d = h.depois || {}, a = h.antes || {};
  const quem = h.quem === "code" ? "Code" : "Você";
  let o;
  if (h.acao === "criar") o = "criou";
  else if (h.acao === "feita") o = "marcou feita" + (d.resultado ? `: ${corta(d.resultado, 160)}` : "");
  else if (h.acao === "reabrir") o = "reabriu";
  else if (h.acao === "pegar") o = "pegou para fazer";
  else if (h.acao === "apagar") o = "apagou";
  else if (h.acao === "desfazer") o = "desfez uma mudança";
  else if (h.acao === "anexar") o = /^audio/.test(d.anexo_tipo || "") ? "anexou um áudio" : "anexou uma foto";
  else if (h.acao === "tirar_anexo") o = /^audio/.test(a.anexo_tipo || "") ? "tirou um áudio" : "tirou uma foto";
  else if ("triagem" in d && d.triagem === false) o = "triagem: " + ({ ativo: "continua", pausado: "pausa", encerrado: "encerra" }[d.estado] || "continua");
  else if (d.estado) o = `passou para “${ESTADO[d.estado] || d.estado}”` + (d.esperando ? `: ${corta(d.esperando, 160)}` : "");
  else {
    const ks = Object.keys(d).filter(k => CAMPO[k]);
    if (ks.length === 1 && ["data", "rever_em", "mudou_em", "com_quem", "repeticao"].includes(ks[0])) {
      const v = d[ks[0]], mostra = !v ? "vazio" : /^\d{4}-\d\d-\d\d/.test(v) ? dataCurta(String(v).slice(0, 10)) : REP[v] || v;
      o = `mudou ${CAMPO[ks[0]]} para ${mostra}`;
    } else if (ks.length === 1 && typeof d[ks[0]] === "string") o = `mudou ${CAMPO[ks[0]]}: ${corta(d[ks[0]], 140) || "(vazio)"}`;
    else o = "mudou " + (ks.map(k => CAMPO[k]).join(", ") || "o item");
  }
  return { quem, o, code: h.quem === "code" };
}
function htmlMud(h, comTitulo) {
  const x = descreve(h);
  return `<div class="mud${h.desfeito_em ? " desfeita" : ""}"><span class="q${x.code ? " code" : ""}">${x.quem}</span>
    <span class="o">${comTitulo ? `<b>${esc(corta(h.titulo, 70))}</b> · ` : ""}${esc(x.o)}<small>${horaCurta(h.quando)}${h.desfeito_em ? " · desfeita" : ""}</small></span>
    ${h.desfeito_em ? "" : `<button type="button" data-desfaz="${h.id}">Desfazer</button>`}</div>`;
}

function renderHistorico() {
  const m = S.histModo;
  let h = `<div class="tela-cab"><button type="button" data-fecha-tela>← Voltar</button><h2>Histórico</h2></div>
    <div class="seg" style="margin-bottom:10px">${[["feitas", "Feitas"], ["mudancas", "Mudanças"], ["encerrados", "Encerrados"]].map(([k, t]) =>
      `<button type="button" data-hist="${k}" class="${m === k ? "on" : ""}">${t}</button>`).join("")}</div>`;
  if (m === "feitas") {
    const f = todos().filter(i => i.tipo === "tarefa" && i.estado === "feita").sort((a, b) => (b.feita_em || "").localeCompare(a.feita_em || ""));
    let dia = "";
    for (const i of f.slice(0, 400)) {
      const d = diaDe(i.feita_em);
      if (d !== dia) { dia = d; h += `<div class="dia">${d === hoje() ? "Hoje" : d === maisDias(-1) ? "Ontem" : dataCurta(d)}</div>`; }
      h += htmlTarefa(i);
    }
    if (!f.length) h += `<div class="vazio">Nada feito ainda.</div>`;
  } else if (m === "mudancas") {
    h += `<div class="mudancas">${S.hist.map(x => htmlMud(x, true)).join("") || `<div class="vazio">Nenhuma mudança.</div>`}</div>`;
  } else {
    const e = todos().filter(i => i.estado === "encerrado").sort((a, b) => (b.mexido_em || "").localeCompare(a.mexido_em || ""));
    h += e.map(htmlItem).join("") || `<div class="vazio">Nada encerrado.</div>`;
  }
  $("#tela").innerHTML = h;
}

function renderTriagem() {
  const t = emTriagem().sort((a, b) => a.id - b.id), H = hoje();
  let h = `<div class="tela-cab"><button type="button" data-fecha-tela>← Voltar</button><h2>Triagem</h2><span class="et ${t.length ? "ambar" : "verde"}">${t.length ? "faltam " + t.length : "tudo escolhido"}</span></div>
    <p class="vazio" style="padding:0 2px 12px">O que eu levantei no projeto. Para cada um, um toque: <b>continua</b> (vai para Projetos), <b>pausa</b> ou <b>encerra</b>. Toque no nome para abrir e corrigir antes.</p>`;
  for (const i of t) {
    const duv = s => /^a confirmar/i.test(s || "") ? ' class="duvida"' : "";
    const mov = i.movimento_em ? `${dataCurta(diaDe(i.movimento_em))} (${haDias(diaDe(i.movimento_em))})` : "a confirmar";
    h += `<div class="cartao${S.sel === i.id ? " sel" : ""}" data-cartao="${i.id}">
      <h3 class="item" data-id="${i.id}" tabindex="-1" style="padding:2px 4px;margin:-2px -4px">${esc(i.titulo)}</h3>
      <dl><dt>Onde parou</dt><dd${duv(i.onde_parou)}>${esc(i.onde_parou || "a confirmar")}</dd>
          <dt>Próximo passo</dt><dd${duv(i.proximo_passo)}>${esc(i.proximo_passo || "a confirmar")}</dd>
          <dt>Com quem</dt><dd${duv(i.com_quem)}>${esc(i.com_quem === "eu" ? "você" : i.com_quem || "a confirmar")}</dd>
          <dt>Último movimento</dt><dd${i.movimento_em ? "" : ' class="duvida"'}>${mov}</dd></dl>
      <div class="tres"><button type="button" class="continua" data-tri="ativo" data-id="${i.id}">Continua</button>
        <button type="button" class="pausa" data-tri="pausado" data-id="${i.id}">Pausa</button>
        <button type="button" class="encerra" data-tri="encerrado" data-id="${i.id}">Encerra</button></div></div>`;
  }
  if (!t.length) h += `<div class="vazio">Nada esperando triagem.</div>`;
  $("#tela").innerHTML = h;
}
function triar(id, estado) {
  const i = S.itens.get(id);
  if (!i) return;
  const campos = { estado, triagem: false };
  if (i.tipo === "projeto") campos.movimento_em = i.movimento_em;      // escolher na triagem não conta como movimento
  mudar(id, campos, { msg: { ativo: "Continua", pausado: "Pausado", encerrado: "Encerrado" }[estado] });
}

/* ------------------------------------------------------------------ desenhar tudo */
function render() {
  if (!S.pronto) return;
  const cel = celular(), outra = !!(S.busca || S.tela);
  contadores();
  $("#principal").hidden = outra; $("#tela").hidden = !outra;
  if (S.busca) renderBusca();
  else if (S.tela === "historico") renderHistorico();
  else if (S.tela === "triagem") renderTriagem();
  else { renderTarefas(); renderProjetos(); renderOlho(); renderMais(); }
  const mapa = { hoje: "col-tarefas", tarefas: "col-tarefas", projetos: "col-projetos", olho: "col-olho", mais: "col-mais" };
  for (const c of $$(".col")) c.classList.toggle("on", c.id === mapa[S.aba]);
  for (const b of $$("#abas button")) b.classList.toggle("on", !outra && b.dataset.aba === S.aba);
  $("#titulo-aba").textContent = cel ? (S.tela === "historico" ? "Histórico" : S.tela === "triagem" ? "Triagem" : ABAS[S.aba]) : "Tarefas";
  $("#fab").hidden = !!S.tela || (S.aba === "mais" && !S.busca);      // na triagem e no histórico o + não cobre os botões
  if (S.aberto != null) atualizaDetalhe(false);
}
matchMedia("(max-width: 859px)").addEventListener("change", render);

/* ------------------------------------------------------------------ camadas e o botão voltar do celular */
function empilha(nome) { S.pilha.push(nome); try { history.pushState({ camada: nome }, ""); } catch (e) {} }
function desempilha(nome) {
  const k = S.pilha.lastIndexOf(nome);
  if (k < 0) return;
  S.pilha.splice(k, 1); S.ignoraPop++;
  try { history.back(); } catch (e) { S.ignoraPop--; }
}
addEventListener("popstate", () => {
  if (S.ignoraPop > 0) { S.ignoraPop--; return; }
  const nome = S.pilha.pop();
  if (nome === "ajuda") fecharAjuda(true); else if (nome === "novo") fecharNovo(true);
  else if (nome === "detalhe") fecharDetalhe(true); else if (nome === "tela") fecharTela(true); else if (nome === "busca") fecharBusca(true);
});
function fecharTopo() {
  if (!$("#ajuda").hidden) return fecharAjuda(), true;
  if ($("#novo").classList.contains("aberto")) return fecharNovo(), true;
  if (S.aberto != null) return fecharDetalhe(), true;
  if (S.busca || $("#topo").classList.contains("buscando")) return fecharBusca(), true;
  if (S.tela) return fecharTela(), true;
  return false;
}

function abrirTela(nome) {
  if (S.busca) fecharBusca();
  if (!S.tela) empilha("tela");
  S.tela = nome; S.sel = null; render(); scrollTo(0, 0); $("#tela").scrollTop = 0;
}
function fecharTela(dePop) { if (!S.tela) return; S.tela = null; if (!dePop) desempilha("tela"); render(); }
function fecharBusca(dePop) {
  const tinha = S.busca || $("#topo").classList.contains("buscando");
  S.busca = ""; $("#busca").value = ""; $("#topo").classList.remove("buscando"); $("#busca").blur();
  if (tinha && !dePop) desempilha("busca");
  render();
}

/* ------------------------------------------------------------------ adicionar */
const PLACE = { tarefa: "Nova tarefa… Enter grava", projeto: "Nome do projeto… Enter grava", olho: "O que você quer acompanhar? Enter grava" };
function tipoNovo(t) {
  S.tipoNovo = t;
  const f = $("#novo"); f.classList.remove("tarefa", "projeto", "olho"); f.classList.add(t);
  for (const b of $$("#novo .tipos button")) b.classList.toggle("on", b.dataset.tipo === t);
  $("#novo-titulo").placeholder = PLACE[t];
}
function dataNova(v) {
  S.dataNova = v;
  for (const b of $$("#novo-data button")) b.classList.toggle("on", (b.dataset.d === "" ? "" : maisDias(Number(b.dataset.d))) === v);
  $("#novo-data-livre").value = v;
}
function abrirNovo(tipo) {
  if (tipo) tipoNovo(tipo);
  if (celular() && !$("#novo").classList.contains("aberto")) { $("#novo").classList.add("aberto"); $("#fundo").hidden = false; empilha("novo"); }
  $("#novo-titulo").focus();
}
function fecharNovo(dePop) {
  if (!$("#novo").classList.contains("aberto")) return;
  $("#novo").classList.remove("aberto"); $("#fundo").hidden = true; $("#novo-titulo").blur();
  if (!dePop) desempilha("novo");
}
$("#novo").addEventListener("click", e => {
  const t = e.target.closest("[data-tipo]"); if (t) { tipoNovo(t.dataset.tipo); $("#novo-titulo").focus(); }
  const d = e.target.closest("#novo-data button"); if (d) { dataNova(d.dataset.d === "" ? "" : maisDias(Number(d.dataset.d))); $("#novo-titulo").focus(); }
});
$("#novo-data-livre").addEventListener("change", e => dataNova(e.target.value));
$("#novo-titulo").addEventListener("input", () => pintaFila());
$("#novo-fechar").addEventListener("click", () => fecharNovo());
$("#fundo").addEventListener("click", () => fecharNovo());
$("#fab").addEventListener("click", () => abrirNovo(S.aba === "projetos" ? "projeto" : S.aba === "olho" ? "olho" : "tarefa"));
$("#novo").addEventListener("submit", async e => {
  e.preventDefault();
  if (grav && grav.destino === "novo") await pararGravacao();          // gravando: fecha a gravação e leva junto
  const el = $("#novo-titulo"), tipo = S.tipoNovo, fila = S.fila.splice(0);
  let titulo = el.value.trim();
  if (!titulo && !fila.length) return el.focus();
  if (!titulo) titulo = (fila.some(a => a.tipo.startsWith("audio/")) ? "Áudio de " : "Foto de ") + agoraCurto();   // só gravou ou fotografou: nasce com a data
  const campos = { tipo, titulo };
  if (tipo === "tarefa") { if (S.dataNova) campos.data = S.dataNova; if ($("#novo-rep").value) campos.repeticao = $("#novo-rep").value; }
  if (tipo === "projeto") campos.com_quem = "eu";
  if (tipo === "olho") campos.rever_em = maisDias(7);
  el.value = ""; dataNova(""); $("#novo-rep").value = ""; pintaFila();
  el.focus();
  const d = await criar(campos, { msg: tipo === "tarefa" ? "Tarefa criada" : tipo === "projeto" ? "Projeto criado" : "De olho criado · rever em " + dataCurta(maisDias(7)) });
  if (!d || !d.item) { S.fila.unshift(...fila); return pintaFila(); }    // não gravou: os anexos voltam para a fila
  if (tipo !== "tarefa") { fecharNovo(); abrirDetalhe(d.item.id, tipo === "projeto" ? "onde_parou" : "mudou"); }
  else if (celular()) { S.aba = S.aba === "tarefas" ? "tarefas" : "hoje"; render(); }
  let foram = 0;
  for (const a of fila) if (await anexar(d.item.id, a)) foram++;
  if (fila.length) toast(foram === fila.length ? `Tarefa criada com ${pl(foram, "anexo", "anexos")}` : `Tarefa criada, mas ${pl(fila.length - foram, "anexo não subiu", "anexos não subiram")}`, { erro: foram !== fila.length });
});

/* ------------------------------------------------------------------ detalhe (grava sozinho, campo a campo) */
const sujo = new Map();
const det = $("#detalhe");
const cresce = el => { el.style.height = "auto"; el.style.height = el.scrollHeight + "px"; };

function esqueleto(i) {
  const topo = `<div class="det-topo"><button type="button" data-fechar><span class="so-cel">← Voltar</span><span class="so-pc">Fechar</span></button>
    <span class="tipo">${TIPO[i.tipo]}</span><span class="salvo" id="d-salvo">salvo ✓</span><button type="button" class="perigo" data-apagar>Apagar</button></div>`;
  const tit = `<div class="det-tit">${i.tipo === "tarefa" ? `<button type="button" class="marcar" id="d-marcar" data-marcar="${i.id}"></button>` : `<span class="sinal">${i.tipo === "projeto" ? "▤" : "◉"}</span>`}
    <textarea data-campo="titulo" rows="1" maxlength="300" aria-label="Título"></textarea></div><div id="d-avisos"></div>`;
  const obs = `<div class="campo"><label for="d-obs">Observação</label><textarea id="d-obs" data-campo="obs" placeholder="Escreva aqui…"></textarea></div>
    <div class="campo"><span class="rot">Fotos e áudios</span><div id="d-anexos"></div>${htmlBotoesAnexo(i.id)}</div>`;
  const fim = `<div class="campo"><span class="rot">Mudanças</span><div class="mudancas" id="d-mud"></div></div><div class="rodape-det"><span id="d-meta"></span></div>`;
  let meio;
  if (i.tipo === "tarefa") meio = obs + `
    <div class="campo"><span class="rot">Situação</span><div class="seg" id="d-estado"></div></div>
    <div class="campo"><span class="rot">Data</span><div class="dupla"><input type="date" data-campo="data" aria-label="Data">
      <div class="chips"><button type="button" data-poe-data="0">Hoje</button><button type="button" data-poe-data="1">Amanhã</button><button type="button" data-poe-data="7">+7 dias</button><button type="button" data-poe-data="">Sem data</button></div></div></div>
    <div class="campo"><label for="d-rep">Repetir</label><select id="d-rep" data-campo="repeticao"><option value="">Não repete</option><option value="diaria">Todo dia</option><option value="uteis">Dias úteis (seg a sex)</option><option value="semanal">Toda semana</option><option value="mensal">Todo mês</option></select></div>
    <div class="campo"><label for="d-proj">Projeto</label><select id="d-proj" data-campo="projeto_id"></select></div>`;
  else if (i.tipo === "projeto") meio = `
    <div class="campo"><span class="rot">Situação</span><div class="seg" id="d-estado"></div></div>
    <div class="campo"><label for="d-onde">Onde parou</label><textarea id="d-onde" data-campo="onde_parou" placeholder="Em que pé está…"></textarea></div>
    <div class="campo"><label for="d-prox">Próximo passo</label><textarea id="d-prox" data-campo="proximo_passo" placeholder="O que vem agora…"></textarea></div>
    <div class="campo"><span class="rot">Com quem está</span><div class="dupla"><div class="chips" id="d-quem"></div><input type="text" id="d-quem-outro" maxlength="80" placeholder="ou outra pessoa…" style="flex:1;min-width:140px"></div></div>
    <div class="campo"><span class="rot">Último movimento</span><div class="dupla"><span id="d-mov"></span><button type="button" data-movimento>Teve movimento hoje</button></div></div>
    ${obs}
    <div class="campo"><span class="rot">Tarefas do projeto</span><div id="d-tarefas"></div><input type="text" id="d-nova-tarefa" maxlength="300" enterkeyhint="done" placeholder="Nova tarefa deste projeto… Enter grava" style="margin-top:6px"></div>`;
  else meio = `
    <div class="campo"><label for="d-mudou">O que mudou</label><textarea id="d-mudou" data-campo="mudou" placeholder="O que você viu de diferente…"></textarea></div>
    <div class="campo"><span class="rot">Data da mudança</span><div class="dupla"><input type="date" data-campo="mudou_em" aria-label="Data da mudança"></div></div>
    <div class="campo"><span class="rot">Rever em</span><div class="dupla"><input type="date" data-campo="rever_em" aria-label="Rever em">
      <div class="chips"><button type="button" data-poe-rever="7">+7 dias</button><button type="button" data-poe-rever="15">+15</button><button type="button" data-poe-rever="30">+30</button></div></div></div>
    ${obs}
    <div class="campo"><span class="rot">Situação</span><div class="seg" id="d-estado"></div></div>`;
  return topo + `<div class="det-corpo">${tit}${meio}${fim}</div>`;
}

function abrirDetalhe(id, foco) {
  if (!S.itens.get(id)) return;
  descarrega();
  if (S.aberto == null) empilha("detalhe");
  S.aberto = id; S.sel = id;
  det.innerHTML = esqueleto(S.itens.get(id));
  det.hidden = false;
  atualizaDetalhe(true);
  $(".det-corpo", det).scrollTop = 0;
  if (foco) setTimeout(() => { const el = $(`[data-campo="${foco}"]`, det); if (el) el.focus(); }, 60);
  marcaSel();
}
function fecharDetalhe(dePop) {
  if (S.aberto == null) return;
  descarrega();
  if (grav && grav.destino === S.aberto) pararGravacao();               // fechou gravando: guarda o que gravou
  S.aberto = null; det.hidden = true; det.innerHTML = "";
  if (!dePop) desempilha("detalhe");
}

function atualizaDetalhe(primeira) {
  const i = S.itens.get(S.aberto);
  if (!i) { if (pendentes === 0) fecharDetalhe(); return; }
  if (i.tipo === "tarefa") {
    const sel = $("#d-proj", det), ps = todos().filter(p => p.tipo === "projeto" && (p.estado !== "encerrado" || p.id === i.projeto_id)).sort((a, b) => a.titulo.localeCompare(b.titulo));
    const ops = `<option value="">Nenhum</option>` + ps.map(p => `<option value="${p.id}">${esc(corta(p.titulo, 60))}</option>`).join("");
    if (sel.dataset.ops !== ops) { sel.innerHTML = ops; sel.dataset.ops = ops; }
  }
  for (const el of $$("[data-campo]", det)) {
    const c = el.dataset.campo;
    if (!primeira && (el === document.activeElement || sujo.has(c))) continue;
    const v = i[c] == null ? "" : String(i[c]);
    if (el.value !== v) el.value = v;
    if (c === "titulo") cresce(el);
  }
  const bt = (k, t, on) => `<button type="button" data-estado="${k}" class="${on ? "on" : ""}">${t}</button>`;
  let avisos = "";
  if (i.tipo === "tarefa") {
    $("#d-marcar", det).classList.toggle("ok", i.estado === "feita");
    $("#d-estado", det).innerHTML = bt("aberta", "Aberta", i.estado === "aberta") + bt("esperando_israel", "Esperando por mim", i.estado === "esperando_israel") + bt("feita", "Feita", i.estado === "feita");
    if (i.estado === "code_fazendo") avisos += `<div class="campo"><div class="bloco code"><b>O Code está fazendo esta tarefa</b> desde ${horaCurta(i.mexido_em)}. <button type="button" data-estado="aberta" style="margin-left:6px">Tirar do Code</button></div></div>`;
    if (i.estado === "esperando_israel") avisos += `<div class="campo"><span class="rot">Esperando você</span><div class="bloco espera">${esc(i.esperando || "(o Code não disse o quê)")}</div></div>`;
    if (i.onde_parou) avisos += `<div class="campo"><span class="rot">Onde parou</span><div class="bloco">${esc(i.onde_parou)}</div></div>`;
    if (i.proximo_passo) avisos += `<div class="campo"><span class="rot">O que falta</span><div class="bloco">${esc(i.proximo_passo)}</div></div>`;
    if (i.resultado) avisos += `<div class="campo"><span class="rot">Resultado</span><div class="bloco">${esc(i.resultado)}${i.arquivo ? `\n<b>Arquivo:</b> ${esc(i.arquivo)}` : ""}</div></div>`;
  } else if (i.tipo === "projeto") {
    $("#d-estado", det).innerHTML = bt("ativo", "Ativo", i.estado === "ativo") + bt("pausado", "Pausado", i.estado === "pausado") + bt("encerrado", "Encerrado", i.estado === "encerrado");
    if (i.triagem) avisos += `<div class="campo"><div class="bloco espera">Veio da carga inicial e ainda está na <b>triagem</b>. Escolher a situação abaixo tira da triagem.</div></div>`;
    else if (projetoParado(i)) avisos += `<div class="campo"><div class="bloco espera"><b>Parado</b>${i.movimento_em ? ` há ${pl(diasEntre(diaDe(i.movimento_em), hoje()), "dia", "dias")}` : ": sem data de movimento"}.</div></div>`;
    if (i.code_sessao) avisos += `<div class="campo"><div class="bloco code">O Code está mexendo neste projeto agora.</div></div>`;
    const q = i.com_quem || "";
    $("#d-quem", det).innerHTML = `<button type="button" data-quem="eu" class="${q === "eu" ? "on" : ""}">Eu</button><button type="button" data-quem="Code" class="${q === "Code" ? "on" : ""}">Code</button>`;
    const outro = $("#d-quem-outro", det);
    if (outro !== document.activeElement) outro.value = q && q !== "eu" && q !== "Code" ? q : "";
    $("#d-mov", det).textContent = i.movimento_em ? `${dataCurta(diaDe(i.movimento_em))} (${haDias(diaDe(i.movimento_em))})` : "a confirmar";
    const ts = todos().filter(t => t.tipo === "tarefa" && t.projeto_id === i.id).sort((a, b) => (a.estado === "feita") - (b.estado === "feita") || a.id - b.id);
    $("#d-tarefas", det).innerHTML = ts.map(htmlTarefa).join("") || `<div class="vazio">Nenhuma tarefa ligada a este projeto.</div>`;
  } else {
    $("#d-estado", det).innerHTML = bt("ativo", "Acompanhando", i.estado === "ativo") + bt("encerrado", "Encerrado", i.estado === "encerrado");
    if (olhoVence(i)) avisos += `<div class="campo"><div class="bloco espera"><b>Dia de rever.</b> Anote o que mudou (ou não) e escolha a próxima data.</div></div>`;
  }
  $("#d-avisos", det).innerHTML = avisos;
  const ax = $("#d-anexos", det), chave = "a" + anexosDe(i.id).map(x => x.id).join(",");      // só redesenha se mudou: não corta o áudio tocando
  if (ax.dataset.chave !== chave) { ax.dataset.chave = chave; ax.innerHTML = htmlAnexos(i.id); hidratar(ax); }
  pintaGravacao();
  const hs = S.hist.filter(h => h.item_id === i.id);
  $("#d-mud", det).innerHTML = hs.map(h => htmlMud(h, false)).join("") || `<div class="vazio">Sem mudanças.</div>`;
  $("#d-meta", det).textContent = `criado em ${dataCurta(diaDe(i.criado_em))} por ${i.criado_por === "code" ? "Code" : "você"}`;
}

function salvaCampo(el) {
  const c = el.dataset.campo, id = S.aberto, i = S.itens.get(id);
  clearTimeout(sujo.get(c)); sujo.delete(c);
  if (!i) return;
  let v = el.value;
  if (c === "titulo") { v = v.replace(/\s+/g, " ").trim(); if (!v) { el.value = i.titulo; return; } }
  if (["data", "rever_em", "mudou_em"].includes(c)) v = v || null;
  if (c === "projeto_id") v = v ? Number(v) : null;
  if ((i[c] == null ? null : i[c]) === v || (i[c] == null && v === "")) return;
  mudar(id, { [c]: v }).then(d => { if (d) { const s = $("#d-salvo"); if (s) { s.classList.add("on"); setTimeout(() => s.classList.remove("on"), 1500); } } });
}
function descarrega() { for (const c of [...sujo.keys()]) { const el = $(`[data-campo="${c}"]`, det); if (el) salvaCampo(el); else { clearTimeout(sujo.get(c)); sujo.delete(c); } } }

det.addEventListener("input", e => {
  const el = e.target.closest("[data-campo]");
  if (!el) return;
  const c = el.dataset.campo;
  if (c === "titulo") cresce(el);
  clearTimeout(sujo.get(c));
  sujo.set(c, setTimeout(() => salvaCampo(el), 1200));
});
det.addEventListener("change", e => { const el = e.target.closest("[data-campo]"); if (el) salvaCampo(el); });
det.addEventListener("focusout", e => { const el = e.target.closest("[data-campo]"); if (el && sujo.has(el.dataset.campo)) salvaCampo(el); });
det.addEventListener("keydown", e => {
  if (e.key === "Enter" && e.target.matches('[data-campo="titulo"]')) { e.preventDefault(); e.target.blur(); }
  if (e.key === "Enter" && e.target.id === "d-nova-tarefa") {
    e.preventDefault();
    const t = e.target.value.trim();
    if (t) { e.target.value = ""; criar({ tipo: "tarefa", titulo: t, projeto_id: S.aberto }, { msg: "Tarefa criada no projeto" }); }
  }
  if (e.key === "Enter" && e.target.id === "d-quem-outro") { e.preventDefault(); e.target.blur(); }
});
det.addEventListener("focusout", e => {
  if (e.target.id !== "d-quem-outro") return;
  const v = e.target.value.trim(), i = S.itens.get(S.aberto);
  if (i && v && v !== i.com_quem) mudar(i.id, { com_quem: v }, { msg: "Agora está com " + v });
});
det.addEventListener("click", e => {
  const id = S.aberto, alvo = s => e.target.closest(s);
  let b;
  if (alvo("[data-fechar]")) return fecharDetalhe();
  if (alvo("[data-apagar]")) return apagar(id);
  if ((b = alvo("[data-desfaz]"))) return desfazer(Number(b.dataset.desfaz));
  if ((b = alvo("[data-marcar]"))) return marcar(Number(b.dataset.marcar));
  if ((b = alvo("[data-estado]"))) {
    const i = S.itens.get(id), est = b.dataset.estado;
    if (i.estado === est && !i.triagem) return;
    const campos = { estado: est };
    if (i.triagem) { campos.triagem = false; if (i.tipo === "projeto") campos.movimento_em = i.movimento_em; }
    return mudar(id, campos, { msg: "Agora: " + ESTADO[est] });
  }
  if ((b = alvo("[data-poe-data]"))) return mudar(id, { data: b.dataset.poeData === "" ? null : maisDias(Number(b.dataset.poeData)) }, { msg: "Data mudada" });
  if ((b = alvo("[data-poe-rever]"))) return mudar(id, { rever_em: maisDias(Number(b.dataset.poeRever)) }, { msg: "Rever em " + dataCurta(maisDias(Number(b.dataset.poeRever))) });
  if ((b = alvo("[data-quem]"))) return mudar(id, { com_quem: b.dataset.quem }, { msg: "Agora está com " + (b.dataset.quem === "eu" ? "você" : b.dataset.quem) });
  if (alvo("[data-movimento]")) return mudar(id, { movimento_em: new Date().toISOString() }, { msg: "Movimento marcado para hoje" });
  if ((b = alvo(".item[data-id]"))) return abrirDetalhe(Number(b.dataset.id));
});

/* ------------------------------------------------------------------ cliques nas listas */
function marcaSel() { for (const el of $$(".item[data-id]")) el.classList.toggle("sel", Number(el.dataset.id) === S.sel); }
document.addEventListener("click", e => {
  if (det.contains(e.target) || $("#novo").contains(e.target) || $("#toast").contains(e.target)) return;
  const alvo = s => e.target.closest(s);
  let b;
  if ((b = alvo("[data-marcar]"))) return marcar(Number(b.dataset.marcar));
  if ((b = alvo("[data-revi]"))) return abrirDetalhe(Number(b.dataset.revi), "mudou");
  if ((b = alvo("[data-tri]"))) return triar(Number(b.dataset.id), b.dataset.tri);
  if ((b = alvo("[data-desfaz]"))) return desfazer(Number(b.dataset.desfaz));
  if ((b = alvo("[data-hist]"))) { S.histModo = b.dataset.hist; return render(); }
  if (alvo("[data-fecha-tela]")) return fecharTela();
  if (alvo("[data-limpa-busca]")) return fecharBusca();
  if ((b = alvo("[data-tela]"))) return S.tela === b.dataset.tela ? fecharTela() : abrirTela(b.dataset.tela);
  if ((b = alvo("[data-conta]"))) return conta(b.dataset.conta);
  if (alvo("#mais-busca") || alvo("#bt-busca")) return abrirBusca();
  if (alvo("#bt-ajuda")) return abrirAjuda();
  if (alvo("#bt-conta")) return conta();
  if ((b = alvo("#abas button"))) {
    if (S.tela) fecharTela(); if (S.busca) fecharBusca();
    S.aba = b.dataset.aba; S.sel = null; render(); scrollTo(0, 0); return;
  }
  if ((b = alvo(".item[data-id]"))) return abrirDetalhe(Number(b.dataset.id));
});

function abrirBusca() {
  if (celular() && !$("#topo").classList.contains("buscando")) { $("#topo").classList.add("buscando"); empilha("busca"); }
  $("#busca").focus(); $("#busca").select();
}
$("#busca").addEventListener("input", e => {
  const antes = S.busca; S.busca = e.target.value.trim();
  if (!antes && S.busca && !celular()) empilha("busca");
  if (antes && !S.busca && !celular()) desempilha("busca");
  S.sel = null; render();
});
$("#busca-fechar").addEventListener("click", () => fecharBusca());

/* ------------------------------------------------------------------ ajuda, conta e senha */
function abrirCaixa(html) { const a = $("#ajuda"); if (a.hidden) empilha("ajuda"); a.innerHTML = `<div>${html}</div>`; a.hidden = false; }
function fecharAjuda(dePop) { const a = $("#ajuda"); if (a.hidden) return; a.hidden = true; a.innerHTML = ""; if (!dePop) desempilha("ajuda"); }
$("#ajuda").addEventListener("click", e => { if (e.target.id === "ajuda" || e.target.closest("[data-fecha-caixa]")) fecharAjuda(); });
function abrirAjuda() {
  const l = [["N", "nova tarefa"], ["P", "novo projeto"], ["O", "novo “de olho”"], ["/", "buscar"], ["↓ ↑  ou  J K", "andar pelos itens"],
    ["X  ou  espaço", "marcar feita / reabrir"], ["Enter", "abrir o item"], ["U  ou  Ctrl+Z", "desfazer a última mudança"], ["H", "histórico"],
    ["T", "triagem (1 continua, 2 pausa, 3 encerra)"], ["Esc", "fechar o que estiver aberto"], ["?", "esta ajuda"]];
  abrirCaixa(`<h2>Atalhos do teclado</h2><table>${l.map(([k, t]) => `<tr><td><kbd>${k}</kbd></td><td>${t}</td></tr>`).join("")}</table>
    <p style="margin-top:14px;text-align:right"><button type="button" data-fecha-caixa>Fechar</button></p>`);
}
function conta(acao) {
  if (acao === "sair") return sair();
  if (acao !== "senha") return abrirCaixa(`<h2>Conta</h2><p style="color:var(--suave)">${esc(S.email)}</p>
    <p style="margin-top:14px;display:flex;gap:8px;flex-wrap:wrap"><button type="button" data-conta2="senha">Trocar a senha</button><button type="button" data-conta2="sair">Sair</button><button type="button" data-fecha-caixa style="margin-left:auto">Fechar</button></p>`);
  abrirCaixa(`<h2>Trocar a senha</h2><form id="f-senha" class="campo" style="margin-top:0">
    <input type="password" id="s1" autocomplete="new-password" placeholder="Senha nova (10 letras ou mais)" minlength="10" required>
    <input type="password" id="s2" autocomplete="new-password" placeholder="Repita a senha nova" minlength="10" required>
    <p class="erro" id="s-erro"></p>
    <p style="display:flex;gap:8px;justify-content:flex-end"><button type="button" data-fecha-caixa>Cancelar</button><button type="submit" class="primario">Trocar</button></p></form>`);
  $("#s1").focus();
}
$("#ajuda").addEventListener("click", e => { const b = e.target.closest("[data-conta2]"); if (b) conta(b.dataset.conta2); });
$("#ajuda").addEventListener("submit", async e => {
  if (e.target.id !== "f-senha") return;
  e.preventDefault();
  const a = $("#s1").value, b = $("#s2").value, err = $("#s-erro");
  if (a !== b) return (err.textContent = "As duas senhas não são iguais.");
  if (a.length < 10) return (err.textContent = "Use 10 letras ou mais.");
  const { error } = await sb.auth.updateUser({ password: a });
  if (error) return (err.textContent = traduz(error));
  fecharAjuda(); toast("Senha trocada.");
});

/* ------------------------------------------------------------------ teclado (PC) */
function anda(passo) {
  const vis = $$(".item[data-id]").filter(el => el.offsetParent !== null && !det.contains(el));
  if (!vis.length) return;
  let k = vis.findIndex(el => Number(el.dataset.id) === S.sel);
  k = k < 0 ? (passo > 0 ? 0 : vis.length - 1) : Math.max(0, Math.min(vis.length - 1, k + passo));
  S.sel = Number(vis[k].dataset.id); marcaSel();
  vis[k].scrollIntoView({ block: "nearest" });
  if (S.aberto != null && S.aberto !== S.sel) abrirDetalhe(S.sel);
}
document.addEventListener("keydown", e => {
  const escrevendo = e.target.matches("input, textarea, select");
  if (e.key === "Escape") { if (escrevendo && e.target.closest("#novo") && !celular()) { e.target.blur(); return; } if (escrevendo && !fecharTopo()) e.target.blur(); else if (!escrevendo) fecharTopo(); return; }
  if ($("#app").hidden) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && !escrevendo) { e.preventDefault(); return desfazer(S.ultimoHist); }
  if (escrevendo || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === "n" || k === "p" || k === "o") { e.preventDefault(); return abrirNovo(k === "n" ? "tarefa" : k === "p" ? "projeto" : "olho"); }
  if (k === "/") { e.preventDefault(); return abrirBusca(); }
  if (k === "j" || e.key === "ArrowDown") { e.preventDefault(); return anda(1); }
  if (k === "k" || e.key === "ArrowUp") { e.preventDefault(); return anda(-1); }
  if (k === "?") return abrirAjuda();
  if (k === "h") return S.tela === "historico" ? fecharTela() : abrirTela("historico");
  if (k === "t") return S.tela === "triagem" ? fecharTela() : abrirTela("triagem");
  if (k === "u") return desfazer(S.ultimoHist);
  if (S.sel == null) return;
  const i = S.itens.get(S.sel);
  if (!i) return;
  if (S.tela === "triagem" && i.triagem && ["1", "2", "3"].includes(k)) { const prox = S.sel; anda(1); if (S.sel === prox) S.sel = null; return triar(i.id, ["ativo", "pausado", "encerrado"][Number(k) - 1]); }
  if (k === "x" || e.key === " ") { e.preventDefault(); return marcar(i.id); }
  if (e.key === "Enter" || k === "e") { e.preventDefault(); return abrirDetalhe(i.id); }
});

/* ------------------------------------------------------------------ começar */
tipoNovo("tarefa");
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
if (!sb) mostrarLogin(); else entrar();

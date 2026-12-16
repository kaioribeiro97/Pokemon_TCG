// 1. IMPORTAÇÕES (Devem ser sempre a primeira coisa do arquivo)
import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-app.js";
import { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, signInWithEmailAndPassword, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-auth.js";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, getFirestore, doc, setDoc, onSnapshot, collection, addDoc, getDocs, getDocsFromCache, getDoc, getDocFromServer, deleteDoc, updateDoc, arrayUnion, deleteField } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-firestore.js";

// 2. CONFIGURAÇÃO
const DATA_VERSION = "1.25"; 
const firebaseConfig = {
  apiKey: "AIzaSyB7zUjd4yGPvJkd_dZxy7gADHmNK7UUe-I",
  authDomain: "pokemon-tcg-sp.firebaseapp.com",
  projectId: "pokemon-tcg-sp",
  storageBucket: "pokemon-tcg-sp.firebasestorage.app",
  messagingSenderId: "898774636210",
  appId: "1:898774636210:web:c385cc8df48aecd2c55bab"
};

const app = initializeApp(firebaseConfig);
// Login fica salvo no aparelho (IndexedDB; se não der, localStorage): F5 não pede senha de novo
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
// Cache local do Firestore: ao reabrir, o progresso aparece na hora (vindo do aparelho) e
// depois se atualiza com o servidor. Se o navegador não suportar, usa o modo normal.
let db;
try {
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch (err) {
  console.warn("Cache local do Firestore indisponível:", err);
  db = getFirestore(app);
}

// Lista de UIDs autorizados a aceder ao painel
const ALLOWED_UIDS = [
  "PZt2BWoC0TMjFOmDKH8DkfoEj6z2",
  "gC3VGb9rQbhDtdPF6g5WLdPx23g2",
  "qTsDSJjhLEbWc1Hs1SdBToh78wV2"
];

const $ = (s) => document.querySelector(s);
// --- UTILITÁRIOS DE DESEMPENHO ---

// 1. Debounce para evitar que buscas executem a cada tecla digitada
function debounce(func, delay = 250) {
  let timer;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => func.apply(this, args), delay);
  };
}

// 2. Feedback háptico leve no smartphone ao marcar cartas
function vibrateTouch() {
  if (navigator.vibrate) navigator.vibrate(25);
}

// 3. Fallback para imagens com erro de carregamento
const PLACEHOLDER_IMG = "icon-192.png";

// ── MULTI-TCG ──────────────────────────────────────────────────────────────
// A chave (ex: "onepiece") é o valor do campo "tcg" no index.json.
// Para adicionar outro jogo no futuro, basta incluir uma linha aqui.
const INITIAL_TCG_FILTER = "pokemon"; // filtro inicial da aba Álbuns ("all" = Todos)
const DEFAULT_TCG = "pokemon"; // entradas sem "tcg" no index.json contam como Pokémon
const TCGS = {
  pokemon:   { label: "Pokémon",   icon: "fa-bolt",             chip: "text-yellow-300 bg-yellow-500/10 border-yellow-500/30", liga: { name: "Liga Pokémon", host: "www.ligapokemon.com.br" } },
  onepiece:  { label: "One Piece", icon: "fa-skull-crossbones", chip: "text-rose-300 bg-rose-500/10 border-rose-500/30", liga: { name: "Liga One Piece", host: "www.ligaonepiece.com.br" } },
  riftbound: { label: "Riftbound", icon: "fa-gem",              chip: "text-violet-300 bg-violet-500/10 border-violet-500/30" },
};
const tcgOf = (card) => card?.TCG || DEFAULT_TCG;
// ID de uma carta: "Coleção#Número" (com "~Nome" quando o número se repete no set; ver processTCGJson)
const cardIdOf = (card) => card.__id || `${card.Coleção}#${card.Número}`;
const tcgInfoOf = (id) => TCGS[id] || { label: id, icon: "fa-layer-group", chip: "text-slate-300 bg-slate-500/10 border-slate-500/30" };

const state = { 
  user: null, 
  collections: {}, 
  allCardsMap: new Map(),        // <-- NOVO: Acesso instantâneo a qualquer carta em O(1) 
  pokedexSpecies: [], 
  pokedexCardsBySpecies: {}, 
  representatives: {}, 
  currentCollection: null, 
  unsubscribeMap: {},
  searchQuery: "",
  pokedexSearch: "",
  albumSort: "date-desc", // <-- Padrão: mais recentes primeiro
  albumStatus: "all",     // <-- filtro de progresso dos álbuns (all | progress | complete | new)
  cardFilter: "all",      // <-- filtro das cartas dentro do álbum (all | owned | missing | dupes)
  condFilter: "all",      // <-- filtro por condição (all | none | M | NM | SP | MP | HP | D)
  pokedexFilter: "all",
  currentView: "home",
  thematicCollections: {},
  currentThematicCollection: null,
  currentViewedCardId: null,  
  albumSearch: "",   // <-- Guarda o texto de busca dos álbuns
  tcgFilter: INITIAL_TCG_FILTER, // <-- filtro de TCG nos álbuns (começa sempre em INITIAL_TCG_FILTER)
  tcgdexLangFilter: "all",      // <-- NOVO: controle de filtro de idioma
  tcgdexLastResults: [],        // <-- NOVO: cache da última busca para filtro instantâneo
  trainersSearch: "",           // <-- NOVO: busca para treinadores/itens
  trainersFilter: "all",        // <-- NOVO: filtro de posse de treinadores
  trainerCards: [],              // <-- NOVO: cache de cartas de treinadores/itens
  trainersCardsByName: {},           // <-- Guarda as cartas agrupadas por Treinador { "Misty": [cards...] }
  trainerRepresentatives: {},        // <-- Guarda a carta de capa/favorita de cada Treinador
  cardsJson: [],                     // <-- Cartas já carregadas (base para indexar por espécie sob demanda)
  speciesIndexed: false,             // <-- A Pokédex (pokedex.json) já foi baixada e as cartas indexadas?
  binders: {},                       // <-- Binders personalizados (método Michi) { id: { name, pages: [...] } }
  currentBinder: null,               // <-- Binder aberto
};

// ── Caminhos do Firestore do usuário logado (antes repetidos em ~24 lugares) ──
//   userDoc("collections", id)  → doc(db, "artifacts", appId, "users", uid, "collections", id)
//   userCol("custom_cards")     → collection(db, "artifacts", appId, "users", uid, "custom_cards")
const userPath = (...parts) => ["artifacts", firebaseConfig.appId, "users", state.user.uid, ...parts];
const userDoc = (...parts) => doc(db, ...userPath(...parts));
const userCol = (...parts) => collection(db, ...userPath(...parts));

// Cartas que NÃO devem contar na Pokédex (aparecem em Álbuns e na aba Treinadores).
// Nome em minúsculas, igual ao campo "Pokemon" da carta. Alternativa sem mexer aqui:
// adicione  "Pokedex": false  na carta dentro do JSON da coleção.
const POKEDEX_EXCLUDE = new Set(["floette ange"]);

// Valor da coleção: declarações aqui no topo porque o listener de login já as usa
const brl = (n) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const valueKey = () => `collection_value_v1:${state.user?.uid || "anon"}`;
let valueRun = null; // { cancelled } enquanto o cálculo roda

// Escapa texto para uso seguro dentro de atributos/HTML montados por template string
const escHTML = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));


// --- SISTEMA DE TOAST NOTIFICATIONS ---
function showToast(message, type = 'info', duration = 3500) {
    const container = document.getElementById("toast-container");
    if (!container) return;

    const toast = document.createElement("div");
    
    let config = {
        bg: "bg-slate-900/90 border-sky-500/50 text-sky-300 shadow-sky-500/10",
        icon: "fa-circle-info text-sky-400"
    };

    if (type === "success") {
        config = { bg: "bg-slate-900/90 border-emerald-500/50 text-emerald-300 shadow-emerald-500/10", icon: "fa-circle-check text-emerald-400" };
    } else if (type === "error" || type === "danger") {
        config = { bg: "bg-slate-900/90 border-rose-500/50 text-rose-300 shadow-rose-500/10", icon: "fa-circle-xmark text-rose-400" };
    } else if (type === "warning") {
        config = { bg: "bg-slate-900/90 border-amber-500/50 text-amber-300 shadow-amber-500/10", icon: "fa-triangle-exclamation text-amber-400" };
    }

    toast.className = `pointer-events-auto flex items-center gap-3 p-4 rounded-2xl border backdrop-blur-xl shadow-2xl transition-all duration-300 transform translate-y-4 opacity-0 ${config.bg}`;
    toast.innerHTML = `
        <i class="fa-solid ${config.icon} text-lg shrink-0"></i>
        <p class="text-xs font-medium text-slate-200 flex-1 leading-snug">${message}</p>
        <button class="text-slate-400 hover:text-slate-300 transition text-xs ml-2" onclick="this.parentElement.remove()">
            <i class="fa-solid fa-xmark"></i>
        </button>
    `;

    container.appendChild(toast);

    requestAnimationFrame(() => {
        toast.classList.remove("translate-y-4", "opacity-0");
        toast.classList.add("translate-y-0", "opacity-100");
    });

    setTimeout(() => {
        toast.classList.remove("translate-y-0", "opacity-100");
        toast.classList.add("translate-y-2", "opacity-0");
        setTimeout(() => toast.remove(), 300);
    }, duration);
}

// --- SISTEMA DE MODAL DE CONFIRMAÇÃO ASYNC ---
function showConfirmModal({ title = "Confirmação", message, confirmText = "Confirmar", cancelText = "Cancelar", type = "warning" }) {
    return new Promise((resolve) => {
        const modal = document.getElementById("custom-confirm-modal");
        const box = document.getElementById("custom-confirm-box");
        const iconBg = document.getElementById("confirm-icon-bg");
        const icon = document.getElementById("confirm-icon");
        const titleEl = document.getElementById("confirm-title");
        const msgEl = document.getElementById("confirm-message");
        const btnCancel = document.getElementById("confirm-btn-cancel");
        const btnOk = document.getElementById("confirm-btn-ok");

        titleEl.textContent = title;
        msgEl.textContent = message;
        btnCancel.textContent = cancelText;
        btnOk.textContent = confirmText;

        if (type === "danger") {
            iconBg.className = "w-12 h-12 rounded-2xl flex items-center justify-center mb-4 text-xl shadow-lg bg-rose-500/20 text-rose-400 border border-rose-500/30";
            icon.className = "fa-solid fa-trash";
            btnOk.className = "flex-1 py-3 bg-rose-500 text-white rounded-xl font-bold text-xs hover:bg-rose-400 transition shadow-lg shadow-rose-500/20";
        } else if (type === "warning") {
            iconBg.className = "w-12 h-12 rounded-2xl flex items-center justify-center mb-4 text-xl shadow-lg bg-amber-500/20 text-amber-400 border border-amber-500/30";
            icon.className = "fa-solid fa-triangle-exclamation";
            btnOk.className = "flex-1 py-3 bg-amber-500 text-slate-950 rounded-xl font-bold text-xs hover:bg-amber-400 transition shadow-lg shadow-amber-500/20";
        } else {
            iconBg.className = "w-12 h-12 rounded-2xl flex items-center justify-center mb-4 text-xl shadow-lg bg-sky-500/20 text-sky-400 border border-sky-500/30";
            icon.className = "fa-solid fa-circle-question";
            btnOk.className = "flex-1 py-3 bg-sky-500 text-slate-950 rounded-xl font-bold text-xs hover:bg-sky-400 transition shadow-lg shadow-sky-500/20";
        }

        modal.classList.remove("hidden");
        modal.classList.add("flex");

        requestAnimationFrame(() => {
            box.classList.remove("scale-95", "opacity-0");
            box.classList.add("scale-100", "opacity-100");
        });

        const close = (result) => {
            box.classList.remove("scale-100", "opacity-100");
            box.classList.add("scale-95", "opacity-0");
            setTimeout(() => {
                modal.classList.add("hidden");
                modal.classList.remove("flex");
                btnOk.onclick = null;
                btnCancel.onclick = null;
                resolve(result);
            }, 200);
        };

        btnOk.onclick = () => close(true);
        btnCancel.onclick = () => close(false);
    });
}

// --- DADOS DA COPA DO MUNDO 2026 ---
const copaData = [
  { id: "FWC", name: "Página Inicial", count: 20, start: 0, icon: "fa-globe" },
  { id: "MEX", name: "México", count: 20, iso: "mx" },
  { id: "RSA", name: "África do Sul", count: 20, iso: "za" },
  { id: "KOR", name: "Coréia do Sul", count: 20, iso: "kr" },
  { id: "CZE", name: "Rep. Tcheca", count: 20, iso: "cz" },
  { id: "CAN", name: "Canadá", count: 20, iso: "ca" },
  { id: "BIH", name: "Bósnia", count: 20, iso: "ba" },
  { id: "QAT", name: "Catar", count: 20, iso: "qa" },
  { id: "SUI", name: "Suiça", count: 20, iso: "ch" },
  { id: "BRA", name: "Brasil", count: 20, iso: "br" },
  { id: "MAR", name: "Marrocos", count: 20, iso: "ma" },
  { id: "HAI", name: "Haiti", count: 20, iso: "ht" },
  { id: "SCO", name: "Escócia", count: 20, iso: "gb-sct" },
  { id: "USA", name: "Estados Unidos", count: 20, iso: "us" },
  { id: "PAR", name: "Paraguai", count: 20, iso: "py" },
  { id: "AUS", name: "Austrália", count: 20, iso: "au" },
  { id: "TUR", name: "Turquia", count: 20, iso: "tr" },
  { id: "GER", name: "Alemanha", count: 20, iso: "de" },
  { id: "CUW", name: "Curaçao", count: 20, iso: "cw" },
  { id: "CIV", name: "Costa do Marfim", count: 20, iso: "ci" },
  { id: "ECU", name: "Equador", count: 20, iso: "ec" },
  { id: "NED", name: "Holanda", count: 20, iso: "nl" },
  { id: "JPN", name: "Japão", count: 20, iso: "jp" },
  { id: "SWE", name: "Suécia", count: 20, iso: "se" },
  { id: "TUN", name: "Tunísia", count: 20, iso: "tn" },
  { id: "BEL", name: "Bélgica", count: 20, iso: "be" },
  { id: "EGY", name: "Egito", count: 20, iso: "eg" },
  { id: "IRN", name: "Irã", count: 20, iso: "ir" },
  { id: "NZL", name: "Nova Zelândia", count: 20, iso: "nz" },
  { id: "ESP", name: "Espanha", count: 20, iso: "es" },
  { id: "CPV", name: "Cabo Verde", count: 20, iso: "cv" },
  { id: "KSA", name: "Arábia Saudita", count: 20, iso: "sa" },
  { id: "URU", name: "Uruguai", count: 20, iso: "uy" },
  { id: "FRA", name: "França", count: 20, iso: "fr" },
  { id: "SEN", name: "Senegal", count: 20, iso: "sn" },
  { id: "IRQ", name: "Iraque", count: 20, iso: "iq" },
  { id: "NOR", name: "Noruega", count: 20, iso: "no" },
  { id: "ARG", name: "Argentina", count: 20, iso: "ar" },
  { id: "ALG", name: "Argélia", count: 20, iso: "dz" },
  { id: "AUT", name: "Áustria", count: 20, iso: "at" },
  { id: "JOR", name: "Jordânia", count: 20, iso: "jo" },
  { id: "POR", name: "Portugal", count: 20, iso: "pt" },
  { id: "COD", name: "Congo", count: 20, iso: "cd" },
  { id: "UZB", name: "Uzbequistão", count: 20, iso: "uz" },
  { id: "COL", name: "Colômbia", count: 20, iso: "co" },
  { id: "ENG", name: "Inglaterra", count: 20, iso: "gb-eng" },
  { id: "CRO", name: "Croácia", count: 20, iso: "hr" },
  { id: "GHA", name: "Gana", count: 20, iso: "gh" },
  { id: "PAN", name: "Panamá", count: 20, iso: "pa" },
  { id: "CC", name: "Coca-Cola", count: 14, icon: "fa-bottle-water" }
];

state.copaStickers = new Set();
state.currentCopaTeam = null;

// --- FUNÇÕES DA COPA (DINÂMICAS) ---
function attachCopaListener() {
  if (!state.user) return;
  const docRef = userDoc("copa_2026", "stickers");
  
  if (state.unsubscribeMap['copa']) state.unsubscribeMap['copa']();
  
  state.unsubscribeMap['copa'] = onSnapshot(docRef, (snap) => {
    const data = snap.data() || {};
    state.copaStickers = new Set(Object.keys(data).filter(k => data[k]));
    
    if (state.currentView === 'copa') {
      renderCopaTeams();
      if(state.currentCopaTeam) renderCopaStickers(state.currentCopaTeam);
    }
  }, (err) => console.error("Erro na coleção da Copa:", err));
}

async function toggleCopaSticker(stickerId, isOwned) {
  if (!state.user) return;
  const docRef = userDoc("copa_2026", "stickers");
  try {
    await setDoc(docRef, { [stickerId]: !isOwned }, { merge: true });
  } catch (error) {
    console.error("Erro de Permissão (Copa):", error);
    showToast("Erro! O Firebase bloqueou a gravação.", "error");
  }
}

function renderCopaTeams() {
  const grid = document.querySelector("#copa-teams-grid");
  if (!grid) return;
  grid.innerHTML = "";
  
  let totalStickers = 0;
  let totalOwned = 0;

  copaData.forEach(team => {
    totalStickers += team.count;
    let startIdx = team.start !== undefined ? team.start : 1;
    let endIdx = startIdx + team.count - 1;
    for(let i = startIdx; i <= endIdx; i++) {
        if(state.copaStickers.has(`${team.id}${i}`)) totalOwned++;
    }
  });

  const query = state.copaSearch || "";
  const filteredTeams = copaData.filter(team => {
      if (!query) return true;
      const searchVal = query.toLowerCase();
      return team.name.toLowerCase().includes(searchVal) || 
             team.id.toLowerCase().includes(searchVal) || 
             searchVal.startsWith(team.id.toLowerCase());
  });

  filteredTeams.forEach(team => {
    let ownedInTeam = 0;
    let startIdx = team.start !== undefined ? team.start : 1;
    let endIdx = startIdx + team.count - 1;
    
    for(let i = startIdx; i <= endIdx; i++) {
        if(state.copaStickers.has(`${team.id}${i}`)) ownedInTeam++;
    }

    const pct = Math.round((ownedInTeam / team.count) * 100) || 0;
    
    const flagHTML = team.iso 
        ? `<img referrerpolicy="no-referrer" src="https://flagcdn.com/w40/${team.iso}.png" class="w-8 h-6 rounded-sm object-cover shadow-sm border border-slate-700" alt="${team.name}" width="32" height="24" loading="lazy" decoding="async">`
        : `<div class="w-8 h-6 rounded-sm bg-slate-800 flex items-center justify-center border border-slate-700"><i class="fa-solid ${team.icon} text-emerald-500 text-xs"></i></div>`;

    const btn = document.createElement("button");
    btn.className = "group p-4 bg-slate-800/50 border border-slate-700 rounded-2xl text-left hover:border-emerald-500 transition shadow-xl relative overflow-hidden";
    
    btn.innerHTML = `
      <div class="flex justify-between items-start mb-3">
        <div class="flex items-center gap-3">
          ${flagHTML}
          <div>
            <h4 class="font-bold text-white text-sm group-hover:text-emerald-400 transition">${team.name}</h4>
            <p class="text-[10px] text-slate-400 font-mono">${team.id}</p>
          </div>
        </div>
        <div class="flex flex-col items-end">
          <span class="text-[11px] font-black ${pct === 100 ? 'text-emerald-400' : 'text-slate-200'} transition">
            ${ownedInTeam} / ${team.count}
          </span>
          <span class="text-[11px] font-bold opacity-60 text-slate-400">${pct}%</span>
        </div>
      </div>
      <div class="mt-2 w-full h-1 bg-slate-700 rounded-full overflow-hidden">
        <div class="h-full ${pct === 100 ? 'bg-emerald-400' : 'bg-emerald-600'} transition-all duration-500" style="width: ${pct}%"></div>
      </div>
    `;
    
    btn.onclick = () => {
      state.currentCopaTeam = team.id;
      document.querySelector("#copa-teams-grid").classList.add("hidden");
      document.querySelector("#copa-details").classList.remove("hidden");
      state.copaSearch = "";
      const searchInput = document.querySelector("#copa-search");
      if(searchInput) searchInput.value = "";
      renderCopaStickers(team.id);
    };
    grid.appendChild(btn);
  });
  
  const globalPct = Math.round((totalOwned / totalStickers) * 100) || 0;
  document.querySelector("#copa-progress-bar").style.width = `${globalPct}%`;
  document.querySelector("#copa-stats-text").textContent = `${totalOwned} / ${totalStickers} (${globalPct}%)`;
}

function renderCopaStickers(teamId) {
  const team = copaData.find(t => t.id === teamId);
  const grid = document.querySelector("#copa-stickers-grid");
  grid.innerHTML = "";
  
  const flagHTML = team.iso 
      ? `<img referrerpolicy="no-referrer" src="https://flagcdn.com/w40/${team.iso}.png" class="w-8 h-6 rounded object-cover shadow-sm mr-3 border border-slate-700" alt="${team.name}" width="32" height="24" loading="lazy" decoding="async">`
      : `<i class="fa-solid ${team.icon || 'fa-futbol'} text-emerald-500 text-xl mr-3"></i>`;
      
  document.querySelector("#copa-details-title").innerHTML = `<div class="flex items-center">${flagHTML} <span>${team.name}</span></div>`;
  
  let ownedInTeam = 0;
  let startIdx = team.start !== undefined ? team.start : 1;
  let endIdx = startIdx + team.count - 1;

  for(let i = startIdx; i <= endIdx; i++) {
    const stickerId = `${team.id}${i}`;
    const isOwned = state.copaStickers.has(stickerId);
    if(isOwned) ownedInTeam++;

    const btn = document.createElement("button");
    const displayNum = team.id === "FWC" && i < 10 ? `0${i}` : i; 
    
    btn.className = `aspect-square flex flex-col items-center justify-center rounded-xl font-bold text-sm border-2 transition-all duration-200 transform hover:scale-105 active:scale-95 ${
      isOwned 
        ? 'bg-emerald-500/20 border-emerald-500 text-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.3)]' 
        : 'bg-slate-800 border-slate-700 text-slate-400 hover:border-slate-500 hover:text-slate-300'
    }`;
    
    btn.innerHTML = `<span>${displayNum}</span>`;
    btn.onclick = () => { toggleCopaSticker(stickerId, isOwned); };
    grid.appendChild(btn);
  }
  
  document.querySelector("#copa-details-subtitle").textContent = `${ownedInTeam} de ${team.count} completas`;
}

document.querySelector("#close-copa-details").onclick = () => {
  state.currentCopaTeam = null;
  document.querySelector("#copa-details").classList.add("hidden");
  document.querySelector("#copa-teams-grid").classList.remove("hidden");
};

// --- UTILITÁRIOS ---
function getBaseName(fullName) {
  if (!fullName) return "";
  let cleaned = fullName.trim();

  // 1. Caso especial: Unown (cobre todas as letras A-Z e palavras como FLASH, RETURN, etc.)
  if (/^Unown\b/i.test(cleaned)) {
    return "Unown";
  }

  // 2. Remove colchetes ou parênteses e tudo que vier depois (ex: "Pikachu [World Championships", "Deoxys (Ataque)")
  cleaned = cleaned.replace(/[\[\(].*$/g, '');

  // 3. Remove complementos promocionais "with ...", "at the ...", "- STAFF", etc.
  cleaned = cleaned.replace(/\s+with\s+.+$/i, '');
  cleaned = cleaned.replace(/\s+at(\s+the)?\s+.+$/i, '');
  cleaned = cleaned.replace(/[-\s]+(STAFF|PRERELEASE)\b.*$/i, '');

  // 4. Remove prefixos promocionais e de eventos (ex: "Pokémon RUN Pikachu", "Special Delivery Pikachu")
  cleaned = cleaned.replace(/^(Pok[eé]mon\s+RUN|Special\s+Delivery)\s+/i, '');

  // 5. Remove prefixos de treinadores com apóstrofo (ex: "Cynthia's Garchomp", "Rocket's Snorlax", "Brock's Zubat")
  cleaned = cleaned.replace(/^[A-Za-z0-9.\s]+['’]s\s+/i, '');

  // 6. Remove prefixos de formas regionais (Alolan, Galarian, Hisuian, Paldean)
  cleaned = cleaned.replace(/^(Alolan|Galarian|Hisuian|Paldean|Alola|Galar|Hisui|Paldea)\s+/i, '');

  // 7. Formas do Rotom (como prefixo ex: "Frost Rotom", ou como sufixo ex: "Rotom Calor")
  cleaned = cleaned.replace(/^(Frost|Heat|Wash|Mow|Fan|Ventilador|Calor|Lavagem|Corte|Congelador|Gelo)\s+Rotom\b/i, 'Rotom');
  cleaned = cleaned.replace(/\bRotom\s+(Ventilador|Calor|Lavagem|Corte|Congelador|Gelo|Fan|Heat|Wash|Mow|Frost)\b/i, 'Rotom');

  // 8. Formas do Pikachu (Surfista, Voador / Surfing, Flying)
  cleaned = cleaned.replace(/\bPikachu\s+(Surfista|Voador|Surfing|Flying)\b/i, 'Pikachu');
  cleaned = cleaned.replace(/^(Surfing|Flying|Surfista|Voador)\s+Pikachu\b/i, 'Pikachu');

  // 9. Formas do Calyrex (Cavaleiro Espectral, Cavaleiro Glacial / Shadow Rider, Ice Rider)
  cleaned = cleaned.replace(/^(Shadow|Ice)\s+Rider\s+/i, '');
  cleaned = cleaned.replace(/[-\s]+Cavaleiro\s+(Espectral|Glacial)\b/gi, '');
  cleaned = cleaned.replace(/[-\s]+(Shadow|Ice)\s+Rider\b/gi, '');

  // 10. Estilos de combate / Urshifu (Golpe Decisivo, Golpe Fluido / Single Strike, Rapid Strike)
  cleaned = cleaned.replace(/^(Single|Rapid)\s+Strike\s+/i, '');
  cleaned = cleaned.replace(/\s+(Golpe\s+(Decisivo|Fluido)|(Single|Rapid)\s+Strike)\b/gi, '');

  // 11. Remove sufixos de cartas especiais e mecânicas do TCG (V, VMAX, V-ASTRO, TURBO, EX, GX, etc.)
  cleaned = cleaned.replace(/[-\s]+(V-ASTRO|V-?STAR|VMAX|V-UNION|V|TAG\s+TEAM|ex\s+Tera|Tera\s+ex|Tera|EX|ex|GX|TURBO|BREAK|LV\.?\s*X|Prime|LEGEND|Estrela\s+Prisma|Prism\s+Star|Lua\s+Sangrenta|Bloodmoon)\b/gi, '');

  // 12. Sufixo "Star" / estrela (Gold Star Pokémon ex: "Raikou Star", "Torchic *")
  cleaned = cleaned.replace(/\s+(Star|\*|★)\s*$/i, '');

  // 13. Sufixos SP e Megaevoluções (ex: "Absol G", "Butterfree FB", "Milotic C", "Charizard X")
  cleaned = cleaned.replace(/\s+(FB|GL|SP|E4|[GCXY])\s*$/i, '');

  // 14. Modificadores e cores como prefixo (Mega, Dark, Shining, Radiant, Sparkling, Primal, etc.)
  cleaned = cleaned.replace(/^(Mega|M|Dark|Light|Shining|Radiant|Radiante|Sparkling|Luminescente|Primal|Primitivo|Black|White|Preto|Branco|Equipe\s+Rocket|Team\s+Rocket)[-\s]+/i, '');

  // 15. Modificadores e cores como sufixo (ex: "Alakazam Radiante", "Celebi Luminescente", "Gyarados Sombrio", "Groudon Primitivo", "Kyurem Preto")
  cleaned = cleaned.replace(/\s+(Radiante|Radiant|Luminescente|Luminoso|Shining|Brilhante|Sparkling|Sombrio|Dark|Light|Primitivo|Primal|Preto|Branco|Black|White)\b/gi, '');

  // 16. Normaliza Nidoran (ex: "Nidoran Fêmea" / "Macho" -> "Nidoran", e "Nidoran ♀" -> "Nidoran♀")
  cleaned = cleaned.replace(/Nidoran\s+(F[eê]mea|Macho|Female|Male)\b/gi, 'Nidoran');
  cleaned = cleaned.replace(/Nidoran\s+([♀♂])/gi, 'Nidoran$1');

  // 17. Remove donos/equipes após "da", "do", "de" (ex: "Nidoran♀ da Equipe Rocket" -> "Nidoran♀")
  cleaned = cleaned.replace(/\s+(da|do|de)\s+.+$/i, '');

  // 18. Formas e estilos gerais restantes
  cleaned = cleaned.replace(/\s+M[aá]scara\s+.+$/i, '');
  cleaned = cleaned.replace(/\s+(Estilo|Forma)\s+.+$/i, '');

  // 19. Segunda limpeza de mecânicas caso tenham ficado expostas após remoção de estilos (ex: "Urshifu Golpe Decisivo-VMAX")
  cleaned = cleaned.replace(/[-\s]+(V-ASTRO|V-?STAR|VMAX|V-UNION|V|EX|ex|GX|TURBO|BREAK|LV\.?\s*X)\b/gi, '');

  return cleaned.trim().replace(/\s+/g, ' ');
}
// Agrupa variações de cartas de um mesmo treinador (ex: "Misty's Determination" -> "Misty")
function getTrainerGroupName(fullName) {
  if (!fullName) return "Desconhecido";
  let name = fullName.trim();

  // 1. Padrões em inglês: "Misty's Determination" -> "Misty"
  if (name.includes("'s ")) {
    name = name.split("'s ")[0].trim();
  } else if (name.includes("’s ")) {
    name = name.split("’s ")[0].trim();
  }

  // 2. Padrões em português: "Determinação da Misty" -> "Misty"
  const ptPrefixRegex = /^(Determinação|Favor|Ordens|Pesquisa|Estratégia|Convite|Ajuda|Conselho|Ambição|Carinho|Resolução|Compaixão|Entusiasmo|Vitalidade|Bênção|Intuição|Sentimento|Truque|Esquema|Astúcia|Ginga|Estilo)\s+(da|do|de)\s+/i;
  name = name.replace(ptPrefixRegex, '');

  // 3. Remove sufixos comuns
  name = name.replace(/\s(Apoiador|Item|Estádio|Ferramenta|Supporter|Stadium|Tool)\b/gi, '');

  return name.trim();
}
// Verifica se uma carta é Treinador/Item (não pertence às espécies da Pokédex nacional)
function isTrainerCard(card) {
  if (!card || !card.Pokemon) return false;
  const baseName = getBaseName(card.Pokemon).toLowerCase();
  // Se bater com alguma espécie de Pokémon oficial, é Pokémon. Caso contrário, é Treinador/Item/Estádio/etc.
  const isPokemon = state.pokedexSpecies.some(s => s.name?.english?.toLowerCase() === baseName);
  return !isPokemon;
}
// --- FUNÇÃO ANTI-DUPLICAÇÃO DE CARTAS ---
function isDuplicateCard(pokemonName, colName, cardNumber) {
    if (!pokemonName || !colName || !cardNumber) return false;
    
    const p1 = pokemonName.trim().toLowerCase();
    const c1 = colName.trim().toLowerCase();
    const n1 = cardNumber.toString().trim().toLowerCase();
    const n1Clean = n1.replace(/^0+/, '').split('/')[0];

    let found = false;

    Object.values(state.collections).forEach(col => {
        if (found) return;
        col.cards.forEach(card => {
            if (found) return;
            const p2 = (card.Pokemon || "").trim().toLowerCase();
            const c2 = (card.Coleção || "").trim().toLowerCase();
            const n2 = (card.Número || "").toString().trim().toLowerCase();
            const n2Clean = n2.replace(/^0+/, '').split('/')[0];

            const samePokemon = (p1 === p2) || (getBaseName(p1) === getBaseName(p2));
            const sameCollection = (c1 === c2) || c1.includes(c2) || c2.includes(c1);
            const sameNumber = (n1 === n2) || (n1Clean === n2Clean && n1Clean !== "");

            if (samePokemon && sameCollection && sameNumber) {
                found = true;
            }
        });
    });

    return found;
}

// Preenche a caixa de seleção de coleções temáticas no modal de adicionar
function populateThematicSelectInAddModal() {
    const select = document.querySelector("#new-card-thematic-select");
    if (!select) return;
    select.innerHTML = '<option value="">Selecione uma existente...</option>';
    
    Object.values(state.thematicCollections).sort((a,b) => a.name.localeCompare(b.name)).forEach(col => {
        const opt = document.createElement("option");
        opt.value = col.id;
        opt.textContent = col.name;
        select.appendChild(opt);
    });

    const input = document.querySelector("#new-card-thematic-input");
    if (input) input.value = "";
}

// --- AUTENTICAÇÃO ---
$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("#login-email").value.trim();
  const pass = $("#login-pass").value;
  const btn = $("#login-btn");
  $("#login-error").classList.add("hidden");
  btn.disabled = true;
  try { 
      await signInWithEmailAndPassword(auth, email, pass); 
      showToast("Bem-vindo, Treinador!", "success");
  } catch (err) { 
      $("#login-error").classList.remove("hidden"); 
  } finally {
      btn.disabled = false;
  }
});

const doLogout = () => {
    signOut(auth);
    $("#login-pass").value = "";
    showToast("Sessão encerrada.", "info");
};
$("#logout-btn").addEventListener("click", doLogout);
$("#logout-btn-m")?.addEventListener("click", doLogout);
$("#toggle-pass")?.addEventListener("click", () => {
  const inp = $("#login-pass"), show = inp.type === "password";
  inp.type = show ? "text" : "password";
  $("#toggle-pass").innerHTML = `<i class="fa-regular ${show ? "fa-eye-slash" : "fa-eye"}"></i>`;
  $("#toggle-pass").setAttribute("aria-label", show ? "Ocultar senha" : "Mostrar senha");
});

// ✅ CORREÇÃO CRÍTICA DO STATUS DE AUTENTICAÇÃO
onAuthStateChanged(auth, (user) => {
  if (user && ALLOWED_UIDS.includes(user.uid)) {
    state.user = user;
    try { localStorage.setItem(SESSION_FLAG, "1"); } catch {}
    document.documentElement.classList.remove("has-session");
    $("#login-screen").classList.add("hidden");
    $("#main-content").classList.remove("hidden");
    const email = user.email || "";
    if ($("#user-email")) $("#user-email").textContent = email;
    if ($("#user-avatar")) $("#user-avatar").textContent = (email[0] || "T").toUpperCase();
    applyRoute(readRoute(), { push: false });
    loadUserTheme(user);
    
    Object.values(state.unsubscribeMap).forEach(unsub => unsub());
    state.unsubscribeMap = {};

    renderValueSummary();
    loadData();
    attachPokedexPrefsListener();
    attachCopaListener(); 
    attachThematicListener(); 
    attachBindersListener();
    attachTrainerPrefsListener(); // <-- Adicione esta linha
  } else {
    if (valueRun) valueRun.cancelled = true;
    state.user = null;
    try { localStorage.removeItem(SESSION_FLAG); } catch {}
    document.documentElement.classList.remove("has-session");
    renderValueSummary();
    $("#login-screen").classList.remove("hidden"); // <-- CORRIGIDO! Mantém a tela de login visível para deslogados
    $("#main-content").classList.add("hidden");
    Object.values(state.unsubscribeMap).forEach(unsub => unsub());
    state.unsubscribeMap = {};
  }
});

// --- NAVEGAÇÃO ---
const VIEWS = ["home", "albums", "pokedex", "trainers", "copa", "tcgdex", "custom-col", "binders"];
const VIEW_TITLES = { home: "Início", albums: "Álbuns", pokedex: "Pokédex", trainers: "Treinadores", copa: "Copa 2026", tcgdex: "TCGdex", "custom-col": "Minhas Coleções", binders: "Binders" };

// ── Rotas no endereço (#pokedex, #albums/151…): F5 e o botão "voltar" do celular mantêm a tela ──
const SESSION_FLAG = "pm_session_v1";
function readRoute() {
  const [view, album] = decodeURIComponent(location.hash.replace(/^#\/?/, "")).split("/");
  return { view: VIEWS.includes(view) ? view : "home", album: view === "albums" && album ? album : null, binder: view === "binders" && album ? album : null };
}
function setRoute(route) {
  const h = "#" + route;
  if (location.hash !== h) history.pushState(null, "", h);
}
function applyRoute({ view, album, binder }) {
  switchView(view, { push: false });
  if (view === "binders") { if (binder) openBinder(binder, { push: false }); else closeBinder({ push: false }); return; }
  if (view !== "albums") return;
  if (album) {
    if (state.collections[album]) openCollection(album, { push: false });
    else state.pendingAlbum = album; // dados ainda carregando: abre quando chegarem
  } else if (state.currentCollection) closeCollection({ push: false });
}
function openPendingAlbum() {
  const id = state.pendingAlbum;
  if (!id || !state.collections[id]) return;
  state.pendingAlbum = null;
  if (state.currentView === "albums") openCollection(id, { push: false });
}
window.addEventListener("popstate", () => applyRoute(readRoute()));

function switchView(view, { push = true } = {}) {
  if (!VIEWS.includes(view)) view = "home";
  state.currentView = view;
  if (push) setRoute(view === "albums" && state.currentCollection ? `albums/${state.currentCollection}` : view === "binders" && state.currentBinder ? `binders/${state.currentBinder}` : view);
  window.scrollTo({ top: 0, behavior: 'instant' });
  document.querySelectorAll(".view-tab").forEach(t => {
    const on = t.dataset.view === view;
    t.classList.toggle("is-active", on);
    if (on) t.setAttribute("aria-current", "page"); else t.removeAttribute("aria-current");
  });
  VIEWS.forEach(v => $(`#view-${v}`)?.classList.add("hidden"));
  const sec = $(`#view-${view}`);
  sec?.classList.remove("hidden");
  sec?.classList.remove("view-enter"); void sec?.offsetWidth; sec?.classList.add("view-enter");
  const mt = $("#mobile-title"); if (mt) mt.textContent = view === "home" ? "PokeManager" : VIEW_TITLES[view];
  const pt = $("#page-title"); if (pt) pt.textContent = VIEW_TITLES[view];
  document.title = `${VIEW_TITLES[view]} · PokeManager`;
  $("#more-menu")?.classList.add("hidden");
  $("#more-btn")?.classList.toggle("is-active", ["trainers", "copa", "tcgdex", "binders"].includes(view));

  if (view === "home") {
    renderHome();
  } else if (view === "pokedex") {
    openSpeciesView("#pokedex-grid", () => { if (state.currentView === "pokedex") renderPokedex(); });
  } else if (view === "trainers") {
    openSpeciesView("#trainers-grid", () => { if (state.currentView === "trainers") renderTrainers(); });
  } else if (view === "copa") {
    renderCopaTeams();
  } else if (view === "tcgdex") {
    ensurePokedex().catch(() => {}); // nomes japoneses ↔ inglês dependem da Pokédex
  } else if (view === "binders") {
    renderBindersView();
  } else if (view === "custom-col") {
    renderThematicAlbums();
    // A ordenação das cartas temáticas usa o nº da Pokédex: carrega em segundo plano e redesenha
    if (!state.pokedexSpecies.length) ensurePokedex().then(() => {
      if (state.currentView === "custom-col" && state.currentThematicCollection) renderThematicCards();
    }).catch(() => {});
  }
}

document.querySelectorAll(".view-tab").forEach(tab => {
  tab.addEventListener("click", () => switchView(tab.dataset.view));
});
document.addEventListener("click", (e) => {
  const g = e.target.closest("[data-goto]");
  if (g) switchView(g.dataset.goto);
  const more = $("#more-menu");
  if (more && !more.classList.contains("hidden") && !e.target.closest("#more-menu, #more-btn")) more.classList.add("hidden");
});
$("#more-btn")?.addEventListener("click", () => {
  const m = $("#more-menu"); m.classList.toggle("hidden");
  $("#more-btn").setAttribute("aria-expanded", String(!m.classList.contains("hidden")));
});
// Botão "voltar ao topo" só aparece depois de rolar
const toTop = $("#to-top");
toTop?.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
window.addEventListener("scroll", () => toTop?.classList.toggle("show", window.scrollY > 700), { passive: true });


document.querySelectorAll(".trainers-filter-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".trainers-filter-btn").forEach(b => {
      b.className = "trainers-filter-btn px-4 py-1.5 rounded-lg text-[10px] font-bold uppercase text-slate-400 hover:text-white transition";
    });
    btn.className = "trainers-filter-btn px-4 py-1.5 rounded-lg text-[10px] font-bold uppercase transition bg-slate-600 text-white shadow";
    state.trainersFilter = btn.dataset.filter;
    renderTrainers();
  });
});

// Pesquisas com Debounce (Digitação instantânea sem travamento)
$("#card-search")?.addEventListener("input", debounce((e) => { 
  state.searchQuery = e.target.value.toLowerCase(); 
  renderCards(); 
}, 200));

$("#pokedex-search")?.addEventListener("input", debounce((e) => { 
  state.pokedexSearch = e.target.value.toLowerCase(); 
  renderPokedex(); 
}, 250));

$("#trainers-search")?.addEventListener("input", debounce((e) => { 
  state.trainersSearch = e.target.value.toLowerCase().trim(); 
  renderTrainers(); 
}, 250));
$("#album-search")?.addEventListener("input", debounce((e) => { 
  state.albumSearch = e.target.value.toLowerCase().trim(); 
  renderAlbums(); 
}, 200));
$("#album-sort")?.addEventListener("change", (e) => {
  state.albumSort = e.target.value;
  renderAlbums();
});

// --- PESQUISA RÁPIDA: agora tudo passa pela paleta de comandos (Ctrl/⌘ + K) ---
window.openFloatSearch = () => openPalette();

document.querySelector("#copa-search")?.addEventListener("input", debounce((e) => { 
  state.copaSearch = e.target.value.toLowerCase().trim(); 
  renderCopaTeams(); 
}, 250));

document.querySelectorAll(".pokedex-filter-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".pokedex-filter-btn").forEach(b => {
      b.className = "pokedex-filter-btn px-4 py-1.5 rounded-lg text-[10px] font-bold uppercase text-slate-400 hover:text-white transition";
    });
    btn.className = "pokedex-filter-btn px-4 py-1.5 rounded-lg text-[10px] font-bold uppercase transition bg-slate-600 text-white shadow";
    state.pokedexFilter = btn.dataset.filter;
    renderPokedex();
  });
});

// --- LÓGICA DE DADOS OTIMIZADA ---
// Cartas dos arquivos data/*.json (não dependem do login): começam a baixar assim que o
// script abre, em paralelo com a verificação do login. Na 2ª visita saem do IndexedDB.
let staticCardsPromise = null;
function getStaticCards() {
  if (!staticCardsPromise) staticCardsPromise = loadStaticCards();
  return staticCardsPromise;
}
async function loadStaticCards() {
  try {
    // 1. Lista de coleções (index.json). O pokedex.json (~1 MB) só é baixado
    //    quando alguém precisa dele (aba Pokédex/Treinadores etc.): veja ensurePokedex().
    const indexRes = await fetch("./data/index.json");
    const listaColecoes = await indexRes.json();
    state.colecoesIndex = listaColecoes; // Guarda a lista de logos e nomes

    // 2. Todos os JSONs de coleções da pasta 'data/' em paralelo
    const carregarColecoes = () => Promise.all(listaColecoes.map(async (col) => {
      try {
        const res = await fetch(`./data/${col.arquivo}`);
        if (!res.ok) { console.warn(`Coleção não carregada (${res.status}): ./data/${col.arquivo}`); return []; }
        const cartas = await res.json();
        // Garante que o nome da coleção no card seja o nome oficial do index
        const tcg = col.tcg || DEFAULT_TCG;
        return cartas.map(c => ({ ...c, Coleção: c.Coleção || col.name, TCG: c.TCG || tcg }));
      } catch (err) {
        console.warn(`Aviso: Não foi possível carregar ./data/${col.arquivo}`, err);
        return [];
      }
    }));

    // A chave inclui a lista de coleções: mudou o index.json, o cache se renova sozinho
    const cacheKey = DATA_VERSION + "|" + listaColecoes.map(c => `${c.id}:${c.tcg || ""}`).join(",");
    const cached = await idbGet(cacheKey);
    const cards = cached || (await carregarColecoes()).flat();
    if (!cached && cards.length) idbSet(cacheKey, [...cards]);
    return cards;
  } catch (e) {
    console.error("Erro ao carregar dados modulares:", e);
    staticCardsPromise = null; // permite tentar de novo
    return [];
  }
}

async function loadData() {
  const user = state.user;
  if (!user) { processTCGJson(await getStaticCards()); return; }

  // Pedidos ao servidor saem já, em paralelo com o resto
  const customRef = userCol("custom_cards"), colsRef = userCol("collections");
  const customServer = getDocs(customRef).catch((err) => { console.error("Erro ao carregar cartas customizadas:", err); return null; });
  const colsServer = getDocs(colsRef).catch((err) => { console.error("Erro ao carregar progresso das coleções:", err); return null; });

  const staticCards = await getStaticCards();
  let customKey = null, lastCols = null;
  // Junta cartas oficiais + avulsas; só reprocessa se as avulsas mudaram
  const build = (snap) => {
    const custom = [];
    snap?.forEach(docSnap => {
      const cardData = docSnap.data();
      cardData.customId = docSnap.id;
      cardData.TCG = cardData.TCG || DEFAULT_TCG;
      custom.push(cardData);
    });
    const key = JSON.stringify(custom);
    if (key === customKey) return false;
    customKey = key;
    processTCGJson([...staticCards, ...custom]);
    return true;
  };

  // 1) Mostra na hora o que está salvo no aparelho
  build(await getDocsFromCache(customRef).catch(() => null));
  const colsCached = await getDocsFromCache(colsRef).catch(() => null);
  if (colsCached && !colsCached.empty) { lastCols = colsCached; applyCollectionsSnapshot(colsCached); }

  // 2) Atualiza com o servidor
  const [customSnap, colsSnap] = await Promise.all([customServer, colsServer]);
  if (state.user !== user) return; // saiu no meio do caminho
  if (customSnap && build(customSnap) && lastCols && !colsSnap) applyCollectionsSnapshot(lastCols);
  if (colsSnap) applyCollectionsSnapshot(colsSnap);
  setTimeout(syncAutoMastersets, 0);
}


// ── Pokédex sob demanda ──
// pokedex.json só é baixado na primeira vez que algo precisa dele; o service worker guarda
// uma cópia, então nas próximas aberturas (e offline) ele sai do cache.
let pokedexPromise = null;
function ensurePokedex() {
  if (state.pokedexSpecies.length) return Promise.resolve(state.pokedexSpecies);
  if (!pokedexPromise) {
    pokedexPromise = fetch("./pokedex.json")
      .then((r) => { if (!r.ok) throw new Error(`pokedex.json: HTTP ${r.status}`); return r.json(); })
      .then((data) => {
        data.sort((a, b) => a.id - b.id);
        state.pokedexSpecies = data;
        const st = document.querySelector("#pokedex-status span");
        if (st) st.textContent = "Pokedex base sincronizada.";
        return data;
      })
      .catch((err) => { pokedexPromise = null; throw err; }); // permite tentar de novo
  }
  return pokedexPromise;
}

// Baixa a Pokédex (se preciso) e agrupa as cartas por espécie / treinador
async function ensureSpeciesIndex() {
  await ensurePokedex();
  if (!state.speciesIndexed) indexSpeciesCards(state.cardsJson);
}

// Mostra "carregando" na grade, indexa e desenha; em caso de erro oferece tentar de novo
function openSpeciesView(gridSel, render) {
  if (state.speciesIndexed) { render(); return; }
  const grid = $(gridSel);
  if (grid) grid.innerHTML = `<div class="col-span-full py-12 text-center text-slate-400 text-xs" role="status"><i class="fa-solid fa-circle-notch animate-spin mr-2"></i>Carregando Pokédex…</div>`;
  ensureSpeciesIndex().then(render).catch((err) => {
    console.error("Erro ao carregar a Pokédex:", err);
    if (grid) {
      grid.innerHTML = `<div class="col-span-full py-12 text-center text-slate-400 text-xs">Não foi possível carregar a Pokédex. <button type="button" class="retry-pokedex underline text-sky-400 hover:text-sky-300">Tentar de novo</button></div>`;
      grid.querySelector(".retry-pokedex")?.addEventListener("click", () => openSpeciesView(gridSel, render));
    }
    showToast("Não foi possível carregar a Pokédex.", "error");
  });
}

function processTCGJson(json) {
  state.cardsJson = json;
  state.speciesIndexed = false;
  state.pokedexCardsBySpecies = {};
  state.trainersCardsByName = {};
  state.allCardsMap.clear();

  // Agrupa por coleção numa única passada (antes era um filter por coleção: 137 × 20 mil)
  const byCollection = new Map();
  json.forEach(card => {
    // Guarda no mapa rápido O(1). Números repetidos no mesmo set (ex.: "001/165" do Bulbasaur
    // e da Energia Galaxy Holo) ganham o nome no ID, para cada carta ser marcada separadamente.
    let id = cardIdOf(card);
    if (state.allCardsMap.has(id)) {
      const base = `${id}~${String(card.Pokemon ?? "").trim()}`;
      id = base;
      for (let k = 2; state.allCardsMap.has(id); k++) id = `${base}~${k}`;
    }
    Object.defineProperty(card, "__id", { value: id, writable: true, configurable: true, enumerable: false });
    state.allCardsMap.set(id, card);
    if (!card.Coleção) return;
    let arr = byCollection.get(card.Coleção);
    if (!arr) byCollection.set(card.Coleção, (arr = []));
    arr.push(card);
  });

  state.collections = {};

  [...byCollection.keys()].sort().forEach(name => {
    const filteredCards = byCollection.get(name);
    const id = name.replace(/[\s/]/g, '').toLowerCase();
    const tcgsDoAlbum = new Set(filteredCards.map(tcgOf));
    if (tcgsDoAlbum.size > 1) console.warn(`A coleção "${name}" aparece em mais de um TCG (${[...tcgsDoAlbum].join(", ")}). Use nomes únicos no index.json.`);
    state.collections[id] = { name, cards: filteredCards, owned: new Set(), tcg: filteredCards.length ? tcgOf(filteredCards[0]) : DEFAULT_TCG };
  });

  renderAlbums();
  openPendingAlbum();
  if (state.currentCollection && state.collections[state.currentCollection]) renderCards();

  // Se a Pokédex já foi baixada, reindexa na hora; senão isso acontece quando a aba abrir
  if (state.pokedexSpecies.length) {
    indexSpeciesCards(json);
    renderPokedex();
    renderTrainers();
  }
}

// Agrupa as cartas de Pokémon por espécie e o restante (Treinador/Item/Estádio) por nome
function indexSpeciesCards(json) {
  state.pokedexCardsBySpecies = {};
  state.trainersCardsByName = {};

  const speciesMap = {};
  state.pokedexSpecies.forEach(s => {
    const engLower = s.name.english.toLowerCase();
    speciesMap[engLower] = s.name.english;
    state.pokedexCardsBySpecies[s.name.english] = [];

    if (s.id === 29) {
      speciesMap["nidoran♀"] = s.name.english;
      speciesMap["nidoran ♀"] = s.name.english;
      speciesMap["nidoran f"] = s.name.english;
      speciesMap["nidoran-f"] = s.name.english;
    } else if (s.id === 32) {
      speciesMap["nidoran♂"] = s.name.english;
      speciesMap["nidoran ♂"] = s.name.english;
      speciesMap["nidoran m"] = s.name.english;
      speciesMap["nidoran-m"] = s.name.english;
    }
  });

  // Lista de espécies oficiais para busca Tag-Team e Master Set
  const officialSpeciesKeys = Object.keys(speciesMap);
  const speciesRegex = {};
  officialSpeciesKeys.forEach(k => { speciesRegex[k] = new RegExp(`(?:^|\\W)(${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?:\\W|$)`, "i"); });

  json.forEach(card => {
    // Pokédex e Treinadores são exclusivos de Pokémon: cartas de outros TCGs só entram nos Álbuns
    if (tcgOf(card) !== DEFAULT_TCG) return;
    // Excluída da Pokédex = tratada como não-Pokémon (vai para Treinadores)
    const excluded = card.Pokedex === false || POKEDEX_EXCLUDE.has(String(card.Pokemon).toLowerCase().trim()) || POKEDEX_EXCLUDE.has(getBaseName(card.Pokemon).toLowerCase().trim());

    const baseNameRaw = getBaseName(card.Pokemon).toLowerCase();
    let isPokemon = false;

    // Nidoran: as cartas usam só "Nidoran" para os dois. Macho (♂) é o nº 32; o restante é o nº 29 (fêmea)
    if (!excluded && /(?:^|[^a-z])nidoran/i.test(card.Pokemon)) {
      const male = /macho|♂|\bmale\b|nidoran[\s-]?m\b|nidorand\b/i.test(card.Pokemon);
      const sp = state.pokedexSpecies.find(x => x.id === (male ? 32 : 29));
      if (sp) {
        const list = state.pokedexCardsBySpecies[sp.name.english] ||= [];
        if (!list.includes(card)) list.push(card);
        return;
      }
    }

    // Procura todos os Pokémons incluídos no nome da carta (Ex: "Pikachu & Zekrom")
    if (!excluded) officialSpeciesKeys.forEach(speciesKey => {
      // Escapa caracteres especiais e usa verificação exata de palavra (impede que 'Pawmo' valide 'Pawmot' ou 'Mew' valide 'Mewtwo')
      const regex = speciesRegex[speciesKey];
      
      if (regex.test(baseNameRaw)) {
        const officialName = speciesMap[speciesKey];
        if(!state.pokedexCardsBySpecies[officialName]) state.pokedexCardsBySpecies[officialName] = [];
        // Evita duplicar a mesma carta no array do Pokémon
        if(!state.pokedexCardsBySpecies[officialName].some(c => c.Coleção === card.Coleção && c.Número === card.Número)) {
            state.pokedexCardsBySpecies[officialName].push(card);
        }
        isPokemon = true;
      }
    });

    if (!isPokemon) {
      const groupName = getTrainerGroupName(card.Pokemon);
      if (!state.trainersCardsByName[groupName]) {
        state.trainersCardsByName[groupName] = [];
      }
      state.trainersCardsByName[groupName].push(card);
    }
  });

  state.speciesIndexed = true;
}

// Carrega todas as coleções de uma só vez (Economiza até 40 conexões no Firebase)
async function loadAllUserCollectionsOnce() {
  const colRef = userCol("collections");
  // 1º: o que está salvo no aparelho (instantâneo); 2º: o servidor (atualiza a tela se mudou)
  try { const cached = await getDocsFromCache(colRef); if (!cached.empty) applyCollectionsSnapshot(cached); } catch {}
  try {
    applyCollectionsSnapshot(await getDocs(colRef));
  } catch (err) {
    console.error("Erro ao carregar progresso inicial das coleções:", err);
  }
}
function applyCollectionsSnapshot(snapshot) {
  {
    snapshot.forEach(docSnap => {
      const colId = docSnap.id;
      const data = docSnap.data() || {};
      if (state.collections[colId]) {
        setOwned(state.collections[colId], data);
      }
    });

    renderAlbums();
    updateGlobalProgress();
    if (state.currentView === 'pokedex') renderPokedex();
    if (state.currentView === 'trainers') renderTrainers();
    if (state.currentCollection) renderCards();
    openPendingAlbum();
    migrateLegacyCardIds();
  }
}

// Ouve em tempo real SOMENTE a coleção que o usuário está visualizando agora
function attachActiveCollectionListener(colId) {
  if (!state.user || !colId) return;

  // Desconecta listener de coleção anterior
  if (state.unsubscribeMap['active_collection']) {
    state.unsubscribeMap['active_collection']();
    delete state.unsubscribeMap['active_collection'];
  }

  const docRef = userDoc("collections", colId);
  state.unsubscribeMap['active_collection'] = onSnapshot(docRef, (snap) => {
    const data = snap.data() || {};
    if (state.collections[colId]) {
      setOwned(state.collections[colId], data);
      if (state.currentCollection === colId) renderCards();
      renderAlbums();
      updateGlobalProgress();
    }
  }, (err) => console.error(`Erro no listener da coleção ${colId}:`, err));
}

function attachPokedexPrefsListener() {
  if (!state.user) return;
  const docRef = userDoc("pokedex_prefs", "representatives");
  onSnapshot(docRef, (snap) => {
    state.representatives = snap.data() || {};
    if (state.currentView === 'pokedex') renderPokedex();
  }, (err) => console.error("Erro nas preferências da Pokedex:", err));
}

// --- RENDERIZADORES ---
// Barra de filtro por TCG (só aparece quando há mais de um jogo carregado)
function renderTcgFilter() {
  const bar = document.getElementById("tcg-filter-bar");
  if (!bar) return;

  const counts = {};
  Object.values(state.collections).forEach(c => { const t = c.tcg || DEFAULT_TCG; counts[t] = (counts[t] || 0) + 1; });
  const ids = [...Object.keys(TCGS).filter(t => counts[t]), ...Object.keys(counts).filter(t => !TCGS[t])];

  if (ids.length > 0 && state.tcgFilter !== "all" && !counts[state.tcgFilter]) state.tcgFilter = "all";
  if (ids.length <= 1) { bar.innerHTML = ""; return; }

  const total = Object.keys(state.collections).length;
  const mk = (id, label, icon, n) => {
    const active = state.tcgFilter === id;
    return `<button type="button" data-tcg="${id}" class="tcg-filter-btn shrink-0 px-3 py-1.5 rounded-xl border text-[11px] font-semibold transition flex items-center gap-1.5 ${active ? "bg-sky-500 text-slate-950 border-sky-500" : "bg-slate-800/60 text-slate-300 border-slate-700 hover:border-sky-500"}"><i class="fa-solid ${icon}"></i>${label}<span class="opacity-80 font-mono text-[10px]">${n}</span></button>`;
  };
  bar.innerHTML = mk("all", "Todos", "fa-layer-group", total) +
    ids.map(id => { const t = tcgInfoOf(id); return mk(id, t.label, t.icon, counts[id]); }).join("");

  bar.querySelectorAll(".tcg-filter-btn").forEach(btn => {
    btn.onclick = () => {
      state.tcgFilter = btn.dataset.tcg;
      renderAlbums();
    };
  });
}

// Metadados do index.json (logo, código, data) por nome ou id da coleção
function getMetaMap() {
  const metaMap = {};
  (state.colecoesIndex || []).forEach(col => {
    metaMap[col.name.toLowerCase()] = col;
    metaMap[col.id.toLowerCase()] = col;
  });
  return metaMap;
}
const metaOf = (id) => { const m = getMetaMap(), col = state.collections[id]; return (col && m[col.name.toLowerCase()]) || m[id.toLowerCase()] || {}; };
// Cor (matiz) estável por coleção, usada no brilho do banner
const hueOf = (str) => { let h = 0; for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % 360; };
const albumStatus = (col) => !col.owned.size ? "new" : col.owned.size >= col.cards.length ? "complete" : "progress";

function renderAlbums() {
  renderTcgFilter();
  updateSidebarCounts();
  if (state.currentView === "home") renderHome();
  const grid = $("#albums-grid"); 
  if (!grid) return;
  grid.innerHTML = "";

  const metaMap = getMetaMap();

  const query = state.albumSearch || "";

  // 1. FILTRAGEM: Busca por Nome, ID da pasta ou Código da coleção
  let colKeys = Object.keys(state.collections).filter(id => {
    const col = state.collections[id];
    if (state.tcgFilter !== "all" && (col.tcg || DEFAULT_TCG) !== state.tcgFilter) return false;
    if (state.albumStatus !== "all" && albumStatus(col) !== state.albumStatus) return false;
    const meta = metaMap[col.name.toLowerCase()] || metaMap[id.toLowerCase()] || {};
    const codigo = (meta.codigo || "").toLowerCase();
    const nome = col.name.toLowerCase();

    if (!query) return true;
    return nome.includes(query) || id.toLowerCase().includes(query) || codigo.includes(query);
  });

  // 2. ORDENAÇÃO: Classifica conforme o seletor selecionado
  colKeys.sort((idA, idB) => {
    const colA = state.collections[idA];
    const colB = state.collections[idB];
    const metaA = metaMap[colA.name.toLowerCase()] || metaMap[idA.toLowerCase()] || {};
    const metaB = metaMap[colB.name.toLowerCase()] || metaMap[idB.toLowerCase()] || {};

    const dataA = metaA.dataLancamento || "1900-01-01";
    const dataB = metaB.dataLancamento || "1900-01-01";
    const nomeA = colA.name.toLowerCase();
    const nomeB = colB.name.toLowerCase();

    if (state.albumSort === "date-desc") return dataB.localeCompare(dataA);
    if (state.albumSort === "date-asc") return dataA.localeCompare(dataB);
    if (state.albumSort === "name-asc") return nomeA.localeCompare(nomeB);
    if (state.albumSort === "name-desc") return nomeB.localeCompare(nomeA);
    if (state.albumSort === "progress-desc") {
      const pctA = colA.cards.length ? colA.owned.size / colA.cards.length : 0;
      const pctB = colB.cards.length ? colB.owned.size / colB.cards.length : 0;
      return pctB - pctA;
    }
    return 0;
  });

  const summary = $("#albums-summary");
  if (summary) {
    const all = Object.values(state.collections);
    const done = all.filter(c => albumStatus(c) === "complete").length;
    summary.textContent = all.length ? `${all.length} álbuns · ${done} completo${done === 1 ? "" : "s"} · mostrando ${colKeys.length}` : "Carregando álbuns…";
  }

  if (colKeys.length === 0) {
    grid.innerHTML = `<div class="col-span-full py-16 text-center text-slate-400 text-sm"><i class="fa-solid fa-box-open text-3xl text-slate-600 mb-3 block"></i>Nenhum álbum encontrado${query ? ` para "${escHTML(query)}"` : " com esse filtro"}.</div>`;
    return;
  }

  // 3. RENDERIZAÇÃO DOS CARDS
  colKeys.forEach(id => {
    const col = state.collections[id];
    const pct = Math.round((col.owned.size / col.cards.length) * 100) || 0;
    const meta = metaMap[col.name.toLowerCase()] || metaMap[id.toLowerCase()] || {};
    const logoUrl = meta.logo || "";
    const codigo = meta.codigo || "";
    const multiTcg = new Set(Object.values(state.collections).map(c => c.tcg || DEFAULT_TCG)).size > 1;
    const tcgInfo = tcgInfoOf(col.tcg || DEFAULT_TCG);
    const tcgBadge = multiTcg
      ? `<span class="tcg-chip ${tcgInfo.chip}"><i class="fa-solid ${tcgInfo.icon}" aria-hidden="true"></i>${tcgInfo.label}</span>`
      : "";
    
    // Formata o ano ou data para exibição discreta
    let anoExibicao = "";
    if (meta.dataLancamento) {
      anoExibicao = meta.dataLancamento.split("-")[0]; // Pega o ano (ex: 2025)
    }

    const done = col.cards.length && col.owned.size >= col.cards.length;
    const missing = col.cards.length - col.owned.size;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `album-card group${done ? " is-complete" : ""}`;
    btn.style.setProperty("--h", hueOf(col.name));

    btn.innerHTML = `
      <div class="album-banner">
        ${logoUrl
          ? `<img referrerpolicy="no-referrer" src="${logoUrl}" alt="${escHTML(col.name)}" loading="lazy" decoding="async" onerror="this.onerror=null;this.replaceWith(Object.assign(document.createElement('span'),{className:'font-display text-2xl font-bold uppercase text-center',textContent:this.alt}))">`
          : `<span class="font-display text-2xl font-bold uppercase text-center">${escHTML(col.name)}</span>`}
        ${codigo ? `<span class="set-code">${escHTML(codigo)}</span>` : ''}
        ${done ? `<span class="complete-ribbon"><i class="fa-solid fa-trophy" aria-hidden="true"></i>Completo</span>` : ''}
      </div>
      <div class="album-body">
        <div class="flex items-start justify-between gap-2">
          <h2 class="font-semibold text-[15px] text-white truncate" title="${escHTML(col.name)}">${escHTML(col.name)}</h2>
          <div class="flex items-center gap-1.5 shrink-0">${tcgBadge}${anoExibicao ? `<span class="text-xs text-slate-500 font-mono">${anoExibicao}</span>` : ''}</div>
        </div>
        <div class="flex items-end justify-between mt-2">
          <p class="album-count">${col.owned.size}<small>/${col.cards.length}</small></p>
          <p class="text-xs ${done ? "text-gold font-semibold" : "text-slate-400"}">${done ? "Master set!" : `faltam ${missing} · ${pct}%`}</p>
        </div>
        <div class="progress mt-2"><div class="progress-fill" style="width:${pct}%"></div></div>
      </div>
    `;

    btn.onclick = () => openCollection(id);
    grid.appendChild(btn);
  });
}

// Abre um álbum como "página" própria (esconde a grade de álbuns)
function openCollection(id, { push = true } = {}) {
  const col = state.collections[id];
  if (!col) return;
  if (state.currentView !== "albums") switchView("albums", { push });
  if (push) setRoute(`albums/${id}`);
  state.currentCollection = id;
  state.searchQuery = "";
  $("#card-search").value = "";
  $("#details-title").textContent = col.name;
  const meta = metaOf(id), logo = $("#details-logo");
  if (logo) {
    logo.innerHTML = meta.logo ? `<img referrerpolicy="no-referrer" src="${meta.logo}" alt="" class="max-h-full max-w-full object-contain" onerror="this.parentElement.classList.add('hidden');this.parentElement.classList.remove('flex')">` : "";
    logo.classList.toggle("hidden", !meta.logo);
    logo.classList.toggle("flex", !!meta.logo);
  }
  document.querySelector(".albums-browse")?.classList.add("hidden");
  $("#collection-details").classList.remove("hidden");
  attachActiveCollectionListener(id);
  renderCards();
  window.scrollTo({ top: 0, behavior: "instant" });
}
function closeCollection({ push = true } = {}) {
  state.currentCollection = null;
  if (push && state.currentView === "albums") setRoute("albums");
  $("#collection-details").classList.add("hidden");
  document.querySelector(".albums-browse")?.classList.remove("hidden");
}
$("#close-collection-details")?.addEventListener("click", () => closeCollection());
document.querySelectorAll("#album-status-bar [data-status]").forEach(b => b.addEventListener("click", () => {
  state.albumStatus = b.dataset.status;
  document.querySelectorAll("#album-status-bar [data-status]").forEach(x => x.classList.toggle("is-active", x === b));
  renderAlbums();
}));
document.querySelectorAll("#card-filter-bar [data-cf]").forEach(b => b.addEventListener("click", () => {
  state.cardFilter = b.dataset.cf;
  document.querySelectorAll("#card-filter-bar [data-cf]").forEach(x => x.classList.toggle("is-active", x === b));
  renderCards();
}));



function renderCards() {
  const grid = document.querySelector("#cards-grid"); 
  if (!grid) return;
  grid.innerHTML = "";
  
  const col = state.collections[state.currentCollection];
  if (!col) return;
  const cf = state.cardFilter;
  const filtered = col.cards.filter(c => {
    if (!(String(c.Pokemon).toLowerCase().includes(state.searchQuery) || String(c.Número).toLowerCase().includes(state.searchQuery))) return false;
    if (cf === "all" && state.condFilter === "all") return true;
    const id = cardIdOf(c), has = col.owned.has(id);
    if (state.condFilter !== "all") {
      const list = has ? (col.cond?.[id] || []) : null;
      if (!list) return false;
      if (state.condFilter === "none" ? list.filter(Boolean).length >= (col.qty?.[id] || 1) : !list.includes(state.condFilter)) return false;
    }
    return cf === "all" ? true : cf === "owned" ? has : cf === "missing" ? !has : cf === "variants" ? missingVariant(col, c) : has && (col.qty?.[id] || 1) > 1;
  });
  
  const pctCol = col.cards.length ? Math.round((col.owned.size / col.cards.length) * 100) : 0;
  const meta = metaOf(state.currentCollection), dm = $("#details-meta");
  if (dm) dm.textContent = [meta.codigo, meta.dataLancamento && new Date(meta.dataLancamento + "T12:00:00").toLocaleDateString("pt-BR", { month: "short", year: "numeric" }), tcgInfoOf(col.tcg || DEFAULT_TCG).label].filter(Boolean).join(" · ");
  document.querySelector("#details-subtitle").textContent = `${col.owned.size} de ${col.cards.length} obtidas · ${pctCol}%${col.owned.size < col.cards.length ? ` · faltam ${col.cards.length - col.owned.size}` : " · completo! 🏆"}`;
  document.querySelector("#details-progress-bar").style.width = `${(col.owned.size / col.cards.length) * 100}%`;
  renderMasterSetBar(col);
  if (viewModeOf("album") === "binder") {
    renderBinderView(grid, "album:" + state.currentCollection, filtered.map(card => {
      const id = cardIdOf(card), has = col.owned.has(id);
      return { img: card.Imagem, title: `${card.Pokemon} · #${card.Número}`, owned: has, tag: has ? "" : `#${card.Número}`, onClick: () => openModal(card, id, col.owned.has(id)) };
    }), { emptyText: "Nenhuma carta com esse filtro.", sig: [state.cardFilter, state.condFilter, state.searchQuery].join("|") });
    return;
  }
  showGrid(grid);
  if (!filtered.length) grid.innerHTML = `<div class="col-span-full py-16 text-center text-slate-400 text-sm"><i class="fa-solid fa-magnifying-glass text-3xl text-slate-600 mb-3 block"></i>Nenhuma carta com esse filtro.</div>`;
  // DocumentFragment renderiza tudo de uma só vez (sem lag no DOM)
  const fragment = document.createDocumentFragment();
  filtered.forEach(card => {
    const cardId = cardIdOf(card);
    const isOwned = col.owned.has(cardId);
    
    const container = document.createElement("div");
    container.className = `card-tile${isOwned ? " is-owned" : ""}`;
    container.innerHTML = `
      <div class="card-container relative w-full aspect-[3/4] cursor-pointer transition">
         <img referrerpolicy="no-referrer" src="${card.Imagem}" alt="${escHTML(card.Pokemon)}" width="245" height="342" class="w-full h-full object-cover rounded-xl" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${PLACEHOLDER_IMG}'">
         <div class="absolute bottom-0 inset-x-0 p-2 bg-black/60 backdrop-blur-sm rounded-b-xl opacity-0 hover:opacity-100 transition text-center z-30">
            <p class="text-[10px] font-bold truncate">${card.Pokemon}</p>
         </div>
      </div>
      <div class="flex items-center justify-between w-full px-1 mt-1">
         <span class="text-[11px] font-mono text-slate-400 flex items-center gap-1 min-w-0">#${card.Número}${isOwned && (col.qty?.[cardId] || 1) > 1 ? ` <b class="text-sky-400">×${col.qty[cardId]}</b>` : ''}${isOwned ? condBadge(col.cond?.[cardId]) : ''}${isOwned ? variantPips(col.var?.[cardId]) : ''}</span>
         <div class="flex items-center gap-2">
            ${tcgOf(card) === DEFAULT_TCG ? `<button class="text-amber-400 hover:text-amber-300 transition text-xs" data-fav title="Favoritar"><i class="fa-solid fa-star"></i></button>` : ''}
            <div class="pokeball-toggle ${isOwned ? 'active' : ''}"></div>
         </div>
      </div>
    `;
    const holoCard = container.querySelector('.card-container');
    holoCard.onclick = () => openModal(card, cardId, isOwned);
    container.querySelector('[data-fav]')?.addEventListener('click', (e) => { e.stopPropagation(); setPokedexRepresentative(getBaseName(card.Pokemon), cardId); });
    container.querySelector('.pokeball-toggle').onclick = (e) => { 
      e.stopPropagation(); 
      vibrateTouch();
      toggleCard(cardId, isOwned); 
    };
    fragment.appendChild(container);
  });
  grid.appendChild(fragment);
}


function renderPokedex() {
  const grid = document.querySelector("#pokedex-grid");
  if (!grid || !state.speciesIndexed) return;

  // Memo por renderização: antes eram 3 varreduras completas por espécie
  const memo = new Map();
  const ownedOf = (name) => {
    let r = memo.get(name);
    if (!r) {
      r = (state.pokedexCardsBySpecies[name] || []).filter(c => {
        const cardId = cardIdOf(c);
        const a = c.Coleção.replace(/\s/g, '').toLowerCase();
        const b = c.Coleção.replace(/[\s/]/g, '').toLowerCase();
        return state.collections[a]?.owned.has(cardId) || state.collections[b]?.owned.has(cardId);
      });
      memo.set(name, r);
    }
    return r;
  };

  const total = state.pokedexSpecies.length;
  let ownedCount = 0;
  for (const sp of state.pokedexSpecies) if (ownedOf(sp.name.english).length) ownedCount++;
  const pct = total ? Math.round((ownedCount / total) * 100) : 0;
  document.querySelector("#pokedex-progress-bar").style.width = `${pct}%`;
  document.querySelector("#pokedex-stats-text").textContent = `${ownedCount} / ${total} (${pct}%)`;

  const q = state.pokedexSearch;
  const filtered = state.pokedexSpecies.filter(sp => {
    if (q && !sp.name.english.toLowerCase().includes(q) && !String(sp.id).includes(q)) return false;
    const has = ownedOf(sp.name.english).length > 0;
    return !(state.pokedexFilter === "owned" && !has) && !(state.pokedexFilter === "missing" && has);
  });

  if (viewModeOf("pokedex") === "binder") {
    renderBinderView(grid, "pokedex", filtered.map(species => {
      const name = species.name.english, owned = ownedOf(name), num = `#${String(species.id).padStart(3, "0")}`;
      const fav = owned.find(c => cardIdOf(c) === state.representatives[name]);
      return owned.length
        ? { img: (fav || owned[0]).Imagem, title: `${num} ${speciesLabel(species)} · ${owned.length} ${owned.length === 1 ? "carta" : "cartas"}`, owned: true, onClick: () => openPokedexModal(species) }
        : { img: `https://repositorio.sbrauble.com/arquivos/up/pokedex/${species.id}.svg`, contain: true, title: `${num} ${speciesLabel(species)}`, owned: false, tag: num, onClick: () => openPokedexModal(species) };
    }), { emptyText: "Nenhum Pokémon encontrado com estes filtros.", sig: [state.pokedexFilter, state.pokedexSearch].join("|") });
    return;
  }
  showGrid(grid);
  if (!filtered.length) {
    grid.innerHTML = `<div class="col-span-full py-10 text-center text-slate-400 text-sm">Nenhum Pokémon encontrado com estes filtros.</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  for (const species of filtered) {
    const name = species.name.english;
    const ownedCards = ownedOf(name);
    const hasAny = ownedCards.length > 0;

    let img = `https://repositorio.sbrauble.com/arquivos/up/pokedex/${species.id}.svg`;
    if (hasAny) {
      const fav = ownedCards.find(c => cardIdOf(c) === state.representatives[name]);
      img = (fav || ownedCards[0]).Imagem;
    }

    const card = document.createElement("button");
    card.className = `relative flex flex-col items-center p-4 rounded-2xl border transition pokedex-card-bg ${hasAny ? 'border-slate-600' : 'is-missing'}`;
    card.innerHTML = `
      <div class="absolute top-2 left-2 pokedex-number-badge ${hasAny ? '' : '!bg-slate-700 !text-slate-400'}">#${String(species.id).padStart(3, '0')}</div>
      <div class="w-[137px] h-[205px] mb-3 flex items-center justify-center relative mx-auto">
        <img referrerpolicy="no-referrer" src="${img}" alt="${speciesLabel(species)}" width="137" height="205" class="max-h-full max-w-full object-contain ${hasAny ? '' : 'brightness-0 opacity-40'}" loading="lazy" decoding="async">
        ${hasAny ? '<i class="fa-solid fa-circle-check absolute -bottom-1 -right-1 text-emerald-400 text-lg bg-slate-900 rounded-full"></i>' : '<i class="fa-solid fa-lock absolute -bottom-1 -right-1 text-slate-400 text-sm bg-slate-900 rounded-full p-1"></i>'}
      </div>
      <p class="text-xs font-semibold text-center truncate w-full ${hasAny ? 'text-slate-100' : 'text-slate-400'}">${speciesLabel(species)}</p>
      <p class="text-[10px] ${hasAny ? 'text-slate-400' : 'text-slate-400'}">${ownedCards.length} ${ownedCards.length === 1 ? 'carta' : 'cartas'}</p>`;
    card.onclick = () => openPokedexModal(species);
    frag.appendChild(card);
  }
  grid.replaceChildren(frag);
}

// --- RENDERIZADOR DA GALERIA DE TREINADORES & ITENS (ESTILO POKEDEX) ---
function renderTrainers() {
  const grid = document.querySelector("#trainers-grid");
  if (!grid || !state.speciesIndexed) return;
  grid.innerHTML = "";

  const trainerNames = Object.keys(state.trainersCardsByName).sort();
  let totalGroups = trainerNames.length;
  let ownedGroupsCount = 0;

  trainerNames.forEach(name => {
    const cards = state.trainersCardsByName[name] || [];
    const hasAny = cards.some(c => {
      const colId = (c.Coleção || "").replace(/[\s/]/g, '').toLowerCase();
      const cardId = cardIdOf(c);
      return state.collections[colId]?.owned.has(cardId);
    });
    if (hasAny) ownedGroupsCount++;
  });

  const pct = totalGroups > 0 ? Math.round((ownedGroupsCount / totalGroups) * 100) : 0;
  const pBar = document.querySelector("#trainers-progress-bar");
  const pText = document.querySelector("#trainers-stats-text");
  if (pBar) pBar.style.width = `${pct}%`;
  if (pText) pText.textContent = `${ownedGroupsCount} / ${totalGroups} (${pct}%)`;

  const query = state.trainersSearch || "";
  const filter = state.trainersFilter;

  const filteredNames = trainerNames.filter(name => {
    const matchesSearch = name.toLowerCase().includes(query);
    if (!matchesSearch) return false;

    const cards = state.trainersCardsByName[name] || [];
    const hasAny = cards.some(c => {
      const colId = (c.Coleção || "").replace(/[\s/]/g, '').toLowerCase();
      const cardId = cardIdOf(c);
      return state.collections[colId]?.owned.has(cardId);
    });

    if (filter === "owned" && !hasAny) return false;
    if (filter === "missing" && hasAny) return false;

    return true;
  });

  if (filteredNames.length === 0) {
    grid.innerHTML = `<div class="col-span-full py-12 text-center text-slate-400">Nenhum Treinador ou Item encontrado com estes filtros.</div>`;
    return;
  }

  filteredNames.forEach(name => {
    const cards = state.trainersCardsByName[name] || [];
    const ownedCards = cards.filter(c => {
      const colId = (c.Coleção || "").replace(/[\s/]/g, '').toLowerCase();
      const cardId = cardIdOf(c);
      return state.collections[colId]?.owned.has(cardId);
    });

    const hasAny = ownedCards.length > 0;

    // Foto de capa: usa a favorita escolhida, ou a primeira obtida, ou a primeira da lista
    let displayImage = cards[0]?.Imagem || "";
    const repId = state.trainerRepresentatives[name];
    if (repId) {
      const favCard = cards.find(c => cardIdOf(c) === repId);
      if (favCard) displayImage = favCard.Imagem;
    } else if (hasAny) {
      displayImage = ownedCards[0].Imagem;
    }

    const cardEl = document.createElement("button");
    cardEl.className = `relative flex flex-col items-center p-4 rounded-3xl border-2 transition transform hover:scale-105 pokedex-card-bg ${
      hasAny ? 'border-amber-500/60 shadow-[0_10px_30px_rgba(245,158,11,0.15)]' : 'border-slate-800 opacity-80'
    }`;

    cardEl.innerHTML = `
      <div class="w-[137px] h-[205px] mb-3 flex items-center justify-center relative mx-auto">
        <img referrerpolicy="no-referrer" src="${displayImage}" alt="" width="137" height="205" class="max-h-full max-w-full object-contain rounded-lg drop-shadow-2xl transition-all duration-300 ${hasAny ? '' : 'grayscale opacity-50'}" loading="lazy" decoding="async">
        ${hasAny 
          ? '<i class="fa-solid fa-circle-check absolute -bottom-1 -right-1 text-amber-400 text-lg bg-slate-900 rounded-full shadow"></i>' 
          : '<i class="fa-solid fa-lock absolute -bottom-1 -right-1 text-slate-400 text-sm bg-slate-900 rounded-full p-1"></i>'}
      </div>
      <p class="text-[11px] font-black uppercase text-center truncate w-full tracking-wider ${hasAny ? 'text-slate-100' : 'text-slate-400'}">${name}</p>
      <p class="text-[11px] font-bold ${hasAny ? 'text-amber-400' : 'text-slate-400'}">${ownedCards.length} de ${cards.length} Cartas</p>
    `;

    cardEl.onclick = () => openTrainersModal(name);
    grid.appendChild(cardEl);
  });
}

// --- MODAL DE TODAS AS CARTAS DO TREINADOR SELECIONADO ---
function openTrainersModal(trainerName) {
  const cards = state.trainersCardsByName[trainerName] || [];

  document.querySelector("#trainers-modal-name").textContent = trainerName;
  const container = document.querySelector("#trainers-cards-container");
  container.innerHTML = "";

  cards.forEach(card => {
    const cardId = cardIdOf(card);
    const colId = (card.Coleção || "").replace(/[\s/]/g, '').toLowerCase();
    let isOwned = !!state.collections[colId]?.owned.has(cardId);
    const isFav = state.trainerRepresentatives[trainerName] === cardId;

    const cardEl = document.createElement("div");
    cardEl.className = `relative flex flex-col gap-2 p-3 bg-slate-800/40 rounded-2xl border-2 transition ${
      isFav ? 'border-amber-400 shadow-[0_0_20px_rgba(251,191,36,0.2)]' : 'border-slate-700 opacity-70 hover:opacity-100'
    }`;

    cardEl.innerHTML = `
      <div class="relative group aspect-[3/4] mb-2 overflow-hidden rounded-lg">
         <img referrerpolicy="no-referrer" src="${card.Imagem}" alt="${escHTML(card.Pokemon)}" width="245" height="342" class="w-full h-full object-cover" loading="lazy" decoding="async">
         <div class="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition flex flex-col items-center justify-center gap-3">
            <button class="set-trainer-fav-btn flex items-center gap-2 px-3 py-1.5 bg-amber-400 text-slate-950 rounded-lg text-[10px] font-bold hover:bg-amber-300 transition">
              <i class="fa-solid fa-star"></i> Capa
            </button>
            <button class="zoom-card-btn flex items-center gap-2 px-3 py-1.5 bg-sky-500 text-slate-950 rounded-lg text-[10px] font-bold hover:bg-sky-400 transition">
              <i class="fa-solid fa-magnifying-glass-plus"></i> Ampliar
            </button>
         </div>
      </div>
      <div class="space-y-1">
        <p class="text-[11px] text-slate-100 font-bold truncate" title="${card.Pokemon}">${card.Pokemon}</p>
        <p class="text-[10px] text-amber-400 font-medium truncate uppercase tracking-wider italic opacity-80">${card.Coleção}</p>
        <div class="flex items-center justify-between pt-1">
          <span class="text-[10px] text-slate-400 font-mono">#${card.Número}</span>
          <div class="pokeball-toggle sm ${isOwned ? 'active' : ''}"></div>
        </div>
      </div>
    `;

    // Botão de Favorito / Foto de Capa
    cardEl.querySelector('.set-trainer-fav-btn').onclick = (e) => {
      e.stopPropagation();
      setTrainerRepresentative(trainerName, cardId);
      openTrainersModal(trainerName); // Recarrega o modal para destacar o novo favorito
    };

    // Botão Ampliar
    cardEl.querySelector('.zoom-card-btn').onclick = (e) => {
      e.stopPropagation();
      openModal(card, cardId, isOwned);
    };

    // Toggle Pokébola (Tenho / Não Tenho)
    cardEl.querySelector('.pokeball-toggle').onclick = (e) => {
      e.stopPropagation();
      toggleCard(cardId, isOwned);
      isOwned = !isOwned;
      e.currentTarget.classList.toggle("active");
    };

    container.appendChild(cardEl);
  });

  const modal = document.querySelector("#trainers-modal");
  modal.classList.remove("hidden");
  modal.classList.add("flex");
}

document.querySelector("#trainers-modal-close")?.addEventListener("click", () => {
  document.querySelector("#trainers-modal").classList.add("hidden");
  document.querySelector("#trainers-modal").classList.remove("flex");
  renderTrainers(); // Atualiza a tela com as capas escolhidas
});

// Salva a carta de capa no Firebase
async function setTrainerRepresentative(trainerName, cardId) {
  state.trainerRepresentatives[trainerName] = cardId;
  if (!state.user) return;
  const docRef = userDoc("trainer_prefs", "representatives");
  try {
    await setDoc(docRef, { [trainerName]: cardId }, { merge: true });
    showToast(`Capa de ${trainerName} atualizada! ⭐`, "success");
  } catch (error) {
    console.error("Erro ao salvar capa do treinador:", error);
  }
}

// Listener para sincronizar as capas favoritas do Firebase ao logar
function attachTrainerPrefsListener() {
  if (!state.user) return;
  const docRef = userDoc("trainer_prefs", "representatives");
  onSnapshot(docRef, (snap) => {
    state.trainerRepresentatives = snap.data() || {};
    if (state.currentView === 'trainers') renderTrainers();
  }, (err) => console.error("Erro nas preferências de Treinadores:", err));
}

// Nome exibido: o pokedex.json chama o nº 32 de "Nidorand" (chave interna); na tela os dois são "Nidoran"
const speciesLabel = (species) => species.id === 32 ? "Nidoran" : species.name.english;

function openPokedexModal(species) {
  const name = species.name.english;
  const metaByCol = {};
  (state.colecoesIndex || []).forEach(c => { metaByCol[c.name.toLowerCase()] = c; metaByCol[c.id.toLowerCase()] = c; });
  const releaseOf = (c) => metaByCol[String(c.Coleção).toLowerCase()]?.dataLancamento || "";
  // Mais recentes primeiro; coleções sem data vão para o fim
  const tcgCards = [...(state.pokedexCardsBySpecies[name] || [])].sort((a, b) =>
    releaseOf(b).localeCompare(releaseOf(a)) ||
    String(a.Número).localeCompare(String(b.Número), undefined, { numeric: true }));
  
  $("#pokedex-modal-name").textContent = speciesLabel(species);
  $("#pokedex-modal-id").textContent = `#${species.id.toString().padStart(3, '0')}`;
  
  // Ativa o botão de criar Master Set para este Pokémon
  document.querySelector("#btn-create-masterset").onclick = () => {
      state.pendingMasterSetPokemon = name;
      state.currentViewedCardId = null;
      
      const select = document.querySelector("#select-custom-col");
      select.innerHTML = '<option value="">Selecione uma existente...</option>';
      Object.values(state.thematicCollections).sort((a,b) => a.name.localeCompare(b.name)).forEach(col => {
          const opt = document.createElement("option");
          opt.value = col.id;
          opt.textContent = col.name;
          select.appendChild(opt);
      });
      document.querySelector("#new-custom-col-name").value = "";
      document.querySelector("#custom-col-modal").classList.remove("hidden");
      document.querySelector("#custom-col-modal").classList.add("flex");
  };

  const container = $("#pokedex-cards-container");
  container.innerHTML = "";

  if (tcgCards.length === 0) {
    container.innerHTML = `<div class="col-span-full py-20 text-center text-slate-400"><i class="fa-solid fa-box-open text-4xl mb-4"></i><p>Nenhum card TCG deste Pokémon encontrado.</p></div>`;
  }

  tcgCards.forEach(card => {
    const cardId = cardIdOf(card);
    const colId = card.Coleção.replace(/[\s/]/g, '').toLowerCase();
    let isOwned = state.collections[colId]?.owned.has(cardId);
    const isFav = state.representatives[name] === cardId;

    const cardEl = document.createElement("div");
    cardEl.className = `relative flex flex-col gap-2 p-3 bg-slate-800/40 rounded-2xl border-2 transition ${isFav ? 'border-amber-400 shadow-[0_0_20px_rgba(251,191,36,0.2)]' : 'border-slate-700 opacity-60 hover:opacity-100'}`;
    cardEl.innerHTML = `
      <div class="relative group aspect-[3/4] mb-2 overflow-hidden rounded-lg">
         <img referrerpolicy="no-referrer" src="${card.Imagem}" alt="${escHTML(card.Pokemon)}" width="245" height="342" class="w-full h-full object-cover" loading="lazy" decoding="async">
         <div class="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition flex flex-col items-center justify-center gap-3">
            <button class="set-fav-btn flex items-center gap-2 px-3 py-1.5 bg-amber-400 text-slate-950 rounded-lg text-[10px] font-bold hover:bg-amber-300 transition">
              <i class="fa-solid fa-star"></i> Favorito
            </button>
            <button class="zoom-card-btn flex items-center gap-2 px-3 py-1.5 bg-sky-500 text-slate-950 rounded-lg text-[10px] font-bold hover:bg-sky-400 transition">
              <i class="fa-solid fa-magnifying-glass-plus"></i> Ampliar
            </button>
         </div>
      </div>
      <div class="space-y-1">
        <p class="text-[11px] text-slate-100 font-bold truncate">${card.Pokemon}</p>
        <p class="text-[10px] text-sky-400 font-medium truncate uppercase tracking-wider italic opacity-80">${card.Coleção}</p>
        <div class="flex items-center justify-between pt-1">
          <span class="text-[10px] text-slate-400 font-mono">#${card.Número}</span>
          <div class="pokeball-toggle sm ${isOwned ? 'active' : ''}"></div>
        </div>
      </div>
    `;
    
    cardEl.querySelector('.set-fav-btn').onclick = (e) => { e.stopPropagation(); setPokedexRepresentative(name, cardId); };
    cardEl.querySelector('.zoom-card-btn').onclick = (e) => { e.stopPropagation(); openModal(card, cardId, isOwned); };
    cardEl.querySelector('.pokeball-toggle').onclick = (e) => { 
      e.stopPropagation(); 
      toggleCard(cardId, isOwned); 
      isOwned = !isOwned; 
      e.currentTarget.classList.toggle("active");
    };
    container.appendChild(cardEl);
  });

  $("#pokedex-modal").classList.remove("hidden");
  $("#pokedex-modal").classList.add("flex");
}

$("#pokedex-modal-close").onclick = () => $("#pokedex-modal").classList.add("hidden");

async function setPokedexRepresentative(pokemonName, cardId) {
  if (!state.user) return;
  const docRef = userDoc("pokedex_prefs", "representatives");
  try {
    await setDoc(docRef, { [pokemonName]: cardId }, { merge: true });
    showToast(`Carta favorita atualizada para ${pokemonName}!⭐`, "success");
  } catch (error) {
    console.error("Erro ao definir favorito:", error);
    showToast("Erro! O Firebase bloqueou a gravação do favorito.", "error");
  }
}

async function toggleCard(cardId, isOwned, silent = false) {
  if (!state.user) return;
  vibrateTouch();

  const colId = cardId.split('#')[0].replace(/[\s/]/g, '').toLowerCase();

  // 1. Atualização Otimista imediata na memória local
  if (state.collections[colId]) {
    delete state.collections[colId].qty?.[cardId];
    if (isOwned) { delete state.collections[colId].cond?.[cardId]; delete state.collections[colId].var?.[cardId]; }
    if (!isOwned) {
      state.collections[colId].owned.add(cardId);
    } else {
      state.collections[colId].owned.delete(cardId);
    }
    updateGlobalProgress();
  }

  // 2. Gravação no Firebase
  const docRef = userDoc("collections", colId);
  try {
    // Ao remover a carta, a condição salva dela também sai
    await setDoc(docRef, isOwned ? { [cardId]: false, [COND_FIELD]: { [cardId]: deleteField() }, [VAR_FIELD]: { [cardId]: deleteField() } } : { [cardId]: true }, { merge: true });
    showToast(!isOwned ? "Carta adicionada à coleção! ✔️" : "Carta removida da coleção.", !isOwned ? "success" : "info");
    if (!isOwned) { logRecent(cardId); checkAlbumComplete(colId); }
    
    // Atualiza a tela ativa
    if (state.currentView === 'trainers') renderTrainers();
    if (state.currentView === 'pokedex') renderPokedex();
    if (!silent && state.currentView === 'custom-col' && state.currentThematicCollection) renderThematicCards();
    if (state.currentView === 'binders') renderBindersView();
    scannerOnCollectionChange(cardId);
  } catch (error) {
    // Se falhar, reverte o estado local
    if (state.collections[colId]) {
      if (!isOwned) state.collections[colId].owned.delete(cardId);
      else state.collections[colId].owned.add(cardId);
    }
    console.error("Erro ao alterar o estado da carta:", error);
    showToast("Erro de permissão no Firebase ao alterar carta.", "error");
  }
}

// ---- Preço estimado em R$ (preços do TCGdex + câmbio da AwesomeAPI) ----
const PRICE_TTL = 6 * 3600 * 1000;
let fxCache = null;

async function getFx() {
  if (fxCache && Date.now() - fxCache.t < PRICE_TTL) return fxCache;
  try {
    const saved = JSON.parse(localStorage.getItem("fx_brl") || "null");
    if (saved && Date.now() - saved.t < PRICE_TTL) return (fxCache = saved);
  } catch {}
  const j = await (await fetch("https://economia.awesomeapi.com.br/json/last/USD-BRL,EUR-BRL")).json();
  fxCache = { t: Date.now(), usd: parseFloat(j.USDBRL.bid), eur: parseFloat(j.EURBRL.bid) };
  try { localStorage.setItem("fx_brl", JSON.stringify(fxCache)); } catch {}
  return fxCache;
}

const normName = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const tcgJson = async (url) => { const r = await fetch(url); return r.ok ? r.json() : null; };
const setIdCache = (() => { try { return JSON.parse(localStorage.getItem("tcgdex_set_map") || "{}"); } catch { return {}; } })();
let setsListPromise = null;

function getSetsList() {
  if (!setsListPromise) {
    setsListPromise = Promise.all([
      tcgJson("https://api.tcgdex.net/v2/pt/sets"),
      tcgJson("https://api.tcgdex.net/v2/en/sets")
    ]).then(([pt, en]) => [...(pt || []), ...(en || [])])
      .catch((err) => { setsListPromise = null; throw err; }); // permite tentar de novo depois de uma falha
  }
  return setsListPromise;
}

// Liga a coleção do seu index.json ao set do TCGdex:
// 1) pelo nome; 2) pelo total oficial ("001/128" → 128) confirmado pela data de lançamento
async function resolveSetId(colName, numero) {
  if (setIdCache[colName]) return setIdCache[colName];
  const meta = (state.colecoesIndex || []).find(c => c.name === colName || c.id === colName);
  const sets = await getSetsList();
  let found = sets.find(s => normName(s.name) === normName(colName))?.id;

  if (!found) {
    const total = parseInt(String(numero).split("/")[1], 10);
    const cands = total ? [...new Map(sets.filter(s => s.cardCount?.official === total).map(s => [s.id, s])).values()] : [];
    if (meta?.dataLancamento) {
      const t0 = Date.parse(meta.dataLancamento);
      for (const s of cands.slice(0, 10)) {
        const d = await tcgJson(`https://api.tcgdex.net/v2/en/sets/${s.id}`);
        if (d?.releaseDate && Math.abs(Date.parse(d.releaseDate) - t0) < 60 * 864e5) { found = s.id; break; }
      }
    } else if (cands.length === 1) {
      found = cands[0].id;
    }
  }
  if (found) {
    setIdCache[colName] = found;
    try { localStorage.setItem("tcgdex_set_map", JSON.stringify(setIdCache)); } catch {}
  }
  return found || null;
}

// Consulta o TCGdex. Devolve { amt, cur: "usd"|"eur", src } | null (carta sem preço).
// Falhas de rede/API LANÇAM erro (não viram "sem preço"), para não serem guardadas no cache.
async function fetchPriceRaw(card) {
  const setId = await resolveSetId(card.Coleção, card.Número);
  if (!setId) return null;
  const raw = String(card.Número).split("/")[0].trim();
  const locals = [...new Set([raw, String(parseInt(raw, 10))])].filter(v => v && v !== "NaN");
  for (const local of locals) {
    const res = await fetch(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(setId + "-" + local)}`);
    if (!res.ok) continue;
    const json = await res.json();
    rememberVariants(card, json);
    const pr = json.pricing;
    if (!pr) return null;
    const tp = pr.tcgplayer && Object.values(pr.tcgplayer).find(v => v && typeof v === "object" && v.marketPrice);
    if (tp) return { amt: tp.marketPrice, cur: "usd", src: "TCGplayer" };
    const cm = pr.cardmarket?.trend ?? pr.cardmarket?.avg;
    return cm ? { amt: cm, cur: "eur", src: "Cardmarket" } : null;
  }
  return null;
}

// Cache persistente (24 h) na moeda original: o câmbio é aplicado só na hora de exibir
const PRICE_STORE_KEY = "price_store_v1", PRICE_STORE_TTL = 24 * 3600 * 1000;
const priceStore = (() => {
  try {
    const o = JSON.parse(localStorage.getItem(PRICE_STORE_KEY) || "{}"), now = Date.now();
    for (const k of Object.keys(o)) if (!o[k] || now - o[k].t > PRICE_STORE_TTL) delete o[k];
    return o;
  } catch { return {}; }
})();
const savePriceStore = debounce(() => { try { localStorage.setItem(PRICE_STORE_KEY, JSON.stringify(priceStore)); } catch {} }, 800);
const priceInflight = new Map();

function getPriceRaw(card) {
  const key = cardIdOf(card);
  const hit = priceStore[key];
  if (hit && Date.now() - hit.t < PRICE_STORE_TTL) return Promise.resolve(hit.v);
  if (priceInflight.has(key)) return priceInflight.get(key);
  const p = fetchPriceRaw(card)
    .then((v) => { priceStore[key] = { t: Date.now(), v }; savePriceStore(); return v; })
    .finally(() => priceInflight.delete(key));
  priceInflight.set(key, p);
  return p;
}

async function fetchPriceBRL(card) {
  if (tcgOf(card) !== DEFAULT_TCG) return null; // TCGdex só cobre Pokémon
  try {
    const raw = await getPriceRaw(card);
    if (!raw) return null;
    const fx = await getFx();
    return { brl: raw.amt * fx[raw.cur], src: raw.src };
  } catch { return null; }
}

// ── Valor total estimado da coleção ──
function valueDetailText(r) {
  const when = new Date(r.t).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
  let txt = `${r.priced} de ${r.eligible} cartas com preço · ${r.copies} cópia${r.copies === 1 ? "" : "s"} somada${r.copies === 1 ? "" : "s"}`;
  if (r.failed) txt += ` · ${r.failed} não puderam ser consultadas (clique em Recalcular)`;
  if (r.skipped) txt += ` · ${r.skipped} de outros jogos ficam de fora (o TCGdex só cobre Pokémon)`;
  return `${txt} · atualizado em ${when}`;
}

function renderValueSummary() {
  const totalEl = $("#value-total"), detailEl = $("#value-detail"), btn = $("#btn-calc-value span");
  if (!totalEl || !detailEl) return;
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(valueKey()) || "null"); } catch {}
  const kpi = $("#kpi-value");
  if (kpi) kpi.textContent = saved ? brl(saved.total).replace(/,\d\d$/, "") : "—";
  if (saved) {
    totalEl.textContent = brl(saved.total);
    detailEl.textContent = valueDetailText(saved);
    if (btn) btn.textContent = "Recalcular";
  } else {
    totalEl.textContent = "—";
    detailEl.textContent = "Calcule para ver quanto as cartas que você tem valem hoje (TCGplayer/Cardmarket via TCGdex, em reais).";
    if (btn) btn.textContent = "Calcular valor";
  }
}

function setValueProgress(done, total) {
  const bar = $("#value-progress-bar"), wrap = $("#value-progress");
  const pct = total ? Math.round((done / total) * 100) : 0;
  if (bar) bar.style.width = `${pct}%`;
  if (wrap) wrap.setAttribute("aria-valuenow", String(pct));
}

async function calculateCollectionValue() {
  if (valueRun || !state.user) return;

  // Cartas marcadas como obtidas (com quantidade). Só Pokémon tem preço no TCGdex.
  const items = [];
  let skipped = 0;
  Object.values(state.collections).forEach((col) => col.owned.forEach((id) => {
    const card = state.allCardsMap.get(id);
    if (!card) return;
    if (tcgOf(card) !== DEFAULT_TCG) { skipped++; return; }
    items.push({ card, qty: col.qty?.[id] || 1 });
  }));

  const detailEl = $("#value-detail"), calcBtn = $("#btn-calc-value"), cancelBtn = $("#btn-cancel-value"), progress = $("#value-progress");
  if (!items.length) {
    detailEl.textContent = skipped
      ? "Nenhuma carta de Pokémon marcada como obtida (o TCGdex só tem preços de Pokémon)."
      : "Marque algumas cartas como obtidas para calcular o valor.";
    return;
  }

  const run = valueRun = { cancelled: false };
  calcBtn.disabled = true;
  cancelBtn.classList.remove("hidden");
  progress.classList.remove("hidden");
  setValueProgress(0, items.length);

  const finish = () => {
    valueRun = null;
    calcBtn.disabled = false;
    cancelBtn.classList.add("hidden");
    progress.classList.add("hidden");
  };

  try {
    detailEl.textContent = "Buscando o câmbio…";
    const fx = await getFx();

    // Liga cada coleção ao set do TCGdex uma vez (em série, para não repetir buscas em paralelo)
    const firstOfCol = new Map();
    items.forEach(({ card }) => { if (!firstOfCol.has(card.Coleção)) firstOfCol.set(card.Coleção, card); });
    let n = 0;
    for (const card of firstOfCol.values()) {
      if (run.cancelled) break;
      detailEl.textContent = `Identificando coleções… ${++n}/${firstOfCol.size}`;
      try { await resolveSetId(card.Coleção, card.Número); } catch { /* conta como falha mais abaixo */ }
    }

    // Preços: 6 consultas em paralelo (o que já está no cache persistente volta na hora)
    let done = 0, priced = 0, failed = 0, copies = 0, total = 0, idx = 0;
    const worker = async () => {
      while (idx < items.length && !run.cancelled) {
        const { card, qty } = items[idx++];
        try {
          const raw = await getPriceRaw(card);
          if (raw) { total += raw.amt * fx[raw.cur] * qty; priced++; copies += qty; }
        } catch { failed++; }
        done++;
        setValueProgress(done, items.length);
        detailEl.textContent = `Consultando preços… ${done}/${items.length}`;
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, items.length) }, worker));

    if (run.cancelled) {
      showToast("Cálculo cancelado.", "info");
    } else {
      const result = { t: Date.now(), total, priced, eligible: items.length, copies, failed, skipped };
      try { localStorage.setItem(valueKey(), JSON.stringify(result)); } catch {}
      showToast(failed ? "Valor calculado, mas algumas cartas não puderam ser consultadas." : "Valor da coleção atualizado!", failed ? "warning" : "success");
    }
  } catch (err) {
    console.error("Erro ao calcular o valor da coleção:", err);
    showToast("Não foi possível calcular o valor agora. Tente de novo em instantes.", "error");
  } finally {
    finish();
    renderValueSummary();
  }
}

$("#btn-calc-value")?.addEventListener("click", calculateCollectionValue);
$("#btn-cancel-value")?.addEventListener("click", () => { if (valueRun) valueRun.cancelled = true; });

async function showCardPrice(card, cardId) {
  let el = document.querySelector("#modal-price");
  if (!el) {
    el = document.createElement("p");
    el.id = "modal-price";
    el.className = "-mt-6 mb-8 text-sm text-slate-300";
    document.querySelector("#modal-number").after(el);
  }
  el.textContent = "Consultando preço…";
  const r = await fetchPriceBRL(card);
  if (state.currentViewedCardId !== cardId) return;
  el.textContent = r
    ? `Preço estimado: ${r.brl.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} (${r.src})`
    : "Preço indisponível para esta carta";
}

// Link para a carta na Liga (base de preço das trocas no Brasil).
// Formato da página da carta:  ?view=cards/card&tipo=1&card=Caterpie (1/264)
// O "/264" é o total IMPRESSO na carta. Os sets mais novos do index.json só trazem "001",
// então o total vem desta tabela (por código do set) ou, se faltar, do TCGdex (cardCount.official).
const LIGA_PRINTED_TOTAL = {
  SV1: 198, PAL: 193, OBF: 197, MEW: 165, PAR: 182, PAF: 91, TEF: 162, TWM: 167, SFA: 64,
  SCR: 142, SSP: 191, PRE: 131, JTG: 159, DRI: 182, BLK: 86, WHT: 86, MEG: 132, PFL: 94,
};
const ligaTotalCache = {};
async function ligaPrintedTotal(card) {
  const meta = (state.colecoesIndex || []).find(c => c.name === card.Coleção || c.id === card.Coleção);
  if (meta?.codigo && LIGA_PRINTED_TOTAL[meta.codigo]) return LIGA_PRINTED_TOTAL[meta.codigo];
  if (/promo/i.test(card.Coleção)) return null; // promos não têm total impresso
  if (card.Coleção in ligaTotalCache) return ligaTotalCache[card.Coleção];
  let total = null;
  try {
    const setId = await resolveSetId(card.Coleção, card.Número);
    if (setId) total = (await getSetsList()).find(x => x.id === setId)?.cardCount?.official || null;
  } catch {}
  return (ligaTotalCache[card.Coleção] = total);
}
// Mantém o número como está na carta ("001"); o total segue a mesma largura ("001/165", "005/086")
const ligaTotal = (num, total) => /^\d+$/.test(num) ? String(total).padStart(num.length, "0") : String(total);

async function ligaUrl(card) {
  const liga = TCGS[tcgOf(card)]?.liga;
  const name = String(card?.Pokemon || "").trim();
  if (!liga || !name) return null;
  const base = `https://${liga.host}/?view=cards%2F`;
  const search = { name: liga.name, url: `${base}search&card=${encodeURIComponent(name)}` };
  if (tcgOf(card) !== DEFAULT_TCG) return search;
  let [num, total] = String(card.Número || "").split("/").map(t => t.trim());
  if (!num) return search;
  if (!total) total = await ligaPrintedTotal(card);
  if (!total) return search;
  const q = `${name} (${num}/${ligaTotal(num, total)})`;
  return { name: liga.name, url: `${base}card&tipo=1&card=${encodeURIComponent(q).replace(/%20/g, "+").replace(/\(/g, "%28").replace(/\)/g, "%29")}` };
}
async function renderLigaLink(card) {
  const el = document.querySelector("#modal-liga");
  if (!el) return;
  const viewing = state.currentViewedCardId;
  const liga = TCGS[tcgOf(card)]?.liga;
  el.classList.toggle("hidden", !liga);
  if (!liga) return;
  el.querySelector("span").textContent = `Ver na ${liga.name}`;
  el.removeAttribute("href");
  const l = await ligaUrl(card);
  if (state.currentViewedCardId !== viewing) return;
  if (l) el.href = l.url; else el.classList.add("hidden");
}

function openModal(card, cardId, isOwned) {
  state.currentViewedCardId = cardId;
  state.currentViewedCard = card;
  const titleEl = document.querySelector("#modal-title");
  const imgEl = document.querySelector("#modal-image");
  const numEl = document.querySelector("#modal-number");
  const wrapper = document.querySelector("#modal-card-wrapper"); 

  titleEl.textContent = card.Pokemon;
  imgEl.src = card.Imagem;
  imgEl.alt = card.Pokemon || "";
  numEl.textContent = `Nº ${card.Número} | ${card.Coleção}`;
  showCardPrice(card, cardId);
  renderLigaLink(card);
  renderQtyControl(cardId);

  const modal = document.querySelector("#card-modal");
  modal.classList.remove("hidden");
  modal.classList.add("flex");

  const btn = document.querySelector("#modal-toggle-btn");
  btn.textContent = isOwned ? "Remover da Coleção" : "Adicionar à Coleção";
  btn.className = "w-full py-4 text-lg bg-sky-500 text-slate-950 font-black rounded-2xl hover:bg-sky-400 transition shadow-xl shadow-sky-500/20 active:scale-95";
  
  btn.onclick = async () => { 
      await toggleCard(cardId, isOwned); 
      modal.classList.add("hidden"); 
  };

  wrapper.classList.remove("active");
  wrapper.removeAttribute("style");
  
  if (isOwned) {
      wrapper.classList.add("auto-holo");

      wrapper.onmousemove = (e) => {
          wrapper.classList.remove("auto-holo");
          wrapper.classList.add("active");

          const rect = wrapper.getBoundingClientRect();
          const x = e.clientX - rect.left;
          const y = e.clientY - rect.top;
          
          const w = rect.width;
          const h = rect.height;
          const px = Math.abs(Math.floor(100 / w * x) - 100);
          const py = Math.abs(Math.floor(100 / h * y) - 100);
          const pa = (50 - px) + (50 - py);
          const lp = (50 + (px - 50) / 1.5);
          const tp = (50 + (py - 50) / 1.5);
          const px_spark = (50 + (px - 50) / 7);
          const py_spark = (50 + (py - 50) / 7);
          const p_opc = 20 + (Math.abs(pa) * 1.5);

          wrapper.style.setProperty('--grad-pos-x', `${lp}%`);
          wrapper.style.setProperty('--grad-pos-y', `${tp}%`);
          wrapper.style.setProperty('--spark-pos-x', `${px_spark}%`);
          wrapper.style.setProperty('--spark-pos-y', `${py_spark}%`);
          wrapper.style.setProperty('--opacity', `${p_opc / 100}`);
      };

      wrapper.onmouseleave = () => {
          wrapper.classList.remove("active");
          wrapper.removeAttribute("style"); 
          wrapper.classList.add("auto-holo"); 
      };
  } else {
      wrapper.classList.remove("auto-holo");
      wrapper.onmousemove = null;
      wrapper.onmouseleave = null;
  }
  
  const customActions = document.querySelector("#custom-card-actions");
  if (card.customId) {
      customActions.classList.remove("hidden");
      
      document.querySelector("#btn-delete-custom").onclick = () => {
          deleteCustomCard(card.customId);
      };

      document.querySelector("#btn-edit-custom").onclick = () => {
          document.querySelector("#card-modal").classList.add("hidden");
          document.querySelector("#edit-card-modal").classList.remove("hidden");
          document.querySelector("#edit-card-modal").classList.add("flex");
          
          document.querySelector("#edit-card-id").value = card.customId;
          document.querySelector("#edit-card-name").value = card.Pokemon;
          document.querySelector("#edit-card-col").value = card.Coleção;
          document.querySelector("#edit-card-num").value = card.Número;
          document.querySelector("#edit-card-img").value = card.Imagem;
      };
  } else {
      customActions.classList.add("hidden");
  }

  document.querySelector("#btn-cancel-custom-col").onclick = () => {
      document.querySelector("#custom-col-modal").classList.add("hidden");
  };
}

$("#modal-close").onclick = () => $("#card-modal").classList.add("hidden");

function updateGlobalProgress() {
  let total = 0, owned = 0;
  Object.values(state.collections).forEach(c => { total += c.cards.length; owned += c.owned.size; });
  const pct = Math.round((owned / total) * 100) || 0;
  $("#global-progress").classList.remove("hidden");
  $("#global-progress-bar").style.width = `${pct}%`;
  $("#global-progress-text").textContent = `${pct}%`;
  if ($("#side-progress-bar")) $("#side-progress-bar").style.width = `${pct}%`;
  if ($("#side-progress-text")) $("#side-progress-text").textContent = `${pct}%`;
  if ($("#side-progress-detail")) $("#side-progress-detail").textContent = `${owned.toLocaleString("pt-BR")} de ${total.toLocaleString("pt-BR")} cartas`;
  if (state.currentView === "home") renderHome();
}

$("#file-input").onchange = async (e) => {
  const file = e.target.files[0]; if (!file) return;
  const text = await file.text(); processTCGJson(JSON.parse(text));
};

// --- LÓGICA DE ADICIONAR CARTA AVULSA COM VERIFICAÇÃO ANTI-DUPLICAÇÃO ---
const addCardModal = document.querySelector("#add-card-modal");

document.querySelector("#btn-open-add-card")?.addEventListener("click", () => {
    populateThematicSelectInAddModal();
    addCardModal.classList.remove("hidden");
    addCardModal.classList.add("flex");
});

document.querySelector("#btn-cancel-add")?.addEventListener("click", () => {
    addCardModal.classList.add("hidden");
    addCardModal.classList.remove("flex");
});

async function handleAddCustomCard(saveMode, btn) {
    if (!state.user) return;

    const name = document.querySelector("#new-card-name").value.trim();
    const colName = document.querySelector("#new-card-col").value.trim();
    const num = document.querySelector("#new-card-num").value.trim();
    const img = document.querySelector("#new-card-img").value.trim();

    if (!name || !colName || !num || !img) {
        showToast("Por favor, preencha todos os campos da carta.", "warning");
        return;
    }

    // VERIFICAÇÃO ANTI-DUPLICAÇÃO
    if (isDuplicateCard(name, colName, num)) {
        const confirmar = await showConfirmModal({
            title: "Carta Duplicada",
            message: `A carta "${name}" (${colName} #${num}) já existe na sua base de dados!\n\nDeseja salvar mesmo assim uma cópia duplicada?`,
            confirmText: "Salvar Cópia",
            cancelText: "Cancelar",
            type: "warning"
        });
        if (!confirmar) return;
    }

    const originalHTML = btn.innerHTML;
    btn.innerHTML = "<i class='fa-solid fa-circle-notch animate-spin'></i> Salvando...";
    btn.disabled = true;

    const newCard = {
        Pokemon: name,
        Coleção: colName,
        Número: num,
        Imagem: img,
        TCG: document.querySelector("#new-card-tcg")?.value || DEFAULT_TCG
    };

    try {
        // 1. Salva a carta no banco de dados geral
        const customCardsRef = userCol("custom_cards");
        await addDoc(customCardsRef, newCard);

        const cardId = cardIdOf(newCard);
        const colId = newCard.Coleção.replace(/[\s/]/g, '').toLowerCase();

        // 2. Se o modo inclui marcar como obtida ('owned' ou 'fav')
        if (saveMode === 'owned' || saveMode === 'fav') {
            const colRef = userDoc("collections", colId);
            await setDoc(colRef, { [cardId]: true }, { merge: true });
        }

        // 3. Se o modo inclui definir como favorita na Pokédex ('fav')
        if (saveMode === 'fav' && newCard.TCG === DEFAULT_TCG) {
            const baseName = getBaseName(newCard.Pokemon).toLowerCase();
            await ensurePokedex().catch(() => {});
            const species = state.pokedexSpecies.find(s => s.name.english.toLowerCase() === baseName);
            const officialName = species ? species.name.english : newCard.Pokemon;
            
            await setPokedexRepresentative(officialName, cardId);
        }

        // 4. Se informou Coleção Temática (existente ou nova)
        const thematicSelectVal = document.querySelector("#new-card-thematic-select")?.value;
        const thematicInputVal = document.querySelector("#new-card-thematic-input")?.value.trim();

        if (thematicInputVal || thematicSelectVal) {
            let targetColId = "";
            let targetColName = "";

            if (thematicInputVal) {
                targetColName = thematicInputVal;
                targetColId = thematicInputVal.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() + '_' + Date.now();
            } else if (thematicSelectVal && state.thematicCollections[thematicSelectVal]) {
                targetColId = thematicSelectVal;
                targetColName = state.thematicCollections[thematicSelectVal].name;
            }

            if (targetColId) {
                const thematicRef = userDoc("thematic_collections", targetColId);
                await setDoc(thematicRef, { name: targetColName, cards: { [cardId]: true } }, { merge: true });
                showToast(`Carta associada à coleção "${targetColName}"! ⭐`, "success");
            }
        } else {
            showToast(`Carta "${name}" salva com sucesso!`, "success");
        }

        await loadData();

        setTimeout(() => {
            document.querySelector("#form-add-card").reset();
            addCardModal.classList.add("hidden");
            addCardModal.classList.remove("flex");
            btn.innerHTML = originalHTML;
            btn.disabled = false;
        }, 1000);

    } catch (error) {
        console.error("Erro ao guardar carta personalizada:", error);
        showToast("Erro de permissão no Firebase ao salvar carta.", "error");
        btn.innerHTML = originalHTML;
        btn.disabled = false;
    }
}

document.querySelector("#btn-save-card-fav")?.addEventListener("click", function() {
    handleAddCustomCard('fav', this);
});

document.querySelector("#btn-save-card-owned")?.addEventListener("click", function() {
    handleAddCustomCard('owned', this);
});

document.querySelector("#btn-save-card-only")?.addEventListener("click", function() {
    handleAddCustomCard('only', this);
});

document.querySelector("#form-add-card")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const btnFav = document.querySelector("#btn-save-card-fav");
    if (btnFav) handleAddCustomCard('fav', btnFav);
});

async function deleteCustomCard(customId) {
    if (!state.user) return;
    
    const confirmDelete = await showConfirmModal({
        title: "Excluir Carta",
        message: "Tem certeza que deseja remover esta carta permanentemente da sua coleção?",
        confirmText: "Sim, Excluir",
        cancelText: "Cancelar",
        type: "danger"
    });

    if (!confirmDelete) return;

    try {
        const docRef = userDoc("custom_cards", customId);
        await deleteDoc(docRef);
        
        document.querySelector("#card-modal").classList.add("hidden");
        showToast("Carta removida com sucesso!", "success");
        
        // Remove da memória e recarrega as views sem F5
        state.allCardsMap.delete(customId);
        await loadData(); 
        renderAlbums();
        if(state.currentCollection) renderCards();
        
    } catch (error) {
        console.error("Erro ao remover carta:", error);
        showToast("Erro! Não foi possível remover a carta.", "error");
    }
}

async function editCustomCard(customId, updatedFields) {
    if (!state.user) return;

    try {
        const docRef = userDoc("custom_cards", customId);
        await updateDoc(docRef, updatedFields);
        
        document.querySelector("#edit-card-modal").classList.add("hidden");
        showToast("Carta atualizada com sucesso!", "success");
        await loadData(); 
        
    } catch (error) {
        console.error("Erro ao editar carta:", error);
        showToast("Erro! Não foi possível editar a carta.", "error");
    }
}

document.querySelector("#btn-cancel-edit")?.addEventListener("click", () => {
    const m = document.querySelector("#edit-card-modal");
    m.classList.add("hidden");
    m.classList.remove("flex");
});

document.querySelector("#form-edit-card").addEventListener("submit", async (e) => {
    e.preventDefault();
    
    const customId = document.querySelector("#edit-card-id").value;
    const updatedFields = {
        Pokemon: document.querySelector("#edit-card-name").value,
        Coleção: document.querySelector("#edit-card-col").value,
        Número: document.querySelector("#edit-card-num").value,
        Imagem: document.querySelector("#edit-card-img").value
    };

    const btn = e.target.querySelector("button[type='submit']");
    const originalText = btn.textContent;
    btn.textContent = "Salvando...";
    btn.disabled = true;

    await editCustomCard(customId, updatedFields);
    
    btn.textContent = originalText;
    btn.disabled = false;
});

// ==========================================================
// MÓDULO TCGDEX API (INTEGRAÇÃO MULTI-FILTRO E MULTI-IDIOMA)
// ==========================================================

const tcgdexMapColecoes = new Map();
const tcgdexSetsData = {};

const tcgdexIdiomas = [
    { codigo: 'pt', label: 'PT-BR', color: 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' },
    { codigo: 'en', label: 'EN', color: 'bg-sky-500/20 text-sky-400 border border-sky-500/30' },
    { codigo: 'ja', label: 'JP', color: 'bg-rose-500/20 text-rose-400 border border-rose-500/30' }
];

const POKEMON_JA_CACHE = JSON.parse(localStorage.getItem("pokemon_ja_names_cache") || "{}");

async function getJapanesePokemonName(inputName) {
    if (!inputName) return "";
    const cleanName = getBaseName(inputName).trim();
    const cleanLower = cleanName.toLowerCase();

    if (/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(cleanName)) {
        return cleanName;
    }

    if (POKEMON_JA_CACHE[cleanLower]) {
        return POKEMON_JA_CACHE[cleanLower];
    }

    await ensurePokedex().catch(() => {});
    if (Array.isArray(state.pokedexSpecies) && state.pokedexSpecies.length > 0) {
        const found = state.pokedexSpecies.find(s => 
            s.name.english.toLowerCase() === cleanLower ||
            (s.name.french && s.name.french.toLowerCase() === cleanLower)
        );

        if (found && found.name && found.name.japanese) {
            POKEMON_JA_CACHE[cleanLower] = found.name.japanese;
            return found.name.japanese;
        }
    }

    try {
        const apiRes = await fetch(`https://pokeapi.co/api/v2/pokemon-species/${encodeURIComponent(cleanLower)}`);
        if (apiRes.ok) {
            const data = await apiRes.json();
            const jaObj = data.names?.find(n => n.language?.name === 'ja-Hrkt' || n.language?.name === 'ja');
            if (jaObj && jaObj.name) {
                POKEMON_JA_CACHE[cleanLower] = jaObj.name;
                localStorage.setItem("pokemon_ja_names_cache", JSON.stringify(POKEMON_JA_CACHE));
                return jaObj.name;
            }
        }
    } catch (e) {
        console.warn(`[TCGdex] Não foi possível consultar PokéAPI para ${cleanName}:`, e);
    }

    return cleanName;
}

function getEnglishPokemonNameFromJapanese(japaneseName) {
    if (!japaneseName) return "";
    if (Array.isArray(state.pokedexSpecies)) {
        const found = state.pokedexSpecies.find(s => s.name?.japanese === japaneseName.trim());
        if (found && found.name?.english) return found.name.english;
    }
    for (const [enName, jaName] of Object.entries(POKEMON_JA_CACHE)) {
        if (jaName === japaneseName.trim()) {
            return enName.charAt(0).toUpperCase() + enName.slice(1);
        }
    }
    return japaneseName;
}

async function initTCGdex() {
    try {
        const [setsRes, illustratorsRes] = await Promise.allSettled([
            fetch('https://api.tcgdex.net/v2/pt/sets'),
            fetch('https://api.tcgdex.net/v2/pt/illustrators')
        ]);
        
        if (setsRes.status === 'fulfilled') {
            const sets = await setsRes.value.json();
            const datalist = document.getElementById('tcgdex-set-list');
            if (datalist && Array.isArray(sets)) {
                datalist.innerHTML = '';
                sets.reverse().forEach(set => {
                    tcgdexSetsData[set.id] = set.name;
                    const ano = set.releaseDate ? set.releaseDate.split('-')[0] : 'S/D';
                    const nomeExibicao = `${set.name} (${ano})`;
                    tcgdexMapColecoes.set(nomeExibicao, set.id);
                    
                    const option = document.createElement('option');
                    option.value = nomeExibicao;
                    datalist.appendChild(option);
                });
            }
        }

        if (illustratorsRes.status === 'fulfilled') {
            const illustrators = await illustratorsRes.value.json();
            const artistDatalist = document.getElementById('tcgdex-artist-list');
            if (artistDatalist && Array.isArray(illustrators)) {
                artistDatalist.innerHTML = '';
                illustrators.forEach(artist => {
                    const name = typeof artist === 'string' ? artist : (artist.name || artist.id);
                    if (name) {
                        const option = document.createElement('option');
                        option.value = name;
                        artistDatalist.appendChild(option);
                    }
                });
            }
        }
    } catch (err) {
        console.error("Erro ao carregar coleções/ilustradores TCGdex:", err);
    }
}

setTimeout(initTCGdex, 1500);

// --- EVENTOS DOS BOTÕES DE FILTRO DE IDIOMA ---
document.querySelectorAll(".tcgdex-lang-btn").forEach(btn => {
    btn.addEventListener("click", () => {
        const selectedLang = btn.dataset.lang;
        state.tcgdexLangFilter = selectedLang;

        // Atualiza o visual dos botões
        document.querySelectorAll(".tcgdex-lang-btn").forEach(b => {
            b.className = "tcgdex-lang-btn px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase text-slate-400 hover:text-white transition flex items-center gap-1.5";
        });

        if (selectedLang === 'pt') {
            btn.className = "tcgdex-lang-btn px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 shadow flex items-center gap-1.5";
        } else if (selectedLang === 'en') {
            btn.className = "tcgdex-lang-btn px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase bg-sky-500/20 text-sky-400 border border-sky-500/40 shadow flex items-center gap-1.5";
        } else if (selectedLang === 'ja') {
            btn.className = "tcgdex-lang-btn px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase bg-rose-500/20 text-rose-400 border border-rose-500/40 shadow flex items-center gap-1.5";
        } else {
            btn.className = "tcgdex-lang-btn px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase bg-slate-600 text-white shadow";
        }

        // Se já existem resultados na tela, filtra instantaneamente sem refazer requisição
        if (state.tcgdexLastResults && state.tcgdexLastResults.length > 0) {
            filtrarEExibirResultados();
        }
    });
});

window.limparFiltrosTCGdex = function() {
    if (document.getElementById('tcgdex-name')) document.getElementById('tcgdex-name').value = '';
    if (document.getElementById('tcgdex-set')) document.getElementById('tcgdex-set').value = '';
    if (document.getElementById('tcgdex-artist')) document.getElementById('tcgdex-artist').value = '';
    
    // Reseta filtro de idioma para "Todos"
    state.tcgdexLangFilter = "all";
    state.tcgdexLastResults = [];
    document.querySelectorAll(".tcgdex-lang-btn").forEach(b => {
        b.className = "tcgdex-lang-btn px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase text-slate-400 hover:text-white transition flex items-center gap-1.5";
    });
    const btnAll = document.querySelector('.tcgdex-lang-btn[data-lang="all"]');
    if (btnAll) btnAll.className = "tcgdex-lang-btn px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase bg-slate-600 text-white shadow";

    const resultsDiv = document.getElementById('tcgdex-results');
    if (resultsDiv) resultsDiv.innerHTML = '';
};

window.buscarTCGdex = async function() {
    const rawNome = document.getElementById('tcgdex-name')?.value.trim() || "";
    const rawSet = document.getElementById('tcgdex-set')?.value.trim() || "";
    const rawArtista = document.getElementById('tcgdex-artist')?.value.trim() || "";

    if (!rawNome && !rawSet && !rawArtista) {
        showToast("Digite ou selecione pelo menos um filtro (Nome, Coleção ou Artista).", "warning");
        return;
    }

    let nomeOcidental = rawNome;
    let numeroBuscado = null;

    if (rawNome) {
        const partes = rawNome.split(' ');
        if (partes.length > 1) {
            const ultimoTermo = partes[partes.length - 1];
            if (/\d/.test(ultimoTermo)) {
                numeroBuscado = ultimoTermo;
                partes.pop();
                nomeOcidental = partes.join(' ');
            }
        }
    }

    const setId = tcgdexMapColecoes.get(rawSet) || (rawSet ? rawSet : null);

    let nomeJapones = "";
    if (nomeOcidental) {
        nomeJapones = await getJapanesePokemonName(nomeOcidental);
    }

    buscarDadosTCGdexMultiIdioma({
        nomeOcidental,
        nomeJapones,
        setId,
        artista: rawArtista,
        numeroFiltro: numeroBuscado
    });
};

window.handleTCGdexSet = function(val) { window.buscarTCGdex(); };
window.buscarTCGdexNome = function() { window.buscarTCGdex(); };
window.buscarTCGdexArtista = function() { window.buscarTCGdex(); };

async function buscarDadosTCGdexMultiIdioma({ nomeOcidental, nomeJapones, setId, artista, numeroFiltro }) {
    const resultsDiv = document.getElementById('tcgdex-results');
    const loadingDiv = document.getElementById('tcgdex-loading');
    
    resultsDiv.innerHTML = '';
    loadingDiv.classList.remove('hidden');

    try {
        // Se o usuário selecionou um idioma específico, busca somente nele!
        const idiomasParaConsultar = state.tcgdexLangFilter === 'all'
            ? tcgdexIdiomas
            : tcgdexIdiomas.filter(i => i.codigo === state.tcgdexLangFilter);

        const promessas = idiomasParaConsultar.map(async (idioma) => {
            try {
                const queryParams = [];

                if (idioma.codigo === 'ja') {
                    const nomeParaBusca = nomeJapones || nomeOcidental;
                    if (nomeParaBusca) queryParams.push(`name=${encodeURIComponent(nomeParaBusca)}`);
                } else {
                    if (nomeOcidental) queryParams.push(`name=${encodeURIComponent(nomeOcidental)}`);
                }

                if (artista) {
                    queryParams.push(`illustrator=${encodeURIComponent(artista)}`);
                }
                
                if (setId) {
                    queryParams.push(`set=${encodeURIComponent(setId)}`);
                }

                const endpoint = `cards?${queryParams.join('&')}`;
                const response = await fetch(`https://api.tcgdex.net/v2/${idioma.codigo}/${endpoint}`);
                if (!response.ok) return [];
                
                let listaCartas = await response.json();
                if (!Array.isArray(listaCartas)) listaCartas = [];

                if (numeroFiltro) {
                    listaCartas = listaCartas.filter(carta => {
                        if (!carta.localId) return false;
                        const localIdFormatado = carta.localId.toString().toLowerCase().replace(/^0+/, '');
                        const filtroFormatado = numeroFiltro.toLowerCase().replace(/^0+/, '');
                        return localIdFormatado === filtroFormatado || localIdFormatado.includes(filtroFormatado);
                    });
                }

                return listaCartas.map(carta => ({ 
                    ...carta, 
                    idiomaObj: idioma,
                    nomeBuscaOcidental: nomeOcidental
                }));
            } catch (error) {
                return [];
            }
        });

        const resultadosTratados = await Promise.all(promessas);
        state.tcgdexLastResults = resultadosTratados.flat();
        filtrarEExibirResultados();

    } catch (error) {
        loadingDiv.classList.add('hidden');
        resultsDiv.innerHTML = '<p class="text-rose-500 col-span-full text-center py-8">Erro na comunicação com a API.</p>';
    }
}

function filtrarEExibirResultados() {
    let cartas = state.tcgdexLastResults || [];

    // Filtra localmente de acordo com o idioma ativo
    if (state.tcgdexLangFilter !== 'all') {
        cartas = cartas.filter(c => c.idiomaObj.codigo === state.tcgdexLangFilter);
    }

    renderizarResultadosTCGdex(cartas);
}

function renderizarResultadosTCGdex(todasAsCartas) {
    const resultsDiv = document.getElementById('tcgdex-results');
    document.getElementById('tcgdex-loading').classList.add('hidden');

    if (todasAsCartas.length === 0) {
        resultsDiv.innerHTML = '<p class="text-slate-400 col-span-full text-center py-8">Nenhuma carta encontrada para este idioma ou filtro.</p>';
        return;
    }

    resultsDiv.innerHTML = '';

    todasAsCartas.forEach(carta => {
        const imgUrl = carta.image ? `${carta.image}/low.webp` : 'https://via.placeholder.com/240x330?text=Sem+Imagem';
        const imgHighUrl = carta.image ? `${carta.image}/high.png` : '';
        const { label, color } = carta.idiomaObj;
        
        const setId = carta.id ? carta.id.split('-')[0] : '';
        const nomeColecao = tcgdexSetsData[setId] || 'Promo / Desconhecida';
        
        let nomePokemonParaImportar = carta.name;
        if (carta.idiomaObj.codigo === 'ja') {
            nomePokemonParaImportar = carta.nomeBuscaOcidental || getEnglishPokemonNameFromJapanese(carta.name) || carta.name;
        }

        const jaCadastrada = isDuplicateCard(nomePokemonParaImportar, nomeColecao, carta.localId || '0');

        const cardElement = document.createElement('div');
        cardElement.className = 'flex flex-col gap-2 items-center bg-slate-900/40 p-2 rounded-2xl border border-slate-800 hover:border-sky-500/50 transition cursor-pointer group';
        
        cardElement.innerHTML = `
            <div class="relative w-full aspect-[3/4] rounded-xl overflow-hidden shadow-lg">
                <span class="absolute top-2 right-2 px-1.5 py-0.5 text-[11px] font-black rounded backdrop-blur-md z-20 ${color}">
                    ${label}
                </span>

                ${jaCadastrada ? `
                <span class="absolute top-2 left-2 px-1.5 py-0.5 text-[11px] font-black rounded backdrop-blur-md z-20 bg-emerald-500 text-slate-950 border border-emerald-400 flex items-center gap-1 shadow">
                    <i class="fa-solid fa-circle-check"></i> Cadastrada
                </span>
                ` : ''}
                
                <div class="absolute inset-0 bg-slate-950/60 opacity-0 group-hover:opacity-100 transition duration-300 flex flex-col items-center justify-center z-10">
                    <div class="w-10 h-10 ${jaCadastrada ? 'bg-amber-500' : 'bg-sky-500'} rounded-full flex items-center justify-center text-slate-950 shadow-lg transform scale-75 group-hover:scale-100 transition">
                        <i class="fa-solid ${jaCadastrada ? 'fa-copy' : 'fa-plus'} text-xl"></i>
                    </div>
                    <p class="text-[10px] text-white font-bold mt-2 uppercase tracking-wide">${jaCadastrada ? 'Importar Cópia' : 'Importar'}</p>
                </div>

                <img referrerpolicy="no-referrer" src="${imgUrl}" alt="${escHTML(carta.name)}" width="245" height="342" class="w-full h-full object-cover" loading="lazy" decoding="async">
            </div>
            
            <div class="w-full px-1 text-center">
                <p class="text-[10px] font-bold text-slate-200 truncate" title="${carta.name}">
                    ${carta.name} ${carta.idiomaObj.codigo === 'ja' && nomePokemonParaImportar !== carta.name ? `<span class="text-[10px] text-slate-400 font-normal">(${nomePokemonParaImportar})</span>` : ''}
                </p>
                <p class="text-[11px] font-mono text-slate-400 truncate" title="${nomeColecao}">${nomeColecao} #${carta.localId || '0'}</p>
            </div>
        `;

        cardElement.onclick = async () => {
            if (jaCadastrada) {
                const confirmar = await showConfirmModal({
                    title: "Carta Já Cadastrada",
                    message: `A carta "${nomePokemonParaImportar}" (${nomeColecao} #${carta.localId}) já existe na sua coleção!\n\nDeseja abrir o formulário para adicionar uma cópia duplicada?`,
                    confirmText: "Importar Cópia",
                    cancelText: "Cancelar",
                    type: "warning"
                });
                if (!confirmar) return;
            }

            document.querySelector("#new-card-name").value = nomePokemonParaImportar;
            document.querySelector("#new-card-col").value = nomeColecao;
            document.querySelector("#new-card-num").value = carta.localId || '0';
            document.querySelector("#new-card-img").value = imgHighUrl;
            
            populateThematicSelectInAddModal();
            
            document.querySelector("#add-card-modal").classList.remove("hidden");
            document.querySelector("#add-card-modal").classList.add("flex");
        };

        resultsDiv.appendChild(cardElement);
    });
}

// ==========================================
// MÓDULO COLEÇÕES TEMÁTICAS
// ==========================================

async function renameThematicCollection(colId, newName) {
    if (!state.user || !colId || !newName.trim()) return;
    try {
        const docRef = userDoc("thematic_collections", colId);
        await updateDoc(docRef, { name: newName.trim() });
        if (state.currentThematicCollection === colId) {
            $("#thematic-details-title").textContent = newName.trim();
        }
        showToast("Coleção renomeada com sucesso!", "success");
    } catch (err) {
        console.error("Erro ao renomear coleção temática:", err);
        showToast("Erro ao renomear a coleção no Firebase.", "error");
    }
}

async function deleteThematicCollection(colId) {
    if (!state.user || !colId) return;
    const colName = state.thematicCollections[colId]?.name || "esta coleção";
    
    const confirmar = await showConfirmModal({
        title: "Excluir Coleção Temática",
        message: `Tem certeza que deseja excluir permanentemente a coleção "${colName}"?`,
        confirmText: "Sim, Excluir",
        cancelText: "Cancelar",
        type: "danger"
    });

    if (!confirmar) return;

    try {
        const docRef = userDoc("thematic_collections", colId);
        await deleteDoc(docRef);

        if (state.currentThematicCollection === colId) {
            state.currentThematicCollection = null;
            $("#thematic-collection-details").classList.add("hidden");
            $("#thematic-albums-grid").classList.remove("hidden");
        }
        showToast(`Coleção "${colName}" excluída.`, "info");
    } catch (err) {
        console.error("Erro ao excluir coleção temática:", err);
        showToast("Erro ao excluir a coleção no Firebase.", "error");
    }
}

function openRenameThematicModal(colId) {
    const col = state.thematicCollections[colId];
    if (!col) return;

    $("#rename-thematic-id").value = colId;
    $("#rename-thematic-name-input").value = col.name;

    const modal = $("#rename-thematic-modal");
    modal.classList.remove("hidden");
    modal.classList.add("flex");
    setTimeout(() => $("#rename-thematic-name-input").focus(), 100);
}

// ================= MASTER SETS AUTOMÁTICOS =================
let syncingMasters = false;
const ARTIST_SYNC_TTL = 24 * 3600 * 1000;
const artistRecoveryTried = new Set(); // master sets de artista vazios: tenta reconstruir 1x por sessão
const thematicDoc = (colId) => userDoc("thematic_collections", colId);

// Mantém os master sets por Pokémon e por artista sempre completos
async function syncAutoMastersets() {
  if (syncingMasters || !state.user || !state.allCardsMap.size) return;
  syncingMasters = true;
  try {
    await migrateLegacyCardIds(); // IDs antigos primeiro, senão cartas excluídas "voltariam"
    for (const [colId, col] of Object.entries(state.thematicCollections)) {
      if (!col.autoSpecies?.length) continue;
      try { await ensureSpeciesIndex(); } catch (e) { console.warn("Pokédex indisponível para o sync de master sets:", e); continue; }
      const missing = {};
      col.autoSpecies.forEach(sp => (state.pokedexCardsBySpecies[sp] || []).forEach(c => {
        const id = cardIdOf(c);
        if (!col.cards?.[id] && !col.excluded?.[id]) missing[id] = true;
      }));
      const n = Object.keys(missing).length;
      if (!n) continue;
      await setDoc(thematicDoc(colId), { cards: missing }, { merge: true });
      showToast(`${n} carta(s) nova(s) adicionada(s) em "${col.name}"`, "success");
    }
    for (const [colId, col] of Object.entries(state.thematicCollections)) {
      if (!col.autoCharacter) continue;
      const missing = {};
      findCharacterCards(col.autoCharacter.tcg, col.autoCharacter.name).forEach(id => { if (!col.cards?.[id] && !col.excluded?.[id]) missing[id] = true; });
      const n = Object.keys(missing).length;
      if (!n) continue;
      await setDoc(thematicDoc(colId), { cards: missing }, { merge: true });
      showToast(`${n} carta(s) nova(s) adicionada(s) em "${col.name}"`, "success");
    }
    for (const [colId, col] of Object.entries(state.thematicCollections)) {
      if (!col.autoArtist) continue;
      // Vazio = foi zerado pelo bug antigo (ver abaixo): reconstrói já, sem esperar as 24h
      const isEmpty = !Object.keys(col.cards || {}).length;
      if (isEmpty ? artistRecoveryTried.has(colId) : Date.now() - (col.artistSyncedAt || 0) < ARTIST_SYNC_TTL) continue;
      if (isEmpty) artistRecoveryTried.add(colId);
      try {
        const { found } = await fetchArtistCards(col.autoArtist);
        const missing = {};
        Object.keys(found).forEach(id => { if (!col.cards?.[id] && !col.excluded?.[id]) missing[id] = true; });
        const n = Object.keys(missing).length;
        // ATENÇÃO: no Firestore, um mapa VAZIO num setDoc com merge SUBSTITUI o campo inteiro.
        // Gravar { cards: {} } apagava todas as cartas do master set. Só envia "cards" se houver novidade.
        await setDoc(thematicDoc(colId), n ? { cards: missing, artistSyncedAt: Date.now() } : { artistSyncedAt: Date.now() }, { merge: true });
        if (n) showToast(isEmpty ? `"${col.name}" recuperado: ${n} carta(s) de ${col.autoArtist}.` : `${n} carta(s) nova(s) de ${col.autoArtist} em "${col.name}"`, "success");
      } catch (e) { console.warn("Sync de artista falhou:", col.autoArtist, e); }
    }
  } catch (e) {
    console.error("Erro no sync de master sets:", e);
  } finally {
    syncingMasters = false;
  }
}

// Liga todas as suas coleções a sets do TCGdex (resultado fica salvo no navegador)
const triedSets = new Set();
async function ensureAllSetsMapped() {
  const sample = new Map();
  state.allCardsMap.forEach(c => { if (tcgOf(c) === DEFAULT_TCG && !sample.has(c.Coleção) && String(c.Número).includes("/")) sample.set(c.Coleção, c.Número); });
  const names = [...sample.keys()].filter(n => !setIdCache[n] && !triedSets.has(n));
  if (!names.length) return;
  showToast("Ligando suas coleções ao TCGdex (só na primeira vez)…", "info");
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < names.length) {
      const n = names[i++];
      triedSets.add(n);
      try { await resolveSetId(n, sample.get(n)); } catch {}
    }
  }));
}

// Cartas do artista no TCGdex → cartas equivalentes na sua base
async function fetchArtistCards(artist) {
  const res = await fetch(`https://api.tcgdex.net/v2/en/cards?illustrator=${encodeURIComponent(artist)}`);
  if (!res.ok) throw new Error("TCGdex respondeu " + res.status);
  const list = await res.json();
  await ensureAllSetsMapped();
  const normLocal = (v) => String(v).split("/")[0].trim().toUpperCase().replace(/^0+(?=\d)/, "");
  const idx = new Map();
  state.allCardsMap.forEach((c, cardId) => {
    const setId = setIdCache[c.Coleção];
    if (setId) idx.set(`${setId}|${normLocal(c.Número)}`, cardId);
  });
  const found = {};
  let unmatched = 0;
  for (const b of list) {
    const local = String(b.localId ?? b.id.slice(b.id.lastIndexOf("-") + 1));
    const setId = b.id.slice(0, b.id.length - local.length - 1);
    const cardId = idx.get(`${setId}|${normLocal(local)}`);
    if (cardId) found[cardId] = true; else unmatched++;
  }
  return { found, total: list.length, unmatched };
}

function openArtistMastersetDialog() {
  let dlg = document.querySelector("#artist-dialog");
  if (!dlg) {
    dlg = document.createElement("div");
    dlg.id = "artist-dialog";
    dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-labelledby", "artist-title"); dlg.tabIndex = -1;
    dlg.className = "fixed inset-0 z-50 hidden items-center justify-center bg-slate-950/80 p-4";
    dlg.innerHTML = `
      <div class="w-full max-w-md bg-slate-900 border border-slate-700 rounded-2xl p-6">
        <h3 id="artist-title" class="text-lg font-bold text-white mb-1">Master set por artista</h3>
        <p class="text-sm text-slate-400 mb-4">Traz todas as cartas do artista que existem na sua base. Depois é só marcar as que você tem.</p>
        <input id="artist-name" type="text" placeholder="Ex.: Oswaldo Kato" class="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-white outline-none focus:border-indigo-500">
        <p id="artist-status" class="text-xs text-slate-400 mt-3 min-h-[1rem]"></p>
        <div class="flex justify-end gap-2 mt-4">
          <button id="artist-cancel" class="px-4 py-2 rounded-xl text-sm text-slate-300 hover:text-white">Cancelar</button>
          <button id="artist-create" class="px-4 py-2 rounded-xl text-sm font-bold bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50">Criar</button>
        </div>
      </div>`;
    document.body.appendChild(dlg);
    registerModal(dlg);
    const close = () => { dlg.classList.add("hidden"); dlg.classList.remove("flex"); };
    dlg.querySelector("#artist-cancel").onclick = close;
    dlg.onclick = (e) => { if (e.target === dlg) close(); };
    dlg.querySelector("#artist-create").onclick = async () => {
      const name = dlg.querySelector("#artist-name").value.trim();
      const status = dlg.querySelector("#artist-status");
      const btn = dlg.querySelector("#artist-create");
      if (!name || !state.user) return;
      btn.disabled = true;
      status.textContent = "Buscando cartas no TCGdex…";
      try {
        const { found, total, unmatched } = await fetchArtistCards(name);
        const n = Object.keys(found).length;
        if (!total) { status.textContent = "Nenhuma carta encontrada para esse artista. Confira a grafia do nome."; return; }
        if (!n) { status.textContent = `O TCGdex tem ${total} carta(s) dele(a), mas nenhuma está na sua base.`; return; }
        const colId = `artista_${normName(name)}`;
        await setDoc(thematicDoc(colId), { name: `Master Set: ${name}`, cards: found, autoArtist: name, artistSyncedAt: Date.now() }, { merge: true });
        showToast(`${n} cartas de ${name} adicionadas${unmatched ? ` (${unmatched} do TCGdex ainda não estão na sua base)` : ""}.`, "success");
        dlg.querySelector("#artist-name").value = "";
        status.textContent = "";
        close();
      } catch (err) {
        console.error(err);
        status.textContent = "Não foi possível consultar o TCGdex agora. Tente novamente.";
      } finally {
        btn.disabled = false;
      }
    };
  }
  dlg.classList.remove("hidden");
  dlg.classList.add("flex");
  dlg.querySelector("#artist-name").focus();
}

function ensureArtistButton(grid) {
  if (grid.parentElement && !document.querySelector("#btn-char-masterset")) {
    const b = document.createElement("button");
    b.id = "btn-char-masterset";
    b.className = "mb-4 mr-2 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-bold transition";
    b.innerHTML = '<i class="fa-solid fa-user-plus"></i> Master set de personagem';
    b.onclick = openCharacterMastersetDialog;
    grid.parentElement.insertBefore(b, grid);
  }
  if (document.querySelector("#btn-artist-masterset") || !grid.parentElement) return;
  const btn = document.createElement("button");
  btn.id = "btn-artist-masterset";
  btn.className = "mb-4 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-bold transition";
  btn.innerHTML = '<i class="fa-solid fa-palette"></i> Master set por artista';
  btn.onclick = openArtistMastersetDialog;
  grid.parentElement.insertBefore(btn, grid);
}

function attachThematicListener() {
    if (!state.user) return;
    const colRef = userCol("thematic_collections");
    
    if (state.unsubscribeMap['thematic']) state.unsubscribeMap['thematic']();
    
    state.unsubscribeMap['thematic'] = onSnapshot(colRef, (snapshot) => {
        state.thematicCollections = {};
        snapshot.forEach(doc => { state.thematicCollections[doc.id] = { id: doc.id, ...doc.data() }; });
        updateSidebarCounts();
        
        if (state.currentView === 'custom-col') {
            renderThematicAlbums();
            if (state.currentThematicCollection) renderThematicCards();
        }
        syncAutoMastersets();
    }, (err) => console.error("Erro nas coleções temáticas:", err));
}

function renderThematicAlbums() {
    const grid = $("#thematic-albums-grid"); 
    if (!grid) return;
    grid.innerHTML = "";
    ensureArtistButton(grid);

    const keys = Object.keys(state.thematicCollections);
    if (keys.length === 0) {
        grid.innerHTML = `<div class="col-span-full py-10 text-center text-slate-400">Você ainda não tem nenhuma Coleção Temática. <br> Abra uma carta e clique em "Adicionar a Coleção Temática".</div>`;
        return;
    }

    keys.sort().forEach(id => {
        const col = state.thematicCollections[id];
        const numCards = col.cards ? Object.keys(col.cards).length : 0;
        const coverId = col.cover && col.cards?.[col.cover] ? col.cover : Object.keys(col.cards || {})[0];
        const coverImg = coverId ? state.allCardsMap.get(coverId)?.Imagem : null;
        
        const cardDiv = document.createElement("div");
        cardDiv.className = "group p-5 bg-slate-800/50 border border-slate-700 rounded-2xl text-left hover:border-indigo-500 transition shadow-xl flex flex-col justify-between cursor-pointer";
        cardDiv.innerHTML = `
            ${coverImg ? `<div class="mb-4 flex justify-center"><img referrerpolicy="no-referrer" src="${coverImg}" alt="Capa de ${escHTML(col.name)}" width="112" height="149" class="w-28 aspect-[3/4] object-cover rounded-xl border border-indigo-500/40 shadow-lg" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${PLACEHOLDER_IMG}'"></div>` : ''}
            <div>
                <div class="flex justify-between items-start mb-4">
                    <h4 class="font-bold text-indigo-400 text-base group-hover:text-indigo-300 transition pr-2">${col.name}</h4>
                    <div class="flex items-center gap-1">
                        <button class="btn-card-rename p-2 rounded-lg bg-slate-800 hover:bg-amber-500/20 text-slate-400 hover:text-amber-400 border border-slate-700 transition" title="Renomear Coleção">
                            <i class="fa-solid fa-pen text-xs"></i>
                        </button>
                        <button class="btn-card-delete p-2 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 border border-slate-700 transition" title="Excluir Coleção">
                            <i class="fa-solid fa-trash text-xs"></i>
                        </button>
                    </div>
                </div>
                <p class="text-xs text-slate-400">${numCards} cartas cadastradas</p>
            </div>
            <div class="mt-4 pt-3 border-t border-slate-700/50 flex justify-between items-center text-xs font-bold text-indigo-400 group-hover:text-indigo-300">
                <span>Ver Coleção</span>
                <i class="fa-solid fa-arrow-right transition transform group-hover:translate-x-1"></i>
            </div>
        `;
        
        cardDiv.onclick = (e) => {
            if (e.target.closest('.btn-card-rename')) {
                e.stopPropagation();
                openRenameThematicModal(id);
                return;
            }
            if (e.target.closest('.btn-card-delete')) {
                e.stopPropagation();
                deleteThematicCollection(id);
                return;
            }
            state.currentThematicCollection = id; 
            state.thematicSearch = ""; if ($("#thematic-search")) $("#thematic-search").value = "";
            $("#thematic-details-title").textContent = col.name; 
            $("#thematic-collection-details").classList.remove("hidden");
            $("#thematic-albums-grid").classList.add("hidden");
            renderThematicCards(); 
        };
        grid.appendChild(cardDiv);
    });
}

$("#close-thematic-details").onclick = () => {
    state.currentThematicCollection = null;
    $("#thematic-collection-details").classList.add("hidden");
    $("#thematic-albums-grid").classList.remove("hidden");
};

function renderThematicCards() {
    const grid = $("#thematic-cards-grid"); 
    if (!grid) return;
    grid.innerHTML = "";
    const binderMode = viewModeOf("thematic") === "binder";
    const binderSlots = [];
    showGrid(grid); // o modo binder, se ativo, esconde a grade de novo no fim
    
    const colData = state.thematicCollections[state.currentThematicCollection];
    if (!colData || !colData.cards) return;
    const cardsArray = Object.keys(colData.cards);
    const coverNow = colData.cover && colData.cards[colData.cover] ? colData.cover : null;
    // A contagem será atualizada dinamicamente após a renderização
    setTimeout(() => {
        $("#thematic-details-subtitle").textContent = `${obtainedCount} obtidas de ${cardsArray.length} totais`;
    }, 50);
    if (cardsArray.length === 0) {
        grid.innerHTML = `<p class="col-span-full text-center text-slate-400 py-10">Não há cartas nesta coleção.</p>`;
        return;
    }

    // Mapa de metadados para buscar a data de lançamento
    const metaMap = {};
    if (state.colecoesIndex) {
        state.colecoesIndex.forEach(c => { metaMap[c.name.toLowerCase()] = c; });
    }

    // Ordenação (1º Pokedex ID, 2º Data Lançamento Coleção)
    cardsArray.sort((a, b) => {
        const cardA = state.allCardsMap.get(a);
        const cardB = state.allCardsMap.get(b);
        if (!cardA || !cardB) return 0;

        const speciesA = state.pokedexSpecies.find(s => s.name.english.toLowerCase() === getBaseName(cardA.Pokemon).toLowerCase());
        const speciesB = state.pokedexSpecies.find(s => s.name.english.toLowerCase() === getBaseName(cardB.Pokemon).toLowerCase());
        const idA = speciesA ? speciesA.id : 9999;
        const idB = speciesB ? speciesB.id : 9999;
        
        if (idA !== idB) return idA - idB;

        const metaA = metaMap[cardA.Coleção.toLowerCase()] || {};
        const metaB = metaMap[cardB.Coleção.toLowerCase()] || {};
        const dateA = metaA.dataLancamento || "1900-01-01";
        const dateB = metaB.dataLancamento || "1900-01-01";
        return dateA.localeCompare(dateB);
    });

    let obtainedCount = 0;

    const fragment = document.createDocumentFragment();
    cardsArray.forEach(cardId => {
        const cardObj = state.allCardsMap.get(cardId);
        if (!cardObj) return;

        // Verifica se realmente possui na base principal
        const realColId = cardObj.Coleção.replace(/[\s/]/g, '').toLowerCase();
        const isOwned = state.collections[realColId]?.owned.has(cardId);
        if (isOwned) obtainedCount++;

        // Busca: todas as palavras digitadas precisam aparecer no nome, na coleção ou no número
        const hay = normChar(`${cardObj.Pokemon} ${cardObj.Coleção} ${cardObj.Número}`);
        if (!normChar(state.thematicSearch).split(" ").filter(Boolean).every(t => hay.includes(t))) return;
        if (binderMode) {
            binderSlots.push({ img: cardObj.Imagem, title: `${cardObj.Pokemon} · ${cardObj.Coleção} #${cardObj.Número}`, owned: !!isOwned, tag: isOwned ? "" : `#${cardObj.Número}`,
                onClick: () => openModal(cardObj, cardId, !!state.collections[realColId]?.owned.has(cardId)) });
            return;
        }

        const container = document.createElement("div");
        container.className = `flex flex-col gap-2 items-center bg-slate-900/40 p-2 rounded-2xl border ${isOwned ? 'border-indigo-500/50 hover:border-indigo-400' : 'border-slate-800'} transition relative`;
        container.innerHTML = `
        <div class="card-container relative w-full aspect-[3/4] cursor-pointer transition ${isOwned ? '' : 'grayscale opacity-40'}">
            <img referrerpolicy="no-referrer" src="${cardObj.Imagem}" alt="${escHTML(cardObj.Pokemon)}" width="245" height="342" class="w-full h-full object-cover rounded-xl border ${isOwned ? 'border-indigo-500/50' : 'border-slate-800'}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${PLACEHOLDER_IMG}'">
        </div>
        <div class="flex items-center justify-between w-full px-1">
            <span class="text-[11px] font-mono text-slate-400">#${cardObj.Número}</span>
            <div class="pokeball-toggle ${isOwned ? 'active' : ''}" title="${isOwned ? 'Tenho' : 'Não tenho'}"></div>
        </div>
        <button class="cover-thematic-btn absolute -top-2 -left-2 w-8 h-8 rounded-full shadow-lg transition flex items-center justify-center text-[12px] z-40 border-2 border-slate-900 ${cardId === coverNow ? 'bg-amber-400 text-slate-950' : 'bg-slate-700 text-slate-300 hover:bg-amber-400 hover:text-slate-950'}" title="${cardId === coverNow ? 'Capa da coleção' : 'Definir como capa'}">
            <i class="fa-solid fa-image"></i>
        </button>
        <button class="remove-thematic-btn absolute -top-2 -right-2 w-8 h-8 bg-rose-500 text-white rounded-full shadow-[0_0_15px_rgba(244,63,94,0.5)] hover:bg-rose-400 transition flex items-center justify-center text-[12px] z-40 border-2 border-slate-900">
            <i class="fa-solid fa-trash"></i>
        </button>
        `;
        const cardBox = container.querySelector('.card-container');
        const imgEl = cardBox.querySelector('img');
        const toggleEl = container.querySelector('.pokeball-toggle');
        const ownedNow = () => !!state.collections[realColId]?.owned.has(cardId);
        const paint = () => {
            const o = ownedNow();
            toggleEl.classList.toggle('active', o);
            toggleEl.title = o ? 'Tenho' : 'Não tenho';
            cardBox.classList.toggle('grayscale', !o);
            cardBox.classList.toggle('opacity-40', !o);
            imgEl.classList.toggle('border-indigo-500/50', o);
            imgEl.classList.toggle('border-slate-800', !o);
            container.classList.toggle('border-indigo-500/50', o);
            container.classList.toggle('border-slate-800', !o);
            $("#thematic-details-subtitle").textContent = `${grid.querySelectorAll('.pokeball-toggle.active').length} obtidas de ${cardsArray.length} totais`;
        };
        cardBox.onclick = () => openModal(cardObj, cardId, ownedNow());
        toggleEl.onclick = async (e) => {
            e.stopPropagation();
            const pending = toggleCard(cardId, ownedNow(), true); // atualização otimista roda de imediato
            paint();
            await pending;
            paint(); // se o Firebase falhar, o estado local é revertido e a carta acompanha
        };
        
        container.querySelector('.cover-thematic-btn').onclick = async (e) => {
            e.stopPropagation();
            vibrateTouch();
            const btn = e.currentTarget;
            const colId = state.currentThematicCollection;
            state.thematicCollections[colId].cover = cardId; // atualiza na hora, sem recarregar
            grid.querySelectorAll('.cover-thematic-btn').forEach(b => {
                b.className = b.className.replace('bg-amber-400 text-slate-950', 'bg-slate-700 text-slate-300 hover:bg-amber-400 hover:text-slate-950');
                b.title = 'Definir como capa';
            });
            btn.className = btn.className.replace('bg-slate-700 text-slate-300 hover:bg-amber-400 hover:text-slate-950', 'bg-amber-400 text-slate-950');
            btn.title = 'Capa da coleção';
            try {
                await setDoc(userDoc("thematic_collections", colId), { cover: cardId }, { merge: true });
                showToast("Capa da coleção definida!", "success");
            } catch (err) {
                console.error("Erro ao definir capa:", err);
                showToast("Erro ao definir a capa.", "error");
            }
        };

        container.querySelector('.remove-thematic-btn').onclick = async (e) => {
            e.stopPropagation();
            vibrateTouch();
            const confirmar = await showConfirmModal({
                title: "Remover Carta",
                message: `Tem certeza que deseja remover ${cardObj.Pokemon} desta coleção temática?`,
                confirmText: "Remover",
                cancelText: "Cancelar",
                type: "danger"
            });
            if (confirmar) {
                const docRef = userDoc("thematic_collections", state.currentThematicCollection);
                try {
                    await setDoc(docRef, { cards: { [cardId]: deleteField() }, excluded: { [cardId]: true } }, { merge: true });
                    showToast("Carta removida da coleção temática.", "info");
                } catch (err) {
                    console.error("Erro ao remover:", err);
                    showToast("Erro ao remover a carta.", "error");
                }
            }
        };
        fragment.appendChild(container);
    });
    if (binderMode) {
        renderBinderView(grid, "thematic:" + state.currentThematicCollection, binderSlots, { emptyText: "Nenhuma carta encontrada para essa busca.", sig: state.thematicSearch });
        return;
    }
    if (!fragment.childNodes.length) { grid.innerHTML = `<p class="col-span-full text-center text-slate-400 py-10">Nenhuma carta encontrada para essa busca.</p>`; return; }
    grid.appendChild(fragment);
}

// Botões de Ação das Coleções Temáticas
document.querySelector("#btn-rename-thematic")?.addEventListener("click", () => {
    if (state.currentThematicCollection) {
        openRenameThematicModal(state.currentThematicCollection);
    }
});

document.querySelector("#btn-delete-thematic")?.addEventListener("click", () => {
    if (state.currentThematicCollection) {
        deleteThematicCollection(state.currentThematicCollection);
    }
});

document.querySelector("#btn-cancel-rename-thematic")?.addEventListener("click", () => {
    const modal = $("#rename-thematic-modal");
    modal.classList.add("hidden");
    modal.classList.remove("flex");
});

document.querySelector("#btn-save-rename-thematic")?.addEventListener("click", async () => {
    const colId = $("#rename-thematic-id").value;
    const newName = $("#rename-thematic-name-input").value;
    if (newName && newName.trim()) {
        await renameThematicCollection(colId, newName);
        const modal = $("#rename-thematic-modal");
        modal.classList.add("hidden");
        modal.classList.remove("flex");
    } else {
        showToast("Por favor, digite um nome válido para a coleção.", "warning");
    }
});

document.querySelector("#btn-add-to-custom-col").onclick = () => {
    const select = document.querySelector("#select-custom-col");
    select.innerHTML = '<option value="">Selecione uma existente...</option>';
    
    Object.values(state.thematicCollections).sort((a,b) => a.name.localeCompare(b.name)).forEach(col => {
        const opt = document.createElement("option");
        opt.value = col.id;
        opt.textContent = col.name;
        select.appendChild(opt);
    });

    document.querySelector("#new-custom-col-name").value = "";
    document.querySelector("#custom-col-modal").classList.remove("hidden");
    document.querySelector("#custom-col-modal").classList.add("flex");
};

document.querySelector("#btn-cancel-custom-col").onclick = () => {
    document.querySelector("#custom-col-modal").classList.add("hidden");
    document.querySelector("#custom-col-modal").classList.remove("flex");
};

document.querySelector("#btn-save-custom-col").onclick = async () => {
    if (!state.user || (!state.currentViewedCardId && !state.pendingMasterSetPokemon)) return;

    const selectVal = document.querySelector("#select-custom-col").value;
    const inputVal = document.querySelector("#new-custom-col-name").value.trim();
    
    let colId = "";
    let colName = "";

    if (inputVal) {
        colName = inputVal;
        colId = inputVal.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() + '_' + Date.now();
    } else if (selectVal) {
        colId = selectVal;
        colName = state.thematicCollections[selectVal].name;
    } else {
        showToast("Selecione uma coleção ou crie uma nova!", "warning");
        return;
    }

    const btn = document.querySelector("#btn-save-custom-col");
    btn.textContent = "Salvando...";

    try {
        const docRef = userDoc("thematic_collections", colId);
        
        let cardsToAdd = {};
        let masterSpecies = null;
        if (state.pendingMasterSetPokemon) {
            await ensureSpeciesIndex();
            const tcgCards = state.pokedexCardsBySpecies[state.pendingMasterSetPokemon] || [];
            tcgCards.forEach(c => { cardsToAdd[cardIdOf(c)] = true; });
            masterSpecies = state.pendingMasterSetPokemon;
            state.pendingMasterSetPokemon = null; // Limpa após usar
        } else if (state.currentViewedCardId) {
            cardsToAdd[state.currentViewedCardId] = true;
        }

        await setDoc(docRef, { name: colName, cards: cardsToAdd, ...(masterSpecies ? { autoSpecies: arrayUnion(masterSpecies) } : {}) }, { merge: true });

        document.querySelector("#custom-col-modal").classList.add("hidden");
        document.querySelector("#custom-col-modal").classList.remove("flex");
        
        showToast(`Carta adicionada à coleção "${colName}"! ⭐`, "success");

    } catch (err) {
        console.error(err);
        showToast("Erro ao salvar na coleção temática.", "error");
    } finally {
        btn.textContent = "Adicionar";
    }
};


// Necessário porque o onclick inline em renderCards() enxerga apenas o escopo global
window.setPokedexRepresentative = setPokedexRepresentative;

// Preenche o seletor de TCG do modal "Adicionar Carta"
function populateTcgSelect() {
  const sel = document.getElementById("new-card-tcg");
  if (!sel) return;
  sel.innerHTML = Object.entries(TCGS).map(([id, t]) => `<option value="${id}">${t.label}</option>`).join("");
}
populateTcgSelect();

// ── Cache local (IndexedDB) ──
const idbOpen = () => new Promise((res, rej) => { const r = indexedDB.open("tcg-cache", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function idbGet(v) { try { const d = await idbOpen(); return await new Promise(res => { const q = d.transaction("kv").objectStore("kv").get("cards"); q.onsuccess = () => res(q.result?.v === v ? q.result.data : null); q.onerror = () => res(null); }); } catch { return null; } }
async function idbSet(v, data) { try { (await idbOpen()).transaction("kv", "readwrite").objectStore("kv").put({ v, data }, "cards"); } catch {} }

// ── Quantidade de cópias ──
const colIdOf = (cardId) => cardId.split("#")[0].replace(/[\s/]/g, "").toLowerCase();
function setOwned(col, data) {
  col.cond = { ...(data[COND_FIELD] || {}) };
  col.var = { ...(data[VAR_FIELD] || {}) };
  col.owned = new Set(Object.keys(data).filter(k => k !== COND_FIELD && k !== VAR_FIELD && data[k]));
  col.qty = {}; col.owned.forEach(k => { col.qty[k] = Number(data[k]) > 0 ? Number(data[k]) : 1; });
}
async function setCardQty(cardId, n) {
  const colId = colIdOf(cardId), col = state.collections[colId];
  if (!state.user || !col) return;
  n = Math.max(0, Math.min(99, n));
  col.qty = col.qty || {};
  const wasOwned = col.owned.has(cardId);
  if (n) { col.owned.add(cardId); col.qty[cardId] = n; } else { col.owned.delete(cardId); delete col.qty[cardId]; }
  if (n && !wasOwned) { logRecent(cardId); checkAlbumComplete(colId); }
  // Menos cópias = descarta a condição das cópias que saíram
  const update = { [cardId]: n || false };
  const cond = col.cond?.[cardId];
  if (cond && cond.length > n) {
    const kept = trimConditions(cond.slice(0, n));
    if (kept.length) col.cond[cardId] = kept; else delete col.cond[cardId];
    update[COND_FIELD] = { [cardId]: kept.length ? kept : deleteField() };
  }
  // Cada variante marcada é uma cópia física: com menos cópias, saem as últimas variantes
  const vars = col.var?.[cardId];
  if (vars && vars.length > n) {
    const kept = vars.slice(0, n);
    if (kept.length) col.var[cardId] = kept; else delete col.var[cardId];
    update[VAR_FIELD] = { [cardId]: kept.length ? kept : deleteField() };
  }
  updateGlobalProgress(); renderAlbums(); if (state.currentCollection === colId) renderCards(); if (state.currentView === "binders") renderBindersView();
  scannerOnCollectionChange(cardId);
  try { await setDoc(userDoc("collections", colId), update, { merge: true }); }
  catch { showToast("Erro ao salvar a quantidade.", "error"); }
}
function renderQtyControl(cardId) {
  let el = document.querySelector("#modal-qty");
  if (!el) { el = document.createElement("div"); el.id = "modal-qty"; el.className = "mb-6 flex items-center gap-3 text-sm text-slate-300"; (document.querySelector("#modal-price") || document.querySelector("#modal-number")).after(el); }
  const col = state.collections[colIdOf(cardId)];
  const n = col?.owned.has(cardId) ? (col.qty?.[cardId] || 1) : 0;
  const b = "w-8 h-8 rounded-lg bg-slate-800 border border-slate-700 hover:border-sky-500 font-bold transition";
  el.innerHTML = `<span>Cópias:</span><button data-d="-1" class="${b}">−</button><b class="w-6 text-center text-white">${n}</b><button data-d="1" class="${b}">+</button>`;
  el.querySelectorAll("button").forEach(btn => btn.onclick = async () => { await setCardQty(cardId, n + Number(btn.dataset.d)); renderQtyControl(cardId); });
  renderVariantControl(cardId);
  renderConditionControl(cardId);
}

// ── Lista de faltantes, exportar e importar backup ──
function downloadFile(name, text, type = "text/plain") {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); URL.revokeObjectURL(a.href);
}
$("#btn-missing-list")?.addEventListener("click", async () => {
  const col = state.collections[state.currentCollection]; if (!col) return;
  const miss = col.cards.filter(c => !col.owned.has(cardIdOf(c)));
  const txt = `Faltam em ${col.name} (${miss.length}/${col.cards.length}):\n` + miss.map(c => `${c.Número} - ${c.Pokemon}`).join("\n");
  try { await navigator.clipboard.writeText(txt); showToast(`Lista com ${miss.length} faltantes copiada!`, "success"); }
  catch { downloadFile(`faltantes-${col.name}.txt`, txt); }
});
$("#btn-export")?.addEventListener("click", () => {
  const out = {};
  Object.entries(state.collections).forEach(([id, c]) => { if (!c.owned.size) return; out[id] = {}; c.owned.forEach(k => { out[id][k] = c.qty?.[k] || 1; }); if (c.cond && Object.keys(c.cond).length) out[id][COND_FIELD] = c.cond; if (c.var && Object.keys(c.var).length) out[id][VAR_FIELD] = c.var; });
  downloadFile(`backup-tcg-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), collections: out }, null, 2), "application/json");
});
$("#import-input")?.addEventListener("change", async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f || !state.user) return;
  try {
    const { collections } = JSON.parse(await f.text()); const ids = Object.keys(collections || {}); if (!ids.length) throw new Error("vazio");
    if (!await showConfirmModal({ title: "Importar backup", message: `Mesclar ${ids.length} coleções com o seu progresso atual?`, confirmText: "Importar", cancelText: "Cancelar", type: "warning" })) return;
    for (const id of ids) await setDoc(userDoc("collections", id), collections[id], { merge: true });
    await loadAllUserCollectionsOnce(); showToast("Backup importado!", "success");
  } catch { showToast("Arquivo de backup inválido.", "error"); }
});

// ── Master set de personagem (One Piece, Riftbound...) ──
const normChar = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// IDs das cartas de um TCG cujo nome contém o personagem (palavra inteira: "Robin" não casa com "Robinson")
function findCharacterCards(tcg, name) {
  const q = ` ${normChar(name)} `, ids = [];
  if (q.trim() === "") return ids;
  state.allCardsMap.forEach((c, id) => { if (tcgOf(c) === tcg && ` ${normChar(c.Pokemon)} `.includes(q)) ids.push(id); });
  return ids;
}
function openCharacterMastersetDialog() {
  let dlg = document.querySelector("#char-dialog");
  if (!dlg) {
    dlg = document.createElement("div");
    dlg.id = "char-dialog";
    dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-labelledby", "char-title"); dlg.tabIndex = -1;
    dlg.className = "fixed inset-0 z-50 hidden items-center justify-center bg-slate-950/80 p-4";
    dlg.innerHTML = `
      <div class="w-full max-w-md bg-slate-900 border border-slate-700 rounded-2xl p-6">
        <h3 id="char-title" class="text-lg font-bold text-white mb-1">Master set de personagem</h3>
        <p class="text-sm text-slate-400 mb-4">Reúne todas as cartas do personagem no jogo escolhido. Cartas novas dele entram sozinhas quando você adicionar coleções.</p>
        <select id="char-tcg" class="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-white outline-none focus:border-indigo-500 mb-3"></select>
        <input id="char-name" type="text" placeholder="Ex.: Nico Robin" class="w-full bg-slate-950 border border-slate-700 rounded-xl px-4 py-2.5 text-sm text-white outline-none focus:border-indigo-500">
        <p id="char-status" class="text-xs text-slate-400 mt-3 min-h-[1rem]"></p>
        <div class="flex justify-end gap-2 mt-4">
          <button id="char-cancel" class="px-4 py-2 rounded-xl text-sm text-slate-300 hover:text-white">Cancelar</button>
          <button id="char-create" class="px-4 py-2 rounded-xl text-sm font-bold bg-indigo-600 hover:bg-indigo-500 text-white disabled:opacity-50">Criar</button>
        </div>
      </div>`;
    document.body.appendChild(dlg);
    registerModal(dlg);
    const close = () => { dlg.classList.add("hidden"); dlg.classList.remove("flex"); };
    dlg.querySelector("#char-cancel").onclick = close;
    dlg.onclick = (e) => { if (e.target === dlg) close(); };
    dlg.querySelector("#char-create").onclick = async () => {
      const tcg = dlg.querySelector("#char-tcg").value, name = dlg.querySelector("#char-name").value.trim();
      const status = dlg.querySelector("#char-status"), btn = dlg.querySelector("#char-create");
      if (!name || !state.user) return;
      const ids = findCharacterCards(tcg, name);
      if (!ids.length) { status.textContent = `Nenhuma carta de "${name}" em ${tcgInfoOf(tcg).label}. Confira a grafia do nome.`; return; }
      btn.disabled = true;
      try {
        const cards = Object.fromEntries(ids.map(id => [id, true]));
        await setDoc(thematicDoc(`personagem_${tcg}_${normChar(name).replace(/ /g, "_")}`), { name: `Master Set: ${name}`, cards, autoCharacter: { tcg, name } }, { merge: true });
        showToast(`${ids.length} cartas de ${name} adicionadas em Minhas Coleções.`, "success");
        dlg.querySelector("#char-name").value = ""; status.textContent = ""; close();
      } catch (err) { console.error(err); status.textContent = "Não foi possível salvar agora. Tente novamente."; }
      finally { btn.disabled = false; }
    };
  }
  const sel = dlg.querySelector("#char-tcg");
  sel.innerHTML = Object.entries(TCGS).map(([id, t]) => `<option value="${id}" ${id === (state.tcgFilter !== "all" && state.tcgFilter !== DEFAULT_TCG ? state.tcgFilter : "onepiece") ? "selected" : ""}>${t.label}</option>`).join("");
  dlg.classList.remove("hidden"); dlg.classList.add("flex");
  dlg.querySelector("#char-name").focus();
}

// Busca dentro da coleção temática (com pequeno atraso para não redesenhar a cada tecla)
let thematicSearchTimer;
$("#thematic-search")?.addEventListener("input", (e) => {
  clearTimeout(thematicSearchTimer);
  thematicSearchTimer = setTimeout(() => { state.thematicSearch = e.target.value; renderThematicCards(); }, 200);
});

// ── Acessibilidade dos modais: Esc fecha, foco fica preso dentro e volta para quem abriu ──
// Funciona observando a classe "hidden" de cada modal, então não depende de como cada um abre/fecha.
const MODAL_CLOSE_BTN = {
  "custom-confirm-modal": "#confirm-btn-cancel", "card-modal": "#modal-close", "pokedex-modal": "#pokedex-modal-close",
  "trainers-modal": "#trainers-modal-close", "add-card-modal": "#btn-cancel-add", "edit-card-modal": "#btn-cancel-edit",
  "custom-col-modal": "#btn-cancel-custom-col", "rename-thematic-modal": "#btn-cancel-rename-thematic",
  "char-dialog": "#char-cancel", "artist-dialog": "#artist-cancel",
};
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
const openModals = new Map(); // elemento → { opener }
let lastInteraction = null;

const isModalOpen = (el) => !el.classList.contains("hidden");
const focusablesIn = (el) => [...el.querySelectorAll(FOCUSABLE)].filter((n) => n.getClientRects().length > 0);

document.addEventListener("pointerdown", (e) => { lastInteraction = e.target.closest?.("button,a,input,select,textarea,[tabindex],[onclick]") || e.target; }, true);
document.addEventListener("focusin", (e) => { lastInteraction = e.target; }, true);

function onModalOpened(el) {
  const prev = lastInteraction && lastInteraction.isConnected && !el.contains(lastInteraction) ? lastInteraction : null;
  openModals.set(el, { opener: prev || (document.activeElement !== document.body ? document.activeElement : null) });
  // Se o código já focou algo dentro do modal (ex.: um input), respeita; senão vai para o 1º item focável
  if (!el.contains(document.activeElement)) (focusablesIn(el)[0] || el).focus({ preventScroll: true });
}
function onModalClosed(el) {
  const { opener } = openModals.get(el) || {};
  openModals.delete(el);
  if (opener && opener.isConnected && opener.getClientRects().length > 0 && !el.contains(opener)) opener.focus({ preventScroll: true });
}

const modalObserver = new MutationObserver((records) => {
  for (const { target: el } of records) {
    const open = isModalOpen(el), known = openModals.has(el);
    if (open && !known) onModalOpened(el);
    else if (!open && known) onModalClosed(el);
  }
});
function registerModal(el) {
  if (!el || el.dataset.a11y) return;
  el.dataset.a11y = "1";
  modalObserver.observe(el, { attributes: true, attributeFilter: ["class"] });
  if (isModalOpen(el)) onModalOpened(el);
}
document.querySelectorAll('[role="dialog"],[role="alertdialog"]').forEach(registerModal);

function topModal() {
  let top = null, topZ = -Infinity;
  for (const el of openModals.keys()) {
    const z = parseInt(getComputedStyle(el).zIndex, 10) || 0;
    if (z > topZ || (z === topZ && top && (top.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING))) { top = el; topZ = z; }
  }
  return top;
}

document.addEventListener("keydown", (e) => {
  if (e.isComposing) return;
  const el = topModal();
  if (!el) return;

  if (e.key === "Escape") {
    e.preventDefault();
    const btn = el.querySelector(MODAL_CLOSE_BTN[el.id] || "[data-close]");
    if (btn) btn.click(); else { el.classList.add("hidden"); el.classList.remove("flex"); }
    return;
  }

  if (e.key === "Tab") {
    const items = focusablesIn(el);
    if (!items.length) { e.preventDefault(); el.focus(); return; }
    const first = items[0], last = items[items.length - 1], active = document.activeElement;
    if (!el.contains(active) || active === el) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    else if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  }
});

// ── Imagens que falham: 3 tentativas antes do placeholder ──
//  1) de novo, ignorando o cache (download cortado/corrompido guardado pelo navegador)
//  2) via proxy de imagens wsrv.nl (servidores que bloqueiam o pedido vindo de outro site, ex.: hotlink)
//  3) desiste: onerror da própria tag ou placeholder local
document.addEventListener("error", (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || img.dataset.fallback) return;
  const src = img.currentSrc || img.src;
  const stage = Number(img.dataset.stage || 0);
  let external = false;
  try { external = /^https?:$/.test(new URL(src).protocol) && new URL(src).origin !== location.origin; } catch {}

  if (!external || stage >= 2) {
    if (!img.getAttribute("onerror")) { img.dataset.fallback = "1"; img.src = PLACEHOLDER_IMG; }
    return;
  }
  e.stopPropagation(); // o onerror da própria tag só roda se a última tentativa também falhar
  if (!img.dataset.orig) img.dataset.orig = src;
  img.dataset.stage = String(stage + 1);
  const orig = img.dataset.orig;
  const next = stage === 0
    ? orig + (orig.includes("?") ? "&" : "?") + "r=" + Date.now()
    : "https://wsrv.nl/?url=" + encodeURIComponent(orig);
  setTimeout(() => { img.src = next; }, stage === 0 ? 600 : 0);
}, true);

// ════════════════════════════════════════════════════════════════════════════
// PAINEL "INÍCIO", BUSCA GLOBAL (Ctrl/⌘ + K), ATIVIDADE RECENTE E CELEBRAÇÃO
// ════════════════════════════════════════════════════════════════════════════

function updateSidebarCounts() {
  const a = document.querySelector('[data-count="albums"]');
  if (a) a.textContent = Object.keys(state.collections).length || "";
  const t = document.querySelector('[data-count="thematic"]');
  if (t) t.textContent = Object.keys(state.thematicCollections || {}).length || "";
  const b = document.querySelector('[data-count="binders"]');
  if (b) b.textContent = Object.keys(state.binders || {}).length || "";
}

// ── Atividade recente (guardada neste aparelho) ──
const recentKey = () => `recent_cards_v1:${state.user?.uid || "anon"}`;
function getRecent() { try { return JSON.parse(localStorage.getItem(recentKey()) || "[]"); } catch { return []; } }
function logRecent(cardId) {
  const list = getRecent().filter(r => r.id !== cardId);
  list.unshift({ id: cardId, t: Date.now() });
  try { localStorage.setItem(recentKey(), JSON.stringify(list.slice(0, 24))); } catch {}
  if (state.currentView === "home") renderHome();
}
const timeAgo = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return "agora";
  if (m < 60) return `há ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? "ontem" : `há ${d} dias`;
};

// ── Celebração ao completar um álbum ──
function checkAlbumComplete(colId) {
  const col = state.collections[colId];
  if (col && col.cards.length && col.owned.size === col.cards.length) {
    launchConfetti();
    showToast(`🏆 Álbum <b>${escHTML(col.name)}</b> completo! Parabéns, Treinador!`, "success", 6000);
  }
}
function launchConfetti() {
  const cv = document.getElementById("confetti");
  if (!cv || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const ctx = cv.getContext("2d"), dpr = Math.min(devicePixelRatio || 1, 2);
  cv.width = innerWidth * dpr; cv.height = innerHeight * dpr; ctx.scale(dpr, dpr);
  const colors = ["#f2b705", "#fde08a", "#e3350d", "#3b6fd6", "#20a464", "#ffffff"];
  const parts = Array.from({ length: 160 }, () => ({
    x: innerWidth / 2 + (Math.random() - .5) * 120, y: innerHeight * .45,
    vx: (Math.random() - .5) * 16, vy: -Math.random() * 15 - 5,
    s: Math.random() * 7 + 4, r: Math.random() * Math.PI, vr: (Math.random() - .5) * .3,
    c: colors[(Math.random() * colors.length) | 0],
  }));
  const t0 = performance.now();
  (function frame(t) {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    const alive = t - t0 < 3200;
    parts.forEach(p => {
      p.vy += .35; p.vx *= .99; p.x += p.vx; p.y += p.vy; p.r += p.vr;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r);
      ctx.globalAlpha = Math.max(0, 1 - (t - t0) / 3200);
      ctx.fillStyle = p.c; ctx.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
      ctx.restore();
    });
    if (alive) requestAnimationFrame(frame); else ctx.clearRect(0, 0, innerWidth, innerHeight);
  })(t0);
}

// ── Painel Início ──
var spotlightSeed = null, homeTimer = null; // "var": pode ser chamado antes desta linha rodar
function renderHome() { clearTimeout(homeTimer); homeTimer = setTimeout(renderHomeNow, 60); }
function renderHomeNow() {
  if (state.currentView !== "home" || !$("#view-home")) return;
  const cols = Object.values(state.collections);
  let total = 0, owned = 0, dupes = 0;
  cols.forEach(c => {
    total += c.cards.length; owned += c.owned.size;
    Object.values(c.qty || {}).forEach(q => { if (q > 1) dupes += q - 1; });
  });
  const pct = total ? (owned / total) * 100 : 0;

  const h = new Date().getHours();
  $("#home-greeting").textContent = `${h < 5 ? "Boa noite" : h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite"}, Treinador`;
  $("#home-date").textContent = new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
  $("#home-owned").textContent = owned.toLocaleString("pt-BR");
  $("#home-total").textContent = total.toLocaleString("pt-BR");
  $("#home-ring-pct").textContent = `${pct < 10 && pct > 0 ? pct.toFixed(1) : Math.round(pct)}%`;
  $("#home-ring").style.strokeDashoffset = String(326.7 * (1 - pct / 100));

  const complete = cols.filter(c => albumStatus(c) === "complete").length;
  const started = cols.filter(c => albumStatus(c) !== "new").length;
  $("#kpi-complete").textContent = complete;
  $("#kpi-started").textContent = started;
  $("#kpi-dupes").textContent = dupes;

  const inProgress = cols.filter(c => albumStatus(c) === "progress")
    .sort((a, b) => (b.owned.size / b.cards.length) - (a.owned.size / a.cards.length));
  const best = inProgress[0];
  $("#home-hint").innerHTML = !total ? "Carregando sua coleção…"
    : best ? `Faltam só <b class="text-white">${best.cards.length - best.owned.size}</b> cartas para fechar <b class="text-white">${escHTML(best.name)}</b>.`
    : owned ? "Todos os álbuns iniciados estão completos. Que tal começar um novo?" : "Abra um álbum e marque as cartas que você tem.";

  // Quase lá
  const close = $("#home-close");
  const idOf = (col) => Object.keys(state.collections).find(k => state.collections[k] === col);
  if (close) {
    close.innerHTML = inProgress.slice(0, 4).map(c => {
      const id = idOf(c), p = Math.round((c.owned.size / c.cards.length) * 100), meta = metaOf(id);
      return `<button type="button" class="mini-album" data-open-col="${escHTML(id)}">
        <div class="album-ring" style="--p:${p}" data-label="${p}%"></div>
        <div class="min-w-0 flex-1">
          <p class="text-sm font-semibold text-white truncate">${escHTML(c.name)}</p>
          <p class="text-[11px] text-slate-400">faltam ${c.cards.length - c.owned.size} de ${c.cards.length}${meta.codigo ? ` · <span class="font-mono">${escHTML(meta.codigo)}</span>` : ""}</p>
        </div>
        <i class="fa-solid fa-chevron-right text-slate-600 text-xs"></i>
      </button>`;
    }).join("") || `<p class="text-sm text-slate-400 col-span-full py-6 text-center">Nenhum álbum em andamento ainda. <button type="button" class="text-sky-400 underline" data-goto="albums">Escolher um álbum</button></p>`;
  }

  // Carta do dia (sorteio estável por dia, entre as cartas que você tem)
  const spot = $("#home-spotlight");
  if (spot) {
    const ownedIds = cols.flatMap(c => [...c.owned]).filter(id => state.allCardsMap.has(id));
    if (!ownedIds.length) {
      spot.innerHTML = `<p class="text-sm text-slate-400 text-center py-6">Marque cartas como obtidas para ver uma em destaque aqui.</p>`;
    } else {
      if (spotlightSeed === null) { const d = new Date(); spotlightSeed = d.getFullYear() * 400 + d.getMonth() * 31 + d.getDate(); }
      const id = ownedIds[spotlightSeed % ownedIds.length], card = state.allCardsMap.get(id);
      spot.innerHTML = `<div class="spotlight-card" role="button" tabindex="0" aria-label="Abrir ${escHTML(card.Pokemon)}"><img referrerpolicy="no-referrer" src="${card.Imagem}" alt="${escHTML(card.Pokemon)}" onerror="this.onerror=null;this.src='${PLACEHOLDER_IMG}'"></div>
        <p class="mt-4 text-sm font-semibold text-white text-center">${escHTML(card.Pokemon)}</p>
        <p class="text-[11px] text-slate-400 text-center">${escHTML(card.Coleção)} · #${escHTML(card.Número)}</p>`;
      const el = spot.querySelector(".spotlight-card");
      const open = () => openModal(card, id, true);
      el.onclick = open; el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } };
    }
  }

  // Adicionadas recentemente
  const rec = $("#home-recent");
  if (rec) {
    const items = getRecent().filter(r => state.allCardsMap.has(r.id) && state.collections[colIdOf(r.id)]?.owned.has(r.id)).slice(0, 12);
    rec.innerHTML = items.map(r => {
      const c = state.allCardsMap.get(r.id);
      return `<button type="button" class="recent-card" data-card="${escHTML(r.id)}">
        <img referrerpolicy="no-referrer" src="${c.Imagem}" alt="${escHTML(c.Pokemon)}" loading="lazy" onerror="this.onerror=null;this.src='${PLACEHOLDER_IMG}'">
        <p class="text-[11px] font-semibold text-slate-200 truncate mt-1.5">${escHTML(c.Pokemon)}</p>
        <p class="text-[10px] text-slate-500">${timeAgo(r.t)}</p>
      </button>`;
    }).join("") || `<p class="text-sm text-slate-400 py-6 w-full text-center">As cartas que você marcar aparecem aqui.</p>`;
  }

  // Lançamentos: próximos (com contagem regressiva) e os mais recentes
  const rel = $("#home-releases");
  if (rel && state.colecoesIndex) {
    const today = new Date().toISOString().slice(0, 10);
    const dated = state.colecoesIndex.filter(c => c.dataLancamento);
    const upcoming = dated.filter(c => c.dataLancamento > today).sort((a, b) => a.dataLancamento.localeCompare(b.dataLancamento)).slice(0, 3);
    const recent = dated.filter(c => c.dataLancamento <= today).sort((a, b) => b.dataLancamento.localeCompare(a.dataLancamento)).slice(0, 5 - upcoming.length);
    const fmt = (d) => new Date(d + "T12:00:00").toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" });
    const row = (c, up) => {
      const days = Math.ceil((new Date(c.dataLancamento + "T12:00:00") - new Date()) / 864e5);
      const id = c.name.replace(/[\s/]/g, "").toLowerCase();
      return `<li><button type="button" class="w-full flex items-center gap-3 p-2 -mx-2 rounded-xl hover:bg-white/5 transition text-left" ${state.collections[id] ? `data-open-col="${escHTML(id)}"` : "disabled"}>
        <span class="w-11 h-11 rounded-xl ${up ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300" : "bg-slate-800/70 border-slate-700 text-slate-300"} border flex flex-col items-center justify-center shrink-0 font-display leading-none">
          ${up ? `<b class="text-sm">${days}</b><span class="text-[10px] uppercase mt-0.5">dias</span>` : `<i class="fa-solid fa-box-open text-xs"></i>`}
        </span>
        <span class="min-w-0 flex-1"><span class="block text-sm font-semibold text-slate-100 truncate">${escHTML(c.name)}</span><span class="block text-[11px] text-slate-500">${up ? "chega em " : "lançado em "}${fmt(c.dataLancamento)}${c.codigo ? ` · ${escHTML(c.codigo)}` : ""}</span></span>
      </button></li>`;
    };
    rel.innerHTML = upcoming.map(c => row(c, true)).join("") + recent.map(c => row(c, false)).join("");
  }
}

document.addEventListener("click", (e) => {
  const oc = e.target.closest("[data-open-col]");
  if (oc) { openCollection(oc.dataset.openCol); return; }
  const rc = e.target.closest("[data-card]");
  if (rc && state.allCardsMap.has(rc.dataset.card)) {
    const id = rc.dataset.card;
    openModal(state.allCardsMap.get(id), id, !!state.collections[colIdOf(id)]?.owned.has(id));
  }
  if (e.target.closest('[data-quick="add-card"]')) $("#btn-open-add-card")?.click();
  if (e.target.closest("[data-open-palette]")) openPalette();
});
$("#spotlight-shuffle")?.addEventListener("click", () => { spotlightSeed = Math.floor(Math.random() * 1e6); renderHome(); });
$("#kpi-value-tile")?.addEventListener("click", () => $("#collection-value")?.scrollIntoView({ behavior: "smooth", block: "center" }));

// ── Paleta de comandos ──
const palette = $("#palette"), palInput = $("#palette-input"), palList = $("#palette-list");
let palItems = [], palIndex = 0;
const norm = (t) => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const highlight = (text, q) => {
  const t = String(text), i = q ? norm(t).indexOf(q) : -1;
  return i < 0 ? escHTML(t) : escHTML(t.slice(0, i)) + "<mark>" + escHTML(t.slice(i, i + q.length)) + "</mark>" + escHTML(t.slice(i + q.length));
};

function openPalette(prefill = "") {
  if (!palette || !state.user) return;
  palette.classList.remove("hidden"); palette.classList.add("flex");
  palInput.value = prefill; buildPalette(); palInput.focus();
}
function closePalette() { palette?.classList.add("hidden"); palette?.classList.remove("flex"); }
palette?.querySelector("[data-close]")?.addEventListener("click", closePalette);
palette?.addEventListener("mousedown", (e) => { if (e.target === palette) closePalette(); });

function buildPalette() {
  const q = norm(palInput.value.trim());
  const groups = [];
  const actions = [
    { icon: "fa-house", label: "Ir para Início", run: () => switchView("home") },
    { icon: "fa-book-open", label: "Ir para Álbuns", run: () => { closeCollection({ push: false }); switchView("albums"); } },
    { icon: "fa-star", label: "Ir para Minhas Coleções", run: () => switchView("custom-col") },
    { icon: "fa-circle-half-stroke", label: "Ir para Pokédex", run: () => switchView("pokedex") },
    { icon: "fa-id-badge", label: "Ir para Treinadores", run: () => switchView("trainers") },
    { icon: "fa-globe", label: "Ir para TCGdex", run: () => switchView("tcgdex") },
    { icon: "fa-futbol", label: "Ir para Copa 2026", run: () => switchView("copa") },
    { icon: "fa-plus", label: "Adicionar carta avulsa", run: () => $("#btn-open-add-card")?.click() },
    { icon: "fa-calculator", label: "Calcular valor da coleção", run: () => { switchView("home"); setTimeout(() => $("#btn-calc-value")?.click(), 50); } },
    { icon: "fa-download", label: "Exportar backup", run: () => $("#btn-export")?.click() },
    { icon: "fa-circle-half-stroke", label: "Alternar tema claro/escuro", run: () => setTheme(currentTheme() === "dark" ? "light" : "dark") },
    { icon: "fa-right-from-bracket", label: "Sair", run: () => doLogout() },
  ].filter(a => !q || norm(a.label).includes(q));

  if (q) {
    const meta = getMetaMap();
    const albums = Object.entries(state.collections).filter(([id, c]) => norm(c.name).includes(q) || norm(meta[c.name.toLowerCase()]?.codigo).includes(q)).slice(0, 6);
    if (albums.length) groups.push(["Álbuns", albums.map(([id, c]) => {
      const p = c.cards.length ? Math.round((c.owned.size / c.cards.length) * 100) : 0;
      return { icon: "fa-book-open", label: c.name, sub: `${c.owned.size}/${c.cards.length} · ${p}%`, run: () => openCollection(id) };
    })]);

    if (state.pokedexSpecies.length) {
      const sp = state.pokedexSpecies.filter(s => norm(s.name.english).includes(q) || String(s.id) === q).slice(0, 5);
      if (sp.length) groups.push(["Pokédex", sp.map(s => ({ icon: "fa-circle-half-stroke", label: s.name.english, sub: `#${String(s.id).padStart(3, "0")} · ${(s.type || []).join(" / ")}`,
        run: () => { switchView("pokedex"); ensureSpeciesIndex().then(() => openPokedexModal(s)); } }))]);
    }

    if (q.length >= 2) {
      const cards = [];
      for (const [id, c] of state.allCardsMap) {
        if (norm(c.Pokemon).includes(q) || (q.length >= 2 && norm(`${c.Coleção} ${c.Número}`) === q)) cards.push([id, c]);
        if (cards.length >= 40) break;
      }
      if (cards.length) groups.push(["Cartas", cards.slice(0, 12).map(([id, c]) => {
        const has = !!state.collections[colIdOf(id)]?.owned.has(id);
        return { img: c.Imagem, label: c.Pokemon, sub: `${c.Coleção} · #${c.Número}${has ? " · ✔ tenho" : ""}`, run: () => openModal(c, id, has) };
      })]);
    }
    if (!state.pokedexSpecies.length) actions.push({ icon: "fa-magnifying-glass", label: `Buscar “${palInput.value.trim()}” na Pokédex`, run: () => {
      switchView("pokedex"); state.pokedexSearch = q; const ps = $("#pokedex-search"); if (ps) ps.value = palInput.value.trim();
    } });
  }
  if (actions.length) groups.push([q ? "Ações" : "Navegar & ações", actions]);

  palItems = groups.flatMap(([, items]) => items);
  palIndex = 0;
  let n = 0;
  palList.innerHTML = groups.map(([title, items]) => `<li class="pal-group" role="presentation">${title}</li>` + items.map(it => `
    <li class="pal-item" role="option" id="pal-${n}" data-i="${n++}" aria-selected="false">
      <span class="pal-icon">${it.img ? `<img referrerpolicy="no-referrer" src="${it.img}" alt="" loading="lazy" onerror="this.remove()">` : `<i class="fa-solid ${it.icon}"></i>`}</span>
      <span class="min-w-0 flex-1"><span class="block truncate">${highlight(it.label, q)}</span>${it.sub ? `<span class="pal-sub block truncate">${escHTML(it.sub)}</span>` : ""}</span>
    </li>`).join("")).join("") || `<li class="py-10 text-center text-sm text-slate-500">Nada encontrado para “${escHTML(palInput.value)}”.</li>`;
  markPalette();
}
function markPalette() {
  palList.querySelectorAll(".pal-item").forEach(li => li.setAttribute("aria-selected", String(+li.dataset.i === palIndex)));
  const sel = palList.querySelector(`[data-i="${palIndex}"]`);
  sel?.scrollIntoView({ block: "nearest" });
  palInput.setAttribute("aria-activedescendant", sel ? sel.id : "");
}
function runPalette(i) { const it = palItems[i]; if (!it) return; closePalette(); it.run(); }
palInput?.addEventListener("input", debounce(buildPalette, 90));
palInput?.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown") { e.preventDefault(); palIndex = Math.min(palItems.length - 1, palIndex + 1); markPalette(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); palIndex = Math.max(0, palIndex - 1); markPalette(); }
  else if (e.key === "Enter") { e.preventDefault(); runPalette(palIndex); }
});
palList?.addEventListener("click", (e) => { const li = e.target.closest(".pal-item"); if (li) runPalette(+li.dataset.i); });
palList?.addEventListener("mousemove", (e) => { const li = e.target.closest(".pal-item"); if (li && +li.dataset.i !== palIndex) { palIndex = +li.dataset.i; markPalette(); } });

document.addEventListener("keydown", (e) => {
  if (!state.user) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
  if ((e.key === "k" || e.key === "K") && (e.ctrlKey || e.metaKey)) { e.preventDefault(); palette.classList.contains("hidden") ? openPalette() : closePalette(); }
  else if (e.key === "/" && !typing && palette.classList.contains("hidden") && !topModal()) { e.preventDefault(); openPalette(); }
});


// ── Abertura rápida ──
// As cartas começam a baixar já (não esperam o login). Se este aparelho já tem sessão,
// o painel aparece direto na aba do endereço, sem piscar a tela de login.
getStaticCards().then((cards) => { if (!state.cardsJson && cards.length) processTCGJson(cards); });


// ════════════════════════════════════════════════════════════════════════════
// MIGRAÇÃO DE IDs DE CARTA
// O ID de uma carta é "Coleção#Número". Quando um JSON da pasta data muda a numeração,
// o que já estava salvo no Firebase com o ID antigo deixaria de bater. Duas regras:
//  a) número ganhou o total impresso: "151#001" → "151#001/165" (sempre seguro, idempotente)
//  b) tabelas de correspondência (renumeração do set): aplicadas UMA vez por conta, com marca
//     em ui_prefs/settings.idMigrations — rodar de novo desfaria trocas como 001 ↔ 001a.
// Traduz: álbuns (quantidade + condição), coleções temáticas (cartas, excluídas, capa),
// capas da Pokédex e dos Treinadores e "Adicionadas recentemente".
// ════════════════════════════════════════════════════════════════════════════
const CARD_ID_ALIASES = {
  // Escarlate e Violeta Promos: arquivo antigo usava 001a/004b…; o novo repete o número
  svpPromos2026: { prefix: "Escarlate e Violeta Promos#", map: {"001":"001~Sprigatito","001a":"001","004":"004~Mimikyu ex","004a":"004","005":"005~Quaquaval [Staff]","005a":"005","006":"006~Pawmot [Staff]","006a":"006","007":"007~Hawlucha [Staff]","007a":"007","008":"008~Revavroom [Staff]","008a":"008","012":"012~Kingdra ex","012a":"012","012b":"012~Sprigatito","013a":"013~Miraidon","014a":"014~Koraidon","018a":"018~Pikachu","019":"019~Baxcalibur [Staff]","019a":"019","001b":"001~Bulbasaur","020":"020~Tinkaton [Staff]","020a":"020","021":"021~Murkrow [Staff]","021a":"021","022":"022~Pelipper [Staff]","022a":"022","024":"024~Teal Mask Ogerpon","024a":"024","025":"025~Tinkatink","025a":"025","027a":"027~Pikachu","028":"028~Miraidon ex","028a":"028","029":"029~Koraidon ex","029a":"029","030":"030~Reshiram ex","030a":"030","031":"031~Team Rocket's Moltres ex","031a":"031~Tinkaton ex","031b":"031","034":"034~Typhlosion do Ethan","034a":"034","036":"036~Palafin [Staff]","036a":"036","037":"037~Cleffa [Staff]","037a":"037","038":"038~Togekiss [Staff]","038a":"038","039":"039~Mawile [Staff]","039a":"039","040":"040~Pawmi","040a":"040","042":"042~Houndstone","044a":"044~Charmander","048":"048~Squirtle","049a":"049~Zapdos ex","004b":"004~Charmander","004c":"004~Charmander~2","050a":"050~Quaxly","051a":"051~Snorlax","062a":"062~Zoroark","064":"064~Wellspring Mask Ogerpon ex","064a":"064","065":"065~Scream Tail","065a":"065","066a":"066~Pacote Férreo","069":"069~Mimikyu ex","069a":"069","072a":"072~Presa Grande ex","073a":"073~Trilho Férreo ex","075a":"075~Mimikyu","076":"076~Sprigatito","007b":"007~Squirtle","007c":"007~Squirtle~2","082":"082~Quaxly","086a":"086~Mabosstiff ex","087":"087~Sprigatito ex","087a":"087","096":"096~Tyranitar da Equipe Rocket","096a":"096","100a":"100~Voltorb","102":"102~Oddish","102a":"102","105a":"105~Melmetal ex","106":"106~Pikachu ex","107":"107~Mareep","107a":"107","111a":"111~Raging Bolt","114":"114~Salamence ex","114a":"114","117":"117~Hop's Snorlax","117a":"117","117b":"117~Hop's Snorlax~2","118a":"118~Tatsugiri","119a":"119~Toxel","121a":"121~Revavroom","123":"123~Teal Mask Ogerpon","123a":"123~Ogerpon Máscara Turquesa","123b":"123","129a":"129~Pecharunt","012c":"012~Victini","130":"130~Umbreon","130a":"130","130b":"130~Kingambit","132a":"132~Greninja ex","134":"134~Crabominable","134a":"134","136":"136~Hop's Dubwool","136a":"136","141a":"141~Noctowl","144":"144~Fogo Corrosão ex","150a":"150~Paradise Resort","154":"154~Lechonk","154a":"154","155a":"155~Wooper","156a":"156~Quagsire","161a":"161~Terapagos","164":"164~Serena","164a":"164","166a":"166~Ogerpon Máscara Turquesa ex","167":"167~Reshiram do N","167a":"167","170a":"170~Professor Sada's Vitality","171a":"171~Professor Turo's Scenario","173a":"173~Eevee","185a":"185~Yanma","188a":"188~Guita","188b":"188~Scrafty","189a":"189~Zorua do N","203a":"203~Wobbuffet da Equipe Rocket","208b":"208","208":"208~Victini","209a":"209~Thundurus","020b":"020~Reshiram ex","210a":"210~Tornadus","225a":"225~Pikachu","022b":"022~Sinistcha","022c":"022~Reshiram","024b":"024~Teal Mask Ogerpon~2","024c":"024~Teal Mask Ogerpon~3","028b":"028~Iron Moth","034b":"034~Zekrom ex","034c":"034~Typhlosion do Ethan  [Staff]","049b":"049~Gyarados da Misty  [Staff]","051b":"051~Archeops","066b":"066~Zekrom","087b":"087~Mimikyu da Equipe Rocket  [Staff]","096b":"096~Team Rocket's Tyranitar","096c":"096~Tyranitar da Equipe Rocket  [Staff]","107b":"107~Archaludon","107c":"107~Slither Wing","117c":"117~Hop's Snorlax~3","119b":"119~Koraidon","119c":"119~Koraidon~2","150b":"150~Paradise Resort~2","154b":"154~Lechonk~2","164b":"164~Serena~2","166b":"166~Arven"} },
};
// Números repetidos ganharam letra nos JSON (ex.: Pecharunt 129 e 129a). Antes disso o app
// diferenciava pelo nome ("…#129~Pecharunt"). Estes IDs nunca existem nos dados atuais,
// então a tradução é sempre segura (não precisa de marca). { Coleção: { "ID antigo após #": "Número novo" } }
const CARD_ID_RENAMES = {"151":{"001/165~Energia de Grama - Galaxy Holo":"001a/165","002/165~Energia de Fogo - Galaxy Holo":"002a/165","003/165~Energia de Água - Galaxy Holo":"003a/165","004/165~Energia de Raio - Galaxy Holo":"004a/165","005/165~Energia Psíquica - Galaxy Holo":"005a/165","006/165~Energia de Luta - Galaxy Holo":"006a/165","007/165~Energia de Escuridão - Galaxy Holo":"007a/165","008/165~Energia de Metal - Galaxy Holo":"008a/165"},"Arceus":{"1/99~Arceus":"1a/99","2/99~Arceus":"2a/99","3/99~Arceus":"3a/99","4/99~Arceus":"4a/99","5/99~Arceus":"5a/99","6/99~Arceus":"6a/99","7/99~Arceus":"7a/99","8/99~Arceus":"8a/99","9/99~Arceus":"9a/99","10/99~Bagon":"10a/99","11/99~Ponyta":"11a/99","12/99~Shinx":"12a/99"},"Black & White Promos":{"21/99~Emboar":"21a/99","31/99~Victory Cup 1st Place 2012":"31a/99","31/99~Victory Cup 1st Place 2013":"31b/99","33/99~Riolu":"33a/99","40/99~Volcarona - STAFF":"40a/99","48/99~Altaria - STAFF":"48a/99"},"Elos Inquebráveis":{"182~Pokegear 3.0":"182a"},"Escarlate e Violeta":{"189/198~Professor's Research: Professor Sada":"189a/198","190/198~Professor's Research: Professor Turo":"190a/198"},"Escarlate e Violeta Promos":{"001~Sprigatito":"001a","004~Mimikyu ex":"004a","005~Quaquaval [Staff]":"005a","006~Pawmot [Staff]":"006a","007~Hawlucha [Staff]":"007a","008~Revavroom [Staff]":"008a","012~Kingdra ex":"012a","012~Sprigatito":"012b","013~Miraidon":"013a","014~Koraidon":"014a","018~Pikachu":"018a","019~Baxcalibur [Staff]":"019a","001~Bulbasaur":"001b","020~Tinkaton [Staff]":"020a","021~Murkrow [Staff]":"021a","022~Pelipper [Staff]":"022a","024~Teal Mask Ogerpon":"024a","025~Tinkatink":"025a","027~Pikachu":"027a","028~Miraidon ex":"028a","029~Koraidon ex":"029a","030~Reshiram ex":"030a","031~Team Rocket's Moltres ex":"031a","031~Tinkaton ex":"031b","034~Typhlosion do Ethan":"034a","036~Palafin [Staff]":"036a","037~Cleffa [Staff]":"037a","038~Togekiss [Staff]":"038a","039~Mawile [Staff]":"039a","040~Pawmi":"040a","042~Houndstone":"042a","044~Charmander":"044a","048~Squirtle":"048a","049~Zapdos ex":"049a","004~Charmander":"004b","004~Charmander~2":"004c","050~Quaxly":"050a","051~Snorlax":"051a","062~Zoroark":"062a","064~Wellspring Mask Ogerpon ex":"064a","065~Scream Tail":"065a","066~Pacote Férreo":"066a","069~Mimikyu ex":"069a","072~Presa Grande ex":"072a","073~Trilho Férreo ex":"073a","075~Mimikyu":"075a","076~Sprigatito":"076a","007~Squirtle":"007b","007~Squirtle~2":"007c","082~Quaxly":"082a","086~Mabosstiff ex":"086a","087~Sprigatito ex":"087a","096~Tyranitar da Equipe Rocket":"096a","100~Voltorb":"100a","102~Oddish":"102a","105~Melmetal ex":"105a","106~Pikachu ex":"106a","107~Mareep":"107a","111~Raging Bolt":"111a","114~Salamence ex":"114a","117~Hop's Snorlax":"117a","117~Hop's Snorlax~2":"117b","118~Tatsugiri":"118a","119~Toxel":"119a","121~Revavroom":"121a","123~Ogerpon Máscara Turquesa":"123a","123~Teal Mask Ogerpon":"123b","129~Pecharunt":"129a","012~Victini":"012c","130~Kingambit":"130a","130~Umbreon":"130b","132~Greninja ex":"132a","134~Crabominable":"134a","136~Hop's Dubwool":"136a","141~Noctowl":"141a","144~Fogo Corrosão ex":"144a","150~Paradise Resort":"150a","154~Lechonk":"154a","155~Wooper":"155a","156~Quagsire":"156a","161~Terapagos":"161a","164~Serena":"164a","166~Ogerpon Máscara Turquesa ex":"166a","167~Reshiram do N":"167a","170~Professor Sada's Vitality":"170a","171~Professor Turo's Scenario":"171a","173~Eevee":"173a","174~Team Rocket's Giovanni":"174a","181~Nest Ball":"181a","185~Yanma":"185a","188~Guita":"188a","188~Scrafty":"188b","189~Zorua do N":"189a","203~Wobbuffet da Equipe Rocket":"203a","208~Victini":"208a","209~Thundurus":"209a","020~Reshiram ex":"020b","210~Tornadus":"210a","225~Pikachu":"225a","022~Sinistcha":"022b","022~Reshiram":"022c","024~Teal Mask Ogerpon~2":"024b","024~Teal Mask Ogerpon~3":"024c","028~Iron Moth":"028b","034~Zekrom ex":"034b","034~Typhlosion do Ethan  [Staff]":"034c","038~Fidough":"038b","049~Gyarados da Misty  [Staff]":"049b","051~Archeops":"051b","051~Lucario ex":"051c","051~Team Rocket's Articuno":"051d","062~Maschiff":"062b","064~Tyranitar ex":"064b","066~Zekrom":"066b","076~Snorlax ex":"076b","087~Mimikyu da Equipe Rocket  [Staff]":"087b","096~Team Rocket's Tyranitar":"096b","096~Tyranitar da Equipe Rocket  [Staff]":"096c","105~Tinkaton":"105b","107~Archaludon":"107b","107~Slither Wing":"107c","117~Hop's Snorlax~3":"117c","119~Koraidon":"119b","119~Koraidon~2":"119c","129~Duraludon":"129b","150~Paradise Resort~2":"150b","154~Lechonk~2":"154b","164~Serena~2":"164b","166~Arven":"166b"},"Espada e Escudo Promos":{"O/71~Greninja-V-Union":"Oa/71","U/71~Greninja-V-União":"Ua/71","O/71~Mewtwo-V-Union":"Ob/71","U/71~Mewtwo-V-União":"Ub/71","U/71~Zacian-V-União":"Uc/71","O/71~Morpeko-V-Union":"Oc/71","U/71~Morpeko-V-União":"Ud/71","O/71~Dragonite-VSTAR":"Od/71","O/71~Morpeko-V-Union~2":"Oe/71","U/71~Morpeko-V-União~2":"Ue/71"},"Exploradores da Escuridão":{"98/108~Professora Juniper":"98a/108"},"Luz Proibida":{"8/131~Vivillon":"8a/131","102~Portal de Criaturas - Liga":"102a","113~Tesouro Misterioso - Liga":"113a"},"Mega Evolution Promos (JP)":{"26~Victory Symbol":"26a","26~Victory Symbol~2":"26b","27~Victory Symbol":"27a","27~Victory Symbol~2":"27b"},"Sol e Lua Promos":{"48/250~Zygarde - STAFF":"48a/250","0~Tapu Koko":"0a","0~Champions Festival":"0b","0~Lunala-GX":"0c","0~Solgaleo-GX":"0d","0~Detetive Pikachu":"0e"},"Sombras Ardentes":{"115~Guzma":"115a"},"Stormfront":{"1/100~Drifloon":"1a/100","2/100~Duskull":"2a/100","3/100~Voltorb":"3a/100"},"Supreme Victors":{"7/147~Milotic":"7a/147","8/147~Relicanth":"8a/147","9/147~Yanma":"9a/147"},"Tesouros Lendários":{"1/113~Snivy":"1a/113","2/113~Servine":"2a/113","3/113~Serperior":"3a/113","4/113~Growlithe":"4a/113","5/113~Torchic":"5a/113","6/113~Piplup":"6a/113","7/113~Pikachu":"7a/113","8/113~Ralts":"8a/113","9/113~Kirlia":"9a/113","10/113~Gardevoir":"10a/113","11/113~Meloetta-EX":"11a/113","12/113~Stunfisk":"12a/113","13/113~Purrloin":"13a/113","14/113~Eevee":"14a/113","15/113~Teddiursa":"15a/113","16/113~Ursaring":"16a/113","17/113~Audino":"17a/113","18/113~Minccino":"18a/113","19/113~Cinccino":"19a/113","20/113~Elesa":"20a/113","21/113~Shaymin-EX":"21a/113","22/113~Reshiram":"22a/113","23/113~Emolga":"23a/113","24/113~Mew-EX":"24a/113","25/113~Meloetta-EX":"25a/113"},"Trovões Perdidos":{"172~Eletropoder - Liga":"172a"},"Ultraprisma":{"122~Skate de Fuga - Liga":"122a"},"Unseen Forces":{"0~Unown":"0a","0~Unown~2":"0b","0~Unown~3":"0c","0~Unown~4":"0d","0~Unown~5":"0e","0~Unown~6":"0f","0~Unown~7":"0g","0~Unown~8":"0h","0~Unown~9":"0i","0~Unown~10":"0j","0~Unown~11":"0k","0~Unown~12":"0l","0~Unown~13":"0m","0~Unown~14":"0n","0~Unown~15":"0o","0~Unown~16":"0p","0~Unown~17":"0q","0~Unown~18":"0r","0~Unown~19":"0s","0~Unown~20":"0t","0~Unown~21":"0u","0~Unown~22":"0v","0~Unown~23":"0w","0~Unown~24":"0x","0~Unown~25":"0y","0~Unown~26":"0z","0~Unown~27":"0aa"},"XY":{"17~Vivillon":"17a","17~Vivillon~2":"17b","17~Vivillon~3":"17c","17~Vivillon~4":"17d"},"XY Promos":{"XY13~Machamp - STAFF":"XY13a","XY146~Clawitzer - STAFF":"XY146a"},"Mega Evolution Promos":{"001~Meganium [Staff]":"001a","002~Inteleon [Staff]":"002a","003~Alakazam [Staff]":"003a","004~Lunatone [Staff]":"004a","009~Alakazam":"009a","010~Riolu":"010a","014~Ceruledge":"014a","015~Zacian":"015a","016~Flygon":"016a","017~Toxtricity":"017a","022~Charcadet":"022a","028~Celebratory Fanfare":"028a","031~Zekrom do N":"031a","064~Serperior":"064a","065~Barbaracle":"065a","066~Tyrantrum":"066a","067~Doublade":"067a","070~Tyrunt":"070a","074~Delphox":"074a","075~Ampharos":"075a","076~Crobat":"076a","077~Goodra":"077a","080~Fennekin":"080a","082~Miraidon":"082a","083~Slowbro":"083a","084~Dhelmise":"084a","085~Bastiodon":"085a","088~Zarude":"088a","093~Pikachu":"093a","101~Nidorina":"101a","117~Kyogre":"117a","120~Celebratory Fanfare":"120a","093~Pikachu~2":"093b"}};
const renamedId = (id) => { const i = id.indexOf("#"); const n = CARD_ID_RENAMES[id.slice(0, i)]?.[id.slice(i + 1)]; return n ? `${id.slice(0, i)}#${n}` : id; };
let migratingIds = null, idMigrationRan = false;
// Devolve a migração em andamento (quem chamar pode esperar por ela)
function migrateLegacyCardIds() {
  if (migratingIds) return migratingIds;
  if (idMigrationRan || !state.user || !state.allCardsMap.size) return Promise.resolve();
  return (migratingIds = runIdMigration().finally(() => { migratingIds = null; }));
}
async function runIdMigration() {
  const user = state.user;
  try {
    const map = new Map();
    // a) "001" → "001/165" (a 1ª carta com aquele número no arquivo)
    state.allCardsMap.forEach((c, id) => {
      const num = String(c.Número ?? ""), i = num.indexOf("/");
      if (i <= 0) return;
      const old = `${c.Coleção}#${num.slice(0, i).trim()}`;
      if (!state.allCardsMap.has(old) && !map.has(old)) map.set(old, id);
    });
    // a2) "#129~Pecharunt" → "#129a" (esquema anterior às letras)
    for (const [col, tbl] of Object.entries(CARD_ID_RENAMES)) {
      for (const [o, n] of Object.entries(tbl)) {
        const nid = `${col}#${n}`;
        if (state.allCardsMap.has(nid)) map.set(`${col}#${o}`, nid);
      }
    }
    // b) tabelas: só as ainda não aplicadas, e só se o JSON novo já está carregado
    let done = {};
    const pending = [];
    try {
      const snap = await getDocFromServer(userDoc("ui_prefs", "settings"));
      done = (snap.exists() && snap.data().idMigrations) || {};
      for (const [key, { prefix, map: tbl }] of Object.entries(CARD_ID_ALIASES)) {
        if (done[key]) continue;
        const pairs = Object.entries(tbl).map(([o, n]) => [prefix + o, renamedId(prefix + n)]);
        if (!pairs.every(([, n]) => state.allCardsMap.has(n))) continue; // JSON antigo ainda em cache
        pairs.forEach(([o, n]) => map.set(o, n));
        pending.push(key);
      }
    } catch (e) { console.warn("Migração de IDs: sem conexão para conferir as tabelas; fica para depois.", e); }
    if (!map.size) { idMigrationRan = true; return; }

    const DEL = deleteField();
    let moved = 0;
    // Traduz as chaves de um mapa de uma vez (trocas como 001 ↔ 001a funcionam).
    // O que já está salvo no ID novo tem prioridade. Devolve só as mudanças.
    const remap = (obj) => {
      const out = {}, up = {};
      for (const [k, v] of Object.entries(obj || {})) if (!map.has(k)) out[k] = v;
      for (const [k, v] of Object.entries(obj || {})) {
        if (!map.has(k)) continue;
        const t = map.get(k);
        if (out[t] === undefined) out[t] = v;
        moved++;
      }
      for (const k of Object.keys(obj || {})) if (!(k in out)) up[k] = DEL;
      for (const [k, v] of Object.entries(out)) if (obj[k] !== v) up[k] = v;
      return { out, up };
    };
    const has = (o) => Object.keys(o).length > 0;

    // 1) Álbuns
    for (const colId of new Set([...map.keys()].map(colIdOf))) {
      const snap = await getDoc(userDoc("collections", colId));
      if (!snap.exists()) continue;
      const { [COND_FIELD]: condData, [VAR_FIELD]: varData, ...owned } = snap.data() || {};
      const a = remap(owned), c = remap(condData), v = remap(varData);
      if (!has(a.up) && !has(c.up) && !has(v.up)) continue;
      const up = { ...a.up };
      if (has(c.up)) up[COND_FIELD] = c.up;
      if (has(v.up)) up[VAR_FIELD] = v.up;
      await setDoc(userDoc("collections", colId), up, { merge: true });
      if (state.collections[colId]) setOwned(state.collections[colId], { ...a.out, [COND_FIELD]: c.out, [VAR_FIELD]: v.out });
    }
    // 2) Coleções temáticas
    const thematic = await getDocs(userCol("thematic_collections"));
    for (const d of thematic.docs) {
      const t = d.data() || {}, up = {};
      const cards = remap(t.cards), excluded = remap(t.excluded);
      if (has(cards.up)) up.cards = cards.up;
      if (has(excluded.up)) up.excluded = excluded.up;
      if (t.cover && map.has(t.cover)) { up.cover = map.get(t.cover); moved++; }
      if (has(up)) await setDoc(userDoc("thematic_collections", d.id), up, { merge: true });
    }
    // 3) Capas da Pokédex e dos Treinadores ({ nome: cardId })
    for (const colName of ["pokedex_prefs", "trainer_prefs"]) {
      const snap = await getDoc(userDoc(colName, "representatives"));
      const up = {};
      Object.entries(snap.exists() ? snap.data() : {}).forEach(([k, v]) => { if (map.has(v)) { up[k] = map.get(v); moved++; } });
      if (has(up)) await setDoc(userDoc(colName, "representatives"), up, { merge: true });
    }
    // 4) "Adicionadas recentemente" (só neste aparelho)
    const recent = getRecent();
    if (recent.some(r => map.has(r.id))) {
      try { localStorage.setItem(recentKey(), JSON.stringify(recent.map(r => map.has(r.id) ? { ...r, id: map.get(r.id) } : r))); } catch {}
    }
    // Marca as tabelas como aplicadas (não rodam de novo)
    if (pending.length && state.user === user) {
      await setDoc(userDoc("ui_prefs", "settings"), { idMigrations: Object.fromEntries(pending.map(k => [k, Date.now()])) }, { merge: true });
    }
    idMigrationRan = true;
    if (moved) {
      console.info(`Migração de IDs: ${moved} referência(s) atualizada(s).`);
      updateGlobalProgress(); renderAlbums();
      if (state.currentCollection) renderCards();
      if (state.currentView === "home") renderHome();
    }
  } catch (err) {
    console.error("Erro ao migrar IDs de cartas:", err);
  }
}

// ════════════════════════════════════════════════════════════════════════════
// CONDIÇÃO DAS CARTAS (M, NM, SP, MP, HP, D) — uma por cópia
// Fica no mesmo documento da coleção, no campo "__cond": { "151#006": ["NM", "SP"] }
// (posição 0 = 1ª cópia, 1 = 2ª…; null = ainda não avaliada)
// ════════════════════════════════════════════════════════════════════════════
var COND_FIELD = "__cond"; // "var": usado por funções que podem rodar antes desta linha
const CONDITIONS = [
  { k: "M",  name: "Mint", desc: "Praticamente nova ou recém-saída do booster, sem marcas visíveis." },
  { k: "NM", name: "Near Mint", desc: "Quase nova; pode ter detalhes mínimos de fábrica ou manuseio leve, difíceis de notar sem olhar de perto." },
  { k: "SP", name: "Slightly Played", desc: "Pouco jogada; sinais leves de uso, como microarranhões ou pontinhos brancos nas bordas." },
  { k: "MP", name: "Moderately Played", desc: "Desgaste moderado e visível nas bordas, superfície ou leve curvatura, mas ainda estruturalmente íntegra." },
  { k: "HP", name: "Heavily Played", desc: "Bastante jogada; marcas nítidas, desgaste acentuado, cantos amassados ou vincos leves." },
  { k: "D",  name: "Damaged", desc: "Danificada; rasgos, dobras fortes, amassados graves, umidade ou sujeira pesada (um único dano grave já puxa a carta para esta faixa)." },
];
const condInfo = (k) => CONDITIONS.find(c => c.k === k);
// Remove buracos do fim e troca vazios por null (o Firestore não aceita undefined)
const trimConditions = (arr) => { const a = Array.from(arr, v => v || null); while (a.length && !a[a.length - 1]) a.pop(); return a; };

function condBadge(list) {
  const set = (list || []).filter(Boolean);
  if (!set.length) return "";
  const distinct = [...new Set(set)];
  const title = set.map((c, i) => `Cópia ${i + 1}: ${c} (${condInfo(c)?.name || c})`).join("\n");
  return `<span class="cond-badge" data-c="${distinct[0]}" title="${escHTML(title)}">${distinct[0]}${distinct.length > 1 ? `<i>+${distinct.length - 1}</i>` : ""}</span>`;
}

async function setCardCondition(cardId, copy, cond) {
  const colId = colIdOf(cardId), col = state.collections[colId];
  if (!state.user || !col) return;
  col.cond = col.cond || {};
  const arr = [...(col.cond[cardId] || [])];
  arr[copy] = arr[copy] === cond ? null : cond; // clicar de novo desmarca
  const clean = trimConditions(arr);
  const before = col.cond[cardId];
  if (clean.length) col.cond[cardId] = clean; else delete col.cond[cardId];
  renderConditionControl(cardId);
  if (state.currentCollection === colId) renderCards();
  try {
    await setDoc(userDoc("collections", colId), { [COND_FIELD]: { [cardId]: clean.length ? clean : deleteField() } }, { merge: true });
  } catch (err) {
    console.error("Erro ao salvar a condição:", err);
    if (before) col.cond[cardId] = before; else delete col.cond[cardId];
    renderConditionControl(cardId);
    if (state.currentCollection === colId) renderCards();
    showToast("Não foi possível salvar a condição.", "error");
  }
}

function renderConditionControl(cardId) {
  let el = document.querySelector("#modal-cond");
  if (!el) {
    el = document.createElement("div");
    el.id = "modal-cond";
    el.className = "mb-6 -mt-2";
    document.querySelector("#modal-qty")?.after(el);
  }
  const col = state.collections[colIdOf(cardId)];
  const n = col?.owned.has(cardId) ? (col.qty?.[cardId] || 1) : 0;
  if (!n || !state.user) { el.innerHTML = ""; el.classList.add("hidden"); return; }
  el.classList.remove("hidden");
  const list = col.cond?.[cardId] || [];
  const shown = Math.min(n, 20);
  el.innerHTML = `
    <div class="flex items-center justify-between mb-2">
      <span class="text-sm text-slate-300">Condição</span>
      <button type="button" class="cond-help-btn text-[11px] text-slate-400 hover:text-white transition"><i class="fa-regular fa-circle-question mr-1"></i>O que significa?</button>
    </div>
    <div class="space-y-1.5">
      ${Array.from({ length: shown }, (_, i) => `
        <div class="flex items-center gap-2">
          ${n > 1 ? `<span class="text-[10px] text-slate-500 w-12 shrink-0">Cópia ${i + 1}</span>` : ""}
          <div class="cond-picker" role="radiogroup" aria-label="Condição${n > 1 ? ` da cópia ${i + 1}` : ""}">
            ${CONDITIONS.map(c => `<button type="button" role="radio" aria-checked="${list[i] === c.k}" class="cond-chip" data-c="${c.k}" data-copy="${i}" title="${c.k} · ${c.name}: ${escHTML(c.desc)}">${c.k}</button>`).join("")}
          </div>
        </div>`).join("")}
      ${n > shown ? `<p class="text-[10px] text-slate-500">Mostrando as primeiras ${shown} de ${n} cópias.</p>` : ""}
    </div>
    <dl class="cond-help hidden mt-3 space-y-2 rounded-xl border border-slate-800 bg-slate-950/60 p-3">
      ${CONDITIONS.map(c => `<div class="flex gap-2.5"><dt class="w-7 shrink-0 pt-px"><span class="cond-badge" data-c="${c.k}">${c.k}</span></dt><dd class="text-[11px] text-slate-400 leading-snug"><b class="text-slate-200">${c.name}:</b> ${escHTML(c.desc)}</dd></div>`).join("")}
    </dl>`;
  el.querySelectorAll(".cond-chip").forEach(b => b.onclick = () => setCardCondition(cardId, +b.dataset.copy, b.dataset.c));
  el.querySelector(".cond-help-btn").onclick = () => el.querySelector(".cond-help").classList.toggle("hidden");
}

document.querySelector("#card-cond-filter")?.addEventListener("change", (e) => { state.condFilter = e.target.value; renderCards(); });


// ════════════════════════════════════════════════════════════════════════════
// VARIANTES DA MESMA CARTA (Normal/Holo, Reverse, Poké Ball, Master Ball, carimbo, 1ª edição)
// Fica no documento da coleção, no campo "__var": { "151#001/165": ["P", "R"] }
// Cada variante marcada é uma cópia física. Carta que você tem sem variante marcada = a padrão.
// Quais variantes existem: TCGdex (quando já consultado), senão uma estimativa pelo número.
// ════════════════════════════════════════════════════════════════════════════
var VAR_FIELD = "__var"; // "var": usado por setOwned, que pode rodar antes desta linha
const VARIANTS = [
  { k: "P",  pip: "N", label: "Normal",  name: "Normal / Holo", desc: "A versão padrão, como sai no booster (normal ou holo na ilustração)." },
  { k: "R",  pip: "R", label: "Reverse",  name: "Reverse Holo", desc: "Brilho na carta inteira, menos na ilustração." },
  { k: "PB", pip: "PB", label: "Poké Ball", name: "Reverse Poké Ball", desc: "Reverse com estampa de Poké Balls (Evoluções Prismáticas, Raio Preto, Fogo Branco, 151 japonesa…)." },
  { k: "MB", pip: "MB", label: "Master Ball", name: "Reverse Master Ball", desc: "Reverse com estampa de Master Balls, a mais rara das reverses." },
  { k: "ST", pip: "★", label: "Carimbo",  name: "Com carimbo", desc: "Versão carimbada: logo da coleção, Pokémon Center, pré-lançamento, staff…" },
  { k: "1E", pip: "1ª", label: "1ª Edição", name: "1ª Edição", desc: "Com o selo de 1ª Edição (coleções antigas)." },
];
const VAR_KEYS = VARIANTS.map(v => v.k);
const varInfo = (k) => VARIANTS.find(v => v.k === k);
// Coleções em que as cartas comuns, incomuns e raras também saem com reverse Poké Ball e Master Ball
const BALL_SETS = new Set(["PRE", "BLK", "WHT", "SV2A"]);
const BALL_RARITIES = /^(common|uncommon|rare)$/i;

const setMetaOfCard = (card) => (state.colecoesIndex || []).find(c => c.name === card.Coleção || c.id === card.Coleção) || {};
const hasVariants = (card) => !!card && tcgOf(card) === DEFAULT_TCG && !card.customId;

// Cache do que o TCGdex diz sobre cada carta (variantes não mudam: 30 dias)
const VAR_STORE_KEY = "variant_store_v1", VAR_STORE_TTL = 30 * 864e5;
const variantStore = (() => {
  try {
    const o = JSON.parse(localStorage.getItem(VAR_STORE_KEY) || "{}"), now = Date.now();
    for (const k of Object.keys(o)) if (!o[k] || now - o[k].t > VAR_STORE_TTL) delete o[k];
    return o;
  } catch { return {}; }
})();
const saveVariantStore = debounce(() => { try { localStorage.setItem(VAR_STORE_KEY, JSON.stringify(variantStore)); } catch {} }, 800);

// Traduz a resposta do TCGdex (variants_detailed ou variants) para as nossas siglas
function parseTcgdexVariants(json, card) {
  const out = new Set();
  let base = null;
  const det = Array.isArray(json?.variants_detailed) ? json.variants_detailed : null;
  if (det && det.length) {
    for (const v of det) {
      const langs = Array.isArray(v.languages) ? v.languages.map(String) : null;
      if (langs && !langs.some(l => /^(en|pt)/i.test(l))) continue; // só existe em outro idioma
      const type = String(v.type || "").toLowerCase();
      const foil = String(v.foil || "").toLowerCase().replace(/[^a-z]/g, "");
      const stamps = (v.stamp || []).map(x => String(x).toLowerCase());
      if (stamps.some(x => /1st|first|1re|1ª/.test(x))) { out.add("1E"); continue; }
      if (stamps.length) { out.add("ST"); continue; }
      if (type.includes("reverse")) {
        if (foil.includes("master")) out.add("MB");
        else if (foil.includes("pok")) out.add("PB");
        else if (!foil) out.add("R");
        continue; // outras estampas (cosmos, galaxy…) são de produtos especiais
      }
      if (foil) continue;
      out.add("P");
      if (!base) base = type.includes("holo") ? "Holo" : "Normal";
      else if ((base === "Holo") !== type.includes("holo")) base = "Normal / Holo";
    }
  } else if (json?.variants) {
    const v = json.variants;
    if (v.normal || v.holo || (!v.reverse && !v.firstEdition)) out.add("P");
    if (v.reverse) out.add("R");
    if (v.firstEdition) out.add("1E");
    base = v.holo && !v.normal ? "Holo" : v.normal && !v.holo ? "Normal" : null;
  } else return null;
  const code = setMetaOfCard(card).codigo;
  if (BALL_SETS.has(code) && out.has("R") && BALL_RARITIES.test(String(json.rarity || ""))) { out.add("PB"); out.add("MB"); }
  if (!out.size) out.add("P");
  return { v: VAR_KEYS.filter(k => out.has(k)), base };
}
function rememberVariants(card, json) {
  if (!hasVariants(card)) return;
  const parsed = parseTcgdexVariants(json, card);
  if (!parsed) return;
  variantStore[cardIdOf(card)] = { t: Date.now(), ...parsed };
  saveVariantStore();
}

// Estimativa sem o TCGdex: carta secreta (número acima do total) só tem a versão padrão
function guessVariants(card) {
  const [a, b] = String(card.Número || "").split("/");
  const num = parseInt(a, 10), total = parseInt(b, 10);
  if (!total || !num || num > total) return ["P"];
  const v = ["P", "R"];
  if (BALL_SETS.has(setMetaOfCard(card).codigo)) v.push("PB", "MB");
  return v;
}
const knownVariants = (card) => variantStore[cardIdOf(card)] || null;
const expectedVariants = (card) => knownVariants(card)?.v || guessVariants(card);
const baseLabel = (card) => knownVariants(card)?.base || "Normal / Holo";

// O que você tem: a lista salva; se tem a carta sem nada marcado, conta como a padrão
function ownedVariants(col, cardId, card) {
  if (!col?.owned.has(cardId)) return [];
  const list = col.var?.[cardId];
  if (list?.length) return list;
  return [card ? (expectedVariants(card)[0] || "P") : "P"];
}

const varInflight = new Map();
async function ensureVariantInfo(card) {
  if (!hasVariants(card)) return null;
  const id = cardIdOf(card);
  if (variantStore[id]) return variantStore[id];
  if (varInflight.has(id)) return varInflight.get(id);
  const p = (async () => {
    const setId = await resolveSetId(card.Coleção, card.Número);
    if (!setId) return null;
    const raw = String(card.Número).split("/")[0].trim();
    for (const local of [...new Set([raw, String(parseInt(raw, 10))])].filter(v => v && v !== "NaN")) {
      const res = await fetch(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(setId + "-" + local)}`);
      if (!res.ok) continue;
      rememberVariants(card, await res.json());
      return variantStore[id] || null;
    }
    return null;
  })().catch(() => null).finally(() => varInflight.delete(id));
  varInflight.set(id, p);
  return p;
}

async function setCardVariant(card, cardId, k) {
  const colId = colIdOf(cardId), col = state.collections[colId];
  if (!state.user || !col) return;
  const wasOwned = col.owned.has(cardId);
  const before = { var: col.var?.[cardId], qty: col.qty?.[cardId], owned: wasOwned };
  let list = ownedVariants(col, cardId, card);
  list = list.includes(k) ? list.filter(x => x !== k) : [...list, k];
  list = VAR_KEYS.filter(x => list.includes(x));
  vibrateTouch();
  if (!list.length) { // desmarcou a última: a carta sai da coleção
    delete col.var?.[cardId];
    await setCardQty(cardId, 0);
    try { await setDoc(userDoc("collections", colId), { [VAR_FIELD]: { [cardId]: deleteField() } }, { merge: true }); } catch {}
    refreshAfterVariant(colId, cardId);
    return;
  }
  const n = Math.max(wasOwned ? (col.qty?.[cardId] || 1) : 0, list.length);
  col.var = col.var || {}; col.qty = col.qty || {};
  col.var[cardId] = list; col.qty[cardId] = n; col.owned.add(cardId);
  if (!wasOwned) { logRecent(cardId); checkAlbumComplete(colId); }
  updateGlobalProgress(); refreshAfterVariant(colId, cardId);
  try {
    await setDoc(userDoc("collections", colId), { [cardId]: n, [VAR_FIELD]: { [cardId]: list } }, { merge: true });
  } catch (err) {
    console.error("Erro ao salvar a variante:", err);
    if (before.var) col.var[cardId] = before.var; else delete col.var[cardId];
    if (before.owned) col.qty[cardId] = before.qty; else { col.owned.delete(cardId); delete col.qty[cardId]; }
    updateGlobalProgress(); refreshAfterVariant(colId, cardId);
    showToast("Não foi possível salvar a variante.", "error");
  }
}
function refreshAfterVariant(colId, cardId) {
  if (state.currentViewedCardId === cardId && !$("#card-modal")?.classList.contains("hidden")) {
    const has = state.collections[colId]?.owned.has(cardId);
    renderQtyControl(cardId);
    const btn = $("#modal-toggle-btn");
    if (btn) { btn.textContent = has ? "Remover da Coleção" : "Adicionar à Coleção"; btn.onclick = async () => { await toggleCard(cardId, has); $("#card-modal").classList.add("hidden"); }; }
  }
  if (state.currentCollection === colId && state.currentView === "albums") renderCards();
  renderAlbums();
  if (state.currentView === "binders") renderBindersView();
  scannerOnCollectionChange(cardId);
}

function variantPips(list) {
  const l = (list || []).filter(k => k !== "P");
  if (!l.length) return "";
  return `<span class="var-pips" title="${escHTML(list.map(k => varInfo(k)?.name).join(", "))}">${l.map(k => `<i data-v="${k}">${varInfo(k)?.pip || k}</i>`).join("")}</span>`;
}

// Fileira de botões de variante (usada no modal da carta e no scanner)
function variantChipsHTML(card, cardId, { all = false } = {}) {
  const col = state.collections[colIdOf(cardId)];
  const owned = ownedVariants(col, cardId, card), exp = expectedVariants(card);
  const implicit = !!col?.owned.has(cardId) && !col?.var?.[cardId]?.length;
  const keys = VAR_KEYS.filter(k => all || exp.includes(k) || owned.includes(k));
  return keys.map(k => {
    const on = owned.includes(k), v = varInfo(k);
    const label = k === "P" ? baseLabel(card) : v.label;
    return `<button type="button" class="var-chip${exp.includes(k) ? "" : " is-extra"}" data-var="${k}" aria-pressed="${on}" title="${escHTML(v.name + ": " + v.desc + (on && implicit ? " (marcada por padrão)" : ""))}"><span class="var-dot" data-v="${k}" aria-hidden="true"></span>${escHTML(label)}</button>`;
  }).join("");
}

function renderVariantControl(cardId) {
  let el = $("#modal-var");
  if (!el) {
    el = document.createElement("div");
    el.id = "modal-var";
    el.className = "mb-6 -mt-2";
    $("#modal-qty")?.after(el);
  }
  const card = state.currentViewedCard?.__id === cardId || (state.currentViewedCard && cardIdOf(state.currentViewedCard) === cardId) ? state.currentViewedCard : state.allCardsMap.get(cardId);
  if (!hasVariants(card) || !state.user) { el.innerHTML = ""; el.classList.add("hidden"); return; }
  el.classList.remove("hidden");
  const showAll = el.dataset.all === cardId;
  const known = !!knownVariants(card);
  el.innerHTML = `
    <div class="flex items-center justify-between mb-2">
      <span class="text-sm text-slate-300">Variantes que você tem</span>
      <span class="var-status text-[10px] ${known ? "text-emerald-400" : "text-slate-500"}">${known ? '<i class="fa-solid fa-circle-check mr-1"></i>conferido no TCGdex' : '<i class="fa-solid fa-spinner fa-spin mr-1"></i>conferindo…'}</span>
    </div>
    <div class="var-picker" role="group" aria-label="Variantes">${variantChipsHTML(card, cardId, { all: showAll })}</div>
    <button type="button" class="var-more mt-2 text-[11px] text-slate-400 hover:text-white transition">${showAll ? "Mostrar só as que existem" : "Outra variante (carimbo, 1ª edição…)"}</button>`;
  el.querySelectorAll(".var-chip").forEach(b => b.onclick = () => setCardVariant(card, cardId, b.dataset.var));
  el.querySelector(".var-more").onclick = () => { el.dataset.all = showAll ? "" : cardId; renderVariantControl(cardId); };
  if (!known) ensureVariantInfo(card).then(() => {
    const t = el.querySelector(".var-status");
    if (state.currentViewedCardId === cardId) {
      if (knownVariants(card)) renderVariantControl(cardId);
      else if (t) { t.className = "var-status text-[10px] text-slate-500"; t.textContent = "estimado pelo número"; }
    }
  });
}

// ── Master set: variantes que você tem / variantes que existem no álbum ──
function masterSetStats(col) {
  let have = 0, total = 0, known = 0, n = 0;
  for (const card of col.cards) {
    if (!hasVariants(card)) continue;
    n++;
    const id = cardIdOf(card), exp = expectedVariants(card);
    if (knownVariants(card)) known++;
    total += exp.length;
    const own = ownedVariants(col, id, card);
    have += exp.filter(k => own.includes(k)).length;
  }
  return { have, total, known, n };
}
// Cartas que você tem, mas falta alguma variante (as que não tem já estão em "Faltam")
const missingVariant = (col, card) => {
  if (!hasVariants(card) || !col.owned.has(cardIdOf(card))) return false;
  const own = ownedVariants(col, cardIdOf(card), card);
  return expectedVariants(card).some(k => !own.includes(k));
};

function renderMasterSetBar(col) {
  const box = $("#details-master");
  if (!box) return;
  const st = masterSetStats(col);
  if (!st.n) { box.classList.add("hidden"); return; }
  box.classList.remove("hidden");
  const pct = st.total ? Math.round(st.have / st.total * 100) : 0;
  const partial = st.known < st.n;
  box.innerHTML = `
    <div class="flex items-center justify-between gap-3 text-xs">
      <span class="text-slate-300"><b class="text-white">Master set</b> · ${st.have} de ${st.total} variantes · ${pct}%${partial ? ` <span class="text-slate-500">(estimativa: ${st.known} de ${st.n} cartas conferidas)</span>` : ""}</span>
      ${partial ? `<button type="button" id="btn-check-variants" class="text-[11px] font-semibold text-amber-400 hover:text-amber-300 transition shrink-0"><i class="fa-solid fa-rotate mr-1" aria-hidden="true"></i>Conferir no TCGdex</button>` : ""}
    </div>
    <div class="progress progress-master h-1.5 mt-1.5"><div class="progress-fill" style="width:${pct}%"></div></div>`;
  $("#btn-check-variants")?.addEventListener("click", () => checkSetVariants(state.currentCollection));
}

let variantCheckRunning = null;
async function checkSetVariants(colId) {
  const col = state.collections[colId];
  if (!col || variantCheckRunning) return;
  const todo = col.cards.filter(c => hasVariants(c) && !knownVariants(c));
  if (!todo.length) return;
  variantCheckRunning = colId;
  let done = 0, i = 0;
  const label = () => { const b = $("#btn-check-variants"); if (b) { b.disabled = true; b.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i>${done}/${todo.length}`; } };
  label();
  const worker = async () => {
    while (i < todo.length && variantCheckRunning === colId) {
      const c = todo[i++];
      await ensureVariantInfo(c);
      done++;
      if (done % 12 === 0) { if (state.currentCollection === colId) renderMasterSetBar(col); label(); }
    }
  };
  try { await Promise.all(Array.from({ length: 6 }, worker)); }
  finally {
    variantCheckRunning = null;
    if (state.currentCollection === colId) renderCards();
    const left = col.cards.filter(c => hasVariants(c) && !knownVariants(c)).length;
    showToast(left ? `Variantes conferidas; ${left} cartas não foram encontradas no TCGdex e seguem estimadas.` : "Variantes do álbum conferidas no TCGdex!", left ? "info" : "success");
  }
}


// ════════════════════════════════════════════════════════════════════════════
// TEMA CLARO / ESCURO — lembrado por usuário
//  • neste aparelho: localStorage "pm_theme:<uid>" (e "pm_theme" para a tela de login)
//  • em todos os aparelhos: Firestore  users/<uid>/ui_prefs/settings  { theme }
// Sem escolha salva, segue o tema do sistema (claro/escuro do celular ou computador).
// ════════════════════════════════════════════════════════════════════════════
const THEME_COLORS = { dark: "#0b1120", light: "#f3f0e7" };
function applyTheme(theme) {
  if (theme !== "light" && theme !== "dark") return;
  const de = document.documentElement;
  de.dataset.theme = theme;
  de.classList.toggle("dark", theme === "dark");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", THEME_COLORS[theme]);
  document.querySelectorAll("[data-theme-toggle]").forEach(b => {
    const toLight = theme === "dark";
    b.innerHTML = `<i class="fa-solid ${toLight ? "fa-sun" : "fa-moon"}" aria-hidden="true"></i>`;
    b.setAttribute("aria-label", toLight ? "Mudar para o tema claro" : "Mudar para o tema escuro");
    b.title = toLight ? "Tema claro" : "Tema escuro";
  });
}
const currentTheme = () => document.documentElement.dataset.theme === "light" ? "light" : "dark";

async function setTheme(theme, { save = true } = {}) {
  applyTheme(theme);
  try {
    localStorage.setItem("pm_theme", theme);
    if (state.user) localStorage.setItem(`pm_theme:${state.user.uid}`, theme);
  } catch {}
  if (save && state.user) {
    try { await setDoc(userDoc("ui_prefs", "settings"), { theme }, { merge: true }); }
    catch (err) { console.warn("Tema salvo só neste aparelho (sem permissão no Firebase?):", err); }
  }
}
async function loadUserTheme(user) {
  let local = null;
  try { local = localStorage.getItem(`pm_theme:${user.uid}`); } catch {}
  if (local) setTheme(local, { save: false });
  try {
    const snap = await getDoc(userDoc("ui_prefs", "settings"));
    const remote = snap.exists() ? snap.data().theme : null;
    if (state.user !== user) return;
    if (remote && remote !== currentTheme()) setTheme(remote, { save: false });
    else if (!remote && local) setTheme(local); // 1ª vez: sobe a escolha deste aparelho
  } catch (err) { console.warn("Não foi possível ler o tema salvo:", err); }
}
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-theme-toggle]")) setTheme(currentTheme() === "dark" ? "light" : "dark");
});
applyTheme(currentTheme());


// ════════════════════════════════════════════════════════════════════════════
// MODO BINDER 4x3 — mostra álbum, Pokédex e Minhas Coleções como um fichário
//  • 12 bolsos por página (4 colunas × 3 linhas); 2 páginas lado a lado em telas largas
//  • a escolha Grade/Binder fica salva por aba (localStorage "pm_view:<aba>")
// ════════════════════════════════════════════════════════════════════════════
const BINDER_COLS = 4, BINDER_ROWS = 3, BINDER_SLOTS = BINDER_COLS * BINDER_ROWS;
const binderWide = matchMedia("(min-width: 1024px)");
const binderPage = {};          // página atual por lista (ex.: "album:151") — 1ª página da dupla
const binderRerender = {};      // como redesenhar cada aba (trocar de modo, girar o celular…)

const viewModeOf = (key) => { try { return localStorage.getItem("pm_view:" + key) === "binder" ? "binder" : "grid"; } catch { return "grid"; } };
function setViewMode(key, mode) {
  try { localStorage.setItem("pm_view:" + key, mode); } catch {}
  paintViewToggles();
  binderRerender[key]?.();
}
function paintViewToggles() {
  document.querySelectorAll(".view-toggle").forEach(t => {
    const mode = viewModeOf(t.dataset.viewKey);
    t.querySelectorAll("button").forEach(b => {
      const on = b.dataset.mode === mode;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-pressed", String(on));
    });
  });
}
document.addEventListener("click", (e) => {
  const b = e.target.closest(".view-toggle button");
  if (b) setViewMode(b.closest(".view-toggle").dataset.viewKey, b.dataset.mode);
});

// Volta a grade normal (esconde o binder que estiver ao lado dela)
function showGrid(grid) {
  grid.classList.remove("hidden");
  const host = grid.nextElementSibling;
  if (host?.classList.contains("binder-host")) host.classList.add("hidden");
}
function binderHostFor(grid) {
  let host = grid.nextElementSibling;
  if (!host?.classList.contains("binder-host")) {
    host = document.createElement("div");
    host.className = "binder-host";
    grid.after(host);
    attachBinderSwipe(host);
  }
  grid.classList.add("hidden");
  host.classList.remove("hidden");
  return host;
}

// Navegação: setas e seletor de página; devolve o HTML da barra
function binderNavHTML(first, pages, perSpread) {
  const last = Math.min(pages, first + perSpread);
  const label = perSpread > 1 && last > first + 1 ? `Páginas ${first + 1}–${last}` : `Página ${first + 1}`;
  const opts = [];
  for (let p = 0; p < pages; p += perSpread) opts.push(`<option value="${p}" ${p === first ? "selected" : ""}>${perSpread > 1 && p + 1 < pages ? `${p + 1}–${p + 2}` : p + 1}</option>`);
  return `<div class="binder-nav">
    <button type="button" class="icon-btn" data-turn="-1" aria-label="Página anterior" ${first <= 0 ? "disabled" : ""}><i class="fa-solid fa-chevron-left" aria-hidden="true"></i></button>
    <label class="text-sm text-slate-300 flex items-center gap-2"><span class="sr-only">${label}</span>
      <select class="input input-sm" data-goto-page aria-label="Ir para a página">${opts.join("")}</select>
      <span class="text-slate-400">de ${pages}</span></label>
    <button type="button" class="icon-btn" data-turn="1" aria-label="Próxima página" ${first + perSpread >= pages ? "disabled" : ""}><i class="fa-solid fa-chevron-right" aria-hidden="true"></i></button>
  </div>`;
}

/**
 * Desenha uma lista como binder.
 * slots: [{ img, title, owned (true/false/undefined), tag, onClick }]
 * key: identifica a lista (guarda a página); viewKey: a aba (para redesenhar)
 */
const binderSig = {};
function renderBinderView(grid, key, slots, { emptyText = "Nada para mostrar.", sig = "" } = {}) {
  const host = binderHostFor(grid);
  if (binderSig[key] !== sig) { binderSig[key] = sig; binderPage[key] = 0; }
  const perSpread = binderWide.matches ? 2 : 1;
  const pages = Math.max(1, Math.ceil(slots.length / BINDER_SLOTS));
  let first = Math.min(binderPage[key] || 0, pages - 1);
  first -= first % perSpread;
  binderPage[key] = first;

  if (!slots.length) { host.innerHTML = `<div class="py-16 text-center text-slate-400 text-sm">${emptyText}</div>`; return; }

  const pageHTML = (p, side) => {
    if (p >= pages) return `<div class="binder-page is-${side} is-blank" aria-hidden="true"></div>`;
    const cells = [];
    for (let i = 0; i < BINDER_SLOTS; i++) {
      const s = slots[p * BINDER_SLOTS + i];
      if (!s) { cells.push(`<div class="pocket is-nocard" aria-hidden="true"></div>`); continue; }
      const idx = p * BINDER_SLOTS + i;
      cells.push(`<button type="button" class="pocket${s.owned === false ? " is-missing" : ""}" data-click="${idx}" title="${escHTML(s.title)}" aria-label="${escHTML(s.title)}${s.owned === false ? " (não tenho)" : ""}">
        ${s.tag ? `<span class="pocket-tag">${escHTML(s.tag)}</span>` : ""}
        <img referrerpolicy="no-referrer" src="${escHTML(s.img)}" alt=""${s.contain ? ' class="pocket-contain"' : ""} loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${PLACEHOLDER_IMG}'">
        ${s.owned === true && s.check ? `<i class="fa-solid fa-circle-check pocket-check" aria-hidden="true"></i>` : ""}
      </button>`);
    }
    return `<section class="binder-page is-${side}" aria-label="Página ${p + 1}"><div class="binder-grid">${cells.join("")}</div></section>`;
  };
  const turnFrom = host.dataset.turn || "0";
  host.dataset.turn = "0";
  host.innerHTML = `
    <div class="binder binder-turn" style="--turn-from:${turnFrom}px">
      ${pageHTML(first, perSpread > 1 ? "left" : "single")}
      ${perSpread > 1 ? `<div class="binder-spine" aria-hidden="true"></div>${pageHTML(first + 1, "right")}` : ""}
    </div>
    ${pages > perSpread ? binderNavHTML(first, pages, perSpread) : ""}`;

  const go = (to, dir = 0) => {
    const max = (pages - 1) - ((pages - 1) % perSpread);
    const next = Math.max(0, Math.min(max, to));
    if (next === binderPage[key]) return;
    binderPage[key] = next;
    host.dataset.turn = String(dir * 24);
    renderBinderView(grid, key, slots, { emptyText, sig });
  };
  host._turn = (dir) => go(binderPage[key] + dir * perSpread, dir);
  host.querySelectorAll("[data-turn]").forEach(b => b.onclick = () => host._turn(+b.dataset.turn));
  host.querySelector("[data-goto-page]")?.addEventListener("change", (e) => go(+e.target.value));
  host.querySelectorAll("[data-click]").forEach(b => b.onclick = () => slots[+b.dataset.click]?.onClick?.());
}

// Deslizar o dedo vira a página
function attachBinderSwipe(host) {
  let x0 = null, y0 = 0;
  host.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  host.addEventListener("touchend", (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) host._turn?.(dx < 0 ? 1 : -1);
  }, { passive: true });
}
// Setas do teclado viram a página do binder visível
document.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  if (e.target.closest?.("input, textarea, select, [contenteditable]") || document.querySelector('[role="dialog"].flex')) return;
  const host = [...document.querySelectorAll(".binder-host:not(.hidden)")].find(h => h.offsetParent);
  if (host?._turn) { e.preventDefault(); host._turn(e.key === "ArrowRight" ? 1 : -1); }
});
// Mudou de 1 para 2 páginas (girou o celular, redimensionou): redesenha a aba aberta
binderWide.addEventListener("change", () => {
  const key = { albums: "album", pokedex: "pokedex", "custom-col": "thematic", binders: "binders" }[state.currentView];
  binderRerender[key]?.();
});

binderRerender.album = () => { if (state.currentCollection) renderCards(); };
binderRerender.pokedex = () => renderPokedex();
binderRerender.thematic = () => { if (state.currentThematicCollection) renderThematicCards(); };
paintViewToggles();


// ════════════════════════════════════════════════════════════════════════════
// BINDERS PERSONALIZADOS — método Michi
// Cada página tem 12 bolsos (4×3). Um bolso pode ter:
//   • uma carta                       { t: "card", s: bolso, id: cardId }
//   • um pedaço de uma arte           { t: "art",  s: bolso (canto sup. esq.), w: colunas, h: linhas, url }
//   • nada (espaço vazio de propósito, mostra o fundo da página)
// Firestore: users/<uid>/binders/<id> = { name, pages: [{ bg, items: [...] }], updatedAt }
// ════════════════════════════════════════════════════════════════════════════
let binderEditing = false;
let pendingBinder = null;

function attachBindersListener() {
  if (!state.user) return;
  state.unsubscribeMap["binders"]?.();
  state.unsubscribeMap["binders"] = onSnapshot(userCol("binders"), (snap) => {
    state.binders = {};
    snap.forEach(d => { state.binders[d.id] = { id: d.id, ...d.data() }; });
    updateSidebarCounts();
    if (pendingBinder && state.binders[pendingBinder]) { const id = pendingBinder; pendingBinder = null; if (state.currentView === "binders") openBinder(id, { push: false }); }
    if (state.currentView === "binders") renderBindersView();
  }, (err) => console.error("Erro nos binders:", err));
}

const binderPages = (b) => (Array.isArray(b?.pages) && b.pages.length ? b.pages : [{ bg: "", items: [] }]);
const ownedCardId = (id) => !!state.collections[colIdOf(id)]?.owned.has(id);

// Ocupação dos 12 bolsos de uma página: [{ kind: "card"|"art", item, dx, dy }]
function pageCells(page) {
  const cells = Array(BINDER_SLOTS).fill(null);
  (page?.items || []).forEach((it, idx) => {
    if (it.t === "card" && it.s >= 0 && it.s < BINDER_SLOTS) cells[it.s] = { kind: "card", item: it, idx };
    if (it.t === "art") {
      const c0 = it.s % BINDER_COLS, r0 = Math.floor(it.s / BINDER_COLS);
      for (let dy = 0; dy < it.h; dy++) for (let dx = 0; dx < it.w; dx++) {
        const c = c0 + dx, r = r0 + dy;
        if (c < BINDER_COLS && r < BINDER_ROWS) cells[r * BINDER_COLS + c] = { kind: "art", item: it, idx, dx, dy };
      }
    }
  });
  return cells;
}

// HTML de uma página personalizada (também usado na miniatura da lista)
function customPageHTML(page, { side = "single", pageNo = 0, interactive = false, mini = false } = {}) {
  const cells = pageCells(page);
  const tag = interactive ? "button" : "span";
  const g = mini ? "3px" : "var(--binder-gap)";
  const html = cells.map((cell, slot) => {
    const attrs = interactive ? ` type="button" data-slot="${slot}"` : "";
    if (!cell) return `<${tag} class="pocket is-nocard"${attrs}${interactive ? ` aria-label="Bolso ${slot + 1} vazio"` : ""}></${tag}>`;
    if (cell.kind === "card") {
      const card = state.allCardsMap.get(cell.item.id);
      const owned = ownedCardId(cell.item.id);
      const name = card ? `${card.Pokemon} · ${card.Coleção} #${card.Número}` : "Carta não encontrada";
      return `<${tag} class="pocket${owned ? "" : " is-missing"}"${attrs} title="${escHTML(name)}"${interactive ? ` aria-label="${escHTML(name)}${owned ? "" : " (não tenho)"}"` : ""}>
        <img referrerpolicy="no-referrer" src="${escHTML(card?.Imagem || PLACEHOLDER_IMG)}" alt="" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${PLACEHOLDER_IMG}'"></${tag}>`;
    }
    const { w, h, url } = cell.item, { dx, dy } = cell;
    // cada bolso mostra só o seu pedaço da arte (como uma arte impressa e cortada nos bolsos)
    const style = `width:calc(${w} * 100% + ${w - 1} * ${g});height:calc(${h} * 100% + ${h - 1} * ${g});left:calc(${-dx} * (100% + ${g}));top:calc(${-dy} * (100% + ${g}))`;
    return `<${tag} class="pocket pocket-art"${attrs}${interactive ? ` aria-label="Arte (bolso ${slot + 1})"` : ""}><span class="art-slice" style="${style}"><img referrerpolicy="no-referrer" src="${escHTML(url)}" alt="" loading="lazy" decoding="async" onerror="this.style.visibility='hidden'"></span></${tag}>`;
  }).join("");
  const bg = page?.bg ? ` style="background-image:url('${escHTML(page.bg).replace(/'/g, "%27")}')"` : "";
  if (mini) return `<div class="binder-thumb"${bg}>${html}</div>`;
  return `<section class="binder-page is-${side}"${bg} aria-label="Página ${pageNo + 1}"><div class="binder-grid">${html}</div></section>`;
}

function renderBindersView() {
  const home = $("#binders-home"), detail = $("#binder-detail");
  if (!home || !detail) return;
  const b = state.currentBinder && state.binders[state.currentBinder];
  if (state.currentBinder && !b) state.currentBinder = null;
  home.classList.toggle("hidden", !!b);
  detail.classList.toggle("hidden", !b);
  if (b) return renderCustomBinder();

  const list = $("#binders-list");
  const all = Object.values(state.binders).sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0));
  if (!all.length) {
    list.innerHTML = `<div class="col-span-full panel p-8 text-center">
      <i class="fa-solid fa-book-open text-3xl text-slate-500 mb-3" aria-hidden="true"></i>
      <p class="text-white font-semibold">Nenhum binder ainda</p>
      <p class="text-sm text-slate-400 mt-1 max-w-md mx-auto">Crie um binder vazio para montar no estilo Michi, ou comece com as cartas de um álbum ou de Minhas Coleções e reorganize depois.</p>
    </div>`;
    return;
  }
  list.innerHTML = all.map(b => {
    const pages = binderPages(b);
    const cards = pages.reduce((n, p) => n + (p.items || []).filter(i => i.t === "card").length, 0);
    const have = pages.reduce((n, p) => n + (p.items || []).filter(i => i.t === "card" && ownedCardId(i.id)).length, 0);
    return `<button type="button" class="panel p-4 text-left hover:border-[var(--pm-gold)] transition group" data-open-binder="${escHTML(b.id)}">
      ${customPageHTML(pages[0], { mini: true })}
      <p class="font-semibold text-white mt-3 truncate">${escHTML(b.name || "Binder")}</p>
      <p class="text-xs text-slate-400 mt-0.5">${pages.length} ${pages.length === 1 ? "página" : "páginas"} · ${cards} ${cards === 1 ? "carta" : "cartas"}${cards ? ` · tenho ${have}` : ""}</p>
    </button>`;
  }).join("");
  list.querySelectorAll("[data-open-binder]").forEach(el => el.onclick = () => openBinder(el.dataset.openBinder));
}

function openBinder(id, { push = true } = {}) {
  if (!state.binders[id]) { pendingBinder = id; return; }
  state.currentBinder = id;
  binderEditing = false;
  if (push) setRoute(`binders/${id}`);
  renderBindersView();
  window.scrollTo({ top: 0, behavior: "instant" });
}
function closeBinder({ push = true } = {}) {
  state.currentBinder = null;
  binderEditing = false;
  if (push) setRoute("binders");
  renderBindersView();
}

function renderCustomBinder() {
  const b = state.binders[state.currentBinder];
  const host = $("#binder-stage");
  if (!b || !host) return;
  const pages = binderPages(b);
  const cardsTotal = pages.reduce((n, p) => n + (p.items || []).filter(i => i.t === "card").length, 0);
  const have = pages.reduce((n, p) => n + (p.items || []).filter(i => i.t === "card" && ownedCardId(i.id)).length, 0);
  $("#binder-title").textContent = b.name || "Binder";
  $("#binder-meta").textContent = `${pages.length} ${pages.length === 1 ? "página" : "páginas"} · ${cardsTotal} ${cardsTotal === 1 ? "carta" : "cartas"} · tenho ${have}`;
  const eb = $("#btn-binder-edit");
  eb.setAttribute("aria-pressed", String(binderEditing));
  eb.classList.toggle("is-active", binderEditing);
  eb.querySelector("span").textContent = binderEditing ? "Concluir edição" : "Editar páginas";
  eb.querySelector("i").className = `fa-solid ${binderEditing ? "fa-check" : "fa-pen-ruler"}`;
  $("#binder-edit-hint").classList.toggle("hidden", !binderEditing);

  const key = "custom:" + b.id;
  const perSpread = binderWide.matches ? 2 : 1;
  let first = Math.min(binderPage[key] || 0, pages.length - 1);
  first -= first % perSpread;
  binderPage[key] = first;
  const shown = perSpread > 1 ? [first, first + 1] : [first];

  const pageTools = (p) => `<div class="page-tools" role="group" aria-label="Página ${p + 1}">
      <span class="text-xs text-slate-400 self-center mr-1">Pág. ${p + 1}</span>
      <button type="button" class="chip-btn" data-ptool="bg" data-page="${p}"><i class="fa-solid fa-image" aria-hidden="true"></i>Fundo</button>
      <button type="button" class="chip-btn" data-ptool="left" data-page="${p}" ${p === 0 ? "disabled" : ""} aria-label="Mover página para trás"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i></button>
      <button type="button" class="chip-btn" data-ptool="right" data-page="${p}" ${p >= pages.length - 1 ? "disabled" : ""} aria-label="Mover página para frente"><i class="fa-solid fa-arrow-right" aria-hidden="true"></i></button>
      <button type="button" class="chip-btn" data-ptool="add" data-page="${p}"><i class="fa-solid fa-plus" aria-hidden="true"></i>Página depois</button>
      <button type="button" class="chip-btn" data-ptool="del" data-page="${p}"><i class="fa-solid fa-trash" aria-hidden="true"></i>Excluir</button>
    </div>`;

  const turnFrom = host.dataset.turn || "0";
  host.dataset.turn = "0";
  const pageAt = (p, side) => p < pages.length ? customPageHTML(pages[p], { side, pageNo: p, interactive: true }) : `<div class="binder-page is-${side} is-blank" aria-hidden="true"></div>`;
  host.innerHTML = `
    <div class="binder binder-turn${binderEditing ? " is-editing" : ""}" style="--turn-from:${turnFrom}px">
      ${pageAt(first, perSpread > 1 ? "left" : "single")}
      ${perSpread > 1 ? `<div class="binder-spine" aria-hidden="true"></div>${pageAt(first + 1, "right")}` : ""}
    </div>
    ${binderEditing ? `<div class="flex flex-col md:flex-row gap-2 justify-center w-full">${shown.filter(p => p < pages.length).map(pageTools).join("")}</div>` : ""}
    ${pages.length > perSpread ? binderNavHTML(first, pages.length, perSpread) : ""}`;

  const go = (to, dir = 0) => {
    const max = (pages.length - 1) - ((pages.length - 1) % perSpread);
    const next = Math.max(0, Math.min(max, to));
    if (next === binderPage[key]) return;
    binderPage[key] = next; host.dataset.turn = String(dir * 24);
    renderCustomBinder();
  };
  host._turn = (dir) => go(binderPage[key] + dir * perSpread, dir);
  host.querySelectorAll("[data-turn]").forEach(btn => btn.onclick = () => host._turn(+btn.dataset.turn));
  host.querySelector("[data-goto-page]")?.addEventListener("change", (e) => go(+e.target.value));

  host.querySelectorAll(".binder-page").forEach((pageEl, i) => {
    const p = shown[i];
    pageEl.querySelectorAll("[data-slot]").forEach(btn => btn.onclick = () => {
      const slot = +btn.dataset.slot, cell = pageCells(pages[p])[slot];
      if (binderEditing) return openPocketMenu(p, slot);
      if (cell?.kind === "card") { const card = state.allCardsMap.get(cell.item.id); if (card) openModal(card, cell.item.id, ownedCardId(cell.item.id)); }
    });
    // fora da edição, bolsos sem carta não são clicáveis
    if (!binderEditing) pageEl.querySelectorAll(".pocket.is-nocard, .pocket-art").forEach(el => { el.disabled = true; el.tabIndex = -1; });
  });
  host.querySelectorAll("[data-ptool]").forEach(btn => btn.onclick = () => pageTool(btn.dataset.ptool, +btn.dataset.page));
}

// ── Salvar ──
async function saveBinder(id, patch) {
  const b = state.binders[id];
  if (!b || !state.user) return;
  const before = JSON.stringify({ name: b.name, pages: b.pages });
  Object.assign(b, patch, { updatedAt: Date.now() });
  renderBindersView();
  try {
    await setDoc(userDoc("binders", id), { name: b.name || "Binder", pages: binderPages(b), updatedAt: b.updatedAt });
  } catch (err) {
    console.error("Erro ao salvar o binder:", err);
    Object.assign(b, JSON.parse(before));
    renderBindersView();
    showToast("Não foi possível salvar o binder.", "error");
  }
}
const clonePages = (b) => JSON.parse(JSON.stringify(binderPages(b)));

// Coloca um item num bolso; tira o que estiver no caminho
function placeItem(p, item) {
  const b = state.binders[state.currentBinder];
  const pages = clonePages(b);
  const page = pages[p];
  const covered = new Set();
  if (item.t === "art") {
    const c0 = item.s % BINDER_COLS, r0 = Math.floor(item.s / BINDER_COLS);
    for (let dy = 0; dy < item.h; dy++) for (let dx = 0; dx < item.w; dx++) covered.add((r0 + dy) * BINDER_COLS + c0 + dx);
  } else covered.add(item.s);
  const cells = pageCells(page);
  const drop = new Set([...covered].map(s => cells[s]?.idx).filter(i => i !== undefined));
  if (item._replace !== undefined) drop.add(item._replace);
  delete item._replace;
  page.items = (page.items || []).filter((_, i) => !drop.has(i));
  page.items.push(item);
  saveBinder(b.id, { pages });
  return drop.size;
}
function removeItem(p, idx) {
  const b = state.binders[state.currentBinder];
  const pages = clonePages(b);
  pages[p].items.splice(idx, 1);
  saveBinder(b.id, { pages });
}

async function pageTool(tool, p) {
  const b = state.binders[state.currentBinder];
  const pages = clonePages(b);
  const key = "custom:" + b.id;
  if (tool === "add") {
    pages.splice(p + 1, 0, { bg: "", items: [] });
    binderPage[key] = p + 1;
  } else if (tool === "del") {
    if (pages.length === 1 && !(pages[0].items || []).length && !pages[0].bg) return showToast("O binder precisa de pelo menos uma página.", "info");
    if ((pages[p].items || []).length || pages[p].bg) {
      const ok = await showConfirmModal({ title: "Excluir página", message: `A página ${p + 1} tem conteúdo. Excluir mesmo assim?`, confirmText: "Excluir", type: "danger" });
      if (!ok) return;
    }
    pages.splice(p, 1);
    if (!pages.length) pages.push({ bg: "", items: [] });
  } else if (tool === "left" || tool === "right") {
    const q = tool === "left" ? p - 1 : p + 1;
    if (q < 0 || q >= pages.length) return;
    [pages[p], pages[q]] = [pages[q], pages[p]];
    binderPage[key] = q;
  } else if (tool === "bg") {
    return openArtDialog({ mode: "bg", page: p, url: pages[p].bg || "" });
  }
  saveBinder(b.id, { pages });
}

// ── Diálogos ──
function makeDialog(id, inner, { wide = false } = {}) {
  let dlg = document.getElementById(id);
  if (dlg) return dlg;
  dlg = document.createElement("div");
  dlg.id = id;
  dlg.setAttribute("role", "dialog"); dlg.setAttribute("aria-modal", "true"); dlg.setAttribute("aria-labelledby", id + "-title"); dlg.tabIndex = -1;
  dlg.className = "fixed inset-0 z-50 hidden items-center justify-center bg-slate-950/80 p-4";
  dlg.innerHTML = `<div class="w-full ${wide ? "max-w-3xl" : "max-w-md"} max-h-[90vh] overflow-y-auto bg-slate-900 border border-slate-700 rounded-2xl p-6">${inner}</div>`;
  document.body.appendChild(dlg);
  registerModal(dlg);
  dlg.addEventListener("click", (e) => { if (e.target === dlg || e.target.closest("[data-close]")) closeDialog(dlg); });
  return dlg;
}
const openDialog = (dlg) => { dlg.classList.remove("hidden"); dlg.classList.add("flex"); setTimeout(() => dlg.querySelector("input, select, button:not([data-close])")?.focus(), 30); };
const closeDialog = (dlg) => { dlg.classList.add("hidden"); dlg.classList.remove("flex"); };

// Pergunta um texto (nome do binder)
function askText(title, value = "", { placeholder = "", confirm = "Salvar" } = {}) {
  const dlg = makeDialog("ask-text", `
    <h3 id="ask-text-title" class="text-lg font-bold text-white mb-4"></h3>
    <input id="ask-text-input" type="text" maxlength="60" class="input w-full">
    <div class="flex justify-end gap-2 mt-5"><button type="button" class="btn-outline" data-close>Cancelar</button><button type="button" id="ask-text-ok" class="btn-gold px-4"></button></div>`);
  dlg.querySelector("#ask-text-title").textContent = title;
  const input = dlg.querySelector("#ask-text-input");
  input.value = value; input.placeholder = placeholder;
  dlg.querySelector("#ask-text-ok").textContent = confirm;
  openDialog(dlg);
  return new Promise(resolve => {
    const done = (v) => { closeDialog(dlg); resolve(v); };
    dlg.querySelector("#ask-text-ok").onclick = () => input.value.trim() && done(input.value.trim());
    input.onkeydown = (e) => { if (e.key === "Enter" && input.value.trim()) done(input.value.trim()); };
    dlg.querySelectorAll("[data-close]").forEach(x => x.onclick = () => done(null));
  });
}

// Menu de um bolso (modo edição)
function openPocketMenu(p, slot) {
  const b = state.binders[state.currentBinder];
  const page = binderPages(b)[p];
  const cell = pageCells(page)[slot];
  const dlg = makeDialog("pocket-menu", `
    <h3 id="pocket-menu-title" class="text-lg font-bold text-white mb-1"></h3>
    <p id="pocket-menu-sub" class="text-sm text-slate-400 mb-4"></p>
    <div id="pocket-menu-actions" class="grid gap-2"></div>
    <div class="flex justify-end mt-4"><button type="button" class="btn-outline" data-close>Fechar</button></div>`);
  dlg.querySelector("#pocket-menu-title").textContent = `Página ${p + 1} · bolso ${slot + 1}`;
  const card = cell?.kind === "card" ? state.allCardsMap.get(cell.item.id) : null;
  dlg.querySelector("#pocket-menu-sub").textContent = !cell ? "Bolso vazio: deixe assim para um espaço vazio de propósito, ou coloque algo." : cell.kind === "card" ? (card ? `${card.Pokemon} · ${card.Coleção} #${card.Número}` : "Carta não encontrada") : `Arte de ${cell.item.w}×${cell.item.h} bolsos`;
  const act = (icon, label, fn, danger = false) => { const btn = document.createElement("button"); btn.type = "button"; btn.className = `btn-outline justify-start w-full${danger ? " text-rose-400" : ""}`; btn.innerHTML = `<i class="fa-solid ${icon}" aria-hidden="true"></i>${label}`; btn.onclick = () => { closeDialog(dlg); fn(); }; return btn; };
  const box = dlg.querySelector("#pocket-menu-actions");
  box.replaceChildren();
  if (!cell) {
    box.append(
      act("fa-clone", "Colocar uma carta", () => openCardPicker(id => placeItem(p, { t: "card", s: slot, id }))),
      act("fa-panorama", "Colocar uma arte (ocupa vários bolsos)", () => openArtDialog({ mode: "art", page: p, slot })));
  } else if (cell.kind === "card") {
    box.append(
      act("fa-arrows-rotate", "Trocar a carta", () => openCardPicker(id => placeItem(p, { t: "card", s: slot, id, _replace: cell.idx }))),
      ...(card ? [act("fa-circle-info", "Ver a carta", () => openModal(card, cell.item.id, ownedCardId(cell.item.id)))] : []),
      act("fa-panorama", "Trocar por uma arte", () => openArtDialog({ mode: "art", page: p, slot })),
      act("fa-xmark", "Tirar do bolso (deixar vazio)", () => removeItem(p, cell.idx), true));
  } else {
    box.append(
      act("fa-pen", "Editar a arte", () => openArtDialog({ mode: "art", page: p, slot: cell.item.s, item: cell.item, idx: cell.idx })),
      act("fa-xmark", "Remover a arte", () => removeItem(p, cell.idx), true));
  }
  openDialog(dlg);
}

// Escolher uma carta da sua base
function openCardPicker(onPick) {
  const dlg = makeDialog("card-picker", `
    <h3 id="card-picker-title" class="text-lg font-bold text-white mb-3">Escolher carta</h3>
    <div class="flex flex-col sm:flex-row gap-2 mb-3">
      <input id="card-picker-q" type="search" class="input flex-1" placeholder="Nome, coleção ou número (ex.: pikachu 151)">
      <label class="flex items-center gap-2 text-sm text-slate-300 shrink-0"><input id="card-picker-owned" type="checkbox"> Só as que tenho</label>
    </div>
    <p id="card-picker-info" class="text-xs text-slate-400 mb-3" role="status"></p>
    <div id="card-picker-results" class="pick-grid"></div>
    <div class="flex justify-end mt-4"><button type="button" class="btn-outline" data-close>Cancelar</button></div>`, { wide: true });
  const q = dlg.querySelector("#card-picker-q"), onlyOwned = dlg.querySelector("#card-picker-owned");
  const results = dlg.querySelector("#card-picker-results"), info = dlg.querySelector("#card-picker-info");
  const draw = () => {
    const terms = normChar(q.value).split(" ").filter(Boolean);
    const out = [];
    if (!terms.length) {
      getRecent().forEach(r => { const c = state.allCardsMap.get(r.id); if (c) out.push([r.id, c]); });
    } else {
      for (const [id, c] of state.allCardsMap) {
        const hay = normChar(`${c.Pokemon} ${c.Coleção} ${c.Número}`);
        if (terms.every(t => hay.includes(t))) { out.push([id, c]); if (out.length > 600) break; }
      }
    }
    const list = out.filter(([id]) => !onlyOwned.checked || ownedCardId(id));
    info.textContent = !terms.length ? (list.length ? "Adicionadas recentemente. Digite para buscar em todas as cartas." : "Digite para buscar em todas as cartas.") : `${list.length > 60 ? "Mostrando 60 de " : ""}${list.length} ${list.length === 1 ? "carta" : "cartas"}`;
    results.innerHTML = list.slice(0, 60).map(([id, c]) => `<button type="button" data-pick="${escHTML(id)}" title="${escHTML(`${c.Pokemon} · ${c.Coleção} #${c.Número}`)}">
      <img referrerpolicy="no-referrer" src="${escHTML(c.Imagem)}" alt="" loading="lazy" decoding="async" class="${ownedCardId(id) ? "" : "opacity-50 grayscale"}" onerror="this.onerror=null;this.src='${PLACEHOLDER_IMG}'">
      <span class="block text-[11px] text-white truncate mt-1">${escHTML(c.Pokemon)}</span>
      <span class="block text-[10px] text-slate-400 truncate">${escHTML(c.Coleção)} #${escHTML(c.Número)}</span></button>`).join("");
    results.querySelectorAll("[data-pick]").forEach(btn => btn.onclick = () => { closeDialog(dlg); onPick(btn.dataset.pick); });
  };
  q.oninput = debounce(draw, 180);
  onlyOwned.onchange = draw;
  q.value = "";
  draw();
  openDialog(dlg);
}

// Arte que ocupa vários bolsos, ou o fundo de uma página
function openArtDialog({ mode, page: p, slot = 0, item = null, idx, url = "" }) {
  const dlg = makeDialog("art-dialog", `
    <h3 id="art-dialog-title" class="text-lg font-bold text-white mb-1"></h3>
    <p id="art-dialog-sub" class="text-sm text-slate-400 mb-4"></p>
    <label class="text-sm text-slate-300" for="art-url">Endereço da imagem (link)</label>
    <input id="art-url" type="url" class="input w-full mt-1" placeholder="https://…">
    <div id="art-size" class="grid grid-cols-2 gap-3 mt-4">
      <label class="text-sm text-slate-300">Largura (bolsos)<select id="art-w" class="input w-full mt-1"></select></label>
      <label class="text-sm text-slate-300">Altura (bolsos)<select id="art-h" class="input w-full mt-1"></select></label>
    </div>
    <div class="mt-4 rounded-xl overflow-hidden border border-slate-700 bg-slate-950 aspect-[4/3] flex items-center justify-center"><img id="art-preview" alt="Prévia" class="max-w-full max-h-full object-contain hidden"><span id="art-preview-empty" class="text-xs text-slate-500">Prévia</span></div>
    <p id="art-warn" class="text-xs text-amber-400 mt-3 min-h-[1rem]" role="status"></p>
    <div class="flex justify-between gap-2 mt-3">
      <button type="button" id="art-clear" class="btn-outline text-rose-400">Remover fundo</button>
      <div class="flex gap-2 ml-auto"><button type="button" class="btn-outline" data-close>Cancelar</button><button type="button" id="art-ok" class="btn-gold px-4">Salvar</button></div>
    </div>`);
  const isBg = mode === "bg";
  const c0 = slot % BINDER_COLS, r0 = Math.floor(slot / BINDER_COLS);
  dlg.querySelector("#art-dialog-title").textContent = isBg ? `Fundo da página ${p + 1}` : item ? "Editar arte" : "Colocar arte";
  dlg.querySelector("#art-dialog-sub").textContent = isBg ? "Aparece atrás dos bolsos. Bolsos vazios deixam o fundo à mostra." : `Começa no bolso ${slot + 1} e se estende para a direita e para baixo. Cada bolso mostra o seu pedaço da imagem.`;
  dlg.querySelector("#art-size").classList.toggle("hidden", isBg);
  dlg.querySelector("#art-clear").classList.toggle("hidden", !isBg || !url);
  const urlIn = dlg.querySelector("#art-url"), wSel = dlg.querySelector("#art-w"), hSel = dlg.querySelector("#art-h");
  const prev = dlg.querySelector("#art-preview"), prevEmpty = dlg.querySelector("#art-preview-empty"), warn = dlg.querySelector("#art-warn");
  wSel.innerHTML = Array.from({ length: BINDER_COLS - c0 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("");
  hSel.innerHTML = Array.from({ length: BINDER_ROWS - r0 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("");
  wSel.value = String(Math.min(item?.w || 2, BINDER_COLS - c0));
  hSel.value = String(Math.min(item?.h || 2, BINDER_ROWS - r0));
  urlIn.value = isBg ? url : (item?.url || "");
  const b = state.binders[state.currentBinder];
  const showPrev = () => {
    const u = urlIn.value.trim();
    prev.classList.toggle("hidden", !u); prevEmpty.classList.toggle("hidden", !!u);
    if (u) prev.src = u;
    if (isBg) { warn.textContent = ""; return; }
    // avisa o que vai sair do caminho
    const cells = pageCells(binderPages(b)[p]);
    const hit = new Set();
    for (let dy = 0; dy < +hSel.value; dy++) for (let dx = 0; dx < +wSel.value; dx++) { const c = cells[(r0 + dy) * BINDER_COLS + c0 + dx]; if (c && c.idx !== idx) hit.add(c.idx); }
    warn.textContent = hit.size ? `Vai tirar ${hit.size} ${hit.size === 1 ? "item" : "itens"} dos bolsos que a arte cobre.` : "";
  };
  prev.onerror = () => { prev.classList.add("hidden"); prevEmpty.classList.remove("hidden"); prevEmpty.textContent = "Não foi possível carregar essa imagem."; };
  prev.onload = () => { prevEmpty.textContent = "Prévia"; };
  urlIn.oninput = debounce(showPrev, 250); wSel.onchange = showPrev; hSel.onchange = showPrev;
  showPrev();
  dlg.querySelector("#art-clear").onclick = () => { closeDialog(dlg); const pages = clonePages(b); pages[p].bg = ""; saveBinder(b.id, { pages }); };
  dlg.querySelector("#art-ok").onclick = () => {
    const u = urlIn.value.trim();
    if (!/^https?:\/\//i.test(u)) { warn.textContent = "Cole um link de imagem começando com https://"; urlIn.focus(); return; }
    closeDialog(dlg);
    if (isBg) { const pages = clonePages(b); pages[p].bg = u; saveBinder(b.id, { pages }); return; }
    placeItem(p, { t: "art", s: slot, w: +wSel.value, h: +hSel.value, url: u, ...(idx !== undefined ? { _replace: idx } : {}) });
  };
  openDialog(dlg);
}

// Novo binder: vazio, ou com as cartas de um álbum / de Minhas Coleções
function openNewBinderDialog() {
  const dlg = makeDialog("new-binder", `
    <h3 id="new-binder-title" class="text-lg font-bold text-white mb-4">Novo binder</h3>
    <label class="text-sm text-slate-300" for="nb-name">Nome</label>
    <input id="nb-name" type="text" maxlength="60" class="input w-full mt-1" placeholder="Ex.: Eevee & amigos">
    <label class="text-sm text-slate-300 block mt-4" for="nb-source">Começar com</label>
    <select id="nb-source" class="input w-full mt-1"></select>
    <label id="nb-owned-row" class="flex items-center gap-2 text-sm text-slate-300 mt-3"><input id="nb-owned" type="checkbox"> Só as cartas que tenho</label>
    <p class="text-xs text-slate-400 mt-3">As cartas entram em ordem, 12 por página. Depois é só editar: mover, trocar, colocar artes e deixar espaços vazios.</p>
    <p id="nb-status" class="text-xs text-rose-400 mt-2 min-h-[1rem]" role="status"></p>
    <div class="flex justify-end gap-2 mt-3"><button type="button" class="btn-outline" data-close>Cancelar</button><button type="button" id="nb-ok" class="btn-gold px-4">Criar</button></div>`);
  const sel = dlg.querySelector("#nb-source");
  const albums = Object.entries(state.collections).sort((a, b) => a[1].name.localeCompare(b[1].name));
  const thematic = Object.values(state.thematicCollections || {}).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  sel.innerHTML = `<option value="empty">Uma página vazia (montar do zero)</option>
    ${thematic.length ? `<optgroup label="Minhas Coleções">${thematic.map(t => `<option value="t:${escHTML(t.id)}">${escHTML(t.name)}</option>`).join("")}</optgroup>` : ""}
    <optgroup label="Álbuns">${albums.map(([id, c]) => `<option value="a:${escHTML(id)}">${escHTML(c.name)}</option>`).join("")}</optgroup>`;
  const ownedRow = dlg.querySelector("#nb-owned-row");
  sel.onchange = () => ownedRow.classList.toggle("hidden", sel.value === "empty");
  dlg.querySelector("#nb-name").value = ""; dlg.querySelector("#nb-owned").checked = false; dlg.querySelector("#nb-status").textContent = "";
  sel.value = "empty"; sel.onchange();
  dlg.querySelector("#nb-ok").onclick = async () => {
    const nameIn = dlg.querySelector("#nb-name"), status = dlg.querySelector("#nb-status");
    let ids = [];
    if (sel.value.startsWith("a:")) ids = (state.collections[sel.value.slice(2)]?.cards || []).map(cardIdOf);
    else if (sel.value.startsWith("t:")) ids = Object.keys(state.thematicCollections[sel.value.slice(2)]?.cards || {}).filter(id => state.allCardsMap.has(id));
    if (dlg.querySelector("#nb-owned").checked) ids = ids.filter(ownedCardId);
    if (sel.value !== "empty" && !ids.length) { status.textContent = "Nenhuma carta para colocar com essa escolha."; return; }
    const name = nameIn.value.trim() || (sel.value === "empty" ? "Meu binder" : sel.selectedOptions[0].textContent);
    const pages = [];
    ids.forEach((id, i) => { const p = Math.floor(i / BINDER_SLOTS); (pages[p] ||= { bg: "", items: [] }).items.push({ t: "card", s: i % BINDER_SLOTS, id }); });
    if (!pages.length) pages.push({ bg: "", items: [] });
    const id = "b" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const data = { name, pages, updatedAt: Date.now() };
    try {
      await setDoc(userDoc("binders", id), data);
      state.binders[id] = { id, ...data };
      closeDialog(dlg);
      openBinder(id);
      if (sel.value === "empty") { binderEditing = true; renderCustomBinder(); }
      showToast(`Binder "${name}" criado.`, "success");
    } catch (err) {
      console.error("Erro ao criar binder:", err);
      status.textContent = "Não foi possível salvar agora. Tente de novo.";
    }
  };
  openDialog(dlg);
}

// ── Botões da tela ──
$("#btn-new-binder")?.addEventListener("click", openNewBinderDialog);
$("#close-binder")?.addEventListener("click", () => closeBinder());
$("#btn-binder-edit")?.addEventListener("click", () => { binderEditing = !binderEditing; renderCustomBinder(); });
$("#btn-binder-rename")?.addEventListener("click", async () => {
  const b = state.binders[state.currentBinder]; if (!b) return;
  const name = await askText("Renomear binder", b.name || "");
  if (name && name !== b.name) saveBinder(b.id, { name });
});
$("#btn-binder-delete")?.addEventListener("click", async () => {
  const b = state.binders[state.currentBinder]; if (!b) return;
  const ok = await showConfirmModal({ title: "Excluir binder", message: `Excluir o binder "${b.name}"? As cartas da sua coleção não são afetadas.`, confirmText: "Excluir", type: "danger" });
  if (!ok) return;
  try { await deleteDoc(userDoc("binders", b.id)); delete state.binders[b.id]; closeBinder(); showToast("Binder excluído.", "info"); }
  catch (err) { console.error(err); showToast("Não foi possível excluir o binder.", "error"); }
});
const binderStage = $("#binder-stage");
if (binderStage) attachBinderSwipe(binderStage);
binderRerender.binders = () => renderBindersView();

// ════════════════════════════════════════════════════════════════════════════
// SCANNER DE CARTAS PELA CÂMERA
// Lê o número impresso (ex.: "001/165", "TG05/TG30", "OP05-001") com OCR (Tesseract.js,
// carregado só quando o scanner abre) e procura a carta em todas as coleções.
// Também aceita foto da galeria e número digitado.
// ════════════════════════════════════════════════════════════════════════════
const TESS_SRC = "https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.min.js";
let ocrWorkerP = null;
const loadScript = (src) => new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.async = true; s.onload = res; s.onerror = () => rej(new Error("Falha ao carregar " + src)); document.head.appendChild(s); });
function getOcrWorker() {
  if (!ocrWorkerP) ocrWorkerP = (async () => {
    if (!window.Tesseract) await loadScript(TESS_SRC);
    const w = await window.Tesseract.createWorker("eng", 1);
    await w.setParameters({ tessedit_char_whitelist: "0123456789/-ABCDEFGHIJKLMNOPQRSTUVWXYZ", tessedit_pageseg_mode: "11" });
    return w;
  })().catch((e) => { ocrWorkerP = null; throw e; });
  return ocrWorkerP;
}

// ── Leitura do texto ──
const fixDigits = (s) => s.replace(/O|Q|D/g, "0").replace(/[IL|]/g, "1").replace(/S/g, "5").replace(/B/g, "8").replace(/Z/g, "2").replace(/G/g, "6");
function parseCardText(text) {
  const t = String(text || "").toUpperCase().replace(/[\\|]/g, "/").replace(/[—–]/g, "-");
  const nums = [];
  for (const m of t.matchAll(/([A-Z]{0,4}) ?([0-9OQDILSBZG]{1,3})[A-Z]? *\/ *([A-Z]{0,4}) ?([0-9OQDILSBZG]{2,3})/g)) {
    const n = fixDigits(m[2]), total = fixDigits(m[4]);
    if (/^\d+$/.test(n) && /^\d+$/.test(total) && +n > 0) nums.push({ pre: m[1], n: String(+n), pre2: m[3], total: String(+total) });
  }
  const codes = [...t.matchAll(/\b((?:OP|ST|EB|PRB)[0-9OIL]{2}|DON|P) ?- ?([0-9OILSB]{3})\b/g)].map(m => `${m[1].slice(0, 2) + fixDigits(m[1].slice(2))}-${fixDigits(m[2])}`);
  // O OCR costuma colar tudo ("GMEWPT004/165"): o código da coleção é procurado dentro do texto
  return { nums, codes, raw: t.replace(/[^A-Z0-9]/g, "") };
}

// Índice "número/total" → cartas (montado uma vez; refeito se as cartas mudarem)
let scanIndex = null, scanIndexSize = -1;
function buildScanIndex() {
  if (scanIndex && scanIndexSize === state.allCardsMap.size) return scanIndex;
  scanIndex = new Map(); scanIndexSize = state.allCardsMap.size;
  const add = (k, id) => { if (!scanIndex.has(k)) scanIndex.set(k, []); scanIndex.get(k).push(id); };
  state.allCardsMap.forEach((card, id) => {
    const num = String(card.Número || "").toUpperCase().trim();
    let m = num.match(/^([A-Z]{0,5})0*(\d{1,4})[A-Z]{0,2}\s*\/\s*([A-Z]{0,5})0*(\d{1,4})$/);
    if (m) { add(`${m[1]}|${+m[2]}/${+m[4]}`, id); if (m[1]) add(`*|${+m[2]}/${+m[4]}`, id); return; }
    m = num.match(/^((?:OP|ST|EB|PRB)\d{2}|DON|P)-(\d{3})/);
    if (m) add(`${m[1]}-${m[2]}`, id);
  });
  return scanIndex;
}
const releaseOf = (card) => Date.parse(setMetaOfCard(card).dataLancamento || "") || 0;
function findScanCandidates(parsed, { preferCol = null } = {}) {
  const idx = buildScanIndex(), ids = new Set();
  for (const { pre, n, pre2, total } of parsed.nums) {
    (idx.get(`|${n}/${total}`) || []).forEach(id => ids.add(id));
    for (const p of new Set([pre, pre2].filter(Boolean))) (idx.get(`${p}|${n}/${total}`) || []).forEach(id => ids.add(id));
    if (!pre && !pre2) (idx.get(`*|${n}/${total}`) || []).forEach(id => ids.add(id));
  }
  for (const c of parsed.codes) (idx.get(c) || []).forEach(id => ids.add(id));
  let list = [...ids].map(id => {
    const card = state.allCardsMap.get(id), code = String(setMetaOfCard(card).codigo || "").toUpperCase();
    return { id, card, code: code.length >= 3 && parsed.raw.includes(code), mine: preferCol && colIdOf(id) === preferCol };
  });
  if (list.some(x => x.code)) list = list.filter(x => x.code); // o código da coleção (ex.: "MEW") também foi lido
  list.sort((a, b) => (b.mine - a.mine) || (releaseOf(b.card) - releaseOf(a.card)));
  return list.slice(0, 8);
}

// ── Imagem → canvas preparado para o OCR (cinza, contraste esticado, ampliado) ──
function prepForOcr(src, sx, sy, sw, sh, { invert = false, maxW = 1500 } = {}) {
  const scale = Math.min(4, maxW / sw);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(sw * scale)); c.height = Math.max(1, Math.round(sh * scale));
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height), d = img.data, hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const g = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0; d[i] = g; hist[g]++; }
  const total = d.length / 4; let lo = 0, hi = 255, acc = 0;
  for (; lo < 255 && (acc += hist[lo]) < total * .02; lo++);
  acc = 0; for (; hi > 0 && (acc += hist[hi]) < total * .02; hi--);
  const k = 255 / Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) { let g = Math.max(0, Math.min(255, (d[i] - lo) * k)); if (invert) g = 255 - g; d[i] = d[i + 1] = d[i + 2] = g; }
  ctx.putImageData(img, 0, 0);
  return c;
}
async function ocrRegions(regions) {
  const w = await getOcrWorker();
  let text = "";
  for (const r of regions) {
    const { data } = await w.recognize(r);
    text += "\n" + (data?.text || "");
    const parsed = parseCardText(text);
    if (findScanCandidates(parsed, { preferCol: scanner.preferCol }).length) return { text, parsed };
  }
  return { text, parsed: parseCardText(text) };
}

// ── Estado e tela do scanner ──
const scanner = { dlg: null, stream: null, track: null, auto: true, busy: false, timer: null, results: [], added: 0, preferCol: null, torch: false };
function scannerDialog() {
  if (scanner.dlg) return scanner.dlg;
  const dlg = makeDialog("scanner-modal", `
    <div class="flex items-center justify-between gap-3 mb-3">
      <h3 id="scanner-modal-title" class="text-lg font-bold text-white"><i class="fa-solid fa-camera text-amber-400 mr-2" aria-hidden="true"></i>Escanear carta</h3>
      <button type="button" class="icon-btn" data-close aria-label="Fechar scanner"><i class="fa-solid fa-xmark"></i></button>
    </div>
    <div class="grid md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-4">
      <div>
        <div id="scan-stage" class="scan-stage">
          <video id="scan-video" playsinline muted autoplay></video>
          <div class="scan-guide"><span>Número da carta aqui</span></div>
        </div>
        <p id="scan-status" class="text-xs text-slate-400 mt-2 min-h-[2.5em]" role="status" aria-live="polite"></p>
        <div class="flex flex-wrap gap-2 mt-1">
          <button type="button" id="scan-now" class="btn-gold px-4 py-2 text-sm"><i class="fa-solid fa-expand" aria-hidden="true"></i>Ler agora</button>
          <label class="btn-outline cursor-pointer text-sm"><i class="fa-solid fa-image" aria-hidden="true"></i>Foto<input id="scan-file" type="file" accept="image/*" capture="environment" class="sr-only"></label>
          <button type="button" id="scan-torch" class="btn-outline text-sm hidden" aria-pressed="false"><i class="fa-solid fa-lightbulb" aria-hidden="true"></i>Lanterna</button>
          <label class="flex items-center gap-2 text-xs text-slate-300 ml-auto cursor-pointer"><input id="scan-auto" type="checkbox" checked class="accent-amber-400 w-4 h-4">Leitura automática</label>
        </div>
      </div>
      <div class="min-w-0">
        <form id="scan-manual" class="flex gap-2">
          <label for="scan-manual-input" class="sr-only">Número da carta</label>
          <input id="scan-manual-input" type="text" autocomplete="off" placeholder="Ou digite o nº (ex.: 004/165)" class="input flex-1 min-w-0">
          <button type="submit" class="btn-outline text-sm shrink-0">Buscar</button>
        </form>
        <div id="scan-results" class="mt-3 space-y-2"></div>
        <p id="scan-session" class="text-[11px] text-slate-500 mt-3"></p>
      </div>
    </div>`, { wide: true });
  scanner.dlg = dlg;
  new MutationObserver(() => { if (dlg.classList.contains("hidden")) stopScanner(); }).observe(dlg, { attributes: true, attributeFilter: ["class"] });
  dlg.querySelector("#scan-now").onclick = () => scanFromVideo(true);
  dlg.querySelector("#scan-auto").onchange = (e) => { scanner.auto = e.target.checked; if (scanner.auto) scheduleScan(300); else clearTimeout(scanner.timer); };
  dlg.querySelector("#scan-file").onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) scanFromFile(f); };
  dlg.querySelector("#scan-torch").onclick = () => setTorch(!scanner.torch);
  dlg.querySelector("#scan-manual").onsubmit = (e) => {
    e.preventDefault();
    const q = dlg.querySelector("#scan-manual-input").value.trim();
    if (!q) return;
    // "1/165" sem zeros funciona; só o número ("6") não basta, precisa do total
    const parsed = parseCardText(q);
    showScanResults(findScanCandidates(parsed, { preferCol: scanner.preferCol }), q);
  };
  return dlg;
}
const scanStatus = (html) => { const el = scanner.dlg?.querySelector("#scan-status"); if (el) el.innerHTML = html; };

async function openScanner() {
  if (!state.user) return;
  const dlg = scannerDialog();
  scanner.preferCol = state.currentView === "albums" ? state.currentCollection : null;
  scanner.results = []; scanner.added = 0;
  dlg.querySelector("#scan-results").innerHTML = "";
  dlg.querySelector("#scan-session").textContent = scanner.preferCol ? `Dando preferência às cartas de ${state.collections[scanner.preferCol]?.name || "este álbum"}.` : "";
  openDialog(dlg);
  dlg.querySelector("#scan-stage").classList.remove("is-hit");
  getOcrWorker().catch(() => scanStatus('<i class="fa-solid fa-triangle-exclamation text-amber-400"></i> Não deu para carregar o leitor de texto. Confira a internet; você ainda pode digitar o número.'));
  if (!navigator.mediaDevices?.getUserMedia) { scanStatus("Este navegador não libera a câmera aqui. Use <b>Foto</b> ou digite o número."); return; }
  scanStatus('<i class="fa-solid fa-spinner fa-spin"></i> Abrindo a câmera…');
  try {
    if (!await startCamera()) return;
    scanStatus("Encaixe a carta no contorno, com o <b>número</b> dentro da faixa amarela. Segure firme por um instante.");
    scanner.auto = dlg.querySelector("#scan-auto").checked;
    if (scanner.auto) scheduleScan(900);
  } catch (err) {
    console.warn("Câmera indisponível:", err);
    scanStatus(err?.name === "NotAllowedError"
      ? '<i class="fa-solid fa-ban text-red-400"></i> Câmera bloqueada. Libere nas permissões do navegador, ou use <b>Foto</b> / digite o número.'
      : '<i class="fa-solid fa-video-slash text-slate-500"></i> Nenhuma câmera encontrada. Use <b>Foto</b> ou digite o número.');
  }
}
async function startCamera() {
  const dlg = scanner.dlg;
  scanner.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
  if (dlg.classList.contains("hidden")) { stopScanner(); return false; }
  const video = dlg.querySelector("#scan-video");
  video.srcObject = scanner.stream;
  await video.play().catch(() => {});
  scanner.track = scanner.stream.getVideoTracks()[0];
  try { scanner.track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {}); } catch {}
  scanner.torch = false;
  paintTorch();
  return true;
}
function paintTorch() {
  const btn = scanner.dlg?.querySelector("#scan-torch");
  if (!btn) return;
  btn.classList.toggle("hidden", !scanner.track?.getCapabilities?.().torch);
  btn.setAttribute("aria-pressed", scanner.torch);
  btn.classList.toggle("is-on", scanner.torch);
  btn.innerHTML = `<i class="fa-solid fa-lightbulb" aria-hidden="true"></i>${scanner.torch ? "Desligar lanterna" : "Lanterna"}`;
}
// Liga/desliga a lanterna. Alguns Android ignoram o "desligar": aí a câmera é reaberta, o que apaga a luz.
let torchBusy = false;
async function setTorch(on) {
  const track = scanner.track;
  if (!track || torchBusy) return;
  torchBusy = true;
  const btn = scanner.dlg.querySelector("#scan-torch");
  btn.disabled = true;
  try {
    try { await track.applyConstraints({ advanced: [{ torch: on }] }); } catch (err) { if (on) throw err; }
    if (!on && track.getSettings?.().torch) throw new Error("lanterna continua acesa");
    scanner.torch = on;
  } catch (err) {
    if (on) { scanner.torch = false; showToast("Não foi possível ligar a lanterna neste aparelho.", "error"); }
    else {
      console.warn("Lanterna não apagou; reabrindo a câmera.", err);
      scanner.stream?.getTracks().forEach(t => t.stop());
      try { await startCamera(); } catch (e) { console.warn("Não reabriu a câmera:", e); }
      scanner.torch = false;
    }
  } finally {
    torchBusy = false; btn.disabled = false; paintTorch();
  }
}
function stopScanner() {
  clearTimeout(scanner.timer);
  scanner.stream?.getTracks().forEach(t => t.stop());
  scanner.stream = null; scanner.track = null; scanner.torch = false;
  const v = scanner.dlg?.querySelector("#scan-video"); if (v) v.srcObject = null;
}
function scheduleScan(ms = 450) {
  clearTimeout(scanner.timer);
  scanner.timer = setTimeout(() => { if (scanner.auto && scanner.stream && !scanner.dlg.classList.contains("hidden")) scanFromVideo(false); }, ms);
}

// Retângulo da faixa do número, em pixels do vídeo (o vídeo é exibido com object-fit: cover)
function guideStripInVideo(video, stage, frac = .17) {
  const vw = video.videoWidth, vh = video.videoHeight, sr = stage.getBoundingClientRect(), gr = stage.querySelector(".scan-guide").getBoundingClientRect();
  const scale = Math.max(sr.width / vw, sr.height / vh), offX = (sr.width - vw * scale) / 2, offY = (sr.height - vh * scale) / 2;
  const toV = (x, y) => [(x - sr.left - offX) / scale, (y - sr.top - offY) / scale];
  const [x0, y0] = toV(gr.left, gr.bottom - gr.height * frac), [x1, y1] = toV(gr.right, gr.bottom + gr.height * .02);
  const sx = Math.max(0, x0), sy = Math.max(0, y0);
  return [sx, sy, Math.min(vw, x1) - sx, Math.min(vh, y1) - sy];
}
async function scanFromVideo(manual) {
  const dlg = scanner.dlg, video = dlg.querySelector("#scan-video"), stage = dlg.querySelector("#scan-stage");
  if (scanner.busy) return;
  if (!scanner.stream || !video.videoWidth) { if (manual) scanStatus("A câmera ainda não está pronta. Use <b>Foto</b> ou digite o número."); return; }
  scanner.busy = true; stage.classList.add("is-busy");
  if (manual) scanStatus('<i class="fa-solid fa-spinner fa-spin"></i> Lendo…');
  try {
    const strip = guideStripInVideo(video, stage), wide = guideStripInVideo(video, stage, .3);
    const { parsed, text } = await ocrRegions([prepForOcr(video, ...strip), prepForOcr(video, ...strip, { invert: true }), prepForOcr(video, ...wide)]);
    handleScanText(parsed, text, manual);
  } catch (err) {
    console.error("Erro no OCR:", err);
    scanStatus('<i class="fa-solid fa-triangle-exclamation text-amber-400"></i> O leitor de texto não carregou. Confira a internet ou digite o número.');
    scanner.auto = false;
  } finally {
    scanner.busy = false; stage.classList.remove("is-busy");
    if (scanner.auto && !scanner.results.length) scheduleScan();
  }
}
async function scanFromFile(file) {
  const stage = scanner.dlg.querySelector("#scan-stage");
  scanStatus('<i class="fa-solid fa-spinner fa-spin"></i> Lendo a foto…');
  scanner.auto = false; scanner.dlg.querySelector("#scan-auto").checked = false; clearTimeout(scanner.timer);
  stage.classList.add("is-busy");
  try {
    const bmp = await createImageBitmap(file);
    const W = bmp.width, H = bmp.height;
    // Foto livre: tenta a faixa de baixo (onde fica o número) e depois a foto inteira
    const { parsed, text } = await ocrRegions([
      prepForOcr(bmp, 0, H * .72, W, H * .28), prepForOcr(bmp, 0, H * .72, W, H * .28, { invert: true }),
      prepForOcr(bmp, 0, H * .5, W, H * .5), prepForOcr(bmp, 0, 0, W, H, { maxW: 2000 }),
    ]);
    handleScanText(parsed, text, true);
  } catch (err) {
    console.error("Erro ao ler a foto:", err);
    scanStatus('<i class="fa-solid fa-triangle-exclamation text-amber-400"></i> Não consegui ler essa foto. Tente outra mais de perto, ou digite o número.');
  } finally { stage.classList.remove("is-busy"); }
}
function handleScanText(parsed, _text, manual) {
  const found = findScanCandidates(parsed, { preferCol: scanner.preferCol });
  const read = [...parsed.nums.map(x => `${x.n}/${x.total}`), ...parsed.codes][0];
  if (found.length) { showScanResults(found, read); return; }
  if (manual) scanStatus(read ? `Li <b>${escHTML(read)}</b>, mas não achei essa carta nas suas coleções. Confira o número ou digite ao lado.` : "Não consegui ler o número. Aproxime mais, com boa luz, e deixe o número dentro da faixa amarela.");
  else if (read) scanStatus(`Li <b>${escHTML(read)}</b>… nenhuma carta com esse número. Ajuste a posição.`);
}
function showScanResults(found, read) {
  const dlg = scanner.dlg, box = dlg.querySelector("#scan-results");
  scanner.results = found.map(x => x.id);
  dlg.querySelector("#scan-stage").classList.toggle("is-hit", !!found.length);
  if (!found.length) {
    box.innerHTML = `<p class="text-sm text-slate-400 py-4 text-center">Nenhuma carta com ${read ? `<b>${escHTML(read)}</b>` : "esse número"}.</p>`;
    scanStatus("Confira o número (com o total, ex.: 001/165).");
    return;
  }
  clearTimeout(scanner.timer);
  scanStatus(`<i class="fa-solid fa-circle-check text-emerald-400"></i> ${read ? `Li <b>${escHTML(read)}</b>. ` : ""}${found.length > 1 ? `${found.length} cartas com esse número: toque na certa.` : "Carta encontrada!"}`);
  renderScanResults();
  if (matchMedia("(max-width: 767px)").matches) box.firstElementChild?.scrollIntoView({ block: "center", behavior: "smooth" });
  if (found.length === 1) ensureVariantInfo(found[0].card).then(() => renderScanResults());
}
function renderScanResults() {
  const dlg = scanner.dlg, box = dlg?.querySelector("#scan-results");
  if (!box) return;
  box.innerHTML = scanner.results.map(id => {
    const card = state.allCardsMap.get(id); if (!card) return "";
    const col = state.collections[colIdOf(id)], has = col?.owned.has(id), qty = has ? (col.qty?.[id] || 1) : 0;
    const meta = setMetaOfCard(card);
    return `<div class="scan-result" data-id="${escHTML(id)}">
      <button type="button" class="scan-open" data-scan-open aria-label="Abrir ${escHTML(card.Pokemon)} #${escHTML(card.Número)}"><img src="${escHTML(card.Imagem)}" alt="" referrerpolicy="no-referrer" loading="lazy" onerror="this.onerror=null;this.src='${PLACEHOLDER_IMG}'"></button>
      <div class="min-w-0">
        <button type="button" class="scan-open block w-full text-left" data-scan-open tabindex="-1">
          <span class="block font-bold text-white truncate">${escHTML(card.Pokemon)}</span>
          <span class="block text-xs text-slate-400 truncate">#${escHTML(card.Número)} · ${escHTML(card.Coleção)}${meta.codigo ? ` (${escHTML(meta.codigo)})` : ""}</span>
        </button>
        <p class="text-[11px] mt-0.5 ${has ? "text-emerald-400" : "text-slate-500"}">${has ? `<i class="fa-solid fa-check mr-1"></i>Você tem ${qty} ${qty > 1 ? "cópias" : "cópia"}` : "Ainda não está na coleção"}</p>
        ${hasVariants(card) ? `<p class="text-[10px] text-slate-500 mt-2 mb-1">Toque na variante que você tem em mãos:</p><div class="var-picker">${variantChipsHTML(card, id)}</div>` : ""}
        <div class="flex flex-wrap gap-2 mt-2">
          <button type="button" class="btn-outline text-xs py-1.5" data-scan-add><i class="fa-solid fa-plus" aria-hidden="true"></i>${has ? "Mais 1 cópia" : "Adicionar"}</button>
          <a class="btn-outline text-xs py-1.5 hidden" data-scan-liga target="_blank" rel="noopener"><i class="fa-solid fa-store" aria-hidden="true"></i>Ver na Liga</a>
          <button type="button" class="text-xs text-slate-400 hover:text-white transition px-2" data-scan-next><i class="fa-solid fa-camera mr-1" aria-hidden="true"></i>Escanear próxima</button>
        </div>
      </div>
    </div>`;
  }).join("");
  box.querySelectorAll(".scan-result").forEach(row => {
    const id = row.dataset.id, card = state.allCardsMap.get(id);
    row.querySelectorAll(".var-chip").forEach(b => b.onclick = async () => {
      const wasOn = b.getAttribute("aria-pressed") === "true";
      await setCardVariant(card, id, b.dataset.var);
      if (!wasOn) scanAdded(card, varInfo(b.dataset.var)?.name);
    });
    row.querySelector("[data-scan-add]").onclick = async () => {
      const col = state.collections[colIdOf(id)];
      const qty = col?.owned.has(id) ? (col.qty?.[id] || 1) : 0;
      await setCardQty(id, qty + 1);
      renderScanResults();
      scanAdded(card);
    };
    row.querySelector("[data-scan-next]").onclick = scanNext;
    row.querySelectorAll("[data-scan-open]").forEach(b => b.onclick = () => openCardFromScanner(card, id));
    const liga = row.querySelector("[data-scan-liga]");
    ligaUrl(card).then(l => { if (l?.url && liga.isConnected) { liga.href = l.url; liga.classList.remove("hidden"); } }).catch(() => {});
  });
}
// Abre a janela completa da carta por cima do scanner; ao fechar, volta para o scanner atualizado
function openCardFromScanner(card, id) {
  clearTimeout(scanner.timer);
  const modal = $("#card-modal");
  modal.style.zIndex = "60";
  openModal(card, id, !!state.collections[colIdOf(id)]?.owned.has(id));
  const obs = new MutationObserver(() => {
    if (!modal.classList.contains("hidden")) return;
    obs.disconnect(); modal.style.zIndex = "";
    renderScanResults();
  });
  obs.observe(modal, { attributes: true, attributeFilter: ["class"] });
}
function scanAdded(card, variant) {
  scanner.added++;
  showToast(`${card.Pokemon}${variant ? ` (${variant})` : ""} adicionada!`, "success", 1800);
  const s = scanner.dlg?.querySelector("#scan-session");
  if (s) s.textContent = `Nesta sessão: ${scanner.added} ${scanner.added > 1 ? "cartas adicionadas" : "carta adicionada"}.`;
}
function scanNext() {
  scanner.results = [];
  scanner.dlg.querySelector("#scan-results").innerHTML = "";
  scanner.dlg.querySelector("#scan-stage").classList.remove("is-hit");
  scanner.dlg.querySelector("#scan-manual-input").value = "";
  if (scanner.stream) {
    scanner.auto = true; scanner.dlg.querySelector("#scan-auto").checked = true;
    scanStatus("Pronto! Coloque a próxima carta no contorno.");
    scheduleScan(700);
  } else scanStatus("Pronto para a próxima: use <b>Foto</b> ou digite o número.");
}
// Chamado quando a coleção muda (ex.: marcou variante no modal) para atualizar a lista do scanner
function scannerOnCollectionChange(cardId) {
  if (scanner.dlg && !scanner.dlg.classList.contains("hidden") && scanner.results.includes(cardId)) renderScanResults();
}
document.addEventListener("click", (e) => { if (e.target.closest("[data-open-scanner]")) openScanner(); });


// Abertura rápida: só depois de todo o módulo estar inicializado (binders etc.).
if (document.documentElement.classList.contains("has-session")) applyRoute(readRoute());

/*
 * Sincronização online do "Meu espaço" (versão publicada fora do Muse).
 *
 * Como funciona:
 * - A fonte principal dos dados é o banco online (Supabase, tabela
 *   public.app_state). O que fica no aparelho (IndexedDB/localStorage) é só
 *   cache para abrir rápido e continuar usando sem internet.
 * - Cada perfil (Edinaldo, Sofia e os criados pelo "+") tem a sua própria
 *   linha no banco ("profile-<id>"), mais uma linha "index" com a lista de
 *   perfis. Assim, quando um mexe no perfil dele, o outro vê a alteração e
 *   ninguém sobrescreve os dados do outro perfil.
 * - Ao abrir, o site carrega o estado do banco antes de mostrar a tela.
 *   Depois, salva no banco a cada alteração (com uma pequena espera para
 *   juntar alterações seguidas) e verifica de poucos em poucos segundos se
 *   o outro aparelho alterou algo; se alterou, atualiza a tela (esperando a
 *   pessoa terminar de digitar, para não interromper).
 * - O perfil aberto (quem está usando neste aparelho) NÃO é sincronizado:
 *   cada aparelho escolhe o seu.
 * - Sem internet, as alterações ficam no cache e são enviadas assim que a
 *   conexão voltar.
 *
 * A chave abaixo é a chave pública ("publishable") do Supabase: ela foi
 * feita para ir no código do site. Quem tiver o link do site consegue ler e
 * alterar os dados (perfil não é senha) — por isso o link não deve ser
 * compartilhado publicamente.
 */
(function () {
  "use strict";

  var SUPABASE_URL = "https://lviuiigwrnocxhylonra.supabase.co";
  var SUPABASE_KEY = "sb_publishable_RFC_bCS8KQCY8yj4X1sb8Q_UqYQWndN";
  var TABLE_URL = SUPABASE_URL + "/rest/v1/app_state";

  var DB_NAME = "site-edinaldo";
  var STATE_KEY = "db-v1";
  var LS_STATE_KEY = "site-edinaldo:db-v1";
  var LS_BLOB_PREFIX = "site-edinaldo:blob:";
  var LS_META_KEY = "site-edinaldo:sync-meta-v1";

  var TABLES = [
    "movements", "goals", "budgets", "settings", "notes", "studyItems",
    "entertainmentItems", "areaImages", "notePages", "noteBlocks",
    "noteDatabases", "noteDbRows", "noteTasks", "noteSettings",
    "studySubjects", "studyTopics", "studyLanguages", "languageSessions",
    "routineActivities", "routineChecks", "routineOverrides", "books",
  ];

  var LOCAL_CHECK_MS = 2000;   // de quanto em quanto tempo olha alterações locais
  var REMOTE_CHECK_MS = 5000;  // de quanto em quanto tempo olha o banco online
  var PUSH_DEBOUNCE_MS = 800;  // espera para juntar alterações seguidas
  var BOOT_TIMEOUT_MS = 7000;  // tempo máximo esperando o banco ao abrir

  /* ---------------- utilidades ---------------- */

  function canonical(value) {
    // Mesma forma que o JSON gravado no banco (campo undefined some).
    if (value === null || typeof value !== "object") {
      var primitive = JSON.stringify(value);
      return primitive === undefined ? "null" : primitive;
    }
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    var keys = Object.keys(value).filter(function (k) {
      return value[k] !== undefined;
    }).sort();
    return "{" + keys.map(function (k) {
      return JSON.stringify(k) + ":" + canonical(value[k]);
    }).join(",") + "}";
  }

  // SHA-256 calculado aqui mesmo, para o resumo ser igual em qualquer
  // aparelho/endereço (o crypto.subtle do navegador só existe em https e
  // mudaria o resumo conforme o endereço, causando sincronização à toa).
  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  function sha256HexSync(text) {
    var bytes = new TextEncoder().encode(text);
    var bitLen = bytes.length * 8;
    var paddedLen = (((bytes.length + 9 + 63) >> 6) << 6);
    var msg = new Uint8Array(paddedLen);
    msg.set(bytes);
    msg[bytes.length] = 0x80;
    var view = new DataView(msg.buffer);
    view.setUint32(paddedLen - 4, bitLen >>> 0);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 4294967296));
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
             0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Uint32Array(64);
    function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
    for (var block = 0; block < paddedLen; block += 64) {
      var i, t;
      for (i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4);
      for (i = 16; i < 64; i++) {
        var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3];
      var e = h[4], f = h[5], g = h[6], hh = h[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        var ch = (e & f) ^ (~e & g);
        var temp1 = (hh + S1 + ch + SHA256_K[t] + w[t]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var temp2 = (S0 + maj) >>> 0;
        hh = g; g = f; f = e;
        e = (d + temp1) >>> 0;
        d = c; c = b; b = a;
        a = (temp1 + temp2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
      h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
      h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
    }
    return h.map(function (x) { return x.toString(16).padStart(8, "0"); }).join("");
  }
  function sha256Hex(text) {
    return Promise.resolve(sha256HexSync(text));
  }

  // Forma do conteúdo usada para comparar versões (sem o hash e sem a data).
  // Os arquivos (fotos/capas) entram pelo resumo do conteúdo, para não
  // precisar reler megabytes a cada verificação.
  function coreForHash(payload) {
    var core = {};
    Object.keys(payload).forEach(function (k) {
      if (k !== "hash" && k !== "clientUpdatedAt") core[k] = payload[k];
    });
    if (core.blobs) {
      var blobs = {};
      Object.keys(core.blobs).forEach(function (key) {
        var b = core.blobs[key] || {};
        blobs[key] = { type: b.type || "", hash: b.hash || "", size: (b.data || "").length };
      });
      core.blobs = blobs;
    }
    return core;
  }

  function payloadHash(payload) {
    return sha256Hex(canonical(coreForHash(payload)));
  }

  function clone(obj) {
    return obj == null ? obj : JSON.parse(JSON.stringify(obj));
  }

  function sortRows(rows) {
    return rows.slice().sort(function (a, b) {
      var ka = typeof a.id === "number" ? a.id : String(a.area || "");
      var kb = typeof b.id === "number" ? b.id : String(b.area || "");
      if (ka < kb) return -1;
      if (ka > kb) return 1;
      return 0;
    });
  }

  /* ---------------- armazenamento local (cache) ---------------- */

  var idbPromise = null;
  function openIdb() {
    if (idbPromise) return idbPromise;
    idbPromise = new Promise(function (resolve) {
      try {
        if (typeof indexedDB === "undefined") return resolve(null);
        var req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
          if (!db.objectStoreNames.contains("blobs")) db.createObjectStore("blobs");
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { resolve(null); };
        req.onblocked = function () { resolve(null); };
      } catch (e) { resolve(null); }
    });
    return idbPromise;
  }

  function idbTx(store, mode, fn) {
    return openIdb().then(function (db) {
      if (!db) throw new Error("IndexedDB indisponível");
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(store, mode);
        var req = fn(tx.objectStore(store));
        if (req) {
          req.onsuccess = function () { resolve(req.result); };
          req.onerror = function () { reject(req.error || new Error("Erro local")); };
        } else {
          tx.oncomplete = function () { resolve(undefined); };
          tx.onerror = function () { reject(tx.error || new Error("Erro local")); };
        }
      });
    });
  }

  function readLocalState() {
    return idbTx("kv", "readonly", function (s) { return s.get(STATE_KEY); })
      .catch(function () { return null; })
      .then(function (state) {
        if (state && typeof state === "object") return state;
        try {
          var raw = window.localStorage.getItem(LS_STATE_KEY);
          if (raw) {
            var parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") return parsed;
          }
        } catch (e) { /* sem cache */ }
        return null;
      });
  }

  function writeLocalState(state) {
    return idbTx("kv", "readwrite", function (s) { return s.put(state, STATE_KEY); })
      .catch(function () {
        try { window.localStorage.setItem(LS_STATE_KEY, JSON.stringify(state)); } catch (e) { /* cheio */ }
      });
  }

  // Cache de arquivos já lidos: chave -> {type, data(base64), hash, size}
  var blobCache = {};

  function blobToBase64(blob) {
    return blob.arrayBuffer().then(function (buf) {
      var bytes = new Uint8Array(buf);
      var binary = "";
      var CHUNK = 0x8000;
      for (var i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
      }
      return btoa(binary);
    });
  }

  function base64ToBlob(data, type) {
    var binary = atob(data);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: type || "application/octet-stream" });
  }

  function rememberBlob(key, type, data) {
    return sha256Hex(data).then(function (hash) {
      blobCache[key] = { type: type || "", data: data, hash: hash, size: data.length };
      return blobCache[key];
    });
  }

  // Lê todos os arquivos guardados neste aparelho.
  function readLocalBlobs() {
    var result = {};
    return openIdb().then(function (db) {
      if (!db) return null;
      return Promise.all([
        idbTx("blobs", "readonly", function (s) { return s.getAllKeys(); }),
        idbTx("blobs", "readonly", function (s) { return s.getAll(); }),
      ]).catch(function () { return null; });
    }).then(function (pair) {
      var jobs = [];
      if (pair) {
        var keys = pair[0] || [], values = pair[1] || [];
        keys.forEach(function (key, i) {
          var blob = values[i];
          if (!(blob instanceof Blob)) return;
          var cached = blobCache[key];
          // A chave de um arquivo nunca muda de conteúdo (trocar a foto gera
          // chave nova), então mesmo tamanho = mesmo arquivo já lido.
          if (cached && cached.blobSize === blob.size && cached.type === (blob.type || "")) {
            result[key] = cached;
            return;
          }
          jobs.push(blobToBase64(blob).then(function (data) {
            return rememberBlob(key, blob.type || "", data).then(function (entry) {
              entry.blobSize = blob.size;
              result[key] = entry;
            });
          }).catch(function () { /* arquivo ilegível: ignora */ }));
        });
      }
      // Reserva em localStorage (data URLs), usada quando o IndexedDB falha.
      try {
        for (var i = 0; i < window.localStorage.length; i++) {
          var lsKey = window.localStorage.key(i);
          if (!lsKey || lsKey.indexOf(LS_BLOB_PREFIX) !== 0) continue;
          var key2 = lsKey.slice(LS_BLOB_PREFIX.length);
          if (result[key2] || blobCache[key2]) { result[key2] = result[key2] || blobCache[key2]; continue; }
          var raw = window.localStorage.getItem(lsKey) || "";
          var m = /^data:([^;]+);base64,(.*)$/.exec(raw);
          if (m) {
            (function (k, type, data) {
              jobs.push(rememberBlob(k, type, data).then(function (entry) { result[k] = entry; }));
            })(key2, m[1], m[2]);
          }
        }
      } catch (e) { /* sem localStorage */ }
      return Promise.all(jobs).then(function () { return result; });
    });
  }

  // Grava no cache local exatamente os arquivos informados.
  function writeLocalBlobs(blobs) {
    var keys = Object.keys(blobs);
    var jobs = keys.map(function (key) {
      var b = blobs[key];
      return rememberBlob(key, b.type, b.data).then(function (entry) {
        entry.blobSize = base64ToBlob(b.data, b.type).size;
      });
    });
    return Promise.all(jobs).then(function () {
      return openIdb().then(function (db) {
        if (!db) throw new Error("sem IndexedDB");
        return idbTx("blobs", "readonly", function (s) { return s.getAllKeys(); })
          .then(function (existing) {
            return new Promise(function (resolve, reject) {
              var tx = db.transaction("blobs", "readwrite");
              var store = tx.objectStore("blobs");
              (existing || []).forEach(function (k) {
                if (!blobs[k]) store.delete(k);
              });
              keys.forEach(function (k) {
                store.put(base64ToBlob(blobs[k].data, blobs[k].type), k);
              });
              tx.oncomplete = function () { resolve(); };
              tx.onerror = function () { reject(tx.error); };
            });
          });
      }).catch(function () {
        // Reserva: localStorage (pode não caber foto grande; tudo bem, o
        // banco online continua sendo a fonte principal).
        try {
          var toRemove = [];
          for (var i = 0; i < window.localStorage.length; i++) {
            var k = window.localStorage.key(i);
            if (k && k.indexOf(LS_BLOB_PREFIX) === 0 && !blobs[k.slice(LS_BLOB_PREFIX.length)]) {
              toRemove.push(k);
            }
          }
          toRemove.forEach(function (k) { window.localStorage.removeItem(k); });
          keys.forEach(function (k) {
            try {
              window.localStorage.setItem(LS_BLOB_PREFIX + k,
                "data:" + (blobs[k].type || "application/octet-stream") + ";base64," + blobs[k].data);
            } catch (e) { /* não coube */ }
          });
        } catch (e) { /* sem localStorage */ }
      });
    });
  }

  /* ---------------- meta de sincronização ---------------- */

  function readMeta() {
    try {
      var raw = window.localStorage.getItem(LS_META_KEY);
      if (raw) {
        var meta = JSON.parse(raw);
        if (meta && typeof meta === "object" && meta.hashes) return meta;
      }
    } catch (e) { /* primeira vez */ }
    return null;
  }

  function writeMeta(meta) {
    try { window.localStorage.setItem(LS_META_KEY, JSON.stringify(meta)); } catch (e) { /* ignora */ }
  }

  /* ---------------- dividir / juntar o estado ---------------- */

  function emptyState() {
    var state = { version: 1, counters: {}, profiles: [] };
    TABLES.forEach(function (t) { state[t] = []; });
    return state;
  }

  function normalizeState(state) {
    var s = state && typeof state === "object" ? state : emptyState();
    s.version = 1;
    if (!s.counters || typeof s.counters !== "object") s.counters = {};
    if (!Array.isArray(s.profiles)) s.profiles = [];
    TABLES.forEach(function (t) { if (!Array.isArray(s[t])) s[t] = []; });
    return s;
  }

  // Separa o estado local em: linha "index" + uma linha por perfil.
  function splitState(state, blobs) {
    var profiles = state.profiles.map(function (p) {
      return {
        id: p.id,
        name: p.name,
        avatarKey: p.avatarKey || null,
        createdAt: p.createdAt || 0,
        // Senha do perfil (só hash com salt + e-mail de recuperação, nunca
        // a senha em texto puro) — viaja junto para valer em todo aparelho.
        password: p.password || null,
        passwordChoice: p.passwordChoice || null,
        passwordUpdatedAt: p.passwordUpdatedAt || 0,
      };
    }).sort(function (a, b) { return a.id - b.id; });

    var index = {
      v: 1,
      kind: "index",
      profiles: profiles,
      counters: { profiles: (state.counters && state.counters.profiles) || (profiles.length + 1) },
    };

    var slices = {}; // profileId -> payload
    profiles.forEach(function (profile) {
      var tables = {};
      TABLES.forEach(function (t) {
        tables[t] = sortRows(state[t].filter(function (row) {
          return row && row.profileId === profile.id;
        }).map(clone));
      });
      // Arquivos deste perfil: os citados nas tabelas dele ou na foto dele.
      var haystack = JSON.stringify({ profile: profile, tables: tables });
      var sliceBlobs = {};
      Object.keys(blobs).forEach(function (key) {
        if (haystack.indexOf(JSON.stringify(key).slice(1, -1)) !== -1) {
          var b = blobs[key];
          sliceBlobs[key] = { type: b.type || "", data: b.data, hash: b.hash || "" };
        }
      });
      slices[profile.id] = {
        v: 1, kind: "profile", profileId: profile.id, tables: tables, blobs: sliceBlobs,
      };
    });

    return { index: index, slices: slices };
  }

  // Junta index + fatias dos perfis de volta num estado só.
  function joinState(index, slices, activeProfileId) {
    var state = emptyState();
    var profiles = (index.profiles || []).slice().sort(function (a, b) { return a.id - b.id; });
    var activeExists = profiles.some(function (p) { return p.id === activeProfileId; });
    state.profiles = profiles.map(function (p, i) {
      return {
        id: p.id, name: p.name, avatarKey: p.avatarKey || null,
        isActive: activeExists ? p.id === activeProfileId : i === 0,
        createdAt: p.createdAt || 0,
        password: p.password || null,
        passwordChoice: p.passwordChoice || null,
        passwordUpdatedAt: p.passwordUpdatedAt || 0,
      };
    });
    var blobs = {};
    profiles.forEach(function (p) {
      var slice = slices[p.id];
      if (!slice) return;
      TABLES.forEach(function (t) {
        var rows = (slice.tables && slice.tables[t]) || [];
        rows.forEach(function (row) { state[t].push(clone(row)); });
      });
      Object.keys(slice.blobs || {}).forEach(function (key) {
        blobs[key] = slice.blobs[key];
      });
    });
    // Contadores: o próximo id livre de cada tabela.
    TABLES.forEach(function (t) {
      var max = 0;
      state[t].forEach(function (row) {
        if (typeof row.id === "number" && row.id > max) max = row.id;
      });
      state.counters[t] = max + 1;
    });
    var maxProfile = profiles.reduce(function (m, p) { return Math.max(m, p.id); }, 0);
    state.counters.profiles = Math.max(
      (index.counters && index.counters.profiles) || 0, maxProfile + 1);
    return { state: state, blobs: blobs };
  }

  // Conflito no mesmo perfil (editado nos dois aparelhos ao mesmo tempo):
  // junta as linhas dos dois lados; em linha repetida, vale a deste aparelho.
  function mergeSlices(localSlice, remoteSlice) {
    var tables = {};
    TABLES.forEach(function (t) {
      var byKey = {};
      var order = [];
      function add(row, overwrite) {
        var key = typeof row.id === "number" ? "id:" + row.id
          : row.area ? "area:" + row.area
          : "json:" + canonical(row);
        if (!byKey[key]) { byKey[key] = row; order.push(key); }
        else if (overwrite) byKey[key] = row;
      }
      ((remoteSlice.tables && remoteSlice.tables[t]) || []).forEach(function (r) { add(clone(r), false); });
      ((localSlice.tables && localSlice.tables[t]) || []).forEach(function (r) { add(clone(r), true); });
      tables[t] = sortRows(order.map(function (k) { return byKey[k]; }));
    });
    var blobs = {};
    Object.keys(remoteSlice.blobs || {}).forEach(function (k) { blobs[k] = remoteSlice.blobs[k]; });
    Object.keys(localSlice.blobs || {}).forEach(function (k) { blobs[k] = localSlice.blobs[k]; });
    return {
      v: 1, kind: "profile", profileId: localSlice.profileId, tables: tables, blobs: blobs,
    };
  }

  function mergeIndexes(localIndex, remoteIndex) {
    var byId = {};
    (remoteIndex.profiles || []).forEach(function (p) { byId[p.id] = clone(p); });
    (localIndex.profiles || []).forEach(function (p) {
      var remote = byId[p.id];
      var merged = clone(p);
      // Senha do perfil: vale a alteração mais recente, venha de onde vier,
      // para um aparelho não desfazer a senha criada/trocada no outro.
      if (remote && (remote.passwordUpdatedAt || 0) > (p.passwordUpdatedAt || 0)) {
        merged.password = remote.password || null;
        merged.passwordChoice = remote.passwordChoice || null;
        merged.passwordUpdatedAt = remote.passwordUpdatedAt || 0;
      }
      byId[p.id] = merged;
    });
    var profiles = Object.keys(byId).map(function (k) { return byId[k]; })
      .sort(function (a, b) { return a.id - b.id; });
    return {
      v: 1, kind: "index", profiles: profiles,
      counters: {
        profiles: Math.max(
          (localIndex.counters && localIndex.counters.profiles) || 0,
          (remoteIndex.counters && remoteIndex.counters.profiles) || 0),
      },
    };
  }

  /* ---------------- banco online (Supabase REST) ---------------- */

  function apiHeaders(extra) {
    var headers = {
      apikey: SUPABASE_KEY,
      Authorization: "Bearer " + SUPABASE_KEY,
    };
    if (extra) Object.keys(extra).forEach(function (k) { headers[k] = extra[k]; });
    return headers;
  }

  function fetchWithTimeout(url, options, timeoutMs) {
    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = null;
    if (controller) {
      options = options || {};
      options.signal = controller.signal;
      timer = setTimeout(function () { controller.abort(); }, timeoutMs || 10000);
    }
    return fetch(url, options).then(function (res) {
      if (timer) clearTimeout(timer);
      return res;
    }, function (err) {
      if (timer) clearTimeout(timer);
      throw err;
    });
  }

  // Lista leve: só id + hash gravado, sem baixar fotos à toa.
  function fetchRemoteHashes() {
    // (%3A = ":" e %3E = ">", codificados para a consulta passar inteira)
    var url = TABLE_URL + "?select=id,updated_at,stored_hash%3Adata-%3E%3Ehash";
    return fetchWithTimeout(url, { headers: apiHeaders() }, 10000).then(function (res) {
      if (!res.ok) throw new Error("Supabase respondeu " + res.status);
      return res.json();
    });
  }

  function fetchRemoteRows(ids) {
    var url = TABLE_URL + "?select=id,data,updated_at";
    if (ids && ids.length) {
      url += "&id=in.(" + ids.map(function (id) {
        return encodeURIComponent('"' + id + '"');
      }).join(",") + ")";
    }
    return fetchWithTimeout(url, { headers: apiHeaders() }, 20000).then(function (res) {
      if (!res.ok) throw new Error("Supabase respondeu " + res.status);
      return res.json();
    });
  }

  function pushRows(rows) {
    // rows: [{id, payload}] — grava (insere ou atualiza) no banco.
    var now = new Date().toISOString();
    var jobs = rows.map(function (row) {
      return payloadHash(row.payload).then(function (hash) {
        var data = clone(row.payload);
        data.hash = hash;
        data.clientUpdatedAt = Date.now();
        return { id: row.id, data: data, updated_at: now, _hash: hash };
      });
    });
    return Promise.all(jobs).then(function (prepared) {
      var body = prepared.map(function (r) {
        return { id: r.id, data: r.data, updated_at: r.updated_at };
      });
      return fetchWithTimeout(TABLE_URL + "?on_conflict=id", {
        method: "POST",
        headers: apiHeaders({
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates,return=minimal",
        }),
        body: JSON.stringify(body),
      }, 30000).then(function (res) {
        if (!res.ok) {
          return res.text().then(function (text) {
            throw new Error("Não consegui salvar no banco (" + res.status + "): " + text.slice(0, 200));
          });
        }
        var hashes = {};
        prepared.forEach(function (r) { hashes[r.id] = r._hash; });
        return hashes;
      });
    });
  }

  /* ---------------- indicador de sincronização ---------------- */

  var statusEl = null;
  var statusState = "carregando";
  function setStatus(state, text) {
    statusState = state;
    if (!document.body) return;
    if (!statusEl) {
      statusEl = document.createElement("div");
      statusEl.setAttribute("aria-live", "polite");
      statusEl.style.cssText = [
        "position:fixed", "left:10px", "bottom:calc(10px + env(safe-area-inset-bottom, 0px))",
        "z-index:9999", "pointer-events:none",
        "font:600 11px/1.3 system-ui,-apple-system,sans-serif",
        "color:#111", "background:rgba(255,255,255,.92)",
        "border:1px solid rgba(17,17,17,.18)", "border-radius:999px",
        "padding:5px 10px", "box-shadow:0 4px 14px rgba(17,17,17,.14)",
        "display:flex", "align-items:center", "gap:6px",
        "max-width:min(78vw,340px)",
      ].join(";");
      document.body.appendChild(statusEl);
    }
    var dotColor = state === "ok" ? "#15803d"
      : state === "erro" || state === "offline" ? "#d92323"
      : "#d97706";
    statusEl.innerHTML = "";
    var dot = document.createElement("span");
    dot.style.cssText = "width:8px;height:8px;border-radius:50%;flex:none;background:" + dotColor;
    var label = document.createElement("span");
    label.textContent = text;
    statusEl.appendChild(dot);
    statusEl.appendChild(label);
  }

  /* ---------------- núcleo da sincronização ---------------- */

  var syncing = false;
  var pendingReload = false;
  var pushTimer = null;
  var appLoaded = false;

  function activeProfileIdOf(state) {
    if (!state || !state.profiles) return null;
    var active = state.profiles.find(function (p) { return p.isActive; }) || state.profiles[0];
    return active ? active.id : null;
  }

  function hashesOfSplit(split) {
    var jobs = [payloadHash(split.index).then(function (h) { return ["index", h]; })];
    Object.keys(split.slices).forEach(function (pid) {
      jobs.push(payloadHash(split.slices[pid]).then(function (h) {
        return ["profile-" + pid, h];
      }));
    });
    return Promise.all(jobs).then(function (pairs) {
      var hashes = {};
      pairs.forEach(function (pair) { hashes[pair[0]] = pair[1]; });
      return hashes;
    });
  }

  function ensureBlobHashes(payload) {
    // Garante o resumo de cada arquivo (para comparar versões).
    var jobs = Object.keys(payload.blobs || {}).map(function (key) {
      var b = payload.blobs[key];
      if (b.hash) return Promise.resolve();
      return sha256Hex(b.data || "").then(function (hash) { b.hash = hash; });
    });
    return Promise.all(jobs).then(function () { return payload; });
  }

  /*
   * Uma rodada completa de sincronização:
   * 1. lê o estado local (cache) e o banco online;
   * 2. decide, perfil por perfil, o que vale (quem alterou desde a última
   *    sincronização; se os dois alteraram o mesmo perfil, junta);
   * 3. envia o que mudou aqui e aplica aqui o que mudou lá.
   * Retorna true se o estado local mudou (precisa recarregar a tela).
   */
  function syncOnce(options) {
    options = options || {};
    if (syncing) return Promise.resolve(false);
    syncing = true;
    setStatus("sincronizando", "Sincronizando…");

    var meta = readMeta();
    var firstSync = !meta;
    var knownHashes = (meta && meta.hashes) || {};

    return Promise.all([readLocalState(), readLocalBlobs()])
      .then(function (pair) {
        var localState = pair[0] ? normalizeState(pair[0]) : null;
        var localBlobs = pair[1] || {};
        var activeId = activeProfileIdOf(localState);

        return fetchRemoteRows(null).then(function (remoteRows) {
          var remote = {}; // id -> payload
          remoteRows.forEach(function (row) {
            if (row && row.id && row.data && typeof row.data === "object") {
              remote[row.id] = row.data;
            }
          });

          var remoteIndex = remote["index"] || null;
          var localSplit = localState && localState.profiles.length
            ? splitState(localState, localBlobs) : null;

          // Banco vazio: o que estiver neste aparelho vira o começo.
          // Aparelho vazio: vale o banco.
          if (!remoteIndex && !localSplit) {
            // Nada em lugar nenhum: cria os perfis padrão e grava no banco.
            var fresh = emptyState();
            var now = Date.now();
            fresh.profiles = [
              { id: 1, name: "Edinaldo", avatarKey: null, isActive: true, createdAt: now },
              { id: 2, name: "Sofia", avatarKey: null, isActive: false, createdAt: now },
            ];
            fresh.counters.profiles = 3;
            localState = fresh;
            localSplit = splitState(fresh, {});
            activeId = 1;
          }

          var prepareJobs = [];
          Object.keys(remote).forEach(function (id) {
            if (remote[id].kind === "profile") prepareJobs.push(ensureBlobHashes(remote[id]));
          });
          if (localSplit) {
            Object.keys(localSplit.slices).forEach(function (pid) {
              prepareJobs.push(ensureBlobHashes(localSplit.slices[pid]));
            });
          }

          return Promise.all(prepareJobs).then(function () {
            var localHashesJob = localSplit ? hashesOfSplit(localSplit) : Promise.resolve({});
            var remoteHashesJob = Promise.all(Object.keys(remote).map(function (id) {
              return payloadHash(remote[id]).then(function (h) { return [id, h]; });
            })).then(function (pairs) {
              var hashes = {};
              pairs.forEach(function (p) { hashes[p[0]] = p[1]; });
              return hashes;
            });

            return Promise.all([localHashesJob, remoteHashesJob]).then(function (hashPair) {
              var localHashes = hashPair[0];
              var remoteHashes = hashPair[1];
              var toPush = [];
              var finalIndex;
              var finalSlices = {};

              /* ---- lista de perfis (index) ---- */
              var localIndex = localSplit ? localSplit.index : null;
              if (remoteIndex && (firstSync || !localIndex)) {
                // Primeira abertura desta versão (ou aparelho zerado):
                // vale o banco online.
                finalIndex = clone(remoteIndex);
              } else if (!remoteIndex) {
                finalIndex = clone(localIndex);
                toPush.push({ id: "index", payload: finalIndex });
              } else {
                var localIndexDirty = localHashes["index"] !== knownHashes["index"];
                var remoteIndexDirty = remoteHashes["index"] !== knownHashes["index"];
                if (localIndexDirty && remoteIndexDirty &&
                    localHashes["index"] !== remoteHashes["index"]) {
                  finalIndex = mergeIndexes(localIndex, remoteIndex);
                  toPush.push({ id: "index", payload: finalIndex });
                } else if (localIndexDirty && !remoteIndexDirty) {
                  finalIndex = clone(localIndex);
                  toPush.push({ id: "index", payload: finalIndex });
                } else {
                  finalIndex = clone(remoteIndex);
                }
              }

              var finalProfileIds = (finalIndex.profiles || []).map(function (p) { return p.id; });
              var localProfileIds = localIndex
                ? localIndex.profiles.map(function (p) { return p.id; }) : [];
              var knownProfileIds = (meta && meta.profileIds) || [];

              /* ---- cada perfil ---- */
              finalProfileIds.forEach(function (pid) {
                var rowId = "profile-" + pid;
                var localSlice = localSplit ? localSplit.slices[pid] : null;
                var remoteSlice = remote[rowId] && !remote[rowId].deleted
                  ? remote[rowId] : null;

                if (remoteSlice && (firstSync || !localSlice)) {
                  finalSlices[pid] = clone(remoteSlice);
                } else if (!remoteSlice) {
                  if (localSlice) {
                    finalSlices[pid] = clone(localSlice);
                    toPush.push({ id: rowId, payload: finalSlices[pid] });
                  } else {
                    var empty = { v: 1, kind: "profile", profileId: pid, tables: {}, blobs: {} };
                    TABLES.forEach(function (t) { empty.tables[t] = []; });
                    finalSlices[pid] = empty;
                    toPush.push({ id: rowId, payload: empty });
                  }
                } else {
                  var localDirty = localHashes[rowId] !== knownHashes[rowId];
                  var remoteDirty = remoteHashes[rowId] !== knownHashes[rowId];
                  if (localDirty && remoteDirty && localHashes[rowId] !== remoteHashes[rowId]) {
                    finalSlices[pid] = mergeSlices(localSlice, remoteSlice);
                    toPush.push({ id: rowId, payload: finalSlices[pid] });
                  } else if (localDirty && !remoteDirty) {
                    finalSlices[pid] = clone(localSlice);
                    toPush.push({ id: rowId, payload: finalSlices[pid] });
                  } else {
                    finalSlices[pid] = clone(remoteSlice);
                  }
                }
              });

              /* ---- perfil excluído neste aparelho: avisa o banco ---- */
              if (!firstSync) {
                knownProfileIds.forEach(function (pid) {
                  if (finalProfileIds.indexOf(pid) === -1 &&
                      localProfileIds.indexOf(pid) === -1 &&
                      remote["profile-" + pid] && !remote["profile-" + pid].deleted) {
                    var tombstone = {
                      v: 1, kind: "profile", profileId: pid,
                      deleted: true, tables: {}, blobs: {},
                    };
                    TABLES.forEach(function (t) { tombstone.tables[t] = []; });
                    toPush.push({ id: "profile-" + pid, payload: tombstone });
                  }
                });
              }

              var joined = joinState(finalIndex, finalSlices, activeId);

              // O estado local mudou em relação ao que estava no cache?
              var finalSplit = splitState(joined.state, joined.blobs);
              return hashesOfSplit(finalSplit).then(function (finalHashes) {
                // Linha no banco com resumo gravado diferente do conteúdo
                // (gravada por versão antiga, por exemplo): regrava a mesma
                // linha com o resumo certo, para a verificação leve não
                // ficar chamando sincronização completa à toa.
                var finalPayloads = { index: finalIndex };
                finalProfileIds.forEach(function (pid) {
                  finalPayloads["profile-" + pid] = finalSlices[pid];
                });
                Object.keys(finalHashes).forEach(function (id) {
                  if (remote[id] && remote[id].hash !== finalHashes[id] &&
                      remoteHashes[id] === finalHashes[id] &&
                      !toPush.some(function (r) { return r.id === id; })) {
                    toPush.push({ id: id, payload: finalPayloads[id] });
                  }
                });

                var localChanged = !localState ||
                  finalProfileIds.length !== localProfileIds.length ||
                  Object.keys(finalHashes).some(function (id) {
                    return finalHashes[id] !== localHashes[id];
                  });

                var applyLocal = localChanged
                  ? writeLocalState(joined.state).then(function () {
                      return writeLocalBlobs(joined.blobs);
                    })
                  : Promise.resolve();

                return applyLocal.then(function () {
                  var pushJob = toPush.length
                    ? pushRows(toPush)
                    : Promise.resolve({});
                  return pushJob.then(function (pushedHashes) {
                    // Nova referência: o que ficou valendo dos dois lados.
                    var newHashes = {};
                    Object.keys(finalHashes).forEach(function (id) {
                      newHashes[id] = finalHashes[id];
                    });
                    Object.keys(pushedHashes).forEach(function (id) {
                      // Linha de perfil excluído não entra no estado final,
                      // mas guardamos o hash para não reenviar à toa.
                      if (!newHashes[id]) newHashes[id] = pushedHashes[id];
                    });
                    Object.keys(remoteHashes).forEach(function (id) {
                      // Linhas que não fazem parte do estado final (perfil
                      // excluído, por exemplo): guarda o hash para a
                      // verificação leve não ficar chamando à toa.
                      if (!newHashes[id]) newHashes[id] = remoteHashes[id];
                    });
                    writeMeta({
                      hashes: newHashes,
                      profileIds: finalProfileIds,
                      lastSyncAt: Date.now(),
                    });
                    setStatus("ok", "Sincronizado");
                    return localChanged;
                  });
                });
              });
            });
          });
        });
      })
      .then(function (localChanged) {
        syncing = false;
        return localChanged;
      }, function (err) {
        syncing = false;
        var offline = typeof navigator !== "undefined" && navigator.onLine === false;
        setStatus(offline ? "offline" : "erro",
          offline
            ? "Sem internet — salvo neste aparelho, envia quando voltar"
            : "Não consegui sincronizar agora — salvo neste aparelho");
        if (options.rethrow) throw err;
        return false;
      });
  }

  function userIsEditing() {
    var el = document.activeElement;
    if (el) {
      var tag = (el.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable) {
        return true;
      }
    }
    return !!document.querySelector('[role="dialog"]');
  }

  function maybeReload() {
    if (!pendingReload || !appLoaded) return;
    if (userIsEditing()) return; // espera terminar de digitar
    pendingReload = false;
    window.location.reload();
  }

  function schedulePushCheck() {
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      pushTimer = null;
      syncOnce().then(function (changed) {
        if (changed) { pendingReload = true; maybeReload(); }
      });
    }, PUSH_DEBOUNCE_MS);
  }

  // Verificação leve e frequente: algo mudou neste aparelho?
  var lastLocalFingerprint = null;
  function checkLocal() {
    maybeReload();
    return Promise.all([readLocalState(), readLocalBlobs()]).then(function (pair) {
      var state = pair[0] ? normalizeState(pair[0]) : null;
      if (!state || !state.profiles.length) return;
      var split = splitState(state, pair[1] || {});
      return hashesOfSplit(split).then(function (hashes) {
        var fingerprint = canonical(hashes);
        if (lastLocalFingerprint === null) {
          lastLocalFingerprint = fingerprint;
          return;
        }
        if (fingerprint !== lastLocalFingerprint) {
          lastLocalFingerprint = fingerprint;
          schedulePushCheck();
        }
      });
    }).catch(function () { /* tenta de novo no próximo ciclo */ });
  }

  // Verificação leve do banco: algo mudou no outro aparelho?
  function checkRemote() {
    if (document.hidden || syncing) return Promise.resolve();
    var meta = readMeta();
    if (!meta) return syncOnce().then(function (changed) {
      if (changed) { pendingReload = true; maybeReload(); }
    });
    return fetchRemoteHashes().then(function (rows) {
      var remoteChanged = rows.some(function (row) {
        // stored_hash pode faltar em linha gravada por fora; nesse caso,
        // faz a rodada completa para conferir.
        return !row.stored_hash || meta.hashes[row.id] !== row.stored_hash;
      });
      var missingRow = Object.keys(meta.hashes).some(function (id) {
        return !rows.some(function (row) { return row.id === id; });
      });
      if (remoteChanged || missingRow) {
        return syncOnce().then(function (changed) {
          if (changed) { pendingReload = true; maybeReload(); }
          lastLocalFingerprint = null; // relê a referência local
        });
      }
      if (statusState !== "ok") setStatus("ok", "Sincronizado");
      return null;
    }).catch(function () {
      var offline = typeof navigator !== "undefined" && navigator.onLine === false;
      setStatus(offline ? "offline" : "erro",
        offline
          ? "Sem internet — salvo neste aparelho, envia quando voltar"
          : "Não consegui sincronizar agora — salvo neste aparelho");
    });
  }

  /* ---------------- abertura do site ---------------- */

  function loadApp() {
    if (appLoaded) return;
    appLoaded = true;
    var script = document.createElement("script");
    var current = document.querySelector('script[src$="sync.js"]');
    script.src = current
      ? current.getAttribute("src").replace(/sync\.js.*$/, "app.js")
      : "js/app.js";
    document.body.appendChild(script);
  }

  function startLoops() {
    setInterval(checkLocal, LOCAL_CHECK_MS);
    setInterval(checkRemote, REMOTE_CHECK_MS);
    window.addEventListener("online", function () {
      syncOnce().then(function (changed) {
        if (changed) { pendingReload = true; maybeReload(); }
        lastLocalFingerprint = null;
      });
    });
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) {
        checkRemote();
        checkLocal();
      }
    });
    window.addEventListener("beforeunload", function () {
      // Última tentativa de enviar o que mudou (sem travar o fechamento).
      checkLocal();
    });
  }

  function boot() {
    setStatus("carregando", "Carregando suas informações…");
    var bootSync = syncOnce();
    var timeout = new Promise(function (resolve) {
      setTimeout(resolve, BOOT_TIMEOUT_MS);
    });
    Promise.race([bootSync, timeout]).then(function () {
      loadApp();
      startLoops();
      // Se a sincronização da abertura demorou e terminou depois da tela
      // abrir trazendo novidade, atualiza a tela.
      bootSync.then(function (changed) {
        lastLocalFingerprint = null;
        if (changed && appLoaded) { pendingReload = true; maybeReload(); }
      });
    });
  }

  // Para teste e diagnóstico no console do navegador.
  window.__siteSync = {
    syncNow: function () { return syncOnce({ rethrow: true }); },
    checkRemote: checkRemote,
    status: function () { return statusState; },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();

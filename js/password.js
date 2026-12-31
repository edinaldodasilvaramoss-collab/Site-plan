/*
 * Senha do perfil — camada sobre o site publicado.
 *
 * - Intercepta o toque num perfil ("Entrar como ..." / "Abrir perfil de ...")
 *   e pede a senha antes de deixar o app abrir o perfil.
 * - A senha nunca é guardada em texto puro: no perfil sincronizado ficam só
 *   tipo, salt, hash SHA-256 (salt + tipo + segredo), e-mail de recuperação
 *   e data da alteração. Como esses campos viajam no "index" sincronizado
 *   (ver sync.js), a senha definida num aparelho vale no outro.
 * - "Esqueci minha senha" usa o link mágico do Supabase Auth
 *   (POST /auth/v1/otp com redirect_to de volta para o site). Ao voltar
 *   pelo link, a sessão vem no fragmento da URL; conferimos o e-mail
 *   autenticado (GET /auth/v1/user) contra o e-mail de recuperação dos
 *   perfis e só então liberamos criar a senha nova. Os tokens são
 *   apagados da URL assim que a página abre.
 * - Visual das telas de senha: só preto, branco e cinza, com a foto real
 *   do perfil junto do nome.
 */
(function () {
  "use strict";

  var DB_NAME = "site-edinaldo";
  var STATE_KEY = "db-v1";
  var LS_STATE_KEY = "site-edinaldo:db-v1";
  var LS_BLOB_PREFIX = "site-edinaldo:blob:";
  var LS_RECOVERY_KEY = "site-edinaldo:password-recovery";
  var SS_UNLOCKED_KEY = "site-edinaldo:password-unlocked";
  var RECOVERY_REDIRECT = "https://privatplan.netlify.app";

  /* ---------- estado local (mesmo cache que o app e o sync usam) ---------- */

  function idbTx(store, mode, fn) {
    return new Promise(function (resolve, reject) {
      var req;
      try { req = indexedDB.open(DB_NAME, 1); } catch (e) { return reject(e); }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
        if (!db.objectStoreNames.contains("blobs")) db.createObjectStore("blobs");
      };
      req.onerror = function () { reject(req.error); };
      req.onsuccess = function () {
        var db = req.result;
        var tx = db.transaction(store, mode);
        var r = fn(tx.objectStore(store));
        if (r) {
          r.onsuccess = function () { resolve(r.result); };
          r.onerror = function () { reject(r.error); };
        } else {
          tx.oncomplete = function () { resolve(undefined); };
          tx.onerror = function () { reject(tx.error); };
        }
      };
    });
  }

  function readState() {
    return idbTx("kv", "readonly", function (s) { return s.get(STATE_KEY); })
      .catch(function () { return null; })
      .then(function (state) {
        if (state && typeof state === "object") return state;
        try {
          var raw = localStorage.getItem(LS_STATE_KEY);
          if (raw) return JSON.parse(raw);
        } catch (e) { /* sem cache */ }
        return null;
      });
  }

  function writeState(state) {
    // Grava no IndexedDB (onde o app lê) e espelha no localStorage.
    return idbTx("kv", "readwrite", function (s) { return s.put(state, STATE_KEY); })
      .catch(function () { /* tenta o espelho abaixo */ })
      .then(function () {
        try { localStorage.setItem(LS_STATE_KEY, JSON.stringify(state)); } catch (e) { /* cheio */ }
      });
  }

  function avatarUrl(profile) {
    if (!profile || !profile.avatarKey) return Promise.resolve(null);
    return idbTx("blobs", "readonly", function (s) { return s.get(profile.avatarKey); })
      .then(function (blob) {
        if (blob instanceof Blob) return URL.createObjectURL(blob);
        throw new Error("sem blob");
      })
      .catch(function () {
        try {
          var raw = localStorage.getItem(LS_BLOB_PREFIX + profile.avatarKey);
          if (raw && raw.indexOf("data:") === 0) return raw;
        } catch (e) { /* ignora */ }
        return null;
      });
  }

  /* ---------- hash da senha (salt por perfil, nunca texto puro) ---------- */

  function sha256Hex(text) {
    var bytes = new TextEncoder().encode(text);
    if (window.crypto && crypto.subtle) {
      return crypto.subtle.digest("SHA-256", bytes).then(function (buf) {
        return Array.from(new Uint8Array(buf))
          .map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
      });
    }
    return Promise.reject(new Error("crypto indisponível"));
  }

  function randomSalt() {
    var arr = new Uint8Array(16);
    crypto.getRandomValues(arr);
    return Array.from(arr).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
  }

  function hashSecret(salt, type, secret) {
    return sha256Hex(salt + ":" + type + ":" + secret);
  }

  /* ---------- Supabase Auth (link por e-mail) ---------- */

  var configPromise = null;
  function supabaseConfig() {
    // Reaproveita a URL/chave pública que o sync.js já carrega na página.
    if (!configPromise) {
      configPromise = fetch("js/sync.js").then(function (r) { return r.text(); }).then(function (text) {
        var url = /SUPABASE_URL\s*=\s*"([^"]+)"/.exec(text);
        var key = /SUPABASE_KEY\s*=\s*"([^"]+)"/.exec(text);
        if (!url || !key) throw new Error("configuração não encontrada");
        return { url: url[1], key: key[1] };
      }).catch(function (err) { configPromise = null; throw err; });
    }
    return configPromise;
  }

  function fetchWithTimeout(url, options, timeoutMs) {
    options = options || {};
    if (typeof AbortController === "undefined") return fetch(url, options);
    var controller = new AbortController();
    options.signal = controller.signal;
    var timer = setTimeout(function () { controller.abort(); }, timeoutMs || 8000);
    return fetch(url, options).then(function (res) {
      clearTimeout(timer);
      return res;
    }, function (err) {
      clearTimeout(timer);
      throw err;
    });
  }

  /* Index ATUAL no banco online. É ele que manda na hora de entrar num
   * perfil: o cache local de outro aparelho pode ser de antes de a senha
   * existir (foi assim que um perfil com senha abriu sem pedir nada). */
  function fetchRemoteProfiles() {
    return supabaseConfig().then(function (cfg) {
      var url = cfg.url + "/rest/v1/app_state?id=eq.index&select=data";
      return fetchWithTimeout(url, {
        headers: {
          "apikey": cfg.key,
          "Authorization": "Bearer " + cfg.key,
          "Accept": "application/json",
        },
        cache: "no-store",
      }, 8000);
    }).then(function (res) {
      if (!res.ok) throw new Error("Supabase respondeu " + res.status);
      return res.json();
    }).then(function (rows) {
      var data = rows && rows[0] && rows[0].data;
      if (!data || !Array.isArray(data.profiles)) {
        throw new Error("index online não encontrado");
      }
      return data.profiles;
    });
  }

  /* Junta os campos de senha do index online no estado local (vale a
   * alteração mais recente, como no mergeIndexes do sync.js) e grava de
   * volta se algo mudou, para as próximas leituras já virem certas. */
  function mergeRemotePasswordFields(state, remoteProfiles) {
    if (!state || !Array.isArray(state.profiles)) return false;
    var changed = false;
    remoteProfiles.forEach(function (remote) {
      var local = state.profiles.find(function (p) { return p.id === remote.id; });
      if (!local) return;
      var remoteAt = remote.passwordUpdatedAt || 0;
      var localAt = local.passwordUpdatedAt || 0;
      if (remoteAt > localAt ||
          (remoteAt === localAt && remote.password && !local.password)) {
        local.password = remote.password || null;
        local.passwordChoice = remote.passwordChoice || null;
        local.passwordUpdatedAt = remoteAt;
        changed = true;
      }
    });
    return changed;
  }

  /* Confere a senha do perfil no banco online e devolve o perfil já
   * atualizado. Rejeita se não der para conferir (sem internet/timeout). */
  function refreshProfileOnline(profileId) {
    return Promise.all([readState(), fetchRemoteProfiles()]).then(function (parts) {
      var state = parts[0];
      var remoteProfiles = parts[1];
      var remote = remoteProfiles.find(function (p) { return p.id === profileId; }) || null;
      if (state && Array.isArray(state.profiles)) {
        var changed = mergeRemotePasswordFields(state, remoteProfiles);
        var local = state.profiles.find(function (p) { return p.id === profileId; }) || null;
        var finish = function () { return local || remote; };
        return changed ? writeState(state).then(finish, finish) : finish();
      }
      return remote;
    });
  }

  function authPost(path, body) {
    return supabaseConfig().then(function (cfg) {
      return fetch(cfg.url + path, {
        method: "POST",
        headers: {
          "apikey": cfg.key,
          "Authorization": "Bearer " + cfg.key,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      }).then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (e) { /* texto puro */ }
          if (!res.ok) {
            var msg = (data && (data.msg || data.message || data.error_description || data.error)) || "";
            throw new Error(msg || ("HTTP " + res.status));
          }
          return data;
        });
      });
    });
  }

  function sendEmailLink(email) {
    return authPost(
      "/auth/v1/otp?redirect_to=" + encodeURIComponent(RECOVERY_REDIRECT),
      { email: email, create_user: true });
  }

  // Quem é o dono da sessão que voltou pelo link do e-mail?
  function fetchAuthUser(accessToken) {
    return supabaseConfig().then(function (cfg) {
      return fetch(cfg.url + "/auth/v1/user", {
        headers: {
          "apikey": cfg.key,
          "Authorization": "Bearer " + accessToken,
        },
      }).then(function (res) {
        return res.text().then(function (text) {
          var data = null;
          try { data = text ? JSON.parse(text) : null; } catch (e) { /* texto puro */ }
          if (!res.ok || !data || !data.email) {
            throw new Error("sessão do link inválida");
          }
          return data;
        });
      });
    });
  }

  /* Perfil que pediu a recuperação neste aparelho (se houver). O link
   * também funciona em outro aparelho: lá, o perfil é identificado pelo
   * e-mail de recuperação autenticado. */
  function savePendingRecovery(profile) {
    try {
      localStorage.setItem(LS_RECOVERY_KEY, JSON.stringify({
        profileId: profile.id,
        profileName: profile.name,
        email: profile.password ? profile.password.email : "",
        requestedAt: Date.now(),
      }));
    } catch (e) { /* sem localStorage, o e-mail identifica o perfil */ }
  }

  function readPendingRecovery() {
    try {
      var raw = localStorage.getItem(LS_RECOVERY_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function clearPendingRecovery() {
    try { localStorage.removeItem(LS_RECOVERY_KEY); } catch (e) { /* ignora */ }
  }

  /* ---------- utilidades de tela ---------- */

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function maskEmail(email) {
    var parts = String(email || "").split("@");
    if (parts.length !== 2) return email || "";
    var name = parts[0];
    var shown = name.length <= 2 ? name.charAt(0) : name.slice(0, 2);
    return shown + "•••@" + parts[1];
  }

  var overlay = null;
  function closeOverlay() {
    if (overlay) { overlay.remove(); overlay = null; }
    refreshSettingsButton();
  }

  function openSheet(profile, avatar, title, sub) {
    closeOverlay();
    overlay = document.createElement("div");
    overlay.className = "pw-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", title);
    var initial = esc((profile.name || "?").trim().charAt(0).toUpperCase() || "?");
    overlay.innerHTML =
      '<div class="pw-sheet">' +
        '<div class="pw-top">' +
          '<p class="pw-brand">Meu espaço<span>tudo num lugar só</span></p>' +
          '<button type="button" class="pw-back" data-pw="back">Voltar</button>' +
        "</div>" +
        '<div class="pw-profile">' +
          '<div class="pw-avatar">' + (avatar ? '<img alt="" src="' + avatar + '">' : initial) + "</div>" +
          '<p class="pw-name">' + esc(profile.name) + "</p>" +
        "</div>" +
        '<h2 class="pw-title">' + esc(title) + "</h2>" +
        (sub ? '<p class="pw-sub">' + esc(sub) + "</p>" : "") +
        '<div class="pw-body"></div>' +
      "</div>";
    document.body.appendChild(overlay);
    return overlay.querySelector(".pw-body");
  }

  function errorBox(body, message) {
    var old = body.querySelector(".pw-error");
    if (old) old.remove();
    if (!message) return;
    var box = document.createElement("div");
    box.className = "pw-error";
    box.setAttribute("role", "alert");
    box.innerHTML = "<b>!</b><span>" + esc(message) + "</span>";
    body.insertBefore(box, body.firstChild);
    box.scrollIntoView({ block: "nearest" });
  }

  /* ---------- controles de segredo (desenho / PIN / senha) ---------- */

  // Chama onSecret(segredo) quando a pessoa confirma; devolve elemento.
  function secretControl(type, opts) {
    opts = opts || {};
    var wrap = document.createElement("div");
    wrap.style.display = "flex";
    wrap.style.flexDirection = "column";
    wrap.style.gap = "14px";

    if (type === "pattern") {
      var seq = [];
      var drawing = false;
      var pad = document.createElement("div");
      pad.className = "pw-pattern";
      pad.setAttribute("aria-label", "Desenhe ligando pelo menos 4 pontos");
      var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 280 280");
      var line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
      line.setAttribute("fill", "none");
      line.setAttribute("stroke", "#111");
      line.setAttribute("stroke-width", "5");
      line.setAttribute("stroke-linecap", "round");
      line.setAttribute("stroke-linejoin", "round");
      svg.appendChild(line);
      pad.appendChild(svg);
      var dots = [];
      for (var i = 0; i < 9; i++) {
        (function (idx) {
          var d = document.createElement("button");
          d.type = "button";
          d.className = "pw-dot";
          d.style.left = (20 + (idx % 3) * 30) + "%";
          d.style.top = (20 + Math.floor(idx / 3) * 30) + "%";
          d.setAttribute("aria-label", "Ponto " + (idx + 1));
          d.innerHTML = "<i></i>";
          pad.appendChild(d);
          dots.push(d);
        })(i);
      }
      function center(idx) {
        return [56 + (idx % 3) * 84, 56 + Math.floor(idx / 3) * 84];
      }
      function redraw() {
        line.setAttribute("points", seq.map(function (idx) { return center(idx).join(","); }).join(" "));
        dots.forEach(function (d, idx) { d.classList.toggle("on", seq.indexOf(idx) !== -1); });
        if (opts.onChange) opts.onChange(seq.join("-"));
      }
      function hit(clientX, clientY) {
        var rect = pad.getBoundingClientRect();
        var x = (clientX - rect.left) / rect.width;
        var y = (clientY - rect.top) / rect.height;
        for (var idx = 0; idx < 9; idx++) {
          var cx = 0.2 + (idx % 3) * 0.3;
          var cy = 0.2 + Math.floor(idx / 3) * 0.3;
          if (Math.hypot(x - cx, y - cy) < 0.13 && seq.indexOf(idx) === -1) {
            seq.push(idx);
            redraw();
            return;
          }
        }
      }
      pad.addEventListener("pointerdown", function (ev) {
        ev.preventDefault();
        drawing = true;
        seq = [];
        redraw();
        pad.setPointerCapture(ev.pointerId);
        hit(ev.clientX, ev.clientY);
      });
      pad.addEventListener("pointermove", function (ev) {
        if (drawing) hit(ev.clientX, ev.clientY);
      });
      function endDraw() {
        if (!drawing) return;
        drawing = false;
        if (opts.onDone) opts.onDone(seq.join("-"));
      }
      pad.addEventListener("pointerup", endDraw);
      pad.addEventListener("pointercancel", endDraw);
      wrap.appendChild(pad);
      var hint = document.createElement("p");
      hint.className = "pw-sub";
      hint.textContent = "Ligue pelo menos 4 pontos com o dedo.";
      wrap.appendChild(hint);
      wrap._getSecret = function () { return seq.join("-"); };
      wrap._reset = function () { seq = []; redraw(); };
    } else if (type === "pin") {
      var pin = "";
      var dotsRow = document.createElement("div");
      dotsRow.className = "pw-dots";
      var padEl = document.createElement("div");
      padEl.className = "pw-pad";
      function redrawPin() {
        dotsRow.innerHTML = "";
        var total = Math.max(4, pin.length);
        for (var i = 0; i < total; i++) {
          var dot = document.createElement("i");
          if (i < pin.length) dot.className = "on";
          dotsRow.appendChild(dot);
        }
        if (opts.onChange) opts.onChange(pin);
      }
      ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"].forEach(function (k) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = "pw-key" + (k === "" ? " ghost" : "");
        b.textContent = k;
        if (k === "") { b.disabled = true; b.setAttribute("aria-hidden", "true"); }
        b.addEventListener("click", function () {
          if (k === "⌫") pin = pin.slice(0, -1);
          else if (k && pin.length < 8) pin += k;
          redrawPin();
        });
        padEl.appendChild(b);
      });
      var hint2 = document.createElement("p");
      hint2.className = "pw-sub";
      hint2.textContent = "PIN de 4 a 8 números.";
      wrap.appendChild(dotsRow);
      wrap.appendChild(padEl);
      wrap.appendChild(hint2);
      redrawPin();
      wrap._getSecret = function () { return pin; };
      wrap._reset = function () { pin = ""; redrawPin(); };
    } else {
      var wrapInput = document.createElement("div");
      wrapInput.className = "pw-inputwrap";
      var input = document.createElement("input");
      input.className = "pw-input";
      input.type = "password";
      input.autocomplete = opts.autocomplete || "current-password";
      input.placeholder = opts.placeholder || "Sua senha";
      input.setAttribute("aria-label", opts.placeholder || "Sua senha");
      var show = document.createElement("button");
      show.type = "button";
      show.className = "pw-show";
      show.textContent = "Mostrar";
      show.addEventListener("click", function () {
        var showing = input.type === "text";
        input.type = showing ? "password" : "text";
        show.textContent = showing ? "Mostrar" : "Ocultar";
        input.focus();
      });
      input.addEventListener("input", function () {
        if (opts.onChange) opts.onChange(input.value);
      });
      input.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" && opts.onEnter) opts.onEnter();
      });
      wrapInput.appendChild(input);
      wrapInput.appendChild(show);
      wrap.appendChild(wrapInput);
      var hint3 = document.createElement("p");
      hint3.className = "pw-sub";
      hint3.textContent = "Letras e números, pelo menos 4 caracteres.";
      wrap.appendChild(hint3);
      wrap._getSecret = function () { return input.value; };
      wrap._reset = function () { input.value = ""; };
      wrap._focus = function () { input.focus(); };
    }
    return wrap;
  }

  function validSecret(type, secret) {
    if (type === "pattern") return secret.split("-").filter(Boolean).length >= 4;
    if (type === "pin") return /^[0-9]{4,8}$/.test(secret);
    return secret.length >= 4;
  }

  function typeLabel(type) {
    return type === "pattern" ? "desenho" : type === "pin" ? "PIN" : "senha";
  }

  /* ---------- gravar / remover a senha no perfil sincronizado ---------- */

  function saveProfilePassword(profileId, password, choice) {
    return readState().then(function (state) {
      if (!state || !Array.isArray(state.profiles)) throw new Error("estado não encontrado");
      var profile = state.profiles.find(function (p) { return p.id === profileId; });
      if (!profile) throw new Error("perfil não encontrado");
      profile.password = password;
      profile.passwordChoice = choice;
      profile.passwordUpdatedAt = Date.now();
      return writeState(state).then(function () {
        markUnlocked(profileId);
        // Pede ao sync para enviar já (ele também percebe sozinho em segundos).
        if (window.__siteSync && window.__siteSync.syncNow) {
          window.__siteSync.syncNow().catch(function () { /* envia no próximo ciclo */ });
        }
        return profile;
      });
    });
  }

  function freshProfile(profileId) {
    return readState().then(function (state) {
      if (!state || !Array.isArray(state.profiles)) return null;
      return state.profiles.find(function (p) { return p.id === profileId; }) || null;
    });
  }

  /* Perfis já liberados NESTA sessão do navegador. Se o site reabrir já
   * dentro de um perfil com senha (sem passar pela tela de perfis), a
   * senha é pedida de novo em vez de entrar direto. */
  function unlockedIds() {
    try {
      var raw = sessionStorage.getItem(SS_UNLOCKED_KEY);
      var ids = raw ? JSON.parse(raw) : [];
      return Array.isArray(ids) ? ids : [];
    } catch (e) { return []; }
  }

  function markUnlocked(profileId) {
    try {
      var ids = unlockedIds();
      if (ids.indexOf(profileId) === -1) ids.push(profileId);
      sessionStorage.setItem(SS_UNLOCKED_KEY, JSON.stringify(ids));
    } catch (e) { /* sem sessionStorage, pede a senha ao reabrir */ }
  }

  function isUnlocked(profileId) {
    return unlockedIds().indexOf(profileId) !== -1;
  }

  /* ---------- fluxo: criar senha (com e-mail e tipo) ---------- */

  // onSaved() depois de gravar; onBack() no botão Voltar.
  function createPasswordFlow(profile, avatar, opts) {
    opts = opts || {};
    var body = openSheet(profile, avatar,
      opts.title || "Criar senha do perfil",
      "A senha vale em qualquer aparelho. Se esquecer, um link chega no e-mail de recuperação para criar uma senha nova.");
    overlay.querySelector('[data-pw="back"]').addEventListener("click", function () {
      if (opts.onBack) opts.onBack(); else closeOverlay();
    });

    var type = (profile.password && profile.password.type) || "pattern";
    var step = 1; // 1 = e-mail + tipo + segredo; 2 = confirmar segredo
    var email = (profile.password && profile.password.email) || opts.email || "";
    var firstSecret = "";

    function render() {
      body.innerHTML = "";
      if (step === 1) {
        var emailLabel = document.createElement("label");
        emailLabel.className = "pw-label";
        emailLabel.textContent = "E-mail de recuperação";
        var emailInput = document.createElement("input");
        emailInput.className = "pw-input";
        emailInput.type = "email";
        emailInput.autocomplete = "email";
        emailInput.placeholder = "voce@exemplo.com";
        emailInput.value = email;
        body.appendChild(emailLabel);
        body.appendChild(emailInput);

        var typeLabelEl = document.createElement("p");
        typeLabelEl.className = "pw-label";
        typeLabelEl.textContent = "Tipo de senha";
        body.appendChild(typeLabelEl);

        var types = document.createElement("div");
        types.className = "pw-types";
        [
          ["pattern", "⠿", "Desenho", "ligar os pontos 3×3"],
          ["pin", "123", "PIN", "só números"],
          ["password", "Aa1", "Senha normal", "letras e números"],
        ].forEach(function (item) {
          var b = document.createElement("button");
          b.type = "button";
          b.className = "pw-type";
          b.setAttribute("aria-pressed", type === item[0] ? "true" : "false");
          b.innerHTML = '<span class="pw-typeicon">' + item[1] + "</span>" + item[2] +
            "<small>" + item[3] + "</small>";
          b.addEventListener("click", function () {
            type = item[0];
            email = emailInput.value;
            render();
          });
          types.appendChild(b);
        });
        body.appendChild(types);

        var control = secretControl(type, { autocomplete: "new-password", placeholder: "Crie sua senha" });
        body.appendChild(control);

        var next = document.createElement("button");
        next.type = "button";
        next.className = "pw-primary";
        next.textContent = "Continuar";
        next.addEventListener("click", function () {
          email = emailInput.value.trim();
          var secret = control._getSecret();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            errorBox(body, "Coloque um e-mail válido — é para ele que o link chega se você esquecer a senha.");
            emailInput.focus();
            return;
          }
          if (!validSecret(type, secret)) {
            errorBox(body, type === "pattern"
              ? "Desenhe ligando pelo menos 4 pontos."
              : type === "pin" ? "O PIN precisa de 4 a 8 números."
              : "A senha precisa de pelo menos 4 caracteres.");
            return;
          }
          firstSecret = secret;
          step = 2;
          render();
        });
        body.appendChild(next);

        if (opts.allowLeaveWithout) {
          var leave = document.createElement("button");
          leave.type = "button";
          leave.className = "pw-secondary";
          leave.textContent = "Deixar sem senha";
          leave.addEventListener("click", function () {
            leave.disabled = true;
            saveProfilePassword(profile.id, null, "none")
              .then(function () { if (opts.onSaved) opts.onSaved(); })
              .catch(function () {
                leave.disabled = false;
                errorBox(body, "Não consegui salvar agora. Tente de novo.");
              });
          });
          body.appendChild(leave);
        }
      } else {
        var confirmLabel = document.createElement("p");
        confirmLabel.className = "pw-label";
        confirmLabel.textContent = type === "pattern" ? "Repita o desenho" : "Confirme " + (type === "pin" ? "o PIN" : "a senha");
        body.appendChild(confirmLabel);
        var control2 = secretControl(type, { autocomplete: "new-password", placeholder: "Repita a senha" });
        body.appendChild(control2);

        var save = document.createElement("button");
        save.type = "button";
        save.className = "pw-primary";
        save.textContent = "Salvar senha";
        save.addEventListener("click", function () {
          var secret = control2._getSecret();
          if (secret !== firstSecret) {
            errorBox(body, "Não bateu com a primeira. Tente de novo.");
            control2._reset();
            return;
          }
          save.disabled = true;
          save.textContent = "Salvando…";
          var salt = randomSalt();
          hashSecret(salt, type, secret).then(function (hash) {
            return saveProfilePassword(profile.id, {
              v: 1, type: type, salt: salt, hash: hash, email: email, updatedAt: Date.now(),
            }, "set");
          }).then(function () {
            if (opts.onSaved) opts.onSaved();
          }).catch(function () {
            save.disabled = false;
            save.textContent = "Salvar senha";
            errorBox(body, "Não consegui salvar agora. Tente de novo.");
          });
        });
        body.appendChild(save);

        var redo = document.createElement("button");
        redo.type = "button";
        redo.className = "pw-link";
        redo.textContent = "Voltar e fazer de novo";
        redo.addEventListener("click", function () { step = 1; firstSecret = ""; render(); });
        body.appendChild(redo);
      }
    }
    render();
  }

  /* ---------- fluxo: entrar com a senha / esqueci ---------- */

  function unlockFlow(profile, avatar, onEnter, opts) {
    opts = opts || {};
    var pw = profile.password;
    var body = openSheet(profile, avatar, "Digite sua senha",
      "Este perfil está protegido com " + typeLabel(pw.type) + ".");
    overlay.querySelector('[data-pw="back"]').addEventListener("click", function () {
      if (opts.onBack) opts.onBack(); else closeOverlay();
    });

    var control = secretControl(pw.type, { placeholder: "Sua senha", onEnter: tryEnter });
    body.appendChild(control);

    var enter = document.createElement("button");
    enter.type = "button";
    enter.className = "pw-primary";
    enter.textContent = "Entrar";
    enter.addEventListener("click", tryEnter);
    body.appendChild(enter);

    var forgot = document.createElement("button");
    forgot.type = "button";
    forgot.className = "pw-link";
    forgot.textContent = "Esqueci minha senha";
    forgot.addEventListener("click", function () { forgotFlow(profile, avatar, onEnter); });
    body.appendChild(forgot);

    if (control._focus) control._focus();

    function tryEnter() {
      var secret = control._getSecret();
      if (!validSecret(pw.type, secret)) {
        errorBox(body, pw.type === "pattern" ? "Desenhe o padrão completo."
          : pw.type === "pin" ? "Digite o PIN completo." : "Digite sua senha.");
        return;
      }
      enter.disabled = true;
      hashSecret(pw.salt, pw.type, secret).then(function (hash) {
        if (hash === pw.hash) {
          markUnlocked(profile.id);
          closeOverlay();
          onEnter();
        } else {
          enter.disabled = false;
          errorBox(body, (pw.type === "pattern" ? "Desenho" : pw.type === "pin" ? "PIN" : "Senha") +
            " errado. Tente de novo.");
          control._reset();
        }
      }).catch(function () {
        enter.disabled = false;
        errorBox(body, "Não consegui conferir agora. Tente de novo.");
      });
    }
  }

  function forgotFlow(profile, avatar, onEnter) {
    var email = profile.password.email;
    var body = openSheet(profile, avatar, "Esqueci minha senha",
      "Vamos enviar um link para " + maskEmail(email) +
      ". Abra o e-mail e toque no link para voltar aqui e criar uma senha nova.");
    overlay.querySelector('[data-pw="back"]').addEventListener("click", function () {
      unlockFlow(profile, avatar, onEnter);
    });

    var send = document.createElement("button");
    send.type = "button";
    send.className = "pw-primary";
    send.textContent = "Enviar link para meu e-mail";
    body.appendChild(send);

    send.addEventListener("click", function () {
      send.disabled = true;
      send.textContent = "Enviando…";
      errorBox(body, "");
      savePendingRecovery(profile);
      sendEmailLink(email).then(function () {
        send.textContent = "Reenviar link";
        send.disabled = false;
        var old = body.querySelector(".pw-ok");
        if (old) old.remove();
        var ok = document.createElement("div");
        ok.className = "pw-ok";
        ok.textContent = "Link enviado para " + maskEmail(email) +
          ". Abra sua caixa de entrada (e o spam) e toque no link do e-mail " +
          "para voltar aqui e criar uma senha nova. O link vale por pouco tempo " +
          "e só pode ser usado uma vez.";
        body.insertBefore(ok, send);
      }).catch(function (err) {
        send.disabled = false;
        send.textContent = "Enviar link para meu e-mail";
        var msg = String(err && err.message || "");
        errorBox(body, /rate|seconds|too many/i.test(msg)
          ? "Calma: só dá para pedir um link por minuto. Espere um pouquinho e tente de novo."
          : "Não consegui enviar o link agora. Confira a internet e tente de novo.");
      });
    });
  }

  /* ---------- volta pelo link do e-mail ---------- */

  function sameEmail(a, b) {
    return !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  }

  function enterProfileByName(name, tries) {
    tries = tries || 0;
    var buttons = Array.from(document.querySelectorAll(
      'button[aria-label^="Entrar como "], button[aria-label^="Abrir perfil de "]'));
    var button = buttons.find(function (b) {
      var label = b.getAttribute("aria-label") || "";
      return label === "Entrar como " + name || label === "Abrir perfil de " + name;
    });
    if (button) { proceed(button, name); return; }
    if (tries < 20) {
      setTimeout(function () { enterProfileByName(name, tries + 1); }, 300);
    }
    // Sem botão (já dentro do site): a senha nova já está salva.
  }

  function startPasswordReset(profile, email, onBack) {
    return avatarUrl(profile).then(function (avatar) {
      createPasswordFlow(profile, avatar, {
        title: "Criar senha nova",
        email: email,
        onBack: onBack || closeOverlay,
        onSaved: function () {
          clearPendingRecovery();
          closeOverlay();
          enterProfileByName(profile.name);
        },
      });
    });
  }

  function chooseResetProfile(profiles, email) {
    var body = openSheet({ name: "Trocar a senha" }, null, "Qual perfil?",
      "Esse e-mail de recuperação está ligado a mais de um perfil. " +
      "Toque no perfil que vai trocar a senha.");
    overlay.querySelector('[data-pw="back"]').addEventListener("click", closeOverlay);
    profiles.forEach(function (profile) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "pw-status";
      b.style.width = "100%";
      b.style.background = "#fff";
      b.style.cursor = "pointer";
      b.style.textAlign = "left";
      b.style.font = "inherit";
      var initial = esc((profile.name || "?").trim().charAt(0).toUpperCase() || "?");
      b.innerHTML = '<div class="pw-avatar">' + initial + "</div>" +
        "<div><b>" + esc(profile.name) + "</b><span>Trocar a senha deste perfil</span></div>";
      avatarUrl(profile).then(function (avatar) {
        if (avatar) {
          b.querySelector(".pw-avatar").innerHTML = '<img alt="" src="' + avatar + '">';
        }
      });
      b.addEventListener("click", function () {
        startPasswordReset(profile, email, function () {
          chooseResetProfile(profiles, email);
        });
      });
      body.appendChild(b);
    });
  }

  function recoveryMessageFlow(title, message, pending) {
    // Tela de erro do link (vencido, inválido ou e-mail sem perfil).
    var finish = function (profile, avatar) {
      var body = openSheet(profile, avatar, title, "");
      overlay.querySelector('[data-pw="back"]').addEventListener("click", closeOverlay);
      errorBox(body, message);
      if (pending && pending.email && profile.password) {
        var again = document.createElement("button");
        again.type = "button";
        again.className = "pw-primary";
        again.textContent = "Enviar um link novo";
        again.addEventListener("click", function () {
          forgotFlow(profile, avatar, function () { enterProfileByName(profile.name); });
        });
        body.appendChild(again);
      }
      var back = document.createElement("button");
      back.type = "button";
      back.className = "pw-secondary";
      back.textContent = "Voltar para os perfis";
      back.addEventListener("click", closeOverlay);
      body.appendChild(back);
    };
    if (pending && pending.profileId) {
      freshProfile(pending.profileId).then(function (profile) {
        if (profile) {
          return avatarUrl(profile).then(function (avatar) { finish(profile, avatar); });
        }
        finish({ name: pending.profileName || "Esqueci minha senha" }, null);
      }).catch(function () {
        finish({ name: pending.profileName || "Esqueci minha senha" }, null);
      });
    } else {
      finish({ name: "Esqueci minha senha" }, null);
    }
  }

  // Espera a sincronização trazer os perfis (link aberto em outro
  // aparelho pode começar sem estado local) e devolve os perfis cujo
  // e-mail de recuperação bate com o e-mail autenticado.
  function waitForMatchingProfiles(email) {
    if (window.__siteSync && window.__siteSync.syncNow) {
      window.__siteSync.syncNow().catch(function () { /* o ciclo normal tenta */ });
    }
    var deadline = Date.now() + 15000;
    var profilesSeenAt = 0;
    function attempt() {
      return readState().then(function (state) {
        var profiles = (state && Array.isArray(state.profiles)) ? state.profiles : [];
        if (profiles.length && !profilesSeenAt) profilesSeenAt = Date.now();
        var matches = profiles.filter(function (p) {
          return p.password && sameEmail(p.password.email, email);
        });
        // Perfis já carregados há alguns segundos sem bater o e-mail:
        // a sincronização já teve tempo de trazer os campos de senha.
        if (matches.length || Date.now() > deadline ||
            (profilesSeenAt && Date.now() - profilesSeenAt > 4000)) return matches;
        return new Promise(function (resolve) { setTimeout(resolve, 700); })
          .then(attempt);
      });
    }
    return attempt();
  }

  function handleRecoveryReturn() {
    var hash = new URLSearchParams((window.location.hash || "").replace(/^#/, ""));
    var query = new URLSearchParams(window.location.search || "");
    var accessToken = hash.get("access_token");
    var error = hash.get("error") || query.get("error");
    var errorCode = hash.get("error_code") || query.get("error_code") || "";
    var code = query.get("code");
    if (!accessToken && !error && !code) return;

    // Limpa tokens/erros da URL na hora, antes de qualquer espera.
    ["code", "error", "error_code", "error_description"].forEach(function (k) {
      query.delete(k);
    });
    var clean = window.location.pathname +
      (query.toString() ? "?" + query.toString() : "");
    try { window.history.replaceState(null, "", clean); } catch (e) { /* ignora */ }

    var pending = readPendingRecovery();

    if (error || (!accessToken && code)) {
      var expired = /expired|otp_expired/i.test(errorCode + " " + error);
      recoveryMessageFlow(
        expired ? "Esse link venceu" : "Esse link não vale mais",
        expired
          ? "O link do e-mail venceu ou já foi usado. Peça um link novo e toque nele assim que chegar."
          : "Não consegui usar esse link. Peça um link novo em “Esqueci minha senha”, " +
            "tocando no seu perfil, e use o e-mail mais recente.",
        pending);
      return;
    }

    var body = openSheet({ name: "Esqueci minha senha" }, null,
      "Conferindo o link…", "Um instante: estamos confirmando seu e-mail.");
    overlay.querySelector('[data-pw="back"]').addEventListener("click", closeOverlay);

    fetchAuthUser(accessToken).then(function (user) {
      return waitForMatchingProfiles(user.email).then(function (matches) {
        if (!matches.length) {
          clearPendingRecovery();
          recoveryMessageFlow("E-mail sem perfil",
            "O e-mail desse link (" + maskEmail(user.email) + ") não é o e-mail de " +
            "recuperação de nenhum perfil, então nenhuma senha foi liberada. " +
            "Confira se você abriu o link do e-mail certo ou peça um link novo " +
            "tocando no seu perfil e em “Esqueci minha senha”.",
            null);
          return;
        }
        var chosen = null;
        if (pending && pending.profileId) {
          chosen = matches.find(function (p) { return p.id === pending.profileId; }) || null;
        }
        if (chosen) {
          startPasswordReset(chosen, user.email);
        } else if (matches.length === 1) {
          startPasswordReset(matches[0], user.email);
        } else {
          chooseResetProfile(matches, user.email);
        }
      });
    }).catch(function () {
      recoveryMessageFlow("Esse link não vale mais",
        "Não consegui confirmar esse link — ele pode ter vencido ou já ter sido usado. " +
        "Peça um link novo e toque nele assim que chegar.",
        pending);
    });
  }

  /* ---------- configurações dentro do perfil ---------- */

  function settingsFlow() {
    // Confere o index online antes de mostrar o estado da senha, para um
    // cache antigo não mostrar "sem senha" num perfil que já tem senha.
    readState().then(function (state) {
      if (!state || !state.profiles || !state.profiles.length) return state;
      var active = state.profiles.find(function (p) { return p.isActive; }) || state.profiles[0];
      return refreshProfileOnline(active.id).then(function () {
        return readState();
      }).catch(function () { return state; });
    }).then(function (state) {
      if (!state || !state.profiles || !state.profiles.length) return;
      var profile = state.profiles.find(function (p) { return p.isActive; }) || state.profiles[0];
      return avatarUrl(profile).then(function (avatar) {
        var body = openSheet(profile, avatar, "Senha do perfil", "");
        overlay.querySelector('[data-pw="back"]').addEventListener("click", closeOverlay);

        var status = document.createElement("div");
        status.className = "pw-status";
        var initial = esc((profile.name || "?").trim().charAt(0).toUpperCase() || "?");
        status.innerHTML =
          '<div class="pw-avatar">' + (avatar ? '<img alt="" src="' + avatar + '">' : initial) + "</div>" +
          "<div><b>" + esc(profile.name) + "</b><span>" +
          (profile.password
            ? "Com senha (" + typeLabel(profile.password.type) + ") · recuperação: " + esc(maskEmail(profile.password.email))
            : "Sem senha — entra direto ao tocar no perfil") +
          "</span></div>";
        body.appendChild(status);

        if (!profile.password) {
          var add = document.createElement("button");
          add.type = "button";
          add.className = "pw-primary";
          add.textContent = "Colocar senha";
          add.addEventListener("click", function () {
            createPasswordFlow(profile, avatar, {
              onBack: settingsFlow,
              onSaved: function () { settingsFlow(); },
            });
          });
          body.appendChild(add);
        } else {
          var change = document.createElement("button");
          change.type = "button";
          change.className = "pw-primary";
          change.textContent = "Trocar senha";
          change.addEventListener("click", function () {
            createPasswordFlow(profile, avatar, {
              title: "Trocar senha do perfil",
              onBack: settingsFlow,
              onSaved: function () { settingsFlow(); },
            });
          });
          body.appendChild(change);

          var remove = document.createElement("button");
          remove.type = "button";
          remove.className = "pw-secondary";
          remove.textContent = "Remover senha";
          remove.addEventListener("click", function () {
            var body2 = openSheet(profile, avatar, "Remover a senha?",
              "O perfil volta a entrar direto, sem pedir senha. Dá para colocar uma senha de novo quando quiser, aqui nas configurações.");
            overlay.querySelector('[data-pw="back"]').addEventListener("click", settingsFlow);
            var yes = document.createElement("button");
            yes.type = "button";
            yes.className = "pw-primary";
            yes.textContent = "Sim, remover a senha";
            yes.addEventListener("click", function () {
              yes.disabled = true;
              saveProfilePassword(profile.id, null, "none")
                .then(function () { settingsFlow(); })
                .catch(function () {
                  yes.disabled = false;
                  errorBox(body2, "Não consegui remover agora. Tente de novo.");
                });
            });
            var no = document.createElement("button");
            no.type = "button";
            no.className = "pw-secondary";
            no.textContent = "Cancelar";
            no.addEventListener("click", settingsFlow);
            body2.appendChild(yes);
            body2.appendChild(no);
          });
          body.appendChild(remove);
        }
      });
    });
  }

  /* ---------- botão de configurações dentro do perfil ---------- */

  var settingsBtn = null;
  function refreshSettingsButton() {
    var gateOpen = Array.from(document.querySelectorAll("h1"))
      .some(function (h) { return h.textContent.trim() === "Quem está usando?"; });
    var appReady = !!document.querySelector("[data-app-root]") &&
      document.querySelector("[data-app-root]").children.length > 0 &&
      !/Carregando/.test(document.querySelector("[data-app-root]").textContent || "");
    var show = !gateOpen && appReady && !overlay;
    if (show && !settingsBtn) {
      settingsBtn = document.createElement("button");
      settingsBtn.type = "button";
      settingsBtn.className = "pw-settings-btn";
      settingsBtn.textContent = "⚙ Senha do perfil";
      settingsBtn.setAttribute("aria-label", "Configurações da senha do perfil");
      settingsBtn.addEventListener("click", settingsFlow);
      document.body.appendChild(settingsBtn);
    } else if (!show && settingsBtn) {
      settingsBtn.remove();
      settingsBtn = null;
    }
  }

  /* ---------- interceptação da entrada no perfil ---------- */

  var bypassUntil = 0;
  var bypassName = null;

  function proceed(button, name) {
    bypassName = name;
    bypassUntil = Date.now() + 3000;
    if (button && document.contains(button)) button.click();
  }

  function loadingSheet(profile, avatar, onCancel) {
    var body = openSheet(profile, avatar, "Conferindo a senha…",
      "Um instante: estamos conferindo se este perfil tem senha.");
    var spinner = document.createElement("div");
    spinner.className = "pw-spinner";
    spinner.setAttribute("role", "status");
    spinner.setAttribute("aria-label", "Conferindo a senha");
    body.appendChild(spinner);
    overlay.querySelector('[data-pw="back"]').addEventListener("click", onCancel);
    return body;
  }

  function offlineSheet(profile, avatar, onRetry) {
    var body = openSheet(profile, avatar, "Sem internet para conferir",
      "Não deu para conferir se este perfil tem senha, então ele não foi " +
      "liberado. Confira a internet e tente de novo.");
    overlay.querySelector('[data-pw="back"]').addEventListener("click", closeOverlay);
    errorBox(body, "Sem conexão com o banco online neste momento.");
    var retry = document.createElement("button");
    retry.type = "button";
    retry.className = "pw-primary";
    retry.textContent = "Tentar de novo";
    retry.addEventListener("click", onRetry);
    body.appendChild(retry);
    var back = document.createElement("button");
    back.type = "button";
    back.className = "pw-secondary";
    back.textContent = "Voltar para os perfis";
    back.addEventListener("click", closeOverlay);
    body.appendChild(back);
  }

  /* Porta de entrada de um perfil. Primeiro confere o index ATUAL no
   * banco online (o cache local pode ser de antes da senha existir);
   * só então decide entre pedir a senha, criar/deixar sem, ou entrar. */
  function gateProfile(button, name, localProfile) {
    var cancelled = false;
    var attempt = function () {
      cancelled = false;
      return avatarUrl(localProfile).then(function (avatar) {
        if (cancelled) return;
        loadingSheet(localProfile, avatar, function () {
          cancelled = true;
          closeOverlay();
        });
        return refreshProfileOnline(localProfile.id).then(function (profile) {
          if (cancelled) return;
          profile = profile || localProfile;
          // A foto pode ter vindo junto do perfil atualizado.
          return avatarUrl(profile).then(function (freshAvatar) {
            if (cancelled) return;
            var av = freshAvatar || avatar;
            if (profile.password) {
              // Tocar no perfil pede a senha sempre, mesmo se já foi
              // liberado nesta sessão (outra pessoa pode estar com o aparelho).
              unlockFlow(profile, av, function () { proceed(button, name); });
            } else if (profile.passwordChoice === "none") {
              markUnlocked(profile.id);
              closeOverlay();
              proceed(button, name);
            } else {
              createPasswordFlow(profile, av, {
                allowLeaveWithout: true,
                onBack: closeOverlay,
                onSaved: function () { closeOverlay(); proceed(button, name); },
              });
            }
          });
        }).catch(function () {
          if (cancelled) return;
          // Sem conferir online: se este aparelho já sabe que há senha,
          // pede a senha normalmente; se não sabe, NÃO libera em silêncio.
          if (localProfile.password) {
            unlockFlow(localProfile, avatar, function () { proceed(button, name); });
          } else {
            offlineSheet(localProfile, avatar, attempt);
          }
        });
      });
    };
    return attempt();
  }

  document.addEventListener("click", function (ev) {
    var button = ev.target.closest && ev.target.closest(
      'button[aria-label^="Entrar como "], button[aria-label^="Abrir perfil de "]');
    if (!button) return;
    var label = button.getAttribute("aria-label") || "";
    var name = label.replace(/^Entrar como /, "").replace(/^Abrir perfil de /, "");
    if (bypassName === name && Date.now() < bypassUntil) {
      bypassName = null;
      return; // entrada já liberada pela senha
    }
    ev.preventDefault();
    ev.stopImmediatePropagation();

    // Posição do botão na grade = posição do perfil na lista (tela de perfis).
    var gateButtons = Array.from(document.querySelectorAll('button[aria-label^="Entrar como "]'));
    var gateIndex = gateButtons.indexOf(button);

    readState().then(function (state) {
      var profile = null;
      if (state && Array.isArray(state.profiles) && state.profiles.length) {
        if (gateIndex >= 0 && state.profiles[gateIndex] &&
            state.profiles[gateIndex].name === name) {
          profile = state.profiles[gateIndex];
        } else {
          profile = state.profiles.find(function (p) { return p.name === name; }) || null;
        }
      }
      if (profile) {
        gateProfile(button, name, profile);
        return;
      }
      // Sem estado local (primeiro acesso neste aparelho): identifica o
      // perfil pelo index online; se não der, avisa em vez de liberar.
      var placeholder = { id: null, name: name };
      var cancelled = false;
      var attempt = function () {
        cancelled = false;
        loadingSheet(placeholder, null, function () {
          cancelled = true;
          closeOverlay();
        });
        fetchRemoteProfiles().then(function (remoteProfiles) {
          if (cancelled) return;
          var remote = remoteProfiles.find(function (p) { return p.name === name; }) || null;
          if (!remote) {
            offlineSheet(placeholder, null, attempt);
            return;
          }
          gateProfile(button, name, remote);
        }).catch(function () {
          if (!cancelled) offlineSheet(placeholder, null, attempt);
        });
      };
      attempt();
    }).catch(function () {
      // Falha ao ler o cache local não libera a entrada em silêncio.
      var placeholder = { id: null, name: name };
      offlineSheet(placeholder, null, function () {
        closeOverlay();
        button.click();
      });
    });
  }, true);

  /* Reabertura já dentro de um perfil com senha (sem passar pela tela
   * de perfis): pede a senha antes de mostrar o perfil. Na tela de
   * perfis quem manda é a porta acima, então aqui não faz nada. */
  var loadGuardDone = false;
  function guardActiveProfileOnLoad(tries) {
    if (loadGuardDone || overlay) return;
    tries = tries || 0;
    var gateOpen = Array.from(document.querySelectorAll("h1"))
      .some(function (h) { return h.textContent.trim() === "Quem está usando?"; });
    var root = document.querySelector("[data-app-root]");
    var appReady = !!root && root.children.length > 0 &&
      !/Carregando/.test(root.textContent || "");
    if (!appReady || gateOpen) {
      if (tries < 20) setTimeout(function () { guardActiveProfileOnLoad(tries + 1); }, 500);
      return;
    }
    loadGuardDone = true;
    readState().then(function (state) {
      if (!state || !Array.isArray(state.profiles) || !state.profiles.length) return;
      var active = state.profiles.find(function (p) { return p.isActive; }) || null;
      if (!active || isUnlocked(active.id)) return;
      var cancelled = false;
      var attempt = function () {
        cancelled = false;
        return avatarUrl(active).then(function (avatar) {
          if (cancelled || overlay) return;
          loadingSheet(active, avatar, function () {
            // Voltar aqui = ir para a tela de perfis, nunca revelar o perfil.
            cancelled = true;
            goToProfileGate();
          });
          return refreshProfileOnline(active.id).then(function (profile) {
            if (cancelled) return;
            profile = profile || active;
            if (!profile.password || isUnlocked(profile.id)) {
              closeOverlay();
              return;
            }
            return avatarUrl(profile).then(function (freshAvatar) {
              if (cancelled) return;
              unlockFlow(profile, freshAvatar || avatar, function () { /* já está dentro */ }, {
                onBack: goToProfileGate,
              });
            });
          }).catch(function () {
            if (cancelled) return;
            if (active.password) {
              unlockFlow(active, avatar, function () { /* já está dentro */ }, {
                onBack: goToProfileGate,
              });
            } else {
              offlineSheet(active, avatar, attempt);
            }
          });
        });
      };
      attempt();
    }).catch(function () { /* sem cache local, a tela de perfis decide */ });
  }

  function goToProfileGate() {
    var switchBtn = Array.from(document.querySelectorAll("button"))
      .find(function (b) { return /Trocar de perfil/.test(b.textContent || ""); });
    closeOverlay();
    if (switchBtn) switchBtn.click();
  }

  handleRecoveryReturn();
  setTimeout(function () { guardActiveProfileOnLoad(0); }, 600);

  new MutationObserver(function () { refreshSettingsButton(); })
    .observe(document.documentElement, { childList: true, subtree: true });
  setInterval(refreshSettingsButton, 1500);
  refreshSettingsButton();

  window.__profilePassword = { settings: settingsFlow };
})();

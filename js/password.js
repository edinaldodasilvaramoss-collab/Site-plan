/*
 * Senha do perfil — camada sobre o site publicado.
 *
 * - Intercepta o toque num perfil ("Entrar como ..." / "Abrir perfil de ...")
 *   e pede a senha antes de deixar o app abrir o perfil.
 * - A senha nunca é guardada em texto puro: no perfil sincronizado ficam só
 *   tipo, salt, hash SHA-256 (salt + tipo + segredo), e-mail de recuperação
 *   e data da alteração. Como esses campos viajam no "index" sincronizado
 *   (ver sync.js), a senha definida num aparelho vale no outro.
 * - "Esqueci minha senha" usa o Supabase Auth: pede o código por e-mail
 *   (POST /auth/v1/otp) e confere o código digitado (POST /auth/v1/verify).
 *   Para o e-mail trazer o código numérico (e não só um link), os modelos
 *   "Magic link or OTP" e "Confirm sign up" do Supabase precisam incluir
 *   {{ .Token }} — ajuste único no painel do Supabase.
 * - Visual das telas de senha: só preto, branco e cinza, com a foto real
 *   do perfil junto do nome.
 */
(function () {
  "use strict";

  var DB_NAME = "site-edinaldo";
  var STATE_KEY = "db-v1";
  var LS_STATE_KEY = "site-edinaldo:db-v1";
  var LS_BLOB_PREFIX = "site-edinaldo:blob:";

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

  /* ---------- Supabase Auth (código por e-mail) ---------- */

  function supabaseConfig() {
    // Reaproveita a URL/chave pública que o sync.js já carrega na página.
    return fetch("js/sync.js").then(function (r) { return r.text(); }).then(function (text) {
      var url = /SUPABASE_URL\s*=\s*"([^"]+)"/.exec(text);
      var key = /SUPABASE_KEY\s*=\s*"([^"]+)"/.exec(text);
      if (!url || !key) throw new Error("configuração não encontrada");
      return { url: url[1], key: key[1] };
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

  function sendEmailCode(email) {
    return authPost("/auth/v1/otp", { email: email, create_user: true });
  }

  function verifyEmailCode(email, token) {
    return authPost("/auth/v1/verify", { type: "email", email: email, token: token });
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

  /* ---------- fluxo: criar senha (com e-mail e tipo) ---------- */

  // onSaved() depois de gravar; onBack() no botão Voltar.
  function createPasswordFlow(profile, avatar, opts) {
    opts = opts || {};
    var body = openSheet(profile, avatar,
      opts.title || "Criar senha do perfil",
      "A senha vale em qualquer aparelho. Se esquecer, um código chega no e-mail de recuperação.");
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
            errorBox(body, "Coloque um e-mail válido — é para ele que o código chega se você esquecer a senha.");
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

  function unlockFlow(profile, avatar, onEnter) {
    var pw = profile.password;
    var body = openSheet(profile, avatar, "Digite sua senha",
      "Este perfil está protegido com " + typeLabel(pw.type) + ".");
    overlay.querySelector('[data-pw="back"]').addEventListener("click", closeOverlay);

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
      "Vamos enviar um código para " + maskEmail(email) + ". Digite o código que chegar para criar uma senha nova.");
    overlay.querySelector('[data-pw="back"]').addEventListener("click", function () {
      unlockFlow(profile, avatar, onEnter);
    });

    var send = document.createElement("button");
    send.type = "button";
    send.className = "pw-primary";
    send.textContent = "Enviar código para meu e-mail";
    body.appendChild(send);

    var codeWrap = document.createElement("div");
    codeWrap.style.display = "none";
    codeWrap.style.flexDirection = "column";
    codeWrap.style.gap = "14px";
    var codeLabel = document.createElement("label");
    codeLabel.className = "pw-label";
    codeLabel.textContent = "Código que chegou no e-mail";
    var codeInput = document.createElement("input");
    codeInput.className = "pw-input pw-code";
    codeInput.inputMode = "numeric";
    codeInput.autocomplete = "one-time-code";
    codeInput.placeholder = "000000";
    codeInput.maxLength = 10;
    var verify = document.createElement("button");
    verify.type = "button";
    verify.className = "pw-primary";
    verify.textContent = "Conferir código";
    codeWrap.appendChild(codeLabel);
    codeWrap.appendChild(codeInput);
    codeWrap.appendChild(verify);
    body.appendChild(codeWrap);

    send.addEventListener("click", function () {
      send.disabled = true;
      send.textContent = "Enviando…";
      errorBox(body, "");
      sendEmailCode(email).then(function () {
        send.textContent = "Reenviar código";
        send.disabled = false;
        codeWrap.style.display = "flex";
        var ok = document.createElement("div");
        ok.className = "pw-ok";
        ok.textContent = "Pedido enviado para " + maskEmail(email) +
          ". Olhe sua caixa de entrada (e o spam) e digite o código aqui.";
        body.insertBefore(ok, codeWrap);
        codeInput.focus();
      }).catch(function (err) {
        send.disabled = false;
        send.textContent = "Enviar código para meu e-mail";
        var msg = String(err && err.message || "");
        errorBox(body, /rate|seconds|too many/i.test(msg)
          ? "Calma: só dá para pedir um código por minuto. Espere um pouquinho e tente de novo."
          : "Não consegui enviar o código agora. Confira a internet e tente de novo.");
      });
    });

    verify.addEventListener("click", function () {
      var token = codeInput.value.trim();
      if (!/^[0-9]{6,10}$/.test(token)) {
        errorBox(body, "Digite o código numérico que chegou no e-mail.");
        return;
      }
      verify.disabled = true;
      verify.textContent = "Conferindo…";
      verifyEmailCode(email, token).then(function () {
        createPasswordFlow(profile, avatar, {
          title: "Criar senha nova",
          email: email,
          onBack: function () { unlockFlow(profile, avatar, onEnter); },
          onSaved: function () { closeOverlay(); onEnter(); },
        });
      }).catch(function () {
        verify.disabled = false;
        verify.textContent = "Conferir código";
        errorBox(body, "Código errado ou vencido. Confira o e-mail ou peça um código novo.");
      });
    });
  }

  /* ---------- configurações dentro do perfil ---------- */

  function settingsFlow() {
    readState().then(function (state) {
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
      if (!state || !Array.isArray(state.profiles) || !state.profiles.length) {
        proceed(button, name);
        return;
      }
      var profile = null;
      if (gateIndex >= 0 && state.profiles[gateIndex] &&
          state.profiles[gateIndex].name === name) {
        profile = state.profiles[gateIndex];
      } else {
        profile = state.profiles.find(function (p) { return p.name === name; }) || null;
      }
      if (!profile) { proceed(button, name); return; }

      // Relê o perfil (pode ter mudado com a sincronização).
      return freshProfile(profile.id).then(function (fresh) {
        profile = fresh || profile;
        if (!profile.password && profile.passwordChoice === "none") {
          proceed(button, name);
          return;
        }
        return avatarUrl(profile).then(function (avatar) {
          if (profile.password) {
            unlockFlow(profile, avatar, function () { proceed(button, name); });
          } else {
            // Primeira vez: criar senha ou deixar sem.
            createPasswordFlow(profile, avatar, {
              allowLeaveWithout: true,
              onBack: closeOverlay,
              onSaved: function () { closeOverlay(); proceed(button, name); },
            });
          }
        });
      });
    }).catch(function () {
      // Se algo falhar na leitura, não tranque a pessoa para fora.
      proceed(button, name);
    });
  }, true);

  new MutationObserver(function () { refreshSettingsButton(); })
    .observe(document.documentElement, { childList: true, subtree: true });
  setInterval(refreshSettingsButton, 1500);
  refreshSettingsButton();

  window.__profilePassword = { settings: settingsFlow };
})();

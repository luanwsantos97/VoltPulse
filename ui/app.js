(() => {
  const isHost = !!(window.chrome && window.chrome.webview);
  const $ = (id) => document.getElementById(id);

  function sendHost(obj) {
    if (isHost) {
      window.chrome.webview.postMessage(obj);
    }
  }

  function updateSplashProgress(step, statusText) {
    const bar = $("splashProgress");
    const sub = $("splashStatus");
    if (sub && statusText) sub.textContent = statusText;
    if (bar) bar.style.width = `${Math.min(100, Math.max(15, step))}%`;
    if (step >= 45 && $("stHw")) { $("stHw").className = "splash-step done"; $("stHw").textContent = "✓ CPU, GPU, Placa-mãe & RAM"; }
    if (step >= 75 && $("stSensors")) { $("stSensors").className = "splash-step done"; $("stSensors").textContent = "✓ Sensores de Energia, Voltagem & Temperatura"; }
    if (step >= 100 && $("stDisks")) { $("stDisks").className = "splash-step done"; $("stDisks").textContent = "✓ Saúde S.M.A.R.T. de SSDs & Discos"; }
  }

  function hideSplash() {
    const el = $("splashScreen");
    if (el && !el.classList.contains("done")) {
      updateSplashProgress(100, "Pronto!");
      setTimeout(() => el.classList.add("done"), 180);
    }
  }

  window.addEventListener("error", (ev) => {
    const sub = $("splashStatus");
    if (sub) sub.textContent = "Erro na interface: " + (ev.message || "desconhecido");
  });

  const state = {
    view: "overview",
    lastMonitorView: "overview",
    initialViewApplied: false,
    scanning: false,
    scanCompleted: false,
    lastOptimizedAt: null,
    lastOptimizedCount: 0,
    lang: "pt-BR",
    payload: null,
    settingsLoaded: false,
    powerSeries: [],   // { time, wall, gpu, cpu }
    tempSeries: [],    // { time, cpu, gpu }
    ccSeries: { cpu: [], ram: [], gpu: [], wall: [], down: [], up: [], peakNetKbps: 0 },
    maxPoints: 60,
    hoverCharts: {},
    releaseNotesChecked: false,
    windowFocused: true
  };

  // Auto-pausa 100% das animações CSS e libera camadas de GPU quando a janela perde foco (ex.: atrás do YouTube), fica oculta ou minimizada (0% GPU/DWM!)
  function syncAnimPause() {
    const pause = document.hidden || !state.windowFocused || (state.view !== "overview" && state.view !== "scan");
    document.body.classList.toggle("anim-paused", pause);
  }
  document.addEventListener("visibilitychange", syncAnimPause);
  window.addEventListener("blur", () => {
    state.windowFocused = false;
    syncAnimPause();
  });
  window.addEventListener("focus", () => {
    state.windowFocused = true;
    syncAnimPause();
    requestAnimationFrame(() => redrawAllCharts());
  });

  const I18N = window.VOLTPULSE_I18N || {};
  const LANGUAGES = window.VOLTPULSE_LANGUAGES || [{ code: "en-US", short: "EN", label: "English (US)" }];
  const CURRENCIES = window.VOLTPULSE_CURRENCIES || [];

  function tr(key) {
    const dict = I18N[state.lang] || I18N["en-US"] || I18N["pt-BR"] || {};
    return dict[key] || (I18N["en-US"] && I18N["en-US"][key]) || key;
  }

  function applyLanguage(lang) {
    const found = LANGUAGES.find((l) => l.code.toLowerCase() === String(lang || "").toLowerCase());
    state.lang = found ? found.code : "en-US";
    document.documentElement.lang = state.lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      el.textContent = tr(el.dataset.i18n);
    });
    $("pageTitle").textContent = tr("title_" + state.view);
    if ($("btnLangToggle")) {
      const meta = LANGUAGES.find((l) => l.code === state.lang);
      $("btnLangToggle").textContent = meta ? meta.short : "EN";
      $("btnLangToggle").title = meta ? meta.label : state.lang;
    }
  }

  // Popula selects de Idiomas (8 idiomas) e Moedas Globais (14 presets)
  (function initLocaleSelectors() {
    const selLang = $("setLang");
    if (selLang) {
      selLang.innerHTML = LANGUAGES.map((l) => `<option value="${l.code}">${l.label}</option>`).join("");
    }
    const selCur = $("setCurrencyPreset");
    if (selCur) {
      selCur.innerHTML = `<option value="CUSTOM">— Custom —</option>` +
        CURRENCIES.map((c) => `<option value="${c.code}">${c.label}</option>`).join("");
      selCur.addEventListener("change", () => {
        const hit = CURRENCIES.find((c) => c.code === selCur.value);
        if (hit) {
          $("setCurrency").value = hit.symbol;
          $("setTariff").value = hit.tariff;
        }
      });
    }
    if ($("btnAutoLocale")) {
      $("btnAutoLocale").addEventListener("click", () => {
        state.settingsLoaded = false;
        sendHost({ action: "resetLocale" });
        showToast(tr("btn_auto_locale"));
      });
    }
  })();

  function fmtNum(v, dec = 1) {
    if (v === null || v === undefined || Number.isNaN(v)) return "--";
    return Number(v).toLocaleString(state.lang || "en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }

  function fmtMoney(v, cur = "$") {
    const dec = (cur === "¥" || cur === "₩") ? 0 : 2;
    return `${cur} ${fmtNum(v, dec)}`;
  }

  function fmtHours(h) {
    const mins = Math.round((h || 0) * 60);
    const hh = Math.floor(mins / 60);
    const mm = mins % 60;
    return hh > 0 ? `${hh}h ${String(mm).padStart(2, "0")}m` : `${mm}m`;
  }

  function tempColor(c, warn = 75, crit = 88) {
    if (c === null || c === undefined) return "var(--text-muted)";
    if (c >= crit) return "var(--red)";
    if (c >= warn) return "var(--amber)";
    if (c <= 45) return "var(--cyan)";
    return "var(--green)";
  }

  function tempStatus(c, warn = 75, crit = 88) {
    if (c >= crit) return { label: tr("status_crit"), cls: "crit" };
    if (c >= warn) return { label: tr("status_warn"), cls: "warn" };
    if (c <= 45) return { label: tr("status_cool"), cls: "cool" };
    return { label: tr("status_ok"), cls: "ok" };
  }

  function catClass(cat) {
    if (!cat) return "";
    const k = cat.toLowerCase();
    if (k.includes("gpu")) return "gpu";
    if (k.includes("placa")) return "mb";
    if (k.includes("armazen")) return "disk";
    return "";
  }

  function setGauge(fillId, pct, color) {
    const el = $(fillId);
    if (!el) return;
    const clamped = Math.max(0, Math.min(100, pct || 0));
    const arcLen = 226;
    el.style.strokeDashoffset = String(arcLen - (arcLen * clamped) / 100);
    if (color) el.style.stroke = color;
  }

  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.add("hidden"), 2600);
  }

  const MONITOR_VIEWS = new Set(["overview", "energy", "thermals", "voltages", "disks", "system"]);
  const VIEW_TITLES = {
    scan: "Verificar",
    overview: "Monitor • Visão Geral",
    energy: "Monitor • Energia & Custos",
    thermals: "Monitor • Temperaturas",
    voltages: "Monitor • Voltagens",
    disks: "Monitor • Discos & SSD",
    system: "Monitor • Sistema & Rede",
    tuning: "Otimizar (Eco & Undervolt)",
    tools: "Ferramentas",
    settings: "Ajustes & Configurações"
  };

  // Navigation (Direct 8-Icon Cyber Sidebar matching prototype)
  const SENSOR_VIEWS = new Set(["thermals", "voltages", "system"]);
  function switchView(view) {
    state.view = view;
    if (MONITOR_VIEWS.has(view)) state.lastMonitorView = view;

    const activeNavGroup = SENSOR_VIEWS.has(view) ? "sensors" : view;
    document.querySelectorAll(".nav-tile").forEach((b) => {
      b.classList.toggle("active", b.dataset.nav === activeNavGroup);
    });
    document.querySelectorAll(".subtab-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === view);
    });
    document.querySelectorAll(".view").forEach((s) => {
      s.classList.toggle("active", s.id === `view-${view}`);
    });

    const customTitle = VIEW_TITLES[view];
    const i18nTitle = tr("title_" + view);
    if ($("pageTitle")) {
      $("pageTitle").textContent = customTitle || (i18nTitle !== "title_" + view ? i18nTitle : view);
    }
    syncAnimPause();
    requestAnimationFrame(() => redrawAllCharts());
  }

  document.querySelectorAll(".nav-tile").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.nav === "scan") {
        if (state.view === "scan" && state.scanCompleted) {
          returnToScanWithAppliedStatus(0);
        } else {
          switchView("scan");
        }
      } else {
        switchView(btn.dataset.view);
      }
    });
  });

  document.querySelectorAll(".subtab-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  document.querySelectorAll("[data-goto]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.goto));
  });

  // Top/Sidebar Controls
  $("btnPause").addEventListener("click", () => {
    if (isHost) {
      sendHost({ action: "togglePause" });
    } else if (state.payload) {
      state.payload.Telemetry.Paused = !state.payload.Telemetry.Paused;
      render(state.payload);
    }
  });

  if ($("btnOverlayToggle")) {
    $("btnOverlayToggle").addEventListener("click", () => {
      if (isHost) {
        sendHost({ action: "toggleOverlay" });
      } else {
        showToast("Overlay disponível no app desktop VoltPulse.exe");
      }
    });
  }

  if ($("btnLangToggle")) {
    $("btnLangToggle").addEventListener("click", () => {
      const idx = LANGUAGES.findIndex((l) => l.code === state.lang);
      const next = LANGUAGES[(idx + 1) % LANGUAGES.length].code;
      applyLanguage(next);
      if ($("setLang")) $("setLang").value = next;
      if (state.payload && state.payload.Settings) {
        state.payload.Settings.Language = next;
        sendHost({ action: "saveSettings", settings: state.payload.Settings });
        render(state.payload);
      }
    });
  }

  if ($("btnToggleSession")) {
    $("btnToggleSession").addEventListener("click", () => {
      const active = state.payload && state.payload.Session && state.payload.Session.Active;
      if (active) {
        sendHost({ action: "stopSession" });
        showToast(state.lang === "en-US" ? "Session stopped." : "Sessão finalizada!");
      } else {
        const name = ($("sessionNameInput") && $("sessionNameInput").value) || (state.lang === "en-US" ? "Session" : "Sessão");
        sendHost({ action: "startSession", name });
        showToast(state.lang === "en-US" ? "Session measurement started." : "Medição de sessão iniciada!");
      }
    });
  }

  const THEMES = ["dark", "midnight", "cyberpunk", "emerald", "amber", "light"];

  // Controles da Barra de Titulo Customizada (Frameless)
  if ($("btnWinMin")) $("btnWinMin").addEventListener("click", () => sendHost({ action: "winMinimize" }));
  if ($("btnWinMax")) $("btnWinMax").addEventListener("click", () => sendHost({ action: "winMaximize" }));
  if ($("btnWinClose")) $("btnWinClose").addEventListener("click", () => sendHost({ action: "winClose" }));
  if ($("titlebarDrag")) {
    $("titlebarDrag").addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      if (ev.target && ev.target.closest && ev.target.closest("button")) return;
      if (ev.detail === 2) {
        sendHost({ action: "winMaximize" });
      } else {
        sendHost({ action: "winDrag" });
      }
    });
  }
  if ($("titlebarUpdateBtn")) {
    $("titlebarUpdateBtn").addEventListener("click", () => {
      showToast("Baixando instalador da nova versão...");
      sendHost({ action: "installUpdate" });
    });
  }
  if ($("btnToolOverlay")) $("btnToolOverlay").addEventListener("click", () => sendHost({ action: "toggleOverlay" }));
  if ($("btnToolOverlayMove")) {
    $("btnToolOverlayMove").addEventListener("click", () => {
      sendHost({ action: "toggleOverlayMoveMode" });
      showToast("🔓 Modo Mover HUD alternado! Arraste o Mini Widget ou use Ctrl+Shift+M em jogos.");
    });
  }
  if ($("chkToolOverlayLock")) {
    $("chkToolOverlayLock").addEventListener("change", () => {
      const locked = $("chkToolOverlayLock").checked;
      sendHost({ action: "setOverlayLockInGames", locked });
      showToast(locked
        ? "🔒 Cliques travados em jogos (use Ctrl+Shift+M para reposicionar)."
        : "🔓 Mini Widget livre para arrastar mesmo com jogos abertos (sem perder foco).");
    });
  }
  if ($("btnToolExportCsv")) $("btnToolExportCsv").addEventListener("click", () => sendHost({ action: "exportCsv" }));
  if ($("btnToolOpenFolder")) $("btnToolOpenFolder").addEventListener("click", () => sendHost({ action: "openDataDir" }));
  if ($("btnToolToggleApi")) $("btnToolToggleApi").addEventListener("click", () => sendHost({ action: "toggleLocalApi" }));
  if ($("btnToolCheckUpd")) $("btnToolCheckUpd").addEventListener("click", () => { showToast("Verificando atualizações no GitHub..."); sendHost({ action: "checkUpdates" }); });
  if ($("btnToolInstallDeps")) $("btnToolInstallDeps").addEventListener("click", () => sendHost({ action: "installDeps" }));
  if ($("btnToolUsbShield")) $("btnToolUsbShield").addEventListener("click", () => {
    showToast("Aplicando blindagem USB, PCIe e Wi-Fi...");
    sendHost({ action: "optimizeUsbPeripherals" });
  });
  if ($("btnToolShowReleaseNotes")) {
    $("btnToolShowReleaseNotes").addEventListener("click", () => {
      const ver = (state.payload && state.payload.AppVersion) || "1.0.5";
      openReleaseNotesModal(ver, "", false);
    });
  }
  if ($("btnExportMonthlyCsv")) {
    $("btnExportMonthlyCsv").addEventListener("click", () => {
      if (isHost) sendHost({ action: "exportMonthlyCsv" });
      else showToast("Exportação disponível no aplicativo Windows.");
    });
  }
  if ($("ccQuickEco")) {
    $("ccQuickEco").addEventListener("click", () => {
      const autoEco = !!(state.payload && state.payload.Settings && state.payload.Settings.AutoEcoOutsideGames);
      sendHost({ action: "applyTuningProfile", profile: "eco", autoEco });
      showToast("🌿 Perfil Eco Inteligente ativado!");
    });
  }
  if ($("ccQuickStock")) {
    $("ccQuickStock").addEventListener("click", () => {
      sendHost({ action: "applyTuningProfile", profile: "stock", autoEco: false });
      showToast("⚖️ Padrão Stock (100%) restaurado!");
    });
  }
  if ($("ccQuickScan")) {
    $("ccQuickScan").addEventListener("click", () => {
      const stage = $("ccRigStage");
      if (stage) {
        stage.classList.remove("scanning");
        void stage.offsetWidth;
        stage.classList.add("scanning");
      }
      setTimeout(() => {
        if (stage) stage.classList.remove("scanning");
        switchView("scan");
        if (typeof runSmartScan === "function") runSmartScan();
      }, 950);
    });
  }
  ["titlebarVer", "sideVer"].forEach((id) => {
    const el = $(id);
    if (el) {
      el.style.cursor = "pointer";
      el.title = "Ver novidades desta versão";
      el.addEventListener("click", () => {
        const ver = (state.payload && state.payload.AppVersion) || "1.0.11";
        openReleaseNotesModal(ver, "", false);
      });
    }
  });

  // ==================== NOVIDADES DA VERSÃO (EXIBIDO APÓS ATUALIZAR) ====================
  const RELEASE_NOTES_CATALOG = {
    "1.0.11": {
      titlePt: "✋ Novidades do VoltPulse v1.0.11 — Reposicione o Mini Widget em Jogos",
      titleEn: "✋ What's New in VoltPulse v1.0.11 — Reposition Mini Widget In-Game",
      subPt: "Agora você pode mover o Mini Widget HUD livremente mesmo com um jogo aberto — sem tirar o foco nem minimizar o jogo.",
      subEn: "You can now freely reposition the Mini Widget HUD while a game is open — without stealing focus or minimizing your game.",
      itemsPt: [
        "⌨️ <strong>Atalho Global <code>Ctrl + Shift + M</code> dentro do jogo:</strong> destrava instantaneamente o Mini Widget (borda ciano brilhante) para arrastar por cima do jogo sem tirar o foco, travando novamente 5s após soltar ou ao pressionar o atalho.",
        "🖱️ <strong>Destrava Automática ao dar Alt+Tab:</strong> o click-through agora só trava quando a janela do jogo está realmente em 1º plano — ao dar Alt+Tab, você já consegue arrastar o HUD direto com o mouse.",
        "🔓 <strong>Opção 'Travar cliques em jogos' (1 clique):</strong> desmarque no menu direito do HUD, na bandeja ou em <em>Ferramentas</em> se quiser arrastar o Mini Widget diretamente a qualquer momento sobre jogos (arrasto 100% não-ativador <code>SWP_NOACTIVATE</code>)."
      ],
      itemsEn: [
        "⌨️ <strong>In-Game Global Hotkey <code>Ctrl + Shift + M</code>:</strong> instantly unlocks the Mini Widget (glowing cyan border) to drag right over an open game without stealing focus, auto-relocking 5s after dropping or when pressed again.",
        "🖱️ <strong>Auto-Unlock on Alt+Tab:</strong> click-through now activates only while the game window is actually in the foreground — Alt+Tab unlocks dragging immediately.",
        "🔓 <strong>1-Click 'Lock clicks in games' Toggle:</strong> uncheck in the HUD right-click menu, system tray, or <em>Tools</em> to allow dragging anytime over open games with non-activating <code>SWP_NOACTIVATE</code> movement."
      ]
    },
    "1.0.10": {
      titlePt: "⚡ Novidades do VoltPulse v1.0.10 — Ajuste Fino Anti-Stutter & MPO",
      titleEn: "⚡ What's New in VoltPulse v1.0.10 — Anti-Stutter & MPO Fine-Tuning",
      subPt: "Auto-correção do limite de 99% em perfis customizados, proteção MPO em vídeos tela cheia e otimização de CPU/GDI em segundo plano.",
      subEn: "Auto-healing for legacy 99% custom CPU caps, fullscreen video MPO protection, and background CPU/GDI dirty-checking.",
      itemsPt: [
        "🔓 <strong>Auto-Correção do Trava-Turbo (99% → 100%):</strong> perfis personalizados antigos salvos com <code>CPU 99%</code> + Turbo ativo são migrados automaticamente para <code>100%</code>, destravando o Turbo Boost em CPUs Intel (que ficavam presas em ~2,3 GHz no YouTube).",
        "🎬 <strong>Proteção Hardware MPO em Vídeo Tela Cheia:</strong> ao colocar um vídeo (YouTube/Netflix) em tela cheia fora de jogos, o Mini Widget flutuante oculta-se temporariamente para manter a aceleração MPO da GPU (AMD/NVIDIA) 100% ativa, reaparecendo ao sair da tela cheia.",
        "🍃 <strong>Menos 70% de CPU & Zero Redesenho Ocioso:</strong> pula varredura de processos quando a janela perde foco e só redesenha o ícone da bandeja e o Mini Widget quando os números realmente mudam."
      ],
      itemsEn: [
        "🔓 <strong>Auto-Heal Legacy 99% CPU Cap:</strong> saved custom profiles with <code>99%</code> CPU + Turbo enabled automatically upgrade to <code>100%</code> so Intel CPUs aren't stuck at base clock (~2.3 GHz) during YouTube playback.",
        "🎬 <strong>Fullscreen Video MPO Shield:</strong> temporarily hides the always-on-top Mini Widget during non-game fullscreen videos so Windows Hardware MPO stays active on AMD/NVIDIA GPUs.",
        "🍃 <strong>70% Lower Background Overhead:</strong> skips full process enumeration when unfocused and skips redundant tray icon & layered overlay redraws when metrics haven't changed."
      ]
    },
    "1.0.9": {
      titlePt: "🎬 Novidades do VoltPulse v1.0.9 — Zero Quedas de FPS em Vídeos & YouTube",
      titleEn: "🎬 What's New in VoltPulse v1.0.9 — Zero Video & YouTube Frame Drops",
      subPt: "Corrigidas as 3 causas de engasgos/drops de FPS ao assistir vídeos com o VoltPulse aberto.",
      subEn: "Fixed all 3 root causes of video stuttering and frame drops while watching YouTube with VoltPulse open.",
      itemsPt: [
        "⚡ <strong>Perfis Eco & Ultra Silencioso Rebalanceados (Video-Safe):</strong> <em>Eco Inteligente</em> agora mantém <strong>CPU 100% + Turbo Eficiente (EPP 55) + GPU 90%</strong> (removendo o limite de 99% que desativava o Turbo Boost em CPUs Intel e causava lag em AV1/VP9 60fps); <em>Ultra Silencioso</em> ajustado para <strong>CPU 95% + EPP 75 + Resfriamento Ativo + GPU 85%</strong>.",
        "🎧 <strong>Modo Idle (AFK) Inteligente com Detecção de Áudio/Vídeo:</strong> agora detecta áudio ativo no Windows (Core Audio) e vídeos em tela cheia — nunca mais derruba o PC para Ultra Silencioso no meio de um vídeo no YouTube ou filme!",
        "🍃 <strong>0% Disputa de GPU com VoltPulse Aberto sem Foco:</strong> assim que você clica no navegador/YouTube deixando o VoltPulse aberto atrás, 100% das animações CSS, camadas <code>will-change</code> e redesenhos de canvas pausam automaticamente."
      ],
      itemsEn: [
        "⚡ <strong>Video-Safe Eco & Ultra Silent Profiles:</strong> <em>Smart Eco</em> now keeps <strong>CPU 100% + Efficient Turbo (EPP 55) + GPU 90%</strong> (removing the 99% cap that disabled Intel Turbo Boost and caused 60fps AV1/VP9 stutter); <em>Ultra Silent</em> tuned to <strong>CPU 95% + EPP 75 + Active Cooling + GPU 85%</strong>.",
        "🎧 <strong>Media-Aware AFK Idle Guard:</strong> detects active Windows Core Audio output and fullscreen media so AFK mode never throttles your PC while watching YouTube or movies.",
        "🍃 <strong>Zero Background GPU Contention When Unfocused:</strong> switching to your browser immediately pauses all VoltPulse CSS animations, releases GPU compositor layers, and throttles background UI redraws."
      ]
    },
    "1.0.8": {
      titlePt: "📐 Novidades do VoltPulse v1.0.8 — Escala Fluida em Tela Cheia",
      titleEn: "📐 What's New in VoltPulse v1.0.8 — Full-Screen Fluid Scaling",
      subPt: "Command Center e Central Verificar agora preenchem 100% da janela maximizada com tipografia, anéis e gráficos maiores e mais legíveis.",
      subEn: "Command Center and Verify Hub now fill 100% of maximized windows with larger, more readable gauges, typography, and charts.",
      itemsPt: [
        "🖥️ <strong>Preenchimento 100% em Tela Cheia (1080p / 1440p):</strong> eliminada a área vazia na base quando o VoltPulse está maximizado — todos os painéis crescem proporcionalmente.",
        "🔎 <strong>Tipografia, Anel de Saúde e Matriz 12-Células Maiores:</strong> leitura mais confortável em monitores grandes, com gráfico de rede e barras de 30 dias mais altos.",
        "🌀 <strong>Faixa de Ventoinhas Inteligente:</strong> prioriza ventoinhas ativas, evita duplicar % e RPM da GPU e mantém tudo alinhado em uma única linha limpa."
      ],
      itemsEn: [
        "🖥️ <strong>100% Full-Screen Viewport Fill (1080p / 1440p):</strong> eliminated empty bottom space when maximized — every panel scales fluidly.",
        "🔎 <strong>Larger Gauges, Typography & 12-Cell Matrix:</strong> crisp readability on large displays with taller network wave and 30-day bar strip.",
        "🌀 <strong>Smart Fan Strip:</strong> prioritizes active fans, avoids duplicate GPU %/RPM entries, and stays neatly on a single row."
      ]
    },
    "1.0.7": {
      titlePt: "✨ Novidades do VoltPulse v1.0.7 — Alinhamento Pixel-a-Pixel do Redesign",
      titleEn: "✨ What's New in VoltPulse v1.0.7 — Pixel-Perfect Redesign Alignment",
      subPt: "Todas as 8 telas alinhadas exatamente ao protótipo Command Center v2, com navegação direta e ajustes simplificados.",
      subEn: "All 8 views aligned pixel-for-pixel to the Command Center v2 design, with direct sidebar navigation and streamlined settings.",
      itemsPt: [
        "🧭 <strong>Navegação Direta na Sidebar Slim (8 ícones):</strong> acesso em 1 clique para <em>Monitor</em>, <em>Verificar</em>, <em>Energia</em>, <em>Otimizar</em>, <em>Sensores</em>, <em>Discos</em>, <em>Ferramentas</em> e <em>Ajustes</em> — sem barras extras ocupando espaço.",
        "🔌 <strong>Tela Sensores Unificada & SSD S.M.A.R.T. Aberto:</strong> trilhas ATX ±5% + tabela térmica com Δ Oscilação na mesma tela, e atributos S.M.A.R.T. visíveis imediatamente abaixo do anel de vida útil.",
        "🧰 <strong>Atualizações Centralizadas em Ferramentas:</strong> verificação manual e automática de atualizações removida dos Ajustes e mantida exclusivamente em <em>Ferramentas → PawnIO & Atualizações</em>."
      ],
      itemsEn: [
        "🧭 <strong>Direct 8-Icon Slim Sidebar:</strong> 1-click access to <em>Monitor</em>, <em>Verify</em>, <em>Energy</em>, <em>Optimize</em>, <em>Sensors</em>, <em>Disks</em>, <em>Tools</em>, and <em>Settings</em> — removing redundant header/subtab bars.",
        "🔌 <strong>Unified Sensors & Always-Visible S.M.A.R.T.:</strong> ATX ±5% rail validation paired with the thermal Δ table, plus clean 2-panel SSD health and S.M.A.R.T. table.",
        "🧰 <strong>Centralized Updates in Tools:</strong> removed duplicate update controls from Settings, keeping them exclusively in <em>Tools → PawnIO & Updates</em>."
      ]
    },
    "1.0.6": {
      titlePt: "🚀 Novidades do VoltPulse v1.0.6 — Command Center & Redesign Completo",
      titleEn: "🚀 What's New in VoltPulse v1.0.6 — Command Center & Full Redesign",
      subPt: "Nova tela principal Command Center animada e visual Obsidian/Cyan unificado em todas as abas com 0% de sobrecarga em segundo plano.",
      subEn: "Brand-new animated Command Center main dashboard and unified Obsidian/Cyan redesign across every screen with zero background overhead.",
      itemsPt: [
        "🖥️ <strong>Nova Tela Principal Command Center:</strong> gabinete isométrico animado com HUDs de CPU/GPU/RAM/Tomada, anéis concêntricos de Saúde Geral, sparklines em tempo real, matriz 12-células ATX/S.M.A.R.T., onda de rede ao vivo e gráfico de 30 dias.",
        "🎨 <strong>Redesign Unificado de Todas as Telas:</strong> nova barra superior com telemetria ao vivo, sidebar slim com badges, Central Verificar em 2 colunas (Radar + Checklist de Proteções), barras visuais de tolerância ATX ±5% e barras térmicas gradientes.",
        "🍃 <strong>Ultra-Leve em Segundo Plano (0% GPU/CPU Idle):</strong> zero <code>backdrop-filter</code> ou filtros SVG pesados, animações pausadas automaticamente ao trocar de aba ou minimizar, e suspensão imediata do WebView2 + EcoQoS também ao minimizar na barra de tarefas."
      ],
      itemsEn: [
        "🖥️ <strong>New Command Center Main Screen:</strong> animated isometric PC rig with live CPU/GPU/RAM/Wall HUDs, concentric Health Score rings, on-demand sparklines, 12-cell ATX/S.M.A.R.T. matrix, live network wave, and 30-day energy bar strip.",
        "🎨 <strong>Unified Full-App Redesign:</strong> live telemetry titlebar, sleek slim icon sidebar with badges, 2-column Verify Diagnostic Hub (Radar + live Protections checklist), visual ATX ±5% voltage rail bars, and gradient thermal bars.",
        "🍃 <strong>Zero-Idle Background Footprint:</strong> zero <code>backdrop-filter</code> or heavy SVG blur filters, automatic CSS animation pausing on inactive tabs/minimized windows, and instant WebView2 suspend + EcoQoS on taskbar minimize."
      ]
    },
    "1.0.5": {
      titlePt: "🎉 Novidades do VoltPulse v1.0.5",
      titleEn: "🎉 What's New in VoltPulse v1.0.5",
      subPt: "Relatório Mensal com reset automático no dia 1º, comparativos mês a mês e histórico de novidades.",
      subEn: "Automatic 1st-of-month billing reset, month-over-month comparison reports, and in-app release notes.",
      itemsPt: [
        "📅 <strong>Reset automático ao virar o mês:</strong> todo dia 1º o contador do mês atual zera automaticamente enquanto o mês encerrado é arquivado em definitivo.",
        "📊 <strong>Relatório Mensal & Comparativo (Mês a Mês):</strong> novo gráfico de barras de 12 meses + tabela com dias, horas, kWh, custo, variação percentual (▲/▼) vs mês anterior e exportação CSV.",
        "🎉 <strong>Tela de Novidades após atualizar:</strong> sempre que o VoltPulse for atualizado, um resumo claro do que mudou aparece ao abrir (e pode ser reaberto em <em>Ferramentas → Ver Novidades</em>)."
      ],
      itemsEn: [
        "📅 <strong>Automatic Monthly Reset:</strong> on the 1st of each month, current-month counters cleanly reset to zero while the completed month is permanently archived.",
        "📊 <strong>Month-over-Month Reports & Chart:</strong> new 12-month comparison bar chart, detailed monthly table with % variation badges, and 1-click Monthly CSV export.",
        "🎉 <strong>In-App What's New Modal:</strong> automatically shows what changed after every update (also accessible anytime via <em>Tools → What's New</em>)."
      ]
    },
    "1.0.4": {
      titlePt: "🔒 Novidades do VoltPulse v1.0.4",
      titleEn: "🔒 What's New in VoltPulse v1.0.4",
      subPt: "Endurecimento completo de segurança (hardening).",
      subEn: "Comprehensive security hardening release.",
      itemsPt: [
        "🔐 <strong>Auto-Updater com SHA-256:</strong> valida allowlist HTTPS oficial e confere <code>SHA256SUMS.txt</code> antes de executar atualizações.",
        "🛡️ <strong>Assinatura Authenticode:</strong> valida assinatura digital Win32 nos instaladores de dependências (PawnIO e WebView2).",
        "🧱 <strong>WebView2 + API Local blindados:</strong> bloqueio de navegação externa, CSP restritivo, proteção anti-DNS Rebinding e contra DLL/PATH Hijacking."
      ],
      itemsEn: [
        "🔐 <strong>SHA-256 Verified Auto-Updater:</strong> enforces HTTPS allowlisting and validates <code>SHA256SUMS.txt</code> before launching updates.",
        "🛡️ <strong>Authenticode Verification:</strong> validates Win32 digital signatures before running dependency installers.",
        "🧱 <strong>Locked-Down WebView2 & Hardened Local API:</strong> strict CSP, blocked external navigations, anti-DNS-rebinding, and DLL/PATH hijacking protection."
      ]
    },
    "1.0.3": {
      titlePt: "🖱️ Novidades do VoltPulse v1.0.3",
      titleEn: "🖱️ What's New in VoltPulse v1.0.3",
      subPt: "Blindagem para periféricos sem fio e jogos com latência mínima.",
      subEn: "Gaming & wireless USB peripheral shielding.",
      itemsPt: [
        "🖱️ <strong>Zero interferência USB HID:</strong> sondagem HidSharp desativada + polling leve em Modo Jogo.",
        "🎯 <strong>Mini Widget 100% click-through em jogos:</strong> nunca rouba foco ou intercepta cliques do mouse.",
        "🛡️ <strong>Nova ferramenta Blindagem USB & Mouse:</strong> desativa suspensão USB, PCIe ASPM e varredura agressiva de Wi-Fi 2,4 GHz em 1 clique."
      ],
      itemsEn: [
        "🖱️ <strong>Zero USB HID Interference:</strong> disabled HidSharp probing and switched Game Mode to ultra-lightweight polling.",
        "🎯 <strong>Click-Through HUD in Games:</strong> never steals focus or intercepts clicks while gaming.",
        "🛡️ <strong>1-Click USB & Wireless Mouse Shield:</strong> disables USB selective suspend, hub power-off, PCIe ASPM, and aggressive 2.4 GHz Wi-Fi scans."
      ]
    }
  };

  let _rnModalPendingAck = false;
  function openReleaseNotesModal(version, prevVersion, isAuto) {
    const modal = $("releaseNotesModal");
    if (!modal) return;
    const isEn = state.lang === "en-US";
    const cleanVer = String(version || "1.0.11").replace(/^v/i, "");
    const entry = RELEASE_NOTES_CATALOG[cleanVer] || {
      titlePt: `🎉 Novidades do VoltPulse v${cleanVer}`,
      titleEn: `🎉 What's New in VoltPulse v${cleanVer}`,
      subPt: "Seu VoltPulse foi atualizado com melhorias de desempenho, estabilidade e segurança.",
      subEn: "Your VoltPulse was updated with performance, stability, and security improvements.",
      itemsPt: [
        "⚡ Melhorias gerais de telemetria, eficiência Eco e estabilidade no Windows.",
        "📋 Confira o changelog completo clicando em <strong>Ver Release no GitHub ↗</strong>."
      ],
      itemsEn: [
        "⚡ General telemetry, Safe Eco efficiency, and Windows stability improvements.",
        "📋 Check the full changelog via <strong>View Release on GitHub ↗</strong>."
      ]
    };

    _rnModalPendingAck = !!isAuto;
    if ($("rnVersionBadge")) $("rnVersionBadge").textContent = `v${cleanVer}`;
    const upTag = $("rnUpgradeTag");
    if (upTag) {
      if (prevVersion && prevVersion !== cleanVer) {
        upTag.textContent = isEn ? `Updated from v${prevVersion}` : `Atualizado de v${prevVersion}`;
        upTag.classList.remove("hidden");
      } else {
        upTag.classList.add("hidden");
      }
    }
    if ($("rnTitle")) $("rnTitle").textContent = isEn ? entry.titleEn : entry.titlePt;
    if ($("rnSubtitle")) $("rnSubtitle").textContent = isEn ? entry.subEn : entry.subPt;
    if ($("rnList")) {
      const items = isEn ? entry.itemsEn : entry.itemsPt;
      $("rnList").innerHTML = items.map((html) => `<li><span>${html}</span></li>`).join("");
    }
    if ($("btnRnAck")) $("btnRnAck").textContent = isEn ? "Got it, continue ✓" : "Entendi, continuar ✓";
    if ($("btnRnGitHub")) {
      $("btnRnGitHub").textContent = isEn ? "View Release on GitHub ↗" : "Ver Release no GitHub ↗";
      $("btnRnGitHub").onclick = () => {
        sendHost({ action: "openUrl", url: `https://github.com/luanwsantos97/VoltPulse/releases/tag/v${cleanVer}` });
      };
    }
    modal.classList.remove("hidden");
  }

  function closeReleaseNotesModal(ack) {
    const modal = $("releaseNotesModal");
    if (modal) modal.classList.add("hidden");
    if (ack || _rnModalPendingAck) {
      _rnModalPendingAck = false;
      if (state.payload && state.payload.Settings && state.payload.AppVersion) {
        state.payload.Settings.LastSeenVersion = state.payload.AppVersion;
      }
      sendHost({ action: "ackReleaseNotes" });
    }
  }

  if ($("btnRnAck")) $("btnRnAck").addEventListener("click", () => closeReleaseNotesModal(true));
  if ($("btnRnClose")) $("btnRnClose").addEventListener("click", () => closeReleaseNotesModal(true));
  if ($("releaseNotesModal")) {
    $("releaseNotesModal").addEventListener("click", (ev) => {
      if (ev.target === $("releaseNotesModal")) closeReleaseNotesModal(true);
    });
  }

  function maybeShowReleaseNotes(payload) {
    if (state.releaseNotesChecked) return;
    if (!payload || !payload.AppVersion || !payload.Settings) return;
    if (!isHost) {
      const p = new URLSearchParams(window.location.search || "");
      if (p.get("whatsnew") === "1") {
        state.releaseNotesChecked = true;
        openReleaseNotesModal(payload.AppVersion, "1.0.4", true);
      }
      return;
    }
    state.releaseNotesChecked = true;
    const lastSeen = String(payload.Settings.LastSeenVersion || "").trim();
    const curVer = String(payload.AppVersion || "").trim();
    if (curVer && lastSeen !== curVer) {
      openReleaseNotesModal(curVer, lastSeen, true);
    }
  }

  // ==================== MOTOR DA TELA VERIFICAR (DRIVER BOOSTER × VOLTPULSE) ====================
  function buildScanDiagnostics(payload) {
    const t = payload.Telemetry || {};
    const cfg = payload.Settings || {};
    const tu = payload.Tuning || {};
    const gm = payload.GameMode || {};
    const recs = [];
    const oks = [];
    let score = 100;

    if (!t.IsAdmin) {
      score -= 15;
      recs.push({
        id: "action_admin",
        kind: "action",
        icon: "🔐",
        tone: "warn",
        title: "Executar em Modo Administrador",
        desc: "Libera leitura completa da CPU, voltagens da placa-mãe, SSD e contador de FPS seguro.",
        impact: "Essencial",
        impactCls: "warn",
        btnLabel: "Reiniciar Admin"
      });
    } else {
      oks.push("✓ Modo Admin");
    }

    if (!t.PawnIoInstalled) {
      score -= 10;
      recs.push({
        id: "action_pawnio",
        kind: "action",
        icon: "🧩",
        tone: "warn",
        title: "Instalar Driver Assinado PawnIO",
        desc: "Necessário para leitura precisa de temperatura, VCore e consumo (Watts) da CPU.",
        impact: "Sensores",
        impactCls: "warn",
        btnLabel: "Instalar"
      });
    } else {
      oks.push("✓ Driver PawnIO");
    }

    if (tu.ActiveProfile === "stock" && !gm.Active) {
      score -= 18;
      recs.push({
        id: "eco_profile",
        kind: "auto",
        checked: true,
        icon: "🌿",
        tone: "green",
        title: "Ativar Perfil Eco Inteligente (CPU EPP + GPU -15%)",
        desc: "Reduz picos de voltagem, temperatura em até 15 °C e 25–35% do consumo no dia a dia mantendo alta fluidez.",
        impact: "-25% a 35% W",
        impactCls: ""
      });
    } else {
      oks.push(`✓ Perfil ${String(tu.ActiveProfile || "eco").toUpperCase()}`);
    }

    if (!cfg.AutoEcoOutsideGames) {
      score -= 12;
      recs.push({
        id: "auto_eco_games",
        kind: "auto",
        checked: true,
        icon: "🎮",
        tone: "green",
        title: "Ativar \"Eco fora de Jogos\" Automático",
        desc: "Mantém o PC economizando energia no uso normal e libera 100% Stock automaticamente ao abrir um jogo.",
        impact: "Automático",
        impactCls: "cyan"
      });
    } else {
      oks.push("✓ Eco fora de Jogos");
    }

    if (!cfg.AutoIdleEco) {
      score -= 8;
      recs.push({
        id: "idle_afk",
        kind: "auto",
        checked: true,
        icon: "💤",
        tone: "green",
        title: "Ativar Modo Idle (AFK) após 10 minutos",
        desc: "Entra em Ultra Silencioso quando você sai da cadeira e restaura instantaneamente ao mexer no mouse.",
        impact: "Economia AFK",
        impactCls: ""
      });
    } else {
      oks.push("✓ Modo Idle AFK");
    }

    if (!cfg.ThermalGuardEnabled) {
      score -= 10;
      recs.push({
        id: "thermal_guard",
        kind: "auto",
        checked: true,
        icon: "🔥",
        tone: "warn",
        title: "Ativar Proteção Térmica (Thermal Guard 85 °C)",
        desc: "Reduz automaticamente a potência caso CPU ou GPU ultrapassem o limite seguro por 15s.",
        impact: "Proteção",
        impactCls: "warn"
      });
    } else {
      oks.push("✓ Thermal Guard");
    }

    if (!cfg.UltraLowBackgroundMode || !cfg.MinimizeToTrayOnClose) {
      score -= 8;
      recs.push({
        id: "ultra_low_bg",
        kind: "auto",
        checked: true,
        icon: "🍃",
        tone: "green",
        title: "Ativar Modo Ultra-Leve na Bandeja (-90% escritas SSD)",
        desc: "Congela o WebView2 ao fechar no X, aplica EcoQoS e reduz drasticamente escritas no SSD.",
        impact: "-90% SSD I/O",
        impactCls: "cyan"
      });
    } else {
      oks.push("✓ Ultra-Leve na Bandeja");
    }

    if (!cfg.AutoGameMode) {
      score -= 5;
      recs.push({
        id: "auto_game",
        kind: "auto",
        checked: true,
        icon: "🕹️",
        tone: "",
        title: "Ativar Detecção Automática de Jogos & FPS Seguro",
        desc: "Mede o custo real de cada partida e habilita o contador de FPS seguro (ETW) no Mini Widget.",
        impact: "Gaming",
        impactCls: "cyan"
      });
    }

    if (!cfg.RestoreStockOnExit) {
      score -= 4;
      recs.push({
        id: "restore_stock_exit",
        kind: "auto",
        checked: true,
        icon: "🛡️",
        tone: "",
        title: "Restaurar Padrão de Fábrica (Stock) ao Sair",
        desc: "Garante que todas as políticas de energia voltem ao padrão original ao encerrar o VoltPulse.",
        impact: "Segurança",
        impactCls: ""
      });
    }

    // Diagnósticos térmicos e de SSD
    const maxT = Math.max(t.CpuTempC || 0, t.GpuTempC || 0);
    if (maxT >= (cfg.TempWarningC || 75)) {
      score -= 10;
      recs.push({
        id: "goto_thermals",
        kind: "nav",
        target: "thermals",
        icon: "🌡️",
        tone: "warn",
        title: `Temperatura elevada detectada (${fmtNum(maxT, 0)} °C)`,
        desc: "Verifique os sensores térmicos, ventilação do gabinete ou ative o perfil Eco Inteligente.",
        impact: "Atenção",
        impactCls: "warn",
        btnLabel: "Ver Temperaturas"
      });
    } else if (maxT > 0) {
      oks.push(`✓ Temps ${fmtNum(t.CpuTempC || 0, 0)}°/${fmtNum(t.GpuTempC || 0, 0)}°`);
    }

    if (t.MinDiskHealthPercent !== null && t.MinDiskHealthPercent !== undefined) {
      if (t.MinDiskHealthPercent < 30) {
        score -= 12;
        recs.push({
          id: "goto_disks",
          kind: "nav",
          target: "disks",
          icon: "💾",
          tone: "warn",
          title: `Saúde do SSD baixa (${t.MinDiskHealthPercent}%)`,
          desc: "Recomendamos conferir os atributos S.M.A.R.T. e manter backup atualizado dos seus arquivos.",
          impact: "Backup",
          impactCls: "warn",
          btnLabel: "Ver SSD"
        });
      } else {
        oks.push(`✓ SSD ${t.MinDiskHealthPercent}%`);
      }
    }

    // Aviso de calibração padrão (tarifa/PSU nunca editados)
    if (Math.abs((cfg.TariffPerKwh || 0.85) - 0.85) < 0.001 && (cfg.PsuEfficiencyPercent || 85) === 85) {
      recs.push({
        id: "goto_settings",
        kind: "nav",
        target: "settings",
        icon: "⚡",
        tone: "",
        title: "Calibre sua Tarifa de Luz (R$/kWh) e Selo da Fonte PSU",
        desc: "Os valores ainda estão no padrão (R$ 0,85 e 85%). Calibrar com sua conta deixa o custo em Reais super preciso.",
        impact: "Precisão",
        impactCls: "cyan",
        btnLabel: "Configurar"
      });
    }

    // Processo pesado agora
    const topProc = (t.TopProcesses || []).find((p) => p.CpuPercent >= 25);
    if (topProc) {
      recs.push({
        id: "goto_system",
        kind: "nav",
        target: "system",
        icon: "🔍",
        tone: "warn",
        title: `Alto uso de CPU agora: ${topProc.Name} (${fmtNum(topProc.CpuPercent, 0)}%)`,
        desc: "Este processo está puxando mais energia neste momento. Veja o ranking completo em Sistema & Rede.",
        impact: "Consumo",
        impactCls: "warn",
        btnLabel: "Inspecionar"
      });
    }

    score = Math.max(20, Math.min(100, score));
    return { score, recs, oks };
  }

  function renderScanResults(payload) {
    if (!payload || !state.scanCompleted) return;
    const diag = buildScanDiagnostics(payload);
    const autoRecs = diag.recs.filter((r) => r.kind === "auto");

    const arc = $("scanScoreArc");
    const arcLen = 264;
    if (arc) {
      arc.style.strokeDashoffset = String(arcLen - (arcLen * diag.score) / 100);
      arc.style.stroke = diag.score >= 85 ? "var(--green)" : (diag.score >= 60 ? "var(--amber)" : "var(--rose)");
    }
    if ($("scanScoreVal")) $("scanScoreVal").textContent = String(diag.score);

    if ($("scanResTitle")) {
      $("scanResTitle").textContent = autoRecs.length > 0
        ? `Encontramos ${autoRecs.length} melhoria${autoRecs.length > 1 ? "s" : ""} segura${autoRecs.length > 1 ? "s" : ""} para o seu PC`
        : "🎉 Seu PC está otimizado e protegido!";
    }
    if ($("scanResSub")) {
      $("scanResSub").textContent = autoRecs.length > 0
        ? "Marque as opções desejadas e clique em Otimizar Selecionados para aplicar tudo em 1 clique."
        : "Todas as proteções térmicas, automações Eco e otimizações de SSD já estão ativas.";
    }
    if ($("scanOkStrip")) {
      $("scanOkStrip").innerHTML = diag.oks.map((ok) => `<span class="scan-ok-pill">${esc(ok)}</span>`).join("");
    }
    if ($("scanRecCountBadge")) {
      $("scanRecCountBadge").textContent = diag.recs.length === 0 ? "Tudo 100%" : `${diag.recs.length} item(ns)`;
    }
    if ($("btnApplyAllRecs")) {
      $("btnApplyAllRecs").classList.toggle("hidden", autoRecs.length === 0);
      $("btnApplyAllRecs").textContent = `⚡ Otimizar Selecionados (${autoRecs.length})`;
    }

    const listEl = $("scanRecsList");
    if (!listEl) return;
    if (diag.recs.length === 0) {
      listEl.innerHTML = '<div class="scan-rec-item"><div class="scan-rec-ico green">✅</div><div class="scan-rec-body"><div class="scan-rec-title">Nenhuma pendência encontrada!</div><div class="scan-rec-desc">Seu computador já está configurado com eficiência máxima, proteção térmica e economia de SSD.</div></div></div>';
      return;
    }

    listEl.innerHTML = diag.recs.map((r) => {
      const chkHtml = r.kind === "auto"
        ? `<input type="checkbox" class="scan-rec-chk" data-opt-id="${esc(r.id)}" ${r.checked ? "checked" : ""} />`
        : "";
      const btnHtml = r.kind === "auto"
        ? `<button type="button" class="btn btn-primary btn-sm" data-apply-one="${esc(r.id)}">Aplicar</button>`
        : `<button type="button" class="btn btn-ghost btn-sm" data-rec-action="${esc(r.id)}" data-rec-target="${esc(r.target || "")}">${esc(r.btnLabel || "Abrir")}</button>`;
      return `
        <div class="scan-rec-item">
          ${chkHtml}
          <div class="scan-rec-ico ${esc(r.tone)}">${r.icon}</div>
          <div class="scan-rec-body">
            <div class="scan-rec-title">
              <span>${esc(r.title)}</span>
              <span class="scan-impact-chip ${esc(r.impactCls)}">${esc(r.impact)}</span>
            </div>
            <div class="scan-rec-desc">${esc(r.desc)}</div>
          </div>
          ${btnHtml}
        </div>
      `;
    }).join("");

    listEl.querySelectorAll("[data-apply-one]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.lastOptimizedAt = new Date();
        sendHost({ action: "applySmartOptimize", items: [btn.dataset.applyOne] });
        showToast("✓ Otimização aplicada com segurança!");
      });
    });
    listEl.querySelectorAll("[data-rec-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const act = btn.dataset.recAction;
        if (act === "action_admin") sendHost({ action: "restartAdmin" });
        else if (act === "action_pawnio") sendHost({ action: "installDeps" });
        else if (btn.dataset.recTarget) switchView(btn.dataset.recTarget);
      });
    });
  }

  function runSmartScan() {
    if (state.scanning) return;
    state.scanning = true;
    state.scanCompleted = false;
    if ($("scanHeroStage")) $("scanHeroStage").classList.remove("hidden");
    if ($("scanResultsStage")) $("scanResultsStage").classList.add("hidden");
    if ($("mainTopbar")) $("mainTopbar").classList.add("hidden");

    const orb = $("btnRunScan");
    const lbl = $("scanOrbLabel");
    const cap = $("scanStepCaption");
    if (orb) orb.classList.add("scanning");

    const steps = [
      { pct: "22%", msg: "Analisando consumo na tomada e calibração (PSU / Tarifa)..." },
      { pct: "48%", msg: "Verificando eficiência da CPU (Speed Shift EPP) e GPU..." },
      { pct: "72%", msg: "Checando temperaturas, Thermal Guard e voltagens..." },
      { pct: "91%", msg: "Inspecionando saúde S.M.A.R.T. dos SSDs e processos..." },
      { pct: "100%", msg: "Gerando recomendações seguras de otimização..." }
    ];

    let idx = 0;
    const tick = () => {
      if (idx < steps.length) {
        if (lbl) lbl.textContent = steps[idx].pct;
        if (cap) cap.textContent = steps[idx].msg;
        idx++;
        setTimeout(tick, 310);
      } else {
        state.scanning = false;
        state.scanCompleted = true;
        if (orb) orb.classList.remove("scanning");
        if (lbl) lbl.textContent = "VERIFICAR";
        if (cap) cap.textContent = "Análise 100% segura • Energia, Eco, Temperaturas & SSD";
        if ($("scanHeroStage")) $("scanHeroStage").classList.add("hidden");
        if ($("scanResultsStage")) $("scanResultsStage").classList.remove("hidden");
        if ($("mainTopbar")) $("mainTopbar").classList.remove("hidden");
        if (state.payload) renderScanResults(state.payload);
      }
    };
    tick();
  }

  function returnToScanWithAppliedStatus(count) {
    state.scanCompleted = false;
    state.lastOptimizedAt = new Date();
    if (count > 0) state.lastOptimizedCount = (state.lastOptimizedCount || 0) + count;
    if ($("scanResultsStage")) $("scanResultsStage").classList.add("hidden");
    if ($("scanHeroStage")) $("scanHeroStage").classList.remove("hidden");
    if ($("mainTopbar") && state.view === "scan") $("mainTopbar").classList.add("hidden");
    if (state.payload) renderScanLive(state.payload);
  }

  if ($("btnRunScan")) $("btnRunScan").addEventListener("click", runSmartScan);
  if ($("btnRunScanAlt")) $("btnRunScanAlt").addEventListener("click", runSmartScan);
  if ($("btnRescan")) $("btnRescan").addEventListener("click", runSmartScan);
  if ($("btnBackToScan")) $("btnBackToScan").addEventListener("click", () => returnToScanWithAppliedStatus(0));
  if ($("btnApplyAllRecs")) {
    $("btnApplyAllRecs").addEventListener("click", () => {
      const selected = Array.from(document.querySelectorAll(".scan-rec-chk:checked"))
        .map((c) => c.dataset.optId)
        .filter(Boolean);
      if (selected.length === 0) {
        showToast("Selecione pelo menos 1 item para otimizar.");
        return;
      }
      state.lastOptimizedAt = new Date();
      state.lastOptimizedCount = (state.lastOptimizedCount || 0) + selected.length;
      sendHost({ action: "applySmartOptimize", items: selected });
      showToast(`⚡ ${selected.length} otimização(ões) aplicadas com segurança!`);
    });
  }

  if ($("btnCheckUpdates")) {
    $("btnCheckUpdates").addEventListener("click", () => {
      showToast("Verificando atualizações no GitHub...");
      sendHost({ action: "checkUpdates" });
    });
  }

  // Theme picker swatches
  document.querySelectorAll(".theme-swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      const th = sw.dataset.themeVal;
      applyTheme(th);
      if ($("setTheme")) $("setTheme").value = th;
      if (state.payload && state.payload.Settings) {
        state.payload.Settings.Theme = th;
        sendHost({ action: "saveSettings", settings: state.payload.Settings });
      }
      redrawAllCharts();
    });
  });

  $("btnThemeToggle").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") || "dark";
    const idx = THEMES.indexOf(cur);
    const next = THEMES[(idx + 1) % THEMES.length];
    applyTheme(next);
    if (state.payload && state.payload.Settings) {
      state.payload.Settings.Theme = next;
      if ($("setTheme")) $("setTheme").value = next;
      sendHost({ action: "saveSettings", settings: state.payload.Settings });
    }
    redrawAllCharts();
  });

  function applyTheme(theme) {
    const safe = THEMES.includes(theme) ? theme : "dark";
    document.documentElement.setAttribute("data-theme", safe);
    document.querySelectorAll(".theme-swatch").forEach((sw) => {
      sw.classList.toggle("active", sw.dataset.themeVal === safe);
    });
    const icon = $("themeIcon");
    if (safe === "light") {
      icon.innerHTML = '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>';
    } else {
      icon.innerHTML = '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
    }
  }

  // Eco & Safe Tuning controls
  function sendEcoAutomations() {
    sendHost({
      action: "saveEcoAutomations",
      autoEcoOutsideGames: $("chkAutoEcoOutsideGames") ? $("chkAutoEcoOutsideGames").checked : false,
      autoIdleEco: $("chkAutoIdleEco") ? $("chkAutoIdleEco").checked : false,
      autoIdleMinutes: $("numIdleMins") ? (parseInt($("numIdleMins").value, 10) || 10) : 10,
      thermalGuardEnabled: $("chkThermalGuard") ? $("chkThermalGuard").checked : true,
      thermalGuardLimitC: $("numThermalGuardC") ? (parseFloat($("numThermalGuardC").value) || 85) : 85
    });
  }

  function markTuningDirty() {
    state.tuningDirty = true;
    if ($("tunLastMsg")) $("tunLastMsg").textContent = "Alterações pendentes — clique em Aplicar Ajuste Seguro";
  }

  document.querySelectorAll(".profile-card[data-prof]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tuningDirty = false;
      const prof = btn.dataset.prof;
      const autoEco = $("chkAutoEcoOutsideGames") ? $("chkAutoEcoOutsideGames").checked : false;
      sendHost({ action: "applyTuningProfile", profile: prof, autoEco });
      showToast(`Perfil ${prof.toUpperCase()} aplicado com segurança!`);
    });
  });

  ["chkAutoEcoOutsideGames", "chkAutoIdleEco", "numIdleMins", "chkThermalGuard", "numThermalGuardC"].forEach((id) => {
    if ($(id)) {
      $(id).addEventListener("change", () => {
        sendEcoAutomations();
        showToast("Automação Eco salva!");
      });
    }
  });

  if ($("tunCpuPct")) {
    $("tunCpuPct").addEventListener("input", () => {
      markTuningDirty();
      $("tunCpuPctLabel").textContent = `${$("tunCpuPct").value}%`;
    });
  }
  if ($("tunCpuEpp")) {
    $("tunCpuEpp").addEventListener("input", () => {
      markTuningDirty();
      $("tunCpuEppLabel").textContent = `${$("tunCpuEpp").value}`;
    });
  }
  if ($("tunCpuBoost")) {
    $("tunCpuBoost").addEventListener("change", markTuningDirty);
  }
  if ($("chkTunPassive")) {
    $("chkTunPassive").addEventListener("change", markTuningDirty);
  }
  if ($("chkTunAspm")) {
    $("chkTunAspm").addEventListener("change", markTuningDirty);
  }
  if ($("tunGpuPct")) {
    $("tunGpuPct").addEventListener("input", () => {
      markTuningDirty();
      const v = parseInt($("tunGpuPct").value, 10) || 100;
      $("tunGpuPctLabel").textContent = `${v}% (${v === 100 ? "Stock" : (v - 100) + "%"})`;
    });
  }
  if ($("btnApplyCustomTuning")) {
    $("btnApplyCustomTuning").addEventListener("click", () => {
      state.tuningDirty = false;
      sendHost({
        action: "applyTuningCustom",
        cpuMaxPercent: parseInt($("tunCpuPct").value, 10) || 99,
        cpuBoostMode: parseInt($("tunCpuBoost").value, 10),
        cpuEpp: $("tunCpuEpp") ? (parseInt($("tunCpuEpp").value, 10) || 0) : 0,
        passiveCooling: $("chkTunPassive") ? $("chkTunPassive").checked : false,
        pcieAspmEco: $("chkTunAspm") ? $("chkTunAspm").checked : false,
        gpuPowerPercent: parseInt($("tunGpuPct").value, 10) || 85,
        autoEco: $("chkAutoEcoOutsideGames") ? $("chkAutoEcoOutsideGames").checked : false
      });
      showToast("Ajuste seguro aplicado!");
    });
  }
  if ($("btnRestoreStock")) {
    $("btnRestoreStock").addEventListener("click", () => {
      state.tuningDirty = false;
      sendHost({ action: "restoreStockTuning" });
      showToast("Padrão de fábrica (Stock) restaurado!");
    });
  }

  // Filters
  $("filterTempCat").addEventListener("change", () => state.payload && renderThermals(state.payload));
  $("filterVoltCat").addEventListener("change", () => state.payload && renderVoltages(state.payload));
  $("searchVoltage").addEventListener("input", () => state.payload && renderVoltages(state.payload));

  // Energy actions
  $("btnExportCsv").addEventListener("click", () => sendHost({ action: "exportCsv" }));
  $("btnOpenFolder").addEventListener("click", () => sendHost({ action: "openDataDir" }));
  if ($("btnPawnLink")) {
    $("btnPawnLink").addEventListener("click", () => sendHost({ action: "openUrl", url: "https://pawnio.eu/" }));
  }
  if ($("btnInstallDeps")) {
    $("btnInstallDeps").addEventListener("click", () => sendHost({ action: "installDeps" }));
  }
  if ($("setAutoUpdates")) {
    $("setAutoUpdates").addEventListener("change", () => {
      if (state.payload && state.payload.Settings) {
        state.payload.Settings.AutoCheckUpdates = $("setAutoUpdates").checked;
        sendHost({ action: "saveSettings", settings: state.payload.Settings });
        showToast($("setAutoUpdates").checked ? "Verificação automática de atualizações ativada." : "Verificação automática de atualizações desativada.");
      }
    });
  }

  $("btnClearHistory").addEventListener("click", () => {
    openModal(
      "Zerar histórico de energia?",
      "Todos os registros diários de consumo acumulados serão apagados permanentemente.",
      () => {
        sendHost({ action: "clearHistory" });
        showToast("Histórico zerado.");
      }
    );
  });

  // Modal
  let modalOnConfirm = null;
  function openModal(title, body, onConfirm) {
    $("modalTitle").textContent = title;
    $("modalBody").textContent = body;
    modalOnConfirm = onConfirm;
    $("confirmModal").classList.remove("hidden");
  }
  $("modalCancel").addEventListener("click", () => $("confirmModal").classList.add("hidden"));
  $("modalConfirm").addEventListener("click", () => {
    $("confirmModal").classList.add("hidden");
    if (modalOnConfirm) modalOnConfirm();
  });

  // Simulator
  function updateSimulator() {
    const hrs = Number($("simHours").value) || 8;
    const watts = Number($("simWatts").value) || 150;
    const tariff = (state.payload && state.payload.Settings && state.payload.Settings.TariffPerKwh) || 0.85;
    const cur = (state.payload && state.payload.Settings && state.payload.Settings.CurrencySymbol) || "R$";

    $("simHoursLabel").textContent = `${hrs} h/dia`;
    $("simWattsLabel").textContent = `${watts} W`;

    const dayKwh = (watts * hrs) / 1000;
    const weekKwh = dayKwh * 7;
    const monthKwh = dayKwh * 30;

    $("simDayCost").textContent = fmtMoney(dayKwh * tariff, cur);
    $("simDayKwh").textContent = `${fmtNum(dayKwh, 2)} kWh`;
    $("simWeekCost").textContent = fmtMoney(weekKwh * tariff, cur);
    $("simWeekKwh").textContent = `${fmtNum(weekKwh, 2)} kWh`;
    $("simMonthCost").textContent = fmtMoney(monthKwh * tariff, cur);
    $("simMonthKwh").textContent = `${fmtNum(monthKwh, 1)} kWh`;
  }

  $("simHours").addEventListener("input", updateSimulator);
  $("simWatts").addEventListener("input", updateSimulator);
  $("simUseCurrent").addEventListener("click", () => {
    if (!state.payload) return;
    $("simWatts").value = Math.round(state.payload.Telemetry.EstimatedWallWatts / 10) * 10 || 100;
    updateSimulator();
  });
  $("simUseTodayAvg").addEventListener("click", () => {
    if (!state.payload) return;
    const avg = state.payload.Summary.TodayAvgWatts || state.payload.Telemetry.EstimatedWallWatts;
    $("simWatts").value = Math.round(avg / 10) * 10 || 100;
    updateSimulator();
  });
  document.querySelectorAll("[data-simw]").forEach((b) => {
    b.addEventListener("click", () => {
      $("simWatts").value = b.dataset.simw;
      updateSimulator();
    });
  });

  // Settings presets & save
  document.querySelectorAll("[data-set-eff]").forEach((b) => {
    b.addEventListener("click", () => { $("setPsuEff").value = b.dataset.setEff; });
  });
  document.querySelectorAll("[data-set-base]").forEach((b) => {
    b.addEventListener("click", () => { $("setBaseWatts").value = b.dataset.setBase; });
  });

  $("btnSaveSettings").addEventListener("click", () => {
    const newSettings = {
      TariffPerKwh: parseFloat($("setTariff").value) || 0.20,
      CurrencySymbol: ($("setCurrency").value || "$").trim(),
      CurrencyCode: ($("setCurrencyPreset") && $("setCurrencyPreset").value !== "CUSTOM") ? $("setCurrencyPreset").value : "",
      PsuEfficiencyPercent: parseFloat($("setPsuEff").value) || 85,
      BaseSystemWatts: parseFloat($("setBaseWatts").value) || 30,
      PollIntervalSeconds: parseInt($("setInterval").value, 10) || 2,
      TempWarningC: parseFloat($("setTempWarn").value) || 75,
      TempCriticalC: parseFloat($("setTempCrit").value) || 88,
      MinimizeToTrayOnClose: $("setMinTray").checked,
      StartWithWindows: $("setStartWin").checked,
      Theme: ($("setTheme") && $("setTheme").value) ? $("setTheme").value : "dark",
      StartView: ($("setStartView") && $("setStartView").value) ? $("setStartView").value : "monitor",
      Language: ($("setLang") && $("setLang").value) ? $("setLang").value : state.lang,
      EnableAlerts: $("setAlerts") ? $("setAlerts").checked : true,
      MonthlyBudgetAlert: $("setBudget") ? (parseFloat($("setBudget").value) || 0) : 0,
      ShowOverlay: $("setShowOverlay") ? $("setShowOverlay").checked : false,
      AutoGameMode: $("setAutoGame") ? $("setAutoGame").checked : true,
      AutoOverlayInGame: $("setAutoOverlayGame") ? $("setAutoOverlayGame").checked : false,
      QuietStart: $("setQuietStart") ? $("setQuietStart").checked : true,
      TrayIconMode: ($("setTrayMode") && $("setTrayMode").value) ? $("setTrayMode").value : "logo",
      LocalApiEnabled: $("setLocalApi") ? $("setLocalApi").checked : false,
      LocalApiPort: $("setApiPort") ? (parseInt($("setApiPort").value, 10) || 48731) : 48731,
      AutoCheckUpdates: $("setAutoUpdates") ? $("setAutoUpdates").checked : true,
      RestoreStockOnExit: $("setRestoreStockExit") ? $("setRestoreStockExit").checked : true,
      UltraLowBackgroundMode: $("setUltraLowBg") ? $("setUltraLowBg").checked : true
    };
    applyTheme(newSettings.Theme);
    applyLanguage(newSettings.Language);
    if (isHost) {
      sendHost({ action: "saveSettings", settings: newSettings });
    } else if (state.payload) {
      state.payload.Settings = newSettings;
      render(state.payload);
    }
    $("saveHint").textContent = "✓";
    showToast(tr("saved_toast"));
    setTimeout(() => { $("saveHint").textContent = ""; }, 2500);
  });

  // RENDER MAIN PAYLOAD
  function render(payload) {
    state.payload = payload;
    const t = payload.Telemetry;
    const s = payload.Summary;
    const cfg = payload.Settings;
    const cur = cfg.CurrencySymbol || "R$";

    if (!state.settingsLoaded) {
      state.settingsLoaded = true;
      applyTheme(cfg.Theme || "dark");
      applyLanguage(cfg.Language || "en-US");
      $("setTariff").value = cfg.TariffPerKwh;
      $("setCurrency").value = cur;
      if ($("setCurrencyPreset")) {
        const matchCur = CURRENCIES.find((c) => c.code === cfg.CurrencyCode);
        $("setCurrencyPreset").value = matchCur ? matchCur.code : "CUSTOM";
      }
      $("setPsuEff").value = cfg.PsuEfficiencyPercent;
      $("setBaseWatts").value = cfg.BaseSystemWatts;
      $("setInterval").value = cfg.PollIntervalSeconds;
      $("setTempWarn").value = cfg.TempWarningC;
      $("setTempCrit").value = cfg.TempCriticalC;
      $("setMinTray").checked = !!cfg.MinimizeToTrayOnClose;
      $("setStartWin").checked = !!cfg.StartWithWindows;
      $("setTheme").value = cfg.Theme || "dark";
      if ($("setStartView")) $("setStartView").value = cfg.StartView === "scan" ? "scan" : "monitor";
      if ($("setLang")) $("setLang").value = state.lang;
      if (!state.initialViewApplied) {
        state.initialViewApplied = true;
        switchView(cfg.StartView === "scan" ? "scan" : "overview");
      }
      if ($("setAlerts")) $("setAlerts").checked = cfg.EnableAlerts !== false;
      if ($("setBudget")) $("setBudget").value = cfg.MonthlyBudgetAlert || 0;
      if ($("setShowOverlay")) $("setShowOverlay").checked = !!cfg.ShowOverlay;
      if ($("setAutoGame")) $("setAutoGame").checked = cfg.AutoGameMode !== false;
      if ($("setAutoOverlayGame")) $("setAutoOverlayGame").checked = !!cfg.AutoOverlayInGame;
      if ($("setQuietStart")) $("setQuietStart").checked = cfg.QuietStart !== false;
      if ($("setTrayMode")) $("setTrayMode").value = cfg.TrayIconMode || "logo";
      if ($("setLocalApi")) $("setLocalApi").checked = !!cfg.LocalApiEnabled;
      if ($("setApiPort")) $("setApiPort").value = cfg.LocalApiPort || 48731;
      if ($("setAutoUpdates")) $("setAutoUpdates").checked = cfg.AutoCheckUpdates !== false;
      if ($("setRestoreStockExit")) $("setRestoreStockExit").checked = cfg.RestoreStockOnExit !== false;
      if ($("setUltraLowBg")) $("setUltraLowBg").checked = cfg.UltraLowBackgroundMode !== false;
    }

    if ($("apiUrlHint")) {
      const port = cfg.LocalApiPort || 48731;
      $("apiUrlHint").textContent = `http://127.0.0.1:${port}/api/telemetry` + (payload.LocalApiRunning ? " (Online)" : "");
    }
    if ($("titlebarVer") && payload.AppVersion) {
      $("titlebarVer").textContent = "v" + payload.AppVersion;
    }
    if ($("titlebarGameBadge")) {
      const gm = payload.GameMode;
      const active = !!(gm && gm.Active);
      $("titlebarGameBadge").classList.toggle("hidden", !active);
      if (active) $("titlebarGameBadge").textContent = `🎮 ${gm.GameName || "Modo Jogo"}`;
    }
    if ($("titlebarUpdateBtn")) {
      const upd = payload.Update;
      const hasUpd = !!(upd && upd.UpdateAvailable);
      $("titlebarUpdateBtn").classList.toggle("hidden", !hasUpd);
      if (hasUpd) $("titlebarUpdateBtn").textContent = `↑ Atualizar para v${upd.LatestVersion}`;
    }
    if ($("winMaxIcon")) {
      $("winMaxIcon").innerHTML = payload.IsMaximized
        ? '<rect x="1.5" y="3.5" width="7" height="7" fill="none" stroke="currentColor" stroke-width="1.2"/><polyline points="3.5,3.5 3.5,1.5 10.5,1.5 10.5,8.5 8.5,8.5" fill="none" stroke="currentColor" stroke-width="1.2"/>'
        : '<rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.3"/>';
    }

    if ($("btnOverlayToggle")) {
      $("btnOverlayToggle").classList.toggle("active-toggle", !!cfg.ShowOverlay);
    }
    if ($("setShowOverlay") && document.activeElement !== $("setShowOverlay")) {
      $("setShowOverlay").checked = !!cfg.ShowOverlay;
    }

    if (payload.AppVersion) $("appVersionBadge").textContent = "v" + payload.AppVersion;

    // Header
    const gpuDisplayName = t.GpuIsIntegrated && t.GpuName && t.GpuName.toLowerCase().indexOf("integr") < 0
      ? `${t.GpuName} (Integrada)`
      : t.GpuName;
    $("hwStrip").textContent = `${t.CpuName}  •  ${gpuDisplayName}  •  ${t.MotherboardName}`;
    $("badgeLastUpdate").textContent = t.TimeLabel || "--:--:--";

    const badgeAdmin = $("badgeAdmin");
    if (badgeAdmin) {
      if (t.IsAdmin) {
        badgeAdmin.textContent = t.PawnIoInstalled ? "● Modo Admin • PawnIO OK" : "● Modo Admin";
        badgeAdmin.className = "tb-admin-chip";
      } else {
        badgeAdmin.textContent = "⚠ Sem Admin";
        badgeAdmin.className = "tb-admin-chip warn";
      }
    }

    // Banner (Admin / PawnIO)
    const banner = $("alertBanner");
    const bannerTxt = $("alertBannerText");
    const bannerAct = $("alertBannerAction");
    if (!t.IsAdmin) {
      banner.classList.remove("hidden");
      bannerTxt.textContent = "Execute em Modo Administrador para liberar todos os sensores de voltagem da placa-mãe e potência/temperatura da CPU.";
      bannerAct.textContent = "Reiniciar como Admin";
      bannerAct.onclick = () => sendHost({ action: "restartAdmin" });
    } else if (!t.PawnIoInstalled && t.CpuWatts === 0 && t.CpuTempC === null) {
      banner.classList.remove("hidden");
      bannerTxt.textContent = "Driver PawnIO não detectado. Instale automaticamente para liberar sensores da CPU, placa-mãe e SSD/NVMe.";
      bannerAct.textContent = "Instalar PawnIO Agora";
      bannerAct.onclick = () => sendHost({ action: "installDeps" });
    } else {
      banner.classList.add("hidden");
    }

    // Sidebar status
    $("liveDot").className = "status-dot " + (t.Paused ? "paused" : "live");
    $("btnPauseText").textContent = t.Paused ? tr("paused") : tr("live");
    $("sideWatts").textContent = `${fmtNum(t.EstimatedWallWatts, 0)} W`;
    const cpuT = t.CpuTempC !== null ? `${fmtNum(t.CpuTempC, 0)}°` : "--°";
    const gpuT = t.GpuTempC !== null ? `${fmtNum(t.GpuTempC, 0)}°` : "--°";
    $("sideTemps").textContent = `${cpuT} / ${gpuT}`;
    $("sideToday").textContent = fmtMoney(s.TodayCost, cur);
    $("navTempBadge").textContent = t.CpuTempC !== null ? `${fmtNum(t.CpuTempC, 0)}°C` : (t.GpuTempC !== null ? `${fmtNum(t.GpuTempC, 0)}°C` : "--°");
    $("navVoltCount").textContent = String((t.Voltages || []).length);
    const diskPill = $("navDiskHealth");
    if (diskPill) {
      diskPill.textContent = t.MinDiskHealthPercent !== null && t.MinDiskHealthPercent !== undefined
        ? `${t.MinDiskHealthPercent}%`
        : `${(t.Disks || []).length}`;
    }

    if ($("navEnergyDeltaBadge")) {
      const dPct = s.MonthDeltaKwhPercent;
      if (dPct !== null && dPct !== undefined) {
        $("navEnergyDeltaBadge").textContent = `${dPct > 0 ? "+" : ""}${fmtNum(dPct, 0)}%`;
        $("navEnergyDeltaBadge").className = `tile-badge ${dPct <= 0 ? "eco" : ""}`;
      } else {
        $("navEnergyDeltaBadge").textContent = "Mês";
        $("navEnergyDeltaBadge").className = "tile-badge";
      }
    }
    if ($("simTariffPill")) {
      $("simTariffPill").textContent = `${fmtMoney(cfg.TariffPerKwh || 0.89, cur)} / kWh`;
    }
    if ($("tunAutoCountChip")) {
      const nAuto = (cfg.AutoEcoOutsideGames ? 1 : 0) + (cfg.AutoIdleEco ? 1 : 0) + (cfg.ThermalGuardEnabled !== false ? 1 : 0);
      $("tunAutoCountChip").textContent = `${nAuto}/3 ATIVAS`;
    }

    // Titlebar inline live telemetry strip
    if ($("tbCpuTemp")) $("tbCpuTemp").textContent = t.CpuTempC !== null ? `${fmtNum(t.CpuTempC, 0)}°C` : "--°C";
    if ($("tbGpuTemp")) $("tbGpuTemp").textContent = t.GpuTempC !== null ? `${fmtNum(t.GpuTempC, 0)}°C` : "--°C";
    if ($("tbWallWatts")) $("tbWallWatts").textContent = `${fmtNum(t.EstimatedWallWatts, 1)} W`;
    if ($("tbMonthCost")) {
      const dPct = s.MonthDeltaKwhPercent;
      const dTxt = (dPct !== null && dPct !== undefined)
        ? ` (${dPct > 0 ? "▲ +" : (dPct < 0 ? "▼ " : "")}${fmtNum(dPct, 1)}%)`
        : "";
      $("tbMonthCost").textContent = `${fmtMoney(s.MonthCost, cur)}${dTxt}`;
    }

    // Energy view top 4 Command Center KPI cards
    if ($("enKpiWatts")) {
      $("enKpiWatts").textContent = `${fmtNum(t.EstimatedWallWatts, 1)} W`;
      if ($("enKpiPsuChip")) $("enKpiPsuChip").textContent = `${fmtNum(cfg.PsuEfficiencyPercent || 85, 0)}% PSU`;
      if ($("enKpiWattsSub")) {
        const perHourCost = (t.EstimatedWallWatts / 1000) * (cfg.TariffPerKwh || 0);
        $("enKpiWattsSub").textContent = `${fmtMoney(perHourCost, cur)}/h • Base ${fmtNum(cfg.BaseSystemWatts || 0, 0)}W`;
      }
      if ($("enKpiToday")) $("enKpiToday").textContent = fmtMoney(s.TodayCost, cur);
      if ($("enKpiTodayHours")) $("enKpiTodayHours").textContent = fmtHours(s.TodayActiveHours || 0);
      if ($("enKpiTodaySub")) {
        $("enKpiTodaySub").textContent = `${fmtNum(s.TodayKwh || 0, 3)} kWh • Pico ${fmtNum(s.TodayPeakWatts || 0, 0)}W`;
      }
      if ($("enKpiMonthLabel")) {
        const curLbl = s.CurrentMonthKey ? formatMonthLabel(s.CurrentMonthKey, true).toUpperCase() : "ATUAL";
        $("enKpiMonthLabel").textContent = `MÊS (${curLbl})`;
      }
      if ($("enKpiMonth")) $("enKpiMonth").textContent = fmtMoney(s.MonthCost, cur);
      if ($("enKpiMonthSub")) {
        $("enKpiMonthSub").textContent = `${fmtNum(s.MonthKwh || 0, 2)} kWh • Proj. ${fmtMoney(s.ProjectedMonthCost || 0, cur)}`;
      }
      if ($("enKpiMonthDelta")) {
        const dPct = s.MonthDeltaKwhPercent;
        if (dPct !== null && dPct !== undefined) {
          $("enKpiMonthDelta").textContent = `${dPct > 0 ? "▲ +" : (dPct < 0 ? "▼ " : "• ")}${fmtNum(dPct, 1)}%`;
          $("enKpiMonthDelta").className = `kpi-chip ${dPct <= 0 ? "green" : "amber"}`;
        } else {
          $("enKpiMonthDelta").textContent = "1º mês";
          $("enKpiMonthDelta").className = "kpi-chip purple";
        }
      }
      if ($("enKpiResetDate")) {
        let resetShort = "";
        let daysLeft = s.DaysUntilMonthReset;
        if (s.NextMonthResetDate && s.NextMonthResetDate.length >= 10) {
          resetShort = formatShortDate(s.NextMonthResetDate);
        } else {
          const now = new Date();
          const nextReset = new Date(now.getFullYear(), now.getMonth() + 1, 1);
          resetShort = `01/${String(nextReset.getMonth() + 1).padStart(2, "0")}`;
          daysLeft = Math.max(1, Math.ceil((nextReset.getTime() - now.getTime()) / 86400000));
        }
        $("enKpiResetDate").textContent = resetShort;
        if ($("enKpiResetSub")) {
          const d = daysLeft || 1;
          $("enKpiResetSub").textContent = `Falta${d === 1 ? "" : "m"} ${d} dia${d === 1 ? "" : "s"} • Arquiva mês`;
        }
      }
    }

    // Series buffer (apenas se não pausado)
    if (!t.Paused) {
      state.powerSeries.push({
        time: t.TimeLabel,
        wall: t.EstimatedWallWatts,
        gpu: t.GpuWatts,
        cpu: t.CpuWatts
      });
      if (state.powerSeries.length > state.maxPoints) state.powerSeries.shift();

      state.tempSeries.push({
        time: t.TimeLabel,
        cpu: t.CpuTempC,
        gpu: t.GpuTempC
      });
      if (state.tempSeries.length > state.maxPoints) state.tempSeries.shift();

      const cs = state.ccSeries;
      cs.cpu.push(t.CpuLoadPercent || 0);
      cs.ram.push(t.RamLoadPercent || 0);
      cs.gpu.push(t.GpuLoadPercent || 0);
      cs.wall.push(t.EstimatedWallWatts || 0);
      const dl = t.NetDownloadKBps || 0;
      const ul = t.NetUploadKBps || 0;
      cs.down.push(dl);
      cs.up.push(ul);
      if (dl > cs.peakNetKbps) cs.peakNetKbps = dl;
      if (ul > cs.peakNetKbps) cs.peakNetKbps = ul;
      const maxCc = 48;
      ["cpu", "ram", "gpu", "wall", "down", "up"].forEach((k) => {
        if (cs[k].length > maxCc) cs[k].shift();
      });
    }

    // Command Center Dashboard + Demais views
    renderCommandCenter(payload);
    renderOverviewPower(t);
    renderBattery(t);
    renderTuning(payload);
    renderScanLive(payload);
    renderTools(payload);
    renderSession(payload);
    renderMonthlyReport(s, cfg);
    renderHistoryTable(s, cfg);
    renderThermals(payload);
    renderVoltages(payload);
    renderDisks(payload);
    renderNetwork(t);
    renderTopProcesses(t);
    renderSystem(payload);
    updateSimulator();

    // Diagnostics
    $("diagAdmin").textContent = t.IsAdmin ? "Administrador (OK)" : "Usuário Padrão (Limitado)";
    $("diagPawn").textContent = t.PawnIoInstalled ? "Instalado (OK)" : "Não detectado";
    $("diagDataDir").textContent = payload.DataDirectory || "%LocalAppData%\\PcPowerMonitor";

    redrawAllCharts();
    hideSplash();
    maybeShowReleaseNotes(payload);
  }

  function fmtNetSpeedParts(kbps) {
    const v = Number(kbps || 0);
    if (v >= 1024) return { num: fmtNum(v / 1024, 1), unit: "MB/s" };
    return { num: fmtNum(v, 0), unit: "KB/s" };
  }

  function renderCommandCenter(payload) {
    if (!$("ccGrid")) return;
    const t = payload.Telemetry || {};
    const s = payload.Summary || {};
    const cfg = payload.Settings || {};
    const tu = payload.Tuning || {};
    const gm = payload.GameMode || {};
    const cur = cfg.CurrencySymbol || "R$";

    const diag = buildScanDiagnostics(payload);
    const prof = (tu.ActiveProfile || "stock").toLowerCase();
    const profLabels = { eco: "ECO INTELIGENTE", ultra_eco: "ULTRA SILENCIOSO", custom: "ECO CUSTOM", stock: "PADRÃO STOCK" };

    // Top quick active states
    if ($("ccQuickEco")) $("ccQuickEco").classList.toggle("active", prof === "eco" || prof === "ultra_eco" || prof === "custom");
    if ($("ccQuickStock")) $("ccQuickStock").classList.toggle("active", prof === "stock");

    // Rig status pill
    const stPill = $("ccRigStatusPill");
    const stTxt = $("ccRigStatusText");
    if (gm.Active) {
      if (stPill) stPill.className = "cc-pill purple";
      if (stTxt) stTxt.textContent = `MODO JOGO • ${(gm.GameName || "ATIVO").toUpperCase()}`;
    } else if (tu.ThermalGuardTriggered) {
      if (stPill) stPill.className = "cc-pill amber";
      if (stTxt) stTxt.textContent = "THERMAL GUARD • PROTEGENDO";
    } else {
      if (stPill) stPill.className = "cc-pill green";
      if (stTxt) stTxt.textContent = `OPERACIONAL • ${profLabels[prof] || "ONLINE"}`;
    }

    // 4 Floating HUD Callouts
    const cpuPct = t.CpuLoadPercent !== null && t.CpuLoadPercent !== undefined ? Math.round(t.CpuLoadPercent) : 0;
    const ramPct = t.RamLoadPercent !== null && t.RamLoadPercent !== undefined ? Math.round(t.RamLoadPercent) : 0;
    const gpuPct = t.GpuLoadPercent !== null && t.GpuLoadPercent !== undefined ? Math.round(t.GpuLoadPercent) : 0;
    const wallW = t.EstimatedWallWatts || 0;
    const costPerHour = (wallW / 1000) * (cfg.TariffPerKwh || 0.85);
    const cpuClk = t.CpuClockMhz ? `${fmtNum(t.CpuClockMhz / 1000, 2)} GHz` : "-- GHz";
    const cpuTStr = t.CpuTempC !== null && t.CpuTempC !== undefined ? `${fmtNum(t.CpuTempC, 0)}°C` : "--°C";
    const gpuTStr = t.GpuTempC !== null && t.GpuTempC !== undefined ? `${fmtNum(t.GpuTempC, 0)}°C` : "--°C";

    if ($("ccHudCpu")) $("ccHudCpu").innerHTML = `${cpuPct}<span>%</span>`;
    if ($("ccHudCpuSub")) $("ccHudCpuSub").textContent = `${cpuTStr} • ${cpuClk}`;
    if ($("ccHudRam")) $("ccHudRam").innerHTML = `${ramPct}<span>%</span>`;
    if ($("ccHudRamSub")) $("ccHudRamSub").textContent = t.RamUsedGb !== null && t.RamTotalGb !== null
      ? `${fmtNum(t.RamUsedGb, 1)} / ${fmtNum(t.RamTotalGb, 0)} GB` : "-- / -- GB";
    if ($("ccHudGpuTag")) $("ccHudGpuTag").textContent = t.GpuIsIntegrated ? "iGPU" : "GPU";
    if ($("ccHudGpu")) $("ccHudGpu").innerHTML = `${gpuPct}<span>%</span>`;
    if ($("ccHudGpuSub")) $("ccHudGpuSub").textContent = `${gpuTStr} • ${fmtNum(t.GpuWatts || 0, 0)} W`;
    if ($("ccHudWall")) $("ccHudWall").innerHTML = `${fmtNum(wallW, 0)}<span>W</span>`;
    if ($("ccHudWallSub")) $("ccHudWallSub").textContent = `${fmtMoney(costPerHour, cur)}/h`;

    // Rig fan speed scales gently with real MaxFanRpm
    const fanRpm = t.MaxFanRpm || 1100;
    const rigDur = Math.max(0.55, Math.min(2.6, 1800 / Math.max(500, fanRpm)));
    document.documentElement.style.setProperty("--cc-fan-speed", `${rigDur.toFixed(2)}s`);

    // Identity & Spec Grid
    const shortCpu = String(t.CpuName || "CPU").replace(/^12th Gen |^13th Gen |^14th Gen |^Intel\(R\) Core\(TM\) |^AMD /i, "");
    const shortGpu = String(t.GpuName || "GPU").replace(/^AMD Radeon |^NVIDIA GeForce /i, "");
    if ($("ccRigSub")) $("ccRigSub").textContent = `${t.CpuName || "CPU"} • ${t.GpuName || "GPU"}`;
    if ($("ccRoleBadge")) $("ccRoleBadge").textContent = `${profLabels[prof] || "ECO"} • ${diag.score} PTS`;
    if ($("ccChipMobo")) $("ccChipMobo").textContent = t.MotherboardName || "Placa-mãe";
    if ($("ccChipEpp")) $("ccChipEpp").textContent = `EPP ${tu.CpuEpp || 0}`;
    if ($("ccChipPawn")) $("ccChipPawn").textContent = t.PawnIoInstalled ? "PawnIO OK" : "Sem PawnIO";
    if ($("ccChipVer")) $("ccChipVer").textContent = `v${payload.AppVersion || "1.0.5"}`;

    if ($("ccSpecCpu")) $("ccSpecCpu").textContent = shortCpu;
    if ($("ccSpecCpuSub")) $("ccSpecCpuSub").textContent = `${cpuClk} • ${cpuTStr}`;
    if ($("ccSpecGpu")) $("ccSpecGpu").textContent = shortGpu;
    if ($("ccSpecGpuSub")) $("ccSpecGpuSub").textContent = tu.GpuPowerLimitSupported
      ? `${tu.DedicatedGpuVendor} • Limit ${tu.GpuPowerLimitPercent || 100}%`
      : (t.GpuIsIntegrated ? "Integrada" : `${fmtNum(t.GpuWatts || 0, 0)} W`);
    if ($("ccSpecRam")) $("ccSpecRam").textContent = t.RamTotalGb ? `${fmtNum(t.RamTotalGb, 0)} GB RAM` : "-- GB";
    if ($("ccSpecRamSub")) $("ccSpecRamSub").textContent = t.RamUsedGb !== null ? `${fmtNum(t.RamUsedGb, 1)} GB em uso` : "--";
    if ($("ccSpecTodayCost")) $("ccSpecTodayCost").textContent = fmtMoney(s.TodayCost || 0, cur);
    if ($("ccSpecTodaySub")) $("ccSpecTodaySub").textContent = `${fmtNum(s.TodayKwh || 0, 2)} kWh • ${fmtHours(s.TodayActiveHours || 0)}`;
    if ($("ccSpecMonthCost")) $("ccSpecMonthCost").textContent = fmtMoney(s.MonthCost || 0, cur);
    if ($("ccSpecMonthSub")) {
      if (s.MonthDeltaKwhPercent !== null && s.MonthDeltaKwhPercent !== undefined) {
        const sign = s.MonthDeltaKwhPercent > 0 ? "+" : "";
        const arr = s.MonthDeltaKwhPercent <= 0 ? "▼" : "▲";
        $("ccSpecMonthSub").textContent = `${arr} ${sign}${fmtNum(s.MonthDeltaKwhPercent, 1)}% vs ant.`;
      } else {
        $("ccSpecMonthSub").textContent = `Proj. ${fmtMoney(s.ProjectedMonthCost || 0, cur)}`;
      }
    }
    if ($("ccSpecSsd")) $("ccSpecSsd").textContent = t.MinDiskHealthPercent !== null && t.MinDiskHealthPercent !== undefined
      ? `${t.MinDiskHealthPercent}% Vida` : "--%";
    if ($("ccSpecSsdSub")) $("ccSpecSsdSub").textContent = t.MaxStorageTempC !== null && t.MaxStorageTempC !== undefined
      ? `NVMe/SSD • ${fmtNum(t.MaxStorageTempC, 0)}°C` : "S.M.A.R.T.";

    // COL 2 TOP: Concentric 3-ring gauge + sparkline labels
    if ($("ccOverallScore")) $("ccOverallScore").textContent = String(diag.score);
    if ($("ccRingOuter")) $("ccRingOuter").style.strokeDashoffset = (377 * (1 - diag.score / 100)).toFixed(1);
    if ($("ccRingMid")) $("ccRingMid").style.strokeDashoffset = (308 * (1 - ramPct / 100)).toFixed(1);
    if ($("ccRingInner")) $("ccRingInner").style.strokeDashoffset = (245 * (1 - Math.min(1, wallW / 400))).toFixed(1);

    if ($("ccSpCpuVal")) $("ccSpCpuVal").innerHTML = `${cpuPct}<small>%</small>`;
    if ($("ccSpCpuSub")) $("ccSpCpuSub").textContent = `${cpuClk} • ${cpuTStr}`;
    if ($("ccSpRamVal")) $("ccSpRamVal").innerHTML = `${ramPct}<small>%</small>`;
    if ($("ccSpRamSub")) $("ccSpRamSub").textContent = t.RamUsedGb !== null && t.RamTotalGb !== null
      ? `${fmtNum(t.RamUsedGb, 1)} de ${fmtNum(t.RamTotalGb, 0)} GB` : "--";
    if ($("ccSpGpuTitle")) $("ccSpGpuTitle").textContent = t.GpuIsIntegrated ? "GPU Integrada" : "GPU Dedicada";
    if ($("ccSpGpuVal")) $("ccSpGpuVal").innerHTML = `${gpuPct}<small>%</small>`;
    if ($("ccSpGpuSub")) $("ccSpGpuSub").textContent = `${t.GpuClockMhz ? fmtNum(t.GpuClockMhz, 0) + " MHz" : "--"} • ${gpuTStr}`;
    if ($("ccSpWallVal")) $("ccSpWallVal").innerHTML = `${fmtNum(wallW, 0)}<small>W</small>`;
    if ($("ccSpWallSub")) $("ccSpWallSub").textContent = `PSU ${fmtNum(cfg.PsuEfficiencyPercent || 85, 0)}% • Base ${fmtNum(cfg.BaseSystemWatts || 30, 0)}W`;

    // Footer strip (VCore, CPU W, GPU W, ETW FPS)
    const vcoreObj = (t.Voltages || []).find((v) => {
      const n = (v.SensorName || "").toLowerCase();
      return n.includes("vcore") || n.includes("cpu core") || n.includes("vid #1");
    });
    if ($("ccRfVcore")) $("ccRfVcore").textContent = vcoreObj ? `${fmtNum(vcoreObj.Value, 2)} V` : "-- V";
    if ($("ccRfCpuW")) $("ccRfCpuW").textContent = `${fmtNum(t.CpuWatts || 0, 0)} W`;
    if ($("ccRfGpuW")) $("ccRfGpuW").textContent = `${fmtNum(t.GpuWatts || 0, 0)} W`;
    if ($("ccRfFps")) {
      $("ccRfFps").textContent = (t.CurrentFps && t.CurrentFps > 0) ? `${t.CurrentFps} FPS` : (gm.Active ? "Medindo..." : "Standby");
    }

    // COL 2 BOTTOM: Temps + Fans + PSU/Eco + 12-cell Matrix
    const hotT = t.GpuHotspotC !== null && t.GpuHotspotC !== undefined ? t.GpuHotspotC : (t.GpuTempC !== null ? t.GpuTempC + 8 : null);
    const vrmObj = (t.Temperatures || []).find((x) => /vrm|mos|chipset|system/i.test(x.SensorName || ""));
    const vrmOrSsd = vrmObj ? vrmObj.Value : t.MaxStorageTempC;

    const setT = (valId, mkId, val, maxSpan) => {
      if ($(valId)) $(valId).innerHTML = val !== null && val !== undefined ? `${fmtNum(val, 0)} <small>°C</small>` : `-- <small>°C</small>`;
      if ($(mkId)) $(mkId).style.left = val !== null && val !== undefined
        ? `${Math.min(96, Math.max(6, ((val - 20) / maxSpan) * 100))}%` : "15%";
    };
    setT("ccTCpu", "ccTmCpu", t.CpuTempC, 75);
    setT("ccTGpu", "ccTmGpu", t.GpuTempC, 75);
    setT("ccTHot", "ccTmHot", hotT, 85);
    setT("ccTVrm", "ccTmVrm", vrmOrSsd, 70);

    const hwPill = $("ccHwHealthPill");
    const hasWarn = (t.AtxWarnings && t.AtxWarnings.length > 0) ||
      (t.CpuTempC !== null && t.CpuTempC >= cfg.TempWarningC) ||
      (t.GpuTempC !== null && t.GpuTempC >= cfg.TempWarningC) ||
      (t.MinDiskHealthPercent !== null && t.MinDiskHealthPercent < 50);
    if (hwPill) {
      hwPill.textContent = hasWarn ? "ATENÇÃO" : "100% SAUDÁVEL";
      hwPill.className = "cc-pill " + (hasWarn ? "amber" : "green");
    }
    if ($("ccHwSource")) $("ccHwSource").textContent = tu.GpuControlBackend && tu.GpuControlBackend !== "none"
      ? `via PawnIO + ${tu.DedicatedGpuVendor}` : "via PawnIO";

    // Spinning Fans (up to 6 real fans — prefer RPM, avoid duplicating GPU % when RPM exists)
    const fanStrip = $("ccFanStrip");
    if (fanStrip) {
      const allFans = (t.Fans || []).filter((f) => f && f.SensorName);
      const hasGpuRpm = allFans.some((f) => f.HardwareType === "GPU" && f.Unit === "RPM" && (f.Value || 0) > 0);
      const filteredFans = allFans.filter((f) => !(hasGpuRpm && f.HardwareType === "GPU" && f.Unit === "%"));
      const activeFans = filteredFans.filter((f) => (f.Value || 0) > 0);
      const fans = (activeFans.length > 0 ? activeFans : filteredFans).slice(0, 6);
      if (fans.length === 0) {
        fanStrip.innerHTML = `<div class="cc-fan-pill" style="grid-column:span 6;justify-content:center;color:var(--text-muted);font-size:10.5px">Nenhum sensor de ventoinha RPM reportado</div>`;
      } else {
        fanStrip.innerHTML = fans.map((f) => {
          const val = Math.max(0, Math.round(f.Value || 0));
          const isPct = f.Unit === "%";
          const spinning = isPct ? val > 5 : val > 100;
          const dur = spinning ? (isPct ? (2.2 - Math.min(1.6, val / 65)) : (1750 / Math.max(450, val))).toFixed(2) + "s" : "0s";
          const shortN = String(f.SensorName || "FAN").replace(/Fan #/i, "FAN ").replace(/GPU Fan/i, "GPU FAN").slice(0, 9);
          const valTxt = val > 0 ? (isPct ? `${val}%` : fmtNum(val, 0)) : "0";
          const unitTxt = isPct ? "%" : "RPM";
          return `
            <div class="cc-fan-pill" title="${esc(f.HardwareName + ' — ' + f.SensorName + ': ' + val + ' ' + unitTxt)}">
              <svg class="cc-fan-ico ${!spinning ? 'stopped' : ''}" style="--fan-dur:${dur}" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 12c0-3 2.5-5.5 5-5.5 1.8 0 3 1.2 3 2.7 0 2-2.2 2.8-5 2.8h-3zm0 0c3 0 5.5 2.5 5.5 5 0 1.8-1.2 3-2.7 3-2 0-2.8-2.2-2.8-5v-3zm0 0c0 3-2.5 5.5-5 5.5-1.8 0-3-1.2-3-2.7 0-2 2.2-2.8 5-2.8h3zm0 0c-3 0-5.5-2.5-5.5-5 0-1.8 1.2-3 2.7-3 2 0 2.8 2.2 2.8 5v3z"/>
              </svg>
              <div style="min-width:0">
                <div class="cc-fan-name">${esc(shortN)}</div>
                <div class="cc-fan-rpm">${valTxt}</div>
              </div>
            </div>
          `;
        }).join("");
      }
    }

    // PSU & Eco Cards
    if ($("ccPsuLbl")) $("ccPsuLbl").textContent = `TOMADA • ${fmtNum(cfg.PsuEfficiencyPercent || 85, 0)}% PSU`;
    if ($("ccPsuAtx")) $("ccPsuAtx").textContent = (t.AtxWarnings && t.AtxWarnings.length > 0) ? "ATX ⚠" : "ATX OK";
    if ($("ccPsuWatts")) $("ccPsuWatts").innerHTML = `${fmtNum(wallW, 1)} <small>W</small>`;
    if ($("ccPsuBar")) $("ccPsuBar").style.width = `${Math.min(100, (wallW / 500) * 100)}%`;

    if ($("ccEcoLbl")) $("ccEcoLbl").textContent = profLabels[prof] || "PERFIL ECO";
    if ($("ccEcoTag")) $("ccEcoTag").textContent = gm.Active ? "EM JOGO" : (prof === "stock" ? "PADRÃO" : "ATIVO");
    if ($("ccEcoVal")) {
      $("ccEcoVal").innerHTML = tu.EstimatedWattsSaved > 1
        ? `-${fmtNum(tu.EstimatedWattsSaved, 1)} <small>W</small>`
        : (prof === "stock" ? `Stock <small>100%</small>` : `EPP <small>${tu.CpuEpp || 0}</small>`);
    }
    if ($("ccEcoBar")) $("ccEcoBar").style.width = prof === "stock" ? "20%" : (prof === "ultra_eco" ? "92%" : "70%");

    // 12-Cell ATX / SMART / Protection Matrix
    const findRail = (needle) => (t.Voltages || []).find((v) => String(v.SensorName || "").toLowerCase().includes(needle));
    const r12 = findRail("+12v") || findRail("12v");
    const r5  = findRail("+5v")  || findRail("5v");
    const r33 = findRail("+3.3v") || findRail("3.3v");
    const trimOk = (t.Disks || []).some((d) => d.TrimSupported);
    const cells = [
      { id: "+12V",  val: r12 ? `${fmtNum(r12.Value, 2)}V` : "--", cls: r12 && r12.AtxStatus === "warn" ? "warn" : "" },
      { id: "+5V",   val: r5  ? `${fmtNum(r5.Value, 2)}V`  : "--", cls: r5  && r5.AtxStatus  === "warn" ? "warn" : "" },
      { id: "+3.3V", val: r33 ? `${fmtNum(r33.Value, 2)}V` : "--", cls: r33 && r33.AtxStatus === "warn" ? "warn" : "" },
      { id: "VCORE", val: vcoreObj ? `${fmtNum(vcoreObj.Value, 2)}V` : "--", cls: "cyan" },
      { id: "NVME",  val: t.MinDiskHealthPercent != null ? `${t.MinDiskHealthPercent}%` : "--", cls: (t.MinDiskHealthPercent != null && t.MinDiskHealthPercent < 60) ? "warn" : "" },
      { id: "TRIM",  val: trimOk ? "Ativo" : "--", cls: "" },
      { id: "PAWN",  val: t.PawnIoInstalled ? "OK" : "Off", cls: t.PawnIoInstalled ? "cyan" : "warn" },
      { id: "EPP",   val: String(tu.CpuEpp || 0), cls: "" },
      { id: "ASPM",  val: tu.PcieAspmEco ? "On ⚠" : "Off", cls: tu.PcieAspmEco ? "warn" : "" },
      { id: "ETW",   val: (t.CurrentFps && t.CurrentFps > 0) ? `${t.CurrentFps}` : "OK", cls: "cyan" },
      { id: "CSP",   val: "Ativo", cls: "" },
      { id: "GUARD", val: cfg.ThermalGuardEnabled !== false ? `${fmtNum(cfg.ThermalGuardLimitC || 85, 0)}°C` : "Off", cls: cfg.ThermalGuardEnabled !== false ? "" : "warn" }
    ];
    const warnCount = cells.filter((c) => c.cls === "warn").length;
    if ($("ccBayStatus")) $("ccBayStatus").textContent = warnCount === 0 ? "12/12 Nominal" : `${12 - warnCount}/12 OK • ${warnCount} atenção`;
    if ($("ccBayFootRight")) $("ccBayFootRight").textContent = warnCount === 0 ? "● Tudo nominal" : `● ${warnCount} item(ns) em atenção`;
    if ($("ccBayGrid")) {
      $("ccBayGrid").innerHTML = cells.map((c) => `
        <div class="cc-bay-cell ${c.cls}" title="${esc(c.id + ': ' + c.val)}">
          <div class="cc-bay-top"><span>${esc(c.id)}</span><span class="cc-bay-led"></span></div>
          <div class="cc-bay-val">${esc(c.val)}</div>
        </div>
      `).join("");
    }

    // COL 3 TOP: Network KPIs
    const dlP = fmtNetSpeedParts(t.NetDownloadKBps);
    const ulP = fmtNetSpeedParts(t.NetUploadKBps);
    const pkP = fmtNetSpeedParts(state.ccSeries.peakNetKbps);
    if ($("ccNetAdapter")) $("ccNetAdapter").textContent = t.ActiveNetworkName || "Rede local";
    if ($("ccNetDown")) $("ccNetDown").innerHTML = `${dlP.num}<small>${dlP.unit}</small>`;
    if ($("ccNetUp")) $("ccNetUp").innerHTML = `${ulP.num}<small>${ulP.unit}</small>`;
    if ($("ccNetPeak")) $("ccNetPeak").innerHTML = `${pkP.num}<small>${pkP.unit}</small>`;
    const nets = t.Networks || [];
    const dlGb = nets.reduce((a, n) => a + (n.DataDownloadedGb || 0), 0);
    const ulGb = nets.reduce((a, n) => a + (n.DataUploadedGb || 0), 0);
    if ($("ccNetDlGb")) $("ccNetDlGb").textContent = dlGb > 0 ? `${fmtNum(dlGb, 1)} GB` : "--";
    if ($("ccNetUlGb")) $("ccNetUlGb").textContent = ulGb > 0 ? `${fmtNum(ulGb, 1)} GB` : "--";
    if ($("ccWeekCostQuick")) $("ccWeekCostQuick").textContent = fmtMoney(s.WeekCost || 0, cur);

    // COL 3 BOTTOM: Alerts, Events & 30-Day Real Bar Strip
    if ($("ccAlOpen")) $("ccAlOpen").textContent = String(diag.recs.length);
    if ($("ccAlProt")) $("ccAlProt").textContent = `${diag.oks.length} OK`;
    if ($("ccAlSave")) {
      if (tu.EstimatedWattsSaved > 1) {
        const mSave = ((tu.EstimatedWattsSaved * 8 * 30) / 1000) * (cfg.TariffPerKwh || 0.85);
        $("ccAlSave").textContent = fmtMoney(mSave, cur);
      } else {
        $("ccAlSave").textContent = gm.Active ? "Em Jogo" : fmtMoney(s.TodayCost || 0, cur);
      }
    }

    const evList = $("ccEventList");
    if (evList) {
      const evs = [];
      if (gm.Active) {
        evs.push({ cls: "purple", title: `${gm.GameName || "Jogo"} em execução — Stock 100%`, meta: "Polling leve CPU/GPU • Mini Widget click-through", tag: "AO VIVO", tagCls: "green" });
      } else {
        evs.push({ cls: "purple", title: "Auto Modo Jogo + ETW FPS prontos", meta: "Libera Stock 100% e HUD click-through ao jogar", tag: cfg.AutoGameMode ? "PRONTO" : "OFF", tagCls: "" });
      }
      if (s.NextMonthResetDate) {
        evs.push({ cls: "cyan", title: `Reset mensal automático em ${formatShortDate(s.NextMonthResetDate)}`, meta: `Faltam ${s.DaysUntilMonthReset || 1}d • Arquiva relatório mensal`, tag: "AUTO", tagCls: "" });
      }
      evs.push({
        cls: tu.ThermalGuardTriggered ? "amber" : "green",
        title: tu.ThermalGuardTriggered ? "Thermal Guard ativo — reduzindo carga!" : "Proteção Térmica & USB Shield",
        meta: `Limite ${fmtNum(cfg.ThermalGuardLimitC || 85, 0)}°C • HidSharp desativado • ASPM ${tu.PcieAspmEco ? "On" : "Off"}`,
        tag: cfg.ThermalGuardEnabled !== false ? "ATIVO" : "OFF",
        tagCls: cfg.ThermalGuardEnabled !== false ? "green" : ""
      });
      if (t.MinDiskHealthPercent !== null && t.MinDiskHealthPercent !== undefined) {
        evs.push({
          cls: t.MinDiskHealthPercent < 60 ? "amber" : "green",
          title: `Saúde SSD S.M.A.R.T.: ${t.MinDiskHealthPercent}%`,
          meta: `Temperatura máx: ${t.MaxStorageTempC != null ? fmtNum(t.MaxStorageTempC, 0) + "°C" : "--"} • Proteção -90% escritas`,
          tag: t.MinDiskHealthPercent < 60 ? "ATENÇÃO" : "OK",
          tagCls: t.MinDiskHealthPercent < 60 ? "amber" : "green"
        });
      }
      evList.innerHTML = evs.slice(0, 4).map((e) => `
        <div class="cc-ev-row ${e.cls}">
          <div style="min-width:0">
            <div class="cc-ev-title">${esc(e.title)}</div>
            <div class="cc-ev-meta">${esc(e.meta)}</div>
          </div>
          <span class="cc-ev-tag ${e.tagCls}">${esc(e.tag)}</span>
        </div>
      `).join("");
    }

    // 30-day real daily kWh glowing micro-bars
    const d30El = $("ccDays30Bars");
    const d30 = (s.Last30Days && s.Last30Days.length > 0) ? s.Last30Days : (s.Last14Days || []);
    if ($("ccDays30Summary")) {
      const mTxt = `${fmtNum(s.MonthKwh || 0, 1)} kWh`;
      const dTxt = (s.MonthDeltaKwhPercent != null)
        ? ` • ${s.MonthDeltaKwhPercent > 0 ? "+" : ""}${fmtNum(s.MonthDeltaKwhPercent, 1)}%`
        : "";
      $("ccDays30Summary").textContent = mTxt + dTxt;
    }
    if (d30El && d30.length > 0) {
      const padded = d30.length >= 30 ? d30.slice(-30) : Array(30 - d30.length).fill({ Date: "", EnergyKwh: 0 }).concat(d30);
      const maxKwh = Math.max(0.5, ...padded.map((d) => d.EnergyKwh || 0));
      d30El.innerHTML = padded.map((d) => {
        const kwh = d.EnergyKwh || 0;
        if (kwh <= 0.001) return `<div class="cc-d30-bar empty" style="height:24%" title="${d.Date ? formatDateBr(d.Date) + ': 0 kWh' : 'Sem registro'}"></div>`;
        const hPct = Math.max(28, Math.round((kwh / maxKwh) * 100));
        const cls = hPct >= 82 ? "high" : (hPct >= 55 ? "mid" : "");
        const cost = kwh * (cfg.TariffPerKwh || 0.85);
        return `<div class="cc-d30-bar ${cls}" style="height:${hPct}%" title="${formatDateBr(d.Date)}: ${fmtNum(kwh, 2)} kWh (${fmtMoney(cost, cur)})"></div>`;
      }).join("");
    }
  }

  function renderOverviewPower(t) {
    const tbody = $("tblOverviewPower");
    if (!tbody) return;
    if (!t.PowerSensors || t.PowerSensors.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="muted">Nenhum sensor de potência reportado.</td></tr>';
      return;
    }
    tbody.innerHTML = t.PowerSensors.map((p) => `
      <tr>
        <td><span class="cat-pill ${catClass(p.HardwareType)}">${esc(p.HardwareType)}</span></td>
        <td>${esc(p.SensorName)}</td>
        <td class="num cyan"><strong>${fmtNum(p.Value, 1)} W</strong></td>
        <td class="num muted">${fmtNum(p.Max, 1)} W</td>
      </tr>
    `).join("");
  }

  function formatMonthLabel(monthKey, shortForm) {
    if (!monthKey || monthKey.length < 7) return monthKey || "--";
    const parts = monthKey.split("-");
    const y = parts[0];
    const mIdx = parseInt(parts[1], 10) - 1;
    const ptShort = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
    const ptFull = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
    const enShort = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const enFull = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const isEn = state.lang === "en-US";
    const list = isEn ? (shortForm ? enShort : enFull) : (shortForm ? ptShort : ptFull);
    const name = list[mIdx] || parts[1];
    return shortForm ? `${name}/${y.slice(-2)}` : `${name} ${y}`;
  }

  function renderMonthlyReport(s, cfg) {
    const cur = cfg.CurrencySymbol || "R$";
    const reports = (s && s.MonthlyReports) || [];

    if ($("monthlyCycleBadge")) {
      const resetTxt = s.NextMonthResetDate ? formatShortDate(s.NextMonthResetDate) : "01";
      const daysLeft = s.DaysUntilMonthReset || 1;
      $("monthlyCycleBadge").textContent = `${formatMonthLabel(s.CurrentMonthKey, false)} • Reset em ${resetTxt} (${daysLeft}d)`;
    }

    const deltaBadge = $("monthlyDeltaBadge");
    if (deltaBadge) {
      if (s.MonthDeltaKwhPercent !== null && s.MonthDeltaKwhPercent !== undefined) {
        const d = s.MonthDeltaKwhPercent;
        const sign = d > 0 ? "+" : "";
        const arrow = d < 0 ? "▼" : (d > 0 ? "▲" : "•");
        deltaBadge.textContent = `${arrow} ${sign}${fmtNum(d, 1)}% vs mês anterior`;
        deltaBadge.className = "badge " + (d <= 0 ? "badge-ok" : "badge-warn");
      } else {
        deltaBadge.textContent = "1º mês registrado";
        deltaBadge.className = "badge badge-muted";
      }
    }

    const tbody = $("tblMonthlyReports");
    if (!tbody) return;
    if (reports.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted">Ainda acumulando o primeiro mês...</td></tr>';
      return;
    }

    tbody.innerHTML = reports.map((m) => {
      let deltaHtml = '<span class="delta-pill flat">Base</span>';
      if (m.DeltaKwhPercent !== null && m.DeltaKwhPercent !== undefined) {
        const d = m.DeltaKwhPercent;
        const cls = d < -0.5 ? "down" : (d > 0.5 ? "up" : "flat");
        const arrow = d < -0.5 ? "▼" : (d > 0.5 ? "▲" : "•");
        const sign = d > 0 ? "+" : "";
        deltaHtml = `<span class="delta-pill ${cls}">${arrow} ${sign}${fmtNum(d, 1)}%</span>`;
      }
      const curTag = m.IsCurrentMonth ? '<span class="month-cur-tag">Atual</span>' : "";
      return `
        <tr>
          <td><strong>${esc(formatMonthLabel(m.MonthKey, false))}</strong>${curTag}</td>
          <td>${m.DaysRecorded}d</td>
          <td>${fmtHours(m.ActiveHours)}</td>
          <td class="num">${fmtNum(m.AverageWatts, 0)}W <span class="muted">/ ${fmtNum(m.PeakWatts, 0)}W</span></td>
          <td class="num cyan"><strong>${fmtNum(m.EnergyKwh, 2)} kWh</strong></td>
          <td class="num green"><strong>${fmtMoney(m.Cost, cur)}</strong></td>
          <td class="num">${deltaHtml}</td>
        </tr>
      `;
    }).join("");
  }

  function renderHistoryTable(s, cfg) {
    const tbody = $("tblHistory");
    const cur = cfg.CurrencySymbol || "R$";
    if (!s.AllDays || s.AllDays.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">Ainda acumulando o primeiro dia...</td></tr>';
      return;
    }
    tbody.innerHTML = s.AllDays.map((d) => {
      const cost = d.EnergyKwh * cfg.TariffPerKwh;
      return `
        <tr>
          <td><strong>${formatDateBr(d.Date)}</strong></td>
          <td>${fmtHours(d.ActiveSeconds / 3600)}</td>
          <td class="num">${fmtNum(d.AverageWatts, 1)} W</td>
          <td class="num muted">${fmtNum(d.PeakWatts, 1)} W</td>
          <td class="num cyan"><strong>${fmtNum(d.EnergyKwh, 3)} kWh</strong></td>
          <td class="num green"><strong>${fmtMoney(cost, cur)}</strong></td>
        </tr>
      `;
    }).join("");
  }

  function renderThermals(payload) {
    const t = payload.Telemetry;
    const cfg = payload.Settings;
    const listAll = t.Temperatures || [];
    const maxVal = listAll.reduce((acc, x) => Math.max(acc, x.Value || 0), 0);
    if ($("tempMaxBadge")) {
      const stMax = maxVal > 0 ? tempStatus(maxVal, cfg.TempWarningC, cfg.TempCriticalC) : { cls: "ok", label: "IDEAL" };
      $("tempMaxBadge").textContent = maxVal > 0 ? `MÁXIMO: ${fmtNum(maxVal, 0)}°C (${stMax.label.toUpperCase()})` : "MÁXIMO: --°C";
      $("tempMaxBadge").className = "badge " + (stMax.cls === "warn" || stMax.cls === "crit" ? "badge-warn" : "badge-ok");
    }

    const filter = $("filterTempCat") ? $("filterTempCat").value : "ALL";
    const list = listAll.filter((x) => filter === "ALL" || x.HardwareType === filter);
    const tbody = $("tblTemps");
    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted">Nenhum sensor de temperatura nesta categoria.</td></tr>';
      return;
    }

    const shortCat = (cat) => {
      if (cat === "Placa-mãe") return "MOBO";
      if (cat === "Armazenamento") return "NVME";
      return cat;
    };

    tbody.innerHTML = list.map((x) => {
      const st = tempStatus(x.Value, cfg.TempWarningC, cfg.TempCriticalC);
      const barCol = tempColor(x.Value, cfg.TempWarningC, cfg.TempCriticalC);
      const delta = Math.max(0, (x.Max || x.Value) - (x.Min || x.Value));
      const label = x.HardwareName && !x.SensorName.toLowerCase().includes(x.HardwareName.toLowerCase())
        ? `${x.SensorName} (${x.HardwareName})`
        : x.SensorName;
      return `
        <tr>
          <td><span class="cat-pill ${catClass(x.HardwareType)}">${esc(shortCat(x.HardwareType))}</span></td>
          <td><strong>${esc(label)}</strong></td>
          <td class="num" style="color:${barCol}"><strong>${fmtNum(x.Value, 1)} °C</strong></td>
          <td class="num muted">${fmtNum(x.Min, 1)} °C</td>
          <td class="num muted">${fmtNum(x.Max, 1)} °C</td>
          <td class="num muted">${fmtNum(delta, 1)} °C</td>
          <td class="num"><span class="status-tag ${st.cls}">${st.label.toUpperCase()}</span></td>
        </tr>
      `;
    }).join("");
  }

  function renderVoltages(payload) {
    const t = payload.Telemetry;
    const volts = t.Voltages || [];

    const findRail = (patterns, used) => volts.find((v) =>
      !used.has(v) && patterns.some((p) => v.SensorName.toLowerCase().includes(p)));

    const used = new Set();
    const rVcore = findRail(["vcore", "cpu core", "vid #1"], used);
    if (rVcore) used.add(rVcore);
    const rGpu = volts.find((v) => !used.has(v) && v.HardwareType === "GPU");
    if (rGpu) used.add(rGpu);

    let r12 = findRail(["+12v", "12v"], used);
    let r12Lbl = "TRILHA +12V (FONTE)";
    if (!r12) {
      r12 = volts.find((v) => !used.has(v) && v.HardwareType === "Placa-mãe");
      if (r12) r12Lbl = `MOBO (${r12.SensorName})`;
    }
    if (r12) used.add(r12);

    let r5 = findRail(["+5v", "5v"], used);
    let r5Lbl = "TRILHA +5V";
    if (!r5) {
      r5 = findRail(["vbat", "cmos", "dram", "vdimm", "vccio"], used) || volts.find((v) => !used.has(v) && v.HardwareType === "Placa-mãe");
      if (r5) r5Lbl = `MOBO (${r5.SensorName})`;
    }
    if (r5) used.add(r5);

    let r33 = findRail(["+3.3v", "3.3v", "3vcc", "avcc", "3vsb"], used);
    let r33Lbl = "TRILHA +3.3V";
    if (!r33) {
      r33 = volts.find((v) => !used.has(v) && v.HardwareType === "Placa-mãe");
      if (r33) r33Lbl = `MOBO (${r33.SensorName})`;
    }
    if (r33) used.add(r33);

    const highlights = [
      { label: r12Lbl, item: r12, nominal: r12Lbl.includes("12V") ? 12.0 : null },
      { label: r5Lbl, item: r5, nominal: r5Lbl.includes("5V") ? 5.0 : null },
      { label: r33Lbl, item: r33, nominal: r33Lbl.includes("3.3V") ? 3.3 : null },
      { label: "CPU VCORE / GPU", item: rVcore || rGpu, isVcore: true, gpuItem: rGpu }
    ];

    const anyWarn = volts.some((v) => v.AtxStatus === "warn");
    if ($("atxSummaryBadge")) {
      $("atxSummaryBadge").textContent = anyWarn ? "⚠ TRILHA FORA DA TOLERÂNCIA ATX (±5%)" : "TODAS DENTRO DA TOLERÂNCIA ATX";
      $("atxSummaryBadge").className = "badge " + (anyWarn ? "badge-warn" : "badge-ok");
    }

    const railHtml = highlights.map((h) => {
      const v = h.item ? h.item.Value : null;
      const isWarn = h.item && h.item.AtxStatus === "warn";
      let pinPct = 50;
      let loLbl = "--";
      let midLbl = "Nominal";
      let hiLbl = "--";
      let barCls = "rail-bar";
      if (v !== null) {
        if (h.nominal) {
          const lo = h.nominal * 0.95;
          const hi = h.nominal * 1.05;
          pinPct = Math.max(4, Math.min(96, ((v - lo) / (hi - lo)) * 100));
          loLbl = `${fmtNum(lo, 2)}V`;
          midLbl = `${fmtNum(h.nominal, 2)}V`;
          hiLbl = `${fmtNum(hi, 2)}V`;
        } else {
          barCls = "rail-bar vcore";
          const lo = 0.70;
          const hi = 1.40;
          pinPct = Math.max(4, Math.min(96, ((v - lo) / (hi - lo)) * 100));
          loLbl = `${fmtNum(lo, 2)}V`;
          midLbl = h.gpuItem ? `GPU ${fmtNum(h.gpuItem.Value, 2)}V` : `${fmtNum(h.item.Min, 2)}V–${fmtNum(h.item.Max, 2)}V`;
          hiLbl = `${fmtNum(hi, 2)}V`;
        }
      }
      const pill = !h.item
        ? '<span class="status-tag cool">N/D</span>'
        : (isWarn ? '<span class="status-tag crit">±5%!</span>' : (h.isVcore ? '<span class="status-tag cool">ECO</span>' : '<span class="status-tag ok">OK</span>'));
      return `
        <div class="rail-card">
          <div class="rail-top"><span>${esc(h.label)}</span>${pill}</div>
          <div class="rail-val">${v !== null ? fmtNum(v, 3) : "--"} <small>V</small></div>
          <div class="${barCls}"><div class="rail-pin" style="left:${pinPct.toFixed(1)}%"></div></div>
          <div class="rail-range"><span>${loLbl}</span><span>${midLbl}</span><span>${hiLbl}</span></div>
        </div>
      `;
    }).join("");

    if ($("voltHighlights")) $("voltHighlights").innerHTML = railHtml;
    if ($("voltHighlightsUnified")) $("voltHighlightsUnified").innerHTML = railHtml;

    const cat = $("filterVoltCat").value;
    const q = ($("searchVoltage").value || "").trim().toLowerCase();
    const filtered = volts.filter((v) => {
      if (cat !== "ALL" && v.HardwareType !== cat) return false;
      if (q && !v.SensorName.toLowerCase().includes(q) && !v.HardwareName.toLowerCase().includes(q)) return false;
      return true;
    });

    const tbody = $("tblVoltages");
    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted">Nenhum sensor de voltagem encontrado.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map((v) => {
      const delta = Math.max(0, v.Max - v.Min);
      const atxTag = v.AtxStatus === "ok"
        ? ' <span class="status-tag ok">ATX OK</span>'
        : (v.AtxStatus === "warn" ? ' <span class="status-tag crit">ATX ±5%!</span>' : "");
      return `
        <tr>
          <td><span class="cat-pill ${catClass(v.HardwareType)}">${esc(v.HardwareType)}</span></td>
          <td class="muted">${esc(v.HardwareName)}</td>
          <td><strong>${esc(v.SensorName)}</strong>${atxTag}</td>
          <td class="num ${v.AtxStatus === "warn" ? "red" : "green"}"><strong>${fmtNum(v.Value, 3)} V</strong></td>
          <td class="num muted">${fmtNum(v.Min, 3)} V</td>
          <td class="num muted">${fmtNum(v.Max, 3)} V</td>
          <td class="num ${delta > 0.25 ? "amber" : "muted"}">±${fmtNum(delta, 3)} V</td>
        </tr>
      `;
    }).join("");
  }

  const openSmartDisks = new Set();

  function fmtStorageData(gb) {
    if (gb === null || gb === undefined) return "--";
    if (gb >= 1024) return `${fmtNum(gb / 1024, 2)} TB`;
    return `${fmtNum(gb, 0)} GB`;
  }

  function renderDisks(payload) {
    const container = $("disksContainer");
    if (!container) return;
    const disks = (payload.Telemetry && payload.Telemetry.Disks) || [];
    const cfg = payload.Settings || {};

    if (disks.length === 0) {
      container.innerHTML = `
        <div class="card">
          <div class="card-title">Nenhum disco S.M.A.R.T. detectado</div>
          <div class="card-sub" style="margin-top:6px">Verifique se o VoltPulse está rodando como Administrador (e com driver PawnIO instalado no Windows 11).</div>
        </div>
      `;
      return;
    }

    const circ = 2 * Math.PI * 58; // r = 58 => ~364.4

    container.innerHTML = disks.map((d) => {
      const pct = d.HealthPercent !== null && d.HealthPercent !== undefined ? d.HealthPercent : null;
      let ringCol = "var(--cyan)";
      let badgeCls = "cool";
      if (d.HealthCode === "bad" || (pct !== null && pct < 30)) {
        ringCol = "var(--red)";
        badgeCls = "crit";
      } else if (d.HealthCode === "caution" || (pct !== null && pct < 70)) {
        ringCol = "var(--amber)";
        badgeCls = "warn";
      } else if (d.HealthCode === "good" || (pct !== null && pct >= 70)) {
        ringCol = "var(--green)";
        badgeCls = "ok";
      }

      const dashOffset = pct !== null ? circ - (circ * Math.max(0, Math.min(100, pct))) / 100 : circ * 0.25;
      const tCol = tempColor(d.TemperatureC, 55, 68);
      const daysOn = d.PowerOnHours ? Math.floor(d.PowerOnHours / 24) : 0;
      const usedGb = d.FreeSizeGb !== null && d.FreeSizeGb !== undefined ? Math.max(0, d.TotalSizeGb - d.FreeSizeGb) : null;

      const smartRows = (d.SmartAttributes || []).map((a) => `
        <tr>
          <td><code>${esc(a.IdHex)}</code></td>
          <td><strong>${esc(a.Name)}</strong></td>
          <td class="num">${a.Current}</td>
          <td class="num muted">${a.Worst}</td>
          <td class="num muted">${a.Threshold}</td>
          <td class="num cyan">${esc(a.RawValue)}</td>
        </tr>
      `).join("");

      return `
        <div class="card disk-card">
          <div class="card-header" style="margin-bottom:4px">
            <div class="card-title"><span class="p-ico green">💾</span> SAÚDE &amp; VIDA ÚTIL — ${esc(d.Model)}</div>
            <div class="disk-tags">
              ${d.DriveLetters ? `<span class="disk-tag letter">${esc(d.DriveLetters)}</span>` : ""}
              <span class="disk-tag">${esc(d.InterfaceType || d.MediaType || "Disco")}</span>
              ${d.TrimSupported ? `<span class="badge badge-ok" style="padding:2px 8px">TRIM ✓</span>` : ""}
            </div>
          </div>

          <div class="ssd-hero">
            <div class="ssd-ring">
              <svg viewBox="0 0 140 140">
                <circle cx="70" cy="70" r="58" fill="none" stroke="rgba(148,163,184,0.12)" stroke-width="10"/>
                <circle cx="70" cy="70" r="58" fill="none" stroke="${ringCol}" stroke-width="10" stroke-linecap="round"
                  stroke-dasharray="${circ.toFixed(1)}" stroke-dashoffset="${dashOffset.toFixed(1)}"/>
              </svg>
              <div class="ssd-ring-mid">
                <div class="ssd-ring-pct" style="color:${ringCol}">${pct !== null ? pct + "%" : "OK"}</div>
                <div class="ssd-ring-lbl">VIDA ÚTIL</div>
              </div>
            </div>

            <div class="disk-metrics-grid">
              <div class="disk-metric accent-green">
                <span>Temperatura</span>
                <strong style="color:${tCol}">${d.TemperatureC !== null && d.TemperatureC !== undefined ? fmtNum(d.TemperatureC, 0) + " °C" : "-- °C"}</strong>
                <small class="kpi-sub">${d.TemperatureC && d.TemperatureC < 50 ? "Zona fria ideal" : "Monitorado em tempo real"}</small>
              </div>
              <div class="disk-metric">
                <span>Total Gravado (TBW)</span>
                <strong class="cyan">${fmtStorageData(d.TotalWrittenGb)}</strong>
                <small class="kpi-sub">−90% escritas VoltPulse</small>
              </div>
              <div class="disk-metric accent-purple">
                <span>Total Lido</span>
                <strong>${fmtStorageData(d.TotalReadGb)}</strong>
                <small class="kpi-sub">${d.Firmware ? "Firmware " + esc(d.Firmware) : esc(d.MediaType || "SSD")}</small>
              </div>
              <div class="disk-metric">
                <span>Horas Ligado</span>
                <strong>${d.PowerOnHours ? fmtNum(d.PowerOnHours, 0) + " h" : "--"}</strong>
                <small class="kpi-sub">${daysOn > 0 ? daysOn + " dias acumulados" : "Tempo acumulado"}</small>
              </div>
              <div class="disk-metric">
                <span>Nº Ligações</span>
                <strong>${d.PowerOnCount ? fmtNum(d.PowerOnCount, 0) + "×" : "--"}</strong>
                <small class="kpi-sub">${d.HealthCode === "bad" ? "Alerta crítico!" : "0 erros críticos"}</small>
              </div>
              <div class="disk-metric accent-amber">
                <span>Espaço Usado</span>
                <strong>${d.UsedPercent !== null && d.UsedPercent !== undefined ? fmtNum(d.UsedPercent, 0) + "%" : fmtNum(d.TotalSizeGb, 0) + " GB"}</strong>
                <small class="kpi-sub">${usedGb !== null ? `${fmtNum(usedGb, 0)} / ${fmtNum(d.TotalSizeGb, 0)} GB ocupados` : ""}</small>
              </div>
            </div>
          </div>
        </div>

        ${(d.SmartAttributes && d.SmartAttributes.length > 0) ? `
          <div class="card">
            <div class="card-header">
              <div class="card-title"><span class="p-ico">🔬</span> ATRIBUTOS S.M.A.R.T. DETALHADOS — ${esc(d.Model)}</div>
              <span class="badge ${badgeCls === "ok" ? "badge-ok" : "badge-warn"}">${d.HealthCode === "bad" ? "ALERTA PREDITIVO" : "ZERO ALERTAS PREDITIVOS"}</span>
            </div>
            <div class="table-wrap" style="max-height:280px">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>ID</th>
                    <th>Atributo</th>
                    <th class="num">Atual</th>
                    <th class="num">Pior</th>
                    <th class="num">Limite</th>
                    <th class="num">Valor Bruto</th>
                  </tr>
                </thead>
                <tbody>${smartRows}</tbody>
              </table>
            </div>
          </div>
        ` : ""}
      `;
    }).join("");

    container.querySelectorAll("details.smart-details").forEach((det) => {
      det.addEventListener("toggle", () => {
        const num = Number(det.dataset.diskNum);
        if (det.open) openSmartDisks.add(num);
        else openSmartDisks.delete(num);
      });
    });
  }

  function fmtDurationSec(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const hh = Math.floor(s / 3600);
    const mm = Math.floor((s % 3600) / 60);
    const ss = s % 60;
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
  }

  function fmtNetSpeed(kbps) {
    const v = kbps || 0;
    if (v >= 1024) return `${fmtNum(v / 1024, 2)} MB/s`;
    return `${fmtNum(v, 1)} KB/s`;
  }

  function renderSession(payload) {
    const sess = payload.Session;
    const cfg = payload.Settings || {};
    const cur = cfg.CurrencySymbol || "R$";
    if (!sess) return;

    const pill = $("navSessionPill");
    if (pill) {
      pill.classList.toggle("hidden", !sess.Active);
      pill.classList.toggle("rec", !!sess.Active);
    }

    const btn = $("btnToggleSession");
    if (btn) {
      btn.textContent = sess.Active ? tr("stop_sess") : tr("start_sess");
      btn.className = sess.Active ? "btn btn-danger btn-sm" : "btn btn-primary btn-sm";
    }

    if (!sess.HasLastSession && !sess.Active) return;

    $("sessDur").textContent = fmtDurationSec(sess.ElapsedSeconds);
    $("sessMeta").textContent = sess.Active
      ? `${sess.Name || "Sessão"} • desde ${sess.StartedAt}`
      : `Última: ${sess.Name || "Sessão"} (${sess.StartedAt})`;
    $("sessKwh").textContent = `${fmtNum(sess.EnergyKwh, 3)} kWh`;
    $("sessAvgW").textContent = `Média ${fmtNum(sess.AverageWatts, 0)} W`;
    $("sessCost").textContent = fmtMoney(sess.EnergyKwh * (cfg.TariffPerKwh || 0.85), cur);
    $("sessPeakW").textContent = `Pico ${fmtNum(sess.PeakWatts, 0)} W`;
    const cPk = sess.PeakCpuTempC > 0 ? `${fmtNum(sess.PeakCpuTempC, 0)}°C` : "--°";
    const gPk = sess.PeakGpuTempC > 0 ? `${fmtNum(sess.PeakGpuTempC, 0)}°C` : "--°";
    $("sessTemps").textContent = `${cPk} / ${gPk}`;
  }

  function renderNetwork(t) {
    if (!$("tblNetwork")) return;
    $("netDownBadge").textContent = `↓ ${fmtNetSpeed(t.NetDownloadKBps)}`;
    $("netUpBadge").textContent = `↑ ${fmtNetSpeed(t.NetUploadKBps)}`;
    if (t.ActiveNetworkName) {
      $("netActiveSub").textContent = `Adaptador principal: ${t.ActiveNetworkName}`;
    }

    const nets = t.Networks || [];
    if (nets.length === 0) {
      $("tblNetwork").innerHTML = '<tr><td colspan="5" class="muted">Nenhum adaptador de rede ativo.</td></tr>';
      return;
    }

    $("tblNetwork").innerHTML = nets.map((n) => `
      <tr>
        <td><strong>${esc(n.AdapterName)}</strong></td>
        <td class="num green"><strong>↓ ${fmtNetSpeed(n.DownloadKBps)}</strong></td>
        <td class="num cyan"><strong>↑ ${fmtNetSpeed(n.UploadKBps)}</strong></td>
        <td class="num muted">${n.DataDownloadedGb !== null && n.DataDownloadedGb !== undefined ? fmtNum(n.DataDownloadedGb, 2) + " GB" : "--"}</td>
        <td class="num muted">${n.DataUploadedGb !== null && n.DataUploadedGb !== undefined ? fmtNum(n.DataUploadedGb, 2) + " GB" : "--"}</td>
      </tr>
    `).join("");
  }

  function drawHourlyChart(canvasId, hoursWh, cfg) {
    const canvas = $(canvasId);
    const p = prepCanvas(canvas);
    if (!p || !hoursWh || hoursWh.length !== 24) return;
    const { ctx, w, h } = p;
    const col = themeColors();
    const cur = (cfg && cfg.CurrencySymbol) || "R$";
    const tariff = (cfg && cfg.TariffPerKwh) || 0.85;

    const pad = { left: 16, right: 16, top: 20, bottom: 24 };
    const pw = w - pad.left - pad.right;
    const ph = h - pad.top - pad.bottom;

    const maxWh = Math.max(50, ...hoursWh) * 1.2;
    const slotW = pw / 24;
    const barW = Math.max(8, Math.min(26, slotW * 0.62));
    const curHour = new Date().getHours();

    ctx.strokeStyle = col.grid;
    ctx.beginPath();
    ctx.moveTo(pad.left, pad.top + ph);
    ctx.lineTo(w - pad.right, pad.top + ph);
    ctx.stroke();

    const barsMeta = [];
    for (let hr = 0; hr < 24; hr++) {
      const wh = hoursWh[hr] || 0;
      const cx = pad.left + slotW * hr + slotW / 2;
      const drawH = wh > 0 ? Math.max(4, (wh / maxWh) * ph) : 0;
      const bx = cx - barW / 2;
      const by = pad.top + ph - drawH;

      if (drawH > 0) {
        const grad = ctx.createLinearGradient(0, by, 0, pad.top + ph);
        grad.addColorStop(0, hr === curHour ? col.amber : col.purple);
        grad.addColorStop(1, hr === curHour ? "#f9731688" : "#38bdf866");
        ctx.fillStyle = grad;
        roundRectTop(ctx, bx, by, barW, drawH, 4);
        ctx.fill();
      }

      if (hr % 2 === 0) {
        ctx.font = "10px 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.fillStyle = hr === curHour ? col.amber : col.axis;
        ctx.fillText(`${String(hr).padStart(2, "0")}h`, cx, pad.top + ph + 14);
      }

      barsMeta.push({
        x1: bx - 3,
        x2: bx + barW + 3,
        hour: hr,
        wh,
        kwh: wh / 1000,
        cost: (wh / 1000) * tariff,
        cur
      });
    }

    state.hoverCharts[canvasId] = { type: "hourly", bars: barsMeta };
  }

  function renderTuning(payload) {
    const tu = payload.Tuning;
    const t = payload.Telemetry || {};
    const cfg = payload.Settings || {};
    const cur = cfg.CurrencySymbol || "R$";
    if (!tu) return;

    // Live Impact Strip (Antes vs Depois)
    if ($("tunLiveWatts")) $("tunLiveWatts").textContent = `${fmtNum(t.EstimatedWallWatts, 1)} W`;
    if ($("tunReasonChip")) {
      const reasonMap = { manual: "Manual", game_auto: "Auto Jogo", idle_afk: "💤 Idle AFK", thermal_guard: "🔥 Thermal Guard" };
      $("tunReasonChip").textContent = reasonMap[tu.EffectiveReason] || "Manual";
    }
    if ($("tunSavingsSub")) {
      $("tunSavingsSub").textContent = tu.BaselineStockWatts > 0
        ? `Baseline Stock: ${fmtNum(tu.BaselineStockWatts, 0)} W`
        : "Baseline Stock: coletando...";
    }

    const vcoreObj = (t.Voltages || []).find((v) => {
      const n = (v.SensorName || "").toLowerCase();
      return n.includes("vcore") || n.includes("cpu core") || n.includes("vid #1");
    });
    if ($("tunLiveVcore")) $("tunLiveVcore").textContent = vcoreObj ? `${fmtNum(vcoreObj.Value, 3)} V` : "-- V";
    if ($("tunLiveClock")) $("tunLiveClock").textContent = t.CpuClockMhz ? `Clock: ${fmtNum(t.CpuClockMhz / 1000, 2)} GHz` : "Clock: --";
    if ($("tunEppChip")) $("tunEppChip").textContent = `EPP ${tu.CpuEpp || 0}`;

    if ($("tunLiveTemps")) {
      const ct = t.CpuTempC !== null && t.CpuTempC !== undefined ? `${fmtNum(t.CpuTempC, 0)}°` : "--°";
      const gt = t.GpuTempC !== null && t.GpuTempC !== undefined ? `${fmtNum(t.GpuTempC, 0)}°` : "--°";
      $("tunLiveTemps").textContent = `${ct} / ${gt}`;
    }
    if ($("tunThermalBadge")) {
      $("tunThermalBadge").textContent = tu.ThermalGuardTriggered ? "🔥 Protegendo!" : (tu.IdleEcoTriggered ? "💤 Idle AFK" : "Estável");
    }

    if ($("tunEstMonthlySave")) {
      if (tu.EstimatedWattsSaved > 1) {
        const monthlyKwh = (tu.EstimatedWattsSaved * 8 * 30) / 1000;
        const monthlyCost = monthlyKwh * (cfg.TariffPerKwh || 0.85);
        $("tunEstMonthlySave").textContent = `-${fmtMoney(monthlyCost, cur)}/mês`;
        $("tunEstWattsSave").textContent = `-${fmtNum(tu.EstimatedWattsSaved, 1)} W agora (-${fmtNum(monthlyKwh, 1)} kWh/mês)`;
      } else {
        $("tunEstMonthlySave").textContent = tu.ActiveProfile === "stock" ? "Padrão (Stock)" : "Monitorando...";
        $("tunEstWattsSave").textContent = tu.ActiveProfile === "stock" ? "Ative Eco para comparar" : "Comparando com baseline Stock";
      }
    }

    if ($("appMemBadge") && payload.AppMemoryMb) {
      $("appMemBadge").textContent = `Host RAM: ${fmtNum(payload.AppMemoryMb, 1)} MB`;
    }

    const labelMap = { stock: "Stock", eco: "Eco", ultra_eco: "Ultra", custom: "Custom" };
    if ($("navTuningBadge")) {
      $("navTuningBadge").textContent = tu.ThermalGuardTriggered ? "🔥 Eco" : (tu.IdleEcoTriggered ? "💤 Ultra" : (labelMap[tu.ActiveProfile] || "Stock"));
    }

    document.querySelectorAll(".profile-card[data-prof]").forEach((c) => {
      c.classList.toggle("active", c.dataset.prof === tu.ActiveProfile);
    });

    if ($("chkAutoEcoOutsideGames") && document.activeElement !== $("chkAutoEcoOutsideGames"))
      $("chkAutoEcoOutsideGames").checked = !!cfg.AutoEcoOutsideGames;
    if ($("chkAutoIdleEco") && document.activeElement !== $("chkAutoIdleEco"))
      $("chkAutoIdleEco").checked = !!cfg.AutoIdleEco;
    if ($("numIdleMins") && document.activeElement !== $("numIdleMins"))
      $("numIdleMins").value = cfg.AutoIdleMinutes || 10;
    if ($("chkThermalGuard") && document.activeElement !== $("chkThermalGuard"))
      $("chkThermalGuard").checked = cfg.ThermalGuardEnabled !== false;
    if ($("numThermalGuardC") && document.activeElement !== $("numThermalGuardC"))
      $("numThermalGuardC").value = cfg.ThermalGuardLimitC || 85;

    if (!state.tuningDirty) {
      if ($("tunCpuPct") && document.activeElement !== $("tunCpuPct")) {
        $("tunCpuPct").value = tu.CpuMaxPercent || 100;
        $("tunCpuPctLabel").textContent = `${tu.CpuMaxPercent || 100}%`;
      }
      if ($("tunCpuEpp") && document.activeElement !== $("tunCpuEpp")) {
        $("tunCpuEpp").value = tu.CpuEpp || 0;
        $("tunCpuEppLabel").textContent = `${tu.CpuEpp || 0}`;
      }
      if ($("tunCpuBoost") && document.activeElement !== $("tunCpuBoost")) {
        $("tunCpuBoost").value = String(tu.CpuBoostMode !== undefined ? tu.CpuBoostMode : 2);
      }
      if ($("chkTunPassive") && document.activeElement !== $("chkTunPassive"))
        $("chkTunPassive").checked = !!tu.PassiveCooling;
      if ($("chkTunAspm") && document.activeElement !== $("chkTunAspm"))
        $("chkTunAspm").checked = !!tu.PcieAspmEco;
    }

    if ($("tuningGpuBadge")) {
      if (tu.HasDedicatedGpu) {
        const be = tu.GpuPowerLimitSupported ? ` (${tu.GpuControlBackend})` : "";
        $("tuningGpuBadge").textContent = `${tu.DedicatedGpuVendor} Dedicada${be}`;
        $("tuningGpuBadge").className = "badge badge-ok";
      } else {
        $("tuningGpuBadge").textContent = "Sem GPU Dedicada";
        $("tuningGpuBadge").className = "badge badge-muted";
      }
    }

    if ($("tunGpuName")) {
      $("tunGpuName").textContent = tu.HasDedicatedGpu ? tu.DedicatedGpuName : "Ignorada (Integrada)";
    }
    if ($("tunGpuPct")) {
      $("tunGpuPct").min = String(tu.GpuMinPercent || 70);
      $("tunGpuPct").disabled = !tu.GpuPowerLimitSupported;
      if (!state.tuningDirty && document.activeElement !== $("tunGpuPct")) {
        const gp = tu.GpuPowerLimitPercent || 100;
        $("tunGpuPct").value = gp;
        if (tu.GpuPowerLimitSupported) {
          $("tunGpuPctLabel").textContent = tu.GpuDefaultWatts > 0
            ? `${gp}% (${fmtNum(tu.GpuCurrentLimitWatts || tu.GpuDefaultWatts, 0)} W)`
            : `${gp}% (${gp === 100 ? "Stock" : (gp - 100) + "%"})`;
        } else {
          $("tunGpuPctLabel").textContent = "N/A";
        }
      }
    }
    if ($("tunGpuNote")) {
      $("tunGpuNote").textContent = tu.SafetyNote || "";
    }
    if ($("tunLastMsg") && !state.tuningDirty && tu.LastActionMessage) {
      $("tunLastMsg").textContent = tu.LastActionMessage;
    }
  }

  function renderScanLive(payload) {
    const t = payload.Telemetry || {};
    const s = payload.Summary || {};
    const cfg = payload.Settings || {};
    const tu = payload.Tuning || {};
    const cur = cfg.CurrencySymbol || "R$";

    const wStr = `${fmtNum(t.EstimatedWallWatts, 0)} W`;
    const ct = t.CpuTempC !== null && t.CpuTempC !== undefined ? `${fmtNum(t.CpuTempC, 0)}°` : "--°";
    const gt = t.GpuTempC !== null && t.GpuTempC !== undefined ? `${fmtNum(t.GpuTempC, 0)}°` : "--°";

    if ($("scanOrbSub") && !state.scanning) {
      $("scanOrbSub").textContent = `${wStr} • ${ct}C`;
    }
    if ($("scanQWatts")) $("scanQWatts").textContent = wStr;
    if ($("scanQTemps")) $("scanQTemps").textContent = `${ct} / ${gt}`;
    if ($("scanQDisk")) {
      $("scanQDisk").textContent = t.MinDiskHealthPercent !== null && t.MinDiskHealthPercent !== undefined
        ? `${t.MinDiskHealthPercent}%` : "--%";
    }
    const profMap = { stock: "Stock", eco: "Eco", ultra_eco: "Ultra", custom: "Custom" };
    if ($("scanQProfile")) $("scanQProfile").textContent = profMap[tu.ActiveProfile] || "Stock";

    // Pílula de status inteligente e visual do botão na tela Verificar
    if ($("scanBannerPill") && $("scanBannerText") && !state.scanning) {
      const diag = buildScanDiagnostics(payload);
      const pendingAuto = diag.recs.filter((r) => r.kind === "auto").length;
      const maxT = Math.max(t.CpuTempC || 0, t.GpuTempC || 0);
      const isWarn = !t.IsAdmin || maxT >= (cfg.TempWarningC || 75);
      const isOk = !isWarn && (state.lastOptimizedAt !== null || pendingAuto === 0);

      $("scanBannerPill").classList.toggle("warn", isWarn);
      $("scanBannerPill").classList.toggle("ok", isOk);
      if ($("btnRunScan")) $("btnRunScan").classList.toggle("optimized", isOk);
      if ($("scanBannerIco")) $("scanBannerIco").textContent = isWarn ? "!" : (isOk ? "✓" : "i");
      if ($("scanOrbLabel")) $("scanOrbLabel").textContent = isOk ? "APLICADO" : "VERIFICAR";

      if (!t.IsAdmin) {
        $("scanBannerText").textContent = "Sem privilégios de Admin — clique em Verificar para liberar todos os sensores!";
      } else if (maxT >= (cfg.TempWarningC || 75)) {
        $("scanBannerText").textContent = `Temperatura alta (${fmtNum(maxT, 0)} °C) — clique em Verificar para otimizar!`;
      } else if (isOk) {
        const appliedNote = pendingAuto === 0
          ? `Otimizações aplicadas! Nota ${diag.score}/100 • Clique no botão para verificar novamente.`
          : `Ajustes aplicados! Nota ${diag.score}/100 (${pendingAuto} sugestão restante) • Clique para verificar novamente.`;
        $("scanBannerText").textContent = appliedNote;
      } else {
        $("scanBannerText").textContent = "Verifique para analisar consumo, eficiência Eco, temperaturas e saúde do seu PC!";
      }

      if ($("scanStepCaption")) {
        if (isOk && diag.oks.length > 0) {
          $("scanStepCaption").textContent = diag.oks.slice(0, 4).join("  •  ");
        } else {
          $("scanStepCaption").textContent = "Análise 100% segura • Energia, Eco, Temperaturas & SSD";
        }
      }

      if ($("scanLiveScorePill")) $("scanLiveScorePill").textContent = `${diag.score} / 100 PTS`;
      if ($("navScanScoreBadge")) $("navScanScoreBadge").textContent = String(diag.score);

      // Render live protections checklist on right panel of Verificar
      if ($("scanProtList")) {
        const ecoActive = tu.ActiveProfile && tu.ActiveProfile !== "stock";
        const autoGameOn = cfg.AutoGameMode !== false;
        const autoEcoGames = !!cfg.AutoEcoOutsideGames;
        const aspmSafe = !tu.PcieAspmEco;
        const tgOn = cfg.ThermalGuardEnabled !== false;
        const idleOn = !!cfg.AutoIdleEco;
        const ultraLowOn = cfg.UltraLowBackgroundMode !== false;

        const prots = [
          {
            ok: ecoActive || autoEcoGames,
            title: "🌿 Perfil Eco Inteligente / Undervolt Seguro",
            desc: ecoActive
              ? `Ativo (${profMap[tu.ActiveProfile] || "Eco"} • EPP ${tu.CpuEpp ?? 0} • GPU ${tu.GpuPowerLimitPercent ?? 100}%) — derruba VCore e calor com fluidez`
              : "Em Stock 100% — ative Eco Inteligente para economizar até 35% fora de jogos",
            tag: ecoActive ? "ATIVO" : (autoEcoGames ? "AUTO" : "STOCK"),
            cls: ecoActive ? "ok" : (autoEcoGames ? "cool" : "warn")
          },
          {
            ok: autoGameOn,
            title: "🎮 Auto Modo Jogo + Liberação Stock 100%",
            desc: autoGameOn
              ? "Detecta jogos automaticamente, libera 100% de performance e pausa sensores pesados"
              : "Desativado — ative em Ajustes para liberar performance máxima ao abrir jogos",
            tag: autoGameOn ? "ATIVO" : "OFF",
            cls: autoGameOn ? "ok" : "warn"
          },
          {
            ok: aspmSafe,
            title: "🖱️ Blindagem USB & Mouse Sem Fio (Anti-Lag)",
            desc: aspmSafe
              ? "HidSharp desativado • PCIe ASPM seguro • Zero travamentos em periféricos sem fio"
              : "PCIe ASPM Economia Máxima ligado — pode causar quedas em receptores USB",
            tag: aspmSafe ? "BLINDADO" : "ATENÇÃO",
            cls: aspmSafe ? "ok" : "warn"
          },
          {
            ok: tgOn,
            title: `🔥 Proteção Térmica (Thermal Guard ${cfg.ThermalGuardLimitC || 85}°C)`,
            desc: tgOn
              ? "Aplica redução segura automática caso CPU/GPU aqueça por 15s consecutivos"
              : "Desativado — ative em Otimizar para proteção térmica automática",
            tag: tgOn ? "ATIVO" : "OFF",
            cls: tgOn ? "ok" : "warn"
          },
          {
            ok: idleOn,
            title: `💤 Modo Idle AFK (${cfg.AutoIdleMinutes || 10} min → Ultra Silencioso)`,
            desc: idleOn
              ? "Derruba o PC para consumo mínimo ao se afastar do teclado/mouse e restaura na hora"
              : "Desativado — ative em Otimizar para economizar quando sair da frente do PC",
            tag: idleOn ? "ATIVO" : "OFF",
            cls: idleOn ? "ok" : "warn"
          },
          {
            ok: ultraLowOn,
            title: "🍃 Ultra-Low Footprint (EcoQoS + WebView2 Suspend)",
            desc: ultraLowOn
              ? "0% GPU/CPU minimizado ou na bandeja • –90% escritas no SSD"
              : "Desativado — ative em Ajustes para consumo mínimo em segundo plano",
            tag: ultraLowOn ? "0% IDLE" : "OFF",
            cls: ultraLowOn ? "cool" : "warn"
          }
        ];

        const okCount = prots.filter((p) => p.ok).length;
        if ($("scanProtCountPill")) $("scanProtCountPill").textContent = `${okCount}/${prots.length} ATIVAS`;

        $("scanProtList").innerHTML = prots.map((p) => `
          <div class="scan-prot-item ${p.ok ? "ok" : "warn"}">
            <div>
              <div class="scan-prot-title">${p.title}</div>
              <div class="scan-prot-desc">${esc(p.desc)}</div>
            </div>
            <span class="status-tag ${p.cls}">${p.tag}</span>
          </div>
        `).join("");
      }
    }

    // Tooltips ao vivo da barra lateral direita de hardware (estilo Driver Booster)
    if ($("dockSys")) $("dockSys").title = `Consumo agora: ${wStr} • Hoje: ${fmtMoney(s.TodayCost, cur)}`;
    if ($("dockWin")) $("dockWin").title = `Windows: ${t.IsAdmin ? "Modo Admin ✓" : "Sem Admin ⚠"} • PawnIO: ${t.PawnIoInstalled ? "Ativo ✓" : "Ausente"}`;
    if ($("dockCpu")) $("dockCpu").title = `CPU: ${t.CpuName || "--"} (${ct} • ${fmtNum(t.CpuWatts, 1)}W)`;
    if ($("dockGpu")) $("dockGpu").title = `GPU: ${t.GpuName || "--"} (${gt} • ${t.GpuIsIntegrated ? "Integrada" : fmtNum(t.GpuWatts, 1) + "W"})`;
    if ($("dockRam")) $("dockRam").title = `RAM: ${t.RamUsedGb !== null ? fmtNum(t.RamUsedGb, 1) : "--"} / ${t.RamTotalGb !== null ? fmtNum(t.RamTotalGb, 0) : "--"} GB (${t.RamLoadPercent !== null ? fmtNum(t.RamLoadPercent, 0) : "--"}%)`;
    if ($("dockSsd")) $("dockSsd").title = `SSD/Discos: Saúde ${t.MinDiskHealthPercent !== null && t.MinDiskHealthPercent !== undefined ? t.MinDiskHealthPercent + "%" : "--"} • Máx ${t.MaxStorageTempC !== null ? fmtNum(t.MaxStorageTempC, 0) + "°C" : "--"}`;

    if (state.scanCompleted) {
      renderScanResults(payload);
    }
  }

  function renderTools(payload) {
    const t = payload.Telemetry || {};
    const cfg = payload.Settings || {};
    const sess = payload.Session || {};
    const cur = cfg.CurrencySymbol || "R$";

    if ($("toolOverlayStatus")) {
      $("toolOverlayStatus").textContent = cfg.ShowOverlay ? "Ativo" : "Desativado";
      $("toolOverlayStatus").className = "badge " + (cfg.ShowOverlay ? "badge-ok" : "badge-muted");
    }
    if ($("chkToolOverlayLock") && document.activeElement !== $("chkToolOverlayLock")) {
      $("chkToolOverlayLock").checked = cfg.OverlayLockInGames !== false;
    }
    if ($("toolSessStatus")) {
      $("toolSessStatus").textContent = sess.Active ? `Gravando (${sess.Name || "Sessão"})` : "Parado";
      $("toolSessStatus").className = "badge " + (sess.Active ? "badge-ok" : "badge-muted");
    }
    if ($("toolTariffBadge")) {
      $("toolTariffBadge").textContent = "v" + (payload.AppVersion || "1.0.7");
    }
    if ($("toolApiStatus")) {
      const on = !!payload.LocalApiRunning;
      $("toolApiStatus").textContent = on ? `:${cfg.LocalApiPort || 48731}` : "Desativada";
      $("toolApiStatus").className = "badge " + (on ? "badge-ok" : "badge-muted");
    }
    if ($("toolPawnStatus")) {
      const ok = t.IsAdmin && t.PawnIoInstalled;
      $("toolPawnStatus").textContent = ok ? "SHA-256 ✓" : (t.IsAdmin ? "Instalar PawnIO" : "Sem Admin");
      $("toolPawnStatus").className = "badge " + (ok ? "badge-ok" : "badge-warn");
    }
  }

  function renderBattery(t) {
    const card = $("batteryCard");
    if (!card) return;
    const b = t.Battery;
    if (!b || !b.Present) {
      card.classList.add("hidden");
      return;
    }
    card.classList.remove("hidden");
    $("batStatusSub").textContent = b.StatusText || "";
    $("batChargePct").textContent = `${b.ChargePercent}%`;
    $("batRemaining").textContent = b.RemainingMinutes ? fmtHours(b.RemainingMinutes / 60) : (b.OnAcPower ? "AC" : "--");
    $("batRate").textContent = b.ChargeRateWatts ? `${fmtNum(b.ChargeRateWatts, 1)} W` : "-- W";
    $("batVolt").textContent = b.VoltageV ? `${fmtNum(b.VoltageV, 2)} V` : "-- V";
    $("batCaps").textContent = (b.FullChargeCapacityMwh && b.DesignCapacityMwh)
      ? `${fmtNum(b.FullChargeCapacityMwh, 0)} / ${fmtNum(b.DesignCapacityMwh, 0)}`
      : "--";
    $("batWear").textContent = b.WearPercent !== null && b.WearPercent !== undefined ? `${fmtNum(b.WearPercent, 1)}%` : "--%";
    $("batHealthBadge").textContent = b.HealthPercent !== null && b.HealthPercent !== undefined
      ? `Saúde: ${fmtNum(b.HealthPercent, 0)}%`
      : `${b.ChargePercent}%`;
  }

  function renderTopProcesses(t) {
    const tbody = $("tblTopProcesses");
    if (!tbody) return;
    const list = t.TopProcesses || [];
    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="4" class="muted">Coletando processos...</td></tr>';
      return;
    }
    tbody.innerHTML = list.map((p) => {
      const pct = Math.min(100, Math.max(0, p.CpuPercent || 0));
      const barCol = pct >= 40 ? "var(--rose)" : (pct >= 15 ? "var(--amber)" : "var(--cyan)");
      const ramStr = p.RamMb >= 1024 ? `${fmtNum(p.RamMb / 1024, 2)} GB` : `${fmtNum(p.RamMb, 0)} MB`;
      return `
        <tr>
          <td><strong>${esc(p.Name)}</strong></td>
          <td><div class="bar-inline"><div style="width:${Math.max(3, pct)}%;background:${barCol}"></div></div></td>
          <td class="num" style="color:${barCol}"><strong>${fmtNum(pct, 1)}%</strong></td>
          <td class="num muted">${ramStr}</td>
        </tr>
      `;
    }).join("");
  }

  function renderSystem(payload) {
    const t = payload.Telemetry;
    const gpuLabel = t.GpuIsIntegrated ? "Placa de Vídeo (Integrada)" : "Placa de Vídeo (GPU Dedicada)";
    const gpuSubParts = [];
    if (t.GpuVramTotalMb) gpuSubParts.push(`VRAM: ${fmtNum(t.GpuVramUsedMb || 0, 0)} / ${fmtNum(t.GpuVramTotalMb, 0)} MB`);
    if (t.SecondaryGpuName) gpuSubParts.push(`+ Integrada: ${t.SecondaryGpuName}`);
    const gpuSub = gpuSubParts.length ? gpuSubParts.join(" • ") : (t.GpuIsIntegrated ? "Gráficos integrados ao processador" : "Monitoramento ativo");
    const specs = [
      { label: "Processador (CPU)", val: t.CpuName, sub: t.CpuClockMhz ? `Clock atual: ${fmtNum(t.CpuClockMhz, 0)} MHz` : "Monitoramento ativo" },
      { label: gpuLabel, val: t.GpuName, sub: gpuSub },
      { label: "Placa-mãe", val: t.MotherboardName, sub: `${(t.Voltages || []).length} sensores de voltagem` },
      { label: "Memória & Discos", val: t.RamTotalGb ? `${fmtNum(t.RamTotalGb, 0)} GB RAM` : "Memória", sub: (t.StorageNames && t.StorageNames.length) ? t.StorageNames.join(" • ") : "Sem discos listados" }
    ];

    $("sysSpecsGrid").innerHTML = specs.map((s) => `
      <div class="mini-stat-card">
        <div class="mini-stat-label">${esc(s.label)}</div>
        <div class="mini-stat-val" style="font-size:15px;line-height:1.3">${esc(s.val)}</div>
        <div class="mini-stat-sub">${esc(s.sub)}</div>
      </div>
    `).join("");

    const fans = t.Fans || [];
    $("tblFans").innerHTML = fans.length === 0
      ? '<tr><td colspan="4" class="muted">Nenhuma ventoinha reportada.</td></tr>'
      : fans.map((f) => `
          <tr>
            <td><span class="cat-pill ${catClass(f.HardwareType)}">${esc(f.HardwareType)}</span></td>
            <td>${esc(f.SensorName)}</td>
            <td class="num cyan"><strong>${fmtNum(f.Value, 0)} ${esc(f.Unit)}</strong></td>
            <td class="num muted">${fmtNum(f.Max, 0)} ${esc(f.Unit)}</td>
          </tr>
        `).join("");

    const cl = [...(t.Loads || []), ...(t.Clocks || []).slice(0, 12)];
    $("tblClocksLoads").innerHTML = cl.length === 0
      ? '<tr><td colspan="4" class="muted">Sem dados de clocks/cargas.</td></tr>'
      : cl.map((c) => `
          <tr>
            <td><span class="cat-pill ${catClass(c.HardwareType)}">${esc(c.HardwareType)}</span></td>
            <td>${esc(c.SensorName)}</td>
            <td class="num"><strong>${fmtNum(c.Value, c.Unit === "%" ? 1 : 0)} ${esc(c.Unit)}</strong></td>
            <td class="num muted">${fmtNum(c.Max, c.Unit === "%" ? 1 : 0)} ${esc(c.Unit)}</td>
          </tr>
        `).join("");
  }

  // ==================== HiDPI INTERACTIVE CHARTS ====================
  function prepCanvas(canvas) {
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return null;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w: rect.width, h: rect.height };
  }

  function themeColors() {
    const light = document.documentElement.getAttribute("data-theme") === "light";
    return {
      grid: light ? "rgba(15,23,42,0.08)" : "rgba(148,163,184,0.12)",
      axis: light ? "#64748b" : "#94a3b8",
      cyan: light ? "#0284c7" : "#38bdf8",
      green: light ? "#059669" : "#34d399",
      purple: light ? "#7c3aed" : "#a78bfa",
      amber: light ? "#d97706" : "#fbbf24",
      rose: light ? "#e11d48" : "#fb7185"
    };
  }

  function drawLineChart(canvasId, data, seriesCfg, unit, minMaxFloor) {
    const canvas = $(canvasId);
    const p = prepCanvas(canvas);
    if (!p) return;
    const { ctx, w, h } = p;
    const col = themeColors();

    const pad = { left: 46, right: 14, top: 14, bottom: 24 };
    const pw = w - pad.left - pad.right;
    const ph = h - pad.top - pad.bottom;

    let peak = minMaxFloor;
    for (const pt of data) {
      for (const s of seriesCfg) {
        const v = pt[s.key];
        if (v !== null && v !== undefined && v > peak) peak = v;
      }
    }
    const maxVal = Math.ceil((peak * 1.18) / 10) * 10;

    // Grid
    ctx.font = "11px 'Segoe UI', sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const y = pad.top + ph - (ph * i) / steps;
      ctx.strokeStyle = col.grid;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(w - pad.right, y);
      ctx.stroke();

      ctx.fillStyle = col.axis;
      ctx.fillText(`${Math.round((maxVal * i) / steps)}${unit}`, pad.left - 8, y);
    }

    if (data.length < 2) {
      ctx.textAlign = "center";
      ctx.fillStyle = col.axis;
      ctx.fillText("Coletando amostras ao vivo...", pad.left + pw / 2, pad.top + ph / 2);
      return;
    }

    const dx = pw / Math.max(1, state.maxPoints - 1);
    const startX = pad.left + pw - dx * (data.length - 1);

    for (const s of seriesCfg) {
      const pts = [];
      for (let i = 0; i < data.length; i++) {
        const val = data[i][s.key];
        if (val === null || val === undefined) continue;
        const x = startX + i * dx;
        const y = pad.top + ph - Math.max(0, Math.min(1, val / maxVal)) * ph;
        pts.push({ x, y });
      }
      if (pts.length < 2) continue;

      // Area fill
      if (s.fill) {
        const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + ph);
        grad.addColorStop(0, s.color + "38");
        grad.addColorStop(1, s.color + "02");
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.lineTo(pts[pts.length - 1].x, pad.top + ph);
        ctx.lineTo(pts[0].x, pad.top + ph);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
      }

      // Stroke
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width || 2;
      ctx.lineJoin = "round";
      ctx.stroke();

      // End dot
      const last = pts[pts.length - 1];
      ctx.beginPath();
      ctx.arc(last.x, last.y, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = s.color;
      ctx.fill();
    }

    // Hover metadata
    state.hoverCharts[canvasId] = {
      type: "line",
      data,
      seriesCfg,
      unit,
      pad,
      startX,
      dx
    };
  }

  function drawBarChart(canvasId, days, cfg) {
    const canvas = $(canvasId);
    const p = prepCanvas(canvas);
    if (!p || !days || days.length === 0) return;
    const { ctx, w, h } = p;
    const col = themeColors();
    const cur = (cfg && cfg.CurrencySymbol) || "R$";
    const tariff = (cfg && cfg.TariffPerKwh) || 0.85;

    const pad = { left: 16, right: 16, top: 24, bottom: 26 };
    const pw = w - pad.left - pad.right;
    const ph = h - pad.top - pad.bottom;

    const maxKwh = Math.max(0.2, ...days.map((d) => d.EnergyKwh || 0)) * 1.25;
    const slotW = pw / days.length;
    const barW = Math.max(12, Math.min(38, slotW * 0.54));

    ctx.strokeStyle = col.grid;
    ctx.beginPath();
    ctx.moveTo(pad.left, pad.top + ph);
    ctx.lineTo(w - pad.right, pad.top + ph);
    ctx.stroke();

    const barsMeta = [];
    days.forEach((d, i) => {
      const cx = pad.left + slotW * i + slotW / 2;
      const bh = ((d.EnergyKwh || 0) / maxKwh) * ph;
      const drawH = (d.EnergyKwh || 0) > 0 ? Math.max(4, bh) : 0;
      const bx = cx - barW / 2;
      const by = pad.top + ph - drawH;
      const isToday = i === days.length - 1;

      if (drawH > 0) {
        const grad = ctx.createLinearGradient(0, by, 0, pad.top + ph);
        grad.addColorStop(0, isToday ? col.green : col.cyan);
        grad.addColorStop(1, isToday ? "#10b98188" : "#6366f188");
        ctx.fillStyle = grad;
        roundRectTop(ctx, bx, by, barW, drawH, 5);
        ctx.fill();
      }

      // Label top (apenas quando cabe)
      ctx.font = "10.5px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = col.axis;
      if (days.length <= 7 && (d.EnergyKwh || 0) > 0) {
        ctx.fillText(`${fmtNum(d.EnergyKwh, 2)}`, cx, Math.max(12, by - 8));
      }

      // Label bottom
      const lbl = isToday ? "Hoje" : formatShortDate(d.Date);
      ctx.fillText(lbl, cx, pad.top + ph + 15);

      barsMeta.push({ x1: bx - 4, x2: bx + barW + 4, day: d, cost: (d.EnergyKwh || 0) * tariff, cur });
    });

    state.hoverCharts[canvasId] = { type: "bar", bars: barsMeta };
  }

  function drawMonthlyBarChart(canvasId, reportsDesc, cfg) {
    const canvas = $(canvasId);
    const p = prepCanvas(canvas);
    if (!p) return;
    const { ctx, w, h } = p;
    const col = themeColors();
    const cur = (cfg && cfg.CurrencySymbol) || "R$";

    const list = (reportsDesc || []).slice(0, 12).reverse(); // ordem cronologica ate 12 meses
    const pad = { left: 16, right: 16, top: 24, bottom: 26 };
    const pw = w - pad.left - pad.right;
    const ph = h - pad.top - pad.bottom;

    if (list.length === 0) {
      ctx.font = "12px 'Segoe UI', sans-serif";
      ctx.fillStyle = col.axis;
      ctx.textAlign = "center";
      ctx.fillText("Sem dados mensais ainda", w / 2, h / 2);
      return;
    }

    const maxKwh = Math.max(1.0, ...list.map((m) => m.EnergyKwh || 0)) * 1.25;
    const slotW = pw / list.length;
    const barW = Math.max(18, Math.min(54, slotW * 0.52));

    ctx.strokeStyle = col.grid;
    ctx.beginPath();
    ctx.moveTo(pad.left, pad.top + ph);
    ctx.lineTo(w - pad.right, pad.top + ph);
    ctx.stroke();

    const barsMeta = [];
    list.forEach((m, i) => {
      const cx = pad.left + slotW * i + slotW / 2;
      const bh = ((m.EnergyKwh || 0) / maxKwh) * ph;
      const drawH = (m.EnergyKwh || 0) > 0 ? Math.max(5, bh) : 2;
      const bx = cx - barW / 2;
      const by = pad.top + ph - drawH;

      const grad = ctx.createLinearGradient(0, by, 0, pad.top + ph);
      if (m.IsCurrentMonth) {
        grad.addColorStop(0, col.green);
        grad.addColorStop(1, "#10b98166");
      } else {
        grad.addColorStop(0, col.purple);
        grad.addColorStop(1, "#38bdf866");
      }
      ctx.fillStyle = grad;
      roundRectTop(ctx, bx, by, barW, drawH, 6);
      ctx.fill();

      ctx.font = "10.5px 'Segoe UI', sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = m.IsCurrentMonth ? col.green : col.axis;
      ctx.fillText(`${fmtNum(m.EnergyKwh, 1)} kWh`, cx, Math.max(12, by - 7));

      ctx.fillStyle = col.axis;
      ctx.fillText(formatMonthLabel(m.MonthKey, true), cx, pad.top + ph + 15);

      barsMeta.push({ x1: bx - 6, x2: bx + barW + 6, month: m, cur });
    });

    state.hoverCharts[canvasId] = { type: "monthly", bars: barsMeta };
  }

  function roundRectTop(ctx, x, y, w, h, r) {
    const rad = Math.min(r, w / 2, h);
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
  }

  function attachChartHover(canvasId) {
    const canvas = $(canvasId);
    if (!canvas) return;
    const tip = $("chartTooltip");
    canvas.addEventListener("mousemove", (ev) => {
      const meta = state.hoverCharts[canvasId];
      if (!meta) return;
      const rect = canvas.getBoundingClientRect();
      const mx = ev.clientX - rect.left;

      if (meta.type === "line" && meta.data.length > 0) {
        const idx = Math.round((mx - meta.startX) / meta.dx);
        if (idx < 0 || idx >= meta.data.length) {
          tip.classList.add("hidden");
          return;
        }
        const pt = meta.data[idx];
        const rows = meta.seriesCfg
          .map((s) => {
            const v = pt[s.key];
            return `<div><span style="color:${s.color}">●</span> ${s.label}: <strong>${v !== null && v !== undefined ? fmtNum(v, 1) + meta.unit : "--"}</strong></div>`;
          })
          .join("");
        tip.innerHTML = `<div style="color:#94a3b8;margin-bottom:3px">${pt.time}</div>${rows}`;
        positionTooltip(tip, ev.clientX, ev.clientY);
      } else if (meta.type === "hourly") {
        const hit = meta.bars.find((b) => mx >= b.x1 && mx <= b.x2);
        if (!hit) {
          tip.classList.add("hidden");
          return;
        }
        tip.innerHTML = `
          <div style="color:#94a3b8;margin-bottom:3px"><strong>${String(hit.hour).padStart(2, "0")}:00 – ${String(hit.hour).padStart(2, "0")}:59</strong></div>
          <div>Consumo: <strong style="color:#38bdf8">${fmtNum(hit.wh, 1)} Wh (${fmtNum(hit.kwh, 3)} kWh)</strong></div>
          <div>Custo: <strong style="color:#34d399">${fmtMoney(hit.cost, hit.cur)}</strong></div>
        `;
        positionTooltip(tip, ev.clientX, ev.clientY);
      } else if (meta.type === "bar") {
        const hit = meta.bars.find((b) => mx >= b.x1 && mx <= b.x2);
        if (!hit) {
          tip.classList.add("hidden");
          return;
        }
        const d = hit.day;
        tip.innerHTML = `
          <div style="color:#94a3b8;margin-bottom:3px"><strong>${formatDateBr(d.Date)}</strong></div>
          <div>Consumo: <strong style="color:#38bdf8">${fmtNum(d.EnergyKwh, 3)} kWh</strong></div>
          <div>Custo: <strong style="color:#34d399">${fmtMoney(hit.cost, hit.cur)}</strong></div>
          <div>Média / Pico: <strong>${fmtNum(d.AverageWatts, 0)}W / ${fmtNum(d.PeakWatts, 0)}W</strong></div>
        `;
        positionTooltip(tip, ev.clientX, ev.clientY);
      } else if (meta.type === "monthly") {
        const hit = meta.bars.find((b) => mx >= b.x1 && mx <= b.x2);
        if (!hit) {
          tip.classList.add("hidden");
          return;
        }
        const m = hit.month;
        const deltaTxt = (m.DeltaKwhPercent !== null && m.DeltaKwhPercent !== undefined)
          ? `<div>vs Mês Anterior: <strong>${m.DeltaKwhPercent > 0 ? "+" : ""}${fmtNum(m.DeltaKwhPercent, 1)}%</strong></div>`
          : "";
        tip.innerHTML = `
          <div style="color:#94a3b8;margin-bottom:3px"><strong>${esc(formatMonthLabel(m.MonthKey, false))}</strong>${m.IsCurrentMonth ? " (Atual)" : ""}</div>
          <div>Consumo: <strong style="color:#38bdf8">${fmtNum(m.EnergyKwh, 2)} kWh</strong> (${m.DaysRecorded}d)</div>
          <div>Custo: <strong style="color:#34d399">${fmtMoney(m.Cost, hit.cur)}</strong></div>
          <div>Média / Pico: <strong>${fmtNum(m.AverageWatts, 0)}W / ${fmtNum(m.PeakWatts, 0)}W</strong></div>
          ${deltaTxt}
        `;
        positionTooltip(tip, ev.clientX, ev.clientY);
      }
    });

    canvas.addEventListener("mouseleave", () => tip.classList.add("hidden"));
  }

  function positionTooltip(tip, cx, cy) {
    tip.classList.remove("hidden");
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    const x = cx + 14 + tw > window.innerWidth ? cx - tw - 14 : cx + 14;
    const y = cy + 14 + th > window.innerHeight ? cy - th - 14 : cy + 14;
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }

  function drawCcSpark(canvasId, arr, color, minV, maxV) {
    const c = $(canvasId);
    const p = prepCanvas(c);
    if (!p || !arr || arr.length < 2) return;
    const { ctx, w, h } = p;
    const padY = 3;
    const dx = (w - 6) / Math.max(1, arr.length - 1);
    ctx.beginPath();
    arr.forEach((v, idx) => {
      const norm = Math.max(0, Math.min(1, (v - minV) / Math.max(1, maxV - minV)));
      const x = idx * dx;
      const y = h - padY - norm * (h - padY * 2);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.7;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();

    const last = arr[arr.length - 1];
    const norm = Math.max(0, Math.min(1, (last - minV) / Math.max(1, maxV - minV)));
    ctx.beginPath();
    ctx.arc((arr.length - 1) * dx, h - padY - norm * (h - padY * 2), 2.5, 0, Math.PI * 2);
    ctx.fillStyle = "#ffffff";
    ctx.fill();
  }

  function drawCcNetWave() {
    const c = $("ccNetWave");
    const p = prepCanvas(c);
    if (!p) return;
    const { ctx, w, h } = p;
    const col = themeColors();
    const down = state.ccSeries.down;
    const up = state.ccSeries.up;
    const pad = { l: 30, r: 8, t: 8, b: 16 };
    const pw = w - pad.l - pad.r;
    const ph = h - pad.t - pad.b;

    const maxV = Math.max(50, ...down, ...up) * 1.25;
    ctx.font = "9.5px 'Segoe UI', sans-serif";
    ctx.fillStyle = col.axis;
    ctx.textAlign = "right";
    for (let i = 0; i <= 3; i++) {
      const y = pad.t + ph - (ph * i) / 3;
      ctx.strokeStyle = col.grid;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
      const val = (maxV * i) / 3;
      ctx.fillText(val >= 1024 ? `${(val / 1024).toFixed(0)}M` : `${Math.round(val)}K`, pad.l - 5, y + 3);
    }

    const plot = (arr, strokeCol, fillCol) => {
      if (arr.length < 2) return;
      const dx = pw / Math.max(1, arr.length - 1);
      ctx.beginPath();
      arr.forEach((v, i) => {
        const x = pad.l + i * dx;
        const y = pad.t + ph - Math.min(1, v / maxV) * ph;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = 2;
      ctx.lineJoin = "round";
      ctx.stroke();

      ctx.lineTo(pad.l + (arr.length - 1) * dx, pad.t + ph);
      ctx.lineTo(pad.l, pad.t + ph);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, pad.t, 0, pad.t + ph);
      g.addColorStop(0, fillCol);
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g;
      ctx.fill();
    };

    plot(down, col.cyan, "rgba(56,189,248,0.22)");
    plot(up, col.purple, "rgba(167,139,250,0.18)");

    ctx.fillStyle = col.axis;
    ctx.textAlign = "left"; ctx.fillText("-60 s", pad.l, h - 3);
    ctx.textAlign = "right"; ctx.fillText("agora", w - pad.r, h - 3);
  }

  function redrawAllCharts() {
    if (document.hidden || !state.windowFocused) return;
    const col = themeColors();
    if (state.view === "overview") {
      const cs = state.ccSeries;
      drawCcSpark("ccSpCpu", cs.cpu, col.cyan, 0, 100);
      drawCcSpark("ccSpRam", cs.ram, col.purple, 0, 100);
      drawCcSpark("ccSpGpu", cs.gpu, "#60a5fa", 0, 100);
      drawCcSpark("ccSpWall", cs.wall, col.green, 40, Math.max(260, ...cs.wall) * 1.15);
      drawCcNetWave();
    }

    if (state.payload && state.payload.Summary && state.view === "energy") {
      const days14 = state.payload.Summary.Last14Days || [];
      drawBarChart("chartEnergy14Days", days14, state.payload.Settings);
      drawHourlyChart("chartHourlyToday", state.payload.Summary.HourlyWhToday, state.payload.Settings);
      drawMonthlyBarChart("chartEnergyMonthly", state.payload.Summary.MonthlyReports, state.payload.Settings);
    }
  }

  ["chartEnergy14Days", "chartHourlyToday", "chartEnergyMonthly"].forEach(attachChartHover);
  let resizeRaf = 0;
  window.addEventListener("resize", () => {
    if (window.innerWidth < 300 || window.innerHeight < 200) return;
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      redrawAllCharts();
    });
  });

  function formatDateBr(iso) {
    if (!iso || iso.length < 10) return iso || "";
    const [y, m, d] = iso.split("-");
    return `${d}/${m}/${y}`;
  }

  function formatShortDate(iso) {
    if (!iso || iso.length < 10) return iso || "";
    const [, m, d] = iso.split("-");
    return `${d}/${m}`;
  }

  function esc(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ==================== HOST BRIDGE OR DEMO FALLBACK ====================
  if (isHost) {
    window.chrome.webview.addEventListener("message", (event) => {
      if (!event.data) return;
      if (event.data.Type === "initProgress") {
        updateSplashProgress(event.data.Percent || 50, event.data.Message || "");
      } else if (event.data.Type === "toast") {
        showToast(event.data.Message || "");
      } else if (event.data.Type === "windowState") {
        if ($("winMaxIcon")) {
          $("winMaxIcon").innerHTML = event.data.IsMaximized
            ? '<rect x="1.5" y="3" width="7.5" height="7.5" fill="none" stroke="currentColor" stroke-width="1.3"/><polyline points="3.5,3 3.5,1.5 10.5,1.5 10.5,8.5 9,8.5" fill="none" stroke="currentColor" stroke-width="1.3"/>'
            : '<rect x="1.5" y="1.5" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.3"/>';
        }
      } else if (event.data.Type === "windowFocus") {
        state.windowFocused = !!event.data.Focused;
        syncAnimPause();
        if (state.windowFocused) requestAnimationFrame(() => redrawAllCharts());
      } else if (event.data.Type === "telemetry") {
        render(event.data);
      }
    });
    sendHost({ action: "ready" });
  } else {
    // Modo preview no navegador (dados simulados realistas para desenvolvimento/screenshots)
    const demoParams = new URLSearchParams(window.location.search || "");
    const demoLang = demoParams.get("lang") || "pt-BR";
    const demoView = demoParams.get("view") || "overview";
    let tick = 0;
    const demoDays = [];
    const today = new Date();
    for (let i = 13; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const iso = d.toISOString().slice(0, 10);
      const wh = i === 0 ? 740 : 650 + Math.round(Math.sin(i * 1.1) * 280 + 420);
      demoDays.push({
        Date: iso,
        EnergyWh: wh,
        EnergyKwh: wh / 1000,
        ActiveSeconds: 21000 + (i % 4) * 3600,
        PeakWatts: 235 + (i % 5) * 14,
        AverageWatts: 138 + (i % 3) * 18
      });
    }

    const pushDemo = () => {
      tick++;
      const cpuW = 28 + Math.sin(tick * 0.4) * 9 + Math.random() * 4;
      const gpuW = 58 + Math.cos(tick * 0.3) * 18 + Math.random() * 5;
      const wallW = (cpuW + gpuW + 30) / 0.85;
      const cpuT = 51 + Math.sin(tick * 0.35) * 5;
      const gpuT = 48 + Math.cos(tick * 0.25) * 4;

      const demo = {
        Type: "telemetry",
        AppVersion: "1.0.11",
        AppMemoryMb: 46.8,
        DataDirectory: "C:\\Users\\Demo\\AppData\\Local\\PcPowerMonitor",
        Settings: {
          TariffPerKwh: demoLang === "en-US" ? 0.17 : 0.89,
          CurrencySymbol: demoLang === "en-US" ? "$" : "R$",
          PsuEfficiencyPercent: 85,
          BaseSystemWatts: 30,
          PollIntervalSeconds: 2,
          TempWarningC: 75,
          TempCriticalC: 88,
          MinimizeToTrayOnClose: true,
          StartWithWindows: true,
          AutoEcoOutsideGames: true,
          AutoIdleEco: true,
          AutoIdleMinutes: 10,
          ThermalGuardEnabled: true,
          ThermalGuardLimitC: 85,
          Language: demoLang,
          StartView: demoView,
          Theme: document.documentElement.getAttribute("data-theme") || "dark"
        },
        Tuning: {
          ActiveProfile: "eco",
          EffectiveReason: "manual",
          BaselineStockWatts: 186,
          EstimatedWattsSaved: 42.6,
          CpuMaxPercent: 99,
          CpuEpp: 65,
          CpuBoostMode: 3,
          PassiveCooling: true,
          PcieAspmEco: false,
          HasDedicatedGpu: true,
          DedicatedGpuVendor: "AMD",
          DedicatedGpuName: "AMD Radeon RX 580 2048SP",
          GpuPowerLimitSupported: true,
          GpuControlBackend: "AMD ADL OverdriveN",
          GpuMinPercent: 70,
          GpuPowerLimitPercent: 85,
          GpuDefaultWatts: 150,
          GpuCurrentLimitWatts: 127,
          ThermalGuardTriggered: false,
          IdleEcoTriggered: false,
          SafetyNote: "GPU dedicada AMD pronta via AMD ADL OverdriveN oficial! Redução segura de Power Limit certificada pela VBIOS (70% – 100%, nunca acima de fábrica).",
          LastActionMessage: "Aplicado com segurança: CPU 99% (EPP 65) • Resfriamento Passivo • PCIe ASPM • AMD GPU 85% (-15%)"
        },
        Telemetry: {
          TimeLabel: new Date().toLocaleTimeString("pt-BR"),
          IsAdmin: true,
          PawnIoInstalled: true,
          Paused: false,
          CpuName: "12th Gen Intel Core i5-12400F",
          GpuName: "AMD Radeon RX 580 2048SP",
          MotherboardName: "H610M-GAMING D4",
          StorageNames: ["NVMe Kingston SNV2S 1TB"],
          CpuWatts: cpuW,
          GpuWatts: gpuW,
          OtherWatts: 0,
          ComponentsTotalWatts: cpuW + gpuW,
          EstimatedWallWatts: wallW,
          CpuTempC: cpuT,
          GpuTempC: gpuT,
          GpuHotspotC: gpuT + 9.4,
          MaxStorageTempC: 39.0,
          MinDiskHealthPercent: 94,
          CpuLoadPercent: 26 + Math.sin(tick * 0.5) * 12,
          GpuLoadPercent: 34 + Math.cos(tick * 0.3) * 15,
          RamLoadPercent: 54.2,
          RamUsedGb: 8.7,
          RamTotalGb: 16.0,
          GpuVramUsedMb: 2140,
          GpuVramTotalMb: 8192,
          CpuClockMhz: 4000,
          GpuClockMhz: 1284,
          GpuFanRpm: 1420,
          MaxFanRpm: 1420,
          NetDownloadKBps: 14800 + Math.sin(tick * 0.25) * 4200 + Math.random() * 1800,
          NetUploadKBps: 2450 + Math.cos(tick * 0.3) * 850 + Math.random() * 450,
          ActiveNetworkName: "Wi-Fi 5 GHz (585 Mbps)",
          Networks: [
            { AdapterName: "Wi-Fi 5 GHz", DownloadKBps: 14800, UploadKBps: 2450, DataDownloadedGb: 12.4, DataUploadedGb: 1.8 }
          ],
          PowerSensors: [
            { HardwareType: "CPU", HardwareName: "Intel i5-12400F", SensorName: "CPU Package", Value: cpuW, Min: 14, Max: 65, Unit: "W" },
            { HardwareType: "GPU", HardwareName: "AMD RX 580", SensorName: "GPU Package", Value: gpuW, Min: 22, Max: 148, Unit: "W" }
          ],
          Temperatures: [
            { HardwareType: "CPU", HardwareName: "Intel i5-12400F", SensorName: "CPU Package", Value: cpuT, Min: 38, Max: 69, Unit: "°C" },
            { HardwareType: "GPU", HardwareName: "AMD RX 580", SensorName: "GPU Core", Value: gpuT, Min: 35, Max: 74, Unit: "°C" },
            { HardwareType: "GPU", HardwareName: "AMD RX 580", SensorName: "GPU Hot Spot", Value: gpuT + 9.4, Min: 42, Max: 83, Unit: "°C" },
            { HardwareType: "Placa-mãe", HardwareName: "H610M-GAMING D4", SensorName: "VRM MOS", Value: 44.5, Min: 36, Max: 54, Unit: "°C" },
            { HardwareType: "Armazenamento", HardwareName: "NVMe Kingston 1TB", SensorName: "Temperature", Value: 39.0, Min: 34, Max: 44, Unit: "°C" }
          ],
          Voltages: [
            { HardwareType: "Placa-mãe", HardwareName: "H610M-GAMING D4", SensorName: "+12V", Value: 12.048, Min: 11.98, Max: 12.11, Unit: "V" },
            { HardwareType: "Placa-mãe", HardwareName: "H610M-GAMING D4", SensorName: "+5V", Value: 5.04, Min: 5.01, Max: 5.06, Unit: "V" },
            { HardwareType: "Placa-mãe", HardwareName: "H610M-GAMING D4", SensorName: "+3.3V", Value: 3.312, Min: 3.296, Max: 3.328, Unit: "V" },
            { HardwareType: "CPU", HardwareName: "Intel i5-12400F", SensorName: "CPU VCore", Value: 1.142, Min: 0.785, Max: 1.245, Unit: "V" },
            { HardwareType: "GPU", HardwareName: "AMD RX 580", SensorName: "GPU Core", Value: 1.037, Min: 0.75, Max: 1.15, Unit: "V" }
          ],
          Fans: [
            { HardwareType: "GPU", HardwareName: "AMD RX 580", SensorName: "GPU Fan", Value: 1420, Min: 0, Max: 2400, Unit: "RPM" },
            { HardwareType: "Placa-mãe", HardwareName: "H610M-GAMING D4", SensorName: "CPU Fan", Value: 1180, Min: 850, Max: 1650, Unit: "RPM" }
          ],
          Clocks: [
            { HardwareType: "CPU", HardwareName: "Intel i5-12400F", SensorName: "Core #1", Value: 4000, Min: 800, Max: 4400, Unit: "MHz" },
            { HardwareType: "GPU", HardwareName: "AMD RX 580", SensorName: "GPU Core", Value: 1284, Min: 300, Max: 1284, Unit: "MHz" }
          ],
          Loads: [
            { HardwareType: "CPU", HardwareName: "Intel i5-12400F", SensorName: "CPU Total", Value: 26.4, Min: 3, Max: 89, Unit: "%" },
            { HardwareType: "GPU", HardwareName: "AMD RX 580", SensorName: "GPU Core", Value: 34.1, Min: 0, Max: 99, Unit: "%" },
            { HardwareType: "Memória", HardwareName: "Generic Memory", SensorName: "Memory", Value: 54.2, Min: 42, Max: 78, Unit: "%" }
          ],
          Disks: [
            {
              DriveNumber: 0,
              Model: "Micron 2300 NVMe 512GB",
              DriveLetters: "C:",
              MediaType: "SSD NVMe",
              InterfaceType: "NVMe PCIe 3.0 x4",
              Firmware: "23000030",
              TrimSupported: true,
              HealthPercent: 94,
              HealthCode: "good",
              HealthStatus: demoLang === "en-US" ? "Healthy" : "Saudável",
              TemperatureC: 39,
              TotalWrittenGb: 38400,
              TotalReadGb: 41200,
              PowerOnHours: 4120,
              PowerOnCount: 985,
              TotalSizeGb: 477,
              FreeSizeGb: 162,
              UsedPercent: 66,
              SmartAttributes: [
                { IdHex: "0x01", Name: "Critical Warning", Current: 0, Worst: 0, Threshold: 0, RawValue: "0" },
                { IdHex: "0x02", Name: "Composite Temperature", Current: 39, Worst: 54, Threshold: 75, RawValue: "312 K" },
                { IdHex: "0x03", Name: "Available Spare", Current: 100, Worst: 100, Threshold: 10, RawValue: "100%" },
                { IdHex: "0x05", Name: "Percentage Used", Current: 6, Worst: 6, Threshold: 100, RawValue: "6%" },
                { IdHex: "0x06", Name: "Data Units Read", Current: 100, Worst: 100, Threshold: 0, RawValue: "84,377,600" },
                { IdHex: "0x07", Name: "Data Units Written", Current: 100, Worst: 100, Threshold: 0, RawValue: "78,643,200" }
              ]
            }
          ]
        },
        Summary: {
          TodayKwh: 0.74,
          TodayCost: 0.74 * (demoLang === "en-US" ? 0.17 : 0.89),
          TodayActiveHours: 5.2,
          TodayPeakWatts: 248,
          TodayAvgWatts: 142,
          WeekKwh: 7.42,
          WeekCost: 7.42 * (demoLang === "en-US" ? 0.17 : 0.89),
          WeekAvgDailyKwh: 1.06,
          WeekDaysRecorded: 7,
          MonthKwh: 22.8,
          MonthCost: 22.8 * (demoLang === "en-US" ? 0.17 : 0.89),
          ProjectedMonthKwh: 31.8,
          ProjectedMonthCost: 31.8 * (demoLang === "en-US" ? 0.17 : 0.89),
          MonthDaysRecorded: 21,
          CurrentMonthKey: "2026-11",
          NextMonthResetDate: "2026-12-01",
          DaysUntilMonthReset: 4,
          PreviousMonthKwh: 26.4,
          PreviousMonthCost: 26.4 * (demoLang === "en-US" ? 0.17 : 0.89),
          MonthDeltaKwhPercent: -13.6,
          MonthDeltaCost: -3.6 * (demoLang === "en-US" ? 0.17 : 0.89),
          MonthlyReports: [
            { MonthKey: "2026-11", EnergyKwh: 22.8, Cost: 22.8 * (demoLang === "en-US" ? 0.17 : 0.89), TariffPerKwh: demoLang === "en-US" ? 0.17 : 0.89, ActiveHours: 148, DaysRecorded: 27, AverageWatts: 142, PeakWatts: 256, AvgDailyKwh: 0.84, IsCurrentMonth: true, DeltaKwhPercent: -13.6 },
            { MonthKey: "2026-10", EnergyKwh: 26.4, Cost: 26.4 * (demoLang === "en-US" ? 0.17 : 0.89), TariffPerKwh: demoLang === "en-US" ? 0.17 : 0.89, ActiveHours: 172, DaysRecorded: 31, AverageWatts: 154, PeakWatts: 274, AvgDailyKwh: 0.85, IsCurrentMonth: false, DeltaKwhPercent: -7.0 },
            { MonthKey: "2026-09", EnergyKwh: 28.4, Cost: 28.4 * (demoLang === "en-US" ? 0.17 : 0.89), TariffPerKwh: demoLang === "en-US" ? 0.17 : 0.89, ActiveHours: 184, DaysRecorded: 30, AverageWatts: 158, PeakWatts: 281, AvgDailyKwh: 0.95, IsCurrentMonth: false, DeltaKwhPercent: 5.2 },
            { MonthKey: "2026-08", EnergyKwh: 27.0, Cost: 27.0 * (demoLang === "en-US" ? 0.17 : 0.89), TariffPerKwh: demoLang === "en-US" ? 0.17 : 0.89, ActiveHours: 176, DaysRecorded: 29, AverageWatts: 153, PeakWatts: 269, AvgDailyKwh: 0.93, IsCurrentMonth: false, DeltaKwhPercent: null }
          ],
          Last14Days: demoDays,
          AllDays: [...demoDays].reverse()
        }
      };
      render(demo);
    };

    for (let k = 0; k < 60; k++) pushDemo();
    if (demoView && demoView !== "scan") {
      switchView(demoView);
      if (demoView === "disks") {
        openSmartDisks.add(0);
        pushDemo();
      }
    }
    setInterval(pushDemo, 2000);
  }
})();

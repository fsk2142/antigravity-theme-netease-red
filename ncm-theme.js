/* __AG_PLUGIN_NCM_THEME_START__ */
/**
 * 网易云音乐标准红主题扩展脚本 (NetEase Cloud Music Red Theme · v0.1.2 云村律动融合版)
 * @ncm-version: 0.1.2
 * 兼容：船板 Antigravity 主题补丁 v6.0.x ~ v6.1.7+ (user/custom.js 沙箱)
 *
 * v0.1.2 实机审查全量修复：
 *   1. domObserver 无条件挂载于 document.documentElement，并补齐 DOMContentLoaded 回退（解决 body 未就绪冷启动失活）
 *   2. findProjectFolderIconWrap 直接识别 Antigravity 2.37.0 真实属性 [data-project-icon="folder"] / [data-testid="project-header-icon"]
 *   3. ensureNcmStyleActive 每次复核 #ncm-theme-isolated-style 位置，被移至 #ag-custom-fonts 后时自动回位其前
 *   4. 船板「跟随系统」开关改为冒泡阶段 + 延时读取最终 aria-checked，彻底消除双 capture 监听竞态
 *   5. 清理未赋值的 data-ncm-play-btn 死代码，统一使用实机验证的 send-button / input-cancel-button 锚点
 */
;(() => {
  const NCM_NS = 'ncm-theme-ncm';
  const STORAGE_KEY = 'ag_ncm_theme_mode'; // 'off' | 'light' | 'dark' | 'auto'
  const ISOLATED_STYLE_ID = 'ncm-theme-isolated-style';
  const START_MARKER = '/*' + ' __AG_PLUGIN_NCM_THEME_START__ ' + '*/';
  const END_MARKER = '/*' + ' __AG_PLUGIN_NCM_THEME_END__ ' + '*/';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const IS_TOP_WINDOW = window.top === window;

  let disposed = false;
  let applyTimerId = 0;
  let builtinRetryTimerId = 0;
  let followSyncTimerId = 0;
  let resizeRafId = 0;
  let wasStreaming = false;
  let eqDockEl = null;
  let eqLastGeom = '';
  let composerResizeObs = null;
  let observedComposerEl = null;
  const bootTimers = [];
  const boundListeners = [];

  const readThemeVar = (key) => {
    try {
      const v = typeof ctx !== 'undefined' && ctx && ctx.themeVars && ctx.themeVars[key];
      return typeof v === 'string' ? v.trim().toLowerCase() : '';
    } catch {}
    return '';
  };

  const isSoundEnabled = () => {
    const v = readThemeVar('--ncm-sound');
    return v === 'on' || v === '1' || v === 'true';
  };

  const isEqDockDisabled = () => {
    const v = readThemeVar('--ncm-eq-dock');
    return v === 'off' || v === '0' || v === 'false';
  };

  const readCookieMode = () => {
    try {
      const raw = document.cookie || '';
      const m = raw.match(/(?:^|;\s*)ag_ncm_theme_mode=(light|dark|auto|off)(?:;|$)/);
      return m ? m[1] : null;
    } catch {}
    return null;
  };

  const writeCookieMode = (mode) => {
    try {
      document.cookie = `${STORAGE_KEY}=${mode}; path=/; max-age=31536000; SameSite=Lax`;
    } catch {}
  };

  const readConfigDefaultMode = () => {
    const v = readThemeVar('--ncm-default-mode');
    if (v === 'light' || v === 'dark' || v === 'auto') return v;
    return null;
  };

  const readMode = () => {
    const c = readCookieMode();
    if (c === 'light' || c === 'dark' || c === 'auto' || c === 'off') return c;
    try {
      const v = typeof Storage !== 'undefined' && Storage.prototype && Storage.prototype.getItem
        ? Storage.prototype.getItem.call(localStorage, STORAGE_KEY)
        : localStorage.getItem(STORAGE_KEY);
      if (v === 'light' || v === 'dark' || v === 'auto' || v === 'off') return v;
    } catch {}
    return readConfigDefaultMode() || 'off';
  };

  const writeMode = (mode) => {
    writeCookieMode(mode);
    try {
      if (typeof Storage !== 'undefined' && Storage.prototype && Storage.prototype.setItem) {
        Storage.prototype.setItem.call(localStorage, STORAGE_KEY, mode);
      } else {
        localStorage.setItem(STORAGE_KEY, mode);
      }
    } catch {}
  };

  const resolveSystemPolarity = () => {
    try {
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
      }
    } catch {}
    return 'light';
  };

  const getCustomStyleEl = () => document.getElementById('antigravity-user-custom-style');

  const extractNcmCssSlice = () => {
    const styleEl = getCustomStyleEl();
    if (!styleEl) return null;
    const text = styleEl.textContent || '';
    const start = text.indexOf(START_MARKER);
    if (start === -1) return null;
    const end = text.indexOf(END_MARKER, start + START_MARKER.length);
    if (end === -1) return null;
    return text.slice(start, end + END_MARKER.length);
  };

  const removeIsolatedStyle = () => {
    const el = document.getElementById(ISOLATED_STYLE_ID);
    if (el) el.remove();
  };

  const markPluginNode = (el) => {
    el.setAttribute('data-ag-plugin-ui', '1');
    el.setAttribute('data-ag-no-i18n', '1');
    el.setAttribute('data-ncm-owned', NCM_NS);
    return el;
  };

  // 独立 <style id="ncm-theme-isolated-style"> 始终保持在 #ag-custom-fonts 之前：
  // 若被其他脚本挪到 #ag-custom-fonts 之后，自动回位至其前，既自愈又零触发船板重排循环
  const ensureNcmStyleActive = (wantActive) => {
    if (!wantActive) {
      removeIsolatedStyle();
      return false;
    }
    const slice = extractNcmCssSlice();
    if (!slice) {
      removeIsolatedStyle();
      return false;
    }
    const head = document.head || document.documentElement;
    if (!head) return false;
    const anchor = document.getElementById('ag-custom-fonts');
    let iso = document.getElementById(ISOLATED_STYLE_ID);
    if (!iso) {
      iso = markPluginNode(document.createElement('style'));
      iso.id = ISOLATED_STYLE_ID;
      if (anchor && anchor.parentNode === head) {
        head.insertBefore(iso, anchor);
      } else {
        head.appendChild(iso);
      }
    } else if (anchor && anchor.parentNode === head) {
      const isBeforeAnchor = Boolean(
        iso.parentNode === head &&
        (iso.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)
      );
      if (!isBeforeAnchor) {
        head.insertBefore(iso, anchor);
      }
    }
    if (iso.textContent !== slice) {
      iso.textContent = slice;
    }
    if (iso.disabled) iso.disabled = false;
    return true;
  };

  const pruneDetachedListeners = () => {
    for (let i = boundListeners.length - 1; i >= 0; i -= 1) {
      const item = boundListeners[i];
      if (item.el && item.el !== window && item.el !== document && item.el.isConnected === false) {
        try {
          item.el.removeEventListener(item.type, item.handler, item.options);
          if (item.el.__ncm_builtin_hooked) delete item.el.__ncm_builtin_hooked;
          if (item.el.__ncm_follow_hooked) delete item.el.__ncm_follow_hooked;
        } catch {}
        boundListeners.splice(i, 1);
      }
    }
  };

  const addManagedListener = (el, type, handler, options) => {
    if (!el || typeof el.addEventListener !== 'function') return;
    pruneDetachedListeners();
    el.addEventListener(type, handler, options);
    boundListeners.push({ el, type, handler, options });
  };

  const disconnectComposerResizeObs = () => {
    if (composerResizeObs) {
      try { composerResizeObs.disconnect(); } catch {}
      composerResizeObs = null;
    }
    observedComposerEl = null;
  };

  const clearEnhancedAttributes = () => {
    document.querySelectorAll('[data-ncm-now-playing]').forEach((el) => el.removeAttribute('data-ncm-now-playing'));
    document.querySelectorAll('[data-ncm-ws-icon]').forEach((el) => el.removeAttribute('data-ncm-ws-icon'));
    document.querySelectorAll('[data-ncm-track-hdr]').forEach((el) => el.removeAttribute('data-ncm-track-hdr'));
    document.querySelectorAll('[data-ncm-thinking-hdr]').forEach((el) => el.removeAttribute('data-ncm-thinking-hdr'));
    if (document.documentElement) {
      document.documentElement.removeAttribute('data-ncm-streaming');
    }
    wasStreaming = false;
    disconnectComposerResizeObs();
  };

  const removeVisualDecorations = () => {
    document
      .querySelectorAll(`[data-ncm-owned="${NCM_NS}"]:not([data-ncm-preset-btn]):not(#${ISOLATED_STYLE_ID})`)
      .forEach((el) => el.remove());
    eqDockEl = null;
    eqLastGeom = '';
    clearEnhancedAttributes();
  };

  const removeAllOwnedNodes = () => {
    removeIsolatedStyle();
    document.querySelectorAll(`[data-ncm-owned="${NCM_NS}"]`).forEach((el) => el.remove());
    eqDockEl = null;
    eqLastGeom = '';
    clearEnhancedAttributes();
    if (document.documentElement) {
      document.documentElement.removeAttribute('data-ncm-theme');
    }
  };

  const resolveEffectiveTheme = () => {
    const mode = readMode();
    if (mode === 'off') {
      ensureNcmStyleActive(false);
      return null;
    }
    if (!ensureNcmStyleActive(true)) return null;
    return mode === 'auto' ? resolveSystemPolarity() : mode; // 'light' | 'dark'
  };

  const ensureTopBar = () => {
    if (!IS_TOP_WINDOW || !document.body) return;
    if (document.getElementById('ncm-top-bar')) return;
    const bar = markPluginNode(document.createElement('div'));
    bar.id = 'ncm-top-bar';
    bar.className = 'ncm-top-bar';
    bar.setAttribute('aria-hidden', 'true');
    document.body.appendChild(bar);
  };

  const ensureEqDock = () => {
    if (!IS_TOP_WINDOW || !document.body || isEqDockDisabled()) return null;
    if (eqDockEl && eqDockEl.isConnected) return eqDockEl;
    const existing = document.getElementById('ncm-eq-dock');
    if (existing) {
      eqDockEl = existing;
      return eqDockEl;
    }
    const dock = markPluginNode(document.createElement('div'));
    dock.id = 'ncm-eq-dock';
    dock.className = 'ncm-eq-dock';
    dock.setAttribute('aria-hidden', 'true');
    const barCount = 42;
    const mid = (barCount - 1) / 2;
    for (let i = 0; i < barCount; i += 1) {
      const bar = document.createElement('span');
      bar.className = 'ncm-eq-col';
      const dist = Math.abs(i - mid) / mid;
      const peakPct = `${Math.round(100 - dist * 56)}%`;
      const dur = `${(0.68 + dist * 0.28 + ((i * 7) % 3) * 0.06).toFixed(2)}s`;
      const del = `${(dist * 0.62 + ((i * 5) % 4) * 0.04).toFixed(2)}s`;
      bar.style.setProperty('--ncm-eq-h', peakPct);
      bar.style.setProperty('--ncm-eq-dur', dur);
      bar.style.setProperty('--ncm-eq-del', del);
      dock.appendChild(bar);
    }
    document.body.appendChild(dock);
    eqDockEl = dock;
    eqLastGeom = '';
    return eqDockEl;
  };

  const findMainComposerEl = () => {
    const candidates = document.querySelectorAll(
      '#antigravity\\.agentSidePanelInputBox, [id="antigravity.agentSidePanelInputBox"], .surface-composer'
    );
    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      if (!el || typeof el.getBoundingClientRect !== 'function') continue;
      if (el.classList && el.classList.contains('agy-floating-composer-pill')) continue;
      if (el.closest && el.closest(
        '[data-testid="side-question-tab-composer"], [data-testid="side-question-tab-content"], [data-side-panel-composer], [role="dialog"]'
      )) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width >= 160 && rect.height >= 28 && rect.bottom > 0 && rect.top < window.innerHeight) {
        return el;
      }
    }
    return null;
  };

  const hasActiveModalOrTooltip = () => {
    const dialogs = document.querySelectorAll('[role="dialog"], .settings-modal-container');
    for (let i = 0; i < dialogs.length; i += 1) {
      const d = dialogs[i];
      if (
        d.hasAttribute('data-closed') ||
        d.hasAttribute('data-ending-style') ||
        d.hasAttribute('inert') ||
        d.hasAttribute('hidden')
      ) {
        continue;
      }
      const r = d.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return true;
    }
    const tt = document.getElementById('ag-live-metrics-tooltip');
    if (tt && tt.getAttribute('data-visible') === '1') return true;
    return false;
  };

  const positionEqDock = (force = false) => {
    if (!IS_TOP_WINDOW || isEqDockDisabled()) return;
    if (!eqDockEl || !eqDockEl.isConnected) return;
    if (!force && !wasStreaming) return;
    const composer = findMainComposerEl();
    if (!composer) {
      eqDockEl.style.opacity = '0';
      eqLastGeom = '';
      return;
    }
    const rect = composer.getBoundingClientRect();
    const l = Math.round(rect.left);
    const w = Math.round(rect.width);
    const top = Math.max(6, Math.round(rect.top - 30));
    const hiddenByOverlay = hasActiveModalOrTooltip();
    const geom = `${l},${w},${top},${hiddenByOverlay ? '1' : '0'}`;
    if (geom === eqLastGeom) return;
    eqLastGeom = geom;
    eqDockEl.style.left = `${l}px`;
    eqDockEl.style.width = `${w}px`;
    eqDockEl.style.top = `${top}px`;
    eqDockEl.style.opacity = hiddenByOverlay ? '0' : '';
  };

  const bindComposerResizeObs = (composer) => {
    if (disposed || !composer || composer === observedComposerEl || typeof ResizeObserver !== 'function') return;
    disconnectComposerResizeObs();
    observedComposerEl = composer;
    composerResizeObs = new ResizeObserver(() => {
      if (disposed || !wasStreaming) return;
      if (resizeRafId) return;
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = 0;
        if (!disposed) positionEqDock(true);
      });
    });
    composerResizeObs.observe(composer);
  };

  const playCompletionChime = () => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (typeof AudioCtx !== 'function') return;
      const ac = new AudioCtx();
      const now = ac.currentTime;
      const notes = [523.25, 783.99]; // C5 -> G5 柔和双音
      for (let i = 0; i < notes.length; i += 1) {
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(notes[i], now + i * 0.11);
        gain.gain.setValueAtTime(0.0001, now + i * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.05, now + i * 0.11 + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.11 + 0.22);
        osc.connect(gain);
        gain.connect(ac.destination);
        osc.start(now + i * 0.11);
        osc.stop(now + i * 0.11 + 0.24);
      }
      if (typeof ac.close === 'function') {
        setTimeout(() => { try { ac.close(); } catch {} }, 500);
      }
    } catch {}
  };

  const triggerSettlePulse = () => {
    let btns = document.querySelectorAll('button[data-testid="send-button"], .agy-send-button');
    if (btns.length === 0) {
      btns = document.querySelectorAll('button[data-testid="voice-start-button"]');
    }
    btns.forEach((btn) => {
      if (!btn || !btn.classList) return;
      btn.classList.remove('ncm-settle-pulse');
      btn.classList.add('ncm-settle-pulse');
      setTimeout(() => {
        try { btn.classList.remove('ncm-settle-pulse'); } catch {}
      }, 400);
    });
  };

  const syncStreamingState = () => {
    if (!IS_TOP_WINDOW || !document.documentElement) return;
    const composer = findMainComposerEl();
    let isStreaming = false;
    if (composer) {
      const cancelBtn = composer.querySelector(
        'button[data-testid="input-cancel-button"], button[aria-label*="停止"], button[aria-label*="Stop" i], button[aria-label*="Cancel" i]'
      );
      if (cancelBtn) {
        const r = cancelBtn.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && !cancelBtn.disabled) {
          isStreaming = true;
        }
      }
      if (!isStreaming) {
        const selRow = document.querySelector(
          '.agy-sidebar-row[data-selected="true"], [data-testid="conversation-row-sidebar"][data-selected="true"]'
        );
        if (selRow && (selRow.getAttribute('aria-busy') === 'true' || selRow.querySelector('[data-testid="status-loading-spinner"]'))) {
          isStreaming = true;
        }
      }
    }
    if (!composer) {
      wasStreaming = false;
      document.documentElement.removeAttribute('data-ncm-streaming');
      disconnectComposerResizeObs();
      return;
    }
    if (wasStreaming && !isStreaming) {
      triggerSettlePulse();
      if (isSoundEnabled()) playCompletionChime();
    }
    wasStreaming = isStreaming;
    if (isStreaming) {
      ensureEqDock();
      bindComposerResizeObs(composer);
      document.documentElement.setAttribute('data-ncm-streaming', '1');
      positionEqDock(true);
    } else {
      document.documentElement.removeAttribute('data-ncm-streaming');
    }
  };

  // 直接认 Antigravity 2.37.0 实机验证的属性 [data-project-icon="folder"] 与 [data-testid="project-header-icon"]
  const findProjectFolderIconWrap = (hdr) => {
    const direct = hdr.querySelector(
      '[data-project-icon="folder"], [data-testid="project-header-icon"], [data-testid*="folder"]'
    );
    if (direct) {
      if (direct.tagName && direct.tagName.toLowerCase() === 'svg') {
        const p = direct.parentElement;
        return p && p !== hdr && p.tagName.toLowerCase() !== 'button' ? p : direct;
      }
      return direct;
    }
    const folderSvg = hdr.querySelector('svg[class*="folder" i]');
    if (folderSvg) {
      const p = folderSvg.parentElement;
      return p && p !== hdr && p.tagName.toLowerCase() !== 'button' ? p : folderSvg;
    }
    return null;
  };

  const syncSidebarEnhancements = () => {
    if (!IS_TOP_WINDOW) return;

    const projectHeaders = document.querySelectorAll('button[data-testid="project-header"], button[data-project-card="true"]');
    projectHeaders.forEach((hdr) => {
      if (!hdr || typeof hdr.querySelector !== 'function') return;
      let isOpen = null;
      const ariaExp = hdr.getAttribute('aria-expanded');
      if (ariaExp === 'true' || ariaExp === 'false') {
        isOpen = ariaExp === 'true';
      } else {
        const dState = hdr.getAttribute('data-state') || hdr.getAttribute('data-open') || hdr.getAttribute('data-expanded');
        if (dState === 'open' || dState === 'true' || dState === '1') isOpen = true;
        else if (dState === 'closed' || dState === 'false' || dState === '0') isOpen = false;
      }
      if (isOpen === null) {
        const parent = hdr.parentElement;
        if (parent) {
          isOpen = Boolean(parent.querySelector('[data-testid="conversation-row-sidebar"], .agy-sidebar-row'));
        }
      }
      const iconWrap = findProjectFolderIconWrap(hdr);
      if (iconWrap && iconWrap !== hdr) {
        const desired = isOpen ? 'open' : 'closed';
        if (iconWrap.getAttribute('data-ncm-ws-icon') !== desired) {
          iconWrap.setAttribute('data-ncm-ws-icon', desired);
        }
      }
    });

    const RUN_SEL = '[data-testid="status-loading-spinner"], [aria-busy="true"], [role="progressbar"], .animate-spin';
    const rows = document.querySelectorAll('.agy-sidebar-row, [data-testid="conversation-row-sidebar"]');
    rows.forEach((row) => {
      if (!row || typeof row.querySelector !== 'function') return;
      const isRun = row.getAttribute('aria-busy') === 'true' || Boolean(row.querySelector(RUN_SEL));
      const existingEq = row.querySelector('.ncm-mini-eq');
      if (isRun) {
        if (row.getAttribute('data-ncm-now-playing') !== '1') {
          row.setAttribute('data-ncm-now-playing', '1');
        }
        if (!existingEq) {
          const eq = markPluginNode(document.createElement('span'));
          eq.className = 'ncm-mini-eq';
          eq.setAttribute('aria-hidden', 'true');
          for (let k = 0; k < 3; k += 1) {
            eq.appendChild(document.createElement('span'));
          }
          row.appendChild(eq);
        }
      } else {
        if (row.getAttribute('data-ncm-now-playing') === '1') {
          row.removeAttribute('data-ncm-now-playing');
        }
        if (existingEq) existingEq.remove();
      }
    });
  };

  const syncMarkdownEnhancements = () => {
    // 1) 代码块标题栏音轨红线与唱片指示灯（严格排除含 <pre> 的正文包裹容器且限定高度 <= 48px）
    const codeSurfaces = document.querySelectorAll('.md-code-surface');
    codeSurfaces.forEach((surf) => {
      const firstChild = surf.firstElementChild;
      if (
        !firstChild ||
        firstChild.tagName === 'PRE' ||
        firstChild.tagName === 'CODE' ||
        firstChild.getAttribute('data-ncm-track-hdr') === '1'
      ) {
        return;
      }
      if (firstChild.querySelector && firstChild.querySelector('pre')) return;
      const rect = typeof firstChild.getBoundingClientRect === 'function' ? firstChild.getBoundingClientRect() : null;
      if (rect && (rect.height <= 0 || rect.height > 48)) return;
      firstChild.setAttribute('data-ncm-track-hdr', '1');
    });

    // 2) 思考过程折叠标题编曲红线
    const thinkBtns = document.querySelectorAll(
      '[data-markdown-root] button[aria-expanded]:not([data-ncm-thinking-hdr="1"]), [data-testid="conversation-view"] button[aria-expanded]:not([data-ncm-thinking-hdr="1"])'
    );
    thinkBtns.forEach((btn) => {
      if (btn.closest && btn.closest('.surface-composer, [data-testid="conversation-list-sidebar"]')) return;
      const txt = String(btn.textContent || '').trim();
      if (/^(思考|深度思考|正在思考|已思考|Thinking|Thought|Worked for|Reasoning)/i.test(txt)) {
        btn.setAttribute('data-ncm-thinking-hdr', '1');
      }
    });
  };

  const createVinylSVG = (small = false) => {
    const size = small ? 14 : 18;
    const wrap = markPluginNode(document.createElement('span'));
    wrap.className = small ? 'ncm-vinyl ncm-vinyl--sm' : 'ncm-vinyl';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" xmlns="${SVG_NS}"><circle cx="12" cy="12" r="10.5" fill="#1D1D22" stroke="#EC4141" stroke-width="1.5"/><circle cx="12" cy="12" r="7.4" stroke="rgba(255,255,255,0.14)" stroke-width="1" stroke-dasharray="2.4 2.4"/><circle cx="12" cy="12" r="4.2" fill="#EC4141"/><circle cx="12" cy="12" r="1.4" fill="#FFFFFF"/></svg>`;
    return wrap;
  };

  const createEqBars = () => {
    const eq = markPluginNode(document.createElement('span'));
    eq.className = 'ncm-eq';
    eq.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 3; i += 1) {
      const bar = document.createElement('span');
      bar.className = 'ncm-eq-bar';
      eq.appendChild(bar);
    }
    return eq;
  };

  const createHeadphonesSVG = () => {
    const wrap = markPluginNode(document.createElement('span'));
    wrap.className = 'ncm-headphones';
    wrap.setAttribute('aria-hidden', 'true');
    wrap.innerHTML = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="#EC4141" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" xmlns="${SVG_NS}"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3z"/><path d="M3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>`;
    return wrap;
  };

  const createPlayheadDot = () => {
    const dot = markPluginNode(document.createElement('span'));
    dot.className = 'ncm-playhead-dot';
    dot.setAttribute('aria-hidden', 'true');
    return dot;
  };

  // 直接挂载到「主题模式」胶囊栏第 8 / 9 格，并联动船板「跟随系统」开关
  const ensureThemeModeButtons = (effective) => {
    if (disposed || !IS_TOP_WINDOW) return;
    const group = document.querySelector('[data-slot="toggle-group"][data-ag-theme-toggle-group="1"], [data-ag-theme-toggle-group="1"]');
    if (!group) return;

    if (!group.__ncm_builtin_hooked) {
      group.__ncm_builtin_hooked = true;
      const onBuiltinClick = (ev) => {
        if (disposed) return;
        const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
        if (!btn || !group.contains(btn)) return;
        if (btn.hasAttribute('data-ncm-preset-btn')) return;
        if (readMode() !== 'off') {
          writeMode('off');
          if (builtinRetryTimerId) clearTimeout(builtinRetryTimerId);
          builtinRetryTimerId = setTimeout(() => {
            builtinRetryTimerId = 0;
            if (!disposed) applyThemeAndUI();
          }, 30);
        }
      };
      addManagedListener(group, 'click', onBuiltinClick, true);
    }

    // 联动船板「跟随系统」开关：使用冒泡阶段 + 40ms 后读取船板落定后的 aria-checked，零竞态
    const card = group.closest ? group.closest('.agy-card') : null;
    const followSw = card && card.querySelector('[data-ag-sys-follow-switch="1"]');
    if (followSw && !followSw.__ncm_follow_hooked) {
      followSw.__ncm_follow_hooked = true;
      addManagedListener(followSw, 'click', () => {
        if (disposed) return;
        const cur = readMode();
        if (cur !== 'light' && cur !== 'dark' && cur !== 'auto') return;
        if (followSyncTimerId) clearTimeout(followSyncTimerId);
        followSyncTimerId = setTimeout(() => {
          followSyncTimerId = 0;
          if (disposed) return;
          const isNowOn = followSw.getAttribute('aria-checked') === 'true';
          writeMode(isNowOn ? 'auto' : resolveSystemPolarity());
          applyThemeAndUI();
        }, 40);
      }, false);
    }

    const sampleBtn = group.querySelector('button[data-ag-meadow-btn="1"], button[data-ag-morandi-btn="1"], button[data-ag-native-theme-slot="light"], button');
    const baseClass = sampleBtn ? sampleBtn.className : '';

    const specs = [
      {
        mode: 'light',
        order: '8',
        label: '云村红 · 浅色',
        svg: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" xmlns="${SVG_NS}" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#FDF2F2" stroke="#EC4141" stroke-width="1.8"/><circle cx="12" cy="12" r="6.2" stroke="rgba(236,65,65,0.35)" stroke-width="1" stroke-dasharray="2.2 2.2"/><circle cx="12" cy="12" r="3.4" fill="#EC4141"/><circle cx="12" cy="12" r="1.2" fill="#FFFFFF"/></svg>`,
      },
      {
        mode: 'dark',
        order: '9',
        label: '云村红 · 暗色',
        svg: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" xmlns="${SVG_NS}" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#1D1D22" stroke="#EC4141" stroke-width="1.8"/><circle cx="12" cy="12" r="6.2" stroke="rgba(255,255,255,0.22)" stroke-width="1" stroke-dasharray="2.2 2.2"/><circle cx="12" cy="12" r="3.4" fill="#EC4141"/><circle cx="12" cy="12" r="1.2" fill="#FFFFFF"/></svg>`,
      },
    ];

    for (const s of specs) {
      let btn = group.querySelector(`button[data-ncm-preset-btn="${s.mode}"]`);
      if (!btn) {
        btn = markPluginNode(document.createElement('button'));
        btn.type = 'button';
        btn.className = baseClass;
        btn.setAttribute('data-ncm-preset-btn', s.mode);
        btn.setAttribute('aria-label', s.label);
        btn.setAttribute('title', s.label);
        btn.setAttribute('aria-pressed', 'false');
        btn.style.order = s.order;
        btn.innerHTML = `<span class="shrink-0 flex items-center">${s.svg}</span>`;
        addManagedListener(btn, 'click', (ev) => {
          if (disposed) return;
          ev.stopPropagation();
          writeMode(s.mode);
          applyThemeAndUI();
        });
        group.appendChild(btn);
      }
      const isActive = effective === s.mode;
      btn.setAttribute('aria-pressed', String(isActive));
      btn.setAttribute('title', !effective && readMode() === s.mode ? `${s.label}（样式未加载）` : s.label);
    }
  };

  let observedTaPanel = null;
  let taAttrObserver = null;

  const bindTaPanelObserver = (panel) => {
    if (disposed || !panel || panel === observedTaPanel) return;
    if (taAttrObserver) taAttrObserver.disconnect();
    observedTaPanel = panel;
    taAttrObserver = new MutationObserver(() => {
      if (!disposed) scheduleApply();
    });
    taAttrObserver.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  };

  function applyThemeAndUI() {
    if (disposed) return;
    try {
      const effective = resolveEffectiveTheme();
      ensureThemeModeButtons(effective);

      const html = document.documentElement;
      if (!effective) {
        if (html && html.hasAttribute('data-ncm-theme')) {
          html.removeAttribute('data-ncm-theme');
        }
        removeVisualDecorations();
        return;
      }

      if (html && html.getAttribute('data-ncm-theme') !== effective) {
        html.setAttribute('data-ncm-theme', effective);
      }

      ensureTopBar();
      syncStreamingState();
      syncSidebarEnhancements();
      syncMarkdownEnhancements();

      document.querySelectorAll('.ag-live-metrics-pill').forEach((pill) => {
        if (!pill.querySelector('.ncm-vinyl')) {
          pill.insertBefore(createVinylSVG(true), pill.firstChild);
        }
      });

      const taPanel = document.getElementById('ag-token-analytics-panel');
      if (!taPanel) return;
      bindTaPanelObserver(taPanel);
      if (taPanel.hidden) return;

      const titleRow = taPanel.querySelector('.ag-ta-title-row');
      if (titleRow && !titleRow.querySelector('.ncm-vinyl')) {
        titleRow.insertBefore(createVinylSVG(false), titleRow.firstChild);
        titleRow.appendChild(createEqBars());
      }

      taPanel.querySelectorAll('#ag-ta-model-list, .ag-ta-list--model').forEach((modelList) => {
        const card = modelList.closest('.ag-ta-card');
        const h2 = card && card.querySelector('.ag-ta-card-h2');
        if (h2 && !h2.querySelector('.ncm-headphones')) {
          h2.insertBefore(createHeadphonesSVG(), h2.firstChild);
        }
      });

      taPanel.querySelectorAll('.ag-ta-track-inner').forEach((trackInner) => {
        const pct = parseFloat((trackInner.style && trackInner.style.width) || '0');
        if (pct > 2 && !trackInner.querySelector('.ncm-playhead-dot')) {
          trackInner.appendChild(createPlayheadDot());
        }
      });
    } catch (err) {
      console.warn('[NCM Theme] applyThemeAndUI skipped:', err);
    }
  }

  function scheduleApply() {
    if (disposed || applyTimerId) return;
    applyTimerId = setTimeout(() => {
      applyTimerId = 0;
      if (!disposed) applyThemeAndUI();
    }, 180);
  }

  const RELEVANT_QUERY_SEL =
    '[data-ag-theme-toggle-group="1"], #ag-token-analytics-panel, .ag-live-metrics-pill, .ag-ta-track-inner, button[data-testid="input-cancel-button"], button[data-testid="send-button"], [data-testid="status-loading-spinner"], button[data-testid="project-header"], [data-project-icon="folder"], .md-code-surface, [role="dialog"]';

  const isRelevantAttrTarget = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.getAttribute && el.getAttribute('data-ag-plugin-ui') === '1') return false;
    const id = el.id || '';
    if (id === 'ag-live-metrics-tooltip' || id === 'ag-token-analytics-panel') return true;
    const role = el.getAttribute ? (el.getAttribute('role') || '') : '';
    if (role === 'dialog') return true;
    const tid = el.getAttribute ? (el.getAttribute('data-testid') || '') : '';
    if (tid === 'project-header' || tid === 'conversation-row-sidebar') return true;
    if (el.hasAttribute && el.hasAttribute('data-project-card')) return true;
    const cls = typeof el.className === 'string' ? el.className : '';
    if (cls.includes('settings-modal-container') || cls.includes('agy-sidebar-row')) return true;
    return false;
  };

  const isRelevantNode = (node) => {
    if (!node || node.nodeType !== 1) return false;
    if (node.tagName === 'BODY') return true;
    if (node.getAttribute && node.getAttribute('data-ag-plugin-ui') === '1') return false;
    const id = node.id || '';
    if (id === 'ag-token-analytics-panel' || id === 'ag-live-metrics-pill' || id === 'ag-live-metrics-tooltip') return true;
    const testid = node.getAttribute ? (node.getAttribute('data-testid') || '') : '';
    if (
      testid === 'input-cancel-button' ||
      testid === 'send-button' ||
      testid === 'status-loading-spinner' ||
      testid === 'project-header' ||
      testid === 'conversation-row-sidebar'
    ) {
      return true;
    }
    const cls = typeof node.className === 'string' ? node.className : '';
    if (
      cls.includes('ag-live-metrics-pill') ||
      cls.includes('ag-ta-') ||
      cls.includes('agy-card') ||
      cls.includes('md-code-surface') ||
      cls.includes('agy-sidebar-row') ||
      cls.includes('surface-composer')
    ) {
      return true;
    }
    if (node.querySelector && node.querySelector(RELEVANT_QUERY_SEL)) {
      return true;
    }
    return false;
  };

  const domObserver = new MutationObserver((mutations) => {
    if (disposed) return;
    for (let i = 0; i < mutations.length; i += 1) {
      const m = mutations[i];
      if (m.type === 'attributes') {
        if (isRelevantAttrTarget(m.target)) {
          scheduleApply();
          return;
        }
        continue;
      }
      const added = m.addedNodes;
      for (let j = 0; j < added.length; j += 1) {
        if (isRelevantNode(added[j])) {
          scheduleApply();
          return;
        }
      }
      const removed = m.removedNodes;
      for (let k = 0; k < removed.length; k += 1) {
        if (isRelevantNode(removed[k])) {
          scheduleApply();
          return;
        }
      }
    }
  });

  const htmlObserver = new MutationObserver(() => {
    if (!disposed) applyThemeAndUI();
  });

  const onStorage = (ev) => {
    if (!disposed && (!ev || ev.key === STORAGE_KEY)) applyThemeAndUI();
  };

  const onResize = () => {
    if (disposed || !wasStreaming || resizeRafId) return;
    resizeRafId = requestAnimationFrame(() => {
      resizeRafId = 0;
      if (!disposed) positionEqDock(true);
    });
  };

  let mediaQuery = null;
  const onMediaChange = () => {
    if (!disposed && readMode() === 'auto') applyThemeAndUI();
  };
  if (typeof window.matchMedia === 'function') {
    mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    addManagedListener(mediaQuery, 'change', onMediaChange);
  }

  // 立即应用 + DOMContentLoaded 兜底 + 冷启动 120ms/600ms 复核，彻底杜绝 body 未就绪或重启竞态
  applyThemeAndUI();
  if (!document.body || document.readyState === 'loading') {
    addManagedListener(document, 'DOMContentLoaded', () => {
      if (!disposed) applyThemeAndUI();
    });
  }
  for (const ms of [120, 600]) {
    bootTimers.push(setTimeout(() => {
      if (!disposed) applyThemeAndUI();
    }, ms));
  }

  // 无条件挂载于 document.documentElement，避免 body 尚未解析时永久漏挂
  if (document.documentElement) {
    domObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-expanded', 'aria-busy', 'data-selected', 'data-state', 'data-visible', 'data-closed', 'hidden'],
    });
    htmlObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-ag-preset', 'data-ag-theme-mode', 'class'],
    });
  }
  addManagedListener(window, 'storage', onStorage);
  addManagedListener(window, 'resize', onResize, { passive: true });

  const cleanup = () => {
    disposed = true;
    domObserver.disconnect();
    htmlObserver.disconnect();
    disconnectComposerResizeObs();
    if (taAttrObserver) {
      taAttrObserver.disconnect();
      taAttrObserver = null;
      observedTaPanel = null;
    }
    if (applyTimerId) {
      clearTimeout(applyTimerId);
      applyTimerId = 0;
    }
    if (builtinRetryTimerId) {
      clearTimeout(builtinRetryTimerId);
      builtinRetryTimerId = 0;
    }
    if (followSyncTimerId) {
      clearTimeout(followSyncTimerId);
      followSyncTimerId = 0;
    }
    if (resizeRafId) {
      cancelAnimationFrame(resizeRafId);
      resizeRafId = 0;
    }
    while (bootTimers.length > 0) {
      clearTimeout(bootTimers.pop());
    }
    while (boundListeners.length > 0) {
      const item = boundListeners.pop();
      try {
        item.el.removeEventListener(item.type, item.handler, item.options);
        if (item.el && item.el.__ncm_builtin_hooked) {
          delete item.el.__ncm_builtin_hooked;
        }
        if (item.el && item.el.__ncm_follow_hooked) {
          delete item.el.__ncm_follow_hooked;
        }
      } catch {}
    }
    removeAllOwnedNodes();
  };

  if (typeof ctx !== 'undefined' && ctx && typeof ctx.onCleanup === 'function') {
    ctx.onCleanup(cleanup);
  }
})();
/* __AG_PLUGIN_NCM_THEME_END__ */

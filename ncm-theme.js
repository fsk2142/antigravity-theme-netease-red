/* __AG_PLUGIN_NCM_THEME_START__ */
/**
 * 网易云音乐标准红主题扩展脚本 (NetEase Cloud Music Red Theme · v0.1.4 云村律动多面板版)
 * @ncm-version: 0.1.4
 * 兼容：船板 Antigravity 主题补丁 v6.0.x ~ v6.2.2+ (user/custom.js 沙箱)
 *
 * v0.1.4 增强与修复：
 *   1. 多面板按需 42 柱 EQ Dock 池：支持主对话、子 Agent 面板（含只读运行态）、旁白追问、分屏多对话与悬浮输入框同时显示各自律动条
 *   2. 排队条/审批卡智能避让 + 按矩形相交精准遮挡检测 + 320ms 轻量位置对齐守护（仅在有活跃律动条时运行）
 *   3. 侧栏 [data-testid="subagent-node"] 与副栏 [data-side-panel-strip] [data-tab-id] 补齐「正在播放」呼吸红条与迷你三柱均衡器
 *   4. 子 Agent / 旁白追问面板补齐思考过程红线与 MutationObserver 监听锚点
 *   5. 识别 Swarm 协作侧栏插件帧（plugin://swarm--*），同步应用云村红主题
 */
;(() => {
  const NCM_NS = 'ncm-theme-ncm';
  const STORAGE_KEY = 'ag_ncm_theme_mode'; // 'off' | 'light' | 'dark' | 'auto'
  const ISOLATED_STYLE_ID = 'ncm-theme-isolated-style';
  const START_MARKER = '/*' + ' __AG_PLUGIN_NCM_THEME_START__ ' + '*/';
  const END_MARKER = '/*' + ' __AG_PLUGIN_NCM_THEME_END__ ' + '*/';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const IS_TOP_WINDOW = window.top === window;
  const IS_SWARM_PLUGIN_FRAME = !!(
    typeof window.location === 'object' &&
    window.location &&
    ((window.location.protocol === 'plugin:' && /^swarm--/i.test(window.location.hostname || '')) ||
      /^plugin:\/\/swarm--/i.test(String(window.location.href || '')))
  );
  if (!IS_TOP_WINDOW && !IS_SWARM_PLUGIN_FRAME) return;

  let disposed = false;
  let applyTimerId = 0;
  let builtinRetryTimerId = 0;
  let followSyncTimerId = 0;
  let resizeRafId = 0;
  let eqAlignTimerId = 0;
  const eqDockMap = new Map(); // anchorEl -> { dock, lastGeom, kind }
  const streamingSet = new Set(); // active anchorEls from previous tick
  const activeObservedEls = new Set();
  let sharedResizeObs = null;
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
    const anchor = document.getElementById('ag-theme-bridge-vars') || document.getElementById('ag-custom-fonts');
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

  const stopEqAlignTimer = () => {
    if (eqAlignTimerId) {
      clearInterval(eqAlignTimerId);
      eqAlignTimerId = 0;
    }
  };

  const disconnectAllResizeObs = () => {
    if (sharedResizeObs) {
      try { sharedResizeObs.disconnect(); } catch {}
      sharedResizeObs = null;
    }
    activeObservedEls.clear();
  };

  const clearEqDockPool = () => {
    stopEqAlignTimer();
    disconnectAllResizeObs();
    eqDockMap.forEach((entry) => {
      try {
        if (entry && entry.dock) entry.dock.remove();
      } catch {}
    });
    eqDockMap.clear();
    streamingSet.clear();
  };

  const clearEnhancedAttributes = () => {
    document.querySelectorAll('[data-ncm-now-playing]').forEach((el) => el.removeAttribute('data-ncm-now-playing'));
    document.querySelectorAll('[data-ncm-ws-icon]').forEach((el) => el.removeAttribute('data-ncm-ws-icon'));
    document.querySelectorAll('[data-ncm-track-hdr]').forEach((el) => el.removeAttribute('data-ncm-track-hdr'));
    document.querySelectorAll('[data-ncm-thinking-hdr]').forEach((el) => el.removeAttribute('data-ncm-thinking-hdr'));
    if (document.documentElement) {
      document.documentElement.removeAttribute('data-ncm-streaming');
    }
    clearEqDockPool();
  };

  const removeVisualDecorations = () => {
    document
      .querySelectorAll(`[data-ncm-owned="${NCM_NS}"]:not([data-ncm-preset-btn]):not(#${ISOLATED_STYLE_ID})`)
      .forEach((el) => el.remove());
    clearEnhancedAttributes();
  };

  const removeAllOwnedNodes = () => {
    removeIsolatedStyle();
    document.querySelectorAll(`[data-ncm-owned="${NCM_NS}"]`).forEach((el) => el.remove());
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
    if (mode === 'auto') {
      if (IS_SWARM_PLUGIN_FRAME && document.documentElement) {
        const hostDataTheme = document.documentElement.getAttribute('data-theme');
        if (hostDataTheme === 'dark' || hostDataTheme === 'light') return hostDataTheme;
      }
      return resolveSystemPolarity();
    }
    return mode; // 'light' | 'dark'
  };

  // 已对齐 DSH v1.0.0 定版：移除顶部 2px 固定红线，并自动清理旧版本残留节点
  const ensureTopBar = () => {
    if (!IS_TOP_WINDOW || !document.body) return;
    const oldBar = document.getElementById('ncm-top-bar');
    if (oldBar) oldBar.remove();
  };

  const createEqDockElement = () => {
    if (!IS_TOP_WINDOW || !document.body || isEqDockDisabled()) return null;
    const dock = markPluginNode(document.createElement('div'));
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
    return dock;
  };

  const isVisibleRect = (el, minW = 1, minH = 1) => {
    if (!el || typeof el.getBoundingClientRect !== 'function') return false;
    const r = el.getBoundingClientRect();
    return r.width >= minW && r.height >= minH && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
  };

  const hasVisibleCancelBtn = (scope) => {
    if (!scope || typeof scope.querySelectorAll !== 'function') return false;
    const btns = scope.querySelectorAll(
      'button[data-testid="input-cancel-button"], button[aria-label*="停止"], button[aria-label*="Stop" i], button[aria-label*="Cancel" i]'
    );
    for (let i = 0; i < btns.length; i += 1) {
      const btn = btns[i];
      if (!btn || btn.disabled) continue;
      if (isVisibleRect(btn, 4, 4)) return true;
    }
    return false;
  };

  const SUBPANE_SCOPE_SEL = '[data-media-drop-scope="subpane"], [data-testid="side-question-tab-content"], [data-pane-id]';
  const PANEL_SCOPE_SEL = '[data-testid="side-question-tab-content"], [data-media-drop-scope="subpane"], [data-testid="subagent-tab-conversation"], [data-testid="side-question-tab-conversation"], [data-testid="conversation-view"], [data-pane-id]';
  const RUN_INDICATOR_SEL = '[data-testid="status-loading-spinner"], [aria-busy="true"], [role="progressbar"], .animate-spin';

  const hasSubpaneRunningState = (subScope) => {
    if (!subScope) return false;
    if (hasVisibleCancelBtn(subScope)) return true;
    const runInd = subScope.querySelector(RUN_INDICATOR_SEL);
    if (runInd && isVisibleRect(runInd, 2, 2)) return true;
    const paneHost = subScope.closest ? (subScope.closest('[data-pane-id], [data-testid="aux-pane-split"]') || subScope) : subScope;
    const activeTab = paneHost && paneHost.querySelector
      ? paneHost.querySelector('[data-side-panel-strip] [data-tab-id][data-active="true"]')
      : null;
    if (activeTab && (activeTab.getAttribute('aria-busy') === 'true' || activeTab.querySelector(RUN_INDICATOR_SEL))) {
      return true;
    }
    return false;
  };

  const findActiveStreamingTargets = () => {
    const targets = [];
    const seenAnchors = new Set();
    const coveredSubpanes = new Set();

    // A 类：全部可见输入框（主对话、子 Agent 副栏、旁白追问、分屏多对话、悬浮展开框）
    const rawComposers = Array.from(document.querySelectorAll(
      '#antigravity\\.agentSidePanelInputBox, [id="antigravity.agentSidePanelInputBox"], [data-testid="side-question-tab-composer"], [data-side-panel-composer], .surface-composer'
    ));
    const composerList = rawComposers.filter((el) => {
      if (!el || !el.isConnected) return false;
      if (el.classList && el.classList.contains('agy-floating-composer-pill')) return false;
      if (el.closest && el.closest('[role="dialog"]')) return false;
      if (!isVisibleRect(el, 120, 24)) return false;
      // 去重：若某容器内含另一已命中的更内层 .surface-composer，则保留内层最精准卡片
      for (let i = 0; i < rawComposers.length; i += 1) {
        const other = rawComposers[i];
        if (other !== el && el.contains(other) && !(other.classList && other.classList.contains('agy-floating-composer-pill')) && isVisibleRect(other, 120, 24)) {
          return false;
        }
      }
      return true;
    });

    const selRow = document.querySelector(
      '.agy-sidebar-row[data-selected="true"], [data-testid="conversation-row-sidebar"][data-selected="true"], [data-testid="subagent-node"][data-selected="true"]'
    );
    const mainSidebarBusy = Boolean(
      selRow && (selRow.getAttribute('aria-busy') === 'true' || selRow.querySelector('[data-testid="status-loading-spinner"]'))
    );

    for (let i = 0; i < composerList.length; i += 1) {
      const comp = composerList[i];
      const subScope = comp.closest ? comp.closest(SUBPANE_SCOPE_SEL) : null;
      const panelScope = comp.closest ? comp.closest(PANEL_SCOPE_SEL) : null;
      let streaming = hasVisibleCancelBtn(comp);
      if (!streaming && panelScope) {
        streaming = hasVisibleCancelBtn(panelScope);
      }
      if (!streaming && subScope) {
        streaming = hasSubpaneRunningState(subScope);
      } else if (!streaming && !subScope && mainSidebarBusy) {
        streaming = true;
      }
      if (subScope) coveredSubpanes.add(subScope);
      if (streaming && !seenAnchors.has(comp)) {
        seenAnchors.add(comp);
        targets.push({ anchorEl: comp, kind: 'composer' });
      }
    }

    // B 类：无输入框的只读运行态子 Agent 对话容器
    const subagentPanes = document.querySelectorAll('[data-testid="subagent-tab-conversation"]');
    for (let i = 0; i < subagentPanes.length; i += 1) {
      const pane = subagentPanes[i];
      if (!pane || !pane.isConnected || !isVisibleRect(pane, 140, 80)) continue;
      const subScope = pane.closest ? pane.closest(SUBPANE_SCOPE_SEL) : null;
      if (subScope && coveredSubpanes.has(subScope)) continue;
      if (seenAnchors.has(pane)) continue;
      if (hasSubpaneRunningState(subScope || pane)) {
        seenAnchors.add(pane);
        targets.push({ anchorEl: pane, kind: 'subagent-pane' });
      }
    }

    return targets;
  };

  const rectsIntersect = (a, b) => {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  };

  const isRectObscuredByOverlay = (left, top, width, height) => {
    const eqRect = { left, top, right: left + width, bottom: top + height };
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
      if (r.width <= 0 || r.height <= 0) continue;
      if (d.classList && d.classList.contains('settings-modal-container')) return true;
      if (rectsIntersect(eqRect, r)) return true;
    }
    const tt = document.getElementById('ag-live-metrics-tooltip');
    if (tt && tt.getAttribute('data-visible') === '1') {
      const tr = tt.getBoundingClientRect();
      if (tr.width > 0 && tr.height > 0 && rectsIntersect(eqRect, tr)) return true;
    }
    return false;
  };

  const computeComposerAnchorTop = (composer, rect) => {
    let anchorTop = rect.top;
    const containers = [];
    if (composer.parentElement) containers.push(composer.parentElement);
    const outer = composer.closest ? composer.closest('[data-side-panel-composer], [data-testid="side-question-tab-composer"], .agy-floating-composer-expanded') : null;
    if (outer && outer !== composer && outer !== composer.parentElement) containers.push(outer);
    for (let ci = 0; ci < containers.length; ci += 1) {
      const cNode = containers[ci];
      if (!cNode || !cNode.children) continue;
      for (let si = 0; si < cNode.children.length; si += 1) {
        const sib = cNode.children[si];
        if (!sib || sib === composer || typeof sib.getBoundingClientRect !== 'function') continue;
        if (typeof sib.contains === 'function' && sib.contains(composer)) continue;
        if (sib.hasAttribute && sib.hasAttribute('data-ncm-owned')) continue;
        if (sib.classList && sib.classList.contains('ncm-eq-dock')) continue;
        const sr = sib.getBoundingClientRect();
        if (sr && sr.width >= 80 && sr.height >= 16 && sr.bottom <= rect.top + 16 && sr.top < anchorTop && (rect.top - sr.top) <= 240) {
          anchorTop = sr.top;
        }
      }
    }
    return Math.max(6, Math.round(anchorTop - 30));
  };

  const positionSingleEqDock = (anchorEl, entry) => {
    if (!IS_TOP_WINDOW || isEqDockDisabled() || !entry || !entry.dock || !entry.dock.isConnected) return;
    if (!anchorEl || !anchorEl.isConnected || !isVisibleRect(anchorEl, 120, 24)) {
      entry.dock.style.opacity = '0';
      entry.lastGeom = '';
      return;
    }
    const rect = anchorEl.getBoundingClientRect();
    let l;
    let w;
    let top;
    if (entry.kind === 'subagent-pane') {
      l = Math.round(rect.left + 12);
      w = Math.max(120, Math.round(rect.width - 24));
      top = Math.max(6, Math.round(rect.bottom - 30));
    } else {
      l = Math.round(rect.left);
      w = Math.round(rect.width);
      top = computeComposerAnchorTop(anchorEl, rect);
    }
    const hiddenByOverlay = isRectObscuredByOverlay(l, top, w, 26);
    const geom = `${l},${w},${top},${hiddenByOverlay ? '1' : '0'}`;
    if (geom === entry.lastGeom) return;
    entry.lastGeom = geom;
    entry.dock.style.left = `${l}px`;
    entry.dock.style.width = `${w}px`;
    entry.dock.style.top = `${top}px`;
    entry.dock.style.opacity = hiddenByOverlay ? '0' : '';
  };

  const positionAllEqDocks = () => {
    if (!IS_TOP_WINDOW || isEqDockDisabled()) return;
    eqDockMap.forEach((entry, anchorEl) => {
      positionSingleEqDock(anchorEl, entry);
    });
  };

  const syncResizeObservers = (activeAnchors) => {
    if (disposed || typeof ResizeObserver !== 'function') return;
    if (activeAnchors.length === 0) {
      disconnectAllResizeObs();
      return;
    }
    if (!sharedResizeObs) {
      sharedResizeObs = new ResizeObserver(() => {
        if (disposed || eqDockMap.size === 0 || resizeRafId) return;
        resizeRafId = requestAnimationFrame(() => {
          resizeRafId = 0;
          if (!disposed) positionAllEqDocks();
        });
      });
    }
    const desired = new Set(activeAnchors);
    activeObservedEls.forEach((el) => {
      if (!desired.has(el)) {
        try { sharedResizeObs.unobserve(el); } catch {}
        activeObservedEls.delete(el);
      }
    });
    desired.forEach((el) => {
      if (!activeObservedEls.has(el)) {
        try {
          sharedResizeObs.observe(el);
          activeObservedEls.add(el);
        } catch {}
      }
    });
  };

  const ensureEqAlignTimer = () => {
    if (eqDockMap.size === 0) {
      stopEqAlignTimer();
      return;
    }
    if (!eqAlignTimerId) {
      eqAlignTimerId = setInterval(() => {
        if (disposed || eqDockMap.size === 0) {
          stopEqAlignTimer();
          return;
        }
        positionAllEqDocks();
      }, 320);
    }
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

  const triggerSettlePulseFor = (anchorEl) => {
    if (!anchorEl || typeof anchorEl.querySelectorAll !== 'function') return;
    let btns = anchorEl.querySelectorAll('button[data-testid="send-button"], .agy-send-button');
    if (btns.length === 0) {
      btns = anchorEl.querySelectorAll('button[data-testid="voice-start-button"]');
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
    const targets = findActiveStreamingTargets();
    const nextMap = new Map();
    for (let i = 0; i < targets.length; i += 1) {
      nextMap.set(targets[i].anchorEl, targets[i]);
    }

    let anyCompleted = false;
    streamingSet.forEach((prevAnchor) => {
      if (!nextMap.has(prevAnchor)) {
        if (prevAnchor && prevAnchor.isConnected && isVisibleRect(prevAnchor, 120, 24)) {
          triggerSettlePulseFor(prevAnchor);
          anyCompleted = true;
        }
        streamingSet.delete(prevAnchor);
      }
    });
    if (anyCompleted && isSoundEnabled()) {
      playCompletionChime();
    }

    if (!isEqDockDisabled()) {
      eqDockMap.forEach((entry, anchorEl) => {
        if (!nextMap.has(anchorEl)) {
          try {
            if (entry && entry.dock) entry.dock.remove();
          } catch {}
          eqDockMap.delete(anchorEl);
        }
      });

      nextMap.forEach((t, anchorEl) => {
        streamingSet.add(anchorEl);
        let entry = eqDockMap.get(anchorEl);
        if (!entry || !entry.dock || !entry.dock.isConnected) {
          const dock = createEqDockElement();
          if (dock) {
            entry = { dock, lastGeom: '', kind: t.kind };
            eqDockMap.set(anchorEl, entry);
          }
        } else {
          entry.kind = t.kind;
        }
        if (entry && entry.dock) {
          entry.dock.setAttribute('data-ncm-eq-active', '1');
          positionSingleEqDock(anchorEl, entry);
        }
      });

      syncResizeObservers(Array.from(eqDockMap.keys()));
      ensureEqAlignTimer();
    } else {
      nextMap.forEach((_, anchorEl) => streamingSet.add(anchorEl));
      clearEqDockPool();
    }

    if (nextMap.size > 0) {
      document.documentElement.setAttribute('data-ncm-streaming', '1');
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
    const syncMiniEqTarget = (el, isRun, isTab) => {
      if (!el || typeof el.querySelector !== 'function') return;
      const existingEq = el.querySelector('.ncm-mini-eq');
      if (isRun) {
        if (el.getAttribute('data-ncm-now-playing') !== '1') {
          el.setAttribute('data-ncm-now-playing', '1');
        }
        if (!existingEq) {
          const eq = markPluginNode(document.createElement('span'));
          eq.className = isTab ? 'ncm-mini-eq ncm-mini-eq--tab' : 'ncm-mini-eq';
          eq.setAttribute('aria-hidden', 'true');
          for (let k = 0; k < 3; k += 1) {
            eq.appendChild(document.createElement('span'));
          }
          el.appendChild(eq);
        }
      } else {
        if (el.getAttribute('data-ncm-now-playing') === '1') {
          el.removeAttribute('data-ncm-now-playing');
        }
        if (existingEq) existingEq.remove();
      }
    };

    const rows = document.querySelectorAll('.agy-sidebar-row, [data-testid="conversation-row-sidebar"], [data-testid="subagent-node"]');
    rows.forEach((row) => {
      if (!row || typeof row.querySelector !== 'function') return;
      const isRun = row.getAttribute('aria-busy') === 'true' || Boolean(row.querySelector(RUN_SEL));
      syncMiniEqTarget(row, isRun, false);
    });

    const panelTabs = document.querySelectorAll('[data-side-panel-strip] [data-tab-id]');
    panelTabs.forEach((tab) => {
      if (!tab || typeof tab.querySelector !== 'function') return;
      const isRun = tab.getAttribute('aria-busy') === 'true' || Boolean(tab.querySelector(RUN_SEL));
      syncMiniEqTarget(tab, isRun, true);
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

    // 2) 思考过程折叠标题编曲红线（覆盖主对话、子 Agent 面板、旁白追问面板）
    const thinkBtns = document.querySelectorAll(
      '[data-markdown-root] button[aria-expanded]:not([data-ncm-thinking-hdr="1"]), [data-testid="conversation-view"] button[aria-expanded]:not([data-ncm-thinking-hdr="1"]), [data-testid="subagent-tab-conversation"] button[aria-expanded]:not([data-ncm-thinking-hdr="1"]), [data-testid="side-question-tab-conversation"] button[aria-expanded]:not([data-ncm-thinking-hdr="1"]), [data-media-drop-scope="subpane"] button[aria-expanded]:not([data-ncm-thinking-hdr="1"])'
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
    wrap.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" xmlns="${SVG_NS}"><circle cx="12" cy="12" r="10.5" fill="#211F24" stroke="#EC4141" stroke-width="1.5"/><circle cx="12" cy="12" r="7.4" stroke="rgba(255,255,255,0.14)" stroke-width="1" stroke-dasharray="2.4 2.4"/><circle cx="12" cy="12" r="4.2" fill="#EC4141"/><circle cx="12" cy="12" r="1.4" fill="#FFFFFF"/></svg>`;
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

  let lastCurtainHex = '';
  const syncCurtainThemeColor = (effective) => {
    if (!IS_TOP_WINDOW) return;
    if (!effective) {
      lastCurtainHex = '';
      return;
    }
    try {
      const setThemeColor = window.electronNative && window.electronNative.wcvBrowser && window.electronNative.wcvBrowser.setThemeColor;
      if (typeof setThemeColor !== 'function') return;
      const hex = effective === 'dark' ? '#211F24' : '#F7F4F5';
      if (lastCurtainHex !== hex) {
        lastCurtainHex = hex;
        window.__ag_last_curtain_hex = hex;
        Promise.resolve(setThemeColor(hex)).catch(() => {});
      }
    } catch {}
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
        syncCurtainThemeColor(null);
        removeVisualDecorations();
        return;
      }

      if (html && html.getAttribute('data-ncm-theme') !== effective) {
        html.setAttribute('data-ncm-theme', effective);
      }

      if (IS_TOP_WINDOW) {
        syncCurtainThemeColor(effective);
        ensureTopBar();
        syncStreamingState();
        syncSidebarEnhancements();
      }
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
    '[data-ag-theme-toggle-group="1"], #ag-token-analytics-panel, .ag-live-metrics-pill, .ag-ta-track-inner, button[data-testid="input-cancel-button"], button[data-testid="send-button"], [data-testid="status-loading-spinner"], button[data-testid="project-header"], [data-project-icon="folder"], [data-testid="subagent-tab-conversation"], [data-testid="side-question-tab-conversation"], [data-testid="subagent-node"], [data-side-panel-composer], [data-testid="side-question-tab-composer"], [data-side-panel-strip], [data-tab-id], .md-code-surface, [role="dialog"]';

  const isRelevantAttrTarget = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.getAttribute && el.getAttribute('data-ag-plugin-ui') === '1') return false;
    const id = el.id || '';
    if (id === 'ag-live-metrics-tooltip' || id === 'ag-token-analytics-panel') return true;
    const role = el.getAttribute ? (el.getAttribute('role') || '') : '';
    if (role === 'dialog') return true;
    const tid = el.getAttribute ? (el.getAttribute('data-testid') || '') : '';
    if (
      tid === 'project-header' ||
      tid === 'conversation-row-sidebar' ||
      tid === 'subagent-node' ||
      tid === 'input-cancel-button' ||
      tid === 'send-button' ||
      tid === 'subagent-tab-conversation' ||
      tid === 'side-question-tab-conversation'
    ) {
      return true;
    }
    if (
      el.hasAttribute &&
      (el.hasAttribute('data-project-card') ||
        el.hasAttribute('data-tab-id') ||
        el.hasAttribute('data-active-tab-id') ||
        el.hasAttribute('data-side-panel-strip'))
    ) {
      return true;
    }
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
      testid === 'conversation-row-sidebar' ||
      testid === 'subagent-node' ||
      testid === 'subagent-tab-conversation' ||
      testid === 'side-question-tab-conversation' ||
      testid === 'side-question-tab-composer'
    ) {
      return true;
    }
    if (
      node.hasAttribute &&
      (node.hasAttribute('data-side-panel-composer') ||
        node.hasAttribute('data-side-panel-strip') ||
        node.hasAttribute('data-tab-id'))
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
    if (disposed || eqDockMap.size === 0 || resizeRafId) return;
    resizeRafId = requestAnimationFrame(() => {
      resizeRafId = 0;
      if (!disposed) positionAllEqDocks();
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
      attributeFilter: [
        'aria-expanded',
        'aria-busy',
        'data-selected',
        'data-active',
        'data-active-tab-id',
        'data-state',
        'data-visible',
        'data-closed',
        'disabled',
        'aria-disabled',
        'hidden',
      ],
    });
    htmlObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-ag-preset', 'data-ag-theme-mode', 'data-theme', 'class'],
    });
  }
  addManagedListener(window, 'storage', onStorage);
  addManagedListener(window, 'resize', onResize, { passive: true });

  const cleanup = () => {
    disposed = true;
    domObserver.disconnect();
    htmlObserver.disconnect();
    clearEqDockPool();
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

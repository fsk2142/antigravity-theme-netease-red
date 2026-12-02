#!/usr/bin/env node
/**
 * 网易云音乐标准红主题补丁 — 船板补丁 (v6.0 ~ v6.1.7+) 事务性无损安装/卸载器 (v0.1.0)
 *
 * 用法：
 *   node install-ncm-theme.mjs install    [--dir|--target-dir <user目录路径>]
 *   node install-ncm-theme.mjs status     [--dir|--target-dir <user目录路径>]
 *   node install-ncm-theme.mjs uninstall  [--dir|--target-dir <user目录路径>]
 *
 * v0.1.0 加固：
 *   1. 严格原子写入：EPERM/EBUSY 重试耗尽后抛错触发事务回滚，绝不降级非原子覆写截断文件
 *   2. 备份自动轮转：.ncm-backup/ 自动保留最近 5 份快照，防止长期升级线性堆积
 *   3. 参数解析规范化：支持 --dir X status / --target-dir=X status 等任意参数顺序
 *   4. status 同步读取已安装 custom.css / custom.js 的 @ncm-version 实际内容版本
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VERSION = '0.1.0';
const MAX_BACKUPS = 5;
const START_MARKER = '/* __AG_PLUGIN_NCM_THEME_START__ */';
const END_MARKER = '/* __AG_PLUGIN_NCM_THEME_END__ */';
const STATE_FILE = '.ncm-install-state.json';

function parseArgs(argv) {
  const args = argv.slice(2);
  let userDir = path.join(os.homedir(), '.gemini', 'antigravity', 'theme-patch', 'user');
  const positionals = [];

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--dir' || a === '--target-dir') {
      if (i + 1 < args.length) {
        userDir = path.resolve(args[i + 1]);
        i += 1;
      }
      continue;
    }
    if (a.startsWith('--dir=')) {
      userDir = path.resolve(a.slice('--dir='.length));
      continue;
    }
    if (a.startsWith('--target-dir=')) {
      userDir = path.resolve(a.slice('--target-dir='.length));
      continue;
    }
    if (!a.startsWith('-')) {
      positionals.push(a);
    }
  }

  return { cmd: positionals[0] || 'help', userDir };
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function atomicWriteUtf8(targetPath, content) {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const tmpPath = path.join(dir, `.${base}.ncm-tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmpPath, content, 'utf8');
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.renameSync(tmpPath, targetPath);
      return;
    } catch (err) {
      lastErr = err;
      if (err.code !== 'EPERM' && err.code !== 'EBUSY') {
        break;
      }
      if (attempt < 4 && typeof SharedArrayBuffer !== 'undefined') {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
      }
    }
  }
  if (fs.existsSync(tmpPath)) {
    try { fs.unlinkSync(tmpPath); } catch {}
  }
  throw lastErr || new Error(`原子写入失败：${targetPath}`);
}

function pruneOldBackups(userDir, keepCount = MAX_BACKUPS) {
  const backupRoot = path.join(userDir, '.ncm-backup');
  if (!fs.existsSync(backupRoot)) return;
  try {
    const entries = fs.readdirSync(backupRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort();
    while (entries.length > keepCount) {
      const oldest = entries.shift();
      try {
        fs.rmSync(path.join(backupRoot, oldest), { recursive: true, force: true });
      } catch {}
    }
  } catch {}
}

function snapshotFiles(userDir, filenames) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(userDir, '.ncm-backup', stamp);
  const state = {};
  let createdDir = false;
  for (const name of filenames) {
    const full = path.join(userDir, name);
    if (fs.existsSync(full)) {
      const content = fs.readFileSync(full, 'utf8');
      state[name] = { existed: true, content };
      if (!createdDir) {
        fs.mkdirSync(backupDir, { recursive: true });
        createdDir = true;
      }
      fs.writeFileSync(path.join(backupDir, name), content, 'utf8');
    } else {
      state[name] = { existed: false, content: null };
    }
  }
  if (createdDir) {
    pruneOldBackups(userDir, MAX_BACKUPS);
  }
  return { backupDir: createdDir ? backupDir : null, state };
}

function rollbackFiles(userDir, state) {
  const failed = [];
  for (const [name, info] of Object.entries(state)) {
    const full = path.join(userDir, name);
    try {
      if (info.existed) {
        atomicWriteUtf8(full, info.content);
      } else if (fs.existsSync(full)) {
        fs.unlinkSync(full);
      }
    } catch (err) {
      failed.push({ file: name, error: err.message });
    }
  }
  return failed;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildBlockRegex() {
  return new RegExp(
    `^[ \\t]*${escapeRegExp(START_MARKER)}[ \\t]*\\r?\\n[\\s\\S]*?^[ \\t]*${escapeRegExp(END_MARKER)}[ \\t]*\\r?$`,
    'gm'
  );
}

function extractBlock(existing) {
  if (!existing) return null;
  const m = existing.match(buildBlockRegex());
  return m && m.length > 0 ? m[0] : null;
}

function extractBlockVersion(existing) {
  const blk = extractBlock(existing);
  if (!blk) return null;
  const m = blk.match(/@ncm-version:\s*([0-9]+\.[0-9]+(?:\.[0-9]+)?)/) || blk.match(/v([0-9]+\.[0-9]+(?:\.[0-9]+)?)/);
  return m ? m[1] : 'unknown';
}

function upsertBlock(existing, block) {
  const cleanBlock = block.trim();
  const re = buildBlockRegex();
  if (re.test(existing)) {
    return existing.replace(re, () => cleanBlock).trimEnd() + '\n';
  }
  const base = existing.trimEnd();
  return (base ? `${base}\n\n${cleanBlock}` : cleanBlock) + '\n';
}

function removeBlock(existing) {
  const re = new RegExp(
    `(?:\\r?\\n)*^[ \\t]*${escapeRegExp(START_MARKER)}[ \\t]*\\r?\\n[\\s\\S]*?^[ \\t]*${escapeRegExp(END_MARKER)}[ \\t]*\\r?(?:\\r?\\n)*`,
    'gm'
  );
  const next = existing.replace(re, '\n\n').trimEnd();
  return next ? `${next}\n` : '';
}

function parseConfigSafe(rawText) {
  const cleaned = stripBom(rawText);
  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('user/config.json 根节点不是有效的 JSON 对象');
  }
  return { hadBom: rawText.charCodeAt(0) === 0xfeff, cfg: parsed };
}

function serializeConfig(cfg, hadBom) {
  const text = JSON.stringify(cfg, null, 2) + '\n';
  return hadBom ? '\uFEFF' + text : text;
}

function prepareConfigForInstall(rawConfigText) {
  const { hadBom, cfg } = rawConfigText !== null
    ? parseConfigSafe(rawConfigText)
    : { hadBom: false, cfg: {} };

  const prevModulesExisted = Object.prototype.hasOwnProperty.call(cfg, 'modules');
  cfg.modules = cfg.modules || {};

  const prevState = {
    prevModulesExisted,
    customCss: Object.prototype.hasOwnProperty.call(cfg.modules, 'customCss') ? cfg.modules.customCss : undefined,
    customJs: Object.prototype.hasOwnProperty.call(cfg.modules, 'customJs') ? cfg.modules.customJs : undefined,
  };

  let changed = false;
  if (cfg.modules.customCss !== true) {
    cfg.modules.customCss = true;
    changed = true;
  }
  if (cfg.modules.customJs !== true) {
    cfg.modules.customJs = true;
    changed = true;
  }
  return { changed, content: serializeConfig(cfg, hadBom), prevState };
}

function mergeInstallState(existingStateRaw, prevState) {
  let base = {
    prevModulesExisted: prevState.prevModulesExisted,
    changedCustomCss: false,
    prevCustomCss: undefined,
    changedCustomJs: false,
    prevCustomJs: undefined,
  };
  if (existingStateRaw !== null) {
    const parsed = JSON.parse(stripBom(existingStateRaw));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${STATE_FILE} 内容损坏，请先检查或移除后再安装`);
    }
    base = { ...base, ...parsed };
  }
  if (!base.changedCustomCss && prevState.customCss !== true) {
    base.changedCustomCss = true;
    base.prevCustomCss = prevState.customCss;
  }
  if (!base.changedCustomJs && prevState.customJs !== true) {
    base.changedCustomJs = true;
    base.prevCustomJs = prevState.customJs;
  }
  return base;
}

function restoreConfigOnUninstall(userDir, stateFile) {
  if (!fs.existsSync(stateFile)) {
    return { status: 'none', restored: false };
  }
  let saved;
  try {
    const parsed = JSON.parse(stripBom(fs.readFileSync(stateFile, 'utf8')));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('状态文件根节点不是对象');
    }
    saved = parsed;
  } catch (err) {
    return {
      status: 'corrupted',
      restored: false,
      error: err.message,
      unrestoredSettings: ['user/config.json: modules.customCss', 'user/config.json: modules.customJs'],
    };
  }

  const configPath = path.join(userDir, 'config.json');
  if (!fs.existsSync(configPath)) {
    return { status: 'missing_config', restored: false };
  }

  const raw = fs.readFileSync(configPath, 'utf8');
  const { hadBom, cfg } = parseConfigSafe(raw);
  if (!cfg.modules || typeof cfg.modules !== 'object') {
    return { status: 'none', restored: false };
  }

  let changed = false;
  if (saved.changedCustomCss) {
    if (saved.prevCustomCss === undefined) {
      delete cfg.modules.customCss;
    } else {
      cfg.modules.customCss = saved.prevCustomCss;
    }
    changed = true;
  }
  if (saved.changedCustomJs) {
    if (saved.prevCustomJs === undefined) {
      delete cfg.modules.customJs;
    } else {
      cfg.modules.customJs = saved.prevCustomJs;
    }
    changed = true;
  }
  if (changed && !saved.prevModulesExisted && Object.keys(cfg.modules).length === 0) {
    delete cfg.modules;
  }
  if (changed) {
    atomicWriteUtf8(configPath, serializeConfig(cfg, hadBom));
  }
  return { status: changed ? 'restored' : 'none', restored: changed };
}

function runStatus(userDir) {
  const exists = fs.existsSync(userDir);
  const customCssPath = path.join(userDir, 'custom.css');
  const customJsPath = path.join(userDir, 'custom.js');
  const configPath = path.join(userDir, 'config.json');

  const cssRaw = fs.existsSync(customCssPath) ? fs.readFileSync(customCssPath, 'utf8') : '';
  const jsRaw = fs.existsSync(customJsPath) ? fs.readFileSync(customJsPath, 'utf8') : '';
  const installedCssVersion = extractBlockVersion(cssRaw);
  const installedJsVersion = extractBlockVersion(jsRaw);
  const cssInstalled = installedCssVersion !== null;
  const jsInstalled = installedJsVersion !== null;

  let customCssEnabled = null;
  let customJsEnabled = null;
  let enabled = null;
  if (fs.existsSync(configPath)) {
    try {
      const { cfg } = parseConfigSafe(fs.readFileSync(configPath, 'utf8'));
      enabled = cfg.enabled !== false;
      customCssEnabled = !(cfg.modules && cfg.modules.customCss === false);
      customJsEnabled = !(cfg.modules && cfg.modules.customJs === false);
    } catch {}
  }

  console.log(JSON.stringify({
    ok: exists && cssInstalled && jsInstalled,
    action: 'status',
    patchVersion: VERSION,
    installedCssVersion,
    installedJsVersion,
    userDir,
    userDirExists: exists,
    installed: cssInstalled && jsInstalled,
    cssInstalled,
    jsInstalled,
    configFlags: { enabled, customCss: customCssEnabled, customJs: customJsEnabled },
  }, null, 2));
}

function runInstall(userDir) {
  if (!fs.existsSync(userDir)) {
    console.error(`[error] 未找到船板补丁 user/ 目录：${userDir}`);
    console.error('请确认已安装船板补丁，或使用 --dir "<路径>" 手动指定 user/ 目录。');
    process.exit(1);
  }

  const cssBlock = fs.readFileSync(path.join(__dirname, 'ncm-theme.css'), 'utf8');
  const jsBlock = fs.readFileSync(path.join(__dirname, 'ncm-theme.js'), 'utf8');

  const customCssPath = path.join(userDir, 'custom.css');
  const customJsPath = path.join(userDir, 'custom.js');
  const configPath = path.join(userDir, 'config.json');
  const statePath = path.join(userDir, STATE_FILE);

  const { backupDir, state } = snapshotFiles(userDir, ['custom.css', 'custom.js', 'config.json', STATE_FILE]);

  try {
    const nextCss = upsertBlock(state['custom.css'].content || '', cssBlock);
    const nextJs = upsertBlock(state['custom.js'].content || '', jsBlock);
    const nextCfg = prepareConfigForInstall(state['config.json'].existed ? state['config.json'].content : null);

    let nextStateObj = null;
    if (nextCfg.changed) {
      nextStateObj = mergeInstallState(
        state[STATE_FILE].existed ? state[STATE_FILE].content : null,
        nextCfg.prevState
      );
    }

    atomicWriteUtf8(customCssPath, nextCss);
    atomicWriteUtf8(customJsPath, nextJs);
    if (nextCfg.changed) {
      atomicWriteUtf8(configPath, nextCfg.content);
      atomicWriteUtf8(statePath, JSON.stringify(nextStateObj, null, 2) + '\n');
    }

    console.log(JSON.stringify({
      ok: true,
      action: 'install',
      patchVersion: VERSION,
      userDir,
      backupDir,
      updated: ['custom.css', 'custom.js', ...(nextCfg.changed ? ['config.json'] : [])],
      note: `安装完成（v${VERSION}），未改变你当前的船板默认主题。约 2.5 秒后打开「系统设置 → 外观界面」，即可在「主题模式」胶囊栏最右侧直接选择【云村红·浅色 / 云村红·暗色】。`,
    }, null, 2));
  } catch (err) {
    const failedRollback = rollbackFiles(userDir, state);
    if (failedRollback.length === 0) {
      console.error(`[error] 安装失败，已全部回滚至安装前状态：${err.message}`);
      if (backupDir) console.error(`[info] 备份目录：${backupDir}`);
    } else {
      console.error(`[error] 安装失败且部分文件回滚失败：${err.message}`);
      console.error('[error] 未恢复文件清单：', JSON.stringify(failedRollback));
      if (backupDir) console.error(`[error] 请从备份目录手动恢复：${backupDir}`);
    }
    process.exit(1);
  }
}

function runUninstall(userDir) {
  const customCssPath = path.join(userDir, 'custom.css');
  const customJsPath = path.join(userDir, 'custom.js');
  const statePath = path.join(userDir, STATE_FILE);
  const { backupDir, state } = snapshotFiles(userDir, ['custom.css', 'custom.js', 'config.json', STATE_FILE]);

  try {
    const removedFrom = [];
    if (state['custom.css'].existed) {
      const next = removeBlock(state['custom.css'].content);
      if (next !== state['custom.css'].content) {
        atomicWriteUtf8(customCssPath, next);
        removedFrom.push('custom.css');
      }
    }
    if (state['custom.js'].existed) {
      const next = removeBlock(state['custom.js'].content);
      if (next !== state['custom.js'].content) {
        atomicWriteUtf8(customJsPath, next);
        removedFrom.push('custom.js');
      }
    }

    const restoreRes = restoreConfigOnUninstall(userDir, statePath);
    if (restoreRes.status === 'corrupted') {
      console.log(JSON.stringify({
        ok: false,
        partial: true,
        action: 'uninstall',
        userDir,
        backupDir,
        removedFrom,
        preservedStateFile: statePath,
        unrestoredSettings: restoreRes.unrestoredSettings,
        warning: `已移除主题代码，但 ${STATE_FILE} 已损坏（${restoreRes.error}），未能自动还原 config.json 开关，已保留状态文件供手动核对。`,
      }, null, 2));
      process.exitCode = 1;
      return;
    }

    if (restoreRes.restored) removedFrom.push('config.json (还原模块开关)');
    if (fs.existsSync(statePath)) {
      fs.unlinkSync(statePath);
    }

    console.log(JSON.stringify({
      ok: true,
      action: 'uninstall',
      patchVersion: VERSION,
      userDir,
      removedFrom,
      note: '已干净移除网易云红主题并按原状态处理配置开关，其余自定义代码完好保留，约 2.5 秒内热重载还原。',
    }, null, 2));
  } catch (err) {
    const failedRollback = rollbackFiles(userDir, state);
    if (failedRollback.length === 0) {
      console.error(`[error] 卸载失败，已全部回滚：${err.message}`);
    } else {
      console.error(`[error] 卸载失败且部分文件回滚失败：${err.message}`);
      console.error('[error] 未恢复文件清单：', JSON.stringify(failedRollback));
    }
    if (backupDir) console.error(`[info] 备份目录：${backupDir}`);
    process.exit(1);
  }
}

const { cmd, userDir } = parseArgs(process.argv);
if (cmd === 'install') {
  runInstall(userDir);
} else if (cmd === 'status') {
  runStatus(userDir);
} else if (cmd === 'uninstall') {
  runUninstall(userDir);
} else {
  console.log(`网易云音乐标准红主题补丁 v${VERSION}
用法:
  node install-ncm-theme.mjs install    [--dir|--target-dir <user目录>]
  node install-ncm-theme.mjs status     [--dir|--target-dir <user目录>]
  node install-ncm-theme.mjs uninstall  [--dir|--target-dir <user目录>]`);
}

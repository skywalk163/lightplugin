// compat.mjs —— 最小 Cordis 兼容宿主 + deepseek-harness 插件发现/加载
//
// 目标：原样加载 dsh（deepseek-harness）的 JS/TS 插件，不做任何翻译。
// 只实现工具类插件用到的最小 ctx 面：tools / logger / config / effect / on / emit /
// provide / get / fiber。零第三方依赖，仅用 node 内置模块。

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { format as formatArgs } from 'node:util';

export const PROTOCOL = 1;

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

export function readJsonSafe(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

export function truncateReason(value, max = 500) {
  const text = value && value.message ? value.message : String(value);
  return text.length > max ? text.slice(0, max) : text;
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// cordis.patch.json（JSON 数组；不存在/不合法按空处理）
// ---------------------------------------------------------------------------

export function readPatchEntries(profileDir) {
  const file = path.join(profileDir, 'cordis.patch.json');
  if (!fs.existsSync(file)) return [];
  const parsed = readJsonSafe(file);
  if (!parsed.ok || !Array.isArray(parsed.value)) return [];
  return parsed.value;
}

export function patchConfigFor(entries, pkgName) {
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.id === pkgName || entry.name === pkgName) {
      if (entry.config && typeof entry.config === 'object' && !Array.isArray(entry.config)) {
        return entry.config;
      }
      return {};
    }
  }
  return {};
}

export function patchDisabledNames(entries) {
  const names = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.disabled === true) {
      if (typeof entry.id === 'string' && entry.id) names.add(entry.id);
      if (typeof entry.name === 'string' && entry.name) names.add(entry.name);
    }
  }
  return names;
}

// ---------------------------------------------------------------------------
// 发现：profile/package.json dependencies（排序）或 --plugins；--disabled 与 patch 里 disabled:true 跳过
// ---------------------------------------------------------------------------

export function discoverPackages(profileDir, pluginsArg, disabledArg) {
  const errors = [];
  const patchEntries = readPatchEntries(profileDir);
  const disabled = patchDisabledNames(patchEntries);
  for (const name of disabledArg || []) {
    if (typeof name === 'string' && name) disabled.add(name);
  }

  let names = [];
  if (Array.isArray(pluginsArg) && pluginsArg.length > 0) {
    names = pluginsArg.slice();
  } else {
    const pkgFile = path.join(profileDir, 'package.json');
    if (!fs.existsSync(pkgFile)) {
      errors.push('package_json_missing');
    } else {
      const parsed = readJsonSafe(pkgFile);
      if (!parsed.ok || !parsed.value || typeof parsed.value !== 'object' || Array.isArray(parsed.value)) {
        errors.push('package_json_invalid');
      } else {
        const deps = parsed.value.dependencies;
        if (deps && typeof deps === 'object' && !Array.isArray(deps)) {
          names = Object.keys(deps).sort();
        }
      }
    }
  }

  const entries = names.map((name) => ({ name, disabled: disabled.has(name) }));
  return { entries, patchEntries, errors };
}

// ---------------------------------------------------------------------------
// 入口解析：读包 package.json 的 exports（字符串 / {".": ...} / 条件 import/default/node）、
// module、main，兜底 index.js；支持 symlink（fs 默认跟随）。
// ---------------------------------------------------------------------------

function pickExportTarget(value) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    for (const key of ['import', 'default', 'node', 'require']) {
      if (key in value) {
        const target = pickExportTarget(value[key]);
        if (target) return target;
      }
    }
    for (const key of Object.keys(value)) {
      const target = pickExportTarget(value[key]);
      if (target) return target;
    }
  }
  return null;
}

export function resolvePackageEntry(pkgDir) {
  const pkgFile = path.join(pkgDir, 'package.json');
  let target = null;
  if (fs.existsSync(pkgFile)) {
    const parsed = readJsonSafe(pkgFile);
    if (!parsed.ok) return null;
    const pj = parsed.value || {};
    if (pj.exports !== undefined && pj.exports !== null) {
      if (typeof pj.exports === 'string') {
        target = pj.exports;
      } else if (typeof pj.exports === 'object') {
        if ('.' in pj.exports) target = pickExportTarget(pj.exports['.']);
        else target = pickExportTarget(pj.exports);
      }
    }
    if (!target && typeof pj.module === 'string') target = pj.module;
    if (!target && typeof pj.main === 'string') target = pj.main;
  }
  if (!target) target = 'index.js';

  const base = path.resolve(pkgDir, target);
  const candidates = [base];
  for (const ext of ['.js', '.mjs', '.cjs']) candidates.push(base + ext);
  candidates.push(path.join(base, 'index.js'), path.join(base, 'index.mjs'), path.join(base, 'index.cjs'));
  candidates.push(path.resolve(pkgDir, 'index.js'));
  for (const candidate of candidates) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}

export function readPackageVersion(pkgDir) {
  const parsed = readJsonSafe(path.join(pkgDir, 'package.json'));
  if (parsed.ok && parsed.value && typeof parsed.value.version === 'string') return parsed.value.version;
  return '';
}

// ---------------------------------------------------------------------------
// 模块形态：function / {apply} / {default:function} / {default:{apply}}；兼容 CJS default
// ---------------------------------------------------------------------------

export function extractModuleShape(mod) {
  let apply = null;
  let inject = null;
  if (typeof mod === 'function') {
    apply = mod;
    inject = mod.inject ?? null;
  } else if (mod && typeof mod === 'object') {
    if (typeof mod.apply === 'function') {
      apply = mod.apply;
      inject = mod.inject ?? null;
    } else if (typeof mod.default === 'function') {
      apply = mod.default;
      inject = mod.default.inject ?? mod.inject ?? null;
    } else if (mod.default && typeof mod.default === 'object' && typeof mod.default.apply === 'function') {
      apply = mod.default.apply;
      inject = mod.default.inject ?? mod.inject ?? null;
    }
    if (inject == null && mod.default && typeof mod.default === 'object') {
      inject = mod.default.inject ?? null;
    }
    if (inject == null) inject = mod.inject ?? null;
  }
  return { apply, inject };
}

export function normalizeInject(inject) {
  if (Array.isArray(inject)) {
    return { required: inject.filter((x) => typeof x === 'string' && x), optional: [] };
  }
  if (inject && typeof inject === 'object') {
    const required = Array.isArray(inject.required)
      ? inject.required.filter((x) => typeof x === 'string' && x)
      : [];
    const optional = Array.isArray(inject.optional)
      ? inject.optional.filter((x) => typeof x === 'string' && x)
      : [];
    return { required, optional };
  }
  return { required: [], optional: [] };
}

// ---------------------------------------------------------------------------
// 加载全部插件
// ---------------------------------------------------------------------------

function makeLogger(pluginName) {
  const prefix = `[dsh:${pluginName}] `;
  const write = (...args) => {
    process.stderr.write(prefix + formatArgs(...args) + '\n');
  };
  return {
    info: write,
    warn: write,
    error: write,
    debug: write,
  };
}

function jsonText(value) {
  if (typeof value === 'string') return value;
  try {
    const out = JSON.stringify(value);
    return out === undefined ? String(value) : out;
  } catch {
    return String(value);
  }
}

function defaultInputSchema(def) {
  if (def && def.parameters && typeof def.parameters === 'object' && !Array.isArray(def.parameters)) {
    return def.parameters;
  }
  return { type: 'object', properties: {} };
}

export async function loadProfile(options = {}) {
  const profileDir = path.resolve(options.profile || '');
  const pluginsArg = Array.isArray(options.plugins) ? options.plugins : [];
  const disabledArg = Array.isArray(options.disabled) ? options.disabled : [];

  if (!options.profile || !isDir(profileDir)) {
    return {
      ok: false,
      protocol: PROTOCOL,
      profile: profileDir,
      plugins: [],
      tools: [],
      errors: [`profile_not_found: ${profileDir}`],
      toolMap: new Map(),
      cleanups: [],
      services: new Map(),
    };
  }

  const discovered = discoverPackages(profileDir, pluginsArg, disabledArg);
  const report = {
    ok: true,
    protocol: PROTOCOL,
    profile: profileDir,
    plugins: [],
    tools: [],
    errors: [...discovered.errors],
  };

  const toolMap = new Map();
  const cleanups = [];
  const services = new Map();
  const events = new Map();
  let activePlugin = '';

  function addCleanup(plugin, fn) {
    cleanups.push({ plugin, fn });
  }

  const toolsService = {
    register(def) {
      if (!def || typeof def !== 'object') {
        throw new Error('tool definition must be an object');
      }
      if (typeof def.name !== 'string' || def.name.length === 0) {
        throw new Error('tool definition requires a non-empty string name');
      }
      if (typeof def.execute !== 'function') {
        throw new Error(`tool ${def.name} requires an execute function`);
      }
      if (toolMap.has(def.name)) {
        report.errors.push(`duplicate_tool: ${def.name} (plugin ${activePlugin})`);
        return () => {};
      }
      const record = { def, plugin: activePlugin };
      toolMap.set(def.name, record);
      const entry = report.plugins.find((p) => p.name === activePlugin);
      if (entry && !entry.tools.includes(def.name)) entry.tools.push(def.name);
      const dispose = () => {
        if (toolMap.get(def.name) === record) toolMap.delete(def.name);
      };
      addCleanup(activePlugin, dispose);
      return dispose;
    },
    list() {
      return Array.from(toolMap.values()).map((record) => record.def);
    },
  };

  for (const item of discovered.entries) {
    const name = item.name;
    const pkgDir = path.join(profileDir, 'node_modules', name);

    if (item.disabled) {
      report.plugins.push({
        name,
        version: readPackageVersion(pkgDir),
        status: 'skipped',
        reason: 'disabled',
        tools: [],
      });
      continue;
    }

    if (!isDir(pkgDir)) {
      report.plugins.push({
        name,
        version: '',
        status: 'error',
        reason: truncateReason(`package_not_found: ${name}`),
        tools: [],
      });
      continue;
    }

    const version = readPackageVersion(pkgDir);
    const entryPath = resolvePackageEntry(pkgDir);
    if (!entryPath) {
      report.plugins.push({
        name,
        version,
        status: 'error',
        reason: truncateReason(`entry_not_found: ${name}`),
        tools: [],
      });
      continue;
    }

    let mod;
    try {
      mod = await import(pathToFileURL(entryPath).href);
    } catch (err) {
      report.plugins.push({
        name,
        version,
        status: 'error',
        reason: truncateReason(err),
        tools: [],
      });
      continue;
    }

    const shape = extractModuleShape(mod);
    if (typeof shape.apply !== 'function') {
      report.plugins.push({
        name,
        version,
        status: 'skipped',
        reason: 'no_apply_export',
        tools: [],
      });
      continue;
    }

    const inject = normalizeInject(shape.inject);
    const available = new Set(['tools', 'logger', ...services.keys()]);
    const missing = inject.required.filter((svc) => !available.has(svc));
    if (missing.length > 0) {
      report.plugins.push({
        name,
        version,
        status: 'skipped',
        reason: `missing_service:${missing.join(',')}`,
        tools: [],
      });
      continue;
    }

    const config = patchConfigFor(discovered.patchEntries, name);
    const logger = makeLogger(name);
    const ctx = {
      tools: toolsService,
      logger,
      config,
      fiber: { dispose() {} },
      effect(fn) {
        if (typeof fn !== 'function') throw new Error('ctx.effect requires a function');
        const dispose = fn();
        if (typeof dispose === 'function') addCleanup(name, dispose);
        return dispose;
      },
      on(event, fn) {
        if (typeof event !== 'string' || typeof fn !== 'function') {
          throw new Error('ctx.on requires (event: string, fn: function)');
        }
        let set = events.get(event);
        if (!set) {
          set = new Set();
          events.set(event, set);
        }
        set.add(fn);
        return () => {
          set.delete(fn);
        };
      },
      emit(event, ...args) {
        const set = events.get(event);
        if (!set) return;
        for (const fn of Array.from(set)) {
          try {
            fn(...args);
          } catch (err) {
            process.stderr.write(`[dsh:${name}] event handler error: ${truncateReason(err)}\n`);
          }
        }
      },
      provide(serviceName, value) {
        if (typeof serviceName !== 'string' || !serviceName) {
          throw new Error('ctx.provide requires a service name');
        }
        services.set(serviceName, value);
        return () => {
          if (services.get(serviceName) === value) services.delete(serviceName);
        };
      },
      get(serviceName) {
        if (serviceName === 'tools') return toolsService;
        if (serviceName === 'logger') return logger;
        return services.get(serviceName);
      },
    };

    const pluginEntry = {
      name,
      version,
      status: 'loaded',
      reason: '',
      tools: [],
    };
    report.plugins.push(pluginEntry);
    activePlugin = name;
    try {
      await shape.apply(ctx, config);
    } catch (err) {
      pluginEntry.status = 'error';
      pluginEntry.reason = truncateReason(err);
    } finally {
      activePlugin = '';
    }
  }

  report.tools = Array.from(toolMap.values()).map(({ def, plugin }) => ({
    name: def.name,
    description: typeof def.description === 'string' ? def.description : '',
    inputSchema: defaultInputSchema(def),
    plugin,
  }));

  return {
    ok: true,
    report,
    toolMap,
    cleanups,
    services,
    jsonText,
  };
}

export async function runCleanups(cleanups) {
  for (let i = cleanups.length - 1; i >= 0; i -= 1) {
    const item = cleanups[i];
    try {
      await item.fn();
    } catch (err) {
      process.stderr.write(`[dsh:${item.plugin}] cleanup error: ${truncateReason(err)}\n`);
    }
  }
}
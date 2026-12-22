// compat.mjs —— 最小 Cordis 兼容宿主 + deepseek-harness 插件发现/加载
//
// 目标：原样加载 dsh（deepseek-harness）的 JS/TS 插件，不做任何翻译。
// 只实现工具类插件用到的最小 ctx 面：tools / logger / config / effect / on / emit /
// provide / get / fiber。零第三方依赖，仅用 node 内置模块。

import fs from 'node:fs';
import os from 'node:os';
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
// host 模块解析目录（T-1184）：CLI > 环境变量 > 自动探测；去重、只保留存在的目录
// ---------------------------------------------------------------------------

function splitHostModuleEnv(value) {
  if (typeof value !== 'string' || !value.trim()) return [];
  const sep = path.delimiter;
  const parts = [];
  let current = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === ',' || ch === sep) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.map((s) => s.trim()).filter(Boolean);
}

export function collectHostModuleRoots(profileDir, cliHostModules = [], env = process.env) {
  const roots = [];
  const push = (dir) => {
    if (typeof dir !== 'string' || !dir.trim()) return;
    const abs = path.resolve(dir.trim());
    if (roots.includes(abs)) return;
    if (!isDir(abs)) return;
    roots.push(abs);
  };

  // 1. CLI --host-modules（可重复）
  for (const dir of Array.isArray(cliHostModules) ? cliHostModules : []) push(dir);
  // 2. 环境变量 DSH_BRIDGE_HOST_MODULES（逗号或 path.delimiter 分隔）
  for (const dir of splitHostModuleEnv(env.DSH_BRIDGE_HOST_MODULES)) push(dir);
  // 3. 自动探测：<profile>/../node_modules、$DSH_HOME/profiles/node_modules、~/.dsh/profiles/node_modules
  if (profileDir) push(path.join(path.dirname(path.resolve(profileDir)), 'node_modules'));
  if (typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim()) {
    push(path.join(env.DSH_HOME.trim(), 'profiles', 'node_modules'));
  }
  try {
    push(path.join(os.homedir(), '.dsh', 'profiles', 'node_modules'));
  } catch {
    // ignore homedir failure
  }
  return roots;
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

// 包内子路径（如 `@scope/pkg/sub`）→ file URL；供 resolve-hook.mjs 复用。
export function resolvePackageSubpathUrl(pkgDir, subpath) {
  const clean = String(subpath || '').replace(/^\/+/, '');
  if (!clean) {
    const entry = resolvePackageEntry(pkgDir);
    return entry ? pathToFileURL(entry).href : null;
  }
  let exportsTarget = null;
  const pkgFile = path.join(pkgDir, 'package.json');
  if (fs.existsSync(pkgFile)) {
    const parsed = readJsonSafe(pkgFile);
    if (parsed.ok && parsed.value && typeof parsed.value === 'object') {
      const exp = parsed.value.exports;
      if (exp && typeof exp === 'object' && !Array.isArray(exp)) {
        const key = `./${clean}`;
        if (key in exp) exportsTarget = pickExportTarget(exp[key]);
      }
    }
  }
  const base = exportsTarget ? path.resolve(pkgDir, exportsTarget) : path.resolve(pkgDir, clean);
  const candidates = [base];
  for (const ext of ['.js', '.mjs', '.cjs', '.json']) candidates.push(base + ext);
  candidates.push(path.join(base, 'index.js'), path.join(base, 'index.mjs'), path.join(base, 'index.cjs'));
  for (const candidate of candidates) {
    if (isFile(candidate)) return pathToFileURL(candidate).href;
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

// ---------------------------------------------------------------------------
// 服务桩（T-1184 --auto-stub-services）：容错桩，不是 dsh 真实服务实现。
// 仅用于让插件 apply 走完并注册工具。
// ---------------------------------------------------------------------------

function makeGenericStub(label) {
  const propCache = new Map();
  const proxy = new Proxy(function () {}, {
    get(target, prop) {
      if (prop === 'then') return undefined; // 避免被 await 当 thenable 挂死
      if (prop === Symbol.toPrimitive) return () => '';
      if (prop === 'toJSON') return () => undefined;
      if (prop === 'inspect' || prop === Symbol.for('nodejs.util.inspect.custom')) {
        return () => `[dsh-stub:${String(label)}]`;
      }
      if (typeof prop === 'symbol') return undefined;
      if (!propCache.has(prop)) {
        propCache.set(prop, makeGenericStub(`${String(label)}.${String(prop)}`));
      }
      return propCache.get(prop);
    },
    apply() {
      return makeGenericStub(`${String(label)}()`);
    },
    construct() {
      return makeGenericStub(`new ${String(label)}`);
    },
    set() {
      return true;
    },
    has() {
      return true;
    },
    deleteProperty() {
      return true;
    },
  });
  return proxy;
}

function makeTolerantStub(label, methods = {}) {
  const propCache = new Map();
  const proxy = new Proxy(function () {}, {
    get(target, prop) {
      if (Object.prototype.hasOwnProperty.call(methods, prop)) return methods[prop];
      if (prop === 'then') return undefined;
      if (prop === Symbol.toPrimitive) return () => '';
      if (prop === 'toJSON') return () => undefined;
      if (prop === 'inspect' || prop === Symbol.for('nodejs.util.inspect.custom')) {
        return () => `[dsh-stub:${String(label)}]`;
      }
      if (typeof prop === 'symbol') return undefined;
      if (!propCache.has(prop)) {
        propCache.set(prop, makeGenericStub(`${String(label)}.${String(prop)}`));
      }
      return propCache.get(prop);
    },
    apply() {
      return makeGenericStub(`${String(label)}()`);
    },
    set() {
      return true;
    },
  });
  return proxy;
}

function makeCommandsStub() {
  const table = new Map();
  let seq = 0;
  return {
    register(def) {
      let name = '';
      if (typeof def === 'string') name = def;
      else if (def && typeof def === 'object' && typeof def.name === 'string') name = def.name;
      if (!name) name = `command-${(seq += 1)}`;
      table.set(name, def);
      return () => {
        if (table.get(name) === def) table.delete(name);
      };
    },
    list() {
      return Array.from(table.keys());
    },
    execute(name) {
      void name;
      return { ok: true };
    },
  };
}

function toSnakeUpper(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
}

function makeCredentialsStub() {
  const store = new Map();
  return {
    get(name) {
      if (store.has(name)) return store.get(name);
      const envKey = `DSH_BRIDGE_CRED_${toSnakeUpper(name)}`;
      return Object.prototype.hasOwnProperty.call(process.env, envKey) ? process.env[envKey] : undefined;
    },
    set(name, value) {
      store.set(name, value);
      return value;
    },
    delete(name) {
      return store.delete(name);
    },
    list() {
      return Array.from(store.keys());
    },
  };
}

function makeSettingsStub() {
  const store = new Map();
  return {
    get(key, defaultValue) {
      return store.has(key) ? store.get(key) : defaultValue;
    },
    set(key, value) {
      store.set(key, value);
      return true;
    },
    all() {
      return Object.fromEntries(store);
    },
  };
}

function makeLlmStub() {
  const unsub = () => () => {};
  return makeTolerantStub('llm', {
    registerProvider: () => unsub(),
    registerModel: () => unsub(),
    register: () => unsub(),
    list: () => [],
    get: () => undefined,
    on: () => unsub(),
  });
}

export function makeServiceStub(serviceName) {
  switch (serviceName) {
    case 'commands':
      return makeCommandsStub();
    case 'credentials':
      return makeCredentialsStub();
    case 'settings':
      return makeSettingsStub();
    case 'llm':
      return makeLlmStub();
    case 'slots':
      return makeTolerantStub('slots');
    case 'locale':
      return makeTolerantStub('locale');
    default:
      return makeGenericStub(serviceName);
  }
}

class ApplyTimeoutError extends Error {
  constructor(ms) {
    super(`apply_timeout:${ms}ms`);
    this.__applyTimeout = true;
  }
}

export async function loadProfile(options = {}) {
  const startedAt = Date.now();
  const profileDir = path.resolve(options.profile || '');
  const pluginsArg = Array.isArray(options.plugins) ? options.plugins : [];
  const disabledArg = Array.isArray(options.disabled) ? options.disabled : [];
  const autoStubServices = options.autoStubServices === true;
  const applyTimeoutMs =
    typeof options.applyTimeoutMs === 'number' &&
    Number.isFinite(options.applyTimeoutMs) &&
    options.applyTimeoutMs > 0
      ? options.applyTimeoutMs
      : 0;
  const hostModules = collectHostModuleRoots(
    options.profile ? profileDir : '',
    Array.isArray(options.hostModules) ? options.hostModules : []
  );

  if (!options.profile || !isDir(profileDir)) {
    return {
      ok: false,
      protocol: PROTOCOL,
      profile: profileDir,
      hostModules,
      plugins: [],
      tools: [],
      errors: [`profile_not_found: ${profileDir}`],
      durationMs: Math.max(0, Date.now() - startedAt),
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
    hostModules,
    plugins: [],
    tools: [],
    errors: [...discovered.errors],
    durationMs: 0,
  };

  // 在加载任何插件前注册 ESM resolve 钩子（host 模块兜底解析）
  try {
    const nodeModule = await import('node:module');
    if (typeof nodeModule.register === 'function') {
      nodeModule.register('./resolve-hook.mjs', import.meta.url, { data: { roots: hostModules } });
    } else {
      report.errors.push('module_register_unavailable');
    }
  } catch {
    report.errors.push('module_register_unavailable');
  }

  const toolMap = new Map();
  const cleanups = [];
  const services = new Map();
  const stubs = new Map();
  const events = new Map();
  let activePlugin = '';

  function getStub(serviceName) {
    if (!stubs.has(serviceName)) stubs.set(serviceName, makeServiceStub(serviceName));
    return stubs.get(serviceName);
  }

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
    const t0 = Date.now();
    const name = item.name;
    const pkgDir = path.join(profileDir, 'node_modules', name);
    const finishEntry = (entry) => {
      if (typeof entry.durationMs !== 'number' || !Number.isFinite(entry.durationMs)) {
        entry.durationMs = Math.max(0, Date.now() - t0);
      }
      report.plugins.push(entry);
    };

    if (item.disabled) {
      finishEntry({
        name,
        version: readPackageVersion(pkgDir),
        status: 'skipped',
        reason: 'disabled',
        tools: [],
      });
      continue;
    }

    if (!isDir(pkgDir)) {
      finishEntry({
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
      finishEntry({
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
      finishEntry({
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
      finishEntry({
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
    const missingRequired = inject.required.filter((svc) => !available.has(svc));
    if (missingRequired.length > 0 && !autoStubServices) {
      finishEntry({
        name,
        version,
        status: 'skipped',
        reason: `missing_service:${missingRequired.join(',')}`,
        tools: [],
      });
      continue;
    }

    const stubbedServices = [];
    if (autoStubServices) {
      const seen = new Set();
      for (const svc of [...inject.required, ...inject.optional]) {
        if (seen.has(svc)) continue;
        seen.add(svc);
        if (available.has(svc)) continue;
        getStub(svc);
        stubbedServices.push(svc);
      }
    }

    const config = patchConfigFor(discovered.patchEntries, name);
    const logger = makeLogger(name);
    const pluginState = { timedOut: false };
    const pluginTools = {
      register(def) {
        if (pluginState.timedOut) return () => {};
        return toolsService.register(def);
      },
      list() {
        return toolsService.list();
      },
    };
    const ctx = {
      tools: pluginTools,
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
        if (pluginState.timedOut) return () => {};
        services.set(serviceName, value);
        return () => {
          if (services.get(serviceName) === value) services.delete(serviceName);
        };
      },
      get(serviceName) {
        if (serviceName === 'tools') return pluginTools;
        if (serviceName === 'logger') return logger;
        if (services.has(serviceName)) return services.get(serviceName);
        if (autoStubServices) return getStub(serviceName);
        return services.get(serviceName);
      },
    };
    if (autoStubServices) {
      // 真实 dsh 插件直接通过 ctx.<service> 访问注入服务（如 ctx.llm / ctx.credentials）。
      for (const svc of stubbedServices) {
        if (!(svc in ctx)) ctx[svc] = getStub(svc);
      }
    }

    const pluginEntry = {
      name,
      version,
      status: 'loaded',
      reason: '',
      tools: [],
      durationMs: 0,
    };
    if (stubbedServices.length > 0) pluginEntry.stubbedServices = stubbedServices;
    report.plugins.push(pluginEntry);
    activePlugin = name;
    try {
      if (applyTimeoutMs > 0) {
        let timer = null;
        try {
          await new Promise((resolve, reject) => {
            timer = setTimeout(() => {
              pluginState.timedOut = true;
              reject(new ApplyTimeoutError(applyTimeoutMs));
            }, applyTimeoutMs);
            Promise.resolve()
              .then(() => shape.apply(ctx, config))
              .then(resolve, reject);
          });
        } finally {
          if (timer) clearTimeout(timer);
        }
      } else {
        await Promise.resolve().then(() => shape.apply(ctx, config));
      }
    } catch (err) {
      if (err && err.__applyTimeout === true) {
        pluginEntry.status = 'error';
        pluginEntry.reason = `apply_timeout:${applyTimeoutMs}ms`;
      } else {
        pluginEntry.status = 'error';
        pluginEntry.reason = truncateReason(err);
      }
    } finally {
      activePlugin = '';
      pluginEntry.durationMs = Math.max(0, Date.now() - t0);
    }
  }

  report.tools = Array.from(toolMap.values()).map(({ def, plugin }) => ({
    name: def.name,
    description: typeof def.description === 'string' ? def.description : '',
    inputSchema: defaultInputSchema(def),
    plugin,
  }));
  report.durationMs = Math.max(0, Date.now() - startedAt);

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
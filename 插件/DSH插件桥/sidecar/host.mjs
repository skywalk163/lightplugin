#!/usr/bin/env node
// host.mjs —— DSH 插件桥 Node 侧车唯一入口
//
//   node host.mjs probe --profile <绝对profile目录> [--plugins a,b] [--disabled x,y]
//                       [--host-modules d1,d2] [--auto-stub-services]
//                       [--apply-timeout <ms>] [--quiet-plugin-stderr]
//   node host.mjs serve --profile <绝对profile目录> [--plugins a,b] [--disabled x,y]
//                       [--host-modules d1,d2] [--auto-stub-services]
//                       [--apply-timeout <ms>] [--quiet-plugin-stderr]
//
// probe：加载 profile 里的 dsh 插件，stdout 输出单个 JSON 清单
//        （ok/protocol/profile/hostModules/plugins/tools/errors/durationMs）。
// serve：以 MCP stdio（JSON-RPC 2.0 逐行）暴露已注册工具；stdout 严格只写协议行，日志一律走 stderr。
//
// 环境变量 DSH_BRIDGE_HOST_MODULES 与 --host-modules 同义（逗号或 path.delimiter 分隔）。

import readline from 'node:readline';
import { loadProfile, runCleanups, truncateReason } from './compat.mjs';

const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
const SERVER_INFO = { name: 'dsh-bridge', version: '1.0.0' };
const PROBE_DEFAULT_APPLY_TIMEOUT_MS = 8000;
const SERVE_DEFAULT_APPLY_TIMEOUT_MS = 0;

// host 自己的输出通道：quiet 模式下插件 stderr 被接管，host 的 usage/fatal 仍走这里。
const rawStderrWrite = process.stderr.write.bind(process.stderr);
let pluginStderrBytes = 0;
let restoreQuietStderr = null;

function hostStderr(text) {
  try {
    rawStderrWrite(text);
  } catch {
    // ignore
  }
}

// 插件里的 console.log/info/debug 绝不能污染协议流 —— 加载任何插件前就重定向到 stderr。
function redirectConsoleToStderr() {
  const write = (...args) => {
    process.stderr.write(args.map((a) => (typeof a === 'string' ? a : safeInspect(a))).join(' ') + '\n');
  };
  console.log = write;
  console.info = write;
  console.debug = write;
}

// --quiet-plugin-stderr：拦截插件来源的 stderr（console.* / ctx.logger / 插件直接 process.stderr.write），
// 只计数不输出；host 自己的消息走 rawStderrWrite。
function installQuietStderr() {
  if (restoreQuietStderr) return;
  const original = process.stderr.write.bind(process.stderr);
  const intercepted = function (chunk, encoding, callback) {
    let enc = encoding;
    let cb = callback;
    if (typeof enc === 'function') {
      cb = enc;
      enc = undefined;
    }
    let bytes = 0;
    try {
      if (typeof chunk === 'string') {
        bytes = Buffer.byteLength(chunk, typeof enc === 'string' ? enc : 'utf8');
      } else if (chunk && typeof chunk.byteLength === 'number') {
        bytes = chunk.byteLength;
      } else {
        bytes = Buffer.byteLength(String(chunk));
      }
    } catch {
      bytes = 0;
    }
    pluginStderrBytes += bytes;
    if (typeof cb === 'function') {
      try {
        cb();
      } catch {
        // ignore
      }
    }
    return true;
  };
  process.stderr.write = intercepted;
  const write = (...args) => {
    process.stderr.write(args.map((a) => (typeof a === 'string' ? a : safeInspect(a))).join(' ') + '\n');
  };
  console.warn = write;
  console.error = write;
  restoreQuietStderr = () => {
    process.stderr.write = original;
    restoreQuietStderr = null;
  };
}

function safeInspect(value) {
  try {
    if (typeof value === 'string') return value;
    const seen = new WeakSet();
    const out = JSON.stringify(value, (key, val) => {
      if (typeof val === 'object' && val !== null) {
        if (seen.has(val)) return '[Circular]';
        seen.add(val);
      }
      if (typeof val === 'bigint') return val.toString();
      return val;
    });
    return out === undefined ? String(value) : out;
  } catch {
    return String(value);
  }
}

function splitList(value) {
  if (typeof value !== 'string') return [];
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseArgs(argv) {
  const command = argv[0] || '';
  const options = {
    profile: '',
    plugins: [],
    disabled: [],
    hostModules: [],
    autoStubServices: false,
    applyTimeoutMs: null,
    quietPluginStderr: false,
  };
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--profile') {
      options.profile = argv[i + 1] ?? '';
      i += 1;
    } else if (arg.startsWith('--profile=')) {
      options.profile = arg.slice('--profile='.length);
    } else if (arg === '--plugins') {
      options.plugins = splitList(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--plugins=')) {
      options.plugins = splitList(arg.slice('--plugins='.length));
    } else if (arg === '--disabled') {
      options.disabled = splitList(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--disabled=')) {
      options.disabled = splitList(arg.slice('--disabled='.length));
    } else if (arg === '--host-modules') {
      options.hostModules.push(...splitList(argv[i + 1]));
      i += 1;
    } else if (arg.startsWith('--host-modules=')) {
      options.hostModules.push(...splitList(arg.slice('--host-modules='.length)));
    } else if (arg === '--auto-stub-services') {
      options.autoStubServices = true;
    } else if (arg === '--apply-timeout') {
      const parsed = Number(argv[i + 1]);
      if (Number.isFinite(parsed) && parsed >= 0) options.applyTimeoutMs = Math.trunc(parsed);
      i += 1;
    } else if (arg.startsWith('--apply-timeout=')) {
      const parsed = Number(arg.slice('--apply-timeout='.length));
      if (Number.isFinite(parsed) && parsed >= 0) options.applyTimeoutMs = Math.trunc(parsed);
    } else if (arg === '--quiet-plugin-stderr') {
      options.quietPluginStderr = true;
    }
  }
  return { command, options };
}

function stringifyValue(value) {
  if (typeof value === 'string') return value;
  try {
    const out = JSON.stringify(value);
    return out === undefined ? String(value) : out;
  } catch {
    return String(value);
  }
}

// 把 render 结果规整成 MCP ContentBlock 非空数组。
// 合法 {type:"text", text:string} 原样保留；其它块 / 非字符串降级为 text=JSON.stringify(块)。
function normalizeContent(rendered, fallbackValue) {
  const blocks = [];
  if (Array.isArray(rendered)) {
    for (const block of rendered) {
      if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
        blocks.push(block);
      } else {
        blocks.push({ type: 'text', text: stringifyValue(block) });
      }
    }
  } else if (typeof rendered === 'string') {
    blocks.push({ type: 'text', text: rendered });
  } else if (rendered !== undefined && rendered !== null) {
    blocks.push({ type: 'text', text: stringifyValue(rendered) });
  }
  if (blocks.length === 0) {
    blocks.push({ type: 'text', text: stringifyValue(fallbackValue) });
  }
  return blocks;
}

async function runProbe(options) {
  const loaded = await loadProfile(options);
  const report = loaded.report ?? loaded;
  if (options.quietPluginStderr) {
    report.pluginStderrBytes = pluginStderrBytes;
    if (restoreQuietStderr) restoreQuietStderr();
  }
  const code = report.ok ? 0 : 1;
  const payload = JSON.stringify(report) + '\n';
  // 输出写回调后强制退出：插件留下的 ref'd interval / server 不得把 probe 挂住。
  const fallback = setTimeout(() => process.exit(code), 5000);
  if (typeof fallback.unref === 'function') fallback.unref();
  process.stdout.write(payload, () => {
    clearTimeout(fallback);
    process.exit(code);
  });
}

function errorResponse(id, code, message) {
  return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } };
}

async function runServe(options) {
  if (!options.profile) {
    hostStderr(
      'usage: node host.mjs serve --profile <profile-dir> [--plugins a,b] [--disabled x,y] ' +
        '[--host-modules d1,d2] [--auto-stub-services] [--apply-timeout <ms>] [--quiet-plugin-stderr]\n'
    );
    process.exitCode = 2;
    return;
  }

  const loaded = await loadProfile(options);
  const report = loaded.report ?? loaded;
  if (!report.ok) {
    hostStderr(JSON.stringify(report) + '\n');
    process.exitCode = 1;
    return;
  }

  const toolMap = loaded.toolMap;
  const cleanups = loaded.cleanups;
  let callSeq = 0;

  const send = (payload) => {
    process.stdout.write(JSON.stringify(payload) + '\n');
  };

  async function handleToolCall(params) {
    const toolName = params && params.name;
    const rawArgs = params && params.arguments;
    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    const record = toolMap.get(toolName);
    if (!record) {
      return {
        content: [{ type: 'text', text: `Error: unknown tool: ${String(toolName)}` }],
        isError: true,
      };
    }

    const def = record.def;
    const controller = new AbortController();
    const exec = { signal: controller.signal, callId: `call-${++callSeq}` };
    const timeoutMs =
      typeof def.timeoutMs === 'number' && Number.isFinite(def.timeoutMs) && def.timeoutMs > 0
        ? def.timeoutMs
        : null;
    let timer = null;

    try {
      let value;
      if (timeoutMs !== null) {
        value = await new Promise((resolve, reject) => {
          timer = setTimeout(() => {
            const timeoutError = new Error(`tool timed out after ${timeoutMs}ms`);
            try {
              controller.abort(timeoutError);
            } catch {
              // ignore
            }
            reject(timeoutError);
          }, timeoutMs);
          Promise.resolve()
            .then(() => def.execute(args, exec))
            .then(resolve, reject);
        });
      } else {
        value = await Promise.resolve().then(() => def.execute(args, exec));
      }
      if (timer) clearTimeout(timer);

      let content;
      if (def.output && typeof def.output.render === 'function') {
        const rendered = await def.output.render(args, value);
        content = normalizeContent(rendered, value);
      } else if (typeof value === 'string') {
        content = [{ type: 'text', text: value }];
      } else {
        content = [{ type: 'text', text: stringifyValue(value) }];
      }
      return { content };
    } catch (err) {
      if (timer) clearTimeout(timer);
      return {
        content: [{ type: 'text', text: `Error: ${truncateReason(err, 2000)}` }],
        isError: true,
      };
    }
  }

  async function handleMessage(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      send(errorResponse(null, -32600, 'Invalid Request'));
      return;
    }
    const hasId = Object.prototype.hasOwnProperty.call(message, 'id') && message.id !== undefined;
    const { id, method, params } = message;

    if (typeof method !== 'string') {
      if (hasId) send(errorResponse(id, -32600, 'Invalid Request'));
      return;
    }

    // 通知（无 id）或 notifications/* 一律不回行
    if (method.startsWith('notifications/') || !hasId) {
      if (method === 'notifications/initialized') return;
      if (!hasId) {
        // 其它无 id 通知（例如 cancelled）静默忽略
        return;
      }
    }

    if (method === 'initialize') {
      const protocolVersion =
        params && typeof params.protocolVersion === 'string' && params.protocolVersion
          ? params.protocolVersion
          : DEFAULT_PROTOCOL_VERSION;
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        },
      });
      return;
    }

    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'tools/list') {
      const tools = Array.from(toolMap.values()).map(({ def }) => {
        const inputSchema =
          def.parameters && typeof def.parameters === 'object' && !Array.isArray(def.parameters)
            ? def.parameters
            : { type: 'object', properties: {} };
        return {
          name: def.name,
          description: typeof def.description === 'string' ? def.description : '',
          inputSchema,
        };
      });
      send({ jsonrpc: '2.0', id, result: { tools } });
      return;
    }

    if (method === 'tools/call') {
      const result = await handleToolCall(params);
      send({ jsonrpc: '2.0', id, result });
      return;
    }

    send(errorResponse(id, -32601, `Method not found: ${method}`));
  }

  async function handleLine(line) {
    const trimmed = line.trim();
    if (trimmed === '') return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      send(errorResponse(null, -32700, 'Parse error'));
      return;
    }
    try {
      await handleMessage(message);
    } catch (err) {
      hostStderr(`[dsh-bridge] message handler error: ${truncateReason(err)}\n`);
      if (message && typeof message === 'object' && Object.prototype.hasOwnProperty.call(message, 'id')) {
        send({ jsonrpc: '2.0', id: message.id ?? null, error: { code: -32603, message: 'Internal error' } });
      }
    }
  }

  let finished = false;
  let closed = false;
  let processing = false;
  const queue = [];

  async function finish() {
    if (finished) return;
    finished = true;
    await runCleanups(cleanups);
    await new Promise((resolve) => process.stdout.write('', resolve));
    process.exit(0);
  }

  async function pump() {
    if (processing) return;
    processing = true;
    try {
      while (queue.length > 0) {
        const line = queue.shift();
        await handleLine(line);
      }
    } finally {
      processing = false;
    }
    if (closed) await finish();
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    queue.push(line);
    void pump();
  });
  rl.on('close', () => {
    closed = true;
    void pump();
  });
}

async function main() {
  redirectConsoleToStderr();
  const { command, options } = parseArgs(process.argv.slice(2));
  if (command === 'probe' || command === 'serve') {
    if (options.applyTimeoutMs === null) {
      options.applyTimeoutMs =
        command === 'probe' ? PROBE_DEFAULT_APPLY_TIMEOUT_MS : SERVE_DEFAULT_APPLY_TIMEOUT_MS;
    }
  }
  if (options.quietPluginStderr) installQuietStderr();
  if (command === 'probe') {
    await runProbe(options);
    return;
  }
  if (command === 'serve') {
    await runServe(options);
    return;
  }
  hostStderr(
    'usage:\n' +
      '  node host.mjs probe --profile <profile-dir> [--plugins a,b] [--disabled x,y]\n' +
      '                      [--host-modules d1,d2] [--auto-stub-services]\n' +
      '                      [--apply-timeout <ms>] [--quiet-plugin-stderr]\n' +
      '  node host.mjs serve --profile <profile-dir> [--plugins a,b] [--disabled x,y]\n' +
      '                      [--host-modules d1,d2] [--auto-stub-services]\n' +
      '                      [--apply-timeout <ms>] [--quiet-plugin-stderr]\n'
  );
  process.exitCode = 2;
}

main().catch((err) => {
  hostStderr(`[dsh-bridge] fatal: ${truncateReason(err, 2000)}\n`);
  process.exitCode = 1;
});
// T-1176 侧车自测：node --test 插件/DSH插件桥/sidecar/tests/
// 全部夹具拷进 os.tmpdir() 临时 profile，不写仓库内 node_modules、不联网。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOST = path.resolve(HERE, '..', 'host.mjs');
const FIXTURES = path.join(HERE, 'fixtures', 'plugins');
const STUBS = path.join(HERE, 'fixtures', 'stub-packages');

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

function makeProfile(t, options = {}) {
  const plugins = options.plugins || [];
  const extraDeps = options.extraDeps || [];
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bridge-sidecar-'));
  t.after(() => {
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {
      // ignore cleanup failure
    }
  });
  const nodeModules = path.join(profile, 'node_modules');
  fs.mkdirSync(nodeModules, { recursive: true });

  const deps = {};
  for (const name of plugins) {
    const src = path.join(FIXTURES, name);
    const dst = path.join(nodeModules, name);
    copyDir(src, dst);
    const pkg = JSON.parse(fs.readFileSync(path.join(dst, 'package.json'), 'utf8'));
    deps[name] = pkg.version || '0.0.0';
  }
  for (const name of extraDeps) deps[name] = '0.0.0';

  if (options.pkgJson) {
    fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify(options.pkgJson, null, 2));
  } else {
    fs.writeFileSync(
      path.join(profile, 'package.json'),
      JSON.stringify({ name: 'test-profile', private: true, dependencies: deps }, null, 2)
    );
  }

  if (options.stubDshTools !== false) {
    copyDir(path.join(STUBS, 'dsh-tools'), path.join(nodeModules, '@deepseek-ai', 'dsh-tools'));
  }
  if (options.patch !== undefined) {
    fs.writeFileSync(path.join(profile, 'cordis.patch.json'), JSON.stringify(options.patch, null, 2));
  }
  return profile;
}

function runProbe(profile, extraArgs = []) {
  const args = [HOST, 'probe'];
  if (profile !== null) args.push('--profile', profile);
  args.push(...extraArgs);
  return spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30000 });
}

function runServe(profile, lines, extraArgs = []) {
  const input =
    lines
      .map((line) => (typeof line === 'string' ? line : JSON.stringify(line)))
      .join('\n') + '\n';
  return spawnSync(process.execPath, [HOST, 'serve', '--profile', profile, ...extraArgs], {
    input,
    encoding: 'utf8',
    timeout: 30000,
  });
}

function parseStdoutJson(result) {
  assert.equal(result.error, undefined, `spawn error: ${result.error}`);
  const trimmed = result.stdout.trim();
  assert.ok(trimmed.length > 0, `stdout empty; stderr=${result.stderr}`);
  assert.equal(trimmed.split('\n').length, 1, `stdout must be a single JSON line, got:\n${result.stdout}`);
  return JSON.parse(trimmed);
}

function parseRpcLines(result) {
  const lines = result.stdout.split('\n').filter((line) => line.trim() !== '');
  const messages = [];
  for (const line of lines) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      assert.fail(`stdout line is not valid JSON (protocol pollution?): ${line}\nstderr=${result.stderr}`);
    }
    assert.equal(msg.jsonrpc, '2.0', `line must be JSON-RPC 2.0: ${line}`);
    messages.push(msg);
  }
  return messages;
}

function byId(messages) {
  const map = new Map();
  for (const msg of messages) map.set(msg.id, msg);
  return map;
}

// ---------------------------------------------------------------------------

test('probe: 清单/状态/工具 schema/包内依赖解析；stdout 为单个纯 JSON', (t) => {
  const profile = makeProfile(t, {
    plugins: ['dsh-text-stats', 'dsh-noisy', 'dsh-needs-llm', 'dsh-crashy', 'dsh-define-tool', 'dsh-config'],
  });
  const result = runProbe(profile);
  assert.equal(result.status, 0, `exit=${result.status} stderr=${result.stderr}`);
  const report = parseStdoutJson(result);

  assert.equal(report.ok, true);
  assert.equal(report.protocol, 1);
  assert.equal(report.profile, path.resolve(profile));
  assert.deepEqual(report.errors, []);

  const plugins = new Map(report.plugins.map((p) => [p.name, p]));
  assert.equal(plugins.size, 6);

  const stats = plugins.get('dsh-text-stats');
  assert.equal(stats.version, '0.1.0');
  assert.equal(stats.status, 'loaded');
  assert.equal(stats.reason, '');
  assert.deepEqual(stats.tools, ['text_stats']);

  const noisy = plugins.get('dsh-noisy');
  assert.equal(noisy.status, 'loaded');
  assert.deepEqual(noisy.tools, ['noisy_echo']);

  const needsLlm = plugins.get('dsh-needs-llm');
  assert.equal(needsLlm.status, 'skipped');
  assert.equal(needsLlm.reason, 'missing_service:llm');
  assert.deepEqual(needsLlm.tools, []);

  const crashy = plugins.get('dsh-crashy');
  assert.equal(crashy.status, 'error');
  assert.ok(crashy.reason.includes('boom from crashy'), crashy.reason);
  assert.ok(crashy.reason.length <= 500);

  const defineTool = plugins.get('dsh-define-tool');
  assert.equal(defineTool.status, 'loaded');
  assert.deepEqual(defineTool.tools, ['define_echo']);

  const configPlugin = plugins.get('dsh-config');
  assert.equal(configPlugin.status, 'loaded');
  assert.deepEqual(configPlugin.tools, ['show_config']);

  const toolNames = report.tools.map((tool) => tool.name).sort();
  assert.deepEqual(toolNames, ['define_echo', 'noisy_echo', 'show_config', 'text_stats']);

  const textStats = report.tools.find((tool) => tool.name === 'text_stats');
  assert.equal(textStats.plugin, 'dsh-text-stats');
  assert.ok(typeof textStats.description === 'string' && textStats.description.length > 0);
  assert.equal(textStats.inputSchema.type, 'object');
  assert.equal(textStats.inputSchema.properties.text.type, 'string');
  assert.deepEqual(textStats.inputSchema.required, ['text']);

  const defineEcho = report.tools.find((tool) => tool.name === 'define_echo');
  assert.equal(defineEcho.plugin, 'dsh-define-tool');

  // 插件 console.log 不污染 probe stdout（全部进了 stderr）
  assert.ok(result.stderr.includes('noisy plugin apply console.log'), result.stderr);
});

test('probe: profile 不存在 → ok:false + errors + 退出码 1', (t) => {
  const missing = path.join(os.tmpdir(), `dsh-bridge-missing-${process.pid}-${Date.now()}`);
  assert.equal(fs.existsSync(missing), false);
  const result = runProbe(missing);
  assert.equal(result.status, 1);
  const report = parseStdoutJson(result);
  assert.equal(report.ok, false);
  assert.equal(report.protocol, 1);
  assert.equal(report.profile, path.resolve(missing));
  assert.ok(report.errors.length > 0);
  assert.ok(report.errors[0].startsWith('profile_not_found:'), report.errors[0]);
});

test('probe: --plugins 限定、--disabled 跳过、cordis.patch.json disabled 跳过、缺失包记 error', (t) => {
  const profile = makeProfile(t, {
    plugins: ['dsh-text-stats', 'dsh-noisy', 'dsh-config'],
    patch: [
      { name: 'dsh-noisy', disabled: true, config: { ignored: true } },
      { id: 'dsh-config', config: { alpha: 1, beta: 'x' } },
    ],
  });

  // --plugins + --disabled
  const r1 = runProbe(profile, ['--plugins', 'dsh-text-stats,dsh-noisy', '--disabled', 'dsh-text-stats']);
  assert.equal(r1.status, 0);
  const rep1 = parseStdoutJson(r1);
  assert.deepEqual(rep1.plugins.map((p) => p.name).sort(), ['dsh-noisy', 'dsh-text-stats']);
  const p1 = new Map(rep1.plugins.map((p) => [p.name, p]));
  assert.equal(p1.get('dsh-text-stats').status, 'skipped');
  assert.equal(p1.get('dsh-text-stats').reason, 'disabled');
  assert.equal(p1.get('dsh-noisy').status, 'skipped');
  assert.equal(p1.get('dsh-noisy').reason, 'disabled'); // patch 里按 name 命中 disabled:true
  assert.deepEqual(rep1.tools, []);

  // 默认 dependencies：dsh-noisy 因 patch disabled 被跳过；dsh-config 仍加载
  const r2 = runProbe(profile);
  assert.equal(r2.status, 0);
  const rep2 = parseStdoutJson(r2);
  const p2 = new Map(rep2.plugins.map((p) => [p.name, p]));
  assert.equal(p2.get('dsh-noisy').status, 'skipped');
  assert.equal(p2.get('dsh-noisy').reason, 'disabled');
  assert.equal(p2.get('dsh-text-stats').status, 'loaded');
  assert.equal(p2.get('dsh-config').status, 'loaded');

  // 缺失包 → error 不崩
  const r3 = runProbe(profile, ['--plugins', 'dsh-not-installed']);
  assert.equal(r3.status, 0);
  const rep3 = parseStdoutJson(r3);
  assert.equal(rep3.ok, true);
  assert.equal(rep3.plugins.length, 1);
  assert.equal(rep3.plugins[0].status, 'error');
  assert.ok(rep3.plugins[0].reason.startsWith('package_not_found:'), rep3.plugins[0].reason);
});

test('probe: 同名工具先注册者胜，后来者记入 errors', (t) => {
  const profile = makeProfile(t, { plugins: ['dsh-text-stats', 'dsh-zdup'] });
  const result = runProbe(profile);
  assert.equal(result.status, 0);
  const report = parseStdoutJson(result);

  const tools = report.tools.filter((tool) => tool.name === 'text_stats');
  assert.equal(tools.length, 1);
  assert.equal(tools[0].plugin, 'dsh-text-stats');
  assert.ok(!tools[0].description.includes('DUPLICATE'), tools[0].description);

  assert.ok(
    report.errors.some((e) => e.includes('duplicate_tool') && e.includes('text_stats') && e.includes('dsh-zdup')),
    JSON.stringify(report.errors)
  );
  const plugins = new Map(report.plugins.map((p) => [p.name, p]));
  assert.deepEqual(plugins.get('dsh-zdup').tools, []);
  assert.deepEqual(plugins.get('dsh-text-stats').tools, ['text_stats']);
});

test('serve: initialize/initialized/ping/list/call/错误码 + 插件 console.log 不污染协议流 + effect 清理', (t) => {
  const profile = makeProfile(t, {
    plugins: [
      'dsh-text-stats',
      'dsh-noisy',
      'dsh-slow',
      'dsh-crashy',
      'dsh-zdup',
      'dsh-effect',
      'dsh-needs-greeter',
      'dsh-config',
      'dsh-define-tool',
    ],
    patch: [{ id: 'dsh-config', config: { alpha: 1, beta: 'x' } }],
  });

  const lines = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'sidecar-test', version: '0' },
      },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    '',
    { jsonrpc: '2.0', id: 2, method: 'ping' },
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'text_stats', arguments: { text: 'hello world', charsPerToken: 2 } },
    },
    {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'text_stats', arguments: { text: 'hello world', charsPerToken: 0 } },
    },
    {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'text_stats', arguments: { text: '' } },
    },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'no_such_tool', arguments: {} } },
    { jsonrpc: '2.0', id: 8, method: 'foo/bar' },
    'not json {',
    {
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'noisy_echo', arguments: { message: 'hi' } },
    },
    { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'slow_tool', arguments: {} } },
    { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'show_config', arguments: {} } },
    {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'via_greeter', arguments: { who: 'dsh' } },
    },
    {
      jsonrpc: '2.0',
      id: 13,
      method: 'tools/call',
      params: { name: 'define_echo', arguments: { value: 'ok' } },
    },
    {
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'greeter_hello', arguments: { who: 'world' } },
    },
  ];

  const result = runServe(profile, lines);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, `exit=${result.status} stderr=${result.stderr}`);
  assert.equal(result.signal, null);

  const messages = parseRpcLines(result);
  // 16 个请求/响应：id 1..14 + 非法 JSON 的 id=null；notifications/initialized 不回行；空行忽略
  assert.equal(messages.length, 15, `unexpected response count:\n${result.stdout}`);
  const map = byId(messages);

  // initialize
  const init = map.get(1);
  assert.ok(init && init.result, JSON.stringify(init));
  assert.equal(init.result.protocolVersion, '2024-11-05');
  assert.deepEqual(init.result.capabilities, { tools: {} });
  assert.deepEqual(init.result.serverInfo, { name: 'dsh-bridge', version: '1.0.0' });

  // ping
  assert.deepEqual(map.get(2).result, {});

  // tools/list
  const list = map.get(3).result.tools;
  const names = list.map((tool) => tool.name).sort();
  for (const expected of [
    'text_stats',
    'noisy_echo',
    'slow_tool',
    'define_echo',
    'show_config',
    'greeter_hello',
    'via_greeter',
  ]) {
    assert.ok(names.includes(expected), `missing tool ${expected} in ${JSON.stringify(names)}`);
  }
  // 重名只出现一次且描述来自先注册者
  assert.equal(list.filter((tool) => tool.name === 'text_stats').length, 1);
  const textStats = list.find((tool) => tool.name === 'text_stats');
  assert.ok(!textStats.description.includes('DUPLICATE'));
  assert.deepEqual(textStats.inputSchema.required, ['text']);
  for (const tool of list) {
    assert.equal(typeof tool.description, 'string');
    assert.equal(typeof tool.inputSchema, 'object');
  }

  // 成功调用 text_stats
  const okCall = map.get(4).result;
  assert.equal(okCall.isError, undefined);
  assert.ok(Array.isArray(okCall.content) && okCall.content.length > 0);
  assert.equal(okCall.content[0].type, 'text');
  assert.ok(okCall.content[0].text.includes('chars=11'), okCall.content[0].text);
  assert.ok(okCall.content[0].text.includes('words=2'), okCall.content[0].text);
  assert.ok(okCall.content[0].text.includes('tokens=6'), okCall.content[0].text);

  // 非法参数 → result.isError = true
  const badRatio = map.get(5).result;
  assert.equal(badRatio.isError, true);
  assert.equal(badRatio.content[0].type, 'text');
  assert.ok(badRatio.content[0].text.startsWith('Error:'), badRatio.content[0].text);
  assert.ok(badRatio.content[0].text.includes('charsPerToken'), badRatio.content[0].text);

  const badText = map.get(6).result;
  assert.equal(badText.isError, true);
  assert.ok(badText.content[0].text.includes('text'), badText.content[0].text);

  // 未知工具 → result.isError = true
  const unknownTool = map.get(7).result;
  assert.equal(unknownTool.isError, true);
  assert.ok(unknownTool.content[0].text.includes('unknown tool'), unknownTool.content[0].text);
  assert.ok(unknownTool.content[0].text.includes('no_such_tool'), unknownTool.content[0].text);

  // 未知方法 → -32601
  assert.equal(map.get(8).error.code, -32601);

  // 非法 JSON → -32700 id null
  const parseError = messages.find((msg) => msg.id === null);
  assert.ok(parseError, 'missing parse error response');
  assert.equal(parseError.error.code, -32700);

  // noisy_echo 成功，且 console.log 只出现在 stderr
  const noisyCall = map.get(9).result;
  assert.equal(noisyCall.isError, undefined);
  assert.equal(noisyCall.content[0].text, 'echo:hi');
  assert.ok(result.stderr.includes('noisy tool execute console.log'), result.stderr);

  // 超时 → isError
  const slowCall = map.get(10).result;
  assert.equal(slowCall.isError, true);
  assert.ok(slowCall.content[0].text.includes('timed out'), slowCall.content[0].text);

  // 配置来自 cordis.patch.json（apply 第二参与 ctx.config）
  const configText = map.get(11).result.content[0].text;
  const configObj = JSON.parse(configText);
  assert.deepEqual(configObj.applyConfig, { alpha: 1, beta: 'x' });
  assert.deepEqual(configObj.ctxConfig, { alpha: 1, beta: 'x' });

  // ctx.provide 的服务可被后续插件使用
  assert.equal(map.get(12).result.content[0].text, 'hello dsh');
  assert.equal(map.get(13).result.content[0].text, 'defined:ok');
  assert.equal(map.get(14).result.content[0].text, 'hello world');

  // effect 清理：逆序执行；异常只打 stderr 不影响退出码
  const stderr = result.stderr;
  const order = ['cleanup-4', 'cleanup-3-boom', 'cleanup-2', 'cleanup-1'].map((marker) =>
    stderr.indexOf(`[effect] ${marker}`)
  );
  for (const idx of order) assert.ok(idx >= 0, `missing cleanup marker in stderr:\n${stderr}`);
  assert.ok(
    order[0] < order[1] && order[1] < order[2] && order[2] < order[3],
    `cleanups not in reverse order: ${JSON.stringify(order)}\n${stderr}`
  );
  assert.ok(stderr.includes('cleanup boom'), 'cleanup error should be logged to stderr');
  assert.ok(stderr.includes('[effect] ping-event hello'), stderr);
  assert.ok(!stderr.includes('[effect] ping-event after-off'), 'unsubscribed handler must not fire');
});
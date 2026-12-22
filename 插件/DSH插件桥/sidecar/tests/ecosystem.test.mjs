// T-1184 侧车生态兼容增强自测：
//   host 模块解析桥 / --auto-stub-services 服务桩 / --apply-timeout / --quiet-plugin-stderr / probe 强制退出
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

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  delete env.DSH_BRIDGE_HOST_MODULES;
  delete env.DSH_HOME;
  delete env.DSH_BRIDGE_CRED_DEMO;
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function makeProfile(t, options = {}) {
  const plugins = options.plugins || [];
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bridge-eco-'));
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
  fs.writeFileSync(
    path.join(profile, 'package.json'),
    JSON.stringify({ name: 'test-profile', private: true, dependencies: deps }, null, 2)
  );
  copyDir(path.join(STUBS, 'dsh-tools'), path.join(nodeModules, '@deepseek-ai', 'dsh-tools'));
  return profile;
}

function makeHostRoot(t, value = 'FROM-HOST') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-bridge-host-'));
  t.after(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });
  const pkgDir = path.join(root, 'node_modules', '@deepseek-ai', 'fake-host');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(
    path.join(pkgDir, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/fake-host', version: '1.0.0', type: 'module', main: 'index.js' }, null, 2)
  );
  fs.writeFileSync(path.join(pkgDir, 'index.js'), `export const hostValue = ${JSON.stringify(value)};\n`);
  return root;
}

function runProbe(profile, extraArgs = [], envExtra = {}) {
  const args = [HOST, 'probe'];
  if (profile !== null) args.push('--profile', profile);
  args.push(...extraArgs);
  return spawnSync(process.execPath, args, {
    encoding: 'utf8',
    timeout: 30000,
    env: cleanEnv(envExtra),
  });
}

function runServe(profile, lines, extraArgs = [], envExtra = {}) {
  const input =
    lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n';
  return spawnSync(process.execPath, [HOST, 'serve', '--profile', profile, ...extraArgs], {
    input,
    encoding: 'utf8',
    timeout: 30000,
    env: cleanEnv(envExtra),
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
      assert.fail(`stdout line is not valid JSON: ${line}\nstderr=${result.stderr}`);
    }
    assert.equal(msg.jsonrpc, '2.0', `line must be JSON-RPC 2.0: ${line}`);
    messages.push(msg);
  }
  return messages;
}

function callTool(profile, name, args, extraArgs = [], envExtra = {}) {
  const result = runServe(
    profile,
    [{ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }],
    extraArgs,
    envExtra
  );
  assert.equal(result.status, 0, `serve exit=${result.status} stderr=${result.stderr}`);
  const messages = parseRpcLines(result);
  const msg = messages.find((item) => item.id === 1);
  assert.ok(msg && msg.result, `missing tools/call response: ${result.stdout}`);
  return msg.result;
}

// ---------------------------------------------------------------------------

test('host 模块解析桥：无 --host-modules → error；CLI / 环境变量 → loaded 且工具可调用', (t) => {
  const host = makeHostRoot(t, 'FROM-HOST');
  const profile = makeProfile(t, { plugins: ['dsh-host-dep'] });

  // 1) 不配置 host modules：找不到宿主包
  const bare = runProbe(profile);
  assert.equal(bare.status, 0, `exit=${bare.status} stderr=${bare.stderr}`);
  const bareReport = parseStdoutJson(bare);
  const bareEntry = bareReport.plugins.find((p) => p.name === 'dsh-host-dep');
  assert.equal(bareEntry.status, 'error');
  assert.ok(
    bareEntry.reason.includes('Cannot find package') || bareEntry.reason.includes('Cannot find module'),
    bareEntry.reason
  );
  assert.ok(Array.isArray(bareReport.hostModules));
  assert.ok(!bareReport.hostModules.includes(path.resolve(host)));

  // 2) CLI --host-modules
  const withCli = runProbe(profile, ['--host-modules', host]);
  assert.equal(withCli.status, 0, `exit=${withCli.status} stderr=${withCli.stderr}`);
  const cliReport = parseStdoutJson(withCli);
  const cliEntry = cliReport.plugins.find((p) => p.name === 'dsh-host-dep');
  assert.equal(cliEntry.status, 'loaded', cliEntry.reason);
  assert.deepEqual(cliEntry.tools, ['host_value']);
  assert.ok(cliReport.hostModules.includes(path.resolve(host)), JSON.stringify(cliReport.hostModules));
  assert.equal(typeof cliEntry.durationMs, 'number');
  assert.equal(typeof cliReport.durationMs, 'number');

  // 工具真的可调用
  const cliCall = callTool(profile, 'host_value', {}, ['--host-modules', host]);
  assert.equal(cliCall.isError, undefined, JSON.stringify(cliCall));
  assert.equal(cliCall.content[0].text, 'host:FROM-HOST');

  // 3) 环境变量 DSH_BRIDGE_HOST_MODULES 同样生效
  const withEnv = runProbe(profile, [], { DSH_BRIDGE_HOST_MODULES: host });
  assert.equal(withEnv.status, 0, `exit=${withEnv.status} stderr=${withEnv.stderr}`);
  const envReport = parseStdoutJson(withEnv);
  const envEntry = envReport.plugins.find((p) => p.name === 'dsh-host-dep');
  assert.equal(envEntry.status, 'loaded', envEntry.reason);
  assert.ok(envReport.hostModules.includes(path.resolve(host)), JSON.stringify(envReport.hostModules));
});

test('host 模块解析桥：插件本地同名依赖优先（不被 host root 覆盖）', (t) => {
  const host = makeHostRoot(t, 'FROM-HOST');
  const profile = makeProfile(t, { plugins: ['dsh-host-conflict-local'] });

  const probe = runProbe(profile, ['--host-modules', host]);
  assert.equal(probe.status, 0, `exit=${probe.status} stderr=${probe.stderr}`);
  const report = parseStdoutJson(probe);
  const entry = report.plugins.find((p) => p.name === 'dsh-host-conflict-local');
  assert.equal(entry.status, 'loaded', entry.reason);
  assert.ok(report.hostModules.includes(path.resolve(host)));

  const call = callTool(profile, 'host_conflict_value', {}, ['--host-modules', host]);
  assert.equal(call.isError, undefined, JSON.stringify(call));
  assert.equal(call.content[0].text, 'host:FROM-LOCAL');
});

test('--auto-stub-services：缺失服务用桩满足，插件加载且工具可调用；关时保持 skipped', (t) => {
  const host = makeHostRoot(t, 'FROM-HOST');
  const profile = makeProfile(t, { plugins: ['dsh-ecosystem', 'dsh-stub-any', 'dsh-needs-llm'] });
  const env = { DSH_BRIDGE_CRED_DEMO: 'CRED-OK' };

  // 开关关：仍按原行为 skipped
  const off = runProbe(profile, ['--host-modules', host], env);
  assert.equal(off.status, 0, `exit=${off.status} stderr=${off.stderr}`);
  const offReport = parseStdoutJson(off);
  const offPlugins = new Map(offReport.plugins.map((p) => [p.name, p]));
  assert.equal(offPlugins.get('dsh-needs-llm').status, 'skipped');
  assert.equal(offPlugins.get('dsh-needs-llm').reason, 'missing_service:llm');
  assert.equal(offPlugins.get('dsh-ecosystem').status, 'skipped');
  assert.ok(offPlugins.get('dsh-ecosystem').reason.startsWith('missing_service:'));
  assert.equal(offPlugins.get('dsh-stub-any').status, 'skipped');

  // 开关开：全部 loaded
  const args = ['--host-modules', host, '--auto-stub-services'];
  const on = runProbe(profile, args, env);
  assert.equal(on.status, 0, `exit=${on.status} stderr=${on.stderr}`);
  const onReport = parseStdoutJson(on);
  const plugins = new Map(onReport.plugins.map((p) => [p.name, p]));

  const ecosystem = plugins.get('dsh-ecosystem');
  assert.equal(ecosystem.status, 'loaded', ecosystem.reason);
  assert.deepEqual(ecosystem.stubbedServices, ['credentials', 'commands', 'llm']);
  assert.deepEqual(ecosystem.tools, ['cred_echo', 'ecosystem_echo']);

  const stubAny = plugins.get('dsh-stub-any');
  assert.equal(stubAny.status, 'loaded', stubAny.reason);
  assert.deepEqual(stubAny.stubbedServices, ['webServer', 'sessions']);
  assert.deepEqual(stubAny.tools, ['stub_ok']);

  const needsLlm = plugins.get('dsh-needs-llm');
  assert.equal(needsLlm.status, 'loaded', needsLlm.reason);
  assert.deepEqual(needsLlm.stubbedServices, ['llm']);
  assert.deepEqual(needsLlm.tools, ['llm_tool']);

  // 工具可调用
  const credCall = callTool(profile, 'cred_echo', { text: 'hi' }, args, env);
  assert.equal(credCall.isError, undefined, JSON.stringify(credCall));
  assert.ok(credCall.content[0].text.includes('CRED-OK'), credCall.content[0].text);
  assert.ok(credCall.content[0].text.includes('hi'), credCall.content[0].text);

  const ecoCall = callTool(profile, 'ecosystem_echo', { text: 'hi' }, args, env);
  assert.equal(ecoCall.isError, undefined, JSON.stringify(ecoCall));
  assert.ok(ecoCall.content[0].text.includes('FROM-HOST'), ecoCall.content[0].text);
  assert.ok(ecoCall.content[0].text.includes('CRED-OK'), ecoCall.content[0].text);

  // 空 text → isError 可读
  const badCall = callTool(profile, 'ecosystem_echo', { text: '   ' }, args, env);
  assert.equal(badCall.isError, true, JSON.stringify(badCall));
  assert.ok(badCall.content[0].text.includes('text must be a non-empty string'), badCall.content[0].text);

  const stubCall = callTool(profile, 'stub_ok', {}, args, env);
  assert.equal(stubCall.isError, undefined, JSON.stringify(stubCall));
  assert.equal(stubCall.content[0].text, 'stub-ok');
});

test('--apply-timeout：超时插件记 error apply_timeout，其它插件不受影响', (t) => {
  const profile = makeProfile(t, { plugins: ['dsh-slow-apply', 'dsh-text-stats'] });
  const started = Date.now();
  const result = runProbe(profile, ['--apply-timeout', '100']);
  const elapsed = Date.now() - started;
  assert.equal(result.status, 0, `exit=${result.status} stderr=${result.stderr}`);
  const report = parseStdoutJson(result);

  const plugins = new Map(report.plugins.map((p) => [p.name, p]));
  const slow = plugins.get('dsh-slow-apply');
  assert.equal(slow.status, 'error');
  assert.equal(slow.reason, 'apply_timeout:100ms');
  assert.equal(typeof slow.durationMs, 'number');
  assert.ok(slow.durationMs >= 80 && slow.durationMs < 1000, `slow durationMs=${slow.durationMs}`);

  const stats = plugins.get('dsh-text-stats');
  assert.equal(stats.status, 'loaded', stats.reason);
  assert.deepEqual(stats.tools, ['text_stats']);

  // 超时后的迟到注册不得进入工具表
  const names = report.tools.map((tool) => tool.name);
  assert.ok(names.includes('text_stats'));
  assert.ok(!names.includes('slow_apply_tool'), JSON.stringify(names));

  // probe 不等 500ms 的迟到 timer（强制退出）
  assert.ok(elapsed < 2000, `probe took ${elapsed}ms`);
  assert.equal(typeof report.durationMs, 'number');
});

test('--quiet-plugin-stderr：屏蔽插件 stderr 并计数；不开时保持原样', (t) => {
  const profile = makeProfile(t, { plugins: ['dsh-noisy', 'dsh-text-stats'] });

  const loud = runProbe(profile);
  assert.equal(loud.status, 0, `exit=${loud.status} stderr=${loud.stderr}`);
  assert.ok(loud.stderr.includes('noisy plugin apply console.log'), loud.stderr);

  const quiet = runProbe(profile, ['--quiet-plugin-stderr']);
  assert.equal(quiet.status, 0, `exit=${quiet.status} stderr=${quiet.stderr}`);
  const report = parseStdoutJson(quiet);
  assert.ok(!quiet.stderr.includes('noisy plugin'), `plugin stderr leaked: ${quiet.stderr}`);
  assert.ok(!quiet.stderr.includes('dsh-text-stats'), `logger stderr leaked: ${quiet.stderr}`);
  assert.equal(typeof report.pluginStderrBytes, 'number');
  assert.ok(report.pluginStderrBytes > 0, `bytes=${report.pluginStderrBytes}`);
  assert.equal(report.plugins.find((p) => p.name === 'dsh-noisy').status, 'loaded');
});

test('dsh-zombie：ref\'d setInterval 不得挂住 probe（快速退出、stdout 为合法 JSON）', (t) => {
  const profile = makeProfile(t, { plugins: ['dsh-zombie', 'dsh-text-stats'] });
  const started = Date.now();
  const result = runProbe(profile);
  const elapsed = Date.now() - started;
  assert.equal(result.error, undefined, `spawn error: ${result.error}`);
  assert.equal(result.status, 0, `exit=${result.status} signal=${result.signal} stderr=${result.stderr}`);
  assert.ok(elapsed < 5000, `probe hung for ${elapsed}ms`);
  const report = parseStdoutJson(result);
  const plugins = new Map(report.plugins.map((p) => [p.name, p]));
  assert.equal(plugins.get('dsh-zombie').status, 'loaded');
  assert.deepEqual(plugins.get('dsh-zombie').tools, ['zombie_tool']);
  assert.equal(plugins.get('dsh-text-stats').status, 'loaded');
});
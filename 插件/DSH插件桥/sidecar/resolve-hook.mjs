// resolve-hook.mjs —— ESM 解析钩子（T-1184）：宿主共享模块兜底解析
//
// 只在默认解析失败（ERR_MODULE_NOT_FOUND / 找不到包）且 specifier 是裸包名时，
// 依次到 host roots 里找 root/<包名>；插件本地依赖（nextResolve 先跑）永远优先。
// 由 compat.mjs 在加载任何插件前用 module.register 注册：
//   module.register('./resolve-hook.mjs', import.meta.url, { data: { roots } })

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolvePackageEntry, resolvePackageSubpathUrl } from './compat.mjs';

let hostRoots = [];

export async function initialize(data) {
  const roots = data && Array.isArray(data.roots) ? data.roots : [];
  hostRoots = roots.filter((item) => typeof item === 'string' && item);
}

function isBareSpecifier(specifier) {
  if (typeof specifier !== 'string' || !specifier) return false;
  if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('#')) return false;
  // 任何带 scheme 的（node: / file: / data: / http: 等）都不是裸包名
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(specifier)) return false;
  return true;
}

function splitBareSpecifier(specifier) {
  const parts = specifier.split('/');
  if (specifier.startsWith('@')) {
    if (parts.length < 2 || !parts[0] || !parts[1]) return null;
    return { pkgName: parts[0] + '/' + parts[1], subpath: parts.slice(2).join('/') };
  }
  if (!parts[0]) return null;
  return { pkgName: parts[0], subpath: parts.slice(1).join('/') };
}

function isNotFoundError(err) {
  if (!err) return false;
  if (err.code === 'ERR_MODULE_NOT_FOUND') return true;
  const message = typeof err.message === 'string' ? err.message : '';
  return message.includes('Cannot find package') || message.includes('Cannot find module');
}

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if (!isNotFoundError(err) || !isBareSpecifier(specifier)) throw err;
    const parsed = splitBareSpecifier(specifier);
    if (!parsed) throw err;
    for (const root of hostRoots) {
      // root 既可以是共享 node_modules 目录（profiles/node_modules），
      // 也可以是含 node_modules 的父目录（如 <tmp>/host）——两种都找。
      const candidates = [
        path.join(root, ...parsed.pkgName.split('/')),
        path.join(root, 'node_modules', ...parsed.pkgName.split('/')),
      ];
      for (const pkgDir of candidates) {
        try {
          if (!parsed.subpath) {
            const entry = resolvePackageEntry(pkgDir);
            if (entry) return { url: pathToFileURL(entry).href, shortCircuit: true };
          } else {
            const url = resolvePackageSubpathUrl(pkgDir, parsed.subpath);
            if (url) return { url, shortCircuit: true };
          }
        } catch {
          // 该候选解析失败，继续下一个
        }
      }
    }
    throw err;
  }
}
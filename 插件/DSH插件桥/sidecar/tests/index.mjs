// 目录入口：让 `node --test 插件/DSH插件桥/sidecar/tests/`（把目录当文件解析的 Node 版本）
// 与 `node --test 插件/DSH插件桥/sidecar/tests/sidecar.test.mjs` 都能跑全部用例。
import './sidecar.test.mjs';
import './ecosystem.test.mjs';
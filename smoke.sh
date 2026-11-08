#!/usr/bin/env bash
# lightplugin 冒烟：跑 _smoke/ 下「预期的通过集」，任一失败即红。
#
# 为什么有这份白名单：_smoke/ 里同时放着
#   1) 正常冒烟（冒烟A/B/C、_lp001_verify、_lpd003_declared）—— 必须全绿；
#   2) 缺陷探针（缺陷探针*.light、_lp002_*.light）—— 故意复现已知缺陷，
#      运行时必然报错。按「目录下全部 .light」来跑会把探针当失败，smoke 永远红。
# 完整回归（74 个插件测试）见 README，不在本脚本范围。
set -uo pipefail
cd "$(dirname "$0")"

# 解释器：Ubuntu runner 只有 python3，Windows/本机可能只有 python。
PY="${PYTHON:-}"
if [ -z "$PY" ]; then
  if command -v python3 >/dev/null 2>&1; then PY=python3
  elif command -v python >/dev/null 2>&1; then PY=python
  else echo "SMOKE FAIL: 找不到 python3/python" >&2; exit 1
  fi
fi

PASS_LIST=(
  _smoke/_lp001_verify.light
  _smoke/_lpd003_declared.light
  _smoke/冒烟A_基础.light
  _smoke/冒烟B_跨域导入.light
  _smoke/冒烟C_状态共享.light
)

fail=0
for f in "${PASS_LIST[@]}"; do
  if [ ! -f "$f" ]; then
    echo "SMOKE FAIL: 缺少 $f" >&2
    fail=1
    continue
  fi
  printf '%-36s ' "$(basename "$f")"
  if "$PY" 运行.py "$f" >/tmp/_lp_smoke.log 2>&1; then
    echo "OK"
  else
    echo "FAIL"
    tail -5 /tmp/_lp_smoke.log
    fail=1
  fi
done

if [ "$fail" -ne 0 ]; then
  echo "SMOKE FAIL" >&2
  exit 1
fi
echo "SMOKE OK (${#PASS_LIST[@]}/${#PASS_LIST[@]}; 缺陷探针按预期失败，不计入)"
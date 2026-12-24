# -*- coding: utf-8 -*-
"""
lightplugin 运行器
==================
在 lightplugin 项目内用「光明」编译器编译并运行 .light 程序。

与 lightharness/运行.py 的区别：插件要能「跨域」导入宿主模块
（`从 工具 导入 造工具定义`、`从 toolcordis 导入 绳装配` 等），
所以搜索路径在「本插件目录 + 项目根」之外，还要带上 lightharness 的 src 与自包含 stdlib。

用法:
    python 运行.py 插件/异步作业轮询/异步作业轮询.light [参数...]
    python 运行.py 插件/异步作业轮询/测试_异步作业轮询.light

路径解析（默认值一律按本文件所在位置推导兄弟仓，跨平台一致，不含盘符绝对路径）:
    LIGHT_MERGE     光明编译器（语言本体）。默认依次尝试兄弟目录
                    ../light、../light-merge，取第一个存在的。
    LIGHTHARNESS    宿主项目。默认兄弟目录 ../lightharness。
    两者都可用同名环境变量显式覆盖（优先级最高）。
    HARNESS_ROOT    工具可见的项目根（安全沙箱根），默认宿主项目路径。
    目录找不到时会打印全部候选路径并提示用环境变量指路，不静默退出。

T-1291 修复（Windows 跑不通插件自测的两个根因）:
  1. 路径优先级：原先 insert(0) 循环后兄弟编译器仓 light-merge 排到了 sys.path 最前，
     生成代码引导/`from HTTP import ...` 会命中 light-merge/stdlib 的精简 HTTP 门面
     （没有 HTTPPost流式 等 /v1 符号）而不是 lightharness/stdlib 的宿主门面。
     现与 lightharness/运行.py 对齐：宿主路径（LIGHTHARNESS/src、stdlib、ROOT）稳居
     light-merge 之前；import cli.light 之后再次重申宿主优先，并向光明 CLI 显式传
     `--stdlib-dir <LIGHTHARNESS/stdlib>`，确保运行期地板 builtins 与 /v1 门面来自宿主。
  2. Windows 临时目录：进程独占短临时目录（优先 LIGHT_TMP、兄弟仓所在盘根的 t 目录、
     再退回系统临时目录），设置 TMP/TEMP/tempfile.tempdir，避免 %TEMP% 路径过长或
     多进程共用 jepa_plugin_selftest 残留导致清场 删除目录 抛系统调用失败；退出时尽力清理。
"""
import atexit
import os
import shutil
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
PLUGINS = os.path.join(ROOT, '插件')
_PARENT = os.path.dirname(ROOT)


def _resolve_sibling(env_key, candidates):
    """解析一个兄弟仓目录，返回 (路径或 None, 试过的候选路径列表)。

    优先级：同名环境变量 > 按候选顺序取第一个存在的目录。
    这里只解析、不 exit —— 让调用方一次列出全部候选路径再给出可读的报错。
    """
    override = os.environ.get(env_key)
    if override:
        return override, [override]
    for p in candidates:
        if os.path.isdir(p):
            return p, list(candidates)
    return None, list(candidates)


_LIGHT_MERGE_CANDIDATES = [
    os.path.join(_PARENT, 'light'),
    os.path.join(_PARENT, 'light-merge'),
]
_LIGHTHARNESS_CANDIDATES = [
    os.path.join(_PARENT, 'lightharness'),
]

LIGHT_MERGE, _LM_TRIED = _resolve_sibling('LIGHT_MERGE', _LIGHT_MERGE_CANDIDATES)
LIGHTHARNESS, _LH_TRIED = _resolve_sibling('LIGHTHARNESS', _LIGHTHARNESS_CANDIDATES)

_missing = []
for _label, _env, _value, _tried in (
        ('光明编译器', 'LIGHT_MERGE', LIGHT_MERGE, _LM_TRIED),
        ('宿主项目', 'LIGHTHARNESS', LIGHTHARNESS, _LH_TRIED)):
    if not _value or not os.path.isdir(_value):
        _missing.append((_label, _env, _tried))
if _missing:
    print('错误: 找不到以下兄弟仓（默认值按本文件所在目录的父目录推导）:')
    for _label, _env, _tried in _missing:
        print('  %s（%s）: 依次试过 %s' % (_label, _env, '、'.join(_tried)))
    print('请把兄弟仓放到上述候选位置，或用环境变量显式指定路径，例如:')
    print('  LIGHT_MERGE=/path/to/light LIGHTHARNESS=/path/to/lightharness '
          'python3 运行.py <入口.light>')
    sys.exit(1)

LH_SRC = os.path.join(LIGHTHARNESS, 'src')
LH_STDLIB = os.path.join(LIGHTHARNESS, 'stdlib')


def _plugin_search_dirs():
    """每个插件的一级目录都要入搜索路径 —— 否则插件之间无法互导
    （例：图片生成 要 `从 异步作业轮询 导入 提交作业`）。"""
    dirs = []
    if os.path.isdir(PLUGINS):
        for name in sorted(os.listdir(PLUGINS)):
            p = os.path.join(PLUGINS, name)
            if os.path.isdir(p) and not name.startswith(('_', '.')):
                dirs.append(p)
    return dirs


def _host_first_paths(entry_dir):
    """宿主优先的路径表（顺序即最终优先级，前者优先）：
    入口目录 → 各插件目录 → 项目根/插件根 → 宿主 src/stdlib → 兄弟编译器仓。"""
    return ([entry_dir] + _plugin_search_dirs() +
            [ROOT, PLUGINS, LH_SRC, LH_STDLIB, LIGHTHARNESS,
             LIGHT_MERGE,
             os.path.join(LIGHT_MERGE, 'src'),
             os.path.join(LIGHT_MERGE, 'antlrparser')])


def _enforce_host_first(entry_dir):
    """把宿主路径按优先级稳居 sys.path 前部（兄弟编译器仓只排其后）。

    insert(0) 循环会把后插入的编译器仓顶到最前（R100 路 B 同类问题）；这里直接
    把有序路径表整体提到最前，保证 `import _light_import_hook` / `from HTTP import ...`
    / `import stdlib` 先命中 lightharness 的宿主实现。
    """
    ordered = [p for p in _host_first_paths(entry_dir) if os.path.isdir(p)]
    for p in reversed(ordered):
        while p in sys.path:
            sys.path.remove(p)
        sys.path.insert(0, p)


def _setup_paths(entry_path):
    """插件目录 + 兄弟插件目录 + 项目根 + 宿主 src/stdlib + 编译器，按宿主优先排序。"""
    entry_dir = os.path.dirname(os.path.abspath(entry_path))
    _enforce_host_first(entry_dir)
    try:
        import _light_import_hook
        # 宿主路径在前（保住 _stdlib_dir 取 search_paths[0] 的既有语义），
        # 插件路径随后；照 lightharness/运行.py 的安装顺序。
        _light_import_hook.install([LH_SRC, LH_STDLIB, ROOT] +
                                   [entry_dir] + _plugin_search_dirs() +
                                   [ROOT, PLUGINS])
    except Exception as exc:  # noqa: BLE001 - 钩子失败不致命，.py 版 stdlib 仍可用
        print('警告: 纯光明导入钩子安装失败: %s' % exc)


def _candidate_temp_bases():
    bases = []
    override = os.environ.get('LIGHT_TMP')
    if override:
        bases.append(override)
    if os.name == 'nt':
        drive = os.path.splitdrive(ROOT)[0]
        if not drive:
            drive = os.environ.get('SystemDrive', 'C:')
        # 优先复用用户为 Windows 短路径准备的 <盘>:\t（如 G:\t），否则盘根 lht
        bases.append(drive + os.sep + 't')
        bases.append(drive + os.sep + 'lht')
    return bases


def _prepare_windows_temp():
    """Windows：为本次运行准备独占的短临时目录并写入 TMP/TEMP/tempfile。

    - 每个进程独立子目录（lhr_<pid>），避免多进程共用固定目录残留互相踩；
    - 目录尽量短（如 G:\\t\\lhr_1234），规避长路径/清场 删除目录 WinError；
    - 退出时 atexit 尽力清理；
    - 非 Windows 或找不到可写短目录时保持系统默认，不影响 POSIX 行为。
    """
    if os.name != 'nt':
        return None
    import tempfile
    for base in _candidate_temp_bases():
        candidate = os.path.join(base, 'lhr_%d' % os.getpid())
        try:
            os.makedirs(candidate, exist_ok=True)
            probe = os.path.join(candidate, '.write_probe')
            with open(probe, 'w', encoding='utf-8') as f:
                f.write('ok')
            os.remove(probe)
        except OSError:
            continue
        os.environ['TMP'] = candidate
        os.environ['TEMP'] = candidate
        tempfile.tempdir = candidate
        atexit.register(shutil.rmtree, candidate, True)
        return candidate
    return None


def main(argv=None):
    argv = list(sys.argv if argv is None else argv)
    if len(argv) < 2 or argv[1] in ('-h', '--help'):
        print(__doc__)
        return 0
    os.environ.setdefault('HARNESS_PY', sys.executable)
    os.environ.setdefault('HARNESS_ROOT', LIGHTHARNESS)
    os.environ.setdefault('LIGHTPLUGIN', ROOT)
    if LIGHT_MERGE:
        os.environ.setdefault('LIGHT_MERGE', LIGHT_MERGE)
    _prepare_windows_temp()
    entry = argv[1]
    if not os.path.isabs(entry):
        entry = os.path.join(ROOT, entry)
    if not os.path.isfile(entry):
        print('错误: 找不到入口文件 %s' % entry)
        return 1
    _setup_paths(entry)
    entry_dir = os.path.dirname(os.path.abspath(entry))
    from cli.light import main as light_main
    # R100 路 B 同类修复：cli.light 被 import 时会把 light-merge 的仓根/src/antlrparser
    # 重新插到 sys.path 最前；这里在 CLI 导入之后重申宿主优先序，防止生成代码的
    # `from HTTP import ...` / `import stdlib` 命中兄弟仓精简门面。
    _enforce_host_first(entry_dir)
    # 显式传 --stdlib-dir：生成代码引导直接用宿主 stdlib（/v1 HTTP 门面 HTTPPost流式
    # 与地板 builtins 均来自 lightharness），不再靠 cwd 相对探测。
    sys.argv = ['light', 'run', '--stdlib-dir', LH_STDLIB, entry] + argv[2:]
    return light_main()


if __name__ == '__main__':
    sys.exit(main())
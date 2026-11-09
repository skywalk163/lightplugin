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
"""
import os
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


def _setup_paths(entry_path):
    """插件目录 + 兄弟插件目录 + 项目根 + 宿主 src/stdlib + 编译器，全部入搜索路径。"""
    entry_dir = os.path.dirname(os.path.abspath(entry_path))
    paths = [entry_dir] + _plugin_search_dirs() + \
        [ROOT, PLUGINS, LH_SRC, LH_STDLIB, LIGHTHARNESS,
         os.path.join(LIGHT_MERGE, 'src'),
         os.path.join(LIGHT_MERGE, 'antlrparser'),
         LIGHT_MERGE]
    for p in paths:
        if os.path.isdir(p) and p not in sys.path:
            sys.path.insert(0, p)
    try:
        import _light_import_hook
        _light_import_hook.install([entry_dir] + _plugin_search_dirs() +
                                   [ROOT, PLUGINS, LH_SRC, LH_STDLIB])
    except Exception as exc:  # noqa: BLE001 - 钩子失败不致命，.py 版 stdlib 仍可用
        print('警告: 纯光明导入钩子安装失败: %s' % exc)


def main(argv=None):
    argv = list(sys.argv if argv is None else argv)
    if len(argv) < 2 or argv[1] in ('-h', '--help'):
        print(__doc__)
        return 0
    os.environ.setdefault('HARNESS_PY', sys.executable)
    os.environ.setdefault('HARNESS_ROOT', LIGHTHARNESS)
    entry = argv[1]
    if not os.path.isabs(entry):
        entry = os.path.join(ROOT, entry)
    if not os.path.isfile(entry):
        print('错误: 找不到入口文件 %s' % entry)
        return 1
    _setup_paths(entry)
    from cli.light import main as light_main
    sys.argv = ['light', 'run', entry] + argv[2:]
    return light_main()


if __name__ == '__main__':
    sys.exit(main())

# -*- coding: utf-8 -*-
"""标准 HMAC-SHA256 桥接（供 codearts转发器 签名用）。

为什么存在
----------
华为云 SDK-HMAC-SHA256 签名的最后一步 HMAC 必须是**真 HMAC-SHA256**
（RFC 2104 / RFC 4231，openssl dgst -sha256 -hmac 一致）。但本仓运行时
《哈希》标准库被解析到 light/stdlib/哈希.light，其 HMAC_SHA256 走 runtime
内建 _hmac_sha256，而后者算的是 hashlib.pbkdf2_hmac('sha256', 文本, 密钥, 1)
（消息尾部含 NUL），**不是 HMAC**（见 light/stdlib/_t5b_runtime.py:62）。
用它签名 => 服务端重算 canonical 后 HMAC 不匹配 => 必 401。

本模块用 CPython 标准库 hmac/hashlib 提供真 HMAC-SHA256。命名避开保留字
「真」（L-120：import 标识符若以保留字开头会被 lexer 切名，如 真HMAC =>
「真」+「HMAC」，编译报「真是保留关键字不能作语句开头」），故函数名用
标准HMAC_SHA256（「标准」非保留字）。转发器只依赖这一个真值，其余 SHA256
走标准《哈希》模块（已验证与 Python hashlib 一致）。

同目录会被 lightplugin 运行器（运行.py:90 entry_dir 入 sys.path）直接搜到。
不改 src/、不改 stdlib/ 任何现有文件。
"""
import hashlib
import hmac as _hmac


def 标准HMAC_SHA256(密钥, 文本, 编码='utf-8'):
    """真 HMAC-SHA256：hmac.new(密钥, 文本, sha256).hexdigest()，小写十六进制。"""
    return _hmac.new(
        密钥.encode(编码), 文本.encode(编码), hashlib.sha256
    ).hexdigest()

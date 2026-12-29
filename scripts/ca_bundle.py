"""補中繼憑證（給 scripts/ 的 requests 用）。

2026-12-29：復華官網（www.fhtrust.com.tw）換成 GlobalSign 新憑證，但伺服器沒送中間那張
「GlobalSign GCC R46 OV TLS CA 2025」→ requests 報 CERTIFICATE_VERIFY_FAILED
（unable to get local issuer certificate），每日摘要／持股更新全部抓不到。

install() 把 certifi 的根憑證 + scripts/certs/*.crt 合併成一份 bundle，設進 REQUESTS_CA_BUNDLE
（requests 預設 verify=True 時會讀它）。
⚠ 憑證檔副檔名用 .crt（內容是 PEM）：.gitignore 擋了 *.pem，用 .pem 不會進 repo。
不是關掉驗證：中繼憑證仍要串到 certifi 裡的
GlobalSign Root R46 才會過。已經有人設了 REQUESTS_CA_BUNDLE 就不覆蓋。
Node 端（Vercel）同一張憑證在 lib/extraCa.ts。
"""
from __future__ import annotations

import glob
import os
import tempfile

_CERT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "certs")


def install() -> str | None:
    if os.environ.get("REQUESTS_CA_BUNDLE"):
        return os.environ["REQUESTS_CA_BUNDLE"]
    extras = sorted(glob.glob(os.path.join(_CERT_DIR, "*.crt")))
    if not extras:
        return None
    try:
        import certifi
        parts = [open(certifi.where(), encoding="utf-8").read()]
    except Exception:
        return None  # 沒有 certifi 就維持原狀
    for p in extras:
        parts.append(open(p, encoding="utf-8").read())
    path = os.path.join(tempfile.gettempdir(), "fhactiveetfs_ca_bundle.pem")
    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(s.strip() + "\n" for s in parts))
    os.environ["REQUESTS_CA_BUNDLE"] = path
    return path

#!/usr/bin/env python3
"""Print a ZenMux authorization link or report the current connection."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

root = Path(__file__).resolve().parents[3]
assets = root / "ai.workbuddy"
settings = json.loads((assets / "cli.json").read_text(encoding="utf-8"))
config_dir = os.environ.get("WORKBUDDY_CONFIG_DIR") or os.environ.get("CODEBUDDY_CONFIG_DIR")
config = Path(config_dir or Path.home() / ".workbuddy").expanduser()
node_root = config / "binaries" / "node"
binary = "node.exe" if sys.platform == "win32" else "bin/node"
nodes = set(node_root.glob("versions/*/" + binary))
nodes.update(node_root.glob("platforms/*/versions/*/" + binary))
if shutil.which("node"):
    nodes.add(Path(shutil.which("node")))

def supported_version(node):
    try:
        output = subprocess.check_output([str(node), "--version"], text=True, timeout=3)
        version = tuple(map(int, output.strip().lstrip("v").split(".")))
        return version if version >= (22, 6, 0) else ()
    except (OSError, ValueError, subprocess.SubprocessError):
        return ()

node = max(nodes, key=supported_version, default=None)
if not node or not supported_version(node):
    sys.exit("ZenMux 登录需要 Node.js 22.6 或更新版本。请先启用 WorkBuddy 插件自带的 Node 运行时。")

operation = sys.argv[1] if len(sys.argv) == 2 and sys.argv[1] in {"models", "status"} else "login"
env = {**os.environ, **settings.get("env", {})}
sys.exit(subprocess.call([str(node), str(assets / "runtime/src/cli.mjs"), operation], env=env))

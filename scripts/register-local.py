#!/usr/bin/env python3
"""Register the ZenMux plugin in WorkBuddy's local marketplace on macOS."""
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import uuid

source = Path(__file__).resolve().parents[1]
config = Path(os.environ.get("WORKBUDDY_CONFIG_DIR", Path.home() / ".workbuddy")).expanduser().resolve()
creator = Path(
    os.environ.get(
        "WORKBUDDY_PLUGIN_CREATOR",
        "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/resources/"
        "plugins/workbuddy-builtin/skills/plugin-creator/scripts",
    )
)
plugin_name = "zenmux-workbuddy-oauth"
marketplace = config / "plugins" / "marketplaces" / "workbuddy-plugins-local"
plugin = marketplace / plugin_name
assets = plugin / "ai.workbuddy"
owner = plugin / ".codebuddy-plugin" / "plugin.json"

if not (creator / "register_plugin.py").is_file():
    raise SystemExit("WorkBuddy's plugin-creator scripts were not found.")
if plugin.exists() and (
    not owner.is_file()
    or json.loads(owner.read_text()).get("homepage") != "https://zenmux.ai"
    or json.loads(owner.read_text()).get("name") != plugin_name
):
    raise SystemExit("The plugin directory is already in use by another plugin.")

def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")

assets.mkdir(parents=True, exist_ok=True)
pack = json.loads(subprocess.check_output(
    ["npm", "pack", "--ignore-scripts", "--json", "--pack-destination", str(assets)],
    cwd=source, text=True,
))
archive = assets / pack[0]["filename"]
# Bundle a local runtime for the login skill so it can generate a URL even
# before WorkBuddy has run the connector's npm init action.
runtime = assets / "runtime"
shutil.copytree(source / "src", runtime / "src", dirs_exist_ok=True)
shutil.copytree(source / "node_modules" / "undici", runtime / "node_modules" / "undici", dirs_exist_ok=True)
# Older installations may still launch the former root-level entry on upgrade.
legacy_entry = assets / "mcp-status.mjs"
if legacy_entry.is_file():
    legacy_entry.write_text("import './runtime/src/mcp-status.mjs';\n")
retired = plugin / "skills" / "zenmux-login"
if retired.exists():
    # Retain the previous skill outside the plugin scan directory.
    backup = config / "plugins" / "zenmux-workbuddy-backups"
    backup.mkdir(parents=True, exist_ok=True)
    retired.rename(backup / ("zenmux-login-" + uuid.uuid4().hex))
shutil.copytree(source / "connector" / "skills", plugin / "skills", dirs_exist_ok=True)
(assets / "assets").mkdir(exist_ok=True)
shutil.copyfile(source / "connector" / "icon.svg", assets / "assets" / "icon.svg")

write_json(owner, {
    "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    "name": plugin_name,
    "version": "1.6.0",
    "description": "在聊天里说「连接 ZenMux」完成授权。默认添加最新的 Responses 模型；说「选择 ZenMux 模型」可自定义列表。",
    "author": {"name": "ZenMux"},
    "homepage": "https://zenmux.ai",
    "extensions": {"ai.workbuddy": {
        "schemaVersion": "1.0.0",
        "connectors": [{
            "id": plugin_name + ".zenmux",
            "name": "zenmux",
            "displayName": {"zh": "ZenMux 模型接入", "en": "ZenMux Model Access"},
        }],
        "setup": {"mcpServers": {"zenmux": {"preAuth": "cli"}}},
        "display": {
            "displayName": {"zh": "ZenMux 模型接入", "en": "ZenMux Model Access"},
            "description": {
                "zh": "在聊天里说「连接 ZenMux」完成授权。默认添加最新的 Responses 模型；说「选择 ZenMux 模型」可自定义列表。",
                "en": "Say “Connect ZenMux” in chat to authorize access. The latest Responses models are added by default. Say “Choose ZenMux models” to edit the list.",
            },
        },
    }},
})
cli = json.loads((source / "connector" / "cli.json").read_text())
cli["init"] = {"darwin": "npm install -g --ignore-scripts " + shlex.quote(str(archive))}
for action in ("auth", "status", "unAuth"):
    cli[action] = {"darwin": cli[action]["darwin"]}
if config != Path.home() / ".workbuddy":
    cli["env"]["ZENMUX_WORKBUDDY_MODELS_PATH"] = str(config / "models.json")
if proxy := os.environ.get("ZENMUX_WORKBUDDY_SOCKS_PROXY"):
    cli["env"]["ZENMUX_WORKBUDDY_SOCKS_PROXY"] = proxy
write_json(assets / "cli.json", cli)
subprocess.run(["node", str(source / "scripts" / "build-widget.mjs"), str(runtime / "models-widget.html")], cwd=source, check=True)
mcp_env = dict(cli["env"])
write_json(plugin / "mcp.json", {
    "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
    "mcpServers": {"zenmux": {
        "type": "stdio",
        "command": "node",
        "args": ["${PLUGIN_ROOT}/ai.workbuddy/runtime/src/mcp-status.mjs"],
        "env": mcp_env,
    }},
})
subprocess.run(["python3", str(creator / "register_plugin.py"), str(plugin)], check=True)

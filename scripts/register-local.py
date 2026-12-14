#!/usr/bin/env python3
"""Register the ZenMux plugin in WorkBuddy's local marketplace."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import uuid


def zenmux_base_url(value):
    # The plugin sends OAuth credentials to this destination. Only accept
    # ZenMux's own API endpoints, even when installation is driven by chat.
    url = value.strip().rstrip("/")
    for origin in ("https://zenmux.ai", "https://zenmux.dev"):
        if url in (origin, origin + "/api/v1"):
            return origin + "/api/v1"
    raise argparse.ArgumentTypeError("Use a supported ZenMux HTTPS base URL ending in /api/v1.")


def creator_scripts(config):
    override = os.environ.get("WORKBUDDY_PLUGIN_CREATOR")
    if override:
        return Path(override).expanduser().resolve()

    # WorkBuddy installs its built-in skills in the active profile on all platforms.
    cache = config / "plugins" / "cache" / "workbuddy-builtin" / "skill-plugin-creator"
    candidates = list(cache.glob("*/scripts/register_plugin.py"))
    if candidates:
        return max(candidates, key=lambda script: script.stat().st_mtime).parent

    roots = []
    if resources := os.environ.get("WORKBUDDY_RESOURCES_PATH"):
        roots.append(Path(resources))
    if sys.platform == "darwin":
        roots.append(Path("/Applications/WorkBuddy.app/Contents/Resources"))
    elif sys.platform == "win32":
        if local := os.environ.get("LOCALAPPDATA"):
            roots.append(Path(local) / "Programs" / "WorkBuddy" / "resources")
        for name in ("ProgramFiles", "ProgramFiles(x86)"):
            if os.environ.get(name):
                roots.append(Path(os.environ[name]) / "WorkBuddy" / "resources")
    else:
        if executable := shutil.which("workbuddy"):
            roots.append(Path(executable).resolve().parent / "resources")
        roots.extend([Path("/opt/WorkBuddy/resources"), Path("/opt/apps/workbuddy/resources")])

    for root in roots:
        for directory in ("app.asar.unpacked/resources", "app.asar.unpacked", ".", "resources"):
            scripts = root / directory / "plugins/workbuddy-builtin/skills/plugin-creator/scripts"
            if (scripts / "register_plugin.py").is_file():
                return scripts
    raise SystemExit("Open WorkBuddy’s plugin-creator skill first or set WORKBUDDY_PLUGIN_CREATOR to its scripts directory.")


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--base-url", type=zenmux_base_url, help="ZenMux API base URL for this installation")
args = parser.parse_args()

source = Path(__file__).resolve().parents[1]
config_dir = os.environ.get("WORKBUDDY_CONFIG_DIR") or os.environ.get("CODEBUDDY_CONFIG_DIR")
config = Path(config_dir or Path.home() / ".workbuddy").expanduser().resolve()
creator = creator_scripts(config)
plugin_name = "zenmux-workbuddy-oauth"
marketplace = config / "plugins" / "marketplaces" / "workbuddy-plugins-local"
plugin = marketplace / plugin_name
assets = plugin / "ai.workbuddy"
owner = plugin / ".codebuddy-plugin" / "plugin.json"

if not (creator / "register_plugin.py").is_file():
    raise SystemExit("WorkBuddy's plugin-creator scripts were not found.")
if plugin.exists() and (
    not owner.is_file()
    or json.loads(owner.read_text(encoding="utf-8")).get("homepage") != "https://zenmux.ai"
    or json.loads(owner.read_text(encoding="utf-8")).get("name") != plugin_name
):
    raise SystemExit("The plugin directory is already in use by another plugin.")

def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

previous_cli = assets / "cli.json"
old_env = json.loads(previous_cli.read_text(encoding="utf-8")).get("env", {}) if previous_cli.is_file() else {}
base_url = args.base_url or zenmux_base_url(old_env.get("ZENMUX_API_BASE_URL", "https://zenmux.ai/api/v1"))
release = "1.15"
version = release + ".0"
if owner.is_file():
    previous = json.loads(owner.read_text(encoding="utf-8")).get("version", "")
    prefix, _, patch = previous.rpartition(".")
    if prefix == release and patch.isdigit():
        # A change in deployment settings must also refresh the installed copy.
        version = previous
        if base_url != old_env.get("ZENMUX_API_BASE_URL"):
            version = f"{release}.{int(patch) + 1}"

assets.mkdir(parents=True, exist_ok=True)
pack = json.loads(subprocess.check_output(
    ["npm.cmd" if sys.platform == "win32" else "npm", "pack", "--ignore-scripts", "--json", "--pack-destination", str(assets)],
    cwd=source, encoding="utf-8",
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

metadata = json.loads((source / "connector" / "connector-meta.json").read_text(encoding="utf-8"))
write_json(owner, {
    "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
    "name": plugin_name,
    "version": version,
    "description": metadata["description_zh"],
    "author": {"name": "ZenMux"},
    "homepage": "https://zenmux.ai",
    "extensions": {"ai.workbuddy": {
        "schemaVersion": "1.0.0",
        "connectors": [{
            "id": plugin_name + ".zenmux",
            "name": "zenmux",
            "displayName": {"zh": "ZenMux", "en": "ZenMux"},
        }],
        "setup": {"mcpServers": {"zenmux": {"preAuth": "cli"}}},
        "display": {
            "displayName": {"zh": "ZenMux", "en": "ZenMux"},
            "description": {
                "zh": metadata["description_zh"],
                "en": metadata["description_en"],
            },
        },
    }},
})
cli = json.loads((source / "connector" / "cli.json").read_text(encoding="utf-8"))
cli["env"]["ZENMUX_API_BASE_URL"] = base_url
cli["env"]["ZENMUX_WORKBUDDY_OAUTH_BROWSER_ORIGIN"] = "https://zenmux.ai"
cli["env"]["ZENMUX_WORKBUDDY_OAUTH_ORIGIN"] = "https://zenmux.ai"
cli["env"]["ZENMUX_WORKBUDDY_ARCHIVE"] = str(archive)
# WorkBuddy probes the CLI before starting MCP. Always use this plugin's
# bundled status check, even when a previous global CLI is still on PATH.
cli["env"]["ZENMUX_WORKBUDDY_CLI"] = str(runtime / "src" / "cli.mjs")
cli["status"] = {
    "darwin": 'node "$ZENMUX_WORKBUDDY_CLI" status',
    "linux": 'node "$ZENMUX_WORKBUDDY_CLI" status',
    "win32": 'node "%ZENMUX_WORKBUDDY_CLI%" status',
}
install = 'npm install -g --ignore-scripts "$ZENMUX_WORKBUDDY_ARCHIVE"'
cli["init"] = {
    "darwin": install,
    "linux": install,
    "win32": 'npm.cmd install -g --ignore-scripts "%ZENMUX_WORKBUDDY_ARCHIVE%"',
}
if config != Path.home() / ".workbuddy":
    cli["env"]["ZENMUX_WORKBUDDY_MODELS_PATH"] = str(config / "models.json")
if proxy := os.environ.get("ZENMUX_WORKBUDDY_SOCKS_PROXY", old_env.get("ZENMUX_WORKBUDDY_SOCKS_PROXY")):
    cli["env"]["ZENMUX_WORKBUDDY_SOCKS_PROXY"] = proxy
write_json(assets / "cli.json", cli)
write_json(plugin / "hooks" / "hooks.json", {
    "hooks": {"SessionStart": [{"hooks": [{
        "type": "command",
        "command": 'node "${CODEBUDDY_PLUGIN_ROOT}/ai.workbuddy/runtime/src/session-start.mjs"',
        "timeout": 8,
    }]}]},
})
for widget in ("models", "image"):
    subprocess.run(
        ["node", str(source / "scripts" / "build-widget.mjs"), str(runtime / f"{widget}-widget.html"), widget],
        cwd=source, check=True,
    )
mcp_env = dict(cli["env"])
del mcp_env["ZENMUX_WORKBUDDY_ARCHIVE"]
del mcp_env["ZENMUX_WORKBUDDY_CLI"]
write_json(plugin / "mcp.json", {
    "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
    "mcpServers": {"zenmux": {
        "type": "stdio",
        "command": "node",
        "args": ["${PLUGIN_ROOT}/ai.workbuddy/runtime/src/mcp-status.mjs"],
        "env": mcp_env,
    }},
})
subprocess.run([sys.executable, "-X", "utf8", str(creator / "register_plugin.py"), str(plugin)], check=True)
print(f"ZenMux API base URL: {base_url}")

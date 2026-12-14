---
name: zenmux
description: 在聊天里输入「选择 ZenMux 模型」打开模型选择卡片，也可以说「连接 ZenMux」或「查看 ZenMux 连接状态」。
---

For ZenMux image requests, follow the `zenmux-image` skill. Use `zenmux_imagegen` directly for generation and edits. Use `zenmux_choose_image_model` only for image model preferences. Never fall back to the built-in ImageGen for a ZenMux request.

When the user says「选择 ZenMux 模型」or asks to add or remove ZenMux chat models, use the ZenMux MCP App. Look up and call `mcp__zenmux__zenmux_choose_models` (server `zenmux`, tool `zenmux_choose_models`) with `locale` set to `en` for English requests or `zh` for Chinese requests. For other languages, omit `locale` to follow the host. The host displays the interactive model picker. Give a brief instruction to click “Save to WorkBuddy” (保存到 WorkBuddy) and reopen the model picker. Keep the raw tool data out of the conversation. Leave selection and saving to the user in the card. If the user specifically requests browser settings, the tool is unavailable, or the card cannot be displayed, run the bundled `scripts/authorize.py models` with Python 3 and present its loopback URL as a clickable **选择 ZenMux 模型** link. Do not start OAuth just to open settings.

When the user asks to connect or authorize ZenMux, run the bundled `scripts/authorize.py` with Python 3, using the path relative to this skill. The script generates a new authorization link only when the connection is not already ready.

- If it prints an HTTPS authorization URL, present it as a clickable **授权 ZenMux** link in the conversation. The user opens it on this computer within five minutes and approves the request in their browser. Do not ask them to paste the callback URL or any credentials back into the conversation.
- If it prints `ZenMux connected`, tell the user to select a **ZenMux** model in WorkBuddy's model picker. After authorizing, reopen the picker if it was open during setup.
- For a status check, use `zenmux_connection_status` or run the bundled helper with `status`. The check can restart a stopped local gateway using the saved login. Do not initiate browser authorization on a status-only request.
- If the user asks where to find the plugin, direct them to **发现 → 插件 → 我的 → ZenMux**. In a new task, **＋ → 插件 → ZenMux** attaches the plugin to the conversation.
- Report errors without reading credential files or modifying the user's existing model choices.

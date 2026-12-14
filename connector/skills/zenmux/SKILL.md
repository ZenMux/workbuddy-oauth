---
name: zenmux
description: Connect the ZenMux account to WorkBuddy models, open ZenMux authorization, and check the connection. Use for 连接 ZenMux, 授权 ZenMux, connect ZenMux, or 选择 ZenMux 模型.
---

When the user says「选择 ZenMux 模型」or asks to add or remove ZenMux models, call the `zenmux_choose_models` tool. Leave selection and saving to the user in the card. If the tool is unavailable or the card cannot be displayed, run the bundled `scripts/authorize.py models` with Python 3 and present its loopback URL as a clickable **选择 ZenMux 模型** link. Do not start OAuth just to open settings.

When the user asks to connect or authorize ZenMux, run the bundled `scripts/authorize.py` with Python 3, using the path relative to this skill. The script generates a new authorization link only when the connection is not already ready.

- If it prints an HTTPS authorization URL, present it as a clickable **授权 ZenMux** link in the conversation. The user opens it on this Mac within five minutes and approves the request in their browser. Do not ask them to paste the callback URL or any credentials back into the conversation.
- If it prints `ZenMux connected`, tell the user to select a **ZenMux** model in WorkBuddy's model picker. After authorizing, reopen the picker if it was open during setup.
- For a status-only request, use the `zenmux_connection_status` tool if already available or run the bundled helper with `status`. Do not initiate login on a status-only request.
- If the user asks where to find the plugin, direct them to **发现 → 插件 → 我的 → ZenMux 模型接入**. In a new task, **＋ → 插件 → ZenMux 模型接入** attaches the plugin to the conversation.
- Report errors without reading credential files or modifying the user's existing model choices.

---
name: zenmux-login
description: Open the ZenMux OAuth login flow for WorkBuddy model access. Use when the user says 登录 ZenMux, ZenMux login, or 连接 ZenMux 模型.
---

When the user asks to sign in to ZenMux, run the bundled `scripts/login.py` with Python 3, using the path relative to this skill. Do not implement a separate OAuth flow or ask the user to enter an API key.

- If it prints a ZenMux authorization URL, present it as a clickable **登录 ZenMux** link. Ask the user to open it on this computer within five minutes. Leave the browser consent step to the user. Do not ask the user to paste the callback URL.
- If it prints `ZenMux connected`, tell the user to select **ZenMux · GPT-5** in WorkBuddy's conversation model selector. If the picker was open during authorization, reopen it.
- On error, report the error and stop. Do not retry repeatedly, change the user's current model, or inspect credential files.

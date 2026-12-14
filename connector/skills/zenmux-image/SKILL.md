---
name: zenmux-image
description: ZenMux ImageGen。用户说「用 ZenMux 画一只纸船」时直接生成图片，也可改图、对比模型或「选择 ZenMux 绘图模型」。Generate and edit images with ZenMux in chat.
---

Use the ZenMux MCP server (`zenmux`). Match the user's language with `locale` (`zh` or `en`).

- **Draw or edit.** When the user asks ZenMux to create an image, call `mcp__zenmux__zenmux_imagegen` directly with the requested `prompt`. If they only say “用 ZenMux 画图” with no subject or context, ask what to draw. Do not open a card, ask about models, or require extra settings for a described image.
- **Reference.** For an edit, pass `images` containing one absolute local path to the image the user supplied or explicitly selected, including a previous result. If unavailable, ask them to attach the file. Do not send unrelated files.
- **Model.** Omit `model` by default. Use an exact ID for a one-off request. To resolve a name or answer a capabilities question, use `list_models: true` without submitting a prompt. Use `models` only for an explicit comparison. Generate one image unless the user requests more. Respect model capabilities and any spending limit.
- **Deliver.** On success or partial success, use `present_files` once with `files` set to the returned absolute image paths. If unavailable, embed each image in Markdown with its absolute local path. Briefly report any failed models. Keep internal data and credentials out of chat.
- **Pending.** When a task is pending, continue calling only `mcp__zenmux__zenmux_image_status` with the returned `task_id` until it finishes. Never resubmit a paid request automatically, switch to WorkBuddy ImageGen, or fall back to another provider.
- **Preferences.** Only for “选择 ZenMux 绘图模型” or an explicit request to set the default, call `mcp__zenmux__zenmux_choose_image_model`. The user saves the default or resumes automatic selection there. Leave chat models unchanged.
- **Sign-in.** If authorization is missing, ask the user to send “连接 ZenMux” or “Connect ZenMux” in the same plugin. Never ask for credentials.

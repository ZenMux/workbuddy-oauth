---
name: zenmux-image
description: 用 ZenMux 画图、上传参考图改图、比较多个绘图模型或设置默认绘图模型。Use for ZenMux Image Studio, image generation, edits, and model comparisons.
---

Use the ZenMux MCP connector. For an image request, look up and call `mcp__zenmux__zenmux_image_studio` (server `zenmux`, tool `zenmux_image_studio`). Set `locale` to `zh` or `en` to match the request. Omit it for other languages. Pass the user's image description in `prompt` when given. If the user specified an exact model slug, include `modelId`. For an empty studio, omit the prompt.

The card is the control surface. Tell the user they can choose an image model, add a reference, or compare models, then click **生成图片** / **Generate**. The user submits the generation from the card. Keep image bytes, credentials, and internal tool data out of the conversation. Never submit, repeat or simulate a generation on behalf of the card.

- To change the default image model, have the user choose a model in the card and click **设为默认** / **Set as default**. The chat model stays selected.
- If the connector reports that login is required, ask the user to send **连接 ZenMux** or **Connect ZenMux** in the same plugin, then reopen the card after browser authorization.
- If the studio tool is missing after a plugin update, advise reopening WorkBuddy and starting a new task with **＋ → 插件 → ZenMux**. If a card expired, open a fresh one with the same prompt.

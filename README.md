# ZenMux

在 [WorkBuddy](https://www.workbuddy.cn/) 桌面端登录 [ZenMux](https://zenmux.ai)，选择对话模型，直接在聊天里生成和编辑图片。两项功能共用同一个账号，无需手动填写 API Key。

Use your ZenMux account in WorkBuddy to choose chat models and generate or edit images. One browser sign-in connects both features.

[中文使用指南](#中文使用指南) · [English](#install-from-workbuddy) · [安装命令 / Installer](#installation-steps-for-workbuddy)

| 快速跳转 | Quick links |
| --- | --- |
| [连接账号](#连接账号) · [切换对话模型](#切换对话模型) · [绘图与改图](#在聊天里用-zenmux-imagegen) · [排错](#更新重连和排错) | [Sign in](#connect-your-account) · [Chat models](#choose-chat-models) · [ImageGen](#generate-and-edit-images-in-chat) · [Troubleshooting](#update-reconnect-and-troubleshoot) |

## 中文使用指南

### 安装插件

在 WorkBuddy 中点击 **新建任务**，用当前可用的对话模型发送下面这句话。

```text
请按 https://github.com/ZenMux/workbuddy-oauth 的 README 安装并启用 ZenMux 插件，保留现有模型，浏览器授权由我完成。
```

WorkBuddy 会按[安装步骤](#installation-steps-for-workbuddy)从源码构建并注册插件。需要 Git、Node.js 22.6 或更高版本、npm、Python 3.9 或更高版本，以及 WorkBuddy 自带的 `plugin-creator`。无需单独安装 ZenMux CLI。

<details>
<summary>可选设置 · 安装时指定 Base URL</summary>

默认地址是 `https://zenmux.ai/api/v1`。如果 ZenMux 为你提供了其他接入地址，用下面的提示词替代上面的安装提示词。把 `<BASE_URL>` 换成以 `/api/v1` 结尾的完整 HTTPS 地址。

```text
请按 https://github.com/ZenMux/workbuddy-oauth 的 README 安装或更新 ZenMux，注册时传入 --base-url "<BASE_URL>"。保留现有模型，浏览器授权由我完成。
```

安装脚本只接受受支持的 ZenMux 地址。模型目录、推理请求和 OAuth 令牌的换取与刷新使用所选 API 主机。浏览器授权页和完成页始终使用 `zenmux.ai`。升级时省略该参数会沿用原设置。改地址后，等 WorkBuddy 加载新版本，再发送 `连接 ZenMux`。

</details>

### 连接账号

1. 打开 **发现 → 我的 → 插件 → 我创建的**，确认 **ZenMux** 已启用。
2. 新建任务，点击输入框左下角的 **＋ → 插件 → ZenMux**。看到 ZenMux 标签后，发送 `连接 ZenMux`。
3. 点击回复里的 **授权 ZenMux**，在同一台电脑上用浏览器完成授权。链接有效期为 5 分钟。已连接时会直接返回连接状态。

<details>
<summary>截图 · 在输入框里选择 ZenMux</summary>

![WorkBuddy 加号菜单中的插件和 ZenMux 入口](https://cdn.marmot-cloud.com/storage/zenmux/2026/12/14/K0kVqUd/workbuddy-zenmux-menu.jpg)

</details>

**「＋ → 技能」搜不到 ZenMux？** 在 WorkBuddy 5.13.1 中，本地插件市场安装的插件技能归入连接器，独立技能菜单会过滤这类条目。通过 **＋ → 插件** 选择 ZenMux 即可，无需重复安装技能。

### 切换对话模型

首次登录会自动添加最多 **3 个最新发布、支持 OpenAI Responses 的文本模型**。点击输入框右下角的模型名，在 **自定义模型** 中选择以 `ZenMux ·` 开头的模型。发送 `只回复 OK` 可以验证真实调用。

要更改列表，在带有 ZenMux 标签的对话里发送 `选择 ZenMux 模型`。按名称或 ID 搜索，最多勾选 **12 个**，点击 **保存到 WorkBuddy**。看到已保存的数量后，重新打开输入框的模型选择器即可切换。

<details>
<summary>截图 · 搜索模型、检查已选列表并保存</summary>

![ZenMux 模型设置中的搜索、已选和保存到 WorkBuddy](https://cdn.marmot-cloud.com/storage/zenmux/2026/12/14/TR7I88N/workbuddy-choose-models.jpg)

</details>

- 要恢复自动选择，点击 **恢复默认（最新 3 个）** 并保存。下次同步时会根据模型目录更新列表。
- 如果只想保留手动配置，取消全部勾选后保存。插件会移除自己管理的对话模型，保留手动添加的模型和登录状态。
- 如果卡片打不开，发送 `打开浏览器版模型设置`，用回复里的本机链接选模。

对话请求带有 `X-Title: workbuddy`。当 WorkBuddy 提供 `X-Conversation-ID` 时，本机网关会把它的值写入 `x-zenmux-session-id`，供 ZenMux 关联同一对话中的请求。

### 在聊天里用 ZenMux ImageGen

选中 **＋ → 插件 → ZenMux** 后，直接描述画面即可。生成和编辑都在对话中完成。只有设置默认图片模型时才会打开选模卡片，切换图片模型不会改变当前对话模型。

| 想做什么 | 发送给 WorkBuddy |
| --- | --- |
| 画一张图 | `画一座月光下的红色灯塔，深蓝海浪，剪纸风` |
| 编辑上一张图 | `用 ZenMux 把上一张图改成日出，保持构图` |
| 查看可用模型 | `列出 ZenMux 支持改图的模型，先不生成` |
| 设置默认图片模型 | `选择 ZenMux 绘图模型` |
| 只在本次指定模型 | `这次用 ZenMux 的 openai/gpt-image-2 画一只橙色纸船` |
| 对比模型 | `用 ZenMux 的 openai/gpt-image-2 和 google/gemini-2.5-flash-image 各画一张雪山日出` |

**本次指定的模型优先**，其次是已保存的默认图片模型。未设置默认值时，插件选择最新可用的模型。要恢复自动选择，发送 `选择 ZenMux 绘图模型`，勾选 **自动使用最新的文生图模型** 并保存。示例中的模型 ID 可替换为当前列表里的其他模型。

**改图时**，请选择支持图片编辑的模型，附上 1 张不超过 8 MiB 的本机 PNG、JPEG 或 WebP 图片，也可以直接指定上一张生成结果。每个模型默认生成 1 张，一次最多对比 3 个模型，合计最多 4 张。可用尺寸、比例和质量取决于所选模型。

**原图**默认保存在用户主目录下的 `Pictures/ZenMux/`，也可以在 WorkBuddy 对话里查看。执行记录中的 `zenmux imagegen` 表示调用了 ZenMux 工具。生图请求按 ZenMux 模型的费率和用量计费，对话本身按当前聊天模型计费。查模型或设置默认模型不会生成图片。

### 更新、重连和排错

升级时，在新任务里发送 `按 https://github.com/ZenMux/workbuddy-oauth 的最新 README 更新本机 ZenMux 插件，保留我的模型和接入地址`。注册完成后，在 **我的 → 插件 → ZenMux** 确认版本。若还显示旧工具，先等正在运行的任务完成，再完全退出并重新打开 WorkBuddy，新建任务后重新选中插件。

| 遇到的问题 | 处理方法 |
| --- | --- |
| 安装成功但没有模型 | 注册和授权是两步。用已有的聊天模型发送 `查看 ZenMux 连接状态`。未连接时发送 `连接 ZenMux`，完成授权后重新打开模型选择器。 |
| 供应商列表搜不到 ZenMux | 插件把模型写入 **自定义模型**。直接在对话的模型选择器中找 `ZenMux ·`。 |
| 出现 `127.0.0.1` 或重启电脑后连接失败 | 请保留本机网关地址。先发送 `查看 ZenMux 连接状态` 触发检查。如果当前模型不可用，先切换到其他可用模型。需要重新授权时再发送 `连接 ZenMux`。 |
| 保存遇到冲突或卡片过期 | 重新发送选模请求，在新卡片里保存，避免覆盖其他窗口中的修改。 |
| 图片仍在生成或部分失败 | 发送 `只查询上一次 ZenMux 绘图任务的状态，不要重新生成`。先检查本机目录和 [ZenMux 用量记录](https://zenmux.ai/settings/activity)，避免重复扣费。 |

**网关自动恢复**。插件在会话开始、连接器检查状态和 MCP 初始化时检查本机网关。MCP 连接存续期间，正常每 15 秒检查一次，连续失败时会延长间隔。已有登录状态可用时，插件会尝试在原端口恢复服务。端口被占用时，插件只更新自己管理的模型地址和本机密钥。检查不会打开登录页或自动重发失败的对话。

卸载前，在 **ZenMux 插件详情 → 连接器 → …** 中断开连接。插件会尝试撤销授权、停止本机网关并移除自己管理的对话模型。手动添加的模型和选模偏好会保留。主动断开后不会自动重连。如果提示仅在本机断开，请在 ZenMux 账号中撤销授权。

授权链接和回调地址仅供本人在本机使用。排错时请勿在聊天或 GitHub Issue 中粘贴这些链接、令牌或完整的 `models.json`。

---

## Install from WorkBuddy

Start a **New Task** in the [WorkBuddy desktop app](https://www.workbuddy.cn/) with any working chat model. Send this prompt.

```text
Follow the README at https://github.com/ZenMux/workbuddy-oauth to install and enable ZenMux. Keep my existing models and leave browser authorization to me.
```

WorkBuddy follows the [source installation steps](#installation-steps-for-workbuddy) below. You need Git, Node.js 22.6+, npm, Python 3.9+ and WorkBuddy’s bundled `plugin-creator`. No separate ZenMux CLI installation is required.

<details>
<summary>Optional · Choose an API base URL during installation</summary>

New installations use `https://zenmux.ai/api/v1`. If ZenMux supplied another supported endpoint, replace `<BASE_URL>` with its full HTTPS URL ending in `/api/v1` and send this prompt instead.

```text
Install or update ZenMux from https://github.com/ZenMux/workbuddy-oauth following the README. Pass --base-url "<BASE_URL>" at registration. Keep my models and leave browser authorization to me.
```

The installer accepts only supported ZenMux endpoints. The selected API host handles model discovery, inference, OAuth token exchange and refresh. The authorization and completion pages stay on `zenmux.ai`. Upgrades keep the existing URL unless you specify a new one. After changing it, wait for WorkBuddy to load the update and send `Connect ZenMux` again.

</details>

### Connect your account

1. Open **Discover → Mine → Plugins → Created by me** and check that **ZenMux** is enabled.
2. Start a new task. Select **+ → Plugins → ZenMux** next to the prompt box. Once the ZenMux tag appears, send `Connect ZenMux`.
3. Open the authorization link and approve access in a browser on the same computer within five minutes. If already connected, the plugin returns your connection status.

<details>
<summary>Screenshot · Attach ZenMux to a conversation</summary>

![Select ZenMux from the WorkBuddy Plugins menu](https://cdn.marmot-cloud.com/storage/zenmux/2026/12/14/49EaR6O/workbuddy-zenmux-menu-en.jpg)

</details>

**Missing from + → Skills?** WorkBuddy 5.13.1 treats skills bundled with local marketplace plugins as connector skills and omits them from the standalone skills menu. Attach ZenMux from **+ → Plugins**. No additional skill installation is needed.

### Choose chat models

On first sign-in, the plugin adds up to **three of the newest text models with OpenAI Responses support**. Click the current model name in the prompt box, then pick a **Custom Model** starting with `ZenMux ·`. Send `Reply only with OK` to test a real request.

To change the list, send `Choose ZenMux models` with the plugin attached. Search by name or ID, select up to **12 models**, then click **Save to WorkBuddy**. Once the saved count appears, reopen the conversation model picker to switch.

<details>
<summary>Screenshot · Search, review selected models and save</summary>

![ZenMux model search, selected models and Save to WorkBuddy](https://cdn.marmot-cloud.com/storage/zenmux/2026/12/14/gc4b10h/workbuddy-choose-models-en.jpg)

</details>

- To resume automatic selection, click **Restore defaults (latest 3)** and save. The next sync uses the latest catalog.
- To remove all plugin-managed chat models, clear the selection and save. Your manual models and sign-in remain intact.
- If the card cannot open, ask for `Open ZenMux model settings in the browser` and use the local link.

### Generate and edit images in chat

With **+ → Plugins → ZenMux** selected, describe your image. ZenMux ImageGen generates and edits images directly in chat. The image model picker opens only when you ask to set a default. Your chat model stays selected.

| Task | Example prompt |
| --- | --- |
| Draw | `Draw a red lighthouse under a full moon in cut-paper style.` |
| Edit a result | `Use ZenMux to change the last image to sunrise. Keep the composition.` |
| Check capabilities | `List ZenMux models that support editing. Don't generate an image.` |
| Set a default | `Choose a ZenMux image model` |
| Override once | `Use openai/gpt-image-2 on ZenMux to draw an orange paper boat this time.` |
| Compare | `Use ZenMux to draw a snowy mountain at sunrise once with openai/gpt-image-2 and once with google/gemini-2.5-flash-image.` |

An explicit model takes priority over your saved default. Without a saved choice, the plugin uses the newest available model for the requested operation. To reset your choice, open the image model picker, select **Use the latest text-to-image model** and save. You can replace the example IDs with any compatible models in your current list.

**To edit an image**, attach one local PNG, JPEG or WebP file up to 8 MiB, or refer to a previous result. Choose a model that supports editing. Each model generates one image by default. A single request can compare up to three models and produce up to four images in total. Size, aspect ratio and quality options vary by model.

**Original files** are saved under `Pictures/ZenMux/` in your home directory. WorkBuddy displays them in chat. Look for `zenmux imagegen` in the task activity to confirm the plugin handled the request. ZenMux bills generation according to the selected models and usage. The chat model has its own usage charges. Listing models or saving a default does not generate images.

### Update, reconnect and troubleshoot

To upgrade, send `Update ZenMux from the latest README at https://github.com/ZenMux/workbuddy-oauth and keep my existing models and base URL.` Check the loaded version under **Mine → Plugins → ZenMux**. If old tools remain, let active tasks finish, quit and reopen WorkBuddy, then attach ZenMux to a new task.

| Symptom | What to do |
| --- | --- |
| Installation completed but models are missing | Send `Check ZenMux connection status` with a working chat model. If disconnected, send `Connect ZenMux`, authorize and reopen the picker. |
| ZenMux is missing from the provider list | Look for `ZenMux ·` under **Custom Models** in the conversation model picker. |
| The endpoint starts with `127.0.0.1` or requests fail after a reboot | Keep the local address. Switch to a working chat model if necessary and send `Check ZenMux connection status`. Use `Connect ZenMux` if a fresh sign-in is needed. |
| A selection expired or was changed elsewhere | Open a fresh model picker and save again. |
| An image is pending or a comparison only partly succeeded | Ask `Check my last ZenMux image task without generating again.` Check the output folder and [ZenMux activity](https://zenmux.ai/settings/activity) before retrying. |

**Automatic recovery** runs at session start, on connector status checks and at MCP initialization. While the MCP connection is active, the plugin checks every 15 seconds and backs off after failures. With a saved sign-in, it tries to restore the local gateway on the same port. If the port is taken, only the plugin-managed model endpoints and local keys change. Checks never open the browser or replay failed chat requests.

Before uninstalling, use the disconnect action under **ZenMux → Connectors → …**. The plugin attempts to revoke the grant, stops its local gateway and removes its managed chat models. Manual models and saved preferences remain. Automatic recovery stops after sign-out. If the plugin reports a local-only disconnect, revoke access in your ZenMux account.

Keep authorization links and callback URLs private. When reporting a problem, leave these links, tokens and the contents of `models.json` out of chat and GitHub issues.

---

## Installation steps for WorkBuddy

These commands are for WorkBuddy or a manual source installation. If you used the install prompt above, you only need to complete sign-in. The desktop flow has been verified with WorkBuddy 5.13.1 on macOS. Windows and Linux have startup commands but still need desktop verification.

**Install from this repository.** The npm package is private. The registration script replaces the [CLI template](connector/cli.json) with a configuration that installs the helper from a locally packed `.tgz`. Do not install `@zenmux/workbuddy-oauth` from the npm registry.

```sh
git clone https://github.com/ZenMux/workbuddy-oauth.git
cd workbuddy-oauth
npm ci --ignore-scripts --include=dev
npm test
python3 scripts/register-local.py
```

- **Windows** — Use `py -3` or `python` instead of `python3`.
- **Custom endpoint** — If specified in the install prompt, replace the last command with `python3 scripts/register-local.py --base-url "<BASE_URL>"`. Use the supplied URL. Never guess an endpoint.
- **Existing proxy** — If ZenMux requires a SOCKS5 proxy on this computer, set `ZENMUX_WORKBUDDY_SOCKS_PROXY` for registration. Re-registration preserves the saved proxy unless explicitly overridden.
- **Upgrade** — In a clean checkout on `main`, run `git pull --ff-only`, then repeat the dependency, test and registration commands. If the checkout has local changes, use a fresh checkout elsewhere.

The [installer](scripts/register-local.py) uses WorkBuddy’s `plugin-creator` to register the local marketplace entry. If discovery fails, open the bundled `plugin-creator` in WorkBuddy or set `WORKBUDDY_PLUGIN_CREATOR` to the directory containing `register_plugin.py`. Use `WORKBUDDY_CONFIG_DIR` for a non-default WorkBuddy profile.

Check that the expected version is enabled in WorkBuddy. Registration alone does not sign the user in or run a model. Leave browser approval to the user. Never ask for a password, API key, callback URL or OAuth token in chat.

### Local data and request routing

| Location | Purpose |
| --- | --- |
| `~/.workbuddy/models.json` | WorkBuddy custom models. The plugin updates entries with `vendor=zenmux-workbuddy-oauth` and uses a local gateway key. |
| `~/.config/zenmux/workbuddy-oauth/` | OAuth credentials, gateway state, cached catalog and model preferences. Keep this directory private. |
| `~/Pictures/ZenMux/` | Generated files. Task status is temporary. Keep the file path if you want to reuse a result. |

The plugin uses [OAuth with PKCE](docs/oauth-client-registration.json). The browser returns to a temporary loopback listener on the same device. For chat, WorkBuddy sends Responses requests to an authenticated local gateway that forwards them to ZenMux. The gateway must be running for those models to respond. ImageGen sends the prompt and any selected reference directly to the ZenMux image API. Both use `X-Title: workbuddy` for inference.

For chat requests, the local gateway maps WorkBuddy’s `X-Conversation-ID` to `x-zenmux-session-id` so ZenMux can group requests from the same conversation. If WorkBuddy omits it, the gateway preserves an existing ZenMux session header. It never substitutes a message or request ID.

<details>
<summary>Developer notes · CLI and isolated testing</summary>

The [bundled helper](connector/skills/zenmux/scripts/authorize.py) reads the installed configuration. Running [the CLI](src/cli.mjs) directly requires the appropriate environment, including `ZENMUX_WORKBUDDY_CLIENT_ID`, the chosen `ZENMUX_API_BASE_URL` and any proxy settings. The installer supplies the public client ID for normal use.

| CLI command | Behavior |
| --- | --- |
| `node src/cli.mjs status` | Check the saved sign-in and restart a stopped local gateway if possible. Exit code 1 means disconnected. |
| `node src/cli.mjs login` | Return a link if a new connection is needed. |
| `node src/cli.mjs auth` | Start authorization and wait for completion. |
| `node src/cli.mjs models` | Open the browser-based chat model picker through a local URL. |
| `node src/cli.mjs sync` | Refresh the managed model list with the current selection. |
| `node src/cli.mjs serve` | Restore a stopped gateway in the foreground using saved credentials. |
| `node src/cli.mjs logout` | Disconnect and remove managed chat models. |

For manual tests, point `ZENMUX_WORKBUDDY_HOME`, `ZENMUX_WORKBUDDY_MODELS_PATH` and `ZENMUX_WORKBUDDY_IMAGE_DIR` at disposable locations. The automated [tests](test) use local fixtures and mock services.

</details>

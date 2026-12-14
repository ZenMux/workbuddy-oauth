# ZenMux

Use ZenMux in WorkBuddy to choose chat models, generate and edit images, or compare images from different models. Both skills use the same ZenMux sign-in. Image Studio has its own model picker and default, so you can draw without switching chat models.

## Install from WorkBuddy

Send this prompt in a new WorkBuddy desktop task.

```text
Read https://github.com/ZenMux/workbuddy-oauth and install and enable the ZenMux plugin on this computer. Keep my existing models and leave browser authorization to me.
```

### Optional base URL

A new installation defaults to `https://zenmux.ai/api/v1`. To select another supported ZenMux endpoint, replace `<BASE_URL>` below with the HTTPS base URL supplied by ZenMux, ending in `/api/v1`. Send this prompt in place of the one above.

```text
请阅读 https://github.com/ZenMux/workbuddy-oauth 的 README，在本机安装并启用「ZenMux」插件。安装时使用 Base URL <BASE_URL>，执行注册脚本时通过 --base-url 参数传入这个地址。保留现有模型配置，浏览器授权由我完成。
```

The registration command is `python3 scripts/register-local.py --base-url "<BASE_URL>"`. The plugin uses it for the model list and inference, and uses the same host for OAuth token exchange and refresh. Browser authorization and the completion page stay on `zenmux.ai`. The redirect goes back to a temporary loopback listener on the same computer. The installer accepts only supported ZenMux endpoints because they receive OAuth tokens.

Upgrades preserve the selected URL. To change it, repeat the installation prompt with an explicit address, wait for WorkBuddy to load the updated plugin, and send **连接 ZenMux** again. The generated loopback addresses in WorkBuddy’s model settings are managed by the plugin.

### Installation steps for WorkBuddy

**Use the GitHub source checkout for local installation.** The package `@zenmux/workbuddy-oauth` has no published npm release. The `connector/cli.json` template is for a future marketplace release.

1. Use Python 3.9+ and Node.js 22.6+ with npm. On Windows, use `py -3` or `python` in place of `python3`. Clone this repository. From the checkout, run `npm ci --ignore-scripts` to install the published dependencies from the lockfile, then run `npm test`.
2. Run `python3 scripts/register-local.py`. If the user provides a base URL in the installation prompt, pass that URL as the value of `--base-url`. The script packs this checkout into a local `.tgz`, configures WorkBuddy to install the CLI from that file, and registers **ZenMux** in the local marketplace. If this computer needs an existing SOCKS5 proxy to reach ZenMux, set `ZENMUX_WORKBUDDY_SOCKS_PROXY` for this command.
3. In a new WorkBuddy task, click **+ → Plugins → ZenMux**. Send **连接 ZenMux**, open the authorization link and approve access in the browser. On first login, ZenMux adds the three most recently published Responses text models. You can now select one from the WorkBuddy model picker.

## Choose chat models inside WorkBuddy

1. Open **New Task → + → Plugins → ZenMux** and send **Choose ZenMux models** or **选择 ZenMux 模型**. Selecting the plugin attaches it to the task. Sending the message opens the MCP App in the conversation.
2. Search by model name or ID. Use **Selected** (已选) to review your selection of up to 12 models. Click **Save to WorkBuddy** (保存到 WorkBuddy) and wait for the saved count.
3. Reopen the conversation model picker. Your selection persists across logins. To return to automatic selection, click **Restore defaults (latest 3)** and save. The next login or sync will use the latest catalog.

After a plugin upgrade, if WorkBuddy only offers the connection status tool, reopen WorkBuddy after the update finishes and start a new task. For the browser fallback, ask the plugin for **浏览器版模型设置**.

## Generate and edit images

1. In a new task, select **+ → Plugins → ZenMux** and send **用 ZenMux 画图** or **Open ZenMux Image Studio**. You can also say “用 ZenMux 画一只纸船” to prefill the description. The `zenmux-image` skill opens a card in the conversation. Opening the card does not generate an image.
2. The card preselects the newest available text-to-image model unless you saved a default or requested a specific model. Click the model name to search by name or ID. Choose **Set as default** to remember your preferred image model on this computer. The size, aspect ratio and quality controls depend on the model.
3. For an edit, click **Add reference** and choose a PNG, JPEG or WebP file up to 8 MiB. Describe what should change. To compare results with the same prompt and reference, click **Compare models**. You can use up to three models and request up to four images in total.
4. Check the total and click **Generate**. ZenMux bills each model according to its rates and usage. **Generate again** starts a new billable request. If a connection drops, check usage before retrying.
5. Click **Download** to keep an image or **Use as reference** to edit it in the same card. Download results before leaving the card. The plugin keeps temporary result files for five minutes after generation and cleans up leftover files the next time the studio opens.

If the card expires, open a new one. If the image skill is missing after upgrading, let any active tasks finish, reopen WorkBuddy and start a new task with ZenMux selected.

## How the plugin connects

The connector uses OAuth PKCE and forwards chat requests through an authenticated loopback gateway. Only the local gateway key is written to WorkBuddy's model file. OAuth tokens stay in the connector's private state directory. Image Studio sends prompts and optional reference images to the selected ZenMux image endpoints when you click **Generate**. Inference requests carry `X-Title: workbuddy`.

The installer locates the bundled `plugin-creator` in the active WorkBuddy profile. macOS has been tested end to end. Windows and Linux have platform-specific startup commands and still need desktop verification. The helper adds a plugin to the local marketplace and does not start OAuth or send a model request. Chat authorization uses the bundled ZenMux skill. Model inference uses WorkBuddy’s native Responses requests through the local gateway. Existing WorkBuddy API-key configurations are kept. The plugin currently requires a running local gateway to answer model requests.

## Local prototype

- Install dependencies with `npm ci` and run `npm test`.
- Use a dedicated ZenMux OAuth client registered with the settings in `docs/oauth-client-registration.json`. Set its client ID as `ZENMUX_WORKBUDDY_CLIENT_ID`. The prototype does not register a client or reuse an existing application's client ID.
- Use `ZENMUX_WORKBUDDY_MODELS_PATH` to test against a separate WorkBuddy model file. The default targets the domestic desktop app at `~/.workbuddy/models.json`. The OAuth entry uses a separate local model ID, so it can coexist with a manually configured GPT-5.
- Run `node src/cli.mjs auth` and open the URL printed by the command. WorkBuddy handles this URL automatically when testing the connector. After setup, `node src/cli.mjs models` opens the model selection workflow, `node src/cli.mjs status` checks the gateway, and `node src/cli.mjs logout` revokes the grant and removes managed models.
- Following an OS restart, the prototype can recover the saved login with `node src/cli.mjs serve`, or the user can reconnect. Automatic background service recovery is a release criterion.

## Release gates

1. Verify the registered dedicated client, confirm the supplied ZenMux connector icon meets the marketplace asset guidelines, and publish an approved CLI package version. The package is currently private. The manifest contains the dedicated public WorkBuddy client ID.
2. Validate the hosted connector through WorkBuddy preview. Confirm the authorization button, market policy for loopback services and local model config writes, model picker reload, actual Responses streaming, restart recovery, disconnect, and the supported operating systems.
3. Prefer a native OAuth model-provider interface when WorkBuddy exposes one. A direct native integration would remove the local gateway.

The OAuth, proxy, and gateway transport logic is adapted from ZenMux CLI. The connector does not depend on the ZenMux CLI or its compatibility engine at runtime.

[WorkBuddy connector development](https://open.workbuddy.cn/docs/connector)

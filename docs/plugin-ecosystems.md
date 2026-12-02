# Agent 插件与定时任务的设计依据

| 生态 | 官方机制 | Atoms Studio 的取舍 |
| --- | --- | --- |
| Pi | pi-ai 提供模型适配。Pi Coding Agent 的 package 可以分发扩展、技能、提示模板和主题。Pi Durable 的扩展可以注册工具和生命周期钩子。 | Pi Coding Agent 1.7.0 负责发现技能、格式化目录和执行原生 read，Pi Durable 1.7.0 注册并执行本任务启用的工具扩展。[Pi Packages](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/packages.md) · [Pi Durable](https://github.com/earendil-works/pi/tree/v1.7.0/packages/durable) |
| DeepSeek Harness | 基于 Cordis，将会话、模型、工具等服务拆成可组合插件。插件可以声明所依赖的服务。 | 模型适配、工具实现和权限归属分开，工具始终从宿主获得当前项目身份。[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) |
| Codex | 插件将工作流技能、连接器和工具打包分发。自动化有自己的计划、提示和结果。 | 在市场显示插件功能，定时任务把结果交回创建时选择的会话。[Codex 插件](https://learn.chatgpt.com/docs/plugins) · [Codex 自动化](https://developers.openai.com/codex/app/automations/) |
| ZCode | 市场展示官方、社区和额外来源，安装后集中管理；插件可携带技能、命令和 MCP 服务。 | 提供搜索、安装、移除和已安装状态。公开演示同时提供内置工具、访客自定义技能和 GitHub 市场。[ZCode 插件市场](https://zcode.z.ai/cn/docs/plugin) |
| Kimi Code | 通过清单组织插件，可使用官方或精选市场，也支持固定 Git 版本。技能和 MCP 服务由插件声明。 | 目录使用稳定 ID 与权限范围，访客保存安装选择，每一次运行冻结所用配置。[Kimi Code 插件](https://moonshotai.github.io/kimi-code/en/customization/plugins.html) |

## 运行方式

每个项目单独打开 Pi Harness，运行文件在 `DATA_DIR/agents/<project-id>/pi-runtime.sqlite`。服务复用 Node 进程、OpenAI 连接和业务库。项目文件使用按项目分区的虚拟路径，终端将项目文本送入受限的本地文本命令，支持管道和写回。不同访客和项目的项目编号由服务端校验。旧版的展示历史与独立代码版本继续可读，升级时未完成的旧任务由原共享 Pi 数据库接管。

## 实时信息与用量

模型通过 Responses 发布推理摘要时，工作台会显示收到的摘要增量。若模型只在推理项完成时返回公开摘要，工作台会补上这段内容。回复正文、搜索来源及实际工具事件也通过 SSE 发布，重新连接能读取同一任务的最新快照。应用余额显示访客与全站当日预算中较小的可用值，每个模型另显示供应商最近返回的 token 和请求速率配额。供应商组织账户余额可在组织计费后台查看。[推理摘要](https://developers.openai.com/api/docs/guides/reasoning) · [速率配额](https://developers.openai.com/api/docs/guides/rate-limits) · [组织 Costs API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs)

模型默认使用 400,000 tokens 的会话窗口和 high 思考强度。窗口包括预留输出，输入先做 token 估算，完成后记录供应商返回的输入、输出及缓存命中。每轮可多次调用模型，用量页可以分别查看每个调用。联网问答使用 Responses 提供的 Web Search，费用估算含实际搜索次数。[Sol 规格](https://developers.openai.com/api/docs/models/gpt-6.2-sol) · [Astra 规格](https://developers.openai.com/api/docs/models/gpt-6.2-astra) · [联网搜索](https://developers.openai.com/api/docs/guides/tools-web-search) · [计价](https://developers.openai.com/api/docs/pricing)

## 定时与休眠

可在现有会话运行或在每次触发时新开聊天。支持单次、按分钟、小时、天、周、月自定义间隔，并按 IANA 时区的本地日历计算。实例在线时每 10 秒检查到期任务。认领的 Railway VM 会休眠，仓库工作流以约 15 分钟的周期访问健康端点唤醒实例。工作流只使用公开 URL，不接收提示词或模型凭证。设置仓库 Actions 变量 `ATOMS_CLOCK_URL` 为线上 HTTPS 根地址启用该时钟。唤醒消耗正常的 Railway 运行额度。GitHub 排队或服务休眠会产生延迟，恢复后每个任务只补交最近一次应执行的任务。执行记录在对应项目中，与手动提交使用同一套限额。[GitHub Actions 的 schedule 事件](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)

深度报告通常做两轮取证，每轮可能产生多个供应商搜索调用编号。「额度与用量」按返回的不同调用编号计数。OpenAI 标准 Web Search 工具费为每千次 10 美元，搜索内容和模型 tokens 按所选模型计算。官方价目表没有单列每月免费搜索次数。账户有效的赠送额度按计费规则抵扣。[OpenAI 工具定价](https://developers.openai.com/api/docs/pricing) · [API 赠送额度](https://help.openai.com/en/articles/8264644-setting-up-and-managing-prepaid-api-billing)

## 市场兼容性

默认连接 Anthropic 维护的 Claude Code 插件市场。可连接其他公开 GitHub 市场、检索插件、预览能导入的 SKILL.md、安装或停用技能，也可自己编写技能。安装时保存指令快照，每次消息提交时冻结启用配置。Agent 首轮只接收插件和技能的名称与描述，完整技能文件在调用 Pi 的 `read` 工具 时进入工具结果。已包含 YAML 元数据的社区技能使用该技能自己的名称与描述。外部插件的 MCP 服务、宿主命令、代理和生命周期钩子需要各自的运行时；目录会报告没有兼容技能的条目。插件页面参考 VS Code 扩展视图的搜索和已安装管理方式。[官方目录](https://github.com/anthropics/claude-plugins-official) · [清单格式](https://code.claude.com/docs/en/plugins/create-marketplace) · [VS Code 扩展视图](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace)

Grok 的官方目录使用 `.grok-plugin/marketplace.json`，本地来源使用 `type: local` 和插件目录，远程来源可固定到提交 SHA。工作台支持浏览两种来源并导入 SKILL.md，在「市场来源」中填入 `xai-org/plugin-marketplace` 即可连接。[xAI 官方市场](https://github.com/xai-org/plugin-marketplace)

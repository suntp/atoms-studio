# Atoms Studio

Atoms Studio 把自然语言需求生成为可操作的单页网页。打开工作台，选择模型，输入需求。生成完成后可以直接操作预览、检查 HTML / CSS / JavaScript，或用下一条消息修改应用。每次成功修改都会保留旧版本。

[在线体验 Atoms Studio](https://preview-a6f008578c69d3da.up.railway.app) · [作品说明与验收结果](docs/submission.md)

## 体验一个完整项目

1. 打开工作台，点「午餐现场计票」，也可以写入自己的需求。选择 GPT-6.2 Sol 或 GPT-6.2 Astra，点「生成应用」。
2. 在右侧预览给选项加票，等待「数据已保存」，刷新页面查看票数。
3. 发送「每个选项增加减一票，最低为零」。项目收到任务后可以关页，用同一浏览器重新进入项目库查看进度。新版本从提交时的上一版数据开始。
4. 在「历史」里试用旧版本，或打开「源码」检查事件处理。旧版试用的数据只保留到预览关闭。

此示例是作品自选的交互验收场景。访客身份由浏览器的 HttpOnly Cookie 识别。使用同一浏览器配置文件即可回到自己的项目，清除 Cookie 会失去原工作区的访问凭证。

## 实际运行

下图来自浏览器中的真实项目。GPT-6.2 Sol 生成计数器，GPT-6.2 Astra 在下一轮读取基线并增加减一操作。两个任务都在关闭提交页后完成。刷新后，计数与对话保留，旧版试用的操作不会覆盖当前版。在 Railway Linux VM 上另行生成了便签应用，写入的文字也能在刷新后恢复。

![工作台中的两轮模型对话、版本号与可操作计数器](docs/workspace.png)

## 本地运行

使用 Node.js 24 和 npm。将 `.env.example` 复制为 `.env`，在本机填写可调用相应模型的 `OPENAI_API_KEY`。

```sh
npm ci
npm run build
npm start
```

默认地址为 `http://127.0.0.1:4317`。运行 `npm run dev` 可启用前端热更新，`npm test` 执行不调用模型的回归检查。`OPENAI_MODELS` 设置页面可选的模型及默认顺序。`DAILY_BUDGET_USD` 与 `VISITOR_BUDGET_USD` 设置每日全站及单访客的模型调用预算，默认分别为 8 和 2.5 美元。服务按锁定版本 Pi 目录的单价预留成本，再用响应中的用量结算，实际账单以供应商为准。

## 实现与取舍

- **后台执行**　Express 接收需求，在 SQLite 建立 run 后返回。Pi Durable 负责多轮模型调用、工具调度和恢复。浏览器轮询运行记录，关闭网页后服务进程仍可执行。每个项目串行，单实例最多并行执行两个项目。进程重启时重新接管待办和已持久化的执行节点；若中断时供应商请求的结果未知，该次可能结束为失败，用户可以从原版本重试。
- **工具与模型**　Pi 的 OpenAI provider 调用 Responses API。项目提供 `readVersion` 读取基线、`checkApp` 校验候选和 `commitApp` 事务提交。工具参数使用 Pi Schema，HTML 经 parse5 检查，JavaScript 经 Acorn 解析。最多四次模型调用，包含一次候选修订机会。没有成功提交的运行保留失败记录和原版本。
- **会话与记忆**　每个访客拥有独立项目，每个项目对应一个 Pi conversation。历史需求、回复摘要和每次工具阶段可回看。新一轮发送当前需求、最近四条已交付需求，并按需读取基线源码。Pi 保留本轮完整工具交互。长项目可扩展为可编辑需求摘要。
- **预览与数据**　生成代码在带 CSP 的 sandbox iframe 运行。应用通过固定的 MessageChannel 接口读取、按修订号写入自己的 JSON 状态；模型无法获得宿主文件系统或命令行工具。版本提交同时复制上一版状态，过期写入返回 409。
- **产品边界**　适合投票器、书单、费用跟踪等单页工具。多人共享、跨设备登录、自定义后端及第三方服务接入留作后续扩展。优先增加跨浏览器的受控分享，其次增加后台运行诊断与长项目记忆编辑。

## 存储与部署

在线演示运行在已认领的 Railway VM 上。Docker 将 VM 的数据目录挂载到容器的 `/data`，并通过 `unless-stopped` 自动重启工作台。`DATA_DIR` 下的 `atoms.sqlite` 保存业务数据，`pi-runtime.sqlite` 保存 Pi 的 conversation、submission、任务及工具执行记录。备份时应停服复制整个目录，或对两库使用协调一致的 SQLite 备份。SQLite WAL 运行中可能产生 `-wal` 和 `-shm` 文件。

| 业务表 | 保存内容 |
| --- | --- |
| `visitors` | 匿名访客及会话 Cookie 的 SHA-256 摘要 |
| `projects` | 归属、名称、模型偏好、Pi 会话和当前版本 |
| `runs` | 需求、基线、请求幂等键、Pi 提交、阶段、结果与错误 |
| `run_attempts` | 每次模型请求的预约金额、模型响应、用量及估算费用 |
| `run_candidates` | 本次运行检查通过的完整候选及内容哈希，结束后清理 |
| `versions` | 不可变源码、父版本、项目需求记录和生成时间 |
| `preview_state` | 每个版本的业务 JSON、修订号和更新时间 |

Railway VM 在空闲后可能休眠。当前部署将仓库的启动脚本安装为可执行的 `/etc/railway/bootstrap/startup.sh`，它会在机器唤醒时启动 `atoms-studio-web` 容器。`/app/index.html` 提供启动页，健康检查通过后自动重新载入访客原来的 URL。[唤醒脚本](deploy/railway-vm/startup.sh) · [启动页](deploy/railway-vm/warmup.html)

仓库包含 Dockerfile 和 Railway 部署配置。在 Railway 建一个服务，挂载持久卷到 `/data`，在服务变量中设置项目专用的 `OPENAI_API_KEY`。Docker 镜像默认监听 `0.0.0.0` 并读取平台的 `PORT`。为服务分配公共 HTTPS 域名；`/healthz` 是健康检查路径。需要后台常驻时，使用支持该行为的运行计划并关闭服务休眠。更换凭证后，已有项目、版本和应用数据可以继续使用。

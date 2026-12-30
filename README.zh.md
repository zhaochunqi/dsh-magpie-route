# dsh-magpie-route

[![npm 月下载量](https://badgen.net/npm/dm/dsh-magpie-route)](https://www.npmjs.com/package/dsh-magpie-route) [![npm 版本](https://badgen.net/npm/v/dsh-magpie-route)](https://www.npmjs.com/package/dsh-magpie-route) [![GitHub Release](https://badgen.net/github/release/zhaochunqi/dsh-magpie-route)](https://github.com/zhaochunqi/dsh-magpie-route/releases) [![Node.js](https://img.shields.io/node/v/dsh-magpie-route)](https://www.npmjs.com/package/dsh-magpie-route) [![许可证](https://badgen.net/github/license/zhaochunqi/dsh-magpie-route)](https://github.com/zhaochunqi/dsh-magpie-route/blob/main/LICENSE)

![magpie 真实路由显示在输入框下方](https://raw.githubusercontent.com/zhaochunqi/dsh-magpie-route/main/docs/preview.png)

DeepSeek Harness（`dsh`）插件：把 [magpie](https://usemagpie.ai) 路由组别名背后的**真实上游模型**直接显示在输入框下方。

DSH 的模型选择器只知道你配置的路由组别名（例如 `magpie/group/daily`）；请求实际发往哪个上游 provider/model 由本地 magpie 网关决定，而且可能逐轮变化。本插件读取网关自己的路由记录，把真实结果显示出来。

```
● workbuddy/glm-5.3
```

点击可看 `magpie/group/daily → workbuddy/glm-5.3`、命中规则、状态、最近更新和数据源。

## 功能

- **输入框下方常驻一行**：只显示状态点和真实 `provider/model`；点击打开详情弹层（请求别名、真实模型、命中规则、状态、最近更新、数据源），Esc 或点击外部关闭。请求名和真实模型相同时只显示一次，不重复。悬停或键盘聚焦时有底色/焦点环。刷新由事件驱动而不是固定定时器——空闲时 Host 会挂住查询、等下一次 magpie 请求开始才应答，请求进行中则每秒刷新一次，所以新路由大约 1 秒内出现。
- **避免跨会话误显示**：仅在获得当前 DSH session ID 时查询对应路由；不会回退显示其他会话的全局记录。
- **跟随 DSH 界面语言**：中文界面显示“magpie 真实路由”，英文界面显示“magpie real route”，切换语言时会实时更新。
- 绿点 = 有路由结果；红点 = 网关不可用；灰点 = 暂无路由；点击看完整路由与数据源。
- 只读：不发模型请求、不改路由，只增加一个传输头。
- **不提供命令，也不提供 agent 工具**，插件只负责界面显示。

## 要求

- 带 composer dock slot 的 DeepSeek Harness（0.2.x 至 0.4.x）。
- 正在运行的 [magpie](https://usemagpie.ai) 网关。插件会跟随 DSH 里 `magpie` provider 已经使用的地址，所以 DSH profile 配的是哪个主机/端口就跟哪个（默认 `http://127.0.0.1:3425`）。

## 安装

把 `dsh-magpie-route` 安装到你的 DSH profile（Plugin Manager → Add plugin，或用 `install_bundle` 传 npm 包），然后重新加载/重启以加载 client bundle。

本地目录安装：用 `plugin_manager` 的 `install_bundle` 指向该目录，然后刷新页面。

## 配置

默认无需配置。Host 半从 DSH 自身取网关地址：每次 magpie 推理都会通过 `llm-pi-ai/request-headers` 报告解析后的 endpoint；首次绘制之前则读 `llm-pi-ai` 的 `providers.magpie.baseURL`（再退 `magpie-anthropic`，最后兜底 `http://127.0.0.1:3425`）。插件行 `config` 里显式设置的 `baseURL` 优先级最高，只有要指向 DSH 不知道的地址时才需要写。

## 工作原理

- Host 半从 DSH 为每次 magpie 推理报告的 `baseURL`（`llm-pi-ai/request-headers` waterfall）推导出网关根地址，不解析任何配置文件；同时加上 `X-Magpie-Session: <dsh session id>`（只加请求头，不改请求体、模型或工具集），然后读取 `GET {baseURL}/v1/magpie/route?session=<dsh session id>` 得到本会话当前/最近的路由。
- 这里的 session id 取发起本次调用的 Agent 的宿主 `SessionId`（`agents.currentInitiator()`），而不是 LLM 调用的 `request.sessionId`：DS Bot 等缓存亲和插件会把这个字段改写成单向缓存键，那样就会和 dock 的宿主 session id 对不上。
- 首次推理之前，它从运行中的 Loader 配置读取 `llm-pi-ai` 的 `providers.magpie.baseURL`（兜底 `http://127.0.0.1:3425`），所以首帧就用对端口。
- 不查询全局 `/v1/magpie/trace`，避免把其他 session 的请求显示在当前 Dock。
- Client 半轮询本包 Host 的同源路由 `/plugins/magpie-route/route?session=<当前 session id>`，渲染输入框下方那一行，因为 magpie 网关没有 CORS 头。session ID 由 DSH 的 session-scoped 注册注入，不查询全局 trace。该路由由 DSH 的 web server 按 `required` 策略准入（凭据与 Host/Origin 校验由 Connection 提供），resource 自身只额外拒绝 `Origin` 不匹配的请求。

## 限制

- 仅显示 slot 当前提供的 session ID 对应的当前/最近路由。进行中的请求显示已选定目标，并在悬停提示和详情中标注“进行中”；最终 served model 仍要等 magpie 完成才能确认。
- Dock 通过 session-scoped 注册项的 `inject(sessionId)` 绑定当前会话；切换会话后查询随之更新。没有路由时常驻显示“暂无路由”（点击详情可看“当前会话暂无请求路由”），不会以全局 trace 或另一会话的路由代替。
- `trace` 只保留最近窗口（约 60 条），不是完整历史；完整历史用 `magpie usage --csv`。
- `trace` 显示 `provider/model`；最终 `served_model`（如 `hy4-free`）只在 `magpie usage --csv` 里出现。
- 路由组有会话亲和与规则路由，“当前真实模型”可能逐轮变化。
- 网关地址跟 DSH 给 `magpie` provider 配的值一致。如果 DSH 里那个值本身过期了（比如 magpie 换了端口但没重新接入），dock 会显示同一个过期地址；此时用 `config.baseURL` 覆盖即可。

## 卸载

在 Plugin Manager 里移除 `dsh-magpie-route`，或用 `remove_bundle`。

## 相关

- [pi-magpie-route](https://github.com/zhaochunqi/pi-magpie-route) —— 同样的东西给 [pi](https://pi.dev) 用：在 footer 状态行显示 magpie 实际跑的模型。

## 许可证

MIT。非官方集成；magpie 是独立产品，本项目与其无隶属关系。

# @ai-sdk/react 流式会话与结构化输出实验

实验在 Next.js App Router 中运行。聊天端点按脚本发送 UI message SSE，结构化端点用 `MockLanguageModelV4` 分段生成 JSON，经 `streamText`、`toTextStream({ stream: result.stream })`、`createTextStreamResponse` 返回纯文本。mock 根据 SDK 传给模型的 JSON Schema 选择 choice 和 array 的外层字段，测试分别保留模型收到的 schema、服务端写出的文本和独立浏览器 fetch 读到的响应。实验无需模型服务或密钥。

每项用独立 runId。服务端把请求开始、abort、响应结束、块数或文本写入 `.data/<runId>.jsonl`，浏览器记录 React 提交、fetch 尝试、错误、可见性变化和检查点。测试将两侧证据合并到 `results/observations.json`。三种测试分别写自己的分片，单独运行或改变执行顺序都能保留其他分片。H1 用 Next Link 导航，同一任务内先采样再点击。外部 Chat 由 A、B 共用的 layout Context 持有。H2 通过 layout effect 统计已提交的渲染，并另计助手文本内容变更次数。

H3 的续接 GET 在没有重放数据时返回 204。POST 把重放序列保存在同一 Next 进程的内存里。H3e 的两种配置共用相同后缀帧，均从第二个文本段的边界开始并携带相同 assistant ID 的 `start`。页面用 `Object.defineProperty` 覆盖可见性并在 `document` 派发事件，因为 hook 监听 `visibilitychange`，只有变为 visible 才调用断线续接逻辑。浏览器同时通过 `context.setOffline` 切换网络并采样 `navigator.onLine`。H3c 的补充对照和 H3e 在发送 6 块后主动终止响应连接，以产生 Chromium 响应体的网络错误。

## 结果

| 场景 | 结论 | 手段 | 耗时（ms） | 关键观测 |
|---|---|---|---:|---|
| H1a | 支持 | Playwright + next start | 1263 | 导航前 12 字符（3 块），POST abort `true`，服务端 4/20 块，返回后 `ready`、0 字符。 |
| H1b | 支持 | Playwright + next start | 2441 | 导航前 12 字符（3 块），POST abort `false`，服务端 20/20 块，返回后 `ready`、80 字符。 |
| H2 plain | 记录 | Playwright + next start | 1368 | 服务端 50 块，A 提交 53 次，文本变化 50 次，ready 时 200 字符。 |
| H2 throttle | 支持 | Playwright + next start | 1345 | 服务端 50 块，A 提交 14 次，文本变化 11 次，ready 时 200 字符。 POST 耗时 1041 ms。 |
| H2 shared | 记录 | Playwright + next start | 1404 | 服务端 50 块，A 提交 53 次，文本变化 50 次，ready 时 200 字符。 throttle 0/200 ms 的 A/B 在 30/34 次采样中长度不同。相对首次采样时刻，67 ms 时 8/4 字符、98 ms 时 16/4 字符、129 ms 时 20/4 字符。 |
| H3a | 支持 | Playwright + next start | 503 | 浏览器尝试 GET 1 次，服务端 GET 1 次（HTTP 204），状态 `ready`。 浏览器 abort `[false]`，服务端 abort `[false]`。 |
| H3b | 记录 | Playwright + next dev | 931 | 浏览器尝试 GET 2 次，服务端 GET 1 次（HTTP 204），状态 `ready`。 浏览器 abort `[true,false]`，服务端 abort `[false]`。 |
| H3c | 不支持 | Playwright + next start | 1817 | 浏览器尝试 GET 1 次，服务端 GET 1 次（HTTP 204），状态 `ready → submitted → streaming → ready`。 网络切换前 12 字符，恢复前 48 字符，最终 48 字符、1 条助手消息，`navigator.onLine` `[false,false]`。 |
| H3d HTTP | 支持 | Playwright + next start | 869 | 浏览器尝试 GET 1 次，服务端 GET 1 次（HTTP 204），状态 `ready → submitted → error`。 POST HTTP 500，可见时新增 GET 0 次。 |
| H3d ready | 支持 | Playwright + next start | 1945 | 浏览器尝试 GET 1 次，服务端 GET 1 次（HTTP 204），状态 `ready → submitted → streaming → ready`。 POST HTTP 200，可见时新增 GET 0 次。 |
| H3e replay | 记录 | Playwright + next start | 1866 | 浏览器尝试 GET 2 次，服务端 GET 2 次（HTTP 204/200），状态 `ready → submitted → streaming → error → streaming → ready`。 网络切换前 12 字符，恢复前 24 字符，最终 24 字符、1 条助手消息，`navigator.onLine` `[false,false]`。 保留断流前缀 `false`，等于完整回复 `false`。 |
| H3e append | 记录 | Playwright + next start | 1788 | 浏览器尝试 GET 2 次，服务端 GET 2 次（HTTP 204/200），状态 `ready → submitted → streaming → error → streaming → ready`。 网络切换前 12 字符，恢复前 24 字符，最终 48 字符、1 条助手消息，`navigator.onLine` `[false,false]`。 保留断流前缀 `true`，等于完整回复 `true`。 |
| H4a | 支持 | Playwright + next start | 903 | 最终对象 `{"label":"first","value":"invalid"}`。 hook error `undefined`，onFinish error `AI_TypeValidationError`。 |
| H4b overlap | 支持 | Playwright + next start | 1143 | 最终对象 `{"label":"second","value":7}`。 首请求 abort `false`，并发峰值 2，onFinish 顺序 `["first","second"]`。 |
| H4b stop | 支持 | Playwright + next start | 1174 | 最终对象 `{"label":"second","value":7}`。 首请求 abort `true`，并发峰值 2，onFinish 顺序 `["second"]`。 |
| H4c | 支持 | Playwright + next start | 771 | 最终对象 `{"label":"first","value":7}`。 B 在流中取得 partial，0/5 次提交为 loading，最终对象与 A 相同。 |
| H4d | 支持 | Playwright + next start | 494 | 最终对象 `{"label":""}`。 stop 前 partial `{"label":""}`，abort `true`，stop 后 loading `false`。 |
| H5 choice enum | 支持 | Playwright + next start | 961 | 响应原文 `{"result":"red"}`。 `object.enum` 全程为 `undefined`，onFinish error `AI_TypeValidationError`。 |
| H5 choice result | 支持 | Playwright + next start | 951 | 响应原文 `{"result":"red"}`。 onFinish 对象 `{"result":"red"}`，error `undefined`。 |
| H5 array | 支持 | Playwright + next start | 2599 | 响应原文 `{"elements":[{"label":"raw","value":7},{"label":"raw","value":7}]}`。 onFinish 对象 `{"elements":[{"label":"first","value":7},{"label":"first","value":7}]}`，error `undefined`。 |
| H6a | 支持 | Playwright + next start | 197 | close 调用 0 次。 |
| H6b | 支持 | Playwright + next start | 215 | close 调用 1 次。 |
| H3c fixture | 支持 | Playwright + next start | 2217 | 浏览器尝试 GET 2 次，服务端 GET 2 次（HTTP 204/200），状态 `ready → submitted → streaming → error → streaming → ready`。 网络切换前 12 字符，恢复前 24 字符，最终 48 字符、1 条助手消息，`navigator.onLine` `[false,false]`。 断流错误 `TypeError`。 |
| H5 wire Node | 支持 | Node 直接调用 POST | 92 | 响应原文 `{"result":"red"}`、`{"elements":[{"label":"node","value":7},{"label":"node","value":7}]}`。 |

## 与任务书及文档的对照

- H1 在助手文本达到 12 字符后触发导航，实测在第 3/20 块切页。两组都在生成完成前卸载，覆盖了流式中卸载的行为。
- H3c 的 Chromium 离线模拟使 `navigator.onLine` 变为 false，已打开的 HTTP 响应仍完整结束。因此纯离线场景的续接预期为「不支持」。在同样的离线、可见性流程中加入 HTTP 响应实际中断后，恢复可见触发全量重放，最终只有一条完整的助手消息。
- 仅有 loopback 时，`navigator.onLine` 在 `setOffline(false)` 后仍为 false。观测分别保存两次 Playwright 网络设置和浏览器自报状态。对照的续接 GET 确实返回 200。
- H3b 的「两次 GET」是浏览器 transport 层的两次尝试。第一次在浏览器侧收到 AbortError，服务端日志只有第二次 GET。这区别于第一次 GET 已到达服务端再触发 `req.signal`。
- H4a 的 `onFinish` 错误的实际 `name` 是 `AI_TypeValidationError`。H4c 的共享范围是 `object`，实测 B 的 `isLoading` 始终为 false。H5 指南中的 `enum` 字段与响应的 `result` 字段不匹配。`elements` 包装能通过匹配的对象 schema。
- 安装版导出 `useObject`，同时保留已弃用的 `experimental_useObject` 别名。H2 按实验要求用仍受支持的 `experimental_throttle`，类型声明推荐 `throttle`。续接开关在 `DefaultChatTransport` 构造选项上，省略时默认 true。类型声明提供 `Chat.dispose()` 和可选 `ChatTransport.close`。

## 复现

环境为 Node `v24.22.1`、pnpm `10.34.6`、Playwright `1.65.2`、Playwright 自带 Chromium Headless Shell `159.0.8154.6`（revision 1255）。lockfile 格式版本为 `9.0`，实际解析为 `next@16.4.6`、`ai@7.0.187`、`@ai-sdk/react@4.0.192`、`react@19.3.1`、`react-dom@19.3.1`、`zod@4.6.7`、`typescript@7.0.2`、`vitest@5.1.0`、`tsx@4.23.15`、`@types/node@26.6.6`、`@types/react@19.3.0`、`@types/react-dom@19.3.0`、`@ai-sdk/provider@4.0.40`、`playwright@1.65.2`。

在本 demo 目录执行。浏览器缓存需在首次离线运行前准备好。浏览器下载失败时脚本可回退到 `/usr/bin/google-chrome`。本次使用 Playwright 自带 Chromium。启动参数使用 `chromiumSandbox: false`（Playwright 传 `--no-sandbox`）。服务端监听 `127.0.0.1` 的临时端口，页面无外部资源。测试等待流和检查点的超时约为 2.2 秒。启动、编译及关闭有独立的等待边界。

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm test
pnpm typecheck
NEXT_TELEMETRY_DISABLED=1 pnpm build
pnpm e2e
pnpm e2e:dev
pnpm analyze
```

在已准备好依赖及浏览器后，可用仅有 loopback 的网络命名空间运行同一批验证。

```bash
unshare -rn sh -ec 'ip link set lo up
  pnpm test
  pnpm typecheck
  NEXT_TELEMETRY_DISABLED=1 pnpm build
  pnpm e2e
  pnpm e2e:dev
  pnpm analyze'
```

冻结安装校验锁文件，typecheck 执行 `tsc --noEmit`，build 输出生产路由表。Vitest 通过 1 项 Node 直接调用测试，断言或执行失败时退出非 0。生产浏览器脚本输出 22 条场景观测，开发浏览器脚本输出 H3b。浏览器执行失败退出非 0，SDK 行为与预期的比较由 analyze 完成。analyze 读取合并观测，重算 `results/summary.json` 并打印 24 行结论。证据完整时退出 0，即使出现「不支持」。输入缺失、损坏或必需证据不足时退出非 0 并打印「无法运行」。首页在请求时读取生成的 summary。

复验出现过页面未就绪、服务端请求日志以及流式检查点的等待超时。浏览器脚本先用独立的 10 秒窗口等待客户端首个快照，再开始操作。日志轮询在截止时会再读取一次。场景超时后允许用新 runId 重跑一次，首次超时的 runId、耗时和错误保存在 `previousTimeout`。重跑仍超时则退出非 0。开发态预热页面和 GET 路由，再以新 runId 测双挂载。

一次 loopback 复验中，Node 直接调用 POST 测试的数组请求超时，响应体只包含部分 JSON。Node 测试现在省去 mock 的块间延迟，读完响应时检查中止信号。浏览器实验仍按原间隔发块。

另一次复验中，H5 array 在读取正在追加的 JSONL 日志时偶发解析错误。日志读取现在跳过空行，暂时忽略无法解析且未换行的末行，日志轮询会在下一次读取时重新检查；已换行的损坏记录仍会报错。

本次最终验证中，`pnpm test` 与 `pnpm e2e` 连续三轮退出 0，后两轮仅有 loopback。第一轮 H3c 断流对照触发一次超时重试并通过。表中采用最后一轮生产结果。开发态 H3b 也在仅有 loopback 的环境中通过。另用隔离输入验证了观测文件缺失、损坏、缺单个场景、缺 H1a abort 字段，四种情况均退出 1。

## 未覆盖

未接真实 provider、持久化续接存储、跨进程或重启续接、非 Chromium 浏览器。H3c 实际断流对照用可控的连接终止和模拟可见性，未覆盖物理断网或真实后台标签页。H3a 的无 submitted 闪烁结论针对 204。有可续接流时的状态序列见 H3c 对照和 H3e。

## 源码对照

- 自动续接注册、可见性、快照发布和内部实例卸载。 [use-chat.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/react/src/use-chat.ts)
- 每个消费者独立的 messages 订阅节流。 [chat.react.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/react/src/chat.react.ts)
- 网络错误判定、恢复状态和 dispose。 [chat.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/ui/chat.ts) [default-chat-transport.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/ui/default-chat-transport.ts) [chat-transport.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/ui/chat-transport.ts)
- SWR 共享缓存、提交替换、中止、最终校验及导出别名。 [use-object.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/react/src/use-object.ts) [React 导出](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/react/src/index.ts)
- 结构化输出的模型 schema 与纯文本提取。 [output.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/generate-text/output.ts) [to-text-stream.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/text-stream/to-text-stream.ts)

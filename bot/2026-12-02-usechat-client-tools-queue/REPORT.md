# AI SDK 客户端工具回填、自动续发、队列与结构化输出

实验使用 `@ai-sdk/react` 导出的 `Chat` 和 `DefaultChatTransport`。App Router 的 `POST /api/chat` 将 UI 消息转换成模型消息，再用 `streamText` 和本地实现的 `LanguageModelV4` 返回 UI 消息流。脚本按场景和请求序号返回工具调用、普通文本或间隔 100 ms 的六段文本。结构化输出脚本根据模型输入是否已有工具结果，在工具调用和分段 JSON 之间切换。全程使用模拟数据，无需 API key。

H1 及其对照通过真实的 Next dev 服务发送 HTTP 请求。测试在 `127.0.0.1` 启动随机端口，预热 POST 路由，结束后关闭进程组。其余 Chat 场景的自定义 fetch 直接调用同一个 POST handler，传递 abort signal。H3 preliminary 与 H6 在 Node 中直接调用 SDK。各 Chat 场景使用独立 runId，fetch 记录发出的请求，服务端将收到的请求、工具执行、流结束与 abort 事件写入 `.data/<runId>.jsonl`。测试汇合两侧观测并记录状态序列和带时间戳的快照。

## 结果

下表采用最终一次 loopback-only 运行写出的观测。状态缩写为 R = ready、S = submitted、T = streaming。耗时是整项用时，单次慢速流约 500 ms。首个 Chat 请求均为 `submit-message`，`messageId=null`。H4 中正常发送新消息的请求也使用这个组合。

| 场景 | 路径 | 结论 | 请求数 | 状态序列 | 耗时 | 关键观测 |
| --- | --- | --- | ---: | --- | ---: | --- |
| H1 | Next HTTP | 支持 | 2 | R → S → T → R → S → T → R | 64 ms | 第 2 次 `submit-message`，`messageId=assistant-1` 与首次助手 ID 一致，`getLocation=output-available`。最终仅 1 条助手消息。 |
| H1 control | Next HTTP | 支持 | 1 | R → S → T → R | 13 ms | 仅首个 `submit-message`，`messageId=null`。工具保持 `output-available`。 |
| H2 | direct POST | 支持 | 1 | R → S → T → R | 4022 ms | `addToolOutput` 2000 ms 超时，调用 stop 前为 `streaming`。stop 2000 ms 超时，末次记录为 `ready`，工具仍为 `input-available`。 |
| H3 | direct POST | 支持 | 2 | R → S → T → R → S → T → R | 316 ms | A 回填后与 B 回填前均为 1 次请求。B 延迟 300 ms。续发为 `submit-message` / `assistant-1`，A 为 `output-available`，B 为 `output-error`。 |
| H3 preliminary | Node | 支持 | — | — | 0 ms | `preliminary:true` 返回 false，`preliminary:false` 返回 true。 |
| H4a | direct POST | 支持 | 2 | R → S → T → R → S → T → R | 1018 ms | 生成中「第二条」只在队列中。首个回复在 508 ms 结束，第 2 次请求在 508 ms 发出，顺序为第一条 → 第二条。最终队列空。 |
| H4b | direct POST | 支持 | 3 | R → S → T → R → S → T → R → S → T → R | 1579 ms | stop 用时 1 ms。再观察 550 ms，队列仍有 1 条，仍为 1 次请求。发送「第三条」后按第一条 → 第二条 → 第三条发送，最终队列空。 |
| H4c | direct POST | 支持 | 2 | R → S → T → R → S → T → R | 519 ms | 队列从 1 条变为 0 条，首个回复被中止。第 2 次为 `regenerate-message`，`messageId=null`，请求历史里没有「第二条」。regenerate 用时 507 ms。 |
| H4d | direct POST | 记录 | 2 | R → S → T → S → T → R → T → R | 512 ms | 第 2 次请求在 5 ms 发出，首个回复在 507 ms 结束。两次请求重叠，首个请求未收到 abort。最终消息顺序为用户一 → 助手一 → 用户二 → 助手二。 |
| H5 | direct POST | 支持 | 1 | R → S → T → R | 307 ms | 判定等待 301 ms，开始后 2 ms 调用 stop，只有 1 次请求。 |
| H5 control | direct POST | 支持 | 2 | R → S → T → R → S → T → R | 611 ms | 判定等待 301 ms，发出第 2 次 `submit-message`，`messageId=assistant-1`，工具为 `output-available`。 |
| H6a | Node | 支持 | — | — | 6 ms | 1 步，工具执行 1 次，取 output 抛 `AI_NoOutputGeneratedError`。 |
| H6b | Node | 支持 | — | — | 2 ms | 2 步，工具执行 1 次，output 通过 schema。 |
| H6c | Node | 支持 | — | — | 44 ms | 2 步，工具执行 1 次，输出 3 个部分对象，字段数依次 1 → 2 → 3，最后一个为 `{"city":"杭州","degrees":23,"unit":"C"}`，最终 output 通过 schema。 |
| H7a | direct POST | 支持 | 2 | R → S → T → R → S → T → R | 11 ms | `approval-requested` → `approval-responded` → `output-available`，execute 1 次。第 2 次是 `submit-message` / `assistant-1`。 |
| H7b | direct POST | 支持 | 2 | R → S → T → R → S → T → R | 8 ms | `approval-requested` → `approval-responded` → `output-denied`，execute 0 次。第 2 次是 `submit-message` / `assistant-1`。 |

`results/observations.json` 包含两侧请求记录、状态及检查点、生成结果和超时。`results/summary.json` 由 analyze 根据观测重算，控制台列出每个子场景的结论。测试用约 2 秒的等待边界观测可能挂起的操作，H2 的两个超时由测试主动截断。可判定的反例归为「不支持」，缺证据归为「无法运行」，H4d 有足够观测时归为「记录」。analyze 对可读取且结构有效的观测退出 0，对缺失、无效 JSON 或观测格式损坏退出非 0。

## 复现

Node `v24.22.1`，pnpm `10.34.6`。lockfile 解析版本为 `next@16.4.6`、`ai@7.0.187`、`@ai-sdk/react@4.0.192`。额外钉住 devDependency `@ai-sdk/provider@4.0.40`，用于导入 V4 接口类型，与 lockfile 中 SDK 使用的 provider 版本一致。

在 demo 目录执行。

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
NEXT_TELEMETRY_DISABLED=1 pnpm build
pnpm analyze
unshare -rn sh -c 'ip link set lo up && pnpm test'
```

常规测试连续运行三次，每次通过 17 项。loopback-only 首次运行中 H4b 的一段计时异常延长至约 152 秒，Vitest 退出 1。随后在相同隔离条件下连续两次通过 17 项，退出 0。其他复现命令退出码均为 0。

独立复验（全新 detached checkout，`pnpm install --frozen-lockfile` 后）：install / test / typecheck / build / analyze 退出码均为 0；在 `unshare -rn`（`ip link set lo up`，`pnpm install --frozen-lockfile --offline` 使用本机 pnpm store）内五条命令同样均为 0；另在常规网络下连续 8 次、loopback-only 下连续 5 次 `pnpm test`，13 次全部通过 17 项，未复现上述约 152 秒的异常，原因仍未确定（怀疑是当时云机调度停顿，未证实）。另以缺文件、非法 JSON 和错误结构验证 analyze，各退出 1。

## 与任务书及文档的对照

- 所有有预期结论的子项均得到支持。H2 在 stop 调用前保持 `streaming`。调用 stop 后状态回到 `ready`，但观察窗口内 stop Promise 仍未完成。状态变化和 stop 完成是两项独立观测。
- H6a 抛出 `NoOutputGeneratedError`，实际的 `error.name` 带 SDK 前缀，为 `AI_NoOutputGeneratedError`。
- `addToolOutput` 的类型没有 `preliminary` 参数，因此 H3 用构造的 UI 消息直接验证 helper 的正反例。队列 API 和 `isStepCount` 使用任务书中的名称。

## 未覆盖

浏览器中的 React hook 生命周期、真实 provider、远端断线重连、生产部署，以及 H3 preliminary 输出经实际流式传输抵达客户端的过程。H4d 的重叠和 abort 结论来自直接调用 handler 的 transport 观测。

## 源码对照

- `AbstractChat` 的回填、停止、自动续发和入队逻辑。 [chat.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/ui/chat.ts)
- 流处理等待 `onToolCall`，串行执行器等待当前任务完成。 [process-ui-message-stream.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/ui/process-ui-message-stream.ts#L768-L780) [serial-job-executor.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/util/serial-job-executor.ts#L29-L55)
- 工具调用及审批响应的完成判定。 [工具调用 helper](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/ui/last-assistant-message-is-complete-with-tool-calls.ts) [审批响应 helper](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/ui/last-assistant-message-is-complete-with-approval-responses.ts)
- 结构化输出解析、output getter 与流式增量处理。 [generate-text.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/generate-text/generate-text.ts#L1930-L1950) [default-generate-text-result.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/generate-text/default-generate-text-result.ts#L124-L130) [stream-text.ts](https://github.com/vercel/ai/blob/2052b77ab22e6a6f86389752557e260db939d152/packages/ai/src/generate-text/stream-text.ts)

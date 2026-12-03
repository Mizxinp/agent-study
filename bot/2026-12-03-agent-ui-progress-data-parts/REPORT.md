# Agent 进度展示实验

这个 demo 用 Next.js Route Handler 向 `useChat` 发送进度、通知、工具调用和推理。固定数据场景用手写 UI message stream，模型场景用 `MockLanguageModelV4`。请求摘要、mock 收到的完整 prompt 和 `createUIMessageStream.onEnd` 的完整 `responseMessage` 逐行追加到 `.data/<runId>.jsonl`。JSONL 读取忽略未以换行提交的尾行，已提交行损坏会报错。刷新时页面从日志中恢复服务端保存的历史。

浏览器探针保存消息组件每次 React 提交的快照、每次 `onData`、出错时已有的消息和 Reasoning 定时采样。表中数据取自最后一次运行的 [observations.json](results/observations.json) 和 [summary.json](results/summary.json)。提交次数按包含至少一个 `data-progress` 的 React 提交计数，状态变化导致的提交也计入。

## 环境

- Node `v24.22.1`，pnpm `10.34.6`，Playwright `1.65.2`，Chromium headless shell `159.0.8154.6`（revision `1255`）。浏览器使用 `chromiumSandbox: false`，通过 `next start` 测试生产构建。
- Lockfile 格式 `9.0`。关键包为 `next@16.4.6`、`ai@7.0.188`、`@ai-sdk/react@4.0.193`、`@ai-sdk/provider@4.0.40`、`@ai-sdk/provider-utils@5.0.87`、`react@19.3.1`、`react-dom@19.3.1`、`zod@4.6.7`、`typescript@7.0.2`、`vitest@5.1.0`、`playwright@1.65.2`、`tsx@4.23.15`。
- Next.js 16.5.0 已发布，本轮沿用锁定的 16.4.6 以便与上一版 demo 比较。 [Next.js 16.5.0 release](https://github.com/vercel/next.js/releases/tag/v16.5.0)
- Reasoning 文件保留上游自动展开、一次性自动收起和 `Math.ceil` 计时代码。样式依赖换成受控 div、原生按钮、`pre` 和最小 Shimmer，并用本地 hook 提供受控与非受控的状态接口。 [AI Elements Reasoning 源码](https://github.com/vercel/ai-elements/blob/ca8be600bfd01b3131f9bf6134b51602a71f4374/packages/elements/src/reasoning.tsx)

## 结果

| 假设 | 结论 | 最后一轮的关键证据 |
| --- | --- | --- |
| H1 同 id 更新 | 支持 | `data-progress/p1` 最终 1 个，位置索引为 0，正文为 1。带正文的 4 次提交中，进度均在正文前。中间值仅为 `{"step":2}`，最终为 `{"step":3,"label":"完成"}`。无 id 的 `data-log` 有 3 个。id 为 `p1` 的 part 共 2 个，类型分别为 `data-progress` 和 `data-other`。 |
| H2 transient | 支持 | `onData` 收到 5 次 `data-notice`。消息快照、服务端 `responseMessage`、刷新后恢复的消息与 DOM 中均为 0 个。刷新恢复了原助手消息。 |
| H3 throttle | 记录 | 服务端每 10ms 更新同 id，合计 50 次。无节流时，`onData` 50 次，含进度的提交 50 次。设置 100ms 时，`onData` 50 次，含进度的提交 7 次。两组回调与界面最终值均为 50。提交次数可能随 React 批处理变化。 |
| H4 schema 错误 | 支持 | 两组都进入 `error`，各触发 1 次 `onError`，实际错误名为 `AI_TypeValidationError`。非法进度的 field 为 `message.parts[0].data`。非法 transient 的 field 为 `message.parts[2].data`。两组出错时均显示 `data-progress/p1` 的 `{"step":1}` 和状态为 `streaming` 的「校验前的文本」。后续「校验后的文本」均未显示。 |
| H5 迟到写入与天气对照 | 支持 | 300ms 定时回调在外层 `onEnd` 之后执行，写入未抛错，`data-late` 在 UI 流、`onData`、最终界面与持久化中均为 0。天气对照中，`finish` 的零基索引为 7，`data-weather` 更新为 8，相差 1 个 chunk。客户端与服务端各保留 1 个天气 part，值为 `{"status":"sunny"}`。 |
| H6 模型 prompt | 支持 | 默认组第二轮 mock prompt 的 assistant content 只有「Mock 正文」，进度文本 0 次。启用 `convertDataPart` 后，assistant content 依次为 `[进度] {"step":2}`、`[进度] {"step":2}`、「Mock 正文」，进度文本 2 次。每项均为独立 assistant content 数组，原样保存在结果中。 |
| H7 同 id 跨请求续发 | 记录 | 共 3 次 POST，其中 1 次由客户端工具输出触发续发。续发前持久化值为「调用前」，续发后仍为同一助手消息，只有 1 个 `p1`，值为「续发后」。新用户消息产生第二条助手消息，各自只有 1 个 `p1`，旧值仍为「续发后」，新值为「新一轮」。 |
| H8 Reasoning 计时 | 不支持 | 首次 `isStreaming` 持续 1507ms，之后间隔 505ms。工具实际耗时 501ms。间隔内保持展开，第二段无需重新展开。第二段 `isStreaming` 持续 805ms，结束后在 1098ms 时采样到收起。最终为 `Thought for 1 seconds`，刷新后为 `Thought for a few seconds`。 |
| H9 持久化形状 | 支持 | 首轮 `responseMessage` 保留 1 个进度值 `{"step":2}`，transient 为 0。推理 part 的 `providerMetadata` 是 `{"test":{"signature":"x"}}`，下一轮转换输出和 mock 收到的 reasoning `providerOptions` 均是同一结构。 |

### 与任务书预期的差异

- H4 的实际错误名包含 `AI_` 前缀，两种数据的校验失败均中断回复。已存在的进度 part 使用自身索引，新 transient part 使用当前 parts 末尾索引。 [数据校验和 transient 分支](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui/process-ui-message-stream.ts#L1067-L1118)
- H6 的转换组还观测到同一进度文本出现两次。此场景先写进度，再 merge 模型的 UI 流。模型 `start` 到来前，客户端已提交只含进度的助手消息。随后带新 id 的助手消息也包含该进度，第二轮请求把两条都发给服务端，所以 prompt 里保留了两份转换结果。 [start 处理](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui/process-ui-message-stream.ts#L1003-L1035) · [模型消息转换](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui/convert-to-model-messages.ts#L311-L318)
- H7 的续发流用 `start-step` 划出新步骤。自动续发谓词只读取最后一步的工具调用，已有输出的客户端工具保留在前一步。 [自动续发谓词](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui/last-assistant-message-is-complete-with-tool-calls.ts)
- H8 的 mock 按 100ms 间隔给出 15 个、8 个 reasoning delta，中间执行配置为 500ms 的服务端工具。总共获得 43 个采样，每 100ms 读一次 `isOpen` 和触发器文本。收起时刻按 1000ms ± 300ms 判定，允许采样相位和调度延迟。首段结束后的 505ms 空档内，第二段启动使待执行的收起定时器被清理，`hasAutoClosed` 仍为 false，于是一次性自动收起发生在第二段结束后。触发器在两段之后分别显示 `Thought for 2 seconds` 与 `Thought for 1 seconds`，最终 N 为 1，与第二段耗时向上取整一致。 [Reasoning 计时与定时器](https://github.com/vercel/ai-elements/blob/ca8be600bfd01b3131f9bf6134b51602a71f4374/packages/elements/src/reasoning.tsx#L55-L122)
- H8 以首次 `isStreaming=true` 为时间原点。React 提交快照中，第一段 part 在约 `[2012ms, 2818ms)` 处于 `done`，合并后的 Reasoning 在该区间处于 `isStreaming=true`。其余区间未观测到矛盾。采样在 15ms 首次观察到展开，在 3916ms 观察到收起。区间端点和持续时间各自四舍五入到毫秒。 [Reasoning part 状态处理](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui/process-ui-message-stream.ts#L555-L605)

## 运行

在本目录用预填充的 pnpm store 和已缓存的 Chromium headless shell 执行。脚本只访问本地 Next.js 实例。也可用 `pnpm exec next start` 打开页面，选择场景并发送消息。

```sh
pnpm install --offline --frozen-lockfile
export NEXT_TELEMETRY_DISABLED=1
pnpm test
pnpm typecheck
pnpm build
pnpm e2e
pnpm analyze
```

- `pnpm test` 输出 Vitest 通过，覆盖 H1/H2/H4/H5/H6/H9 的流级断言和 JSONL 尾行处理。`pnpm typecheck` 无诊断，`pnpm build` 生成生产构建。
- `pnpm e2e` 逐场景输出 `Observing`，结束时输出 `Saved observations from Chromium` 并重写 `results/observations.json`。覆盖 H1–H8，另采集 H9 的下一轮 prompt。
- `pnpm analyze` 按 H 输出结论表和指标，更新 `results/summary.json`。证据缺失或损坏时打印「无法运行」并以非零状态退出。「不支持」是正常观测结果，退出状态为成功。

## 源码对照

- 同 type 和 id 更新、schema 验证及 transient 的回调顺序。 [vercel/ai 的 UI 流处理](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui/process-ui-message-stream.ts#L1067-L1118)
- writer 关闭后的入队处理、merge 与结束回调。 [createUIMessageStream](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui-message-stream/create-ui-message-stream.ts#L97-L205) · [streamText 的结束处理](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/generate-text/stream-text.ts#L1950-L2040)
- 持久化推理的 `providerMetadata` 转为 `providerOptions`。 [convertToModelMessages](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui/convert-to-model-messages.ts#L223-L233)

## 未覆盖

- 真实推理模型的 reasoning 分段形态，包括 Anthropic、OpenAI 和 DeepSeek。
- 断线续接时 transient 是否重放。

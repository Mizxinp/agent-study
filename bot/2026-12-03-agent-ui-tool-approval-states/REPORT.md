# AI SDK v7 工具状态与审批卡片实验

本 demo 用 Next.js App Router、`useChat` 和本地 mock 重现工具审批。页面用 AI Elements 的 Tool 与 Confirmation 展示真实 UI part。H2 单独用手写 UI stream 把自动审批的等待窗口拉到 800 ms，以便在浏览器里点击 Reject。所有工具只返回固定数据并计数。

从指定提交下载了 Tool 和 Confirmation。副本保留状态标签、Confirmation 显隐和 ToolOutput 判空逻辑，显示层用原生 HTML、文本图标和 `pre` 代替原依赖。实验保留旧审批卡片及其按钮，以复现 H3/H4。组件目录附上游 Apache-2.0 许可声明。 [Tool 源码](https://github.com/vercel/ai-elements/blob/ca8be600bfd01b3131f9bf6134b51602a71f4374/packages/elements/src/tool.tsx) · [Confirmation 源码](https://github.com/vercel/ai-elements/blob/ca8be600bfd01b3131f9bf6134b51602a71f4374/packages/elements/src/confirmation.tsx)

服务端按 `runId` 写入 `.data/<runId>.jsonl`。每次 POST 都有独立 `requestId`，用来关联请求体摘要、`convertToModelMessages` 的完整输出、mock 实际收到的完整 prompt、工具执行计数和错误名。H2 手写流用 `fixture` 事件标记模型未参与。JSONL 读取以换行结束的记录为准，容忍追加过程中尚未写完的末行。提交的 [observations.json](results/observations.json) 还包括 React 提交序列、DOM 检查与 Node 读取的原始 UI 流。[summary.json](results/summary.json) 是分析脚本从观测导出的数值。

## H1–H8 结果

| 假设 | 结论 | 提交证据 |
| --- | --- | --- |
| H1 自动审批的提交可见性 | 记录 | 未设 throttle 时共 5 次 React 提交，A、B 的自动待审批状态均出现 0 次。50 ms 时共 8 次提交，A、B 均出现 1 次。 两组最终均为 A `output-available`、B `output-denied`，`isAutomatic` 均为 true，分别保留 `Allow policy`、`Deny policy`。A 有签名且执行 1 次，B 无签名且执行 0 次。Node 流的两组 request/response 间各有 0 个 chunk。 |
| H2 自动审批可被客户端短暂改写 | 支持 | Reject 可见，1 次 POST。有工具的提交依次为 `approval-requested`（未决定）、`approval-responded`（false）、`output-available`（true）。 |
| H3 新消息越过待审批调用 | 支持 | 第二轮 mock prompt 中 `deleteAsset` tool-call、approval-request、approval-response、tool-result 各 0 个。前两次 POST 合计执行 0 次。旧卡片仍为 `approval-requested`，Approve 可见。 |
| H4 晚点批准旧卡片 | 记录 | 旧 part 变为 `approval-responded`，approved=true，新增 POST 为 0。发第三条用户消息后累计 3 次 POST，执行 0 次。第三轮转换后的消息含 1 个 tool-call、1 个 approval-request、1 个 approval-response、0 个 tool-result。第三轮 mock 调用 0 次，SDK 错误为 `AI_MissingToolResultsError`。 |
| H5 审批后自动续发 | 支持 | 未配置 helper 时 1 次 POST、执行 0 次、停在 `approval-responded`。配置 helper 时 2 次 POST、执行 1 次、最终 `output-available`。 |
| H6 同一步混合批次 | 支持 | 混合组首轮 lookup 已输出、deleteAsset 待审批。续发后两者均已输出，共 2 次 POST。lookup 两次请求的执行数为 1、0，deleteAsset 为 0、1。双审批组批准首个后仍为 1 次 POST，第二个仍待审批。批准第二个后累计 2 次 POST，两个工具最终均输出且各执行 1 次。 |
| H7 ToolOutput 假值判空 | 支持 | 4 个工具各执行 1 次，均为 `output-available`。`0`、`false`、`""` 的 Result 区块各 0 个，`{"ok":true}` 的 Result 区块为 1 个。 |
| H8 状态穷尽 | 支持 | `renderToolPart` 穷尽 7 个状态，默认分支用 `const _x: never = part` 约束，`tsc --noEmit` 退出码为 0。 |

安装的 `ai@7.0.188` 类型声明中，`ToolUIPart` 经 `UIToolInvocation` 展开的全部状态为 `input-streaming`、`input-available`、`approval-requested`、`approval-responded`、`output-available`、`output-error`、`output-denied`。 [SDK UI 类型](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui/ui-messages.ts#L321-L440)

## 与预期的差异

- H1 的 UI 流中请求和响应相邻。50 ms throttle 下，浏览器仍有机会提交自动待审批状态，且可见次数随复跑变化。React 快照反映客户端各次提交，chunk 间隔反映服务端发流顺序。 [自动审批分支](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/generate-text/execute-tools-from-stream.ts#L148-L215) · [UI part 更新](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui/process-ui-message-stream.ts#L820-L878)
- H4 的孤儿 tool call 出现在 SDK 的转换结果中。SDK 在准备调用时抛出 `AI_MissingToolResultsError`，第三轮 mock 因此没有收到 prompt。H3 中仍未批准的旧 part 则已被转换器过滤。 [历史消息转换](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui/convert-to-model-messages.ts#L63-L86) · [审批收集](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/generate-text/collect-tool-approvals.ts#L33)
- H2、H3、H5、H6、H7 和 H8 符合任务书预期。晚点点击旧卡只更新本地历史，续发 helper 检查最后一条助手消息的最后一个 step。 [客户端审批更新](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui/chat.ts#L853-L930) · [续发 helper](https://github.com/vercel/ai/blob/52a423fb060fb6526ca0d53655c2508aa33f3564/packages/ai/src/ui/last-assistant-message-is-complete-with-approval-responses.ts)

## 环境与复跑

- Node `24.22.1`，pnpm `10.34.6`，Playwright `1.65.2`，Chromium Headless Shell `159.0.8154.6`（revision `1255`，`chromiumSandbox: false`）。
- lockfile 格式 `9.0`，解析版本为 `next@16.4.6`、`ai@7.0.188`、`@ai-sdk/react@4.0.193`、`@ai-sdk/provider@4.0.40`、`@ai-sdk/provider-utils@5.0.87`、`react@19.3.1`、`react-dom@19.3.1`、`zod@4.6.7`、`typescript@7.0.2`、`vitest@5.1.0`、`playwright@1.65.2` 和 `tsx@4.23.15`。Next.js 16.5.0 已发布，本轮保留 16.4.6 以便横向比较。 [Next.js 16.5.0 release](https://github.com/vercel/next.js/releases/tag/v16.5.0)

在本目录执行以下命令。离线复跑需要预先缓存锁定包和 Playwright 的 Chromium Headless Shell。工作区的 store 为 `/workspace/.pnpm-store/v10`，浏览器从 Playwright 默认缓存读取。mock 不需要 API key。

```bash
pnpm install --offline --frozen-lockfile
pnpm test
pnpm typecheck
NEXT_TELEMETRY_DISABLED=1 pnpm build
pnpm e2e
pnpm analyze
```

`test` 应通过 3 项断言用例。`e2e` 用 Playwright 启动 `next start`，运行 H1–H7 的 9 个浏览器场景并重新写入观测文件。`analyze` 打印 H1–H8 的结论表并生成摘要。缺失或损坏的证据会打印「无法运行」并以非 0 退出，有效证据得出「不支持」时退出 0。若想手动操作生产页面，可在构建后运行 `pnpm exec next start`，访问首页并选择对应场景。

## 未覆盖

未用真实 provider 验证 OpenAI、Anthropic 等对孤儿 tool call 的反应，也未测试跨标签页审批竞争。

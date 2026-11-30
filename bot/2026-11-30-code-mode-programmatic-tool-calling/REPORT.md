# Programmatic Tool Calling 离线验证

用 AI SDK 的 `MockLanguageModelV4` 在同一套合成库存夹具上驱动 `generateText` 和 `streamText`。流式入口消费完整事件流后再读结果。provider 工具使用官方 `anthropic.tools.codeExecution_20260120()`，客户端库存工具在本地执行并记录次数。循环设置 `isStepCount(8)`，测试阻断并检查 `fetch`，全程零次调用。脚本模型返回预设协议事件，容器中的代码与模型采样均未运行。

测试写入 [observations.json](results/observations.json)。`pnpm analyze` 只读取该观测文件，判定后写入 [summary.json](results/summary.json)。Next.js App Router 静态首页展示汇总表。

## 结果

H1–H5 均跑了 `generateText` 和 `streamText`，下表中的循环数字为每条入口各自的观测。H4 映射子项把 `generateText` 截获的工具参数直接交给官方 `@ai-sdk/anthropic/internal` 的 `prepareTools`。

| 假设 | 结论 | 观测 |
| --- | --- | --- |
| H1 · P0 延迟 provider 工具续跑 | 支持 | 模型调用 5 次，执行 4 次，5 步。逐步模型调用各 1 次，客户端执行次数为 `[1, 1, 1, 1, 0]`。前 4 步为 `tool-calls`，第 5 步为 `stop`，并收到首步 `program-1` 的 provider 结果。首步只有 provider 调用的对照在启用延迟标志时跑 2 步并收到结果，关闭时跑 1 步，两组客户端执行均为 0。 |
| H2 · P0 中断优先 | 支持 | 模型调用 1 次，执行 0 次，1 步，`finishReason: interrupted`。首步记录 provider 调用，结果尚未到达。 |
| H3 · P0 审批优先 | 支持 | 模型调用 1 次，执行 0 次，1 步，`finishReason: tool-calls`，`stoppedBy: approval`。输出包含 `stock-1` 的 `tool-approval-request`，provider 结果尚未到达。 |
| H4 · P0 工具选项透传 | 支持 | 两条入口的首个模型请求中，`read_stock` 的 `providerOptions.anthropic.allowedCallers` 都是 `['code_execution_20260120']`。 |
| H4 · 映射子项 | 支持 | 官方 `prepareTools` 输出 `allowed_callers: ['code_execution_20260120']`，beta 集合包含 `advanced-tool-use-2025-11-20`。 |
| H5 · P0 容器 ID 转发 | 支持 | 首步返回 `providerMetadata.anthropic.container.id = local-container-01`。使用官方 `forwardAnthropicContainerIdFromLastStep` 时，首个请求没有 ID，第 2 至 5 个请求的 `providerOptions.anthropic.container.id` 均为 `local-container-01`。省略 `prepareStep` 时，5 个请求都没有容器 ID。 |
| H6 · P1 先过滤再入历史 | 支持 | 10,000 行中有 250 行缺货。放入全文的历史 A 为 **537,821** 个 UTF-16 代码单元，只放缺货数量和前 5 行的历史 B 为 **611**，减少 **99.89%**。 |

H6 对两组完整的 `ModelMessage[]` 运行 `JSON.stringify(messages).length`。两组有同一条用户消息、同一个工具调用和相同的工具结果结构，只替换结果值。这个百分比衡量合成历史的本地序列化体积，无分词、模型推理或账单数据。官方的 38% 和 98.7% 来自其他测量，本轮未复验。

## 固定源码对照

- 两条入口分别登记和清除待返回的 provider 调用。中断与客户端未完成的工具调用先于延迟续跑判断。[generateText 续跑条件](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/ai/src/generate-text/generate-text.ts#L984-L1009) · [generateText 登记和清除](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/ai/src/generate-text/generate-text.ts#L1726-L1754) · [streamText 登记、清除与续跑](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/ai/src/generate-text/stream-text.ts#L3606-L3673)
- SDK 保留函数工具的 `providerOptions`。Anthropic 适配器把 `allowedCallers` 映射成 `allowed_callers` 并加入 beta，`prepareTools` 由内部入口导出。[SDK 工具准备](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/ai/src/prompt/prepare-tools.ts#L48-L59) · [Anthropic 映射](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/anthropic/src/anthropic-prepare-tools.ts#L99-L147) · [内部导出](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/anthropic/src/internal/index.ts#L14)
- 官方容器转发函数从后向前寻找最近的容器 ID，所以只在第 1 步返回元数据也能供第 2–5 步读取。[官方辅助函数](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/anthropic/src/forward-anthropic-container-id-from-last-step.ts#L11-L36)
- AI SDK 文档和固定版本的类型仍将 `20250825` 列入 PTC 相关版本。Anthropic 文档说 PTC 从 `20260120` 开始，并允许 `20260120` 与 `20260521` 在 `allowed_callers` 中互换。固定 SDK 的类型联合尚无 `20260521`。本轮采用 `20260120`，并实测 SDK 适配器仍产生 advanced-tool-use beta。[固定 SDK 类型](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/anthropic/src/anthropic-prepare-tools.ts#L19-L23) · [AI SDK Anthropic 文档](https://ai-sdk.dev/providers/ai-sdk-providers/anthropic#programmatic-tool-calling) · [Anthropic PTC 文档](https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling#the-allowed_callers-field) · [Anthropic 代码执行版本](https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool#tool-versions)
- 本轮循环与源码笔记的核心预期一致。上游骰子测试外层标题写执行 4 次，固定提交的快照实际有 8 项。本轮库存夹具每个中间步骤只调用一次客户端工具，执行 4 次。[上游测试标题和快照](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/ai/src/generate-text/generate-text.test.ts#L10885-L10914)

## 复现

实测 Node.js `v24.22.1`，pnpm `10.34.6`。[lockfile](pnpm-lock.yaml) 解析为 `ai@7.0.184`、`next@16.4.6`、`@ai-sdk/anthropic@4.0.111`、`react@19.3.1`、`react-dom@19.3.1` 和 `zod@4.6.7`。开发依赖精确钉为 TypeScript 7.0.2、Vitest 5.1.0、tsx 4.23.15、@types/node 26.6.6、@types/react 19.3.0、@types/react-dom 19.3.0。

```sh
cd bot/2026-11-30-code-mode-programmatic-tool-calling
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
NEXT_TELEMETRY_DISABLED=1 pnpm build
pnpm analyze
```

五条命令实测均退出 0。测试报告 1 个用例通过并重写观测文件，构建静态预渲染首页 `/`，汇总命令打印 7 行「支持」并重写汇总文件。构建读取当前已有的汇总文件。如果修改了实验并希望首页展示新观测，在构建前运行 `pnpm analyze`。依赖就绪后，测试、汇总和构建均可离线运行。

## 覆盖范围

H6 已完成。本轮未覆盖真实 Anthropic 端点的路由、计费 token、任务准确率、Haiku 4.5 的退化行为、Claude Code 实验性 Code Mode、跨进程容器恢复，以及批准后恢复工具执行。

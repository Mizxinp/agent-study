# Mastra 1.86.0 默认停步与工作流审批恢复

在同一个 Node 进程里，用公开的脚本模型持续请求本地 `tick` 工具，并用单步工作流观察批准前后的计数器和内存账本。Next.js 页面复用工作流实验的实现。证据来自 Vitest 生成的 `results/observations.json`，由 `scripts/analyze.ts` 读取并生成 `results/summary.json`。

## 实测结果

| 假设 | 结论 | 关键观测 |
| --- | --- | --- |
| H1a 普通 `generate()` 默认停步 | 支持 | 5 步、5 次模型调用、5 次工具执行。 |
| H1b 普通 `stream()` 默认停步 | 支持 | 消费完整流后为 5 步、5 次模型调用、5 次工具执行。终止事件的 `stopCause` 为 `max_steps`。 |
| H1c 停止原因与警告 | 记录 | 两个入口的 `finishReason` 均为 `tool-calls`，无警告。`generate()` 的 `onChunk` 未交付 `finish` 事件。结合持续调用工具的脚本、5 步观测和源码，将其归因为默认上限。 |
| H2a 仅传第 8 步触发的 `stopWhen` | 支持 | 8 步，`finishReason: tool-calls`，无警告。谓词依次收到步数 1–8，工具在第 5、6 步均实际执行，证明循环跨过了默认的第 5 步。 |
| H2b `maxSteps: 6`，`stopWhen` 在第 3 步触发 | 支持 | 第 3 步停止，谓词最后收到 3，`finishReason: tool-calls`，无警告。 |
| H2c `maxSteps: 4`，`stopWhen` 在第 10 步触发 | 支持 | 第 4 步停止，谓词最后收到 4，`finishReason: tool-calls`，无警告。 |
| H3a 首次运行挂起 | 支持 | `start()` 返回 `suspended`，计数器为 1，账本写入 0 次。 |
| H3b 批准并恢复 | 支持 | `resume({ resumeData: { approved: true } })` 返回 `success`，计数器为 2，账本写入 1 次，条目为 `demo-approval`。 |
| H3c 批准后才计数 | 记录 | 挂起时计数器为 0、写入 0 次。批准后计数器为 1、写入 1 次。这个计数器只覆盖通过批准判断的执行。 |
| H4 DurableAgent 默认停步 | 支持 | 使用原生 `durable: { executionEngine: 'default' }` 配置。`generate()` 和完整消费的 `stream()` 各 5 步、5 次模型调用、5 次工具执行，`finishReason` 均为 `tool-calls`，无警告。流式终止事件的 `stopCause` 为 `max_steps`。`generate()` 未通过 `onChunk` 交付 `finish` 事件。 |

测试对齐 `result.steps`、模型调用次数和工具实际执行序列。自定义谓词按 Mastra 的口径过滤 `finishReason === 'retry'` 的步骤，本次观测中各步均为 `tool-calls`，未出现重试。模型在每步都请求工具，外加 8 秒中止信号和 12 次模型调用保护；观察到的停步均早于保护阈值。警告取自 Mastra logger 的 `warn` 消息和输出的 `warnings` 字段，所有实验两处均为空。

H2 的两组组合实测支持「任一条件满足即停」。H3 通过内存计数器和账本内容取证，覆盖同一进程内同一个 run 的一次批准恢复。H4 使用 core 的 `InMemoryStore` 和 Mastra 默认的 `EventEmitterPubSub`。Durable 配置另将事件缓存清理窗口设为 20 毫秒以缩短测试进程等待。真实模型路由、多进程认领、租约与崩溃恢复均在本轮范围之外。

## API 与源码对照

- 发布包公开导出 `@mastra/core/test-utils/llm-mock` 的 `MastraLanguageModelV2Mock` 和 `createMockModel`。实验用前者同时实现 `doGenerate` 和 `doStream`。普通 `generate()` 会调用 V2 mock 的 `doGenerate`。首次探针只实现 `doStream` 时收到 `Error: Not implemented`，补齐后通过。该子路径的运行时导出还包含 `MockProvider` 和 `simulateReadableStream`。V3 mock 未从该子路径导出。 [包子路径导出](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/package.json#L724-L733) · [mock 导出](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/test-utils/llm-mock.ts#L7-L10)
- Agents 概述将停步条件称为可选。1.86.0 在两个选项均省略时补上 5 步；只传 `stopWhen` 时使用该条件；同时传数字 `maxSteps` 时按 OR 组合。 [官方概述](https://mastra.ai/docs/agents/overview.md) · [选择逻辑](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/llm/model/model.loop.ts#L174-L184) · [重试过滤](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/llm/model/model.loop.ts#L25-L31)
- 流式终止事件公开了两层原因。模型最后一轮响应的原因为 `stepResult.reason`，循环结束的原因为可选的 `stopCause`。这是源码笔记之外的可观测字段。 [终止事件类型](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/stream/types.ts#L307-L315) · [默认循环的 finish 事件](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/loop/workflows/stream.ts#L600-L613) · [Durable 流适配](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/agent/durable/stream-adapter.ts#L940-L947)
- `createWorkflow`、`createStep`、`createRun`、`start`、`suspend` 和 `resume` 与文档示例一致。只有一个挂起步骤时，`resume()` 可省略 `step`。处理器选取当前恢复载荷，将 `resumeData` 和 `suspendData` 传入重新调用的 `execute`。 [官方审批文档](https://mastra.ai/docs/workflows/suspend-and-resume.md) · [选择恢复载荷](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/workflows/handlers/step.ts#L162-L175) · [传入恢复数据](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/workflows/handlers/step.ts#L595-L597) · [调用 execute](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/workflows/handlers/step.ts#L380-L388)
- `@mastra/core/agent/durable` 也公开导出 `createDurableAgent`，本实验选用文档中的原生配置入口。原生入口和文档一致，`stream()` 直接返回流输出。两个入口分别分派到 Durable 路径，Durable 循环在调用省略预算时读取默认常量 5。 [官方 Durable 文档](https://mastra.ai/docs/harness/durable-agents.md) · [generate 分派](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/agent/agent.ts#L10772-L10777) · [stream 分派](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/agent/agent.ts#L11720-L11728) · [默认预算读取](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/agent/durable/workflows/durable-loop-builder.ts#L279-L283) · [默认常量](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/agent/durable/constants.ts#L36-L38) · [默认 PubSub](https://github.com/mastra-ai/mastra/blob/05cad114ab838c3248e21dd8673203c636611cb1/packages/core/src/mastra/index.ts#L1882-L1886)

## 复验

环境使用 Node `v24.22.1` 和 pnpm `10.34.6`。在 demo 目录执行以下命令，五条均退出 0。测试通过 9 项，Next 构建预渲染首页，analyze 打印结论表并更新 JSON。首次安装需要可访问的包源或已有的 pnpm 缓存，安装后的实验、构建和分析使用本地资源。

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
NEXT_TELEMETRY_DISABLED=1 pnpm build
pnpm analyze
```

构建后可执行 `NEXT_TELEMETRY_DISABLED=1 pnpm exec next start`，在首页依次点击「发起审批」和「批准并恢复」。已用无头 Chrome 复验状态和计数依次为 `未发起 / 0 / 0`、`suspended / 1 / 0`、`success / 2 / 1`。页面待审批 run 存在当前服务进程中，十分钟后过期。

## 锁定依赖

锁文件实际解析 `@mastra/core@1.86.0(zod@4.6.7)`，其传递依赖包含 `@mastra/schema-compat@1.4.1(zod@4.6.7)`。内存存储和 PubSub 都由 core 提供，无额外 Mastra 直接依赖。应用直接依赖为 `next@16.4.6`、`react@19.3.1`、`react-dom@19.3.1` 和 `zod@4.6.7`，以及上述 core。

开发依赖为 `typescript@7.0.2`、`vitest@5.1.0`、`tsx@4.23.15`、`@types/node@26.6.6`、`@types/react@19.3.0` 和 `@types/react-dom@19.3.0`。首次冻结安装报告 `Ignored build scripts: esbuild@0.28.2.`，五项验证均可运行。

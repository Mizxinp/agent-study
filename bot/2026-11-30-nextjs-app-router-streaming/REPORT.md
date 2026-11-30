# Next.js App Router 流式响应实验

在共享 Linux 云机上，用 Node.js 运行 Next.js Route Handler。Vitest 在临时端口启动 `next dev`，预热 `/api/stream`，随后通过 loopback HTTP 读取数据、触发断开并关闭服务器。默认路由返回两块文本，生产者在首块之后等待 250 ms。协议头和断开场景使用 AI SDK 的 UI message SSE，断开场景由 `MockLanguageModelV4` 发出一条 text delta 并等待中止信号。H3 单独在进程内测 SDK 的 `Response` 返回和 body 首次可读时间。

服务端把事件写到每次运行专用的 `.data/` JSONL 文件。客户端与服务端使用同一台 Linux 主机的单调时钟，Vitest 写入 [原始观测](results/observations.json)。`pnpm analyze` 根据实际字段和事件顺序重算 [汇总](results/summary.json)。`checks` 中的 `false` 表示观测未满足断言，`null` 表示缺少判定所需证据。缺证据或采集失败、观测反例、通过分别标为「无法运行」「不支持」「支持」。本次五项都有可判定的证据。

## 结果

| 假设 | 结论 | 实测 |
| --- | --- | --- |
| H1 · HTTP 分块 | 支持 | 首块入队为 0 ms，客户端在 1.466 ms 读到首块。末块在 250.895 ms 入队，客户端在 252.040 ms 读到末块，两次读取相隔 250.574 ms。 |
| H2 · UI message stream 协议头 | 支持 | 直接创建的 `Response` 与 HTTP 响应都包含 `content-type: text/event-stream`、`cache-control: no-cache`、`x-vercel-ai-ui-message-stream: v1`、`x-accel-buffering: no` 和 `connection: keep-alive`。HTTP 另含 `content-encoding: gzip`、`transfer-encoding: chunked`、`vary` 和 `date`。 |
| H3 · tee 副路不阻塞响应 | 支持 | 副路回调开始为 0 ms，配置至少等待 200 ms。`Response` 在 0.292 ms 返回，主路在 0.484 ms 首次可读，副路在 200.912 ms 完成。 |
| H4 · HTTP 断开与 `onEnd` | 支持 | 两个客户端都在读到首个 `text-delta` 后中止请求，模型和 SDK 均观测到 abort。A 无副路，断开后 5.238 ms 触发 `onEnd`，字段为 `isAborted: false`、`isCancelled: true`、`outcome.status: "unknown"`。B 使用官方 `consumeStream`，断开后 1.679 ms 触发 `onEnd`，字段为 `isAborted: true`、`outcome.status: "aborted"`，`isCancelled` 为 `undefined`，JSON 中缺省。 |
| H5 · `after()` 两条路径 | 支持 | 以首块入队为 0 ms。A 的 handler 在 0.054 ms 返回，首块在 1.466 ms 到达，服务端在 250.996 ms 关闭 body，回调在 252.039 ms 执行，客户端在 252.150 ms 读到 EOF。B 的 Promise 在 −0.514 ms 启动，客户端读到 EOF 后在 252.249 ms 请求优雅关停，Promise 在 500.331 ms 完成，Next CLI 在 553.977 ms 以退出码 0 退出。 |

H4 把 Next 的 `request.signal` 传入 `streamText`，假模型监听收到的信号。相对客户端断开，A 的请求信号和模型信号分别在 3.783 ms 和 4.252 ms 触发，B 分别在 0.694 ms 和 0.840 ms 触发。两种 `onEnd` 结果与上游 HTTP 测试及停止流文档一致。 [SDK 取消测试](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/ai/src/ui-message-stream/ui-message-stream-cancellation.node.test.ts#L244-L261) · [Stopping Streams](https://ai-sdk.dev/docs/advanced/stopping-streams)

H5 的回调在服务端关闭 body 后执行，本次测量中比客户端读到 EOF 早 0.111 ms。笔记用 Web 响应的 `trackStreamConsumed` 解释关闭，这次 Node Route Handler 走的是模板中的 `res.on('close')`。官方 `after` 文档的描述针对函数回调，已启动的 Promise 会在注册时交给 `waitUntil`，本地 Next 服务器关停时会等待已注册的任务。H5 为 Next CLI 的子进程关停预留了 2 秒。 [Node Route Handler 模板](https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/build/templates/app-route.ts#L295-L316) · [Web 流关闭](https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/server/web/web-on-close.ts#L21-L36) · [Promise 注册](https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/server/after/after-context.ts#L55-L93) · [回调队列](https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/server/after/after-context.ts#L139-L162) · [Next 本地 waitUntil](https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/server/next-server.ts#L2345-L2350) · [Next CLI 关停时限](https://github.com/vercel/next.js/blob/v16.4.6/packages/next/src/cli/next-dev.ts#L118-L133) · [after 文档](https://nextjs.org/docs/app/api-reference/functions/after)

H1 的时间戳来自客户端的 `ReadableStream` 读取与服务端入队。H2 的默认头由 SDK 生成。H3 对应 SDK 对 SSE 流调用 `tee()` 后直接调用旁路消费者，再构造主路响应；官方 `consumeStream` 会持续读完传入分支。 [Route Handler 流式文档](https://nextjs.org/docs/app/api-reference/file-conventions/route#streaming) · [协议头源码](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/ai/src/ui-message-stream/ui-message-stream-headers.ts#L1-L7) · [响应与 tee 源码](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/ai/src/ui-message-stream/create-ui-message-stream-response.ts#L31-L49) · [consumeStream 源码](https://github.com/vercel/ai/blob/71aa4dd03a840c9a98bc7426402a96fb9fe147c2/packages/ai/src/util/consume-stream.ts#L13-L43)

## 复现

实测版本为 Node.js `v24.22.1`、pnpm `10.34.6`。锁文件解析的直接依赖为 `ai@7.0.184`、`next@16.4.6`、`react@19.3.1`、`react-dom@19.3.1`、`zod@4.6.7`、`typescript@7.0.2`、`vitest@5.1.0`、`tsx@4.23.15`、`@types/node@26.6.6`、`@types/react@19.3.0`、`@types/react-dom@19.3.0`。

```sh
cd bot/2026-11-30-nextjs-app-router-streaming
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
NEXT_TELEMETRY_DISABLED=1 pnpm build
pnpm analyze
```

首次安装可以联网。依赖就绪后，本次在只有 loopback 的 Linux 网络命名空间中执行了上述五条命令，均退出 0。Vitest 输出一个通过的实验用例并更新原始观测，Next 构建列出动态路由 `/api/stream`，analyze 输出 H1–H5 的结论表并更新汇总。毫秒值取决于运行时调度，以每次生成的文件为准。pnpm 报告跳过了 `esbuild@0.28.2` 的安装脚本，五条命令均正常完成。

## 未覆盖

真实 Anthropic / OpenAI 模型与 API、Vercel 部署及 `supportsCancellation`、Redis / `resumable-stream` 断线恢复、Server Action SSE、反向代理缓冲、`next start` 的生命周期、`after` 回调在断开或异常路径的行为。H5 覆盖本地开发服务器的正常响应和随后发起的优雅关停。 [AI SDK Next.js 入门](https://ai-sdk.dev/docs/getting-started/nextjs-app-router) · [可恢复流文档](https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams)

# Spring AI 2.1.0 工具调用上限与整批审批暂停

## 实验方法

Java 21 / JUnit 直接驱动 Spring AI 的 `ChatClient`，用本地脚本 `ChatModel` 发出工具请求，并记录模型收到的 prompt。工具回调只更新内存计数。H1、H2 和 H6 使用自动注册的顾问。审批实验显式把同一个默认配置的管理器交给顾问及恢复代码。测试写入 [原始观测](results/observations.json)，`scripts/analyze` 按计数、prompt、返回元数据和异常生成 [结论](results/summary.json)。

## 实测结果

| 假设 | 结论 | 关键观测 |
| --- | --- | --- |
| H1a 默认单工具上限 | 支持 | `call()` 执行 `tick` 40 次。模型第 41 次响应仍请求 `tick`，第 41 次工具执行被拦截。调用方收到单条 Generation，finish reason 为 `toolCallLimitExceeded`，无异常外抛。 |
| H1b 默认单工具上限（流式） | 支持 | 完整消费 `stream().chatResponse()`，共收到 1 个响应块，其中有单条 Generation。`tick` 执行 40 次，模型调用 41 次。finish reason、Generation 文本和调用方行为与 H1a 相同。 |
| H2 默认合计上限 | 支持 | 模型每轮轮转请求 `tickA` 至 `tickE` 中的一个，各执行 30 次，共 150 次。模型第 151 次响应请求 `tickA`，该次工具未执行。单条 Generation，finish reason 为 `toolCallLimitExceeded`，无异常外抛。 |
| H3a 默认 THROW | 支持 | H1 最后一个模型 prompt 有 40 条工具结果，H2 有 150 条。两组模型历史均无超限结果，模型调用总次数分别为 41 和 151。用最后一个实际 prompt 和模型回复直接调用默认管理器，测得 `ToolCallLimitExceededException`，执行计数保持原值。顾问把该异常折成最终 Generation。 |
| H3b RETURN_ERROR_RESPONSE | 支持 | 把单工具上限设为 1。模型第 2 次请求 `tick` 时回调未执行。第 3 个 prompt 含 `2-tick` 的错误工具结果，内容见下。脚本随后以纯文本结束，finish reason 为 `stop`。模型共调用 3 次，工具共执行 1 次。 |
| H4 无默认步数上限 | 支持 | 关闭两类调用上限。执行日志连续记录第 1–45 步，明确包含第 20、21、40、41 步。模型第 21、41、46 次调用分别看见 20、40、45 条工具结果。第 46 次调用由脚本返回纯文本，finish reason 为 `stop`。 |
| H5a 整批暂停 | 支持 | 第一条模型回复依次请求 `status`、`book`，仅 `book` 标记需确认。暂停后 `book=0, status=0`，模型调用 1 次。回复保留两条工具调用，待确认 key 只有 `1-book`，finish reason 为 `tool_calls`，文本为空。 |
| H5b 允许后执行 | 支持 | 以模型收到的原始 prompt 和暂停回复调用 `executeToolCalls(prompt, reply, decisions)`，允许 `1-status` 与 `1-book`。两者各执行 1 次。用结果历史发起下一请求后计数保持 `book=1, status=1`，第 2 次模型调用收到两条成功工具结果，finish reason 为 `stop`。 |
| H5c 拒绝后是否执行 | 记录 | 独立运行从 `book=0, status=0` 暂停，拒绝 `1-book`、允许 `1-status`。恢复后 `book=0, status=1`，第 2 次模型调用收到 `1-book` 的默认拒绝消息 `The user did not allow this tool call.`，以及 `1-status` 的成功结果。finish reason 为 `stop`。 |
| H6a 单独 returnDirect | 支持 | `direct=1, status=0`，模型调用 1 次。调用方直接收到 JSON 字符串 `"direct ran"`，finish reason 为 `returnDirect`。 |
| H6b 混合 returnDirect 批次 | 支持 | `direct=1, status=1`，模型调用 2 次，第 2 个 prompt 含两个工具结果，脚本纯文本结束，finish reason 为 `stop`。 |
| H7 两个 ToolAdvisor | 支持 | `build()` 成功，首次 `call()` 构建顾问链时抛出 `java.lang.IllegalStateException`，模型调用 0 次。异常全文见下。 |

超限时原始异常与 Generation 文本分别为以下内容。异常类型通过独立的管理器调用核验，顾问路径的终止通过返回元数据和模型调用计数核验。

| 分支 | 管理器异常消息 | Generation 文本 |
| --- | --- | --- |
| H1a、H1b、H3a | `Tool call limit (40) exceeded for tool 'tick'` | `Tool call limit (40) exceeded for tool 'tick'. No further calls to this tool are allowed in this turn.` |
| H2 | `Total tool call limit (150) exceeded for this turn` | `Total tool call limit (150) exceeded for this turn. No further tool calls are allowed.` |

H3b 模型收到的原始错误工具结果为 `Tool call limit (1) exceeded for tool 'tick'. No further calls to this tool are allowed in this turn.`

H7 的异常消息全文为 `At most one ToolAdvisor is allowed in the advisor chain, but found 2: [Tool Calling Advisor (order=-2147483348), Tool Calling Advisor (order=-2147483348)]`。

## 如何复现

在本 demo 目录执行以下已验证命令。首次准备依赖和首次测试可访问 Maven Central，首次测试还会取得 Surefire 按测试框架选择的运行依赖。离线测试及打包均以 `-o` 运行。随附 Maven Wrapper 3.3.4，分发版本指向 Maven 3.9.16，本次执行使用云机预装的 Maven。

```sh
export JAVA_HOME=/home/box/jdk/jdk-21.0.13.1+2
export PATH="$JAVA_HOME/bin:/home/box/maven/apache-maven-3.9.16/bin:$PATH"
java -version
mvn -version
mvn -B -q -DskipTests dependency:go-offline
mvn -B test
mvn -B -o test
mvn -B -q -o -DskipTests package
./scripts/analyze
```

上述命令退出码均为 0。两次测试均为 10 个用例、0 失败、0 错误、0 跳过。汇总命令打印 12 行假设观测，H5c 为「记录」，其余为「支持」。打包验证的是最小实验模块的构建生命周期，实验入口位于测试源集。

```text
openjdk version "21.0.13.1" 2026-11-17 LTS
OpenJDK Runtime Environment Temurin-21.0.13.1+2 (build 21.0.13.1+2-LTS)
OpenJDK 64-Bit Server VM Temurin-21.0.13.1+2 (build 21.0.13.1+2-LTS, mixed mode, sharing)
Apache Maven 3.9.16 (2bdd9fddda4b155ebf8000e807eb73fd829a51d5)
Maven home: /home/box/maven/apache-maven-3.9.16
Java version: 21.0.13.1, vendor: Eclipse Adoptium, runtime: /home/box/jdk/jdk-21.0.13.1+2
Default locale: en, platform encoding: UTF-8
OS name: "linux", version: "6.12.113+", arch: "amd64", family: "unix"
```

- Spring AI `spring-ai-client-chat:2.1.0`，其发布 POM 固定引入 `spring-ai-model:2.1.0`。本实验直接使用核心库，未引入 Spring Boot。
- 测试库为 JUnit Jupiter 5.13.4。观测序列化使用 Jackson Databind 3.1.8。汇总使用 Python 3.13.5 标准库。
- Maven 插件精确版本为 Resources 3.3.1、Compiler 3.14.1、Surefire 3.5.4、JAR 3.4.2、Dependency 3.9.0。

## 源码对照与 API 差异

- 默认上限和 THROW 定义在管理器。计数从最后一条用户消息开始，根据工具结果重算。执行当前回调前计入本次请求并检查超限。阻塞和流式顾问均捕获超限异常并返回单条 Generation。 [默认值](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/model/tool/DefaultToolCallingManager.java#L103-L137) · [回合计数](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/model/tool/ToolCallLimits.java#L81-L129) · [执行前检查和错误结果分支](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/model/tool/DefaultToolCallingManager.java#L310-L347) · [阻塞顾问捕获](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-client-chat/src/main/java/org/springframework/ai/chat/client/advisor/ToolCallingAdvisor.java#L197-L215) · [流式顾问捕获](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-client-chat/src/main/java/org/springframework/ai/chat/client/advisor/ToolCallingAdvisor.java#L397-L418) · [finish reason 常量](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/model/tool/ToolCallLimitExceededException.java#L42-L47)
- 阻塞顾问根据回复是否符合工具调用条件继续循环。Java builder 的数值 setter 只接受正数，关闭上限用 `unlimitedCallsPerTool()` 与 `unlimitedTotalToolCalls()`。文档里的 `-1` 是 Boot 配置值，由自动配置映射为上述方法。 [阻塞循环](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-client-chat/src/main/java/org/springframework/ai/chat/client/advisor/ToolCallingAdvisor.java#L170-L244) · [单工具 builder](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/model/tool/DefaultToolCallingManager.java#L555-L570) · [合计 builder](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/model/tool/DefaultToolCallingManager.java#L602-L615) · [Boot 映射](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/auto-configurations/models/tool/spring-ai-autoconfigure-model-tool/src/main/java/org/springframework/ai/model/tool/autoconfigure/ToolCallingAutoConfiguration.java#L161-L193)
- 管理器在进入工具执行前检查整批，恢复时要求决策覆盖全部调用。顾问把待确认 key 写入暂停回复的 metadata。拒绝决策提供工具响应消息。深挖笔记的「自定义管理器要自己接上」适用于自行实现管理器。本实验手动用标准 builder 装配的默认管理器保留了元数据审批策略和默认次数上限。 [默认策略](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/model/tool/DefaultToolCallingManager.java#L514-L526) · [整批检查](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/model/tool/DefaultToolCallingManager.java#L282-L294) · [决策覆盖](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/model/tool/DefaultToolCallingManager.java#L446-L465) · [暂停元数据](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-client-chat/src/main/java/org/springframework/ai/chat/client/advisor/ToolCallingAdvisor.java#L551-L563) · [拒绝消息定义](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/model/tool/ToolCallDecision.java#L36-L67)
- 管理器对同批调用的 `returnDirect` 标记取逻辑与。至多一个 `ToolAdvisor` 的校验在构建请求顾问链时发生。 [returnDirect 判定](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/model/tool/DefaultToolCallingManager.java#L374-L379) · [请求顾问链入口](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-client-chat/src/main/java/org/springframework/ai/chat/client/DefaultChatClient.java#L1229-L1245) · [自动注册与校验](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-client-chat/src/main/java/org/springframework/ai/chat/client/DefaultChatClient.java#L1271-L1302)
- 官方顾问文档的资格检查器示例从 `response.getMetadata()` 读取 finish reason。2.1.0 的该方法返回响应级元数据，实际 API 需要从 Generation 读取，实验使用 `response.getResult().getMetadata().getFinishReason()`。真实模型可能提供不同的 finish reason 文本。 [顾问文档示例](https://docs.spring.io/spring-ai/reference/api/tools/tool-calling-advisor.html#_toolexecutioneligibilitychecker) · [响应与 Generation 元数据](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/chat/model/ChatResponse.java#L94-L107) · [finish reason API](https://github.com/spring-projects/spring-ai/blob/53489c3f9f7f7af9ff2b5f54631c2837af6d7d4e/spring-ai-model/src/main/java/org/springframework/ai/chat/metadata/ChatGenerationMetadata.java#L36-L46)

## 偏离与证据强度

H2 使用五个工具隔离合计上限。H4 的实验直接覆盖前 45 个工具步骤，结合钉点源码的循环退出条件支持「无固定默认步数上限」。H5 用工具元数据声明需确认，使用两个独立的审批运行观察允许与拒绝，恢复请求携带完整的当前历史。H1b 验证顾问的真实流式路径，脚本模型每轮只发一个完整响应块，因此证据范围限于该流式输入形状。实验对真实模型路由、供应商分片协议、Session 压缩、多实例认领和 MCP 工具搜索顾问无观测。两项 P1 均完成。 [工具调用参考](https://docs.spring.io/spring-ai/reference/api/tools.html) · [审批暂停与恢复参考](https://docs.spring.io/spring-ai/reference/api/tools/tool-call-confirmation.html)

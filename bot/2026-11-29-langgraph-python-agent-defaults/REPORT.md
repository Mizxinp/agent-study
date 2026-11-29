# LangChain `create_agent` 的默认递归上限、限次和 HITL

使用脚本 ChatModel、无副作用的本地工具和 `InMemorySaver` 直接运行 `create_agent`。实验在模型生成入口和工具函数体分别计数，HITL 在首次返回和恢复后分别取快照。14 个 pytest 用例生成 [observations.json](results/observations.json)，分析脚本生成 [summary.json](results/summary.json)。15 个判定项中 14 项支持，H7d 按任务要求标记为记录。

## 实测结果

工具数为函数体实际执行次数。HITL 恢复行的数字为从第一次调用开始的累计值。表中「无异常」指对应阶段正常返回，包括携带中断的返回。

| 假设 | 结论 | 模型调用 | 工具执行 | 结束形态与异常 |
| --- | --- | ---: | --- | --- |
| H1 · Agent 默认及覆盖 | 支持 | 每次 2 | 每次 tick=1 | 编译后配置为 9999，工具运行时先读到 9999，再读到显式覆盖的 7。两次均以无工具请求的 AIMessage 返回，无异常。 |
| H2 · 裸 StateGraph 默认值 | 支持 | 0 | 0 | 编译最小自循环图，经 LangGraph 配置归一化读到 10007。环境变量未设置。仅查配置，无执行或异常。 |
| H3 · 无默认 5 / 20 次刹车 | 支持 | 42 | tick=41 | 递归上限 90。第 20、40 次调用后都继续调用工具。第 42 次模型调用由脚本显式改为纯文本，正常返回，无异常。 |
| H4 · 低递归上限 | 支持 | 4 | tick=4 | 上限 8，抛出 `GraphRecursionError`，调用方没有正常返回值。 |
| H5a · 模型限次 end | 支持 | 5 | tick=5 | 默认策略为 `end`。第 6 次模型调用前结束，末条为包含 run limit 5/5 的中间件 AIMessage，无异常。 |
| H5b · 模型限次 error | 支持 | 5 | tick=5 | 第 6 次模型调用前抛出 `ModelCallLimitExceededError`。 |
| H6 · 工具限次构造与默认策略 | 支持 | 0 | 0 | 两种上限均省略时，构造抛出 `ValueError`。给定 `run_limit=3` 后，省略策略得到 `continue`。 |
| H6a · 工具限次 continue | 支持 | 5 | tick=3 | 第 4 个 tick 请求被拦截。第 5 次模型调用收到关联到该请求的错误 ToolMessage，随后按脚本以无工具请求的 AIMessage 返回，无异常。 |
| H6b · 工具限次 end | 支持 | 4 | tick=3，status=0 | 按 `tool_name="tick"` 限次。第 4 批包含超限 tick 及原可执行的 status，二者分别收到关联各自调用 ID 的错误 ToolMessage。末条 AIMessage 说明限次结束，无异常。 |
| H7a · 无 checkpointer | 支持 | 1 → 1 | book=0，status=0 | 首次调用返回含 1 个 `Interrupt` 的 `GraphOutput`。同一 thread 恢复抛 `RuntimeError`，消息为 `Cannot use Command(resume=...) without checkpointer`。 |
| H7b · 默认 batched 暂停 | 支持 | 1 | book=0，status=0 | `GraphOutput.interrupts` 含 1 个 `Interrupt`，`action_requests` 与 `review_configs` 只有 book，无异常。 |
| H7c · batched 批准 | 支持 | 2 | book=1，status=1 | `Command(resume={"decisions": [{"type": "approve"}]})` 只提交 book 的决策。模型看到两项成功工具结果，末条是 AIMessage，无中断或异常。 |
| H7d · batched 拒绝 | 记录 | 1 → 2 | book=0 → 0，status=0 → 1 | 初次返回 1 个中断。恢复后模型看到关联到 book 的错误 ToolMessage 及拒绝理由，同时收到 status 结果，最终返回 AIMessage，无异常。 |
| H7e · per_call 批准 | 支持 | 1 → 2 | book=0 → 1，status=1 → 1 | 初次返回 1 个 `tool_approval` 中断，含 book 的工具调用 ID，`Interrupt` 提供 `response_schema`。首次返回时 status 已执行。按中断 ID 提交批准后，status 未重跑，末条是 AIMessage，无异常。 |
| H8 · return_direct 单独及混合 | 支持 | 单独 1，混合 2 | 单独 direct=1，混合 direct=1、status=1 | 单独调用以 ToolMessage 结束。混合调用把两项工具结果交给模型，最终以 AIMessage 返回。两次均无中断或异常。 |

### Super-step 与模型调用

无中间件、每轮一次 tick 时，模型回调的 `metadata["langgraph_step"]` 和工具的运行时 metadata 显示交替执行。H4 的模型步为 1、3、5、7，工具步为 2、4、6、8。这个图的一轮模型加工具占两个 super-step。H3 的第 20、40 次模型调用分别在步 39、79，第 41 次工具执行在步 82，收尾模型调用在步 83。中间件可能引入额外节点，本轮换算只适用于上述无中间件图。

### 实际 API 与笔记或文档的差异

- 无 checkpointer 的限制体现在恢复。H7a 的首次 `invoke(..., version="v2")` 仍会返回中断，只有随后用 `Command(resume=...)` 才产生明确异常。HITL 文档要求用持久层保存并恢复运行，实测明确了失败阶段。 [HITL 文档](https://docs.langchain.com/oss/python/langchain/human-in-the-loop)
- H6b 的跳过结果使用「执行在此工具得以运行前停止」的英文表述，消息体没有 `skipped` 字样。它的调用 ID 对应 status、状态为 `error`，且 status 执行计数为 0。
- `per_call` 通过 `Command(resume={interrupt.id: {"type": "approve"}})` 恢复，`batched` 则提交 `decisions` 列表，两种调用都与文档一致。两种模式下 status 是否已执行的区别来自恢复前快照。 [HITL 文档](https://docs.langchain.com/oss/python/langchain/human-in-the-loop)

### 钉点源码对照

- 工厂在编译结果上调用 `with_config` 写入 9999。裸图使用 LangGraph 配置填充值，运行时依据环境变量或 10007。 [工厂配置](https://github.com/langchain-ai/langchain/blob/ced9bdb1a8899516b6c541fc0e19ab5f349aa0ea/libs/langchain_v1/langchain/agents/factory.py#L1900-L1925) · [LangGraph 默认配置](https://github.com/langchain-ai/langgraph/blob/58a6e1cc5b7dfc3619fc6e7e7573b040d554649b/libs/langgraph/langgraph/_internal/_config.py#L33-L44)
- Pregel 根据递归上限设定停止步，状态成为 `out_of_steps` 后由同步入口抛出递归异常。 [停止步](https://github.com/langchain-ai/langgraph/blob/58a6e1cc5b7dfc3619fc6e7e7573b040d554649b/libs/langgraph/langgraph/pregel/_loop.py#L1922-L1924) · [步数超限](https://github.com/langchain-ai/langgraph/blob/58a6e1cc5b7dfc3619fc6e7e7573b040d554649b/libs/langgraph/langgraph/pregel/_loop.py#L663-L667) · [异常出口](https://github.com/langchain-ai/langgraph/blob/58a6e1cc5b7dfc3619fc6e7e7573b040d554649b/libs/langgraph/langgraph/pregel/main.py#L3118-L3128)
- 模型计数在 `after_model` 递增，`before_model` 检查并决定抛异常或跳转结束。工具限次在 `after_model` 处理超限请求并生成工具消息。 [模型限次](https://github.com/langchain-ai/langchain/blob/ced9bdb1a8899516b6c541fc0e19ab5f349aa0ea/libs/langchain_v1/langchain/agents/middleware/model_call_limit.py#L168-L252) · [工具限次构造](https://github.com/langchain-ai/langchain/blob/ced9bdb1a8899516b6c541fc0e19ab5f349aa0ea/libs/langchain_v1/langchain/agents/middleware/tool_call_limit.py#L202-L255) · [工具限次结果](https://github.com/langchain-ai/langchain/blob/ced9bdb1a8899516b6c541fc0e19ab5f349aa0ea/libs/langchain_v1/langchain/agents/middleware/tool_call_limit.py#L381-L472)
- batched 在 `after_model` 中断，per_call 在工具包装钩子中断。工厂将等待执行的工具逐条 `Send` 给 tools 节点。恢复时由 LangGraph 校验是否存在 checkpointer。 [batched 审批](https://github.com/langchain-ai/langchain/blob/ced9bdb1a8899516b6c541fc0e19ab5f349aa0ea/libs/langchain_v1/langchain/agents/middleware/human_in_the_loop.py#L780-L865) · [per_call 审批](https://github.com/langchain-ai/langchain/blob/ced9bdb1a8899516b6c541fc0e19ab5f349aa0ea/libs/langchain_v1/langchain/agents/middleware/human_in_the_loop.py#L733-L762) · [工具派发](https://github.com/langchain-ai/langchain/blob/ced9bdb1a8899516b6c541fc0e19ab5f349aa0ea/libs/langchain_v1/langchain/agents/factory.py#L2027-L2032) · [恢复检查](https://github.com/langchain-ai/langgraph/blob/58a6e1cc5b7dfc3619fc6e7e7573b040d554649b/libs/langgraph/langgraph/pregel/_loop.py#L1029-L1035)
- 工具后的条件边在本地工具集合非空且对应工具均开启 `return_direct` 时才按该条件结束。 [工具结束条件](https://github.com/langchain-ai/langchain/blob/ced9bdb1a8899516b6c541fc0e19ab5f349aa0ea/libs/langchain_v1/langchain/agents/factory.py#L2079-L2109)

## 复现

从仓库根目录执行以下命令。本次 venv 中的 `python -V` 输出为 `Python 3.13.5`。

```sh
cd bot/2026-11-29-langgraph-python-agent-defaults
python3 -m venv .venv
. .venv/bin/activate
python -V
pip install -r requirements.txt
python -m pytest -q
python scripts/analyze.py
```

预期为 `14 passed`，随后输出 `支持 14  不支持 0  记录 1  无法运行 0`。测试禁用 LangSmith tracing 并阻止 socket 连接与 DNS 查询，运行和汇总均可离线完成。首次安装依赖需要包索引或预先下载的本地 wheel 目录。

| 包 | 版本 |
| --- | --- |
| langchain | 1.5.2 |
| langgraph | 1.2.24 |
| langchain-core | 1.8.5 |
| langgraph-prebuilt | 1.1.3 |
| langgraph-checkpoint | 4.3.2 |
| pytest | 8.4.2 |

requirements 钉住两个主包和 pytest，pip 解析三个 LangGraph / LangChain 传递依赖，测试从已安装的发行包元数据记录其精确版本。

H7e 和 H8 均已运行。未覆盖真实模型和路由质量、Deep Agents、摘要压缩、跨进程 checkpoint，以及实际耗尽 9999 或 10007 步的运行。

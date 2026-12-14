# pi-goal-recheck

**本插件参考论文 [《Finding the Right Fit: Model-Harness Interactions across Agent Tasks》](https://arxiv.org/abs/2610.00917)**，将论文实验中 openJiuwen 适配器的 [ConfirmedCompletionRail](https://github.com/liyix/finding-the-right-fit/blob/0cd55e1fb3b50fc9e722cb37c8fec234dec073ad/integrations/openjiuwen_agent.py#L514) 移植为 Pi TUI 的 `/goal` 命令。

```text
/goal 修复闰年判断，为 1900 年和 2000 年分别补回归测试，然后运行完整测试套件。
```

`/goal` 是本地命令。如果对话首条消息就是 `/goal`，完成规则写入初始系统提示；之后的 `/goal` 只在发送请求时把规则和任务正文合并为一条 `user` 消息，不再改变系统提示。模型没做完就停下时，插件会提醒它继续；第一次声明完成后，插件会要求它对照原始需求复查。默认最多 **6 轮**（含首轮），**不限时**。

## 为什么要把「继续做」和「再检查」分开？

以上面的闰年任务为例，这两种情况需要不同的追问：

- **只定位了问题，还没改代码。** 如果模型给出分析就结束了，插件会让它检查当前工作区，继续完成剩余要求并验证。你不必反复手动输入「继续」。
- **代码改完了，但只测了 2000 年。** 即使这条测试通过，也不能说明 1900 年这个反例已经覆盖。第一次完成声明会触发一次逐项复查，让模型有机会发现漏测、补上用例、重跑测试，再确认完成。

两种追问都沿用当前会话、模型和工具，模型能看到之前的改动与测试输出。插件把轮次和停止条件放在模型外部管理，不需要另一个裁判模型，也不改变普通对话的执行方式。

**复查是一道提醒，不是正确性保证。** [论文中的案例分析](https://arxiv.org/pdf/2610.00917)指出，复查提示促使模型做了额外测试，但在作者细读的对照案例中，并未单独改变最终结果。写目标时，最好明确要覆盖的边界条件、验收命令和预期结果。简单问答通常不值得多花一轮模型调用。

## 安装与使用

从 GitHub 安装：

```sh
pi install git:github.com/zhexusun10/pi-goal-recheck
```

npm 发布后也可以用 `pi install npm:pi-goal-recheck`。从源码试用时，在项目根目录执行 `pi -e .` 即可。

安装后重启 Pi 或输入 `/reload`。包名是 `pi-goal-recheck`，命令仍是 `/goal`。如果已安装其他提供 `/goal` 的插件，请只启用其中一个。

已在 Pi 1.10.0 和 Node.js 24 上验证。运行插件无需 `npm install`、Python、openJiuwen 服务或额外的 API Key。

- 输入 `/goal <任务>` 直接开始，也可以单独输入 `/goal` 打开多行编辑器。取消或提交空内容不会发送消息。
- 状态栏中的 `Goal 3/6 · 确认 1/2` 表示正在执行第 3 轮，已收到一次有效的完成声明。
- 可以先和模型讨论，再用 `/goal` 执行。如果普通回复还在生成，提交 `/goal <任务>`（包括 **Alt+Enter**）会等当前对话空闲后再启动。已有目标正在执行或排队时，不会用新目标覆盖它。
- 按 **Esc** 可中断。当前回复中断或最终出错时，排队的目标也会取消。普通消息和恢复会话不会重新启动旧目标。

## 模型看到什么？

插件根据当前对话是否已有消息，决定把完成规则放在哪里：

- **对话第一条消息就是 `/goal`**：把规则放入初始系统提示，`user` 消息只含任务正文。后续请求保留这段初始提示，不反复添加或删除。如果其他扩展强制指定了系统提示，则改用下方的合并方式。
- **已经有对话历史**：即使这是第一次使用 `/goal`，也不修改系统提示。Pi 会话分别保存用户原文和隐藏规则，TUI 只显示用户原文。插件仅在 `context_with_system` 阶段将规则和正文合并为**一条 `user` 消息**，中间恰好一个换行符（`\n`），不留空行。

两种方式都不会把 `/goal` 命令本身发送给模型。普通输入不会开启自动追问。

例如，先讨论方案，再输入 `/goal 按上面的方案修复并验证`，模型收到的这条 `user` 消息是：

```xml
<completion_signal>
When the task is fully completed, output <promise>task_complete</promise> as the final line of your response. Do not output this tag until you are confident the task is complete.
</completion_signal>
按上面的方案修复并验证
```

**为什么不改系统提示词？** 依赖前缀匹配的 KV 缓存只能复用未变化的前缀。如果模型服务把系统提示放在请求开头，临时修改它可能让后面的整段历史无法复用。一旦发出首条消息，插件就保持这个前缀不变。目标结束时只关闭自动追问，不回头删除已发送的规则；后续目标的规则追加到对话末尾。实际缓存命中还取决于模型服务、上下文压缩和其他扩展。

Pi 完成工具调用和原生重试后，插件在 `agent_before_settle` 阶段判断是否需要下一轮：

| 本轮最终回复 | 插件动作 |
| --- | --- |
| 没有匹配的完成标记 | 确认数清零，要求继续执行原任务并验证 |
| 第一次有效确认 | 要求逐项复查、运行测试或验证，并修复发现的问题 |
| 第二次有效确认 | 结束目标，清除状态栏提示 |
| 中断、最终错误或预算耗尽 | 停止自动追问，不把未确认的任务标为完成 |

追问通过隐藏的扩展消息进入模型上下文，不会显示成你在 TUI 中输入的消息。两段英文追问原文见 [`lib/completion.ts`](lib/completion.ts)。

与 [openJiuwen 0.1.18](https://pypi.org/project/openjiuwen/0.1.18/) 的参考实现一样，插件只解析最终回复文本中的第一个 `<promise>` 块，不读取思考内容或工具输出。标签名不区分大小写，正文去除首尾空白后必须恰好为 `task_complete` 才计次。若该词后跟空白及附加说明，则触发复查，但既不计次也不清零。

## 轮次与时间预算

默认最多 **6 轮**，即首轮加最多 5 次自动追问。每轮可以包含多次模型请求和工具调用。自动追问会消耗模型额度。

**默认不设时间上限**。即使首轮耗时很长，只要还有剩余轮次，插件仍可发起复查。若显式设置了时间预算，插件只在轮次之间检查，不强制中断正在执行的请求或工具，也不改变 Pi、模型服务或工具本身的超时设置。

安装后，可在启动 Pi 时调整预算：

```sh
pi --goal-max-rounds 10 --goal-timeout 1800
```

`--goal-max-rounds` 必须是至少 2 的整数。`--goal-timeout` 单位为秒，省略或设为 `0` 表示不限时；上例将时间预算设为 30 分钟。

## 开发与测试

```sh
npm ci
npm run check
npm test
```

集成测试使用 Pi SDK 加载本地包，在内存会话中用模拟模型检查实际请求、追问和停止条件，不调用付费模型。

## 参考实现与许可

[`lib/completion.ts`](lib/completion.ts) 将 [Finding the Right Fit 的 openJiuwen 适配器](https://github.com/liyix/finding-the-right-fit/blob/0cd55e1fb3b50fc9e722cb37c8fec234dec073ad/integrations/openjiuwen_agent.py#L514) 和 [openJiuwen 0.1.18](https://pypi.org/project/openjiuwen/0.1.18/) 的确认逻辑改写为 TypeScript，沿用了英文提示词。openJiuwen 相关部分版权归 Huawei Technologies Co., Ltd.（2025–2026）所有。上述两项上游工作的许可见 [Apache License 2.0](LICENSES/Apache-2.0.txt)。

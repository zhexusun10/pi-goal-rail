# pi-goal-rail

本插件参考论文[《Finding the Right Fit: Model-Harness Interactions across Agent Tasks》](https://arxiv.org/abs/2610.00917)，把论文实验中 openJiuwen 的[任务完成循环](https://github.com/liyix/finding-the-right-fit/blob/0cd55e1fb3b50fc9e722cb37c8fec234dec073ad/integrations/openjiuwen_agent.py#L514)做成了 [Pi](https://github.com/earendil-works/pi) 终端里的 `/goal` 命令。

[English](../README.md) · **简体中文**

```text
/goal 清空搜索框后，旧的搜索结果有时又会出现。修好这个问题，补一个回归测试，确认它在修复前失败、修复后通过。
```

如果模型只分析了原因就停下，`/goal` 会提醒它继续。模型第一次声明完成后，`/goal` 会要求它对照原始需求复查并验证修复。收到第二次确认后停止，默认最多 **6 轮**，**不限时**。

## 为什么要把「继续做」和「再检查」分开？

假设你清空搜索框时，上一次搜索请求还没返回。页面上的结果先消失了，旧请求一返回，又把结果填了回来。

- **继续做**：模型发现是旧请求回来得太晚，但只给了修改建议。插件会提醒它检查工作区、完成修改并验证。
- **再检查**：模型改完了代码，测试也通过了。但如果测试在旧请求返回**之前**就检查页面，原来有问题的代码也能通过。要求模型证明测试在修复前会失败，就给了它一次发现这个漏洞的机会。

两轮使用同一个模型、会话和工具，模型可以接着查看已有的代码改动和测试输出。**两次确认不等于独立验证。** [论文的案例分析](https://arxiv.org/pdf/2610.00917)发现，复查提示促使模型做了额外测试，但在作者细读的对照案例中并未单独改变结果。写目标时，最好给出能实际验证的验收条件。简单问答用普通消息即可，省去额外调用。

## 安装

从 npm 安装：

```sh
pi install npm:pi-goal-rail
```

或者从 GitHub 安装：

```sh
pi install git:github.com/zhexusun10/pi-goal-rail
```

重启 Pi 或输入 `/reload`。如果其他插件也注册了 `/goal`，请只启用其中一个。从源码试用时，在项目根目录执行 `pi -e .` 即可，无需安装。

已在 Pi 1.10.0 和 Node.js 24 上验证。插件使用当前的模型和工具，不需要 Python、openJiuwen 服务或额外的 API Key。

## 在 TUI 中使用

- 输入 `/goal <任务>` 直接开始，也可以单独输入 `/goal` 打开多行编辑器。取消或提交空内容不会发送消息。
- 可以先讨论问题，再用 `/goal` 执行。普通回复还在生成时，提交 `/goal <任务>`（包括用 **Alt+Enter** 提交）会等 Pi 空闲后再启动。新目标不会覆盖正在执行或排队的目标。
- 状态栏中的 `Goal 3/6 · Confirmations 1/2` 表示正在执行第 3 轮，已收到一次有效的完成声明。
- 按 **Esc** 中断。当前回复中断或最终出错时，排队的目标也会取消。普通消息和恢复会话不会重新启动旧目标。

## 什么时候停止？

一次**外层轮次**可以包含多次模型请求、工具调用和 Pi 自身的重试。插件等到 Pi 即将结束本次运行时（`agent_before_settle`），再判断是否需要下一轮。

| 最终回复或事件 | 插件动作 |
| --- | --- |
| 没有匹配的完成标记 | 确认数清零，要求继续执行原任务并验证。 |
| 第一次有效确认 | 要求逐项复查、运行适当的测试或验证，并修复发现的问题。 |
| 第二次有效确认 | 结束目标，清除状态栏提示。 |
| 中断、最终错误或预算耗尽 | 停止自动追问，不把未确认的任务标为完成。 |

插件只解析最终回复文本中的第一个 `<promise>` 块，不读取思考内容或工具输出。标签名不区分大小写，正文去除首尾空白后必须恰好为 `task_complete` 才计次。与参考实现一样，若该词后跟空白及附加说明，则触发复查，但既不计次也不清零。

### 轮次与时间预算

| 启动参数 | 默认值 | 含义 |
| --- | --- | --- |
| `--goal-max-rounds` | `6` | 包括首轮，默认最多自动追问 5 次。最小值为 `2`。 |
| `--goal-timeout` | `0` | 总时间预算，单位为秒。`0` 表示不限时。 |

例如，允许最多 10 轮，时间预算为 30 分钟：

```sh
pi --goal-max-rounds 10 --goal-timeout 1800
```

插件只在**轮次之间**检查预算，不强制中断正在执行的请求或工具，也不改变模型服务或工具本身的超时设置。自动追问会额外消耗模型额度。

## 模型看到什么？

`/goal` 由 Pi 在本地处理，命令本身不会发给模型。

- **对话第一条消息就是 `/goal`**：把完成规则放入初始系统提示，`user` 消息只含任务正文。目标结束后保留原有前缀。如果其他扩展强制指定了系统提示，则改用下方的合并方式。
- **已经有对话历史**：不修改系统提示。Pi 会话分别保存用户原文和隐藏规则，TUI 只显示用户原文。插件仅在 `context_with_system` 阶段将规则和正文合并为**一条 `user` 消息**，中间恰好一个换行符，不留空行。

例如，讨论完搜索问题后，你输入 `/goal 去掉测试里的 sleep()，让测试自己控制请求何时返回。`，模型收到的是：

```text
<completion_signal>
When the task is fully completed, output <promise>task_complete</promise> as the final line of your response. Do not output this tag until you are confident the task is complete.
</completion_signal>
去掉测试里的 sleep()，让测试自己控制请求何时返回。
```

**为什么保持前缀不变？** 修改对话开头可能让模型服务无法复用后续历史的 KV 缓存。插件保持历史消息的顺序，目标结束时也不会回头删除已发送的规则。实际缓存命中还取决于模型服务、上下文压缩和其他扩展。

自动追问通过隐藏的扩展消息进入模型上下文。两段英文追问原文见 [`lib/completion.ts`](../lib/completion.ts)。

## 开发与测试

```sh
npm ci
npm run check
npm test
```

集成测试使用 Pi SDK 加载本地包，在内存会话中用模拟模型检查实际请求，不调用付费模型。

## 参考实现与许可

[`lib/completion.ts`](../lib/completion.ts) 将论文实验中的 [ConfirmedCompletionRail](https://github.com/liyix/finding-the-right-fit/blob/0cd55e1fb3b50fc9e722cb37c8fec234dec073ad/integrations/openjiuwen_agent.py#L514) 和 [openJiuwen 0.1.18](https://pypi.org/project/openjiuwen/0.1.18/) 的确认逻辑改写为 TypeScript，沿用了英文提示词。openJiuwen 相关部分版权归 Huawei Technologies Co., Ltd.（2025–2026）所有。上述两项上游工作的许可见 [Apache License 2.0](../LICENSES/Apache-2.0.txt)。

# pi-goal-rail

This [Pi](https://github.com/earendil-works/pi) extension brings the openJiuwen [completion loop](https://github.com/liyix/finding-the-right-fit/blob/0cd55e1fb3b50fc9e722cb37c8fec234dec073ad/integrations/openjiuwen_agent.py#L514) from the paper [*Finding the Right Fit: Model-Harness Interactions across Agent Tasks*](https://arxiv.org/abs/2610.00917) to the terminal as `/goal`.

**English** · [简体中文](docs/README.zh-CN.md)

```text
/goal Fix the bug where search results reappear after I clear the search box. Add a regression test and show that it fails before the fix and passes afterward.
```

If the agent stops after diagnosing the bug, `/goal` asks it to keep working. When the agent first says it's done, `/goal` asks it to check the original requirements and verify the fix. The loop stops on a second confirmation or after **6 rounds** by default. There's **no time limit** unless you set one.

## Why ask twice?

Imagine a search request is still in flight when you clear the box. The results disappear, then the old response arrives and brings them back.

- **Continue the work.** The agent identifies the late response but stops with a proposed fix. The extension asks it to inspect the workspace, finish the task, and validate the changes.
- **Recheck the result.** The agent changes the code and writes a passing test. But what if the test checks the screen *before* the late response arrives? It would also pass on the broken code. Asking the agent to demonstrate the failure before the fix gives it a concrete way to catch that mistake.

The same model does both passes in the same session. It can use the existing diff, tools, and test output. **Two confirmations are not independent verification.** The [paper's case analysis](https://arxiv.org/pdf/2610.00917) found that rechecking prompted extra testing without deciding the outcomes in the cases the authors examined. Give the agent a result it can demonstrate. For a quick question, use a normal prompt and skip the extra calls.

## Install

From GitHub:

```sh
pi install git:github.com/zhexusun10/pi-goal-rail
```

From npm, once published:

```sh
pi install npm:pi-goal-rail
```

Restart Pi or run `/reload`. If another extension also registers `/goal`, enable only one of them. To try a local checkout without installing it, run `pi -e .` from the project root.

Tested with Pi 1.10.0 and Node.js 24. The extension uses your current model and tools. No Python, openJiuwen service, or additional API key is required.

## Use it in the TUI

- Type `/goal <task>` or enter `/goal` alone to open a multiline editor. Cancelling or submitting an empty editor sends nothing.
- You can discuss a problem first and start a goal later. If Pi is still answering a normal prompt, submitting `/goal <task>` (including with **Alt+Enter**) queues it until Pi is idle. A new goal won't replace a running or queued goal.
- `Goal 3/6 · 确认 1/2` means round 3 of 6, with one of two confirmations received.
- Press **Esc** to interrupt. If the current run is cancelled or ends in an error, a queued goal is cancelled too. Ordinary prompts and resumed sessions don't restart the loop.

## How the loop stops

An **outer round** can include multiple model calls, tool calls, and Pi's own retries. The extension waits until Pi is about to finish the run (`agent_before_settle`) before deciding what to do next.

| Final answer or event | What happens next |
| --- | --- |
| No matching completion marker | Reset the count and ask the agent to continue the original task. |
| First confirmation | Ask the agent to recheck each requirement, run appropriate tests, and fix any issues. |
| Second confirmation | Stop and clear the status indicator. |
| Cancellation, final error, or exhausted budget | Stop without reporting an unconfirmed task as complete. |

The extension checks only the first `<promise>` block in the final answer, never thinking blocks or tool output. Tag names are case-insensitive. After trimming whitespace, the body must be exactly `task_complete` to count. As in the reference implementation, `task_complete` followed by whitespace and additional details triggers review but neither increments nor resets the count.

### Limits

| Startup option | Default | Meaning |
| --- | --- | --- |
| `--goal-max-rounds` | `6` | Includes the initial round, so at most five automatic follow-ups by default. Minimum: `2`. |
| `--goal-timeout` | `0` | Total time budget in seconds. `0` means unlimited. |

For example, allow up to 10 rounds with a 30-minute budget:

```sh
pi --goal-max-rounds 10 --goal-timeout 1800
```

The budget is checked **between rounds**. It won't interrupt a running request or tool, and it doesn't override provider or tool timeouts. Automatic follow-ups use additional model tokens.

## What the model receives

Pi handles `/goal` locally. The command itself is never part of the task sent to the model.

- **First message in a new conversation:** The completion rule goes into the initial system prompt. The user message contains only the task. The rule stays in that prefix after the loop ends. If another extension forces a system prompt, the extension uses the next approach instead.
- **Existing conversation:** The system prompt stays unchanged. Pi stores the task and hidden rule separately. At request time, `context_with_system` combines them into **one `user` message** with exactly one newline and no blank line between them. The TUI shows only the task.

For example, after discussing the search bug, you type `/goal Make the test control when the response arrives instead of using sleep().` The model receives:

```text
<completion_signal>
When the task is fully completed, output <promise>task_complete</promise> as the final line of your response. Do not output this tag until you are confident the task is complete.
</completion_signal>
Make the test control when the response arrives instead of using sleep().
```

**Why keep the prefix stable?** Changing the beginning of a conversation can prevent the provider from reusing its KV cache for everything that follows. The extension keeps earlier requests in the same order and doesn't remove old rules when a goal ends. Actual cache hits depend on the provider, context compaction, and other extensions.

Automatic follow-ups enter the model context as hidden extension messages. You can read both prompts in [`lib/completion.ts`](lib/completion.ts).

## Development

```sh
npm ci
npm run check
npm test
```

The integration tests load the package through the Pi SDK and inspect requests using in-memory sessions and a scripted model. They don't call a paid model.

## Credits and upstream licenses

[`lib/completion.ts`](lib/completion.ts) adapts the study's [ConfirmedCompletionRail](https://github.com/liyix/finding-the-right-fit/blob/0cd55e1fb3b50fc9e722cb37c8fec234dec073ad/integrations/openjiuwen_agent.py#L514) and [openJiuwen 0.1.18](https://pypi.org/project/openjiuwen/0.1.18/) to TypeScript, retaining the English prompts. The openJiuwen portions are copyright Huawei Technologies Co., Ltd. (2025–2026). Both upstream works are licensed under the [Apache License 2.0](LICENSES/Apache-2.0.txt).

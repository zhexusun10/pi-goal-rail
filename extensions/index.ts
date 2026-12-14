import { AsyncLocalStorage } from "node:async_hooks";
import type { UserMessage } from "@earendil-works/pi-ai";
import type {
  AgentBeforeSettleEvent, AgentBeforeSettleEventResult, ExtensionAPI, ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { COMPLETION_SIGNAL, CompletionLoop, FOLLOW_UP, type Limits } from "../lib/completion.ts";

const EXTENSION_ID = "pi-goal-rail";
const SIGNAL_TYPE = `${EXTENSION_ID}-signal`;
const SIGNAL_BLOCK = `<completion_signal>\n${COMPLETION_SIGNAL}\n</completion_signal>`;

function withSignal(user: UserMessage, signal: string): UserMessage {
  const prefix = `${signal.trimEnd()}\n`;
  if (typeof user.content === "string") return { ...user, content: prefix + user.content };

  const content = user.content.slice();
  const first = content[0];
  if (first?.type === "text") content[0] = { ...first, text: prefix + first.text };
  else content.unshift({ type: "text", text: prefix });
  return { ...user, content };
}

export default function piGoalRail(pi: ExtensionAPI): void {
  // sendUserMessage returns void. Scope the launch to its async call chain so a
  // rejected or intercepted prompt cannot arm the next ordinary user message.
  const launch = new AsyncLocalStorage<{ limits?: Limits }>();
  let active: { loop: CompletionLoop; output?: string; unsubscribe: () => void } | undefined;
  let queued: { failed: boolean } | undefined;

  pi.registerFlag("goal-max-rounds", {
    type: "string", default: "6", description: "Maximum outer rounds per goal, including the first (minimum 2)",
  });
  pi.registerFlag("goal-timeout", {
    type: "string", default: "0", description: "Time budget in seconds for starting further goal rounds (0 = unlimited)",
  });

  async function start(args: string, ctx: ExtensionContext): Promise<void> {
    let task = args.trim();
    if (!task && ctx.mode === "tui" && ctx.isIdle()) {
      task = (await ctx.ui.editor("Enter a goal"))?.trim() ?? "";
    }
    if (!ctx.isIdle() || ctx.hasPendingMessages()) {
      if (ctx.mode === "tui" && task) ctx.ui.setEditorText(`/goal ${task}`);
      ctx.ui.notify("Pi is busy. Wait for the current task to finish or press Esc to cancel it.", "warning");
      return;
    }
    if (!task) return;

    const maxRounds = Number(pi.getFlag("goal-max-rounds"));
    const timeoutSeconds = Number(pi.getFlag("goal-timeout"));
    if (!Number.isSafeInteger(maxRounds) || maxRounds < 2 || !Number.isFinite(timeoutSeconds) || timeoutSeconds < 0) {
      ctx.ui.notify(
        "--goal-max-rounds must be an integer of at least 2. --goal-timeout must be non-negative (0 = unlimited).",
        "error",
      );
      return;
    }
    launch.run({ limits: { maxRounds, timeoutSeconds } }, () => pi.sendUserMessage(task));
  }

  pi.registerCommand("goal", {
    description: "Run a task and recheck it before finishing",
    handler: async (args, ctx) => {
      // Pi dispatches slash commands immediately even for Alt+Enter. Wait for
      // an ordinary run to finish so its answer never counts toward this goal.
      if (ctx.mode === "tui" && ctx.signal && !active && !queued && args.trim()) {
        const job = { failed: false };
        queued = job;
        ctx.ui.notify("Goal queued until Pi is idle. Esc cancels both the current run and the queued goal.", "info");
        try {
          await ctx.waitForIdle();
          if (queued !== job || job.failed) return;
        } finally {
          if (queued === job) queued = undefined;
        }
      }
      await start(args, ctx);
    },
  });

  // Pi splits slash commands on a literal space. Handle a pasted newline or tab too.
  pi.on("input", async (event, ctx) => {
    if (event.source === "extension" || !/^\/goal\s/.test(event.text)) return;
    await start(event.text.slice("/goal".length), ctx);
    return { action: "handled" };
  });

  function showProgress(ctx: ExtensionContext, loop: CompletionLoop): void {
    if (ctx.mode === "tui") {
      ctx.ui.setStatus(EXTENSION_ID, `Goal ${loop.round}/${loop.limits.maxRounds} · Confirmations ${loop.confirmations}/2`);
    }
  }

  function clear(ctx: ExtensionContext): void {
    if (!active) return;
    active.unsubscribe();
    active = undefined;
    if (ctx.mode === "tui") ctx.ui.setStatus(EXTENSION_ID, undefined);
  }

  pi.on("before_agent_start", (event, ctx) => {
    clear(ctx);
    const first = ctx.sessionManager.getBranch().find(entry =>
      entry.type === "message" || entry.type === "custom_message" ||
      entry.type === "compaction" || entry.type === "branch_summary",
    );
    const options = event.systemPromptOptions;
    // Pi rebuilds its desired sections each run. Keep a section already in the
    // original head so Pi does not emit a removal patch on the next turn.
    if (first?.type === "message" && first.message.role === "system" &&
        first.message.sections?.completion_signal === SIGNAL_BLOCK) {
      options.sections.completion_signal ??= COMPLETION_SIGNAL;
    }

    const request = launch.getStore();
    if (!request?.limits || event.messageType !== "user") return;
    // Only subscribe while needed: Pi builds a full session preview for this boundary.
    active = {
      loop: new CompletionLoop(request.limits),
      unsubscribe: pi.on("agent_before_settle", checkCompletion),
    };
    request.limits = undefined;
    showProgress(ctx, active.loop);

    if (!first && options.forceSystemPrompt === undefined && options.sections.completion_signal === undefined) {
      options.sections.completion_signal = COMPLETION_SIGNAL;
      return;
    }
    return {
      message: {
        customType: SIGNAL_TYPE,
        content: `${SIGNAL_BLOCK}\n`,
        display: false,
      },
    };
  });

  // Pi stores attachments after their user message. Fold our signal into the
  // request only, replaying past goals identically to preserve the prefix.
  pi.on("context_with_system", ({ messages }, ctx) => {
    const projected: typeof messages = [];
    let userIndex = -1;
    for (const message of messages) {
      if (message.role === "custom" && message.customType === SIGNAL_TYPE) {
        const user = projected[userIndex];
        if (user?.role === "user" && typeof message.content === "string") {
          projected[userIndex] = withSignal(user, message.content);
        }
        userIndex = -1;
        continue;
      }
      if (message.role !== "custom") userIndex = message.role === "user" ? projected.length : -1;
      projected.push(message);
    }

    // A later extension may have overridden the first goal's system section.
    const [head, first] = projected;
    if (head?.role === "system" && head.sections?.completion_signal === SIGNAL_BLOCK &&
        first?.role === "user" && !ctx.getSystemPrompt().includes(SIGNAL_BLOCK)) {
      projected[1] = withSignal(first, SIGNAL_BLOCK);
    }
    return { messages: projected };
  });

  // Capture only this run's final answer, before automatic compaction can drop it.
  pi.on("agent_end", ({ messages }) => {
    const last = messages.at(-1);
    if (queued) {
      queued.failed = last?.role === "assistant" && (last.stopReason === "error" || last.stopReason === "aborted");
    }
    if (!active) return;
    active.output = last?.role === "assistant" && (last.stopReason === "stop" || last.stopReason === "length")
      ? last.content.filter(part => part.type === "text").map(part => part.text).join("")
      : undefined;
  });

  function checkCompletion(event: AgentBeforeSettleEvent, ctx: ExtensionContext): AgentBeforeSettleEventResult | void {
    if (!active || active.output === undefined || event.outcome !== "completed" || ctx.signal?.aborted) return;
    if (event.continue || ctx.hasPendingMessages()) return;

    const { loop, output } = active;
    const decision = loop.afterRound(output);
    if (decision === "review" || decision === "continue") {
      showProgress(ctx, loop);
      return {
        entries: [...event.entries, {
          type: "custom_message", customType: `${EXTENSION_ID}-follow-up`, content: FOLLOW_UP[decision], display: false,
        }],
        continue: true,
      };
    }

    clear(ctx);
    if (decision === "confirmed") {
      ctx.ui.notify(`Goal confirmed twice in ${loop.round} rounds.`, "info");
    } else {
      const limit = decision === "limit" ? `${loop.round}-round limit` : `${loop.limits.timeoutSeconds}s time limit`;
      ctx.ui.notify(`Goal stopped at the ${limit} without two confirmations.`, "warning");
    }
  }

  pi.on("agent_settled", (event, ctx) => {
    if (queued && (event.aborted || queued.failed)) {
      queued = undefined;
      ctx.ui.notify("Queued goal cancelled: the current run was interrupted or failed.", "warning");
    }
    clear(ctx);
  });
  pi.on("session_shutdown", (_event, ctx) => {
    queued = undefined;
    clear(ctx);
    launch.disable();
  });
}

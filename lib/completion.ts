// openJiuwen 0.1.18 TaskCompletionRail + the study's ConfirmedCompletionRail.
const TOKEN = "task_complete";
const TAG = `<promise>${TOKEN}</promise>`;

export const COMPLETION_SIGNAL =
  `When the task is fully completed, output ${TAG} as the final line of your response. ` +
  "Do not output this tag until you are confident the task is complete.";

export const FOLLOW_UP = {
  review:
    "Before finalizing, re-check the task against every stated requirement and run appropriate tests or validation. " +
    `Fix any issue found. When fully complete, end with ${TAG}.`,
  continue:
    "Continue working on the original task. Check the current workspace state, finish every stated requirement, " +
    `and run appropriate validation. Only when fully complete, end with ${TAG}.`,
};

export interface Limits {
  maxRounds: number;
  /** Zero disables the time limit without disabling the round limit. */
  timeoutSeconds: number;
}

export type Decision = keyof typeof FOLLOW_UP | "confirmed" | "limit" | "timeout";

export class CompletionLoop {
  readonly limits: Limits;
  readonly startedAt = performance.now();
  round = 1;
  confirmations = 0;

  constructor(limits: Limits) {
    this.limits = limits;
  }

  afterRound(output: string, now = performance.now()): Decision {
    // The outer rail uses the first block's prefix to select the follow-up.
    // The base rail (allow_promise_details=false) only counts an exact body.
    const body = /<promise>([\s\S]*?)<\/promise>/i.exec(output)?.[1]?.trim() ?? "";
    const matched = body.split(/\s+/, 1)[0] === TOKEN;
    if (body === TOKEN) this.confirmations++;
    else if (!matched) this.confirmations = 0;

    if (this.confirmations >= 2) return "confirmed";
    if (this.round >= this.limits.maxRounds) return "limit";
    const { timeoutSeconds } = this.limits;
    if (timeoutSeconds > 0 && now - this.startedAt >= timeoutSeconds * 1000) return "timeout";

    this.round++;
    return matched ? "review" : "continue";
  }
}

import assert from "node:assert/strict";
import test from "node:test";
import { CompletionLoop } from "../lib/completion.ts";

const limits = { maxRounds: 6, timeoutSeconds: 0 };
const tag = "<promise>task_complete</promise>";

test("the first block wins; tag names are case-insensitive but the token is not", () => {
  const loop = new CompletionLoop(limits);
  assert.equal(loop.afterRound(`Answer\n${tag}`), "review");
  assert.equal(loop.afterRound(`<promise>TASK_COMPLETE</promise>${tag}`), "continue");
  assert.equal(loop.confirmations, 0);
  assert.equal(loop.afterRound("<PROMISE>\n task_complete \n</Promise>"), "review");
  assert.equal(loop.afterRound("<promise>task_complete"), "continue");
  assert.equal(loop.afterRound(tag), "review");
  assert.equal(loop.afterRound(tag), "confirmed");
});

test("a prefix with details triggers review but does not count as an exact confirmation", () => {
  const loop = new CompletionLoop(limits);
  assert.equal(loop.afterRound("<promise>task_complete\nTests passed</promise>"), "review");
  assert.equal(loop.confirmations, 0);
  assert.equal(loop.afterRound("<promise>task_complete_other</promise>"), "continue");
  assert.equal(loop.afterRound(tag), "review");
  assert.equal(loop.afterRound("<promise>task_complete tests passed</promise>"), "review");
  assert.equal(loop.confirmations, 1);
  assert.equal(loop.afterRound(tag), "confirmed");
});

test("limits are checked between rounds, after testing for completion", () => {
  const loop = new CompletionLoop(limits);
  for (let i = 1; i < limits.maxRounds; i++) assert.equal(loop.afterRound("not yet"), "continue");
  assert.equal(loop.afterRound(tag), "limit");
  const unlimited = new CompletionLoop(limits);
  assert.equal(unlimited.afterRound(tag, unlimited.startedAt + 86_400_000), "review");
  const timed = new CompletionLoop({ ...limits, timeoutSeconds: 1800 });
  assert.equal(timed.afterRound("working", timed.startedAt + 1_799_999), "continue");
  assert.equal(timed.afterRound(tag, timed.startedAt + 1_800_000), "timeout");
  const final = new CompletionLoop({ ...limits, maxRounds: 2 });
  assert.equal(final.afterRound(tag), "review");
  assert.equal(final.afterRound(tag), "confirmed");
});

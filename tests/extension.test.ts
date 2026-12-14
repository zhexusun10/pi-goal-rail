import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import {
  contentText, fauxAssistantMessage as answer, fauxProvider, fauxText, fauxThinking, fauxToolCall,
  getCurrentSystemPrompt, type FauxResponseStep, type Message,
} from "@earendil-works/pi-ai";
import {
  createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
  type InlineExtension,
} from "@earendil-works/pi-coding-agent";
import { COMPLETION_SIGNAL, FOLLOW_UP } from "../lib/completion.ts";

const tag = "<promise>task_complete</promise>";
const signal = `<completion_signal>\n${COMPLETION_SIGNAL}\n</completion_signal>\n`;
const root = resolve(import.meta.dirname, "..");

// Load the actual package through Pi, with a local scripted provider and no user settings.
async function setup(t: TestContext, extensionFactories: InlineExtension[] = []) {
  const cwd = mkdtempSync(join(tmpdir(), "pi-goal-rail-test-"));
  const agentDir = join(cwd, "agent");
  const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, extensionFactories, additionalExtensionPaths: [root],
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
  });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"), modelsPath: null, allowModelNetwork: false,
  });
  const faux = fauxProvider();
  modelRuntime.registerNativeProvider(faux.provider);
  await modelRuntime.setRuntimeApiKey(faux.provider.id, "offline-test");
  const { session } = await createAgentSession({
    cwd, agentDir, settingsManager, resourceLoader, modelRuntime, model: faux.getModel(),
    sessionManager: SessionManager.inMemory(cwd), tools: ["read"],
  });
  const notifications: string[] = [];
  const statuses: (string | undefined)[] = [];
  const errors: string[] = [];
  const editor: string[] = [];
  const editorTitles: string[] = [];
  t.after(() => {
    session.dispose();
    rmSync(cwd, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  const cancelled = async () => ({ cancelled: true });
  await session.bindExtensions({
    mode: "tui",
    commandContextActions: {
      waitForIdle: () => session.waitForIdle(),
      newSession: cancelled, fork: cancelled, navigateTree: cancelled, switchSession: cancelled,
      reload: async () => {},
    },
    uiContext: {
      ...session.extensionRunner.getUIContext(),
      editor: async title => { editorTitles.push(title); return editor.shift(); },
      notify: text => { notifications.push(text); },
      setStatus: (key, status) => { if (key === "pi-goal-rail") statuses.push(status); },
    },
    onError: error => { errors.push(error.error); },
  });
  assert.ok(session.extensionRunner.getCommand("goal"));

  async function run(prompt: string, responses: FauxResponseStep[], settlements = 1) {
    const requests: Message[][] = [];
    const before = faux.state.callCount;
    faux.setResponses(responses.map(response => (context, options, state, model) => {
      requests.push(context.messages);
      return typeof response === "function" ? response(context, options, state, model) : response;
    }));
    // Slash commands return after dispatching sendUserMessage, not after its run.
    const done = new Promise<void>(resolveDone => {
      const unsubscribe = session.subscribe(event => {
        if (event.type !== "agent_settled" || --settlements > 0) return;
        unsubscribe();
        resolveDone();
      });
    });
    await session.prompt(prompt);
    await done;
    await session.waitForIdle();
    assert.equal(faux.state.callCount - before, responses.length);
    return requests;
  }
  return { session, run, faux, statuses, notifications, editor, editorTitles };
}

function userTexts(messages: Message[]) {
  return messages.filter(message => message.role === "user").map(message => contentText(message.content));
}

test("the command menu, editor and validation errors use English", async t => {
  const { session, editorTitles, notifications, faux } = await setup(t);
  assert.equal(session.extensionRunner.getCommand("goal")?.description, "Run a task and recheck it before finishing");
  await session.prompt("/goal");
  assert.deepEqual(editorTitles, ["Enter a goal"]);
  session.extensionRunner.setFlagValue("goal-max-rounds", "1");
  await session.prompt("/goal check settings");
  assert.match(notifications[0]!, /--goal-max-rounds must be an integer of at least 2/);
  assert.equal(faux.state.callCount, 0);
});

test("a first-message goal sets the system rule once; tool calls and thinking do not count", async t => {
  const { run, statuses, notifications, session } = await setup(t);
  const task = "检查配置\n  保留缩进，然后验证。";
  const requests = await run(`/goal   ${task}`, [
    answer([fauxText(tag), fauxToolCall("read", { path: join(root, "package.json") })], { stopReason: "toolUse" }),
    answer([fauxThinking(tag), fauxText("Still working")]),
    answer(`Done.\n${tag}`),
    answer(`Rechecked.\n${tag}`),
  ]);
  assert.equal(requests[0]![0]?.role, "system");
  assert.deepEqual(userTexts(requests[0]!), [task]);
  assert.deepEqual(userTexts(requests[1]!), [task]);
  assert.deepEqual(userTexts(requests[2]!), [task, FOLLOW_UP.continue]);
  assert.deepEqual(userTexts(requests[3]!), [task, FOLLOW_UP.continue, FOLLOW_UP.review]);
  assert.ok(COMPLETION_SIGNAL.startsWith("When the task is fully completed,"));
  const initialSystem = getCurrentSystemPrompt(requests[0]!);
  assert.ok(initialSystem.includes(signal.trimEnd()));
  assert.ok(requests.every(messages => getCurrentSystemPrompt(messages) === initialSystem));
  const attachments = session.messages.filter(message => message.role === "custom");
  assert.ok(attachments.every(message => !message.display));
  assert.ok(requests.every(messages => !userTexts(messages).some(text => text.includes("/goal"))));
  assert.equal(session.messages.filter(message => message.role === "user").length, 1);
  assert.deepEqual(statuses, [
    "Goal 1/6 · Confirmations 0/2", "Goal 2/6 · Confirmations 0/2", "Goal 3/6 · Confirmations 1/2", undefined,
  ]);
  assert.equal(notifications.at(-1), "Goal confirmed twice in 3 rounds.");

  const [normal] = await run(task, [answer("OK")]);
  assert.ok(normal);
  assert.equal(getCurrentSystemPrompt(normal), initialSystem);
  assert.deepEqual(normal.slice(0, requests[3]!.length), requests[3]);
  assert.equal(statuses.length, 4);

  const [nextGoal] = await run("/goal 下一项", [answer(tag), answer(tag)]);
  assert.ok(nextGoal);
  assert.equal(getCurrentSystemPrompt(nextGoal), initialSystem);
  assert.deepEqual(nextGoal.slice(0, normal.length), normal);
  assert.deepEqual(userTexts(nextGoal), [...userTexts(normal), signal + "下一项"]);
  assert.equal(session.messages.filter(message => message.role === "system").length, 1);
});

test("a later goal appends to the cached prefix without changing system or earlier user messages", async t => {
  const { run, session } = await setup(t);
  const task = "重复的任务正文\n  保留缩进。";
  const [first] = await run(task, [answer("ordinary answer")]);
  const [goal, review] = await run(`/goal ${task}`, [answer(tag), answer(tag)]);
  const [normal] = await run(task, [answer("normal again")]);
  const [second] = await run(`/goal ${task}`, [answer(tag), answer(tag)]);
  assert.ok(first && goal && review && normal && second);
  for (const [previous, next] of [[first, goal], [goal, review], [review, normal], [normal, second]] as const) {
    assert.deepEqual(next.slice(0, previous.length), previous);
    assert.equal(getCurrentSystemPrompt(next), getCurrentSystemPrompt(first));
  }
  assert.ok(!getCurrentSystemPrompt(first).includes(COMPLETION_SIGNAL));
  const signals = session.messages.filter(message => message.role === "custom" && message.content === signal);
  assert.equal(signals.length, 2);
  assert.ok(signals.every(message => message.role === "custom" && !message.display));
  const users = session.messages.filter(message => message.role === "user");
  assert.deepEqual(users.map(message => contentText(message.content)), [task, task, task, task]);
  assert.deepEqual(userTexts(first), [task]);
  assert.deepEqual(userTexts(goal), [task, signal + task]);
  assert.deepEqual(goal.at(-1)?.content, [fauxText(signal + task)]);
  assert.deepEqual(userTexts(normal), [task, signal + task, FOLLOW_UP.review, task]);
  assert.deepEqual(userTexts(second), [...userTexts(normal), signal + task]);
});

test("a forced system prompt and another extension's attachment stay intact", async t => {
  const { run } = await setup(t, [pi => {
    pi.on("before_agent_start", () => ({
      systemPrompt: "Keep this system prompt unchanged.",
      message: { customType: "other-note", content: "extra context", display: false },
    }));
  }]);
  const [goal, review] = await run("/goal verify", [answer(tag), answer(tag)]);
  assert.equal(getCurrentSystemPrompt(goal!), "Keep this system prompt unchanged.");
  assert.deepEqual(userTexts(goal!), [signal + "verify", "extra context"]);
  assert.deepEqual(userTexts(review!), [signal + "verify", "extra context", FOLLOW_UP.review]);
});

test("TUI follow-up waits for ordinary streaming to finish before starting a goal", async t => {
  const { session, run, statuses, notifications } = await setup(t);
  const [ordinary, goal, review] = await run("先分析", [() => {
    void session.prompt("/goal 现在修复", { streamingBehavior: "followUp" });
    return answer(`分析结束 ${tag}`);
  }, answer(tag), answer(tag)], 2);
  assert.deepEqual(userTexts(ordinary!), ["先分析"]);
  assert.deepEqual(userTexts(goal!), ["先分析", signal + "现在修复"]);
  assert.deepEqual(userTexts(review!), ["先分析", signal + "现在修复", FOLLOW_UP.review]);
  assert.deepEqual(statuses, ["Goal 1/6 · Confirmations 0/2", "Goal 2/6 · Confirmations 1/2", undefined]);
  assert.match(notifications[0]!, /Goal queued/);
});

test("aborting an ordinary run cancels a queued goal", async t => {
  const { session, run, statuses, notifications } = await setup(t);
  await run("先分析", [() => {
    void session.prompt("/goal 不要执行", { streamingBehavior: "followUp" });
    void session.abort();
    return answer("stopped");
  }]);
  const [normal] = await run("普通问题", [answer("OK")]);
  assert.deepEqual(userTexts(normal!), ["先分析", "普通问题"]);
  assert.deepEqual(statuses, []);
  assert.match(notifications.at(-1)!, /Queued goal cancelled/);
});

test("bare command opens the editor; cancel is inert, slash-prefixed tasks stay literal", async t => {
  const { session, editor, run, faux } = await setup(t);
  await session.prompt("/goal");
  assert.equal(faux.state.callCount, 0);
  editor.push("/goal nested text");
  const requests = await run("/goal", [answer(tag), answer(tag)]);
  assert.deepEqual(userTexts(requests[0]!), ["/goal nested text"]);
});

test("the default budget stops after six outer rounds including the initial task", async t => {
  const { run, notifications, statuses, session } = await setup(t);
  assert.equal(session.extensionRunner.getFlagValues().get("goal-timeout"), "0");
  await run("/goal keep working", Array.from({ length: 6 }, () => answer("Still working")));
  assert.equal(statuses.at(-2), "Goal 6/6 · Confirmations 0/2");
  assert.equal(statuses.at(-1), undefined);
  assert.match(notifications.at(-1)!, /6-round limit/);
});

test("pasted newline, busy command and round limit do not leak input or trigger extra calls", async t => {
  const { session, run, notifications } = await setup(t);
  session.extensionRunner.setFlagValue("goal-max-rounds", "2");
  const requests = await run("/goal\n第一行\n第二行", [async () => {
    await session.prompt("/goal other task");
    return answer("incomplete");
  }, answer(tag)]);
  assert.deepEqual(userTexts(requests[1]!), ["第一行\n第二行", FOLLOW_UP.continue]);
  assert.match(notifications[0]!, /Pi is busy/);
  assert.match(notifications[1]!, /2-round limit/);
});

test("errors and aborts stop the loop; the next message is ordinary", async t => {
  const { run, statuses } = await setup(t);
  const [first] = await run("/goal test error", [answer(tag, { stopReason: "error", errorMessage: "invalid request" })]);
  await run("/goal test abort", [answer(tag, { stopReason: "aborted" })]);
  const [normal] = await run("hello", [answer("hello")]);
  assert.equal(getCurrentSystemPrompt(normal!), getCurrentSystemPrompt(first!));
  assert.equal(userTexts(normal!).at(-1), "hello");
  assert.deepEqual(statuses, ["Goal 1/6 · Confirmations 0/2", undefined, "Goal 1/6 · Confirmations 0/2", undefined]);
});

test("a user abort before settlement prevents even the first review and cleans up the boundary", async t => {
  const { session, run, statuses } = await setup(t);
  const unsubscribe = session.subscribe(event => {
    if (event.type !== "agent_end") return;
    unsubscribe();
    void session.abort();
  });
  await run("/goal cancel this", [answer(tag)]);
  assert.equal(statuses.at(-1), undefined);
  assert.equal(session.extensionRunner.hasHandlers("agent_before_settle"), false);
  assert.equal(session.messages.some(message => message.role === "custom"), false);
  await run("/goal new task", [answer(tag), answer(tag)]);
  assert.equal(session.extensionRunner.hasHandlers("agent_before_settle"), false);
});

test("an intercepted launch cannot turn an identical ordinary prompt into a goal", async t => {
  const { session, run, statuses } = await setup(t, [pi => {
    pi.on("input", event => event.source === "extension" ? { action: "handled" } : undefined);
  }]);
  await session.prompt("/goal same text");
  const requests = await run("same text", [answer("OK")]);
  assert.deepEqual(userTexts(requests[0]!), ["same text"]);
  assert.ok(!getCurrentSystemPrompt(requests[0]!).includes(COMPLETION_SIGNAL));
  assert.deepEqual(statuses, []);
});

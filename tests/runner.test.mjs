import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createMockProcess } from "./helpers/mock-process.mjs";

const require = createRequire(import.meta.url);
const { createRunner } = require("../gui/runner.js");

const fixture = fileURLToPath(new URL("./fixtures/fake-cli.mjs", import.meta.url));

function runnerFor(mode, extra) {
    const Process = createMockProcess();
    const App = {
        CliCommand: () => ({ program: process.execPath, args: [fixture, mode] }),
    };
    const runner = createRunner({ Process, App, ...(extra || {}) });
    return { runner, Process };
}

function makeModel(providerId, modelId) {
    return {
        key: `${providerId}/${modelId}`,
        providerId,
        modelId,
        name: modelId,
        providerName: providerId,
        integration: "",
        free: true,
        paid: false,
    };
}

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

test("a correct solution runs the hidden tests and scores 41/41", async () => {
    const { runner, Process } = runnerFor("success");
    const phases = [];
    const handle = runner.run(makeModel("fake", "good-model"), { onPhase: (p) => phases.push(p) });
    const result = await handle.promise;
    assert.equal(result.status, "passed");
    assert.equal(result.ok, true);
    assert.equal(result.passed, 41);
    assert.equal(result.total, 41);
    assert.equal(result.tasksPassed, 5);
    assert.equal(result.percent, 100);
    assert.equal(result.tasks.length, 5);
    for (const task of result.tasks) {
        assert.equal(task.ok, true, `${task.id} should pass`);
        assert.equal(task.passed, task.total);
    }
    assert.deepEqual(phases, ["preparing", "model", "tests"]);
    assert.ok(result.modelMs >= 0);
    assert.ok(result.testMs > 0);
    assert.match(result.modelText, /Implemented all tasks/);
    // The model CLI was invoked with the model id and JSON output flags.
    const cliCall = Process.started.find((s) => s.spec.args.includes("run"));
    assert.ok(cliCall, "CLI process was started");
    assert.ok(cliCall.spec.args.includes("fake/good-model"));
    assert.ok(cliCall.spec.args.includes("--archived"));
    assert.ok(cliCall.spec.args.includes("--format"));
    // The hidden test file is never written into the workspace before the model exits.
    assert.ok(cliCall.spec.cwd && !cliCall.spec.cwd.includes("opencode-plug-in-models-tester"));
});

test("a 401 provider.auth error short-circuits as auth with login advice", async () => {
    const { runner } = runnerFor("auth");
    const result = await runner.run(makeModel("fake", "no-auth")).promise;
    assert.equal(result.status, "auth");
    assert.equal(result.ok, false);
    assert.equal(result.reason, "auth");
    assert.equal(result.label, "Not connected");
    assert.match(result.hint, /opencode auth login/);
    assert.match(result.message, /Login required/);
    assert.equal(result.passed, 0);
    assert.equal(result.tasks, null);
});

test("a model that writes no code fails the hidden tests (only the buggy debounce starter passes 2)", async () => {
    const { runner } = runnerFor("empty");
    const result = await runner.run(makeModel("fake", "lazy")).promise;
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "tests_failed");
    assert.equal(result.ok, false);
    assert.equal(result.total, 41);
    assert.equal(result.tasksPassed, 0);
    assert.equal(result.tasks.length, 5);
    for (const task of result.tasks) {
        assert.equal(task.ok, false);
        assert.equal(task.ran, true, `${task.id} hidden tests were executed`);
    }
    // task2.js starts as a buggy debounce implementation, which already satisfies 2 of its 8 assertions.
    assert.equal(result.passed, 2);
    assert.equal(result.tasks[1].passed, 2);
    assert.equal(result.tasks[0].passed, 0);
    assert.match(result.message, /2 of 41/);
});

test("partial work scores per assertion and keeps expected vs actual for failures", async () => {
    const { runner } = runnerFor("buggy");
    const result = await runner.run(makeModel("fake", "partial")).promise;
    assert.equal(result.status, "failed");
    assert.equal(result.passed, 11);
    assert.equal(result.tasksPassed, 1);
    assert.equal(result.tasks[0].ok, true);
    assert.equal(result.tasks[2].ok, false);
    assert.equal(result.tasks[3].ran, true, "a failing earlier task must not stop later hidden tests");
    assert.equal(result.tasks[4].ran, true);
    const failed = result.tasks[1].assertions.find((a) => !a.ok && a.expected && a.actual);
    assert.ok(failed, "a failed assertion shows expected and actual");
    const rejected = result.tasks[2].assertions.find((a) => !a.ok && a.expected && a.message);
    assert.ok(rejected, "an assertion that threw keeps the expected value and the error message");
    assert.ok(typeof failed.expected === "string" && failed.expected.length > 0);
    assert.ok(typeof failed.actual === "string" && failed.actual.length > 0);
});

test("the model timeout kills the run and reports timeout", async () => {
    const { runner } = runnerFor("slow", { modelTimeoutS: 0.4 });
    const result = await runner.run(makeModel("fake", "very-slow")).promise;
    assert.equal(result.status, "timeout");
    assert.equal(result.reason, "timeout");
    assert.equal(result.ok, false);
    assert.match(result.message, /0\.4/);
    assert.equal(result.tasks, null);
});

test("cancel kills the model process and marks the run canceled", async () => {
    const { runner } = runnerFor("slow", { modelTimeoutS: 20 });
    const handle = runner.run(makeModel("fake", "cancelled"));
    await delay(250);
    const started = Date.now();
    handle.cancel();
    const result = await handle.promise;
    assert.equal(result.status, "canceled");
    assert.equal(result.ok, false);
    assert.match(result.hint, /stopped by the user/);
    assert.ok(Date.now() - started < 5000, "cancel resolves promptly");
});

const QUICK = {
    a: 123,
    b: 456,
    expected: 579,
    prompt: "Reply with only the final number and nothing else. What is 123 + 456?",
};

test("quick check passes when the model answers the arithmetic question correctly", async () => {
    const { runner, Process } = runnerFor("quick-ok");
    const phases = [];
    const handle = runner.run(makeModel("fake", "fast-model"), { onPhase: (p) => phases.push(p) }, {
        mode: "quick",
        quick: QUICK,
    });
    const result = await handle.promise;
    assert.equal(result.status, "passed");
    assert.equal(result.reason, "quick_passed");
    assert.equal(result.label, "Passed");
    assert.equal(result.title, "Quick check passed");
    assert.equal(result.ok, true);
    assert.equal(result.mode, "quick");
    assert.equal(result.passed, 1);
    assert.equal(result.total, 1);
    assert.equal(result.percent, 100);
    assert.deepEqual(result.quick, { ...QUICK, answered: 579 });
    assert.equal(result.tasks, null);
    assert.equal(result.testMs, null);
    assert.ok(result.modelMs >= 0);
    assert.match(result.message, /123 \+ 456 = 579/);
    assert.deepEqual(phases, ["model"]);
    // Only the CLI process is started: no workspace helpers and no `node test.mjs`.
    assert.equal(Process.started.length, 1);
    const cliCall = Process.started[0];
    assert.ok(cliCall.spec.args.includes("run"));
    assert.ok(cliCall.spec.args.includes("fake/fast-model"));
    assert.ok(cliCall.spec.args.includes(QUICK.prompt));
    assert.ok(!cliCall.spec.args.includes("--auto"), "quick check does not auto-approve tools");
    assert.equal(cliCall.spec.cwd, undefined, "quick check needs no workspace");
});

test("quick check fails with quick_failed when the model gives a wrong answer", async () => {
    const { runner } = runnerFor("quick-wrong");
    const result = await runner.run(makeModel("fake", "wrong-model"), {}, { mode: "quick", quick: QUICK }).promise;
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "quick_failed");
    assert.equal(result.label, "Failed");
    assert.equal(result.title, "Quick check failed");
    assert.equal(result.ok, false);
    assert.equal(result.mode, "quick");
    assert.equal(result.passed, 0);
    assert.equal(result.total, 1);
    assert.equal(result.quick.answered, 580);
    assert.match(result.message, /Wrong answer: the model replied 580/);
    assert.match(result.hint, /arithmetic question/);
});

test("quick check reports a non-numeric reply as a failed quick check", async () => {
    const { runner } = runnerFor("quick-text");
    const result = await runner.run(makeModel("fake", "chatty-model"), {}, { mode: "quick", quick: QUICK }).promise;
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "quick_failed");
    assert.equal(result.quick.answered, null);
    assert.match(result.message, /did not return a numeric answer/);
    assert.match(result.modelText, /not sure/);
});

test("quick check accepts a correct answer written as a decimal", async () => {
    const { runner } = runnerFor("quick-decimal");
    const result = await runner.run(makeModel("fake", "decimal-model"), {}, { mode: "quick", quick: QUICK }).promise;
    assert.equal(result.status, "passed");
    assert.equal(result.reason, "quick_passed");
    assert.equal(result.total, 1);
    assert.equal(result.tasksTotal, 0);
    assert.equal(result.quick.answered, 579);
    assert.match(result.message, /123 \+ 456 = 579/);
});

test("quick check uses its own short timeout", async () => {
    const { runner } = runnerFor("slow", { quickTimeoutS: 0.4 });
    const result = await runner.run(makeModel("fake", "almost-slow"), {}, { mode: "quick", quick: QUICK }).promise;
    assert.equal(result.status, "timeout");
    assert.equal(result.reason, "timeout");
    assert.equal(result.mode, "quick");
    assert.equal(result.total, 1);
    assert.equal(result.tasksTotal, 0);
    assert.match(result.message, /0\.4/);
});

test("quick check errors keep quick totals and include the question", async () => {
    const { runner } = runnerFor("auth");
    const result = await runner.run(makeModel("fake", "no-auth"), {}, { mode: "quick", quick: QUICK }).promise;
    assert.equal(result.status, "auth");
    assert.equal(result.reason, "auth");
    assert.equal(result.mode, "quick");
    assert.equal(result.ok, false);
    assert.equal(result.total, 1);
    assert.equal(result.tasksTotal, 0);
    assert.equal(result.tasks, null);
    assert.deepEqual(result.quick, QUICK);
    assert.equal(result.modelMs != null, true);
    assert.equal(result.quick.answered, undefined);
});

test("quick check can be canceled and reports canceled", async () => {
    const { runner } = runnerFor("slow", { quickTimeoutS: 20 });
    const handle = runner.run(makeModel("fake", "cancelled"), {}, { mode: "quick", quick: QUICK });
    await delay(250);
    const started = Date.now();
    handle.cancel();
    const result = await handle.promise;
    assert.equal(result.status, "canceled");
    assert.equal(result.reason, "canceled");
    assert.equal(result.mode, "quick");
    assert.equal(result.ok, false);
    assert.equal(result.total, 1);
    assert.equal(result.tasksTotal, 0);
    assert.deepEqual(result.quick, QUICK);
    assert.ok(Date.now() - started < 5000, "cancel resolves promptly");
});

test("quick check without a CLI command is a runner error with quick totals", async () => {
    const Process = createMockProcess();
    const runner = createRunner({ Process, App: { CliCommand: () => null } });
    const result = await runner.run(makeModel("fake", "x"), {}, { mode: "quick", quick: QUICK }).promise;
    assert.equal(result.status, "runner_error");
    assert.equal(result.reason, "runner_error");
    assert.equal(result.mode, "quick");
    assert.equal(result.total, 1);
    assert.equal(result.tasksTotal, 0);
    assert.deepEqual(result.quick, QUICK);
    assert.match(result.message, /OpenCode CLI/);
});

test("a missing CLI command is reported as a runner error", async () => {
    const Process = createMockProcess();
    const runner = createRunner({ Process, App: { CliCommand: () => null } });
    const result = await runner.run(makeModel("fake", "x")).promise;
    assert.equal(result.status, "runner_error");
    assert.equal(result.ok, false);
    assert.match(result.message, /OpenCode CLI/);
});

test("a missing node binary is reported as a runner error mentioning Node.js", async () => {
    const base = createMockProcess();
    const Process = {
        ...base,
        Spawn(spec) {
            if (spec.program === "node") {
                throw new Error("spawn node ENOENT");
            }
            return base.Spawn(spec);
        },
    };
    const runner = createRunner({
        Process,
        App: { CliCommand: () => ({ program: process.execPath, args: ["x"] }) },
    });
    const result = await runner.run(makeModel("fake", "x")).promise;
    assert.equal(result.status, "runner_error");
    assert.match(result.message, /Node\.js|ENOENT/);
});

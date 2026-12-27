import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const classify = require("../gui/classify.js");
const tasks = require("../gui/tasks.js");

test("parseRunStream reads events, error payloads and text from the JSON stream", () => {
    const stream = [
        JSON.stringify({ type: "step_start", sessionID: "ses_1", part: { type: "step-start" } }),
        "not json at all",
        JSON.stringify({ type: "text", sessionID: "ses_1", part: { type: "text", text: "hello" } }),
        JSON.stringify({
            type: "error",
            sessionID: "ses_1",
            error: { type: "provider.auth", message: "Login required", status: 401, response: { body: "{}" } },
        }),
        "",
    ].join("\n");
    const parsed = classify.parseRunStream(stream);
    assert.equal(parsed.sessionID, "ses_1");
    assert.equal(parsed.texts.length, 1);
    assert.equal(parsed.texts[0], "hello");
    assert.equal(parsed.errors.length, 1);
    assert.equal(parsed.errors[0].type, "provider.auth");
    assert.equal(parsed.errors[0].status, 401);
});

test("the real provider.auth line from `opencode run --format json` classifies as auth", () => {
    const line =
        '{"type":"error","timestamp":1798369936811,"sessionID":"ses_d48cc8561ffeTDou00vRmsVOm5","error":{"type":"provider.auth","message":"Login required","status":401,"response":{"body":"{\\"detail\\":\\"Login required\\"}"}}}';
    const parsed = classify.parseRunStream(line);
    assert.equal(parsed.errors.length, 1);
    const failure = classify.classifyRun({ exitCode: 1, errors: parsed.errors, stderr: "", stdout: line });
    assert.equal(failure.reason, "auth");
    assert.equal(failure.label, "Not connected");
    assert.match(failure.hint, /opencode auth login/);
    assert.match(failure.message, /Login required/);
});

test("unknown model / provider.no-route classifies as unavailable (404)", () => {
    const line =
        '{"type":"error","timestamp":1798369668722,"sessionID":"ses_x","error":{"type":"provider.no-route","message":"Model unavailable: deepseek/deepseek-chat"}}';
    const parsed = classify.parseRunStream(line);
    const failure = classify.classifyRun({ exitCode: 1, errors: parsed.errors });
    assert.equal(failure.reason, "unavailable");
    assert.match(failure.hint, /could not find|out of date/);
    assert.match(failure.message, /Model unavailable/);
});

test("status codes map to their exact reasons", () => {
    const cases = [
        [{ type: "api_error", message: "Forbidden", statusCode: 403 }, "forbidden"],
        [{ name: "AI_APICallError", message: "Payment required", status: 402 }, "billing"],
        [{ type: "api_error", message: "Too many requests", statusCode: 429 }, "rate_limit"],
        [{ type: "api_error", message: "Not found", status: 404 }, "unavailable"],
        [{ type: "api_error", message: "Unauthorized", status: 401 }, "auth"],
    ];
    for (const [error, expected] of cases) {
        const failure = classify.classifyRun({ exitCode: 1, errors: [error] });
        assert.equal(failure.reason, expected, JSON.stringify(error));
        assert.equal(failure.ok, false);
    }
});

test("message patterns classify when no status code is present", () => {
    assert.equal(classify.classifyRun({ exitCode: 1, errors: [{ message: "Login required" }] }).reason, "auth");
    assert.equal(classify.classifyRun({ exitCode: 1, errors: [{ message: "invalid api key" }] }).reason, "auth");
    assert.equal(classify.classifyRun({ exitCode: 1, errors: [{ message: "quota exceeded for this project" }] }).reason, "rate_limit");
    assert.equal(classify.classifyRun({ exitCode: 1, errors: [{ message: "fetch failed" }] }).reason, "network");
    assert.equal(classify.classifyRun({ exitCode: 1, errors: [{ message: "connect ECONNREFUSED 127.0.0.1:9" }] }).reason, "network");
    assert.equal(classify.classifyRun({ exitCode: 1, errors: [{ message: "The operation timed out" }] }).reason, "timeout");
    assert.equal(classify.classifyRun({ exitCode: 1, errors: [{ message: "Model abc does not exist" }] }).reason, "unavailable");
    const unknown = classify.classifyRun({ exitCode: 1, errors: [{ type: "something.else", message: "weird provider bug" }] });
    assert.equal(unknown.reason, "cli_error");
    assert.match(unknown.message, /weird provider bug/);
});

test("process state maps to canceled, timeout and runner errors", () => {
    assert.equal(classify.classifyRun({ cancelled: true, killed: true }).reason, "canceled");
    const timeout = classify.classifyRun({ timedOut: true, timeoutS: 90 });
    assert.equal(timeout.reason, "timeout");
    assert.match(timeout.message, /90/);
    const nodeMissing = classify.classifyRun({ spawnError: "spawn node ENOENT", program: "node" });
    assert.equal(nodeMissing.reason, "runner_error");
    assert.match(nodeMissing.hint, /Node\.js/);
    const cliMissing = classify.classifyRun({ spawnError: "spawn opencode ENOENT", program: "/x/opencode" });
    assert.equal(cliMissing.reason, "cli_error");
});

test("non-zero exit without structured error events uses stderr and exit code", () => {
    const net = classify.classifyRun({ exitCode: 1, errors: [], stderr: "Error: getaddrinfo ENOTFOUND api.example.com" });
    assert.equal(net.reason, "network");
    const generic = classify.classifyRun({ exitCode: 2, errors: [], stderr: "Segmentation fault" });
    assert.equal(generic.reason, "cli_error");
    assert.match(generic.message, /Segmentation fault/);
    assert.match(generic.message, /2/);
    assert.equal(classify.classifyRun({ exitCode: 0, errors: [], stderr: "" }), null);
});

test("summarizeTests merges JSONL records and counts missing tasks as failed", () => {
    const good = tasks.TASKS.map((t) => ({
        id: t.id,
        title: t.title,
        passed: t.assertions,
        total: t.assertions,
        assertions: [{ name: "ok", ok: true }],
    }));
    const full = classify.summarizeTests(good.map((r) => JSON.stringify(r)).join("\n"), tasks.TASKS);
    assert.equal(full.passed, 41);
    assert.equal(full.total, 41);
    assert.equal(full.tasksPassed, 5);
    assert.equal(full.percent, 100);
    assert.equal(full.allPassed, true);
    assert.equal(full.tasks[0].exportName, "groupBy");

    const partialRaw = [
        JSON.stringify({
            id: "task1",
            title: "groupBy",
            passed: 6,
            total: 7,
            assertions: [
                { name: "a", ok: true },
                { name: "b", ok: false, expected: '{"even":[2,4]}', actual: '{"even":[2]}' },
            ],
        }),
        '{"id":"task2","title":"debounce","passed":8,"total":8,"assertions":[{"name":"x","ok":true}]}',
        "{broken json",
    ].join("\n");
    const partial = classify.summarizeTests(partialRaw, tasks.TASKS);
    assert.equal(partial.passed, 14);
    assert.equal(partial.tasksPassed, 1);
    assert.equal(partial.tasks.length, 5);
    assert.equal(partial.allPassed, false);
    assert.equal(partial.tasks[0].passed, 6);
    assert.equal(partial.tasks[0].assertions[1].expected, '{"even":[2,4]}');
    assert.equal(partial.tasks[0].assertions[1].actual, '{"even":[2]}');
    assert.equal(partial.tasks[1].ok, true);
    assert.equal(partial.tasks[2].ran, false);
    assert.equal(partial.tasks[2].ok, false);
    assert.equal(partial.tasks[2].assertions[0].ok, false);
    assert.equal(partial.percent, Math.round((14 / 41) * 100));
});

test("task definitions add up to 41 hidden assertions", () => {
    assert.deepEqual(
        tasks.TASKS.map((t) => [t.id, t.exportName, t.assertions]),
        [
            ["task1", "groupBy", 7],
            ["task2", "debounce", 8],
            ["task3", "retry", 8],
            ["task4", "LRUCache", 9],
            ["task5", "parseQuery", 9],
        ]
    );
    assert.equal(tasks.TOTAL_ASSERTIONS, 41);
});

test("evaluateQuickAnswer extracts the final number and compares it with the expected sum", () => {
    assert.deepEqual(classify.evaluateQuickAnswer("1402", 1402), { ok: true, answered: 1402 });
    assert.deepEqual(classify.evaluateQuickAnswer("  **1,402.** ", 1402), { ok: true, answered: 1402 });
    assert.deepEqual(classify.evaluateQuickAnswer("523 + 879 = 1402", 1402), { ok: true, answered: 1402 });
    assert.deepEqual(classify.evaluateQuickAnswer("579.0", 579), { ok: true, answered: 579 });
    assert.deepEqual(classify.evaluateQuickAnswer("123 + 456 = 579.00", 579), { ok: true, answered: 579 });
    assert.deepEqual(classify.evaluateQuickAnswer("1,402.0", 1402), { ok: true, answered: 1402 });
    assert.deepEqual(classify.evaluateQuickAnswer("579.5", 579), { ok: false, answered: 579.5 });
    assert.deepEqual(classify.evaluateQuickAnswer("The answer is 1401.", 1402), { ok: false, answered: 1401 });
    assert.deepEqual(classify.evaluateQuickAnswer("I cannot help with that.", 1402), { ok: false, answered: null });
    assert.deepEqual(classify.evaluateQuickAnswer("", 1402), { ok: false, answered: null });
    assert.deepEqual(classify.evaluateQuickAnswer(null, 1402), { ok: false, answered: null });
    assert.equal(classify.reasonInfo("quick_failed").label, "Failed");
    assert.equal(classify.reasonInfo("quick_failed").title, "Quick check failed");
    assert.equal(classify.reasonInfo("quick_passed").label, "Passed");
});

test("createQuickQuestion builds a random addition question with a matching prompt", () => {
    const low = tasks.createQuickQuestion(() => 0);
    assert.deepEqual(low, {
        a: 100,
        b: 100,
        expected: 200,
        prompt: "Reply with only the final number and nothing else. What is 100 + 100?",
    });
    const high = tasks.createQuickQuestion(() => 0.999999);
    assert.equal(high.a, 999);
    assert.equal(high.b, 999);
    assert.equal(high.expected, 1998);
    const real = tasks.createQuickQuestion();
    assert.ok(real.a >= 100 && real.a <= 999);
    assert.ok(real.b >= 100 && real.b <= 999);
    assert.equal(real.expected, real.a + real.b);
    assert.ok(real.prompt.includes(`${real.a} + ${real.b}?`));
    assert.equal(tasks.QUICK_TIMEOUT_S, 30);
    assert.equal(tasks.QUICK_CONCURRENCY, 3);
});

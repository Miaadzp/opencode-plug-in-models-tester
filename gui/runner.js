"use strict";

/**
 * Runs one model assessment. Two modes are supported:
 *
 * - Full benchmark (default): a fresh temporary directory is created outside the project, the
 *   model is asked to solve the tasks with `opencode run --format json --auto --archived`, and
 *   only after that process exits are the hidden tests written into the workspace and executed
 *   with `node test.mjs`. Everything file-system related goes through short `node -e` helper
 *   processes because the window half has no direct file-system access.
 * - Quick check: one random arithmetic question is sent with a single `opencode run` call (no
 *   workspace, no tool auto-approval, shorter timeout) and the numeric reply is compared to the
 *   expected sum.
 *
 * Plain CommonJS: `tests/runner.test.mjs` drives it with a Process mock built on child_process.
 */

const defaultTasks = require("./tasks.js");
const classify = require("./classify.js");

const MKDTEMP_SCRIPT =
    "const fs=require('fs'),os=require('os'),p=require('path');process.stdout.write(fs.mkdtempSync(p.join(os.tmpdir(),'model-test-')))";

const WRITE_STDIN_SCRIPT =
    "let s='';process.stdin.on('data',d=>s+=d);process.stdin.on('end',()=>{const j=JSON.parse(s);require('fs').writeFileSync(j.path,j.content,'utf8')})";

const READ_SCRIPT =
    "try{process.stdout.write(require('fs').readFileSync(process.argv[1],'utf8'))}catch(e){}";

const RM_SCRIPT =
    "try{require('fs').rmSync(process.argv[1],{recursive:true,force:true,maxRetries:10,retryDelay:150})}catch(e){}";

/** @param {unknown} err */
function errorText(err) {
    if (err instanceof Error) {
        return err.message || err.name;
    }
    return String(err);
}

/** @param {number} seconds */
function sleepSeconds(seconds) {
    return new Promise((resolve) => {
        // The plugin VM provides the host frame clock; plain Node (tests) provides setTimeout.
        if (typeof task !== "undefined" && task && typeof task.wait === "function") {
            task.wait(seconds).then(
                () => resolve(undefined),
                () => resolve(undefined)
            );
            return;
        }
        setTimeout(() => resolve(undefined), Math.max(0, seconds * 1000));
    });
}

/** @param {number} max */
function tailCollector(max) {
    let text = "";
    return {
        /** @param {string} chunk */
        push(chunk) {
            text += chunk;
            if (text.length > max) {
                text = text.slice(-max);
            }
        },
        text() {
            return text;
        },
    };
}

/**
 * Splits a text stream into lines for an `onLine` callback.
 * @param {(line: string) => void} onLine
 */
function lineCollector(onLine) {
    let pending = "";
    return {
        /** @param {string} chunk */
        push(chunk) {
            pending += chunk;
            let index = pending.indexOf("\n");
            while (index !== -1) {
                let line = pending.slice(0, index);
                if (line.endsWith("\r")) {
                    line = line.slice(0, -1);
                }
                pending = pending.slice(index + 1);
                onLine(line);
                index = pending.indexOf("\n");
            }
        },
        flush() {
            if (pending.trim() !== "") {
                onLine(pending);
            }
            pending = "";
        },
    };
}

/** Parses `opencode run --format json` events line by line without keeping large payloads. */
function createStreamParser() {
    /** @type {NonNullable<ReturnType<typeof classify.normalizeErrorEvent>>[]} */
    const errors = [];
    let lastText = "";
    /** @type {string | null} */
    let sessionID = null;
    let eventCount = 0;
    /** @param {string} rawLine */
    function onLine(rawLine) {
        const line = rawLine.trim();
        if (line === "") {
            return;
        }
        let event;
        try {
            event = JSON.parse(line);
        } catch {
            return;
        }
        if (!event || typeof event !== "object") {
            return;
        }
        eventCount++;
        if (!sessionID && typeof event.sessionID === "string") {
            sessionID = event.sessionID;
        }
        if (event.type === "error") {
            const normalized = classify.normalizeErrorEvent(event.error !== undefined ? event.error : event);
            if (normalized) {
                errors.push(normalized);
            }
        } else if (event.type === "text" && event.part && typeof event.part.text === "string") {
            lastText = event.part.text;
        }
    }
    return {
        onLine,
        result() {
            return { errors: errors.filter((e) => e != null), texts: lastText ? [lastText] : [], sessionID, eventCount };
        },
    };
}

/**
 * @typedef {{ cancelled: boolean, handles: Set<any>, kill: () => void }} CancelToken
 * @typedef {{ providerId: string, modelId: string, key?: string, name?: string, providerName?: string, free?: boolean, paid?: boolean }} RunModel
 * @typedef {{ onPhase?: (phase: string) => void }} RunHooks
 */

/**
 * @param {{ Process: any, App: any, tasks?: typeof defaultTasks, modelTimeoutS?: number, testTimeoutS?: number, quickTimeoutS?: number }} deps
 */
function createRunner(deps) {
    const Process = deps.Process;
    const App = deps.App;
    const tasksMod = deps.tasks || defaultTasks;
    const modelTimeoutS = deps.modelTimeoutS || tasksMod.MODEL_TIMEOUT_S;
    const testTimeoutS = deps.testTimeoutS || tasksMod.TEST_TIMEOUT_S;
    const quickTimeoutS = deps.quickTimeoutS || tasksMod.QUICK_TIMEOUT_S || 30;

    /**
     * Spawns a process and collects its output. Never rejects.
     * @param {CancelToken | null} token
     * @param {string} program
     * @param {string[]} args
     * @param {{ cwd?: string, stdin?: string, timeout?: number, onStdoutLine?: (line: string) => void, onStderr?: (chunk: string) => void }} [options]
     */
    function spawnCollect(token, program, args, options) {
        const opts = options || {};
        return new Promise((resolve) => {
            if (token && token.cancelled) {
                resolve({
                    ok: false,
                    code: null,
                    stdout: "",
                    stderr: "",
                    timedOut: false,
                    killed: true,
                    error: null,
                    spawnError: null,
                });
                return;
            }
            /** @type {any} */
            let handle;
            /** @type {any} */
            const spec = { program, args };
            if (opts.cwd !== undefined) {
                spec.cwd = opts.cwd;
            }
            if (opts.stdin !== undefined) {
                spec.stdin = opts.stdin;
            }
            if (opts.timeout !== undefined) {
                spec.timeout = opts.timeout;
            }
            try {
                handle = Process.Spawn(spec);
            } catch (err) {
                const text = errorText(err);
                resolve({
                    ok: false,
                    code: null,
                    stdout: "",
                    stderr: "",
                    timedOut: false,
                    killed: false,
                    error: text,
                    spawnError: text,
                });
                return;
            }
            if (token) {
                token.handles.add(handle);
            }
            let stdout = "";
            let stderr = "";
            const stdoutLines = opts.onStdoutLine ? lineCollector(opts.onStdoutLine) : null;
            try {
                handle.Output.Connect((/** @type {string} */ stream, /** @type {string} */ chunk) => {
                    if (stream === "stderr") {
                        stderr += chunk;
                        if (stderr.length > 20000) {
                            stderr = stderr.slice(-20000);
                        }
                        if (opts.onStderr) {
                            opts.onStderr(chunk);
                        }
                    } else if (stdoutLines) {
                        stdoutLines.push(chunk);
                    } else {
                        stdout += chunk;
                        if (stdout.length > 400000) {
                            stdout = stdout.slice(-400000);
                        }
                    }
                });
            } catch {
                // A host without the Output signal still resolves through WaitAsync below.
            }
            let settled = false;
            /** @param {any} exit */
            const finish = (exit) => {
                if (settled) {
                    return;
                }
                settled = true;
                if (token) {
                    token.handles.delete(handle);
                }
                if (stdoutLines) {
                    stdoutLines.flush();
                }
                const code = exit && typeof exit.code === "number" ? exit.code : null;
                const errText = exit && exit.error ? String(exit.error) : null;
                const timedOut = Boolean(exit && exit.timedOut);
                const killed = Boolean(exit && exit.killed);
                resolve({
                    ok: !errText && !timedOut && !killed && code === 0,
                    code,
                    stdout,
                    stderr,
                    timedOut,
                    killed,
                    error: errText,
                    spawnError: errText && code === null && !timedOut && !killed ? errText : null,
                });
            };
            const fail = (/** @type {unknown} */ err) =>
                finish({ code: null, error: errorText(err), timedOut: false, killed: false });
            try {
                handle.WaitAsync().then(
                    (/** @type {any} */ exit) => finish(exit),
                    (/** @type {unknown} */ err) => fail(err)
                );
            } catch (err) {
                fail(err);
            }
        });
    }

    /**
     * Writes a file inside `dir` through a short `node -e` helper reading JSON from stdin.
     * @param {CancelToken} token
     * @param {string} dir
     * @param {string} path
     * @param {string} content
     */
    async function writeFile(token, dir, path, content) {
        const res = await spawnCollect(token, "node", ["-e", WRITE_STDIN_SCRIPT], {
            cwd: dir,
            stdin: JSON.stringify({ path, content }),
            timeout: 20,
        });
        return res.ok;
    }

    /** @param {string} dir */
    async function cleanupDir(dir) {
        try {
            const handle = Process.Spawn({ program: "node", args: ["-e", RM_SCRIPT, dir], timeout: 15 });
            await handle.WaitAsync();
        } catch {
            // Best effort: a leftover folder in the OS temp directory must never fail a run.
        }
    }

    /**
     * @param {CancelToken} token
     * @param {string} dir
     */
    async function readResultFile(token, dir) {
        const res = await spawnCollect(token, "node", ["-e", READ_SCRIPT, tasksMod.RESULT_FILE], {
            cwd: dir,
            timeout: 20,
        });
        return res.stdout;
    }

    /** @param {string} status @param {number} startedAt @param {Record<string, any>} [extra] @returns {Record<string, any>} */
    function makeResult(status, startedAt, extra) {
        const reason =
            extra && typeof extra.reason === "string" && extra.reason !== ""
                ? extra.reason
                : status === "failed"
                  ? "tests_failed"
                  : status;
        const info = classify.reasonInfo(reason);
        const mode = extra && extra.mode === "quick" ? "quick" : "full";
        const isQuick = mode === "quick";
        /** @type {Record<string, any>} */
        const base = {
            ok: status === "passed",
            status,
            reason,
            label: info.label,
            title: info.title,
            hint: info.hint,
            mode,
            quick: /** @type {any} */ (null),
            message: "",
            detail: "",
            errorType: "",
            statusCode: /** @type {number | null} */ (null),
            exitCode: /** @type {number | null} */ (null),
            score: /** @type {number | null} */ (null),
            percent: /** @type {number | null} */ (null),
            passed: 0,
            total: isQuick ? 1 : tasksMod.TOTAL_ASSERTIONS,
            tasksPassed: 0,
            tasksTotal: isQuick ? 0 : tasksMod.TASKS.length,
            tasks: /** @type {any[] | null} */ (null),
            durationMs: Math.max(0, Date.now() - startedAt),
            modelMs: /** @type {number | null} */ (null),
            testMs: /** @type {number | null} */ (null),
            modelText: "",
            logs: { stderrTail: "" },
        };
        if (extra) {
            for (const key of Object.keys(extra)) {
                if (extra[key] !== undefined) {
                    base[key] = extra[key];
                }
            }
        }
        return base;
    }

    /**
     * @param {Record<string, any> | null | undefined} failure
     * @param {number} startedAt
     * @param {Record<string, any>} [extra]
     * @returns {Record<string, any>}
     */
    function fromFailure(failure, startedAt, extra) {
        if (!failure) {
            return makeResult("runner_error", startedAt, extra);
        }
        return makeResult(failure.reason, startedAt, {
            message: failure.message || "",
            detail: failure.detail || "",
            errorType: failure.errorType || failure.type || "",
            statusCode: typeof failure.status === "number" ? failure.status : null,
            exitCode: typeof failure.exitCode === "number" ? failure.exitCode : null,
            ...(extra || {}),
        });
    }

    /**
     * Quick check: ask one random arithmetic question with a single short `opencode run` call.
     * No workspace, starter files, hidden tests or tool auto-approval are involved, so this
     * finishes much faster than the full benchmark.
     *
     * @param {CancelToken} token
     * @param {import("./selection.js").TestModel} model
     * @param {RunHooks} hooks
     * @param {{ a: number, b: number, expected: number, prompt: string } | null | undefined} quick
     * @param {number} startedAt
     * @returns {Promise<any>}
     */
    async function executeQuick(token, model, hooks, quick, startedAt) {
        const phase = (/** @type {string} */ p) => {
            if (hooks && typeof hooks.onPhase === "function") {
                try {
                    hooks.onPhase(p);
                } catch {
                    // Listener errors never break a run.
                }
            }
        };
        const cancelled = () => token.cancelled;
        const question =
            quick &&
            typeof quick.prompt === "string" &&
            quick.prompt !== "" &&
            Number.isFinite(quick.a) &&
            Number.isFinite(quick.b) &&
            Number.isFinite(quick.expected)
                ? quick
                : defaultTasks.createQuickQuestion();
        /** @type {Record<string, number | string>} */
        const quickInfo = {
            a: question.a,
            b: question.b,
            expected: question.expected,
            prompt: question.prompt,
        };

        let modelMs = /** @type {number | null} */ (null);
        let modelText = "";
        try {
            const cli = App && typeof App.CliCommand === "function" ? App.CliCommand() : null;
            if (!cli || typeof cli.program !== "string" || cli.program === "") {
                return makeResult("runner_error", startedAt, {
                    mode: "quick",
                    quick: quickInfo,
                    message: "The OpenCode CLI command is not available in this window.",
                });
            }
            if (cancelled()) {
                return makeResult("canceled", startedAt, {
                    mode: "quick",
                    quick: quickInfo,
                    message: "The test run was stopped by the user.",
                });
            }

            phase("model");
            const parser = createStreamParser();
            const errTail = tailCollector(16000);
            const cliArgs = Array.from(cli.args || [])
                .map((a) => String(a))
                .concat([
                    "run",
                    "--model",
                    `${model.providerId}/${model.modelId}`,
                    "--format",
                    "json",
                    "--archived",
                    question.prompt,
                ]);
            const modelStarted = Date.now();
            const run = await spawnCollect(token, cli.program, cliArgs, {
                timeout: quickTimeoutS,
                onStdoutLine: parser.onLine,
                onStderr: errTail.push,
            });
            modelMs = Date.now() - modelStarted;
            const parsed = parser.result();
            const reply = parsed.texts[0] || "";
            modelText = classify.clipText(reply, 500);
            const stderrTail = errTail.text().slice(-4000);

            const runFailure = classify.classifyRun({
                exitCode: run.code,
                timedOut: run.timedOut,
                killed: run.killed,
                cancelled: cancelled(),
                errors: parsed.errors,
                stderr: errTail.text(),
                spawnError: run.spawnError,
                program: cli.program,
                timeoutS: quickTimeoutS,
            });
            if (runFailure) {
                return fromFailure(runFailure, startedAt, {
                    mode: "quick",
                    quick: quickInfo,
                    modelMs,
                    modelText,
                    logs: { stderrTail },
                });
            }
            if (cancelled()) {
                return makeResult("canceled", startedAt, {
                    mode: "quick",
                    quick: quickInfo,
                    message: "The test run was stopped by the user.",
                    modelMs,
                    modelText,
                });
            }

            const verdict = classify.evaluateQuickAnswer(reply, question.expected);
            const snippet = classify.clipText(reply, 120);
            let message;
            if (verdict.ok) {
                message = `Correct answer: ${question.a} + ${question.b} = ${question.expected}.`;
            } else if (verdict.answered == null) {
                message =
                    snippet === ""
                        ? `The model finished without returning an answer. Expected ${question.expected} for ${question.a} + ${question.b}.`
                        : `The model did not return a numeric answer (replied "${snippet}"). Expected ${question.expected} for ${question.a} + ${question.b}.`;
            } else {
                message = `Wrong answer: the model replied ${verdict.answered} but ${question.a} + ${question.b} = ${question.expected}.`;
            }
            return makeResult(verdict.ok ? "passed" : "failed", startedAt, {
                reason: verdict.ok ? "quick_passed" : "quick_failed",
                mode: "quick",
                quick: {
                    ...quickInfo,
                    answered: verdict.answered,
                },
                message,
                modelMs,
                modelText,
                passed: verdict.ok ? 1 : 0,
                total: 1,
                tasksPassed: verdict.ok ? 1 : 0,
                tasksTotal: 0,
                tasks: null,
                percent: verdict.ok ? 100 : 0,
                score: verdict.ok ? 1 : 0,
                exitCode: run.code,
                logs: { stderrTail },
            });
        } catch (err) {
            return makeResult("runner_error", startedAt, {
                mode: "quick",
                quick: quickInfo,
                message: `Unexpected error while running the test: ${errorText(err)}`,
                modelMs,
                modelText,
            });
        }
    }

    /**
     * @param {CancelToken} token
     * @param {import("./selection.js").TestModel} model
     * @param {RunHooks} hooks
     * @param {{ mode?: string, quick?: { a: number, b: number, expected: number, prompt: string } | null }} [options]
     * @returns {Promise<any>}
     */
    async function execute(token, model, hooks, options) {
        const startedAt = Date.now();
        if (options && options.mode === "quick") {
            return executeQuick(token, model, hooks, options.quick || null, startedAt);
        }
        const phase = (/** @type {string} */ p) => {
            if (hooks && typeof hooks.onPhase === "function") {
                try {
                    hooks.onPhase(p);
                } catch {
                    // Listener errors never break a run.
                }
            }
        };
        const cancelled = () => token.cancelled;

        const cli = App && typeof App.CliCommand === "function" ? App.CliCommand() : null;
        if (!cli || typeof cli.program !== "string" || cli.program === "") {
            return makeResult("runner_error", startedAt, {
                message: "The OpenCode CLI command is not available in this window.",
            });
        }
        if (cancelled()) {
            return makeResult("canceled", startedAt, { message: "The test run was stopped by the user." });
        }

        phase("preparing");
        const mk = await spawnCollect(token, "node", ["-e", MKDTEMP_SCRIPT], { timeout: 20 });
        if (cancelled()) {
            return makeResult("canceled", startedAt, { message: "The test run was stopped by the user." });
        }
        const dir = mk.stdout.trim().split(/\r?\n/).pop() || "";
        if (!mk.ok || dir === "") {
            let message;
            if (mk.error) {
                message = `Could not launch Node.js: ${mk.error}`;
            } else if (mk.timedOut) {
                message = "Creating the temporary workspace took too long.";
            } else {
                message = `Could not create the temporary workspace: ${classify.tailLines(mk.stderr, 2).slice(0, 300)}`;
            }
            return makeResult("runner_error", startedAt, { message, phase: "setup" });
        }

        let modelText = "";
        let modelMs = null;
        let testMs = null;
        let stderrTail = "";
        try {
            for (const file of tasksMod.STARTER_FILES) {
                const wrote = await writeFile(token, dir, file.path, file.content);
                if (cancelled()) {
                    return makeResult("canceled", startedAt, { message: "The test run was stopped by the user." });
                }
                if (!wrote) {
                    return makeResult("runner_error", startedAt, {
                        message: `Could not write the starter file "${file.path}".`,
                        phase: "setup",
                    });
                }
            }

            // 1. The model works on the tasks. Hidden tests are not in the directory yet.
            phase("model");
            const parser = createStreamParser();
            const errTail = tailCollector(16000);
            const cliArgs = Array.from(cli.args || [])
                .map((a) => String(a))
                .concat([
                    "run",
                    "--model",
                    `${model.providerId}/${model.modelId}`,
                    "--format",
                    "json",
                    "--auto",
                    "--archived",
                    tasksMod.PROMPT,
                ]);
            const modelStarted = Date.now();
            const run = await spawnCollect(token, cli.program, cliArgs, {
                cwd: dir,
                timeout: modelTimeoutS,
                onStdoutLine: parser.onLine,
                onStderr: errTail.push,
            });
            modelMs = Date.now() - modelStarted;
            const parsed = parser.result();
            modelText = classify.clipText(parsed.texts[0] || "", 500);
            stderrTail = errTail.text().slice(-4000);

            const runFailure = classify.classifyRun({
                exitCode: run.code,
                timedOut: run.timedOut,
                killed: run.killed,
                cancelled: cancelled(),
                errors: parsed.errors,
                stderr: errTail.text(),
                spawnError: run.spawnError,
                program: cli.program,
                timeoutS: modelTimeoutS,
            });
            if (runFailure) {
                return fromFailure(runFailure, startedAt, {
                    modelMs,
                    modelText,
                    phase: "model",
                    logs: { stderrTail },
                });
            }
            if (cancelled()) {
                return makeResult("canceled", startedAt, { message: "The test run was stopped by the user." });
            }

            // 2. The model has finished: copy the hidden tests in and execute them.
            phase("tests");
            const wroteTest = await writeFile(token, dir, tasksMod.TEST_FILE, tasksMod.HIDDEN_TEST_SOURCE);
            if (cancelled()) {
                return makeResult("canceled", startedAt, { message: "The test run was stopped by the user." });
            }
            if (!wroteTest) {
                return makeResult("runner_error", startedAt, {
                    message: "Could not write the hidden test file.",
                    modelMs,
                    modelText,
                    phase: "tests",
                });
            }
            const testStarted = Date.now();
            const test = await spawnCollect(token, "node", [tasksMod.TEST_FILE], {
                cwd: dir,
                timeout: testTimeoutS,
            });
            testMs = Date.now() - testStarted;
            if (cancelled()) {
                return makeResult("canceled", startedAt, {
                    message: "The test run was stopped by the user.",
                    modelMs,
                    modelText,
                    testMs,
                });
            }
            if (test.spawnError) {
                return makeResult("runner_error", startedAt, {
                    message: `Could not run the hidden tests: ${test.spawnError}`,
                    detail: classify.tailLines(test.stderr, 3).slice(0, 500),
                    modelMs,
                    modelText,
                    testMs,
                    phase: "tests",
                });
            }
            const raw = await readResultFile(token, dir);
            if (cancelled()) {
                return makeResult("canceled", startedAt, {
                    message: "The test run was stopped by the user.",
                    modelMs,
                    modelText,
                    testMs,
                });
            }
            const summary = classify.summarizeTests(raw, tasksMod.TASKS);
            const allPassed = summary.allPassed && test.ok;
            const testLog = classify.tailLines(test.stderr, 4).slice(0, 600);
            let message;
            if (allPassed) {
                message = `All ${summary.total} assertions passed across ${summary.tasksTotal} tasks.`;
            } else if (test.timedOut) {
                message = `The hidden tests exceeded the ${testTimeoutS}-second limit and were stopped; ${summary.passed} of ${summary.total} assertions were recorded.`;
            } else if (!test.ok && summary.passed === 0 && summary.tasks.every((t) => t.ran === false)) {
                message = `The hidden test process failed (exit code ${test.code == null ? "unknown" : test.code})${testLog ? `: ${testLog}` : "."}`;
            } else {
                message = `${summary.passed} of ${summary.total} assertions passed (${summary.tasksPassed} of ${summary.tasksTotal} tasks fully passed).`;
            }
            const result = makeResult(allPassed ? "passed" : "failed", startedAt, {
                message,
                detail: testLog || (test.timedOut ? "test-timeout" : ""),
                score: summary.ratio,
                percent: summary.percent,
                passed: summary.passed,
                total: summary.total,
                tasksPassed: summary.tasksPassed,
                tasksTotal: summary.tasksTotal,
                tasks: summary.tasks,
                modelMs,
                modelText,
                testMs,
                exitCode: test.code,
                logs: { stderrTail },
            });
            return result;
        } catch (err) {
            return makeResult("runner_error", startedAt, {
                message: `Unexpected error while running the test: ${errorText(err)}`,
                modelMs,
                modelText,
                testMs,
            });
        } finally {
            await cleanupDir(dir);
        }
    }

    /**
     * Starts one model run, returning its promise and a cancel function.
     * @param {import("./selection.js").TestModel} model
     * @param {RunHooks} [hooks]
     * @param {{ mode?: string, quick?: { a: number, b: number, expected: number, prompt: string } | null }} [options]
     */
    function run(model, hooks, options) {
        /** @type {CancelToken} */
        const token = {
            cancelled: false,
            handles: new Set(),
            kill() {
                if (token.cancelled) {
                    return;
                }
                token.cancelled = true;
                for (const handle of Array.from(token.handles)) {
                    try {
                        handle.Kill();
                    } catch {
                        // Already gone.
                    }
                }
            },
        };
        /** @type {RunHooks} */
        const safeHooks = hooks || {};
        const safeOptions = options || {};
        const mode = safeOptions.mode === "quick" ? "quick" : "full";
        const promise = execute(token, model, safeHooks, safeOptions).catch((/** @type {unknown} */ err) =>
            makeResult("runner_error", Date.now(), {
                mode,
                message: `Unexpected error while running the test: ${errorText(err)}`,
            })
        );
        return {
            promise,
            cancel: () => token.kill(),
        };
    }

    return { run };
}

module.exports = { createRunner };

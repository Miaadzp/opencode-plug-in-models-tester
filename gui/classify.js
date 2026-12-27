"use strict";

/**
 * Failure classification and hidden-test result helpers.
 *
 * Plain CommonJS with no host dependencies so `node --test` can cover every branch.
 * The verdict for a model always comes from its real run: `opencode run --format json`
 * stream events, exit state, and the hidden test results written in the workspace.
 */

/** Reason metadata (label, title, and hint) shared by the panel and the exported report. */
/** @type {Readonly<Record<string, { label: string, title: string, hint: string }>>} */
const REASONS = Object.freeze({
    auth: {
        label: "Not connected",
        title: "Provider not connected (401)",
        hint: "No credentials were found for this provider. Run `opencode auth login` once or set the provider's API key environment variable, then test again.",
    },
    forbidden: {
        label: "Access denied",
        title: "Access to this model is forbidden (403)",
        hint: "Your account or API key is not allowed to use this model. Check your plan and permissions in the provider dashboard.",
    },
    unavailable: {
        label: "Unavailable",
        title: "Model unavailable (404)",
        hint: "The provider could not find this model. The catalog entry may be out of date, or the model may no longer be offered.",
    },
    rate_limit: {
        label: "Rate limited",
        title: "Rate limit or quota exceeded (429)",
        hint: "You have reached the provider's request or quota limit. Wait a moment and try again, or check your plan's quota.",
    },
    billing: {
        label: "Insufficient credit",
        title: "Insufficient credit (402)",
        hint: "Your account does not have enough credit for this model. Add credit or update billing in your provider account.",
    },
    network: {
        label: "Network error",
        title: "Could not reach the provider",
        hint: "Check your network connection, DNS, proxy and provider endpoint, then test again.",
    },
    timeout: {
        label: "Timed out",
        title: "The run timed out",
        hint: "The model did not finish within the time limit. It may be slow or reasoning for a long time; try again later.",
    },
    canceled: {
        label: "Canceled",
        title: "Test canceled",
        hint: "The test run was stopped by the user.",
    },
    cli_error: {
        label: "CLI error",
        title: "OpenCode CLI run failed",
        hint: "Review the error output below. If the problem persists, try the same model manually with `opencode run --model ...`.",
    },
    runner_error: {
        label: "Tool error",
        title: "Test harness failed",
        hint: "Helper processes could not be started. Make sure Node.js 18 or newer is on PATH and try again.",
    },
    tests_failed: {
        label: "Failed",
        title: "Hidden tests failed",
        hint: "The model produced code, but not all hidden assertions passed. Review each task's details, including expected and actual values.",
    },
    passed: {
        label: "Passed",
        title: "All tests passed",
        hint: "",
    },
    quick_passed: {
        label: "Passed",
        title: "Quick check passed",
        hint: "",
    },
    quick_failed: {
        label: "Failed",
        title: "Quick check failed",
        hint: "The provider connection works, but the model did not give the expected answer to a simple arithmetic question. Try again; if it keeps failing, the model may be unsuitable or too slow for this check.",
    },
});

/** Statuses an entry can have while a run is in progress or skipped before running. */
const ENTRY_STATUS = Object.freeze({
    queued: { label: "Queued", tone: "neutral" },
    running: { label: "Running", tone: "accent" },
    removed: { label: "Removed from picker", tone: "warning" },
    auth_skipped: { label: "Not connected", tone: "danger" },
});

const RE_AUTH =
    /\b401\b|unauthori[sz]ed|login required|not (?:logged|signed) in|not authenticated|no auth(?:entication)?|missing (?:api[ _-]?key|credentials?|token)|invalid (?:api[ _-]?key|credentials?|token)|api[ _-]?key (?:is )?(?:missing|invalid|required)|authentication (?:failed|required|error)|could not authenticate|invalid x-api-key/i;
const RE_FORBIDDEN =
    /\b403\b|\bforbidden\b|permission denied|access denied|not allowed to (?:use|access)|insufficient permissions|not authorized to (?:use|access)/i;
const RE_BILLING =
    /\b402\b|payment required|insufficient (?:funds|balance|credits?|quota)|out of credits?|credit balance|billing (?:hard )?limit|add (?:a )?payment|purchase credits?/i;
const RE_RATE =
    /\b429\b|rate[ _-]?limit|too many requests|quota|usage limit|limit exceeded|exceeded (?:your|the) (?:rate|quota|limit)|insufficient_quota|tokens per minute/i;
const RE_UNAVAILABLE =
    /\b404\b|no[-_. ]?route|model (?:not found|unavailable|does not exist|is not available|not supported|not found)|unknown model|no such model|model_not_found|does not exist|is not a valid model|invalid model/i;
const RE_NETWORK =
    /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|UND_ERR_HEADERS_TIMEOUT|fetch failed|network error|socket hang up|getaddrinfo|connection (?:refused|reset|closed|error|timed out)|unable to connect|could not connect|failed to fetch|certificate|self[- ]signed cert/i;
const RE_TIMEOUT = /\btimed? ?out\b|\btimeout\b|\b408\b|deadline exceeded/i;

/** @param {string} reason */
function reasonInfo(reason) {
    return REASONS[reason] || REASONS.cli_error;
}

/**
 * @param {string} reason
 * @param {string} message
 * @param {Record<string, any>} [extra]
 * @returns {Record<string, any>}
 */
function fail(reason, message, extra) {
    const info = reasonInfo(reason);
    /** @type {Record<string, any>} */
    const out = {
        ok: false,
        reason,
        label: info.label,
        title: info.title,
        hint: info.hint,
        message: String(message == null ? "" : message).trim() || info.title,
    };
    if (extra) {
        for (const k of Object.keys(extra)) {
            if (extra[k] !== undefined && extra[k] !== null && extra[k] !== "") {
                out[k] = extra[k];
            }
        }
    }
    return out;
}

/**
 * Extracts the first HTTP-like status from an error event object.
 * @param {any} err
 * @returns {number | null}
 */
function statusOf(err) {
    if (!err || typeof err !== "object") {
        return null;
    }
    const candidates = [
        err.status,
        err.statusCode,
        err.data && err.data.status,
        err.data && err.data.statusCode,
        err.response && err.response.status,
        err.cause && err.cause.status,
        err.cause && err.cause.statusCode,
    ];
    for (const c of candidates) {
        const n = typeof c === "string" ? Number(c) : c;
        if (typeof n === "number" && Number.isFinite(n) && n >= 100 && n < 600) {
            return n;
        }
    }
    const text = `${err.message || ""} ${err.type || ""} ${err.name || ""}`;
    const m = /\b(400|401|402|403|404|408|409|413|422|429|500|502|503|504)\b/.exec(text);
    return m ? Number(m[1]) : null;
}

/**
 * Normalizes one `{"type":"error","error":{...}}` event payload into a flat error object.
 * @param {any} err
 * @returns {{ type: string, name: string, message: string, status: number | null, raw: string } | null}
 */
function normalizeErrorEvent(err) {
    if (err == null) {
        return null;
    }
    if (typeof err === "string") {
        return { type: "error", name: "error", message: err, status: null, raw: err.slice(0, 2000) };
    }
    if (typeof err !== "object") {
        return { type: "error", name: "error", message: String(err), status: null, raw: String(err) };
    }
    const data = err.data && typeof err.data === "object" ? err.data : null;
    const response = err.response && typeof err.response === "object" ? err.response : null;
    const type = String(err.type || (data && data.type) || err.code || "error");
    const name = String(err.name || "");
    let message = err.message || (data && data.message) || "";
    if (!message && response && typeof response.body === "string") {
        message = response.body;
    }
    if (!message) {
        try {
            message = JSON.stringify(err);
        } catch {
            message = String(err);
        }
    }
    let raw = "";
    try {
        raw = JSON.stringify(err);
    } catch {
        raw = String(message);
    }
    return {
        type,
        name,
        message: String(message).trim() || type,
        status: statusOf({ ...err, data: data || undefined, response: response || undefined }),
        raw: raw.slice(0, 2000),
    };
}

/**
 * Parses `opencode run --format json` output.
 * @param {string} stdout
 */
function parseRunStream(stdout) {
    /** @type {any[]} */
    const events = [];
    /** @type {ReturnType<typeof normalizeErrorEvent>[]} */
    const errors = [];
    /** @type {string[]} */
    const texts = [];
    /** @type {string | null} */
    let sessionID = null;
    for (const rawLine of String(stdout || "").split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line === "") {
            continue;
        }
        let event;
        try {
            event = JSON.parse(line);
        } catch {
            continue;
        }
        if (!event || typeof event !== "object") {
            continue;
        }
        const type = typeof event.type === "string" ? event.type : "unknown";
        events.push(event);
        if (!sessionID && typeof event.sessionID === "string") {
            sessionID = event.sessionID;
        }
        if (type === "error") {
            const normalized = normalizeErrorEvent(event.error !== undefined ? event.error : event);
            if (normalized) {
                errors.push(normalized);
            }
        } else if (type === "text" && event.part && typeof event.part.text === "string") {
            texts.push(event.part.text);
        }
    }
    return { events, errors: errors.filter(Boolean), texts, sessionID };
}

/**
 * Classifies one provider/CLI error object into a failure reason, or null when unknown.
 * @param {any} err
 * @returns {{ reason: string, message: string, status: number | null, type: string } | null}
 */
function classifyError(err) {
    if (err == null) {
        return null;
    }
    const norm = normalizeErrorEvent(err);
    if (!norm) {
        return null;
    }
    const type = `${norm.type} ${norm.name}`.toLowerCase();
    const message = norm.message;
    const status = norm.status;
    /** @param {string} reason */
    const hit = (reason) => ({ reason, message, status, type: norm.type });

    // Explicit error types and HTTP statuses are the strongest signal.
    if (/no[-_. ]?route|model[-_. ]?(?:unavailable|not[-_. ]?found)|provider\.no[-_. ]?route/.test(type)) {
        return hit("unavailable");
    }
    if (/provider\.auth|\bauth(?:entication|orization)?\b|unauthori[sz]ed|invalid[-_. ]?api[-_. ]?key|missing[-_. ]?api[-_. ]?key/.test(type)) {
        return hit("auth");
    }
    if (status === 401) {
        return hit("auth");
    }
    if (status === 403 || /forbidden|permission|access[-_. ]?denied/.test(type)) {
        return hit("forbidden");
    }
    if (status === 402) {
        return hit("billing");
    }
    if (status === 429) {
        return hit("rate_limit");
    }
    if (status === 404) {
        return hit("unavailable");
    }
    if (status === 408) {
        return hit("timeout");
    }
    if (RE_UNAVAILABLE.test(message)) {
        return hit("unavailable");
    }
    if (RE_AUTH.test(message)) {
        return hit("auth");
    }
    if (RE_FORBIDDEN.test(message)) {
        return hit("forbidden");
    }
    if (RE_BILLING.test(message)) {
        return hit("billing");
    }
    if (RE_RATE.test(message)) {
        return hit("rate_limit");
    }
    if (RE_NETWORK.test(message)) {
        return hit("network");
    }
    if (RE_TIMEOUT.test(message)) {
        return hit("timeout");
    }
    return null;
}

/** @param {string} text @param {number} count */
function tailLines(text, count) {
    const lines = String(text || "")
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
    return lines.slice(-count).join("\n");
}

/**
 * Turns the exit state and parsed stream of one `opencode run` into a failure verdict,
 * or null when the model run itself succeeded and hidden tests should be executed.
 *
 * @param {{
 *   exitCode?: number | null,
 *   timedOut?: boolean,
 *   killed?: boolean,
 *   cancelled?: boolean,
 *   errors?: any[],
 *   stderr?: string,
 *   stdout?: string,
 *   spawnError?: string | null,
 *   program?: string,
 *   timeoutS?: number,
 * }} input
 */
function classifyRun(input) {
    const timeoutS = input.timeoutS || 90;
    if (input.spawnError) {
        const text = String(input.spawnError);
        if (input.program === "node" || /\bnode(?:\.exe)?\b/i.test(text)) {
            return fail("runner_error", "Could not start the helper process: Node.js was not found or failed to start.", {
                detail: text.slice(0, 500),
            });
        }
        return fail("cli_error", `Could not start the OpenCode CLI: ${text.slice(0, 500)}`);
    }
    if (input.cancelled) {
        return fail("canceled", "The test run was stopped by the user.");
    }
    if (input.timedOut) {
        return fail("timeout", `The model did not finish within the ${timeoutS}-second limit.`);
    }
    if (input.killed) {
        return fail("canceled", "The model run was stopped.");
    }

    const errors = Array.isArray(input.errors) ? input.errors : [];
    if (errors.length > 0) {
        for (const err of errors) {
            const hit = classifyError(err);
            if (hit) {
                return fail(hit.reason, hit.message || reasonInfo(hit.reason).title, {
                    status: hit.status,
                    errorType: hit.type,
                });
            }
        }
        const first = normalizeErrorEvent(errors[0]);
        const message = first ? first.message : String(errors[0]);
        return fail("cli_error", message, { errorType: first ? first.type : undefined });
    }

    const code = typeof input.exitCode === "number" ? input.exitCode : null;
    if (code === 0) {
        return null;
    }

    const stderr = String(input.stderr || "");
    const stdout = String(input.stdout || "");
    const lines = tailLines(stderr, 6) || tailLines(stdout, 6);
    if (lines) {
        const hit = classifyError({ message: lines });
        if (hit) {
            return fail(hit.reason, hit.message, { status: hit.status, detail: lines.slice(0, 800) });
        }
    }
    if (code == null) {
        return fail("cli_error", "The OpenCode CLI closed without an exit code.");
    }
    return fail(
        "cli_error",
        lines
            ? `The OpenCode CLI exited with code ${code}: ${lines.slice(0, 600)}`
            : `The OpenCode CLI exited with code ${code}.`,
        { exitCode: code }
    );
}

/**
 * @param {any} a
 * @returns {{ name: string, ok: boolean, expected?: string, actual?: string, message?: string }}
 */
function normalizeAssertion(a) {
    /** @type {{ name: string, ok: boolean, expected?: string, actual?: string, message?: string }} */
    const out = { name: String(a && a.name != null ? a.name : "Check"), ok: Boolean(a && a.ok) };
    if (a && a.expected != null) {
        out.expected = String(a.expected);
    }
    if (a && a.actual != null) {
        out.actual = String(a.actual);
    }
    if (a && a.message != null && a.message !== "") {
        out.message = String(a.message);
    }
    return out;
}

/**
 * Merges the hidden test runner's JSONL output into per-task results and a total score.
 * Tasks without a record (test runner crashed or timed out before reaching them) count as failed.
 *
 * @param {string} rawText
 * @param {{ id: string, title: string, file: string, exportName: string, assertions: number }[]} taskDefs
 */
function summarizeTests(rawText, taskDefs) {
    /** @type {Map<string, any>} */
    const byId = new Map();
    for (const rawLine of String(rawText || "").split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line === "") {
            continue;
        }
        try {
            const parsed = JSON.parse(line);
            if (parsed && typeof parsed.id === "string") {
                byId.set(parsed.id, parsed);
            }
        } catch {
            // A truncated final line from a crashed test process is ignored; the task stays failed.
        }
    }

    let passed = 0;
    let total = 0;
    let tasksPassed = 0;
    const tasks = [];
    for (const def of taskDefs || []) {
        const got = byId.get(def.id);
        const taskTotal =
            got && typeof got.total === "number" && got.total > 0 ? Math.floor(got.total) : def.assertions;
        /** @type {ReturnType<typeof normalizeAssertion>[]} */
        let assertions;
        let taskPassed;
        if (got && Array.isArray(got.assertions) && got.assertions.length > 0) {
            assertions = got.assertions.map(normalizeAssertion);
            const okCount = assertions.filter((a) => a.ok).length;
            const reported = typeof got.passed === "number" && Number.isFinite(got.passed) ? got.passed : okCount;
            taskPassed = Math.max(0, Math.min(taskTotal, Math.floor(reported)));
        } else if (got) {
            assertions = [];
            const reported = typeof got.passed === "number" && Number.isFinite(got.passed) ? got.passed : 0;
            taskPassed = Math.max(0, Math.min(taskTotal, Math.floor(reported)));
        } else {
            assertions = [
                {
                    name: "Run the hidden tests for this task",
                    ok: false,
                    actual: "The tests for this task did not run (the test process stopped before reaching it).",
                },
            ];
            taskPassed = 0;
        }
        passed += taskPassed;
        total += taskTotal;
        if (taskPassed === taskTotal && taskTotal > 0) {
            tasksPassed++;
        }
        tasks.push({
            id: def.id,
            title: def.title,
            file: def.file,
            exportName: def.exportName,
            passed: taskPassed,
            total: taskTotal,
            ok: taskPassed === taskTotal && taskTotal > 0,
            ran: Boolean(got),
            assertions,
        });
    }
    const allPassed = total > 0 && passed === total && tasks.length > 0 && tasksPassed === tasks.length;
    const ratio = total > 0 ? passed / total : 0;
    return {
        tasks,
        passed,
        total,
        tasksPassed,
        tasksTotal: tasks.length,
        ratio,
        percent: Math.round(ratio * 100),
        allPassed,
    };
}

/** @param {string | null | undefined} text @param {number} max */
function clipText(text, max) {
    const s = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
    return s.length > max ? s.slice(0, Math.max(0, max - 1)) + "…" : s;
}

/**
 * Extracts the final number from a Quick check reply and compares it with the expected sum.
 * Thousands separators (for example "1,402"), markdown emphasis, surrounding prose, and
 * decimal forms of whole numbers (for example "579.0") are tolerated; the last number in
 * the reply is treated as the model's final answer.
 * @param {string | null | undefined} text
 * @param {number} expected
 * @returns {{ ok: boolean, answered: number | null }}
 */
function evaluateQuickAnswer(text, expected) {
    const cleaned = String(text == null ? "" : text)
        .replace(/[`*_]/g, " ")
        .replace(/[\u00A0\u2009\u202F]/g, " ");
    const matches = cleaned.match(/-?\d[\d,]*(?:\.\d+)?/g) || [];
    let answered = null;
    for (let i = matches.length - 1; i >= 0; i--) {
        const token = matches[i].replace(/,/g, "");
        if (!/^-?\d+(?:\.\d+)?$/.test(token)) {
            continue;
        }
        const value = Number(token);
        if (Number.isFinite(value)) {
            answered = value;
            break;
        }
    }
    return { ok: answered === expected, answered };
}

module.exports = {
    REASONS,
    ENTRY_STATUS,
    reasonInfo,
    fail,
    statusOf,
    normalizeErrorEvent,
    parseRunStream,
    classifyError,
    classifyRun,
    normalizeAssertion,
    summarizeTests,
    tailLines,
    clipText,
    evaluateQuickAnswer,
};

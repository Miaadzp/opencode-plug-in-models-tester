"use strict";

/**
 * Panel rendering for the Model Test plugin (English UI).
 *
 * Pure presentation: reads the shared state through `env`, computes the live catalog view
 * from `env.liveModels()` (which calls `Models.List()` at render time) and calls `env.actions.*`.
 */

const ui = require("@opencode/ui");
const tasks = require("./tasks.js");
const classify = require("./classify.js");
const selection = require("./selection.js");

/** @param {string | number} value */
function num(value) {
    return String(value);
}

/** @param {number} ratio */
function percent(ratio) {
    return `${Math.round(ratio * 100)}%`;
}

/**
 * Formats a duration in milliseconds using compact English units, e.g. "1.2s", "45s", "2m 05s".
 * @param {number | null | undefined} ms
 */
function fmtSeconds(ms) {
    if (ms == null || !Number.isFinite(ms)) {
        return "—";
    }
    const s = Math.max(0, ms) / 1000;
    if (s < 60) {
        return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
    }
    const m = Math.floor(s / 60);
    const r = Math.round(s % 60);
    return `${m}m ${String(r).padStart(2, "0")}s`;
}

/**
 * @param {number} count
 * @param {string} singular
 * @param {string} pluralForm
 */
function plural(count, singular, pluralForm) {
    return count === 1 ? singular : pluralForm;
}

// ---------------------------------------------------------------------------
// Status metadata
// ---------------------------------------------------------------------------

/**
 * @typedef {{ label: string, variant: "neutral" | "accent" | "subtle" | "warning" | "danger" | "success", icon?: IconName, tone: Color }} StatusMeta
 * @typedef {{
 *   key: string, providerId: string, modelId: string, name: string, providerName: string,
 *   free: boolean, paid: boolean, status: string, phase?: string | null, durationMs?: number | null,
 *   result?: any, removedMidRun?: boolean, note?: string | null
 * }} RunEntry
 * @typedef {{ startedAt: number, finishedAt?: number | null, cancelled?: boolean, mode?: string, entries: RunEntry[] }} RunLike
 * @typedef {{
 *   total: number, done: number, queued: number, running: number, passed: number, failed: number,
 *   notConnected: number, errors: number, canceled: number, removed: number
 * }} RunCounts
 */

/** @type {Record<string, StatusMeta>} */
const STATUS = {
    queued: { label: "Queued", variant: "neutral", icon: "clock", tone: "text-muted" },
    preparing: { label: "Preparing", variant: "accent", icon: "flask", tone: "accent" },
    model: { label: "Running model", variant: "accent", icon: "flask", tone: "accent" },
    tests: { label: "Running tests", variant: "accent", icon: "flask", tone: "accent" },
    passed: { label: "Passed", variant: "success", icon: "circle-check", tone: "status-success" },
    failed: { label: "Failed", variant: "danger", icon: "circle-x", tone: "status-danger" },
    auth: { label: "Not connected", variant: "danger", icon: "lock", tone: "status-danger" },
    auth_skipped: { label: "Not connected", variant: "danger", icon: "lock", tone: "status-danger" },
    forbidden: { label: "Access denied (403)", variant: "danger", icon: "lock", tone: "status-danger" },
    unavailable: { label: "Unavailable (404)", variant: "danger", icon: "circle-exclamation", tone: "status-danger" },
    rate_limit: { label: "Rate limited (429)", variant: "warning", icon: "clock", tone: "status-warning" },
    billing: { label: "Insufficient credit (402)", variant: "warning", icon: "circle-exclamation", tone: "status-warning" },
    network: { label: "Network error", variant: "danger", icon: "globe", tone: "status-danger" },
    timeout: { label: "Timed out", variant: "warning", icon: "clock", tone: "status-warning" },
    canceled: { label: "Canceled", variant: "neutral", icon: "stop", tone: "text-muted" },
    removed: { label: "Removed from picker", variant: "warning", icon: "refresh", tone: "status-warning" },
    cli_error: { label: "CLI error", variant: "danger", icon: "warning", tone: "status-danger" },
    runner_error: { label: "Tool error", variant: "danger", icon: "warning", tone: "status-danger" },
};

/** @type {StatusMeta} */
const FALLBACK_STATUS = STATUS.cli_error;

/**
 * @param {any} entry
 * @returns {StatusMeta}
 */
function statusOf(entry) {
    if (entry.status === "running") {
        if (entry.phase === "tests") {
            return STATUS.tests;
        }
        if (entry.phase === "model") {
            return STATUS.model;
        }
        return STATUS.preparing;
    }
    return STATUS[entry.status] || FALLBACK_STATUS;
}

/** @type {Record<string, string>} */
const TASK_SUMMARIES = {
    groupBy: "Groups array items by the key returned from keyFn, preserving order and leaving the input array unchanged.",
    debounce: "Fixes a broken debounce implementation: real delay, preserved this and latest arguments, cancel and flush.",
    retry: "Retries an async function with attempt numbers, a delay between attempts and rejection with the last error.",
    LRUCache: "A bounded LRU cache class: get, put, has, size and keys ordered from least to most recently used.",
    parseQuery: "Parses a query string with resilient percent-decoding, + as space and last-value-wins for repeated keys.",
};

/**
 * Counts entries by status group.
 * @param {RunLike} run
 * @returns {RunCounts}
 */
function countRun(run) {
    const counts = {
        total: run.entries.length,
        done: 0,
        queued: 0,
        running: 0,
        passed: 0,
        failed: 0,
        notConnected: 0,
        errors: 0,
        canceled: 0,
        removed: 0,
    };
    for (const entry of run.entries) {
        if (entry.status === "queued") {
            counts.queued++;
            continue;
        }
        if (entry.status === "running") {
            counts.running++;
            continue;
        }
        counts.done++;
        if (entry.status === "passed") {
            counts.passed++;
        } else if (entry.status === "failed") {
            counts.failed++;
        } else if (entry.status === "auth" || entry.status === "auth_skipped") {
            counts.notConnected++;
        } else if (entry.status === "canceled") {
            counts.canceled++;
        } else if (entry.status === "removed") {
            counts.removed++;
        } else {
            counts.errors++;
        }
    }
    return counts;
}

// ---------------------------------------------------------------------------
// Shared style objects (frozen so the host decodes each only once)
// ---------------------------------------------------------------------------

const PANEL = Object.freeze({ key: "mt-panel", w: "full", h: "full", fill: "bg-base" });
const HEADER = Object.freeze({ key: "mt-header", w: "full", gap: 8, px: 12, pt: 12, pb: 8 });
const TABS = Object.freeze({ key: "mt-tabs", w: "full", px: 8, pb: 4 });
const BODY = Object.freeze({ key: "mt-body", w: "full", grow: 1, minH: 0, scrollY: true, px: 12, pb: 20, gap: 10 });
const ROW = Object.freeze({ w: "full", align: "center", gap: 6 });
const COL = Object.freeze({ w: "full", gap: 8 });

// `dir: "auto"` is kept for dynamic text (results, provider messages, model output) so any script
// renders correctly; UI copy uses `dir: "ltr"`.
const T_WRAP = Object.freeze({ size: 12.5, weight: "regular", lineHeight: 20, color: "text-base", wrap: true, selectable: true, dir: "auto" });
const T_WRAP_UI = Object.freeze({ ...T_WRAP, dir: "ltr" });
const T_SMALL = Object.freeze({ size: 11.5, weight: "regular", lineHeight: 17, color: "text-weak", wrap: true, dir: "auto" });
const T_SMALL_UI = Object.freeze({ ...T_SMALL, dir: "ltr" });
const T_MUTED = Object.freeze({ size: 11, weight: "regular", lineHeight: 16, color: "text-muted", wrap: true, dir: "auto" });
const T_MUTED_UI = Object.freeze({ ...T_MUTED, dir: "ltr" });
const T_H2 = Object.freeze({ size: 13, weight: "semibold", lineHeight: 19, color: "text-strong", wrap: false });
const T_NAME = Object.freeze({ size: 12.5, weight: "medium", lineHeight: 18, color: "text-base", truncate: true, shrink: true, minW: 0, dir: "auto" });
const T_MONO = Object.freeze({ size: 11, weight: "regular", lineHeight: 16, color: "text-muted", mono: true, dir: "ltr", truncate: true, shrink: true, minW: 0 });
const T_MONO_WRAP = Object.freeze({ size: 11, weight: "regular", lineHeight: 17, color: "text-base", mono: true, dir: "ltr", wrap: true, selectable: true });

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

/**
 * @param {IconName} icon
 * @param {Color} color
 * @param {string} text
 * @param {"danger" | "warning" | "info"} [tone]
 */
function callout(icon, color, text, tone) {
    const fill = tone === "danger" ? "status-danger-bg" : tone === "warning" ? "status-warning-bg" : "status-info-bg";
    return ui.row({ key: "callout", w: "full", gap: 8, align: "start", pad: 8, radius: 8, fill }, [
        ui.box({ pt: 2 }, [ui.icon(icon, { size: 14, color })]),
        ui.text(text, { size: 11.5, weight: "regular", lineHeight: 18, color: "text-base", wrap: true, selectable: true, dir: "auto", grow: 1, minW: 0 }),
    ]);
}

/**
 * @param {string} label
 * @param {string} value
 * @param {Color} [color]
 */
function metric(label, value, color) {
    return ui.col({ key: `metric-${label}`, gap: 2, px: 9, py: 6, radius: 8, fill: "surface-2", shrink: true }, [
        ui.text(label, { size: 10.5, weight: "regular", lineHeight: 14, color: "text-muted", noWrap: true }),
        ui.text(value, { size: 13, weight: "semibold", lineHeight: 18, color: color || "text-strong", mono: true, tabular: true, noWrap: true, dir: "ltr" }),
    ]);
}

/** @param {any[]} lists */
function flatten(lists) {
    /** @type {any[]} */
    const out = [];
    for (const item of lists) {
        if (item == null || item === false) {
            continue;
        }
        if (Array.isArray(item)) {
            for (const child of item) {
                if (child != null && child !== false) {
                    out.push(child);
                }
            }
        } else {
            out.push(item);
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// Header, tabs
// ---------------------------------------------------------------------------

/**
 * @param {any} env
 * @param {any} live
 */
function headerSection(env, live) {
    const state = env.state;
    /** @type {import("./selection.js").TestModel[]} */
    const models = live;
    const chosen = models.reduce((n, m) => n + (state.selected.has(m.key) ? 1 : 0), 0);
    const quickMode = state.mode === "quick";
    return ui.col(HEADER, [
        ui.row({ ...ROW, gap: 8 }, [
            ui.button({
                key: "mt-start",
                text: state.running ? "Testing…" : quickMode ? "Run Quick Check" : "Run Tests",
                icon: "flask",
                variant: "primary",
                size: "small",
                loading: state.running,
                disabled: state.running || chosen === 0,
                onPress: () => env.actions.start(),
            }),
            ui.button({
                key: "mt-stop",
                text: "Stop",
                icon: "stop",
                variant: "outline",
                size: "small",
                disabled: !state.running,
                onPress: () => env.actions.stop(),
            }),
            ui.spacer(),
            ui.text(`${num(chosen)} ${plural(chosen, "model", "models")} selected`, {
                size: 11.5,
                weight: "regular",
                lineHeight: 16,
                color: chosen > 0 ? "text-weak" : "text-muted",
                noWrap: true,
                truncate: true,
                shrink: true,
                minW: 0,
                dir: "ltr",
            }),
        ]),
        ui.row({ key: "mt-mode-row", w: "full", gap: 6, align: "center" }, [
            ui.pill({
                key: "mt-mode-full",
                text: "Full benchmark",
                icon: "task",
                tone: "success",
                pressed: !quickMode,
                opacity: state.running ? 0.55 : 1,
                onPress: state.running ? undefined : () => env.actions.setMode("full"),
            }),
            ui.pill({
                key: "mt-mode-quick",
                text: "Quick check",
                icon: "clock",
                tone: "success",
                pressed: quickMode,
                opacity: state.running ? 0.55 : 1,
                onPress: state.running ? undefined : () => env.actions.setMode("quick"),
            }),
        ]),
        ui.row({ key: "mt-mode-info", w: "full", gap: 6, align: "center" }, [
            ui.icon("info", { size: 13, color: "text-muted" }),
            ui.text(
                quickMode
                    ? `Quick check: one random arithmetic question per model · reply only the final number · ${num(tasks.QUICK_TIMEOUT_S)}s limit`
                    : `${num(tasks.TASKS.length)} coding tasks · ${num(tasks.TOTAL_ASSERTIONS)} hidden assertions · each model runs in its own temporary workspace with node test.mjs`,
                { size: 11, weight: "regular", lineHeight: 16, color: "text-muted", wrap: true, grow: 1, minW: 0, dir: "ltr" }
            ),
        ]),
    ]);
}

/**
 * @param {any} env
 * @param {RunLike | null} run
 */
function tabsSection(env, run) {
    const state = env.state;
    const counts = run ? countRun(run) : null;
    /** @type {import("./selection.js").TestModel[]} */
    const live = env.liveModels();
    const chosen = live.reduce((n, m) => n + (state.selected.has(m.key) ? 1 : 0), 0);
    const items = [
        {
            id: "results",
            label: "Results",
            icon: "window-analytics",
            badge: counts ? `${num(counts.done)}/${num(counts.total)}` : undefined,
        },
        { id: "models", label: "Models", icon: "models", badge: num(chosen) },
        { id: "tasks", label: "Tasks", icon: "task", badge: num(tasks.TASKS.length) },
    ];
    return ui.col(TABS, [
        ui.tabs({
            key: "mt-tabs-ctl",
            w: "full",
            items,
            value: state.tab,
            variant: "underline",
            size: "small",
            onChange: (event) => env.actions.setTab(String((event && event.value) || "results")),
        }),
    ]);
}

// ---------------------------------------------------------------------------
// Results tab
// ---------------------------------------------------------------------------

/** @param {any} env */
function emptyResults(env) {
    return ui.col({ key: "mt-empty", w: "full", align: "center", gap: 10, py: 26, px: 14 }, [
        ui.box({ w: 46, h: 46, radius: 23, center: true, fill: "surface-2" }, [
            ui.icon("flask", { size: 21, color: "accent" }),
        ]),
        ui.text("No test run yet", {
            size: 14,
            weight: "semibold",
            lineHeight: 20,
            color: "text-strong",
            dir: "ltr",
            textAlign: "center",
        }),
        ui.text(
            "Select the models you want to test on the Models tab, then press Run Tests. Full benchmark runs 5 coding tasks with 41 hidden assertions; Quick check asks one fast arithmetic question. By default, every free model currently shown in the OpenCode model picker is selected.",
            { ...T_SMALL_UI, textAlign: "center", maxW: 340 }
        ),
        ui.button({
            key: "mt-go-models",
            text: "Choose Models",
            icon: "models",
            variant: "outline",
            size: "small",
            onPress: () => env.actions.setTab("models"),
        }),
    ]);
}

/**
 * @param {any} env
 * @param {RunLike} run
 * @param {RunCounts} counts
 */
function progressCard(env, run, counts) {
    const state = env.state;
    const total = Math.max(1, counts.total);
    const elapsed = (run.finishedAt || Date.now()) - run.startedAt;
    const hasProblems = counts.failed + counts.errors + counts.notConnected > 0;
    const label = run.cancelled ? "Stopped" : state.running ? "Running" : "Completed";
    const dotFill = run.cancelled ? "text-muted" : state.running ? "accent" : hasProblems ? "status-warning" : "status-success";
    /** @type {"accent" | "success" | "warning" | "neutral"} */
    const barTone = run.cancelled ? "neutral" : state.running ? "accent" : hasProblems ? "warning" : "success";
    const barValue = state.running
        ? Math.min(counts.total, counts.done + (counts.running > 0 ? 0.4 : 0))
        : counts.done;

    /** @type {any[]} */
    const chips = [];
    /**
     * @param {string} text
     * @param {"neutral" | "accent" | "warning" | "danger" | "success"} variant
     * @param {string} key
     */
    const chip = (text, variant, key) => ui.badge({ key: `chip-${key}`, text, variant });
    if (counts.passed > 0) {
        chips.push(chip(`Passed ${num(counts.passed)}`, "success", "passed"));
    }
    if (counts.failed > 0) {
        chips.push(chip(`Failed ${num(counts.failed)}`, "danger", "failed"));
    }
    if (counts.notConnected > 0) {
        chips.push(chip(`Not connected ${num(counts.notConnected)}`, "danger", "auth"));
    }
    if (counts.errors > 0) {
        chips.push(chip(`Errors ${num(counts.errors)}`, "warning", "errors"));
    }
    if (counts.canceled > 0) {
        chips.push(chip(`Canceled ${num(counts.canceled)}`, "neutral", "canceled"));
    }
    if (counts.removed > 0) {
        chips.push(chip(`Removed ${num(counts.removed)}`, "warning", "removed"));
    }
    if (counts.queued > 0) {
        chips.push(chip(`Queued ${num(counts.queued)}`, "neutral", "queued"));
    }

    const children = [
        ui.row(ROW, [
            ui.box({ w: 7, h: 7, radius: 4, fill: dotFill }),
            ui.text(label, { size: 12.5, weight: "semibold", lineHeight: 18, color: "text-strong", dir: "ltr", noWrap: true }),
            ui.badge({
                key: "run-mode",
                text: run.mode === "quick" ? "Quick check" : "Full benchmark",
                variant: run.mode === "quick" ? "accent" : "neutral",
            }),
            ui.spacer(),
            ui.text(`${num(counts.done)} of ${num(counts.total)} ${plural(counts.total, "model", "models")} · ${fmtSeconds(elapsed)}`, {
                size: 11.5,
                weight: "regular",
                lineHeight: 16,
                color: "text-weak",
                noWrap: true,
                tabular: true,
                dir: "ltr",
            }),
        ]),
        ui.progressBar({
            key: "mt-progress-bar",
            w: "full",
            value: barValue,
            max: total,
            tone: barTone,
            height: 4,
        }),
    ];
    if (chips.length > 0) {
        children.push(ui.row({ key: "mt-chips", w: "full", gap: 5, align: "center", wrap: true }, chips));
    }
    if (counts.running > 0) {
        children.push(
            ui.row({ key: "mt-running-line", w: "full", gap: 6, align: "center" }, [
                ui.loader({ key: "mt-run-loader", size: 12 }),
                ui.text(
                    run.entries
                        .filter((e) => e.status === "running")
                        .map((e) => `${e.name} (${statusOf(e).label})`)
                        .join(" · "),
                    { size: 11, weight: "regular", lineHeight: 16, color: "text-weak", truncate: true, grow: 1, minW: 0, dir: "auto" }
                ),
            ])
        );
    }
    return ui.col({ key: "mt-progress", w: "full", gap: 8, pad: 10, radius: 10, fill: "surface-1" }, children);
}

/**
 * @param {any} env
 * @param {any} run
 */
function actionsRow(env, run) {
    return ui.row({ key: "mt-actions", w: "full", gap: 4, align: "center" }, [
        ui.button({
            key: "mt-copy",
            text: "Copy JSON Report",
            icon: "copy",
            variant: "ghost",
            size: "small",
            onPress: () => env.actions.copyReport(),
        }),
        ui.button({
            key: "mt-export",
            text: "Save Report",
            icon: "download",
            variant: "ghost",
            size: "small",
            onPress: () => env.actions.exportReport(),
        }),
        ui.spacer(),
        ui.text(
            run && run.mode === "quick"
                ? `Concurrency ${num(tasks.QUICK_CONCURRENCY)} · ${num(tasks.QUICK_TIMEOUT_S)}s timeout`
                : `Concurrency ${num(tasks.CONCURRENCY)} · ${num(tasks.MODEL_TIMEOUT_S)}s timeout`,
            {
                size: 10.5,
                weight: "regular",
                lineHeight: 15,
                color: "text-muted",
                noWrap: true,
                dir: "ltr",
                shrink: true,
            }
        ),
    ]);
}

/**
 * @param {any} entry
 * @returns {{ text: string, color: Color }}
 */
function resultSubStat(entry) {
    const result = entry.result;
    if (entry.status === "running") {
        return { text: "…", color: "text-muted" };
    }
    if (result && result.tasks && typeof result.percent === "number") {
        return {
            text: `${num(result.passed)}/${num(result.total)} · ${num(result.percent)}%`,
            color: result.ok ? "status-success" : "status-danger",
        };
    }
    if (result && result.tasks === null && result.message && !result.ok && entry.status !== "removed") {
        return { text: entry.durationMs != null ? fmtSeconds(entry.durationMs) : "", color: "text-muted" };
    }
    return { text: entry.durationMs != null ? fmtSeconds(entry.durationMs) : "", color: "text-muted" };
}

/**
 * @param {any} env
 * @param {RunLike} run
 * @param {any} state
 */
function resultsList(env, run, state) {
    const rows = run.entries.map((entry) => {
        const meta = statusOf(entry);
        const selected = entry.key === state.selectedKey;
        const sub = resultSubStat(entry);
        const badges = [];
        if (entry.free) {
            badges.push(ui.badge({ key: "free", text: "Free", variant: "success" }));
        } else if (entry.paid && !entry.free) {
            badges.push(ui.badge({ key: "paid", text: "Paid", variant: "warning" }));
        }
        return ui.row(
            {
                key: entry.key,
                w: "full",
                gap: 8,
                align: "center",
                px: 9,
                py: 7,
                radius: 8,
                fill: selected ? "surface-selected" : "surface-1",
                hover: "surface-hover",
                onPress: () => env.actions.selectResult(entry.key),
            },
            [
                ui.icon(meta.icon || "circle-exclamation", { size: 16, color: meta.tone }),
                ui.col({ grow: 1, minW: 0, gap: 2 }, [
                    ui.row({ w: "full", align: "center", gap: 5 }, [
                        ui.text(entry.name, { ...T_NAME, grow: 1 }),
                        ...badges,
                    ]),
                    ui.text(entry.key, { ...T_MONO, w: "full" }),
                ]),
                ui.col({ align: "end", gap: 3, shrink: true }, [
                    ui.badge({ key: "status", text: meta.label, variant: meta.variant }),
                    sub.text === "" ? null : ui.text(sub.text, {
                        size: 11,
                        weight: "regular",
                        lineHeight: 15,
                        color: sub.color,
                        mono: true,
                        tabular: true,
                        noWrap: true,
                        dir: "ltr",
                    }),
                ]),
            ]
        );
    });
    return ui.col({ key: "mt-list", w: "full", gap: 4 }, rows);
}

/**
 * @param {any} assertion
 */
function failedAssertionBlock(assertion) {
    const rows = [
        ui.row({ w: "full", gap: 5, align: "start" }, [
            ui.box({ pt: 2 }, [ui.icon("close-small", { size: 12, color: "status-danger" })]),
            ui.text(assertion.name, {
                size: 11.5,
                weight: "regular",
                lineHeight: 17,
                color: "text-base",
                wrap: true,
                selectable: true,
                dir: "auto",
                grow: 1,
                minW: 0,
            }),
        ]),
    ];
    if (assertion.expected != null) {
        rows.push(
            ui.row({ w: "full", gap: 6, align: "start", pl: 17 }, [
                ui.text("Expected:", { size: 10.5, weight: "regular", lineHeight: 17, color: "text-muted", noWrap: true, dir: "ltr" }),
                ui.text(assertion.expected, { ...T_MONO_WRAP, grow: 1, minW: 0 }),
            ])
        );
    }
    if (assertion.actual != null) {
        rows.push(
            ui.row({ w: "full", gap: 6, align: "start", pl: 17 }, [
                ui.text("Received:", { size: 10.5, weight: "regular", lineHeight: 17, color: "text-muted", noWrap: true, dir: "ltr" }),
                ui.text(assertion.actual, { ...T_MONO_WRAP, color: "status-danger", grow: 1, minW: 0 }),
            ])
        );
    }
    if (assertion.message != null) {
        rows.push(
            ui.row({ w: "full", gap: 6, align: "start", pl: 17 }, [
                ui.text("Error:", { size: 10.5, weight: "regular", lineHeight: 17, color: "text-muted", noWrap: true, dir: "ltr" }),
                ui.text(assertion.message, {
                    size: 11,
                    weight: "regular",
                    lineHeight: 17,
                    color: "status-danger",
                    mono: true,
                    dir: "ltr",
                    wrap: true,
                    selectable: true,
                    grow: 1,
                    minW: 0,
                }),
            ])
        );
    }
    return ui.col({ key: `assert-${assertion.name}`, w: "full", gap: 3, pad: 7, radius: 6, fill: "surface-2" }, rows);
}

/**
 * @param {any} task
 */
function taskResultBlock(task) {
    const iconColor = task.ok ? "status-success" : "status-danger";
    const failed = (task.assertions || []).filter((/** @type {any} */ a) => !a.ok);
    const children = [
        ui.row({ w: "full", gap: 6, align: "center" }, [
            ui.icon(task.ok ? "circle-check" : "circle-x", { size: 14, color: iconColor }),
            ui.text(`${task.title}`, {
                size: 12.5,
                weight: "semibold",
                lineHeight: 18,
                color: "text-strong",
                mono: true,
                dir: "ltr",
                grow: 1,
                minW: 0,
                truncate: true,
            }),
            ui.text(`${task.file}`, { size: 10.5, weight: "regular", lineHeight: 15, color: "text-muted", mono: true, noWrap: true }),
            ui.text(`${num(task.passed)}/${num(task.total)}`, {
                size: 11.5,
                weight: "semibold",
                lineHeight: 16,
                color: iconColor,
                mono: true,
                tabular: true,
                noWrap: true,
                dir: "ltr",
            }),
        ]),
    ];
    if (!task.ok) {
        if (failed.length === 0) {
            children.push(ui.text("No results were recorded for this task.", T_MUTED_UI));
        } else {
            for (const assertion of failed.slice(0, 8)) {
                children.push(failedAssertionBlock(assertion));
            }
            if (failed.length > 8) {
                children.push(ui.text(`…and ${num(failed.length - 8)} more failed ${plural(failed.length - 8, "check", "checks")}`, T_MUTED_UI));
            }
        }
    }
    return ui.col({ key: `task-${task.id}`, w: "full", gap: 5, pad: 8, radius: 8, fill: "surface-1" }, children);
}

/**
 * @param {any} env
 * @param {RunLike} run
 * @param {any} state
 */
function detailCard(env, run, state) {
    const entry = run.entries.find((/** @type {any} */ e) => e.key === state.selectedKey) || run.entries[0];
    if (!entry) {
        return null;
    }
    const meta = statusOf(entry);
    const result = entry.result;
    const children = [];

    children.push(
        ui.row({ w: "full", gap: 8, align: "center" }, [
            ui.col({ grow: 1, minW: 0, gap: 2 }, [
                ui.text(entry.name, { ...T_H2, truncate: true, dir: "auto" }),
                ui.text(`${entry.providerName} · ${entry.key}`, {
                    size: 11,
                    weight: "regular",
                    lineHeight: 16,
                    color: "text-muted",
                    truncate: true,
                    dir: "auto",
                }),
            ]),
            ui.badge({ key: "detail-status", text: meta.label, variant: meta.variant, icon: meta.icon }),
        ])
    );

    if (entry.status === "removed") {
        const midRun = entry.removedMidRun || entry.note === "during";
        children.push(
            callout(
                "refresh",
                "status-warning",
                midRun
                    ? "This model was removed from the OpenCode model picker while it was running. The result below comes from that run, but the entry is marked as Removed from picker."
                    : "This model was removed from the OpenCode model picker before its turn, so it was not run.",
                "warning"
            )
        );
    }

    if (result) {
        /** @type {any[]} */
        const metrics = [];
        if (result.tasks) {
            metrics.push(metric("Assertions passed", `${num(result.passed)}/${num(result.total)}`, result.ok ? "status-success" : "status-danger"));
            metrics.push(metric("Score", result.percent != null ? `${num(result.percent)}%` : "—", result.ok ? "status-success" : "status-danger"));
            metrics.push(metric("Tasks passed", `${num(result.tasksPassed)}/${num(result.tasksTotal)}`));
        }
        if (result.mode === "quick" && result.quick) {
            metrics.push(metric("Question", `${num(result.quick.a)} + ${num(result.quick.b)}`));
            metrics.push(metric("Expected", num(result.quick.expected)));
            metrics.push(
                metric(
                    "Answered",
                    result.quick.answered != null ? num(result.quick.answered) : "—",
                    result.ok ? "status-success" : "status-danger"
                )
            );
        }
        if (entry.durationMs != null) {
            metrics.push(metric("Total time", fmtSeconds(entry.durationMs)));
        }
        if (result.modelMs != null && result.testMs != null) {
            metrics.push(metric("Model / Tests", `${fmtSeconds(result.modelMs)} / ${fmtSeconds(result.testMs)}`));
        } else if (result.mode === "quick" && result.modelMs != null) {
            metrics.push(metric("Response time", fmtSeconds(result.modelMs)));
        }
        if (metrics.length > 0) {
            children.push(ui.row({ key: "detail-metrics", w: "full", gap: 6, wrap: true, align: "center" }, metrics));
        }

        if (result.message) {
            children.push(ui.text(result.message, { ...T_WRAP, dir: "auto", w: "full" }));
        }

        if (!result.ok && result.hint && result.hint !== result.message) {
            const tone = result.reason === "auth" || result.reason === "forbidden" || result.reason === "network" ? "danger" : result.reason === "rate_limit" || result.reason === "billing" || result.reason === "timeout" || result.reason === "unavailable" ? "warning" : "info";
            const icon = result.reason === "auth" ? "lock" : result.reason === "rate_limit" || result.reason === "timeout" ? "clock" : "info";
            const color = tone === "danger" ? "status-danger" : tone === "warning" ? "status-warning" : "status-info";
            children.push(callout(icon, color, result.hint, tone));
        }

        if (result.errorType) {
            children.push(
                ui.row({ key: "detail-type", w: "full", gap: 6, align: "center" }, [
                    ui.text("Error type:", { size: 11, weight: "regular", lineHeight: 16, color: "text-muted", noWrap: true, dir: "ltr" }),
                    ui.text(
                        `${result.errorType}${result.statusCode != null ? ` · HTTP ${result.statusCode}` : ""}${result.exitCode != null && !result.tasks ? ` · exit ${result.exitCode}` : ""}`,
                        { size: 11, weight: "regular", lineHeight: 16, color: "text-weak", mono: true, dir: "ltr", wrap: true, selectable: true, grow: 1, minW: 0 }
                    ),
                ])
            );
        }

        if (result.detail) {
            children.push(
                ui.col({ key: "detail-raw", w: "full", gap: 3 }, [
                    ui.text("Output details", { ...T_SMALL_UI, w: "full" }),
                    ui.box({ w: "full", pad: 8, radius: 6, fill: "surface-2", clip: true }, [
                        ui.text(String(result.detail).slice(0, 1500), T_MONO_WRAP),
                    ]),
                ])
            );
        }

        if (result.logs && result.logs.stderrTail) {
            children.push(
                ui.col({ key: "detail-stderr", w: "full", gap: 3 }, [
                    ui.text("Model stderr", { ...T_SMALL_UI, w: "full" }),
                    ui.box({ w: "full", pad: 8, radius: 6, fill: "surface-2", clip: true }, [
                        ui.text(String(result.logs.stderrTail).slice(-1200), T_MONO_WRAP),
                    ]),
                ])
            );
        }

        if (result.modelText) {
            children.push(
                ui.col({ key: "detail-model-text", w: "full", gap: 3 }, [
                    ui.text("Last model message", { ...T_SMALL_UI, w: "full" }),
                    ui.box({ w: "full", pad: 8, radius: 6, fill: "surface-2", clip: true }, [
                        ui.text(result.modelText, { ...T_SMALL, dir: "auto", wrap: true, selectable: true }),
                    ]),
                ])
            );
        }

        if (result.tasks && result.tasks.length > 0) {
            children.push(
                ui.text("Task and hidden assertion details", { ...T_H2, w: "full", dir: "ltr", pt: 2 })
            );
            for (const task of result.tasks) {
                children.push(taskResultBlock(task));
            }
        }
    } else if (entry.status === "queued") {
        children.push(ui.text("This model has not run yet.", T_MUTED_UI));
    }

    return ui.col({ key: "mt-detail", w: "full", gap: 8, pad: 10, radius: 10, fill: "surface-1", border: "border-weak", borderWidth: 1 }, children);
}

/**
 * @param {any} env
 * @param {RunLike | null | undefined} run
 */
function resultsTab(env, run) {
    if (!run) {
        return emptyResults(env);
    }
    const counts = countRun(run);
    return ui.col(COL, [
        progressCard(env, run, counts),
        actionsRow(env, run),
        resultsList(env, run, env.state),
        detailCard(env, run, env.state),
    ]);
}

// ---------------------------------------------------------------------------
// Models tab
// ---------------------------------------------------------------------------

/**
 * @param {any} env
 * @param {import("./selection.js").TestModel} model
 */
function modelRow(env, model) {
    const checked = env.state.selected.has(model.key);
    /** @type {any[]} */
    const tags = [];
    if (model.free) {
        tags.push(ui.badge({ key: "free", text: "Free", variant: "success" }));
    }
    if (selection.isPaidOnly(model)) {
        tags.push(ui.badge({ key: "paid", text: "Paid", variant: "warning" }));
    }
    return ui.row({ key: model.key, w: "full", gap: 6, align: "center", py: 1, pr: 4, radius: 6, hover: "surface-hover" }, [
        ui.checkbox({
            key: `c-${model.key}`,
            text: model.name,
            checked,
            onChange: () => env.actions.toggleModel(model.key),
            grow: 1,
            minW: 0,
        }),
        ui.text(model.modelId, { ...T_MONO, maxW: 150 }),
        ...tags,
    ]);
}

/**
 * @param {any} env
 */
function modelsTab(env) {
    const state = env.state;
    /** @type {import("./selection.js").TestModel[]} */
    const live = env.liveModels();
    const groups = selection.groupModels(live);
    const visible = selection.filterGroups(groups, state.query, state.freeOnly);
    const filterActive = state.freeOnly || String(state.query || "").trim() !== "";
    const providerCount = new Set(live.map((m) => m.providerId)).size;
    const paidPicked = selection.paidSelected(live, state.selected);
    const freeCount = live.filter((m) => m.free).length;

    /** @type {any[]} */
    const allVisible = [];
    let visibleSelected = 0;
    for (const group of visible) {
        for (const model of group.models) {
            allVisible.push(model);
            if (state.selected.has(model.key)) {
                visibleSelected++;
            }
        }
    }

    const children = [];

    // Live catalog summary + quick actions.
    children.push(
        ui.row({ key: "mt-catalog-line", w: "full", gap: 6, align: "center" }, [
            ui.icon("models", { size: 14, color: "accent" }),
            ui.text(`${num(live.length)} ${plural(live.length, "model", "models")} from ${num(providerCount)} ${plural(providerCount, "provider", "providers")} in the current OpenCode model picker`, {
                size: 12,
                weight: "semibold",
                lineHeight: 18,
                color: "text-base",
                wrap: true,
                dir: "ltr",
                grow: 1,
                minW: 0,
            }),
        ])
    );
    children.push(
        ui.row({ key: "mt-quick", w: "full", gap: 6, align: "center", wrap: true }, [
            ui.pill({
                key: "mt-free-filter",
                text: "Free only",
                icon: "circle-check",
                tone: "success",
                pressed: state.freeOnly,
                onPress: () => env.actions.setFreeOnly(!state.freeOnly),
            }),
            ui.button({
                key: "mt-select-free",
                text: "Select Free Models",
                icon: "refresh",
                variant: "outline",
                size: "small",
                onPress: () => env.actions.selectFree(),
            }),
            ui.spacer(),
            ui.text(`Default: ${num(freeCount)} free ${plural(freeCount, "model", "models")}`, {
                size: 10.5,
                weight: "regular",
                lineHeight: 15,
                color: "text-muted",
                noWrap: true,
                dir: "ltr",
            }),
        ])
    );
    children.push(
        ui.field({
            key: "mt-search",
            w: "full",
            editor: env.searchEditor,
            placeholder: "Search by model name, ID or provider…",
            size: "small",
            icon: "magnifying-glass",
            clearable: true,
        })
    );
    children.push(
        ui.row({ key: "mt-select-ops", w: "full", gap: 6, align: "center" }, [
            ui.button({
                key: "mt-select-visible",
                text: "Select All",
                icon: "check",
                variant: "outline",
                size: "small",
                disabled: allVisible.length === 0,
                onPress: () => env.actions.selectVisible(),
            }),
            ui.button({
                key: "mt-clear-visible",
                text: "Clear",
                icon: "close-small",
                variant: "ghost-muted",
                size: "small",
                disabled: visibleSelected === 0,
                onPress: () => env.actions.clearVisible(),
            }),
            ui.spacer(),
            ui.text(`${num(visibleSelected)} of ${num(allVisible.length)} shown selected`, {
                size: 11,
                weight: "regular",
                lineHeight: 16,
                color: "text-weak",
                noWrap: true,
                truncate: true,
                shrink: true,
                minW: 0,
                dir: "ltr",
            }),
        ])
    );
    if (filterActive) {
        children.push(
            ui.text("Selection actions (global and per provider) apply only to the models currently shown.", {
                ...T_MUTED_UI,
                w: "full",
            })
        );
    }
    if (paidPicked.length > 0) {
        const n = paidPicked.length;
        children.push(
            callout(
                "warning",
                "status-warning",
                n === 1
                    ? "1 paid model is selected; running it may incur real charges on your provider account."
                    : `${num(n)} paid models are selected; running them may incur real charges on your provider account.`,
                "warning"
            )
        );
    }

    if (live.length === 0) {
        children.push(
            ui.col({ key: "mt-no-models", w: "full", align: "center", gap: 6, py: 22, px: 12 }, [
                ui.icon("circle-exclamation", { size: 20, color: "text-muted" }),
                ui.text("The OpenCode model picker is currently empty.", { ...T_SMALL_UI, textAlign: "center" }),
                ui.text("As soon as a model is available in the OpenCode model picker, it will appear here live.", {
                    ...T_MUTED_UI,
                    textAlign: "center",
                }),
            ])
        );
        return ui.col(COL, children);
    }

    if (visible.length === 0) {
        children.push(
            ui.col({ key: "mt-no-match", w: "full", align: "center", gap: 8, py: 20, px: 12 }, [
                ui.icon("magnifying-glass", { size: 20, color: "text-muted" }),
                ui.text("No models match the current filters.", { ...T_SMALL_UI, textAlign: "center" }),
                ui.button({
                    key: "mt-clear-filters",
                    text: "Clear Filters",
                    icon: "close-small",
                    variant: "outline",
                    size: "small",
                    onPress: () => env.actions.clearFilters(),
                }),
            ])
        );
        return ui.col(COL, children);
    }

    for (const group of visible) {
        const sel = selection.providerSelection(state.selected, group);
        const expanded = filterActive ? true : state.expanded.has(group.providerId);
        const header = ui.row({ key: `ph-${group.providerId}`, w: "full", gap: 4, align: "center", pt: 4, pb: 2 }, [
            ui.checkbox({
                key: `pc-${group.providerId}`,
                text: group.providerName,
                checked: sel.state === "all",
                indeterminate: sel.state === "some",
                onChange: () => env.actions.toggleProvider(group.providerId),
                grow: 1,
                minW: 0,
            }),
            ui.text(`${num(sel.selectedCount)}/${num(sel.total)}`, {
                size: 11,
                weight: "regular",
                lineHeight: 16,
                color: "text-muted",
                mono: true,
                tabular: true,
                noWrap: true,
                dir: "ltr",
            }),
            filterActive
                ? ui.box({ w: 24, h: 24 })
                : ui.iconButton({
                      key: `pe-${group.providerId}`,
                      icon: expanded ? "chevron-down" : "chevron-right",
                      label: expanded ? `Collapse ${group.providerName}` : `Expand ${group.providerName}`,
                      variant: "ghost-muted",
                      size: "small",
                      onPress: () => env.actions.toggleExpand(group.providerId),
                  }),
        ]);
        const groupChildren = [header];
        if (expanded) {
            const modelNodes = group.models.map((model) => modelRow(env, model));
            groupChildren.push(ui.col({ key: `pl-${group.providerId}`, w: "full", gap: 1, pl: 14, pb: 2 }, modelNodes));
        }
        children.push(ui.col({ key: `pg-${group.providerId}`, w: "full", gap: 1 }, groupChildren));
    }

    return ui.col(COL, children);
}

// ---------------------------------------------------------------------------
// Tasks tab
// ---------------------------------------------------------------------------

/** @param {any} env */
function tasksTab(env) {
    const children = [
        ui.text(
            `Full benchmark mode runs these ${num(tasks.TASKS.length)} JavaScript coding tasks against the selected models. Quick check mode instead asks one random arithmetic question per model and does not use these tasks.`,
            { ...T_WRAP_UI, w: "full" }
        ),
        ui.text(
            `In Full benchmark each model works in its own temporary workspace, started with \`opencode run --format json --auto --archived\`. Only after the model finishes are the hidden tests copied into the workspace and executed with \`node test.mjs\`. Each model's score is computed from ${num(tasks.TOTAL_ASSERTIONS)} hidden assertions in total.`,
            { ...T_SMALL_UI, w: "full" }
        ),
    ];
    for (let i = 0; i < tasks.TASKS.length; i++) {
        const task = tasks.TASKS[i];
        children.push(
            ui.col({ key: `task-info-${task.id}`, w: "full", gap: 4, pad: 10, radius: 10, fill: "surface-1" }, [
                ui.row({ w: "full", gap: 6, align: "center" }, [
                    ui.box({ w: 22, h: 22, radius: 11, center: true, fill: "surface-3" }, [
                        ui.text(num(i + 1), { size: 11, weight: "semibold", lineHeight: 14, color: "text-weak", tabular: true, dir: "ltr" }),
                    ]),
                    ui.text(String(task.title), {
                        size: 13,
                        weight: "semibold",
                        lineHeight: 18,
                        color: "text-strong",
                        mono: true,
                        dir: "ltr",
                    }),
                    ui.text(`${task.file} · ${task.exportName}`, {
                        size: 10.5,
                        weight: "regular",
                        lineHeight: 15,
                        color: "text-muted",
                        mono: true,
                        dir: "ltr",
                        grow: 1,
                        minW: 0,
                        truncate: true,
                    }),
                    ui.badge({ key: "checks", text: `${num(task.assertions)} checks`, variant: "accent" }),
                ]),
                ui.text(TASK_SUMMARIES[task.exportName] || "", { ...T_SMALL_UI, w: "full" }),
            ])
        );
    }
    children.push(
        ui.col({ key: "task-rules", w: "full", gap: 5, pad: 10, radius: 10, fill: "surface-1" }, [
            ui.text("Run Rules", { ...T_H2, dir: "ltr", w: "full" }),
            ui.text(
                `• Full benchmark: each model runs once per test run; at most ${num(tasks.CONCURRENCY)} models run at the same time and each model has a ${num(tasks.MODEL_TIMEOUT_S)}-second limit.`,
                T_SMALL_UI
            ),
            ui.text(
                `• Quick check: one random arithmetic question per model (answer with only the final number); at most ${num(tasks.QUICK_CONCURRENCY)} models run at the same time with a ${num(tasks.QUICK_TIMEOUT_S)}-second limit, with no workspace or tool auto-approval.`,
                T_SMALL_UI
            ),
            ui.text("• The first authentication error (401) from a provider marks the remaining queued models of that provider as Not connected.", T_SMALL_UI),
            ui.text("• A model removed from the OpenCode model picker while a run is in progress is marked as Removed from picker.", T_SMALL_UI),
            ui.text("• The Stop button terminates every running process, and the remaining models are recorded as Canceled.", T_SMALL_UI),
            ui.text("• Hidden tests execute the model's generated code with Node.js; Node.js 18 or newer must be available on PATH.", T_SMALL_UI),
        ])
    );
    return ui.col(COL, children);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * @param {any} env
 * @param {any} view
 * @param {any} _props
 */
function render(env, view, _props) {
    const state = env.state;
    // Reading the live list on every render keeps the panel in step with the model picker.
    const live = env.liveModels();
    const run = state.run;
    let body;
    if (state.tab === "models") {
        body = modelsTab(env);
    } else if (state.tab === "tasks") {
        body = tasksTab(env);
    } else {
        body = resultsTab(env, run);
    }
    return ui.col(PANEL, [headerSection(env, live), tabsSection(env, run), ui.col(BODY, [body])]);
}

module.exports = { render, countRun, statusOf, num, fmtSeconds, percent };

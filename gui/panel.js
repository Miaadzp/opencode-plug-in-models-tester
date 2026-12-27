"use strict";

/**
 * Panel rendering for the Model Test plugin (Persian UI).
 *
 * Pure presentation: reads the shared state through `env`, computes the live catalog view
 * from `env.liveModels()` (which calls `Models.List()` at render time) and calls `env.actions.*`.
 */

const ui = require("@opencode/ui");
const tasks = require("./tasks.js");
const classify = require("./classify.js");
const selection = require("./selection.js");

const DIGITS = "۰۱۲۳۴۵۶۷۸۹";

/** @param {string | number} value */
function fa(value) {
    return String(value).replace(/[0-9]/g, (d) => DIGITS[Number(d)]);
}

/** @param {number} ratio */
function faPercent(ratio) {
    return `${fa(Math.round(ratio * 100))}٪`;
}

/** @param {number | null | undefined} ms */
function fmtSeconds(ms) {
    if (ms == null || !Number.isFinite(ms)) {
        return "—";
    }
    const s = Math.max(0, ms) / 1000;
    if (s < 60) {
        return `${fa(s < 10 ? s.toFixed(1) : Math.round(s))} ثانیه`;
    }
    const m = Math.floor(s / 60);
    const r = Math.round(s % 60);
    return `${fa(m)}:${fa(String(r).padStart(2, "0"))} دقیقه`;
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
 * @typedef {{ startedAt: number, finishedAt?: number | null, cancelled?: boolean, entries: RunEntry[] }} RunLike
 * @typedef {{
 *   total: number, done: number, queued: number, running: number, passed: number, failed: number,
 *   notConnected: number, errors: number, canceled: number, removed: number
 * }} RunCounts
 */

/** @type {Record<string, StatusMeta>} */
const STATUS = {
    queued: { label: "در نوبت", variant: "neutral", icon: "clock", tone: "text-muted" },
    preparing: { label: "آماده‌سازی", variant: "accent", icon: "flask", tone: "accent" },
    model: { label: "اجرای مدل", variant: "accent", icon: "flask", tone: "accent" },
    tests: { label: "اجرای تست‌ها", variant: "accent", icon: "flask", tone: "accent" },
    passed: { label: "قبول", variant: "success", icon: "circle-check", tone: "status-success" },
    failed: { label: "رد شد", variant: "danger", icon: "circle-x", tone: "status-danger" },
    auth: { label: "متصل نیست", variant: "danger", icon: "lock", tone: "status-danger" },
    auth_skipped: { label: "متصل نیست", variant: "danger", icon: "lock", tone: "status-danger" },
    forbidden: { label: "دسترسی ممنوع (۴۰۳)", variant: "danger", icon: "lock", tone: "status-danger" },
    unavailable: { label: "در دسترس نیست (۴۰۴)", variant: "danger", icon: "circle-exclamation", tone: "status-danger" },
    rate_limit: { label: "محدودیت/سهمیه (۴۲۹)", variant: "warning", icon: "clock", tone: "status-warning" },
    billing: { label: "اعتبار ناکافی (۴۰۲)", variant: "warning", icon: "circle-exclamation", tone: "status-warning" },
    network: { label: "خطای شبکه", variant: "danger", icon: "globe", tone: "status-danger" },
    timeout: { label: "مهلت تمام شد", variant: "warning", icon: "clock", tone: "status-warning" },
    canceled: { label: "لغو شد", variant: "neutral", icon: "stop", tone: "text-muted" },
    removed: { label: "حذف از لیست انتخاب", variant: "warning", icon: "refresh", tone: "status-warning" },
    cli_error: { label: "خطای CLI", variant: "danger", icon: "warning", tone: "status-danger" },
    runner_error: { label: "خطای ابزار", variant: "danger", icon: "warning", tone: "status-danger" },
};

/** @type {StatusMeta} */
const FALLBACK_STATUS = STATUS.cli_error;

/**
 * @param {any} entry
 * @returns {StatusMeta}
 */
function statusOf(entry) {    if (entry.status === "running") {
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
    groupBy: "گروه‌بندی اعضای آرایه بر اساس کلید برگشتی از keyFn، با حفظ ترتیب و بدون تغییر آرایه‌ی ورودی.",
    debounce: "اصلاح پیاده‌سازی خراب debounce: تأخیر واقعی، حفظ this و آخرین آرگومان‌ها، cancel و flush.",
    retry: "تلاش مجدد برای تابع async با شمارش تلاش‌ها، تأخیر بین تلاش‌ها و پرتاب آخرین خطا.",
    LRUCache: "کلاس کش LRU با ظرفیت محدود: get، put، has، size و keys با ترتیب کم‌استفاده تا پراستفاده.",
    parseQuery: "تجزیه‌ی query string با percent-decoding مقاوم، تبدیل + به فاصله و برد آخرین مقدار تکراری.",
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

const T_WRAP = Object.freeze({ size: 12.5, weight: "regular", lineHeight: 20, color: "text-base", wrap: true, selectable: true, dir: "auto" });
const T_WRAP_RTL = Object.freeze({ ...T_WRAP, dir: "rtl" });
const T_SMALL = Object.freeze({ size: 11.5, weight: "regular", lineHeight: 17, color: "text-weak", wrap: true, dir: "auto" });
const T_SMALL_RTL = Object.freeze({ ...T_SMALL, dir: "rtl" });
const T_MUTED = Object.freeze({ size: 11, weight: "regular", lineHeight: 16, color: "text-muted", wrap: true, dir: "auto" });
const T_MUTED_RTL = Object.freeze({ ...T_MUTED, dir: "rtl" });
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
        ui.text(text, { size: 11.5, weight: "regular", lineHeight: 18, color: "text-base", wrap: true, selectable: true, dir: "rtl", grow: 1, minW: 0 }),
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
    return ui.col(HEADER, [
        ui.row({ ...ROW, gap: 8 }, [
            ui.button({
                key: "mt-start",
                text: state.running ? "در حال اجرا…" : "شروع تست",
                icon: "flask",
                variant: "primary",
                size: "small",
                loading: state.running,
                disabled: state.running || chosen === 0,
                onPress: () => env.actions.start(),
            }),
            ui.button({
                key: "mt-stop",
                text: "توقف",
                icon: "stop",
                variant: "outline",
                size: "small",
                disabled: !state.running,
                onPress: () => env.actions.stop(),
            }),
            ui.spacer(),
            ui.text(`${fa(chosen)} مدل انتخاب شده`, {
                size: 11.5,
                weight: "regular",
                lineHeight: 16,
                color: chosen > 0 ? "text-weak" : "text-muted",
                noWrap: true,
                truncate: true,
                shrink: true,
                minW: 0,
            }),
        ]),
        ui.row(ROW, [
            ui.icon("info", { size: 13, color: "text-muted" }),
            ui.text(
                `۵ تسک کدنویسی · ۴۱ بررسی پنهان · هر مدل در پوشه‌ی موقت جداگانه با node test.mjs`,
                { size: 11, weight: "regular", lineHeight: 16, color: "text-muted", truncate: true, grow: 1, minW: 0, dir: "rtl" }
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
            label: "نتایج",
            icon: "window-analytics",
            badge: counts ? `${fa(counts.done)}/${fa(counts.total)}` : undefined,
        },
        { id: "models", label: "مدل‌ها", icon: "models", badge: fa(chosen) },
        { id: "tasks", label: "تسک‌ها", icon: "task", badge: fa(tasks.TASKS.length) },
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
        ui.text("هنوز آزمونی اجرا نشده است", {
            size: 14,
            weight: "semibold",
            lineHeight: 20,
            color: "text-strong",
            dir: "rtl",
            textAlign: "center",
        }),
        ui.text(
            "مدل‌های موردنظر را از تب «مدل‌ها» انتخاب کنید و «شروع تست» را بزنید. به‌صورت پیش‌فرض همه‌ی مدل‌های رایگانِ همین لحظه‌ی لیست انتخاب OpenCode انتخاب شده‌اند.",
            { ...T_SMALL_RTL, textAlign: "center", maxW: 330 }
        ),
        ui.button({
            key: "mt-go-models",
            text: "انتخاب مدل‌ها",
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
    const label = run.cancelled ? "متوقف شد" : state.running ? "در حال اجرا" : "تمام شد";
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
        chips.push(chip(`قبول ${fa(counts.passed)}`, "success", "passed"));
    }
    if (counts.failed > 0) {
        chips.push(chip(`رد ${fa(counts.failed)}`, "danger", "failed"));
    }
    if (counts.notConnected > 0) {
        chips.push(chip(`متصل نیست ${fa(counts.notConnected)}`, "danger", "auth"));
    }
    if (counts.errors > 0) {
        chips.push(chip(`خطا ${fa(counts.errors)}`, "warning", "errors"));
    }
    if (counts.canceled > 0) {
        chips.push(chip(`لغو ${fa(counts.canceled)}`, "neutral", "canceled"));
    }
    if (counts.removed > 0) {
        chips.push(chip(`حذف از لیست ${fa(counts.removed)}`, "warning", "removed"));
    }
    if (counts.queued > 0) {
        chips.push(chip(`در نوبت ${fa(counts.queued)}`, "neutral", "queued"));
    }

    const children = [
        ui.row(ROW, [
            ui.box({ w: 7, h: 7, radius: 4, fill: dotFill }),
            ui.text(label, { size: 12.5, weight: "semibold", lineHeight: 18, color: "text-strong", dir: "rtl", noWrap: true }),
            ui.spacer(),
            ui.text(`${fa(counts.done)} از ${fa(counts.total)} مدل · ${fmtSeconds(elapsed)}`, {
                size: 11.5,
                weight: "regular",
                lineHeight: 16,
                color: "text-weak",
                noWrap: true,
                tabular: true,
                dir: "rtl",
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
            text: "کپی گزارش JSON",
            icon: "copy",
            variant: "ghost",
            size: "small",
            onPress: () => env.actions.copyReport(),
        }),
        ui.button({
            key: "mt-export",
            text: "ذخیره‌ی گزارش",
            icon: "download",
            variant: "ghost",
            size: "small",
            onPress: () => env.actions.exportReport(),
        }),
        ui.spacer(),
        ui.text(`هم‌زمانی ${fa(tasks.CONCURRENCY)} · مهلت ${fa(tasks.MODEL_TIMEOUT_S)} ثانیه`, {
            size: 10.5,
            weight: "regular",
            lineHeight: 15,
            color: "text-muted",
            noWrap: true,
            dir: "rtl",
            shrink: true,
        }),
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
            text: `${fa(result.passed)}/${fa(result.total)} · ${fa(result.percent)}٪`,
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
            badges.push(ui.badge({ key: "free", text: "رایگان", variant: "success" }));
        } else if (entry.paid && !entry.free) {
            badges.push(ui.badge({ key: "paid", text: "پولی", variant: "warning" }));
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
                ui.text("مورد انتظار:", { size: 10.5, weight: "regular", lineHeight: 17, color: "text-muted", noWrap: true, dir: "rtl" }),
                ui.text(assertion.expected, { ...T_MONO_WRAP, grow: 1, minW: 0 }),
            ])
        );
    }
    if (assertion.actual != null) {
        rows.push(
            ui.row({ w: "full", gap: 6, align: "start", pl: 17 }, [
                ui.text("دریافت‌شده:", { size: 10.5, weight: "regular", lineHeight: 17, color: "text-muted", noWrap: true, dir: "rtl" }),
                ui.text(assertion.actual, { ...T_MONO_WRAP, color: "status-danger", grow: 1, minW: 0 }),
            ])
        );
    }
    if (assertion.message != null) {
        rows.push(
            ui.row({ w: "full", gap: 6, align: "start", pl: 17 }, [
                ui.text("خطا:", { size: 10.5, weight: "regular", lineHeight: 17, color: "text-muted", noWrap: true, dir: "rtl" }),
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
            ui.text(`${fa(task.passed)}/${fa(task.total)}`, {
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
            children.push(ui.text("نتیجه‌ای برای این تسک ثبت نشد.", T_MUTED_RTL));
        } else {
            for (const assertion of failed.slice(0, 8)) {
                children.push(failedAssertionBlock(assertion));
            }
            if (failed.length > 8) {
                children.push(ui.text(`و ${fa(failed.length - 8)} بررسی ناموفق دیگر…`, T_MUTED_RTL));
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
                ui.text(entry.name, { ...T_H2, truncate: true }),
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
                    ? "این مدل در میانه‌ی اجرا از لیست انتخاب OpenCode حذف شد. نتیجه‌ی زیر مربوط به همان اجراست، اما وضعیت آن «حذف از لیست انتخاب» علامت خورده است."
                    : "این مدل پیش از شروع اجرا از لیست انتخاب OpenCode حذف شده بود و اجرا نشد.",
                "warning"
            )
        );
    }

    if (result) {
        /** @type {any[]} */
        const metrics = [];
        if (result.tasks) {
            metrics.push(metric("بررسی‌های قبول‌شده", `${fa(result.passed)}/${fa(result.total)}`, result.ok ? "status-success" : "status-danger"));
            metrics.push(metric("امتیاز", result.percent != null ? `${fa(result.percent)}٪` : "—", result.ok ? "status-success" : "status-danger"));
            metrics.push(metric("تسک‌های کامل", `${fa(result.tasksPassed)}/${fa(result.tasksTotal)}`));
        }
        if (entry.durationMs != null) {
            metrics.push(metric("زمان کل", fmtSeconds(entry.durationMs)));
        }
        if (result.modelMs != null && result.testMs != null) {
            metrics.push(metric("مدل / تست", `${fmtSeconds(result.modelMs)} / ${fmtSeconds(result.testMs)}`));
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
                    ui.text("نوع خطا:", { size: 11, weight: "regular", lineHeight: 16, color: "text-muted", noWrap: true, dir: "rtl" }),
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
                    ui.text("جزئیات خروجی", { ...T_SMALL_RTL, w: "full" }),
                    ui.box({ w: "full", pad: 8, radius: 6, fill: "surface-2", clip: true }, [
                        ui.text(String(result.detail).slice(0, 1500), T_MONO_WRAP),
                    ]),
                ])
            );
        }

        if (result.logs && result.logs.stderrTail) {
            children.push(
                ui.col({ key: "detail-stderr", w: "full", gap: 3 }, [
                    ui.text("خروجی stderr مدل", { ...T_SMALL_RTL, w: "full" }),
                    ui.box({ w: "full", pad: 8, radius: 6, fill: "surface-2", clip: true }, [
                        ui.text(String(result.logs.stderrTail).slice(-1200), T_MONO_WRAP),
                    ]),
                ])
            );
        }

        if (result.modelText) {
            children.push(
                ui.col({ key: "detail-model-text", w: "full", gap: 3 }, [
                    ui.text("آخرین پیام مدل", { ...T_SMALL_RTL, w: "full" }),
                    ui.box({ w: "full", pad: 8, radius: 6, fill: "surface-2", clip: true }, [
                        ui.text(result.modelText, { ...T_SMALL, dir: "auto", wrap: true, selectable: true }),
                    ]),
                ])
            );
        }

        if (result.tasks && result.tasks.length > 0) {
            children.push(
                ui.text("جزئیات تسک‌ها و بررسی‌های پنهان", { ...T_H2, w: "full", dir: "rtl", pt: 2 })
            );
            for (const task of result.tasks) {
                children.push(taskResultBlock(task));
            }
        }
    } else if (entry.status === "queued") {
        children.push(ui.text("این مدل هنوز اجرا نشده است.", T_MUTED_RTL));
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
        tags.push(ui.badge({ key: "free", text: "رایگان", variant: "success" }));
    }
    if (selection.isPaidOnly(model)) {
        tags.push(ui.badge({ key: "paid", text: "پولی", variant: "warning" }));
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
            ui.text(`${fa(live.length)} مدل از ${fa(providerCount)} ارائه‌دهنده در لیست انتخاب فعلی OpenCode`, {
                size: 12,
                weight: "semibold",
                lineHeight: 18,
                color: "text-base",
                wrap: true,
                dir: "rtl",
                grow: 1,
                minW: 0,
            }),
        ])
    );
    children.push(
        ui.row({ key: "mt-quick", w: "full", gap: 6, align: "center", wrap: true }, [
            ui.pill({
                key: "mt-free-filter",
                text: "فقط رایگان‌ها",
                icon: "circle-check",
                tone: "success",
                pressed: state.freeOnly,
                onPress: () => env.actions.setFreeOnly(!state.freeOnly),
            }),
            ui.button({
                key: "mt-select-free",
                text: "انتخاب رایگان‌ها",
                icon: "refresh",
                variant: "outline",
                size: "small",
                onPress: () => env.actions.selectFree(),
            }),
            ui.spacer(),
            ui.text(`پیش‌فرض: ${fa(live.filter((m) => m.free).length)} مدل رایگان`, {
                size: 10.5,
                weight: "regular",
                lineHeight: 15,
                color: "text-muted",
                noWrap: true,
                dir: "rtl",
            }),
        ])
    );
    children.push(
        ui.field({
            key: "mt-search",
            w: "full",
            editor: env.searchEditor,
            placeholder: "جستجو در نام مدل، شناسه یا ارائه‌دهنده…",
            size: "small",
            icon: "magnifying-glass",
            clearable: true,
        })
    );
    children.push(
        ui.row({ key: "mt-select-ops", w: "full", gap: 6, align: "center" }, [
            ui.button({
                key: "mt-select-visible",
                text: "انتخاب همه",
                icon: "check",
                variant: "outline",
                size: "small",
                disabled: allVisible.length === 0,
                onPress: () => env.actions.selectVisible(),
            }),
            ui.button({
                key: "mt-clear-visible",
                text: "پاک کردن",
                icon: "close-small",
                variant: "ghost-muted",
                size: "small",
                disabled: visibleSelected === 0,
                onPress: () => env.actions.clearVisible(),
            }),
            ui.spacer(),
            ui.text(`${fa(visibleSelected)} از ${fa(allVisible.length)} نمایش‌داده‌شده انتخاب شده`, {
                size: 11,
                weight: "regular",
                lineHeight: 16,
                color: "text-weak",
                noWrap: true,
                truncate: true,
                shrink: true,
                minW: 0,
                dir: "rtl",
            }),
        ])
    );
    if (filterActive) {
        children.push(
            ui.text("عملیات انتخاب (سراسری و هر ارائه‌دهنده) فقط روی مدل‌های نمایش‌داده‌شده اعمال می‌شود.", {
                ...T_MUTED_RTL,
                w: "full",
            })
        );
    }
    if (paidPicked.length > 0) {
        children.push(
            callout(
                "warning",
                "status-warning",
                `${fa(paidPicked.length)} مدل غیررایگان انتخاب شده است؛ اجرای آن‌ها ممکن است هزینه‌ی واقعی روی حساب ارائه‌دهنده ایجاد کند.`,
                "warning"
            )
        );
    }

    if (live.length === 0) {
        children.push(
            ui.col({ key: "mt-no-models", w: "full", align: "center", gap: 6, py: 22, px: 12 }, [
                ui.icon("circle-exclamation", { size: 20, color: "text-muted" }),
                ui.text("لیست انتخاب مدل‌های OpenCode در حال حاضر خالی است.", { ...T_SMALL_RTL, textAlign: "center" }),
                ui.text("وقتی مدلی در انتخاب‌گر مدل OpenCode موجود باشد، همین‌جا به‌صورت زنده نمایش داده می‌شود.", {
                    ...T_MUTED_RTL,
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
                ui.text("مدلی با این فیلترها پیدا نشد.", { ...T_SMALL_RTL, textAlign: "center" }),
                ui.button({
                    key: "mt-clear-filters",
                    text: "پاک کردن فیلترها",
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
            ui.text(`${fa(sel.selectedCount)}/${fa(sel.total)}`, {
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
                      label: expanded ? `بستن ${group.providerName}` : `باز کردن ${group.providerName}`,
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
        ui.text("این افزونه ۵ تسک کدنویسی جاوااسکریپت را روی مدل‌های انتخاب‌شده اجرا می‌کند.", { ...T_WRAP_RTL, w: "full" }),
        ui.text(
            "مدل برای هر مدل در یک پوشه‌ی موقت جداگانه با دستور «opencode run --format json --auto --archived» کار می‌کند و فقط بعد از پایان کار مدل، فایل تست‌های پنهان در پوشه کپی و با «node test.mjs» اجرا می‌شود. امتیاز هر مدل از مجموع ۴۱ بررسی پنهان به دست می‌آید.",
            { ...T_SMALL_RTL, w: "full" }
        ),
    ];
    for (let i = 0; i < tasks.TASKS.length; i++) {
        const task = tasks.TASKS[i];
        children.push(
            ui.col({ key: `task-info-${task.id}`, w: "full", gap: 4, pad: 10, radius: 10, fill: "surface-1" }, [
                ui.row({ w: "full", gap: 6, align: "center" }, [
                    ui.box({ w: 22, h: 22, radius: 11, center: true, fill: "surface-3" }, [
                        ui.text(fa(i + 1), { size: 11, weight: "semibold", lineHeight: 14, color: "text-weak", tabular: true, dir: "ltr" }),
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
                    ui.badge({ key: "checks", text: `${fa(task.assertions)} بررسی`, variant: "accent" }),
                ]),
                ui.text(TASK_SUMMARIES[task.exportName] || "", { ...T_SMALL_RTL, w: "full" }),
            ])
        );
    }
    children.push(
        ui.col({ key: "task-rules", w: "full", gap: 5, pad: 10, radius: 10, fill: "surface-1" }, [
            ui.text("قواعد اجرا", { ...T_H2, dir: "rtl", w: "full" }),
            ui.text("• هر مدل فقط یک بار در هر آزمون اجرا می‌شود؛ هم‌زمانی حداکثر ۲ مدل و مهلت هر مدل ۹۰ ثانیه است.", T_SMALL_RTL),
            ui.text("• اولین خطای احراز هویت (۴۰۱) هر ارائه‌دهنده، بقیه‌ی مدل‌های در نوبت همان ارائه‌دهنده را «متصل نیست» علامت می‌زند.", T_SMALL_RTL),
            ui.text("• مدلی که حین اجرا از لیست انتخاب OpenCode حذف شود «حذف از لیست انتخاب» علامت می‌خورد.", T_SMALL_RTL),
            ui.text("• دکمه‌ی «توقف» همه‌ی فرایندهای در حال اجرا را متوقف می‌کند و مدل‌های باقی‌مانده «لغو شد» ثبت می‌شوند.", T_SMALL_RTL),
            ui.text("• تست‌های پنهان کد تولیدشده‌ی مدل را با Node.js اجرا می‌کنند؛ Node.js 18 یا بالاتر باید در PATH موجود باشد.", T_SMALL_RTL),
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

module.exports = { render, countRun, statusOf, fa, fmtSeconds };

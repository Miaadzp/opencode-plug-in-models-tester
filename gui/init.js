"use strict";

/**
 * Model Test — window half.
 *
 * Adds a "Test" pill at the end of the titlebar and a side panel that tests the models
 * currently shown in OpenCode's model picker. The picker's live catalog (`Models.List()`)
 * is the only source of models: the selection is kept in step with it and every run
 * captures a snapshot at click time. Real runs happen through `gui/runner.js`.
 */

const plugin = require("@opencode/plugin");
const tasks = require("./tasks.js");
const classify = require("./classify.js");
const selection = require("./selection.js");
const panel = require("./panel.js");
const { createRunner } = require("./runner.js");

/**
 * @typedef {{
 *   key: string, providerId: string, modelId: string, name: string, providerName: string,
 *   integration: string, free: boolean, paid: boolean,
 *   status: string, phase: string | null, started: boolean, startedAt: number | null,
 *   durationMs: number | null, result: any, removedMidRun: boolean, note: string | null
 * }} RunEntry
 *
 * @typedef {{
 *   id: number, startedAt: number, finishedAt: number | null, cancelled: boolean, finished: boolean,
 *   mode: "full" | "quick", quick: { a: number, b: number, expected: number, prompt: string } | null,
 *   workers: number, concurrency: number, timeoutSeconds: number, entries: RunEntry[], authFailed: Set<string>, active: Set<any>
 * }} RunState
 *
 * @typedef {{
 *   tab: string, mode: "full" | "quick", query: string, freeOnly: boolean, selected: Set<string>, known: Set<string>,
 *   touched: Set<string>, expanded: Set<string>, running: boolean, run: RunState | null, selectedKey: string | null
 * }} PluginState
 */

module.exports = plugin.defineWindow((ctx) => {
    const Models = ctx.GetService("Models");
    const Process = ctx.GetService("Process");
    const App = ctx.GetService("App");
    const Layout = ctx.GetService("Layout");
    const System = ctx.GetService("System");
    const Toast = ctx.GetService("Toast");

    const changed = ctx.CreateSignal();
    const searchEditor = ctx.CreateEditor("");
    const runner = createRunner({ Process, App });

    /** @type {PluginState} */
    const state = {
        tab: "models",
        mode: "full",
        query: "",
        freeOnly: false,
        selected: new Set(),
        known: new Set(),
        touched: new Set(),
        expanded: new Set(),
        running: false,
        run: null,
        selectedKey: null,
    };

    /** @type {any[]} */
    const connections = [];
    /** @type {any} */
    let queryTimer = null;
    let runSeq = 0;

    function fire() {
        changed.Fire();
    }

    /**
     * The live catalog straight from the model picker. Never cached.
     * @returns {import("./selection.js").TestModel[]}
     */
    function liveModels() {
        try {
            return selection.normalize(Models.List());
        } catch {
            return [];
        }
    }

    /** @param {string} key */
    function isLiveKey(key) {
        const live = liveModels();
        for (const m of live) {
            if (m.key === key) {
                return true;
            }
        }
        return false;
    }

    function syncSelection() {
        selection.syncCatalog({
            selected: state.selected,
            known: state.known,
            touched: state.touched,
            live: liveModels(),
        });
    }

    /** @returns {import("./selection.js").ModelGroup[]} */
    function visibleGroups() {
        return selection.filterGroups(
            selection.groupModels(liveModels()),
            state.query,
            state.freeOnly
        );
    }

    // -----------------------------------------------------------------------
    // Result helpers for entries that were skipped / canceled before running
    // -----------------------------------------------------------------------

    /**
     * @param {string} status
     * @param {string} reason
     * @param {string} message
     * @param {"full" | "quick"} [mode]
     * @param {{ a: number, b: number, expected: number, prompt: string } | null} [quick]
     */
    function makeSkippedResult(status, reason, message, mode, quick) {
        const info = classify.reasonInfo(reason);
        const isQuick = mode === "quick";
        return {
            ok: false,
            status,
            reason,
            label: info.label,
            title: info.title,
            hint: info.hint,
            mode: isQuick ? "quick" : "full",
            quick: isQuick && quick ? quick : null,
            message,
            detail: "",
            errorType: "",
            statusCode: null,
            exitCode: null,
            score: null,
            percent: null,
            passed: 0,
            total: isQuick ? 1 : tasks.TOTAL_ASSERTIONS,
            tasksPassed: 0,
            tasksTotal: isQuick ? 0 : tasks.TASKS.length,
            tasks: null,
            durationMs: 0,
            modelMs: null,
            testMs: null,
            modelText: "",
            logs: { stderrTail: "" },
        };
    }

    // -----------------------------------------------------------------------
    // Running models (worker pool of CONCURRENCY, snapshot of selected models)
    // -----------------------------------------------------------------------

    function startRun() {
        if (state.running) {
            return;
        }
        const live = liveModels();
        const picked = selection.snapshotSelected(live, state.selected);
        if (picked.length === 0) {
            state.tab = "models";
            fire();
            Toast.Info(
                "No model selected",
                "Select at least one model from the list to start a test run."
            );
            return;
        }
        const mode = state.mode === "quick" ? "quick" : "full";
        const quick = mode === "quick" ? tasks.createQuickQuestion() : null;
        const workers = mode === "quick" ? tasks.QUICK_CONCURRENCY : tasks.CONCURRENCY;
        const timeoutSeconds = mode === "quick" ? tasks.QUICK_TIMEOUT_S : tasks.MODEL_TIMEOUT_S;
        /** @type {RunState} */
        const run = {
            id: ++runSeq,
            startedAt: Date.now(),
            finishedAt: null,
            cancelled: false,
            finished: false,
            mode,
            quick,
            workers,
            concurrency: workers,
            timeoutSeconds,
            entries: picked.map((m) => ({
                key: m.key,
                providerId: m.providerId,
                modelId: m.modelId,
                name: m.name,
                providerName: m.providerName,
                integration: m.integration,
                free: m.free,
                paid: m.paid,
                status: "queued",
                phase: null,
                started: false,
                startedAt: null,
                durationMs: null,
                result: null,
                removedMidRun: false,
                note: null,
            })),
            authFailed: new Set(),
            active: new Set(),
        };
        state.run = run;
        state.running = true;
        state.tab = "results";
        state.selectedKey = run.entries[0].key;
        fire();
        for (let i = 0; i < workers; i++) {
            task.spawn(() => workerLoop(run));
        }
    }

    /** @param {RunState} run */
    async function workerLoop(run) {
        try {
            while (!run.cancelled && !run.finished) {
                /** @type {RunEntry | undefined} */
                const entry = run.entries.find((e) => e.status === "queued" && !e.started);
                if (!entry) {
                    break;
                }
                entry.started = true;

                // Removed from the picker before its turn: never runs.
                if (!isLiveKey(entry.key)) {
                    entry.status = "removed";
                    entry.note = "before";
                    entry.durationMs = 0;
                    fire();
                    continue;
                }
                // An earlier 401 on this provider short-circuits the rest of its queue.
                if (run.authFailed.has(entry.providerId)) {
                    entry.status = "auth_skipped";
                    entry.durationMs = 0;
                    entry.result = makeSkippedResult(
                        "auth",
                        "auth",
                        "Skipped because another model from the same provider failed authentication (401).",
                        run.mode,
                        run.quick
                    );
                    fire();
                    continue;
                }
                await executeEntry(run, entry);
            }
        } catch (err) {
            // Never leave a claimed entry hanging if something unexpected escaped.
            for (const entry of run.entries) {
                if (entry.status === "running" || (entry.status === "queued" && entry.started)) {
                    entry.status = "runner_error";
                    entry.phase = null;
                    entry.result = makeSkippedResult(
                        "runner_error",
                        "runner_error",
                        `Unexpected error while running the test: ${err instanceof Error ? err.message : String(err)}`,
                        run.mode,
                        run.quick
                    );
                }
            }
            fire();
        } finally {
            run.workers -= 1;
            if (run.workers <= 0 && !run.finished) {
                finishRun(run);
            }
        }
    }

    /**
     * @param {RunState} run
     * @param {RunEntry} entry
     */
    async function executeEntry(run, entry) {
        entry.status = "running";
        entry.phase = "preparing";
        entry.startedAt = Date.now();
        fire();

        /** @type {any} */
        let handle = null;
        /** @type {any} */
        let result;
        try {
            handle = runner.run(
                {
                    key: entry.key,
                    providerId: entry.providerId,
                    modelId: entry.modelId,
                    name: entry.name,
                    providerName: entry.providerName,
                    integration: entry.integration,
                    free: entry.free,
                    paid: entry.paid,
                },
                {
                    onPhase: (/** @type {string} */ phase) => {
                        if (entry.phase === phase || entry.status !== "running") {
                            return;
                        }
                        entry.phase = phase;
                        fire();
                    },
                },
                { mode: run.mode, quick: run.quick }
            );
            run.active.add(handle);
            if (run.cancelled) {
                handle.cancel();
            }
            result = await handle.promise;
        } catch (err) {
            result = makeSkippedResult(
                "runner_error",
                "runner_error",
                `Unexpected error while running the test: ${err instanceof Error ? err.message : String(err)}`,
                run.mode,
                run.quick
            );
        } finally {
            if (handle) {
                run.active.delete(handle);
            }
        }

        entry.phase = null;
        entry.result = result;
        entry.status = result && typeof result.status === "string" ? result.status : "runner_error";
        entry.durationMs =
            result && typeof result.durationMs === "number"
                ? result.durationMs
                : Date.now() - (entry.startedAt || Date.now());

        // The first real auth failure (401 / not connected) short-circuits the provider's queue.
        if (entry.status === "auth" && entry.result && entry.result.reason === "auth") {
            run.authFailed.add(entry.providerId);
        }

        // Live catalog check at completion: a model removed mid-run is flagged, result kept.
        if (!run.cancelled && entry.status !== "canceled" && !isLiveKey(entry.key)) {
            entry.status = "removed";
            entry.removedMidRun = true;
            entry.note = "during";
        }
        fire();
    }

    /** @param {RunState} run */
    function finishRun(run) {
        if (run.finished) {
            return;
        }
        run.finished = true;
        run.finishedAt = Date.now();
        if (state.run !== run) {
            return;
        }
        state.running = false;
        fire();

        const counts = panel.countRun(run);
        const parts = [];
        if (counts.passed > 0) parts.push(`Passed ${panel.num(counts.passed)}`);
        if (counts.failed > 0) parts.push(`Failed ${panel.num(counts.failed)}`);
        if (counts.notConnected > 0) parts.push(`Not connected ${panel.num(counts.notConnected)}`);
        if (counts.errors > 0) parts.push(`Errors ${panel.num(counts.errors)}`);
        if (counts.canceled > 0) parts.push(`Canceled ${panel.num(counts.canceled)}`);
        if (counts.removed > 0) parts.push(`Removed from picker ${panel.num(counts.removed)}`);
        const totalLabel = `${panel.num(counts.total)} ${counts.total === 1 ? "model" : "models"}`;
        const description = `${totalLabel}: ${parts.join(" · ") || "No results recorded"}`;
        const noun = run.mode === "quick" ? "Quick check" : "Test run";

        if (run.cancelled) {
            Toast.Info(`${noun} stopped`, description);
        } else if (counts.passed === counts.total) {
            Toast.Success(`${noun} complete — all models passed`, description);
        } else if (counts.passed === 0) {
            Toast.Error(`${noun} complete — no model passed`, description);
        } else {
            Toast.Info(`${noun} complete`, description);
        }
    }

    function stopRun() {
        const run = state.run;
        if (!run || !state.running || run.cancelled || run.finished) {
            return;
        }
        run.cancelled = true;
        for (const entry of run.entries) {
            if (entry.status === "queued" && !entry.started) {
                entry.status = "canceled";
                entry.durationMs = 0;
                entry.result = makeSkippedResult(
                    "canceled",
                    "canceled",
                    "The test run was stopped by the user; this model was canceled before it started.",
                    run.mode,
                    run.quick
                );
            }
        }
        for (const handle of Array.from(run.active)) {
            try {
                handle.cancel();
            } catch {
                // The run already finished.
            }
        }
        fire();
    }

    // -----------------------------------------------------------------------
    // Report export / copy
    // -----------------------------------------------------------------------

    /** @param {RunState} run */
    function buildReport(run) {
        const counts = panel.countRun(run);
        return {
            tool: "model-test",
            version: "1.0.0",
            generatedAt: new Date().toISOString(),
            startedAt: new Date(run.startedAt).toISOString(),
            finishedAt: run.finishedAt ? new Date(run.finishedAt).toISOString() : null,
            cancelled: run.cancelled,
            mode: run.mode === "quick" ? "quick" : "full",
            quick: run.quick || null,
            concurrency:
                run.concurrency || (run.mode === "quick" ? tasks.QUICK_CONCURRENCY : tasks.CONCURRENCY),
            timeoutSeconds: run.timeoutSeconds,
            totalAssertions: run.mode === "quick" ? 1 : tasks.TOTAL_ASSERTIONS,
            summary: counts,
            entries: run.entries.map((entry) => ({
                key: entry.key,
                name: entry.name,
                providerId: entry.providerId,
                providerName: entry.providerName,
                modelId: entry.modelId,
                free: entry.free,
                paid: entry.paid,
                status: entry.status,
                label: panel.statusOf(entry).label,
                durationMs: entry.durationMs,
                removedMidRun: entry.removedMidRun,
                note: entry.note,
                result: entry.result || null,
            })),
        };
    }

    function copyReport() {
        const run = state.run;
        if (!run) {
            Toast.Info("No report available", "Run a test first.");
            return;
        }
        try {
            System.CopyText(JSON.stringify(buildReport(run), null, 2));
            Toast.Success("Report copied", "The JSON report has been copied to the clipboard.");
        } catch (err) {
            Toast.Error("Could not copy the report", err instanceof Error ? err.message : String(err));
        }
    }

    async function exportReport() {
        const run = state.run;
        if (!run) {
            Toast.Info("No report available", "Run a test first.");
            return;
        }
        try {
            const stamp = new Date().toISOString().replace(/[:.]/g, "-");
            const relPath = `model-test-report-${stamp}.json`;
            const json = JSON.stringify(buildReport(run), null, 2);
            const res = await App.WriteDataFileAsync(relPath, json, { createDirs: false });
            if (res && res.ok) {
                Toast.Success("Report saved", `Saved to the plugin data folder: ${relPath}`);
            } else {
                Toast.Error(
                    "Could not save the report",
                    res && res.error ? String(res.error) : "The file could not be written."
                );
            }
        } catch (err) {
            Toast.Error("Could not save the report", err instanceof Error ? err.message : String(err));
        }
    }

    // -----------------------------------------------------------------------
    // Actions handed to the panel renderer
    // -----------------------------------------------------------------------

    const actions = {
        /** @param {string} tab */
        setTab(tab) {
            if (tab !== "models" && tab !== "results" && tab !== "tasks") {
                return;
            }
            state.tab = tab;
            fire();
        },
        /** @param {string} mode */
        setMode(mode) {
            if (state.running) {
                return;
            }
            if (mode !== "full" && mode !== "quick") {
                return;
            }
            state.mode = mode;
            fire();
        },
        /** @param {string} key */
        toggleModel(key) {
            if (state.selected.has(key)) {
                state.selected.delete(key);
            } else {
                state.selected.add(key);
            }
            state.touched.add(key);
            fire();
        },
        /** @param {string} providerId */
        toggleProvider(providerId) {
            const group = visibleGroups().find((g) => g.providerId === providerId);
            if (!group) {
                return;
            }
            selection.toggleModels(state.selected, group.models, state.touched);
            fire();
        },
        /** @param {string} providerId */
        toggleExpand(providerId) {
            if (state.expanded.has(providerId)) {
                state.expanded.delete(providerId);
            } else {
                state.expanded.add(providerId);
            }
            fire();
        },
        /** @param {boolean} value */
        setFreeOnly(value) {
            state.freeOnly = Boolean(value);
            fire();
        },
        selectVisible() {
            const models = [];
            for (const group of visibleGroups()) {
                for (const model of group.models) {
                    models.push(model);
                }
            }
            selection.addModels(state.selected, models, state.touched);
            fire();
        },
        clearVisible() {
            const models = [];
            for (const group of visibleGroups()) {
                for (const model of group.models) {
                    models.push(model);
                }
            }
            selection.removeModels(state.selected, models, state.touched);
            fire();
        },
        selectFree() {
            const live = liveModels();
            selection.selectFreeModels(state.selected, live, state.touched);
            syncSelection();
            fire();
        },
        clearFilters() {
            if (queryTimer) {
                try {
                    task.cancel(queryTimer);
                } catch {
                    // Already fired.
                }
                queryTimer = null;
            }
            searchEditor.SetText("");
            state.query = "";
            state.freeOnly = false;
            fire();
        },
        /** @param {string} key */
        selectResult(key) {
            state.selectedKey = key;
            fire();
        },
        start: startRun,
        stop: stopRun,
        copyReport,
        exportReport,
    };

    // -----------------------------------------------------------------------
    // Wiring: live catalog, search field, disposal
    // -----------------------------------------------------------------------

    // Default selection: every free model in the picker right now (done by syncCatalog on first sync).
    syncSelection();
    connections.push(
        Models.Changed.Connect(() => {
            syncSelection();
            fire();
        })
    );
    connections.push(
        searchEditor.Changed.Connect((text) => {
            if (queryTimer) {
                try {
                    task.cancel(queryTimer);
                } catch {
                    // Already fired.
                }
                queryTimer = null;
            }
            queryTimer = task.delay(0.12, () => {
                queryTimer = null;
                const next = text == null ? searchEditor.Text() : String(text);
                if (next !== state.query) {
                    state.query = next;
                    fire();
                }
            });
        })
    );
    ctx.Disposing.Connect(() => {
        const run = state.run;
        if (run) {
            run.cancelled = true;
            for (const handle of Array.from(run.active)) {
                try {
                    handle.cancel();
                } catch {
                    // Already finished.
                }
            }
        }
        if (queryTimer) {
            try {
                task.cancel(queryTimer);
            } catch {
                // Already fired.
            }
            queryTimer = null;
        }
        for (const connection of connections.splice(0)) {
            try {
                connection.Disconnect();
            } catch {
                // Already disconnected.
            }
        }
    });

    const env = {
        state,
        actions,
        liveModels,
        searchEditor,
    };

    ctx.AddTitlebarItem({
        id: "test",
        alwaysInTitlebar: true,
        show: () => {
            changed.Version();
            const panelState = Layout.PanelState("main");
            const open = panelState === "selected" || panelState === "visible";
            return {
                label: state.running ? "Testing…" : "Test",
                title: state.running
                    ? "Model Test — running (click to view progress)"
                    : "Model Test",
                icon: "flask",
                pressed: open,
            };
        },
        run: () => {
            Layout.OpenPanel("main");
        },
    });

    ctx.AddPanel({
        id: "main",
        title: "Model Test",
        description: "Run a quick arithmetic check or a full coding benchmark with hidden tests on the selected OpenCode models",
        icon: "flask",
        width: 460,
        render: (view, props) => panel.render(env, view, props),
    });
});

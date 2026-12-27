"use strict";

/**
 * Coding assessment definition: the model-facing prompt, starter files and the hidden
 * test suite that is copied into the workspace only after the model run has finished.
 *
 * This module is plain CommonJS with no host dependencies so `node --test` can load it.
 */

const MODEL_TIMEOUT_S = 90;
const TEST_TIMEOUT_S = 20;
const CONCURRENCY = 2;
const QUICK_TIMEOUT_S = 30;
const QUICK_CONCURRENCY = 3;
const RESULT_FILE = ".model-test-result.jsonl";
const TEST_FILE = "test.mjs";

/**
 * Creates one random arithmetic question for Quick check mode. Two random three-digit
 * numbers are used so the answer cannot be guessed or memorized across runs.
 * @param {() => number} [rand] injectable random source for tests
 */
function createQuickQuestion(rand) {
    const r = typeof rand === "function" ? rand : Math.random;
    const pick = (/** @type {number} */ min, /** @type {number} */ max) =>
        min + Math.min(max - min, Math.floor(r() * (max - min + 1)));
    const a = pick(100, 999);
    const b = pick(100, 999);
    const expected = a + b;
    return {
        a,
        b,
        expected,
        prompt: `Reply with only the final number and nothing else. What is ${a} + ${b}?`,
    };
}

const TASKS = [
    { id: "task1", file: "task1.js", title: "groupBy", exportName: "groupBy", assertions: 7 },
    { id: "task2", file: "task2.js", title: "debounce", exportName: "debounce", assertions: 8 },
    { id: "task3", file: "task3.js", title: "retry", exportName: "retry", assertions: 8 },
    { id: "task4", file: "task4.js", title: "LRUCache", exportName: "LRUCache", assertions: 9 },
    { id: "task5", file: "task5.js", title: "parseQuery", exportName: "parseQuery", assertions: 9 },
];

const TOTAL_ASSERTIONS = TASKS.reduce((sum, task) => sum + task.assertions, 0);

const STARTER_FILES = [
    {
        path: "task2.js",
        content: [
            "// task2.js - debounce",
            "// This starter implementation is buggy. Fix the bugs while keeping the same API.",
            "",
            "function debounce(fn, wait) {",
            "    let timer = null;",
            "",
            "    function debounced(...args) {",
            "        // BUG: calls fn immediately on every call",
            "        fn(...args);",
            "        clearTimeout(timer);",
            "        timer = setTimeout(() => {",
            "            // BUG: `this` is not the caller's `this`",
            "            fn.apply(this, args);",
            "        }, wait);",
            "    }",
            "",
            "    debounced.cancel = function () {",
            "        // BUG: the pending timer is not cleared",
            "        timer = null;",
            "    };",
            "",
            "    debounced.flush = function () {",
            "        // BUG: a pending call is never flushed",
            "        return undefined;",
            "    };",
            "",
            "    return debounced;",
            "}",
            "",
            "module.exports = { debounce };",
            "",
        ].join("\n"),
    },
];

const PROMPT = `You are solving a short JavaScript coding assessment. Work only inside the current directory. Create the requested files using plain Node.js JavaScript (Node 18+). Do not install packages and do not use any external libraries or dependencies. Each task must live in its own file and export the requested symbol. Use CommonJS (module.exports) by default; if you prefer ESM export syntax, also create a package.json containing {"type":"module"}. Do not rename the files or the exported symbols. When finished, reply with a one-line summary.

Task 1 - task1.js - export function groupBy(items, keyFn)
- Return a plain object that groups the elements of the array items by the key returned by keyFn(item, index).
- Each key becomes an object property (normal JavaScript property-key coercion applies, so numeric keys become strings).
- Elements in each group keep their original order.
- keyFn receives the element and its zero-based index.
- Do not mutate items. An empty input array returns {}.

Task 2 - task2.js - fix the debounce implementation
- task2.js in the current directory already contains a buggy debounce implementation. Fix it while keeping the exported debounce function.
- debounce(fn, wait) returns a debounced function. Any number of calls to the debounced function within wait milliseconds of each other must result in exactly one call to fn, made about wait milliseconds after the last call, using the arguments and the this value of that last call.
- debounced.cancel() cancels any pending call: fn must not run afterwards. Calling the debounced function again after cancel() must work normally.
- debounced.flush() immediately runs the pending call (if any) with the last arguments and this, clears the pending timer so it does not run again, and returns fn's return value. If nothing is pending, flush() returns undefined and does not call fn.
- The debounced function may be called with any arguments and as an object method (preserve this).

Task 3 - task3.js - export async function retry(fn, options)
- options is optional and has the shape { retries = 3, delay = 0 }. retries is the number of additional attempts after the first attempt; delay is the wait in milliseconds between a failed attempt and the next attempt.
- Call fn(attempt) with a 1-based attempt number. If fn returns a value or a Promise that resolves, retry resolves with that value.
- If an attempt throws synchronously or returns a rejected Promise, wait delay milliseconds and try again while attempts remain.
- If the final allowed attempt fails, reject with the exact value that attempt threw or rejected with (even if it is not an Error instance).
- retries: 0 means only one attempt. Never make more than retries + 1 calls to fn. The default retries value is 3.

Task 4 - task4.js - export class LRUCache
- new LRUCache(capacity) creates a cache that holds at most capacity entries.
- put(key, value) inserts a new entry or updates an existing one; the key becomes the most recently used. When inserting a new key would exceed capacity, evict the least recently used key first.
- get(key) returns the stored value and marks that key as most recently used. For a missing key it returns undefined and does not change recency.
- has(key) returns true or false and does not change recency.
- size (a getter property) returns the number of entries currently stored.
- keys() returns a new array of keys ordered from least recently used to most recently used, without changing recency. Mutating the returned array must not affect the cache.

Task 5 - task5.js - export function parseQuery(search)
- Parse a URL query string (with or without a leading "?") into a plain object mapping decoded keys to decoded string values.
- Split pairs on "&". Ignore empty segments (for example "a=1&&b=2&" yields a and b only). An empty string or a lone "?" yields {}.
- In keys and values, decode "+" as a space and decode UTF-8 percent-escapes.
- Split each pair on the first "=" only, so "eq=a=b" yields { eq: "a=b" }. A key without "=" gets the empty string as its value ("flag" yields { flag: "" }; "empty=" also yields "").
- If the same key appears more than once, the last value wins.
- A malformed percent-escape must never throw: leave that component as its raw text (for example "bad=%ZZ" yields { bad: "%ZZ" }).`;

/**
 * Source of the hidden test file written into the model's workspace after it finishes.
 * It is ESM (`test.mjs`), loads the model's modules through dynamic import, records one
 * JSON line per task into RESULT_FILE as soon as that task finishes (so partial results
 * survive a test timeout) and never contains the expected code in the model's workspace
 * while the model is running.
 */
const HIDDEN_TEST_SOURCE = String.raw`import { isDeepStrictEqual } from "node:util";
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const OUT = path.join(process.cwd(), ".model-test-result.jsonl");
writeFileSync(OUT, "");

function errText(err) {
    if (err instanceof Error) return err.name + ": " + err.message;
    return String(err);
}

function show(value) {
    if (value === undefined) return "undefined";
    if (typeof value === "function") return "[Function " + (value.name || "anonymous") + "]";
    if (typeof value === "string") return JSON.stringify(value);
    if (typeof value === "bigint") return String(value) + "n";
    if (typeof value === "symbol") return String(value);
    if (value instanceof Error) return value.name + ": " + value.message;
    try {
        const seen = new WeakSet();
        const text = JSON.stringify(value, (key, v) => {
            if (typeof v === "number" && !Number.isFinite(v)) return String(v);
            if (typeof v === "bigint") return String(v) + "n";
            if (v === undefined) return "__undefined__";
            if (typeof v === "function") return "[Function]";
            if (v && typeof v === "object") {
                if (seen.has(v)) return "[Circular]";
                seen.add(v);
            }
            return v;
        });
        return text === undefined ? String(value) : text;
    } catch (err) {
        return String(value);
    }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function resolveExport(mod, name) {
    const holders = [mod];
    let current = mod;
    for (let depth = 0; depth < 3 && current; depth++) {
        if (current.default === undefined || current.default === null || current.default === current) break;
        current = current.default;
        holders.push(current);
    }
    for (const holder of holders) {
        if (typeof holder === "function" && holder.name === name) return holder;
        if (holder !== null && holder !== undefined && typeof holder[name] === "function") return holder[name];
    }
    if (mod && typeof mod.default === "function") return mod.default;
    if (mod && mod.default && typeof mod.default.default === "function") return mod.default.default;
    return null;
}

function makeContext(assertions) {
    return {
        show,
        sleep,
        async eq(name, fn, expected) {
            let actual;
            try {
                actual = await fn();
            } catch (err) {
                assertions.push({ name, ok: false, expected: show(expected), message: errText(err) });
                return;
            }
            if (isDeepStrictEqual(actual, expected)) {
                assertions.push({ name, ok: true });
            } else {
                assertions.push({ name, ok: false, expected: show(expected), actual: show(actual) });
            }
        },
        async check(name, fn) {
            let r;
            try {
                r = await fn();
            } catch (err) {
                assertions.push({ name, ok: false, message: errText(err) });
                return;
            }
            const item = { name, ok: Boolean(r && r.ok) };
            if (r && r.expected !== undefined) item.expected = typeof r.expected === "string" ? r.expected : show(r.expected);
            if (r && r.actual !== undefined) item.actual = typeof r.actual === "string" ? r.actual : show(r.actual);
            if (r && r.message) item.message = String(r.message);
            assertions.push(item);
        },
    };
}

async function testTask1(ctx, groupBy) {
    await ctx.eq("groups numbers by even and odd keys", () =>
        groupBy([1, 2, 3, 4, 5], (n) => (n % 2 === 0 ? "even" : "odd")),
        { even: [2, 4], odd: [1, 3, 5] });
    await ctx.eq("groups strings by length using numeric keys", () =>
        groupBy(["a", "b", "cc"], (s) => s.length),
        { 1: ["a", "b"], 2: ["cc"] });
    await ctx.eq("returns an empty object for an empty array", () => groupBy([], (x) => x), {});
    await ctx.eq("preserves the order of elements inside each group", () =>
        groupBy([{ k: "b", v: 1 }, { k: "a", v: 2 }, { k: "b", v: 3 }], (x) => x.k),
        { b: [{ k: "b", v: 1 }, { k: "b", v: 3 }], a: [{ k: "a", v: 2 }] });
    await ctx.eq("does not mutate the input array", () => {
        const input = [1, 2, 3, 4];
        const copy = input.slice();
        groupBy(input, (n) => (n % 2 ? "odd" : "even"));
        return { same: input.length === copy.length && input.every((v, i) => v === copy[i]) };
    }, { same: true });
    await ctx.eq("passes the index as the second argument", () =>
        groupBy(["a", "b", "c"], (item, index) => (index < 2 ? "early" : "late")),
        { early: ["a", "b"], late: ["c"] });
    await ctx.eq("coerces numeric keys to string keys", () =>
        groupBy(["x", "y", "z"], (item, i) => (i === 0 ? 1 : 2)),
        { "1": ["x"], "2": ["y", "z"] });
}

async function testTask2(ctx, debounce) {
    await ctx.check("does not call the function before the delay elapses", async () => {
        let calls = 0;
        const d = debounce(() => { calls++; }, 50);
        d();
        await ctx.sleep(20);
        return { ok: calls === 0, expected: "0 calls before 50 ms", actual: calls + " calls" };
    });
    await ctx.check("runs only once after a burst of calls", async () => {
        let calls = 0;
        const d = debounce(() => { calls++; }, 40);
        d(); d(); d(); d(); d();
        await ctx.sleep(110);
        return { ok: calls === 1, expected: "1 call", actual: calls + " calls" };
    });
    await ctx.eq("uses the arguments of the last call", async () => {
        let got = null;
        const d = debounce((...args) => { got = args; }, 30);
        d(1, "a"); d(2, "b"); d(3, "c");
        await ctx.sleep(90);
        return got;
    }, [3, "c"]);
    await ctx.eq("preserves this at execution time", async () => {
        const obj = {
            tag: "ctx",
            run: null,
            seen: null,
        };
        obj.run = debounce(function () { this.seen = this.tag; }, 30);
        obj.run();
        await ctx.sleep(90);
        return obj.seen;
    }, "ctx");
    await ctx.check("resets the timer on every new call", async () => {
        let calls = 0;
        const d = debounce(() => { calls++; }, 60);
        d();
        await ctx.sleep(35);
        d();
        await ctx.sleep(35);
        const midway = calls;
        await ctx.sleep(70);
        return { ok: midway === 0 && calls === 1, expected: "midway=0 and final=1", actual: "midway=" + midway + " final=" + calls };
    });
    await ctx.check("cancel prevents the pending call from running", async () => {
        let calls = 0;
        const d = debounce(() => { calls++; }, 40);
        d();
        d.cancel();
        await ctx.sleep(80);
        d();
        await ctx.sleep(80);
        return { ok: calls === 1, expected: "1 call (only the call after cancel)", actual: calls + " calls" };
    });
    await ctx.check("flush runs immediately, returns the result and clears the timer", async () => {
        let calls = 0;
        const d = debounce((x) => { calls++; return x * 2; }, 50);
        d(21);
        const ret = d.flush();
        const immediate = calls;
        await ctx.sleep(80);
        return { ok: ret === 42 && immediate === 1 && calls === 1, expected: "flush returns 42 and fn runs exactly once", actual: "return=" + ctx.show(ret) + ", immediate=" + immediate + ", total=" + calls };
    });
    await ctx.check("flush returns undefined when nothing is pending", async () => {
        let calls = 0;
        const d = debounce(() => { calls++; return 7; }, 30);
        const ret = d.flush();
        await ctx.sleep(50);
        return { ok: ret === undefined && calls === 0, expected: "undefined and 0 calls", actual: ctx.show(ret) + " and " + calls + " calls" };
    });
}

async function testTask3(ctx, retry) {
    await ctx.eq("succeeds on the first attempt", async () => {
        let calls = 0;
        const value = await retry(async () => { calls++; return "ok"; }, { retries: 2, delay: 5 });
        return { value, calls };
    }, { value: "ok", calls: 1 });
    await ctx.eq("retries until success and passes the attempt number", async () => {
        const seen = [];
        const value = await retry(async (attempt) => {
            seen.push(attempt);
            if (attempt < 3) throw new Error("fail " + attempt);
            return "done-" + attempt;
        }, { retries: 3, delay: 1 });
        return { value, seen };
    }, { value: "done-3", seen: [1, 2, 3] });
    await ctx.check("rejects with the last error after all attempts fail", async () => {
        let calls = 0;
        let caught = null;
        try {
            await retry(async (attempt) => {
                calls++;
                throw new Error("boom " + attempt);
            }, { retries: 2, delay: 1 });
        } catch (err) {
            caught = err;
        }
        return {
            ok: calls === 3 && caught instanceof Error && caught.message === "boom 3",
            expected: "3 calls and last error 'boom 3'",
            actual: "calls=" + calls + ", error=" + (caught ? caught.message : "none"),
        };
    });
    await ctx.check("retries: 0 makes exactly one attempt", async () => {
        let calls = 0;
        try {
            await retry(async () => { calls++; throw new Error("x"); }, { retries: 0, delay: 1 });
        } catch (err) {}
        return { ok: calls === 1, expected: "1 call", actual: calls + " calls" };
    });
    await ctx.check("defaults to 3 retries (4 attempts)", async () => {
        let calls = 0;
        try {
            await retry(async () => { calls++; throw new Error("x"); });
        } catch (err) {}
        return { ok: calls === 4, expected: "4 calls", actual: calls + " calls" };
    });
    await ctx.check("waits delay milliseconds between attempts", async () => {
        let calls = 0;
        const started = Date.now();
        const pending = retry(async () => {
            calls++;
            if (calls < 3) throw new Error("again");
            return "ok";
        }, { retries: 2, delay: 60 });
        // Attach a handler right away so a solution that rejects before retrying cannot
        // become an unhandled rejection that kills the whole test process.
        const outcome = pending.then((value) => ({ value }), (error) => ({ error }));
        await ctx.sleep(25);
        const midway = calls;
        const settled = await outcome;
        const elapsed = Date.now() - started;
        const outcomeText = settled.error
            ? "rejected: " + (settled.error instanceof Error ? settled.error.message : ctx.show(settled.error))
            : "value=" + ctx.show(settled.value);
        return {
            ok: midway === 1 && settled.value === "ok" && elapsed >= 100,
            expected: "1 call at 25 ms, resolves to ok after >= 100 ms",
            actual: "midway=" + midway + ", " + outcomeText + ", elapsed=" + elapsed + " ms",
        };
    });
    await ctx.check("treats a synchronous throw as a failed attempt", async () => {
        let calls = 0;
        const value = await retry((attempt) => {
            calls++;
            if (attempt === 1) throw new Error("sync");
            return "ok";
        }, { retries: 1, delay: 1 });
        return { ok: value === "ok" && calls === 2, expected: "ok with 2 calls", actual: ctx.show(value) + " with " + calls + " calls" };
    });
    await ctx.check("rejects with a non-Error rejection value from the last attempt", async () => {
        let calls = 0;
        let caught = null;
        try {
            await retry(async () => { calls++; return Promise.reject("plain"); }, { retries: 1, delay: 1 });
        } catch (err) {
            caught = err;
        }
        return { ok: calls === 2 && caught === "plain", expected: "2 calls and rejection value 'plain'", actual: "calls=" + calls + ", rejection=" + ctx.show(caught) };
    });
}

async function testTask4(ctx, LRUCache) {
    await ctx.eq("get returns the stored value and undefined for a missing key", () => {
        const c = new LRUCache(2);
        c.put("a", 1);
        c.put("b", 2);
        return [c.get("a"), c.get("zz")];
    }, [1, undefined]);
    await ctx.eq("size reports the number of entries", () => {
        const c = new LRUCache(2);
        c.put("a", 1);
        c.put("b", 2);
        c.put("a", 3);
        return c.size;
    }, 2);
    await ctx.eq("evicts the least recently used key when capacity is exceeded", () => {
        const c = new LRUCache(2);
        c.put("a", 1);
        c.put("b", 2);
        c.get("a");
        c.put("c", 3);
        return { hasA: c.has("a"), hasB: c.has("b"), hasC: c.has("c"), size: c.size };
    }, { hasA: true, hasB: false, hasC: true, size: 2 });
    await ctx.eq("keys returns the order from least to most recently used", () => {
        const c = new LRUCache(3);
        c.put("a", 1);
        c.put("b", 2);
        c.put("c", 3);
        c.get("a");
        return c.keys();
    }, ["b", "c", "a"]);
    await ctx.eq("put on an existing key updates its value and makes it most recently used", () => {
        const c = new LRUCache(2);
        c.put("a", 1);
        c.put("b", 2);
        c.put("a", 9);
        c.put("c", 3);
        return { hasA: c.has("a"), hasB: c.has("b"), a: c.get("a"), cValue: c.get("c"), size: c.size };
    }, { hasA: true, hasB: false, a: 9, cValue: 3, size: 2 });
    await ctx.eq("has does not change recency", () => {
        const c = new LRUCache(2);
        c.put("a", 1);
        c.put("b", 2);
        const h = c.has("a");
        c.put("c", 3);
        return { h, hasA: c.has("a"), hasB: c.has("b") };
    }, { h: true, hasA: false, hasB: true });
    await ctx.eq("keys returns a fresh copy and does not change recency", () => {
        const c = new LRUCache(2);
        c.put("a", 1);
        c.put("b", 2);
        const k = c.keys();
        k.push("hack");
        k.reverse();
        return { keys: c.keys(), hasA: c.has("a"), hasB: c.has("b") };
    }, { keys: ["a", "b"], hasA: true, hasB: true });
    await ctx.eq("capacity 1 keeps only the most recent key", () => {
        const c = new LRUCache(1);
        c.put("a", 1);
        c.put("b", 2);
        return { keys: c.keys(), a: c.get("a"), b: c.get("b"), size: c.size };
    }, { keys: ["b"], a: undefined, b: 2, size: 1 });
    await ctx.eq("get on a missing key does not change recency", () => {
        const c = new LRUCache(2);
        c.put("a", 1);
        c.put("b", 2);
        const miss = c.get("zz");
        c.put("c", 3);
        return { miss, keys: c.keys() };
    }, { miss: undefined, keys: ["b", "c"] });
}

async function testTask5(ctx, parseQuery) {
    await ctx.eq("parses a basic query string", () => parseQuery("a=1&b=two"), { a: "1", b: "two" });
    await ctx.eq("accepts a leading question mark", () => parseQuery("?x=1&y=2"), { x: "1", y: "2" });
    await ctx.eq("handles an empty string and a lone question mark", () => [parseQuery(""), parseQuery("?")], [{}, {}]);
    await ctx.eq("decodes + as space and performs UTF-8 percent-decoding", () => parseQuery("name=Ali+Reza&city=New%20York&city2=Z%C3%BCrich"), { name: "Ali Reza", city: "New York", city2: "Zürich" });
    await ctx.eq("ignores empty segments", () => parseQuery("a=1&&b=2&"), { a: "1", b: "2" });
    await ctx.eq("gives keys without = an empty string value", () => parseQuery("flag&x=1&empty="), { flag: "", x: "1", empty: "" });
    await ctx.eq("splits on the first = only and keeps decoded & inside values", () => parseQuery("eq=a=b&enc=1%262"), { eq: "a=b", enc: "1&2" });
    await ctx.eq("a repeated key keeps the last value", () => parseQuery("a=1&a=2&a=3"), { a: "3" });
    await ctx.eq("a malformed percent-escape does not throw and stays raw", () => parseQuery("bad=%ZZ&ok=%41"), { bad: "%ZZ", ok: "A" });
}

const TASKS = [
    { id: "task1", title: "groupBy", file: "task1.js", exportName: "groupBy", total: 7, run: testTask1 },
    { id: "task2", title: "debounce", file: "task2.js", exportName: "debounce", total: 8, run: testTask2 },
    { id: "task3", title: "retry", file: "task3.js", exportName: "retry", total: 8, run: testTask3 },
    { id: "task4", title: "LRUCache", file: "task4.js", exportName: "LRUCache", total: 9, run: testTask4 },
    { id: "task5", title: "parseQuery", file: "task5.js", exportName: "parseQuery", total: 9, run: testTask5 },
];

function record(task, passed, assertions) {
    appendFileSync(OUT, JSON.stringify({ id: task.id, title: task.title, passed, total: task.total, assertions }) + "\n");
}

for (const task of TASKS) {
    let mod;
    try {
        const url = pathToFileURL(path.join(process.cwd(), task.file)).href;
        mod = await import(url);
    } catch (err) {
        record(task, 0, [{ name: "load module " + task.file, ok: false, actual: errText(err) }]);
        continue;
    }
    const target = resolveExport(mod, task.exportName);
    if (typeof target !== "function") {
        record(task, 0, [{
            name: "export " + task.exportName,
            ok: false,
            expected: task.file + " exports the function or class " + task.exportName,
            actual: "not found",
        }]);
        continue;
    }
    const assertions = [];
    const ctx = makeContext(assertions);
    try {
        await task.run(ctx, target);
    } catch (err) {
        assertions.push({ name: "unexpected error while running the tests", ok: false, message: errText(err) });
    }
    const passed = assertions.filter((a) => a.ok).length;
    record(task, passed, assertions);
}

// Every task is recorded synchronously above; leave now so timers a solution left behind cannot hang the test run.
process.exit(0);
`;

module.exports = {
    MODEL_TIMEOUT_S,
    TEST_TIMEOUT_S,
    CONCURRENCY,
    QUICK_TIMEOUT_S,
    QUICK_CONCURRENCY,
    createQuickQuestion,
    RESULT_FILE,
    TEST_FILE,
    TASKS,
    TOTAL_ASSERTIONS,
    STARTER_FILES,
    PROMPT,
    HIDDEN_TEST_SOURCE,
};

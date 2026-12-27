// A fake `opencode` CLI used by tests/runner.test.mjs.
// argv: [node, fake-cli.mjs, mode, ...]
// The runner invokes it through App.CliCommand() with extra "run --model ..." arguments
// appended after the mode, so the mode is always process.argv[2].
import { cpSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mode = process.argv[2] || "success";
const here = path.dirname(fileURLToPath(import.meta.url));
const cwd = process.cwd();

function emit(obj) {
    process.stdout.write(JSON.stringify(obj) + "\n");
}

emit({ type: "step_start", sessionID: "ses_fake" });

if (mode === "auth") {
    emit({
        type: "error",
        sessionID: "ses_fake",
        error: { type: "provider.auth", message: "Login required", status: 401 },
    });
    process.exit(1);
}

if (mode === "quick-ok" || mode === "quick-wrong" || mode === "quick-text" || mode === "quick-decimal") {
    const prompt = process.argv.slice(3).join(" ");
    const match = /What is (\d+) \+ (\d+)\?/.exec(prompt);
    let text = "I am not sure.";
    if (mode === "quick-decimal" && match) {
        const sum = Number(match[1]) + Number(match[2]);
        text = `${match[1]} + ${match[2]} = ${sum}.0`;
    } else if (mode !== "quick-text" && match) {
        const sum = Number(match[1]) + Number(match[2]) + (mode === "quick-wrong" ? 1 : 0);
        text = String(sum);
    }
    emit({ type: "text", sessionID: "ses_fake", part: { text } });
    emit({ type: "step_finish" });
    process.exit(0);
}

if (mode === "slow") {
    emit({ type: "text", part: { text: "still working" } });
    setInterval(() => {}, 1000);
} else {
    if (mode === "success") {
        for (const file of ["task1.js", "task2.js", "task3.js", "task4.js", "task5.js"]) {
            cpSync(path.join(here, "solutions", file), path.join(cwd, file));
        }
        emit({ type: "text", part: { text: "Implemented all tasks." } });
        emit({ type: "step_finish" });
        process.exit(0);
    }
    if (mode === "buggy") {
        cpSync(path.join(here, "solutions", "task1.js"), path.join(cwd, "task1.js"));
        writeFileSync(
            path.join(cwd, "task3.js"),
            "async function retry(fn) { return fn(1); }\nmodule.exports = { retry };\n"
        );
        emit({ type: "text", part: { text: "Partial." } });
        emit({ type: "step_finish" });
        process.exit(0);
    }
    if (mode === "empty") {
        emit({ type: "text", part: { text: "I did nothing." } });
        emit({ type: "step_finish" });
        process.exit(0);
    }
    process.exit(2);
}

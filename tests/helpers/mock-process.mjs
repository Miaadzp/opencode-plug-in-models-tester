// Minimal stand-in for the host Process service, backed by real child processes.
// It mirrors the shape the runner relies on: Spawn -> { Output.Connect, WaitAsync, Kill }.
import { spawn } from "node:child_process";

export function createMockProcess() {
    let nextId = 1;
    const started = [];

    /**
     * @param {{ program: string, args?: string[], cwd?: string, stdin?: string, env?: Record<string,string>, timeout?: number }} spec
     */
    function Spawn(spec) {
        const child = spawn(spec.program, spec.args || [], {
            cwd: spec.cwd,
            env: spec.env || process.env,
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
        });
        const listeners = [];
        const exitListeners = [];
        let exited = false;
        let timedOut = false;
        let killed = false;
        let spawnError = null;
        let resolveExit;
        const exitPromise = new Promise((resolve) => {
            resolveExit = resolve;
        });

        /** @param {{ code?: number, error?: string | null }} info */
        function finish(info) {
            if (exited) {
                return;
            }
            exited = true;
            if (timer) {
                clearTimeout(timer);
            }
            const exit = {
                code: info.code,
                error: info.error == null ? undefined : info.error,
                timedOut,
                killed,
            };
            resolveExit(exit);
            for (const cb of exitListeners.slice()) {
                cb(exit);
            }
        }

        let timer = null;
        if (typeof spec.timeout === "number" && spec.timeout > 0) {
            timer = setTimeout(() => {
                if (exited) {
                    return;
                }
                timedOut = true;
                try {
                    child.kill();
                } catch {
                    // already gone
                }
                // Do not wait forever if the process ignores termination.
                setTimeout(() => finish({ code: undefined, error: null }), 1500);
            }, spec.timeout * 1000);
            if (typeof timer.unref === "function") {
                timer.unref();
            }
        }

        child.on("error", (err) => {
            spawnError = err && err.code === "ENOENT" ? `spawn ${spec.program} ENOENT` : String(err);
            finish({ code: undefined, error: spawnError });
        });
        child.stdout.on("data", (buf) => {
            for (const cb of listeners.slice()) {
                cb("stdout", buf.toString("utf8"));
            }
        });
        child.stderr.on("data", (buf) => {
            for (const cb of listeners.slice()) {
                cb("stderr", buf.toString("utf8"));
            }
        });
        child.on("close", (code) => {
            finish({ code: code == null ? undefined : code, error: spawnError });
        });

        if (spec.stdin !== undefined) {
            child.stdin.end(spec.stdin);
        } else {
            child.stdin.end();
        }

        const handle = {
            Id: nextId++,
            Running: () => !exited,
            Write: () => false,
            Kill() {
                if (exited) {
                    return;
                }
                killed = true;
                try {
                    child.kill();
                } catch {
                    // already gone
                }
            },
            WaitAsync: () => exitPromise,
            Output: {
                Connect(cb) {
                    listeners.push(cb);
                    return {
                        Connected: true,
                        Disconnect() {
                            const i = listeners.indexOf(cb);
                            if (i !== -1) {
                                listeners.splice(i, 1);
                            }
                        },
                    };
                },
                Once(cb) {
                    const wrapped = (...args) => {
                        handle.Output.Connect(() => {});
                        cb(...args);
                    };
                    listeners.push(wrapped);
                    return { Connected: true, Disconnect() {} };
                },
            },
            Exited: {
                Connect(cb) {
                    exitListeners.push(cb);
                    return {
                        Connected: true,
                        Disconnect() {
                            const i = exitListeners.indexOf(cb);
                            if (i !== -1) {
                                exitListeners.splice(i, 1);
                            }
                        },
                    };
                },
                Once(cb) {
                    exitListeners.push(cb);
                    return { Connected: true, Disconnect() {} };
                },
            },
        };
        started.push({ spec, handle, child });
        return handle;
    }

    return {
        Spawn,
        started,
        async RunAsync(spec) {
            const handle = Spawn(spec);
            let stdout = "";
            let stderr = "";
            handle.Output.Connect((stream, chunk) => {
                if (stream === "stdout") {
                    stdout += chunk;
                } else {
                    stderr += chunk;
                }
            });
            const exit = await handle.WaitAsync();
            return {
                ok: !exit.error && !exit.timedOut && !exit.killed && exit.code === 0,
                code: exit.code,
                stdout,
                stderr,
                error: exit.error,
                timedOut: exit.timedOut,
            };
        },
    };
}

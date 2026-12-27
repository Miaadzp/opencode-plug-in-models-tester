# Model Test — a model testing plugin for OpenCode Desktop

A real, installable plugin for **OpenCode Desktop** that adds a **Test** pill (with a flask icon) to the application title bar and opens a side panel with three tabs: **Models**, **Results**, and **Tasks**. The plugin tests the models currently shown in the OpenCode model picker against 5 real JavaScript coding tasks with 41 hidden assertions, and shows the exact outcome for each model: a pass with a score, failed hidden tests with expected versus actual values, or the precise reason a model could not run.

> Tested on **OpenCode Desktop 2.6.7** (Windows). The plugin targets host contract `1.22` (`gui/plugin.toml`).

## Features

- **Live model list, no hard-coded catalog or cache:** the only source of models is `Models.List()` — the current OpenCode model picker — and the panel stays in sync with `Models.Changed`. Each time you press **Run Tests**, a snapshot of the selected models is taken and only those models are tested.
- **Selection and filtering:**
  - Default: models flagged with `free: true` in the catalog.
  - Search across the model name, model ID, provider ID, and provider name (with a short typing debounce).
  - **Free only**, **Select Free Models**, **Select All**, and **Clear** actions.
  - A tri-state checkbox for each provider (all / some / none).
  - Selection actions apply only to the **currently shown** models (respecting the search query and the free-only filter).
  - All providers are shown; paid models carry a cost warning, and selecting them is always your choice.
- **Real execution, not simulation:** each model gets its own temporary workspace and runs:
  ```
  opencode run --model <provider/model> --format json --auto --archived "<prompt>"
  ```
  The model implements the tasks in that temporary workspace. **Only after the model run finishes** are the hidden tests copied into the workspace and executed with `node test.mjs` (the tests are not present while the model is writing code). The temporary workspace is removed afterwards.
- **5 coding tasks, 41 hidden assertions:**

  | Task | File | Export | Assertions |
  | --- | --- | --- | --- |
  | Group array items | `task1.js` | `groupBy` | 7 |
  | Fix debounce | `task2.js` | `debounce` | 8 |
  | Retry | `task3.js` | `retry` | 8 |
  | LRU cache | `task4.js` | `LRUCache` | 9 |
  | Parse query string | `task5.js` | `parseQuery` | 9 |

  A model's score is the number of passed assertions out of 41. For the `debounce` task, the model starts from a buggy implementation.
- **Limits:** at most 2 models run at the same time, each model has a 90-second timeout, and the hidden tests have a 20-second timeout. **Stop** terminates every running process and marks queued models as **Canceled**.
- **Detailed error reporting:**
  - **Not connected (401)** with guidance to run `opencode auth login` or set the provider's API key environment variable
  - **Access denied (403)**
  - **Unavailable (404)** (model not found or removed)
  - **Rate limited (429)**
  - **Insufficient credit (402)**
  - Network errors (DNS, connection, TLS, and so on)
  - **Timed out**, **Canceled**, **CLI error**, **Tool error**
  - **Failed** on the hidden tests: per-task and per-assertion details with expected versus actual values
  - Error type (`provider.no-route`, `provider.auth`, …), HTTP status code, exit code, stderr tail, and the last model message
- **Authentication short-circuit:** after the first 401 error from a provider, the remaining queued models of that provider are marked **Not connected** and are not run. (`opencode auth list` is informational only and is never the deciding factor, because some local providers work without API keys; the actual run result is what counts.)
- **Catalog removal tracking:** if a model is removed from the picker before its turn, it is not run; if it is removed while running, its result is kept but the entry is marked **Removed from picker**.
- **JSON report:** **Copy JSON Report** (to the clipboard) and **Save Report** (to the OpenCode Desktop plugin data folder under `plugin-data/model-test/`).

## Requirements

- **OpenCode Desktop** with GUI plugin support (contract `1.22` or later).
- **Node.js 18 or newer** on `PATH` (the plugin uses `node` to create and clean up workspaces and to run the hidden tests).
- Models run with your existing OpenCode CLI authentication and configuration; every provider that works in OpenCode is supported.

## Install

The plugin is a regular package: `package.json` exposes `gui/` as its GUI part through `"exports": { "./gui-experimental": "./gui/plugin.toml" }`, following the official OpenCode GUI plugin pattern. There are two ways to install it.

### Option 1 — add it to `"plugins"` in `opencode.json(c)` (package/standard method)

In your global OpenCode configuration — `%USERPROFILE%\.config\opencode\opencode.json` on Windows or `~/.config/opencode/opencode.json` on Linux/macOS — or in the active project's `opencode.json(c)`, add the path to this folder (or, once published, the package name) to the `plugins` array:

```json
{
  "plugins": [
    "file:///C:/Users/You/opencode-plug-in-models-tester"
  ]
}
```

Other local path forms are accepted as well: an absolute folder path (`"C:/Users/You/opencode-plug-in-models-tester"`) or a relative path (`"./plugins/opencode-plug-in-models-tester"`). If you installed the package from npm, use the package name.

Notes:
- OpenCode Desktop loads the GUI part of plugins listed in the global or active project `opencode.json(c)` automatically.
- If you place the plugin folder directly inside `~/.config/opencode/plugins/` (Option 2), the plugin is discovered without editing `opencode.json`.
- The first launch may show a trust dialog; approve it once. It is shown again if the plugin files or requested capabilities change.

### Option 2 — copy the `gui` folder into your plugins folder (tested)

Copy the contents of the `gui/` folder into a folder named `model-test` inside `~/.config/opencode/plugins/` (on Windows: `%USERPROFILE%\.config\opencode\plugins\model-test\`):

```text
%USERPROFILE%\.config\opencode\plugins\model-test\
  plugin.toml
  init.js
  panel.js
  runner.js
  tasks.js
  selection.js
  classify.js
```

`plugin.toml` must be **directly** inside the `model-test` folder (not in a subfolder). This layout was tested against this repository by launching `opencode-desktop.exe --plugin-dir <repo>\gui` on OpenCode Desktop 2.6.7; the plugin loads without a local `node_modules`.

### Enable the plugin

- After installing, restart OpenCode Desktop or press **Reload** in **Settings ← Extensions ← Plugins**.
- A **Test** pill with a flask icon appears in the title bar next to the other controls.
- If the plugin does not appear in **Settings ← Extensions ← Plugins**, check the path and that `plugin.toml` exists, confirm the trust dialog, and restart the application.

## Usage

1. Click the **Test** pill in the title bar to open the **Model Test** side panel (on the **Models** tab).
2. The model list is the live OpenCode catalog. Providers are shown as collapsible groups; they expand automatically while a search or the **Free only** filter is active. Free models are selected by default. Ticking a provider checkbox toggles all of its currently shown models.
3. Press **Run Tests**. The panel switches to the **Results** tab and shows each model's status live: Queued, Running model, Running tests, Passed, Failed, Not connected, Unavailable (404), Network error, Timed out, Canceled, and so on.
4. Click a model in the results list to inspect its details: message, error type, troubleshooting hint, stderr output, the last model message, and for hidden tests, every task and assertion (expected versus received).
5. Press **Stop** to terminate a run in progress.
6. Use **Copy JSON Report** or **Save Report** to get the full report (summary, all models, and all results).

> **Cost warning:** paid models run against your real account credit. The default selection contains free models only, and the panel shows a cost warning whenever a paid model is selected; be aware that running selected paid models sends real requests to your provider account.

## Security and privacy

- Code generated by a model is executed with Node.js inside an **isolated temporary workspace** (outside your project), and that workspace is removed after each model finishes. The generated code is still real, executable code; use this plugin only with models and providers you trust.
- The model runs with `--auto` inside that temporary workspace, and the hidden tests are copied in only after the model finishes generating code.
- The plugin never reads, stores, or outputs API keys; the `opencode run` process uses your existing OpenCode configuration and authentication.
- The plugin requests only the `process` capability from the host (to create workspaces, run `opencode run`, and run `node test.mjs`).

## Troubleshooting

| Symptom | Resolution |
| --- | --- |
| **Tool error** / Node.js not found | Check `node --version` in a terminal (it must be 18 or newer). `node` must be on `PATH`, and the application must be launched from an environment that includes it. |
| **Not connected (401)** | Run `opencode auth login` once for that provider, or set its API key environment variable, then test again. |
| **Model unavailable (404)** | The model is not available from the provider or the catalog; try another model. |
| **Rate limited (429)** / **Insufficient credit (402)** | Wait a moment and try again, or check your provider account quota and credit. |
| **CLI error** | Review the error text and stderr in the model details and the last model message; try the same model manually with `opencode run --model ...`. |
| The **Test** pill is missing from the title bar | Check the installation (Option 1 or Option 2), approve the trust dialog, and reload or restart the application. |
| The panel is open but no models are listed | At least one provider/model must be available in the OpenCode model picker. |

## Development and testing

```bash
npm install
npm test          # 24 unit and integration tests against a fake CLI (no network calls)
npm run typecheck # TypeScript type checking over gui/
```

Project structure:

```text
gui/
  plugin.toml     plugin manifest: id model-test, contract 1.22, entry init.js, capabilities ["process"]
  init.js         window half: services, signals, live catalog sync, run queue, start/stop, reports
  panel.js        panel renderer (English, left-to-right): Models, Results, and Tasks tabs
  runner.js       single-model run: temp workspace → opencode run → copy hidden tests → node test.mjs → cleanup
  classify.js     classifies provider/network/timeout errors and summarizes hidden test results
  tasks.js        definition of the 5 tasks, the model prompt, hidden tests, and constants
  selection.js    pure selection, filtering, and catalog helpers
tests/
  classify.test.mjs  selection.test.mjs  runner.test.mjs
  fixtures/fake-cli.mjs     fake CLI with success / auth / empty / buggy / slow modes
  fixtures/solutions/       correct solutions for the 5 tasks used by the success mode
  helpers/mock-process.mjs  fake Process.Spawn implemented with real child_process
```

- Quick manual launch that does not touch your real application data:

  ```powershell
  $env:RUNE_DIRS_ROOT = "$env:TEMP\mt-demo"
  & "$env:LOCALAPPDATA\Programs\ai.opencode.desktop\opencode-desktop.exe" --plugin-dir "<repo>\gui"
  ```

- The window half of the plugin has no access to `fs`; all filesystem and temporary workspace work is performed through `Process.Spawn("node", ...)`. Test output and results are written to a JSONL file inside the temporary workspace and then read back.

## License

MIT — see the [LICENSE](LICENSE) file.

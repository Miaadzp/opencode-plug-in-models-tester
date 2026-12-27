import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sel = require("../gui/selection.js");

const catalog = [
    { providerId: "zeta", modelId: "a-paid", name: "Alpha Plus", providerName: "Zeta AI", free: false, paid: true },
    { providerId: "zeta", modelId: "b-free", name: "Beta Free", providerName: "Zeta AI", free: true, paid: false },
    { providerId: "alpha", modelId: "c-free", name: "Gamma Free", providerName: "Alpha Labs", free: true, paid: false },
    { providerId: "alpha", modelId: "d-priced-free", name: "Delta", providerName: "Alpha Labs", free: true, paid: true },
    { providerId: "alpha", modelId: "e-paid", name: "Epsilon Pro", providerName: "Alpha Labs", free: false, paid: true },
];

test("normalize drops malformed and duplicate entries and keeps catalog flags", () => {
    const list = sel.normalize([
        ...catalog,
        { providerId: "alpha", modelId: "c-free", name: "dup", free: true, paid: false },
        { providerId: "", modelId: "x", name: "bad", free: true, paid: false },
        null,
    ]);
    assert.equal(list.length, 5);
    assert.deepEqual(
        list.map((m) => m.key),
        ["zeta/a-paid", "zeta/b-free", "alpha/c-free", "alpha/d-priced-free", "alpha/e-paid"]
    );
    assert.equal(list[0].providerName, "Zeta AI");
    assert.equal(sel.isPaidOnly(list[3]), false, "marked free with prices is not a paid-only model");
    assert.equal(sel.isPaidOnly(list[4]), true);
});

test("groupModels sorts providers and models for a stable display order", () => {
    const groups = sel.groupModels(sel.normalize(catalog));
    assert.deepEqual(
        groups.map((g) => g.providerId),
        ["alpha", "zeta"]
    );
    assert.deepEqual(
        groups[0].models.map((m) => m.key),
        ["alpha/d-priced-free", "alpha/e-paid", "alpha/c-free"]
    );
    assert.equal(groups[1].providerName, "Zeta AI");
});

test("filterGroups applies search tokens and the free-only filter", () => {
    const groups = sel.groupModels(sel.normalize(catalog));
    assert.equal(sel.filterGroups(groups, "", false).length, 2);
    const free = sel.filterGroups(groups, "", true);
    assert.deepEqual(
        free.map((g) => [g.providerId, g.models.map((m) => m.modelId)]),
        [
            ["alpha", ["d-priced-free", "c-free"]],
            ["zeta", ["b-free"]],
        ]
    );
    assert.equal(free[0].totalInProvider, 3, "visible group still knows the provider's full size");
    const search = sel.filterGroups(groups, "  EPSILON   pro ", false);
    assert.equal(search.length, 1);
    assert.deepEqual(
        search[0].models.map((m) => m.key),
        ["alpha/e-paid"]
    );
    assert.equal(sel.filterGroups(groups, "nothing-matches", false).length, 0);
    const byProvider = sel.filterGroups(groups, "zeta", false);
    assert.equal(byProvider.length, 1);
    assert.equal(byProvider[0].models.length, 2);
});

test("provider checkbox is tri-state: all, some, none", () => {
    const groups = sel.groupModels(sel.normalize(catalog));
    const alpha = groups[0];
    const selected = new Set(["alpha/c-free"]);
    assert.equal(sel.providerSelection(selected, alpha).state, "some");
    assert.equal(sel.providerSelection(selected, alpha).selectedCount, 1);
    selected.add("alpha/e-paid");
    selected.add("alpha/d-priced-free");
    assert.equal(sel.providerSelection(selected, alpha).state, "all");
    assert.equal(sel.providerSelection(new Set(), alpha).state, "none");
});

test("toggling a provider selects all visible models, then clears them", () => {
    const groups = sel.groupModels(sel.normalize(catalog));
    const alpha = groups[0];
    const selected = new Set(["alpha/c-free"]);
    const touched = new Set();
    sel.toggleModels(selected, alpha.models, touched);
    assert.equal(sel.providerSelection(selected, alpha).state, "all");
    assert.deepEqual(Array.from(selected).sort(), ["alpha/c-free", "alpha/d-priced-free", "alpha/e-paid"]);
    sel.toggleModels(selected, alpha.models, touched);
    assert.equal(selected.size, 0);
    assert.ok(touched.has("alpha/c-free"));
});

test("default selection is exactly the free models and snapshot keeps display order", () => {
    const live = sel.normalize(catalog);
    const selected = new Set();
    const touched = new Set();
    sel.selectFreeModels(selected, live, touched);
    assert.deepEqual(Array.from(selected).sort(), ["alpha/c-free", "alpha/d-priced-free", "zeta/b-free"]);
    const snapshot = sel.snapshotSelected(live, selected);
    assert.deepEqual(
        snapshot.map((m) => m.key),
        ["alpha/d-priced-free", "alpha/c-free", "zeta/b-free"]
    );
    assert.deepEqual(
        sel.paidSelected(live, selected).map((m) => m.key),
        [], // paid-only models are not selected by default
        "default free selection carries no paid-only model"
    );
    selected.add("alpha/e-paid");
    assert.deepEqual(
        sel.paidSelected(live, selected).map((m) => m.key),
        ["alpha/e-paid"]
    );
});

test("syncCatalog follows the live list: new free models are selected once, vanished ones removed", () => {
    const selected = new Set();
    const known = new Set();
    const touched = new Set();
    const live = sel.normalize(catalog);
    sel.syncCatalog({ selected, known, touched, live });
    assert.equal(selected.size, 3);

    // The user deliberately unchecks a free model.
    selected.delete("zeta/b-free");
    touched.add("zeta/b-free");

    // Catalog changes: new free model appears, a paid model vanishes, the untouched free model stays.
    const next = sel.normalize([
        ...catalog.filter((m) => m.modelId !== "e-paid"),
        { providerId: "zeta", modelId: "f-new-free", name: "New Free", providerName: "Zeta AI", free: true, paid: false },
        { providerId: "zeta", modelId: "g-new-paid", name: "New Paid", providerName: "Zeta AI", free: false, paid: true },
    ]);
    const change = sel.syncCatalog({ selected, known, touched, live: next });
    assert.deepEqual(change.added, ["zeta/f-new-free"]);
    assert.ok(change.removed.includes("alpha/e-paid"));
    assert.equal(selected.has("alpha/e-paid"), false);
    assert.equal(selected.has("zeta/b-free"), false, "a model the user unchecked is not re-selected");
    assert.equal(selected.has("zeta/f-new-free"), true);
    assert.equal(selected.has("zeta/g-new-paid"), false);

    // A second sync with the same catalog never re-adds or duplicates anything.
    const again = sel.syncCatalog({ selected, known, touched, live: next });
    assert.deepEqual(again.added, []);
    assert.equal(selected.has("zeta/b-free"), false);
});

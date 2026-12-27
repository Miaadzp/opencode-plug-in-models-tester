"use strict";

/**
 * Pure selection helpers for the model list shown in the panel.
 *
 * The model list is always the live catalog passed in by the caller (`Models.List()`),
 * never a cached copy. Everything here is plain CommonJS so `node --test` can load it.
 */

/** @typedef {{ key: string, providerId: string, modelId: string, name: string, providerName: string, integration: string, free: boolean, paid: boolean }} TestModel */

/** @param {{ providerId: string, modelId: string }} m */
function keyOf(m) {
    return `${m.providerId}/${m.modelId}`;
}

/**
 * Normalizes the catalog entries. Drops malformed rows and duplicate provider/model pairs.
 * @param {any[]} list
 * @returns {TestModel[]}
 */
function normalize(list) {
    /** @type {TestModel[]} */
    const out = [];
    const seen = new Set();
    for (const m of Array.isArray(list) ? list : []) {
        if (!m || typeof m.providerId !== "string" || m.providerId === "") {
            continue;
        }
        if (typeof m.modelId !== "string" || m.modelId === "") {
            continue;
        }
        const key = keyOf(m);
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        out.push({
            key,
            providerId: m.providerId,
            modelId: m.modelId,
            name: typeof m.name === "string" && m.name !== "" ? m.name : m.modelId,
            providerName:
                typeof m.providerName === "string" && m.providerName !== "" ? m.providerName : m.providerId,
            integration: typeof m.integration === "string" ? m.integration : "",
            free: m.free === true,
            paid: m.paid === true,
        });
    }
    return out;
}

/**
 * A model the user has to pay for (priced and not marked free).
 * @param {TestModel} m
 */
function isPaidOnly(m) {
    return m.paid === true && m.free !== true;
}

/** @param {string} a @param {string} b */
function compareText(a, b) {
    return String(a).localeCompare(String(b), "en", { sensitivity: "base" });
}

/**
 * @typedef {{ providerId: string, providerName: string, models: TestModel[], totalInProvider?: number }} ModelGroup
 */

/**
 * Groups models by provider, providers and models sorted for a stable display order.
 * @param {TestModel[]} models
 * @returns {ModelGroup[]}
 */
function groupModels(models) {
    /** @type {Map<string, ModelGroup>} */
    const map = new Map();
    for (const m of models) {
        let group = map.get(m.providerId);
        if (!group) {
            group = { providerId: m.providerId, providerName: m.providerName || m.providerId, models: [] };
            map.set(m.providerId, group);
        }
        group.models.push(m);
    }
    const groups = Array.from(map.values());
    for (const group of groups) {
        group.models.sort((a, b) => compareText(a.name, b.name) || compareText(a.modelId, b.modelId));
    }
    groups.sort((a, b) => compareText(a.providerName, b.providerName) || compareText(a.providerId, b.providerId));
    return groups;
}

/**
 * Every whitespace-separated token must appear in the model's name, id or provider.
 * @param {TestModel} m
 * @param {string[]} tokens
 */
function matchesTokens(m, tokens) {
    if (tokens.length === 0) {
        return true;
    }
    const haystack = `${m.name} ${m.modelId} ${m.providerId} ${m.providerName}`.toLowerCase();
    for (const token of tokens) {
        if (haystack.indexOf(token) === -1) {
            return false;
        }
    }
    return true;
}

/**
 * Applies the text search and the "free only" filter. Groups with no matching model are dropped.
 * @param {ModelGroup[]} groups
 * @param {string} query
 * @param {boolean} freeOnly
 * @returns {ModelGroup[]}
 */
function filterGroups(groups, query, freeOnly) {
    const tokens = String(query || "")
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean);
    /** @type {ModelGroup[]} */
    const out = [];
    for (const group of groups) {
        const models = group.models.filter((m) => (!freeOnly || m.free) && matchesTokens(m, tokens));
        if (models.length > 0) {
            out.push({
                providerId: group.providerId,
                providerName: group.providerName,
                models,
                totalInProvider: group.models.length,
            });
        }
    }
    return out;
}

/**
 * Tri-state of a provider's visible models: all, some or none are selected.
 * @param {Set<string>} selected
 * @param {{ models: TestModel[] }} group
 */
function providerSelection(selected, group) {
    const total = group.models.length;
    let selectedCount = 0;
    for (const m of group.models) {
        if (selected.has(m.key)) {
            selectedCount++;
        }
    }
    /** @type {"all" | "some" | "none"} */
    const state = selectedCount === 0 ? "none" : selectedCount === total ? "all" : "some";
    return { total, selectedCount, state };
}

/**
 * Checks every visible model of a provider when it was not fully checked, unchecks it when it was.
 * @param {Set<string>} selected
 * @param {Iterable<TestModel>} models
 * @param {Set<string>} [touched]
 */
function toggleModels(selected, models, touched) {
    const list = Array.from(models);
    const all = list.length > 0 && list.every((m) => selected.has(m.key));
    for (const m of list) {
        if (all) {
            selected.delete(m.key);
        } else {
            selected.add(m.key);
        }
        if (touched) {
            touched.add(m.key);
        }
    }
}

/**
 * @param {Set<string>} selected
 * @param {Iterable<TestModel>} models
 * @param {Set<string>} [touched]
 */
function addModels(selected, models, touched) {
    for (const m of models) {
        selected.add(m.key);
        if (touched) {
            touched.add(m.key);
        }
    }
}

/**
 * @param {Set<string>} selected
 * @param {Iterable<TestModel>} models
 * @param {Set<string>} [touched]
 */
function removeModels(selected, models, touched) {
    for (const m of models) {
        selected.delete(m.key);
        if (touched) {
            touched.add(m.key);
        }
    }
}

/**
 * Replaces the selection with exactly the catalog's free models (the default selection).
 * @param {Set<string>} selected
 * @param {TestModel[]} live
 * @param {Set<string>} [touched]
 */
function selectFreeModels(selected, live, touched) {
    selected.clear();
    if (touched) {
        touched.clear();
    }
    for (const m of live) {
        if (m.free) {
            selected.add(m.key);
        }
    }
}

/**
 * Flattens the selected models in catalog display order.
 * @param {TestModel[]} live
 * @param {Set<string>} selected
 * @returns {TestModel[]}
 */
function snapshotSelected(live, selected) {
    const out = [];
    for (const group of groupModels(live)) {
        for (const m of group.models) {
            if (selected.has(m.key)) {
                out.push(m);
            }
        }
    }
    return out;
}

/**
 * Keeps the selection in step with live catalog changes: removes vanished keys and selects
 * newly appearing free models unless the user already touched them. Nothing is cached here:
 * `known` only remembers which keys were already seen so new free models get selected once.
 *
 * @param {{ selected: Set<string>, known: Set<string>, touched: Set<string>, live: TestModel[] }} input
 * @returns {{ added: string[], removed: string[] }}
 */
function syncCatalog(input) {
    const { selected, known, touched, live } = input;
    const liveKeys = new Set(live.map((m) => m.key));
    /** @type {string[]} */
    const removed = [];
    for (const key of Array.from(known)) {
        if (!liveKeys.has(key)) {
            known.delete(key);
            removed.push(key);
        }
    }
    for (const key of Array.from(selected)) {
        if (!liveKeys.has(key)) {
            selected.delete(key);
        }
    }
    /** @type {string[]} */
    const added = [];
    for (const m of live) {
        if (known.has(m.key)) {
            continue;
        }
        known.add(m.key);
        if (m.free && !touched.has(m.key)) {
            selected.add(m.key);
            added.push(m.key);
        }
    }
    return { added, removed };
}

/**
 * Selected models that carry a cost (priced and not marked free).
 * @param {TestModel[]} live
 * @param {Set<string>} selected
 * @returns {TestModel[]}
 */
function paidSelected(live, selected) {
    return live.filter((m) => selected.has(m.key) && isPaidOnly(m));
}

module.exports = {
    keyOf,
    normalize,
    isPaidOnly,
    groupModels,
    filterGroups,
    providerSelection,
    toggleModels,
    addModels,
    removeModels,
    selectFreeModels,
    snapshotSelected,
    syncCatalog,
    paidSelected,
};

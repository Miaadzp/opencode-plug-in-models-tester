function groupBy(items, keyFn) {
    const out = {};
    for (let i = 0; i < items.length; i++) {
        const key = keyFn(items[i], i);
        if (!Object.prototype.hasOwnProperty.call(out, key)) {
            out[key] = [];
        }
        out[key].push(items[i]);
    }
    return out;
}

module.exports = { groupBy };

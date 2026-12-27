function decodePart(text) {
    const plus = text.replace(/\+/g, " ");
    try {
        return decodeURIComponent(plus);
    } catch (err) {
        return plus;
    }
}

function parseQuery(search) {
    const out = {};
    let text = String(search == null ? "" : search);
    if (text.startsWith("?")) {
        text = text.slice(1);
    }
    if (text === "") {
        return out;
    }
    for (const pair of text.split("&")) {
        if (pair === "") {
            continue;
        }
        const eq = pair.indexOf("=");
        const rawKey = eq === -1 ? pair : pair.slice(0, eq);
        const rawValue = eq === -1 ? "" : pair.slice(eq + 1);
        out[decodePart(rawKey)] = decodePart(rawValue);
    }
    return out;
}

module.exports = { parseQuery };

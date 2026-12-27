const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function retry(fn, options) {
    const opts = options || {};
    const retries = opts.retries === undefined ? 3 : opts.retries;
    const delay = opts.delay === undefined ? 0 : opts.delay;
    let lastError;
    for (let attempt = 1; attempt <= retries + 1; attempt++) {
        try {
            return await fn(attempt);
        } catch (err) {
            lastError = err;
            if (attempt <= retries) {
                await sleep(delay);
            }
        }
    }
    throw lastError;
}

module.exports = { retry };

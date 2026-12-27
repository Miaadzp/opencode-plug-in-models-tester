function debounce(fn, wait) {
    let timer = null;
    let lastArgs = null;
    let lastThis = null;

    function debounced(...args) {
        lastArgs = args;
        lastThis = this;
        if (timer !== null) {
            clearTimeout(timer);
        }
        timer = setTimeout(() => {
            timer = null;
            const argsToUse = lastArgs;
            const thisToUse = lastThis;
            lastArgs = null;
            lastThis = null;
            fn.apply(thisToUse, argsToUse);
        }, wait);
    }

    debounced.cancel = function () {
        if (timer !== null) {
            clearTimeout(timer);
        }
        timer = null;
        lastArgs = null;
        lastThis = null;
    };

    debounced.flush = function () {
        if (timer === null) {
            return undefined;
        }
        clearTimeout(timer);
        timer = null;
        const argsToUse = lastArgs;
        const thisToUse = lastThis;
        lastArgs = null;
        lastThis = null;
        return fn.apply(thisToUse, argsToUse);
    };

    return debounced;
}

module.exports = { debounce };

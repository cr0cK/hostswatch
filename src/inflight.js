// Calls that can block for good, kept to one at a time per key. Pure.

export class InFlight {
    constructor() {
        this._keys = new Set();
    }

    /**
     * Calls start() for a key and returns the promise it returns, or null without calling it
     * while the key's previous call has not settled.
     */
    run(key, start) {
        if (this._keys.has(key))
            return null;
        this._keys.add(key);
        const promise = start();
        const settle = () => this._keys.delete(key);
        promise.then(settle, settle);
        return promise;
    }
}

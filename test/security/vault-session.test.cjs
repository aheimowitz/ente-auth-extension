const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createLoader, deferred } = require("./load-typescript.cjs");

const dummyCode = (issuer) => ({
    id: issuer, issuer, type: "totp", secret: "JBSWY3DPEHPK3PXP",
    uriString: `otpauth://totp/${issuer}?secret=JBSWY3DPEHPK3PXP`,
    algorithm: "sha1", length: 6, period: 30,
});

const harness = (hooks = {}) => {
    const state = {
        token: "dummy-token-a", masterKey: "dummy-master-a", email: "a@example.invalid",
        attributes: { kekSalt: "dummy-salt", opsLimit: 2, memLimit: 67108864 },
        codes: undefined, timeOffset: 0, timestamp: undefined, pin: true, attempts: 0,
        keyWrites: 0,
    };
    const storage = {
        authStorage: {
            getToken: async () => state.token,
            getMasterKey: async () => state.masterKey,
            getEmail: async () => state.email,
            getKeyAttributes: async () => state.attributes,
            setToken: async (value) => { state.token = value; },
            setKeyAttributes: async (value) => { state.attributes = value; },
            setEmail: async (value) => { state.email = value; },
            setMasterKey: async (value) => { state.masterKey = value; state.keyWrites++; },
            clearMasterKey: async () => { state.masterKey = undefined; },
        },
        codesStorage: {
            getCodes: async () => hooks.readCodes ? hooks.readCodes() : state.codes,
            setCodes: async (codes) => {
                if (hooks.writeCodes) await hooks.writeCodes();
                state.codes = codes;
            },
            clearCodes: async () => { state.codes = undefined; },
            getTimeOffset: async () => state.timeOffset,
            setTimeOffset: async (value) => { state.timeOffset = value; },
            getSyncTimestamp: async () => state.timestamp,
            setSyncTimestamp: async (value) => { state.timestamp = value; },
        },
        settingsStorage: { getSettings: async () => ({ syncInterval: 5 }) },
        pinStorage: {
            hasPIN: async () => state.pin,
            isLockOnRestart: async () => false,
            isPinReady: async () => state.pin,
            getPinData: async () => state.pin ? { salt: "dummy-salt", nonce: "dummy-nonce", encryptedData: "dummy-box" } : null,
            getFailedAttempts: async () => state.attempts,
            resetFailedAttempts: async () => { state.attempts = 0; },
            incrementFailedAttempts: async () => ++state.attempts,
            clearPinData: async () => { state.pin = false; },
        },
        clearAccountData: async () => {
            state.token = state.masterKey = state.codes = state.attributes = state.email = undefined;
            state.pin = false;
            state.timestamp = undefined;
            state.timeOffset = 0;
        },
    };
    const load = createLoader({
        "./storage": storage,
        "@shared/api": {
            APIError: class APIError extends Error {},
            getAuthCodes: async (...args) => hooks.fetchCodes(...args),
        },
        "@shared/code": {},
        "@shared/crypto": {
            deriveKey: async () => { if (hooks.deriveKey) await hooks.deriveKey(); return "dummy-kek"; },
            decryptBoxBytes: async () => new Uint8Array(32),
            decryptBox: async () => "dummy-master-a",
            toB64: async () => "dummy-master-a",
        },
        "@shared/popup-draft": { clearPopupState: async () => {} },
    });
    return { state, auth: load("src/background/auth.ts"), sync: load("src/background/sync.ts"), load };
};

for (const transition of ["lock", "logout"]) {
    test(`a successful old sync cannot restore secrets after ${transition}`, { timeout: 3000 }, async () => {
        const started = deferred(), response = deferred();
        const { state, auth, sync } = harness({ fetchCodes: () => { started.resolve(); return response.promise; } });
        const pending = sync.getCodes(true);
        await started.promise;
        await auth[transition]();
        response.resolve({ codes: [dummyCode("Account A")], timeOffset: 10 });
        assert.equal((await pending).length, 0);
        assert.equal(state.codes, undefined);
        assert.equal(state.masterKey, undefined);
        if (transition === "logout") assert.equal(state.token, undefined);
    });
}

test("account B never joins or caches account A's pending sync", { timeout: 3000 }, async () => {
    const started = deferred(), oldResponse = deferred();
    const { state, auth, sync } = harness({ fetchCodes: (token) => {
        if (token === "dummy-token-a") { started.resolve(); return oldResponse.promise; }
        assert.equal(token, "dummy-token-b");
        return { codes: [dummyCode("Account B")], timeOffset: 20 };
    } });
    const old = sync.getCodes(true);
    await started.promise;
    await auth.login("dummy-token-b", state.attributes, "b@example.invalid", "dummy-master-b");
    const current = await sync.getCodes(true);
    assert.equal(current[0].issuer, "Account B");
    oldResponse.resolve({ codes: [dummyCode("Account A")], timeOffset: 10 });
    assert.equal((await old).length, 0);
    assert.equal(state.codes[0].issuer, "Account B");
    assert.equal(state.timeOffset, 20);
});

test("lock waits for an already-started storage write, then clears it", { timeout: 3000 }, async () => {
    const writing = deferred(), finishWrite = deferred();
    const { state, auth, sync } = harness({
        fetchCodes: async () => ({ codes: [dummyCode("Account A")], timeOffset: 10 }),
        writeCodes: () => { writing.resolve(); return finishWrite.promise; },
    });
    const pending = sync.getCodes(true);
    await writing.promise;
    let locked = false;
    const lock = auth.lock().then(() => { locked = true; });
    await Promise.resolve();
    assert.equal(locked, false);
    finishWrite.resolve();
    await lock;
    assert.equal((await pending).length, 0);
    assert.equal(state.codes, undefined);
    assert.equal(state.masterKey, undefined);
});

test("cached reads finishing after lock cannot return the old cache", { timeout: 3000 }, async () => {
    const reading = deferred(), cache = deferred();
    const { state, auth, sync } = harness({ readCodes: () => { reading.resolve(); return cache.promise; } });
    state.timestamp = Date.now();
    const pending = sync.getCodes(false);
    await reading.promise;
    await auth.lock();
    cache.resolve([dummyCode("Account A")]);
    assert.equal((await pending).length, 0);
});

test("a failed sync cannot return a cache read that crosses logout", { timeout: 3000 }, async () => {
    const reading = deferred(), cache = deferred();
    const { auth, sync } = harness({
        fetchCodes: async () => { throw new Error("synthetic offline failure"); },
        readCodes: () => { reading.resolve(); return cache.promise; },
    });
    const pending = sync.getCodes(true);
    await reading.promise;
    await auth.logout();
    cache.resolve([dummyCode("Account A")]);
    assert.equal((await pending).length, 0);
});

test("password derivation started before lock cannot unlock afterward", { timeout: 3000 }, async () => {
    const deriving = deferred(), finish = deferred();
    const { state, auth } = harness({ deriveKey: () => { deriving.resolve(); return finish.promise; } });
    const pending = auth.unlock("dummy-password");
    await deriving.promise;
    await auth.lock();
    finish.resolve();
    assert.equal(await pending, false);
    assert.equal(state.masterKey, undefined);
    assert.equal(state.keyWrites, 0);
});

test("queued PIN attempts from the old session are cancelled on logout", { timeout: 3000 }, async () => {
    const deriving = deferred(), finish = deferred();
    let derivations = 0;
    const { state, auth } = harness({ deriveKey: () => { derivations++; deriving.resolve(); return finish.promise; } });
    const first = auth.unlockWithPin("0000");
    const queued = auth.unlockWithPin("0001");
    await deriving.promise;
    await auth.logout();
    finish.resolve();
    assert.equal((await first).success, false);
    assert.equal((await queued).success, false);
    assert.equal(derivations, 1);
    assert.equal(state.masterKey, undefined);
    assert.equal(state.attempts, 0);
});

test("reads fail closed for the whole duration of a clear transition", { timeout: 3000 }, async () => {
    const { state, auth, sync, load } = harness({ fetchCodes: () => { throw new Error("must not fetch"); } });
    const clearing = deferred(), finish = deferred();
    const session = load("src/background/vault-session.ts");
    const clear = session.transitionVaultSession(async () => { clearing.resolve(); await finish.promise; });
    await clearing.promise;
    assert.equal((await auth.getAuthState()).isUnlocked, false);
    assert.equal((await sync.getCodes()).length, 0);
    finish.resolve();
    await clear;
    assert.equal(state.keyWrites, 0);
});

test("a failed write does not break the next clear barrier", { timeout: 3000 }, async () => {
    const { state, auth, sync } = harness({
        fetchCodes: async () => ({ codes: [dummyCode("Account A")] }),
        writeCodes: async () => { throw new Error("synthetic storage failure"); },
    });
    await assert.rejects(sync.syncCodes(), /synthetic storage failure/);
    await auth.logout();
    assert.equal(state.masterKey, undefined);
    assert.equal(state.codes, undefined);
});

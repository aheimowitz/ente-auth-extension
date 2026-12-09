const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createLoader, deferred } = require("./load-typescript.cjs");

const dummyCodes = [{ id: "dummy-a", issuer: "Account A", secret: "JBSWY3DPEHPK3PXP" }];
const unlocked = { isLoggedIn: true, isUnlocked: true, hasPIN: false };
const locked = { isLoggedIn: true, isUnlocked: false, hasPIN: false };

// Render the real component's initial hooks/effects without a DOM. Event/API
// promises are controlled by each test; no browser, network or crypto runs.
const mount = (sendMessage) => {
    const state = [], effects = [], listeners = [];
    let nextState = 0;
    const react = {
        useState: (initial) => {
            const index = nextState++;
            state[index] = typeof initial === "function" ? initial() : initial;
            return [state[index], (value) => {
                state[index] = typeof value === "function" ? value(state[index]) : value;
            }];
        },
        useRef: (current) => ({ current }),
        useCallback: (fn) => fn,
        useEffect: (fn) => effects.push(fn),
    };
    const load = createLoader({
        react,
        "react/jsx-runtime": { jsx: () => null, jsxs: () => null },
        "@shared/browser": {
            sendMessage,
            getCurrentTab: async () => undefined,
            browser: {
                runtime: { onMessage: { addListener: (fn) => listeners.push(fn), removeListener() {} } },
                storage: { session: { get: async () => ({ codesCache: dummyCodes, timeOffset: 0 }) } },
            },
        },
        "@shared/domain-matcher": {},
        "@shared/otp": {},
        "@shared/useTheme": { useTheme() {} },
        "@shared/popup-draft": {
            getPopupListState: async () => undefined,
            getPopupDraft: async () => undefined,
        },
        "./CodeCard": {},
        "./CodeForm": {},
    }, { window: { location: { search: "" } }, setTimeout });
    load("src/popup/App.tsx").App();
    effects.forEach((effect) => effect());
    return { state, listeners };
};

const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
};

test("the popup never renders cached secrets before verifying auth", { timeout: 3000 }, async () => {
    const auth = deferred(), checking = deferred();
    const { state } = mount(async (message) => {
        if (message.type === "GET_AUTH_STATE") { checking.resolve(); return auth.promise; }
        return { success: true };
    });
    await checking.promise;
    assert.equal(state[0], "loading");
    assert.equal(state[1].length, 0);
    auth.resolve({ success: true, data: locked });
    await flush();
    assert.equal(state[0], "unlock");
    assert.equal(state[1].length, 0);
});

test("an old popup load cannot replace a newer locked view", { timeout: 3000 }, async () => {
    const codeRequest = deferred(), response = deferred();
    let authState = unlocked;
    const { state, listeners } = mount(async (message) => {
        if (message.type === "GET_AUTH_STATE") return { success: true, data: authState };
        if (message.type === "GET_CODES") { codeRequest.resolve(); return response.promise; }
        return { success: true };
    });
    await codeRequest.promise;
    authState = locked;
    listeners[0]({ type: "AUTH_STATE_CHANGED" });
    await flush();
    assert.equal(state[0], "unlock");
    response.resolve({ success: true, data: { codes: dummyCodes, timeOffset: 0, authState: unlocked } });
    await flush();
    assert.equal(state[0], "unlock");
    assert.equal(state[1].length, 0);
    assert.equal(state[2].length, 0);
});

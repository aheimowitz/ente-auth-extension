const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createLoader } = require("./load-typescript.cjs");

const code = (issuer) => ({
    id: issuer, issuer, type: "totp", secret: "JBSWY3DPEHPK3PXP",
    algorithm: "sha1", length: 6, period: 30,
});

test("an unmapped issuer does not authorize either same-label suffix", () => {
    const matcher = createLoader()("src/shared/domain-matcher.ts");
    for (const host of ["acmesecure.test", "acmesecure.invalid", "login.acmesecure.test"]) {
        assert.equal(matcher.matchCodesToDomain([code("AcmeSecure")], host).length, 0);
    }
});

test("full-domain issuers authorize only that domain and its subdomains", () => {
    const matcher = createLoader()("src/shared/domain-matcher.ts");
    const codes = [code("acmesecure.test")];
    for (const host of ["acmesecure.test", "login.acmesecure.test"]) {
        assert.equal(matcher.matchCodesToDomain(codes, host).length, 1);
    }
    for (const host of ["acmesecure.invalid", "acmesecure.test.evil.invalid", "evilacmesecure.test"]) {
        assert.equal(matcher.matchCodesToDomain(codes, host).length, 0);
    }
});

test("private suffix tenants do not inherit another tenant's issuer", () => {
    const matcher = createLoader()("src/shared/domain-matcher.ts");
    assert.equal(matcher.matchCodesToDomain([code("trusted.github.io")], "attacker.github.io").length, 0);
    assert.equal(matcher.matchCodesToDomain([code("github.io")], "attacker.github.io").length, 1);
    // Explicitly authorizing an entire parent is different from inferring one.
});

test("known mappings retain boundary checks and reject phishing suffixes", () => {
    const matcher = createLoader()("src/shared/domain-matcher.ts");
    const codes = [code("GitHub")];
    assert.equal(matcher.matchCodesToDomain(codes, "github.com").length, 1);
    assert.equal(matcher.matchCodesToDomain(codes, "login.github.com").length, 1);
    for (const host of ["github.test", "github.com.evil.test", "attacker.github.io"]) {
        assert.equal(matcher.matchCodesToDomain(codes, host).length, 0);
    }
});

test("custom mappings explicitly authorize an unknown issuer", () => {
    const matcher = createLoader()("src/shared/domain-matcher.ts");
    matcher.setCustomMappings([{ domain: "https://login.acme.test/path", issuer: "AcmeSecure", createdAt: 0 }]);
    const codes = [code("AcmeSecure")];
    assert.equal(matcher.matchCodesToDomain(codes, "login.acme.test").length, 1);
    assert.equal(matcher.matchCodesToDomain(codes, "sub.login.acme.test").length, 1);
    assert.equal(matcher.matchCodesToDomain(codes, "login.acme.test.evil.invalid").length, 0);
    assert.equal(matcher.matchCodesToDomain(codes, "acmesecure.test").length, 0);
});

test("new and legacy installs require explicit automatic-fill opt-in", async () => {
    for (const stored of [undefined, { autofillEnabled: true }]) {
        const load = createLoader({ "@shared/browser": { browser: {
            storage: { local: { get: async () => ({ settings: stored }) } },
        } } });
        const settings = await load("src/background/storage.ts").settingsStorage.getSettings();
        assert.equal(settings.autoFillSingleMatch, false);
        assert.equal(settings.autoSubmit, false);
    }
});

test("existing explicit preferences are preserved", async () => {
    const load = createLoader({ "@shared/browser": { browser: {
        storage: { local: { get: async () => ({ settings: { autoFillSingleMatch: true, autoSubmit: true } }) } },
    } } });
    const settings = await load("src/background/storage.ts").settingsStorage.getSettings();
    assert.equal(settings.autoFillSingleMatch, true);
    assert.equal(settings.autoSubmit, true);
});

test("automatic filling requires HTTPS and explicit opt-in", () => {
    const { canAutomaticallyFill } = createLoader()("src/shared/autofill-policy.ts");
    assert.equal(canAutomaticallyFill("https://acme.test", true), true);
    assert.equal(canAutomaticallyFill("https://acme.test"), false);
    for (const url of ["http://acme.test", "file:///fixture.html", "about:blank", "not a URL"]) {
        assert.equal(canAutomaticallyFill(url, true), false);
    }
});

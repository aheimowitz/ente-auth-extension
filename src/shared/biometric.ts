/**
 * Biometric unlock (issue #86) through WebAuthn on the device's own
 * authenticator: Windows Hello, Touch ID and the like. The PRF extension makes
 * the authenticator return a secret for a given input after it verifies the
 * user; the background script uses that secret to wrap the master key.
 *
 * These calls need a page (not the service worker) that keeps focus while the
 * system prompt is up. The toolbar popup closes when the prompt takes focus,
 * so callers there open a separate window first (see isInToolbarPopup).
 */
import { browser } from "./browser";
import type { BiometricConfig } from "./types";

const TIMEOUT_MS = 60_000;

/** PRF inputs and outputs, which older DOM typings may not know about */
interface PrfExtensionResults {
    prf?: {
        enabled?: boolean;
        results?: { first?: ArrayBuffer | ArrayBufferView };
    };
}

const toB64 = (bytes: ArrayBuffer | ArrayBufferView): string => {
    const view =
        bytes instanceof ArrayBuffer
            ? new Uint8Array(bytes)
            : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let binary = "";
    for (const b of view) binary += String.fromCharCode(b);
    return btoa(binary);
};

const fromB64 = (b64: string): Uint8Array<ArrayBuffer> => {
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
    return out;
};

const randomBytes = (n: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(n));

/** What to call the device's authenticator in the UI */
export const biometricLabel = (): string => {
    const platform =
        (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
        navigator.platform ??
        "";
    if (/win/i.test(platform)) return "Windows Hello";
    if (/mac/i.test(platform)) return "Touch ID";
    return "biometrics";
};

/**
 * Whether this browser and device can offer biometric unlock. It can still
 * fail at setup if the authenticator doesn't support PRF; that is only known
 * once a credential exists.
 */
export const isBiometricAvailable = async (): Promise<boolean> => {
    if (typeof PublicKeyCredential === "undefined" || !navigator.credentials) return false;
    try {
        const getCapabilities = (
            PublicKeyCredential as unknown as {
                getClientCapabilities?: () => Promise<Record<string, boolean | undefined>>;
            }
        ).getClientCapabilities;
        if (getCapabilities) {
            const caps = await getCapabilities.call(PublicKeyCredential);
            // Only trust an explicit "no": a missing entry may just be an older browser
            if (caps["extension:prf"] === false || caps.userVerifyingPlatformAuthenticator === false) {
                return false;
            }
        }
        return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    } catch {
        return false;
    }
};

/**
 * True when this page is the toolbar popup, which closes as soon as a system
 * prompt such as Windows Hello takes focus.
 */
export const isInToolbarPopup = (): boolean => {
    try {
        return browser.extension.getViews({ type: "popup" }).includes(window);
    } catch {
        return false;
    }
};

/** Turn a WebAuthn failure into something to show the user */
export const describeBiometricError = (e: unknown): string => {
    const label = biometricLabel();
    if (e instanceof DOMException) {
        switch (e.name) {
            case "NotAllowedError":
                return `${label} was cancelled or timed out.`;
            case "InvalidStateError":
                return `${label} is already set up for Duckey on this device.`;
            case "SecurityError":
            case "NotSupportedError":
                return `This browser can't use ${label} for Duckey.`;
        }
    }
    return e instanceof Error ? e.message : `${label} failed.`;
};

/** Ask the authenticator for the PRF output for this credential and input */
const evaluatePrf = async (credentialId: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>): Promise<string> => {
    const credential = (await navigator.credentials.get({
        publicKey: {
            challenge: randomBytes(32),
            allowCredentials: [{ type: "public-key", id: credentialId, transports: ["internal"] }],
            userVerification: "required",
            timeout: TIMEOUT_MS,
            extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
        },
    })) as PublicKeyCredential | null;
    if (!credential) throw new Error(`${biometricLabel()} returned nothing.`);

    const first = (credential.getClientExtensionResults() as PrfExtensionResults).prf?.results?.first;
    if (!first) {
        throw new Error(`${biometricLabel()} on this device can't be used to unlock Duckey.`);
    }
    return toB64(first);
};

/**
 * Create a platform credential with PRF and get its first output. Usually
 * shows the system prompt twice: once to create, once to read the PRF output,
 * unless the authenticator returns it at creation.
 */
export const createBiometricCredential = async (
    accountName: string
): Promise<BiometricConfig & { prfOutput: string }> => {
    const salt = randomBytes(32);
    const credential = (await navigator.credentials.create({
        publicKey: {
            rp: { name: "Duckey" },
            user: {
                id: randomBytes(16),
                name: accountName || "Duckey",
                displayName: accountName ? `Duckey (${accountName})` : "Duckey",
            },
            challenge: randomBytes(32),
            pubKeyCredParams: [
                { type: "public-key", alg: -7 }, // ES256
                { type: "public-key", alg: -257 }, // RS256, which Windows Hello may need
            ],
            authenticatorSelection: {
                authenticatorAttachment: "platform",
                userVerification: "required",
                residentKey: "discouraged",
                requireResidentKey: false,
            },
            attestation: "none",
            timeout: TIMEOUT_MS,
            extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
        },
    })) as PublicKeyCredential | null;
    if (!credential) throw new Error(`${biometricLabel()} returned nothing.`);

    const prf = (credential.getClientExtensionResults() as PrfExtensionResults).prf;
    if (!prf || prf.enabled === false) {
        throw new Error(`${biometricLabel()} on this device can't be used to unlock Duckey.`);
    }

    const credentialId = new Uint8Array(credential.rawId);
    const prfOutput = prf.results?.first ? toB64(prf.results.first) : await evaluatePrf(credentialId, salt);
    return { credentialId: toB64(credentialId), prfSalt: toB64(salt), prfOutput };
};

/** Verify the user and get the PRF output that unwraps the master key */
export const getBiometricPrfOutput = async (config: BiometricConfig): Promise<string> =>
    evaluatePrf(fromB64(config.credentialId), fromB64(config.prfSalt));

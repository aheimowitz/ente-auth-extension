/**
 * Authentication management for the extension.
 */
import { deriveKey, decryptBoxBytes, decryptBox, encryptBox, generateSalt, fromB64, toB64, stringToB64, b64ToString } from "@shared/crypto";
import { clearPopupState } from "@shared/popup-draft";
import type { AuthState, KeyAttributes } from "@shared/types";
import { authStorage, clearAccountData, codesStorage, pinStorage } from "./storage";
import { commitVaultWrite, isCurrentVaultSession, transitionVaultSession, vaultGeneration } from "./vault-session";

// Argon2id interactive parameters — fast enough for UX, slow enough for brute-force cost
const PIN_OPS_LIMIT = 2; // crypto_pwhash_OPSLIMIT_INTERACTIVE
const PIN_MEM_LIMIT = 67108864; // crypto_pwhash_MEMLIMIT_INTERACTIVE (64 MB)

/**
 * Get the current authentication state.
 */
export const getAuthState = async (): Promise<AuthState> => {
    const generation = vaultGeneration();
    if (!isCurrentVaultSession(generation)) return { isLoggedIn: false, isUnlocked: false, hasPIN: false };
    const [token, masterKey, email, hasPINValue, isLockOnRestart, isPinReady] = await Promise.all([
        authStorage.getToken(),
        authStorage.getMasterKey(),
        authStorage.getEmail(),
        pinStorage.hasPIN(),
        pinStorage.isLockOnRestart(),
        pinStorage.isPinReady(),
    ]);

    const pinRequiresPassword = hasPINValue && isLockOnRestart && !isPinReady;

    const current = isCurrentVaultSession(generation);
    return {
        isLoggedIn: current && !!token,
        isUnlocked: current && !!masterKey,
        email,
        hasPIN: hasPINValue,
        pinRequiresPassword,
        pinLockOnRestart: isLockOnRestart,
    };
};

/**
 * Store login credentials and key attributes.
 */
export const login = async (
    token: string,
    keyAttributes: KeyAttributes,
    email: string,
    masterKey?: string
): Promise<void> => {
    await transitionVaultSession(async () => {
        await clearAccountData();
        await authStorage.setToken(token);
        await authStorage.setKeyAttributes(keyAttributes);
        await authStorage.setEmail(email);
        if (masterKey) await authStorage.setMasterKey(masterKey);
    });
};

/**
 * Unlock the vault by deriving the master key from the password.
 */
export const unlock = async (password: string): Promise<boolean> => {
    const generation = vaultGeneration();
    const keyAttributes = await authStorage.getKeyAttributes();
    if (!keyAttributes) {
        throw new Error("No key attributes found. Please log in first.");
    }

    try {
        // Derive KEK (Key Encryption Key) from password
        const kek = await deriveKey(
            password,
            keyAttributes.kekSalt,
            keyAttributes.opsLimit,
            keyAttributes.memLimit
        );

        // Decrypt the master key using KEK
        const masterKeyBytes = await decryptBoxBytes(
            {
                encryptedData: keyAttributes.encryptedKey,
                nonce: keyAttributes.keyDecryptionNonce,
            },
            kek
        );

        const masterKey = await toB64(masterKeyBytes);

        // Verify by checking against the hash (optional, depends on backend)
        // For now, we assume successful decryption means correct password

        return await commitVaultWrite(generation, async () => {
            await authStorage.setMasterKey(masterKey);
            await pinStorage.resetFailedAttempts();
            if (await pinStorage.isLockOnRestart()) {
                await restoreSessionPin(masterKey);
            }
        });
    } catch (e) {
        console.error("Failed to unlock:", e);
        return false;
    }
};

/**
 * Restore in-memory session PIN using masterKey when lockOnRestart is active.
 */
export const restoreSessionPin = async (masterKey: string): Promise<void> => {
    try {
        const wrapped = await pinStorage.getWrappedPin();
        if (!wrapped) return;

        const pinB64 = await decryptBox(
            { encryptedData: wrapped.encryptedData, nonce: wrapped.nonce },
            masterKey
        );
        const pin = await b64ToString(pinB64);
        const pinKey = await deriveKey(pin, wrapped.salt, PIN_OPS_LIMIT, PIN_MEM_LIMIT);
        const { encryptedData, nonce } = await encryptBox(masterKey, pinKey);
        await pinStorage.setSessionPin(encryptedData, nonce, wrapped.salt);
    } catch (e) {
        console.warn("Failed to restore session PIN:", e);
    }
};

/**
 * Lock the vault (clear session data but keep credentials).
 */
export const lock = async (): Promise<void> => {
    await transitionVaultSession(async () => {
        await authStorage.clearMasterKey();
        await codesStorage.clearCodes();
        await clearPopupState();
    });
};

/**
 * Log out (clear all account data, keeping device settings).
 */
export const logout = async (): Promise<void> => {
    await transitionVaultSession(clearAccountData);
};

/**
 * Check if the user is logged in.
 */
export const isLoggedIn = async (): Promise<boolean> => {
    const token = await authStorage.getToken();
    return !!token;
};

/**
 * Check if the vault is unlocked.
 */
export const isUnlocked = async (): Promise<boolean> => {
    const masterKey = await authStorage.getMasterKey();
    return !!masterKey;
};

/**
 * Get the auth token.
 */
export const getToken = async (): Promise<string | undefined> => {
    return authStorage.getToken();
};

/**
 * Get the master key.
 */
export const getMasterKey = async (): Promise<string | undefined> => {
    return authStorage.getMasterKey();
};

export const MAX_PIN_ATTEMPTS = 5;

/**
 * Set a PIN for quick unlock. The vault must be unlocked first.
 * If lockOnRestart is true, master key is only encrypted into session storage (RAM),
 * while on disk the PIN is wrapped with masterKey so master password is required after restart.
 */
export const setPin = async (pin: string, lockOnRestart: boolean = false): Promise<void> => {
    const generation = vaultGeneration();
    const masterKey = await authStorage.getMasterKey();
    if (!masterKey) throw new Error("Vault must be unlocked to set a PIN");

    const salt = await generateSalt();
    const pinKey = await deriveKey(pin, salt, PIN_OPS_LIMIT, PIN_MEM_LIMIT);
    const { encryptedData, nonce } = await encryptBox(masterKey, pinKey);

    const wrappedPin = await encryptBox(await stringToB64(pin), masterKey);

    const committed = await commitVaultWrite(generation, async () => {
        await pinStorage.setPinData(encryptedData, nonce, salt, lockOnRestart, wrappedPin);
        await authStorage.setMasterKey(masterKey);
    });
    if (!committed) throw new Error("Vault state changed. Please try again.");
};

/**
 * Toggle the require-password-on-restart setting without changing the PIN.
 */
export const setPinLockOnRestart = async (lockOnRestart: boolean): Promise<void> => {
    const generation = vaultGeneration();
    const masterKey = await authStorage.getMasterKey();
    if (!masterKey) throw new Error("Vault must be unlocked");

    const hasPin = await pinStorage.hasPIN();
    if (!hasPin) throw new Error("No PIN configured");

    if (lockOnRestart) {
        const wrapped = await pinStorage.getWrappedPin();
        if (!wrapped) {
            throw new Error("Please re-enter your PIN to enable this setting");
        }
    }

    const committed = await commitVaultWrite(generation, async () => {
        await pinStorage.setLockOnRestart(lockOnRestart);
        await authStorage.setMasterKey(masterKey);
    });
    if (!committed) throw new Error("Vault state changed. Please try again.");
};

/**
 * Remove the PIN. The vault remains unlocked; only the stored PIN data is cleared.
 */
export const removePin = async (): Promise<void> => {
    const generation = vaultGeneration();
    const committed = await commitVaultWrite(generation, async () => {
        await pinStorage.clearPinData();
        const masterKey = await authStorage.getMasterKey();
        if (masterKey) await authStorage.setMasterKey(masterKey);
    });
    if (!committed) throw new Error("Vault state changed. Please try again.");
};

// Serialize PIN unlock attempts so concurrent calls cannot bypass the failed-attempt check
// while Argon2id derivation is in flight.
let pinUnlockQueue: Promise<unknown> = Promise.resolve();

/**
 * Unlock the vault using the PIN with rate-limiting and automatic lockout.
 */
export const unlockWithPin = (
    pin: string
): Promise<{ success: boolean; error?: string; lockedOut?: boolean }> => {
    const generation = vaultGeneration();
    const next = pinUnlockQueue.then(() => unlockWithPinInternal(pin, generation));
    pinUnlockQueue = next.catch(() => {});
    return next;
};

const unlockWithPinInternal = async (
    pin: string,
    generation: number
): Promise<{ success: boolean; error?: string; lockedOut?: boolean }> => {
    const cancelled = { success: false, error: "Vault state changed. Please try again." };
    if (!isCurrentVaultSession(generation)) return cancelled;
    const pinData = await pinStorage.getPinData();
    if (!isCurrentVaultSession(generation)) return cancelled;
    if (!pinData) return { success: false, error: "No PIN configured" };

    const failed = await pinStorage.getFailedAttempts();
    if (!isCurrentVaultSession(generation)) return cancelled;
    if (failed >= MAX_PIN_ATTEMPTS) {
        await commitVaultWrite(generation, () => pinStorage.clearPinData());
        return { success: false, error: "Too many incorrect attempts. Please unlock with your password.", lockedOut: true };
    }

    try {
        const pinKey = await deriveKey(pin, pinData.salt, PIN_OPS_LIMIT, PIN_MEM_LIMIT);
        const masterKey = await decryptBox(
            { encryptedData: pinData.encryptedData, nonce: pinData.nonce },
            pinKey
        );
        const committed = await commitVaultWrite(generation, async () => {
            await authStorage.setMasterKey(masterKey);
            await pinStorage.resetFailedAttempts();
        });
        return committed ? { success: true } : cancelled;
    } catch {
        let result: { success: boolean; error?: string; lockedOut?: boolean } = cancelled;
        const committed = await commitVaultWrite(generation, async () => {
            const nextAttempts = await pinStorage.incrementFailedAttempts();
            const remaining = MAX_PIN_ATTEMPTS - nextAttempts;
            if (remaining <= 0) {
                await pinStorage.clearPinData();
                await pinStorage.resetFailedAttempts();
                result = {
                    success: false,
                    error: "Too many incorrect attempts. PIN disabled. Please unlock with your password.",
                    lockedOut: true,
                };
            } else {
                result = { success: false, error: `Incorrect PIN (${remaining} attempt${remaining > 1 ? "s" : ""} remaining)` };
            }
        });
        return committed ? result : cancelled;
    }
};

/**
 * Check whether a PIN is configured.
 */
export const hasPIN = async (): Promise<boolean> => {
    return pinStorage.hasPIN();
};

/**
 * Authentication management for the extension.
 */
import { deriveBiometricKey, deriveKey, decryptBoxBytes, decryptBox, encryptBox, generateSalt, fromB64, toB64, stringToB64, b64ToString } from "@shared/crypto";
import { clearPopupState } from "@shared/popup-draft";
import type { AuthState, KeyAttributes } from "@shared/types";
import { authStorage, biometricStorage, clearAccountData, codesStorage, pinStorage } from "./storage";

// Argon2id interactive parameters — fast enough for UX, slow enough for brute-force cost
const PIN_OPS_LIMIT = 2; // crypto_pwhash_OPSLIMIT_INTERACTIVE
const PIN_MEM_LIMIT = 67108864; // crypto_pwhash_MEMLIMIT_INTERACTIVE (64 MB)

/**
 * Get the current authentication state.
 */
export const getAuthState = async (): Promise<AuthState> => {
    const [token, masterKey, email, hasPINValue, isLockOnRestart, isPinReady, biometric] = await Promise.all([
        authStorage.getToken(),
        authStorage.getMasterKey(),
        authStorage.getEmail(),
        pinStorage.hasPIN(),
        pinStorage.isLockOnRestart(),
        pinStorage.isPinReady(),
        biometricStorage.get(),
    ]);

    const pinRequiresPassword = hasPINValue && isLockOnRestart && !isPinReady;

    return {
        isLoggedIn: !!token,
        isUnlocked: !!masterKey,
        email,
        hasPIN: hasPINValue,
        pinRequiresPassword,
        pinLockOnRestart: isLockOnRestart,
        biometric: biometric
            ? { credentialId: biometric.credentialId, prfSalt: biometric.prfSalt }
            : undefined,
    };
};

/**
 * Store login credentials and key attributes.
 */
export const login = async (
    token: string,
    keyAttributes: KeyAttributes,
    email: string
): Promise<void> => {
    await authStorage.setToken(token);
    await authStorage.setKeyAttributes(keyAttributes);
    await authStorage.setEmail(email);
};

/**
 * Unlock the vault by deriving the master key from the password.
 */
export const unlock = async (password: string): Promise<boolean> => {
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

        await authStorage.setMasterKey(masterKey);
        await pinStorage.resetFailedAttempts();

        // If PIN is configured with lockOnRestart, restore the in-memory session PIN
        if (await pinStorage.isLockOnRestart()) {
            await restoreSessionPin(masterKey);
        }

        return true;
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
    await authStorage.clearMasterKey();
    await codesStorage.clearCodes();
    await clearPopupState();
};

/**
 * Log out (clear all account data, keeping device settings).
 */
export const logout = async (): Promise<void> => {
    await clearAccountData();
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
    const masterKey = await authStorage.getMasterKey();
    if (!masterKey) throw new Error("Vault must be unlocked to set a PIN");

    const salt = await generateSalt();
    const pinKey = await deriveKey(pin, salt, PIN_OPS_LIMIT, PIN_MEM_LIMIT);
    const { encryptedData, nonce } = await encryptBox(masterKey, pinKey);

    const wrappedPin = await encryptBox(await stringToB64(pin), masterKey);

    if (lockOnRestart) {
        await pinStorage.setPinData(encryptedData, nonce, salt, true, wrappedPin);
    } else {
        await pinStorage.setPinData(encryptedData, nonce, salt, false, wrappedPin);
    }
    await authStorage.setMasterKey(masterKey);
};

/**
 * Toggle the require-password-on-restart setting without changing the PIN.
 */
export const setPinLockOnRestart = async (lockOnRestart: boolean): Promise<void> => {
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

    await pinStorage.setLockOnRestart(lockOnRestart);
    await authStorage.setMasterKey(masterKey);
};

/**
 * Remove the PIN. The vault remains unlocked; only the stored PIN data is cleared.
 */
export const removePin = async (): Promise<void> => {
    await pinStorage.clearPinData();
    const masterKey = await authStorage.getMasterKey();
    if (masterKey) {
        await authStorage.setMasterKey(masterKey);
    }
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
    const next = pinUnlockQueue.then(() => unlockWithPinInternal(pin));
    pinUnlockQueue = next.catch(() => {});
    return next;
};

const unlockWithPinInternal = async (
    pin: string
): Promise<{ success: boolean; error?: string; lockedOut?: boolean }> => {
    const pinData = await pinStorage.getPinData();
    if (!pinData) return { success: false, error: "No PIN configured" };

    const failed = await pinStorage.getFailedAttempts();
    if (failed >= MAX_PIN_ATTEMPTS) {
        await pinStorage.clearPinData();
        return {
            success: false,
            error: "Too many incorrect attempts. PIN disabled. Please unlock with your password.",
            lockedOut: true,
        };
    }

    try {
        const pinKey = await deriveKey(pin, pinData.salt, PIN_OPS_LIMIT, PIN_MEM_LIMIT);
        const masterKey = await decryptBox(
            { encryptedData: pinData.encryptedData, nonce: pinData.nonce },
            pinKey
        );
        await authStorage.setMasterKey(masterKey);
        await pinStorage.resetFailedAttempts();
        return { success: true };
    } catch {
        const nextAttempts = await pinStorage.incrementFailedAttempts();
        const remaining = MAX_PIN_ATTEMPTS - nextAttempts;
        if (remaining <= 0) {
            await pinStorage.clearPinData();
            await pinStorage.resetFailedAttempts();
            return {
                success: false,
                error: "Too many incorrect attempts. PIN disabled. Please unlock with your password.",
                lockedOut: true,
            };
        }
        return {
            success: false,
            error: `Incorrect PIN (${remaining} attempt${remaining > 1 ? "s" : ""} remaining)`,
        };
    }
};

/**
 * Check whether a PIN is configured.
 */
export const hasPIN = async (): Promise<boolean> => {
    return pinStorage.hasPIN();
};

/**
 * Turn on biometric unlock: wrap the master key with a key derived from the
 * platform authenticator's PRF output. The vault must be unlocked.
 */
export const enableBiometric = async (
    credentialId: string,
    prfSalt: string,
    prfOutput: string
): Promise<void> => {
    const masterKey = await authStorage.getMasterKey();
    if (!masterKey) throw new Error("Vault must be unlocked to turn on biometric unlock");

    const wrapKey = await deriveBiometricKey(prfOutput);
    const { encryptedData, nonce } = await encryptBox(masterKey, wrapKey);
    await biometricStorage.set({ credentialId, prfSalt, encryptedData, nonce });
};

/**
 * Turn off biometric unlock. The vault stays as it is.
 */
export const disableBiometric = async (): Promise<void> => {
    await biometricStorage.clear();
};

/**
 * Unlock the vault with the PRF output the platform authenticator returned.
 */
export const unlockWithBiometric = async (
    prfOutput: string
): Promise<{ success: boolean; error?: string }> => {
    const data = await biometricStorage.get();
    if (!data) return { success: false, error: "Biometric unlock is not turned on" };

    try {
        const wrapKey = await deriveBiometricKey(prfOutput);
        const masterKey = await decryptBox(
            { encryptedData: data.encryptedData, nonce: data.nonce },
            wrapKey
        );
        await authStorage.setMasterKey(masterKey);
        // A PIN set to need the master password after restart stays unusable:
        // only a password unlock brings it back, as that setting promises
        return { success: true };
    } catch {
        return { success: false, error: "Biometric unlock failed. Please unlock with your password." };
    }
};

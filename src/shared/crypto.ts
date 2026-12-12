/**
 * Crypto utilities adapted from packages/base/crypto/libsodium.ts.
 * Direct libsodium-wrappers-sumo usage without web worker.
 */
import sodium from "libsodium-wrappers-sumo";
import type { EncryptedBlob, EncryptedBox } from "./types";

type BytesOrB64 = Uint8Array | string;

/**
 * Convert bytes to a base64 string.
 */
export const toB64 = async (input: Uint8Array): Promise<string> => {
    await sodium.ready;
    return sodium.to_base64(input, sodium.base64_variants.ORIGINAL);
};

/**
 * Convert bytes to a URL-safe base64 string.
 */
export const toB64URLSafe = async (input: Uint8Array): Promise<string> => {
    await sodium.ready;
    return sodium.to_base64(input, sodium.base64_variants.URLSAFE);
};

/**
 * Convert a base64 string to bytes.
 */
export const fromB64 = async (input: string): Promise<Uint8Array> => {
    await sodium.ready;
    return sodium.from_base64(input, sodium.base64_variants.ORIGINAL);
};

/**
 * Convert a UTF-8 string to base64.
 */
export const stringToB64 = async (input: string): Promise<string> => {
    return toB64(new TextEncoder().encode(input));
};

/**
 * Convert base64 back to a UTF-8 string.
 */
export const b64ToString = async (b64: string): Promise<string> => {
    return new TextDecoder().decode(await fromB64(b64));
};

/**
 * Convert BytesOrB64 to bytes.
 */
const bytes = async (bob: BytesOrB64): Promise<Uint8Array> =>
    typeof bob === "string" ? fromB64(bob) : bob;

/**
 * Decrypt data encrypted with secretbox (Box encryption).
 */
export const decryptBoxBytes = async (
    { encryptedData, nonce }: EncryptedBox,
    key: BytesOrB64
): Promise<Uint8Array> => {
    await sodium.ready;
    return sodium.crypto_secretbox_open_easy(
        await bytes(encryptedData),
        await bytes(nonce),
        await bytes(key)
    );
};

/**
 * Decrypt box and return as base64 string.
 */
export const decryptBox = async (
    box: EncryptedBox,
    key: BytesOrB64
): Promise<string> => toB64(await decryptBoxBytes(box, key));

/**
 * Decrypt data encrypted with secretstream (Blob encryption).
 */
export const decryptBlobBytes = async (
    { encryptedData, decryptionHeader }: EncryptedBlob,
    key: BytesOrB64
): Promise<Uint8Array> => {
    await sodium.ready;
    const pullState = sodium.crypto_secretstream_xchacha20poly1305_init_pull(
        await bytes(decryptionHeader),
        await bytes(key)
    );
    const pullResult = sodium.crypto_secretstream_xchacha20poly1305_pull(
        pullState,
        await bytes(encryptedData),
        null
    );
    return pullResult.message;
};

/**
 * Decrypt blob encrypted JSON metadata.
 */
export const decryptMetadataJSON = async (
    blob: EncryptedBlob,
    key: BytesOrB64
): Promise<unknown> =>
    JSON.parse(
        new TextDecoder().decode(await decryptBlobBytes(blob, key))
    ) as unknown;

/**
 * Derive a key using Argon2id.
 */
export const deriveKey = async (
    passphrase: string,
    salt: string,
    opsLimit: number,
    memLimit: number
): Promise<string> => {
    await sodium.ready;
    return await toB64(
        sodium.crypto_pwhash(
            sodium.crypto_secretbox_KEYBYTES,
            sodium.from_string(passphrase),
            await fromB64(salt),
            opsLimit,
            memLimit,
            sodium.crypto_pwhash_ALG_ARGON2ID13
        )
    );
};

/**
 * Generate a random encryption key.
 */
export const generateKey = async (): Promise<string> => {
    await sodium.ready;
    return toB64(sodium.crypto_secretbox_keygen());
};

/**
 * Generate a random KDF salt.
 */
export const generateSalt = async (): Promise<string> => {
    await sodium.ready;
    return toB64(sodium.randombytes_buf(sodium.crypto_pwhash_SALTBYTES));
};

/**
 * Encrypt data using secretbox.
 */
export const encryptBox = async (
    data: BytesOrB64,
    key: BytesOrB64
): Promise<EncryptedBox> => {
    await sodium.ready;
    const nonce = sodium.randombytes_buf(sodium.crypto_secretbox_NONCEBYTES);
    const encryptedData = sodium.crypto_secretbox_easy(
        await bytes(data),
        nonce,
        await bytes(key)
    );
    return {
        encryptedData: await toB64(encryptedData),
        nonce: await toB64(nonce),
    };
};

/**
 * Hash a string using SHA256.
 */
export const hashString = async (input: string): Promise<string> => {
    await sodium.ready;
    return await toB64(sodium.crypto_hash(sodium.from_string(input)));
};

/**
 * Derive a subkey from a key.
 */
export const deriveSubKeyBytes = async (
    key: BytesOrB64,
    subKeyLength: number,
    subKeyID: number,
    context: string
): Promise<Uint8Array> => {
    await sodium.ready;
    return sodium.crypto_kdf_derive_from_key(
        subKeyLength,
        subKeyID,
        context,
        await bytes(key)
    );
};

/**
 * Box seal open (asymmetric decryption).
 */
export const boxSealOpenBytes = async (
    encryptedData: string,
    keyPair: { publicKey: string; privateKey: string }
): Promise<Uint8Array> => {
    await sodium.ready;
    return sodium.crypto_box_seal_open(
        await fromB64(encryptedData),
        await fromB64(keyPair.publicKey),
        await fromB64(keyPair.privateKey)
    );
};

/**
 * Encrypt data using secretstream (Blob encryption).
 * Inverse of decryptBlobBytes.
 */
export const encryptBlobBytes = async (
    data: BytesOrB64,
    key: BytesOrB64
): Promise<{ encryptedData: string; decryptionHeader: string }> => {
    await sodium.ready;
    const keyBytes = await bytes(key);
    const dataBytes = await bytes(data);

    const { state, header } =
        sodium.crypto_secretstream_xchacha20poly1305_init_push(keyBytes);

    const encryptedData = sodium.crypto_secretstream_xchacha20poly1305_push(
        state,
        dataBytes,
        null,
        sodium.crypto_secretstream_xchacha20poly1305_TAG_FINAL
    );

    return {
        encryptedData: await toB64(encryptedData),
        decryptionHeader: await toB64(header),
    };
};

/**
 * Encrypt JSON metadata as a blob.
 * Inverse of decryptMetadataJSON.
 */
export const encryptMetadataJSON = async (
    data: unknown,
    key: BytesOrB64
): Promise<{ encryptedData: string; decryptionHeader: string }> => {
    const jsonString = JSON.stringify(data);
    const jsonBytes = new TextEncoder().encode(jsonString);
    return encryptBlobBytes(jsonBytes, key);
};

/**
 * Turn a WebAuthn PRF output into the key that wraps the master key for
 * biometric unlock. The PRF output is a uniformly random 32-byte secret, so it
 * serves as a KDF key; the context keeps this subkey apart from any other use.
 */
export const deriveBiometricKey = async (prfOutput: BytesOrB64): Promise<string> => {
    await sodium.ready;
    const prf = await bytes(prfOutput);
    if (prf.length !== 32) throw new Error("Unexpected biometric key length");
    return toB64(
        sodium.crypto_kdf_derive_from_key(sodium.crypto_secretbox_KEYBYTES, 1, "biounlck", prf)
    );
};

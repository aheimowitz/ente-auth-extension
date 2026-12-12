/**
 * Revokes asynchronous work when the vault locks, logs out or changes account.
 * Only short storage commits belong on this queue, never network requests/KDFs.
 */
let generation = 0;
let transitions = 0;
let writes: Promise<unknown> = Promise.resolve();

export const vaultGeneration = (): number => generation;

export const isCurrentVaultSession = (expected: number): boolean =>
    expected === generation && transitions === 0;

const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = writes.then(operation);
    writes = next.catch(() => {});
    return next;
};

/** A clear waits for already-started writes; later stale writes are skipped. */
export const commitVaultWrite = (
    expected: number,
    operation: () => Promise<void>
): Promise<boolean> =>
    serialize(async () => {
        if (!isCurrentVaultSession(expected)) return false;
        await operation();
        return isCurrentVaultSession(expected);
    });

/** Invalidate synchronously, before the first storage operation can yield. */
export const transitionVaultSession = (operation: () => Promise<void>): Promise<void> => {
    generation++;
    transitions++;
    return serialize(operation).finally(() => {
        transitions--;
    });
};

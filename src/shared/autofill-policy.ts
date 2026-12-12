/** Automatic code release is opt-in and limited to secure web pages. */
export const canAutomaticallyFill = (url: string, enabled = false): boolean => {
    if (!enabled) return false;
    try {
        return new URL(url).protocol === "https:";
    } catch {
        return false;
    }
};

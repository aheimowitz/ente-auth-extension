/**
 * Extension popup main application component.
 */
import React, { useEffect, useState, useRef, useCallback } from "react";
import { browser, getCurrentTab, sendMessage, openOptionsPage } from "@shared/browser";
import { searchCodes } from "@shared/domain-matcher";
import { generateOTPs } from "@shared/otp";
import { useTheme } from "@shared/useTheme";
import {
    clearPopupDraft,
    getPopupDraft,
    getPopupListState,
    setPopupDraft,
    setPopupListState,
} from "@shared/popup-draft";
import {
    biometricLabel,
    describeBiometricError,
    getBiometricPrfOutput,
    isBiometricAvailable,
    isInToolbarPopup,
} from "@shared/biometric";
import type { AuthState, BiometricConfig, Code, CodeFormData, DomainMatch, ParsedQRCode } from "@shared/types";
import { CodeCard } from "./CodeCard";
import { CodeForm } from "./CodeForm";

/**
 * Read codes directly from storage without going through the service worker.
 * This provides instant loading when the popup opens.
 */
const getCachedCodesFromStorage = async (): Promise<{
    codes: Code[];
    timeOffset: number;
} | null> => {
    try {
        // Try session storage first (Chrome MV3)
        if (browser.storage.session) {
            const result = await browser.storage.session.get(["codesCache", "timeOffset"]);
            if (result.codesCache && Array.isArray(result.codesCache)) {
                const offset = typeof result.timeOffset === "number" ? result.timeOffset : 0;
                return {
                    codes: result.codesCache as Code[],
                    timeOffset: offset,
                };
            }
        } else {
            // Fallback for Firefox MV2 (session data stored with prefix in local)
            const result = await browser.storage.local.get(["session_codesCache", "session_timeOffset"]);
            if (result.session_codesCache && Array.isArray(result.session_codesCache)) {
                const offset = typeof result.session_timeOffset === "number" ? result.session_timeOffset : 0;
                return {
                    codes: result.session_codesCache as Code[],
                    timeOffset: offset,
                };
            }
        }
    } catch (e) {
        console.error("Failed to read cached codes from storage:", e);
    }
    return null;
};

type View = "loading" | "login" | "unlock" | "codes" | "add" | "edit";

// Set when the popup is opened in its own window via the pop-out button
const isPoppedOut = new URLSearchParams(window.location.search).has("popout");
// Set when the toolbar popup opened this window to run biometric unlock, which
// the toolbar popup can't do itself: it closes when the system prompt takes focus
const startBiometricUnlock = new URLSearchParams(window.location.search).has("biometric");
if (isPoppedOut) document.documentElement.classList.add("popped-out");

// Domain matches at least this strong (exact, custom or built-in mapping,
// partial name) are suggested at the top; weaker fuzzy matches are not
const SITE_SUGGESTION_MIN_CONFIDENCE = 0.8;

/**
 * Hostname of the web page the popup was opened over, if any. A popped-out
 * window has no page under it.
 */
const getCurrentSiteHost = async (): Promise<string | null> => {
    if (isPoppedOut) return null;
    try {
        const url = (await getCurrentTab())?.url;
        if (!url) return null;
        const { protocol, hostname } = new URL(url);
        return protocol === "http:" || protocol === "https:" ? hostname : null;
    } catch {
        return null;
    }
};

const openPopOutWindow = async (biometric = false) => {
    await browser.windows.create({
        url: browser.runtime.getURL(`popup/index.html?popout=1${biometric ? "&biometric=1" : ""}`),
        type: "popup",
        width: 400,
        height: 600,
    });
    window.close();
};

export const App: React.FC = () => {
    // Initialize theme
    useTheme();

    const [view, setView] = useState<View>("loading");
    const [codes, setCodes] = useState<Code[]>([]);
    const [filteredCodes, setFilteredCodes] = useState<Code[]>([]);
    const [searchQuery, setSearchQuery] = useState("");
    const [showSearch, setShowSearch] = useState(false);
    const [showSortMenu, setShowSortMenu] = useState(false);
    const [sortOrder, setSortOrderState] = useState<"issuer" | "account" | "recent">("issuer");
    const setSortOrder = (order: "issuer" | "account" | "recent") => {
        setSortOrderState(order);
        sendMessage({ type: "SET_SETTINGS", settings: { sortOrder: order } });
    };
    const [timeOffset, setTimeOffset] = useState(0);
    // Site the popup was opened over, and its matching codes' confidence by id
    const [siteHost, setSiteHost] = useState<string | null>(null);
    const [siteMatches, setSiteMatches] = useState<Map<string, number>>(new Map());
    const [password, setPassword] = useState("");
    const [pin, setPin] = useState("");
    const [usePinUnlock, setUsePinUnlock] = useState(true);
    const [hasPIN, setHasPIN] = useState(false);
    const [pinRequiresPassword, setPinRequiresPassword] = useState(false);
    // Biometric unlock: set up for this account, and usable in this browser
    const [biometric, setBiometric] = useState<BiometricConfig | undefined>(undefined);
    const [biometricAvailable, setBiometricAvailable] = useState(false);
    const [biometricBusy, setBiometricBusy] = useState(false);
    const biometricAutoStarted = useRef(false);
    const [unlocking, setUnlocking] = useState(false);
    // What the unlock button says while busy: deriving the key, then fetching codes
    const [unlockStatus, setUnlockStatus] = useState("Unlocking...");
    const [error, setError] = useState<string | null>(null);
    const [syncing, setSyncing] = useState(false);
    const [loggingIn, setLoggingIn] = useState(false);
    const [otps, setOtps] = useState<Map<string, { otp: string; nextOtp: string }>>(new Map());
    const [showFabMenu, setShowFabMenu] = useState(false);
    const [editingCode, setEditingCode] = useState<Code | null>(null);
    const [deleteConfirm, setDeleteConfirm] = useState<Code | null>(null);
    const [formInitialData, setFormInitialData] = useState<Partial<Code> | undefined>(undefined);
    const [formDraft, setFormDraft] = useState<Partial<Code> | undefined>(undefined);
    const [scanError, setScanError] = useState<string | null>(null);
    const [selectedTag, setSelectedTag] = useState<string>("");
    const [allTags, setAllTags] = useState<string[]>([]);
    const [tagMenuOpen, setTagMenuOpen] = useState<string | null>(null);
    const [editingTagName, setEditingTagName] = useState<string | null>(null);
    const [editTagValue, setEditTagValue] = useState("");
    const [deleteTagConfirm, setDeleteTagConfirm] = useState<string | null>(null);
    const [recentlyPinnedId, setRecentlyPinnedId] = useState<string | null>(null);
    const [exitingPinId, setExitingPinId] = useState<string | null>(null);
    const [canScrollLeft, setCanScrollLeft] = useState(false);
    const [canScrollRight, setCanScrollRight] = useState(false);
    const tagFilterRef = useRef<HTMLDivElement>(null);

    // Check if tag filter bar can scroll
    const checkTagScroll = useCallback(() => {
        const el = tagFilterRef.current;
        if (!el) return;
        setCanScrollLeft(el.scrollLeft > 0);
        setCanScrollRight(el.scrollLeft < el.scrollWidth - el.clientWidth - 1);
    }, []);

    // Update scroll state when tags change
    useEffect(() => {
        checkTagScroll();
    }, [allTags, checkTagScroll]);

    // Scroll tag filter bar
    const scrollTags = (direction: "left" | "right") => {
        const el = tagFilterRef.current;
        if (!el) return;
        const scrollAmount = 100;
        el.scrollBy({
            left: direction === "left" ? -scrollAmount : scrollAmount,
            behavior: "smooth",
        });
    };

    // Check auth state on mount with retry logic for MV3 service worker wake-up
    // First tries to load cached codes for instant display, then verifies auth state
    useEffect(() => {
        const initializePopup = async (): Promise<void> => {
            // Load saved sort order from settings
            const settingsRes = await sendMessage<{
                success: boolean;
                data?: { sortOrder?: "issuer" | "account" | "recent" };
            }>({ type: "GET_SETTINGS" });
            if (settingsRes.success && settingsRes.data?.sortOrder) {
                setSortOrder(settingsRes.data.sortOrder);
            }

            // Restore the search/tag filter from before the popup was last closed
            const listState = await getPopupListState().catch(() => undefined);
            if (listState) {
                setSearchQuery(listState.searchQuery);
                setShowSearch(!!listState.searchQuery);
                setSelectedTag(listState.selectedTag);
            }
            listStateRestoredRef.current = true;

            // Step 1: Try to load cached codes immediately (no service worker needed)
            const cached = await getCachedCodesFromStorage();
            if (cached && cached.codes.length > 0) {
                // Show cached codes instantly while we verify auth in background
                setCodes(cached.codes);
                setFilteredCodes(cached.codes);
                setTimeOffset(cached.timeOffset);

                // Extract tags from cached codes
                const tags = new Set<string>();
                cached.codes.forEach((code) => {
                    code.codeDisplay?.tags?.forEach((tag) => tags.add(tag));
                });
                setAllTags(Array.from(tags).sort());

                setView("codes");
            }

            // Step 2: Verify auth state with service worker (may need to wake up)
            const checkAuth = async (retries = 3): Promise<void> => {
                try {
                    const response = await sendMessage<{
                        success: boolean;
                        data?: AuthState;
                        error?: string;
                    }>({ type: "GET_AUTH_STATE" });

                    if (!response.success || !response.data) {
                        if (retries > 0 && response.error) {
                            await new Promise(r => setTimeout(r, 100));
                            return checkAuth(retries - 1);
                        }
                        setView("login");
                        return;
                    }

                    const { isLoggedIn, isUnlocked, hasPIN: pinSet, pinRequiresPassword: reqPass } = response.data;
                    // Needed even when unlocked, so a later Lock offers PIN unlock
                    setHasPIN(!!pinSet);
                    setPinRequiresPassword(!!reqPass);
                    setUsePinUnlock(!!pinSet && !reqPass);
                    setBiometric(response.data.biometric);

                    if (!isLoggedIn) {
                        // Clear any cached codes we showed - user is logged out
                        setCodes([]);
                        setFilteredCodes([]);
                        setView("login");
                    } else if (!isUnlocked) {
                        // Clear cached codes - vault is locked
                        setCodes([]);
                        setFilteredCodes([]);
                        setView("unlock");
                    } else {
                        // User is authenticated - refresh codes from background
                        // (they may have changed since cache was written)
                        const freshCodes = await loadCodes();
                        if (!(await restoreDraft(freshCodes))) {
                            setView("codes");
                        }
                    }
                } catch (e) {
                    if (retries > 0) {
                        await new Promise(r => setTimeout(r, 100));
                        return checkAuth(retries - 1);
                    }
                    console.error("Failed to check auth:", e);
                    // If we showed cached codes, keep showing them
                    // Otherwise show login
                    if (!cached || cached.codes.length === 0) {
                        setView("login");
                    }
                }
            };

            await checkAuth();
        };

        initializePopup();
    }, []);

    // Load codes from background (forces sync by default for fresh data)
    const loadCodes = async (forceSync = true): Promise<Code[]> => {
        try {
            const response = await sendMessage<{
                success: boolean;
                data?: { codes: Code[]; timeOffset: number };
            }>({ type: "GET_CODES", forceSync });

            if (response.success && response.data) {
                setCodes(response.data.codes);
                setFilteredCodes(response.data.codes);
                setTimeOffset(response.data.timeOffset);

                // Extract all unique tags
                const tags = new Set<string>();
                response.data.codes.forEach((code) => {
                    code.codeDisplay?.tags?.forEach((tag) => tags.add(tag));
                });
                setAllTags(Array.from(tags).sort());
                return response.data.codes;
            }
        } catch (e) {
            console.error("Failed to load codes:", e);
        }
        return [];
    };

    // Reopen an add/edit form the user left mid-edit. Returns whether one was restored.
    const restoreDraft = async (loadedCodes: Code[]): Promise<boolean> => {
        const draft = await getPopupDraft().catch(() => undefined);
        if (!draft) return false;
        if (draft.mode === "add") {
            setFormInitialData(undefined);
            setFormDraft(draft.data);
            setView("add");
            return true;
        }
        const code = loadedCodes.find((c) => c.id === draft.codeId);
        if (!code) {
            // Code was deleted elsewhere since the draft was saved
            await clearPopupDraft();
            return false;
        }
        setEditingCode(code);
        setFormInitialData(code);
        setFormDraft(draft.data);
        setView("edit");
        return true;
    };

    // Remember the open form, and its values once edited, so reopening the
    // popup returns to it. Called on open (data null = untouched) and per edit.
    const handleFormChange = (data: Partial<Code> | null) => {
        const mode = view === "edit" ? "edit" : "add";
        // An untouched add form may still hold scanned QR values worth keeping;
        // an untouched edit form reloads the latest synced code instead
        const values = data ?? (mode === "add" ? formInitialData : undefined);
        setPopupDraft({ mode, codeId: editingCode?.id, data: values })
            .catch((e) => console.error("Failed to save draft:", e));
    };

    // Persist the list's search text and tag filter, once the saved ones are restored
    const listStateRestoredRef = useRef(false);
    useEffect(() => {
        if (!listStateRestoredRef.current) return;
        setPopupListState({ searchQuery, selectedTag })
            .catch((e) => console.error("Failed to save list state:", e));
    }, [searchQuery, selectedTag]);

    // Drop a remembered tag filter whose tag no longer exists
    useEffect(() => {
        if (selectedTag && codes.length > 0 && !allTags.includes(selectedTag)) {
            setSelectedTag("");
        }
    }, [selectedTag, codes, allTags]);

    // Leave the add/edit form, discarding any saved draft
    const closeForm = () => {
        clearPopupDraft().catch((e) => console.error("Failed to clear draft:", e));
        setFormDraft(undefined);
        setEditingCode(null);
        setFormInitialData(undefined);
    };

    // The vault can lock behind our back (timeout, system lock, another window).
    // Matters most for a popped-out window, which can stay open indefinitely.
    useEffect(() => {
        const listener = (message: unknown) => {
            if ((message as { type?: string })?.type !== "AUTH_STATE_CHANGED") return;
            sendMessage<{ success: boolean; data?: AuthState }>({ type: "GET_AUTH_STATE" })
                .then((response) => {
                    if (!response.success || !response.data) return;
                    const { isLoggedIn, isUnlocked, hasPIN: pinSet, pinRequiresPassword: reqPass } = response.data;
                    if (isLoggedIn && isUnlocked) return;
                    setCodes([]);
                    setFilteredCodes([]);
                    setFormDraft(undefined);
                    setEditingCode(null);
                    setFormInitialData(undefined);
                    setHasPIN(!!pinSet);
                    setPinRequiresPassword(!!reqPass);
                    setUsePinUnlock(!!pinSet && !reqPass);
                    setBiometric(response.data.biometric);
                    setView(isLoggedIn ? "unlock" : "login");
                })
                .catch(console.error);
        };
        browser.runtime.onMessage.addListener(listener);
        return () => browser.runtime.onMessage.removeListener(listener);
    }, []);

    // Update OTPs every second (codes only change once per period)
    // Uses `codes` (not `filteredCodes`) so sort/filter changes don't restart the interval
    useEffect(() => {
        if (view !== "codes" || codes.length === 0) return;

        const updateOtpCodes = () => {
            const newOtps = new Map<string, { otp: string; nextOtp: string }>();

            codes.forEach((code) => {
                const [otp, nextOtp] = generateOTPs(code, timeOffset);
                newOtps.set(code.id, { otp, nextOtp });
            });

            setOtps(newOtps);
        };

        updateOtpCodes();
        const interval = setInterval(updateOtpCodes, 1000);

        return () => clearInterval(interval);
    }, [view, codes, timeOffset]);

    useEffect(() => {
        getCurrentSiteHost().then(setSiteHost).catch(() => setSiteHost(null));
    }, []);

    // Match codes to the current site. Asks the background so custom domain
    // mappings apply, as they do for the in-page autofill icon.
    useEffect(() => {
        if (!siteHost || codes.length === 0) {
            setSiteMatches(new Map());
            return;
        }
        let cancelled = false;
        sendMessage<{ success: boolean; data?: { matches: DomainMatch[] } }>({
            type: "GET_CODES_FOR_DOMAIN",
            domain: siteHost,
        })
            .then((response) => {
                if (cancelled) return;
                const strong = (response.data?.matches ?? []).filter(
                    (m) => m.confidence >= SITE_SUGGESTION_MIN_CONFIDENCE
                );
                setSiteMatches(new Map(strong.map((m) => [m.code.id, m.confidence])));
            })
            .catch(() => {
                if (!cancelled) setSiteMatches(new Map());
            });
        return () => {
            cancelled = true;
        };
    }, [siteHost, codes]);

    // Filter and sort codes when search query, tag, or sort order changes
    useEffect(() => {
        let result = searchQuery.trim()
            ? searchCodes(codes, searchQuery)
            : [...codes];

        // Filter by selected tag
        if (selectedTag) {
            result = result.filter((code) =>
                code.codeDisplay?.tags?.includes(selectedTag)
            );
        }

        // Apply sorting: codes for the current site, then pinned, then sort order
        result.sort((a, b) => {
            // Strongest current-site matches come first
            const aSite = siteMatches.get(a.id) ?? 0;
            const bSite = siteMatches.get(b.id) ?? 0;
            if (aSite !== bSite) {
                return bSite - aSite;
            }

            // Pinned codes come next
            const aPinned = a.codeDisplay?.pinned ? 1 : 0;
            const bPinned = b.codeDisplay?.pinned ? 1 : 0;
            if (aPinned !== bPinned) {
                return bPinned - aPinned; // Pinned first
            }

            // Then apply regular sort order
            switch (sortOrder) {
                case "issuer":
                    return a.issuer.localeCompare(b.issuer);
                case "account":
                    return (a.account || "").localeCompare(b.account || "");
                case "recent":
                    // Most recently used first (using updatedAt or id as fallback)
                    return (b.id || "").localeCompare(a.id || "");
                default:
                    return 0;
            }
        });

        setFilteredCodes(result);
    }, [searchQuery, codes, sortOrder, selectedTag, siteMatches]);

    // Handle unlock with password
    const handleUnlock = async () => {
        if (!password.trim()) return;

        setError(null);
        setUnlockStatus("Unlocking...");
        setUnlocking(true);
        try {
            const response = await sendMessage<{
                success: boolean;
                error?: string;
            }>({
                type: "UNLOCK",
                password,
            });

            if (response.success) {
                // Keep the form busy until the codes are on screen; clearing it
                // first leaves a half-reset form visible while codes load
                setUnlockStatus("Loading codes...");
                await loadCodes();
                setView("codes");
                setPassword("");
            } else {
                setError(response.error || "Invalid password");
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : "Failed to unlock");
        } finally {
            setUnlocking(false);
        }
    };

    // Handle unlock with PIN
    const handlePinUnlock = async () => {
        if (!pin.trim()) return;

        setError(null);
        setUnlockStatus("Unlocking...");
        setUnlocking(true);
        try {
            const response = await sendMessage<{
                success: boolean;
                error?: string;
                lockedOut?: boolean;
            }>({
                type: "UNLOCK_WITH_PIN",
                pin,
            });

            if (response.success) {
                setUnlockStatus("Loading codes...");
                await loadCodes();
                setView("codes");
                setPin("");
            } else {
                setPin("");
                setError(response.error || "Incorrect PIN");
                if (response.lockedOut) {
                    setHasPIN(false);
                    setUsePinUnlock(false);
                }
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : "Failed to unlock");
        } finally {
            setUnlocking(false);
        }
    };

    // Whether this browser can do biometric unlock at all
    useEffect(() => {
        isBiometricAvailable().then(setBiometricAvailable).catch(() => setBiometricAvailable(false));
    }, []);

    // Handle unlock with Windows Hello / Touch ID
    const handleBiometricUnlock = async () => {
        if (!biometric) return;
        if (isInToolbarPopup()) {
            // The system prompt would close this popup; do it in a window of its own
            await openPopOutWindow(true);
            return;
        }

        setError(null);
        setBiometricBusy(true);
        setUnlocking(true);
        try {
            const prfOutput = await getBiometricPrfOutput(biometric);
            const response = await sendMessage<{ success: boolean; error?: string }>({
                type: "UNLOCK_WITH_BIOMETRIC",
                prfOutput,
            });
            if (response.success) {
                await loadCodes();
                setView("codes");
            } else {
                setError(response.error || "Biometric unlock failed");
            }
        } catch (e) {
            setError(describeBiometricError(e));
        } finally {
            setBiometricBusy(false);
            setUnlocking(false);
        }
    };

    // A window the toolbar popup opened for biometric unlock starts it right away
    useEffect(() => {
        if (!startBiometricUnlock || biometricAutoStarted.current) return;
        if (view !== "unlock" || !biometric || !biometricAvailable) return;
        biometricAutoStarted.current = true;
        handleBiometricUnlock().catch(console.error);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [view, biometric, biometricAvailable]);

    // Handle sync
    const handleSync = async () => {
        setSyncing(true);
        try {
            await sendMessage({ type: "SYNC_CODES" });
            await loadCodes();
        } catch (e) {
            console.error("Sync failed:", e);
        } finally {
            setSyncing(false);
        }
    };

    // Handle lock (keeps credentials, just clears master key)
    const handleLock = async () => {
        await sendMessage({ type: "LOCK" });
        setCodes([]);
        setFilteredCodes([]);
        setUsePinUnlock(hasPIN && !pinRequiresPassword);
        try {
            const response = await sendMessage<{
                success: boolean;
                data?: AuthState;
            }>({ type: "GET_AUTH_STATE" });
            if (response.success && response.data) {
                const { hasPIN: pinSet, pinRequiresPassword: reqPass } = response.data;
                setHasPIN(!!pinSet);
                setPinRequiresPassword(!!reqPass);
                setUsePinUnlock(!!pinSet && !reqPass);
                setBiometric(response.data.biometric);
            }
        } catch (e) {
            console.error("Failed to refresh auth state on lock:", e);
        }
        setView("unlock");
    };

    // Handle logout (clears everything)
    const handleLogout = async () => {
        await sendMessage({ type: "LOGOUT" });
        setCodes([]);
        setFilteredCodes([]);
        setView("login");
    };

    // Handle login - opens the extension's built-in login page in a new tab
    const handleWebLogin = async () => {
        setError(null);
        setLoggingIn(true);
        try {
            const loginUrl = browser.runtime.getURL("login/index.html");
            window.open(loginUrl, "_blank");
            pollForLogin();
        } catch (e) {
            setError(e instanceof Error ? e.message : "Failed to open login page");
            setLoggingIn(false);
        }
    };

    // Poll for login completion after opening web login
    const pollForLogin = () => {
        const checkInterval = setInterval(async () => {
            try {
                const response = await sendMessage<{
                    success: boolean;
                    data?: AuthState;
                }>({ type: "GET_AUTH_STATE" });

                if (response.success && response.data?.isLoggedIn) {
                    clearInterval(checkInterval);
                    setLoggingIn(false);
                    const { hasPIN: pinSet, pinRequiresPassword: reqPass } = response.data;
                    setHasPIN(!!pinSet);
                    setPinRequiresPassword(!!reqPass);
                    setUsePinUnlock(!!pinSet && !reqPass);
                    setBiometric(response.data.biometric);
                    if (response.data.isUnlocked) {
                        await loadCodes();
                        setView("codes");
                    } else {
                        setView("unlock");
                    }
                }
            } catch (e) {
                // Keep polling
            }
        }, 1000);

        // Stop polling after 5 minutes
        setTimeout(() => {
            clearInterval(checkInterval);
            setLoggingIn(false);
        }, 5 * 60 * 1000);
    };

    // Toggle search
    const toggleSearch = () => {
        setShowSearch(!showSearch);
        if (showSearch) {
            setSearchQuery("");
        }
    };

    // Handle add manually
    const handleAddManually = () => {
        setShowFabMenu(false);
        setFormInitialData(undefined);
        setFormDraft(undefined);
        setView("add");
    };

    // Handle scan QR
    const handleScanQR = async () => {
        setShowFabMenu(false);
        setScanError(null);

        try {
            const response = await sendMessage<{
                success: boolean;
                data?: ParsedQRCode;
                error?: string;
            }>({ type: "SCAN_QR_FROM_PAGE" });

            if (response.success && response.data) {
                // Pre-fill form with scanned data
                setFormInitialData({
                    issuer: response.data.issuer,
                    account: response.data.account,
                    secret: response.data.secret,
                    type: response.data.type,
                    algorithm: response.data.algorithm,
                    length: response.data.digits,
                    period: response.data.period,
                    counter: response.data.counter,
                });
                setFormDraft(undefined);
                setView("add");
            } else {
                setScanError(response.error || "Failed to scan QR code");
            }
        } catch (e) {
            setScanError(e instanceof Error ? e.message : "Failed to scan QR code");
        }
    };

    // Handle edit code
    const handleEditCode = (code: Code) => {
        setEditingCode(code);
        setFormInitialData(code);
        setFormDraft(undefined);
        setView("edit");
    };

    // Handle pin/unpin code (two-phase animation: exit, then enter at new position)
    const handlePinCode = async (code: Code) => {
        // Don't allow re-pinning while animating
        if (exitingPinId) return;

        const newPinned = !code.codeDisplay?.pinned;
        const updatedCodeDisplay = {
            ...code.codeDisplay,
            pinned: newPinned || undefined, // Remove if false
        };

        const updatedCode: Code = {
            ...code,
            codeDisplay: Object.keys(updatedCodeDisplay).some(
                (k) => updatedCodeDisplay[k as keyof typeof updatedCodeDisplay] !== undefined
            )
                ? updatedCodeDisplay
                : undefined,
        };

        // Phase 1: Start exit animation at current position
        setExitingPinId(code.id);

        // Phase 2: After exit animation, update state to move card
        setTimeout(() => {
            setCodes((prevCodes) =>
                prevCodes.map((c) => (c.id === code.id ? updatedCode : c))
            );
            setExitingPinId(null);
            setRecentlyPinnedId(code.id);
            setTimeout(() => setRecentlyPinnedId(null), 350);
        }, 250); // Exit animation duration

        // Sync with backend in the background
        try {
            const response = await sendMessage<{
                success: boolean;
                error?: string;
            }>({
                type: "UPDATE_CODE",
                id: code.id,
                code: {
                    issuer: code.issuer,
                    account: code.account,
                    secret: code.secret,
                    type: code.type,
                    algorithm: code.algorithm,
                    digits: code.length,
                    period: code.period,
                    counter: code.counter,
                    codeDisplay: updatedCode.codeDisplay,
                },
            });

            if (!response.success) {
                // Revert on failure
                setCodes((prevCodes) =>
                    prevCodes.map((c) => (c.id === code.id ? code : c))
                );
                setError(response.error || "Failed to update pin status");
            }
        } catch (e) {
            // Revert on error
            setCodes((prevCodes) =>
                prevCodes.map((c) => (c.id === code.id ? code : c))
            );
            setError(e instanceof Error ? e.message : "Failed to update pin status");
        }
    };

    // Handle delete code (called from edit form)
    const handleDeleteCode = (code: Code) => {
        setDeleteConfirm(code);
    };

    // Confirm delete
    const confirmDelete = async () => {
        if (!deleteConfirm) return;

        try {
            const response = await sendMessage<{
                success: boolean;
                error?: string;
            }>({ type: "DELETE_CODE", id: deleteConfirm.id });

            if (response.success) {
                setDeleteConfirm(null);
                closeForm();
                await loadCodes();
                setView("codes");
            } else {
                setError(response.error || "Failed to delete code");
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : "Failed to delete code");
        }
    };

    // Handle save code (add or edit)
    const handleSaveCode = async (data: CodeFormData) => {
        if (view === "add") {
            const response = await sendMessage<{
                success: boolean;
                error?: string;
            }>({ type: "CREATE_CODE", code: data });

            if (!response.success) {
                throw new Error(response.error || "Failed to create code");
            }
        } else if (view === "edit" && editingCode) {
            const response = await sendMessage<{
                success: boolean;
                error?: string;
            }>({ type: "UPDATE_CODE", id: editingCode.id, code: data });

            if (!response.success) {
                throw new Error(response.error || "Failed to update code");
            }
        }

        // Reload codes and go back to list
        await loadCodes();
        setView("codes");
        closeForm();
    };

    // Handle cancel form
    const handleCancelForm = () => {
        setView("codes");
        closeForm();
        setScanError(null);
    };

    // Handle edit tag - rename tag across all codes
    const handleEditTag = async () => {
        if (!editingTagName || !editTagValue.trim()) return;

        const newTagName = editTagValue.trim();
        if (newTagName === editingTagName) {
            setEditingTagName(null);
            setEditTagValue("");
            return;
        }

        try {
            // Update all codes that have this tag
            const codesToUpdate = codes.filter((code) =>
                code.codeDisplay?.tags?.includes(editingTagName)
            );

            for (const code of codesToUpdate) {
                const newTags = code.codeDisplay?.tags?.map((t) =>
                    t === editingTagName ? newTagName : t
                );

                await sendMessage<{ success: boolean; error?: string }>({
                    type: "UPDATE_CODE",
                    id: code.id,
                    code: {
                        issuer: code.issuer,
                        account: code.account,
                        secret: code.secret,
                        type: code.type,
                        algorithm: code.algorithm,
                        digits: code.length,
                        period: code.period,
                        counter: code.counter,
                        codeDisplay: {
                            ...code.codeDisplay,
                            tags: newTags,
                        },
                    },
                });
            }

            // Update selected tag if it was the one being edited
            if (selectedTag === editingTagName) {
                setSelectedTag(newTagName);
            }

            await loadCodes();
        } catch (e) {
            setError(e instanceof Error ? e.message : "Failed to rename tag");
        } finally {
            setEditingTagName(null);
            setEditTagValue("");
        }
    };

    // Handle delete tag - remove tag from all codes
    const handleDeleteTag = async () => {
        if (!deleteTagConfirm) return;

        try {
            // Update all codes that have this tag
            const codesToUpdate = codes.filter((code) =>
                code.codeDisplay?.tags?.includes(deleteTagConfirm)
            );

            for (const code of codesToUpdate) {
                const newTags = code.codeDisplay?.tags?.filter((t) => t !== deleteTagConfirm);

                await sendMessage<{ success: boolean; error?: string }>({
                    type: "UPDATE_CODE",
                    id: code.id,
                    code: {
                        issuer: code.issuer,
                        account: code.account,
                        secret: code.secret,
                        type: code.type,
                        algorithm: code.algorithm,
                        digits: code.length,
                        period: code.period,
                        counter: code.counter,
                        codeDisplay: {
                            ...code.codeDisplay,
                            tags: newTags && newTags.length > 0 ? newTags : undefined,
                        },
                    },
                });
            }

            // Clear selected tag if it was the one being deleted
            if (selectedTag === deleteTagConfirm) {
                setSelectedTag("");
            }

            await loadCodes();
        } catch (e) {
            setError(e instanceof Error ? e.message : "Failed to delete tag");
        } finally {
            setDeleteTagConfirm(null);
        }
    };

    // Render loading state
    if (view === "loading") {
        return (
            <div className="popup-container">
                <div className="auth-container">
                    <div className="auth-logo">
                        <Logo />
                    </div>
                    <div className="auth-title">Loading...</div>
                </div>
            </div>
        );
    }

    // Render login view
    if (view === "login") {
        return (
            <div className="popup-container">
                <div className="auth-container">
                    <div className="auth-logo">
                        <Logo />
                    </div>
                    <div className="auth-title">Duckey</div>
                    <div className="auth-description">
                        Secure 2FA autofill from your Ente Auth vault.
                    </div>
                    <div className="auth-form">
                        <button
                            type="button"
                            className="auth-button"
                            onClick={handleWebLogin}
                            disabled={loggingIn}
                        >
                            {loggingIn ? "Waiting for login..." : "Log in with Ente Auth"}
                        </button>
                        {loggingIn && (
                            <div className="auth-hint">
                                Complete login in the browser tab that opened.
                                This popup will update automatically.
                            </div>
                        )}
                        {error && <div className="auth-error">{error}</div>}
                    </div>
                </div>
            </div>
        );
    }

    // Render add/edit form
    if (view === "add" || view === "edit") {
        return (
            <div className="popup-container">
                <CodeForm
                    mode={view}
                    initialData={formInitialData as Code | undefined}
                    draft={formDraft}
                    allTags={allTags}
                    onSave={handleSaveCode}
                    onCancel={handleCancelForm}
                    onDelete={view === "edit" && editingCode ? () => handleDeleteCode(editingCode) : undefined}
                    onChange={handleFormChange}
                />

                {/* Delete confirmation modal */}
                {deleteConfirm && (
                    <div className="modal-overlay" onClick={() => setDeleteConfirm(null)}>
                        <div className="modal" onClick={(e) => e.stopPropagation()}>
                            <div className="modal-title">Delete Code?</div>
                            <div className="modal-message">
                                Are you sure you want to delete the code for{" "}
                                <strong>{deleteConfirm.issuer}</strong>
                                {deleteConfirm.account && (
                                    <> ({deleteConfirm.account})</>
                                )}
                                ? This cannot be undone.
                            </div>
                            <div className="modal-actions">
                                <button
                                    className="modal-button cancel"
                                    onClick={() => setDeleteConfirm(null)}
                                >
                                    Cancel
                                </button>
                                <button
                                    className="modal-button delete"
                                    onClick={confirmDelete}
                                >
                                    Delete
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        );
    }

    // Render unlock view
    if (view === "unlock") {
        const showPin = hasPIN && usePinUnlock && !pinRequiresPassword;
        const showBiometric = !!biometric && biometricAvailable;
        return (
            <div className="popup-container">
                <div className="auth-container">
                    <div className="auth-logo">
                        <Logo />
                    </div>
                    <div className="auth-title">Unlock Vault</div>
                    {showBiometric && (
                        <>
                            <div className="auth-form auth-biometric">
                                <button
                                    type="button"
                                    className={`auth-button${biometricBusy ? " busy" : ""}`}
                                    onClick={() => handleBiometricUnlock().catch(console.error)}
                                    disabled={unlocking}
                                    aria-busy={biometricBusy}
                                >
                                    {biometricBusy ? (
                                        <>
                                            <span className="button-spinner" aria-hidden="true" />
                                            Waiting for {biometricLabel()}...
                                        </>
                                    ) : `Unlock with ${biometricLabel()}`}
                                </button>
                            </div>
                            <div className="auth-divider">or</div>
                        </>
                    )}
                    {showPin ? (
                        <>
                            <div className="auth-description">
                                Enter your PIN to unlock.
                            </div>
                            <form
                                className="auth-form"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    handlePinUnlock();
                                }}
                            >
                                <input
                                    type="password"
                                    inputMode="numeric"
                                    className="auth-input pin-input"
                                    placeholder="PIN"
                                    value={pin}
                                    onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 8))}
                                    autoFocus
                                    autoComplete="off"
                                    readOnly={unlocking}
                                />
                                <button
                                    type="submit"
                                    className={`auth-button${unlocking ? " busy" : ""}`}
                                    disabled={!pin.trim() || unlocking}
                                    aria-busy={unlocking}
                                >
                                    {unlocking ? (
                                        <>
                                            <span className="button-spinner" aria-hidden="true" />
                                            {unlockStatus}
                                        </>
                                    ) : "Unlock"}
                                </button>
                                {error && <div className="auth-error">{error}</div>}
                            </form>
                            <span
                                className="auth-link"
                                onClick={() => { setUsePinUnlock(false); setError(null); setPin(""); }}
                            >
                                Use password instead
                            </span>
                        </>
                    ) : (
                        <>
                            <div className="auth-description">
                                {pinRequiresPassword
                                    ? "Master password required after browser restart."
                                    : "Enter your password to unlock your auth codes."}
                            </div>
                            <form
                                className="auth-form"
                                onSubmit={(e) => {
                                    e.preventDefault();
                                    handleUnlock();
                                }}
                            >
                                <input
                                    type="password"
                                    className="auth-input"
                                    placeholder="Password"
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    autoFocus
                                    readOnly={unlocking}
                                />
                                <button
                                    type="submit"
                                    className={`auth-button${unlocking ? " busy" : ""}`}
                                    disabled={!password.trim() || unlocking}
                                    aria-busy={unlocking}
                                >
                                    {unlocking ? (
                                        <>
                                            <span className="button-spinner" aria-hidden="true" />
                                            {unlockStatus}
                                        </>
                                    ) : "Unlock"}
                                </button>
                                {error && <div className="auth-error">{error}</div>}
                            </form>
                            <div className="auth-links">
                                {hasPIN && !pinRequiresPassword && (
                                    <span
                                        className="auth-link"
                                        onClick={() => { setUsePinUnlock(true); setError(null); setPassword(""); }}
                                    >
                                        Use PIN instead
                                    </span>
                                )}
                                <span className="auth-link" onClick={handleLogout}>
                                    Use a different account
                                </span>
                            </div>
                        </>
                    )}
                </div>
            </div>
        );
    }

    // Render codes view
    return (
        <div className="popup-container">
            <div className="header">
                <div className="header-left">
                    <button
                        className="icon-button"
                        onClick={() => openOptionsPage()}
                        title="Settings"
                    >
                        <SettingsIcon />
                    </button>
                    {!isPoppedOut && (
                        <button
                            className="icon-button"
                            onClick={() => openPopOutWindow().catch(console.error)}
                            title="Pop out to a new window"
                        >
                            <PopOutIcon />
                        </button>
                    )}
                </div>
                <span className="header-title">Duckey</span>
                <div className="header-right">
                    <button
                        className="icon-button"
                        onClick={handleLock}
                        title="Lock"
                    >
                        <LockIcon />
                    </button>
                    <div className="sort-container">
                        <button
                            className={`icon-button ${showSortMenu ? "active" : ""}`}
                            onClick={() => setShowSortMenu(!showSortMenu)}
                            title="Sort order"
                        >
                            <SortIcon />
                        </button>
                        {showSortMenu && (
                            <div className="sort-menu">
                                <div
                                    className={`sort-option ${sortOrder === "issuer" ? "active" : ""}`}
                                    onClick={() => { setSortOrder("issuer"); setShowSortMenu(false); }}
                                >
                                    Issuer
                                    {sortOrder === "issuer" && <CheckIcon />}
                                </div>
                                <div
                                    className={`sort-option ${sortOrder === "account" ? "active" : ""}`}
                                    onClick={() => { setSortOrder("account"); setShowSortMenu(false); }}
                                >
                                    Account
                                    {sortOrder === "account" && <CheckIcon />}
                                </div>
                                <div
                                    className={`sort-option ${sortOrder === "recent" ? "active" : ""}`}
                                    onClick={() => { setSortOrder("recent"); setShowSortMenu(false); }}
                                >
                                    Recently used
                                    {sortOrder === "recent" && <CheckIcon />}
                                </div>
                            </div>
                        )}
                    </div>
                    <button
                        className={`icon-button ${showSearch ? "active" : ""}`}
                        onClick={toggleSearch}
                        title="Search"
                    >
                        <SearchIcon />
                    </button>
                </div>
            </div>

            {showSearch && (
                <div className="search-container">
                    <input
                        type="text"
                        className="search-input"
                        placeholder="Search codes..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        autoFocus
                    />
                </div>
            )}

            {/* Tag filter bar */}
            {allTags.length > 0 && (
                <div className="tag-filter-container">
                    {canScrollLeft && (
                        <button
                            className="tag-scroll-btn left"
                            onClick={() => scrollTags("left")}
                        >
                            <ChevronLeftIcon />
                        </button>
                    )}
                    <div
                        className="tag-filter-bar"
                        ref={tagFilterRef}
                        onScroll={checkTagScroll}
                    >
                        <button
                            className={`tag-chip ${selectedTag === "" ? "selected" : ""}`}
                            onClick={() => setSelectedTag("")}
                        >
                            All
                        </button>
                        {allTags.map((tag) => (
                            <button
                                key={tag}
                                className={`tag-chip ${selectedTag === tag ? "selected" : ""}`}
                                onClick={() => setSelectedTag(selectedTag === tag ? "" : tag)}
                            >
                                {tag}
                                {selectedTag === tag && (
                                    <span
                                        className="tag-menu-trigger"
                                        onClick={(e) => {
                                            e.stopPropagation();
                                            setTagMenuOpen(tagMenuOpen === tag ? null : tag);
                                        }}
                                    >
                                        <MoreIcon />
                                    </span>
                                )}
                            </button>
                        ))}
                    </div>
                    {canScrollRight && (
                        <button
                            className="tag-scroll-btn right"
                            onClick={() => scrollTags("right")}
                        >
                            <ChevronRightIcon />
                        </button>
                    )}
                </div>
            )}

            {/* Tag menu - rendered at root level to avoid z-index issues */}
            {tagMenuOpen && (
                <div className="tag-menu-overlay" onClick={() => setTagMenuOpen(null)}>
                    <div className="tag-menu-popup" onClick={(e) => e.stopPropagation()}>
                        <button
                            className="tag-menu-item"
                            onClick={() => {
                                setEditingTagName(tagMenuOpen);
                                setEditTagValue(tagMenuOpen);
                                setTagMenuOpen(null);
                            }}
                        >
                            <EditSmallIcon />
                            Edit
                        </button>
                        <button
                            className="tag-menu-item delete"
                            onClick={() => {
                                setDeleteTagConfirm(tagMenuOpen);
                                setTagMenuOpen(null);
                            }}
                        >
                            <TrashSmallIcon />
                            Delete
                        </button>
                    </div>
                </div>
            )}

            <div className="codes-list">
                {filteredCodes.length === 0 ? (
                    <div className="empty-state">
                        <div className="empty-state-icon">🔐</div>
                        <div className="empty-state-text">
                            {codes.length === 0
                                ? "No codes yet. Click + to add one."
                                : "No codes match your search."}
                        </div>
                    </div>
                ) : (
                    filteredCodes.map((code, index) => {
                        const otpData = otps.get(code.id) || {
                            otp: "",
                            nextOtp: "",
                        };
                        const isExiting = exitingPinId === code.id;
                        const justMoved = recentlyPinnedId === code.id;
                        // Site matches sort first, so they're the leading run of the list
                        const isSiteMatch = siteMatches.has(code.id);
                        const startsSuggestions = isSiteMatch && index === 0;
                        const startsRest =
                            !isSiteMatch && index > 0 && siteMatches.has(filteredCodes[index - 1]!.id);
                        return (
                            <React.Fragment key={code.id}>
                            {startsSuggestions && (
                                <div className="codes-section-label">Suggested for {siteHost}</div>
                            )}
                            {startsRest && <div className="codes-section-label">All codes</div>}
                            <div
                                className={`code-card-wrapper ${isExiting ? "exiting" : ""} ${justMoved ? "just-moved" : ""}`}
                            >
                                <CodeCard
                                    code={code}
                                    timeOffset={timeOffset}
                                    otp={otpData.otp}
                                    nextOtp={otpData.nextOtp}
                                    onEdit={handleEditCode}
                                    onPin={handlePinCode}
                                />
                            </div>
                            </React.Fragment>
                        );
                    })
                )}
            </div>

            {/* Floating Action Button */}
            <div className="fab-container">
                {showFabMenu && (
                    <div className="fab-menu">
                        <button
                            className="fab-menu-item"
                            onClick={handleAddManually}
                        >
                            <span className="menu-label">Enter details manually</span>
                            <span className="menu-icon"><KeyboardIcon /></span>
                        </button>
                        <button
                            className="fab-menu-item"
                            onClick={handleScanQR}
                        >
                            <span className="menu-label">Scan a QR code</span>
                            <span className="menu-icon"><QRIcon /></span>
                        </button>
                    </div>
                )}
                <button
                    className={`fab ${showFabMenu ? "active" : ""}`}
                    onClick={() => setShowFabMenu(!showFabMenu)}
                    title="Add code"
                >
                    <PlusIcon />
                </button>
            </div>

            {/* Scan error toast */}
            {scanError && (
                <div className="scan-error-toast">
                    <span>{scanError}</span>
                    <button onClick={() => setScanError(null)}>×</button>
                </div>
            )}

            {/* Delete confirmation modal */}
            {deleteConfirm && (
                <div className="modal-overlay" onClick={() => setDeleteConfirm(null)}>
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <div className="modal-title">Delete Code?</div>
                        <div className="modal-message">
                            Are you sure you want to delete the code for{" "}
                            <strong>{deleteConfirm.issuer}</strong>
                            {deleteConfirm.account && (
                                <> ({deleteConfirm.account})</>
                            )}
                            ? This cannot be undone.
                        </div>
                        <div className="modal-actions">
                            <button
                                className="modal-button cancel"
                                onClick={() => setDeleteConfirm(null)}
                            >
                                Cancel
                            </button>
                            <button
                                className="modal-button delete"
                                onClick={confirmDelete}
                            >
                                Delete
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Edit tag modal */}
            {editingTagName && (
                <div className="modal-overlay" onClick={() => { setEditingTagName(null); setEditTagValue(""); }}>
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <div className="modal-title">Rename Tag</div>
                        <div className="modal-field">
                            <input
                                type="text"
                                className="modal-input"
                                value={editTagValue}
                                onChange={(e) => setEditTagValue(e.target.value)}
                                placeholder="Tag name"
                                autoFocus
                                maxLength={100}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                        handleEditTag();
                                    }
                                }}
                            />
                        </div>
                        <div className="modal-actions">
                            <button
                                className="modal-button cancel"
                                onClick={() => { setEditingTagName(null); setEditTagValue(""); }}
                            >
                                Cancel
                            </button>
                            <button
                                className="modal-button save"
                                onClick={handleEditTag}
                                disabled={!editTagValue.trim()}
                            >
                                Save
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Delete tag confirmation modal */}
            {deleteTagConfirm && (
                <div className="modal-overlay" onClick={() => setDeleteTagConfirm(null)}>
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <div className="modal-title">Delete Tag?</div>
                        <div className="modal-message">
                            Are you sure you want to delete the tag{" "}
                            <strong>"{deleteTagConfirm}"</strong>?
                            This will remove the tag from all codes.
                        </div>
                        <div className="modal-actions">
                            <button
                                className="modal-button cancel"
                                onClick={() => setDeleteTagConfirm(null)}
                            >
                                Cancel
                            </button>
                            <button
                                className="modal-button delete"
                                onClick={handleDeleteTag}
                            >
                                Delete
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

// Logo component - Duckey duck-key mark
const Logo: React.FC = () => (
    <svg width="32" height="32" viewBox="0 0 24 24" fill="none">
        <rect width="24" height="24" rx="5.25" style={{ fill: "var(--accent)" }} />
        <path d="M6.75 10.5C4.13 9.94 1.69 10.5 1.69 12C1.69 13.5 4.13 14.06 6.75 13.5Z" fill="#F7A325" />
        <path d="M11.25 10.31H21A.75.75 0 0 1 21.75 11.06V12.56A.75.75 0 0 1 21 13.31H20.25V15.75A.56.56 0 0 1 19.69 16.31H18.56A.56.56 0 0 1 18 15.75V13.31H16.88V14.81A.56.56 0 0 1 16.31 15.38H15.19A.56.56 0 0 1 14.63 14.81V13.31H11.25Z" fill="#FFF6E0" />
        <circle cx="9" cy="11.81" r="5.06" fill="#FFF6E0" />
        <circle cx="9.38" cy="10.31" r="0.94" fill="#0A5048" />
    </svg>
);

// Settings icon (gear)
const SettingsIcon: React.FC = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
);

// Pop-out icon (box with arrow leaving the corner)
const PopOutIcon: React.FC = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
        <polyline points="15 3 21 3 21 9" />
        <line x1="10" y1="14" x2="21" y2="3" />
    </svg>
);

// Lock icon
const LockIcon: React.FC = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
        <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
);

// Sort icon (lines with varying lengths)
const SortIcon: React.FC = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="4" y1="6" x2="20" y2="6" />
        <line x1="4" y1="12" x2="16" y2="12" />
        <line x1="4" y1="18" x2="12" y2="18" />
    </svg>
);

// Search icon
const SearchIcon: React.FC = () => (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="11" cy="11" r="8" />
        <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
);

// Check icon
const CheckIcon: React.FC = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="20 6 9 17 4 12" />
    </svg>
);

// Check icon small (for tag chips)
const CheckSmallIcon: React.FC = () => (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="20 6 9 17 4 12" />
    </svg>
);

// Plus icon for FAB
const PlusIcon: React.FC = () => (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="12" y1="5" x2="12" y2="19" />
        <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
);

// QR code icon
const QRIcon: React.FC = () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="3" width="7" height="7" />
        <rect x="14" y="3" width="7" height="7" />
        <rect x="3" y="14" width="7" height="7" />
        <rect x="14" y="14" width="3" height="3" />
        <rect x="18" y="14" width="3" height="3" />
        <rect x="14" y="18" width="3" height="3" />
        <rect x="18" y="18" width="3" height="3" />
    </svg>
);

// Keyboard icon (for manual entry)
const KeyboardIcon: React.FC = () => (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="4" width="20" height="16" rx="2" ry="2" />
        <line x1="6" y1="8" x2="6" y2="8" />
        <line x1="10" y1="8" x2="10" y2="8" />
        <line x1="14" y1="8" x2="14" y2="8" />
        <line x1="18" y1="8" x2="18" y2="8" />
        <line x1="6" y1="12" x2="6" y2="12" />
        <line x1="10" y1="12" x2="10" y2="12" />
        <line x1="14" y1="12" x2="14" y2="12" />
        <line x1="18" y1="12" x2="18" y2="12" />
        <line x1="7" y1="16" x2="17" y2="16" />
    </svg>
);

// More icon (3 dots) for tag menu
const MoreIcon: React.FC = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
        <circle cx="12" cy="6" r="2" />
        <circle cx="12" cy="12" r="2" />
        <circle cx="12" cy="18" r="2" />
    </svg>
);

// Edit icon small (for tag menu)
const EditSmallIcon: React.FC = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
        <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
    </svg>
);

// Trash icon small (for tag menu)
const TrashSmallIcon: React.FC = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="3 6 5 6 21 6" />
        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </svg>
);

// Chevron left icon (for tag scroll)
const ChevronLeftIcon: React.FC = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="15 18 9 12 15 6" />
    </svg>
);

// Chevron right icon (for tag scroll)
const ChevronRightIcon: React.FC = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="9 18 15 12 9 6" />
    </svg>
);

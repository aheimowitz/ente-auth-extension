/**
 * Options page application component.
 */
import React, { useEffect, useRef, useState, useMemo } from "react";
import { browser, sendMessage } from "@shared/browser";
import { NEW_ISSUE_URL, REPO_URL, getReviewUrl } from "@shared/links";
import { applyAccent, useTheme } from "@shared/useTheme";
import { getBuiltInMappings } from "@shared/domain-matcher";
import { biometricLabel, createBiometricCredential, describeBiometricError, isBiometricAvailable } from "@shared/biometric";
import type { AccentTheme, AuthState, BiometricConfig, Code, CustomDomainMapping, ExtensionSettings, ThemeMode, VaultTimeout } from "@shared/types";
import { SearchableSelect } from "./SearchableSelect";
import { AccentPicker } from "./AccentPicker";

/**
 * Get the extension version from the manifest.
 */
const getExtensionVersion = (): string => {
    try {
        return browser.runtime.getManifest().version;
    } catch {
        return "1.0.0";
    }
};

const WELCOME_URL = browser.runtime.getURL("welcome/index.html");

export const App: React.FC = () => {
    // Initialize theme
    useTheme();

    const [settings, setSettings] = useState<ExtensionSettings | null>(null);
    const [authState, setAuthState] = useState<AuthState | null>(null);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [loggingOut, setLoggingOut] = useState(false);
    const [syncing, setSyncing] = useState(false);
    const [syncSuccess, setSyncSuccess] = useState(false);

    // PIN management state
    const [hasPIN, setHasPIN] = useState(false);
    const [showPinSetup, setShowPinSetup] = useState(false);
    const [pinValue, setPinValue] = useState("");
    const [pinConfirm, setPinConfirm] = useState("");
    const [pinLockOnRestart, setPinLockOnRestart] = useState(true);
    const [pinError, setPinError] = useState<string | null>(null);
    const [pinSaving, setPinSaving] = useState(false);

    // Biometric unlock state
    const [biometric, setBiometric] = useState<BiometricConfig | undefined>(undefined);
    const [biometricAvailable, setBiometricAvailable] = useState(false);
    const [biometricBusy, setBiometricBusy] = useState(false);
    const [biometricError, setBiometricError] = useState<string | null>(null);

    // Domain mappings state
    const [customMappings, setCustomMappings] = useState<CustomDomainMapping[]>([]);
    const [codes, setCodes] = useState<Code[]>([]);
    const [showAddForm, setShowAddForm] = useState(false);
    const [newMappingDomain, setNewMappingDomain] = useState("");
    const [newMappingIssuer, setNewMappingIssuer] = useState("");
    const [addingMapping, setAddingMapping] = useState(false);
    const [showBuiltIn, setShowBuiltIn] = useState(false);
    const [builtInSearch, setBuiltInSearch] = useState("");
    const [expandedBuiltIn, setExpandedBuiltIn] = useState<string | null>(null);

    // Sites where "Suggest reporting detection problems" won't ask again
    const [mutedReportSites, setMutedReportSites] = useState(0);
    useEffect(() => {
        sendMessage<{ success: boolean; data?: { mutedSites: number } }>({ type: "GET_REPORT_SUGGESTION_STATS" })
            .then((res) => setMutedReportSites(res?.data?.mutedSites ?? 0))
            .catch(() => {});
    }, []);
    const resetReportSuggestions = () => {
        sendMessage({ type: "RESET_REPORT_SUGGESTIONS" })
            .then(() => setMutedReportSites(0))
            .catch(() => {});
    };

    // Load settings, auth state, and mappings on mount
    useEffect(() => {
        const loadData = async () => {
            try {
                const [settingsResponse, authResponse, mappingsResponse, codesResponse] = await Promise.all([
                    sendMessage<{ success: boolean; data?: ExtensionSettings }>({
                        type: "GET_SETTINGS",
                    }),
                    sendMessage<{ success: boolean; data?: AuthState }>({
                        type: "GET_AUTH_STATE",
                    }),
                    sendMessage<{ success: boolean; data?: CustomDomainMapping[] }>({
                        type: "GET_CUSTOM_MAPPINGS",
                    }),
                    sendMessage<{ success: boolean; data?: { codes: Code[] } }>({
                        type: "GET_CODES",
                    }),
                ]);

                if (settingsResponse.success && settingsResponse.data) {
                    setSettings(settingsResponse.data);
                }
                if (authResponse.success && authResponse.data) {
                    setAuthState(authResponse.data);
                    setHasPIN(!!authResponse.data.hasPIN);
                    setBiometric(authResponse.data.biometric);
                    if (authResponse.data.pinLockOnRestart !== undefined) {
                        setPinLockOnRestart(authResponse.data.pinLockOnRestart);
                    }
                }
                if (mappingsResponse.success && mappingsResponse.data) {
                    setCustomMappings(mappingsResponse.data);
                }
                if (codesResponse.success && codesResponse.data?.codes) {
                    setCodes(codesResponse.data.codes);
                }
            } catch (e) {
                console.error("Failed to load data:", e);
            }
        };

        loadData();
        isBiometricAvailable().then(setBiometricAvailable).catch(() => setBiometricAvailable(false));
    }, []);

    // Turn on biometric unlock: create a platform credential and wrap the master key with its PRF output
    const handleEnableBiometric = async () => {
        setBiometricError(null);
        setBiometricBusy(true);
        try {
            const { credentialId, prfSalt, prfOutput } = await createBiometricCredential(authState?.email ?? "");
            const res = await sendMessage<{ success: boolean; error?: string }>({
                type: "ENABLE_BIOMETRIC",
                credentialId,
                prfSalt,
                prfOutput,
            });
            if (res.success) {
                setBiometric({ credentialId, prfSalt });
            } else {
                setBiometricError(res.error || `Couldn't turn on ${biometricLabel()}`);
            }
        } catch (e) {
            setBiometricError(describeBiometricError(e));
        } finally {
            setBiometricBusy(false);
        }
    };

    const handleDisableBiometric = async () => {
        setBiometricError(null);
        const res = await sendMessage<{ success: boolean; error?: string }>({ type: "DISABLE_BIOMETRIC" });
        if (res.success) {
            setBiometric(undefined);
        } else {
            setBiometricError(res.error || `Couldn't turn off ${biometricLabel()}`);
        }
    };

    // Handle logout
    const handleLogout = async () => {
        setLoggingOut(true);
        try {
            await sendMessage({ type: "LOGOUT" });
            // Nothing on this page is useful logged out (it would show cleared
            // account data), so reuse the tab for logging back in
            window.location.replace(browser.runtime.getURL("login/index.html"));
        } catch (e) {
            console.error("Failed to logout:", e);
            setLoggingOut(false);
        }
    };

    // Handle manual sync
    const handleSync = async () => {
        setSyncing(true);
        setSyncSuccess(false);
        try {
            await sendMessage({ type: "SYNC_CODES" });
            setSyncSuccess(true);
            setTimeout(() => setSyncSuccess(false), 2000);
        } catch (e) {
            console.error("Failed to sync:", e);
        } finally {
            setSyncing(false);
        }
    };

    // Save settings
    const saveSettings = async (newSettings: Partial<ExtensionSettings>) => {
        setSaving(true);
        setSaved(false);
        setError(null);

        try {
            const response = await sendMessage<{
                success: boolean;
                error?: string;
            }>({
                type: "SET_SETTINGS",
                settings: newSettings,
            });

            if (response.success) {
                setSettings((prev) =>
                    prev ? { ...prev, ...newSettings } : null
                );
                setSaved(true);
                setTimeout(() => setSaved(false), 2000);
            } else {
                setError(response.error || "Failed to save settings");
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : "Failed to save settings");
        } finally {
            setSaving(false);
        }
    };

    // Handle toggle change
    const handleToggle = (key: keyof ExtensionSettings) => {
        if (!settings) return;
        const newValue = !settings[key];
        saveSettings({ [key]: newValue });
    };

    // Handle theme change with page reload to apply new theme
    const handleThemeChange = (theme: ThemeMode) => {
        saveSettings({ theme }).then(() => {
            // Reload the page to apply the new theme
            window.location.reload();
        });
    };

    // Apply accent changes live; save after the user pauses (the color
    // picker fires continuously while dragging)
    const accentSaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const handleAccentChange = (accentTheme: AccentTheme, accentCustomColor: string) => {
        applyAccent(accentTheme, accentCustomColor);
        setSettings((prev) => (prev ? { ...prev, accentTheme, accentCustomColor } : null));
        clearTimeout(accentSaveTimer.current);
        accentSaveTimer.current = setTimeout(() => {
            saveSettings({ accentTheme, accentCustomColor });
        }, 400);
    };

    // Add custom mapping
    const handleAddMapping = async () => {
        if (!newMappingDomain.trim() || !newMappingIssuer) return;

        setAddingMapping(true);
        try {
            const response = await sendMessage<{ success: boolean; error?: string }>({
                type: "ADD_CUSTOM_MAPPING",
                mapping: {
                    domain: newMappingDomain.trim().toLowerCase(),
                    issuer: newMappingIssuer,
                },
            });

            if (response.success) {
                // Refresh mappings list
                const mappingsResponse = await sendMessage<{
                    success: boolean;
                    data?: CustomDomainMapping[];
                }>({ type: "GET_CUSTOM_MAPPINGS" });

                if (mappingsResponse.success && mappingsResponse.data) {
                    setCustomMappings(mappingsResponse.data);
                }

                setNewMappingDomain("");
                setNewMappingIssuer("");
                setShowAddForm(false);
            } else {
                setError(response.error || "Failed to add mapping");
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : "Failed to add mapping");
        } finally {
            setAddingMapping(false);
        }
    };

    // Delete custom mapping
    const handleDeleteMapping = async (domain: string) => {
        try {
            const response = await sendMessage<{ success: boolean; error?: string }>({
                type: "DELETE_CUSTOM_MAPPING",
                domain,
            });

            if (response.success) {
                setCustomMappings((prev) =>
                    prev.filter((m) => m.domain.toLowerCase() !== domain.toLowerCase())
                );
            } else {
                setError(response.error || "Failed to delete mapping");
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : "Failed to delete mapping");
        }
    };

    // Filter built-in mappings based on search
    const builtInMappings = getBuiltInMappings();
    const filteredBuiltInMappings = useMemo(() => {
        if (!builtInSearch.trim()) return Object.entries(builtInMappings);

        const query = builtInSearch.toLowerCase();
        return Object.entries(builtInMappings).filter(([issuer, domains]) => {
            return (
                issuer.toLowerCase().includes(query) ||
                domains.some((d) => d.toLowerCase().includes(query))
            );
        });
    }, [builtInMappings, builtInSearch]);

    // Get unique issuers from codes for dropdown
    const uniqueIssuers = useMemo(() => {
        const issuers = new Set<string>();
        codes.forEach((code) => issuers.add(code.issuer));
        return Array.from(issuers).sort((a, b) => a.localeCompare(b));
    }, [codes]);

    if (!settings) {
        return (
            <div className="options-container">
                <div className="loading">Loading settings...</div>
            </div>
        );
    }

    return (
        <div className="options-container">
            <div className="options-header">
                <Logo />
                <h1>Duckey Settings</h1>
                <a className="guide-link" href={WELCOME_URL} target="_blank" rel="noopener noreferrer">
                    Getting started guide
                </a>
            </div>

            <div className="options-content">
                <section className="settings-section">
                    <h2>Appearance</h2>

                    <div className="setting-item">
                        <div className="setting-info">
                            <label>Theme</label>
                            <p>
                                Choose light or dark, and an accent color.
                            </p>
                        </div>
                        <div className="theme-controls">
                            <select
                                value={settings.theme}
                                onChange={(e) =>
                                    handleThemeChange(e.target.value as ThemeMode)
                                }
                                className="select-input"
                                aria-label="Light or dark"
                            >
                                <option value="system">System</option>
                                <option value="light">Light</option>
                                <option value="dark">Dark</option>
                            </select>
                            <AccentPicker
                                accent={settings.accentTheme}
                                customColor={settings.accentCustomColor}
                                onChange={handleAccentChange}
                            />
                        </div>
                    </div>
                </section>

                <section className="settings-section">
                    <h2>Autofill</h2>

                    <div className="setting-item">
                        <div className="setting-info">
                            <label>Show autofill icon</label>
                            <p>
                                Display the autofill icon on detected MFA input fields.
                            </p>
                        </div>
                        <label className="toggle">
                            <input
                                type="checkbox"
                                checked={settings.showAutofillIcon}
                                onChange={() =>
                                    handleToggle("showAutofillIcon")
                                }
                            />
                            <span className="toggle-slider"></span>
                        </label>
                    </div>

                    <div className="setting-item">
                        <div className="setting-info">
                            <label>Auto-fill single match</label>
                            <p>
                                Automatically fill when only one code matches.
                                When off, the list opens automatically on MFA fields, including when no codes match (so you can search all codes).
                            </p>
                        </div>
                        <label className="toggle">
                            <input
                                type="checkbox"
                                checked={settings.autoFillSingleMatch}
                                onChange={() =>
                                    handleToggle("autoFillSingleMatch")
                                }
                            />
                            <span className="toggle-slider"></span>
                        </label>
                    </div>

                    <div className="setting-item">
                        <div className="setting-info">
                            <label>Auto-submit forms</label>
                            <p>
                                Automatically submit the form after filling a code (on single match or when selecting a code).
                            </p>
                            {settings.autoSubmit && (
                                <p style={{ color: "#e6a23c", fontSize: "12px", marginTop: "4px" }}>
                                    ⚠️ Submits the form automatically without manual confirmation.
                                </p>
                            )}
                        </div>
                        <label className="toggle">
                            <input
                                type="checkbox"
                                checked={settings.autoSubmit}
                                onChange={() =>
                                    handleToggle("autoSubmit")
                                }
                            />
                            <span className="toggle-slider"></span>
                        </label>
                    </div>

                    <div className="setting-item">
                        <div className="setting-info">
                            <label>Suggest reporting detection problems</label>
                            <p>
                                When Duckey seems to miss a code field or pick the wrong one, offer to report it.
                                Duckey checks this on your device and sends nothing unless you choose to report.
                                It asks at most 3 times a day, and once you answer it waits a week before asking
                                on that site again (or never, after you report or choose "Don't ask on this site").
                            </p>
                            {mutedReportSites > 0 && (
                                <p className="pin-status-row" style={{ marginTop: "8px" }}>
                                    Not asking on {mutedReportSites} {mutedReportSites === 1 ? "site" : "sites"}.
                                    <button className="secondary-button" onClick={resetReportSuggestions}>
                                        Reset
                                    </button>
                                </p>
                            )}
                        </div>
                        <label className="toggle">
                            <input
                                type="checkbox"
                                checked={settings.suggestDetectionReports}
                                onChange={() =>
                                    handleToggle("suggestDetectionReports")
                                }
                            />
                            <span className="toggle-slider"></span>
                        </label>
                    </div>
                </section>

                <section className="settings-section">
                    <h2>Security</h2>

                    <div className="setting-item">
                        <div className="setting-info">
                            <label>Vault timeout</label>
                            <p>
                                Lock the vault automatically. You can always lock manually with the lock button in the popup.
                            </p>
                        </div>
                        <select
                            className="select-input"
                            value={settings.vaultTimeout}
                            onChange={(e) =>
                                saveSettings({ vaultTimeout: e.target.value as VaultTimeout })
                            }
                        >
                            <option value="never">Never</option>
                            <option value="onRestart">On browser restart</option>
                            <option value="onSystemLock">On system lock</option>
                            <option value="5">After 5 minutes</option>
                            <option value="15">After 15 minutes</option>
                            <option value="60">After 1 hour</option>
                            <option value="240">After 4 hours</option>
                        </select>
                    </div>

                    {authState?.isUnlocked && (
                        <div className="setting-item vertical">
                            <div className="setting-info">
                                <label>PIN unlock</label>
                                <p>
                                    When your vault is locked — by the lock button or an auto-lock trigger above — you can enter this PIN instead of your full password.
                                    Your Ente password always works as a fallback. The PIN is stored locally and never sent to Ente.
                                </p>
                                {settings.vaultTimeout === "never" && (
                                    <p className="setting-hint">
                                        With vault timeout set to Never, your vault only locks when you use the lock button manually.
                                    </p>
                                )}
                            </div>

                            {!showPinSetup ? (
                                <div>
                                    <div className="pin-status-row">
                                        {hasPIN ? (
                                            <>
                                                <span className="pin-status-badge">PIN enabled</span>
                                                <button
                                                    className="secondary-button"
                                                    onClick={() => {
                                                        setPinValue("");
                                                        setPinConfirm("");
                                                        setPinError(null);
                                                        setShowPinSetup(true);
                                                    }}
                                                >
                                                    Change PIN
                                                </button>
                                                <button
                                                    className="danger-button"
                                                    onClick={async () => {
                                                        await sendMessage({ type: "REMOVE_PIN" });
                                                        setHasPIN(false);
                                                    }}
                                                >
                                                    Remove PIN
                                                </button>
                                            </>
                                        ) : (
                                            <button
                                                className="secondary-button"
                                                onClick={() => {
                                                    setPinValue("");
                                                    setPinConfirm("");
                                                    setPinError(null);
                                                    setShowPinSetup(true);
                                                }}
                                            >
                                                Set PIN
                                            </button>
                                        )}
                                    </div>
                                    {hasPIN && (
                                        <div style={{ marginTop: "14px" }}>
                                            <label className="pin-checkbox-label">
                                                <input
                                                    type="checkbox"
                                                    checked={pinLockOnRestart}
                                                    onChange={async (e) => {
                                                        const newVal = e.target.checked;
                                                        setPinLockOnRestart(newVal);
                                                        const res = await sendMessage<{ success: boolean; error?: string }>({
                                                            type: "SET_PIN_LOCK_ON_RESTART",
                                                            lockOnRestart: newVal,
                                                        });
                                                        if (res && !res.success) {
                                                            setPinLockOnRestart(!newVal);
                                                        }
                                                    }}
                                                />
                                                <span>Require master password on browser restart (Recommended)</span>
                                            </label>
                                            <p className="setting-hint" style={{ marginLeft: "23px", marginTop: "2px" }}>
                                                When enabled, your PIN is only valid during the browser session. Closing the browser requires your master password once.
                                            </p>
                                        </div>
                                    )}
                                </div>
                            ) : (
                                <div className="pin-setup-form">
                                    <input
                                        type="password"
                                        inputMode="numeric"
                                        className="form-input"
                                        placeholder="Enter PIN (4–8 digits)"
                                        value={pinValue}
                                        onChange={(e) => setPinValue(e.target.value.replace(/\D/g, "").slice(0, 8))}
                                        autoFocus
                                        autoComplete="new-password"
                                    />
                                    <input
                                        type="password"
                                        inputMode="numeric"
                                        className="form-input"
                                        placeholder="Confirm PIN"
                                        value={pinConfirm}
                                        onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, "").slice(0, 8))}
                                        autoComplete="new-password"
                                    />
                                    <label className="pin-checkbox-label">
                                        <input
                                            type="checkbox"
                                            checked={pinLockOnRestart}
                                            onChange={(e) => setPinLockOnRestart(e.target.checked)}
                                        />
                                        <span>Require master password on browser restart (Recommended)</span>
                                    </label>
                                    {pinError && <p className="pin-error">{pinError}</p>}
                                    <div className="form-actions">
                                        <button
                                            className="cancel-button"
                                            onClick={() => setShowPinSetup(false)}
                                        >
                                            Cancel
                                        </button>
                                        <button
                                            className="save-button"
                                            disabled={pinSaving}
                                            onClick={async () => {
                                                setPinError(null);
                                                if (pinValue.length < 4) {
                                                    setPinError("PIN must be at least 4 digits");
                                                    return;
                                                }
                                                if (pinValue !== pinConfirm) {
                                                    setPinError("PINs do not match");
                                                    return;
                                                }
                                                setPinSaving(true);
                                                try {
                                                    const res = await sendMessage<{ success: boolean; error?: string }>({
                                                        type: "SET_PIN",
                                                        pin: pinValue,
                                                        lockOnRestart: pinLockOnRestart,
                                                    });
                                                    if (res.success) {
                                                        setHasPIN(true);
                                                        setShowPinSetup(false);
                                                        setPinValue("");
                                                        setPinConfirm("");
                                                    } else {
                                                        setPinError(res.error || "Failed to set PIN");
                                                    }
                                                } finally {
                                                    setPinSaving(false);
                                                }
                                            }}
                                        >
                                            {pinSaving ? "Saving..." : "Save PIN"}
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Turning on needs the unlocked master key; turning off doesn't */}
                    {(biometric || (authState?.isUnlocked && biometricAvailable)) && (
                        <div className="setting-item vertical">
                            <div className="setting-info">
                                <label>{biometricLabel()} unlock</label>
                                <p>
                                    Unlock your vault with {biometricLabel()} instead of your password or PIN.
                                    Your vault key is encrypted with a secret that only this device's {biometricLabel()} can produce,
                                    so it never leaves this device and is never sent to Ente. Your Ente password always works as a fallback.
                                </p>
                            </div>
                            <div className="pin-status-row">
                                {biometric ? (
                                    <>
                                        <span className="pin-status-badge">{biometricLabel()} enabled</span>
                                        <button
                                            className="danger-button"
                                            onClick={() => handleDisableBiometric().catch(console.error)}
                                        >
                                            Turn off
                                        </button>
                                    </>
                                ) : (
                                    <button
                                        className="secondary-button"
                                        disabled={biometricBusy}
                                        onClick={() => handleEnableBiometric().catch(console.error)}
                                    >
                                        {biometricBusy ? `Waiting for ${biometricLabel()}...` : `Set up ${biometricLabel()}`}
                                    </button>
                                )}
                            </div>
                            {!biometric && (
                                <p className="setting-hint" style={{ marginTop: "8px" }}>
                                    {biometricLabel()} may ask you to confirm twice while setting up.
                                </p>
                            )}
                            {biometricError && <p className="pin-error">{biometricError}</p>}
                        </div>
                    )}
                </section>

                <section className="settings-section">
                    <h2>Domain Mappings</h2>
                    <p className="section-description">
                        Custom mappings help match websites to your codes when automatic detection doesn't work.
                    </p>

                    {/* Custom Mappings */}
                    <div className="mappings-subsection">
                        <h3>Custom Mappings</h3>

                        {customMappings.length === 0 && !showAddForm ? (
                            <p className="empty-state">No custom mappings yet.</p>
                        ) : (
                            <div className="mappings-list">
                                {customMappings
                                    .sort((a, b) => b.createdAt - a.createdAt)
                                    .map((mapping) => (
                                        <div key={mapping.domain} className="mapping-item">
                                            <div className="mapping-info">
                                                <span className="mapping-domain">{mapping.domain}</span>
                                                <span className="mapping-arrow">→</span>
                                                <span className="mapping-issuer">{mapping.issuer}</span>
                                            </div>
                                            <button
                                                className="delete-button"
                                                onClick={() => handleDeleteMapping(mapping.domain)}
                                                title="Delete mapping"
                                            >
                                                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                                                    <path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z" />
                                                </svg>
                                            </button>
                                        </div>
                                    ))}
                            </div>
                        )}

                        {showAddForm ? (
                            <div className="add-mapping-form">
                                <div className="form-row">
                                    <input
                                        type="text"
                                        placeholder="Domain (e.g., mycompany.okta.com)"
                                        value={newMappingDomain}
                                        onChange={(e) => setNewMappingDomain(e.target.value)}
                                        className="form-input"
                                    />
                                </div>
                                <div className="form-row">
                                    <SearchableSelect
                                        options={uniqueIssuers}
                                        value={newMappingIssuer}
                                        onChange={setNewMappingIssuer}
                                        placeholder="Search for a code..."
                                    />
                                </div>
                                <div className="form-actions">
                                    <button
                                        className="cancel-button"
                                        onClick={() => {
                                            setShowAddForm(false);
                                            setNewMappingDomain("");
                                            setNewMappingIssuer("");
                                        }}
                                    >
                                        Cancel
                                    </button>
                                    <button
                                        className="save-button"
                                        onClick={handleAddMapping}
                                        disabled={
                                            addingMapping ||
                                            !newMappingDomain.trim() ||
                                            !newMappingIssuer
                                        }
                                    >
                                        {addingMapping ? "Saving..." : "Save"}
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <button
                                className="add-mapping-button"
                                onClick={() => setShowAddForm(true)}
                            >
                                + Add Mapping
                            </button>
                        )}
                    </div>

                    {/* Built-in Mappings */}
                    <div className="mappings-subsection builtin">
                        <button
                            className="collapse-toggle"
                            onClick={() => setShowBuiltIn(!showBuiltIn)}
                        >
                            <svg
                                width="16"
                                height="16"
                                viewBox="0 0 24 24"
                                fill="currentColor"
                                style={{
                                    transform: showBuiltIn ? "rotate(90deg)" : "rotate(0deg)",
                                    transition: "transform 0.2s",
                                }}
                            >
                                <path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />
                            </svg>
                            <h3>Built-in Mappings ({Object.keys(builtInMappings).length})</h3>
                        </button>

                        {showBuiltIn && (
                            <>
                                <div className="search-box">
                                    <input
                                        type="text"
                                        placeholder="Search built-in mappings..."
                                        value={builtInSearch}
                                        onChange={(e) => setBuiltInSearch(e.target.value)}
                                        className="search-input"
                                    />
                                </div>
                                <div className="mappings-list builtin-list">
                                    {filteredBuiltInMappings.map(([issuer, domains]) => {
                                        const isExpanded = expandedBuiltIn === issuer;
                                        return (
                                            <div
                                                key={issuer}
                                                className={`mapping-item builtin ${isExpanded ? "expanded" : ""}`}
                                                onClick={() => setExpandedBuiltIn(isExpanded ? null : issuer)}
                                            >
                                                <div className="mapping-info">
                                                    <span className="mapping-issuer">{issuer}</span>
                                                    <span className="mapping-arrow">→</span>
                                                    {isExpanded ? (
                                                        <div className="mapping-domains-expanded">
                                                            {domains.map((domain) => (
                                                                <span key={domain} className="domain-tag">
                                                                    {domain}
                                                                </span>
                                                            ))}
                                                        </div>
                                                    ) : (
                                                        <span className="mapping-domains">
                                                            {domains.join(", ")}
                                                        </span>
                                                    )}
                                                </div>
                                                <svg
                                                    className="expand-icon"
                                                    width="16"
                                                    height="16"
                                                    viewBox="0 0 24 24"
                                                    fill="currentColor"
                                                    style={{
                                                        transform: isExpanded ? "rotate(180deg)" : "rotate(0deg)",
                                                        transition: "transform 0.2s",
                                                    }}
                                                >
                                                    <path d="M7.41 8.59L12 13.17l4.59-4.58L18 10l-6 6-6-6z" />
                                                </svg>
                                            </div>
                                        );
                                    })}
                                    {filteredBuiltInMappings.length === 0 && (
                                        <p className="empty-state">No matches found.</p>
                                    )}
                                </div>
                            </>
                        )}
                    </div>
                </section>

                <section className="settings-section">
                    <h2>Server</h2>

                    <div className="setting-item vertical">
                        <div className="setting-info">
                            <label>Server URL</label>
                            <p>
                                Leave empty to use Ente Cloud. Set a custom URL for self-hosted instances.
                            </p>
                        </div>
                        <input
                            type="url"
                            className="text-input"
                            placeholder="https://api.ente.io"
                            value={settings.serverUrl || ""}
                            onChange={(e) => {
                                const newUrl = e.target.value;
                                setSettings((prev) =>
                                    prev ? { ...prev, serverUrl: newUrl } : null
                                );
                            }}
                            onBlur={() => {
                                saveSettings({ serverUrl: settings.serverUrl || "" });
                            }}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                    saveSettings({ serverUrl: settings.serverUrl || "" });
                                }
                            }}
                        />
                    </div>

                    <div className="setting-item vertical">
                        <div className="setting-info">
                            <label>Accounts URL</label>
                            <p>
                                URL of the Ente Accounts web app, used for passkeys. Leave empty to use the one your server provides.
                            </p>
                        </div>
                        <input
                            type="url"
                            className="text-input"
                            placeholder="Provided by your server"
                            value={settings.accountsUrl || ""}
                            onChange={(e) => {
                                const newUrl = e.target.value;
                                setSettings((prev) =>
                                    prev ? { ...prev, accountsUrl: newUrl } : null
                                );
                            }}
                            onBlur={() => {
                                saveSettings({ accountsUrl: settings.accountsUrl || "" });
                            }}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                    saveSettings({ accountsUrl: settings.accountsUrl || "" });
                                }
                            }}
                        />
                    </div>
                </section>

                {authState?.isLoggedIn && (
                    <section className="settings-section">
                        <h2>Account</h2>

                        <div className="setting-item">
                            <div className="setting-info">
                                <label>Logged in as</label>
                                <p>{authState.email || "Unknown"}</p>
                            </div>
                            <button
                                className="logout-button"
                                onClick={handleLogout}
                                disabled={loggingOut}
                            >
                                {loggingOut ? "Logging out..." : "Log out"}
                            </button>
                        </div>

                        <div className="setting-item">
                            <div className="setting-info">
                                <label>Sync codes</label>
                                <p>
                                    Codes sync automatically every 5 minutes.
                                </p>
                            </div>
                            <button
                                className="sync-button"
                                onClick={handleSync}
                                disabled={syncing}
                            >
                                {syncing ? "Syncing..." : syncSuccess ? "Synced!" : "Sync now"}
                            </button>
                        </div>
                    </section>
                )}

                {(saving || saved || error) && (
                    <div className="status-bar">
                        {saving && <span className="saving">Saving...</span>}
                        {saved && <span className="saved">Settings saved!</span>}
                        {error && <span className="error">{error}</span>}
                    </div>
                )}
            </div>

            <div className="options-footer">
                <p>
                    Duckey v{getExtensionVersion()} •{" "}
                    <a href={WELCOME_URL} target="_blank" rel="noopener noreferrer">
                        Guide
                    </a>
                    {" • "}
                    <a
                        href={REPO_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        GitHub
                    </a>
                    {" • "}
                    <a
                        href={NEW_ISSUE_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        Report an issue
                    </a>
                    {" • "}
                    <a
                        href="https://ente.io"
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        ente.io
                    </a>
                </p>
                <p className="options-footer-review">
                    Enjoying Duckey?{" "}
                    <a
                        href={getReviewUrl()}
                        target="_blank"
                        rel="noopener noreferrer"
                    >
                        Leave a review
                    </a>
                </p>
            </div>
        </div>
    );
};

// Logo component - Duckey duck-key mark
const Logo: React.FC = () => (
    <svg width="40" height="40" viewBox="0 0 24 24" fill="none">
        <rect width="24" height="24" rx="5.25" style={{ fill: "var(--accent)" }} />
        <path d="M6.75 10.5C4.13 9.94 1.69 10.5 1.69 12C1.69 13.5 4.13 14.06 6.75 13.5Z" fill="#F7A325" />
        <path d="M11.25 10.31H21A.75.75 0 0 1 21.75 11.06V12.56A.75.75 0 0 1 21 13.31H20.25V15.75A.56.56 0 0 1 19.69 16.31H18.56A.56.56 0 0 1 18 15.75V13.31H16.88V14.81A.56.56 0 0 1 16.31 15.38H15.19A.56.56 0 0 1 14.63 14.81V13.31H11.25Z" fill="#FFF6E0" />
        <circle cx="9" cy="11.81" r="5.06" fill="#FFF6E0" />
        <circle cx="9.38" cy="10.31" r="0.94" fill="#0A5048" />
    </svg>
);

/**
 * Inline autofill icon and dropdown component.
 * Appears inside the MFA input field like LastPass.
 * Renders in a Shadow DOM for style isolation.
 */
import React, { useEffect, useState, useRef, useCallback, useMemo } from "react";
import { createRoot, type Root } from "react-dom/client";
import { generateOTPs, getProgress } from "@shared/otp";
import { prettyFormatCode } from "@shared/code";
import { ACCENT_COLORS, getResolvedAccentColor, getResolvedTheme } from "@shared/useTheme";
import { renderDuckeyIconDataUrl } from "@shared/icon";
import { browser, sendMessage } from "@shared/browser";
import type { AuthState, Code, DetectionProblem, DomainMatch } from "@shared/types";
import { answerReportSuggestion } from "./reportSuggestions";

type ResolvedTheme = "light" | "dark";

// Theme color definitions
const themeColors = {
    dark: {
        background: "#1B1B1B",
        backgroundHover: "#252525",
        textPrimary: "#FFFFFF",
        textMuted: "rgba(255, 255, 255, 0.70)",
        textFaint: "rgba(255, 255, 255, 0.50)",
        stroke: "rgba(255, 255, 255, 0.12)",
        success: "#4CAF50",
    },
    light: {
        background: "#FFFFFF",
        backgroundHover: "#F5F5F5",
        textPrimary: "#000000",
        textMuted: "rgba(0, 0, 0, 0.60)",
        textFaint: "rgba(0, 0, 0, 0.50)",
        stroke: "rgba(0, 0, 0, 0.12)",
        success: "#4CAF50",
    },
};

type DropdownView = "matches" | "search" | "confirm";

interface DropdownProps {
    matches: DomainMatch[];
    timeOffset: number;
    onFill: (code: string) => void;
    onClose: () => void;
    theme: ResolvedTheme;
    accentColor: string;
    domain: string;
}

const Dropdown: React.FC<DropdownProps> = ({
    matches,
    timeOffset,
    onFill,
    onClose,
    theme,
    accentColor,
    domain,
}) => {
    const [otps, setOtps] = useState<Map<string, string>>(new Map());
    const [progress, setProgress] = useState<Map<string, number>>(new Map());
    const [view, setView] = useState<DropdownView>("matches");
    const [allCodes, setAllCodes] = useState<Code[]>([]);
    const [searchQuery, setSearchQuery] = useState("");
    const [selectedCode, setSelectedCode] = useState<Code | null>(null);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const dropdownRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);

    // Load all codes when switching to search view
    useEffect(() => {
        if (view === "search" && allCodes.length === 0) {
            sendMessage<{ success: boolean; data?: { codes: Code[] } }>({
                type: "GET_CODES",
            }).then((response) => {
                if (response?.success && response.data?.codes) {
                    setAllCodes(response.data.codes);
                }
            });
        }
    }, [view, allCodes.length]);

    // Focus search input when entering search view
    useEffect(() => {
        if (view === "search" && searchInputRef.current) {
            setTimeout(() => searchInputRef.current?.focus(), 100);
        }
    }, [view]);

    // Get codes to display based on view (memoized to prevent infinite re-renders)
    const displayCodes = useMemo(() => {
        if (view === "matches") {
            return matches.map((m) => m.code);
        }
        return allCodes.filter((code) => {
            if (!searchQuery.trim()) return true;
            const query = searchQuery.toLowerCase();
            return (
                code.issuer.toLowerCase().includes(query) ||
                code.account?.toLowerCase().includes(query)
            );
        });
    }, [view, matches, allCodes, searchQuery]);

    // Update OTPs every second
    useEffect(() => {
        const updateOtps = () => {
            const newOtps = new Map<string, string>();
            const newProgress = new Map<string, number>();

            displayCodes.forEach((code) => {
                const [otp] = generateOTPs(code, timeOffset);
                newOtps.set(code.id, otp);
                newProgress.set(code.id, getProgress(code, timeOffset));
            });

            setOtps(newOtps);
            setProgress(newProgress);
        };

        updateOtps();
        const interval = setInterval(updateOtps, 1000);

        return () => clearInterval(interval);
    }, [displayCodes, timeOffset]);

    // Close on outside click
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
                onClose();
            }
        };

        const timeoutId = setTimeout(() => {
            document.addEventListener("mousedown", handleClickOutside, false);
        }, 100);

        return () => {
            clearTimeout(timeoutId);
            document.removeEventListener("mousedown", handleClickOutside, false);
        };
    }, [onClose]);

    // Handle code selection from search
    const handleSelectCode = useCallback((code: Code) => {
        const otp = otps.get(code.id) || "";
        // If user was in search view (no matches), offer to save mapping
        if (matches.length === 0) {
            setSelectedCode(code);
            setView("confirm");
        } else {
            onFill(otp);
        }
    }, [matches.length, onFill, otps]);

    // Handle confirming the fill (with or without saving mapping)
    const handleConfirmFill = useCallback(async (saveMapping: boolean) => {
        if (!selectedCode) return;

        const otp = otps.get(selectedCode.id) || generateOTPs(selectedCode, timeOffset)[0];

        if (saveMapping) {
            setSaving(true);
            try {
                await sendMessage({
                    type: "ADD_CUSTOM_MAPPING",
                    mapping: {
                        domain,
                        issuer: selectedCode.issuer,
                    },
                });
                setSaved(true);
                setTimeout(() => {
                    onFill(otp);
                }, 500);
            } catch (e) {
                console.error("Failed to save mapping:", e);
                onFill(otp);
            } finally {
                setSaving(false);
            }
        } else {
            onFill(otp);
        }
    }, [selectedCode, otps, timeOffset, domain, onFill]);

    const colors = { ...themeColors[theme], accent: accentColor };

    const styles: Record<string, React.CSSProperties> = {
        dropdown: {
            position: "absolute",
            top: "100%",
            right: 0,
            marginTop: "4px",
            minWidth: "300px",
            maxWidth: "340px",
            backgroundColor: colors.background,
            borderRadius: "8px",
            boxShadow: "0 4px 20px rgba(0, 0, 0, 0.3)",
            border: `1px solid ${colors.stroke}`,
            overflow: "hidden",
            zIndex: 2147483647,
            fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        },
        header: {
            display: "flex",
            alignItems: "center",
            padding: "12px 16px",
            borderBottom: `1px solid ${colors.stroke}`,
            gap: "8px",
            backgroundColor: colors.background,
        },
        headerText: {
            fontSize: "14px",
            fontWeight: 600,
            color: colors.textPrimary,
            flex: 1,
        },
        backButton: {
            background: "none",
            border: "none",
            cursor: "pointer",
            padding: "4px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: colors.textMuted,
        },
        searchContainer: {
            padding: "8px 16px",
            borderBottom: `1px solid ${colors.stroke}`,
        },
        searchInput: {
            width: "100%",
            padding: "8px 12px",
            fontSize: "14px",
            border: `1px solid ${colors.stroke}`,
            borderRadius: "6px",
            backgroundColor: colors.background,
            color: colors.textPrimary,
            outline: "none",
            boxSizing: "border-box",
        },
        list: {
            maxHeight: "280px",
            overflowY: "auto",
            padding: "8px",
        },
        item: {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 16px",
            cursor: "pointer",
            transition: "background-color 0.15s",
            borderRadius: "8px",
            marginBottom: "4px",
            backgroundColor: "transparent",
        },
        itemInfo: {
            flex: 1,
            minWidth: 0,
            marginRight: "16px",
        },
        issuer: {
            fontSize: "15px",
            fontWeight: 600,
            color: colors.textPrimary,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            marginBottom: "2px",
        },
        account: {
            fontSize: "13px",
            fontWeight: 500,
            color: colors.textFaint,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
        },
        otpContainer: {
            display: "flex",
            flexDirection: "column",
            alignItems: "flex-end",
            gap: "4px",
        },
        otp: {
            fontSize: "18px",
            fontWeight: 600,
            color: colors.textPrimary,
            letterSpacing: "0.02em",
        },
        progressBarContainer: {
            width: "50px",
            height: "3px",
            backgroundColor: colors.stroke,
            borderRadius: "2px",
            overflow: "hidden",
        },
        progressBar: {
            height: "100%",
            backgroundColor: colors.accent,
            transition: "width 1s linear",
        },
        empty: {
            padding: "24px 16px",
            textAlign: "center",
            color: colors.textFaint,
            fontSize: "14px",
            fontWeight: 500,
        },
        searchAllButton: {
            display: "block",
            width: "calc(100% - 32px)",
            margin: "0 16px 16px",
            padding: "10px 16px",
            fontSize: "14px",
            fontWeight: 600,
            color: "#FFFFFF",
            backgroundColor: colors.accent,
            border: "none",
            borderRadius: "6px",
            cursor: "pointer",
            textAlign: "center",
        },
        confirmContainer: {
            padding: "16px",
        },
        confirmText: {
            fontSize: "14px",
            color: colors.textPrimary,
            marginBottom: "12px",
            lineHeight: 1.5,
        },
        confirmDomain: {
            fontWeight: 600,
            color: colors.accent,
        },
        confirmIssuer: {
            fontWeight: 600,
        },
        buttonRow: {
            display: "flex",
            gap: "8px",
        },
        confirmButton: {
            flex: 1,
            padding: "10px 16px",
            fontSize: "14px",
            fontWeight: 600,
            border: "none",
            borderRadius: "6px",
            cursor: "pointer",
        },
        saveButton: {
            backgroundColor: colors.accent,
            color: "#FFFFFF",
        },
        skipButton: {
            backgroundColor: colors.stroke,
            color: colors.textPrimary,
        },
        savedMessage: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            padding: "16px",
            color: colors.success,
            fontSize: "14px",
            fontWeight: 600,
        },
    };

    // Render confirmation view
    if (view === "confirm" && selectedCode) {
        if (saved) {
            return (
                <div ref={dropdownRef} style={styles.dropdown}>
                    <div style={styles.header}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                            <rect width="24" height="24" rx="5.25" fill={colors.accent} />
                            <path d="M6.75 10.5C4.13 9.94 1.69 10.5 1.69 12C1.69 13.5 4.13 14.06 6.75 13.5Z" fill="#F7A325" />
                            <path d="M11.25 10.31H21A.75.75 0 0 1 21.75 11.06V12.56A.75.75 0 0 1 21 13.31H20.25V15.75A.56.56 0 0 1 19.69 16.31H18.56A.56.56 0 0 1 18 15.75V13.31H16.88V14.81A.56.56 0 0 1 16.31 15.38H15.19A.56.56 0 0 1 14.63 14.81V13.31H11.25Z" fill="#FFF6E0" />
                            <circle cx="9" cy="11.81" r="5.06" fill="#FFF6E0" />
                            <circle cx="9.38" cy="10.31" r="0.94" fill="#0A5048" />
                        </svg>
                        <span style={styles.headerText}>Duckey</span>
                    </div>
                    <div style={styles.savedMessage}>
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                            <path
                                d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"
                                fill={colors.success}
                            />
                        </svg>
                        Mapping saved!
                    </div>
                </div>
            );
        }

        return (
            <div ref={dropdownRef} style={styles.dropdown}>
                <div style={styles.header}>
                    <button
                        style={styles.backButton}
                        onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setView("search");
                        }}
                        title="Back to search"
                    >
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" />
                        </svg>
                    </button>
                    <span style={styles.headerText}>Save Mapping?</span>
                </div>
                <div style={styles.confirmContainer}>
                    <p style={styles.confirmText}>
                        Remember <span style={styles.confirmIssuer}>{selectedCode.issuer}</span> for{" "}
                        <span style={styles.confirmDomain}>{domain}</span>?
                    </p>
                    <div style={styles.buttonRow}>
                        <button
                            style={{ ...styles.confirmButton, ...styles.skipButton }}
                            onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleConfirmFill(false);
                            }}
                            disabled={saving}
                        >
                            Just fill
                        </button>
                        <button
                            style={{ ...styles.confirmButton, ...styles.saveButton }}
                            onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                handleConfirmFill(true);
                            }}
                            disabled={saving}
                        >
                            {saving ? "Saving..." : "Save & fill"}
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // Render search view
    if (view === "search") {
        return (
            <div ref={dropdownRef} style={styles.dropdown}>
                <div style={styles.header}>
                    {matches.length > 0 && (
                        <button
                            style={styles.backButton}
                            onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setView("matches");
                            }}
                            title="Back to matches"
                        >
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z" />
                            </svg>
                        </button>
                    )}
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                        <rect width="24" height="24" rx="5.25" fill={colors.accent} />
                        <path d="M6.75 10.5C4.13 9.94 1.69 10.5 1.69 12C1.69 13.5 4.13 14.06 6.75 13.5Z" fill="#F7A325" />
                        <path d="M11.25 10.31H21A.75.75 0 0 1 21.75 11.06V12.56A.75.75 0 0 1 21 13.31H20.25V15.75A.56.56 0 0 1 19.69 16.31H18.56A.56.56 0 0 1 18 15.75V13.31H16.88V14.81A.56.56 0 0 1 16.31 15.38H15.19A.56.56 0 0 1 14.63 14.81V13.31H11.25Z" fill="#FFF6E0" />
                        <circle cx="9" cy="11.81" r="5.06" fill="#FFF6E0" />
                        <circle cx="9.38" cy="10.31" r="0.94" fill="#0A5048" />
                    </svg>
                    <span style={styles.headerText}>Search All Codes</span>
                </div>
                <div style={styles.searchContainer}>
                    <input
                        ref={searchInputRef}
                        type="text"
                        placeholder="Search by name or account..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        onKeyDown={(e) => e.stopPropagation()}
                        onKeyUp={(e) => e.stopPropagation()}
                        onKeyPress={(e) => e.stopPropagation()}
                        style={styles.searchInput}
                    />
                </div>
                <div style={styles.list}>
                    {displayCodes.length === 0 ? (
                        <div style={styles.empty}>
                            {allCodes.length === 0 ? "Loading codes..." : "No codes found"}
                        </div>
                    ) : (
                        displayCodes.map((code) => (
                            <div
                                key={code.id}
                                style={styles.item}
                                onMouseDown={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    handleSelectCode(code);
                                }}
                                onMouseEnter={(e) => {
                                    (e.currentTarget as HTMLDivElement).style.backgroundColor = colors.backgroundHover;
                                }}
                                onMouseLeave={(e) => {
                                    (e.currentTarget as HTMLDivElement).style.backgroundColor = "transparent";
                                }}
                            >
                                <div style={styles.itemInfo}>
                                    <div style={styles.issuer}>{code.issuer}</div>
                                    {code.account && (
                                        <div style={styles.account}>{code.account}</div>
                                    )}
                                </div>
                                <div style={styles.otpContainer}>
                                    <div style={styles.otp}>
                                        {prettyFormatCode(otps.get(code.id) || "")}
                                    </div>
                                    <div style={styles.progressBarContainer}>
                                        <div
                                            style={{
                                                ...styles.progressBar,
                                                width: `${(progress.get(code.id) || 0) * 100}%`,
                                            }}
                                        />
                                    </div>
                                </div>
                            </div>
                        ))
                    )}
                </div>
            </div>
        );
    }

    // Render matches view (default)
    return (
        <div ref={dropdownRef} style={styles.dropdown}>
            <div style={styles.header}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                    <rect width="24" height="24" rx="5.25" fill={colors.accent} />
                    <path d="M6.75 10.5C4.13 9.94 1.69 10.5 1.69 12C1.69 13.5 4.13 14.06 6.75 13.5Z" fill="#F7A325" />
                    <path d="M11.25 10.31H21A.75.75 0 0 1 21.75 11.06V12.56A.75.75 0 0 1 21 13.31H20.25V15.75A.56.56 0 0 1 19.69 16.31H18.56A.56.56 0 0 1 18 15.75V13.31H16.88V14.81A.56.56 0 0 1 16.31 15.38H15.19A.56.56 0 0 1 14.63 14.81V13.31H11.25Z" fill="#FFF6E0" />
                    <circle cx="9" cy="11.81" r="5.06" fill="#FFF6E0" />
                    <circle cx="9.38" cy="10.31" r="0.94" fill="#0A5048" />
                </svg>
                <span style={styles.headerText}>Duckey</span>
            </div>
            <div style={styles.list}>
                {matches.length === 0 ? (
                    <div style={styles.empty}>No matching codes found</div>
                ) : (
                    matches.map(({ code }) => (
                        <div
                            key={code.id}
                            style={styles.item}
                            onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                const otp = otps.get(code.id) || "";
                                onFill(otp);
                            }}
                            onMouseEnter={(e) => {
                                (e.currentTarget as HTMLDivElement).style.backgroundColor = colors.backgroundHover;
                            }}
                            onMouseLeave={(e) => {
                                (e.currentTarget as HTMLDivElement).style.backgroundColor = "transparent";
                            }}
                        >
                            <div style={styles.itemInfo}>
                                <div style={styles.issuer}>{code.issuer}</div>
                                {code.account && (
                                    <div style={styles.account}>{code.account}</div>
                                )}
                            </div>
                            <div style={styles.otpContainer}>
                                <div style={styles.otp}>
                                    {prettyFormatCode(otps.get(code.id) || "")}
                                </div>
                                <div style={styles.progressBarContainer}>
                                    <div
                                        style={{
                                            ...styles.progressBar,
                                            width: `${(progress.get(code.id) || 0) * 100}%`,
                                        }}
                                    />
                                </div>
                            </div>
                        </div>
                    ))
                )}
            </div>
            {matches.length === 0 && (
                <button
                    style={styles.searchAllButton}
                    onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setView("search");
                    }}
                >
                    Search all codes
                </button>
            )}
        </div>
    );
};

interface AuthPromptDropdownProps {
    needsLogin: boolean;
    onClose: () => void;
    theme: ResolvedTheme;
    accentColor: string;
}

const AuthPromptDropdown: React.FC<AuthPromptDropdownProps> = ({
    needsLogin,
    onClose,
    theme,
    accentColor,
}) => {
    const dropdownRef = useRef<HTMLDivElement>(null);

    // Close on outside click
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
                onClose();
            }
        };
        const timeoutId = setTimeout(() => {
            document.addEventListener("mousedown", handleClickOutside, false);
        }, 100);
        return () => {
            clearTimeout(timeoutId);
            document.removeEventListener("mousedown", handleClickOutside, false);
        };
    }, [onClose]);

    const handleAction = async () => {
        if (needsLogin) {
            await sendMessage({ type: "OPEN_LOGIN_PAGE" });
        } else {
            await sendMessage({ type: "OPEN_POPUP" });
        }
        onClose();
    };

    const colors = { ...themeColors[theme], accent: accentColor };

    const styles: Record<string, React.CSSProperties> = {
        dropdown: {
            position: "absolute",
            top: "100%",
            right: 0,
            marginTop: "4px",
            minWidth: "280px",
            maxWidth: "320px",
            backgroundColor: colors.background,
            borderRadius: "8px",
            boxShadow: "0 4px 20px rgba(0, 0, 0, 0.3)",
            border: `1px solid ${colors.stroke}`,
            overflow: "hidden",
            zIndex: 2147483647,
            fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        },
        header: {
            display: "flex",
            alignItems: "center",
            padding: "12px 16px",
            borderBottom: `1px solid ${colors.stroke}`,
            gap: "8px",
            backgroundColor: colors.background,
        },
        headerText: {
            fontSize: "14px",
            fontWeight: 600,
            color: colors.textPrimary,
            flex: 1,
        },
        body: {
            padding: "16px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
        },
        message: {
            fontSize: "13px",
            color: colors.textMuted,
            lineHeight: 1.45,
            margin: 0,
        },
        button: {
            width: "100%",
            padding: "10px 16px",
            fontSize: "14px",
            fontWeight: 600,
            color: "#FFFFFF",
            backgroundColor: colors.accent,
            border: "none",
            borderRadius: "6px",
            cursor: "pointer",
        },
    };

    return (
        <div ref={dropdownRef} style={styles.dropdown}>
            <div style={styles.header}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none">
                    <rect width="24" height="24" rx="5.25" fill={colors.accent} />
                    <path d="M6.75 10.5C4.13 9.94 1.69 10.5 1.69 12C1.69 13.5 4.13 14.06 6.75 13.5Z" fill="#F7A325" />
                    <path d="M11.25 10.31H21A.75.75 0 0 1 21.75 11.06V12.56A.75.75 0 0 1 21 13.31H20.25V15.75A.56.56 0 0 1 19.69 16.31H18.56A.56.56 0 0 1 18 15.75V13.31H16.88V14.81A.56.56 0 0 1 16.31 15.38H15.19A.56.56 0 0 1 14.63 14.81V13.31H11.25Z" fill="#FFF6E0" />
                    <circle cx="9" cy="11.81" r="5.06" fill="#FFF6E0" />
                    <circle cx="9.38" cy="10.31" r="0.94" fill="#0A5048" />
                </svg>
                <span style={styles.headerText}>
                    {needsLogin ? "Duckey" : "Vault Locked"}
                </span>
            </div>
            <div style={styles.body}>
                <p style={styles.message}>
                    {needsLogin
                        ? "Sign in to your Ente account to autofill 2FA codes."
                        : "Vault Locked — Click to unlock in extension"}
                </p>
                <button
                    type="button"
                    style={styles.button}
                    onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        handleAction();
                    }}
                >
                    {needsLogin ? "Log in" : "Unlock Vault"}
                </button>
            </div>
        </div>
    );
};

const SUGGESTION_TEXT: Record<DetectionProblem, { title: string; message: string }> = {
    "auto-fill-loop": {
        title: "Auto-fill paused",
        message:
            "Duckey filled this field several times in a row, so it may be the wrong field. Click the icon to fill a code yourself, or report the field so detection can be fixed.",
    },
    "missed-field": {
        title: "Did Duckey miss this field?",
        message:
            "You entered a code here, but Duckey didn't recognize this as a code field. If it's a code from your authenticator, reporting the field helps fix detection.",
    },
    "wrong-field": {
        title: "Wrong field?",
        message:
            "Duckey filled a code here, but this field looks like it wanted something else. Reporting it helps fix detection.",
    },
};

/** How a suggestion card was closed */
type SuggestionClose = "reported" | "not-now" | "never";

interface ReportSuggestionCardProps {
    problem: DetectionProblem;
    onClose: (how: SuggestionClose) => void;
    theme: ResolvedTheme;
    accentColor: string;
    /** In its own host next to a field, rather than under the autofill icon */
    standalone?: boolean;
}

/**
 * Offers to open the "Report a problem" page when Duckey notices it probably
 * missed a field, picked the wrong one, or kept filling one. Reporting only
 * opens the report page for the user to review; nothing is sent from here.
 */
const ReportSuggestionCard: React.FC<ReportSuggestionCardProps> = ({
    problem,
    onClose,
    theme,
    accentColor,
    standalone = false,
}) => {
    const promptRef = useRef<HTMLDivElement>(null);

    // Close on outside click
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            const prompt = promptRef.current;
            if (!prompt) return;
            // The shadow root is closed, so clicks inside it reach the document
            // retargeted to its host; those aren't outside clicks
            const host = (prompt.getRootNode() as ShadowRoot).host;
            if (e.target !== host && !prompt.contains(e.target as Node)) {
                onClose("not-now");
            }
        };
        const timeoutId = setTimeout(() => {
            document.addEventListener("mousedown", handleClickOutside, false);
        }, 100);
        return () => {
            clearTimeout(timeoutId);
            document.removeEventListener("mousedown", handleClickOutside, false);
        };
    }, [onClose]);

    const colors = { ...themeColors[theme], accent: accentColor };

    const styles: Record<string, React.CSSProperties> = {
        prompt: {
            ...(standalone
                ? { position: "relative" }
                : { position: "absolute", top: "100%", right: 0, marginTop: "4px" }),
            boxSizing: "border-box",
            width: "280px",
            padding: "14px 16px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            backgroundColor: colors.background,
            borderRadius: "8px",
            boxShadow: "0 4px 20px rgba(0, 0, 0, 0.3)",
            border: `1px solid ${colors.stroke}`,
            zIndex: 2147483647,
            fontFamily: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
        },
        title: {
            fontSize: "14px",
            fontWeight: 600,
            color: colors.textPrimary,
            margin: 0,
        },
        message: {
            fontSize: "13px",
            color: colors.textMuted,
            lineHeight: 1.45,
            margin: 0,
        },
        actions: {
            display: "flex",
            gap: "8px",
        },
        primary: {
            flex: 1,
            padding: "8px 12px",
            fontSize: "13px",
            fontWeight: 600,
            color: "#FFFFFF",
            backgroundColor: colors.accent,
            border: "none",
            borderRadius: "6px",
            cursor: "pointer",
        },
        link: {
            alignSelf: "flex-start",
            padding: 0,
            fontSize: "12px",
            color: colors.textMuted,
            backgroundColor: "transparent",
            border: "none",
            textDecoration: "underline",
            cursor: "pointer",
        },
        secondary: {
            padding: "8px 12px",
            fontSize: "13px",
            fontWeight: 500,
            color: colors.textPrimary,
            backgroundColor: "transparent",
            border: `1px solid ${colors.stroke}`,
            borderRadius: "6px",
            cursor: "pointer",
        },
    };

    return (
        <div ref={promptRef} style={styles.prompt}>
            <p style={styles.title}>{SUGGESTION_TEXT[problem].title}</p>
            <p style={styles.message}>{SUGGESTION_TEXT[problem].message}</p>
            <div style={styles.actions}>
                <button
                    type="button"
                    style={styles.primary}
                    onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        sendMessage({ type: "REPORT_DETECTION_PROBLEM", source: problem }).catch(() => {});
                        onClose("reported");
                    }}
                >
                    Report this field
                </button>
                <button
                    type="button"
                    style={styles.secondary}
                    onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onClose("not-now");
                    }}
                >
                    Not now
                </button>
            </div>
            <button
                type="button"
                style={styles.link}
                onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onClose("never");
                }}
            >
                Don't ask on this site
            </button>
        </div>
    );
};

interface AutofillIconProps {
    matches: DomainMatch[];
    timeOffset: number;
    onFill: (code: string, userInitiated?: boolean) => void;
    inputElement: HTMLInputElement;
    autoFillSingleMatch: boolean;
    domain: string;
    authState?: AuthState;
    openOnShow?: boolean;
    autoFillPaused?: boolean;
    /** Show the "Auto-fill paused" report suggestion (already claimed by the caller) */
    suggestPausedReport?: boolean;
}

const AutofillIcon: React.FC<AutofillIconProps> = ({
    matches,
    timeOffset,
    onFill,
    inputElement,
    autoFillSingleMatch,
    domain,
    authState,
    openOnShow = false,
    autoFillPaused = false,
    suggestPausedReport = false,
}) => {
    // Treat unknown auth state as authenticated so we never block on a missing field.
    const isAuthenticated = !authState || (authState.isLoggedIn && authState.isUnlocked);
    const needsLogin = !!authState && !authState.isLoggedIn;
    // A lone match gets filled without asking (paused after repeated automatic fills)
    const willAutoFill =
        isAuthenticated && autoFillSingleMatch && !autoFillPaused && matches.length === 1;

    // While paused, a lone match keeps the dropdown closed like it would when
    // auto-filling, so a wrongly detected field doesn't keep popping it open
    const shouldAutoOpenDropdown =
        isAuthenticated &&
        !(autoFillSingleMatch && matches.length === 1) &&
        (matches.length > 0 || !autoFillSingleMatch);
    // openOnShow (explicit request, e.g. the context menu) opens even with no
    // matches or a locked vault; a lone match is still filled directly if allowed
    const [isOpen, setIsOpen] = useState(() =>
        openOnShow ? !willAutoFill : shouldAutoOpenDropdown
    );
    // Auto-fill would have filled a lone match but is paused, and the caller
    // got the go-ahead to suggest a report
    const [showPausedPrompt, setShowPausedPrompt] = useState(suggestPausedReport);
    const closePausedPrompt = useCallback((how: SuggestionClose = "not-now") => {
        // "Report" is recorded by the report message itself
        if (how !== "reported") answerReportSuggestion(how);
        setShowPausedPrompt(false);
    }, []);
    const [theme, setTheme] = useState<ResolvedTheme>("dark");
    const [accentColor, setAccentColor] = useState(ACCENT_COLORS.duckey);
    // Packaged icon for the default accent, otherwise draw it in the user's color
    const iconSrc = useMemo(
        () =>
            accentColor === ACCENT_COLORS.duckey
                ? browser.runtime.getURL("assets/icons/icon32.png")
                : renderDuckeyIconDataUrl(accentColor, 40),
        [accentColor]
    );
    const containerRef = useRef<HTMLDivElement>(null);

    // Load theme on mount
    useEffect(() => {
        getResolvedTheme().then(setTheme);
        getResolvedAccentColor().then(setAccentColor);
    }, []);

    // Auto-fill if single match and setting enabled
    useEffect(() => {
        if (willAutoFill) {
            const { code } = matches[0]!;
            const [otp] = generateOTPs(code, timeOffset);
            // Small delay to let the UI render
            setTimeout(() => {
                onFill(otp, false);
            }, 100);
        }
    }, [matches, timeOffset, onFill, willAutoFill]);

    const handleIconClick = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (showPausedPrompt) closePausedPrompt("not-now");
        setIsOpen(!isOpen);
    };

    const handleFill = (code: string) => {
        onFill(code);
        setIsOpen(false);
    };

    const iconTitle = isAuthenticated
        ? "Duckey - Click to autofill"
        : needsLogin
            ? "Duckey - Click to log in"
            : "Duckey - Click to unlock";

    const styles: Record<string, React.CSSProperties> = {
        container: {
            position: "relative",
            display: "inline-flex",
            alignItems: "center",
            zIndex: 2147483647,
        },
        iconButton: {
            width: "24px",
            height: "24px",
            borderRadius: "5px",
            backgroundColor: "transparent",
            border: "none",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 0,
            transition: "transform 0.15s, box-shadow 0.15s",
            boxShadow: "0 2px 6px rgba(0, 0, 0, 0.25)",
            overflow: "hidden",
        },
        iconImage: {
            borderRadius: "4px",
            filter: isAuthenticated ? "none" : "grayscale(1)",
            opacity: isAuthenticated ? 1 : 0.5,
            transition: "filter 0.15s, opacity 0.15s",
        },
    };

    return (
        <div ref={containerRef} style={styles.container}>
            <button
                style={styles.iconButton}
                onClick={handleIconClick}
                onMouseEnter={(e) => {
                    (e.currentTarget as HTMLButtonElement).style.transform = "scale(1.05)";
                }}
                onMouseLeave={(e) => {
                    (e.currentTarget as HTMLButtonElement).style.transform = "scale(1)";
                }}
                title={iconTitle}
            >
                {/* 32px+ source rendered at 20px stays sharp on HiDPI displays */}
                <img
                    src={iconSrc}
                    alt="Duckey"
                    width="20"
                    height="20"
                    style={styles.iconImage}
                />
            </button>
            {isOpen && isAuthenticated && (
                <Dropdown
                    matches={matches}
                    timeOffset={timeOffset}
                    onFill={handleFill}
                    onClose={() => setIsOpen(false)}
                    theme={theme}
                    accentColor={accentColor}
                    domain={domain}
                />
            )}
            {showPausedPrompt && !isOpen && (
                <ReportSuggestionCard
                    problem="auto-fill-loop"
                    onClose={closePausedPrompt}
                    theme={theme}
                    accentColor={accentColor}
                />
            )}
            {isOpen && !isAuthenticated && (
                <AuthPromptDropdown
                    needsLogin={needsLogin}
                    onClose={() => setIsOpen(false)}
                    theme={theme}
                    accentColor={accentColor}
                />
            )}
        </div>
    );
};

// Interface for shadow host with cleanup handler
interface ShadowHostWithCleanup extends HTMLDivElement {
    _cleanup?: () => void;
}

// Global state for popup management
let iconRoot: Root | null = null;
let iconWrapper: HTMLDivElement | null = null;
let shadowHost: ShadowHostWithCleanup | null = null;

/**
 * Position the icon relative to an anchor input.
 * - "inside": overlay on the right edge of the input (default for single inputs).
 * - "outside": place to the right of the input with a small gap (used for
 *   split single-digit inputs that are too narrow for an inset icon).
 */
const positionIcon = (
    anchorElement: HTMLInputElement,
    placement: "inside" | "outside" = "inside"
): void => {
    if (!shadowHost) return;

    const rect = anchorElement.getBoundingClientRect();
    const scrollX = window.scrollX;
    const scrollY = window.scrollY;

    const iconSize = 24;
    const padding = 4;
    const top = rect.top + scrollY + (rect.height - iconSize) / 2;
    const left = placement === "outside"
        ? rect.right + scrollX + padding
        : rect.right + scrollX - iconSize - padding;

    shadowHost.style.position = "absolute";
    shadowHost.style.top = `${top}px`;
    shadowHost.style.left = `${left}px`;
    shadowHost.style.zIndex = "2147483647";
};

/**
 * Show the autofill icon next to an input field.
 */
export const showPopup = (
    matches: DomainMatch[],
    timeOffset: number,
    onFill: (code: string, userInitiated?: boolean) => void,
    inputElement?: HTMLInputElement,
    autoFillSingleMatch = false,
    authState?: AuthState,
    {
        placement = "inside",
        openOnShow = false,
        autoFillPaused = false,
        suggestPausedReport = false,
    }: {
        placement?: "inside" | "outside";
        openOnShow?: boolean;
        autoFillPaused?: boolean;
        suggestPausedReport?: boolean;
    } = {}
): void => {
    // Remove existing icon
    hidePopup();

    if (!inputElement) return;

    // Get current domain
    const domain = window.location.hostname;

    // Create shadow host
    shadowHost = document.createElement("div");
    shadowHost.id = "ente-auth-icon-host";
    shadowHost.style.cssText = "all: initial; position: absolute; z-index: 2147483647;";

    const shadow = shadowHost.attachShadow({ mode: "closed" });

    // Create wrapper inside shadow DOM
    iconWrapper = document.createElement("div");
    shadow.appendChild(iconWrapper);

    // Mount React component
    iconRoot = createRoot(iconWrapper);
    iconRoot.render(
        <AutofillIcon
            matches={matches}
            timeOffset={timeOffset}
            onFill={onFill}
            inputElement={inputElement}
            autoFillSingleMatch={autoFillSingleMatch}
            domain={domain}
            authState={authState}
            openOnShow={openOnShow}
            autoFillPaused={autoFillPaused}
            suggestPausedReport={suggestPausedReport}
        />
    );

    document.body.appendChild(shadowHost);

    // Position the icon
    positionIcon(inputElement, placement);

    // Reposition on scroll/resize
    const handleReposition = () => positionIcon(inputElement, placement);
    window.addEventListener("scroll", handleReposition, true);
    window.addEventListener("resize", handleReposition);

    // Store cleanup handlers
    shadowHost._cleanup = () => {
        window.removeEventListener("scroll", handleReposition, true);
        window.removeEventListener("resize", handleReposition);
    };
};

/**
 * Hide and cleanup the icon.
 */
export const hidePopup = (): void => {
    if (shadowHost) {
        // Run cleanup handlers
        if (shadowHost._cleanup) {
            shadowHost._cleanup();
        }
    }
    if (iconRoot) {
        iconRoot.unmount();
        iconRoot = null;
    }
    if (shadowHost && shadowHost.parentNode) {
        shadowHost.parentNode.removeChild(shadowHost);
        shadowHost = null;
    }
    iconWrapper = null;
};

/**
 * Check if popup is currently visible.
 */
export const isPopupVisible = (): boolean => {
    return shadowHost !== null;
};

// The standalone report suggestion, shown next to a field Duckey didn't attach to
let suggestionHost: ShadowHostWithCleanup | null = null;
let suggestionRoot: Root | null = null;

const StandaloneSuggestion: React.FC<{ problem: DetectionProblem; onClose: (how: SuggestionClose) => void }> = ({
    problem,
    onClose,
}) => {
    const [theme, setTheme] = useState<ResolvedTheme | null>(null);
    const [accentColor, setAccentColor] = useState(ACCENT_COLORS.duckey);
    useEffect(() => {
        getResolvedAccentColor().then(setAccentColor);
        getResolvedTheme().then(setTheme);
    }, []);
    // Wait for the theme so the card doesn't flash in the wrong colors
    if (!theme) return null;
    return (
        <ReportSuggestionCard
            problem={problem}
            onClose={onClose}
            theme={theme}
            accentColor={accentColor}
            standalone
        />
    );
};

const positionSuggestion = (anchor: HTMLElement): void => {
    if (!suggestionHost) return;
    const rect = anchor.getBoundingClientRect();
    const cardWidth = 280;
    const gutter = 8;
    // Below the field, left-aligned, kept inside the viewport horizontally
    const left = Math.max(gutter, Math.min(rect.left, document.documentElement.clientWidth - cardWidth - gutter));
    suggestionHost.style.top = `${rect.bottom + window.scrollY + 6}px`;
    suggestionHost.style.left = `${left + window.scrollX}px`;
};

/**
 * Show a report suggestion under a field. Marks the suggestion dismissed for
 * this site once the user answers it in any way.
 */
export const showReportSuggestion = (anchor: HTMLElement, problem: DetectionProblem): void => {
    hideReportSuggestion();

    suggestionHost = document.createElement("div");
    suggestionHost.id = "ente-auth-suggestion-host";
    suggestionHost.style.cssText = "all: initial; position: absolute; z-index: 2147483647;";
    const shadow = suggestionHost.attachShadow({ mode: "closed" });
    const wrapper = document.createElement("div");
    shadow.appendChild(wrapper);

    const close = (how: SuggestionClose) => {
        // "Report" is recorded by the report message itself
        if (how !== "reported") answerReportSuggestion(how);
        hideReportSuggestion();
    };
    suggestionRoot = createRoot(wrapper);
    suggestionRoot.render(<StandaloneSuggestion problem={problem} onClose={close} />);
    document.body.appendChild(suggestionHost);

    positionSuggestion(anchor);
    const reposition = () => positionSuggestion(anchor);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    suggestionHost._cleanup = () => {
        window.removeEventListener("scroll", reposition, true);
        window.removeEventListener("resize", reposition);
    };
};

export const hideReportSuggestion = (): void => {
    suggestionHost?._cleanup?.();
    // Unmount after the current event: closing is triggered from inside the card
    const root = suggestionRoot;
    suggestionRoot = null;
    if (root) setTimeout(() => root.unmount(), 0);
    suggestionHost?.remove();
    suggestionHost = null;
};

/**
 * A parsed representation of an OTP code URI.
 */
export interface Code {
    /** A unique id for the corresponding "auth entity" in our system. */
    id: string;
    /** The type of the code. */
    type: "totp" | "hotp" | "steam";
    /** The user's account or email for which this code is used. */
    account?: string;
    /** The name of the entity that issued this code. */
    issuer: string;
    /**
     * Length of the generated OTP.
     */
    length: number;
    /**
     * The time period (in seconds) for which a single OTP generated from this
     * code remains valid.
     */
    period: number;
    /** The (HMAC) algorithm used by the OTP generator. */
    algorithm: "sha1" | "sha256" | "sha512";
    /**
     * HOTP counter.
     * Only valid for HOTP codes.
     */
    counter?: number;
    /**
     * The secret that is used to drive the OTP generator.
     * Base32 encoded.
     */
    secret: string;
    /**
     * Optional metadata containing Ente specific metadata.
     */
    codeDisplay: CodeDisplay | undefined;
    /** The original string from which this code was generated. */
    uriString: string;
}

export interface CodeDisplay {
    /** True if this code is in the Trash. */
    trashed?: boolean;
    /** True if this code has been pinned by the user. */
    pinned?: boolean;
    /** User-provided note or description for this code. */
    note?: string;
    /** Tags for organizing codes. */
    tags?: string[];
}

/**
 * Theme mode for the extension.
 */
export type ThemeMode = "light" | "dark" | "system";

/**
 * Accent color scheme: Duckey's mallard green, the Ente Auth purple, or a
 * user-picked color (see `accentCustomColor`).
 */
export type AccentTheme = "duckey" | "ente" | "custom";

/**
 * When the vault should auto-lock. Minute values are string representations
 * of the idle threshold in minutes.
 */
export type VaultTimeout = "never" | "onRestart" | "onSystemLock" | "5" | "15" | "60" | "240";

/**
 * Auth codes and time offset from sync.
 */
export interface AuthCodesAndTimeOffset {
    codes: Code[];
    /** Approximate correction (milliseconds) for TOTP derivation. */
    timeOffset?: number;
}

/**
 * Extension settings stored in local storage.
 */
export interface ExtensionSettings {
    /** Show autofill icon on MFA fields. Default: true */
    showAutofillIcon: boolean;
    /** Automatically fill when single match found. Default: false */
    autoFillSingleMatch: boolean;
    /** Automatically submit form after autofill (on click or single match). Default: false */
    autoSubmit: boolean;
    /** Sync interval in minutes. Default: 5 */
    syncInterval: number;
    /** Theme mode. Default: "system" */
    theme: ThemeMode;
    /** Accent color scheme. Default: "duckey" */
    accentTheme: AccentTheme;
    /** Hex color used when accentTheme is "custom". Default: "#2F6FDE" */
    accentCustomColor: string;
    /** When the vault auto-locks. Default: "onRestart" for new installs; installs that predate this setting fall back to "never" */
    vaultTimeout: VaultTimeout;
    /** Custom server URL for self-hosted instances. Empty string means use Ente Cloud. */
    serverUrl: string;
    /** Custom accounts URL for passkey verification. Empty string means use the URL the server provides. */
    accountsUrl: string;
    /** Sort order for codes list. Default: "issuer" */
    sortOrder: "issuer" | "account" | "recent";
    /**
     * Offer to report a field when Duckey seems to have missed it or picked
     * the wrong one (checked on the device; nothing is sent unless the user
     * reports). Default: true
     */
    suggestDetectionReports: boolean;
}

/**
 * Default extension settings.
 */
export const defaultSettings: ExtensionSettings = {
    showAutofillIcon: true,
    autoFillSingleMatch: false,
    autoSubmit: false,
    syncInterval: 5,
    theme: "system",
    accentTheme: "duckey",
    accentCustomColor: "#2F6FDE",
    vaultTimeout: "onRestart",
    serverUrl: "",
    accountsUrl: "",
    sortOrder: "issuer",
    suggestDetectionReports: true,
};

/**
 * Form data for creating/updating a code.
 */
export interface CodeFormData {
    issuer: string;
    account?: string;
    secret: string;
    type: "totp" | "hotp" | "steam";
    algorithm: "sha1" | "sha256" | "sha512";
    digits: number;
    period: number;
    counter?: number;
    codeDisplay?: CodeDisplay;
}

/**
 * Parsed QR code data.
 */
export interface ParsedQRCode {
    uri: string;
    issuer: string;
    account?: string;
    secret: string;
    type: "totp" | "hotp" | "steam";
    algorithm: "sha1" | "sha256" | "sha512";
    digits: number;
    period: number;
    counter?: number;
}

/**
 * Message types for communication between extension components.
 */
export type ExtensionMessage =
    | { type: "GET_CODES"; forceSync?: boolean }
    | { type: "GET_CODES_FOR_DOMAIN"; domain: string }
    | { type: "SYNC_CODES" }
    | { type: "LOGIN"; token: string; keyAttributes: KeyAttributes }
    | { type: "LOGIN_COMPLETE"; token: string; email: string; keyAttributes: KeyAttributes; masterKey: string }
    | { type: "OPEN_LOGIN_PAGE" }
    | { type: "OPEN_POPUP" }
    | { type: "LOGOUT" }
    | { type: "LOCK" }
    | { type: "UNLOCK"; password: string }
    | { type: "UNLOCK_WITH_PIN"; pin: string }
    | { type: "SET_PIN"; pin: string; lockOnRestart?: boolean }
    | { type: "SET_PIN_LOCK_ON_RESTART"; lockOnRestart: boolean }
    | { type: "REMOVE_PIN" }
    | { type: "ENABLE_BIOMETRIC"; credentialId: string; prfSalt: string; prfOutput: string }
    | { type: "DISABLE_BIOMETRIC" }
    | { type: "UNLOCK_WITH_BIOMETRIC"; prfOutput: string }
    | { type: "GET_AUTH_STATE" }
    | { type: "GET_SETTINGS" }
    | { type: "SET_SETTINGS"; settings: Partial<ExtensionSettings> }
    | { type: "FILL_CODE"; code: string; tabId: number }
    | { type: "GET_CUSTOM_MAPPINGS" }
    | { type: "ADD_CUSTOM_MAPPING"; mapping: Omit<CustomDomainMapping, "createdAt"> }
    | { type: "DELETE_CUSTOM_MAPPING"; domain: string }
    | { type: "CREATE_CODE"; code: CodeFormData }
    | { type: "UPDATE_CODE"; id: string; code: CodeFormData }
    | { type: "DELETE_CODE"; id: string }
    | { type: "SCAN_QR_FROM_PAGE" }
    | { type: "CLAIM_WELCOME_GUIDE" }
    | { type: "GET_PROBLEM_REPORT" }
    | { type: "REPORT_DETECTION_PROBLEM"; source: DetectionProblem }
    | { type: "IS_OWN_CODE"; value: string }
    // Report suggestions; the site is taken from the sending tab
    | { type: "CAN_SUGGEST_REPORT" }
    | { type: "CLAIM_REPORT_SUGGESTION" }
    | { type: "ANSWER_REPORT_SUGGESTION"; answer: "not-now" | "never" }
    | { type: "GET_REPORT_SUGGESTION_STATS" }
    | { type: "RESET_REPORT_SUGGESTIONS" };

/**
 * Response types for extension messages.
 */
export type ExtensionResponse =
    | { success: true; data?: unknown }
    | { success: false; error: string; lockedOut?: boolean };

/**
 * Authentication state.
 */
export interface AuthState {
    isLoggedIn: boolean;
    isUnlocked: boolean;
    email?: string;
    hasPIN: boolean;
    pinRequiresPassword?: boolean;
    pinLockOnRestart?: boolean;
    /** Set when biometric unlock is turned on; what a page needs to ask for the PRF output */
    biometric?: BiometricConfig;
}

/**
 * The non-secret half of biometric unlock: which platform credential to ask
 * for, and the PRF input whose output wraps the master key.
 */
export interface BiometricConfig {
    /** Credential ID, base64 */
    credentialId: string;
    /** PRF input, base64 */
    prfSalt: string;
}

/**
 * Key attributes for deriving the master key.
 */
export interface KeyAttributes {
    kekSalt: string;
    opsLimit: number;
    memLimit: number;
    encryptedKey: string;
    keyDecryptionNonce: string;
    publicKey: string;
    encryptedSecretKey: string;
    secretKeyDecryptionNonce: string;
}

/**
 * Encrypted box result.
 */
export interface EncryptedBox {
    encryptedData: string;
    nonce: string;
}

/**
 * Encrypted blob result.
 */
export interface EncryptedBlob {
    encryptedData: string;
    decryptionHeader: string;
}

/**
 * Authenticator entity key from remote.
 */
export interface AuthenticatorEntityKey {
    encryptedKey: string;
    header: string;
}

/**
 * Match result for domain matching.
 */
export interface DomainMatch {
    code: Code;
    confidence: number;
}

/**
 * Custom domain mapping created by the user.
 */
export interface CustomDomainMapping {
    /** The domain to match, e.g., "mycompany.okta.com" */
    domain: string;
    /** The issuer name to match, e.g., "Okta - Work" (matches Code.issuer) */
    issuer: string;
    /** Timestamp when the mapping was created, for sorting */
    createdAt: number;
}

/**
 * MFA field detection result.
 */
export interface MFAFieldDetection {
    element: HTMLInputElement;
    confidence: number;
    type: "single" | "split";
    splitInputs?: HTMLInputElement[];
}

/**
 * SRP attributes returned by the server.
 */
export interface SRPAttributes {
    srpUserID: string;
    srpSalt: string;
    memLimit: number;
    opsLimit: number;
    kekSalt: string;
    isEmailMFAEnabled: boolean;
}

/**
 * Response from SRP verification.
 */
export interface SRPVerificationResponse {
    id: number;
    keyAttributes?: KeyAttributes;
    encryptedToken?: string;
    token?: string;
    srpM2: string;
    twoFactorSessionID?: string;
    passkeySessionID?: string;
    /**
     * Accounts app to verify the passkey on, sent with passkeySessionID. The
     * server picks it per user (accounts.ente.com, or accounts.ente.io for
     * passkeys registered before Ente's domain move).
     */
    accountsUrl?: string;
    twoFactorSessionIDV2?: string;
}

/**
 * Response from email verification.
 */
export interface EmailVerificationResponse {
    id: number;
    keyAttributes?: KeyAttributes;
    encryptedToken?: string;
    token?: string;
    twoFactorSessionID?: string;
    passkeySessionID?: string;
    /**
     * Accounts app to verify the passkey on, sent with passkeySessionID. The
     * server picks it per user (accounts.ente.com, or accounts.ente.io for
     * passkeys registered before Ente's domain move).
     */
    accountsUrl?: string;
    twoFactorSessionIDV2?: string;
}

/**
 * Response from two-factor authorization.
 */
export interface TwoFactorAuthorizationResponse {
    id: number;
    keyAttributes: KeyAttributes;
    encryptedToken: string;
}

/**
 * Why the detector did or didn't treat an input as an MFA field.
 */
export interface FieldDiagnosis {
    /** Why the input was never scored, or null if it was scored */
    skipped: string | null;
    /** Single-input confidence (0-1); 0 when skipped or excluded */
    confidence: number;
    /** Whether an SMS/email/backup-code pattern excluded the field */
    excluded: boolean;
    /** Which check excluded it and the word it matched, e.g. 'label matched "sms"' */
    exclusionReason: string | null;
    /** Whether the input is one box of a detected split (one digit per box) field */
    inSplitGroup: boolean;
    /** Whether this input is the field Duckey would attach to */
    isBestMatch: boolean;
}

/**
 * Structure of an input field for a bug report. Never includes its value.
 */
export interface ReportedField {
    type: string;
    name?: string;
    id?: string;
    autocomplete?: string;
    inputmode?: string;
    maxlength?: number;
    pattern?: string;
    placeholder?: string;
    ariaLabel?: string;
    label?: string;
    inShadowRoot: boolean;
    /** The field's opening tag without its value, long attribute values shortened */
    openingTag?: string;
    /** Up to 4 parent elements, nearest first, as tag#id.class (no text) */
    ancestors?: string[];
    diagnosis?: FieldDiagnosis;
}

/**
 * What the content script collects for a "Report a problem" bug report.
 */
export interface PageReport {
    hostname: string;
    url: string;
    inIframe: boolean;
    heading?: string;
    /** The field the user right-clicked, or the one a detection-problem prompt is about */
    target?: ReportedField;
    /** The field Duckey detected on its own, if any */
    detected?: {
        kind: "single" | "split";
        boxes?: number;
        confidence: number;
        /** Omitted when it's the same as the target */
        field?: ReportedField;
    };
    formInputs: {
        scope: "form" | "page";
        total: number;
        fields: { type: string; autocomplete?: string; maxlength?: number }[];
    };
}

/**
 * A full bug report as shown on the report page.
 */
/**
 * Detection problems Duckey notices on its own and offers to report:
 * - "auto-fill-loop": auto-fill was paused after filling the same field repeatedly
 * - "missed-field": the user entered one of their codes in a field Duckey didn't detect
 * - "wrong-field": Duckey's code went into a field the user then filled with something else
 */
export type DetectionProblem = "auto-fill-loop" | "missed-field" | "wrong-field";

/**
 * Why a problem report has no page details.
 * - restricted: a page extensions can't script (browser pages, extension stores)
 * - not-loaded: Duckey's content script isn't in the tab, usually because the
 *   tab was open before Duckey was installed or updated
 * - error: the content script threw while collecting the details
 */
export type PageUnavailableReason =
    | { reason: "restricted" }
    | { reason: "not-loaded" }
    | { reason: "error"; message: string };

/** What the content script sends back for COLLECT_PAGE_REPORT */
export type PageReportResponse = PageReport | { error: string };

export interface ProblemReport {
    /** "field" / "page": started from the right-click menu */
    source: "field" | "page" | DetectionProblem;
    createdAt: number;
    extensionVersion: string;
    userAgent: string;
    /** Missing when Duckey couldn't read the page; pageUnavailable says why */
    page?: PageReport;
    pageUnavailable?: PageUnavailableReason;
    tabUrl?: string;
    settings?: Pick<ExtensionSettings, "showAutofillIcon" | "autoFillSingleMatch" | "autoSubmit">;
    /** Matches for the site; issuer names are left out */
    matches?: { count: number; topConfidence?: number } | "locked";
}

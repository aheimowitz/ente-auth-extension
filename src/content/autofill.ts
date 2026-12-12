/**
 * Auto-fill functionality for MFA codes.
 */
import type { MFAFieldDetection } from "@shared/types";

/**
 * Maximum number of automatic (non-user-initiated) submit attempts per page
 * path. Prevents a failing submission that reloads the page from looping and
 * tripping site rate limits / anti-bot checks.
 */
const MAX_AUTO_SUBMIT_ATTEMPTS = 2;

/**
 * SessionStorage key for tracking auto-submit attempts on the current page.
 */
const SUBMIT_ATTEMPTS_KEY = "ente_auth_submit_attempts";

/**
 * Get the number of auto-submit attempts recorded for the current page path.
 */
const getSubmitAttempts = (): number => {
    try {
        const data = sessionStorage.getItem(SUBMIT_ATTEMPTS_KEY);
        if (!data) return 0;
        const parsed = JSON.parse(data) as { path?: string; count?: number };
        return parsed.path === window.location.pathname ? parsed.count || 0 : 0;
    } catch {
        return 0;
    }
};

/**
 * Increment the auto-submit attempt counter for the current page path.
 */
const incrementSubmitAttempts = (): void => {
    try {
        sessionStorage.setItem(
            SUBMIT_ATTEMPTS_KEY,
            JSON.stringify({
                path: window.location.pathname,
                count: getSubmitAttempts() + 1,
            })
        );
    } catch {
        // Ignore storage errors (e.g. sandboxed iframes)
    }
};

/**
 * Automatic (non-user-initiated) fills allowed per site within
 * AUTO_FILL_WINDOW_MS. When the detector picks the wrong field (e.g. an email
 * or SMS-code input), the page often clears or re-renders it, which makes the
 * extension detect it again and refill it forever. Past this limit the icon
 * still shows, but filling needs a click (issue #76).
 */
const MAX_AUTO_FILLS_PER_WINDOW = 2;
const AUTO_FILL_WINDOW_MS = 60_000;

/**
 * SessionStorage key for timestamps of recent automatic fills. sessionStorage
 * is per-origin and per-tab and survives reloads, so attempts that reload the
 * page are still counted.
 */
const AUTO_FILL_ATTEMPTS_KEY = "ente_auth_auto_fill_attempts";

// Used when sessionStorage is unavailable, so the limit still applies until reload
let inMemoryAutoFills: number[] = [];

const getRecentAutoFills = (): number[] => {
    const cutoff = Date.now() - AUTO_FILL_WINDOW_MS;
    let stored: unknown = inMemoryAutoFills;
    try {
        const data = sessionStorage.getItem(AUTO_FILL_ATTEMPTS_KEY);
        if (data) stored = JSON.parse(data);
    } catch {
        // Fall back to the in-memory list
    }
    if (!Array.isArray(stored)) return [];
    return stored.filter((t): t is number => typeof t === "number" && t > cutoff);
};

/**
 * Whether another automatic fill is allowed on this site right now.
 */
export const canAutoFill = (): boolean =>
    getRecentAutoFills().length < MAX_AUTO_FILLS_PER_WINDOW;

/**
 * Record an automatic fill. Returns false (and records nothing) if the limit
 * is already reached, in which case the caller should not fill.
 */
export const recordAutoFill = (): boolean => {
    const recent = getRecentAutoFills();
    if (recent.length >= MAX_AUTO_FILLS_PER_WINDOW) {
        console.log("[Ente Auth] Auto-fill paused: too many automatic fills on this site");
        return false;
    }
    const updated = [...recent, Date.now()];
    inMemoryAutoFills = updated;
    try {
        sessionStorage.setItem(AUTO_FILL_ATTEMPTS_KEY, JSON.stringify(updated));
    } catch {
        // Storage unavailable (e.g. sandboxed iframe): the in-memory list applies
    }
    return true;
};

/**
 * Fill an MFA code into the detected field(s) and optionally submit.
 * Only submits if autoSubmit is explicitly enabled.
 * Non-user-initiated fills are capped at MAX_AUTO_SUBMIT_ATTEMPTS.
 */
export const fillCode = (
    detection: MFAFieldDetection,
    code: string,
    autoSubmit: boolean,
    userInitiated = true
): void => {
    if (detection.type === "split" && detection.splitInputs) {
        fillSplitInputs(detection.splitInputs, code);
    } else {
        fillSingleInput(detection.element, code);
    }

    // Auto-submit if autoSubmit is enabled, after a short delay to let frameworks process the input
    if (autoSubmit) {
        if (userInitiated || getSubmitAttempts() < MAX_AUTO_SUBMIT_ATTEMPTS) {
            incrementSubmitAttempts();
            setTimeout(() => {
                clickSubmitButton(detection.element);
            }, 100);
        } else {
            console.log("[Ente Auth] Auto-submit skipped: max attempts reached for this page");
        }
    }
};

/**
 * Fill a single input field.
 */
const fillSingleInput = (input: HTMLInputElement, code: string): void => {
    // Focus the input
    input.focus();

    // Set the value
    setNativeValue(input, code);

    // Trigger input events to notify frameworks
    triggerInputEvents(input);
};

/**
 * Fill split inputs (one character per field).
 */
const fillSplitInputs = (inputs: HTMLInputElement[], code: string): void => {
    const digits = code.split("");

    inputs.forEach((input, index) => {
        if (index < digits.length) {
            input.focus();
            setNativeValue(input, digits[index]!);
            triggerInputEvents(input);
        }
    });

    // Focus the last filled input
    if (inputs.length > 0) {
        const lastIndex = Math.min(digits.length - 1, inputs.length - 1);
        inputs[lastIndex]?.focus();
    }
};

/**
 * Set an input's value through the HTMLInputElement prototype setter. React
 * wraps the value property on each input to remember the last value it saw;
 * assigning input.value goes through that wrapper, so React then treats the
 * input event as no change and keeps its own (empty) state. That left
 * React code boxes, like login.coinbase.com's (issue #84), looking filled
 * while the page still saw no code.
 */
const setNativeValue = (input: HTMLInputElement, value: string): void => {
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (nativeSetter) {
        nativeSetter.call(input, value);
    } else {
        input.value = value;
    }
};

/**
 * Trigger input events to notify frameworks (React, Vue, Angular, etc.).
 */
const triggerInputEvents = (input: HTMLInputElement): void => {
    // Create and dispatch events
    // composed lets the events leave a shadow root, for frameworks that listen
    // above the component that holds the input
    const inputEvent = new Event("input", { bubbles: true, cancelable: true, composed: true });
    const changeEvent = new Event("change", { bubbles: true, cancelable: true, composed: true });

    input.dispatchEvent(inputEvent);
    input.dispatchEvent(changeEvent);

    // Also trigger keydown/keyup for some frameworks
    input.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, composed: true })
    );
    input.dispatchEvent(
        new KeyboardEvent("keyup", { bubbles: true, cancelable: true, composed: true })
    );
};

/**
 * Clear an MFA field.
 */
export const clearField = (detection: MFAFieldDetection): void => {
    if (detection.type === "split" && detection.splitInputs) {
        detection.splitInputs.forEach((input) => {
            setNativeValue(input, "");
            triggerInputEvents(input);
        });
    } else {
        setNativeValue(detection.element, "");
        triggerInputEvents(detection.element);
    }
};


/**
 * Words that mark a button as submitting the code. Latin-script words match
 * whole words only, so "go" doesn't match "Código" and "ok" doesn't match
 * "Bloquear". CJK words match anywhere in the text.
 */
const SUBMIT_WORDS = [
    // English
    "submit", "verify", "confirm", "continue", "next", "sign in", "signin",
    "login", "log in", "authenticate", "send", "done", "ok", "go", "enter",
    "validate",
    // Spanish / Portuguese
    "verificar", "validar", "confirmar", "continuar", "siguiente", "enviar",
    "aceptar", "ingresar", "iniciar sesión", "entrar", "acceder", "próximo",
    "avançar",
    // French
    "vérifier", "valider", "confirmer", "continuer", "suivant", "envoyer",
    "se connecter",
    // German
    "bestätigen", "weiter", "anmelden", "senden", "prüfen", "überprüfen",
    // Italian
    "verifica", "conferma", "continua", "avanti", "invia", "accedi",
];
const SUBMIT_WORDS_CJK = [
    // Chinese
    "验证", "确认", "提交", "继续", "登录", "登入", "下一步",
    // Japanese
    "確認", "送信", "ログイン", "次へ",
    // Korean
    "확인", "제출", "로그인", "다음",
];

/**
 * Words that mark a button that must never be clicked to submit a code:
 * it cancels, goes back, closes the dialog, resends the code or switches
 * to another method.
 */
const NEGATIVE_WORDS = [
    // English
    "cancel", "back", "close", "dismiss", "resend", "send again",
    "send new", "new code", "skip", "not now", "later", "another",
    "different", "other", "help", "sign up", "register", "log out",
    "logout", "sign out",
    // Spanish / Portuguese
    "cancelar", "volver", "atrás", "regresar", "cerrar", "reenviar",
    "enviar de nuevo", "nuevo código", "omitir", "ahora no", "otro",
    "otra", "ayuda", "salir", "voltar", "fechar", "novo código",
    // French
    "annuler", "retour", "fermer", "renvoyer", "passer", "autre", "aide",
    // German
    "abbrechen", "zurück", "schließen", "erneut", "überspringen",
    "andere", "hilfe",
    // Italian
    "annulla", "indietro", "chiudi", "reinvia", "salta", "altro", "aiuto",
];
const NEGATIVE_WORDS_CJK = [
    "取消", "返回", "关闭", "重新发送", "キャンセル", "戻る", "閉じる",
    "再送", "취소", "뒤로", "닫기", "재전송",
];
const NEGATIVE_ATTR_PATTERNS = ["cancel", "close", "dismiss", "back", "resend"];

const escapeRegExp = (s: string): string =>
    s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const wordsRegExp = (words: string[]): RegExp =>
    new RegExp(
        `(?<![\\p{L}\\p{N}])(?:${words.map(escapeRegExp).join("|")})(?![\\p{L}\\p{N}])`,
        "u"
    );

const SUBMIT_RE = wordsRegExp(SUBMIT_WORDS);
const NEGATIVE_RE = wordsRegExp(NEGATIVE_WORDS);

/** The visible label of a button: its text, value, aria-label and title. */
const buttonLabels = (element: HTMLElement): string[] => {
    const labels = [
        element.textContent,
        element instanceof HTMLInputElement ? element.value : null,
        element.getAttribute("aria-label"),
        element.getAttribute("title"),
    ];
    return labels
        .map((l) => l?.toLowerCase().replace(/\s+/g, " ").trim() ?? "")
        .filter((l) => l.length > 0);
};

const matchesWords = (labels: string[], re: RegExp, cjk: string[]): boolean =>
    labels.some((l) => re.test(l) || cjk.some((w) => l.includes(w)));

/**
 * Check if a button cancels, goes back, closes, resends or switches method.
 * Such a button is never clicked by auto-submit (issue #85).
 */
const isNegativeButton = (element: HTMLElement): boolean => {
    if (element.getAttribute("type")?.toLowerCase() === "reset") return true;
    if (matchesWords(buttonLabels(element), NEGATIVE_RE, NEGATIVE_WORDS_CJK)) return true;
    const id = element.id?.toLowerCase() || "";
    const name = element.getAttribute("name")?.toLowerCase() || "";
    return NEGATIVE_ATTR_PATTERNS.some((p) => id.includes(p) || name.includes(p));
};

/**
 * Check if an element looks like a submit button based on text/attributes.
 */
const isLikelySubmitButton = (element: HTMLElement): boolean => {
    if (isNegativeButton(element)) return false;

    if (matchesWords(buttonLabels(element), SUBMIT_RE, SUBMIT_WORDS_CJK)) {
        return true;
    }

    // Check for primary/submit button classes
    const className =
        (typeof element.className === "string" ? element.className : "").toLowerCase();
    const id = element.id?.toLowerCase() || "";
    const primaryClassPatterns = [
        "submit", "primary", "btn-primary", "cta", "action",
        "continue", "next", "confirm"
    ];
    for (const pattern of primaryClassPatterns) {
        if (className.includes(pattern) || id.includes(pattern)) {
            return true;
        }
    }

    return false;
};

const isDisabled = (element: HTMLElement): boolean =>
    element.hasAttribute("disabled") ||
    element.getAttribute("aria-disabled") === "true";

const isVisible = (element: HTMLElement): boolean => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
};

const isClickable = (element: HTMLElement): boolean =>
    !isDisabled(element) && isVisible(element);

/**
 * Find and click the submit button associated with an MFA input.
 * Buttons that cancel, go back, close or resend are never clicked.
 */
const clickSubmitButton = (input: HTMLInputElement): void => {
    // Strategy 1: Find submit button in the same form
    const form = input.closest("form");
    if (form) {
        const candidates = Array.from(
            form.querySelectorAll<HTMLButtonElement | HTMLInputElement>(
                'button, input[type="submit"], input[type="image"]'
            )
        ).filter((b) => isClickable(b) && !isNegativeButton(b));

        // Explicit submit buttons, and buttons without a type (which submit
        // the form by default)
        const submitButton = candidates.find((b) => {
            const type = b.getAttribute("type")?.toLowerCase();
            return type === "submit" || type === "image" ||
                (b instanceof HTMLButtonElement && !type);
        });
        if (submitButton) {
            console.log("[Ente Auth] Clicking submit button in form:", buttonLabels(submitButton)[0]);
            submitButton.click();
            return;
        }

        // Any other button in the form that reads like a submit button
        const likely = candidates.find((b) => isLikelySubmitButton(b));
        if (likely) {
            console.log("[Ente Auth] Clicking likely submit button in form:", buttonLabels(likely)[0]);
            likely.click();
            return;
        }
    }

    // Strategy 2: Walk up the DOM to find buttons in parent containers
    let container: HTMLElement | null = input.parentElement;

    // Walk up to 10 levels looking for buttons
    for (let i = 0; i < 10 && container; i++) {
        // Look for buttons and button-like elements
        const clickables = container.querySelectorAll<HTMLElement>(
            'button, input[type="submit"], input[type="button"], a[role="button"], [role="button"]'
        );

        for (const element of clickables) {
            if (isClickable(element) && isLikelySubmitButton(element)) {
                console.log("[Ente Auth] Clicking button:", buttonLabels(element)[0]);
                element.click();
                return;
            }
        }

        container = container.parentElement;
    }

    // Strategy 3: Look for any visible primary-looking button on the page
    const allButtons = document.querySelectorAll<HTMLElement>(
        'button, input[type="submit"], a[role="button"], [role="button"]'
    );

    for (const button of allButtons) {
        if (isClickable(button) && isLikelySubmitButton(button)) {
            console.log("[Ente Auth] Clicking visible submit button:", buttonLabels(button)[0]);
            button.click();
            return;
        }
    }

    // Strategy 4: Submit the form directly if we found one
    if (form) {
        console.log("[Ente Auth] Submitting form directly");
        form.requestSubmit();
        return;
    }

    console.log("[Ente Auth] No submit button found");
};

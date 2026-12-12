/**
 * MFA field detection algorithm.
 * Detects input fields likely asking for MFA codes.
 */
import type { MFAFieldDetection, FieldDiagnosis } from "@shared/types";

/**
 * Attribute patterns that suggest MFA input (used in name/id/class).
 * These are typically code-level identifiers, so mostly English.
 * Note: Generic terms like "code" are excluded to avoid false positives.
 */
const MFA_ATTRIBUTE_PATTERNS = [
    "otp",
    "totp",
    "hotp",
    "mfa",
    "2fa",
    "twofa",
    "two-factor",
    "twofactor",
    "verification-code",
    "verificationcode",
    "verify-code",
    "verifycode",
    "auth-code",
    "authcode",
    // Specific *-token combinations only; bare "token" matches too many things
    // (personal access tokens, API tokens, bearer tokens, CSRF tokens, etc.)
    "auth-token",
    "authtoken",
    "2fa-token",
    "mfa-token",
    "otp-token",
    "totp-token",
    "twofa-token",
    "twofactor-token",
    "two-factor-token",
    "authenticator",
    "security-code",
    "securitycode",
    "pin-code",
    "pincode",
    "passcode",
    "one-time",
    "onetime",
    "otc",
    "fudis",
];

/**
 * Patterns that indicate the field is NOT for MFA (promo codes, etc.).
 * These take priority over MFA patterns.
 */
const EXCLUSION_PATTERNS = [
    "promo",
    "promotion",
    "promotional",
    "coupon",
    "discount",
    "voucher",
    "gift",
    "giftcard",
    "gift-card",
    "referral",
    "refer",
    "invite",
    "invitation",
    "redeem",
    "reward",
    "loyalty",
    "offer",
    "deal",
    "signup",
    "sign-up",
    "newsletter",
    "subscribe",
    "captcha",
    "recaptcha",
    "postal",
    "zip",
    "zipcode",
    "zip-code",
    "phone",
    "mobile",
    "sms",
    "sms-code",
    "smscode",
    "text-code",
    "textcode",
    "text-message",
    "textmessage",
    "phone-code",
    "phonecode",
    "phone-otp",
    "phoneotp",
    "phone-verification",
    "phone-verify",
    "email-code",
    "emailcode",
    "email-otp",
    "emailotp",
    "email-verification",
    "email-verify",
    "magic-link",
    "magiclink",
    "by-sms",
    "by-text",
    "by-email",
    "via-sms",
    "via-text",
    "via-email",
    "sms-marketing",
    // Developer/API credentials that look superficially like MFA inputs
    // (e.g. GitHub Personal Access Token displayed in a text field).
    "personal-access-token",
    "personalaccesstoken",
    "personal access token",
    "access-token",
    "accesstoken",
    "access token",
    "api-token",
    "apitoken",
    "api token",
    "api-key",
    "apikey",
    "api key",
    "bearer-token",
    "bearertoken",
    "bearer token",
    "refresh-token",
    "refreshtoken",
    "refresh token",
    "oauth-token",
    "oauthtoken",
    "oauth token",
    "secret-key",
    "secretkey",
    "secret key",
    "private-key",
    "privatekey",
    "private key",
    "deploy-key",
    "deploy key",
    "client-secret",
    "client secret",
    "client-id",
    "client id",
    "webhook-secret",
    "webhook secret",
    // Card security codes, often labelled "Security code" at checkout
    "cvv",
    "cvc",
    "card-security",
    "cardsecurity",
    // A YubiKey types its own 44-character OTP into the field
    "yubikey",
    "yubico",
];

/**
 * autocomplete tokens for data that is never a 2FA code: payment cards,
 * addresses, birthdays, phone numbers, email. A checkout's CVC is often
 * labelled "Security code", and an Indian postal "PIN code" is six digits.
 */
const NON_MFA_AUTOCOMPLETE_TOKEN = /^(cc-|postal-code$|street-address$|address-|country|bday|tel|email$|transaction-|new-password$)/;

/**
 * Label/placeholder/nearby-text patterns that indicate the code is delivered
 * out-of-band (SMS/email/voice) rather than from a TOTP authenticator app.
 * Checked against labels, placeholders, aria-labels and nearby container text.
 */
const OOB_LABEL_PATTERNS = [
    // English
    "text message",
    "sms",
    "via text",
    "via sms",
    "by text",
    "by sms",
    "by email",
    "via email",
    "by phone",
    "via phone",
    "text you",
    "texted you",
    "texted to",
    "text to",
    "sent to your phone",
    "sent to your mobile",
    "sent to your email",
    "sent you a text",
    "sent you an email",
    "sent you an sms",
    "check your phone",
    "check your text",
    "check your email",
    "check your inbox",
    "code we sent",
    "code sent to",
    "code we emailed",
    "code we texted",
    "we emailed",
    "we texted",
    "we just sent",
    "we've sent",
    "we have sent",
    "we'll text",
    "we will text",
    "we'll email",
    "we will email",
    "phone number ending",
    "ending in",
    "was sent to",
    "been sent to",
    "not received the code",
    "not received a code",
    "haven't received",
    "didn't receive",
    "did not receive",
    "resend",

    // Spanish
    "mensaje de texto",
    "te enviamos un sms",
    "código enviado",
    "enviado a tu correo",
    "enviado a tu teléfono",

    // French
    "message texte",
    "par sms",
    "par e-mail",
    "envoyé à votre",

    // German
    "per sms",
    "per e-mail",
    "an ihre telefonnummer",
    "an ihre e-mail",

    // Italian
    "messaggio di testo",
    "via sms",
    "via e-mail",
    "inviato al tuo",
];

/**
 * The OOB_LABEL_PATTERNS phrases that say a code has been sent. Checked in the
 * text just before the input's form or field group, where a heading like
 * "Check your inbox" sits outside the form; the looser phrases ("sms",
 * "resend") would catch TOTP pages that only offer SMS as another option.
 */
const OOB_DELIVERY_PATTERNS = [
    "we sent",
    "we've sent",
    "we have sent",
    "we just sent",
    "code we sent",
    "code sent to",
    "was sent to",
    "been sent to",
    "we emailed",
    "we texted",
    "texted you",
    "sent you a text",
    "sent you an email",
    "sent you an sms",
    "check your inbox",
    "check your email",
    "check your phone",
    "check your text",
];

/**
 * EXCLUSION_PATTERNS for the id/class of the form around the input. Leaves out
 * "signup": template class names like "form-signup" get reused for login and
 * 2FA forms (accounts.hetzner.com's 2FA form is form#otp_form.form-signup),
 * and a code typed during sign-up is often the authenticator code that
 * confirms 2FA setup anyway.
 */
const CONTAINER_EXCLUSION_PATTERNS = EXCLUSION_PATTERNS.filter(
    (pattern) => pattern !== "signup" && pattern !== "sign-up"
);

/**
 * A masked phone number or email address ("********8292", "(•••) •••-1234",
 * "j***@example.com"). Pages show these when they've sent a code to that
 * destination, which an authenticator app never needs.
 */
const MASKED_DESTINATION_PATTERNS = [
    // Three or more mask characters, then the last 2-4 digits
    /[*•●·xX]{3,}[\s\-().*•●·xX]*\d{2,4}\b/,
    // An email whose local part or domain is masked
    /[\w.+-]*\*{2,}[\w.+-]*@[\w*.-]+/,
    /[\w.+-]+@\*{2,}/,
];

/**
 * The out-of-band hint in the string: a matching OOB_LABEL_PATTERNS phrase or a
 * masked destination. Null if there is none.
 */
const findOobHint = (value: string | null): string | null =>
    findPattern(value, OOB_LABEL_PATTERNS) ?? findMaskedDestination(value);

/** The first masked phone number or email address in the string, or null. */
const findMaskedDestination = (value: string | null): string | null => {
    if (!value) return null;
    for (const pattern of MASKED_DESTINATION_PATTERNS) {
        const match = value.match(pattern);
        if (match) return match[0].trim();
    }
    return null;
};

/** How many ancestor levels the out-of-band phrase scan covers. */
const OOB_PHRASE_SCAN_DEPTH = 4;

/**
 * How many ancestor levels the masked-destination scan covers. Deeper than the
 * phrase scan because a masked number is a precise signal, and pages often put
 * "sent to ***-***-1234" beside the heading, several wrappers above the input.
 */
const MASKED_DESTINATION_SCAN_DEPTH = 8;

/**
 * Label/placeholder patterns that suggest MFA input.
 * Includes translations for common languages.
 * Note: Patterns should be specific to MFA, not generic "code" matches.
 */
const MFA_LABEL_PATTERNS = [
    // English - specific MFA terms
    "verification code",
    "authentication code",
    "security code",
    "2-factor",
    "two-factor",
    "two factor",
    "2fa",
    "two-step",
    "two step",
    "2-step",
    "6-digit code",
    "6 digit code",
    "one-time code",
    "one time code",
    "one-time password",
    "one time password",
    "otp",
    "mfa",
    "authenticator",
    "enter your code",
    "enter code",
    "enter the code from",
    "passcode",
    "login code",
    "signin code",
    "sign-in code",

    // Italian
    "codice di verifica",
    "codice di autenticazione",
    "codice di sicurezza",
    "codice otp",
    "inserisci il codice",
    "inserisci codice",
    "codice a 6 cifre",
    "codice monouso",

    // Spanish
    "código de verificación",
    "código de autenticación",
    "código de seguridad",
    "introduce el código",
    "ingrese el código",
    "ingresa el código",
    "código de 6 dígitos",
    "código único",

    // French
    "code de vérification",
    "code d'authentification",
    "code de sécurité",
    "entrez le code",
    "saisissez le code",
    "code à 6 chiffres",
    "code à usage unique",

    // German
    "bestätigungscode",
    "verifizierungscode",
    "authentifizierungscode",
    "sicherheitscode",
    "code eingeben",
    "6-stelliger code",
    "einmalcode",

    // Portuguese
    "código de verificação",
    "código de autenticação",
    "código de segurança",
    "digite o código",
    "insira o código",
    "código de 6 dígitos",
    "código único",

    // Dutch
    "verificatiecode",
    "beveiligingscode",
    "voer code in",

    // Polish
    "kod weryfikacyjny",
    "kod bezpieczeństwa",
    "wprowadź kod",

    // Russian (transliterated patterns that might appear in code)
    "код подтверждения",
    "код верификации",
    "введите код",

    // Japanese (common patterns)
    "認証コード",
    "確認コード",
    "ワンタイム",

    // Chinese (common patterns)
    "验证码",
    "認證碼",
    "安全码",
    "动态口令",
    "动态码",
    "动态验证码",
    "两步验证",
    "身份验证码",
    "mfa码",

    // Korean (common patterns)
    "인증 코드",
    "인증코드",
    "보안 코드",
    "일회용 비밀번호",
];

/**
 * Check if a string matches any MFA pattern.
 * Underscores count as hyphens so snake_case names (e.g. Rails'
 * "user[two_factor_code]") match the hyphenated patterns.
 */
const matchesPattern = (value: string | null, patterns: string[]): boolean =>
    findPattern(value, patterns) !== null;

/**
 * The first pattern found in the string, or null. Same matching rules as
 * matchesPattern.
 */
const findPattern = (value: string | null, patterns: string[]): string | null => {
    if (!value) return null;
    const lower = value.toLowerCase().replace(/_/g, "-");
    return patterns.find((pattern) => lower.includes(pattern)) ?? null;
};

/**
 * Count visible inputs a user can type into within an element.
 */
const countTypeableInputs = (container: HTMLElement): number =>
    Array.from(container.querySelectorAll<HTMLInputElement>("input")).filter(
        (el) =>
            !["hidden", "submit", "button", "checkbox", "radio", "image", "reset", "file"].includes(el.type) &&
            !!el.offsetParent &&
            !el.disabled &&
            !el.readOnly
    ).length;

/** How far up the field-group walk goes when the input has no form. */
const FIELD_GROUP_MAX_DEPTH = 6;

/**
 * The element that groups this input as its only typeable field: its form if
 * the form has no other field, or, with no form at all (x.com renders none),
 * the highest ancestor within FIELD_GROUP_MAX_DEPTH levels that holds no other
 * typeable input. Null if the input shares its form with other fields.
 */
const getSoleFieldGroup = (input: HTMLInputElement): HTMLElement | null => {
    const form = input.closest("form");
    if (form) return countTypeableInputs(form) === 1 ? form : null;
    let group: HTMLElement | null = null;
    let node = input.parentElement;
    for (let depth = 0; node && node !== document.body && depth < FIELD_GROUP_MAX_DEPTH; depth++) {
        if (countTypeableInputs(node) !== 1) break;
        group = node;
        node = node.parentElement;
    }
    return group;
};

/**
 * Elements whose text doesn't describe the field next to them: links and
 * buttons offering other sign-in methods ("Use SMS code instead") and content
 * that isn't rendered (noscript fallbacks, scripts, templates).
 */
const NON_PROSE_SELECTOR = "a, button, [role='button'], [role='link'], noscript, script, style, template";

/**
 * Up to maxChars of an element's visible prose, skipping NON_PROSE_SELECTOR
 * subtrees.
 */
const getProseText = (root: HTMLElement, maxChars: number): string => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode: (node) =>
            node instanceof Element && node.matches(NON_PROSE_SELECTOR)
                ? NodeFilter.FILTER_REJECT
                : NodeFilter.FILTER_ACCEPT,
    });
    let text = "";
    while (text.length < maxChars && walker.nextNode()) {
        if (walker.currentNode.nodeType === Node.TEXT_NODE) {
            text += walker.currentNode.nodeValue;
        }
    }
    return text.slice(0, maxChars);
};

/**
 * Return true if this input is clearly NOT a TOTP field: a non-MFA code (promo,
 * captcha, postal...), or an out-of-band code (SMS / email / voice) that the
 * user receives elsewhere and types in manually.
 *
 * Used as an early-exit for both single-input and split-input detection so SMS
 * 6-box UIs don't trigger the autofill icon.
 */
const isExcludedField = (input: HTMLInputElement): boolean => getExclusionReason(input) !== null;

/**
 * Why isExcludedField excludes this input, naming the check and the matched
 * word (e.g. 'label matched "text message"'), or null if it isn't excluded.
 */
const getExclusionReason = (input: HTMLInputElement): string | null => {
    const found = (where: string, value: string | null | undefined, patterns: string[]): string | null => {
        const match = findPattern(value ?? null, patterns);
        return match ? `${where} matched "${match}"` : null;
    };

    const dataAttrsText = Array.from(input.attributes)
        .filter(attr => attr.name.startsWith("data-"))
        .map(attr => `${attr.name} ${attr.value}`)
        .join(" ");

    const inputText = [
        input.name,
        input.id,
        input.className,
        input.placeholder,
        input.getAttribute("aria-label"),
        dataAttrsText,
    ].filter(Boolean).join(" ");

    const inputLabel = findLabelForInput(input);
    const inputContainer = input.closest("form, fieldset, [role='group']") || input.parentElement?.parentElement;
    const containerText = inputContainer
        ? `${(inputContainer as HTMLElement).id || ""} ${(inputContainer as HTMLElement).className || ""}`
        : null;

    const autocompleteTokens = (input.getAttribute("autocomplete") || "").toLowerCase().split(/\s+/);
    const nonMfaToken = autocompleteTokens.find((token) => NON_MFA_AUTOCOMPLETE_TOKEN.test(token));
    if (nonMfaToken) return `autocomplete is "${nonMfaToken}"`;

    const nonMfa =
        found("field attributes (name, id, class, placeholder, aria-label, data-*)", inputText, EXCLUSION_PATTERNS) ??
        found("label", inputLabel?.textContent, EXCLUSION_PATTERNS) ??
        found("container id/class", containerText, CONTAINER_EXCLUSION_PATTERNS);
    if (nonMfa) return nonMfa;

    // Out-of-band delivery hints (SMS / email / voice)
    const foundOob = (where: string, value: string | null | undefined): string | null => {
        const match = findOobHint(value ?? null);
        return match ? `${where} matched "${match}"` : null;
    };

    const oob =
        foundOob("placeholder", input.placeholder) ??
        foundOob("aria-label", input.getAttribute("aria-label")) ??
        foundOob("label", inputLabel?.textContent);
    if (oob) return oob;

    const oobDescribedById = input.getAttribute("aria-describedby");
    if (oobDescribedById) {
        const describedBy = getRoot(input).getElementById(oobDescribedById);
        const described = foundOob("aria-describedby text", describedBy?.textContent);
        if (described) return described;
    }

    // Walk up a few levels of ancestors looking for OOB hints in nearby text.
    // When autocomplete="one-time-code" is set or the field names itself
    // TOTP, only masked phone numbers and emails count: both attributes are
    // explicit developer intent for an authenticator code, and the phrase
    // scan false-positives on legitimate TOTP forms that mention SMS or email
    // anywhere in nearby boilerplate (backup options, help links, footer
    // copy). A masked destination is precise enough to still apply, and
    // one-time-code is just as often set on SMS code fields (login.yahoo.com).
    //
    // Past OOB_PHRASE_SCAN_DEPTH, only a masked phone number or email counts,
    // and the scan stops at the input's form so it doesn't reach masked card
    // or account numbers elsewhere on the page.
    const namesTotp = /totp/i.test(`${input.name} ${input.id}`);
    const skipPhraseScan = input.autocomplete === "one-time-code" || namesTotp;
    let oobAncestor: HTMLElement | null = input.parentElement;
    let reachedForm = false;
    for (
        let depth = 0;
        depth < MASKED_DESTINATION_SCAN_DEPTH && oobAncestor && oobAncestor !== document.body;
        depth++
    ) {
        const where = `text ${depth + 1} level${depth ? "s" : ""} up`;
        if (depth < OOB_PHRASE_SCAN_DEPTH && !skipPhraseScan) {
            const nearby = foundOob(where, getProseText(oobAncestor, 500));
            if (nearby) return nearby;
        } else {
            const masked = findMaskedDestination(getProseText(oobAncestor, 1000));
            if (masked) return `${where} matched "${masked}"`;
        }
        reachedForm ||= oobAncestor.tagName === "FORM";
        if (reachedForm && depth + 1 >= OOB_PHRASE_SCAN_DEPTH) break;
        oobAncestor = oobAncestor.parentElement;
    }

    // The form's intro often sits just above the form rather than inside it
    // (login.yahoo.com: "we'll text you a code on (7**) ***-**92" precedes
    // form#challenge-form). Check the form's preceding siblings for a masked
    // destination, without reaching further up the page.
    const form = input.closest("form");
    if (form) {
        const masked = findMaskedDestination(getTextBefore(form, 1000));
        if (masked) return `text before the form matched "${masked}"`;
    }

    // A heading like "Check your inbox" above a form that holds only the code
    // field says the code was delivered, even with one-time-code set.
    const group = getSoleFieldGroup(input);
    if (group) {
        const delivery = findPattern(getTextBefore(group, 500), OOB_DELIVERY_PATTERNS);
        if (delivery) return `text before the field's group matched "${delivery}"`;
    }

    return null;
};

/**
 * Up to maxChars of prose in the element siblings before el, nearest first.
 */
const getTextBefore = (el: Element, maxChars: number): string => {
    let text = "";
    for (
        let sibling = el.previousElementSibling;
        sibling && text.length < maxChars;
        sibling = sibling.previousElementSibling
    ) {
        if (sibling instanceof HTMLElement && !sibling.matches(NON_PROSE_SELECTOR)) {
            text = `${getProseText(sibling, maxChars)} ${text}`;
        }
    }
    return text.slice(-maxChars);
};

/**
 * Calculate confidence score for a single input element.
 * Prioritizes language-agnostic signals (HTML attributes) over text patterns.
 */
const calculateConfidence = (input: HTMLInputElement): number => {
    if (isExcludedField(input)) return 0;

    let confidence = 0;

    // === HIGH CONFIDENCE: Language-agnostic HTML attributes ===

    // autocomplete="one-time-code" is the standard way to mark OTP fields
    if (input.autocomplete === "one-time-code") {
        confidence += 0.7;
    }

    // inputmode="numeric" + maxlength="6" is a very strong signal
    if (input.inputMode === "numeric" && input.maxLength === 6) {
        confidence += 0.5;
    }

    // Pattern attribute for 6 digits
    const pattern = input.pattern;
    if (pattern && (/\[0-9\]\{6\}/.test(pattern) || /\\d\{6\}/.test(pattern) || /^\d{6}$/.test(pattern))) {
        confidence += 0.4;
    }

    // maxlength of 6 alone is a moderate signal
    if (input.maxLength === 6) {
        confidence += 0.2;
    }

    // maxlength of 4 or 8 (some services use these)
    if (input.maxLength === 4 || input.maxLength === 8) {
        confidence += 0.1;
    }

    // inputmode="numeric" alone
    if (input.inputMode === "numeric" && input.maxLength !== 6) {
        confidence += 0.15;
    }

    // type="tel" or type="number" (common for numeric codes)
    if (input.type === "tel" || input.type === "number") {
        confidence += 0.15;
    }

    // === MEDIUM CONFIDENCE: Code-level identifiers (usually English) ===

    // Check name/id/class attributes
    const nameIdClass = `${input.name || ""} ${input.id || ""} ${input.className || ""}`;
    if (matchesPattern(nameIdClass, MFA_ATTRIBUTE_PATTERNS)) {
        confidence += 0.3;
    }

    // Check data-* attributes
    const dataAttrs = Array.from(input.attributes)
        .filter(attr => attr.name.startsWith("data-"))
        .map(attr => `${attr.name} ${attr.value}`)
        .join(" ");
    if (matchesPattern(dataAttrs, MFA_ATTRIBUTE_PATTERNS)) {
        confidence += 0.2;
    }

    // === LOWER CONFIDENCE: Text content (language-dependent) ===

    // Check placeholder
    if (matchesPattern(input.placeholder, MFA_LABEL_PATTERNS)) {
        confidence += 0.25;
    }

    // Check for associated label
    const label = findLabelForInput(input);
    if (label && matchesPattern(label.textContent, MFA_LABEL_PATTERNS)) {
        confidence += 0.25;
    }

    // Check aria-label
    if (matchesPattern(input.getAttribute("aria-label"), MFA_LABEL_PATTERNS)) {
        confidence += 0.2;
    }

    // Check aria-describedby text
    const describedById = input.getAttribute("aria-describedby");
    if (describedById) {
        const describedBy = getRoot(input).getElementById(describedById);
        if (describedBy && matchesPattern(describedBy.textContent, MFA_LABEL_PATTERNS)) {
            confidence += 0.15;
        }
    }

    // Check nearby text (within parent or form)
    const container = input.closest("form, fieldset, [role='group']") || input.parentElement?.parentElement;
    if (container) {
        // Check class/id of container
        const containerIdClass = `${container.id || ""} ${container.className || ""}`;
        if (matchesPattern(containerIdClass, MFA_ATTRIBUTE_PATTERNS)) {
            confidence += 0.2;
        }
    }

    // A form whose only typeable field sits under 2FA wording ("Two-factor
    // authentication", "Enter your 2FA key") is almost certainly asking for
    // the code, even when the field itself has no hints (issue #26).
    // Username/email fields are skipped: some sign-in forms mention 2FA too.
    // The wording may also sit just above the form rather than inside it
    // (app.standardnotes.com's challenge modal puts "Please enter your
    // two-factor authentication code." before a form holding only the input).
    // With no form, the input's field group stands in for it (x.com).
    const group = getSoleFieldGroup(input);
    if (
        group &&
        input.autocomplete !== "username" &&
        input.autocomplete !== "email" &&
        (matchesPattern((group.textContent || "").slice(0, 1500), MFA_LABEL_PATTERNS) ||
            matchesPattern(getTextBefore(group, 500), MFA_LABEL_PATTERNS))
    ) {
        confidence += 0.25;
    }

    // Check ancestor tag names and class/id (catches custom elements like
    // <app-two-factor-auth> and wrapper divs like <div class="mfa-input">)
    let ancestor: HTMLElement | null = input.parentElement;
    while (ancestor && ancestor !== document.body) {
        // Skip the container already checked above to avoid double-counting
        if (ancestor === container) {
            ancestor = ancestor.parentElement;
            continue;
        }
        const tagName = ancestor.tagName.toLowerCase();
        const ancestorIdClass = `${ancestor.id || ""} ${ancestor.className || ""}`;
        if (matchesPattern(tagName, MFA_ATTRIBUTE_PATTERNS) || matchesPattern(ancestorIdClass, MFA_ATTRIBUTE_PATTERNS)) {
            confidence += 0.2;
            break;
        }
        ancestor = ancestor.parentElement;
    }

    return Math.min(confidence, 1);
};

/**
 * Find the label element for an input.
 */
const findLabelForInput = (input: HTMLInputElement): HTMLLabelElement | null => {
    // Check for explicit label via for attribute
    if (input.id) {
        const label = getRoot(input).querySelector(`label[for="${CSS.escape(input.id)}"]`);
        if (label) return label as HTMLLabelElement;
    }

    // Check for parent label
    const parentLabel = input.closest("label");
    if (parentLabel) return parentLabel as HTMLLabelElement;

    return null;
};

/**
 * Input types that can hold a typed code.
 */
const SCANNED_TYPES = new Set(["text", "tel", "number"]);

/**
 * Inputs matching the selector whose type is text, tel or number. Checks the
 * type property rather than the attribute, so a missing or invalid type
 * attribute (login.siteground.com uses type="input", issue #73) counts as
 * the text input the browser renders it as.
 */
const getScannedInputs = (): HTMLInputElement[] =>
    collectInputs(document).filter((input) => SCANNED_TYPES.has(input.type));

/**
 * Every input under root in document order, including those inside open
 * shadow roots (Authentik renders its code field in a Lit component's
 * shadow DOM), which querySelectorAll doesn't reach.
 */
const collectInputs = (root: Document | ShadowRoot, out: HTMLInputElement[] = []): HTMLInputElement[] => {
    for (const el of Array.from(root.querySelectorAll("*"))) {
        if (el instanceof HTMLInputElement) out.push(el);
        if (el.shadowRoot) collectInputs(el.shadowRoot, out);
    }
    return out;
};

/** The document or shadow root the input lives in, for id lookups. */
const getRoot = (input: HTMLInputElement): Document | ShadowRoot => {
    const root = input.getRootNode();
    return root instanceof ShadowRoot ? root : document;
};

/**
 * How many levels up two adjacent boxes may sit below their shared ancestor.
 * Covers bare siblings, boxes wrapped once (<div><input></div>) and boxes
 * wrapped twice, as login.coinbase.com does (issue #84).
 */
const SPLIT_ANCESTOR_DEPTH = 3;

/**
 * Whether a and b share an ancestor within SPLIT_ANCESTOR_DEPTH levels of each.
 */
const sharesNearAncestor = (a: HTMLElement, b: HTMLElement): boolean => {
    const ancestorsOfA = new Set<HTMLElement>();
    let node = a.parentElement;
    for (let i = 0; node && i < SPLIT_ANCESTOR_DEPTH; i++, node = node.parentElement) {
        ancestorsOfA.add(node);
    }
    node = b.parentElement;
    for (let i = 0; node && i < SPLIT_ANCESTOR_DEPTH; i++, node = node.parentElement) {
        if (ancestorsOfA.has(node)) return true;
    }
    return false;
};

/** Widest box, in CSS pixels, that still reads as a one-digit box. */
const MAX_SPLIT_BOX_WIDTH = 72;

/**
 * Whether a group of boxes without maxlength="1" still looks like one code
 * split across boxes: either narrow boxes on one row, or aria-labels that
 * number the boxes 1 to N in order ("digit 1", "cifra 2", ...).
 */
const looksLikeDigitBoxes = (group: HTMLInputElement[]): boolean => {
    const rects = group.map((input) => input.getBoundingClientRect());
    const top = rects[0]!.top;
    const narrowOnOneRow = rects.every(
        (rect) => rect.width > 0 && rect.width <= MAX_SPLIT_BOX_WIDTH && Math.abs(rect.top - top) < rect.height / 2
    );
    if (narrowOnOneRow) return true;

    return group.every((input, index) => {
        const label = input.getAttribute("aria-label") || "";
        const numbers = label.match(/\d+/g);
        return !!numbers && Number(numbers[numbers.length - 1]) === index + 1;
    });
};

/**
 * Detect split OTP inputs (6 adjacent boxes, one character each).
 *
 * Boxes usually carry maxlength="1". Some sites leave maxlength off and cap
 * the value in script (login.coinbase.com, issue #84); those count when the
 * group looks like digit boxes, so six ordinary text fields never do.
 */
const detectSplitInputs = (): MFAFieldDetection | null => {
    const allInputs = getScannedInputs().filter(
        (input) =>
            (input.maxLength === 1 || input.maxLength < 0) &&
            !!input.offsetParent && // Skip hidden inputs
            // Skip readonly/disabled — MFA boxes are always interactive
            !input.readOnly &&
            !input.disabled
    );

    // Find runs of adjacent inputs
    const groups: HTMLInputElement[][] = [];
    let currentGroup: HTMLInputElement[] = [];

    allInputs.forEach((input) => {
        const lastInput = currentGroup[currentGroup.length - 1];
        // A run never mixes maxlength="1" boxes with unbounded inputs, so a
        // text field beside six real boxes doesn't make a run of seven.
        const sameKind = !!lastInput && (lastInput.maxLength === 1) === (input.maxLength === 1);
        if (!lastInput || (sameKind && sharesNearAncestor(lastInput, input))) {
            currentGroup.push(input);
        } else {
            groups.push(currentGroup);
            currentGroup = [input];
        }
    });
    groups.push(currentGroup);

    // Return the first group of 6 inputs that isn't excluded (SMS / email / promo).
    // Spot-check the first input — if it carries OOB signals, none of the
    // siblings in the group are meant for TOTP either.
    for (const group of groups) {
        if (group.length !== 6) continue;
        const allSingleChar = group.every((input) => input.maxLength === 1);
        if (!allSingleChar && !looksLikeDigitBoxes(group)) continue;
        if (isExcludedField(group[0]!)) continue;
        return {
            element: group[0]!,
            confidence: 0.85,
            type: "split",
            splitInputs: group,
        };
    }

    return null;
};

/**
 * Detect all MFA fields on the page.
 */
export const detectMFAFields = (): MFAFieldDetection[] => {
    const detections: MFAFieldDetection[] = [];

    // First, check for split inputs
    const splitDetection = detectSplitInputs();
    if (splitDetection) {
        detections.push(splitDetection);
    }

    // Then check single inputs
    const inputs = getScannedInputs();

    inputs.forEach((input) => {
        // Skip hidden inputs
        if (!input.offsetParent) return;

        // Skip readonly/disabled — these are display fields (e.g. a generated
        // GitHub PAT shown back to the user), not MFA prompts.
        if (input.readOnly || input.disabled) return;

        // Skip if already part of a split detection
        if (splitDetection?.splitInputs?.includes(input)) return;

        // Skip password fields
        if (input.type === "password") return;

        const confidence = calculateConfidence(input);
        if (confidence >= 0.3) {
            detections.push({
                element: input,
                confidence,
                type: "single",
            });
        }
    });

    // Sort by confidence
    detections.sort((a, b) => b.confidence - a.confidence);

    return detections;
};

/**
 * Check if the page likely has an MFA prompt.
 */
export const hasMFAPrompt = (): boolean => {
    const detections = detectMFAFields();
    return detections.some((d) => d.confidence >= 0.5);
};

/**
 * Get the best MFA field detection.
 */
export const getBestMFAField = (): MFAFieldDetection | null => {
    const detections = detectMFAFields();
    const best = detections.find((d) => d.confidence >= 0.5);
    return best || null;
};

export const diagnoseField = (input: HTMLInputElement): FieldDiagnosis => {
    const best = getBestMFAField();
    const split = detectSplitInputs();
    const inSplitGroup = !!split?.splitInputs?.includes(input);
    const isBestMatch = !!best && (best.element === input || !!best.splitInputs?.includes(input));

    let skipped: string | null = null;
    if (!SCANNED_TYPES.has(input.type)) skipped = `input type "${input.type}" is not scanned`;
    else if (!input.offsetParent) skipped = "input is hidden (no offsetParent)";
    else if (input.readOnly || input.disabled) skipped = "input is read-only or disabled";

    const exclusionReason = getExclusionReason(input);
    const confidence = skipped ? 0 : calculateConfidence(input);

    return { skipped, confidence, excluded: exclusionReason !== null, exclusionReason, inSplitGroup, isBestMatch };
};

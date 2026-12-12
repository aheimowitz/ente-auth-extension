/**
 * "Report a problem" flow: gather what a bug report needs from the page and
 * the extension, then open the report page where the user reviews it and
 * opens a prefilled GitHub issue. Nothing is sent anywhere from here.
 */
import type Browser from "webextension-polyfill";
import { browser } from "@shared/browser";
import { matchCodesToDomain, setCustomMappings } from "@shared/domain-matcher";
import type { PageReport, PageReportResponse, PageUnavailableReason, ProblemReport } from "@shared/types";
import { getAuthState } from "./auth";
import { customMappingsStorage, sessionStore, settingsStorage } from "./storage";
import { getCodes } from "./sync";

const REPORT_KEY = "problemReport";

const hostnameOf = (url: string | undefined): string | undefined => {
    try {
        return url ? new URL(url).hostname || undefined : undefined;
    } catch {
        return undefined;
    }
};

/**
 * Which field the page report describes besides the detected one: the
 * right-clicked input, the input a detection-problem prompt is about, or none.
 */
type ReportTarget = "context" | "prompt" | "none";

const reportTargetFor = (source: ProblemReport["source"]): ReportTarget =>
    source === "field"
        ? "context"
        : source === "missed-field" || source === "wrong-field"
          ? "prompt"
          : "none";

// Extension stores, where browsers never run extension content scripts
const STORE_HOSTS = ["chromewebstore.google.com", "addons.mozilla.org", "microsoftedge.microsoft.com"];

/**
 * True for pages no extension can script: browser and extension pages, the
 * extension stores, or a tab whose address Duckey can't see.
 */
const isRestrictedPage = (url: string | undefined): boolean => {
    if (!url) return true;
    try {
        const { protocol, hostname, pathname } = new URL(url);
        if (protocol !== "http:" && protocol !== "https:" && protocol !== "file:") return true;
        if (STORE_HOSTS.includes(hostname)) return true;
        return hostname === "chrome.google.com" && pathname.startsWith("/webstore");
    } catch {
        return true;
    }
};

type CollectResult = { page: PageReport } | { unavailable: PageUnavailableReason };

const collectFromPage = async (
    tab: Browser.Tabs.Tab & { id: number },
    target: ReportTarget,
    frameId: number
): Promise<CollectResult> => {
    let response: PageReportResponse | undefined;
    try {
        response = (await browser.tabs.sendMessage(
            tab.id,
            { type: "COLLECT_PAGE_REPORT", target },
            { frameId }
        )) as PageReportResponse | undefined;
    } catch {
        // No content script answered in that frame
        return { unavailable: { reason: isRestrictedPage(tab.url) ? "restricted" : "not-loaded" } };
    }
    if (!response) return { unavailable: { reason: "not-loaded" } };
    if ("error" in response) return { unavailable: { reason: "error", message: response.error } };
    return { page: response };
};

export const startProblemReport = async (
    tab: Browser.Tabs.Tab | undefined,
    source: ProblemReport["source"],
    frameId: number | undefined
): Promise<void> => {
    let page: PageReport | undefined;
    let pageUnavailable: PageUnavailableReason | undefined = { reason: "restricted" };
    if (tab?.id !== undefined) {
        const scriptable = { ...tab, id: tab.id };
        const target = reportTargetFor(source);
        let result = await collectFromPage(scriptable, target, target === "none" ? 0 : frameId ?? 0);
        // If no content script answers in the field's frame (a frame it can't
        // run in, or one that loaded before an update), fall back to the top
        // frame's view of the page
        if ("unavailable" in result && frameId) result = await collectFromPage(scriptable, "none", 0);
        if ("page" in result) {
            page = result.page;
            pageUnavailable = undefined;
        } else {
            pageUnavailable = result.unavailable;
        }
    }

    const settings = await settingsStorage.getSettings();
    const hostname = page?.hostname ?? hostnameOf(tab?.url);

    let matches: ProblemReport["matches"];
    if (hostname) {
        const auth = await getAuthState();
        if (!auth.isUnlocked) {
            matches = "locked";
        } else {
            setCustomMappings(await customMappingsStorage.getMappings());
            const found = matchCodesToDomain(await getCodes(), hostname);
            matches = {
                count: found.length,
                topConfidence: found[0] ? Math.round(found[0].confidence * 100) / 100 : undefined,
            };
        }
    }

    const report: ProblemReport = {
        source,
        createdAt: Date.now(),
        extensionVersion: browser.runtime.getManifest().version,
        userAgent: navigator.userAgent,
        page,
        pageUnavailable,
        tabUrl: tab?.url,
        settings: {
            showAutofillIcon: settings.showAutofillIcon,
            autoFillSingleMatch: settings.autoFillSingleMatch,
            autoSubmit: settings.autoSubmit,
        },
        matches,
    };

    await sessionStore.set(REPORT_KEY, report);
    await browser.tabs.create({ url: browser.runtime.getURL("report/index.html") });
};

export const getProblemReport = (): Promise<ProblemReport | undefined> => sessionStore.get<ProblemReport>(REPORT_KEY);

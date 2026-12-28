import { browser } from "wxt/browser";
import { reportClaimConfirmed } from "@/entrypoints/utils/claimReport.ts";
import { oncePerPageRun } from "@/entrypoints/utils/oncePerPageRun.ts";
import { FreeGamesResponse } from "@/entrypoints/types/freeGamesResponse.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { closeCurrentTab, onClaimMessage } from "@/entrypoints/utils/contentMessaging.ts";
import { detectAndRecordLoginState } from "@/entrypoints/utils/loginState.ts";
import {
  isStoveOwnedConfirmation,
  parseStoveSearchList,
  readStoveProductState,
  StoveClaimReport,
} from "@/entrypoints/utils/stoveGiveaway.ts";
import { realClick, wait, waitForMatch, waitForPageLoad } from "@/entrypoints/utils/helpers.ts";
import { runtimeContentScriptOptions } from "@/entrypoints/utils/runtimeContentScripts.ts";

const { matches, runAt, allFrames, registration } = runtimeContentScriptOptions("stove");
const HYDRATE_POLL_MS = 500;
const HYDRATE_MAX_RETRIES = 30;
const CONFIRM_POLL_MS = 500;
const CONFIRM_MAX_RETRIES = 16;

function isSearchHydrated(): boolean {
  if (document.querySelector('[id^="product-title-"], [id^="product-price-"]')) return true;
  const text = (document.body?.textContent ?? "").toLowerCase();
  return /\ball\s+0\b/.test(text) || /no (?:results|products|games) found/.test(text);
}

export default defineContentScript({
  matches,
  runAt,
  allFrames,
  registration,
  main(_: any) {
    if (!oncePerPageRun("_myStoveContentScriptInjected" as keyof Window)) {
      return;
    }
    const loginStateDetected = detectAndRecordLoginState(Platforms.Stove);
    onClaimMessage({ getFreeGames: getFreeGamesList, claimGames: claimCurrentGame });

    async function getFreeGamesList() {
      try {
        await waitForPageLoad();
        const ready = await waitForMatch(
          () => (isSearchHydrated() ? document.body : null),
          HYDRATE_POLL_MS,
          HYDRATE_MAX_RETRIES,
        );
        if (!ready) {
          console.error("[stove] search page did not finish rendering");
          return;
        }
        const loginState = await loginStateDetected;
        const games = parseStoveSearchList(document);

        const freeGamesResponse: FreeGamesResponse & { platform: Platforms } = {
          platform: Platforms.Stove,
          freeGames: games,
          loggedIn: loginState !== false,
        };
        await browser.runtime.sendMessage({
          target: "background",
          action: "claimFreeGames",
          data: freeGamesResponse,
        });
      } finally {
        await closeCurrentTab();
      }
    }

    async function claimCurrentGame() {
      try {
        await claimAndReport();
      } finally {
        await closeCurrentTab();
      }
    }

    async function claimAndReport() {
      await waitForPageLoad();
      const ready = await waitForMatch(
        () => document.querySelector('aside button.stds-button.stds-button-primary, [role="complementary"] button.stds-button.stds-button-primary') as HTMLElement | null,
        HYDRATE_POLL_MS,
        HYDRATE_MAX_RETRIES,
      );
      if (!ready) {
        await reportClaim("unreadable");
        return;
      }

      const state = readStoveProductState(document);
      if (state === "signed-out" || state === "already-claimed" || state === "not-free" || state === "unreadable") {
        await reportClaim(state);
        return;
      }
      if (state === "buy-free") {
        // STOVE's post-"Buy Now" checkout flow requires live signed-in verification before automating order submission.
        await reportClaim("needs-checkout");
        return;
      }

      const button = document.querySelector('aside button.stds-button.stds-button-primary, [role="complementary"] button.stds-button.stds-button-primary') as HTMLButtonElement | null;
      if (!button) {
        await reportClaim("unreadable");
        return;
      }

      realClick(button);
      for (let retry = 0; retry < CONFIRM_MAX_RETRIES; retry++) {
        await wait(CONFIRM_POLL_MS);
        if (isStoveOwnedConfirmation(document)) {
          await reportClaim("claimed");
          await reportClaimConfirmed({ platform: Platforms.Stove });
          return;
        }
      }
      await reportClaim("failed");
    }

    async function reportClaim(report: StoveClaimReport) {
      try {
        await browser.runtime.sendMessage({
          target: "background",
          action: "stoveClaimResult",
          data: { outcome: report },
        });
      } catch (error: unknown) {
        console.error("[stove] could not report the claim:", error);
      }
    }
  },
});

import { browser } from "wxt/browser";
import { reportClaimConfirmed } from "@/entrypoints/utils/claimReport.ts";
import { oncePerPageRun } from "@/entrypoints/utils/oncePerPageRun.ts";
import { FreeGamesResponse } from "@/entrypoints/types/freeGamesResponse.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { closeCurrentTab, onClaimMessage } from "@/entrypoints/utils/contentMessaging.ts";
import { detectAndRecordLoginState } from "@/entrypoints/utils/loginState.ts";
import {
  claimItchIoGame,
  fetchItchIoSalesPage,
  ItchIoClaimReport,
  parseItchIoSaleList,
  readCookieValue,
} from "@/entrypoints/utils/itchIoGiveaway.ts";
import { waitForPageLoad } from "@/entrypoints/utils/helpers.ts";
import { runtimeContentScriptOptions } from "@/entrypoints/utils/runtimeContentScripts.ts";

const { matches, runAt, allFrames, registration } = runtimeContentScriptOptions("itchio");
const CLOUDFLARE_TITLE_RE = /^just a moment/i;

function isChallengePage(): boolean {
  return CLOUDFLARE_TITLE_RE.test((document.title ?? "").trim());
}

export default defineContentScript({
  matches,
  runAt,
  allFrames,
  registration,
  main(_: any) {
    if (!oncePerPageRun("_myItchIoContentScriptInjected" as keyof Window)) {
      return;
    }
    const loginStateDetected = detectAndRecordLoginState(Platforms.ItchIo);
    onClaimMessage({ getFreeGames: getFreeGamesList, claimGames: claimCurrentGame });

    async function getFreeGamesList() {
      try {
        await waitForPageLoad();
        if (isChallengePage()) {
          await reportChallenge();
          return;
        }
        const loginState = await loginStateDetected;

        let games = parseItchIoSaleList(document.documentElement.outerHTML);
        let hasListingMarkup = document.querySelector(".game_grid_widget, .browse_game_grid, div.game_cell[data-game_id]") !== null;
        if (!hasListingMarkup) {
          try {
            const page = await fetchItchIoSalesPage();
            games = page.games;
            hasListingMarkup = page.hasListingMarkup;
          } catch (error: unknown) {
            console.error("[itch.io] on-sale list fetch failed:", error);
            return;
          }
        }
        if (!hasListingMarkup) return;

        const freeGamesResponse: FreeGamesResponse & { platform: Platforms } = {
          platform: Platforms.ItchIo,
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
      if (isChallengePage()) {
        await reportClaim("challenge");
        return;
      }

      const csrfToken =
        readCookieValue(document.cookie, "itchio_token")
        ?? document.querySelector('input[name="csrf_token"]')?.getAttribute("value")?.trim()
        ?? null;

      const outcome = await claimItchIoGame({
        gameUrl: location.href,
        csrfToken,
        doc: document,
      });
      await reportClaim(outcome);
      if (outcome === "claimed") await reportClaimConfirmed({ platform: Platforms.ItchIo });
    }

    async function reportChallenge() {
      try {
        await browser.runtime.sendMessage({
          target: "background",
          action: "reportHealth",
          data: { platform: Platforms.ItchIo, problem: "action", note: "itch.io showed a security check" },
        });
      } catch (error: unknown) {
        console.error("[itch.io] could not report security check:", error);
      }
    }

    async function reportClaim(report: ItchIoClaimReport) {
      try {
        await browser.runtime.sendMessage({
          target: "background",
          action: "itchIoClaimResult",
          data: { outcome: report },
        });
      } catch (error: unknown) {
        console.error("[itch.io] could not report the claim:", error);
      }
    }
  },
});

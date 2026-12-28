import { parse } from "node-html-parser";
import { FreeGame } from "@/entrypoints/types/freeGame.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { assertStoreOk, NetworkError, StoreRefusedError } from "@/entrypoints/utils/network.ts";
import { LoginState, QueryRoot, readItchIoLoginState } from "@/entrypoints/utils/loginState.ts";

export const ITCHIO_ORIGIN = "https://itch.io";
export const ITCHIO_SALE_URL = "https://itch.io/games/on-sale";
export const ITCHIO_NEWEST_SALE_JSON_URL = "https://itch.io/games/newest/on-sale?page=1&format=json";
export const ITCHIO_GAMES_KEY = "itchIoGames";
export const ITCHIO_CLAIMED_KEY = "itchIoClaimed";
export const ITCHIO_CLAIM_ATTEMPTS_KEY = "itchIoClaimAttempts";

const FULL_DISCOUNT_RE = /-100\s*%/;
const FREE_CLAIM_BUTTON_RE = /^\s*download\s+or\s+claim\s*$/i;
const CLOUDFLARE_TITLE_RE = /^just a moment/i;
const NON_GAME_PATHS = new Set([
  "games", "tools", "game-assets", "comics", "books", "physical-games", "soundtracks",
  "game-mods", "misc", "login", "register", "logout", "my-purchases", "library", "dashboard",
  "s", "b", "c", "j", "t", "api", "docs", "support", "blog", "developers", "profile", "search",
]);

export function isItchIoHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "itch.io" || host.endsWith(".itch.io");
}

export function isItchIoUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && isItchIoHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function isItchIoClaimUrl(url: string | undefined): boolean {
  if (!isItchIoUrl(url)) return false;
  try {
    const { pathname } = new URL(url!);
    return /(?:^|\/)claim(?:\/|$)/i.test(pathname);
  } catch {
    return false;
  }
}

export function normalizeItchIoGameUrl(rawHref: string | undefined): string | null {
  if (!rawHref) return null;
  try {
    const parsed = new URL(rawHref, ITCHIO_ORIGIN);
    if (parsed.protocol !== "https:" || !isItchIoHost(parsed.hostname)) return null;
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length === 0) return null;
    const host = parsed.hostname.toLowerCase();
    // Apex itch.io hosts browse/account routes; creator game pages live on <creator>.itch.io/<slug>.
    if (host === "itch.io" && NON_GAME_PATHS.has(segments[0].toLowerCase())) return null;
    if (host === "itch.io") return null;
    return `https://${host}/${segments[0]}`;
  } catch {
    return null;
  }
}

// Creator host plus game slug, e.g. "dev.itch.io/my-game".
export function itchIoGameKey(url: string | undefined): string | null {
  const normalized = normalizeItchIoGameUrl(url);
  if (!normalized) return null;
  const parsed = new URL(normalized);
  return `${parsed.hostname}${parsed.pathname}`.toLowerCase();
}

export function isFullDiscountTag(text: string | undefined): boolean {
  return typeof text === "string" && FULL_DISCOUNT_RE.test(text);
}

// Strict zero check: accepts "Free", "$0", "$0.00", "0", "€0.00", etc., and rejects any non-zero digit.
export function isZeroPriceText(text: string | undefined): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/^free$/i.test(trimmed)) return true;
  if (!/\d/.test(trimmed)) return false;
  return !/[1-9]/.test(trimmed);
}

function normalizeImageUrl(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("https://")) return trimmed;
  return "";
}

function cleanTitle(raw: string | undefined): string {
  return (raw ?? "").replace(/\u200b/g, "").replace(/\s+/g, " ").trim();
}

export function mergeItchIoGames(...lists: readonly (readonly FreeGame[])[]): FreeGame[] {
  const seen = new Set<string>();
  const merged: FreeGame[] = [];
  for (const list of lists) {
    for (const game of list) {
      const key = itchIoGameKey(game.link);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(game);
    }
  }
  return merged;
}

// Keeps only games discounted 100% (never permanently free titles without a sale badge).
export function parseItchIoSaleList(html: string): FreeGame[] {
  const root = parse(html);
  const cells = root.querySelectorAll("div.game_cell[data-game_id]");
  const games: FreeGame[] = [];

  for (const cell of cells) {
    const saleTag = cell.querySelector(".sale_tag")?.text?.trim();
    if (!isFullDiscountTag(saleTag)) continue;

    const priceText = cell.querySelector(".price_value")?.text?.trim();
    if (priceText && !isZeroPriceText(priceText)) continue;

    const linkEl = cell.querySelector("a.title.game_link") ?? cell.querySelector("a.game_link");
    const link = normalizeItchIoGameUrl(linkEl?.getAttribute("href"));
    const title = cleanTitle(linkEl?.text);
    if (!link || !title) continue;

    const imgEl = cell.querySelector("div.game_thumb img") ?? cell.querySelector("img");
    const img = normalizeImageUrl(imgEl?.getAttribute("data-lazy_src") ?? imgEl?.getAttribute("src"));

    games.push({
      title,
      platform: Platforms.ItchIo,
      link,
      img,
    });
  }

  return mergeItchIoGames(games);
}

export function isCloudflareChallengeHtml(html: string): boolean {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return titleMatch !== null && CLOUDFLARE_TITLE_RE.test(titleMatch[1].trim());
}

export type ItchIoSalesPage = {
  games: FreeGame[];
  loginState: LoginState;
  hasListingMarkup: boolean;
};

// Public listing page fetched with credentials so the header reveals the session.
// Throws StoreRefusedError on 403/Cloudflare so runStoreCheck opens a real itch.io tab.
export async function fetchItchIoSalesPage(fetchImpl: typeof fetch = fetch): Promise<ItchIoSalesPage> {
  const what = "itch.io's on-sale page";
  const response = await fetchImpl(ITCHIO_SALE_URL, { credentials: "include" });
  const ok = assertStoreOk(response, what);
  const html = await ok.text();
  if (isCloudflareChallengeHtml(html)) {
    throw new StoreRefusedError(`${what} returned Cloudflare's check`);
  }

  const root = parse(html);
  const loginState = readItchIoLoginState(root);
  const hasListingMarkup = root.querySelector(".game_grid_widget, .browse_game_grid, div.game_cell[data-game_id]") !== null;
  const pageGames = parseItchIoSaleList(html);

  let newestGames: FreeGame[] = [];
  try {
    const newestRes = await fetchImpl(ITCHIO_NEWEST_SALE_JSON_URL, {
      credentials: "include",
      headers: { Accept: "application/json" },
    });
    if (newestRes.ok) {
      const json = (await newestRes.json()) as { content?: unknown };
      if (typeof json.content === "string") {
        newestGames = parseItchIoSaleList(json.content);
      }
    }
  } catch (e: unknown) {
    if (!(e instanceof NetworkError)) {
      console.info("[itch.io] newest sales feed unavailable:", e);
    }
  }

  return {
    games: mergeItchIoGames(pageGames, newestGames),
    loginState,
    hasListingMarkup,
  };
}

export function withItchIoClaimStatus(games: FreeGame[], claimedKeys: readonly string[]): FreeGame[] {
  if (claimedKeys.length === 0) return games;
  const claimed = new Set(claimedKeys.map((key) => key.toLowerCase()));
  return games.map((game) => {
    const key = itchIoGameKey(game.link);
    return key !== null && claimed.has(key) ? { ...game, claimed: true } : game;
  });
}

export type ItchIoClaimOutcome =
  | "claimed"
  | "already-claimed"
  | "signed-out"
  | "not-claimable"
  | "challenge"
  | "failed";

export type ItchIoClaimReport = ItchIoClaimOutcome | "unreadable";

const ITCHIO_CLAIM_REPORTS: readonly ItchIoClaimReport[] = [
  "claimed",
  "already-claimed",
  "signed-out",
  "not-claimable",
  "challenge",
  "failed",
  "unreadable",
];

export function parseItchIoClaimReport(value: unknown): ItchIoClaimReport | null {
  return ITCHIO_CLAIM_REPORTS.find((report) => report === value) ?? null;
}

export function readCookieValue(cookieHeader: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|;\\s*)${escaped}=([^;]+)`).exec(cookieHeader);
  return match ? decodeURIComponent(match[1]) : null;
}

export function isItchIoOwned(root: QueryRoot): boolean {
  return root.querySelector(".purchase_banner, .ownership_reason") !== null;
}

export interface ItchIoTextElement extends QueryRoot {
  textContent?: string | null;
  text?: string;
}

function elementText(el: ItchIoTextElement | null): string {
  return (el?.textContent ?? el?.text ?? "").replace(/\s+/g, " ").trim();
}

// Strict price guard: only matches itch.io's free "Download or claim" button with no paid price text.
export function hasItchIoFreeClaimButton(root: QueryRoot): boolean {
  const buyRow = root.querySelector("div.buy_row");
  if (!buyRow) return false;
  const priceText = elementText(buyRow.querySelector(".price_value") as ItchIoTextElement | null);
  if (priceText && !isZeroPriceText(priceText)) return false;
  const button = buyRow.querySelector("a.button.buy_btn, a.buy_btn") as ItchIoTextElement | null;
  if (!button) return false;
  const label = elementText(button);
  if (/buy\s+now/i.test(label)) return false;
  return FREE_CLAIM_BUTTON_RE.test(label);
}

export type ItchIoClaimForm = {
  action: string;
  csrfToken: string;
};

export function parseItchIoClaimForm(html: string, baseUrl: string): ItchIoClaimForm | null {
  const root = parse(html);
  const form = root.querySelector(".claim_to_download_box form");
  if (!form) return null;
  const rawAction = form.getAttribute("action");
  if (!rawAction) return null;
  let action: string;
  try {
    action = new URL(rawAction, baseUrl).href;
  } catch {
    return null;
  }
  if (!isItchIoClaimUrl(action)) return null;
  const csrfToken = form.querySelector('input[name="csrf_token"]')?.getAttribute("value")?.trim() ?? "";
  if (!csrfToken) return null;
  return { action, csrfToken };
}

function isLoginRedirect(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return isItchIoHost(parsed.hostname) && /^\/login(?:\/|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

function isApexErrorRedirect(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.hostname.toLowerCase() === "itch.io" && parsed.pathname === "/";
  } catch {
    return false;
  }
}

export interface ClaimItchIoGameInput {
  gameUrl: string;
  csrfToken: string | null;
  doc: QueryRoot;
  fetchImpl?: typeof fetch;
}

// Mirrors ItchClaim's verified download_url -> claim_to_download_box POST -> ownership re-check flow.
// Never submits a purchase or unknown endpoint.
export async function claimItchIoGame({
  gameUrl,
  csrfToken,
  doc,
  fetchImpl = fetch,
}: ClaimItchIoGameInput): Promise<ItchIoClaimReport> {
  const normalized = normalizeItchIoGameUrl(gameUrl);
  if (!normalized) return "unreadable";

  if (isItchIoOwned(doc)) return "already-claimed";
  const loginState = readItchIoLoginState(doc);
  if (loginState === false) return "signed-out";
  if (!hasItchIoFreeClaimButton(doc)) return "not-claimable";
  if (!csrfToken) return "unreadable";

  let downloadPageUrl: string;
  try {
    const res = await fetchImpl(`${normalized}/download_url`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ csrf_token: csrfToken }),
    });
    if (res.status === 401) return "signed-out";
    if (res.status === 403) return "challenge";
    if (!res.ok) return "failed";

    const body = (await res.json().catch(() => null)) as { url?: unknown; errors?: unknown } | null;
    if (Array.isArray(body?.errors) && body.errors.length > 0) {
      const first = String(body.errors[0]);
      if (/invalid user|log in|logged in/i.test(first)) return "signed-out";
      return "not-claimable";
    }
    if (typeof body?.url !== "string" || !isItchIoUrl(body.url)) return "unreadable";
    downloadPageUrl = body.url;
  } catch (error: unknown) {
    console.error("[itch.io] download_url request failed:", error);
    return "failed";
  }

  let downloadHtml: string;
  let finalDownloadUrl = downloadPageUrl;
  try {
    const res = await fetchImpl(downloadPageUrl, { credentials: "include" });
    if (isLoginRedirect(res.url) || res.status === 401) return "signed-out";
    if (res.status === 403) return "challenge";
    if (!res.ok) return "failed";
    finalDownloadUrl = res.url || downloadPageUrl;
    downloadHtml = await res.text();
    if (isCloudflareChallengeHtml(downloadHtml)) return "challenge";
  } catch (error: unknown) {
    console.error("[itch.io] download page fetch failed:", error);
    return "failed";
  }

  const form = parseItchIoClaimForm(downloadHtml, finalDownloadUrl);
  if (!form) {
    return isItchIoOwned(parse(downloadHtml)) ? "already-claimed" : "not-claimable";
  }

  try {
    const claimRes = await fetchImpl(form.action, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ csrf_token: form.csrfToken }).toString(),
    });
    if (isLoginRedirect(claimRes.url) || claimRes.status === 401) return "signed-out";
    if (claimRes.status === 403) return "challenge";
    if (!claimRes.ok && !isApexErrorRedirect(claimRes.url)) return "failed";
    // Confirm ownership directly on the game page (ItchClaim's owns_game_online check).
    const verifyRes = await fetchImpl(normalized, { credentials: "include", cache: "no-store" });
    if (verifyRes.ok) {
      const verifyHtml = await verifyRes.text();
      if (isItchIoOwned(parse(verifyHtml))) return "claimed";
    }
    return "failed";
  } catch (error: unknown) {
    console.error("[itch.io] claim POST failed:", error);
    return "failed";
  }
}

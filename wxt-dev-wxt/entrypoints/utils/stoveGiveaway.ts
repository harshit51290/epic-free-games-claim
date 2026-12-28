import { FreeGame } from "@/entrypoints/types/freeGame.ts";
import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { QueryRoot, readStoveLoginState } from "@/entrypoints/utils/loginState.ts";

export const STOVE_ORIGIN = "https://store.onstove.com";
// Public search filtered to 100%-discounted base games ($0.00).
export const STOVE_SEARCH_URL =
  "https://store.onstove.com/en/store/search?min=0&max=0&onDiscount=true&types=GAME&direction=DISCOUNT";
export const STOVE_GAMES_KEY = "stoveGames";
export const STOVE_CLAIMED_KEY = "stoveClaimed";
export const STOVE_CLAIM_ATTEMPTS_KEY = "stoveClaimAttempts";
export const STOVE_LAST_TAB_CHECK_KEY = "stoveLastTabCheck";
// Giveaways typically last 48-72 hours, so a background SPA tab every 6 hours catches them without noise.
export const STOVE_CHECK_INTERVAL_MS = 6 * 60 * 60_000;

const STOVE_GAME_PATH_RE = /^\/(?:[a-z]{2}(?:-[a-z0-9]{2,4})?\/)?games\/(\d+)(?:\/|$)/i;
const FULL_DISCOUNT_RE = /-?100\s*%/;
const DEMO_BADGE_RE = /^\s*demo\s*$/i;

export function isStoveUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname.toLowerCase() === "store.onstove.com";
  } catch {
    return false;
  }
}

export function stoveGameId(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url, STOVE_ORIGIN);
    if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "store.onstove.com") return null;
    const match = STOVE_GAME_PATH_RE.exec(parsed.pathname);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function canonicalStoveGameUrl(id: string): string {
  return `${STOVE_ORIGIN}/en/games/${id}`;
}

export function isZeroStovePrice(text: string | undefined): boolean {
  if (!text) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/^free$/i.test(trimmed)) return true;
  if (!/\d/.test(trimmed)) return false;
  return !/[1-9]/.test(trimmed);
}

export function isStoveDiscountedFree(discountText: string | undefined, priceText: string | undefined): boolean {
  return typeof discountText === "string"
    && FULL_DISCOUNT_RE.test(discountText)
    && isZeroStovePrice(priceText);
}

function normalizeImageUrl(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("https://")) return trimmed;
  return "";
}

interface SearchElement extends QueryRoot {
  textContent?: string | null;
  getAttribute?(name: string): string | null | undefined;
  querySelectorAll?(selector: string): ArrayLike<SearchElement>;
  parentElement?: SearchElement | null;
}

function elementText(el: SearchElement | null | undefined): string {
  return (el?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function findCardContainer(linkEl: SearchElement, id: string): SearchElement | null {
  let node: SearchElement | null | undefined = linkEl.parentElement ?? null;
  for (let depth = 0; depth < 6 && node; depth++) {
    if (node.querySelector(`#product-title-${id}`) || node.querySelector(`#product-price-${id}`)) {
      return node;
    }
    node = node.parentElement ?? null;
  }
  return linkEl.parentElement ?? null;
}

// Parses rendered cards from https://store.onstove.com/en/store/search?min=0&max=0&onDiscount=true&types=GAME.
// Works with the live DOM Document; keeps only strictly verified -100% / $0.00 non-demo games.
export function parseStoveSearchList(root: Document | HTMLElement): FreeGame[] {
  const anchors = Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href*="/games/"]'));
  const seen = new Set<string>();
  const games: FreeGame[] = [];

  for (const anchor of anchors) {
    const id = stoveGameId(anchor.getAttribute("href") ?? undefined);
    if (!id || seen.has(id)) continue;

    const card = findCardContainer(anchor as unknown as SearchElement, id);
    if (!card) continue;

    const title = elementText(card.querySelector(`#product-title-${id}`) as SearchElement | null);
    const priceText = elementText(card.querySelector(`#product-price-${id}`) as SearchElement | null);
    if (!title || !priceText) continue;

    const badges = Array.from(card.querySelectorAll?.("i, span") ?? []);
    const isDemo = badges.some((el) => DEMO_BADGE_RE.test(elementText(el)));
    if (isDemo) continue;

    const discountBadge = badges.find((el) => FULL_DISCOUNT_RE.test(elementText(el)));
    if (!isStoveDiscountedFree(elementText(discountBadge), priceText)) continue;

    const imgEl = card.querySelector('img[src*="image.onstove.com"], img') as SearchElement | null;
    const img = normalizeImageUrl(imgEl?.getAttribute?.("src") ?? undefined);

    seen.add(id);
    games.push({
      title,
      platform: Platforms.Stove,
      link: canonicalStoveGameUrl(id),
      img,
    });
  }

  return games;
}

export function withStoveClaimStatus(games: FreeGame[], claimedIds: readonly string[]): FreeGame[] {
  if (claimedIds.length === 0) return games;
  const claimed = new Set(claimedIds);
  return games.map((game) => {
    const id = stoveGameId(game.link);
    return id !== null && claimed.has(id) ? { ...game, claimed: true } : game;
  });
}

export type StoveProductAction =
  | "signed-out"
  | "already-claimed"
  | "add-to-library"
  | "buy-free"
  | "not-free"
  | "unreadable";

const OWNED_BUTTON_RE = /^(?:in library|owned|purchased|already owned|download)$/i;
const ADD_TO_LIBRARY_RE = /^add to library$/i;
const BUY_NOW_RE = /^buy now$/i;

// Reads the right-hand purchase sidebar on https://store.onstove.com/en/games/<id>.
// Strict price guard: never returns "buy-free" unless both -100% / 100% discount and a $0 price are shown.
export function readStoveProductState(root: Document | HTMLElement): StoveProductAction {
  if (readStoveLoginState(root) === false) return "signed-out";

  const sidebar = root.querySelector('aside, [role="complementary"]') as HTMLElement | null;
  if (!sidebar) return "unreadable";

  const primaryButton = sidebar.querySelector("button.stds-button.stds-button-primary") as HTMLButtonElement | null;
  if (!primaryButton) return "unreadable";

  const label = (primaryButton.textContent ?? "").replace(/\s+/g, " ").trim();
  if (OWNED_BUTTON_RE.test(label)) return "already-claimed";

  const primaryPrice = (sidebar.querySelector("span.text-brand-primary")?.textContent ?? "").trim();
  const discountedPrice = (sidebar.querySelector("span.text-on-surface-elevation-1")?.textContent ?? "").trim();
  const hasOriginalPrice = sidebar.querySelector("span.line-through") !== null;

  if (ADD_TO_LIBRARY_RE.test(label)) {
    return isZeroStovePrice(primaryPrice) || isZeroStovePrice(discountedPrice) ? "add-to-library" : "not-free";
  }

  if (BUY_NOW_RE.test(label)) {
    const isFreeDiscount = hasOriginalPrice && isStoveDiscountedFree(primaryPrice, discountedPrice);
    return isFreeDiscount ? "buy-free" : "not-free";
  }

  return "unreadable";
}

export function isStoveOwnedConfirmation(root: Document | HTMLElement): boolean {
  const sidebar = root.querySelector('aside, [role="complementary"]') as HTMLElement | null;
  const primaryButton = sidebar?.querySelector("button.stds-button.stds-button-primary") as HTMLButtonElement | null;
  const label = (primaryButton?.textContent ?? "").replace(/\s+/g, " ").trim();
  if (OWNED_BUTTON_RE.test(label)) return true;
  const text = (("body" in root ? root.body?.textContent : root.textContent) ?? "").toLowerCase();
  return /added to (?:your )?library/.test(text);
}

export function isStoveCheckDue(lastCheckAt: unknown, now: Date, intervalMs = STOVE_CHECK_INTERVAL_MS): boolean {
  if (typeof lastCheckAt !== "string") return true;
  const parsed = Date.parse(lastCheckAt);
  if (Number.isNaN(parsed) || parsed > now.getTime()) return true;
  return now.getTime() - parsed >= intervalMs;
}

export type StoveClaimReport =
  | "claimed"
  | "already-claimed"
  | "signed-out"
  | "not-free"
  | "needs-checkout"
  | "failed"
  | "unreadable";

const STOVE_CLAIM_REPORTS: readonly StoveClaimReport[] = [
  "claimed",
  "already-claimed",
  "signed-out",
  "not-free",
  "needs-checkout",
  "failed",
  "unreadable",
];

export function parseStoveClaimReport(value: unknown): StoveClaimReport | null {
  return STOVE_CLAIM_REPORTS.find((report) => report === value) ?? null;
}

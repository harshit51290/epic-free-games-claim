import { describe, expect, it } from 'vitest';
import {
  canonicalStoveGameUrl,
  isStoveCheckDue,
  isStoveDiscountedFree,
  isStoveOwnedConfirmation,
  isStoveUrl,
  isZeroStovePrice,
  parseStoveClaimReport,
  parseStoveSearchList,
  readStoveProductState,
  stoveGameId,
  withStoveClaimStatus,
} from './stoveGiveaway';
import { Platforms } from '../enums/platforms';

function docFrom(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

describe('stoveGiveaway URL and price helpers', () => {
  it('accepts only https store.onstove.com URLs and extracts numeric game IDs', () => {
    expect(isStoveUrl('https://store.onstove.com/en/games/3515')).toBe(true);
    expect(isStoveUrl('http://store.onstove.com/en/games/3515')).toBe(false);
    expect(isStoveUrl('https://store.onstove.com.evil.com/en/games/3515')).toBe(false);
    expect(stoveGameId('https://store.onstove.com/en/games/3515')).toBe('3515');
    expect(stoveGameId('https://store.onstove.com/games/2115')).toBe('2115');
    expect(stoveGameId('/en/games/106489')).toBe('106489');
    expect(stoveGameId('https://store.onstove.com/en/store/search')).toBeNull();
    expect(canonicalStoveGameUrl('3515')).toBe('https://store.onstove.com/en/games/3515');
  });

  it('requires both 100% discount and strict zero price', () => {
    expect(isZeroStovePrice('$0.00')).toBe(true);
    expect(isZeroStovePrice('Free')).toBe(true);
    expect(isZeroStovePrice('₩0')).toBe(true);
    expect(isZeroStovePrice('$0.99')).toBe(false);
    expect(isZeroStovePrice('$9.99')).toBe(false);
    expect(isStoveDiscountedFree('-100%', '$0.00')).toBe(true);
    expect(isStoveDiscountedFree('100%', '$0.00')).toBe(true);
    expect(isStoveDiscountedFree('-90%', '$0.00')).toBe(false);
    expect(isStoveDiscountedFree('-100%', '$1.00')).toBe(false);
  });

  it('parses claim reports and throttles scheduled checks', () => {
    expect(parseStoveClaimReport('needs-checkout')).toBe('needs-checkout');
    expect(parseStoveClaimReport('bogus')).toBeNull();
    const now = new Date('2026-12-28T12:00:00Z');
    expect(isStoveCheckDue(null, now)).toBe(true);
    expect(isStoveCheckDue('2026-12-28T10:00:00Z', now)).toBe(false);
    expect(isStoveCheckDue('2026-12-28T05:00:00Z', now)).toBe(true);
    expect(isStoveCheckDue('2026-12-29T00:00:00Z', now)).toBe(true);
  });
});

describe('parseStoveSearchList', () => {
  it('keeps only verified -100% / $0.00 non-demo games from live search markup', () => {
    const doc = docFrom(`
      <div>
        <div class="card">
          <a href="/en/games/3515" class="absolute"></a>
          <img src="//image.onstove.com/189x189/cover-3515.webp" />
          <h3 id="product-title-3515">GigaBash</h3>
          <i> -100% </i>
          <p class="line-through">$9.99</p>
          <p id="product-price-3515"> $0.00</p>
        </div>
        <div class="card">
          <a href="/en/games/106791" class="absolute"></a>
          <img src="//image.onstove.com/189x189/cover-106791.webp" />
          <h3 id="product-title-106791">Fisherman's Diary</h3>
          <p id="product-price-106791"> Free</p>
        </div>
        <div class="card">
          <a href="/en/games/2115" class="absolute"></a>
          <img src="https://image.onstove.com/demo.webp" />
          <h3 id="product-title-2115">Immune Defence DEMO</h3>
          <span>DEMO</span>
          <i> -100% </i>
          <p id="product-price-2115">$0.00</p>
        </div>
        <div class="card">
          <a href="/en/games/4000" class="absolute"></a>
          <h3 id="product-title-4000">Paid Game</h3>
          <i> -50% </i>
          <p id="product-price-4000">$4.99</p>
        </div>
      </div>
    `);

    const games = parseStoveSearchList(doc);
    expect(games).toEqual([
      {
        title: 'GigaBash',
        platform: Platforms.Stove,
        link: 'https://store.onstove.com/en/games/3515',
        img: 'https://image.onstove.com/189x189/cover-3515.webp',
      },
    ]);
    const marked = withStoveClaimStatus(games, ['3515']);
    expect(marked[0].claimed).toBe(true);
    expect(games[0].claimed).toBeUndefined();
  });
});

describe('readStoveProductState', () => {
  it('detects signed-out product pages via verified header button', () => {
    const doc = docFrom(`
      <header><button class="$gnb-user-button-login">Log In</button></header>
      <aside><button class="stds-button stds-button-primary">Buy Now</button></aside>
    `);
    expect(readStoveProductState(doc)).toBe('signed-out');
  });

  it('returns buy-free only when original price, 100% discount and $0.00 are all present', () => {
    const freeBuy = docFrom(`
      <header><button class="$gnb-user-button-logout">Log Out</button></header>
      <aside>
        <span class="line-through">$9.99</span>
        <span class="text-brand-primary">100%</span>
        <span class="text-on-surface-elevation-1">$0.00</span>
        <button class="stds-button stds-button-primary">Buy Now</button>
      </aside>
    `);
    const paidBuy = docFrom(`
      <header><button class="$gnb-user-button-logout">Log Out</button></header>
      <aside>
        <span class="line-through">$9.99</span>
        <span class="text-brand-primary">50%</span>
        <span class="text-on-surface-elevation-1">$4.99</span>
        <button class="stds-button stds-button-primary">Buy Now</button>
      </aside>
    `);
    expect(readStoveProductState(freeBuy)).toBe('buy-free');
    expect(readStoveProductState(paidBuy)).toBe('not-free');
  });

  it('handles Add to Library and owned confirmation states', () => {
    const addFree = docFrom(`
      <header><button class="$gnb-user-button-logout">Log Out</button></header>
      <aside>
        <span class="text-brand-primary">Free</span>
        <button class="stds-button stds-button-primary">Add to Library</button>
      </aside>
    `);
    const owned = docFrom(`
      <header><button class="$gnb-user-button-logout">Log Out</button></header>
      <aside>
        <button class="stds-button stds-button-primary">In Library</button>
      </aside>
    `);
    expect(readStoveProductState(addFree)).toBe('add-to-library');
    expect(readStoveProductState(owned)).toBe('already-claimed');
    expect(isStoveOwnedConfirmation(owned)).toBe(true);
    expect(isStoveOwnedConfirmation(docFrom('<body>The product has been added to your library.</body>'))).toBe(true);
  });
});

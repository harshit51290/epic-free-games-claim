// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'node-html-parser';
import {
  claimItchIoGame,
  fetchItchIoSalesPage,
  hasItchIoFreeClaimButton,
  isCloudflareChallengeHtml,
  isFullDiscountTag,
  isItchIoClaimUrl,
  isItchIoUrl,
  isZeroPriceText,
  itchIoGameKey,
  mergeItchIoGames,
  normalizeItchIoGameUrl,
  parseItchIoClaimForm,
  parseItchIoSaleList,
  readCookieValue,
  withItchIoClaimStatus,
} from './itchIoGiveaway';
import { Platforms } from '../enums/platforms';
import { StoreRefusedError } from './network';

const SALE_LIST_HTML = `
<html>
  <head><title>Games on sale - itch.io</title></head>
  <body>
    <div class="user_panel"><a href="/logout">Log out</a></div>
    <div class="game_grid_widget browse_game_grid">
      <div class="game_cell" data-game_id="1001">
        <div class="game_thumb"><img data-lazy_src="//img.itch.zone/a.png" /></div>
        <a class="title game_link" href="https://devone.itch.io/will-glow-the-wisp?ac=1">\u200bWill Glow the Wisp</a>
        <div class="price_value">$0.00</div>
        <div class="sale_tag">-100%</div>
      </div>
      <div data-game_id="1002" class="game_cell">
        <div class="game_thumb"><img src="https://img.itch.zone/b.png" /></div>
        <a class="title game_link" href="https://devtwo.itch.io/half-off">Half Off Game</a>
        <div class="price_value">$4.99</div>
        <div class="sale_tag">-50%</div>
      </div>
      <div class="game_cell" data-game_id="1003">
        <div class="game_thumb"><img src="https://img.itch.zone/c.png" /></div>
        <a class="title game_link" href="https://devthree.itch.io/always-free">Always Free Game</a>
        <div class="price_value">$0.00</div>
      </div>
      <div class="game_cell" data-game_id="1004">
        <div class="game_thumb"><img src="https://img.itch.zone/d.png" /></div>
        <a class="title game_link" href="https://evilitch.io/fake">Fake Host</a>
        <div class="sale_tag">-100%</div>
      </div>
      <div class="game_cell" data-game_id="1005">
        <div class="game_thumb"><img src="https://img.itch.zone/e.png" /></div>
        <a class="title game_link" href="https://devfive.itch.io/weird-price">Weird Price</a>
        <div class="price_value">$1.00</div>
        <div class="sale_tag">-100%</div>
      </div>
    </div>
  </body>
</html>
`;

describe('itchIoGiveaway URL and price guards', () => {
  it('accepts only https itch.io and creator subdomains', () => {
    expect(isItchIoUrl('https://itch.io/games/on-sale')).toBe(true);
    expect(isItchIoUrl('https://creator.itch.io/my-game')).toBe(true);
    expect(isItchIoUrl('http://creator.itch.io/my-game')).toBe(false);
    expect(isItchIoUrl('https://evilitch.io/my-game')).toBe(false);
    expect(isItchIoUrl('https://itch.io.evil.com/my-game')).toBe(false);
  });

  it('normalizes creator game links and extracts lowercase keys', () => {
    expect(normalizeItchIoGameUrl('https://DevOne.itch.io/My-Game/?tab=1#top')).toBe('https://devone.itch.io/My-Game');
    expect(itchIoGameKey('https://DevOne.itch.io/My-Game?ref=sale')).toBe('devone.itch.io/my-game');
    expect(normalizeItchIoGameUrl('https://itch.io/games/on-sale')).toBeNull();
    expect(normalizeItchIoGameUrl('https://itch.io/login')).toBeNull();
  });

  it('requires /claim path on itch.io origin for claim POST URLs', () => {
    expect(isItchIoClaimUrl('https://dev.itch.io/my-game/claim/abc')).toBe(true);
    expect(isItchIoClaimUrl('https://dev.itch.io/my-game/purchase')).toBe(false);
    expect(isItchIoClaimUrl('https://evil.com/claim/abc')).toBe(false);
  });

  it('checks -100% discount badges and strict zero prices', () => {
    expect(isFullDiscountTag('-100%')).toBe(true);
    expect(isFullDiscountTag('-99%')).toBe(false);
    expect(isZeroPriceText('$0.00')).toBe(true);
    expect(isZeroPriceText('Free')).toBe(true);
    expect(isZeroPriceText('€0,00')).toBe(true);
    expect(isZeroPriceText('$0.01')).toBe(false);
    expect(isZeroPriceText('$9.99')).toBe(false);
    expect(isZeroPriceText('')).toBe(false);
  });
});

describe('parseItchIoSaleList', () => {
  it('keeps only valid -100% discounted games with zero/absent price and strips zero-width spaces', () => {
    const games = parseItchIoSaleList(SALE_LIST_HTML);
    expect(games).toEqual([
      {
        title: 'Will Glow the Wisp',
        platform: Platforms.ItchIo,
        link: 'https://devone.itch.io/will-glow-the-wisp',
        img: 'https://img.itch.zone/a.png',
      },
    ]);
  });

  it('deduplicates merged lists by creator host and slug', () => {
    const first = { title: 'Game A', platform: Platforms.ItchIo, link: 'https://dev.itch.io/game-a', img: '' };
    const dup = { title: 'Game A Duplicate', platform: Platforms.ItchIo, link: 'https://DEV.itch.io/game-a/', img: '' };
    const second = { title: 'Game B', platform: Platforms.ItchIo, link: 'https://dev.itch.io/game-b', img: '' };
    expect(mergeItchIoGames([first], [dup, second])).toEqual([first, second]);
  });

  it('marks claimed games without mutating originals', () => {
    const games = parseItchIoSaleList(SALE_LIST_HTML);
    const marked = withItchIoClaimStatus(games, ['DEVONE.itch.io/will-glow-the-wisp']);
    expect(marked[0].claimed).toBe(true);
    expect(games[0].claimed).toBeUndefined();
  });
});

describe('fetchItchIoSalesPage', () => {
  it('throws StoreRefusedError when Cloudflare challenge HTML is returned', async () => {
    expect(isCloudflareChallengeHtml('<html><head><title>Just a moment...</title></head></html>')).toBe(true);
    const fetchImpl = vi.fn(async () => new Response('<html><head><title>Just a moment...</title></head></html>', { status: 200 }));
    await expect(fetchItchIoSalesPage(fetchImpl as unknown as typeof fetch)).rejects.toBeInstanceOf(StoreRefusedError);
  });

  it('merges main on-sale page with newest JSON feed and detects login state', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('format=json')) {
        return new Response(JSON.stringify({
          content: `<div class="game_cell" data-game_id="2001">
            <a class="title game_link" href="https://indie.itch.io/new-drop">New Drop</a>
            <div class="sale_tag">-100%</div>
          </div>`,
        }), { status: 200 });
      }
      return new Response(SALE_LIST_HTML, { status: 200 });
    });

    const page = await fetchItchIoSalesPage(fetchImpl as unknown as typeof fetch);
    expect(page.loginState).toBe(true);
    expect(page.hasListingMarkup).toBe(true);
    expect(page.games.map((g) => g.title)).toEqual(['Will Glow the Wisp', 'New Drop']);
  });
});

describe('itch.io claim helpers', () => {
  it('reads CSRF token cookies', () => {
    expect(readCookieValue('foo=bar; itchio_token=abc%3D123; other=1', 'itchio_token')).toBe('abc=123');
    expect(readCookieValue('foo=bar', 'itchio_token')).toBeNull();
  });

  it('requires "Download or claim" with no paid price text', () => {
    const freeDoc = parse('<div class="buy_row"><a class="button buy_btn">Download or claim</a></div>');
    const paidDoc = parse('<div class="buy_row"><span class="price_value">$4.99</span><a class="button buy_btn">Buy Now</a></div>');
    const trickyDoc = parse('<div class="buy_row"><span class="price_value">$4.99</span><a class="button buy_btn">Download or claim</a></div>');
    expect(hasItchIoFreeClaimButton(freeDoc)).toBe(true);
    expect(hasItchIoFreeClaimButton(paidDoc)).toBe(false);
    expect(hasItchIoFreeClaimButton(trickyDoc)).toBe(false);
  });

  it('parses only valid claim forms pointing to /claim on itch.io', () => {
    const valid = '<div class="claim_to_download_box"><form action="/my-game/claim/xyz"><input name="csrf_token" value="tok123"/></form></div>';
    const unsafe = '<div class="claim_to_download_box"><form action="https://evil.example/claim/xyz"><input name="csrf_token" value="tok"/></form></div>';
    expect(parseItchIoClaimForm(valid, 'https://dev.itch.io/my-game/download/123')).toEqual({
      action: 'https://dev.itch.io/my-game/claim/xyz',
      csrfToken: 'tok123',
    });
    expect(parseItchIoClaimForm(unsafe, 'https://dev.itch.io/my-game/download/123')).toBeNull();
  });

  it('returns already-claimed when ownership banner exists', async () => {
    const doc = parse('<div class="purchase_banner">You own this game</div>');
    const fetchImpl = vi.fn();
    const outcome = await claimItchIoGame({
      gameUrl: 'https://dev.itch.io/my-game',
      csrfToken: 'tok',
      doc,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(outcome).toBe('already-claimed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('claims via download_url -> claim form POST and verifies ownership on game page', async () => {
    const doc = parse('<a href="/logout">Log out</a><div class="buy_row"><a class="button buy_btn">Download or claim</a></div>');
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://dev.itch.io/my-game/download_url' && init?.method === 'POST') {
        return new Response(JSON.stringify({ url: 'https://dev.itch.io/my-game/download/abc' }), { status: 200 });
      }
      if (url === 'https://dev.itch.io/my-game/download/abc') {
        return new Response(
          '<div class="claim_to_download_box warning_box"><form action="https://dev.itch.io/my-game/claim/xyz"><input name="csrf_token" value="formtok"/></form></div>',
          { status: 200 },
        );
      }
      if (url === 'https://dev.itch.io/my-game/claim/xyz' && init?.method === 'POST') {
        return new Response('<html>ok</html>', { status: 200 });
      }
      if (url === 'https://dev.itch.io/my-game') {
        return new Response('<span class="ownership_reason">You own this game</span>', { status: 200 });
      }
      return new Response('unexpected', { status: 500 });
    });

    const outcome = await claimItchIoGame({
      gameUrl: 'https://dev.itch.io/my-game',
      csrfToken: 'cookietok',
      doc,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(outcome).toBe('claimed');
  });

  it('reports signed-out when download_url returns invalid user', async () => {
    const doc = parse('<div class="buy_row"><a class="button buy_btn">Download or claim</a></div>');
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ errors: ['invalid user'] }), { status: 200 }));
    const outcome = await claimItchIoGame({
      gameUrl: 'https://dev.itch.io/my-game',
      csrfToken: 'cookietok',
      doc,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(outcome).toBe('signed-out');
  });
});

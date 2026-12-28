import { Platforms } from "@/entrypoints/enums/platforms.ts";
import { epicProductKey } from "@/entrypoints/utils/epicGames.ts";
import { steamAppId } from "@/entrypoints/utils/steamOwnership.ts";
import { primeOfferKey } from "@/entrypoints/utils/primeGamingGiveaway.ts";
import { itchIoGameKey } from "@/entrypoints/utils/itchIoGiveaway.ts";
import { stoveGameId } from "@/entrypoints/utils/stoveGiveaway.ts";

export function claimGameKey(platform: Platforms, url: string | undefined): string | undefined {
    if (!url) return undefined;
    if (platform === Platforms.Epic) return epicProductKey(url) ?? undefined;
    if (platform === Platforms.Steam) {
        const id = steamAppId(url);
        return id === null ? undefined : String(id);
    }
    if (platform === Platforms.PrimeGaming) return primeOfferKey(url) ?? undefined;
    if (platform === Platforms.ItchIo) return itchIoGameKey(url) ?? undefined;
    if (platform === Platforms.Stove) return stoveGameId(url) ?? undefined;
    return undefined;
}

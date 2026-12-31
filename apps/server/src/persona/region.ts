import type { RegionMention, RegionPack } from '@almost-real/shared';

/**
 * 地域消歧：用户画像城市 > 地域包 resolve > 反问。
 * 禁止用模型世界知识直接消歧；这里只使用地域包里的线索。
 */
export function resolveRegionMentions(
  text: string,
  profileCity: string | null,
  pack: RegionPack,
): RegionMention[] {
  const results: RegionMention[] = [];
  for (const place of pack.places) {
    const aliases = [...place.aliases].sort((a, b) => b.length - a.length);
    for (const alias of aliases) {
      const idx = text.indexOf(alias);
      if (idx < 0) continue;
      const context = text.slice(Math.max(0, idx - 12), idx + alias.length + 12);
      const hasOther = place.otherCityCues.some((cue) => context.includes(cue));
      const hasLocal = place.localCues.some((cue) => context.includes(cue));
      const profileMatchesPack = Boolean(
        profileCity && (profileCity.includes(pack.city) || pack.city.includes(profileCity)),
      );
      let resolution: RegionMention['resolution'];
      let hint: string | undefined;
      // ★ 顺序：用户画像城市 > 地域包线索 > 反问
      if (profileCity && !profileMatchesPack) {
        resolution = 'other';
        hint = '外地';
      } else if (hasOther) {
        resolution = 'other';
        hint = '外地';
      } else if (profileMatchesPack) {
        resolution = 'local';
        hint = '本地';
      } else if (hasLocal) {
        resolution = 'local';
        hint = '本地';
      } else {
        resolution = 'ambiguous';
        hint = `哪个${place.name}`;
      }
      results.push({ place: place.name, resolution, hint });
      break;
    }
  }
  return results;
}

export function ambiguousMentions(mentions: RegionMention[]): RegionMention[] {
  return mentions.filter((m) => m.resolution === 'ambiguous');
}

export function localMentions(mentions: RegionMention[]): RegionMention[] {
  return mentions.filter((m) => m.resolution === 'local');
}

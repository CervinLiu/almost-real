import type { RegionPack } from '@almost-real/shared';

export function lexiconPrompt(pack: RegionPack): string {
  const words = pack.lexicon.map((l) => `${l.word}=${l.meaning}`).join('、');
  return `${pack.speech}；可用词：${words}`;
}

export function findLexiconWord(text: string, pack: RegionPack): string | null {
  for (const item of pack.lexicon) {
    if (text.includes(item.word)) return item.word;
  }
  return null;
}

export function speechHabitsFromCard(habits: string[]): string {
  return habits.join('；');
}

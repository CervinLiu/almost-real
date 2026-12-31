import type { Perception, PersonaCard, RegionPack } from '@almost-real/shared';
import { extractEntities } from '../state/retrieval';
import { resolveRegionMentions } from '../persona/region';
import { emotionOf, sentimentScore } from './sentiment';
import { repairLevelFromText } from '../state/mood';
import { minuteOfDay } from '../time';

export interface PerceiveContext {
  card: PersonaCard;
  region: RegionPack;
  interests: { node: string; depth: number }[];
  now: number;
  userCity: string | null;
}

export function dictionaryFor(
  card: PersonaCard,
  region: RegionPack,
  interests: { node: string }[],
): string[] {
  return [
    ...interests.map((i) => i.node),
    ...region.places.flatMap((p) => [p.name, ...p.aliases]),
    ...region.lexicon.map((l) => l.word),
    ...card.catchphrases,
  ];
}

export function perceive(text: string, ctx: PerceiveContext): Perception {
  const dictionary = dictionaryFor(ctx.card, ctx.region, ctx.interests);
  const entities = extractEntities(text, { dictionary });
  const deep = ctx.interests.filter((i) => i.depth >= 3);
  const shallow = ctx.interests.filter((i) => i.depth === 2);
  const deepHits = deep.filter((i) => text.includes(i.node)).map((i) => i.node);
  const shallowHits = shallow.filter((i) => text.includes(i.node)).map((i) => i.node);
  const regionMentions = resolveRegionMentions(text, ctx.userCity, ctx.region);
  const minute = minuteOfDay(ctx.now);
  const quoteCandidates: string[] = [];
  for (const m of text.matchAll(/[“「"]([^”」"]{2,8})[”」"]/gu)) {
    if (m[1]) quoteCandidates.push(m[1]!.trim());
  }
  for (const m of text.matchAll(/(?:现在都叫|我们那就叫|我们这叫|叫做|叫)([^，。！？\s]{2,6})/gu)) {
    if (m[1]) quoteCandidates.push(m[1]!.trim());
  }
  return {
    text,
    entities,
    topics: [...deepHits, ...shallowHits, ...regionMentions.map((m) => m.place)],
    sentiment: sentimentScore(text),
    emotion: emotionOf(text),
    question:
      /[?？]/u.test(text) ||
      /(吗|呢|什么|怎么|哪|几|多少|是不是|能不能|好不好|要不要|有没有|谁|为啥|为什么|可不可以|干嘛|做什么|干啥|在吗|几点了|啥|如何)/u.test(
        text,
      ) ||
      /([\u4e00-\u9fa5])不\1/u.test(text),
    userSharing:
      /^(今天|我跟你说|刚|刚才|我昨天|我周末|你知道吗|跟你说|我发现|最近还|最近很)/u.test(text) ||
      (/我/u.test(text) && text.length >= 14 && /(今天|昨天|最近|刚才|周末)/u.test(text)),
    mentionsOtherWoman:
      /(女同事|女生|女孩|美女|前女友|前任|相亲|别的女生|有个女生|她比你懂|她比你好看)/u.test(text),
    mentionComparison: /(比你懂|比你好看|比你好|人家|学学)/u.test(text),
    lateNight: minute < 5 * 60 || minute >= 23 * 60,
    correction: /(你记错|不对|说错了|不是这样|搞错)/u.test(text),
    repair: repairLevelFromText(text),
    deepInterestHits: deepHits,
    shallowInterestHits: shallowHits,
    regionMentions,
    vocabCandidates: [...new Set(quoteCandidates)].slice(0, 5),
    isProactiveReply: false,
  };
}

export function isPureAcknowledgment(text: string): boolean {
  return /^(嗯+|哦+|行|好|好的|知道了|收到|可以)[。.!！~～\s]*$/u.test(text.trim());
}

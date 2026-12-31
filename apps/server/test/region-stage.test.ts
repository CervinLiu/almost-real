import { describe, expect, it } from 'vitest';
import { resolveRegionMentions, ambiguousMentions, localMentions } from '../src/persona/region';
import { seedRegionPack } from '../src/persona/card';
import {
  allowsEnNa,
  allowsIntimacy,
  canPotentiallyUpgrade,
  gatesForStage,
  nextStage,
  previousStage,
  stageLabel,
  stageRule,
  stageXpThreshold,
  stageInfoFor,
} from '../src/persona/stage';
import { maskParamsFor, selectFace } from '../src/persona/mask';

const pack = seedRegionPack();

describe('region disambiguation (Nanshan)', () => {
  const cases: { text: string; expected: 'local' | 'other' | 'ambiguous' }[] = [
    { text: '我今天要去南山玩', expected: 'local' },
    { text: '南山那边下雪了吗', expected: 'local' },
    { text: '周末去南山吃拌面', expected: 'local' },
    { text: '深圳南山有什么好玩的', expected: 'other' },
    { text: '我公司在南山科技园', expected: 'other' },
    { text: '南山房价多少', expected: 'ambiguous' },
    { text: '南山怎么走', expected: 'ambiguous' },
    { text: '听说南山有个滑雪场', expected: 'local' },
    { text: '乌鲁木齐南山冬天冷吗', expected: 'local' },
    { text: '南山有什么好吃的', expected: 'ambiguous' },
    { text: '我听说深圳南山房价很贵', expected: 'other' },
    { text: '南山那边能吃农家乐吗', expected: 'local' },
    { text: '周末去南山滑雪', expected: 'local' },
    { text: '南山离乌鲁木齐市区远吗', expected: 'local' },
    { text: '从深圳南山到科技园怎么走', expected: 'other' },
    { text: '南山羊肉听说不错', expected: 'local' },
    { text: '南山冷不冷', expected: 'local' },
    { text: '我朋友在深圳南山上班', expected: 'other' },
    { text: '南山好玩吗', expected: 'ambiguous' },
    { text: '去年去过南山 人太多了', expected: 'local' },
  ];
  it.each(cases)('$text → $expected', ({ text, expected }) => {
    const mentions = resolveRegionMentions(text, null, pack);
    expect(mentions).toHaveLength(1);
    expect(mentions[0]!.resolution).toBe(expected);
  });

  it('profile city overrides ambiguity, explicit other city still wins', () => {
    expect(resolveRegionMentions('南山房价多少', '乌鲁木齐', pack)[0]!.resolution).toBe('local');
    expect(resolveRegionMentions('深圳南山房价多少', '乌鲁木齐', pack)[0]!.resolution).toBe('other');
    expect(ambiguousMentions(resolveRegionMentions('南山怎么走', null, pack))).toHaveLength(1);
    expect(localMentions(resolveRegionMentions('我现在去南山', null, pack))).toHaveLength(1);
  });
});

describe('stage matrix', () => {
  it('exposes 0-5 stages and rules', () => {
    expect(stageInfoFor(0).name).toBe('陌生');
    expect(stageInfoFor(5).name).toBe('稳定');
    expect(stageRule(0)).toContain('不主动');
    expect(stageLabel(3)).toContain('暧昧');
    expect(nextStage(4)).toBe(5);
    expect(nextStage(5)).toBeNull();
    expect(previousStage(0)).toBeNull();
    expect(previousStage(2)).toBe(1);
    expect(stageXpThreshold(1)).toBe(30);
    expect(gatesForStage(1)).toEqual(['first_real_talk']);
    expect(canPotentiallyUpgrade(0, 29)).toBe(false);
    expect(canPotentiallyUpgrade(0, 30)).toBe(true);
    expect(canPotentiallyUpgrade(5, 9999)).toBe(false);
    expect(allowsIntimacy(2)).toBe(false);
    expect(allowsIntimacy(3)).toBe(true);
    expect(allowsEnNa(3)).toBe(false);
    expect(allowsEnNa(4)).toBe(true);
  });

  it('switches public/private face only when all conditions hold', () => {
    expect(selectFace({ stage: 2, isPrivateScene: true, security: 0.9, withPartner: true })).toBe('public');
    expect(selectFace({ stage: 4, isPrivateScene: false, security: 0.9, withPartner: true })).toBe('public');
    expect(selectFace({ stage: 4, isPrivateScene: true, security: 0.2, withPartner: true })).toBe('public');
    expect(selectFace({ stage: 4, isPrivateScene: true, security: 0.9, withPartner: false })).toBe('public');
    expect(selectFace({ stage: 4, isPrivateScene: true, security: 0.9, withPartner: true })).toBe('private');
    expect(maskParamsFor('public').disclosure).toBeLessThan(maskParamsFor('private').disclosure);
  });
});

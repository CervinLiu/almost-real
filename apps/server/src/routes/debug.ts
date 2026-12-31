import type { Runtime } from '../engine/runtime';
import { loadInterests, loadOpinions, loadSeeds, loadVocab } from '../state/growth';
import { dayKey } from '../time';

export function listInterestsForDebug(runtime: Runtime): Record<string, unknown> {
  const date = dayKey(Date.now());
  const interests = loadInterests(runtime.sqlite, runtime.personaId);
  const opinions = loadOpinions(runtime.sqlite, runtime.personaId);
  const vocab = loadVocab(runtime.sqlite, runtime.personaId);
  const seeds = loadSeeds(runtime.sqlite, runtime.personaId, date);
  return {
    interests: interests.map((i) => ({
      node: i.node,
      depth: i.depth,
      weight: i.weight,
      source: i.source,
      lastTouched: i.lastTouched,
    })),
    opinions,
    vocab: vocab.map((v) => ({
      word: v.word,
      freq: v.freq,
      firstSeen: v.firstSeen,
      lastSeen: v.lastSeen,
      source: v.source,
    })),
    seeds,
    relation: runtime.relation(),
  };
}

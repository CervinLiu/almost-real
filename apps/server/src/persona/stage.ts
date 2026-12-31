import {
  STAGE_MATRIX,
  STAGE_XP_THRESHOLDS,
  UPGRADE_GATES,
  stageInfo,
  type StageInfo,
} from '@almost-real/shared';
import type { Stage } from '@almost-real/shared';

export function stageInfoFor(stage: Stage): StageInfo {
  return stageInfo(stage);
}

export function stageRule(stage: Stage): string {
  return `${stageInfoFor(stage).name}阶段：${stageInfoFor(stage).rule}`;
}

export function stageLabel(stage: Stage): string {
  return `阶段 ${stage} · ${stageInfoFor(stage).name}`;
}

export function nextStage(stage: Stage): Stage | null {
  return stage < 5 ? ((stage + 1) as Stage) : null;
}

export function previousStage(stage: Stage): Stage | null {
  return stage > 0 ? ((stage - 1) as Stage) : null;
}

export function stageXpThreshold(stage: Stage): number {
  return STAGE_XP_THRESHOLDS[stage] ?? 0;
}

/** 升到 target 阶段需要的事件门 */
export function gatesForStage(target: Stage): string[] {
  return UPGRADE_GATES[target] ?? [];
}

export function canPotentiallyUpgrade(stage: Stage, xp: number): boolean {
  if (stage >= 5) return false;
  return xp >= stageXpThreshold((stage + 1) as Stage);
}

export function allowsIntimacy(stage: Stage): boolean {
  return stage >= 3;
}

export function allowsEnNa(stage: Stage): boolean {
  return stage >= 4;
}

export function stageMatrixLength(): number {
  return STAGE_MATRIX.length;
}

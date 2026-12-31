import type { Stage } from '@almost-real/shared';

export interface MaskParams {
  warmth: number;
  sharpness: number;
  disclosure: number;
  dependence: number;
  patience: number;
}

export const MASK_PUBLIC: MaskParams = {
  warmth: 0.35,
  sharpness: 0.7,
  disclosure: 0.15,
  dependence: 0.1,
  patience: 0.4,
};

export const MASK_PRIVATE: MaskParams = {
  warmth: 0.9,
  sharpness: 0.2,
  disclosure: 0.8,
  dependence: 0.6,
  patience: 0.7,
};

export type MaskFace = 'public' | 'private';

export interface FaceContext {
  stage: Stage;
  isPrivateScene: boolean;
  security: number;
  withPartner: boolean;
}

/**
 * 切换条件：对象是他 + 阶段 ≥ 3 + 场景私密（不是在工作/聚会）+ 心情安全。
 * 任一不满足，走公开面。
 */
export function selectFace(ctx: FaceContext): MaskFace {
  if (!ctx.withPartner) return 'public';
  if (ctx.stage < 3) return 'public';
  if (!ctx.isPrivateScene) return 'public';
  if (ctx.security < 0.45) return 'public';
  return 'private';
}

export function maskParamsFor(face: MaskFace): MaskParams {
  return face === 'private' ? MASK_PRIVATE : MASK_PUBLIC;
}

export function isPrivateBlockType(type: string): boolean {
  return ['home', 'phone', 'wake'].includes(type);
}

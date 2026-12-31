import { z } from 'zod';
import { MASK_VALUES } from './types';

export const DecideRawSchema = z.object({
  saw: z.boolean().default(true),
  will_reply: z.boolean(),
  delay_seconds: z.number().finite().min(5).max(28800).default(25),
  mood_delta: z
    .object({
      valence: z.number().finite().min(-0.6).max(0.6),
      arousal: z.number().finite().min(-0.6).max(0.6),
    })
    .default({ valence: 0, arousal: 0 }),
  sarcasm_stage: z.number().int().min(0).max(4).default(0),
  intent: z.string().min(1).max(240),
  mask: z.enum(MASK_VALUES),
  bubble_count: z.number().int().min(1).max(3).default(1),
  target_length: z.enum(['short', 'mid', 'long']).default('short'),
  forbidden: z.array(z.string().max(20)).max(16).default([]),
  must_not_answer: z.boolean().default(false),
  callback: z.string().max(240).nullable().default(null),
  interest_hint: z.string().max(60).nullable().default(null),
  propensity: z.number().finite().min(0).max(1).optional(),
  goal_served: z.string().max(60).nullable().default(null),
  reason: z.string().max(240).default(''),
});
export type DecideRaw = z.infer<typeof DecideRawSchema>;

export const ExpressRawSchema = z.object({
  inner: z.string().max(400).default(''),
  bubbles: z.array(z.string().max(80)).min(1).max(3),
});
export type ExpressRaw = z.infer<typeof ExpressRawSchema>;

export const ChatSendSchema = z.object({
  text: z.string().min(1).max(2000),
});

export const DebugStageSchema = z.object({
  stage: z.number().int().min(0).max(5),
});

export const DebugOocSchema = z.object({
  message_id: z.string().min(1),
  category: z.string().min(1).max(40),
  note: z.string().max(500).default(''),
});

export const DebugTickSchema = z.object({
  now: z.number().int().positive().optional(),
});

export const DebugReplaySchema = z.object({
  message_id: z.string().min(1),
});

export const AdminDistillSchema = z.object({
  input: z.string().min(1),
  me: z.string().min(1),
  her: z.string().min(1),
  out: z.string().min(1),
  format: z.enum(['wechat-sqlite', 'jsonl', 'csv']).optional(),
  dateRanges: z.array(z.object({ from: z.string(), to: z.string(), stage: z.string() })).optional(),
});

export const DistillRecordSchema = z.object({
  ts: z.number().finite(),
  sender_id: z.string(),
  type: z.enum(['text', 'image', 'voice', 'emoji', 'system', 'other']).default('text'),
  text: z.string(),
  reply_to: z.string().nullable().optional(),
});
export type DistillRecord = z.infer<typeof DistillRecordSchema>;

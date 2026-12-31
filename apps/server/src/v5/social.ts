import { randomUUID } from 'node:crypto';
import type { IdentityManager } from '../console/identityManager';
import type { SqliteDb } from '../db/client';
import { seededRng } from '../rng';
import {
  addContactMessage,
  addComment,
  addInnerThought,
  ensureBond,
  saveBond,
  getContact,
  getContactMask,
  getCrisis,
  likePost,
  listContactMessages,
  saveContactMask,
} from './store';

import { clamp01, type ContactMask, type ContactRow } from './model';

const OWNER_PRIVATE_HINTS = /(我妈|我家|住院|银行卡|工资|病历|分手|我前任|我家地址)/u;

export interface ContactChatContext {
  contact: ContactRow;
  mask: ContactMask;
  history: { role: string; text: string }[];
  text: string;
  now: number;
}
export type ContactGenerator = (ctx: ContactChatContext) => Promise<string | null> | string | null;

export async function contactChat(
  sqlite: SqliteDb,
  personaId: string,
  contactId: string,
  text: string,
  now: number,
  generate?: ContactGenerator,
): Promise<{
  reply: string;
  mask: ReturnType<typeof getContactMask>;
  note: string;
  generatedBy?: string;
} | null> {
  const contact = getContact(sqlite, personaId, contactId);
  if (!contact) return null;
  const mask = getContactMask(sqlite, personaId, contactId);
  const history = listContactMessages(sqlite, personaId, contactId, 12);
  addContactMessage(sqlite, personaId, contactId, 'user', text, now);
  const rng = seededRng(personaId, contactId, String(now), 'contact-chat');
  const disliked = /不喜欢|烦|表面|有用|忍着|不想理/u.test(contact.notes);
  const warm = mask.warmth > 0.6;
  const formal = mask.formality > 0.6;
  const historyText = history.map((h) => h.text).join(' ');
  let reply = '';
  let generatedBy = 'fallback';
  if (generate) {
    try {
      const generated = await generate({ contact, mask, history, text, now });
      if (generated && generated.trim()) {
        reply = generated.trim().slice(0, 400);
        generatedBy = 'llm';
      }
    } catch {
      // 失败回退模板
    }
  }
  if (reply) {
    // 使用表达层结果，不再套模板
  } else if (/(在吗|干嘛|忙吗|吃了吗|最近怎么样|最近好吗)/u.test(text)) {
    reply = warm ? '还好 你呢' : formal ? '还行 谢谢' : '挺好的';
  } else if (/(帮我|借|钱|住址|身份证|银行卡|我妈|住院)/u.test(text)) {
    // 不泄漏 owner 的私事，也不答应现实转账
    reply = '这个我不太清楚 你问本人吧';
  } else if (contact.relation === 'colleague') {
    reply = formal ? '嗯 我这边还在忙 回头说' : '行 改天聊';
  } else if (contact.relation === 'family') {
    reply = '我挺好的 你别操心';
  } else if (disliked) {
    reply = warm ? '好呀 有空一起' : '再看吧';
  } else if (/(吃饭|周末|出来|见面)/u.test(text)) {
    reply = rng() < 0.5 ? '这周有点满 下次吧' : '可以 你定时间';
  } else {
    reply = historyText.includes('哈哈') ? '哈哈 是吧' : '嗯 然后呢';
  }
  // 防止任何情况下把 owner 隐私当成联系人谈资
  if (OWNER_PRIVATE_HINTS.test(reply)) reply = '这个我不太清楚 你问本人吧';
  // 联系人也有独立 Bond；聊天后轻微更新
  const bond = ensureBond(sqlite, personaId, now, contactId);
  saveBond(
    sqlite,
    personaId,
    { ...bond, trust: clamp01(bond.trust + 0.005), curiosity: clamp01(bond.curiosity + 0.01) },
    now,
    contactId,
  );
  sqlite
    .prepare('UPDATE contacts SET last_seen_at = ? WHERE persona_id = ? AND id = ?')
    .run(now, personaId, contactId);
  addContactMessage(sqlite, personaId, contactId, 'assistant', reply, now + 1000);
  // 内心真实评价：与聊天里的表面热情分开
  addInnerThought(sqlite, personaId, {
    id: `im-contact-${randomUUID()}`,
    personaId,
    contactId,
    ts: now,
    thought: disliked
      ? `其实我不太喜欢${contact.name}，但表面上还得热络一点`
      : `跟${contact.name}聊这些，还算轻松`,
    appraisal: {
      desirability: disliked ? -0.2 : 0.2,
      fairness: 0,
      agency: 'other',
      certainty: 0.5,
      urgency: 0.2,
      relevance: 0.4,
    },
    emotion: { valence: 0, arousal: 0.1, irritation: disliked ? 0.3 : 0.1 },
    goal: { type: 'display', intensity: 0.3, deadline: null },
    action: 'none',
    reason: '表面关系与真实态度分开',
  });
  return { reply, mask, note: contact.notes, generatedBy };
}

export function applyBreakupEffects(sqlite: SqliteDb, personaId: string, now: number): boolean {
  if (getCrisis(sqlite, personaId).phase !== 'breakup') return false;
  const key = `breakup_effects:${personaId}`;
  const done = sqlite.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
    { value: string } | undefined;
  if (done) return false;
  const cfgRow = sqlite
    .prepare('SELECT config_json FROM identity_configs WHERE persona_id = ?')
    .get(personaId) as { config_json: string } | undefined;
  if (cfgRow) {
    try {
      const cfg = JSON.parse(cfgRow.config_json) as { image?: { signature?: string } };
      cfg.image = { ...(cfg.image ?? {}), signature: '算了' };
      sqlite
        .prepare('UPDATE identity_configs SET config_json = ?, updated_at = ? WHERE persona_id = ?')
        .run(JSON.stringify(cfg), now, personaId);
    } catch {
      // ignore config parse failure
    }
  }
  const recentPost = sqlite
    .prepare("SELECT 1 FROM posts WHERE persona_id = ? AND text LIKE '%算了%' AND ts > ?")
    .get(personaId, now - 86400000);
  if (!recentPost) {
    sqlite
      .prepare('INSERT INTO posts (id, persona_id, ts, text, image_url) VALUES (?, ?, ?, ?, NULL)')
      .run(`post-breakup-${randomUUID()}`, personaId, now, '算了，先这样。');
  }
  sqlite
    .prepare(
      'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    .run(key, String(now));
  return true;
}

export function exposeContactMask(
  sqlite: SqliteDb,
  personaId: string,
  contactId: string,
  now: number,
): { ok: boolean; trust: number; mask: ReturnType<typeof getContactMask> } | null {
  const contact = getContact(sqlite, personaId, contactId);
  if (!contact) return null;
  // 对账/被主人看到聊天记录：面具掉落，名声与信任受损
  const mask = saveContactMask(
    sqlite,
    personaId,
    contactId,
    { warmth: 0.1, disclosure: 0.02, agreeableness: 0.1, formality: 0.8 },
    now,
  );
  // 直接改 trust，避免循环依赖 store 的 updateContactTrust 导出
  sqlite
    .prepare('UPDATE contacts SET trust = ?, notes = ? WHERE persona_id = ? AND id = ?')
    .run(Math.max(0, contact.trust - 0.25), `${contact.notes}（面具被对账/掉了）`, personaId, contactId);
  addInnerThought(sqlite, personaId, {
    id: `im-exposed-${randomUUID()}`,
    personaId,
    contactId,
    ts: now,
    thought: `面具被看到了，${contact.name}大概不会再信我`,
    appraisal: {
      desirability: -0.7,
      fairness: -0.4,
      agency: 'self',
      certainty: 0.8,
      urgency: 0.6,
      relevance: 0.8,
    },
    emotion: { valence: -0.4, arousal: 0.3, irritation: 0.4 },
    goal: { type: 'repair', intensity: 0.7, deadline: null },
    action: 'withdraw',
    reason: '两面被对账，名声受损',
  });
  return { ok: true, trust: Math.max(0, contact.trust - 0.25), mask };
}

export function updateProfileSignature(
  manager: IdentityManager,
  personaId: string,
  signature: string,
  now: number,
): { ok: boolean; error?: string; signature?: string } {
  const key = `profile_changed:${personaId}`;
  const row = manager.sqlite.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
    { value: string } | undefined;
  if (row && now - Number(row.value) < 7 * 86400000) {
    return { ok: false, error: 'profile_change_cooldown' };
  }
  const sig = signature.trim().slice(0, 80);
  manager.updateConfig(personaId, { image: { signature: sig } }, now);
  manager.sqlite
    .prepare(
      'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    .run(key, String(now));
  return { ok: true, signature: sig };
}

export function addPost(
  sqlite: SqliteDb,
  personaId: string,
  text: string,
  now: number,
): { id: string; ts: number } {
  const id = `post-${randomUUID()}`;
  sqlite
    .prepare('INSERT INTO posts (id, persona_id, ts, text, image_url) VALUES (?, ?, ?, ?, NULL)')
    .run(id, personaId, now, text.slice(0, 160));
  return { id, ts: now };
}

export function personRelations(
  sqlite: SqliteDb,
  personaId: string,
): { crisis: ReturnType<typeof getCrisis> } {
  return { crisis: getCrisis(sqlite, personaId) };
}

export { addComment, likePost };

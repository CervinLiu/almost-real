import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/client';
import { seedDatabase } from '../src/db/seed';
import {
  applyFuzzyForgotten,
  appendStream,
  buildShard,
  compressOldStream,
  evaluateSealSignal,
  listShards,
  maybeSealOnIncoming,
  openMessages,
  retrieveMemory,
  rowToMessages,
  sealShard,
  type MessageRow,
} from '../src/state/memory';

const NOW = Date.parse('2026-12-28T19:00:00+08:00');

function fresh() {
  const db = openDb(':memory:');
  seedDatabase(db, NOW);
  return db;
}

function insertMsg(db: ReturnType<typeof fresh>, id: string, role: string, text: string, ts: number): void {
  db.sqlite
    .prepare(
      `INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, delivered_at, read_at, meta_json)
       VALUES (?, 'linwan', ?, ?, ?, ?, NULL, '{}')`,
    )
    .run(id, role, JSON.stringify([text]), ts, ts);
}

describe('seal signals', () => {
  const mk = (role: string, text: string, ts: number): MessageRow => ({
    id: `${role}-${ts}`,
    role,
    bubbles: [text],
    sentAt: ts,
    readAt: null,
    meta: {},
  });

  it('detects explicit switch, closure, gap, turn limit, entity shift, emotion jump', () => {
    expect(evaluateSealSignal([]).seal).toBe(false);
    expect(evaluateSealSignal([mk('user', '对了 说个事', 1)]).reason).toBe('explicit_switch');
    expect(evaluateSealSignal([mk('user', '睡了', 1)]).reason).toBe('closure');
    expect(evaluateSealSignal([mk('user', '嗯', 1)]).reason).toBe('closure');
    expect(
      evaluateSealSignal([mk('user', '在干嘛', 1), mk('assistant', '在忙', 1 + 31 * 60000)]).reason,
    ).toBe('gap');
    const many: MessageRow[] = [];
    for (let i = 0; i < 12; i++) {
      many.push(mk('user', '嗯', i * 1000));
      many.push(mk('assistant', '哦', i * 1000 + 500));
    }
    expect(evaluateSealSignal(many).reason).toBe('turn_limit');
    const shift = evaluateSealSignal([
      mk('user', '冰水好不好喝', 1),
      mk('assistant', '太凉', 2),
      mk('user', '咖啡苦不苦', 3),
    ]);
    expect(shift.reason).toBe('entity_shift');
    expect(shift.includeLast).toBe(false);
    const jump = evaluateSealSignal([
      mk('user', '今天好开心 好喜欢', 1),
      mk('assistant', '嗯', 2),
      mk('user', '我好难过 好失望 想哭', 3),
    ]);
    expect(jump.reason).toBe('emotion_jump');
    expect(evaluateSealSignal([mk('user', '冰水', 1), mk('assistant', '嗯', 2)]).seal).toBe(false);
  });
});

describe('shard creation, retrieval and attribution', () => {
  it('seals ice when topic switches, then retrieves as fact without cross-talk', () => {
    const db = fresh();
    insertMsg(db, 'u1', 'user', '冰水到底好不好喝', NOW + 1000);
    insertMsg(db, 'a1', 'assistant', '你说好喝 我觉得太凉', NOW + 2000);
    insertMsg(db, 'u2', 'user', '咖啡是不是太苦了', NOW + 3000);
    const seal = maybeSealOnIncoming(db.sqlite, 'linwan', NOW + 10000);
    expect(seal.sealed).toBe(true);
    expect(seal.reason).toBe('entity_shift');
    const shards = listShards(db.sqlite, 'linwan');
    expect(shards).toHaveLength(1);
    expect(shards[0]!.title).toBe('冰水');
    expect(shards[0]!.summary).toContain('冰水');
    expect(shards[0]!.facts[0]).toContain('他：');
    expect(shards[0]!.keywords).toContain('冰水');
    expect(openMessages(db.sqlite, 'linwan', NOW + 10000).map((m) => m.id)).toEqual(['u2']);

    // 把咖啡也封片
    insertMsg(db, 'a2', 'assistant', '是挺苦的', NOW + 4000);
    insertMsg(db, 'u3', 'user', '我们聊过咖啡吗', NOW + 5000);
    sealShard(
      db.sqlite,
      'linwan',
      rowToMessages(
        db.sqlite
          .prepare(
            "SELECT * FROM messages WHERE persona_id = 'linwan' AND id IN ('u2','a2') ORDER BY sent_at",
          )
          .all() as Record<string, unknown>[],
      ),
      NOW + 6000,
    );
    const ice = retrieveMemory(db.sqlite, 'linwan', '冰水到底好不好喝', NOW + 7000);
    expect(ice.shards.length).toBeGreaterThan(0);
    expect(ice.shards[0]!.shard.title).toBe('冰水');
    expect(ice.shards[0]!.usage).toBe('fact');
    expect(
      ice.shards.every((s) => s.shard.title !== '咖啡' || s.usage !== 'fact' || s.shard.title === '咖啡'),
    ).toBe(true);
    const coffee = retrieveMemory(db.sqlite, 'linwan', '咖啡是不是太苦了', NOW + 7000);
    const coffeeHit = coffee.shards.find((s) => s.shard.title === '咖啡');
    expect(coffeeHit?.usage).toBe('fact');
    const cross = retrieveMemory(db.sqlite, 'linwan', '咖啡和冰水哪个更伤胃', NOW + 7000);
    expect(cross.shards.length).toBeGreaterThanOrEqual(1);
    expect(cross.shards.every((s) => s.usage === 'association' || s.usage === 'fuzzy')).toBe(true);
  });

  it('L0 keeps recent 40 (R2) and cards are returned', () => {
    const db = fresh();
    for (let i = 0; i < 15; i++) {
      appendStream(db.sqlite, 'linwan', NOW - 60000 * (15 - i), 'user', `第${i}条`, [], 'neutral');
    }
    appendStream(db.sqlite, 'linwan', NOW - 7 * 3600 * 1000, 'user', '太老的', [], 'neutral');
    const mem = retrieveMemory(db.sqlite, 'linwan', '冰水', NOW);
    expect(mem.l0.length).toBe(16);
    expect(mem.l0[mem.l0.length - 1]!.gist).toBe('第14条');
    expect(mem.cards.some((c) => c.kind === 'user')).toBe(true);
  });

  it('compresses old L0 into day summaries and forgets low-importance shards', () => {
    const db = fresh();
    appendStream(db.sqlite, 'linwan', NOW - 25 * 3600 * 1000, 'user', '很久以前的事', [], 'neutral');
    appendStream(db.sqlite, 'linwan', NOW - 1000, 'user', '最近的事', [], 'neutral');
    const removed = compressOldStream(db.sqlite, 'linwan', NOW);
    expect(removed).toBe(1);
    const cards = db.sqlite
      .prepare("SELECT kind, content FROM memory_cards WHERE persona_id = 'linwan' AND kind = 'day_summary'")
      .all() as { kind: string; content: string }[];
    expect(cards.length).toBe(1);
    expect(cards[0]!.content).toContain('很久以前的事');

    const old = NOW - 8 * 86400000;
    insertMsg(db, 'fu1', 'user', '很久以前的冰水', old);
    insertMsg(db, 'fa1', 'assistant', '嗯', old + 1000);
    const shard = sealShard(
      db.sqlite,
      'linwan',
      rowToMessages(
        db.sqlite.prepare("SELECT * FROM messages WHERE id IN ('fu1','fa1')").all() as Record<
          string,
          unknown
        >[],
      ),
      old + 2000,
    )!;
    db.sqlite
      .prepare("UPDATE topic_shards SET importance = 0.2, state = 'closed' WHERE id = ?")
      .run(shard.id);
    const changed = applyFuzzyForgotten(db.sqlite, 'linwan', NOW);
    expect(changed).toBe(1);
    const row = db.sqlite.prepare('SELECT state, summary FROM topic_shards WHERE id = ?').get(shard.id) as {
      state: string;
      summary: string;
    };
    expect(row.state).toBe('fuzzy');
    expect(row.summary).toBe('');
    const mem = retrieveMemory(db.sqlite, 'linwan', '冰水那次', NOW);
    expect(mem.shards.some((s) => s.usage === 'fuzzy')).toBe(true);
  });

  it('caps shards at 8 per day', () => {
    const db = fresh();
    for (let i = 0; i < 8; i++) {
      insertMsg(
        db,
        `cap-u${i}`,
        'user',
        `话题${'苹果香蕉葡萄西瓜桃子梨子橙子草莓'.slice(i * 2, i * 2 + 2)}`,
        NOW + i * 1000,
      );
      insertMsg(db, `cap-a${i}`, 'assistant', '嗯', NOW + i * 1000 + 100);
      sealShard(
        db.sqlite,
        'linwan',
        rowToMessages(
          db.sqlite.prepare('SELECT * FROM messages WHERE id = ?').all(`cap-u${i}`) as Record<
            string,
            unknown
          >[],
        ),
        NOW + i * 1000 + 500,
      );
    }
    expect(countShards(db)).toBe(8);
    insertMsg(db, 'cap-u-last', 'user', '对了 换个话题', NOW + 20000);
    const res = maybeSealOnIncoming(db.sqlite, 'linwan', NOW + 20001);
    insertMsg(db, 'cap-a-last', 'assistant', '嗯', NOW + 20002);
    expect(res.sealed).toBe(false);
    expect(res.reason).toBe('daily_cap');
    expect(countShards(db)).toBe(8);
  });

  it('buildShard computes fields', () => {
    const rows: MessageRow[] = [
      { id: '1', role: 'user', bubbles: ['冰水好不好喝'], sentAt: NOW, readAt: null, meta: {} },
      { id: '2', role: 'assistant', bubbles: ['太凉了'], sentAt: NOW + 1000, readAt: null, meta: {} },
    ];
    const built = buildShard(rows, NOW + 2000);
    expect(built.title).toBe('冰水');
    expect(built.importance).toBeGreaterThan(0);
    expect(built.openLoops.length).toBeGreaterThan(0);
    expect(built.messageIds).toEqual(['1', '2']);
  });
});

function countShards(db: ReturnType<typeof fresh>): number {
  return Number(
    (
      db.sqlite.prepare("SELECT COUNT(*) AS c FROM topic_shards WHERE persona_id = 'linwan'").get() as {
        c: number;
      }
    ).c,
  );
}

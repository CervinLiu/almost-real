import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import yaml from 'yaml';
import type { PersonaCard, IdentityConfig } from '@almost-real/shared';
import type { IdentityManager } from './identityManager';
import { loadConfig } from './config';
import { loadPersonaCard } from '../db/seed';
import { config as envConfig } from '../config';

function assetDir(personaId: string): string {
  return path.join(envConfig.repoRoot, 'data', 'assets', personaId);
}

export function exportPersonaPack(manager: IdentityManager, personaId: string): Buffer {
  const sqlite = manager.sqlite;
  const loaded = loadConfig(sqlite, personaId);
  const card = loadPersonaCard(sqlite, personaId);
  const bank = sqlite
    .prepare('SELECT stage, emotion, scene, text, length, has_emoji FROM style_bank WHERE persona_id = ?')
    .all(personaId) as Record<string, unknown>[];
  const prompts = sqlite
    .prepare('SELECT kind, content FROM prompt_versions WHERE persona_id = ? AND active = 1')
    .all(personaId) as { kind: string; content: string }[];
  const zip = new AdmZip();
  const files: string[] = [];
  const add = (name: string, data: string | Buffer): void => {
    zip.addFile(name, Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'));
    files.push(name);
  };
  add(
    'manifest.json',
    JSON.stringify(
      {
        format: 'persona.pack/1',
        version: loaded.version,
        name: card.name,
        exportedAt: new Date().toISOString(),
        personaId,
        files: [
          'manifest.json',
          'persona.yaml',
          'style_bank.jsonl',
          'few_shots.jsonl',
          'prompts/overrides.md',
          'version.json',
          'assets/avatar.png',
        ],
      },
      null,
      2,
    ),
  );
  add(
    'persona.yaml',
    yaml.stringify({
      persona: card,
      config: {
        personality: loaded.config.personality,
        tone: loaded.config.tone,
        life: loaded.config.life,
        relation: loaded.config.relation,
      },
    }),
  );
  add('style_bank.jsonl', bank.map((b) => JSON.stringify(b)).join('\n') + (bank.length ? '\n' : ''));
  const fewShots = bank
    .slice(0, 30)
    .map((b) => JSON.stringify({ context: [{ role: 'user', content: '在干嘛' }], reply: String(b.text) }));
  add('few_shots.jsonl', fewShots.join('\n') + (fewShots.length ? '\n' : ''));
  const overrides = [
    '# 提示词覆盖（追加，不覆盖宪法）',
    '',
    '## 宪法追加',
    loaded.config.prompts.constitutionOverride || '',
    '',
    '## 表达追加',
    loaded.config.prompts.expressTemplateOverride || '',
    '',
    ...(prompts.length ? ['## 历史激活版本'] : []),
    ...prompts.map((p) => `- ${p.kind}`),
  ].join('\n');
  add('prompts/overrides.md', overrides);
  add(
    'version.json',
    JSON.stringify({ version: loaded.version, config: loaded.config, exportedAt: Date.now() }, null, 2),
  );
  const avatarPath = path.join(assetDir(personaId), 'avatar.png');
  if (fs.existsSync(avatarPath)) add('assets/avatar.png', fs.readFileSync(avatarPath));
  const momentsDir = path.join(assetDir(personaId), 'moments');
  if (fs.existsSync(momentsDir)) {
    for (const f of fs.readdirSync(momentsDir).slice(0, 9)) {
      add(`assets/moments/${f}`, fs.readFileSync(path.join(momentsDir, f)));
    }
  }
  return zip.toBuffer();
}

export interface ImportedPack {
  card: PersonaCard;
  config: Partial<IdentityConfig>;
  styleBank: {
    stage: string;
    emotion: string;
    scene: string;
    text: string;
    length: number;
    has_emoji: boolean;
  }[];
  files: string[];
}

export function parsePersonaPack(buffer: Buffer): ImportedPack {
  const zip = new AdmZip(buffer);
  const manifestEntry = zip.getEntry('manifest.json');
  if (!manifestEntry) throw new Error('pack_manifest_missing');
  const manifest = JSON.parse(manifestEntry.getData().toString('utf8')) as { format?: string };
  if (!manifest.format || !manifest.format.startsWith('persona.pack')) throw new Error('pack_format_invalid');
  const personaEntry = zip.getEntry('persona.yaml');
  if (!personaEntry) throw new Error('pack_persona_missing');
  const parsed = yaml.parse(personaEntry.getData().toString('utf8')) as {
    persona?: PersonaCard;
    config?: Partial<IdentityConfig>;
  };
  if (!parsed.persona) throw new Error('pack_persona_invalid');
  const bank: ImportedPack['styleBank'] = [];
  const bankEntry = zip.getEntry('style_bank.jsonl');
  if (bankEntry) {
    for (const line of bankEntry.getData().toString('utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        bank.push(JSON.parse(line) as ImportedPack['styleBank'][number]);
      } catch {
        // skip malformed
      }
    }
  }
  let config: Partial<IdentityConfig> = parsed.config ?? {};
  const versionEntry = zip.getEntry('version.json');
  if (versionEntry) {
    try {
      const v = JSON.parse(versionEntry.getData().toString('utf8')) as { config?: IdentityConfig };
      if (v.config) config = v.config;
    } catch {
      // ignore
    }
  }
  const overridesEntry = zip.getEntry('prompts/overrides.md');
  if (overridesEntry) {
    const md = overridesEntry.getData().toString('utf8');
    const constitu = md.split('## 宪法追加')[1]?.split('## ')[0]?.trim() ?? '';
    const express = md.split('## 表达追加')[1]?.split('## ')[0]?.trim() ?? '';
    config.prompts = {
      constitutionOverride: constitu,
      expressTemplateOverride: express,
      reviewRulesEnabled: config.prompts?.reviewRulesEnabled ?? {},
    };
  }
  return { card: parsed.persona, config, styleBank: bank, files: zip.getEntries().map((e) => e.entryName) };
}

export function saveAvatar(personaId: string, dataUrl: string): string {
  const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/u);
  if (!m) throw new Error('avatar_format_invalid');
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1]!;
  const dir = assetDir(personaId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `avatar.${ext}`);
  fs.writeFileSync(file, Buffer.from(m[2]!, 'base64'));
  const pngCopy = path.join(dir, 'avatar.png');
  if (ext !== 'png') fs.copyFileSync(file, pngCopy);
  return `/api/console/assets/${personaId}/avatar.${ext}`;
}

export function listAssetFiles(personaId: string): string[] {
  const dir = assetDir(personaId);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir);
}

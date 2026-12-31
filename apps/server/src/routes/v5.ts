import type { FastifyInstance } from 'fastify';
import type { IdentityManager } from '../console/identityManager';
import { fail } from './console';
import AdmZip from 'adm-zip';
import {
  addContact,
  allClaims,
  ensureBond,
  ensureOwnerContact,
  getCrisis,
  getWounds,
  listBaseStyles,
  listContacts,
  listGoalsV5,
  listContactMessages,
  listPostsV5,
  recentInner,
  recordRedLine,
  recordWound,
  saveBaseStyle,
  repairLatestWound,
  saveBond,
  addComment,
  likePost,
  getClaim,
  exposeClaim,
} from '../v5/store';
import {
  contactChat,
  addPost,
  updateProfileSignature,
  exposeContactMask,
  applyBreakupEffects,
} from '../v5/social';
import {
  ILINK_CAPABILITIES,
  OFFICIAL_ACCOUNT_CAPABILITIES,
  PERSONAL_DEVICE_CAPABILITIES,
  deviceAgentMock,
} from '../v5/deviceAgent';
import { bondSummary } from '../v5/model';

function needManager(getManager: () => IdentityManager | null, reply: any): IdentityManager | null {
  const manager = getManager();
  if (!manager) fail(reply, 503, 'console_unavailable');
  return manager;
}

function pidOf(request: any, manager: IdentityManager): string {
  return String(
    request.body?.personaId ??
      request.query?.personaId ??
      request.params?.personaId ??
      manager.getActiveId() ??
      'linwan',
  );
}

export function registerV5Routes(app: FastifyInstance, getManager: () => IdentityManager | null): void {
  app.get('/api/v5/contacts', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const personaId = pidOf(request, manager);
    ensureOwnerContact(manager.sqlite, personaId, Date.now());
    return { contacts: listContacts(manager.sqlite, personaId) };
  });

  app.post('/api/v5/contacts', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const body = (request.body ?? {}) as any;
    const personaId = String(body.personaId ?? manager.getActiveId() ?? 'linwan');
    if (!body.name) return fail(reply, 400, 'name_required');
    const contact = addContact(
      manager.sqlite,
      personaId,
      {
        id: body.id,
        name: String(body.name),
        kind: body.kind,
        relation: body.relation,
        notes: String(body.notes ?? ''),
        trust: Number(body.trust ?? 0.4),
      },
      Date.now(),
    );
    return { ok: true, contact };
  });

  app.get('/api/v5/contacts/:contactId/messages', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { contactId } = request.params as { contactId: string };
    const personaId = pidOf(request, manager);
    return { messages: listContactMessages(manager.sqlite, personaId, contactId, 100) };
  });

  app.post('/api/v5/contacts/:contactId/messages', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { contactId } = request.params as { contactId: string };
    const body = (request.body ?? {}) as any;
    const personaId = String(body.personaId ?? manager.getActiveId() ?? 'linwan');
    if (!body.text) return fail(reply, 400, 'text_required');
    const runtime = manager.runtimeFor(personaId);
    const res = await contactChat(
      manager.sqlite,
      personaId,
      contactId,
      String(body.text),
      Date.now(),
      (ctx) => runtime.contactReply(ctx),
    );
    if (!res) return fail(reply, 404, 'contact_not_found');
    return { ...res };
  });

  app.post('/api/v5/contacts/:contactId/expose', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { contactId } = request.params as { contactId: string };
    const body = (request.body ?? {}) as any;
    const personaId = String(body.personaId ?? manager.getActiveId() ?? 'linwan');
    const res = exposeContactMask(manager.sqlite, personaId, contactId, Date.now());
    if (!res) return fail(reply, 404, 'contact_not_found');
    return { ...res };
  });

  app.get('/api/v5/posts', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const personaId = pidOf(request, manager);
    const posts = listPostsV5(manager.sqlite, personaId) as Record<string, unknown>[];
    const comments = manager.sqlite
      .prepare('SELECT * FROM post_comments WHERE persona_id = ? ORDER BY created_at ASC')
      .all(personaId) as Record<string, unknown>[];
    const likes = manager.sqlite
      .prepare('SELECT * FROM post_likes WHERE persona_id = ?')
      .all(personaId) as Record<string, unknown>[];
    return {
      posts: posts.map((p) => ({
        ...p,
        comments: comments.filter((c) => c.post_id === p.id),
        likes: likes.filter((l) => l.post_id === p.id),
      })),
    };
  });

  app.post('/api/v5/posts', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const body = (request.body ?? {}) as any;
    const personaId = String(body.personaId ?? manager.getActiveId() ?? 'linwan');
    if (!body.text) return fail(reply, 400, 'text_required');
    return { ok: true, post: addPost(manager.sqlite, personaId, String(body.text), Date.now()) };
  });

  app.post('/api/v5/posts/:postId/comments', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { postId } = request.params as { postId: string };
    const body = (request.body ?? {}) as any;
    const personaId = String(body.personaId ?? manager.getActiveId() ?? 'linwan');
    if (!body.text) return fail(reply, 400, 'text_required');
    addComment(
      manager.sqlite,
      personaId,
      postId,
      String(body.contactId ?? 'owner'),
      String(body.text),
      Date.now(),
    );
    return { ok: true };
  });

  app.post('/api/v5/posts/:postId/likes', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { postId } = request.params as { postId: string };
    const body = (request.body ?? {}) as any;
    const personaId = String(body.personaId ?? manager.getActiveId() ?? 'linwan');
    likePost(manager.sqlite, personaId, postId, String(body.contactId ?? 'owner'), Date.now());
    return { ok: true };
  });

  app.post('/api/v5/profile', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const body = (request.body ?? {}) as any;
    const personaId = String(body.personaId ?? manager.getActiveId() ?? 'linwan');
    if (!body.signature) return fail(reply, 400, 'signature_required');
    const res = updateProfileSignature(manager, personaId, String(body.signature), Date.now());
    if (!res.ok) return fail(reply, 409, res.error ?? 'profile_change_failed');
    return { ok: true, signature: res.signature };
  });

  app.get('/api/v5/relationship/:personaId', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    ensureOwnerContact(manager.sqlite, personaId, Date.now());
    const bond = ensureBond(manager.sqlite, personaId, Date.now());
    return {
      bond,
      bond_summary: bondSummary(bond),
      crisis: getCrisis(manager.sqlite, personaId),
      wounds: getWounds(manager.sqlite, personaId),
      goals: listGoalsV5(manager.sqlite, personaId),
      claims: allClaims(manager.sqlite, personaId),
      inner: recentInner(manager.sqlite, personaId, 20),
    };
  });

  app.post('/api/v5/relationship/:personaId/redline', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    const body = (request.body ?? {}) as any;
    const severity = Math.max(1, Math.min(3, Number(body.severity ?? 2)));
    recordWound(manager.sqlite, personaId, String(body.type ?? 'redline'), severity, Date.now());
    recordRedLine(
      manager.sqlite,
      personaId,
      String(body.type ?? 'redline'),
      severity,
      String(body.note ?? ''),
      Date.now(),
    );
    applyBreakupEffects(manager.sqlite, personaId, Date.now());
    return {
      ok: true,
      crisis: getCrisis(manager.sqlite, personaId),
      wounds: getWounds(manager.sqlite, personaId),
    };
  });

  app.post('/api/v5/relationship/:personaId/repair', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    const repaired = repairLatestWound(manager.sqlite, personaId, Date.now());
    const bond = ensureBond(manager.sqlite, personaId, Date.now());
    if (repaired)
      saveBond(
        manager.sqlite,
        personaId,
        {
          ...bond,
          resentment: Math.max(0, bond.resentment - 0.1),
          trust: Math.min(1, bond.trust + 0.06),
          security: Math.min(1, bond.security + 0.05),
        },
        Date.now(),
      );
    return {
      ok: true,
      repaired,
      crisis: getCrisis(manager.sqlite, personaId),
      bond: ensureBond(manager.sqlite, personaId, Date.now()),
    };
  });

  app.post('/api/v5/claims/:claimId/expose', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { claimId } = request.params as { claimId: string };
    const claim = getClaim(manager.sqlite, claimId);
    if (!claim) return fail(reply, 404, 'claim_not_found');
    const before = ensureBond(manager.sqlite, claim.personaId, Date.now());
    const now = Date.now();
    exposeClaim(manager.sqlite, claimId, now);
    recordWound(manager.sqlite, claim.personaId, 'lie_exposed', 1, now);
    saveBond(
      manager.sqlite,
      claim.personaId,
      { ...before, trust: Math.max(0, before.trust - 0.2), resentment: Math.min(1, before.resentment + 0.1) },
      now,
    );
    return {
      ok: true,
      claim: getClaim(manager.sqlite, claimId),
      bond: ensureBond(manager.sqlite, claim.personaId, now),
    };
  });

  app.get('/api/v5/inner/:personaId', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const { personaId } = request.params as { personaId: string };
    return { inner: recentInner(manager.sqlite, personaId, 100) };
  });

  app.get('/api/v5/base-style', async (_request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    return { versions: listBaseStyles(manager.sqlite) };
  });

  app.post('/api/v5/base-style/import', async (request, reply) => {
    const manager = needManager(getManager, reply);
    if (!manager) return;
    const body = (request.body ?? {}) as any;
    if (!body.zipBase64) return fail(reply, 400, 'zip_required');
    try {
      const zip = new AdmZip(Buffer.from(String(body.zipBase64), 'base64'));
      const manifest = zip.getEntry('manifest.json')
        ? JSON.parse(zip.getEntry('manifest.json')!.getData().toString('utf8'))
        : { format: 'unknown' };
      if (!String(manifest.format ?? '').startsWith('persona.pack'))
        return fail(reply, 400, 'pack_format_invalid');
      const baseMeta = zip.getEntry('base_style.json')
        ? JSON.parse(zip.getEntry('base_style.json')!.getData().toString('utf8'))
        : null;
      if (!baseMeta) return fail(reply, 400, 'base_style_missing');
      const fewshotsEntry = zip.getEntry('base_fewshots.jsonl');
      const fewshots = fewshotsEntry
        ? fewshotsEntry
            .getData()
            .toString('utf8')
            .split(/\r?\n/)
            .filter(Boolean)
            .map((l) => {
              try {
                return String((JSON.parse(l) as { text?: string }).text ?? '');
              } catch {
                return '';
              }
            })
            .filter(Boolean)
        : [];
      const metrics = zip.getEntry('base_style.json')
        ? JSON.parse(zip.getEntry('base_style.json')!.getData().toString('utf8'))
        : {};
      saveBaseStyle(
        manager.sqlite,
        {
          version: String(baseMeta.version ?? manifest.baseStyleVersion ?? `import-${Date.now()}`),
          metrics,
          fewshots,
          lexicon: zip.getEntry('base_lexicon.json')
            ? JSON.parse(zip.getEntry('base_lexicon.json')!.getData().toString('utf8'))
            : [],
          rhythm: zip.getEntry('base_rhythm.json')
            ? JSON.parse(zip.getEntry('base_rhythm.json')!.getData().toString('utf8'))
            : {},
          license: String(baseMeta.license ?? 'BASE_STYLE_LICENSE'),
        },
        Date.now(),
      );
      return {
        ok: true,
        version: String(baseMeta.version ?? manifest.baseStyleVersion),
        fewshots: fewshots.length,
        note: '只接收了人格包；原始 DB/JSONL 未上传',
      };
    } catch (err) {
      return fail(reply, 400, `base_style_import_failed:${(err as Error).message}`);
    }
  });

  app.get('/api/v5/device-agent/capabilities', async () => {
    return {
      matrix: {
        'wechat-ilink': ILINK_CAPABILITIES,
        'wechat-official': OFFICIAL_ACCOUNT_CAPABILITIES,
        'wechat-personal': PERSONAL_DEVICE_CAPABILITIES,
      },
      ilink: ILINK_CAPABILITIES,
      official: OFFICIAL_ACCOUNT_CAPABILITIES,
      personal: PERSONAL_DEVICE_CAPABILITIES,
      mock: deviceAgentMock.snapshot(),
      note: '未验证绝不显示 connected；真实 Device Agent 未接',
    };
  });

  app.post('/api/v5/device-agent/mock/connect', async () => {
    deviceAgentMock.connect();
    return { ok: true, ...deviceAgentMock.snapshot() };
  });

  app.post('/api/v5/device-agent/mock/action', async (request, reply) => {
    const body = (request.body ?? {}) as any;
    let receipt;
    switch (body.action) {
      case 'send_text':
        receipt = deviceAgentMock.sendText(String(body.to ?? 'filehelper'), String(body.text ?? ''));
        break;
      case 'read_messages':
        receipt = deviceAgentMock.readMessages();
        break;
      case 'add_friend':
        receipt = deviceAgentMock.addFriend(String(body.phone ?? ''));
        break;
      case 'add_friends_bulk':
        receipt = deviceAgentMock.addFriendsBulk(Array.isArray(body.phones) ? body.phones : []);
        break;
      case 'post_moments':
        receipt = deviceAgentMock.postMoments(String(body.text ?? ''));
        break;
      case 'update_profile':
        receipt = deviceAgentMock.updateProfile({ nickname: body.nickname, signature: body.signature });
        break;
      case 'typing':
        receipt = deviceAgentMock.typing();
        break;
      case 'ban':
        receipt = deviceAgentMock.detectBan(String(body.reason ?? 'mock ban'));
        break;
      default:
        return fail(reply, 400, 'unknown_action');
    }
    return { ok: receipt.ok, receipt, ...deviceAgentMock.snapshot() };
  });
}

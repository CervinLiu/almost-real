import { useEffect, useState } from 'react';
import { apiDelete, apiPost } from './api';
import { ConfigField, FieldRow, Slider, getPath, patchFromPath, useFetch } from './ConsoleCommon';

interface Props {
  tab: string;
  cfg: any;
  deviations: string[];
  sources: Record<string, string>;
  patch: (obj: any, summary?: string) => Promise<void>;
  pid: string;
  mode: 'basic' | 'advanced' | 'expert';
  onReload: () => Promise<void>;
}

const ATTACHMENTS = [
  { value: 'secure', label: '安全型' },
  { value: 'anxious', label: '焦虑型' },
  { value: 'avoidant', label: '回避型' },
  { value: 'disorganized', label: '矛盾型' },
];
const CONFLICTS = [
  { value: 'cold_war', label: '冷战' },
  { value: 'outburst', label: '爆发' },
  { value: 'reason', label: '讲道理' },
  { value: 'coquetry', label: '撒娇' },
  { value: 'vanish', label: '消失半天' },
];
const PRESETS: Record<string, any> = {
  温柔: {
    sliders: { extraversion: 0.45, emotionality: 0.75, dominance: 0.3, adventure: 0.4, spontaneity: 0.5 },
    attachment: 'secure',
    conflictStyle: 'reason',
    relationshipSliders: {
      clinginess: 0.55,
      proactiveFrequency: 0.5,
      jealousySensitivity: 0.5,
      sarcasmIntensity: 0.3,
      apologyDifficulty: 0.4,
    },
  },
  高冷: {
    sliders: { extraversion: 0.3, emotionality: 0.35, dominance: 0.75, adventure: 0.35, spontaneity: 0.3 },
    attachment: 'avoidant',
    conflictStyle: 'cold_war',
    relationshipSliders: {
      clinginess: 0.25,
      proactiveFrequency: 0.3,
      jealousySensitivity: 0.4,
      sarcasmIntensity: 0.75,
      apologyDifficulty: 0.8,
    },
  },
  直球: {
    sliders: { extraversion: 0.7, emotionality: 0.5, dominance: 0.6, adventure: 0.5, spontaneity: 0.65 },
    attachment: 'secure',
    conflictStyle: 'reason',
    relationshipSliders: {
      clinginess: 0.5,
      proactiveFrequency: 0.7,
      jealousySensitivity: 0.4,
      sarcasmIntensity: 0.4,
      apologyDifficulty: 0.35,
    },
  },
  敏感: {
    sliders: { extraversion: 0.4, emotionality: 0.85, dominance: 0.35, adventure: 0.4, spontaneity: 0.5 },
    attachment: 'anxious',
    conflictStyle: 'coquetry',
    relationshipSliders: {
      clinginess: 0.8,
      proactiveFrequency: 0.65,
      jealousySensitivity: 0.85,
      sarcasmIntensity: 0.45,
      apologyDifficulty: 0.6,
    },
  },
  疯一点: {
    sliders: { extraversion: 0.85, emotionality: 0.75, dominance: 0.6, adventure: 0.85, spontaneity: 0.9 },
    attachment: 'disorganized',
    conflictStyle: 'outburst',
    relationshipSliders: {
      clinginess: 0.7,
      proactiveFrequency: 0.8,
      jealousySensitivity: 0.75,
      sarcasmIntensity: 0.8,
      apologyDifficulty: 0.7,
    },
  },
};

export function BasicPersonality({ cfg, deviations, sources, patch }: Props) {
  return (
    <section className="panel">
      <h2>基础层：5 个滑杆 + 预设</h2>
      <p className="muted small">基础层只开放 5 个性格滑杆和预设；需要更多控制，切到“高级”或“专家”。</p>
      <div className="preset-row">
        {Object.keys(PRESETS).map((name) => (
          <button key={name} onClick={() => void patch({ personality: PRESETS[name] }, `预设：${name}`)}>
            {name}
          </button>
        ))}
      </div>
      {[
        ['extraversion', '外向'],
        ['emotionality', '感性'],
        ['dominance', '强势'],
        ['adventure', '冒险'],
        ['spontaneity', '随性'],
      ].map(([key, label]) => (
        <FieldRow
          key={key}
          label={label!}
          path={`personality.sliders.${key}`}
          deviations={deviations}
          sources={sources}
        >
          <Slider
            value={Number(getPath(cfg, `personality.sliders.${key}`) ?? 0.5)}
            onCommit={(v) => void patch(patchFromPath(`personality.sliders.${key}`, v))}
          />
        </FieldRow>
      ))}
      <div className="muted small">
        当前：{cfg.personality.attachment} / {cfg.personality.conflictStyle} /{' '}
        {cfg.personality.preset || '无预设'}
      </div>
    </section>
  );
}

function PresetButtons({ patch }: { patch: Props['patch'] }) {
  return (
    <div className="preset-row">
      {Object.keys(PRESETS).map((name) => (
        <button
          key={name}
          onClick={() => void patch({ personality: { ...PRESETS[name], preset: name } }, `预设：${name}`)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

export function PersonalityTab({ tab, cfg, deviations, sources, patch, mode, onReload, pid }: Props) {
  if (tab === '形象') {
    const upload = async (file: File | undefined) => {
      if (!file) return;
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result ?? ''));
        r.onerror = () => reject(new Error('read_failed'));
        r.readAsDataURL(file);
      });
      await apiPost('/api/console/avatar', { dataUrl });
      await onReload();
    };
    return (
      <section className="panel">
        <h2>形象</h2>
        <div className="avatar-edit">
          <div className="avatar big">
            {cfg.image.avatarUrl ? <img src={cfg.image.avatarUrl} alt="" /> : cfg.image.nickname.slice(0, 1)}
          </div>
          <div className="row wrap">
            <label className="file-btn">
              上传头像
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => void upload(e.target.files?.[0])}
              />
            </label>
            <button
              onClick={async () => {
                await apiPost('/api/console/avatar', {});
                await onReload();
              }}
            >
              随机生成
            </button>
          </div>
        </div>
        {cfg.image.avatarHistory?.length > 1 && (
          <div className="row wrap history">
            {cfg.image.avatarHistory.map((u: string) => (
              <img
                key={u}
                src={u}
                alt=""
                onClick={() => void patch(patchFromPath('image.avatarUrl', u), '切换历史头像')}
              />
            ))}
          </div>
        )}
        <div className="two-col">
          <ConfigField
            label="昵称"
            path="image.nickname"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <FieldRow label="ID" path="image.id" deviations={deviations} sources={sources}>
            <div className="readonly">{cfg.image.id}</div>
          </FieldRow>
          <ConfigField
            label="签名"
            path="image.signature"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="头像自动更换"
            path="image.avatarAutoChangeFrequency"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            options={[
              { value: 'never', label: '不换' },
              { value: 'weekly', label: '每周' },
              { value: 'monthly', label: '每月' },
            ]}
          />
          <ConfigField
            label="朋友圈频率（每天）"
            path="life.momentsPerDay"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="number"
          />
          <ConfigField
            label="照片/文字比例"
            path="image.moments.imageTextRatio"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="number"
          />
          <ConfigField
            label="朋友圈风格"
            path="image.moments.style"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            options={[
              { value: 'life', label: '生活' },
              { value: 'literary', label: '文艺' },
              { value: 'sarcastic', label: '吐槽' },
            ]}
          />
          <ConfigField
            label="带图片"
            path="image.moments.withImages"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="json"
          />
          <ConfigField
            label="拍照话题"
            path="image.moments.photoTopics"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="json"
          />
          <ConfigField
            label="照片风格"
            path="image.photoStyle"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="json"
          />
          <ConfigField
            label="打字速度"
            path="image.typingSpeed"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="number"
          />
          <ConfigField
            label="emoji 集"
            path="image.emojiSet"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="json"
          />
          <ConfigField
            label="标点习惯"
            path="image.punctuationHabits"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="错别字倾向"
            path="image.typoLevel"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            options={[
              { value: 'off', label: '关' },
              { value: 'low', label: '低' },
              { value: 'medium', label: '中' },
            ]}
          />
          <ConfigField
            label="在线状态"
            path="image.onlineStatus"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            options={[
              { value: 'invisible', label: '隐身' },
              { value: 'visible', label: '可见' },
              { value: 'partner_only', label: '仅对方可见' },
            ]}
          />
        </div>
        <div className="muted small">
          语音 TTS
          已预留配置结构（image.voice），本版本不接真实语音合成；头像、昵称、签名、朋友圈频率保存后即时生效。
        </div>
      </section>
    );
  }

  if (tab === '人格') {
    return (
      <section className="panel">
        <h2>人格</h2>
        <PresetButtons patch={patch} />
        <h3>性格（5）</h3>
        {[
          ['extraversion', '外向'],
          ['emotionality', '感性'],
          ['dominance', '强势'],
          ['adventure', '冒险'],
          ['spontaneity', '随性'],
        ].map(([key, label]) => (
          <FieldRow
            key={key}
            label={label!}
            path={`personality.sliders.${key}`}
            deviations={deviations}
            sources={sources}
          >
            <Slider
              value={Number(getPath(cfg, `personality.sliders.${key}`) ?? 0.5)}
              onCommit={(v) => void patch(patchFromPath(`personality.sliders.${key}`, v))}
            />
          </FieldRow>
        ))}
        <h3>关系（5）</h3>
        {[
          ['clinginess', '粘人'],
          ['proactiveFrequency', '主动'],
          ['jealousySensitivity', '吃醋敏感'],
          ['sarcasmIntensity', '讽刺强度'],
          ['apologyDifficulty', '道歉难度'],
        ].map(([key, label]) => (
          <FieldRow
            key={key}
            label={label!}
            path={`personality.relationshipSliders.${key}`}
            deviations={deviations}
            sources={sources}
          >
            <Slider
              value={Number(getPath(cfg, `personality.relationshipSliders.${key}`) ?? 0.5)}
              onCommit={(v) => void patch(patchFromPath(`personality.relationshipSliders.${key}`, v))}
            />
          </FieldRow>
        ))}
        <h3>语气（2）</h3>
        {[
          ['sentenceLength', '句长倾向'],
          ['particleDensity', '语气词密度'],
        ].map(([key, label]) => (
          <FieldRow
            key={key}
            label={label!}
            path={`personality.toneSliders.${key}`}
            deviations={deviations}
            sources={sources}
          >
            <Slider
              value={Number(getPath(cfg, `personality.toneSliders.${key}`) ?? 0.5)}
              onCommit={(v) => void patch(patchFromPath(`personality.toneSliders.${key}`, v))}
            />
          </FieldRow>
        ))}
        <div className="two-col">
          <ConfigField
            label="依恋类型"
            path="personality.attachment"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            options={ATTACHMENTS}
          />
          <ConfigField
            label="冲突风格"
            path="personality.conflictStyle"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            options={CONFLICTS}
          />
          <ConfigField
            label="价值观（数组）"
            path="personality.values"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="json"
          />
          <ConfigField
            label="雷区/禁忌（数组）"
            path="personality.taboos"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="json"
          />
          <ConfigField
            label="边界（数组）"
            path="personality.boundaries"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="json"
          />
          <ConfigField
            label="口头禅（最多 5）"
            path="personality.catchphrases"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="json"
          />
          <ConfigField
            label="金钱观"
            path="personality.moneyView"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="家庭观"
            path="personality.familyView"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="工作观"
            path="personality.workView"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
        </div>
        <div className="muted small">
          依恋类型会调节吃醋/修复阈值；冲突风格决定冲突时的冷淡/爆发/消失/撒娇；12
          个滑杆会改变对话节奏与长度。
        </div>
      </section>
    );
  }

  if (tab === '语气') {
    return <ToneTab cfg={cfg} deviations={deviations} sources={sources} patch={patch} />;
  }

  if (tab === '生活') {
    return (
      <section className="panel">
        <h2>生活</h2>
        <div className="two-col">
          <ConfigField
            label="城市"
            path="life.city"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="区"
            path="life.district"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="活动半径 km"
            path="life.radiusKm"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="number"
          />
          <ConfigField
            label="职业"
            path="life.job"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="公司类型"
            path="life.companyType"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="通勤方式"
            path="life.commute"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="通勤分钟"
            path="life.commuteMinutes"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="number"
          />
          <ConfigField
            label="起床"
            path="life.schedule.wake"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="上班"
            path="life.schedule.workStart"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="午饭开始"
            path="life.schedule.lunchStart"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="午饭结束"
            path="life.schedule.lunchEnd"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="下班"
            path="life.schedule.workEnd"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="睡觉"
            path="life.schedule.sleep"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
          />
          <ConfigField
            label="工作日"
            path="life.workdays"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="json"
          />
          <ConfigField
            label="周期/过敏/感冒概率"
            path="life.cycle"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="json"
          />
          <ConfigField
            label="社交列表"
            path="life.social"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="json"
          />
          <ConfigField
            label="事件频率"
            path="life.eventFrequency"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="json"
          />
          <ConfigField
            label="朋友圈每天"
            path="life.momentsPerDay"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="number"
          />
          <ConfigField
            label="看手机：清醒间隔"
            path="life.phoneCheck.awakeMin"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="number"
          />
          <ConfigField
            label="看手机：清醒最大"
            path="life.phoneCheck.awakeMax"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="number"
          />
          <ConfigField
            label="看手机：工作间隔"
            path="life.phoneCheck.workMin"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="number"
          />
          <ConfigField
            label="看手机：工作最大"
            path="life.phoneCheck.workMax"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="number"
          />
          <ConfigField
            label="周末模式"
            path="life.weekendMode"
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            options={[
              { value: 'normal', label: '正常' },
              { value: 'late', label: '晚起' },
            ]}
          />
        </div>
        <div className="muted small">
          保存作息后会清掉今天及以后的旧日程与 phone_checks 并按新配置重算，回复时间随之变化。
        </div>
      </section>
    );
  }

  if (tab === '兴趣') {
    return <InterestsTab cfg={cfg} onReload={onReload} pid={pid} />;
  }

  if (tab === '关系') {
    return (
      <RelationTab cfg={cfg} deviations={deviations} sources={sources} patch={patch} mode={mode} pid={pid} />
    );
  }
  return null;
}

function ToneTab({
  cfg,
  deviations,
  sources,
  patch,
}: Pick<Props, 'cfg' | 'deviations' | 'sources' | 'patch'>) {
  const dist = cfg.tone.lengthDistribution;
  const [len, setLen] = useState([dist.short, dist.mid, dist.long]);
  useEffect(() => setLen([dist.short, dist.mid, dist.long]), [dist.short, dist.mid, dist.long]);
  const sum = len.reduce((a, b) => a + b, 0);
  return (
    <section className="panel">
      <h2>语气</h2>
      <label className="check-line">
        <input
          type="checkbox"
          checked={cfg.tone.enforced}
          onChange={(e) => void patch(patchFromPath('tone.enforced', e.target.checked))}
        />
        让调校生效（mock 下做确定性分布；真实模型由 prompt 引导）
      </label>
      <FieldRow
        label="句长分布（和必须为 100）"
        path="tone.lengthDistribution"
        deviations={deviations}
        sources={sources}
      >
        <div className="row">
          {['短', '中', '长'].map((label, i) => (
            <label key={label} className="inline-num">
              {label}
              <input
                type="number"
                value={len[i]}
                onChange={(e) => {
                  const next = [...len];
                  next[i] = Number(e.target.value);
                  setLen(next);
                }}
              />
            </label>
          ))}
          <span className={sum === 100 ? 'ok-text' : 'warn-text'}>合计 {sum}</span>
          <button
            disabled={sum !== 100}
            onClick={() =>
              void patch({ tone: { lengthDistribution: { short: len[0], mid: len[1], long: len[2] } } })
            }
          >
            应用句长
          </button>
        </div>
      </FieldRow>
      <h3>语气词密度</h3>
      <div className="two-col">
        {['呢', '哦', '呀', '嘛', '啦', '嗯呐'].map((w) => (
          <ConfigField
            key={w}
            label={w}
            path={`tone.particleDensity.${w}`}
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="number"
          />
        ))}
        <ConfigField
          label="emoji 频率"
          path="tone.emojiFrequency"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="number"
        />
        <ConfigField
          label="emoji 集"
          path="tone.emojiSet"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="json"
        />
      </div>
      <h3>标点频率</h3>
      <div className="two-col">
        {[
          ['period', '句号'],
          ['ellipsis', '省略号'],
          ['exclamation', '感叹号'],
          ['question', '问号'],
        ].map(([k, label]) => (
          <ConfigField
            key={k}
            label={label!}
            path={`tone.punctuation.${k}`}
            cfg={cfg}
            deviations={deviations}
            sources={sources}
            patch={patch}
            type="number"
          />
        ))}
      </div>
      <div className="two-col">
        <ConfigField
          label="连发条数分布"
          path="tone.burstDistribution"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="json"
        />
        <ConfigField
          label="错字倾向"
          path="tone.typoLevel"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          options={[
            { value: 'off', label: '关' },
            { value: 'low', label: '低' },
            { value: 'medium', label: '中' },
          ]}
        />
        <ConfigField
          label="按阶段称呼"
          path="tone.addressByStage"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="json"
        />
        <ConfigField
          label="方言词"
          path="tone.dialect"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="json"
        />
        <ConfigField
          label="正式度（公开）"
          path="tone.formality.public"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="number"
        />
        <ConfigField
          label="正式度（私下）"
          path="tone.formality.private"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="number"
        />
        <ConfigField
          label="打字速度"
          path="tone.typingSpeed"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="number"
        />
      </div>
      <div className="muted small">
        mock 验收：把句长设为某一档 100%，生成会按该档分布；语气词/emoji
        频率也按概率出现（受审查硬规则约束）。
      </div>
    </section>
  );
}

function InterestsTab({ cfg, onReload, pid }: { cfg: any; onReload: () => Promise<void>; pid: string }) {
  const list = useFetch<{ graph: any[]; blacklist: string[] }>('/api/console/interests?personaId=' + pid);
  const [name, setName] = useState('');
  const [depth, setDepth] = useState<'deep' | 'shallow'>('deep');
  const [black, setBlack] = useState('');
  const add = async () => {
    if (!name.trim()) return;
    await apiPost('/api/console/interests', { name: name.trim(), depth });
    setName('');
    await list.reload();
    await onReload();
  };
  const remove = async (n: string) => {
    await apiDelete(`/api/console/interests/${encodeURIComponent(n)}`);
    await list.reload();
    await onReload();
  };
  const addBlack = async () => {
    if (!black.trim()) return;
    await apiPost('/api/console/interests/blacklist', { word: black.trim() });
    setBlack('');
    await list.reload();
    await onReload();
  };
  return (
    <section className="panel">
      <h2>兴趣</h2>
      <p className="muted small">
        深兴趣 3–5 个、浅兴趣 10–15 个；黑名单表示“不懂就不接话”。新增深兴趣会注入今天的高权重种子，让 24
        小时内主动提起成为可能。
      </p>
      <div className="row">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="兴趣名，如 露营" />
        <select value={depth} onChange={(e) => setDepth(e.target.value as 'deep' | 'shallow')}>
          <option value="deep">深兴趣</option>
          <option value="shallow">浅兴趣</option>
        </select>
        <button onClick={() => void add()}>添加</button>
      </div>
      <div className="two-col">
        <div>
          <h3>深兴趣（{cfg.interests.deep.length}）</h3>
          {cfg.interests.deep.map((d: any) => (
            <div key={d.name} className="list-item">
              <span>
                {d.name} · 权重 {d.weight}
              </span>
              <button onClick={() => void remove(d.name)}>移除</button>
            </div>
          ))}
          {cfg.interests.deep.length < 3 && <div className="warn-text small">建议至少 3 个深兴趣</div>}
        </div>
        <div>
          <h3>浅兴趣（{cfg.interests.shallow.length}）</h3>
          <div className="chips">
            {cfg.interests.shallow.map((s: string) => (
              <span className="chip" key={s}>
                {s}
                <button onClick={() => void remove(s)}>×</button>
              </span>
            ))}
          </div>
          {cfg.interests.shallow.length < 10 && <div className="warn-text small">建议 10–15 个浅兴趣</div>}
        </div>
      </div>
      <h3>黑名单</h3>
      <div className="row">
        <input value={black} onChange={(e) => setBlack(e.target.value)} placeholder="如 区块链" />
        <button onClick={() => void addBlack()}>添加</button>
      </div>
      <div className="chips">
        {(list.data?.blacklist ?? cfg.interests.blacklist).map((w: string) => (
          <span className="chip" key={w}>
            {w}
            <button
              onClick={async () => {
                await apiDelete(`/api/console/interests/blacklist/${encodeURIComponent(w)}`);
                await list.reload();
                await onReload();
              }}
            >
              ×
            </button>
          </span>
        ))}
      </div>
      <div className="muted small">
        图谱节点 {list.data?.graph.length ?? 0} 个；观点/词汇历史由蒸馏与对话自动积累。
      </div>
    </section>
  );
}

function RelationTab({
  cfg,
  deviations,
  sources,
  patch,
  mode,
  pid,
}: Pick<Props, 'cfg' | 'deviations' | 'sources' | 'patch' | 'mode' | 'pid'>) {
  const st = useFetch<{ relation: any }>('/api/state?personaId=' + pid);
  const forceStage = async (stage: number) => {
    await apiPost('/api/debug/stage', { stage, personaId: pid });
    await st.reload();
  };
  return (
    <section className="panel">
      <h2>关系</h2>
      <div className="status-row">
        <span>当前阶段：{cfg.relation.initialStage}（初始）</span>
        <span>
          运行中：{st.data?.relation?.stage ?? '—'} 阶 · XP {st.data?.relation?.xp ?? '—'}
        </span>
        <span>信任 {st.data?.relation?.trust ?? '—'}</span>
        <span>安全 {st.data?.relation?.security ?? '—'}</span>
        <span>烦躁 {st.data?.relation?.irritation ?? '—'}</span>
      </div>
      <div className="two-col">
        <ConfigField
          label="初始阶段"
          path="relation.initialStage"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          options={[0, 1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: `${n}` }))}
        />
        <ConfigField
          label="升级速度"
          path="relation.upgradeSpeed"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          options={[
            { value: 'slow', label: '慢' },
            { value: 'medium', label: '中' },
            { value: 'fast', label: '快' },
          ]}
        />
        <ConfigField
          label="事件门槛"
          path="relation.gates"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="json"
        />
        <ConfigField
          label="未解决的事"
          path="relation.unresolved"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="json"
        />
        <ConfigField
          label="称呼"
          path="relation.address"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
        />
        <ConfigField
          label="公开面/私密面"
          path="relation.masks"
          cfg={cfg}
          deviations={deviations}
          sources={sources}
          patch={patch}
          type="json"
        />
      </div>
      {mode === 'expert' && (
        <div className="danger-zone">
          <div className="muted small">手动升降级（生产环境隐藏；仅专家层可见）</div>
          <div className="row wrap">
            {[0, 1, 2, 3, 4, 5].map((n) => (
              <button key={n} onClick={() => void forceStage(n)}>
                强制 {n} 阶
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="muted small">
        初始阶段只在“创建/重置关系”时生效；当前已存在的关系不会因为改 initialStage
        自动倒退，需要上面的强制阶段或重建身份。亲昵称呼/撒娇/嗯呐受阶段门槛限制。
      </div>
    </section>
  );
}

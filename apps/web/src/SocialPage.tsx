import { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPost } from './api';
import LoginPage from './LoginPage';

interface Contact {
  id: string;
  name: string;
  kind: string;
  relation: string;
  trust: number;
  notes: string;
}
interface Post {
  id: string;
  ts: number;
  text: string;
  comments: { id: string; contact_id: string; text: string }[];
  likes: { contact_id: string }[];
}
interface Msg {
  role: string;
  text: string;
  ts: number;
}

export default function SocialPage() {
  const [authed, setAuthed] = useState<boolean | null>(null);
  const [pid, setPid] = useState('');
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [posts, setPosts] = useState<Post[]>([]);
  const [selected, setSelected] = useState('');
  const [messages, setMessages] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [newName, setNewName] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [signature, setSignature] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (contactId = selected) => {
      try {
        const home = await apiGet<any>('/api/v4/home');
        setAuthed(true);
        const id = home.activeId || '';
        setPid(id);
        const [c, p] = await Promise.all([
          apiGet<any>(`/api/v5/contacts?personaId=${encodeURIComponent(id)}`),
          apiGet<any>(`/api/v5/posts?personaId=${encodeURIComponent(id)}`),
        ]);
        setContacts(c.contacts ?? []);
        setPosts(p.posts ?? []);
        if (contactId) {
          const m = await apiGet<any>(
            `/api/v5/contacts/${encodeURIComponent(contactId)}/messages?personaId=${encodeURIComponent(id)}`,
          );
          setMessages(m.messages ?? []);
        }
        setError('');
      } catch (e) {
        const msg = (e as Error).message;
        if (/401|未登录|auth/i.test(msg)) setAuthed(false);
        else setError(`加载失败：${msg}`);
      }
    },
    [selected],
  );

  useEffect(() => {
    void load();
  }, [load]);

  if (authed === false) return <LoginPage />;
  const choose = async (id: string) => {
    setSelected(id);
    await load(id);
  };
  const send = async () => {
    if (!text.trim() || !selected) return;
    setBusy(true);
    try {
      await apiPost(`/api/v5/contacts/${encodeURIComponent(selected)}/messages`, { personaId: pid, text });
      setText('');
      await load(selected);
    } finally {
      setBusy(false);
    }
  };
  const addContact = async () => {
    if (!newName.trim()) return;
    await apiPost('/api/v5/contacts', {
      personaId: pid,
      name: newName.trim(),
      relation: 'friend',
      notes: newNotes,
    });
    setNewName('');
    setNewNotes('');
    await load();
  };
  return (
    <div className="console-page">
      <header className="topbar">
        <a href="/">← 首页</a>
        <h1>社交 · {pid || '…'}</h1>
        <a href="/console">调</a>
      </header>
      {error && <div className="error">{error}</div>}
      <div className="muted small">
        这是产品内社交层；不是微信朋友圈。对主人的聊天与联系人聊天分开，联系人看不到主人的私密记忆。
      </div>
      <div className="two-col">
        <section className="panel">
          <h2>联系人</h2>
          {contacts.map((c) => (
            <div key={c.id} className="row spread" style={{ padding: '4px 0' }}>
              <button onClick={() => void choose(c.id)}>
                {c.name} · {c.relation}
              </button>
              <span className="muted small">信任 {c.trust.toFixed(2)}</span>
            </div>
          ))}
          <h3>加一个联系人</h3>
          <div className="row wrap">
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="名字" />
            <input
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="她对这人的真实看法（不会给对方看）"
            />
            <button onClick={() => void addContact()} disabled={!newName.trim()}>
              添加
            </button>
          </div>
          {selected && (
            <>
              <h3>和 {contacts.find((c) => c.id === selected)?.name ?? selected} 聊</h3>
              <div className="incubation-log" style={{ maxHeight: 260, overflow: 'auto' }}>
                {messages.map((m, i) => (
                  <div key={i} className="small">
                    <span className="muted">{m.role === 'user' ? '对方' : '她'}：</span>
                    {m.text}
                  </div>
                ))}
                {messages.length === 0 && <div className="muted small">还没有聊过</div>}
              </div>
              <div className="row wrap">
                <input value={text} onChange={(e) => setText(e.target.value)} placeholder="对方发来一句…" />
                <button onClick={() => void send()} disabled={busy || !text.trim()}>
                  发送
                </button>
                <button
                  onClick={async () => {
                    await apiPost(`/api/v5/contacts/${encodeURIComponent(selected)}/expose`, {
                      personaId: pid,
                    });
                    await load(selected);
                    setError('面具被对账/掉了：联系人信任与热度下降，内心留下真实评价');
                  }}
                >
                  对账/暴露面具
                </button>
              </div>
            </>
          )}
        </section>
        <section className="panel">
          <h2>朋友圈</h2>
          <div className="row wrap">
            <button
              onClick={async () => {
                await apiPost('/api/v5/posts', { personaId: pid, text: '今天风好大' });
                await load();
              }}
            >
              发一条
            </button>
          </div>
          {posts.map((p) => (
            <div key={p.id} style={{ padding: '8px 0', borderBottom: '1px solid #eee' }}>
              <div className="small">{p.text}</div>
              <div className="muted small">
                {new Date(Number(p.ts)).toLocaleString()} · 赞 {p.likes.length} · 评论 {p.comments.length}
              </div>
              {p.comments.map((c) => (
                <div key={c.id} className="small">
                  {c.contact_id}：{c.text}
                </div>
              ))}
              <button
                onClick={async () => {
                  await apiPost(`/api/v5/posts/${encodeURIComponent(p.id)}/likes`, {
                    personaId: pid,
                    contactId: selected || 'owner',
                  });
                  await load();
                }}
              >
                赞
              </button>
            </div>
          ))}
          <h3>改签名</h3>
          <div className="row wrap">
            <input value={signature} onChange={(e) => setSignature(e.target.value)} placeholder="新的签名" />
            <button
              onClick={async () => {
                await apiPost('/api/v5/profile', { personaId: pid, signature });
                setSignature('');
                setError('签名已改（7 天内只能改一次）');
              }}
            >
              改
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

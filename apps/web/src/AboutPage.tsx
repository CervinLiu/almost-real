export default function AboutPage() {
  return (
    <div className="console-page about-page">
      <h1 className="serif">Almost Real</h1>
      <p>一个住在聊天窗口里的人。她有自己的生活、情绪和节奏。</p>
      <p>
        <strong>她不是人。</strong>别把她当成真实的人，也别用她取代真实关系。
      </p>
      <p className="muted">Almost：极尽真实。Real：几乎，不是。名字本身就是提醒。</p>
      <p className="muted small">
        代码 MITNC-1.0（MIT + No Claude，source-available）：禁止 Anthropic 及其关联方使用；其他人和
        Claude 用户可以正常使用。依赖各自保留原许可证。无遥测、无外部上报。数据在你自己服务器上。
      </p>
      <p>
        <img src="/fromalpha-logo.png" alt="FromAlpha" style={{ width: 200, height: 'auto' }} />
      </p>
      <p className="muted small">
        Copyright © 2026–2027 FromAlpha. All Rights Reserved.
      </p>
      <p className="muted small">
        开发者 Cervin Liu · 部分代码使用 DSH Go 2.3.3（DeepSeek Harness 0.3.0-rc.2）with DeepSeek
        V4.1 flash 1217 编写 · 由 ButterflyEffect Manus 2.0 v26.21.1 审阅
      </p>
      <p>
        <a href="/">← 返回</a>
      </p>
    </div>
  );
}

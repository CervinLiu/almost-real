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
        核心 AGPL-3.0，适配器 SDK 与示例 MIT。无遥测、无外部上报。数据在你自己服务器上。
      </p>
      <p>
        <a href="/">← 返回</a>
      </p>
    </div>
  );
}

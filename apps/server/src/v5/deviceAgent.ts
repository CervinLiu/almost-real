export interface DeviceCapabilities {
  dm: boolean;
  group: boolean;
  addFriend: boolean;
  moments: boolean;
  updateProfile: boolean;
  proactive: boolean;
  banRisk: 'low' | 'medium' | 'high';
  legality: string;
}

export const ILINK_CAPABILITIES: DeviceCapabilities = {
  dm: true,
  group: false,
  addFriend: false,
  moments: false,
  updateProfile: false,
  proactive: false,
  banRisk: 'low',
  legality: '官方 iLink/ClawBot：合法，但仅 iOS/私聊/无主动推送',
};

export const OFFICIAL_ACCOUNT_CAPABILITIES: DeviceCapabilities = {
  dm: true,
  group: false,
  addFriend: false,
  moments: false,
  updateProfile: false,
  proactive: false,
  banRisk: 'low',
  legality: '公众号/客服：带标识，不是个人号',
};

export const PERSONAL_DEVICE_CAPABILITIES: DeviceCapabilities = {
  dm: true,
  group: true,
  addFriend: true,
  moments: true,
  updateProfile: true,
  proactive: true,
  banRisk: 'high',
  legality: '非官方个人号自动化：违反微信 ToS，随时可能封号；实验性',
};

export interface DeviceAction {
  id: string;
  action: string;
  payload: Record<string, unknown>;
  at: number;
  ok: boolean;
  note: string;
}

/** 无真实设备的 Device Agent mock：只模拟动作/封号/批量限制，不假装 connected */
export class MockDeviceAgent {
  connected = false;
  banned = false;
  state: 'disconnected' | 'mock-ready' | 'banned' = 'disconnected';
  actions: DeviceAction[] = [];
  private seq = 0;

  connect(): void {
    if (this.banned) return;
    this.connected = true;
    this.state = 'mock-ready';
  }

  private record(action: string, payload: Record<string, unknown>, note: string, ok = true): DeviceAction {
    const receipt: DeviceAction = { id: `dev-${++this.seq}`, action, payload, at: Date.now(), ok, note };
    this.actions.push(receipt);
    if (this.actions.length > 100) this.actions.shift();
    return receipt;
  }

  private blocked(): DeviceAction {
    return this.record('blocked', {}, '设备未连接或已封号：停止发送、不重试', false);
  }

  sendText(to: string, text: string): DeviceAction {
    if (!this.connected || this.banned) return this.blocked();
    return this.record(
      'send_text',
      { to, text: text.slice(0, 500) },
      '非官方个人号 mock 发送；真实设备未验证',
    );
  }

  readMessages(): DeviceAction {
    if (!this.connected || this.banned) return this.blocked();
    return this.record('read_messages', {}, 'mock 读取最近消息；真实设备未验证');
  }

  addFriend(phone: string): DeviceAction {
    if (!this.connected || this.banned) return this.blocked();
    return this.record(
      'add_friend',
      { phone: phone.replace(/(\d{3})\d{4}(\d{4})/, '$1****$2') },
      '单次加好友；禁止批量/群发',
      true,
    );
  }

  addFriendsBulk(phones: string[]): DeviceAction {
    if (!this.connected || this.banned) return this.blocked();
    return this.record(
      'add_friends_bulk',
      { count: phones.length },
      '拒绝批量加好友/群发（反风控硬边界）',
      false,
    );
  }

  postMoments(text: string): DeviceAction {
    if (!this.connected || this.banned) return this.blocked();
    return this.record(
      'post_moments',
      { text: text.slice(0, 300) },
      '朋友圈 mock；iLink 做不到，只有非官方个人号',
    );
  }

  updateProfile(input: { nickname?: string; signature?: string }): DeviceAction {
    if (!this.connected || this.banned) return this.blocked();
    return this.record('update_profile', input, '改资料 mock；只在非官方个人号路径允许');
  }

  typing(): DeviceAction {
    if (!this.connected || this.banned) return this.blocked();
    return this.record('typing', {}, '模拟打字延迟');
  }

  /** 封号/验证/掉线模拟：立即停止发送，不重试 */
  detectBan(reason = 'mock: 账号被限制登录'): DeviceAction {
    this.banned = true;
    this.connected = false;
    this.state = 'banned';
    return this.record('ban_detected', { reason }, '封号模拟：停止发送、告警，不自动重试', true);
  }

  snapshot(): Record<string, unknown> {
    return {
      state: this.state,
      connected: this.connected,
      banned: this.banned,
      capabilities: PERSONAL_DEVICE_CAPABILITIES,
      actions: this.actions.slice(-20),
      note: 'mock only；真实 Redroid/真机未接入，未验证',
    };
  }
}

export const deviceAgentMock = new MockDeviceAgent();

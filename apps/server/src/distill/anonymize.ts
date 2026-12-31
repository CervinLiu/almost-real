const SURNAMES =
  '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳酆鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄和穆萧尹姚邵湛汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万支柯昝管卢莫经房裘缪干解应宗丁宣贲邓郁单杭洪包诸左石崔吉钮龚程嵇邢滑裴陆荣翁荀羊於惠甄曲家封芮羿储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯宓蓬全郗班仰秋仲伊宫宁仇栾暴甘钭厉戎祖武符刘景詹束龙叶幸司韶郜黎蓟薄印宿白怀蒲邰从鄂索咸籍赖卓蔺屠蒙池乔阴胥能苍双闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍却璩桑桂濮牛寿通边扈燕冀郏浦尚农温别庄晏柴瞿阎充慕连茹习宦艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东欧殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚那简饶空曾毋沙乜养鞠须丰巢关蒯相查后荆红游竺权逯盖益桓公';
const SURNAME_FIRST = new Set(SURNAMES.split(''));
const NAME_STOPWORDS = new Set([
  '同学',
  '同事',
  '朋友',
  '聚会',
  '一起',
  '时候',
  '关系',
  '之间',
  '大家',
  '我们',
  '你们',
  '他们',
  '自己',
  '公司',
  '老板',
  '领导',
  '老师',
  '亲戚',
  '家人',
  '对象',
  '室友',
  '闺蜜',
]);

export interface AnonymizeOptions {
  knownNames?: string[];
}

/** 脱敏：第三人称姓名 → {朋友A}；号码、地址、单位、账号、链接去掉 */
export class Anonymizer {
  private known: string[];
  private friendMap = new Map<string, string>();
  private friendCounter = 0;
  private placeCounter = 0;
  private unitCounter = 0;

  constructor(opts: AnonymizeOptions = {}) {
    this.known = (opts.knownNames ?? [])
      .map((n) => n.trim())
      .filter((n) => n.length >= 2)
      .sort((a, b) => b.length - a.length);
  }

  private friendAlias(name: string): string {
    const existing = this.friendMap.get(name);
    if (existing) return existing;
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const alias = `{朋友${letters[this.friendCounter % letters.length] ?? 'X'}${this.friendCounter >= 26 ? Math.floor(this.friendCounter / 26) : ''}}`;
    this.friendCounter += 1;
    this.friendMap.set(name, alias);
    return alias;
  }

  private maskAddress(text: string): string {
    let out = text;
    out = out.replace(/([\u4e00-\u9fa5]{2,8})(路|街|巷|大道|小区|大厦|广场)(\d+号)?/gu, () => {
      this.placeCounter += 1;
      return '{地点B}';
    });
    out = out.replace(/\d+(单元|号楼|栋|室|层)/gu, '{地点B}');
    out = out.replace(/([\u4e00-\u9fa5]{2,10})(公司|单位|集团|医院|学校|银行)(?![\u4e00-\u9fa5])/gu, (m) => {
      if (/^(我们|你们|他们|这家|那家|一个|这个|那个|工作|上班)/u.test(m)) return m;
      this.unitCounter += 1;
      return '{单位C}';
    });
    return out;
  }

  mask(text: string): string {
    let out = text;
    for (const name of this.known) {
      if (out.includes(name)) out = out.split(name).join(this.friendAlias(name));
    }
    // 手机号 / 座机 / 身份证 / 银行卡 / 邮箱 / 链接 / wxid
    out = out.replace(/1[3-9]\d{9}/gu, '[电话]');
    out = out.replace(/0\d{2,3}-?\d{7,8}/gu, '[电话]');
    out = out.replace(/\b\d{17}[\dXx]\b/gu, '[证件]');
    out = out.replace(/\b\d{16,19}\b/gu, '[卡号]');
    out = out.replace(/[\w.+-]+@[\w-]+\.[\w.]+/gu, '[邮箱]');
    out = out.replace(/https?:\/\/\S+/gu, '[链接]');
    out = out.replace(/wxid_[A-Za-z0-9_-]+/gu, '{账号}');
    out = this.maskAddress(out);
    // 关系词后的人名（保守：姓氏开头 2–3 字）
    out = out.replace(
      /(同事|朋友|同学|室友|闺蜜|老板|领导|邻居|认识)([\u4e00-\u9fa5]{2,3})/gu,
      (m, rel: string, name: string) => {
        if (NAME_STOPWORDS.has(name)) return m;
        if (!SURNAME_FIRST.has(name[0] ?? '')) return m;
        return `${rel}${this.friendAlias(name)}`;
      },
    );
    // 称呼：王姐 / 李哥 / 张老师 / 刘总
    out = out.replace(/([\u4e00-\u9fa5])[姐哥总](?=[，。！？\s]|说|的|来|去|在|是)/gu, (m, first: string) => {
      if (!SURNAME_FIRST.has(first)) return m;
      return this.friendAlias(first);
    });
    return out;
  }

  get mappedNames(): string[] {
    return [...this.friendMap.keys()];
  }
}

export function countLeaks(texts: string[], knownNames: string[]): number {
  let leaks = 0;
  for (const text of texts) {
    for (const name of knownNames) {
      if (!name) continue;
      let idx = 0;
      while ((idx = text.indexOf(name, idx)) >= 0) {
        leaks += 1;
        idx += name.length;
      }
    }
  }
  return leaks;
}

export function countPhoneLeaks(texts: string[]): number {
  let leaks = 0;
  for (const text of texts) {
    if (/1[3-9]\d{9}/u.test(text)) leaks += 1;
    if (/https?:\/\/\S+/u.test(text)) leaks += 1;
  }
  return leaks;
}

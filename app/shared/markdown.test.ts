// The Chinese examples are intentional: bold text, URLs and masked names need special handling next to Chinese.

import { describe, expect, it } from 'vitest'
import { bareLinks, hasWords, linksIn, linkTarget, parseReply, stripMarks, toHtml, toPlain, type Stage } from './markdown.js'

const plain = (text: string, stage?: Stage) => toPlain(parseReply(text, stage))

describe('recognizes the formatting in replies', () => {
  it('handles bold next to Chinese punctuation, and leaves ~ ranges and * multiplication alone', () => {
    expect(parseReply('**报价最低：**¥15,500')).toMatchObject([{ type: 'paragraph', children: [{ type: 'strong' }, { type: 'text', value: '¥15,500' }] }])
    expect(plain('10~20 人，30~40 人')).toBe('10~20 人，30~40 人')
    for (const same of [
      '3*2*5=30，(1+2)*3*4', '总预算=单价*人数*天数', '5人*3天*200元，¥5*3', '支持 *.xlsx、*.docx 两种格式', '标*的必填，不标*的选填', '张*三、李*四',
      '改了 src/__tests__/a.ts 和 __init__.py，变量 _a_ 不变', '地址写成 <host:port>，vector<std::string>',
      '张三 138****8888，李四 139****6666', '身份证 110101********1234\n银行卡 6222********5678', '邮箱 l***i@x.com 和 w***g@x.com',
      '必填项：*姓名、*电话、*邮箱', '姓名（*必填）、电话（*必填）', '“*”是必填，“*”后面是说明', '清理 src/**/*.ts 和 test/**/*.ts', '面积是 2**3，体积是 3**2'
    ]) {
      expect(plain(same)).toBe(same)
      expect(plain(same, 'live')).toBe(same)
      expect(plain(same, 'cut')).toBe(same)
    }
    expect(plain('改在 **/w/a.md** 和 **https://a.com/x**，总价**15,500**元')).toBe('改在 /w/a.md 和 https://a.com/x，总价15,500元')
    expect(plain('*注：以上报价不含税。*')).toBe('注：以上报价不含税。')
    expect(plain('report\\_v2.xlsx、\\*.docx，`a\\_b`')).toBe('report_v2.xlsx、*.docx，a\\_b')
    expect(plain('一段\n\n___\n\n另一段')).toBe('一段\n\n另一段')
  })

  it('leaves masked names as they are and still bolds real bold text beside them', () => {
    for (const same of ['张**、李**', '张**，李**，王**', '客户：张**\n经办：李**', '张**先生，李**女士', '“张**”和“李**”都到了', 'J**, K** 都到了', '（张**、李**）', '张***、李***', '张**和李**都到了', '张**的合同、李**的合同', '张**周五到，李**周六到', '王**明、李**华', '客户张**已签约，客户李**未签约', '业主张**（3 栋）、业主李**（5 栋）、业主王**（8 栋）', '转给张**(138****8888)，抄送李**(139****6666)', '联系人张**先生', '负责人张**已签，负责人李**未签']) {
      expect(plain(same)).toBe(same)
      expect(plain(same + '。', 'live')).toBe(same + '。')
      expect(plain(same + '。', 'cut')).toBe(same + '。')
      expect(stripMarks(same)).toBe(same.replace('\n', ' '))
    }
    expect(toHtml(parseReply('张**、李**、王**，请看**重点**，**报价最低：**¥5'))).toBe('<p>张**、李**、王**，请看<strong>重点</strong>，<strong>报价最低：</strong>¥5</p>')
    for (const [bold, words] of [
      ['改了 **.gitignore** 和 **（注意）**，这是**重点**内容', '改了 .gitignore 和 （注意），这是重点内容'],
      ['`a**b` 和 **重点**，再看 **第二**。', 'a**b 和 重点，再看 第二。'],
      ['**跨了\n两行的**，后面', '跨了\n两行的，后面'],
      ['- **甲**\n- 乙**，丙', '• 甲\n• 乙**，丙'],
      ['方案**甲、乙**都行，租金**5 万**，每周**一次**，流程**很短**', '方案甲、乙都行，租金5 万，每周一次，流程很短'],
      ['**客户：**张**、李**', '客户：张**、李**'],
      ['张**，请看**重点**', '张**，请看重点'],
      ['第 1 周**完成比价**，联系人张**。', '第 1 周完成比价，联系人张**。'],
      ...[
        '整个流程**约 3 周**，不算节假日。', '课程**共 8 周**，每周**两次**。', '工程**第 3 周**进场，**第 5 周**验收。', '每周**经理例会**改到**周三**。',
        '本周**律师函**发出，**周五**前回。', '行程**老师带队**，**家长**自愿参加。', '把中文逗号**，**换成英文逗号**,**。', '句末的**。**可以去掉。'
      ].map((bold) => [bold, bold.replaceAll('**', '')] as const)
    ] as const) expect(plain(bold)).toBe(words)
    expect(plain('联系人张**，看 `x**y`，李**')).toBe('联系人张**，看 x**y，李**')
    expect(plain('|姓名|经办|\n|---|---|\n|张**|李**|')).toBe('姓名\t经办\n张**\t李**')
    expect(stripMarks('…城西创意园**，理由：**报价最低**，**坐得下**')).toBe('…城西创意园，理由：报价最低，坐得下')
    expect(stripMarks('…论（**推荐 C**）：报价**¥5 万**，容量**200…')).toBe('…论（推荐 C）：报价¥5 万，容量200…')
    for (const text of ['第 1 周**完成初稿**，第 2 周**内部评审**，第 3 周**交付客户**。', '每周**经理例会**改到**周三**。'])
      for (let i = 1; i <= text.length; i++) expect(plain(text.slice(0, i), 'live')).not.toContain('*')
    expect(plain('第 1 周**完成初稿', 'cut')).toBe('第 1 周完成初稿')
  })

  it('keeps indentation outside code blocks so folder trees stay readable', () => {
    for (const same of ['目录：\nsrc\n    ui\n        a.tsx\n    b.ts', '目录：\n\n    src\n        a.ts', '一\n    **二**\n        `三`', 'src\n  ui\n    a.tsx', '说明  \n    a.ts']) expect(plain(same)).toBe(same.replace(/[*`]|  (?=\n)/g, ''))
    expect(toHtml(parseReply('src\n    a.ts'))).toBe('<p>src<br>&nbsp;&nbsp;&nbsp;&nbsp;a.ts</p>')
    expect(plain('  正文')).toBe('正文')
    expect(plain('- 甲\n  接着说\n- 乙')).toBe('• 甲\n  接着说\n• 乙')
    expect(plain('10. 争议解决\n\n   由上海法院管辖。\n   适用中国法律。')).toBe('10. 争议解决\n\n由上海法院管辖。\n适用中国法律。')
    expect(plain('1. 甲\n\t1. 乙\n\t\t说明\n\t2. 丙')).toBe('1. 甲\n   1. 乙\n      说明\n   2. 丙')
    expect(plain('1. 目录：\n   src/\n     ui/\n       a.tsx\n     b.ts')).toBe('1. 目录：\n   src/\n     ui/\n       a.tsx\n     b.ts')
    expect(plain('改好了。\n\n    ::git-commit{cwd="/tmp"}\n')).toBe('改好了。')
    expect(hasWords('    ::git-commit{cwd="/a"}', 'live')).toBe(false)
  })

  it('keeps list numbers as written, such as 3, 7, 12, and counts up when every item is 1.', () => {
    const text = '只有这几条：\n\n3. 付款方式\n7. 违约责任\n12. 争议解决'
    expect(plain(text)).toBe(text)
    expect(toHtml(parseReply(text))).toContain('<li value="7">违约责任</li>')
    expect(plain('1. 甲\n1. 乙\n1. 丙')).toBe('1. 甲\n2. 乙\n3. 丙')
    for (const order of ['3. 停车\n1. 合同\n5. 发票', '3. 丙\n2. 乙\n1. 甲']) expect(plain('按急的先做：\n\n' + order)).toBe('按急的先做：\n\n' + order)
    expect(toHtml(parseReply('5. 甲\n2. 乙\n3. 丙'))).toBe('<ol><li value="5">甲</li><li value="2">乙</li><li>丙</li></ol>')
  })

  it('tables ignore | inside backticks and merge extra cells into the last one without losing text', () => {
    expect(plain('| 命令 | 作用 |\n|---|---|\n| `ps aux | grep node` | 看在不在跑 |\n| a | b | c |')).toBe('命令\t作用\nps aux | grep node\t看在不在跑\na\tb | c')
    expect(plain('| 场地 | 价 |\n|---|---|\n| **A<br>河畔** | `<br>` |')).toBe('场地\t价\nA 河畔\t<br>')
  })

  it("keeps every line break, doesn't turn indents into code, and treats --- as a rule rather than a heading", () => {
    expect(plain('第一行\n第二行')).toBe('第一行\n第二行')
    expect(parseReply('    缩进四格').map((n) => n.type)).toEqual(['paragraph'])
    expect(parseReply('一段\n---\n另一段').map((n) => n.type)).toEqual(['paragraph', 'thematicBreak', 'paragraph'])
  })

  it('shows HTML as text and keeps lines like [1]: that look like references', () => {
    expect(plain('用 <b>粗体</b> 和 <script>alert(1)</script>')).toBe('用 <b>粗体</b> 和 <script>alert(1)</script>')
    expect(plain('[1]: https://a.com')).toContain('[1]: https://a.com')
  })

  it('accepts a table right after a sentence, and <br> as a line break in a cell', () => {
    const nodes = parseReply('对比如下：\n| 场地 | 报价 |\n|---|---|\n| A<br>河畔 | ¥1 |')
    expect(nodes.map((n) => n.type)).toEqual(['paragraph', 'table'])
    expect(toPlain(nodes)).toBe('对比如下：\n\n场地\t报价\nA 河畔\t¥1')
  })

  it("hides Codex's internal markers and turns its file citations into files, except inside code", () => {
    expect(plain('::browser-complete{title="看完了"}都查到了。')).toBe('都查到了。')
    const nodes = parseReply('见 :codex-file-citation{path="/Users/me/Cord/报价 [1].pdf" purpose="报价"} 第 2 页')
    expect(nodes).toMatchObject([{ children: [{ value: '见 ' }, { type: 'link', url: '/Users/me/Cord/报价 [1].pdf', children: [{ value: '报价 [1].pdf' }] }, { value: ' 第 2 页' }] }])
    expect(plain('`::note{a="b"}`\n\n```\n::note{a="b"}\n3*2*1\n```')).toBe('::note{a="b"}\n\n::note{a="b"}\n3*2*1')
    expect(plain('前面\n::git-stage{cwd="/w"}\n::git-commit{cwd="/w"}\n后面')).toBe('前面\n后面')
    expect(plain('::git-stage{cwd="/w"}\n::git-commit{cwd="/w"}\n后面')).toBe('后面')
    expect(plain('a::before{content:"x"} 和 std::map{1}')).toBe('a::before{content:"x"} 和 std::map{1}')
  })
})

describe('links and files', () => {
  it('accepts paths with spaces, and only the outer link when a link or image is nested', () => {
    const links = (text: string) => linksIn(parseReply(text))
    expect(links('见 [推荐方案](/Users/me/Cord/年会筹备 2/推荐 (终稿) 方案.md)。')).toEqual(['/Users/me/Cord/年会筹备 2/推荐 (终稿) 方案.md'])
    expect(links('见 [方案](年会 方案.md)，[不是](a b)')).toEqual(['年会 方案.md'])
    expect(plain('`[a](/b c.md)`')).toBe('[a](/b c.md)')
    expect(links('[![构建状态](https://img.example/a.svg)](https://github.com/a/b)')).toEqual(['https://github.com/a/b'])
    expect(links('![图](https://a.com/x.png)')).toEqual(['https://a.com/x.png'])
  })
  it("treats www. as a URL and writes out addresses that can't be opened", () => {
    expect(linkTarget('www.chengxi.com')).toBe('web')
    expect(toHtml(parseReply('[官网](www.chengxi.com)'))).toContain('href="https://www.chengxi.com"')
    expect(plain('[客服](tel:4001234567)，[上面](#标题)')).toBe('客服（tel:4001234567），上面')
  })
  it('ends a bare URL at Chinese text or closing punctuation', () => {
    expect(bareLinks('打开 http://localhost:5173可以看，或 https://a.com/x?b=1。')).toEqual(['打开 ', { url: 'http://localhost:5173' }, '可以看，或 ', { url: 'https://a.com/x?b=1' }, '。'])
    expect(bareLinks('(https://a.com/w_(x)), https://b.com/.')).toEqual(['(', { url: 'https://a.com/w_(x)' }, '), ', { url: 'https://b.com/' }, '.'])
    const urls = (text: string) => bareLinks(text).flatMap((p) => (typeof p === 'string' ? [] : [p.url]))
    expect(urls('见 https://a.com/场地/报价 和 https://zh.wikipedia.org/wiki/上海，还有 https://a.com/2026年会/方案.html。')).toEqual(['https://a.com/场地/报价', 'https://zh.wikipedia.org/wiki/上海', 'https://a.com/2026年会/方案.html'])
    expect(urls('https://a.com/s?q=场地&page=2 https://a.com/场地/')).toEqual(['https://a.com/s?q=场地&page=2', 'https://a.com/场地/'])
    expect(urls('打开https://a.com/看看，或 http://localhost:5173/可以看，https://a.com/x可以看，https://a.com/docs/a.html里有')).toEqual(['https://a.com/', 'http://localhost:5173/', 'https://a.com/x', 'https://a.com/docs/a.html'])
    expect(urls('https://a.com/x和https://b.com/y，https://a.com/会议/纪要.docx，https://a.com/docs/可以看')).toEqual(['https://a.com/x', 'https://b.com/y', 'https://a.com/会议/纪要.docx', 'https://a.com/docs/'])
    for (const [text, found] of [
      ['参考https://react.dev/learn/和https://vite.dev/guide/这两篇', ['https://react.dev/learn/', 'https://vite.dev/guide/']],
      ['把https://a.com/api/换成https://b.com/api/', ['https://a.com/api/', 'https://b.com/api/']],
      ['打开 http://localhost:8000/admin/登录，账号 admin', ['http://localhost:8000/admin/']],
      ['访问 http://localhost:3000/login和/register两个页面', ['http://localhost:3000/login']],
      ['看 https://a.com/docs/和/api/ 两处', ['https://a.com/docs/']],
      ['后台http://localhost:3000/admin账号/密码是admin/123456', ['http://localhost:3000/admin']],
      ['接口http://localhost:3000/api/v1用户/订单都通了', ['http://localhost:3000/api/v1']],
      ['https://zh.wikipedia.org/wiki/苹果_(公司) https://zh.wikipedia.org/wiki/都江堰', ['https://zh.wikipedia.org/wiki/苹果_(公司)', 'https://zh.wikipedia.org/wiki/都江堰']],
      ['https://a.com/s?q=上海+场地%20报价，https://a.com/wiki/上海#历史', ['https://a.com/s?q=上海+场地%20报价', 'https://a.com/wiki/上海#历史']],
      ['https://a.com/docs/Q3报告.pdf，https://a.com/docs/a.html里有', ['https://a.com/docs/Q3报告.pdf', 'https://a.com/docs/a.html']]
    ] as const) expect(urls(text)).toEqual(found)
    expect(bareLinks('没有网址')).toEqual(['没有网址'])
  })

  it('opens URLs in the browser and files in their default app, and nothing else', () => {
    expect(linkTarget('https://a.com')).toBe('web')
    expect(linkTarget('HTTP://localhost:5173')).toBe('web')
    expect(linkTarget('mailto:a@b.com')).toBe('web')
    for (const file of ['/Users/me/a.md', '~/a.md', '场地对比.md', 'src/a.ts:42', 'README.md:12', 'file:///Users/me/a.md', '../a.md']) expect(linkTarget(file), file).toBe('file')
    for (const no of ['javascript:alert(1)', 'data:text/html,x', 'vscode://file/a', 'x-apple:1', '#标题', '', '//a.com/x', 'https://']) expect(linkTarget(no), no).toBeNull()
  })
})

describe('copying', () => {
  const text = '## 推荐\n\n**场地 B**，见[官网](https://b.com)和[对比.md](/w/对比.md)：\n\n1. 报价低\n2. 坐得下\n   - 120 人\n\n- [x] 问价\n- [ ] 签约\n\n> 原话\n\n| 场地 | 价 |\n|---|---|\n| B | `1` |\n\n```sh\nnpm  i\n```'
  it('as plain text, without symbols', () => {
    expect(plain(text)).toBe('推荐\n\n场地 B，见官网（https://b.com）和对比.md：\n\n1. 报价低\n2. 坐得下\n   • 120 人\n\n✓ 问价\n○ 签约\n\n原话\n\n场地\t价\nB\t1\n\nnpm  i')
  })
  it('as rich text, without turning angle brackets into HTML', () => {
    const html = toHtml(parseReply(text + '\n\n<b>&"\n\n[坏](javascript:alert(1))'))
    for (const part of ['<strong>场地 B</strong>', '<a href="https://b.com">官网</a>', '<ol><li>报价低</li>', '<td', '<pre', '&lt;b&gt;&amp;']) expect(html).toContain(part)
    expect(html).not.toMatch(/href="javascript:|<b>|\/w\/对比/)
  })
  it('writes an email address once', () => {
    expect(plain('联系人：[li@x.com](mailto:li@x.com)')).toBe('联系人：li@x.com')
  })
  it('keeps two paragraphs in one item apart', () => {
    expect(toHtml(parseReply('1. **报价最低**\n\n   含桌椅。\n\n2. 坐得下'))).toBe('<ol><li><strong>报价最低</strong><p>含桌椅。</p></li><li>坐得下</li></ol>')
  })
})

it('search snippets have no symbols', () => {
  expect(stripMarks('…推荐 **场地 B**： | 场地 | 报价 | |---|---| | A | `1` | ## 下一步 见 [官网](https://b.com)')).toBe('…推荐 场地 B： 场地 报价 A 1 下一步 见 官网')
  expect(stripMarks('3 | 4，C# 和 a_b')).toBe('3 4，C# 和 a_b')
  expect(stripMarks('张三 138****8888，- [x] 问价 - [ ] 签约 --- 设置 > 通用')).toBe('张三 138****8888，- [x] 问价 ○ 签约 设置 > 通用')
  expect(stripMarks('含税<br>另算，脚本在 [跑.sh…')).toBe('含税 另算，脚本在 跑.sh…')
  expect(stripMarks('见 [官网](https://b.c…')).toBe('见 官网…')
})

describe('while a reply is being written', () => {
  const samples = [
    '看完了，**推荐场地 B 城西创意园**，理由：\n\n1. **报价最低：**¥15,500\n2. **坐得下：**能坐 120 人\n\n## 还要确认的事\n\n- 退款规则\n  - 提前 14 天退 50%\n- ~~停车~~ 已解决',
    '按 100 人算：\n\n| 场地 | **报价** |\n|---|---|\n| A 河畔 | `18` |\n| **B 城西** | 15 |\n\n就这些。',
    '运行：\n\n```bash\nnpm install\n```\n\n改 `src/a.tsx` 里的 `price`。\n\n---\n\n> 原话 **重点**\n\n- [x] 做完\n- [ ] 没做',
    '停车位来自[城西官网](https://example.com/a)，见 :codex-file-citation{path="/w/a.md" purpose="x"}。::browser-complete{title="好 了"}',
    '见 [报价 (1).pdf](/Users/me/年会 (终稿)/报价 (1).pdf)、[方案（终稿）.md](/w/方案（终稿）.md)，参考 [The 10 Best Event Venues in Shanghai for Corporate Annual Parties](https://a.com/x)。'
  ]
  it.each(samples)('never shows a half-written symbol, one character at a time: %s', (text) => {
    for (let i = 1; i <= text.length; i++) {
      const shown = plain(text.slice(0, i), 'live')
      expect(shown, `写到第 ${i} 个字：${JSON.stringify(text.slice(Math.max(0, i - 20), i))}`).not.toMatch(/\*|~~|`|#|\||^>|\[|\]\(|:codex|::|-{2,}/m)
    }
  })
  it('formats the finished part of headings, lists, links and code', () => {
    const kinds = (text: string) => JSON.stringify(parseReply(text, 'live'), (k, v) => (k === 'position' ? undefined : v))
    expect(kinds('推荐 **场地')).toContain('{"type":"strong","children":[{"type":"text","value":"场地"}]}')
    expect(kinds('改 `src/a')).toContain('{"type":"inlineCode","value":"src/a"}')
    expect(plain('见[**官网**](https://a.c', 'live')).toBe('见官网')
    expect(plain('数组 [1, 2] 和 a * b，10~', 'live')).toBe('数组 [1, 2] 和 a * b，10')
    expect(plain('- 第一条\n- ', 'live')).toBe('• 第一条')
    expect(plain('- 第一条\n- **', 'live')).toBe('• 第一条')
  })
  it('a stray *, [ or | at the start neither styles nor hides the rest', () => {
    expect(parseReply('*注：以上报价不含税', 'live')).toMatchObject([{ children: [{ type: 'text', value: '*注：以上报价不含税' }] }])
    expect(plain('范围是 [0, 100) 之间', 'live')).toBe('范围是 [0, 100) 之间')
    expect(plain('先看看文件夹里有什么:', 'live')).toBe('先看看文件夹里有什么:')
    expect(plain('电话 138****8888，明天', 'live')).toBe('电话 138****8888，明天')
    expect(plain('|a-b| 小于 5 时可以忽略，这句话后面还有很长的说明', 'live')).toContain('|a-b| 小于 5')
  })
  it('a reply that stopped halfway shows what was finished, with no symbols and no lost text', () => {
    expect(parseReply('推荐 **场地 B 城西', 'cut')).toMatchObject([{ children: [{ type: 'text' }, { type: 'strong', children: [{ value: '场地 B 城西' }] }] }])
    for (const half of ['| 场地 | 报价 |', '| 场地 | 报价 |\n', '| 场地 | 报价 |\n|--']) expect(plain('对比：\n\n' + half, 'cut'), half).toBe('对比：\n\n场地\t报价')
    expect(plain('- 对比：\n\n  | 场地 | 报价 |', 'cut')).toBe('• 对比：\n  场地\t报价')
    expect(plain('- 第一条\n- ', 'cut')).toBe('• 第一条')
    expect(plain('a * b，说完了。', 'cut')).toBe('a * b，说完了。')
  })
  it('knows when there is nothing to show yet, such as only a marker or half a table header', () => {
    expect(hasWords('::browser-complete{title="看完了"}')).toBe(false)
    expect(hasWords('| 场地 | 报', 'live')).toBe(false)
    expect(hasWords('| 场地 | 报价 |\n|---|---|\n', 'live')).toBe(true)
    expect(hasWords('好')).toBe(true)
  })
  it("very long or messy text doesn't block the interface", () => {
    const query = Array.from({ length: 60 }, (_, i) => `k${i}=v${i}`).join('&')
    for (const text of [`::x{url=https://a.com/?${query}`, `::x{${'a='.repeat(5000)}`, 'https://a.com/' + ')'.repeat(20_000), '['.repeat(20_000), '**a '.repeat(10_000), '[a]('.repeat(5000)])
      for (const stage of [undefined, 'live', 'cut'] as const) {
        const from = performance.now()
        toPlain(parseReply(text, stage))
        stripMarks(text)
        expect(performance.now() - from, `${text.slice(0, 12)} ${stage}`).toBeLessThan(1500)
      }
  })
  it('matches a direct render once finished, and keeps everything if it stopped early', () => {
    for (const text of samples) expect(plain(text, 'live')).toBe(plain(text))
    expect(plain('还剩 **没写完')).toBe('还剩 **没写完')
    expect(plain('代码：\n```\nabc', 'live')).toBe('代码：\n\nabc')
  })
})

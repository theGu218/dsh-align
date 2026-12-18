import { isAbsolute, resolve } from 'node:path'

export const name = 'dsh-align'

const dialogue = `## DSH Align 协作约定
普通问答直接回答，无需工具或计划。用户只表达想法、征求意见、问能否做或让你分析时，先交流，不写文件、不运行命令、不自行调查本机环境。
对模糊需求，先用一两句人话复述目的和边界。只处理最影响方向的一件事，给出推荐及理由，最多问一个问题。明确区分已知事实、建议和未确认的假设。不要自行确定技术栈、连接方式或额外功能。暂缓的功能保留到以后。用户没主意时给一个可选的默认方案，解释取舍，不催开工。构思阶段每次尽量在 180 字内，不罗列参数。
结合你上一条可见答复，判断用户同意了什么。评价方案、选择细节后的“可以”“就这样吧”只确认该决定。只有明确指示开工，或完整计划后对是否开工的直接肯定答复，才按计划做。注意否定、引用、改口和暂停。喊停时停止新操作，说明已有结果。不要催促批准。
隔离原型只支持当前目录一个 .txt 或 .md 文件的一处明确文字替换。展示此类计划时用“只把 文件名 中的 原词 改成 新词”说明范围，并说清读回验收和其他内容不动。用户指定了末句就原样放在最后一行。用户直接点名的低风险小改或已授权的替换，直接用 read → edit（只传要替换的词）→ read，核对其余内容不变。勿用 shell、write 或补丁；超出能力或被拒时说明限制，不换工具重试。不向用户讲内部规则。`

function installDialogue(ctx: any): void {
  const installed = new WeakSet<object>()
  function install(agent: any) {
    if (!agent || installed.has(agent)) return
    const prompt = agent.ctx.get('systemPrompt')
    if (!prompt?.section) return
    agent.ctx.effect(() => prompt.section({ name: 'align-dialogue', order: 160, text: dialogue }), 'Align 对话')
    agent.ctx.effect(() => prompt.section({
      name: 'align-turn', order: 161, text: () => turnHint(agent.session)
    }), 'Align 本轮提示')
    installed.add(agent)
  }
  ctx.on('agent/created', ({ agent }: any) => install(agent))
  ctx.inject(['systemPrompt'], (c: any) => {
    for (const agent of c.get('agents')?.list() ?? []) install(agent)
  })
}

interface Edit { file_path: string, old_string: string, new_string: string, replace_all?: boolean }
interface Block { type: string, text?: string }
interface Message { source?: {kind: string}, content?: Block[] }
interface Event {
  seq: number
  type: string
  data: Message & { message?: Message, inserted?: Message[] }
}
interface Session { header: {id: string, cwd: string, parentSession?: string}, snapshotEvents(): Event[] }
interface Invocation { agent?: {session?: Session}, name: string, arguments: Edit }

function visible(message?: Message): string {
  return message?.content?.filter(b => b.type === 'text').map(b => b.text).join('').trim() ?? ''
}

function userInput(message: Message): boolean {
  return message.source?.kind === 'user'
}

function complete(message: Message): boolean {
  return Boolean(message.content?.length && message.content.every(b => b.type === 'text' && typeof b.text === 'string'))
}

// 首次装配早于 user/message 入账。待送达输入仅用于提示，绝不拿它放行。
function turnHint(session: Session): string {
  try {
    const events = session.snapshotEvents()
    const input = events.findLast(e => e.type === 'user/message' && userInput(e.data)
      || e.type === 'agent/inbox/spliced' && e.data.inserted?.some(userInput))
    if (!input) return ''
    const message = input.type === 'user/message' ? input.data
      : input.data.inserted?.findLast(userInput)
    const reply = visible(message)
    const previous = events.findLast(e => e.seq < input.seq && e.type === 'assistant/message')
    const shown = visible(previous?.data.message)
    if (/^(可以|就这样吧|好[的啊]?|行|没问题|同意|ok)[。！!]?$/i.test(reply) && !approved(reply, shown)) {
      return '本轮只确认上一条讨论的选择或评价，不是开工。直接简短回应确认的内容，不调用工具，不重复问，不催开工。'
    }
    if (/不可以开始|先别动|先等等|停止|停一下|别改/.test(reply)) {
      return '本轮暂停。只根据历史说明实际进展，不再调用工具。'
    }
    return ''
  } catch {
    return ''
  }
}

// 模型判断是否应当编辑。插件只接受能独立核对的有限授权，不能由模型提交截取的原话。
function approved(reply: string, plan: string): boolean {
  const answer = reply.replace(/[\s。！!，,]/gu, '')
  if (/^(?:好[的啊]?|行|可以|没问题|同意|ok)$/i.test(answer)) {
    const question = plan.replace(/[*`]/gu, '').trim().split(/[。！；\n]/u).at(-1)?.trim() ?? ''
    return /^(?:请问)?(?:我们|我)?(?:现在)?(?:是否可以|是否|可以|要|能否|要不要)?(?:按(?:照)?(?:这|该|上述|以上|此)(?:个|份|版)?(?:计划|方案)?)?(?:开始(?:执行|修改|实施)?|执行|动工|开工)(?:吗|么)?[?？]$/.test(question)
  }
  return /^(?:行|好[的啊]?|可以|方案没问题|就这样吧)?(?:就)?(?:现在|请|可以)?(?:按(?:照)?(?:这|该|上述|以上|此)(?:个|份|版)?(?:计划|方案)?(?:来)?(?:做|执行|开始执行|实施)|开始(?:执行|修改|实施)?|开工|动工)(?:吧|了)?$/.test(answer)
}

// 隔离原型只接受工作区顶层文本文件中的单个词。其他编辑留到 C 阶段。
const replacement = /(?:把|将)\s*([\w-]+\.(?:md|txt))\s*(?:中|里)?的\s*([\p{L}\d_-]+)\s*(?:改成|改为|替换为)\s*([\p{L}\d_-]+)/u

function matchesScope(text: string, cwd: string, edit: Edit, plan?: string): boolean {
  const sentence = text.replace(/[`*]/g, '')
  const match = replacement.exec(sentence)
  if (!match || edit.replace_all) return false
  const [phrase, path, from, to] = match
  if (replacement.test(sentence.replace(phrase, '')) || from === to) return false
  if (!plan) {
    const rest = sentence.replace(phrase, '§')
    if (!/^(?:请|请帮我|帮我)?§(?:[，,]其他内容不动)?[。！!]?$/u.test(rest)) return false
  } else {
    // 用户原始任务确定替换范围。展示时文件名、前后内容可以分行或列在表格内。
    const targets = plan.matchAll(/(?:改成|改为|替换为|改后原文[：:])\s*([\w-]+)/g)
    for (const target of targets) if (target[1] !== to) return false
    const tokens: string[] = plan.match(/[\w./\\-]+|[\p{L}]+/gu) ?? []
    const start = tokens.indexOf(from)
    if (!tokens.includes(path) || start === -1 || !tokens.includes(to, start + 1)) return false
    if (!/核对|验证|检查|确认|验收|比对/.test(plan) || !/读|\bread\b/i.test(plan)) return false
  }
  return resolve(cwd, path) === resolve(cwd, edit.file_path)
    && from === edit.old_string && to === edit.new_string
}

function permit(session: Session, args: Edit): number | undefined {
  if (!session.header.id || !isAbsolute(session.header.cwd) || session.header.parentSession) return
  const events = session.snapshotEvents()
  if (events.some((e,i) => !Number.isSafeInteger(e.seq) || (i > 0 && events[i-1].seq >= e.seq))) return
  const users = events.filter(e => e.type === 'user/message' && userInput(e.data))
  const latest = users.at(-1)
  if (!latest || !complete(latest.data)) return
  // 消息到达与编入下一步上下文之间也要撤销。下一步再按最新完整输入评估。
  if (events.some(e => e.seq > latest.seq && e.type === 'agent/inbox/spliced'
      && e.data.inserted?.some(userInput))) return
  const user = visible(latest.data)
  const cwd = session.header.cwd
  // 未解除的暂停不能被后续简短答复或小改覆盖。
  const paused = users.slice(0,-1).some(e => /不要执行|先别|别动|暂停|停一下|禁止修改|不许|先等等/.test(visible(e.data)))
  const resume = /^恢复执行[，,。]\s*/.exec(user)
  if (paused && !resume) return
  const request = user.slice(resume?.[0].length ?? 0)
  if (matchesScope(request, cwd, args)) return latest.seq

  const prior = users.at(-2)
  if (!prior || !complete(prior.data)) return
  const response = events.findLast(e => e.type === 'assistant/message' && e.seq > prior.seq && e.seq < latest.seq)
  if (!response) return
  const plan = visible(response.data.message)
  if (plan && approved(request, plan) && matchesScope(visible(prior.data), cwd, args, plan)) return latest.seq
}

export function apply(ctx: any, _config: unknown): void {
  installDialogue(ctx)
  const consumed = new WeakMap<Session, number>()
  ctx.on('tools/pre-execute', (exec: Invocation, next: () => unknown) => {
    if (['read','glob','grep','read_image'].includes(exec.name)) return next()
    const session = exec.agent?.session
    if (exec.name === 'edit' && session) {
      let seq: number | undefined
      try {
        seq = permit(session, exec.arguments)
      } catch {
        return { kind: 'deny', reason: 'Align：无法核实宿主事件，已暂停编辑。' }
      }
      if (seq !== undefined && consumed.get(session) !== seq) {
        consumed.set(session, seq)
        return next()
      }
    }
    return {kind:'deny', reason:'Align：没有匹配本次操作的授权。保持讨论，不要换工具重试。'}
  }, {prepend:true})
}

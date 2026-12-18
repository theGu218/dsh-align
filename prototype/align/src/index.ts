import { isAbsolute, resolve } from 'node:path'
import { memory } from './memory.js'
import { beforeWrite, discussionOnly } from './execution.js'
import { commitment } from './planning.js'
import { guidance, installTools, reminder, toolNames } from './tools.js'

export const name = 'dsh-align'

const dialogue = `## DSH Align 协作约定
普通问答直接回答，无需工具或计划。用户只表达想法、征求意见、问能否做或让你分析时，先交流，不写文件、不运行命令、不自行调查本机环境。
对模糊需求，先用一句人话复述目的和边界。优先澄清用户实际要看到的结果，技术选型和连接方式留到后面。留意顺口提到的使用场景，解释它可能带来的一个后果，给出有理由的建议，最多问一个问题。明确区分已知事实、建议和未确认的假设。暂缓的功能留到以后。用户没主意时给一个可选的默认方案，解释取舍，不催开工。构思阶段每次尽量在 120 字内，不列技术清单。
结合你上一条可见答复，判断用户同意了什么。评价方案、选择细节后的“可以”“就这样吧”只确认该决定。只有明确指示开工，或完整计划后对是否开工的直接肯定答复，才按计划做。注意否定、引用、改口和暂停。喊停时停止新操作，说明已有结果。不要催促批准。
未建档的单处小改仅支持当前目录一个 .txt 或 .md 文件的一处明确文字替换。展示此类计划时用“只把 文件名 中的 原词 改成 新词”说明范围，并说清读回验收和其他内容不动。用户指定了末句就原样放在最后一行。用户直接点名的低风险小改或已授权的单处替换，直接用 read → edit（只传要替换的词）→ read，核对其余内容不变。
多文件修改走正式计划。每步 scope 只填一个相对文件名，check 可用“包含「目标词」；不含「原词」”。把 align_plan 返回的展示段落完整原样给用户看，保留顺序和验收文字。获得开工指令后调用 align_start 一次。按当前步骤 read → edit（仅替换唯一原文，新建文件才用 write）→ align_check。通过就直接做下一步，无需再请示。失败先说明证据并在范围内修复，未验证不可声称通过。暂停后核对进度，用户明确恢复执行才再次调用 align_start。勿用 shell 或补丁，遭拒时说明原因，不换工具重试。不向用户讲内部规则。`

function installDialogue(ctx: any): void {
  const installed = new WeakSet<object>()
  function install(agent: any) {
    if (!agent || installed.has(agent)) return
    const prompt = agent.ctx.get('systemPrompt')
    if (!prompt?.section) return
    agent.ctx.effect(() => prompt.section({ name: 'align-dialogue', order: 160, text: dialogue + '\n' + guidance }), 'Align 对话')
    agent.ctx.effect(() => prompt.section({
      name: 'align-turn', order: 161, text: () => [turnHint(agent.session),reminder(agent.session,currentTurn)].filter(Boolean).join('\n')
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
export interface Session { header: {id: string, cwd: string, parentSession?: string}, snapshotEvents(): Event[] }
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
    if (/仅讨论|只讨论|只复述/.test(reply) && /展示|复述|照读/.test(reply)) {
      return '本轮只复述用户已给出的内容，保持指定的末句，不调用工具，不重复列出同一信息。'
    }
    if (/只做计划|整理正式计划|只出计划|仅做计划/.test(reply)) {
      return '本轮仅用 align_read、align_record、align_plan，不运行命令或查询环境。未来设想不引用到本期步骤。即使目标未定，也先用 align_plan 保存一份简短讨论草案，列出如何澄清和核对已知约束。不得虚构业务需求。'
    }
    if (!/开工|开始执行|直接做|动手|帮我改|请修改/.test(reply)) {
      if (/不知道|没主意|没想好|没什么想法/.test(reply))
        return '只针对上一轮最关键的选择给一个可以调整的默认建议，解释好处和代价。仍是建议，不记作决定，不追问技术细节。'
      if (/想做|想弄|想开发|打算做|想设计/.test(reply))
        return '还在构思。先复述用户明确想要的结果。使用场景只提示潜在需求，不能自行增加功能。例如长时间运行不代表用户要保存历史，应先问事后是否需要回看。只问一个关于使用结果的问题，暂不谈接线、协议或选型，不调用工具。'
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

function currentTurn(session: Session) {
  const events = session.snapshotEvents()
  if (events.some((e,i) => !Number.isSafeInteger(e.seq) || (i > 0 && events[i-1].seq >= e.seq))) throw Error('会话事件顺序异常')
  const users = events.filter(e => e.type === 'user/message' && userInput(e.data))
  const latest = users.at(-1)
  if (!latest || !complete(latest.data)) throw Error('缺少完整用户消息')
  // 消息到达与编入下一步上下文之间也要撤销。下一步再按最新完整输入评估。
  if (events.some(e => e.seq > latest.seq && e.type === 'agent/inbox/spliced'
      && e.data.inserted?.some(userInput))) throw Error('新消息待处理')
  const prior = users.at(-2)
  const response = events.findLast(e => e.type === 'assistant/message' && e.seq > (prior?.seq ?? -1) && e.seq < latest.seq)
  const hasGrant = (seq:number,shown:number)=>{
    const at = users.findIndex(e=>e.seq===seq)
    if (at<1 || !complete(users[at].data)) return false
    const display = events.findLast(e=>e.type==='assistant/message' && e.seq>users[at-1].seq && e.seq<seq)
    if (!display || display.seq!==shown) return false
    const answer = visible(users[at].data)
    if (users.slice(0,at).some(e=>/先别动|禁止修改|暂停|停一下|不要执行|先等等/.test(visible(e.data)))
      && !/^恢复执行[，,。]/.test(answer)) return false
    return approved(answer.replace(/^恢复执行[，,。]\s*/,''),visible(display.data.message))
  }
  return {users,prior,hasGrant,approved:!!response && hasGrant(latest.seq,response.seq),seq:latest.seq,text:visible(latest.data),previous:visible(response?.data.message),
    responseSeq:response?.seq,lastEvent:events.at(-1)!.seq}
}

function permit(session: Session, args: Edit): number | undefined {
  if (!session.header.id || !isAbsolute(session.header.cwd) || session.header.parentSession) return
  const {users,prior,seq,text:user,previous:plan,responseSeq} = currentTurn(session)
  const cwd = session.header.cwd
  // 未解除的暂停不能被后续简短答复或小改覆盖。
  const paused = users.slice(0,-1).some(e => /不要执行|先别|别动|暂停|停一下|禁止修改|不许|先等等/.test(visible(e.data)))
  const resume = /^恢复执行[，,。]\s*/.exec(user)
  if (paused && !resume) return
  const request = user.slice(resume?.[0].length ?? 0)
  const store = memory(session.header)
  const view = store.read()
  if (view.run || discussionOnly(view)) return
  if (!view.steps.length && !view.items.some(commitment) && matchesScope(request, cwd, args)) return seq
  if (!prior || !complete(prior.data) || !plan || !approved(request, plan) || !matchesScope(visible(prior.data), cwd, args, plan)) return
  if (view.steps.length || view.items.some(commitment)) {
    // B 不扩展 A 的编辑能力。只校验已展示、单步且与当前基线一致的样例。
    if (!view.current || view.steps.length !== 1 || view.proposed === undefined || responseSeq === undefined || responseSeq <= view.proposed
      || view.items.some(i=>i.kind === '待确认' && i.priority === '核心')) return
    const [step] = view.steps
    const shown = plan.replace(/[`*]/g,'')
    if (resolve(cwd,step.scope) !== resolve(cwd,args.file_path) ||
        ![step.title,step.scope,step.check,...view.items.filter(commitment).map(i=>i.text)].every(t=>shown.includes(t))) return
    store.consume(view.version,seq)
  }
  return seq
}

export function apply(ctx: any, config: unknown): void {
  installDialogue(ctx)
  const files = (config as {trustedTests?:unknown})?.trustedTests
  const trusted = Array.isArray(files) ? files.filter(f=>typeof f==='string') : []
  installTools(ctx,currentTurn,trusted)
  const consumed = new WeakMap<Session, number>()
  // 让宿主和优先处理输入的插件先入队。抢在它们之前判定会漏掉刚到达的停止消息。
  ctx.on('tools/pre-execute', (exec: Invocation, next: () => unknown) => {
    if (['read','glob','grep','read_image',...toolNames].includes(exec.name)) return next()
    const session = exec.agent?.session
    if (['edit','write'].includes(exec.name) && session && !session.header.parentSession) {
      let seq: number | undefined
      try {
        const store=memory(session.header)
        const view=store.read()
        if (view.run) {
          const run=beforeWrite(session.header.cwd,view,currentTurn(session),exec.name,exec.arguments)
          store.progress(view.version,run)
          return next()
        }
        if (exec.name==='edit') seq = permit(session, exec.arguments)
      } catch (error) {
        return { kind: 'deny', reason: 'Align：已暂停编辑。' + String(error) }
      }
      if (seq !== undefined && consumed.get(session) !== seq) {
        consumed.set(session, seq)
        return next()
      }
    }
    return {kind:'deny', reason:'Align：没有匹配本次操作的授权。保持讨论，不要换工具重试。'}
  })
}

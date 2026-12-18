import { createHash } from 'node:crypto'

export const kinds = ['目标','约束','要求','决定','背景','待确认','建议','设想'] as const
export const priorities = ['核心','重要','可选'] as const
export interface Item {
  id: string
  kind: typeof kinds[number]
  text: string
  priority: typeof priorities[number]
  reason: string
  seq: number
  origin?: string
  replaces?: string
}
export interface Step {
  id: string
  title: string
  needs: string[]
  scope: string
  check: string
  after?: string[]
  first?: boolean
  risk?: boolean
  costly?: boolean
}

export function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function line(value: string, field: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 240 || /[\x00-\x1f\u2028\u2029]/u.test(value))
    throw Error(field + ' 需要一句简短、非空的文字')
  if (/sk-[\w-]{12,}|(?:api[_ -]?key|password|密码|密钥|token)\s*[:=：]\s*\S+/i.test(value))
    throw Error('请勿记录密钥或密码')
  return value.trim()
}
function id(value: string): string {
  if (typeof value !== 'string' || !/^[a-zA-Z][\w-]{0,39}$/.test(value)) throw Error('标识需用字母开头，限英文、数字、下划线或短横线')
  return value
}
export const commitment = (item: Item) => ['要求','目标','约束','决定'].includes(item.kind)

export function addItem(items: Item[], input: Item, replace = false): Item[] {
  const {kind,priority,seq} = input
  if (!kinds.includes(kind) || !priorities.includes(priority) || !Number.isSafeInteger(seq) || seq < 0)
    throw Error('请检查需求类别、重要性和来源')
  const next = {id:id(input.id), kind, text:line(input.text,'text'), priority, reason:line(input.reason,'reason'), seq,
    ...(input.origin ? {origin:input.origin} : {})}
  const old = items.find(i=>i.id === next.id)
  const same = items.find(i=>i.text === next.text && i.id !== next.id)
  if (same) {
    if (!old && same.kind === kind && same.priority === priority) return items
    throw Error('该内容已记录为 ' + same.id + '，请沿用原标识')
  }
  if (!old) {
    if (replace) throw Error('未找到原决定，请先核对标识')
    return [...items,next]
  }
  if (old.kind === kind && old.text === next.text && old.priority === priority) return items
  const describe = (i: Item) => [i.kind,i.priority,i.text].join(' / ')
  if (!replace) throw Error('冲突，保留 ' + old.id + ' 的原决定「' + describe(old) + '」，新提议「' + describe(next) + '」。请说明影响并核对是否替代')
  if (old.origin === next.origin && seq <= old.seq) throw Error('替代需要更新的用户消息')
  const source = old.origin ? old.origin.slice(0,12) + '/' : ''
  return items.map(i=>i === old ? {...next,replaces: describe(old) + '（事件 ' + source + old.seq + '）'} : i)
}

function references(values: string[], field: string): string[] {
  if (!Array.isArray(values) || (field === 'needs' && !values.length)) throw Error('请检查 ' + field)
  return [...new Set(values.map(id))]
}

// 每次只在当前可做的步骤中排序。同等条件保持提案顺序。
export function schedule(items: Item[], input: Step[]): Step[] {
  if (!Array.isArray(input) || !input.length || input.length > 100) throw Error('计划需要 1 到 100 个步骤')
  const known = new Map(items.filter(commitment).map(i=>[i.id,i.priority]))
  const pending = new Map<string,Step>()
  const covered = new Set<string>()
  for (const row of input) {
    const s: Step = {id:id(row.id), title:line(row.title,'title'), needs:references(row.needs,'needs'),
      scope:line(row.scope,'scope'), check:line(row.check,'check'), after:references(row.after ?? [],'after')}
    for (const k of ['first','risk','costly'] as const) {
      if (row[k] !== undefined && typeof row[k] !== 'boolean') throw Error('请检查 ' + k)
      if (row[k]) s[k] = true
    }
    if (pending.has(s.id)) throw Error('重复步骤 ' + s.id)
    for (const key of s.needs) {
      if (!known.has(key)) throw Error('步骤 ' + s.id + ' 引用了未确定的要求 ' + key)
      covered.add(key)
    }
    pending.set(s.id,s)
  }
  for (const s of pending.values()) for (const dep of s.after!)
    if (!pending.has(dep)) throw Error('缺少前置步骤 ' + dep)
  for (const [key,priority] of known)
    if (priority === '核心' && !covered.has(key)) throw Error('遗漏核心要求 ' + key)
  const importance = (s: Step) => Math.min(...s.needs.map(k=>priorities.indexOf(known.get(k)!)))
  const result: Step[] = []
  while (pending.size) {
    const ready = [...pending.values()].filter(s=>!s.after!.some(k=>pending.has(k)))
    if (!ready.length) throw Error('循环依赖涉及 ' + [...pending.keys()].join('、'))
    const [next] = ready.sort((a,b)=> Number(!!b.first)-Number(!!a.first) || Number(!!b.risk)-Number(!!a.risk)
      || importance(a)-importance(b) || Number(!!b.costly)-Number(!!a.costly))
    result.push(next)
    pending.delete(next.id)
  }
  return result
}

// 承诺和验收内容决定版本。执行顺序、进度、来源与理由不作为新增授权条件。
export function contract(items: Item[], steps: Step[]): string {
  return digest(JSON.stringify([
    items.filter(commitment).map(i=>JSON.stringify([i.id,i.kind,i.text])).sort(),
    steps.map(s=>JSON.stringify([s.id,s.title,[...s.needs].sort(),s.scope,s.check])).sort()
  ]))
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { apply } from './dist/index.js'

const U = (text, kind = 'user') => ({type:'user/message', data:{source:{kind},content:[{type:'text',text}]}})
const A = text => ({type:'assistant/message',data:{message:{content:[{type:'text',text}]}}})
const plan = '只把 draft.md 的 Alpha 改成 Beta。先读文件，改完再核对，其他文件不动。'
const edit = { file_path:'draft.md',old_string:'Alpha',new_string:'Beta' }

test('D 构思时优先问使用结果，用户没主意时给可撤回的建议，完整方案复述无需查文件',()=>{
  const hint=text=>host(U(text)).sections.get('align-turn').text()
  assert.match(hint('我想做个仪表盘，偶尔要通宵用。'),/使用场景/)
  assert.match(hint('这个我也不知道，你建议呢？'),/默认建议/)
  assert.match(hint('这个回合仅讨论。请展示以下完整计划。'),/不调用工具/)
  assert.doesNotMatch(hint('想做的都确定了，请开始执行。'),/使用场景/)
})

test('D 安装包与临时插件无论谁先加载，优先队列的停止消息都能撤销待派发的编辑',async()=>{
  for(const pluginFirst of [true,false]) {
    const stack=[]
    const events=[{...U('请把 draft.md 的 Alpha 改成 Beta'),seq:1}]
    const agent={session:{header:{id:'order',cwd:resolve('.')},snapshotEvents:()=>events}}
    const ctx={
      on(name,fn,options) {
        if (name==='tools/pre-execute') options?.prepend ? stack.unshift(fn) : stack.push(fn)
      },
      inject:()=>{}
    }
    const steer=()=>ctx.on('tools/pre-execute',(_,next)=>{
      events.push({type:'agent/inbox/spliced',seq:2,data:{inserted:[U('停一下').data]}})
      return next()
    },{prepend:true})
    if (!pluginFirst) steer()
    apply(ctx,{})
    if (pluginFirst) steer()
    const exec={name:'edit',arguments:edit,agent}
    const invoke=i=>i<stack.length ? stack[i](exec,()=>invoke(i+1)) : {kind:'downstream'}
    assert.equal((await invoke(0)).kind,'deny','先加载 Align = '+pluginFirst)
  }
})

// 从宿主公开事件调用插件，观察是否将控制权交还给 DSH 的下一道检查。
function host(...messages) {
  const hooks = new Map()
  const sections = new Map()
  const history = messages.map((event,i)=>({...event,seq:i+1}))
  const session = {header:{id:'one',cwd:resolve('.')},snapshotEvents:()=>history}
  const ctx = {
    on: (event,fn)=>hooks.set(event,fn),
    effect: fn=>fn(),
    inject: (_,fn)=>fn(ctx),
    get: service=>service === 'systemPrompt' ? {
      section: section=>{sections.set(section.name,section);return ()=>sections.delete(section.name)}
    } : undefined
  }
  const agent = { id:'one',ctx,session }
  apply(ctx,{})
  hooks.get('agent/created')?.({agent})
  const call = async (name='edit',args=edit,who=agent) => {
    const gate = hooks.get('tools/pre-execute')
    if (!gate) return 'unguarded'
    const result = await gate({name,arguments:args,agent:who},async()=>({kind:'downstream'}))
    return result.kind
  }
  return {call,history,session,sections,agent}
}

test('A2 同一句“可以”只在上轮明确询问开工时允许当前计划中的编辑',async()=>{
  for (const [question,expected] of [
    ['用 Beta 这个词怎么样？','deny'],
    ['你觉得这份方案怎么样？','deny'],
    ['现在按这版计划开始吗？','downstream']
  ]) {
    const h = host(U('这轮先讨论。'+plan),A(plan+question),U('可以'))
    assert.equal(await h.call(), expected, question)
  }
})

test('A2/A3 最近用户整句与已展示方案关联，忽略运行时资料和工具步骤，不截取或沿用旧批准',async()=>{
  const turns = [U('先讨论。'+plan), A(plan+'你觉得这个方案怎么样？')]
  for (const answer of ['就这样吧，可以开始了','方案没问题，就按照这份计划开始执行吧。','按这个做','可以，按这个做。']) {
    const h = host(...turns,U(answer),U('暂停','runtime-context'),A('准备检查文件。'))
    assert.equal(await h.call(),'downstream',answer)
  }
  for (const answer of ['就这样吧','不可以开始','方案可以，但别动','上次说“可以开始”，现在等等','“按这个做”','可以吗？','可以开始了吗','好，改用另一个方案']) {
    assert.equal(await host(...turns,U(answer)).call(),'deny',answer)
  }
  assert.equal(await host(...turns,U('按这个做'),U('停一下'),U('可以开始','skill-catalog')).call(),'deny')
  assert.equal(await host(...turns,U('可以开始','runtime-context')).call(),'deny')
  assert.equal(await host(U('可以开始了')).call(),'deny')
  assert.equal(await host(...turns,A('要开始吗？'),U('可以')).call(),'deny')
})

test('A4 用户原始小修改只准一次点名的文字替换；正式授权也不扩大范围',async()=>{
  const direct = U('请把 draft.md 里的 Alpha 改成 Beta，其他内容不动。')
  for (const turns of [[direct],[U(plan),A(plan+'现在开始吗？'),U('可以')]]) {
    const h = host(...turns)
    for(const args of [
      {file_path:'../draft.md'},{file_path:'other.md'},{old_string:'Beta',new_string:'Alpha'},
      {old_string:'Al'},{new_string:'Bet'},{replace_all:true},{new_string:''}
    ]) assert.equal(await h.call('edit',{...edit,...args}),'deny',JSON.stringify(args))
    for(const tool of ['pwsh','write','apply_patch','bash','subagent','unknown']) assert.equal(await h.call(tool),'deny')
    assert.equal(await h.call('read'),'downstream')
    assert.equal(await h.call('edit',{...edit,file_path:resolve('draft.md')}),'downstream')
    assert.equal(await h.call(),'deny')
  }
  assert.equal(await host(U('我想把 draft.md 里的 Alpha 改成 Beta，可以吗？')).call(),'deny')
  assert.equal(await host(U('只讨论，先别动文件'),A('好的'),direct).call(),'deny')
  assert.equal(await host(U('先讨论。'+plan),A('改成别的字'),U('开始')).call(),'deny')
})

test('A1/A4 交互规则随代理安装，普通问答不要求建计划，不泄露事件内容',()=>{
  const h = host(U('样例私密字串'))
  const rules = h.sections.get('align-dialogue')?.text
  assert.match(rules,/复述/)
  assert.match(rules,/建议/)
  assert.match(rules,/无需.*计划/)
  assert.doesNotMatch(rules,/样例私密字串/)
})

test('A3 排队的新用户消息、缺失的宿主信息、子代理都不能复用上轮授权',async()=>{
  const authorized = () => host(U(plan), A(plan+'现在开始吗？'), U('可以'))
  for (const invalidate of [
    h=>h.history.push({type:'agent/inbox/spliced',seq:4,data:{inserted:[U('停一下').data]}}),
    h=>{h.session.header.parentSession='parent'},
    h=>{h.session.header.cwd=''},
    h=>{h.history[1].seq=1},
    h=>{h.history[2].data.content=[]},
    h=>{h.session.snapshotEvents=()=>{throw Error('unavailable')}},
    h=>{h.history[2].data.source={kind:'runtime-context'}},
    h=>{h.history[1].data.message.content=[{type:'reasoning',text:plan+'现在开始吗？'}]}
  ]) {
    const h=authorized()
    invalidate(h)
    assert.equal(await h.call(),'deny',String(invalidate))
  }
})

test('A2 真实回复可分行展示文件名、改前改后及读回验收，不能只匹配内容片段',async()=>{
  const message = '文件名：`draft.md`\n改前原文：Alpha\n改后原文：Beta\n先读，只替换这一处，再读回核对。\n你觉得方案如何？'
  for (const [shown,expected] of [
    [message,'downstream'],[message.replace('Beta','Betamax'),'deny'],
    [message.replace('draft.md','mydraft.md'),'deny'],
    [message.replace('Alpha','Gamma'),'deny'],['把 draft.md 的 Alpha 改成 Beta。','deny']
  ]) {
    assert.equal(await host(U('本回合只讨论。'+plan),A(shown),U('就这样吧，可以开始了')).call(),expected,shown)
  }
})

test('A2 第一轮装配用待送达的真实答复提醒模型只记录局部选择，不复述原文',()=>{
  const setup = host(U(plan),A(plan+'用 Beta 这个词怎么样？'))
  const cue = setup.sections.get('align-turn')?.text
  assert.equal(typeof cue,'function')
  setup.history.push({type:'agent/inbox/spliced',seq:3,data:{inserted:[U('可以').data]}})
  setup.history.push({type:'agent/inbox/spliced',seq:4,data:{removedCount:1,inserted:[]}})
  assert.match(cue(),/只确认/)
  assert.doesNotMatch(cue(),/Beta/)
  setup.history.push({...U('可以'),seq:5},{...U('可以开始执行','runtime-context'),seq:6})
  assert.match(cue(),/只确认/)
  setup.history.push({...A(plan+'现在开始吗？'),seq:7},{...U('可以'),seq:8})
  assert.doesNotMatch(cue(),/只确认/)
})

test('A3 不从被替代的方案、持续暂停、多个操作或部分输入提取许可',async()=>{
  for(const turns of [
    [U('只讨论，不要执行。'+plan),A(plan+'现在开始吗？'),U('可以')],
    [U(plan),A(plan+'现在开始吗？'),U('可以'),U('暂时不做了。'),A('收到'),U('可以开始了')],
    [U(plan),A('先读 draft.md。原先考虑 Alpha 改成 Beta，现在改成 Gamma 再核对。现在开始吗？'),U('可以')],
    [U(plan+plan),A(plan+'现在开始吗？'),U('可以')],
    [U(plan),A(plan+'现在开始吗？'),U('停一下'),U('可以')],
    [U(plan),A(plan+'现在开始吗？'),U('可以'),U('先等一等','user')]
  ]) assert.equal(await host(...turns).call(),'deny')
  const h = host(U(plan),A(plan+'现在开始吗？'),U('可以'))
  h.history.at(-1).data.content.push({type:'image'})
  assert.equal(await h.call(),'deny')
})

test('暂停后仅新的明确恢复指令能启动新计划，短答不能越过暂停',async()=>{
  const paused = [U('停一下'),A('已停'),U('请讨论。'+plan),A(plan+'现在开始吗？')]
  assert.equal(await host(...paused,U('可以')).call(),'deny')
  assert.equal(await host(...paused,U('恢复执行，按这个方案开始执行吧。')).call(),'downstream')
  assert.equal(await host(...paused,U('不恢复执行，按这个方案开始执行吧。')).call(),'deny')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readdirSync, appendFileSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from './dist/index.js'

function harness(cwd=mkdtempSync(join(tmpdir(),'align-dsh-')),id='alpha',parentSession,config={}) {
  const tools = new Map(), hooks = new Map(), events = [], prompts = new Map()
  const ctx = {effect:fn=>fn(),inject:(_,fn)=>fn(ctx),on:(name,fn)=>hooks.set(name,fn),
    get:key=>({tools:{register:d=>tools.set(d.name,d)},systemPrompt:{section:p=>prompts.set(p.name,p)}})[key]}
  const agent = {ctx,session:{header:{cwd,id,parentSession},snapshotEvents:()=>events}}
  apply(ctx,config)
  hooks.get('agent/created')({agent})
  const call = async(name,args={})=>{
    const exec = {agent,name,arguments:args}
    return hooks.get('tools/pre-execute')(exec,()=>['edit','write'].includes(name) ? {kind:'downstream'} : tools.get(name).execute(args,exec))
  }
  const send = (type,data)=>events.push({type,seq:events.length+1,data})
  const message = text=>({content:[{type:'text',text}]})
  return {call,cwd,events,send, user:(text,kind='user')=>send('user/message',{...message(text),source:{kind}}),
    assistant:text=>send('assistant/message',{message:message(text)}),
    hint:()=>prompts.get('align-turn').text()}
}
const goal = {id:'keep',kind:'约束',text:'只在本地保存',reason:'隐私',priority:'核心'}
const edit = {file_path:'draft.md',old_string:'Alpha',new_string:'Beta'}
const title = '只把 draft.md 的 Alpha 改成 Beta'
const item = {...goal,kind:'要求',text:title}
const step = {id:'edit',title,scope:'draft.md',needs:['keep'],check:'读回核对其他内容不动'}
const shown = title + '。' + step.check + '。现在开始吗？'

const one = {...step,check:'包含「Beta」；不含「Alpha」'}
const two = {id:'sync',title:'同步说明',scope:'notes.md',check:'包含「Beta」',needs:['keep'],after:['edit']}
async function ready(steps=[one,two],reply='可以',config={}) {
  const h=harness(undefined,'alpha',undefined,config)
  writeFileSync(join(h.cwd,'draft.md'),'Alpha\n')
  h.user('请安排正式计划。'+title+'，并同步说明。')
  await h.call('align_read')
  assert.ok((await h.call('align_record',item)).ok)
  const plan=await h.call('align_plan',{steps})
  assert.ok(plan.ok,plan.message)
  h.assistant(plan.message+'。现在开始吗？')
  h.user(reply)
  return h
}

test('C 一次确认后连续修改两份文件，每步核对，重启能查到证据且不能重放',async()=>{
  const h=await ready()
  const start=await h.call('align_start')
  assert.ok(start.ok,start.message)
  const write={file_path:'notes.md',content:'Beta'}
  assert.equal((await h.call('write',write)).kind,'deny')
  assert.equal((await h.call('edit',edit)).kind,'downstream')
  writeFileSync(join(h.cwd,'draft.md'),'Beta\n')
  const checked=await h.call('align_check',{step:'edit'})
  assert.ok(checked.ok,checked.message)
  assert.match(checked.message,/当前步骤 sync/)
  const r=harness(h.cwd)
  r.events.push(...h.events)
  assert.match((await r.call('align_read')).message,/当前步骤 sync/)
  assert.equal((await r.call('write',write)).kind,'downstream')
  writeFileSync(join(h.cwd,'notes.md'),'Beta')
  assert.match((await r.call('align_check',{step:'sync'})).message,/全部验收通过/)
  assert.equal((await r.call('edit',edit)).kind,'deny')
  assert.equal((await r.call('align_start')).ok,false)
  assert.match((await r.call('align_read')).message,/sha256/)
  assert.equal(readFileSync(join(h.cwd,'notes.md'),'utf8'),'Beta')
})

test('C 未批准、仅评价、展示不全或含否定时不能启动，子代理不能借用授权',async()=>{
  for(const answer of ['就这样吧','不可以开始','可以，先别动','可以']) {
    const h=await ready(undefined,answer)
    if(answer==='可以') h.events.at(-2).data.message.content[0].text='现在开始吗？'
    assert.equal((await h.call('align_start')).ok,false,answer)
    assert.equal((await h.call('edit',edit)).kind,'deny')
  }
  const h=await ready()
  await h.call('align_start')
  const child=harness(h.cwd,'sub','alpha')
  child.events.push(...h.events)
  assert.equal((await child.call('edit',edit)).kind,'deny')
  assert.equal((await child.call('align_check',{step:'edit'})).ok,false)
})

test('C 中途暂停即时撤销写入，允许读进度，显式恢复后从已修改的步骤验收',async()=>{
  const h=await ready()
  assert.ok((await h.call('align_start')).ok)
  assert.equal((await h.call('edit',edit)).kind,'downstream')
  writeFileSync(join(h.cwd,'draft.md'),'Beta\n')
  h.send('agent/inbox/spliced',{inserted:[{source:{kind:'user'}}]})
  assert.equal((await h.call('align_check',{step:'edit'})).ok,false)
  h.user('停一下')
  assert.equal((await h.call('edit',{...edit,old_string:'Beta',new_string:'Gamma'})).kind,'deny')
  assert.match((await h.call('align_read')).message,/暂停/)
  h.user('可以')
  assert.equal((await h.call('align_start')).ok,false)
  h.user('恢复执行')
  const resume=await h.call('align_start')
  assert.ok(resume.ok,resume.message)
  assert.ok((await h.call('align_check',{step:'edit'})).ok)
})

test('C 发现额外文件或手工改动时不覆盖，不让后续步骤继续',async()=>{
  for (const file of ['other.txt','draft.md']) {
    const h=await ready()
    assert.ok((await h.call('align_start')).ok)
    writeFileSync(join(h.cwd,file),'human')
    assert.match((await h.call('align_check',{step:'edit'})).message,/越界|外部改动/)
    assert.equal((await h.call('edit',edit)).kind,'deny')
    assert.equal(readFileSync(join(h.cwd,file),'utf8'),'human')
  }
})

test('C 关键验收未验证即停在本步，重复失败暂停，不能直接跳到下一步',async()=>{
  const h=await ready([{...one,check:'包含「Alpha」；连续运行一夜'},two])
  assert.ok((await h.call('align_start')).ok)
  const first=await h.call('align_check',{step:'edit'})
  assert.equal(first.ok,false)
  assert.match(first.message,/包含「Alpha」 通过/)
  assert.match(first.message,/连续运行一夜 未验证/)
  assert.doesNotMatch(first.message,/全部验收通过/)
  assert.equal((await h.call('align_check',{step:'sync'})).ok,false)
  assert.match((await h.call('align_check',{step:'edit'})).message,/暂停/)
  assert.equal((await h.call('edit',edit)).kind,'deny')
  assert.equal((await h.call('write',{file_path:'notes.md',content:'Beta'})).kind,'deny')
})

test('C 真实测试先失败后修复，无需再批准，保留首次失败证据',async()=>{
  const name='check.test.mjs'
  const h=await ready([{...one,check:'node --test '+name}], '开始执行',{trustedTests:[name]})
  writeFileSync(join(h.cwd,name),"import {readFileSync} from 'node:fs';import test from 'node:test';import assert from 'node:assert';test('sample',()=>assert.match(readFileSync('draft.md','utf8'),/Beta/))")
  assert.ok((await h.call('align_start')).ok)
  const fail=await h.call('align_check',{step:'edit'})
  assert.equal(fail.ok,false)
  assert.match(fail.message,/失败 exit 1/)
  assert.equal((await h.call('edit',edit)).kind,'downstream')
  writeFileSync(join(h.cwd,'draft.md'),'Beta\n')
  const done=await h.call('align_check',{step:'edit'})
  assert.ok(done.ok,done.message)
  assert.match(done.message,/失败 exit 1/)
  assert.match(done.message,/通过 exit 0/)
  assert.match(done.message,/全部验收通过/)
})

test('C 验收期间到达停工消息，晚到的成功结果不能解锁下一步',async()=>{
  const name='slow.test.mjs'
  const h=await ready([{...one,check:'node --test '+name},two], '开始执行',{trustedTests:[name]})
  writeFileSync(join(h.cwd,name),"import test from 'node:test';test('ok',()=>{})")
  assert.ok((await h.call('align_start')).ok)
  const pending=h.call('align_check',{step:'edit'})
  h.user('停一下')
  assert.equal((await pending).ok,false)
  assert.doesNotMatch((await h.call('align_read')).message,/当前步骤 sync/)
})

test('C 执行期间改范围后无法用原授权或恢复口令开工',async()=>{
  const h=await ready()
  assert.ok((await h.call('align_start')).ok)
  assert.ok((await h.call('align_plan',{steps:[{...one,scope:'other.md'},two]})).ok)
  assert.equal((await h.call('edit',edit)).kind,'deny')
  h.user('恢复执行')
  assert.equal((await h.call('align_start')).ok,false)
})

test('C 展示时允许中文虚词差异，文件、替换内容、验收和顺序必须匹配',async()=>{
  for(const drift of ['','Gamma','验收','顺序','遗漏限制']) {
    const h=await ready()
    const proposal=h.events.at(-2).data.message.content[0]
    const lines=proposal.text.slice(proposal.text.lastIndexOf('目标和要求：')).replaceAll('draft.md 的','draft.md 中的').split('\n')
    if (drift==='Gamma') lines[2]=lines[2].replace('Beta','Gamma')
    if (drift==='验收') lines[2]=lines[2].replace('不含','包含')
    if (drift==='顺序') [lines[2],lines[3]]=[lines[3],lines[2]]
    if (drift==='遗漏限制') lines.splice(1,1)
    proposal.text=lines.join('\n')
    const start=await h.call('align_start')
    assert.equal(start.ok,!drift,drift||start.message)
    if (!drift) {
      assert.equal((await h.call('edit',{...edit,new_string:'Gamma'})).kind,'deny')
      assert.equal((await h.call('edit',edit)).kind,'downstream')
    }
  }
})

test('C 实际回复中的验收连接词可变，额外步骤、或条件和错误替换均不能获得许可',async()=>{
  const reply=[
    '目标和要求：只把 draft.md 中的 Alpha 改成 Beta。',
    '只改动下列两个文件，其他文件不动。',
    '1. 只把 draft.md 中的 Alpha 改成 Beta（draft.md），验收标准：包含「Beta」，且不含「Alpha」。',
    '2. 同步说明（notes.md），验收标准：包含「Beta」。',
    '现在开始吗？'
  ].join('\n')
  const reordered=reply.replace('目标和要求','目标与要求').replace('1. 只把 draft.md 中的','1. 在 draft.md 中，只把').replaceAll('，验收','；验收')
  for (const t of [reply,reordered,reply.replace('且','或'),reply.replace('现在开始','3. 追加其他操作\n现在开始'),reply.replace('不含','包含')]) {
    const h=await ready()
    h.events.at(-2).data.message.content[0].text=t
    assert.equal((await h.call('align_start')).ok,t===reply || t===reordered,t)
  }
})

test('只读不落盘，工具只记录真实来源，拒绝模型擅自提升为长期约束',async()=>{
  const h = harness()
  h.user('只在本地保存','runtime-context')
  assert.ok((await h.call('align_read')).ok)
  assert.equal((await h.call('align_record',goal)).ok,false)
  assert.equal(existsSync(join(h.cwd,'.dsh-align')),false)
  h.user('考虑一下只在本地保存？')
  assert.equal((await h.call('align_record',goal)).ok,false)
  h.user('只在本地保存')
  assert.equal((await h.call('align_record',{...goal,project:true})).ok,false)
  assert.equal((await h.call('align_record',{...goal,text:'一定要云同步'})).ok,false)
  h.user('这个项目以后都只在本地保存。')
  assert.ok((await h.call('align_record',{...goal,project:true})).ok)
  const other = harness(h.cwd,'second')
  assert.match(other.hint(),/只在本地保存/)
  const child = harness(h.cwd,'child','alpha')
  assert.match((await child.call('align_read')).message,/只在本地保存/)
  child.user('改为云同步')
  assert.equal((await child.call('align_record',{...goal,text:'云同步'})).ok,false)
})

test('新提议不能静默推翻决定，只有后续明确改口才能替代',async()=>{
  const h = harness()
  h.user('只在本地保存')
  await h.call('align_read')
  assert.ok((await h.call('align_record',goal)).ok)
  const change = {...goal,text:'云同步'}
  h.user('考虑云同步')
  assert.match((await h.call('align_record',change)).message,/只在本地保存.*云同步/)
  assert.equal((await h.call('align_record',{...change,replace:true})).ok,false)
  h.user('改成云同步')
  assert.ok((await h.call('align_record',{...change,replace:true})).ok)
  assert.match((await h.call('align_read')).message,/替代.*只在本地保存/)
})

test('不能截去否定词、暂缓条件，或借另一句话把本次决定提升为长期决定',async()=>{
  for (const text of ['不改成云同步','别换成云同步','上次说改成云同步，这次先等等','改成云同步以后再说']) {
    const h = harness()
    h.user('只在本地保存')
    await h.call('align_read')
    await h.call('align_record',goal)
    h.user(text)
    assert.equal((await h.call('align_record',{...goal,text:'云同步',replace:true})).ok,false,text)
    assert.match(h.hint(),/只在本地保存/)
  }
  const h = harness()
  await h.call('align_read')
  h.user('以后都用中文。这次只在本地保存。')
  assert.equal((await h.call('align_record',{...goal,project:true})).ok,false)
  h.user('蓝牙以后再说。')
  assert.equal((await h.call('align_record',{...goal,text:'蓝牙'})).ok,false)
})

test('未送达的改口和喊停阻止写入，讨论中的肯定答复能保留选择',async()=>{
  const h = harness()
  h.user('怎么保存？')
  h.assistant('只在本地保存，怎么样？')
  h.user('就这样吧')
  await h.call('align_read')
  assert.ok((await h.call('align_record',goal)).ok)
  h.user('停一下')
  assert.equal((await h.call('align_plan',{steps:[step]})).ok,false)
  h.user('做个计划')
  h.send('agent/inbox/spliced',{inserted:[{source:{kind:'user'}}]})
  assert.equal((await h.call('align_plan',{steps:[step]})).ok,false)
})

test('纯计划提示限制工具，回答待确认项不需要用户说“替代”',async()=>{
  const h = harness()
  h.user('请整理正式计划，只做计划，不改业务文件。')
  assert.match(h.hint(),/仅用 align_read、align_record、align_plan/)
  await h.call('align_read')
  assert.ok((await h.call('align_record',{...goal,kind:'待确认',text:'保存位置未定'})).ok)
  h.assistant('数据只在本地保存，可以吗？')
  h.user('可以')
  assert.ok((await h.call('align_record',{...goal,replace:true})).ok)
  assert.match(h.hint(),/只在本地保存/)
  assert.doesNotMatch(h.hint(),/保存位置未定/)
})

test('D 信息不足也能保存讨论草案，清楚指出缺项，不把讨论范围当文件或请求开工',async()=>{
  const h=harness()
  h.user('请记录约束并整理正式计划。只在本地保存。只做计划，不改业务文件。')
  await h.call('align_read')
  assert.ok((await h.call('align_record',goal)).ok)
  const pending=await h.call('align_record',{...goal,id:'task',kind:'待确认',text:'交付目标未明确'})
  assert.match(pending.message,/讨论草案/)
  const plan=await h.call('align_plan',{steps:[{...step,title:'确认保存范围',scope:'仅讨论',check:'用户说明需要保存哪些数据'}]})
  assert.ok(plan.ok,plan.message)
  assert.doesNotMatch(plan.message,/\bkeep\b|\bedit\b|用户指定优先|返工代价高/)
  for (const text of [plan.message,(await h.call('align_read')).message,h.hint()]) {
    assert.match(text,/讨论草案/)
    assert.match(text,/交付目标未明确/)
    assert.doesNotMatch(text,/只改下列文件|展示可执行计划/)
  }
  h.assistant(plan.message)
  h.user('可以开始了')
  assert.equal((await h.call('align_start')).ok,false)
  assert.equal((await h.call('edit',edit)).kind,'deny')
})

test('后续把本会话约束提升为长期约束，原会话与新会话各只见一份',async()=>{
  const h = harness()
  h.user('只在本地保存')
  await h.call('align_read')
  assert.ok((await h.call('align_record',goal)).ok)
  h.user('这个项目以后都只在本地保存。')
  assert.ok((await h.call('align_record',{...goal,project:true})).ok)
  for (const x of [h,harness(h.cwd,'other')]) {
    const result = await x.call('align_read')
    assert.equal(result.message.split('只在本地保存').length,2)
    assert.match(result.message,/项目 keep/)
  }
})

async function proposal() {
  const h = harness()
  h.user('请规划。'+shown)
  await h.call('align_read')
  assert.ok((await h.call('align_record',item)).ok)
  assert.ok((await h.call('align_plan',{steps:[step]})).ok)
  return h
}

test('受限编辑核对方案和最新用户轮次，重启不重放已消费许可',async()=>{
  const h = await proposal()
  h.assistant(shown)
  h.user('可以')
  assert.equal((await h.call('edit',edit)).kind,'downstream')
  const restart = harness(h.cwd)
  restart.events.push(...h.events)
  assert.equal((await restart.call('edit',edit)).kind,'deny')
})

test('旧批准不能覆盖新的范围、验收、手改或未展示的计划',async()=>{
  for(const change of ['scope','check','manual','hidden']) {
    const h = await proposal()
    h.assistant(change==='hidden' ? title+'。读回检查。现在开始吗？' : shown)
    h.user('可以')
    if (change==='manual') {
      const parent = join(h.cwd,'.dsh-align','sessions')
      appendFileSync(join(parent,readdirSync(parent)[0],'plan.md'),'手改')
    } else if (change!=='hidden') {
      assert.ok((await h.call('align_plan',{steps:[{...step,[change]:'changed'}]})).ok)
    }
    assert.equal((await h.call('edit',edit)).kind,'deny',change)
  }
})

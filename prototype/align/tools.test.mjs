import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, readdirSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from './dist/index.js'

function harness(cwd=mkdtempSync(join(tmpdir(),'align-dsh-')),id='alpha',parentSession) {
  const tools = new Map(), hooks = new Map(), events = [], prompts = new Map()
  const ctx = {effect:fn=>fn(),inject:(_,fn)=>fn(ctx),on:(name,fn)=>hooks.set(name,fn),
    get:key=>({tools:{register:d=>tools.set(d.name,d)},systemPrompt:{section:p=>prompts.set(p.name,p)}})[key]}
  const agent = {ctx,session:{header:{cwd,id,parentSession},snapshotEvents:()=>events}}
  apply(ctx,{})
  hooks.get('agent/created')({agent})
  const call = async(name,args={})=>{
    const exec = {agent,name,arguments:args}
    return hooks.get('tools/pre-execute')(exec,()=>name==='edit' ? {kind:'downstream'} : tools.get(name).execute(args,exec))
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

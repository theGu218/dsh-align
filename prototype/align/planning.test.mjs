import test from 'node:test'
import assert from 'node:assert/strict'
import { addItem, schedule, contract } from './dist/planning.js'

const item = {id:'keep', kind:'要求', text:'仅在本地保存', priority:'核心', reason:'避免外传', seq:1}
const idea = {...item, id:'idea', kind:'设想', text:'以后可以同步'}
const step = {id:'save', title:'保存结果', needs:['keep'], scope:'store.ts', check:'断网仍可读回'}
const extra = {...step,id:'probe',title:'验证断网',risk:true}

test('同一要求去重，冲突同时指出新旧内容，明确替代后保留来源',()=>{
  const items = [item]
  const change = {...item,text:'改成云同步',seq:2}
  assert.deepEqual(addItem(items,{...item,id:'other',seq:2}),items)
  assert.throws(()=>addItem(items,change),/仅在本地保存.*改成云同步/)
  assert.deepEqual(items,[item])
  assert.throws(()=>addItem(items,{...change,seq:1},true),/更新/)
  const [next] = addItem(items,change,true)
  assert.equal(next.text,change.text)
  assert.match(next.replaces,/仅在本地保存/)
})

test('漏掉核心、引用建议或未来设想、依赖缺失和环都要指出',()=>{
  assert.throws(()=>schedule([item,{...item,id:'run',text:'过夜'}],[step]),/run/)
  for(const kind of ['建议','设想','待确认','背景']) {
    assert.throws(()=>schedule([item,{...idea,kind}],[{...step,needs:['keep','idea']}]),/idea/)
  }
  assert.throws(()=>schedule([item],[{...step,after:['lost']}]),/lost/)
  assert.throws(()=>schedule([item],[{...step,after:['probe']},{...extra,after:['save']}]),/循环/)
  assert.throws(()=>schedule([item],[step,step]),/重复/)
  assert.throws(()=>schedule([item],[{...step,check:' '}]),/check/)
})

test('依赖优先，再按指定顺序、前提风险、重要性和返工代价排序，不加权',()=>{
  const opt = {...item,id:'opt',priority:'可选',text:'可选图表'}
  const steps = [step,extra,{...step,id:'expensive',costly:true},{...step,id:'chart',needs:['opt'],first:true}]
  const order = rows => schedule([item,opt],rows).map(s=>s.id)
  assert.deepEqual(order(steps),['chart','probe','expensive','save'])
  assert.deepEqual(order([{...step,needs:['opt']},{...extra,after:['save']},steps[2]]),['expensive','save','probe'])
})

test('底线、目标、范围或验收改变即作废，重排和补充理由不改变授权基线',()=>{
  const baseline = contract([item],[step,extra])
  assert.equal(contract([{...item,reason:'补充理由'},idea],[extra,{...step,after:['probe']}]),baseline)
  for (const kind of ['约束','目标','要求','决定']) {
    assert.notEqual(contract([{...item,kind,text:'新内容'}],[step,extra]),baseline)
  }
  for (const field of ['scope','check','needs']) {
    assert.notEqual(contract([item],[{...step,[field]:field==='needs'?['other']:'不同'},extra]),baseline)
  }
})

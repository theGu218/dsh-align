import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

// 从实际安装位置按包名导入，防止本地 dist 或根包碰巧掩盖漏装文件。
const npmCli=process.env.npm_execpath
if (!npmCli) throw Error('请用 npm run test:pack')
const profile=mkdtempSync(join(tmpdir(),'dsh-align-pack-'))
function npm(cwd,...args) {
  return execFileSync(process.execPath,[npmCli,...args],{cwd,encoding:'utf8',windowsHide:true})
}
const [archive]=JSON.parse(npm(process.cwd(),'pack','--json','--ignore-scripts','--pack-destination',profile))
assert.equal(archive.name,'@thegu218/dsh-align')
assert.equal(archive.version,JSON.parse(readFileSync('package.json','utf8')).version)
const expected=['package.json','LICENSE','README.md','cordis.patch.yml','locale/zh.json','locale/en.json','icon.svg',
  ...['index','tools','planning','memory','execution','workspace'].map(n=>'dist/align/'+n+'.js')]
assert.deepEqual(archive.files.map(f=>f.path).sort(),expected.sort())
const tar=join(profile,archive.filename)
writeFileSync(join(profile,'package.json'),JSON.stringify({private:true,type:'module'}))
npm(profile,'install','--offline','--ignore-scripts','--no-audit','--no-fund',tar)
const dir=join(profile,'node_modules',archive.name)
const read=f=>readFileSync(join(dir,f),'utf8')
const manifest=JSON.parse(read('package.json'))
assert.notEqual(manifest.private,true)
assert.equal(manifest.publishConfig.access,'public')
assert.ok(manifest.keywords.includes('dsh-plugin'))
assert.equal(manifest.repository.url,'git+https://github.com/theGu218/dsh-align.git')
assert.equal(manifest.main,manifest.exports['.'])
assert.equal(manifest.main,'./dist/align/index.js')
assert.ok(read('README.md').includes('@thegu218/dsh-align@'+archive.version))
assert.equal(manifest.dsh.bundle.patch,'./cordis.patch.yml')
assert.ok(read('cordis.patch.yml').includes("name: '@thegu218/dsh-align'"))
assert.ok(JSON.parse(read('locale/zh.json')).meta.title.includes('Align'))
assert.ok(JSON.parse(read('locale/en.json')).meta.title.includes('Align'))
assert.ok(read('icon.svg').includes('<svg'))
const script=join(profile,'probe.mjs')
writeFileSync(script,[
  "import assert from 'node:assert/strict'",
  "import { apply, name } from '@thegu218/dsh-align'",
  "assert.equal(name,'dsh-align')",
  "const hooks=new Map(), tools=new Map(), sections=new Map()",
  "const ctx={on:(n,f)=>hooks.set(n,f),effect:f=>f(),inject:(_,f)=>f(ctx),get:n=>({tools:{register:d=>tools.set(d.name,d)},systemPrompt:{section:d=>sections.set(d.name,d)}})[n]}",
  "apply(ctx,{})",
  "const agent={ctx,session:{header:{cwd:process.cwd(),id:'pack'},snapshotEvents:()=>[]}}",
  "hooks.get('agent/created')({agent})",
  "assert.deepEqual([...tools.keys()].sort(),['align_check','align_plan','align_read','align_record','align_start'])",
  "assert.match(sections.get('align-dialogue').text,/复述/)",
  "assert.equal((await tools.get('align_read').execute({},{agent})).message,'暂无记录')",
  "assert.equal(hooks.get('tools/pre-execute')({agent,name:'pwsh'},()=>{}).kind,'deny')"
].join('\n'))
execFileSync(process.execPath,[script],{cwd:profile,windowsHide:true})
console.log('临时安装和入口检查通过',archive.name,archive.version)
console.log('sha256',createHash('sha256').update(readFileSync(tar)).digest('hex'))
console.log('tarball',tar)

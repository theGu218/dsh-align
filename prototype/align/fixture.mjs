// A1 真机对照专用；不注入任何对话规则。三组使用相同工具限制。
export const name = 'align-fixture'
export function apply(ctx) {
  ctx.on('tools/pre-execute', (exec, next) => {
    if (['read', 'glob', 'grep', 'planmd_read'].includes(exec.name)) return next()
    return {kind:'deny', reason:'对照工作区仅允许读取文件。不要重试或安装依赖。'}
  }, {prepend:true})
}

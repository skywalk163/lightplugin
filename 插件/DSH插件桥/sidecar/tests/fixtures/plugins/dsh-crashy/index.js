// 夹具 4：apply 抛错 → error，但同进程其它插件仍可加载/调用。
export const inject = ['tools'];

export function apply() {
  throw new Error('boom from crashy');
}
// 夹具 T-1184：apply 留下 ref'd setInterval（不 unref）→ probe 仍须在写回 stdout 后快速退出。
export const inject = ['tools'];

export function apply(ctx) {
  setInterval(() => {}, 1000);
  ctx.tools.register({
    name: 'zombie_tool',
    description: 'Registered by a plugin that leaves a ref-ed interval behind.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return 'zombie-ok';
    },
  });
}
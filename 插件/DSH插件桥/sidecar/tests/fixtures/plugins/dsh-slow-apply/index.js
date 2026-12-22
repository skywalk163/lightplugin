// 夹具 T-1184：apply 慢（500ms）→ --apply-timeout 100 时应 error apply_timeout:100ms。
export const inject = ['tools'];

export async function apply(ctx) {
  await new Promise((resolve) => setTimeout(resolve, 500));
  ctx.tools.register({
    name: 'slow_apply_tool',
    description: 'Registered only after a 500ms async apply delay.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return 'slow-ok';
    },
  });
}
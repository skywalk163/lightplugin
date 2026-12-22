// 夹具 6：回显 apply(ctx, config) 与 ctx.config 收到的配置。
export const inject = ['tools'];

export function apply(ctx, config) {
  ctx.tools.register({
    name: 'show_config',
    description: 'Return the config received by apply and exposed on ctx.config.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return JSON.stringify({ applyConfig: config, ctxConfig: ctx.config });
    },
  });
}
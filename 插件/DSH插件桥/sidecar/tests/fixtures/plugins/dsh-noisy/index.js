// 夹具 2：apply 与 execute 里都 console.log，验证 stdout 仍是干净 JSON（probe）与 JSON-RPC（serve）。
export const inject = ['tools'];

export function apply(ctx) {
  console.log('noisy plugin apply console.log');
  console.info('noisy plugin apply console.info');
  console.debug('noisy plugin apply console.debug');
  ctx.tools.register({
    name: 'noisy_echo',
    description: 'Echo a message while writing noise via console.log.',
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string' },
      },
      required: ['message'],
    },
    execute(args) {
      console.log('noisy tool execute console.log');
      return 'echo:' + String(args && args.message);
    },
  });
}
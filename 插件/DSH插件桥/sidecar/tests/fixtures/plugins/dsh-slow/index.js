// 夹具 10：def.timeoutMs 有限正数 → 超时触发 abort 并返回 isError。
export const inject = ['tools'];

export function apply(ctx) {
  ctx.tools.register({
    name: 'slow_tool',
    description: 'Tool that exceeds its timeoutMs.',
    parameters: { type: 'object', properties: {} },
    timeoutMs: 40,
    execute(args, exec) {
      return new Promise((resolve) => {
        const timer = setTimeout(() => resolve('late'), 500);
        if (exec && exec.signal) {
          exec.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve('aborted');
            },
            { once: true }
          );
        }
      });
    },
  });
}
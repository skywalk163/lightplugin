// 夹具 7：验证 ctx.effect 清理（逆序、异常只打 stderr）、ctx.on/emit、ctx.provide/get。
export const inject = ['tools'];

export function apply(ctx) {
  ctx.provide('greeter', { greet: (who) => `hello ${who}` });

  ctx.effect(() => {
    console.error('[effect] setup-1');
    return () => {
      console.error('[effect] cleanup-1');
    };
  });
  ctx.effect(() => {
    console.error('[effect] setup-2');
    return () => {
      console.error('[effect] cleanup-2');
    };
  });
  ctx.effect(() => {
    console.error('[effect] setup-3');
    return () => {
      console.error('[effect] cleanup-3-boom');
      throw new Error('cleanup boom');
    };
  });
  ctx.effect(() => {
    console.error('[effect] setup-4');
    return () => {
      console.error('[effect] cleanup-4');
    };
  });

  const off = ctx.on('ping-event', (value) => {
    console.error('[effect] ping-event ' + value);
  });
  ctx.emit('ping-event', 'hello');
  off();
  ctx.emit('ping-event', 'after-off');

  ctx.tools.register({
    name: 'greeter_hello',
    description: 'Greet someone using the greeter service provided by this plugin.',
    parameters: {
      type: 'object',
      properties: { who: { type: 'string' } },
      required: ['who'],
    },
    execute(args) {
      const greeter = ctx.get('greeter');
      return greeter.greet(String(args.who));
    },
  });
}
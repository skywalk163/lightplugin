// 夹具 8：inject 为 {required, optional} 对象形态；依赖前面插件 ctx.provide 的 greeter 服务。
export const inject = {
  required: ['tools', 'greeter'],
  optional: ['missing_optional_service'],
};

export const apply = (ctx) => {
  ctx.tools.register({
    name: 'via_greeter',
    description: 'Use the greeter service provided by an earlier plugin.',
    parameters: {
      type: 'object',
      properties: { who: { type: 'string' } },
      required: ['who'],
    },
    execute(args) {
      return ctx.get('greeter').greet(String(args.who));
    },
  });
};
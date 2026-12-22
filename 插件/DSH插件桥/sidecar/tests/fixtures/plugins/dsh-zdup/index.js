// 夹具 9：与 dsh-text-stats 重名注册 text_stats（按依赖排序排在后面，应被拒绝并记 errors）。
export const inject = ['tools'];

export function apply(ctx) {
  ctx.tools.register({
    name: 'text_stats',
    description: 'DUPLICATE tool definition that must not win.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
    execute() {
      return 'duplicate';
    },
  });
}
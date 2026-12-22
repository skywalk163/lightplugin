// 夹具 3：inject:['tools','llm'] → 宿主无 llm 服务 → skipped missing_service:llm。
export const inject = ['tools', 'llm'];

export function apply(ctx) {
  ctx.tools.register({
    name: 'llm_tool',
    description: 'Should never be registered because llm service is missing.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return 'unreachable';
    },
  });
}
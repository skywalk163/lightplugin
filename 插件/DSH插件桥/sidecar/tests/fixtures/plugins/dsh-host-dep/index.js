// 夹具 T-1184：依赖宿主共享包 @deepseek-ai/fake-host（pnpm 严格布局下不在插件自己的依赖链里）。
import { hostValue } from '@deepseek-ai/fake-host';

export const inject = ['tools'];

export function apply(ctx) {
  ctx.tools.register({
    name: 'host_value',
    description: 'Return the hostValue exported by the host-provided module.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return `host:${hostValue}`;
    },
  });
}
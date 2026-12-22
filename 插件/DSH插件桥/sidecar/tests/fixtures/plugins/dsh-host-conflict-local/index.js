// 夹具 T-1184：插件本地 node_modules 里有同名包 → 必须优先本地（FROM-LOCAL），不得被 host root 覆盖。
import { hostValue } from '@deepseek-ai/fake-host';

export const inject = ['tools'];

export function apply(ctx) {
  ctx.tools.register({
    name: 'host_conflict_value',
    description: 'Return the hostValue resolved from the plugin-local dependency.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return `host:${hostValue}`;
    },
  });
}
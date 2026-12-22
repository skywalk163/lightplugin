// 夹具 5：入口 import { defineTool } from '@deepseek-ai/dsh-tools'，测试使用 {default:{apply}} 形态。
// 包内依赖解析：测试把夹具拷进临时 profile 的 node_modules/dsh-define-tool/ 并把 stub 放进
// 同一临时 profile 的 node_modules/@deepseek-ai/dsh-tools/，Node 沿路径向上解析即可找到。
import { defineTool } from '@deepseek-ai/dsh-tools';

export default {
  inject: ['tools'],
  apply(ctx) {
    ctx.tools.register(
      defineTool({
        name: 'define_echo',
        description: 'Echo a value using the stubbed defineTool helper.',
        parameters: {
          type: 'object',
          properties: {
            value: { type: 'string' },
          },
          required: ['value'],
          additionalProperties: false,
        },
        output: {
          schema: { type: 'string' },
          render(args, value) {
            return [{ type: 'text', text: String(value) }];
          },
        },
        execute(args) {
          return 'defined:' + String(args.value);
        },
      })
    );
  },
};
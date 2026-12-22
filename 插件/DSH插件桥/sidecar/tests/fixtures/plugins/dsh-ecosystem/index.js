// 夹具 T-1184：模拟真实 dsh 生态插件形态 —— import 宿主内置包 + inject 多个宿主服务 + apply 里有副作用式注册。
import { hostValue } from '@deepseek-ai/fake-host';

export const inject = ['tools', 'credentials', 'commands', 'llm'];

export function apply(ctx) {
  ctx.llm.registerProvider({ name: 'ecosystem-mock-provider' });
  ctx.commands.register({
    name: 'ecosystem_cmd',
    description: 'stub command registered by dsh-ecosystem fixture',
    execute: () => ({ ok: true }),
  });

  ctx.tools.register({
    name: 'cred_echo',
    description: 'Echo the DEMO credential and the given text.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
    execute(args) {
      if (!args || typeof args.text !== 'string' || args.text.trim() === '') {
        throw new Error('text must be a non-empty string');
      }
      const cred = ctx.credentials.get('DEMO');
      return `cred=${cred ?? ''}; text=${args.text}`;
    },
  });

  ctx.tools.register({
    name: 'ecosystem_echo',
    description: 'Echo the host module value, DEMO credential and the given text.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    },
    execute(args) {
      if (!args || typeof args.text !== 'string' || args.text.trim() === '') {
        throw new Error('text must be a non-empty string');
      }
      const cred = ctx.credentials.get('DEMO');
      return `host=${hostValue}; cred=${cred ?? ''}; text=${args.text}`;
    },
  });
}
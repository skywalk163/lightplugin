// 夹具 1：形状对齐真实 defineTool 返回值 —— inject:['tools'] + text_stats 工具。
// 口径：chars = text.length；words = 非空按空白切分后的词数；tokens = Math.ceil(chars / charsPerToken)，默认 4。
export const name = 'dsh-text-stats';
export const inject = ['tools'];

export function apply(ctx) {
  ctx.logger.debug('dsh-text-stats apply');
  ctx.tools.register({
    name: 'text_stats',
    description: 'Compute character, word and token statistics for a text.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Input text; must be non-empty.' },
        charsPerToken: {
          type: 'number',
          description: 'Characters per token; must be a positive finite number. Default 4.',
        },
      },
      required: ['text'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render(args, value) {
        const stats = JSON.parse(value);
        return [
          {
            type: 'text',
            text: `chars=${stats.chars}; words=${stats.words}; tokens=${stats.tokens}`,
          },
        ];
      },
    },
    execute(args) {
      if (!args || typeof args.text !== 'string' || args.text.length === 0) {
        throw new Error('text must be a non-empty string');
      }
      let charsPerToken = 4;
      if (args.charsPerToken !== undefined) {
        if (
          typeof args.charsPerToken !== 'number' ||
          !Number.isFinite(args.charsPerToken) ||
          args.charsPerToken <= 0
        ) {
          throw new Error('charsPerToken must be a positive finite number');
        }
        charsPerToken = args.charsPerToken;
      }
      const chars = args.text.length;
      const trimmed = args.text.trim();
      const words = trimmed.length > 0 ? trimmed.split(/\s+/).length : 0;
      const tokens = Math.ceil(chars / charsPerToken);
      return JSON.stringify({ chars, words, tokens });
    },
  });
}
// 夹具 T-1184：inject 未知宿主服务 → auto-stub 用通用容错 Proxy 撑住嵌套访问并注册工具。
export const inject = ['tools', 'webServer', 'sessions'];

export function apply(ctx) {
  const route = ctx.webServer.route({ path: '/stub', method: 'GET' });
  const session = ctx.sessions.create({ title: 'demo' });
  session.on('message', () => {});
  route.use(() => {});
  ctx.tools.register({
    name: 'stub_ok',
    description: 'Return ok after touching unknown stub services through nested calls.',
    parameters: { type: 'object', properties: {} },
    execute() {
      return 'stub-ok';
    },
  });
}
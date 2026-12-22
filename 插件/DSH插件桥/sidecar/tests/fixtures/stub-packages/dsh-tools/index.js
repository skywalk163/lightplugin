// 本地 stub：对齐上游 defineTool 的返回形状（纯对象，parameters 是 JSON Schema）。
export function defineTool(def) {
  if (!def || typeof def !== 'object') throw new TypeError('defineTool expects an object');
  if (typeof def.name !== 'string' || def.name.length === 0) throw new TypeError('defineTool requires name');
  if (typeof def.execute !== 'function') throw new TypeError('defineTool requires execute');
  return { ...def, __definedBy: 'dsh-tools-stub' };
}

export default { defineTool };
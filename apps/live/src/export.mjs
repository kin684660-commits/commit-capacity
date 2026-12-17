// Users often open results in a spreadsheet. Excel may evaluate untrusted
// text that starts with a formula marker even inside a quoted CSV field.
export function cell(value) {
  let s = String(value ?? '');
  if (typeof value === 'string' && /^[\s\u0000-\u001f]*[=+\-@＝＋－＠]/u.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}
export function resultsCSV(o) {
  if (o.status !== 'settled') throw Error('请在结算后导出交付内容。');
  const market = o.quote.order.service === 'market';
  const rows = [
    [
      '预约号',
      '调用序号',
      '查询',
      '交付方',
      '验收',
      '响应毫秒',
      '执行费 (tCOM)',
      ...(market
        ? ['开盘时间 UTC', '开盘价', '最高价', '最低价', '收盘价', '小时振幅 (%)', '来源']
        : ['条目编号', '标题', '年份', '来源']),
    ],
  ];
  for (const r of o.results) {
    const a = o.attempts.find(
      (x) => x.job.index === r.index && x.job.role === r.role && x.replyHash === r.responseHash
    );
    const common = [o.id, r.index + 1, r.query, r.role, r.reason, a?.elapsed ?? ''];
    const unit = r.accepted ? (o.quote.amounts.unitPrice / 1e6).toFixed(3) : '0.000';
    if (!r.accepted) {
      rows.push([...common, unit, ...Array(market ? 7 : 4).fill('')]);
      continue;
    }
    if (!a?.reply) throw Error('没有找到与验收对应的交付正文。');
    const output = market
      ? a.reply.evidence.map(([at, open, high, low, close]) => [
          new Date(at).toISOString(),
          open,
          high,
          low,
          close,
          (((high - low) / open) * 100).toFixed(5),
          a.reply.url,
        ])
      : a.reply.output.results.map((x) => [x.key, x.title, x.year, x.url]);
    // The fee is charged once per call, never once per result row.
    output.forEach((entry, i) => rows.push([...common, i === 0 ? unit : '', ...entry]));
  }
  return '\uFEFF' + rows.map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}

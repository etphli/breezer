export function summary(rows) {
  let md = ''
  for (const key of new Set(rows.map((r) => r.driver + ' ' + r.model))) {
    const group = rows.filter((r) => r.driver + ' ' + r.model === key)
    md +=
      '## ' +
      key +
      '\n\n|Adapter|Task|Passed|Rate|Calls|Tokens|USD|Seconds|Snapshots|Result bytes|\n|---|---|---|---|---|---|---|---|---|---|\n'
    for (const name of new Set(group.map((r) => r.adapter))) {
      const set = group.filter((r) => r.adapter === name)
      for (const task of ['All', ...new Set(set.map((r) => r.task))]) {
        const sample = set.filter((r) => task === 'All' || r.task === task),
          n = sample.length,
          ok = sample.filter((r) => r.success).length
        const stats = ['calls', 'tokens', 'cost', 'seconds', 'snapshots', 'bytes'].map((k) => {
          const v = sample
              .map((r) => r[k])
              .filter(Number.isFinite)
              .sort((a, b) => a - b),
            l = v.length
          const fmt = (x) => x.toFixed(k === 'cost' ? 4 : 1)
          return l
            ? fmt((v[Math.floor((l - 1) / 2)] + v[Math.floor(l / 2)]) / 2) +
                ' / ' +
                fmt(v.reduce((a, b) => a + b) / l)
            : '—'
        })
        md +=
          '|' + [name, task, ok + '/' + n, Math.round((ok / n) * 100) + '%', ...stats].join('|') + '|\n'
      }
    }
    md += '\nMedian / mean for each numeric metric.\n\n'
  }
  return md
}

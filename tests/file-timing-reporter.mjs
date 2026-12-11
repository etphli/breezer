// Node emits a summary from each isolated test process, including setup time.
// Scripts with top-level assertions instead emit one result named for the file.
export default async function* (events) {
  for await (const { type, data } of events) {
    if (type === 'test:summary') yield JSON.stringify(data) + '\n';
    else if (['test:pass', 'test:fail'].includes(type) && /^tests\/.*\.mjs$/.test(data.name)) {
      yield JSON.stringify({ file: data.file || data.name, duration_ms: data.details.duration_ms, success: type === 'test:pass' }) + '\n';
    }
  }
}

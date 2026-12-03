const operations = {
  add: (a, b) => a + b,
  subtract: (a, b) => a - b,
  multiply: (a, b) => a * b,
  divide: (a, b) => a / b,
  power: (a, b) => a ** b,
};
const utilities = [
  {
    name: 'calculate', description: 'Compute arithmetic on two numbers in the supplied order.',
    properties: { operation: { type: 'string', enum: Object.keys(operations) }, left: { type: 'number' }, right: { type: 'number' } },
  },
  {
    name: 'current_time', description: 'Get the current date and time in an IANA time zone such as Australia/Sydney or UTC.',
    properties: { timeZone: { type: 'string', maxLength: 80 } },
  },
];
export const utilityTools = utilities.map(({ properties, ...tool }) => ({
  ...tool, inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
}));

export function runUtilityTool(name, args) {
  if (name === 'calculate') {
    const result = operations[args.operation](args.left, args.right);
    if (!Number.isFinite(result)) throw new Error('The calculation has no finite real result.');
    return { result };
  }
  if (name !== 'current_time') throw new Error('Unknown utility.');
  const now = new Date();
  const format = new Intl.DateTimeFormat('en-GB', {
    timeZone: args.timeZone, dateStyle: 'full', timeStyle: 'long',
  });
  return { utc: now.toISOString(), timeZone: format.resolvedOptions().timeZone, local: format.format(now) };
}

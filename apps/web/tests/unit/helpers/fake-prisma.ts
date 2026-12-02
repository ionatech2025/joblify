// An in-memory stand-in for one Prisma model's findMany, count and groupBy, so a test can
// assert which rows a query returns instead of the shape of the `where` it built.
// It understands only the operators the tests need and throws on anything else,
// and it follows Postgres for NULL: a comparison with NULL is never true, and a
// descending sort puts NULL first unless `nulls` says otherwise.

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;
type Direction = 'asc' | 'desc';
type OrderBy = Record<string, Direction | { sort: Direction; nulls?: 'first' | 'last' }>;

const SCALAR_OPS = new Set([
  'equals',
  'not',
  'contains',
  'mode',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'notIn',
]);

const plain = (v: unknown) => (v instanceof Date ? v.getTime() : v) as number | string;

function compareScalar(value: unknown, op: string, arg: unknown, insensitive: boolean): boolean {
  const x = plain(value);
  const a = plain(arg);
  switch (op) {
    case 'equals':
      return x === a;
    case 'not':
      return x !== a;
    case 'contains':
      return insensitive
        ? String(x).toLowerCase().includes(String(a).toLowerCase())
        : String(x).includes(String(a));
    case 'gt':
      return x > a;
    case 'gte':
      return x >= a;
    case 'lt':
      return x < a;
    case 'lte':
      return x <= a;
    case 'in':
      return (arg as unknown[]).map(plain).includes(x);
    case 'notIn':
      return !(arg as unknown[]).map(plain).includes(x);
    default:
      throw new Error(`fake-prisma: unsupported operator ${op}`);
  }
}

export function matches(row: unknown, where: Where): boolean {
  if (row == null || typeof row !== 'object') return false;
  const r = row as Row;
  return Object.entries(where).every(([key, cond]) => {
    if (cond === undefined) return true;
    if (key === 'AND') return (cond as Where[]).every((w) => matches(r, w));
    if (key === 'OR') return (cond as Where[]).some((w) => matches(r, w));
    const value = r[key];
    if (cond === null) return value == null;
    if (typeof cond !== 'object' || cond instanceof Date) {
      return value != null && plain(value) === plain(cond);
    }
    const c = cond as Where;
    if ('none' in c)
      return !((value ?? []) as unknown[]).some((item) => matches(item, c.none as Where));
    if (!Object.keys(c).some((k) => SCALAR_OPS.has(k))) return matches(value, c);
    if (value == null) return false;
    return Object.entries(c).every(
      ([op, arg]) => op === 'mode' || compareScalar(value, op, arg, c.mode === 'insensitive'),
    );
  });
}

function compareRows(a: Row, b: Row, orderBy: OrderBy[]): number {
  for (const order of orderBy) {
    for (const [field, spec] of Object.entries(order)) {
      const { sort, nulls } = typeof spec === 'string' ? { sort: spec, nulls: undefined } : spec;
      const x = a[field] == null ? null : plain(a[field]);
      const y = b[field] == null ? null : plain(b[field]);
      if (x === null && y === null) continue;
      if (x === null || y === null) {
        const nullFirst = (nulls ?? (sort === 'desc' ? 'first' : 'last')) === 'first';
        return (x === null) === nullFirst ? -1 : 1;
      }
      if (x !== y) return (x < y ? -1 : 1) * (sort === 'desc' ? -1 : 1);
    }
  }
  return 0;
}

export function fakeModel<T extends Row>(rows: T[]) {
  const select = (where: Where = {}) => rows.filter((r) => matches(r, where));
  return {
    findMany: async (
      args: { where?: Where; orderBy?: OrderBy | OrderBy[]; skip?: number; take?: number } = {},
    ): Promise<T[]> => {
      const { where, orderBy, skip = 0, take } = args;
      const order = orderBy == null ? [] : Array.isArray(orderBy) ? orderBy : [orderBy];
      const sorted = select(where).sort((a, b) => compareRows(a, b, order));
      return sorted.slice(skip, take == null ? undefined : skip + take);
    },
    count: async (args: { where?: Where } = {}): Promise<number> => select(args.where).length,
    groupBy: async (args: { by: string[]; where?: Where; _count: { _all: true } }) => {
      const groups = new Map<string, Row & { _count: { _all: number } }>();
      for (const row of select(args.where)) {
        const key = JSON.stringify(args.by.map((f) => row[f]));
        const group = groups.get(key) ?? {
          ...Object.fromEntries(args.by.map((f) => [f, row[f]])),
          _count: { _all: 0 },
        };
        group._count._all += 1;
        groups.set(key, group);
      }
      return [...groups.values()];
    },
    // Writes land on the rows handed in, so a test reads the end state from them.
    updateManyAndReturn: async (args: { where?: Where; data: Partial<T> }): Promise<T[]> => {
      const hit = select(args.where);
      for (const row of hit) Object.assign(row, args.data);
      return hit;
    },
  };
}

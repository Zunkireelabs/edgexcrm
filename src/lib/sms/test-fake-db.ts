// Test helper: in-memory tables that honour the filters, so "conditional update" means what it does in the database.
type Row = Record<string, unknown>;

export function fakeTables(tables: Record<string, Row[]>) {
  const rpcCalls: { fn: string; args: Row }[] = [];
  const same = (a: unknown, b: unknown) => a === b || (typeof a === "string" && typeof b === "string" && /^\d{4}-/.test(a) && Date.parse(a) === Date.parse(b));

  function from(table: string) {
    const filters: ((r: Row) => boolean)[] = [];
    let patch: Row | null = null;
    const run = () => {
      const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (patch) rows.forEach((r) => Object.assign(r, patch));
      return rows.map((r) => ({ ...r }));
    };
    const add = (f: (r: Row) => boolean) => (filters.push(f), query);
    const query = {
      select: () => query,
      order: () => query,
      update: (p: Row) => ((patch = p), query),
      eq: (col: string, v: unknown) => add((r) => same(r[col], v)),
      neq: (col: string, v: unknown) => add((r) => r[col] !== v),
      is: (col: string, v: unknown) => add((r) => (r[col] ?? null) === v),
      in: (col: string, v: unknown[]) => add((r) => v.includes(r[col])),
      lte: (col: string, v: string) => add((r) => Date.parse(r[col] as string) <= Date.parse(v)),
      range: (a: number, b: number) => Promise.resolve({ data: run().slice(a, b + 1), error: null }),
      maybeSingle: () => Promise.resolve({ data: run()[0] ?? null, error: null }),
      single: () => Promise.resolve({ data: run()[0] ?? null, error: null }),
      then: (ok: (v: { data: Row[]; error: null }) => unknown) => Promise.resolve({ data: run(), error: null }).then(ok),
    };
    return query;
  }

  const rpc = (fn: string, args: Row) => {
    rpcCalls.push({ fn, args });
    return Promise.resolve({ data: { ok: true }, error: null });
  };

  return { db: { from, rpc }, tables, rpcCalls };
}

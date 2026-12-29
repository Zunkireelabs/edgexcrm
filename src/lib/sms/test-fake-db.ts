// Test helper: in-memory tables that honour the filters, so "conditional update" means what it does in the database.
type Row = Record<string, unknown>;

export function fakeTables(tables: Record<string, Row[]>) {
  const rpcCalls: { fn: string; args: Row }[] = [];
  const same = (a: unknown, b: unknown) => a === b || (typeof a === "string" && typeof b === "string" && /^\d{4}-/.test(a) && Date.parse(a) === Date.parse(b));

  /** Make reads or writes of a table come back with an error. */
  const failing = new Set<`${string}:${"read" | "write"}`>();
  const errorFor = (table: string, write: boolean) => (failing.has(`${table}:${write ? "write" : "read"}`) ? { message: "boom" } : null);

  function from(table: string) {
    const filters: ((r: Row) => boolean)[] = [];
    let patch: Row | null = null;
    const done = (pick: (rows: Row[]) => unknown) => {
      const error = errorFor(table, patch !== null);
      return Promise.resolve({ data: error ? null : pick(run()), error });
    };
    const run = () => {
      const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (patch && !errorFor(table, true)) rows.forEach((r) => Object.assign(r, patch));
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
      limit: () => query,
      range: (a: number, b: number) => done((rows) => rows.slice(a, b + 1)),
      maybeSingle: () => done((rows) => rows[0] ?? null),
      single: () => done((rows) => rows[0] ?? null),
      then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => done((rows) => rows).then(ok, fail),
    };
    return query;
  }

  const rpc = (fn: string, args: Row) => {
    rpcCalls.push({ fn, args });
    return Promise.resolve({ data: { ok: true }, error: null });
  };

  return { db: { from, rpc }, tables, rpcCalls, failing };
}

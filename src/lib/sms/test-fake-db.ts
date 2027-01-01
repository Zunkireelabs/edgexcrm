// Test helper: in-memory tables that honour the filters, so "conditional update" means what it does in the database.
// With an `sms_credit_accounts` table, reserve and settle behave like migrations 202/204: once per campaign id.
type Row = Record<string, unknown>;
type Op = "select" | "update" | "insert" | "delete";

export function fakeTables(tables: Record<string, Row[]>) {
  const rpcCalls: { fn: string; args: Row }[] = [];
  const same = (a: unknown, b: unknown) => a === b || (typeof a === "string" && typeof b === "string" && /^\d{4}-/.test(a) && Date.parse(a) === Date.parse(b));

  /** Make reads or writes of a table come back with an error. */
  const failing = new Set<`${string}:${"read" | "write"}`>();
  /** Finer control: return true to fail this one call. `what` is the rpc name for rpc calls. */
  const hooks: { fail?: (what: string, op: Op | "rpc", values?: Row) => boolean } = {};
  const errorFor = (table: string, op: Op, values?: Row) =>
    failing.has(`${table}:${op === "select" ? "read" : "write"}`) || hooks.fail?.(table, op, values) ? { message: "boom" } : null;

  function from(table: string) {
    const filters: ((r: Row) => boolean)[] = [];
    let op: Op = "select";
    let values: Row | undefined;
    let inserted: Row[] = [];
    let countOnly = false;
    let wantCount = false;
    const orders: [string, boolean][] = [];
    const rowsOf = () => (tables[table] ??= []);
    const run = () => {
      if (op === "insert") {
        rowsOf().push(...inserted.map((r) => ({ ...r })));
        return inserted;
      }
      const rows = rowsOf().filter((r) => filters.every((f) => f(r)));
      if (op === "update") rows.forEach((r) => Object.assign(r, values));
      if (op === "delete") tables[table] = rowsOf().filter((r) => !rows.includes(r));
      // Stable: rows that tie on every key keep the order they were added in.
      return rows
        .map((r) => ({ ...r }))
        .sort((a, b) => {
          for (const [col, ascending] of orders) {
            if (a[col] === b[col]) continue;
            return (String(a[col] ?? "") < String(b[col] ?? "") ? -1 : 1) * (ascending ? 1 : -1);
          }
          return 0;
        });
    };
    const done = (pick: (rows: Row[]) => unknown) => {
      const error = errorFor(table, op, values ?? inserted[0]);
      if (error) return Promise.resolve({ data: null, count: null, error });
      const rows = run();
      return Promise.resolve(countOnly ? { data: null, count: rows.length, error } : { data: pick(rows), count: wantCount ? rows.length : null, error });
    };
    const add = (f: (r: Row) => boolean) => (filters.push(f), query);
    // LIKE as Postgres reads it: % any run, _ any one character, \ escapes the next one.
    const like = (value: unknown, pattern: string) => {
      const source = pattern.replace(/\\(.)|(%)|(_)|([.*+?^${}()|[\]])/g, (_m, lit, any, one, special) =>
        lit !== undefined ? lit.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : any ? ".*" : one ? "." : `\\${special}`,
      );
      return new RegExp(`^${source}$`, "i").test(String(value ?? ""));
    };
    const test = (r: Row, col: string, operator: string, v: string): boolean => {
      if (operator === "not") {
        const [inner, ...rest] = v.split(".");
        return !test(r, col, inner, rest.join("."));
      }
      const value = r[col] ?? null;
      if (operator === "is") return value === null;
      if (operator === "in") return v.slice(1, -1).split(",").includes(String(value));
      if (value === null) return false;
      if (operator === "neq") return value !== v;
      // a quoted value is unescaped first, as the database side does
      if (operator === "ilike") return like(value, v.startsWith('"') ? v.slice(1, -1).replace(/\\(.)/g, "$1") : v);
      const diff = Date.parse(value as string) - Date.parse(v);
      return operator === "lte" ? diff <= 0 : diff < 0;
    };
    const query = {
      select: (_cols?: string, opts?: { head?: boolean; count?: string }) => ((countOnly = !!opts?.head), (wantCount = !!opts?.count), query),
      order: (col: string, opts?: { ascending?: boolean }) => (orders.push([col, opts?.ascending !== false]), query),
      limit: () => query,
      update: (p: Row) => ((op = "update"), (values = p), query),
      delete: () => ((op = "delete"), query),
      insert: (rows: Row | Row[]) => ((op = "insert"), (inserted = Array.isArray(rows) ? rows : [rows]), query),
      eq: (col: string, v: unknown) => add((r) => same(r[col], v)),
      neq: (col: string, v: unknown) => add((r) => r[col] !== v),
      is: (col: string, v: unknown) => add((r) => (r[col] ?? null) === v),
      in: (col: string, v: unknown[]) => add((r) => v.includes(r[col])),
      lte: (col: string, v: string) => add((r) => Date.parse(r[col] as string) <= Date.parse(v)),
      lt: (col: string, v: string) => add((r) => test(r, col, "lt", v)),
      gte: (col: string, v: string) => add((r) => Date.parse(r[col] as string) >= Date.parse(v)),
      not: (col: string, operator: string, v: unknown) => add((r) => !test(r, col, operator, v as string)),
      ilike: (col: string, pattern: string) => add((r) => like(r[col], pattern)),
      // "col.op.value,col.op.value"; a value with a comma in it is not understood.
      or: (spec: string, opts?: { referencedTable?: string }) =>
        add((r) =>
          spec.split(",").some((part) => {
            const [col, operator, ...v] = part.split(".");
            return test(r, opts?.referencedTable ? `${opts.referencedTable}.${col}` : col, operator, v.join("."));
          }),
        ),
      range: (a: number, b: number) => done((rows) => rows.slice(a, b + 1)),
      maybeSingle: () => done((rows) => rows[0] ?? null),
      single: () => done((rows) => rows[0] ?? null),
      then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => done((rows) => rows).then(ok, fail),
    };
    return query;
  }

  function credits(fn: string, args: Row): Row {
    const account = tables.sms_credit_accounts?.[0] as { balance: number; reserved: number } | undefined;
    if (!account) return { ok: true };
    const ledger = (tables.sms_credit_ledger ??= []);
    const reason = fn === "sms_credits_reserve" ? "reserve" : "settle";
    const replayed = ledger.some((l) => l.ref_id === args.p_ref_id && l.reason === reason);
    const entry = (delta: number) => ledger.push({ ref_type: "sms_blast", ref_id: args.p_ref_id, reason, delta });
    if (reason === "reserve") {
      const amount = args.p_amount as number;
      if (account.balance < amount) return { ok: false, balance: account.balance, shortfall: amount - account.balance };
      if (replayed) return { ok: true, replayed };
      entry(-amount);
      account.balance -= amount;
      account.reserved += amount;
    } else if (!replayed) {
      const diff = (args.p_reserved as number) - (args.p_actual as number);
      entry(diff);
      account.reserved -= args.p_reserved as number;
      account.balance += diff;
    }
    return { ok: true, replayed };
  }

  const rpc = (fn: string, args: Row) => {
    rpcCalls.push({ fn, args });
    if (hooks.fail?.(fn, "rpc", args)) return Promise.resolve({ data: null, error: { message: "boom" } });
    return Promise.resolve({ data: credits(fn, args), error: null });
  };

  return { db: { from, rpc }, tables, rpcCalls, failing, hooks };
}

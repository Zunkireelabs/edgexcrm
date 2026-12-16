// A small in-memory stand-in for the Supabase query builder, for unit tests that need real
// filter behaviour (eq / in / not-is-null / gte / lte / order / limit) without a database.
// Supports select, insert, update and delete; every call is recorded in `calls`.

type Row = Record<string, unknown>;

export interface FakeCall {
  table: string;
  op: "select" | "insert" | "update" | "delete";
  filters: [string, string, unknown][];
  payload?: unknown;
}

export function fakeSupabase(initial: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = Object.fromEntries(Object.entries(initial).map(([k, v]) => [k, v.map((r) => ({ ...r }))]));
  const calls: FakeCall[] = [];
  let nextId = 1;

  function builder(table: string) {
    const rows = () => (tables[table] ??= []);
    let op: FakeCall["op"] = "select";
    let payload: unknown;
    let returning = false;
    const filters: [string, string, unknown][] = [];
    const orders: { col: string; asc: boolean }[] = [];
    let limit: number | null = null;

    const matches = (r: Row) =>
      filters.every(([kind, col, v]) => {
        if (kind === "eq") return r[col] === v;
        if (kind === "in") return (v as unknown[]).includes(r[col]);
        if (kind === "isnull") return r[col] === null || r[col] === undefined;
        if (kind === "notnull") return r[col] !== null && r[col] !== undefined;
        if (kind === "gte") return String(r[col]) >= String(v);
        if (kind === "gt") return typeof v === "number" ? Number(r[col]) > v : String(r[col]) > String(v);
        if (kind === "lt") return String(r[col]) < String(v);
        if (kind === "lte") return String(r[col]) <= String(v);
        if (kind === "match") return new RegExp(v as string).test(String(r[col] ?? ""));
        if (kind === "or") {
          // "col.eq.val,meta->>key.eq.val" — equality terms only; "meta->>key" reads a key of a JSON column
          return (v as string).split(",").some((t) => {
            const [c, , ...rest] = t.split(".");
            const want = rest.join(".");
            const [base, key] = c.split("->>");
            const got = key ? (r[base] as Row | null | undefined)?.[key] : r[base];
            return String(got) === want;
          });
        }
        return true;
      });

    const run = (): { data: unknown; error: null } => {
      calls.push({ table, op, filters: [...filters], payload });
      if (op === "insert") {
        const list = (Array.isArray(payload) ? payload : [payload]) as Row[];
        const inserted = list.map((r) => ({ id: `fake-${nextId++}`, ...r }));
        rows().push(...inserted);
        return { data: returning ? inserted : null, error: null };
      }
      let hit = rows().filter(matches);
      if (op === "update") {
        hit.forEach((r) => Object.assign(r, payload as Row));
        return { data: returning ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      if (op === "delete") {
        tables[table] = rows().filter((r) => !matches(r));
        return { data: returning ? hit.map((r) => ({ ...r })) : null, error: null };
      }
      if (orders.length) {
        // later .order() calls break ties of earlier ones, like PostgREST
        hit = [...hit].sort((a, b) => {
          for (const { col, asc } of orders) {
            const x = String(a[col]), y = String(b[col]);
            if (x !== y) return (x < y ? -1 : 1) * (asc ? 1 : -1);
          }
          return 0;
        });
      }
      if (limit !== null) hit = hit.slice(0, limit);
      return { data: hit.map((r) => ({ ...r })), error: null };
    };

    const one = (strict: boolean) => {
      const res = run();
      const list = (res.data ?? []) as Row[];
      if (list.length === 0) return { data: null, error: strict ? { message: "no rows" } : null };
      return { data: list[0], error: null };
    };

    const q = {
      select() {
        if (op !== "select") returning = true;
        return q;
      },
      insert(p: unknown) {
        op = "insert";
        payload = p;
        return q;
      },
      update(p: unknown) {
        op = "update";
        payload = p;
        return q;
      },
      delete() {
        op = "delete";
        return q;
      },
      eq(col: string, v: unknown) {
        filters.push(["eq", col, v]);
        return q;
      },
      in(col: string, v: unknown[]) {
        filters.push(["in", col, v]);
        return q;
      },
      not(col: string, operator: string, v: unknown) {
        if (operator === "is" && v === null) filters.push(["notnull", col, null]);
        return q;
      },
      is(col: string, v: unknown) {
        if (v === null) filters.push(["isnull", col, null]);
        return q;
      },
      gte(col: string, v: unknown) {
        filters.push(["gte", col, v]);
        return q;
      },
      gt(col: string, v: unknown) {
        filters.push(["gt", col, v]);
        return q;
      },
      lt(col: string, v: unknown) {
        filters.push(["lt", col, v]);
        return q;
      },
      lte(col: string, v: unknown) {
        filters.push(["lte", col, v]);
        return q;
      },
      filter(col: string, operator: string, v: string) {
        if (operator === "match") filters.push(["match", col, v]);
        return q;
      },
      or(expr: string) {
        filters.push(["or", "", expr]);
        return q;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orders.push({ col, asc: opts?.ascending ?? true });
        return q;
      },
      limit(n: number) {
        limit = n;
        return q;
      },
      maybeSingle: () => Promise.resolve(one(false)),
      single: () => Promise.resolve(one(true)),
      then<T>(resolve: (v: { data: unknown; error: null }) => T, reject?: (e: unknown) => T) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    return q;
  }

  return {
    db: { from: (table: string) => builder(table) },
    tables,
    calls,
  };
}

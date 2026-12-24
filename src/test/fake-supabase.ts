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

export interface FakeOptions {
  /** Unique columns per table: inserting the same non-null values again answers Postgres' 23505. */
  unique?: Record<string, string[]>;
  /** Return a message to make this call fail, like a database that is down. */
  fail?: (call: FakeCall) => string | { code: string; message: string } | null | undefined;
  /** Give inserted rows a created_at of now, like the database's default. */
  stamp?: boolean;
}

/** Splits "a.eq.1,and(b.eq.2,c.is.null)" at the commas that are not inside brackets. */
function splitTerms(expr: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < expr.length; i++) {
    if (expr[i] === "(") depth++;
    else if (expr[i] === ")") depth--;
    else if (expr[i] === "," && depth === 0) {
      out.push(expr.slice(from, i));
      from = i + 1;
    }
  }
  out.push(expr.slice(from));
  return out;
}

/** The part of PostgREST's or() syntax this app uses: and()/or() groups, eq, in, is.null, not.is.null, and JSON paths. */
function matchesLogic(row: Row, op: "and" | "or", expr: string): boolean {
  const one = (term: string): boolean => {
    const group = /^(and|or)\((.*)\)$/.exec(term);
    if (group) return matchesLogic(row, group[1] as "and" | "or", group[2]);
    const m = /^(.+?)\.(eq|neq|in|is|not\.is|not\.in)\.(.*)$/.exec(term);
    if (!m) throw new Error(`fake-supabase: unsupported filter "${term}"`);
    const [, col, kind, val] = m;
    const got = col.split(/->>?/).reduce<unknown>((x, k) => (x as Row | null | undefined)?.[k], row);
    if (kind === "is") return got === null || got === undefined;
    if (kind === "not.is") return got !== null && got !== undefined;
    if (kind === "not.in") return got !== null && got !== undefined && !val.slice(1, -1).split(",").includes(String(got));
    if (kind === "neq") return got !== null && got !== undefined && String(got) !== val;
    if (kind === "in") return val.slice(1, -1).split(",").includes(String(got));
    return String(got) === val;
  };
  const terms = splitTerms(expr);
  return op === "and" ? terms.every(one) : terms.some(one);
}

export function fakeSupabase(initial: Record<string, Row[]> = {}, opts: FakeOptions = {}) {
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
    let offset = 0;
    let counting = false;

    // "meta->a->>b" reads a key inside a JSON column, like PostgREST.
    const read = (r: Row, col: string): unknown =>
      col.includes("->") ? col.split(/->>?/).reduce<unknown>((v, k) => (v as Row | null | undefined)?.[k], r) : r[col];
    const matches = (row: Row) =>
      filters.every(([kind, col, v]) => {
        const r = col.includes("->") ? ({ [col]: read(row, col) } as Row) : row;
        if (kind === "eq") return r[col] === v;
        if (kind === "in") return (v as unknown[]).includes(r[col]);
        if (kind === "isnull") return r[col] === null || r[col] === undefined;
        if (kind === "notnull") return r[col] !== null && r[col] !== undefined;
        if (kind === "gte") return String(r[col]) >= String(v);
        if (kind === "gt") return typeof v === "number" ? Number(r[col]) > v : String(r[col]) > String(v);
        if (kind === "lt") return typeof v === "number" ? Number(r[col]) < v : String(r[col]) < String(v);
        if (kind === "lte") return String(r[col]) <= String(v);
        if (kind === "neq") return r[col] !== null && r[col] !== undefined && r[col] !== v;
        if (kind === "like") return String(r[col] ?? "").startsWith(String(v).replace(/%$/, ""));
        if (kind === "notlike") return !String(r[col] ?? "").startsWith(String(v).replace(/%$/, ""));
        if (kind === "match") return new RegExp(v as string).test(String(r[col] ?? ""));
        if (kind === "or") return matchesLogic(row, "or", v as string);
        return true;
      });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const run = (): { data: unknown; error: any; count?: number } => {
      const call: FakeCall = { table, op, filters: [...filters], payload };
      calls.push(call);
      const failure = opts.fail?.(call);
      if (failure) return { data: null, error: typeof failure === "string" ? { message: failure } : failure };
      if (op === "insert") {
        const list = (Array.isArray(payload) ? payload : [payload]) as Row[];
        const cols = opts.unique?.[table];
        if (cols && list.some((r) => cols.every((c) => r[c] != null) && rows().some((x) => cols.every((c) => x[c] === r[c])))) {
          return { data: null, error: { code: "23505", message: "duplicate key value" } };
        }
        const inserted = list.map((r) => ({ id: `fake-${nextId++}`, ...(opts.stamp && { created_at: new Date().toISOString() }), ...r }));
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
      const count = counting ? hit.length : undefined; // `count: "exact"` counts before paging
      if (offset) hit = hit.slice(offset);
      if (limit !== null) hit = hit.slice(0, limit);
      return { data: hit.map((r) => ({ ...r })), error: null, count };
    };

    const one = (strict: boolean) => {
      const res = run();
      if (res.error) return { data: null, error: res.error };
      const list = (res.data ?? []) as Row[];
      if (list.length === 0) return { data: null, error: strict ? { message: "no rows" } : null };
      return { data: list[0], error: null };
    };

    const q = {
      select(_columns?: string, options?: { count?: string }) {
        if (options?.count) counting = true;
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
        if (operator === "like") filters.push(["notlike", col, v]);
        return q;
      },
      neq(col: string, v: unknown) {
        filters.push(["neq", col, v]);
        return q;
      },
      like(col: string, v: string) {
        filters.push(["like", col, v]);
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
      range(from: number, to: number) {
        offset = from;
        limit = to - from + 1;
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

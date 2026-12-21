// A stand-in for the parts of supabase-js that admin-orders uses, for tests only.
// It copies the three things Supabase's REST API does that matter when paging:
//  - one request never returns more than maxRows rows (the project's "Max rows"
//    setting, 1,000 by default), even when no limit was asked for;
//  - rows that tie on every sort key may come back in a different order from one
//    request to the next, as Postgres is free to do (here: every other request);
//  - a requested count covers every matching row, and a range that starts past the
//    end of a counted result is refused with HTTP 416.
// beforeRequest(n) runs just before request n reads the tables, so a test can change
// them mid-read. Past 1,000 requests it throws, so a paging loop that never ends
// fails its test instead of hanging it.
export function standInClient(tables, { maxRows = 1000, failOnRequest = 0, beforeRequest = null } = {}) {
  const ctx = { requests: 0, maxRows, failOnRequest, beforeRequest };
  return {
    requests: () => ctx.requests,
    from: (table) => new Query(tables[table] ?? [], ctx),
  };
}

class Query {
  constructor(rows, ctx) {
    this.rows = rows; this.ctx = ctx;
    this.filters = []; this.sorts = []; this.offset = 0; this.max = Infinity;
    this.count = null; this.one = false;
  }
  select(_columns, opts = {}) { this.count = opts.count ?? null; return this; }
  eq(c, v) { this.filters.push((r) => r[c] === v); return this; }
  neq(c, v) { this.filters.push((r) => r[c] !== v); return this; }
  in(c, vs) { this.filters.push((r) => vs.includes(r[c])); return this; }
  order(c, { ascending = true } = {}) { this.sorts.push([c, ascending]); return this; }
  limit(n) { this.max = n; return this; }
  range(from, to) { this.offset = from; this.max = to - from + 1; return this; }
  single() { this.one = true; return this; }
  then(resolve, reject) { return Promise.resolve().then(() => this.run()).then(resolve, reject); }

  run() {
    const n = ++this.ctx.requests;
    if (n > 1000) throw new Error("stand-in: over 1,000 requests, the paging never stopped");
    this.ctx.beforeRequest?.(n);
    if (n === this.ctx.failOnRequest) return { data: null, error: { message: `stand-in failure on request ${n}` }, count: null };
    let rows = this.rows.filter((r) => this.filters.every((f) => f(r)));
    if (n % 2 === 0) rows = rows.slice().reverse();   // ties come back the other way round
    rows = rows.slice().sort((a, b) => {
      for (const [c, asc] of this.sorts) {
        if (a[c] < b[c]) return asc ? -1 : 1;
        if (a[c] > b[c]) return asc ? 1 : -1;
      }
      return 0;
    });
    const total = rows.length;
    if (this.count && this.offset > total) {
      return { data: null, error: { code: "PGRST103", message: "Requested range not satisfiable" }, count: null, status: 416 };
    }
    const page = rows.slice(this.offset, this.offset + Math.min(this.max, this.ctx.maxRows)).map((r) => ({ ...r }));
    if (this.one) {
      return page.length === 1 ? { data: page[0], error: null }
        : { data: null, error: { message: "JSON object requested, multiple (or no) rows returned" } };
    }
    return { data: page, error: null, count: this.count ? total : null };
  }
}

// Dumps raw telemetry from PostgreSQL for the report appendix.
// Run from dashboard/: node --env-file=.env.local scripts/db-dump.mjs [limit-per-table]
import pg from "pg";

const limit = Number(process.argv[2] ?? 2000);
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });

const slug = (t) =>
  `db-dump-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 16)}-${t}.json`;

async function main() {
  await client.connect();
  const tables = (
    await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'sdl%' ORDER BY 1",
    )
  ).rows.map((r) => r.table_name);
  console.log("tables:", tables.join(", "));

  for (const t of tables) {
    const { rows } = await client.query(`SELECT * FROM "${t}" ORDER BY 1 DESC LIMIT ${limit}`);
    const { rows: countRow } = await client.query(`SELECT count(*)::int AS n FROM "${t}"`);
    console.log(`${t}: ${rows.length}/${countRow[0].n} rows`);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(slug(t), JSON.stringify(rows.reverse(), null, 1));
  }
  await client.end();
}

main().catch((e) => { console.error(e.message); process.exit(1); });

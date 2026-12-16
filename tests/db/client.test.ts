import { afterAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { closeDb, dbDriver, getDb, rowsOf, schema } from "@/server/db/client";

afterAll(async () => {
  await closeDb();
});

describe("database client", () => {
  it("boots the embedded database and applies migrations", async () => {
    const db = await getDb();
    expect(await dbDriver()).toBe("embedded");
    const tables = rowsOf<{ table_name: string }>(
      await db.execute(sql`select table_name from information_schema.tables where table_schema = 'public' order by 1`),
    ).map((r) => r.table_name);
    for (const t of ["users", "businesses", "leads", "estimates", "bookings", "jobs", "blobs"]) expect(tables).toContain(t);
  });

  it("round-trips jsonb, timestamps and bytea", async () => {
    const db = await getDb();
    await db.insert(schema.users).values({ id: "usr_test", email: "a@example.com", passwordHash: "x" });
    const [u] = await db.select().from(schema.users).where(eq(schema.users.id, "usr_test"));
    expect(u.createdAt).toBeInstanceOf(Date);
    expect(u.isAdmin).toBe(false);

    await db.insert(schema.blobs).values({ key: "k", data: Buffer.from([1, 2, 3, 255]), contentType: "application/octet-stream", size: 4 });
    const [b] = await db.select().from(schema.blobs).where(eq(schema.blobs.key, "k"));
    expect(Buffer.isBuffer(b.data)).toBe(true);
    expect([...b.data]).toEqual([1, 2, 3, 255]);

    await db.insert(schema.jobs).values({ id: "job_1", type: "t", payload: { a: [1, { b: "c" }] } });
    const [j] = await db.select().from(schema.jobs);
    expect(j.payload).toEqual({ a: [1, { b: "c" }] });
  });

  it("rolls back failed transactions", async () => {
    const db = await getDb();
    await expect(
      db.transaction(async (tx) => {
        await tx.insert(schema.users).values({ id: "usr_tx", email: "tx@example.com", passwordHash: "x" });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await db.select().from(schema.users).where(eq(schema.users.id, "usr_tx"))).toHaveLength(0);
  });
});

import { randomUUID } from "node:crypto";

import { type Database, schema } from "@scrapbook/db";

/** Inserts a bare user row (no Better Auth involved) for kernel-level tests. */
export async function createTestUser(db: Database) {
  const id = randomUUID();
  const [user] = await db
    .insert(schema.user)
    .values({
      id,
      name: `user-${id.slice(0, 8)}`,
      email: `${id}@test.local`,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .returning();
  return user!;
}

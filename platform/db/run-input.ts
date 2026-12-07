// The input of a run, changed after its submit: the slash rule of the
// interactive session (spec 5.4) stores the escaped first message before the
// first query, so the transcript, a retry and a recovery see the text that
// `claude` got.

import { eq } from "drizzle-orm"

import { run, type Db } from "./pool"
import { runs } from "./schema"

export async function setRunInput(
  db: Db,
  runId: string,
  input: string,
): Promise<void> {
  await run(db.orm.update(runs).set({ input }).where(eq(runs.id, runId)))
}

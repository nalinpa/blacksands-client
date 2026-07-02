import { test } from "node:test";
import assert from "node:assert";
import type { CheckInResult } from "../src/types";

test("CheckInResult discriminates on ok", () => {
  const ok: CheckInResult = { ok: true, already: false, checkpoint: null };
  const unauthorized: CheckInResult = { ok: false, reason: "unauthorized" };
  assert.equal(ok.ok, true);
  assert.equal(unauthorized.ok, false);
});
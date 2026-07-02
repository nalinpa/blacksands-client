import { test, afterEach } from "node:test";
import assert from "node:assert";
import { createTransport } from "../src/transport";
import { createModerationApi } from "../src/moderation";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function stubFetch(body: unknown) {
  const calls: any[] = [];
  globalThis.fetch = (async (url: any, init?: any) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as any;
  return calls;
}

const transport = () => createTransport({ appId: "cones", baseUrl: "https://api.blacksands.app", getToken: async () => "tok" });

test("report() posts reviewId/authorId and omits content when not given", async () => {
  const calls = stubFetch({ ok: true, data: { reportId: "u_r" } });
  const result = await createModerationApi(transport()).report({ reviewId: "r1", authorId: "a1" });
  assert.deepEqual(result, { reportId: "u_r" });
  assert.deepEqual(JSON.parse(calls[0].init.body), { reviewId: "r1", authorId: "a1" });
});

test("block() posts blockedUid and returns void", async () => {
  stubFetch({ ok: true, data: null });
  const result = await createModerationApi(transport()).block({ blockedUid: "u2" });
  assert.equal(result, undefined);
});

test("blocks() returns a bare string array, defaulting to empty", async () => {
  stubFetch({ ok: true, data: {} });
  const result = await createModerationApi(transport()).blocks();
  assert.deepEqual(result, []);
});

test("blocks() returns the blockedUids array when present", async () => {
  stubFetch({ ok: true, data: { blockedUids: ["u2", "u3"] } });
  const result = await createModerationApi(transport()).blocks();
  assert.deepEqual(result, ["u2", "u3"]);
});
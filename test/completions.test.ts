import { test, afterEach } from "node:test";
import assert from "node:assert";
import { createTransport } from "../src/transport";
import { createCompletionsApi } from "../src/completions";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function stubFetch(status: number, body: unknown) {
  const calls: any[] = [];
  globalThis.fetch = (async (url: any, init?: any) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status });
  }) as any;
  return calls;
}

const transport = () => createTransport({ appId: "cones", baseUrl: "https://api.blacksands.app", getToken: async () => "tok" });

test("list() returns completions + completedLocationIds", async () => {
  stubFetch(200, { ok: true, data: { completions: [], completedLocationIds: [] } });
  const result = await createCompletionsApi(transport()).list();
  assert.deepEqual(result, { completions: [], completedLocationIds: [] });
});

test("checkIn() success maps already + checkpoint", async () => {
  stubFetch(200, { ok: true, data: { already: false, completion: { checkpointId: "cp1" } } });
  const result = await createCompletionsApi(transport()).checkIn({
    locationId: "mteden", coords: [-36.8, 174.7], accuracyMeters: 10,
  });
  assert.deepEqual(result, { ok: true, already: false, checkpoint: "cp1" });
});

test("checkIn() maps 401 to unauthorized", async () => {
  stubFetch(401, { ok: false, error: "unauthorized" });
  const result = await createCompletionsApi(transport()).checkIn({
    locationId: "mteden", coords: [-36.8, 174.7], accuracyMeters: 10,
  });
  assert.deepEqual(result, { ok: false, reason: "unauthorized" });
});

test("checkIn() maps other 4xx to permanent_error", async () => {
  stubFetch(400, { ok: false, error: "missing_fields" });
  const result = await createCompletionsApi(transport()).checkIn({
    locationId: "mteden", coords: [-36.8, 174.7], accuracyMeters: 10,
  });
  assert.deepEqual(result, { ok: false, reason: "permanent_error", message: "missing_fields" });
});

test("checkIn() maps 5xx to error", async () => {
  stubFetch(500, { ok: false, error: "boom" });
  const result = await createCompletionsApi(transport()).checkIn({
    locationId: "mteden", coords: [-36.8, 174.7], accuracyMeters: 10,
  });
  assert.deepEqual(result, { ok: false, reason: "error", message: "boom" });
});

test("shareBonus() omits sharedPlatform from body when not provided", async () => {
  const calls = stubFetch(200, { ok: true, data: null });
  await createCompletionsApi(transport()).shareBonus({ locationId: "mteden" });
  assert.deepEqual(JSON.parse(calls[0].init.body), {});
});

test("shareBonus() swallows 404 (no completion to bonus)", async () => {
  stubFetch(404, { ok: false, error: "completion_not_found" });
  await assert.doesNotReject(() => createCompletionsApi(transport()).shareBonus({ locationId: "mteden" }));
});
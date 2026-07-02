import { test, afterEach } from "node:test";
import assert from "node:assert";
import { createTransport, ApiError } from "../src/transport";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubFetch(status: number, body: unknown) {
  const calls: { url: string; init?: any }[] = [];
  globalThis.fetch = (async (url: any, init?: any) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status });
  }) as any;
  return calls;
}

test("get() hits baseUrl/v1/appId + path and unwraps data", async () => {
  const calls = stubFetch(200, { ok: true, data: { locations: [] } });
  const transport = createTransport({ appId: "cones", baseUrl: "https://api.blacksands.app", getToken: async () => null });
  const result = await transport.get<{ locations: unknown[] }>("/locations");
  assert.deepEqual(result, { locations: [] });
  assert.equal(calls[0].url, "https://api.blacksands.app/v1/cones/locations");
});

test("get() throws ApiError with status + message on non-2xx", async () => {
  stubFetch(404, { ok: false, error: "not_found" });
  const transport = createTransport({ appId: "cones", baseUrl: "https://api.blacksands.app", getToken: async () => null });
  await assert.rejects(() => transport.get("/locations/missing"), (e: any) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 404);
    assert.equal(e.message, "not_found");
    return true;
  });
});

test("authedGet() sends Authorization header from getToken()", async () => {
  const calls = stubFetch(200, { ok: true, data: { reviews: [] } });
  const transport = createTransport({
    appId: "rings",
    baseUrl: "https://api.blacksands.app",
    getToken: async () => "test-token",
  });
  await transport.authedGet("/reviews/mine");
  assert.equal(calls[0].init.headers.Authorization, "Bearer test-token");
});

test("authedGet() throws 401 ApiError when getToken() returns null", async () => {
  const transport = createTransport({ appId: "cones", baseUrl: "https://api.blacksands.app", getToken: async () => null });
  await assert.rejects(() => transport.authedGet("/reviews/mine"), (e: any) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 401);
    return true;
  });
});

test("authedGet() throws 401 ApiError when getToken() throws (cones' auth.ts pattern)", async () => {
  const transport = createTransport({
    appId: "cones",
    baseUrl: "https://api.blacksands.app",
    getToken: async () => { throw new Error("unauthorized"); },
  });
  await assert.rejects(() => transport.authedGet("/reviews/mine"), (e: any) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.status, 401);
    return true;
  });
});

test("authedPost() sends JSON body + Content-Type + Authorization", async () => {
  const calls = stubFetch(200, { ok: true, data: { reviewId: "u_loc" } });
  const transport = createTransport({
    appId: "cones",
    baseUrl: "https://api.blacksands.app",
    getToken: async () => "tok",
  });
  const result = await transport.authedPost<{ reviewId: string }>("/reviews", { locationId: "loc", rating: 5 });
  assert.deepEqual(result, { reviewId: "u_loc" });
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(calls[0].init.body), { locationId: "loc", rating: 5 });
});
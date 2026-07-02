import { test, afterEach } from "node:test";
import assert from "node:assert";
import { createTransport } from "../src/transport";
import { createReviewsApi } from "../src/reviews";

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

test("list(locationId) is a public GET with locationId query param", async () => {
  const calls = stubFetch(200, { ok: true, data: { reviews: [], avgRating: null } });
  await createReviewsApi(transport()).list("mteden");
  assert.ok(calls[0].url.includes("/v1/cones/reviews?locationId=mteden"));
  assert.equal(calls[0].init, undefined);
});

test("my(locationId) is authed GET to /reviews/mine?locationId=X", async () => {
  const calls = stubFetch(200, { ok: true, data: { review: null } });
  await createReviewsApi(transport()).my("mteden");
  assert.ok(calls[0].url.includes("/reviews/mine?locationId=mteden"));
  assert.equal(calls[0].init.headers.Authorization, "Bearer tok");
});

test("all() is authed GET to /reviews/mine with no query", async () => {
  const calls = stubFetch(200, { ok: true, data: { reviews: [] } });
  await createReviewsApi(transport()).all();
  assert.ok(calls[0].url.endsWith("/reviews/mine"));
});

test("post() defaults text to null and sends locationId + rating", async () => {
  const calls = stubFetch(200, { ok: true, data: { reviewId: "u_loc" } });
  const result = await createReviewsApi(transport()).post({ locationId: "mteden", rating: 5 });
  assert.deepEqual(result, { reviewId: "u_loc" });
  assert.deepEqual(JSON.parse(calls[0].init.body), { locationId: "mteden", rating: 5, text: null });
});

test("post() throws already_reviewed with status 409 on conflict", async () => {
  stubFetch(409, { ok: false, error: "already_reviewed" });
  await assert.rejects(() => createReviewsApi(transport()).post({ locationId: "mteden", rating: 5 }), (e: any) => {
    assert.equal(e.message, "already_reviewed");
    assert.equal(e.status, 409);
    return true;
  });
});
import { test, afterEach } from "node:test";
import assert from "node:assert";
import { createTransport } from "../src/transport";
import { createLocationsApi } from "../src/locations";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function stubFetch(body: unknown) {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200 })) as any;
}

type Cone = { id: string; name: string; category: string };

test("list() unwraps data.locations", async () => {
  stubFetch({ ok: true, data: { locations: [{ id: "mteden", name: "Mt Eden", category: "cone" }] } });
  const transport = createTransport({ appId: "cones", baseUrl: "https://api.blacksands.app", getToken: async () => null });
  const locations = createLocationsApi<Cone>(transport);
  const result = await locations.list();
  assert.deepEqual(result, [{ id: "mteden", name: "Mt Eden", category: "cone" }]);
});

test("get(id) unwraps data.location", async () => {
  stubFetch({ ok: true, data: { location: { id: "mteden", name: "Mt Eden", category: "cone" } } });
  const transport = createTransport({ appId: "cones", baseUrl: "https://api.blacksands.app", getToken: async () => null });
  const locations = createLocationsApi<Cone>(transport);
  const result = await locations.get("mteden");
  assert.deepEqual(result, { id: "mteden", name: "Mt Eden", category: "cone" });
});
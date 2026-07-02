import { test, afterEach } from "node:test";
import assert from "node:assert";
import { createClient } from "../src/client";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

test("createClient wires appId into every request path and defaults baseUrl", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (url: any) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ ok: true, data: { locations: [] } }), { status: 200 });
  }) as any;

  const client = createClient("rings", { getToken: async () => null });
  await client.locations.list();
  assert.equal(calls[0], "https://api.blacksands.app/v1/rings/locations");
});

test("createClient respects a custom baseUrl", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (url: any) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ ok: true, data: { locations: [] } }), { status: 200 });
  }) as any;

  const client = createClient("cones", { getToken: async () => null, baseUrl: "http://localhost:8787" });
  await client.locations.list();
  assert.equal(calls[0], "http://localhost:8787/v1/cones/locations");
});

test("createClient exposes all four domain modules", () => {
  const client = createClient("cones", { getToken: async () => null });
  assert.ok(client.locations);
  assert.ok(client.completions);
  assert.ok(client.reviews);
  assert.ok(client.moderation);
});
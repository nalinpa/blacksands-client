# @blacksands/client Extraction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extract the copy-pasted `lib/api/*` clients in `cones/mobile` and `rings/mobile` into a single shared, config-driven `@blacksands/client` package, and migrate both apps onto it with zero behavior change to their hooks/services layers.

**Architecture:** A new standalone TypeScript package at `enginev1/client` exposes `createClient(appId, config)`. The client is a thin fetch wrapper (transport + 4 domain modules: locations, completions, reviews, moderation) parameterized by `appId` (goes into the URL path) and an injected `getToken` callback (each app owns its own Firebase Auth instance). Location documents keep a per-app shape via a `TLocation` generic type parameter supplied by the caller (not baked into the package), because the backend's registry only normalizes field names for completions/reviews, not for the raw location document. Both apps keep their existing `lib/api` import path but its contents become a thin adapter over the shared client, so none of the 19 consuming hook/service files change.

**Tech Stack:** TypeScript, tsup (dual CJS/ESM+d.ts build), Node's built-in test runner (`node:test` via `tsx`, matching the existing `blacksands-api` repo's convention), no runtime dependencies. Consumed by Expo/React Native apps (cones, rings) via an npm `file:` dependency (all three repos are siblings under `~/source`, no npm workspace exists today).

## Global Constraints

- Four separate git repos are involved: `enginev1/api` (existing, has its own GitHub remote), `enginev1/client` (new, not yet a git repo), `cones` (repo root `~/source/cones`, app at `cones/mobile`), `rings` (repo root `~/source/rings`, app at `rings/mobile`). Commit within each repo separately — do not assume a shared git history.
- Backend contract: every response is `{ ok: true, data: T }` or `{ ok: false, error: string }` with a matching non-2xx HTTP status. This is uniform today for locations/completions/moderation; reviews GET endpoints are the one gap (Task 0 fixes it).
- Do not change method names, argument shapes, or return shapes that `cones/mobile/lib/hooks/*` and `rings/mobile/lib/hooks/*` currently depend on (verified: 9 files in cones, 10 in rings import `@/lib/api`, all going through `lib/services/*.ts`, never touching `lib/api` internals directly except the two `hooks/useCone.ts`-style location-fetch hooks).
- `getToken` contract for the shared client: `() => Promise<string | null>`. The transport layer must tolerate a `getToken` that throws instead of returning `null` (cones' current `auth.ts` throws `"unauthorized"`) — do not require either app to change its `auth.ts`.
- Registry-driven field names confirmed from `enginev1/api/test/helpers.ts`: cones' `completion.fields.locationId` = `"coneId"`, rings' = `"filmingLocationId"`. Both already normalize to `locationId`/`locationSlug`/`locationName`/`shared` in `GET /completions` responses (see `completion.ts:normalizeCompletion`). Reviews do not get this treatment yet — that's a real backend gap, not a client-side workaround.
- No publishing to a registry yet. Package is consumed locally via `file:` dependency; build to `dist/` is sufficient.

---

### Task 0: Backend prerequisite — normalize the review location-id field

The shared client's `BaseReview` type can only have one generic `locationId` field across both apps if the backend actually returns that field with that name. Today it doesn't: `POST /reviews` writes the review doc keyed by the app-specific field (`coneId` for cones, `filmingLocationId` for rings, per the registry), but `GET /reviews` and `GET /reviews/mine` return the raw Firestore doc as-is — no renaming step, unlike `completion.ts`'s `normalizeCompletion`. Fix this additively (keep the original field, add `locationId` alongside it) so currently-installed app builds that still read `.coneId`/`.filmingLocationId` keep working during rollout.

**Files:**
- Modify: `enginev1/api/src/routes/reviews.ts`
- Test: `enginev1/api/test/reviews.test.ts`

**Interfaces:**
- Produces: every review object returned by `GET /v1/:appId/reviews` and `GET /v1/:appId/reviews/mine` now additionally carries a `locationId: string` field, regardless of `appId`.

- [ ] **Step 1: Write the failing test**

Add these assertions into the existing tests in `enginev1/api/test/reviews.test.ts` (don't create a new file — extend in place):

```ts
test("GET /reviews — returns public reviews for a location", async () => {
  const { res, calls } = getPublic({ locationId: "mteden", docs: [reviewDoc, otherUserReview] });
  const r = await res;
  assert.equal(r.status, 200);
  const body = (await r.json()) as any;
  assert.equal(body.data.reviews.length, 2);
  assert.equal(body.data.reviews[0].coneId, "mteden");
  assert.equal(body.data.reviews[0].locationId, "mteden"); // NEW: generic alias alongside the app-specific field
  const query = calls.find((c) => c.url.includes(":runQuery") && c.method === "POST");
  assert.ok(query, "should have called :runQuery");
  assert.ok(!calls.some((c) => c.url.includes("jwk")), "should not fetch JWKs for public endpoint");
});
```

```ts
test("GET /reviews/mine?locationId — returns the user's review when found", async () => {
  const { res, calls } = getMine({ locationId: "mteden", doc: reviewDoc });
  const r = await res;
  assert.equal(r.status, 200);
  const body = (await r.json()) as any;
  assert.equal(body.data.review.coneId, "mteden");
  assert.equal(body.data.review.locationId, "mteden"); // NEW
  assert.equal(body.data.review.userId, "test-user");
  assert.equal(body.data.review.reviewRating, 4);
  const get = calls.find((c) => c.url.includes("coneReviews/test-user_mteden") && c.method === "GET");
  assert.ok(get, "should look up the doc by uid_locationId");
});
```

```ts
test("GET /reviews/mine — returns all of the user's reviews", async () => {
  const { res, calls } = getMine({ docs: [reviewDoc, reviewDoc2] });
  const r = await res;
  assert.equal(r.status, 200);
  const body = (await r.json()) as any;
  assert.equal(body.data.reviews.length, 2);
  assert.ok(body.data.reviews.every((rv: any) => rv.userId === "test-user"));
  assert.ok(body.data.reviews.every((rv: any) => rv.locationId === rv.coneId)); // NEW
  const query = calls.find((c) => c.url.includes(":runQuery") && c.method === "POST");
  assert.ok(query, "should have called :runQuery");
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `cd enginev1/api && npm test`
Expected: FAIL — the three edited tests fail on the new `assert.equal(...locationId, ...)` lines because `locationId` is `undefined` on the raw doc today.

- [ ] **Step 3: Implement the minimal fix**

Replace `enginev1/api/src/routes/reviews.ts` in full:

```ts
import { Hono } from "hono";
import type { Env, Vars } from "../index";
import { getDocument, runQuery } from "../lib/firestore";
import { getFirestoreAdmin, FirestoreAdminError } from "../lib/firestore-admin";
import { verifyUser } from "../lib/auth";

const reviews = new Hono<{ Bindings: Env; Variables: Vars }>();

// Adds a generic `locationId` alias alongside whatever app-specific field the
// review doc is actually keyed by (e.g. `coneId`, `filmingLocationId`).
// Additive, not a rename: existing app builds reading the app-specific field
// keep working during rollout. Drop the app-specific field in a later cleanup
// once all app builds have migrated to reading `locationId`.
function normalizeReview<T extends Record<string, any>>(doc: T, locIdField: string): T & { locationId: string } {
  if (locIdField === "locationId") return doc as T & { locationId: string };
  return { ...doc, locationId: doc[locIdField] };
}

function locIdFieldFor(cfg: Vars["appConfig"]): string {
  return cfg.features.completion.enabled ? cfg.features.completion.fields.locationId : "locationId";
}

// GET /v1/:appId/reviews/mine
// Auth required. Two behaviours depending on ?locationId:
//   - With ?locationId=X: returns the user's own review of that location.
//   - Without ?locationId: returns all of the user's reviews.
reviews.get("/mine", async (c) => {
  const cfg = c.get("appConfig");
  const collection = cfg.collections.reviews ?? "coneReviews"; //FLAG: this should be generic if not found
  const locIdField = locIdFieldFor(cfg);

  const user = await verifyUser(c.req.header("Authorization"), cfg.firebaseProject);
  if (!user) return c.json({ ok: false, error: "unauthorized" }, 401);

  const locationId = c.req.query("locationId");

  if (locationId) {
    const doc = await getDocument(
      c.env,
      cfg.firebaseProject,
      `${collection}/${user.uid}_${locationId}`,
      user.token
    );
    return c.json({ ok: true, data: { review: doc ? normalizeReview(doc, locIdField) : null } });
  }

  const docs = await runQuery(
    c.env,
    cfg.firebaseProject,
    collection,
    "userId",
    user.uid,
    user.token
  );
  return c.json({ ok: true, data: { reviews: docs.map((d) => normalizeReview(d, locIdField)) } });
});

// GET /v1/:appId/reviews?locationId=X
// Public. Returns the 50 most recent reviews for a location, newest first.
reviews.get("/", async (c) => {
  const cfg = c.get("appConfig");
  const collection = cfg.collections.reviews ?? "coneReviews";
  const locIdField = locIdFieldFor(cfg);

  const locationId = c.req.query("locationId");
  if (!locationId) return c.json({ ok: false, error: "locationId_required" }, 400);

  const [docs, loc] = await Promise.all([
    runQuery(
      c.env,
      cfg.firebaseProject,
      collection,
      locIdField,
      locationId,
      undefined,
      { orderBy: { field: "reviewCreatedAt", direction: "DESCENDING" }, limit: 50 }
    ),
    getDocument(c.env, cfg.firebaseProject, `${cfg.collections.locations}/${locationId}`),
  ]);

  const ratingSum = typeof loc?.ratingSum === "number" ? loc.ratingSum : 0;
  const ratingCount = typeof loc?.ratingCount === "number" ? loc.ratingCount : 0;
  const avgRating = ratingCount > 0 ? ratingSum / ratingCount : null;

  return c.json({ ok: true, data: { reviews: docs.map((d) => normalizeReview(d, locIdField)), avgRating } });
});

// POST /v1/:appId/reviews
// Authed. Creates a review and atomically updates the location's rating aggregates.
// Idempotent on (uid, locationId): returns 409 if a review already exists.
// Uses admin client (bypasses Firestore rules) so the location write is allowed.
reviews.post("/", async (c) => {
  const cfg = c.get("appConfig");
  const collection = cfg.collections.reviews ?? "coneReviews";
  const locIdField = locIdFieldFor(cfg);

  const user = await verifyUser(c.req.header("Authorization"), cfg.firebaseProject);
  if (!user) return c.json({ ok: false, error: "unauthorized" }, 401);

  const body = await c.req.json<{ locationId: string; rating: number; text: string }>();
  const { locationId, rating, text } = body;

  if (!locationId || rating == null) return c.json({ ok: false, error: "missing_fields" }, 400);
  if (typeof locationId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(locationId))
    return c.json({ ok: false, error: "invalid_location_id" }, 400);
  if (typeof rating !== "number" || !Number.isInteger(rating) || rating < 1 || rating > 5)
    return c.json({ ok: false, error: "invalid_rating" }, 400);
  if (text != null && (typeof text !== "string" || text.length > 280)) return c.json({ ok: false, error: "text_too_long" }, 400);

  const admin = getFirestoreAdmin(c.env, cfg.firebaseProject);

  const loc = await admin.getDoc(`${cfg.collections.locations}/${locationId}`);
  if (!loc) return c.json({ ok: false, error: "location_not_found" }, 404);

  const ratingSum = (typeof loc.ratingSum === "number" ? loc.ratingSum : 0) + rating;
  const ratingCount = (typeof loc.ratingCount === "number" ? loc.ratingCount : 0) + 1;

  const reviewDocId = `${user.uid}_${locationId}`;
  const now = new Date().toISOString();

  try {
    await admin.commit([
      {
        update: {
          name: admin.docName(`${collection}/${reviewDocId}`),
          fields: admin.encode({
            [locIdField]: locationId,
            userId: user.uid,
            rating,
            ...(text != null && { text }),
            reviewCreatedAt: now,
          }),
        },
        currentDocument: { exists: false },
      },
      {
        update: {
          name: admin.docName(`${cfg.collections.locations}/${locationId}`),
          fields: admin.encode({ ratingSum, ratingCount }),
        },
        updateMask: { fieldPaths: ["ratingSum", "ratingCount"] },
        currentDocument: { exists: true },
      },
    ]);
  } catch (err) {
    if (err instanceof FirestoreAdminError && err.status === 409)
      return c.json({ ok: false, error: "already_reviewed" }, 409);
    throw err;
  }

  return c.json({ ok: true, data: { reviewId: reviewDocId } });
});

export default reviews;
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `cd enginev1/api && npm test`
Expected: PASS — all tests in `reviews.test.ts` green, including the three new `locationId` assertions.

- [ ] **Step 5: Commit**

```bash
git add src/routes/reviews.ts test/reviews.test.ts
git commit -m "feat: add generic locationId alias to review responses"
```

---

### Task 1: Scaffold the @blacksands/client package

**Files:**
- Create: `enginev1/client/package.json`
- Create: `enginev1/client/tsconfig.json`
- Create: `enginev1/client/tsup.config.ts`
- Create: `enginev1/client/.gitignore`

**Interfaces:**
- Produces: a package directory that `npm install` and `npm run build` succeed in, ready for `src/*.ts` files added by later tasks.

- [ ] **Step 1: Create package.json**

```json
{
  "name": "@blacksands/client",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "./dist/index.cjs",
  "module": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js",
      "require": "./dist/index.cjs"
    }
  },
  "files": ["dist"],
  "scripts": {
    "build": "tsup",
    "test": "tsx --test test/*.test.ts",
    "typecheck": "tsc --noEmit"
  },
  "devDependencies": {
    "@types/node": "^22.20.0",
    "tsup": "^8.3.0",
    "tsx": "^4.19.0",
    "typescript": "^5.7.0"
  }
}
```

- [ ] **Step 2: Create tsconfig.json**

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "lib": ["ES2020", "DOM"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "declaration": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "outDir": "dist",
    "rootDir": "src"
  },
  "include": ["src"]
}
```

- [ ] **Step 3: Create tsup.config.ts**

```ts
import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
});
```

- [ ] **Step 4: Create .gitignore**

```
node_modules
dist
```

- [ ] **Step 5: Install dependencies and verify the empty build**

Run: `cd enginev1/client && npm install`
Expected: installs with no errors (no `src/index.ts` yet, so skip running `build` until Task 8).

- [ ] **Step 6: Initialize git and commit**

```bash
git init
git add package.json tsconfig.json tsup.config.ts .gitignore package-lock.json
git commit -m "chore: scaffold @blacksands/client package"
```

---

### Task 2: Core types

**Files:**
- Create: `enginev1/client/src/types.ts`
- Test: `enginev1/client/test/types.test.ts`

**Interfaces:**
- Produces: `BaseLocation`, `BaseCompletion`, `GetCompletionsResult`, `CheckInResult`, `BaseReview`, `GetToken`, `ClientConfig`, `BlacksandsClient<TLocation>` — every later module imports these.

Design note carried over from the spec review: the spec sketched an internal `AppTypes` map (`{ cones: { location: Cone }, rings: { location: FilmingLocation } }`) baked into the package so `createClient<"cones">("cones")` returns `Cone[]`. That inverts the dependency the package is supposed to fix — it would require the shared package to import types from every consuming app, and editing the shared package every time a new app is added (the opposite of the stated goal "adding a new app means just passing the app ID"). Instead, `TLocation` is a plain generic type parameter the caller supplies: `createClient<Cone>("cones", config)`. `Completion` and `Review` are NOT generic — the backend registry normalizes those to one generic shape (after Task 0), so one concrete type serves every app.

- [ ] **Step 1: Write the failing test**

```ts
import { test } from "node:test";
import assert from "node:assert";
import type { CheckInResult } from "../src/types";

test("CheckInResult discriminates on ok", () => {
  const ok: CheckInResult = { ok: true, already: false, checkpoint: null };
  const unauthorized: CheckInResult = { ok: false, reason: "unauthorized" };
  assert.equal(ok.ok, true);
  assert.equal(unauthorized.ok, false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd enginev1/client && npm test`
Expected: FAIL — `Cannot find module '../src/types'`

- [ ] **Step 3: Write the implementation**

```ts
// enginev1/client/src/types.ts

export type BaseLocation = {
  id: string;
  name: string;
  slug: string;
  lat: number;
  lng: number;
  [key: string]: unknown;
};

export type BaseCompletion = {
  locationId: string;
  locationSlug: string;
  locationName: string;
  completedAt: string | number | null;
  distanceMeters: number | null;
  accuracyMeters: number | null;
  shared: boolean;
  checkpointId?: string | null;
  checkpointLabel?: string | null;
  checkpointLat?: number | null;
  checkpointLng?: number | null;
  checkpointRadiusMeters?: number | null;
  checkpointDistanceMeters?: number | null;
};

export type GetCompletionsResult = {
  completions: BaseCompletion[];
  completedLocationIds: string[];
};

export type CheckInResult =
  | { ok: true; already: boolean; checkpoint: string | null }
  | { ok: false; reason: "unauthorized" }
  | { ok: false; reason: "permanent_error"; message: string }
  | { ok: false; reason: "error"; message: string };

export type BaseReview = {
  id: string;
  userId: string;
  userName?: string;
  locationId: string;
  rating: number;
  text?: string | null;
  reviewCreatedAt?: string | null;
};

export type GetToken = () => Promise<string | null>;

export type ClientConfig = {
  baseUrl?: string;
  getToken: GetToken;
};

export type BlacksandsClient<TLocation = BaseLocation> = {
  locations: {
    list: () => Promise<TLocation[]>;
    get: (id: string) => Promise<TLocation>;
  };
  completions: {
    list: () => Promise<GetCompletionsResult>;
    checkIn: (args: {
      locationId: string;
      coords: [number, number];
      accuracyMeters: number | null;
    }) => Promise<CheckInResult>;
    shareBonus: (args: { locationId: string; sharedPlatform?: string | null }) => Promise<void>;
  };
  reviews: {
    list: (locationId: string) => Promise<{ reviews: BaseReview[]; avgRating: number | null }>;
    my: (locationId: string) => Promise<{ review: BaseReview | null }>;
    all: () => Promise<{ reviews: BaseReview[] }>;
    post: (args: { locationId: string; rating: number; text?: string | null }) => Promise<{ reviewId: string }>;
  };
  moderation: {
    report: (args: { reviewId: string; authorId: string; content?: string }) => Promise<{ reportId: string }>;
    block: (args: { blockedUid: string }) => Promise<void>;
    blocks: () => Promise<string[]>;
  };
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd enginev1/client && npm test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/types.ts test/types.test.ts
git commit -m "feat: add core client types"
```

---

### Task 3: Transport layer

**Files:**
- Create: `enginev1/client/src/transport.ts`
- Test: `enginev1/client/test/transport.test.ts`

**Interfaces:**
- Consumes: nothing (no dependency on `types.ts`).
- Produces: `ApiError`, `createTransport(config: { appId: string; baseUrl: string; getToken: GetToken })`, returning `{ get, authedGet, authedPost }`. All later domain modules (`locations.ts`, `completions.ts`, `reviews.ts`, `moderation.ts`) consume `Transport = ReturnType<typeof createTransport>`.

- [ ] **Step 1: Write the failing test**

```ts
// enginev1/client/test/transport.test.ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd enginev1/client && npm test`
Expected: FAIL — `Cannot find module '../src/transport'`

- [ ] **Step 3: Write the implementation**

```ts
// enginev1/client/src/transport.ts

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

export type GetToken = () => Promise<string | null>;

export type TransportConfig = {
  appId: string;
  baseUrl: string;
  getToken: GetToken;
};

async function parseError(res: Response): Promise<ApiError> {
  const body = await res.json().catch(() => ({} as any));
  return new ApiError(res.status, body?.error ?? `HTTP ${res.status}`);
}

async function unwrap<T>(res: Response): Promise<T> {
  if (!res.ok) throw await parseError(res);
  const json = await res.json().catch(() => ({} as any));
  return json.data as T;
}

export function createTransport(config: TransportConfig) {
  const root = `${config.baseUrl}/v1/${config.appId}`;

  async function tokenOrThrow(): Promise<string> {
    let token: string | null;
    try {
      token = await config.getToken();
    } catch {
      token = null;
    }
    if (!token) throw new ApiError(401, "unauthorized");
    return token;
  }

  return {
    async get<T>(path: string): Promise<T> {
      return unwrap<T>(await fetch(`${root}${path}`));
    },

    async authedGet<T>(path: string): Promise<T> {
      const token = await tokenOrThrow();
      return unwrap<T>(
        await fetch(`${root}${path}`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      );
    },

    async authedPost<T>(path: string, body?: Record<string, unknown>): Promise<T> {
      const token = await tokenOrThrow();
      return unwrap<T>(
        await fetch(`${root}${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        })
      );
    },
  };
}

export type Transport = ReturnType<typeof createTransport>;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd enginev1/client && npm test`
Expected: PASS — 6 tests green.

- [ ] **Step 5: Commit**

```bash
git add src/transport.ts test/transport.test.ts
git commit -m "feat: add transport layer with token injection and ApiError"
```

---

### Task 4: Locations module

**Files:**
- Create: `enginev1/client/src/locations.ts`
- Test: `enginev1/client/test/locations.test.ts`

**Interfaces:**
- Consumes: `Transport` from `./transport`.
- Produces: `createLocationsApi<TLocation>(transport): { list; get }`.

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd enginev1/client && npm test`
Expected: FAIL — `Cannot find module '../src/locations'`

- [ ] **Step 3: Write the implementation**

```ts
// enginev1/client/src/locations.ts
import type { Transport } from "./transport";

export function createLocationsApi<TLocation>(transport: Transport) {
  return {
    list: (): Promise<TLocation[]> =>
      transport.get<{ locations: TLocation[] }>("/locations").then((r) => r.locations),

    get: (id: string): Promise<TLocation> =>
      transport.get<{ location: TLocation }>(`/locations/${encodeURIComponent(id)}`).then((r) => r.location),
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd enginev1/client && npm test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/locations.ts test/locations.test.ts
git commit -m "feat: add locations module"
```

---

### Task 5: Completions module

**Files:**
- Create: `enginev1/client/src/completions.ts`
- Test: `enginev1/client/test/completions.test.ts`

**Interfaces:**
- Consumes: `Transport`, `ApiError` from `./transport`; `CheckInResult`, `GetCompletionsResult` from `./types`.
- Produces: `createCompletionsApi(transport): { list; checkIn; shareBonus }`.

Design decision: `shareBonus` omits `sharedPlatform` from the request body entirely when not provided, rather than rings' current client-side default of `"share-frame"`. Verified in `enginev1/api/src/routes/completion.ts:183` — the backend already applies `?? "share-frame"` server-side, so the client-side default was redundant duplicate logic, not a required behavior.

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd enginev1/client && npm test`
Expected: FAIL — `Cannot find module '../src/completions'`

- [ ] **Step 3: Write the implementation**

```ts
// enginev1/client/src/completions.ts
import { ApiError, type Transport } from "./transport";
import type { CheckInResult, GetCompletionsResult } from "./types";

type RawCheckInResponse = {
  already?: boolean;
  completion?: { checkpointId?: string | null };
};

export function createCompletionsApi(transport: Transport) {
  return {
    list: (): Promise<GetCompletionsResult> => transport.authedGet("/completions"),

    checkIn: async (args: {
      locationId: string;
      coords: [number, number];
      accuracyMeters: number | null;
    }): Promise<CheckInResult> => {
      try {
        const json = await transport.authedPost<RawCheckInResponse>("/completions", {
          method: "checkin",
          ...args,
        });
        return {
          ok: true,
          already: json?.already ?? false,
          checkpoint: json?.completion?.checkpointId ?? null,
        };
      } catch (e) {
        if (e instanceof ApiError) {
          if (e.status === 401) return { ok: false, reason: "unauthorized" };
          if (e.status >= 400 && e.status < 500) return { ok: false, reason: "permanent_error", message: e.message };
          return { ok: false, reason: "error", message: e.message };
        }
        return { ok: false, reason: "error", message: e instanceof Error ? e.message : "Network error" };
      }
    },

    shareBonus: async (args: { locationId: string; sharedPlatform?: string | null }): Promise<void> => {
      try {
        await transport.authedPost(
          `/completions/${encodeURIComponent(args.locationId)}/share-bonus`,
          args.sharedPlatform !== undefined ? { sharedPlatform: args.sharedPlatform } : {},
        );
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return;
        throw e;
      }
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd enginev1/client && npm test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/completions.ts test/completions.test.ts
git commit -m "feat: add completions module"
```

---

### Task 6: Reviews module

**Files:**
- Create: `enginev1/client/src/reviews.ts`
- Test: `enginev1/client/test/reviews.test.ts`

**Interfaces:**
- Consumes: `Transport`, `ApiError` from `./transport`; `BaseReview` from `./types`.
- Produces: `createReviewsApi(transport): { list; my; all; post }`.
- Depends on Task 0 having shipped to the API for `locationId` to actually appear on review responses in production — the client code itself has no app-specific knowledge either way, it just reads whatever `locationId` field is on the JSON.

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd enginev1/client && npm test`
Expected: FAIL — `Cannot find module '../src/reviews'`

- [ ] **Step 3: Write the implementation**

```ts
// enginev1/client/src/reviews.ts
import { ApiError, type Transport } from "./transport";
import type { BaseReview } from "./types";

export function createReviewsApi(transport: Transport) {
  return {
    list: (locationId: string): Promise<{ reviews: BaseReview[]; avgRating: number | null }> =>
      transport.get(`/reviews?locationId=${encodeURIComponent(locationId)}`),

    my: (locationId: string): Promise<{ review: BaseReview | null }> =>
      transport.authedGet(`/reviews/mine?locationId=${encodeURIComponent(locationId)}`),

    all: (): Promise<{ reviews: BaseReview[] }> => transport.authedGet("/reviews/mine"),

    post: async (args: {
      locationId: string;
      rating: number;
      text?: string | null;
    }): Promise<{ reviewId: string }> => {
      try {
        return await transport.authedPost("/reviews", {
          locationId: args.locationId,
          rating: args.rating,
          text: args.text ?? null,
        });
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          throw Object.assign(new Error("already_reviewed"), { status: 409 });
        }
        throw e;
      }
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd enginev1/client && npm test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/reviews.ts test/reviews.test.ts
git commit -m "feat: add reviews module"
```

---

### Task 7: Moderation module

**Files:**
- Create: `enginev1/client/src/moderation.ts`
- Test: `enginev1/client/test/moderation.test.ts`

**Interfaces:**
- Consumes: `Transport` from `./transport`.
- Produces: `createModerationApi(transport): { report; block; blocks }`.
- Resolves the drift found during analysis: `blocks()` returns a bare `string[]` (cones' current behavior), not `{ blockedUids: string[] }` (rings' current behavior) — the array is the whole useful payload, the wrapper added nothing.

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd enginev1/client && npm test`
Expected: FAIL — `Cannot find module '../src/moderation'`

- [ ] **Step 3: Write the implementation**

```ts
// enginev1/client/src/moderation.ts
import type { Transport } from "./transport";

export function createModerationApi(transport: Transport) {
  return {
    report: (args: { reviewId: string; authorId: string; content?: string }): Promise<{ reportId: string }> =>
      transport.authedPost("/reports", {
        reviewId: args.reviewId,
        authorId: args.authorId,
        ...(args.content !== undefined && { content: args.content }),
      }),

    block: async (args: { blockedUid: string }): Promise<void> => {
      await transport.authedPost("/blocks", { blockedUid: args.blockedUid });
    },

    blocks: async (): Promise<string[]> => {
      const data = await transport.authedGet<{ blockedUids?: string[] }>("/blocks");
      return data.blockedUids ?? [];
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd enginev1/client && npm test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/moderation.ts test/moderation.test.ts
git commit -m "feat: add moderation module"
```

---

### Task 8: createClient factory + package entrypoint

**Files:**
- Create: `enginev1/client/src/client.ts`
- Create: `enginev1/client/src/index.ts`
- Test: `enginev1/client/test/client.test.ts`

**Interfaces:**
- Consumes: `createTransport`, `ApiError` from `./transport`; `createLocationsApi`, `createCompletionsApi`, `createReviewsApi`, `createModerationApi`; `ClientConfig`, `BlacksandsClient`, `BaseLocation` from `./types`.
- Produces: `createClient<TLocation = BaseLocation>(appId: string, config: ClientConfig): BlacksandsClient<TLocation>` — the public entrypoint every app imports.

- [ ] **Step 1: Write the failing test**

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd enginev1/client && npm test`
Expected: FAIL — `Cannot find module '../src/client'`

- [ ] **Step 3: Write the implementation**

```ts
// enginev1/client/src/client.ts
import { createTransport } from "./transport";
import { createLocationsApi } from "./locations";
import { createCompletionsApi } from "./completions";
import { createReviewsApi } from "./reviews";
import { createModerationApi } from "./moderation";
import type { ClientConfig, BlacksandsClient, BaseLocation } from "./types";

const DEFAULT_BASE_URL = "https://api.blacksands.app";

export function createClient<TLocation = BaseLocation>(
  appId: string,
  config: ClientConfig,
): BlacksandsClient<TLocation> {
  const transport = createTransport({
    appId,
    baseUrl: config.baseUrl ?? DEFAULT_BASE_URL,
    getToken: config.getToken,
  });

  return {
    locations: createLocationsApi<TLocation>(transport),
    completions: createCompletionsApi(transport),
    reviews: createReviewsApi(transport),
    moderation: createModerationApi(transport),
  };
}
```

```ts
// enginev1/client/src/index.ts
export { createClient } from "./client";
export { ApiError } from "./transport";
export type {
  BaseLocation,
  BaseCompletion,
  GetCompletionsResult,
  CheckInResult,
  BaseReview,
  GetToken,
  ClientConfig,
  BlacksandsClient,
} from "./types";
```

- [ ] **Step 4: Run test to verify it passes**

Run: `cd enginev1/client && npm test`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/client.ts src/index.ts test/client.test.ts
git commit -m "feat: add createClient factory and package entrypoint"
```

---

### Task 9: Build the package

**Files:**
- Modify: none (uses `tsup.config.ts` and `package.json` from Task 1)

**Interfaces:**
- Produces: `dist/index.js`, `dist/index.cjs`, `dist/index.d.ts` — what `file:`-linked consumers (Tasks 10-12) actually resolve.

- [ ] **Step 1: Run the build**

Run: `cd enginev1/client && npm run build`
Expected: `dist/index.js`, `dist/index.cjs`, `dist/index.d.ts`, `.map` files created, no TypeScript errors.

- [ ] **Step 2: Typecheck**

Run: `cd enginev1/client && npm run typecheck`
Expected: no errors.

- [ ] **Step 3: Verify the package resolves standalone (CJS + ESM)**

Run:
```bash
node -e "const {createClient} = require('./dist/index.cjs'); console.log(typeof createClient)"
node --input-type=module -e "import {createClient} from './dist/index.js'; console.log(typeof createClient)"
```
Expected: both print `function`.

- [ ] **Step 4: Commit**

`dist/` is gitignored (Task 1), so nothing to commit here — this step just confirms the build artifact that later tasks depend on actually exists locally. No commit.

---

### Task 10: Link the package into both apps + fix Metro symlink resolution

Metro (the Expo/RN bundler) does not follow `node_modules` symlinks by default, and `npm install` with a `file:` dependency creates a symlink. Without enabling symlink resolution, both apps would fail to resolve `@blacksands/client` at runtime even though `npm install`/typecheck succeed.

**Files:**
- Modify: `cones/mobile/package.json`
- Modify: `cones/mobile/metro.config.js`
- Modify: `rings/mobile/package.json`
- Modify: `rings/mobile/metro.config.js`

**Interfaces:**
- Produces: both apps can `import { createClient } from "@blacksands/client"` and Metro resolves it to `enginev1/client/dist`.

- [ ] **Step 1: Add the file: dependency to cones**

Add to `cones/mobile/package.json` dependencies (alphabetical position, next to other `@` scoped packages):

```json
"@blacksands/client": "file:../../enginev1/client",
```

- [ ] **Step 2: Add the file: dependency to rings**

Add to `rings/mobile/package.json` dependencies, same line:

```json
"@blacksands/client": "file:../../enginev1/client",
```

- [ ] **Step 3: Install in both apps**

Run:
```bash
cd cones/mobile && npm install
cd ../../rings/mobile && npm install
```
Expected: `node_modules/@blacksands/client` is a symlink to `../../../enginev1/client` in both apps (`ls -la node_modules/@blacksands` to confirm).

- [ ] **Step 4: Enable symlink resolution in cones' metro.config.js**

Replace `cones/mobile/metro.config.js` in full:

```js
const { getSentryExpoConfig } = require("@sentry/react-native/metro");

const config = getSentryExpoConfig(__dirname);

config.resolver.assetExts.push("lottie");
config.resolver.unstable_enableSymlinks = true;

module.exports = config;
```

- [ ] **Step 5: Enable symlink resolution in rings' metro.config.js**

Replace `rings/mobile/metro.config.js` in full:

```js
const { getSentryExpoConfig } = require("@sentry/react-native/metro");

const config = getSentryExpoConfig(__dirname);

config.resolver.assetExts.push("lottie");
config.resolver.unstable_enableSymlinks = true;

module.exports = config;
```

- [ ] **Step 6: Verify Metro resolves the package in both apps**

Run (in each app dir): `npx expo start --clear` and open the app in a simulator/device or web; confirm the bundler doesn't throw `Unable to resolve module @blacksands/client`. Stop the dev server once confirmed (this step is just resolution proof — the real behavior test is Task 13/14).

- [ ] **Step 7: Commit (in each app's repo separately)**

```bash
# in cones/
git add mobile/package.json mobile/package-lock.json mobile/metro.config.js
git commit -m "chore: link @blacksands/client and enable Metro symlink resolution"

# in rings/
git add mobile/package.json mobile/package-lock.json mobile/metro.config.js
git commit -m "chore: link @blacksands/client and enable Metro symlink resolution"
```

---

### Task 11: Migrate cones-app onto the shared client

Keep `lib/api/auth.ts` (feeds `getToken` into the client — stays app-owned since it touches the app's own Firebase instance). Delete `transport.ts`, `types.ts`, `locations.ts`, `completions.ts`, `reviews.ts`, `moderation.ts` — their logic now lives in `@blacksands/client`. Replace `index.ts` with a thin adapter that preserves every existing method name and signature, so none of the 9 consuming files (`lib/hooks/useMyCompletions.ts`, `lib/services/reviewService.ts`, `lib/hooks/useConeReviewsSummary.ts`, `lib/services/completionService.ts`, `lib/hooks/useModeration.ts`, `lib/hooks/useMyReviews.ts`, `lib/hooks/usePublicConeReviews.ts`, `lib/hooks/useCone.ts`, `lib/hooks/useCones.ts`) need to change.

**Files:**
- Delete: `cones/mobile/lib/api/transport.ts`
- Delete: `cones/mobile/lib/api/types.ts`
- Delete: `cones/mobile/lib/api/locations.ts`
- Delete: `cones/mobile/lib/api/completions.ts`
- Delete: `cones/mobile/lib/api/reviews.ts`
- Delete: `cones/mobile/lib/api/moderation.ts`
- Modify: `cones/mobile/lib/api/index.ts`
- Keep unchanged: `cones/mobile/lib/api/auth.ts`

**Interfaces:**
- Produces: `export const api = { getCones, getCone, getMyCompletions, checkIn, confirmShareBonus, getPublicReviews, getMyReview, getMyReviews, postReview, reportReview, blockUser, getMyBlockedUids }` — identical surface to today's `cones/mobile/lib/api/index.ts`.

- [ ] **Step 1: Delete the now-redundant files**

```bash
cd cones/mobile
rm lib/api/transport.ts lib/api/types.ts lib/api/locations.ts lib/api/completions.ts lib/api/reviews.ts lib/api/moderation.ts
```

- [ ] **Step 2: Replace index.ts in full**

```ts
// cones/mobile/lib/api/index.ts
import { createClient } from "@blacksands/client";
import type { Cone } from "@/lib/models";
import { getToken } from "./auth";

export type {
  BaseCompletion as ApiCompletion,
  GetCompletionsResult as GetMyCompletionsResult,
  CheckInResult,
  BaseReview as PublicReview,
} from "@blacksands/client";

const client = createClient<Cone>("cones", { getToken });

export const api = {
  getCones: () => client.locations.list(),
  getCone: (id: string) => client.locations.get(id),

  getMyCompletions: () => client.completions.list(),
  checkIn: (args: { locationId: string; coords: [number, number]; accuracyMeters: number | null }) =>
    client.completions.checkIn(args),
  confirmShareBonus: (args: { locationId: string; sharedPlatform?: string | null }) =>
    client.completions.shareBonus(args),

  getPublicReviews: (coneId: string) => client.reviews.list(coneId),
  getMyReview: (coneId: string) => client.reviews.my(coneId),
  getMyReviews: () => client.reviews.all(),
  postReview: (args: { locationId: string; rating: number; text: string | null }) =>
    client.reviews.post(args),

  reportReview: (args: { reviewId: string; authorId: string; content?: string }) =>
    client.moderation.report(args),
  blockUser: (args: { blockedUid: string }) => client.moderation.block(args),
  getMyBlockedUids: () => client.moderation.blocks(),
};
```

- [ ] **Step 3: Typecheck the app**

Run: `cd cones/mobile && npm run typecheck`
Expected: no errors. If `Cone` doesn't structurally satisfy `BaseLocation`'s `id/name/slug/lat/lng` fields, fix `Cone` in `lib/models.ts` — it already has all five (`id, name, slug, lat, lng` confirmed present), so this should pass without model changes.

- [ ] **Step 4: Manual smoke test**

Run: `cd cones/mobile && npx expo start` — open the app, navigate to a location detail screen (exercises `getCone`), pull the reviews tab (exercises `getPublicReviews`/`getMyReview`), and check completions screen (exercises `getMyCompletions`). Confirm no runtime errors in the Metro/device console.

- [ ] **Step 5: Commit**

```bash
git add mobile/lib/api
git commit -m "refactor: migrate cones-app onto @blacksands/client"
```

---

### Task 12: Migrate rings-app onto the shared client

Same shape as Task 11, but rings' current method names (`postCompletion`, `getCompletions`, `postShareBonus`, `postReport`, `postBlock`, `getBlocks`) differ from cones' more-evolved names. The adapter maps rings' old names onto the shared client's canonical methods — no call-site changes needed in the 10 consuming files (`lib/hooks/usePublicLocationReviews.ts`, `lib/hooks/useLocationCompletion.ts`, `lib/hooks/useMyCompletions.ts`, `lib/hooks/useLocationReviewsSummary.ts`, `lib/services/moderationService.ts`, `lib/services/reviewService.ts`, `lib/hooks/useMyReviews.ts`, `lib/services/completionService.ts`, `lib/hooks/useLocations.ts`, `lib/hooks/useLocation.ts`).

Verified from `rings/mobile/lib/services/completionService.ts` and `reviewService.ts`: the only two call sites (`api.postCompletion(...)`, `api.postShareBonus(...)`) always pass `coords`/`accuracyMeters`/`text` explicitly (never omitted at the call site, even though the old types marked them optional), so the adapter can forward args directly with no defaulting logic needed.

**Files:**
- Delete: `rings/mobile/lib/api/transport.ts`
- Delete: `rings/mobile/lib/api/types.ts`
- Delete: `rings/mobile/lib/api/locations.ts`
- Delete: `rings/mobile/lib/api/completions.ts`
- Delete: `rings/mobile/lib/api/reviews.ts`
- Delete: `rings/mobile/lib/api/moderation.ts`
- Modify: `rings/mobile/lib/api/index.ts`
- Keep unchanged: `rings/mobile/lib/api/auth.ts`

**Interfaces:**
- Produces: `export const api = { getLocations, getLocation, postCompletion, getCompletions, postShareBonus, getReviews, postReview, getMyReview, getMyReviews, postReport, postBlock, getBlocks }` — identical surface to today's `rings/mobile/lib/api/index.ts`.

- [ ] **Step 1: Delete the now-redundant files**

```bash
cd rings/mobile
rm lib/api/transport.ts lib/api/types.ts lib/api/locations.ts lib/api/completions.ts lib/api/reviews.ts lib/api/moderation.ts
```

- [ ] **Step 2: Replace index.ts in full**

```ts
// rings/mobile/lib/api/index.ts
import { createClient } from "@blacksands/client";
import type { FilmingLocation } from "@/lib/models";
import { getToken } from "./auth";

export type {
  BaseCompletion as CompletionRecord,
  CheckInResult,
  BaseReview as Review,
} from "@blacksands/client";

const client = createClient<FilmingLocation>("rings", { getToken });

export const api = {
  getLocations: () => client.locations.list(),
  getLocation: (id: string) => client.locations.get(id),

  postCompletion: (args: { locationId: string; coords: [number, number]; accuracyMeters: number | null }) =>
    client.completions.checkIn(args),
  getCompletions: () => client.completions.list(),
  postShareBonus: (locationId: string, sharedPlatform?: string | null) =>
    client.completions.shareBonus({ locationId, sharedPlatform }),

  getReviews: (locationId: string) => client.reviews.list(locationId),
  postReview: (args: { locationId: string; rating: number; text?: string | null }) =>
    client.reviews.post(args),
  getMyReview: (locationId: string) => client.reviews.my(locationId),
  getMyReviews: () => client.reviews.all(),

  postReport: (args: { reviewId: string; authorId: string; content?: string }) =>
    client.moderation.report(args),
  postBlock: (args: { blockedUid: string }) => client.moderation.block(args),
  getBlocks: () => client.moderation.blocks(),
};
```

- [ ] **Step 3: Typecheck the app**

Run: `cd rings/mobile && npm run typecheck`
Expected: no errors. `FilmingLocation` already has `id, name, slug, lat, lng` (confirmed in `lib/models.ts`), satisfying `BaseLocation` structurally.

- [ ] **Step 4: Manual smoke test**

Run: `cd rings/mobile && npx expo start` — open the app, view a filming location detail (exercises `getLocation`), check in at a location if testable (exercises `postCompletion`), view/post a review (exercises `getReviews`/`postReview`), confirm no runtime errors.

- [ ] **Step 5: Commit**

```bash
git add mobile/lib/api
git commit -m "refactor: migrate rings-app onto @blacksands/client"
```

---

### Task 13: Live integration verification against a real API

Per stated preference: validate against `wrangler dev` and real requests rather than trusting unit tests alone for the cross-repo integration.

**Files:**
- Create: `enginev1/client/scripts/live-check.ts` (throwaway verification script, not part of the published package)

**Interfaces:**
- Consumes: `createClient` from `../src/client` directly (not `dist/`, so this exercises the current source).

- [ ] **Step 1: Start the API locally**

Run: `cd enginev1/api && npm run dev` (in one terminal, leave running — this is `wrangler dev`, hitting real Firestore/Firebase per the registry, per repo convention).

- [ ] **Step 2: Write the live-check script**

```ts
// enginev1/client/scripts/live-check.ts
import { createClient } from "../src/client";

const appId = process.argv[2];
if (appId !== "cones" && appId !== "rings") {
  console.error("Usage: tsx scripts/live-check.ts <cones|rings>");
  process.exit(1);
}

const client = createClient(appId, {
  baseUrl: "http://localhost:8787",
  getToken: async () => null, // public-only smoke check; auth'd checks need a real token, see Step 4
});

async function main() {
  const locations = await client.locations.list();
  console.log(`[${appId}] locations: ${locations.length}`);
  if (locations.length === 0) throw new Error("expected at least one location from the real registry");

  const first = locations[0] as { id: string };
  const detail = await client.locations.get(first.id);
  console.log(`[${appId}] location detail:`, (detail as any).name);

  const { reviews, avgRating } = await client.reviews.list(first.id);
  console.log(`[${appId}] public reviews for ${first.id}: ${reviews.length}, avg ${avgRating}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
```

- [ ] **Step 3: Run it against both real appIds**

Run:
```bash
cd enginev1/client
npx tsx scripts/live-check.ts cones
npx tsx scripts/live-check.ts rings
```
Expected: both print a non-zero location count and a location detail name, proving `createClient("cones", ...)` and `createClient("rings", ...)` both round-trip through the real `wrangler dev` instance, the real registry docs, and real Firestore — not mocks.

- [ ] **Step 4: Authenticated round-trip (manual, using a real test-user token)**

Obtain a real Firebase ID token for a test user in each app's Firebase project (e.g. via each app's existing sign-in flow in the simulator, then log `await auth.currentUser.getIdToken()` temporarily, or use the Firebase Auth REST `signInWithPassword` endpoint with a test account). Then run, per app:

```bash
node -e "
const { createClient } = require('./dist/index.cjs');
const client = createClient(process.argv[1], { baseUrl: 'http://localhost:8787', getToken: async () => process.argv[2] });
client.completions.list().then(r => console.log(JSON.stringify(r, null, 2))).catch(e => { console.error(e); process.exit(1); });
" cones "<PASTE_REAL_ID_TOKEN>"
```
Expected: `{ completions: [...], completedLocationIds: [...] }` for a real signed-in test user, confirming the `Authorization: Bearer` header round-trips through `wrangler dev`'s `verifyUser`. Repeat for `rings` with a rings test-user token.

- [ ] **Step 5: Clean up and commit the script only (not any pasted tokens)**

```bash
git add scripts/live-check.ts
git commit -m "test: add live wrangler-dev verification script for both appIds"
```

---

### Task 14: Final cleanup and verification

**Files:**
- No new files — verification pass across all four repos.

- [ ] **Step 1: Full test suite across all repos**

Run:
```bash
cd enginev1/api && npm test
cd ../client && npm test && npm run typecheck && npm run build
cd ../../cones/mobile && npm run typecheck && npm run lint
cd ../../rings/mobile && npm run typecheck && npm run lint
```
Expected: all green.

- [ ] **Step 2: Confirm no dangling references to the deleted files**

Run (from each app's `mobile` dir): `grep -rn "lib/api/transport\|lib/api/types\|lib/api/locations\|lib/api/completions\|lib/api/reviews\|lib/api/moderation" --include="*.ts" --include="*.tsx" .`
Expected: no matches (everything now goes through `lib/api/index.ts`, which is what `@/lib/api` resolves to).

- [ ] **Step 3: Confirm the package still builds clean from a fresh clone perspective**

Run: `cd enginev1/client && rm -rf dist node_modules && npm install && npm run build && npm test`
Expected: clean install and build with no reliance on stale `node_modules` state.

- [ ] **Step 4: Final commits**

If Step 1-3 required any fixes, commit them per-repo with a description of what was fixed. No new features here — this task is a verification gate, not a place to introduce changes.

---

## Next Steps (not part of this plan)

- Publish `@blacksands/client` to a private npm registry or GitHub Packages once a third app needs it, replacing the `file:` dependency.
- Drop the legacy `coneId`/`filmingLocationId` fields from review responses (Task 0 left them in additively) once both apps' installed base has migrated past the version that reads them.
- Extract the offline sync queue and `useMyCompletions`-style hooks into a shared `@blacksands/hooks` package — deliberately out of scope here per the "no business logic in the client" constraint.
- When a new app (Kai AKL, Guide AKL) migrates onto the engine, its `lib/api/index.ts` needs only: its own `appId` string, its own `getToken` from its own `auth.ts`, and its own location type — zero changes to `@blacksands/client` itself, which is the extraction's actual success criterion.

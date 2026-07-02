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
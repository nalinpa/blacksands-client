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
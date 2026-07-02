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
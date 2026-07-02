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
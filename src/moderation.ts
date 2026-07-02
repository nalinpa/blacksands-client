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
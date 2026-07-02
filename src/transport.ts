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
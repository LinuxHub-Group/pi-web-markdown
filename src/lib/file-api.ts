export class FileApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly recoveryId?: string;

  constructor(status: number, code: string, message: string, recoveryId?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.recoveryId = recoveryId;
  }
}

/** Only accept a successful JSON response. Never acknowledge an empty/HTML save response. */
export async function fileRequest<T>(endpoint: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint, body === undefined ? { cache: "no-store", signal } : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new FileApiError(response.status, data?.code ?? "", data?.error ?? `HTTP ${response.status}`, data?.recoveryId);
  }
  return data as T;
}

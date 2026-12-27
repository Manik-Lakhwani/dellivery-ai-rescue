const BASE_URL = process.env.TMS_BASE_URL;
const API_KEY = process.env.TMS_API_KEY;

export interface NdrCustomer {
  name: string | null;
  phone: string | null;
  preferred_language: string | null;
}

export interface NdrAddress {
  line1: string | null;
  city: string | null;
  pincode: string | null;
}

export interface NdrItem {
  sku: string | null;
  name: string | null;
  qty: number | null;
}

export interface NdrRecord {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: string;
  courier_remark: string | null;
  attempt_no: number;
  attempted_at: string;
  payment_mode: string;
  cod_amount: number;
  customer: NdrCustomer;
  address: NdrAddress;
  items: NdrItem[];
  status?: string;
}

export interface NdrResponse {
  data: NdrRecord[];
  page: number;
  per_page: number;
  total: number;
  next_page: number | null;
}

export class TmsHttpError extends Error {
  constructor(
    readonly status: number,
    message = `TMS request failed with HTTP ${status}`
  ) {
    super(message);
    this.name = "TmsHttpError";
  }
}

const requestTimestamps: number[] = [];
const MAX_REQUESTS_PER_MINUTE = 30;

async function waitForRateLimitSlot(): Promise<void> {
  while (true) {
    const now = Date.now();
    while (requestTimestamps.length > 0 && requestTimestamps[0] <= now - 60_000) {
      requestTimestamps.shift();
    }

    if (requestTimestamps.length < MAX_REQUESTS_PER_MINUTE) {
      requestTimestamps.push(now);
      return;
    }

    const oldest = requestTimestamps[0];
    await new Promise((resolve) => setTimeout(resolve, Math.max(oldest + 60_000 - now, 100)));
  }
}

function retryDelayMs(response: Response | undefined, attempt: number): number {
  if (response) {
    const retryAfter = response.headers.get("Retry-After");
    if (retryAfter) {
      const seconds = Number(retryAfter);
      if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;

      const retryDate = Date.parse(retryAfter);
      if (!Number.isNaN(retryDate)) return Math.max(retryDate - Date.now(), 0);
    }
  }

  return 500 * 2 ** attempt;
}

export async function tmsRequest<T>(
  path: string,
  options: RequestInit = {},
  idempotencyKey?: string
): Promise<T> {
  if (!BASE_URL || !API_KEY) {
    throw new Error("TMS environment variables are missing");
  }

  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${API_KEY}`);
  headers.set("Content-Type", "application/json");

  if (idempotencyKey) {
    headers.set("Idempotency-Key", idempotencyKey);
  }

  let lastError: unknown;

  for (let attempt = 0; attempt < 4; attempt++) {
    let response: Response | undefined;

    try {
      await waitForRateLimitSlot();
      response = await fetch(`${BASE_URL}${path}`, {
        ...options,
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });

      if (response.ok) {
        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.includes("application/json")) {
          throw new Error("TMS returned an unexpected response type");
        }

        return (await response.json()) as T;
      }

      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        throw new TmsHttpError(response.status);
      }

      lastError = new TmsHttpError(response.status);
    } catch (error) {
      if (error instanceof TmsHttpError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        throw error;
      }
      lastError = error;
    }

    if (attempt < 3) {
      console.warn("TMS request retry scheduled", {
        attempt: attempt + 1,
        status: response?.status,
      });
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(response, attempt)));
    }
  }

  throw lastError instanceof Error ? lastError : new Error("TMS request failed");
}

export async function getNdrEvents(
  page = 1,
  perPage = 50,
  status: "open" | "closed" = "open"
): Promise<NdrResponse> {
  const safePage = Number.isInteger(page) && page >= 1 ? page : 1;
  const safePerPage = Number.isInteger(perPage) && perPage >= 1 && perPage <= 100 ? perPage : 50;

  return tmsRequest<NdrResponse>(
    `/v1/ndr?status=${status}&page=${safePage}&per_page=${safePerPage}`
  );
}

export async function tmsRequestWithApiKey<T>(
  apiKey: string,
  path: string,
  options: RequestInit = {}
): Promise<T> {
  if (!BASE_URL) throw new Error("TMS environment variables are missing");
  if (!apiKey.trim()) throw new TmsHttpError(401, "TMS API key is required");

  const headers = new Headers(options.headers);
  headers.set("Authorization", `Bearer ${apiKey}`);
  headers.set("Content-Type", "application/json");

  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    let response: Response | undefined;
    try {
      await waitForRateLimitSlot();
      response = await fetch(`${BASE_URL}${path}`, {
        ...options,
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      });

      if (response.ok) {
        if (response.status === 204) return undefined as T;
        return (await response.json()) as T;
      }

      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        throw new TmsHttpError(response.status);
      }
      lastError = new TmsHttpError(response.status);
    } catch (error) {
      if (error instanceof TmsHttpError && error.status >= 400 && error.status < 500 && error.status !== 429) {
        throw error;
      }
      lastError = error;
    }

    if (attempt < 3) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(response, attempt)));
    }
  }

  throw lastError instanceof Error ? lastError : new Error("TMS request failed");
}

export async function findNdrByAwb(apiKey: string, awb: string): Promise<NdrRecord | null> {
  let page = 1;

  while (page) {
    const result = await tmsRequestWithApiKey<NdrResponse>(
      apiKey,
      `/v1/ndr?status=open&awb=${encodeURIComponent(awb)}&page=${page}&per_page=50`
    );

    const record = result.data.find((item) => item.awb === awb);
    if (record) return record;

    if (result.next_page == null) return null;
    page = result.next_page;
  }

  return null;
}

export interface TmsWriteResult {
  success?: boolean;
  data?: unknown;
}

export async function reattemptShipment(
  apiKey: string,
  awb: string,
  date: string,
  slot: "morning" | "afternoon" | "evening",
  note: string,
  idempotencyKey: string
): Promise<TmsWriteResult> {
  return tmsRequestWithApiKey<TmsWriteResult>(apiKey, `/v1/shipments/${encodeURIComponent(awb)}/reattempt`, {
    method: "POST",
    body: JSON.stringify({ date, slot, note }),
    headers: { "Idempotency-Key": idempotencyKey },
  });
}

export async function updateShipmentAddress(
  apiKey: string,
  awb: string,
  address: { line1: string; landmark?: string; city: string; pincode: string },
  idempotencyKey: string
): Promise<TmsWriteResult> {
  return tmsRequestWithApiKey<TmsWriteResult>(apiKey, `/v1/shipments/${encodeURIComponent(awb)}/address`, {
    method: "POST",
    body: JSON.stringify(address),
    headers: { "Idempotency-Key": idempotencyKey },
  });
}

export async function updatePaymentMode(apiKey: string, awb: string, mode: "prepaid", idempotencyKey: string): Promise<TmsWriteResult> {
  return tmsRequestWithApiKey<TmsWriteResult>(apiKey, `/v1/shipments/${encodeURIComponent(awb)}/payment-mode`, {
    method: "POST",
    body: JSON.stringify({ mode }),
    headers: { "Idempotency-Key": idempotencyKey },
  });
}

export async function confirmRto(apiKey: string, awb: string, reason: string, idempotencyKey: string): Promise<TmsWriteResult> {
  return tmsRequestWithApiKey<TmsWriteResult>(apiKey, `/v1/shipments/${encodeURIComponent(awb)}/rto`, {
    method: "POST",
    body: JSON.stringify({ reason }),
    headers: { "Idempotency-Key": idempotencyKey },
  });
}

export async function optOutShipment(apiKey: string, awb: string, idempotencyKey: string): Promise<TmsWriteResult> {
  return tmsRequestWithApiKey<TmsWriteResult>(apiKey, `/v1/shipments/${encodeURIComponent(awb)}/opt-out`, {
    method: "POST",
    body: "{}",
    headers: { "Idempotency-Key": idempotencyKey },
  });
}

export async function getPincodeServiceability(apiKey: string, pincode: string): Promise<unknown> {
  return tmsRequestWithApiKey<unknown>(apiKey, `/v1/pincodes/${encodeURIComponent(pincode)}`);
}

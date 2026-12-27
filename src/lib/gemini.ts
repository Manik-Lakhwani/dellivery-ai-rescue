import { GoogleGenAI } from "@google/genai";

const DEFAULT_MODEL = "gemini-3.8-flash";
const DEFAULT_TIMEOUT_MS = 15_000;

export class GeminiError extends Error {
  constructor(message: string, readonly statusCode?: number) {
    super(message);
    this.name = "GeminiError";
  }
}

export function getGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_MODEL;
}

function getApiKey(): string {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new GeminiError("Gemini API key is not configured", 503);
  }
  return apiKey;
}

function createClient(): GoogleGenAI {
  return new GoogleGenAI({ apiKey: getApiKey() });
}

function sanitizeError(error: unknown): GeminiError {
  if (error instanceof GeminiError) return error;

  const message = error instanceof Error ? error.message : "Gemini request failed";

  if (/timeout|timed out|aborted/i.test(message)) {
    return new GeminiError("Gemini request timed out", 504);
  }

  if (/401|403|unauthorized|permission/i.test(message)) {
    return new GeminiError("Gemini authentication failed", 502);
  }

  if (/429|quota|resource exhausted/i.test(message)) {
    return new GeminiError("Gemini service rate limit reached", 429);
  }

  if (/404|model/i.test(message)) {
    return new GeminiError("Gemini model is unavailable", 502);
  }

  return new GeminiError("Gemini request failed", 502);
}

export interface GeminiJsonOptions {
  timeoutMs?: number;
  temperature?: number;
  jsonSchema?: unknown;
}

export async function sendGeminiPrompt(
  prompt: string,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<string> {
  if (!prompt.trim()) {
    throw new GeminiError("Gemini prompt must not be empty", 400);
  }

  const client = createClient();

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const responsePromise = client.models.generateContent({
      model: getGeminiModel(),
      contents: prompt,
    });

    const response = await Promise.race([
      responsePromise,
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error("Gemini request timed out")), timeoutMs);
      }),
    ]);

    const text = response.text?.trim();
    if (!text) {
      throw new GeminiError("Gemini returned an empty response", 502);
    }

    return text;
  } catch (error) {
    throw sanitizeError(error);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

export async function sendGeminiJson<T>(
  prompt: string,
  options: GeminiJsonOptions = {}
): Promise<T> {
  if (!prompt.trim()) {
    throw new GeminiError("Gemini prompt must not be empty", 400);
  }

  const client = createClient();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const responsePromise = client.models.generateContent({
      model: getGeminiModel(),
      contents: prompt,
      config: {
        temperature: options.temperature,
        responseMimeType: "application/json",
        ...(options.jsonSchema
          ? { responseJsonSchema: options.jsonSchema }
          : {}),
      },
    });

    const response = await Promise.race([
      responsePromise,
      new Promise<never>((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error("Gemini request timed out")), timeoutMs);
      }),
    ]);

    const text = response.text?.trim();
    if (!text) {
      throw new GeminiError("Gemini returned an empty response", 502);
    }

    try {
      return JSON.parse(text) as T;
    } catch {
      throw new GeminiError("Gemini returned invalid JSON", 502);
    }
  } catch (error) {
    throw sanitizeError(error);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

import { createHash, randomUUID } from "node:crypto";

export function messageHash(text: string, eventId?: string): string {
  if (eventId?.trim()) {
    return createHash("sha256").update(`event:${eventId.trim()}`).digest("hex");
  }

  return createHash("sha256")
    .update(`text:${text.trim()}:request:${randomUUID()}`)
    .digest("hex");
}

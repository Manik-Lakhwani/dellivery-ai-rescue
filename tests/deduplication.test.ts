import test from "node:test";
import assert from "node:assert/strict";
import { messageHash } from "../src/lib/message-dedup.ts";

test("same event ID has stable dedupe identity", () => {
  assert.equal(messageHash("hello", "event-123"), messageHash("hello", "event-123"));
});

test("different event IDs remain distinct", () => {
  assert.notEqual(messageHash("hello", "event-123"), messageHash("hello", "event-456"));
});

test("direct repeated text gets a fresh request identity", () => {
  assert.notEqual(messageHash("hello"), messageHash("hello"));
});

import { afterEach, expect, test, vi } from "vitest";
import { CLERK_GET_TOKEN_TIMEOUT_MS, boundGetToken } from "./clerk-token";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("returns the token Clerk resolves in time, including a null", async () => {
  await expect(boundGetToken(async () => "token-123", 50)({ template: "convex" })).resolves.toBe("token-123");
  await expect(boundGetToken(async () => null, 50)({ template: "convex" })).resolves.toBeNull();
});

test("returns null instead of hanging when Clerk never settles", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const pending = boundGetToken(() => new Promise(() => {}))({ template: "convex" });
  await vi.advanceTimersByTimeAsync(CLERK_GET_TOKEN_TIMEOUT_MS + 1);
  await expect(pending).resolves.toBeNull();
});

test("a rejected or thrown token request resolves null without logging its contents", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const secret = "secret-claim@example.com";
  await expect(boundGetToken(() => { throw new Error(secret); }, 50)({})).resolves.toBeNull();
  await expect(boundGetToken(() => Promise.reject(new Error(secret)), 50)({})).resolves.toBeNull();
  expect(JSON.stringify(warn.mock.calls)).not.toContain(secret);
});

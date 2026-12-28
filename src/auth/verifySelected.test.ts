import { expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { verifySelected } from "./verifySelected";

it("binds separate challenges to each device and rejects a mismatched proof", async () => {
  const challenge = vi.fn(async ({factorId}) => ({data:{id:"challenge-"+factorId}}));
  const verify = vi.fn(async ({factorId, challengeId, code}) => ({
    error: challengeId !== "challenge-"+factorId || code !== (factorId === "primary" ? "123456" : "654321")
  }));
  const client = {auth:{mfa:{challenge,verify}}} as unknown as SupabaseClient;
  const active = async () => true;
  expect(await verifySelected(client,active,"primary","123456")).toBe(true);
  expect(await verifySelected(client,active,"backup","123456")).toBe(false);
  expect(await verifySelected(client,active,"backup","654321")).toBe(true);
  let count = 0;
  expect(await verifySelected(client,async () => ++count === 1,"backup","654321")).toBe(false);
  expect(verify).toHaveBeenCalledTimes(3);
});

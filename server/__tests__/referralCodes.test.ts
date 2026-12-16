import { describe, expect, it } from "vitest";
import { isUniqueViolation, referralCodeCandidates } from "../referralCodes";

describe("referral code candidates (Get my link on Promote)", () => {
  it("starts with the short code from the user id, as before", () => {
    expect(referralCodeCandidates("7d967509-aaaa-bbbb", () => "ab")[0]).toBe("P7D967509");
  });

  it("offers other codes when two ids start the same", () => {
    const first = referralCodeCandidates("demo-koper1", () => "ab");
    const second = referralCodeCandidates("demo-koper2", () => "cd");
    expect(first[0]).toBe(second[0]);
    expect(second).toContain("PDEMOKOPER2");
    expect(second[second.length - 1]).toBe("PDEMOKOPECD");
    expect(new Set(second).size).toBe(second.length);
  });

  it("knows a unique violation, also when wrapped", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation({ cause: { code: "23505" } })).toBe(true);
    expect(isUniqueViolation(new Error("boom"))).toBe(false);
  });
});

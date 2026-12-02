import { describe, expect, it } from "vitest";
import { describeDateOptionsLong, describeDateOptionsShort, sanitiseDateOptions, sanitisePickedOptions, tallyDateVotes } from "./ideaDates";

describe("idea date options (boards L1b, U8, SW4)", () => {
  it("keeps real days, drops nonsense, caps at four and gives ids", () => {
    const options = sanitiseDateOptions([
      { start: "2026-12-02", time: "19:00" },
      { start: "2026-12-05", time: "10:00" },
      { start: "2026-13-40" },
      { start: "2026-12-02", time: "19:00" },
      { start: "2026-12-06", time: "25:00" },
      { start: "2026-12-07" },
      { start: "2026-12-08" },
    ]);
    expect(options.map((option) => option.id)).toEqual(["o1", "o2", "o3", "o4"]);
    expect(options[2]).toMatchObject({ start: "2026-12-06", time: null });
  });

  it("keeps a period's end only when it is not before the start", () => {
    expect(sanitiseDateOptions([{ start: "2026-12-10", end: "2026-12-14" }, { start: "2026-12-10", end: "2026-12-01" }]))
      .toEqual([{ id: "o1", start: "2026-12-10", end: "2026-12-14", time: null }, { id: "o2", start: "2026-12-10", end: null, time: null }]);
  });

  it("says it short on the card and long in the review", () => {
    const options = sanitiseDateOptions([{ start: "2026-12-02", time: "19:00" }, { start: "2026-12-05" }, { start: "2026-12-06" }]);
    expect(describeDateOptionsShort(options)).toBe("3 date options");
    expect(describeDateOptionsLong(options)).toBe("Wed 2 Dec · 19:00, Sat 5 Dec or Sun 6 Dec");
  });

  it("counts the votes, best fit first, and ignores unknown picks", () => {
    const options = sanitiseDateOptions([{ start: "2026-12-02" }, { start: "2026-12-05" }]);
    const tally = tallyDateVotes(options, [{ pickedOptionIds: ["o2"] }, { pickedOptionIds: ["o2", "o1", "o2"] }, { pickedOptionIds: ["x"] }]);
    expect(tally.map(({ option, votes }) => [option.id, votes])).toEqual([["o2", 2], ["o1", 1]]);
    expect(sanitisePickedOptions(options, ["o1", "zz", "o1"])).toEqual(["o1"]);
  });
});

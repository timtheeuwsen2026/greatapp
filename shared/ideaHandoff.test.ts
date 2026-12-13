import { describe, expect, it } from "vitest";
import {
  EMPTY_IDEA,
  buildConcept,
  buildIdeaDraftFields,
  emptySlot,
  ideaInputFromDraft,
  ideaMinimumGroupFields,
  sanitiseConcept,
  validateIdeaBasics,
  type IdeaInput,
} from "./conceptIdea";
import {
  carryIdeaIntoBuilder,
  ideaInviteStatusLabel,
  ideaInviteToPartnerEntry,
  mergeIdeaInviteEntries,
  needForReply,
  partnerDealFromIdea,
} from "./ideaHandoff";
import { descriptionProblem, titleOutsideRule, titleProblem, titleRuleHint } from "./eventTextRules";
import { sanitisePartnerEntries, validatePartnerEntry } from "./eventPartners";

const TODAY = "2026-12-13";
const idea = (changes: Partial<IdeaInput> = {}): IdeaInput => ({ ...EMPTY_IDEA, title: "Sunrise swim and breakfast", dateMode: "open", ...changes });

describe("one title rule in both builders (Tim, 11 Dec, point 1)", () => {
  it("asks for 10 to 120 characters, in plain words", () => {
    expect(titleProblem("")).toBe("Give it a title.");
    expect(titleProblem("Sea swim")).toBe("Make the title at least 10 characters. It has 8 now.");
    expect(titleProblem("Sunset run")).toBeNull();
    expect(titleProblem("x".repeat(120))).toBeNull();
    expect(titleProblem("x".repeat(121))).toContain("Keep the title to 120 characters");
  });

  it("says the rule while people type, and warns only outside it", () => {
    expect(titleRuleHint("")).toBe("10 to 120 characters.");
    expect(titleRuleHint("Sea swim")).toBe("10 to 120 characters. 8 so far.");
    expect(titleOutsideRule("Sea swim")).toBe(true);
    expect(titleOutsideRule("")).toBe(false);
    expect(titleOutsideRule("Sunday sea swim")).toBe(false);
  });

  it("the idea refuses a short title on its first screen, not at publish", () => {
    expect(validateIdeaBasics(idea({ title: "Swim" }), TODAY).title).toBe("Make the title at least 10 characters. It has 4 now.");
    expect(validateIdeaBasics(idea({ title: "Sunday sea swim" }), TODAY).title).toBeUndefined();
  });

  it("the full description needs 50 characters", () => {
    expect(descriptionProblem("Swim at sunrise.")).toContain("at least 50 characters");
    expect(descriptionProblem("x".repeat(50))).toBeNull();
  });
});

describe("the idea's answers land in the builder's own fields", () => {
  it("the one line is the card's short description and starts the full description", () => {
    const fields = buildIdeaDraftFields(idea({ oneLiner: " Swim at sunrise, breakfast after. " }));
    expect(fields.shortDescription).toBe("Swim at sunrise, breakfast after.");
    expect(fields.description).toBe("Swim at sunrise, breakfast after.");
  });

  it("saving the idea again keeps a full description written in the builder", () => {
    const draft = {
      title: "Sunrise swim and breakfast",
      shortDescription: "Swim at sunrise, breakfast after.",
      description: "Swim at sunrise, breakfast after. We meet at the lifeguard tower and swim 1 km along the beach.",
      concept: buildConcept(idea({ oneLiner: "Swim at sunrise, breakfast after." })),
    };
    const input = ideaInputFromDraft(draft)!;
    expect(input.oneLiner).toBe("Swim at sunrise, breakfast after.");
    expect(buildIdeaDraftFields(input).description).toBe(draft.description);
  });

  it("an idea saved before reads its one line back from the full description", () => {
    const draft = { title: "Sunrise swim and breakfast", description: "Swim at sunrise.", shortDescription: "", concept: buildConcept(idea()) };
    const input = ideaInputFromDraft(draft)!;
    expect(input.oneLiner).toBe("Swim at sunrise.");
    expect(buildIdeaDraftFields(input).description).toBe("Swim at sunrise.");
  });

  it("carries the minimum group, within the builder's 2 to 50", () => {
    expect(buildIdeaDraftFields(idea({ groupSizeMin: "10" }))).toMatchObject({ mvgEnabled: true, mvgMinimumSize: 10 });
    expect(ideaMinimumGroupFields(80)).toEqual({ mvgEnabled: true, mvgMinimumSize: 50 });
    // One person is no minimum at all.
    expect(ideaMinimumGroupFields(1)).toEqual({ mvgEnabled: false });
    // No minimum given: the builder's own setting is left alone.
    const none = buildIdeaDraftFields(idea());
    expect("mvgMinimumSize" in none).toBe(false);
    expect("mvgEnabled" in none).toBe(false);
  });

  it("a place that is not a Great venue keeps its name, city and pin as a Manual Address", () => {
    const fields = buildIdeaDraftFields(idea({
      place: "Platja de la Mar Bella, Barcelona", placeCity: "Barcelona", placeLat: 41.3995, placeLng: 2.2085,
    }));
    expect(fields).toMatchObject({
      venueType: "outdoor",
      location: "Platja de la Mar Bella, Barcelona",
      city: "Barcelona",
      latitude: 41.3995,
      longitude: 2.2085,
      selectedVenueId: null,
    });
  });

  it("keeps what the builder already took over when the idea is saved again", () => {
    const concept = { ...buildConcept(idea()), handoff: { carried: true, inviteTokens: ["tok1"] } };
    const input = ideaInputFromDraft({ title: "Sunrise swim and breakfast", concept })!;
    expect(buildIdeaDraftFields(input).concept.handoff).toEqual({ carried: true, inviteTokens: ["tok1"] });
    expect(sanitiseConcept({ ...concept, handoff: { carried: "yes", inviteTokens: [1, "", "tok2"] } })!.handoff).toEqual({ inviteTokens: ["tok2"] });
  });
});

describe("carryIdeaIntoBuilder: ideas saved before, opened in the builder", () => {
  const oldDraft = () => ({
    title: "Sunrise swim and breakfast",
    description: "Swim at sunrise, breakfast after.",
    shortDescription: "",
    venueType: "catalog",
    selectedVenueId: null,
    location: "Platja de la Mar Bella, Barcelona",
    mvgMinimumSize: 6,
    concept: buildConcept(idea({ groupSizeMin: "10", place: "Platja de la Mar Bella, Barcelona" })),
  });

  it("copies the minimum, the one line and the outside place once", () => {
    const patch = carryIdeaIntoBuilder(oldDraft())!;
    expect(patch).toMatchObject({
      mvgEnabled: true,
      mvgMinimumSize: 10,
      shortDescription: "Swim at sunrise, breakfast after.",
      venueType: "outdoor",
    });
    expect(patch.concept.handoff).toEqual({ carried: true });
    // Once carried, never again: a change made in the builder stays.
    expect(carryIdeaIntoBuilder({ ...oldDraft(), ...patch, mvgMinimumSize: 6 })).toBeNull();
  });

  it("never overwrites what the builder changed", () => {
    const patch = carryIdeaIntoBuilder({
      ...oldDraft(),
      mvgMinimumSize: 12,
      shortDescription: "Own line",
      venueType: "manual",
    })!;
    expect(patch.mvgMinimumSize).toBeUndefined();
    expect(patch.shortDescription).toBeUndefined();
    expect(patch.venueType).toBeUndefined();
  });

  it("leaves a Great venue and a draft that is not an idea alone", () => {
    expect(carryIdeaIntoBuilder({ ...oldDraft(), selectedVenueId: "demo-venue-raro" })!.venueType).toBeUndefined();
    expect(carryIdeaIntoBuilder({ title: "Plain event", mvgMinimumSize: 6 })).toBeNull();
  });
});

describe("the idea's invites as partners (type and deal mapped)", () => {
  const slot = (need: Parameters<typeof emptySlot>[0], changes: Record<string, unknown> = {}) => ({ ...emptySlot(need), ...changes });

  it("maps each need to the builder's partner type and deal", () => {
    expect(partnerDealFromIdea("promoter", slot("promoter", { commissionPct: 12 }))).toMatchObject({
      partnerType: "affiliate", dealType: "commission_per_ticket", terms: { commissionPct: 12 },
    });
    expect(partnerDealFromIdea("community", slot("community", { earn: "commission_per_ticket", commissionPct: 8 }))).toMatchObject({
      partnerType: "community", dealType: "commission_per_ticket", terms: { commissionPct: 8 },
    });
    expect(partnerDealFromIdea("community", slot("community", { earn: "member_discount" }))).toMatchObject({
      partnerType: "community", dealType: "member_discount",
    });
    expect(partnerDealFromIdea("sponsor", slot("sponsor", { need: "Cold brew", giveBack: "Logo on the poster" }))).toMatchObject({
      partnerType: "sponsor_brand", dealType: "brand_barter", terms: { productDescription: "They give: Cold brew. You give back: Logo on the poster" },
    });
    expect(partnerDealFromIdea("service_provider", slot("service_provider", { service: "Photographer", servicePay: "barter" }))).toMatchObject({
      partnerType: "service_provider", dealType: "brand_barter", terms: { productDescription: "Photographer" },
    });
    expect(partnerDealFromIdea("service_provider", slot("service_provider", { servicePay: "content_license" }))).toMatchObject({
      dealType: "content_license",
    });
    expect(partnerDealFromIdea("venue", slot("venue"))).toBeNull();
  });

  it("takes the closest deal where the builder has none, and says so", () => {
    const perPerson = partnerDealFromIdea("community", slot("community", { earn: "per_person", amountPerPerson: 2 }))!;
    expect(perPerson).toMatchObject({
      dealType: "milestone_barter",
      terms: { milestoneAttendeeTarget: 1, milestoneRewardTickets: 1, milestoneRewardDescription: "€2.00" },
    });
    expect(perPerson.terms.notes).toContain("€2.00 per person who checks in");
    const fee = partnerDealFromIdea("service_provider", slot("service_provider", { service: "DJ", servicePay: "fee", feeAmount: 150 }))!;
    expect(fee).toMatchObject({ dealType: "content_license", terms: { licenseSubtype: "flat_fee", amount: 150 } });
    // A complete deal the organiser can publish without retyping it.
    const entry = sanitisePartnerEntries([{ id: "x", name: "DJ Sol", status: "invited", source: "platform", ...fee }])[0];
    expect(validatePartnerEntry(entry)).toEqual([]);
  });

  it("keeps the invite's token, account and status, and names it", () => {
    const entry = ideaInviteToPartnerEntry(
      { id: "inv-1", partnerType: "promoter", token: "tok123", invitedUserId: "user-9", status: "opened" },
      slot("promoter"),
      "Marta",
    )!;
    expect(entry).toMatchObject({
      id: "idea-inv-1",
      partnerType: "affiliate",
      name: "Marta",
      partnerUserId: "user-9",
      source: "platform",
      status: "invited",
      inviteToken: "tok123",
      terms: { commissionPct: 10 },
    });
    expect(ideaInviteToPartnerEntry({ id: "inv-2", partnerType: "community", token: "t2", email: "club@example.com" }, slot("community"), null)!)
      .toMatchObject({ name: "club@example.com", email: "club@example.com", source: "invite_link" });
    expect(ideaInviteToPartnerEntry({ id: "inv-3", partnerType: "venue", token: "t3" }, slot("venue"), "Raro")).toBeNull();
    expect(ideaInviteStatusLabel("declined")).toBe("Said no");
  });

  it("merges into the list once, keeps the organiser's edits and removals, and follows a no", () => {
    const fromIdea = [
      ideaInviteToPartnerEntry({ id: "a", partnerType: "promoter", token: "ta", status: "email_sent" }, slot("promoter"), "Marta")!,
      ideaInviteToPartnerEntry({ id: "b", partnerType: "sponsor", token: "tb", status: "declined" }, slot("sponsor"), "Brand")!,
    ];
    const first = mergeIdeaInviteEntries([], fromIdea, []);
    expect(first.changed).toBe(true);
    expect(first.entries.map((entry) => entry.inviteToken)).toEqual(["ta"]);
    expect(first.handledTokens.sort()).toEqual(["ta", "tb"]);

    // The organiser changed the commission: kept.
    const edited = first.entries.map((entry) => ({ ...entry, terms: { ...entry.terms, commissionPct: 15 } }));
    const again = mergeIdeaInviteEntries(edited, fromIdea, first.handledTokens);
    expect(again.changed).toBe(false);
    expect(again.entries[0].terms.commissionPct).toBe(15);

    // Removed by the organiser: stays removed.
    expect(mergeIdeaInviteEntries([], fromIdea, first.handledTokens).entries).toEqual([]);

    // Marta says no later: her entry follows.
    const no = [{ ...fromIdea[0], status: "declined" as const }];
    expect(mergeIdeaInviteEntries(edited, no, first.handledTokens).entries[0].status).toBe("declined");
  });

  it("reads a board reply's kind from who replied", () => {
    expect(needForReply({ responderRole: "venue_provider" }, ["venue", "sponsor"])).toBe("venue");
    expect(needForReply({ responderRole: "promoter" }, ["community"])).toBe("promoter");
    expect(needForReply({ responderRole: "creator" }, ["venue", "sponsor"])).toBe("sponsor");
    expect(needForReply({ responderRole: "participant" }, ["sponsor", "community"])).toBe("community");
  });
});

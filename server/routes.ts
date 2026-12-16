import { getTicketAddons, quoteAddonChoices, bookingAddonFields, addonMetadata, addonItemsFromMetadata, AddonSelectionError, venuePricedAddonCents } from "@shared/addonChoices";
import { eventFeeRates, feeSnapshotFromMetadata } from "@shared/platformFees";
import { acceptedPartnerCommissionPct, partnerMemberDiscount, partnerShareUrl } from '@shared/partnerPromotion';
import { venueInviteTerms, savedVenueInviteTerms } from '@shared/venueInviteTerms';
import type { Express } from "express";
import express from "express";
import { createServer, type Server } from "http";
import fs from "fs";
import path from "path";
import { randomBytes } from "crypto";
import Stripe from "stripe";
// Shared, pre-validated client. Importing it also runs the secret-key check,
// so a key pasted with a trailing newline fails at boot with a message naming
// the problem, rather than as an opaque StripeConnectionError at checkout.
import { stripe } from "./stripeClient";
import multer from "multer";
import { fileTypeFromBuffer } from "file-type";
import { storage } from "./storage";
import { availableBookingQuantity, BookingCapacityError, isActiveRegistration, ticketId, ticketRegistrationCounts, withTicketCapacity } from "@shared/ticketAvailability";
import { db } from "./db";
import { paymentDifferences, venueContracts } from "@shared/schema";
import { suggestedCityForIp, visitorIp } from "./visitorCity";
import { adminCityFrom, onlyCity } from "./adminCity";
import { ALL_CITIES, cityOfEvent, countEventsByCity, inCity, normalizeCityName } from "@shared/cities";
import { discountLinks, bookings, platformSettings, experiences, experienceMessages, experienceChatReads, users, participantProfiles, participantRoles, communityApplications, venues, serviceProviders, venueOffers, venueFlashDeals, reviews, creatorAttendanceMilestones, attendanceMilestoneUnlocks, creatorProfiles } from "@shared/schema";
import { eq, and, or, desc, asc, inArray, gt, gte, sql, ilike, ne, isNull } from "drizzle-orm";
import { z } from "zod";
import { paymentService } from "./payments";
import { initializeWebSocket, broadcastMVGUpdate, broadcastChatMessage } from "./websocket";
import { getSupabaseAdminClient, isAuthenticated, optionalAuth } from "./supabaseAuth";
import { notificationService, formatPromotionDealSummary } from "./notifications";
import { getLastEmailAttemptAt } from "./emailDeliveryLedger";
import { registerOGRoutes } from "./og";
import { registerAppLinkRoutes } from "./appLinks";
import { registerMapsConfigRoutes } from "./mapsConfig";
import { registerAccountDeletionRoutes } from "./accountDeletion";
import { registerActivityFeedRoutes } from "./activityFeed";
import { registerProfileAndSlotRoutes } from "./profilesAndSlots";
import { EVENT_DESCRIPTION_MIN, EVENT_TITLE_MIN, descriptionProblem, titleProblem } from "@shared/eventTextRules";
import { followIdeaInviteOnEvent, ideaInvitesForPartnerHome, isIdeaInviteToken, registerIdeaPartnerRoutes } from "./ideaPartners";
import { slotEvents } from "./slotCheckout";
import { removeVenue, venueRemovalMessage } from "./venueRemoval";
import { canHostEvents, hasPaidTickets, PAID_EVENT_HOSTS_ONLY_MESSAGE, partnerAccessRole, resolvePartnerAccess, shouldAutoApproveCreator } from "@shared/partnerAccess";
import { registerPushRoutes } from "./pushRoutes";
import { BLOCKED_MESSAGE, blockedUserIds, isBlockedEitherWay, registerReportRoutes, withoutBlocked } from "./reportRoutes";
import { registerSuspensionRoutes } from "./userSuspension";
import { registerAdminProfileRoutes } from "./adminProfiles";
import { registerPromoteRoutes } from "./promoteRoutes";
import { rolesForUser } from "./accountRoles";
import { ensureDealRoomRow, noticeNewDealRoomMessage, registerDealThreadRoutes } from "./dealThreads";
import { registerMatchRoutes } from "./match";
import { matchesStandingPreferences } from "@shared/collabSuggestions";
import { dealRooms, dealRoomMessages, dealRoomReads } from "@shared/schema";
import type { Booking, CreatorProfile, Experience } from "@shared/schema";
import { 
  insertCommunityApplicationSchema, 
  insertParticipantProfileSchema, 
  insertCreatorProfileSchema, 
  insertPromoterProfileSchema,
  insertVenueAvailabilitySchema,
  insertExperienceDraftSchema,
  validateExperienceDraftForPublish,
  roomSchema,
  itinerarySchema,
  roleSchema,
  extendedInsertVenueSchema,
  venueFlashDealInputSchema
} from "@shared/schema";
import { ObjectStorageService, ObjectNotFoundError } from "./objectStorage";
import { uploadImageToSupabase, uploadDocumentToSupabase } from "./supabaseStorage";
import { generateItinerary } from "./openai";
import { calculateBookingCommission, lockCommissionsForExperience, updateCommissionStatus, voidCommissionsForExperience } from "./commissionService";
import { handleStripeWebhook, finalizePromotionSponsorshipSession, finalizeVenueSponsorshipSession } from "./stripe-webhook";
import { executeExperiencePayout, payScheduledPayoutNow, scheduleExperiencePayout, settlePayoutIfFullyPaid } from "./payout-scheduler";
import { isExperiencePayoutEligible, sumBookingPayoutGrossCents } from "./payoutRules";
import {
  calculateTicketDeduction,
  normalizeTicketQuantity,
  sumBookingTicketQuantity,
} from "@shared/ticketDeduction";
import { normalizePromotionCounterTerms } from "./promotionDealRules";
import { normalizeCurrency, resolveBookingGrossValue, summarizeImpactEarnings } from "./impactLedger";
import { isVenueDealModel, isVenueDealSelectable, normalizeVenueDealTerms } from "./venueDealRules";
import {
  describeDealForCards,
  noticeOrganiserOfVenueBid,
  noticeVenueOfOrganiserAnswer,
  notifyOrganiserOfVenueAnswer,
  notifyOrganiserOfVenueCounter,
  notifyVenueOfChangedOffer,
  notifyVenueOfNewOffer,
  offerTermsSnapshot,
  organiserDisplayName,
} from "./venueNotices";
import { loadOrganiserProfile } from "./organiserName";
import { describeVenueDealTerms, venueDealAddons } from "@shared/venueDealCard";
import { buildEventOrders, buildPartnerOrders, eventOrderTotals } from "@shared/eventOrders";
import { eventPhase, eventTimeZone, formatEventStart, formatEventWhen, formatInZone, payoutDueAt } from "@shared/eventTime";
import { agreementLines, buildVenueAgreement } from "@shared/venueAgreement";
import { renderTextPdf } from "./simplePdf";
import {
  normalizeVenueDealModel,
  getVenueDealTermsKey,
  validateExperienceVenueDeal,
  calculateVenueEarnings,
  canSelectVenueDeal,
  getVenueDealLabel,
  dealCurrencySymbol,
  formatVenueDealSummary,
  getVenueDealSelectionError,
  isUntrackedVenueDeal,
  UNTRACKED_DEAL_LOCKED_MESSAGE,
} from "@shared/venueDealModels";
import {
  buildBookingAddonRecord,
  calculateBookingTotal,
  clampAddonQuantity,
  getTicketAddon,
} from "@shared/ticketAddons";
import { normalizeAddonDiscountPct, syncSkuAddonsWithCatalog } from "@shared/venueAddonPricing";
import { validateExperienceDealTerms } from "@shared/dealTermGuards";
import { EVENT_HAS_PASSED_MESSAGE, bookingClosedMessage, hasExperiencePassed } from "@shared/eventLifecycle";
import {
  assessBookingCancellation,
  bookingCancellationGate,
  cancellationCurrency,
  cancellationRefusalMessage,
  decideIntentCancellation,
  formatCancellationAmount,
  GROUP_CONFIRMED_DURING_CANCEL_MESSAGE,
  isBookingCancelled,
  isCapturedPaymentRefundable,
  isGroupBalanceHold,
  isLiveStripeIntentId,
  PAYMENT_PROCESSING_MESSAGE,
  PAYOUT_COUNTED_BOOKING_STATUSES,
  unreleasedHoldNotice,
  type IntentCancellationAction,
} from "@shared/bookingCancellation";
import {
  depositAfterDiscount,
  discountAmountForUnitPrice,
  discountLinkUrl,
  discountSpotsLeft,
  formatDiscount,
  resolveDiscountLink,
} from "@shared/discountLinks";
import {
  sanitiseCategories,
  sanitiseOpenPeriods,
  sanitiseQuietSlots,
  sanitiseTripLengths,
  sanitiseVibes,
} from "@shared/partnerTaxonomy";
import { findDealConflicts } from "@shared/dealExclusions";
import {
  formatCollabDateRange,
  formatCollabGroupSize,
  formatCollabPeriod,
  resolveCollabExpiry,
  venueMatchesCollabIdea,
} from "@shared/collabMatching";
import {
  PARTNER_TYPES,
  generatePartnerToken,
  isPartnerType,
  partnerDealLabel,
  partnerTermSummary,
  partnerTypeLabel,
  refCodeFromName,
  sanitisePartnerEntries,
} from "@shared/eventPartners";
import {
  canUseCommercially,
  canViewContent,
  isContentScope,
  sanitiseLicense,
} from "@shared/contentLicensing";
import {
  describeDealPreferences,
  sanitiseDealPreferences,
  sanitiseSeekingTypes,
  sanitiseTypeDetails,
  suggestedDealTypeFor,
} from "@shared/collabIdeaOptions";
import {
  calculateAverageTurnout,
  isAttendanceStatus,
  summariseEventAttendance,
} from "@shared/attendance";
import {
  buildProposedPerkTerms,
  formatPerkForVenue,
} from "@shared/perkApproval";
import { resolveEventCapacity, summariseTicketTypes } from "@shared/inviteContext";
import { summariseReviewScore } from "@shared/reviewScore";
import { resolveUniqueExperienceSlug } from "./experienceSlug";
import {
  getAttendanceCounts,
  getAttendanceCountsForUsers,
  getMilestoneProgress,
  recordAttendanceUnlocks,
} from "./attendanceMilestones";
import { getRoleApplicationBlockReason } from "./participantRoleRules";
import { buildIcalFeed, startOfUtcDay } from "./ical";
import { toCalendarDate } from "@shared/calendarDates";
import { sanitiseConcept } from "@shared/conceptIdea";
import { currentCategory, isActivity } from "@shared/eventCategories";
import { redactPartnerSecrets } from "@shared/partnerPrivacy";
import { partnerRowForViewer, summarisePartnerPeople } from "@shared/partnerPeople";
import { venueSubmitProblems } from "@shared/venueSubmitReadiness";
import { autoApprovedVenueUpdate, venueSubmitOutcome } from "@shared/venueAutoApproval";
import { venueDraftUpdate } from "./venueDraftSave";
import { adminDraftItems } from "./adminDrafts";
import { summariseVenueSales } from "@shared/venueSales";
import { listPaymentDifferences, runPaymentCheck } from "./paymentCheck";
import { countsTowardsGroup, countsTowardsMinimum, groupPaymentPromise } from "@shared/groupCount";
import { describeInviteHold, invitedSlotHold, invitesSomeoneSpecific, openPartnerTypes } from "@shared/invitedSlotHold";
import { openBalanceCheckout } from "./tripBalance";
import { getOrCreateStripeCustomer, tripBalanceContext } from "./trip-balance-scheduler";
import { remindPayoutAccountSetup } from "./payoutSetupReminders";
import { buildPayoutOverview } from "./payoutOverview";
import { resolvePartnerPayoutAccount } from "./partnerPayoutAccount";
import { cancelEventAndRefund } from "./eventCancellation";
import { eventPayoutStage } from "@shared/payoutStage";
import { isPublicExperienceListable } from "@shared/publicExperienceVisibility";
import {
  ensureIcalExportToken,
  syncVenueIcalFeeds,
  findVenueDateConflicts,
  getConfirmedVenueEvents,
  blockVenueDatesForExperience,
  releaseVenueDatesForExperience,
} from "./icalSync";
import {
  calculateMvgDeadline,
  normalizeMvgDeadlineDays,
} from "./mvgDeadlineRules";
import { normalizeBuilderParticipantRoles } from "./participantRoleSync";
import { getDepositSchedule, isSingleDayExperience } from "@shared/depositRules";
import { scheduleCommunityHubUnreadJob, scheduleCreatorHubNudgeJob } from "./emailJobScheduler";
import { sendBookingNotificationsAfterPayment } from "./bookingEmailOrchestrator";
import { registerBookingFinalizer } from "./bookingFinalizer";
import { summarizeCreatorEarnings } from "./creatorEarnings";
import { summariseOrganiserMoney } from "./organiserMoney";
import { registerIdeaRoutes, registerSavedEventRoutes } from "./ideaJoins";
import { registerStarterIdeaRoutes } from "./starterIdeas";
import { registerCollabBoardCardRoutes } from "./collabBoardCards";
import { sanitiseDateOptions } from "@shared/ideaDates";
import { isEventRepeat, repeatDays } from "@shared/eventRepeat";
import { countsAsBooked, eventMoneyState, isCountedTestBooking } from "@shared/organiserMoney";
import { persistInlineImageFields } from "./inlineImages";
import { isActivePostCheckoutBooking } from "./referralBookingRules";
import {
  getEmailPreferenceSettings,
  unsubscribeFromOptionalEmail,
  updateEmailPreferenceSettings,
} from "./emailPreferences";
import { verifyEmailPreferenceToken } from "./emailPreferenceTokens";
import {
  buildAppAuthActionUrl,
  getConfiguredPublicAppBaseUrl,
  getPublicAppBaseUrl,
} from "./publicUrl";
import { isSafeImageUrl, safeImageUrl, withSafeImageFields } from "@shared/imageUrl";
import { paidTicketPriceProblems } from "@shared/paidTicketPrice";

// ─── Base URL Helper ─────────────────────────────────────────────────────────
// Returns the canonical public URL for the app.
// Priority:
//   1. VITE_APP_BASE_URL env var  (same var used by the Vite client — one source of truth)
//   2. APP_BASE_URL env var       (legacy alias kept for backward compat)
//   3. Derived from the incoming request (works out of the box in dev)
function getAppBaseUrl(req: any): string {
  return getPublicAppBaseUrl(req);
}

const FIXED_PLATFORM_FEE_PCT = 15;
const ACTIVE_PARTICIPANT_BOOKING_STATUSES = new Set([
  "pending",
  "deposit_authorized",
  "deposit_paid",
  "confirmed",
  "fully_paid",
]);

function isActiveParticipantBooking(status: string | null | undefined): boolean {
  return ACTIVE_PARTICIPANT_BOOKING_STATUSES.has(status || "");
}

function parseRequestedTicketQuantity(value: unknown): number | null {
  const quantity = Number(value ?? 1);
  return Number.isInteger(quantity) && quantity > 0 ? quantity : null;
}

async function getAvailableTicketQuantity(
  experienceId: string,
  ticketSkuId: string | null,
): Promise<number | null> {
  const experience = await storage.getExperience(experienceId);
  if (!experience) return 0;
  const existingBookings = await storage.getBookingsByExperience(experienceId);
  return availableBookingQuantity(experience, existingBookings, ticketSkuId);
}

/**
 * Add-ons already sold against one ticket.
 *
 * Counted apart from attendance: a creator may put 32 coffees behind an event
 * 80 people are coming to, so the add-on runs out long before the tickets do.
 */
async function getSoldAddonQuantity(
  experienceId: string,
  ticketSkuId: string | null,
  addonId?: string,
): Promise<number> {
  if (!ticketSkuId) return 0;

  const existingBookings = await storage.getBookingsByExperience(experienceId);
  return existingBookings.reduce((total, booking: any) => {
    if (!isActiveParticipantBooking(booking.status)) return total;
    if (booking.ticketSkuId !== ticketSkuId) return total;
    const quantity = addonId && Array.isArray(booking.addonItems) && booking.addonItems.length
      ? booking.addonItems.filter((item: any) => item.id === addonId).reduce((sum: number, item: any) => sum + Number(item.quantity || 0), 0)
      : addonId && addonId !== 'legacy' ? 0 : Number(booking.addonQuantity);
    return total + (Number.isInteger(quantity) && quantity > 0 ? quantity : 0);
  }, 0);
}

/**
 * A payout failure, in words the organiser can do something with.
 *
 * Stripe's messages are addressed to whoever runs the platform account — they
 * talk about balances and dashboard settings an organiser has no access to.
 * Showing them raw would be worse than showing nothing: it reads as the
 * organiser's own account being broken.
 *
 * Every branch here says who has to act. Most of the time it is us.
 */
function explainPayoutFailure(raw: unknown): string {
  const message = String(raw ?? "").trim();
  if (!message) return "The payout did not complete. We are looking into it.";

  // The platform's balance was empty when the transfer ran — almost always
  // because automatic payouts are sweeping the account before transfers fire.
  if (/insufficient funds/i.test(message)) {
    return "This payout could not be sent because of a problem on our side, not yours. "
      + "We have been notified and will release it — your balance is not lost.";
  }

  // A recipient has not finished Stripe onboarding. The scheduler halts the
  // whole payout rather than quietly keeping their share.
  if (/no connected stripe account/i.test(message)) {
    return "Someone due a share of this event has not finished connecting their payout "
      + "account yet, so we have held the whole payout rather than split it incorrectly.";
  }

  if (/capabilities|charges_enabled|payouts_enabled|verification/i.test(message)) {
    return "Your connected Stripe account is not able to receive transfers yet. "
      + "Opening Stripe from the Payouts card usually shows what is outstanding.";
  }

  return "The payout did not complete. We have been notified and will release it.";
}

function applyMarketplaceEconomics(input: any = {}) {
  const model = input.venueCompensationModel || "access_only";

  // Which deals legitimately carry a percentage.
  //
  // This used to be `model === "revenue_share"` and zeroed the share for
  // everything else — including Commitment Fee + Revenue Split, which is the
  // one deal that carries *both* a percentage and a fee. A venue that agreed
  // 20% plus a EUR 50 commitment had its 20% written to the database as zero
  // the moment the event was published, and there is no second copy of that
  // number anywhere.
  //
  // Read from the deal definitions rather than a literal, so a deal added to
  // the vocabulary later cannot be silently zeroed the same way.
  const percentageDeals = new Set(["revenue_share", "commitment_plus_revenue_share"]);
  const revenueSharePct = percentageDeals.has(String(normalizeVenueDealModel(model) ?? model))
    ? parseFloat(String(input.venueRevenueSharePct ?? input.venueRevenuePercentage ?? 0))
    : 0;
  const participantReferralDealType = input.participantReferralDealType ?? null;
  const participantReferralCommissionPct = numberOrZero(
    input.participantReferralCommissionPct
  );
  const derivedPromotionDealType = input.promotionDealType
    ?? null;
  const isCommissionPromotion = derivedPromotionDealType === "commission_per_ticket";

  return {
    ...input,
    platformPct: FIXED_PLATFORM_FEE_PCT,
    platformRevenuePercentage: FIXED_PLATFORM_FEE_PCT,
    creatorPct: 100 - FIXED_PLATFORM_FEE_PCT,
    creatorRevenuePercentage: 100 - FIXED_PLATFORM_FEE_PCT,
    venueCompensationModel: model,
    venueFixedFee: input.venueFixedFee ?? "0.00",
    venuePerHeadAmount: input.venuePerHeadAmount ?? "0.00",
    venuePerRoomPerNight: input.venuePerRoomPerNight ?? "0.00",
    venueMinimumSpend: input.venueMinimumSpend ?? "0.00",
    venueRevenueSharePct: revenueSharePct,
    venueAccessFee: input.venueAccessFee ?? "0.00",
    // The venue's one-off payment under Commitment Fee + Revenue Split. It has
    // a column on both tables and was written to neither — the fee travelled as
    // far as the form and stopped there.
    venueCommitmentFee: input.venueCommitmentFee ?? "0.00",
    // Barter has no amount at all, so the terms themselves are the deal.
    venueBarterTerms: input.venueBarterTerms ?? null,
    venueRevenuePercentage: revenueSharePct,
    participantReferralDealType,
    participantReferralCommissionPct,
    promotionDealType: derivedPromotionDealType,
    influencerPromotionEnabled: isCommissionPromotion,
    promoterCommission: participantReferralCommissionPct,
  };
}

function numberOrZero(value: any): number {
  const parsed = parseFloat(String(value ?? 0));
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * The add-ons an organiser has asked a venue to price.
 *
 * Path B of venue add-on pricing. An organiser who picked from a venue's
 * published catalog, or typed a venue price themselves, has nothing to ask —
 * so only the ones left blank become requests. Any price a venue has already
 * sent back is carried across, or filling in prices and then saving the event
 * again would wipe them.
 */
function buildAddonRequests(source: any, existing: unknown): any[] {
  const previous = new Map(
    (Array.isArray(existing) ? existing : []).map((entry: any) => [String(entry?.id ?? ""), entry]),
  );

  const skus: any[] = Array.isArray(source?.ticketSkus) ? source.ticketSkus : [];
  return skus
    .filter((sku: any) => {
      const enabled = sku?.addonEnabled === true || sku?.pricingMode === "combi";
      if (!enabled) return false;
      // Already priced — by the organiser, or from the venue's own catalog.
      if (Number(sku?.addonVenuePrice) > 0) return false;
      return Number(sku?.addonExpectedDemand) > 0 || String(sku?.addonName || "").trim() !== "";
    })
    .map((sku: any) => {
      const id = `addon-request-${String(sku?.id ?? "sku")}`;
      const carried = previous.get(id) || {};
      return {
        ...carried,
        id,
        name: String(sku?.addonName || "").trim() || "Add-on",
        expectedDemand: Number(sku?.addonExpectedDemand) > 0
          ? Math.floor(Number(sku.addonExpectedDemand))
          : undefined,
      };
    });
}

function normalizeTicketSkus(ticketSkus: any): any[] {
  if (!Array.isArray(ticketSkus)) return [];
  return ticketSkus.map((sku: any) => sku?.pricingMode === "free_rsvp"
    ? { ...sku, pricePerPerson: 0, minPrice: 0, suggestedPrice: null }
    : sku);
}

// Numeric columns on experience_drafts. The client sends "" for these while a
// step is still blank (e.g. price on step 1), which PostgreSQL rejects with
// "invalid input syntax for type numeric". Convert "" (and other non-numeric
// blanks) to null so the column falls back to its default / stays empty.
const DRAFT_NUMERIC_FIELDS = [
  // decimals
  "pricePerPerson", "price", "depositPercentage", "depositAmount", "balanceAmount",
  "expectedPayout", "platformCommission", "stripeFee", "influencerCommissionPct",
  "participantReferralCommissionPct",
  "promoterCommission", "creatorPct", "platformPct", "venueFixedFee", "venuePerHeadAmount",
  "venuePerRoomPerNight",
  "venueMinimumSpend", "venueRevenueSharePct", "venueAccessFee", "venueRevenuePercentage",
  "creatorRevenuePercentage", "platformRevenuePercentage", "promotionSponsorshipAmount",
  "venueTargetDealValue",
  // integers
  "maxParticipants", "manualVenueCapacity", "standingCapacity", "seatedCapacity",
  "roomCapacity", "totalRooms", "mvgMinimumSize", "mvgDeadlineDays", "mvgDeadlineHours", "balanceDueDays",
  "softHoldDurationHours", "currentStep", "promotionMilestoneAttendeeTarget",
  "promotionMilestoneRewardTickets", "participantReferralMilestoneAttendeeTarget",
  // Sent as "" while the field is still blank, which PostgreSQL rejects for an
  // integer column. Omitting a new numeric field from this list is how it
  // silently 400s the entire draft save.
  "expectedAudienceSize",
];

function sanitizeDraftNumerics<T extends Record<string, any>>(data: T): T {
  const out: Record<string, any> = { ...data };
  for (const field of DRAFT_NUMERIC_FIELDS) {
    if (!(field in out)) continue;
    const value = out[field];
    if (value === "" || value === null || value === undefined) {
      out[field] = null;
    } else if (typeof value === "string" && value.trim() === "") {
      out[field] = null;
    } else if (typeof value === "number" && Number.isNaN(value)) {
      out[field] = null;
    }
  }
  return out as T;
}

/**
 * Venues publish no prices. The columns still hold values written before that
 * changed, so strip them on the way out rather than leaving stale rates on the
 * wire for anything that reads the API. Room types keep their capacity and
 * lose their nightly rate the same way.
 *
 * Nothing is deleted from the database — this only controls what is served.
 *
 * `addonCatalog` is deliberately NOT in this list. It is the one price a venue
 * does publish, and it is published for exactly the reason the rest are
 * withheld: an add-on's whole purpose is that the participant pays no more
 * here than at the venue's own counter, which only works if the counter price
 * comes from the venue rather than from an organiser guessing on its behalf.
 */
const VENUE_PRICING_KEYS = [
  "pricingModel", "currency", "basePrice", "minStay", "depositPercent",
  "basePricePerDay", "basePricePerEvent", "cleaningFee", "useRoomPricesFromRoomsPage",
  "defaultPricePerRoomPerNight", "minimumNights", "paymentTimingModel",
  "softHoldDurationDays", "balanceDueDaysBeforeArrival", "pricingNotes",
  "softHoldDays", "commissionPercent", "paymentModel",
  "softHoldPolicyEnabled", "softHoldRefundableDeposit",
] as const;

function stripVenuePricing<T>(venue: T): T {
  if (!venue || typeof venue !== "object") return venue;
  const out: Record<string, any> = { ...(venue as any) };
  for (const key of VENUE_PRICING_KEYS) delete out[key];

  if (Array.isArray(out.venueRoomTypes)) {
    out.venueRoomTypes = out.venueRoomTypes.map((room: any) => {
      if (!room || typeof room !== "object") return room;
      const { pricePerNight, ...rest } = room;
      return rest;
    });
  }
  if (Array.isArray(out.services)) {
    out.services = out.services.map((service: any) => {
      if (!service || typeof service !== "object") return service;
      const { price, ...rest } = service;
      return rest;
    });
  }
  if (Array.isArray(out.venueRoles)) {
    out.venueRoles = out.venueRoles.map((role: any) => {
      if (!role || typeof role !== "object") return role;
      const { rate, ...rest } = role;
      return rest;
    });
  }
  return out as T;
}

function stripVenuePricingAll<T>(venues: T[]): T[] {
  return Array.isArray(venues) ? venues.map(stripVenuePricing) : venues;
}

/**
 * What any visitor may see of a venue: no prices (above), and none of the
 * private fields: the token of the venue's calendar link (anyone holding it
 * reads the venue's calendar), Stripe ids, or which admin reviewed it.
 * Owner and admin routes keep them.
 */
const VENUE_PRIVATE_KEYS = ["icalExportToken", "stripeAccountId", "stripeCustomerId", "reviewedBy"] as const;

function publicVenue<T>(venue: T): T {
  const out: any = stripVenuePricing(venue);
  if (!out || typeof out !== "object") return out;
  for (const key of VENUE_PRIVATE_KEYS) delete out[key];
  return out as T;
}

function publicVenues<T>(venues: T[]): T[] {
  return Array.isArray(venues) ? venues.map(publicVenue) : venues;
}

/**
 * Rooms the creator is asking the venue to hold, summed from the Rooms step.
 * A Per Room / Per Night deal is billed against this, so it travels on the
 * contract rather than being re-derived by each side.
 */
function countRequestedRooms(input: any): number {
  const rooms = Array.isArray(input?.rooms) ? input.rooms : [];
  return rooms.reduce(
    (total: number, room: any) => total + (parseInt(room?.quantity, 10) || 0),
    0,
  );
}

/**
 * What a declined venue deal does to its event.
 *
 * It used to send the event back to draft every time, also an event that was
 * live with paid bookings, which then vanished for the people who had paid.
 * An event nobody has booked yet still goes back to draft so the organiser can
 * pick another venue; one with bookings stays live, without the venue.
 */
async function returnEventAfterVenueDecline(experienceId: string): Promise<void> {
  const rows = await storage.getBookingsByExperience(experienceId);
  const booked = rows.some((row: any) => !row.cancelledAt
    && ["pending", "deposit_authorized", "deposit_paid", "confirmed", "fully_paid"].includes(String(row.status)));
  if (!booked) {
    await storage.updateExperienceStatus(experienceId, 'draft');
    return;
  }
  await storage.updateExperience(experienceId, { linkedVenueId: null, venueStatus: 'venue_pending' } as any);
}

/** Event columns that carry the venue deal; frozen once the venue has accepted (57). */
const LOCKED_VENUE_DEAL_FIELDS = [
  "venueCompensationModel",
  "venueFixedFee",
  "venuePerHeadAmount",
  "venuePerRoomPerNight",
  "venueMinimumSpend",
  "venueRevenueSharePct",
  "venueRevenuePercentage",
  "venueAccessFee",
  "venueCommitmentFee",
  "venueBarterTerms",
] as const;

function buildVenueContractObject(input: any, experienceId: string, venueId: string, creatorId: string) {
  const model = input.venueCompensationModel || "access_only";
  const singleDayEvent = isSingleDayExperience({
    experienceType: input.experienceType ?? input.type,
    startDate: input.startDate,
    endDate: input.endDate,
  });
  return {
    experienceId,
    venueId,
    creatorId,
    model,
    status: "pending",
    terms: {
      fixedFee: numberOrZero(input.venueFixedFee),
      perHeadAmount: numberOrZero(input.venuePerHeadAmount),
      perRoomPerNight: numberOrZero(input.venuePerRoomPerNight),
      roomCount: countRequestedRooms(input),
      minimumSpend: numberOrZero(input.venueMinimumSpend),
      revenueSharePct: model === "revenue_share"
        ? numberOrZero(input.venueRevenueSharePct ?? input.venueRevenuePercentage)
        : 0,
      accessFee: numberOrZero(input.venueAccessFee),
      commitmentFee: numberOrZero(input.venueCommitmentFee),
      // The organiser's own words are the whole of a barter deal; the venue
      // has to read them on the offer (point 57).
      ...(normalizeVenueDealModel(model) === "venue_barter" && String(input.venueBarterTerms || "").trim()
        ? { barterTerms: String(input.venueBarterTerms).trim().slice(0, 2000) }
        : {}),
      currency: input.currency || "eur",
      platformPct: FIXED_PLATFORM_FEE_PCT,
      creatorPct: numberOrZero(input.creatorPct ?? input.creatorRevenuePercentage ?? (100 - FIXED_PLATFORM_FEE_PCT)),
    },
    risk: {
      requireMinimumParticipants: !!(input.requireMinimumParticipants ?? input.mvgEnabled),
      minimumParticipants: Number(input.minimumParticipants ?? input.mvgMinimumSize ?? input.mvgMin ?? 0) || 0,
      mvgDeadline: input.mvgDeadline ? new Date(input.mvgDeadline).toISOString() : null,
      depositEnabled: !singleDayEvent && !!input.depositEnabled,
      depositAmount: singleDayEvent ? 0 : numberOrZero(input.depositAmount),
      depositPercentage: singleDayEvent ? 0 : numberOrZero(input.depositPercentage),
      balanceDueDays: Number(input.balanceDueDays ?? 0) || 0,
      softHoldEnabled: !!input.softHoldEnabled,
      softHoldDurationHours: Number(input.softHoldDurationHours ?? 0) || 0,
    },
  };
}

/** How long a venue has to answer before the claim link stops working. */
const VENUE_INVITE_TTL_DAYS = 60;

/** Minimum gap between two invitation emails to the same venue. */
const VENUE_INVITE_RESEND_COOLDOWN_MS = 5 * 60 * 1000;

/**
 * Creates (or refreshes) the tokenised invite behind an "Invite External Venue"
 * email. Returns undefined when the creator left the venue email blank.
 */
async function createVenueInviteForExperience(experience: any) {
  const email = String(experience?.manualVenueEmail || '').trim();
  if (!email) return undefined;

  return storage.upsertVenueInvite({
    token: randomBytes(24).toString('base64url'),
    experienceId: experience.id,
    creatorId: experience.creatorId,
    email,
    contactName: experience.manualVenueContactName || null,
    venueName: experience.manualVenueName || null,
    venueAddress: experience.manualVenueAddress || null,
    venueCity: experience.location || null,
    venueDescription: experience.manualVenueDescription || null,
    venueCapacity: experience.manualVenueCapacity ?? null,
    propertyUrl: experience.manualVenuePropertyUrl || null,
    proposedModel: experience.venueTargetDeal || null,
    proposedValue: experience.venueTargetDeal === 'venue_barter' ? null : experience.venueTargetDealValue ?? null,
    proposedTerms: venueInviteTerms(experience),
    currency: (experience.currency || 'eur').toLowerCase(),
    status: 'pending',
    expiresAt: new Date(Date.now() + VENUE_INVITE_TTL_DAYS * 24 * 60 * 60 * 1000),
  } as any);
}

function buildRequestedVenueContractObject(input: any) {
  const model = normalizeVenueDealModel(input.venueTargetDeal) || "access_only";
  const targetValue = numberOrZero(input.venueTargetDealValue);
  const terms: Record<string, number | string> = {
    currency: input.currency || "eur",
    platformPct: FIXED_PLATFORM_FEE_PCT,
    roomCount: countRequestedRooms(input),
  };

  // Each model stores its number under its own key — the vocabulary owns that
  // mapping so a new deal type cannot be half-wired.
  const termsKey = getVenueDealTermsKey(model);
  if (termsKey && model !== 'venue_barter') {
    terms[termsKey] = targetValue;
  }
  Object.assign(terms, venueInviteTerms(input));

  return {
    model,
    status: "creator_request",
    terms,
    risk: {
      requireMinimumParticipants: !!(input.requireMinimumParticipants ?? input.mvgEnabled),
      minimumParticipants: Number(input.minimumParticipants ?? input.mvgMinimumSize ?? input.mvgMin ?? 0) || 0,
    },
  };
}

function getExperienceUpdatesFromAcceptedContract(contract: any) {
  const terms = contract?.terms || {};
  return applyMarketplaceEconomics({
    venueCompensationModel: normalizeVenueDealModel(contract.model) || "access_only",
    venueFixedFee: terms.fixedFee ?? 0,
    venuePerHeadAmount: terms.perHeadAmount ?? 0,
    venuePerRoomPerNight: terms.perRoomPerNight ?? 0,
    venueMinimumSpend: terms.minimumSpend ?? 0,
    venueRevenueSharePct: terms.revenueSharePct ?? 0,
    venueAccessFee: terms.accessFee ?? 0,
    venueRevenuePercentage: terms.revenueSharePct ?? 0,
  });
}

// ─── Lifecycle Status Helper ────────────────────────────────────────────────
// Single source of truth: FORMING → CONFIRMED → CANCELLED
// Uses DB fields only so it works without extra queries.
function computeLifecycleStatus(exp: {
  status: string;
  mvgStatus?: string | null;
  requireMinimumParticipants?: boolean | null;
  mvgMet?: boolean; // optional live-count override
}): 'forming' | 'confirmed' | 'cancelled' {
  const mvgStatus = exp.mvgMet ? 'met' : (exp.mvgStatus || 'pending');
  // Cancelled wins over everything
  if (exp.status === 'cancelled' || mvgStatus === 'failed') return 'cancelled';
  // Confirmed if MVG met or no minimum group required
  if (mvgStatus === 'met' || !exp.requireMinimumParticipants) return 'confirmed';
  // Still forming (MVG enabled, threshold not yet reached)
  return 'forming';
}

async function resolveMvgActivationBlock(experienceId: string) {
  const { processMVGExperienceDeadline } = await import('./mvg-scheduler');
  await processMVGExperienceDeadline(experienceId);

  const current = await storage.getExperience(experienceId);
  if (!current) throw new Error('Experience not found');
  if (current.status === 'cancelled' || current.mvgStatus === 'failed') {
    return {
      experience: current,
      message: current.cancellationReason || 'The MVG deadline expired before publication.',
    };
  }
  return null;
}

async function approveExperienceForPublication(
  experienceId: string,
  reviewedBy: string,
  reviewNotes?: string,
) {
  const activationBlock = await resolveMvgActivationBlock(experienceId);
  if (activationBlock) {
    return {
      ...activationBlock.experience,
      publicationBlocked: true,
      message: activationBlock.message,
    };
  }

  const approved = await storage.approveExperience(experienceId, reviewedBy, reviewNotes);
  notifyCreatorEventPublished(approved).catch((error) => {
    console.error("Failed to send event published email:", error);
  });
  return {
    ...approved,
    publicationBlocked: false,
    message: 'Experience approved and published.',
  };
}

function publicExperienceSlugOrId(experience: any): string {
  return String(experience?.slug || experience?.id || "");
}

/**
 * Records that an event chose a deal the platform cannot verify.
 *
 * The manual counter-revenue deal was added as a stopgap for one event where
 * the money genuinely could not run through the app. It is meant to stay rare,
 * and the only way to notice it has not is to be able to count it — grep the
 * logs for MANUAL-DEAL to see who is reaching for it.
 */
function logUntrackedVenueDeal(experience: any, model: unknown): void {
  if (!isUntrackedVenueDeal(model)) return;
  console.warn(
    `[MANUAL-DEAL] Untracked venue deal "${normalizeVenueDealModel(model)}" selected`
    + ` — event ${experience?.id || "unknown"} (${experience?.title || "untitled"}),`
    + ` creator ${experience?.creatorId || "unknown"}`,
  );
}

async function notifyCreatorEventSubmittedForReview(experience: any): Promise<void> {
  if (!experience?.creatorId || experience.status === "draft") return;
  const creator = await storage.getUser(experience.creatorId);
  if (!creator?.email) return;

  await notificationService.sendEventSubmittedForReviewEmail({
    to: creator.email,
    creatorName: creator.firstName,
    eventName: experience.title || "your experience",
    eventKey: `event_submitted:${experience.id}`,
  });
}

async function notifyCreatorEventPublished(experience: any): Promise<void> {
  if (!experience || experience.publicationBlocked || !experience.creatorId) return;
  const creator = await storage.getUser(experience.creatorId);
  if (creator?.email) {
    await notificationService.sendEventPublishedEmail({
      to: creator.email,
      creatorName: creator.firstName,
      eventName: experience.title || "your experience",
      eventSlugOrId: publicExperienceSlugOrId(experience),
      eventKey: `event_published:${experience.id}`,
    });
  }

  notifyCommunityOpenRoleAlerts(experience).catch((error) => {
    console.error("Failed to send open role referral alerts:", error);
  });
}

function publicAppBaseUrl(): string {
  return getConfiguredPublicAppBaseUrl();
}

function cityFromLocation(location?: string | null): string {
  const raw = String(location || '').trim();
  if (!raw) return 'your area';
  return raw.split(',')[0]?.trim() || raw;
}

function normalizedTerms(values: unknown): string[] {
  return Array.isArray(values)
    ? values.map((value) => String(value || '').toLowerCase().trim()).filter(Boolean)
    : [];
}

function roleMatchesProfile(role: any, profile: any, city: string): boolean {
  const haystack = [
    profile.location,
    ...(profile.skills || []),
    ...(profile.interests || []),
    ...(profile.rolePreferences || []),
    ...(profile.professionalInterests || []),
  ].join(' ').toLowerCase();
  const cityMatch = city === 'your area' || haystack.includes(city.toLowerCase());
  const roleTerms = [
    role.name,
    ...normalizedTerms(role.requirements),
    ...normalizedTerms(role.responsibilities),
  ].map((value) => String(value || '').toLowerCase());
  const skillMatch = roleTerms.some((term) => term && haystack.includes(term));
  return cityMatch && (skillMatch || Boolean(profile.willingToTakeRoles));
}

async function notifyCommunityOpenRoleAlerts(experience: any): Promise<void> {
  if (!experience || (experience.status !== 'approved' && experience.status !== 'published')) return;
  const roles = await syncBuilderParticipantRoles(experience);
  const openRoles = roles.filter((role: any) => (role.currentCount || 0) < (role.maxCount || 1));
  if (!openRoles.length) return;

  const city = cityFromLocation(experience.location);
  const baseUrl = publicAppBaseUrl();
  const profileRows = await db
    .select({ user: users, profile: participantProfiles })
    .from(participantProfiles)
    .innerJoin(users, eq(participantProfiles.userId, users.id))
    .where(and(eq(participantProfiles.willingToTakeRoles, true), ne(users.id, experience.creatorId)))
    .limit(Number(process.env.ROLE_ALERT_MAX_PROFILES || 200));

  const perRoleCap = Number(process.env.ROLE_ALERT_MAX_RECIPIENTS_PER_ROLE || 25);
  // The per-role cap alone left the real total at cap x number of open roles —
  // three roles was already 75 emails off a single publish, sent back to back
  // with nothing pacing them. The provider rate-limits partway through, and
  // every rejected send used to become a permanent retry.
  const perSweepCap = Number(process.env.ROLE_ALERT_MAX_RECIPIENTS_PER_SWEEP || 50);
  const sendGapMs = Number(process.env.ROLE_ALERT_SEND_GAP_MS || 250);
  let sentForSweep = 0;

  for (const role of openRoles) {
    let sentForRole = 0;
    for (const row of profileRows) {
      if (sentForSweep >= perSweepCap) {
        console.warn(`[Open role alerts] Sweep cap of ${perSweepCap} reached for experience ${experience.id}; remaining recipients skipped`);
        return;
      }
      if (!row.user.email || !roleMatchesProfile(role, row.profile, city)) continue;
      const key = `${experience.id}:${role.id}:${row.user.id}`;

      // One recipient must not be able to end the sweep: this email throws when
      // the provider rejects it, which previously abandoned everyone after the
      // first failure and started over from the top on the next publish.
      try {
        const referralCode = row.user.promoterCode || await storage.ensureUserReferralCode(row.user.id);
        const params = new URLSearchParams({ ref: referralCode, role: role.id });
        if ((experience as any).shareToken) params.set('share', (experience as any).shareToken);
        const referralUrl = `${baseUrl}/experience/${publicExperienceSlugOrId(experience)}?${params.toString()}`;

        const delivery = await notificationService.sendOpenRoleReferralAlertEmail({
          to: row.user.email,
          userFirstName: row.user.firstName,
          roleName: role.name,
          city,
          eventName: experience.title || 'a new experience',
          eventSlugOrId: publicExperienceSlugOrId(experience),
          referralUrl,
          eventKey: `open_role_referral:${key}`,
        });

        if (!delivery.duplicate) {
          sentForRole += 1;
          sentForSweep += 1;
          if (sendGapMs > 0) await new Promise((resolve) => setTimeout(resolve, sendGapMs));
        }
      } catch (error: any) {
        console.error(`[Open role alerts] Failed for ${row.user.id} on role ${role.id}:`, error?.message || error);
      }

      if (sentForRole >= perRoleCap) break;
    }
  }
}

async function syncBuilderParticipantRoles(experience: any) {
  const normalizedRoles = normalizeBuilderParticipantRoles(
    experience.id,
    experience.roles,
  );
  const existingRoles = await storage.getParticipantRolesByExperience(experience.id);
  const existingNames = new Set(
    existingRoles.map((role) => role.name.trim().toLowerCase()),
  );
  let createdRole = false;

  for (const role of normalizedRoles) {
    if (!existingNames.has(role.name.toLowerCase())) {
      await storage.createParticipantRole(role);
      existingNames.add(role.name.toLowerCase());
      createdRole = true;
    }
  }

  return createdRole
    ? storage.getParticipantRolesByExperience(experience.id)
    : existingRoles;
}
/**
 * One reader for a Collab Idea payload, used by both create and edit.
 *
 * Two readers drifted once already elsewhere in this file, and a create path
 * that accepts a field the edit path silently drops is indistinguishable, from
 * the poster's side, from an edit that did not save.
 *
 * `seekingPartnerType` (singular) is still written, set to the first selected
 * type, because the venue match-and-notify query and every existing card reads
 * it. The multi-select is additive.
 */
/**
 * The name each organiser shows in public: their creator profile's display name,
 * else their first name. One lookup per organiser, and a failed one leaves that
 * organiser unnamed rather than failing the list.
 */
async function loadPublicHostNames(creatorIds: Array<string | null | undefined>): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const unique = Array.from(new Set(creatorIds.filter((id): id is string => !!id)));
  await Promise.all(unique.map(async (id) => {
    try {
      const profile = await storage.getCreatorProfileByUserId(id);
      const display = String((profile as any)?.displayName ?? "").trim();
      if (display) {
        names.set(id, display);
        return;
      }
      const user = await storage.getUser(id);
      const first = String(user?.firstName ?? "").trim();
      if (first) names.set(id, first);
    } catch {
      // Unnamed in search; the list itself still loads.
    }
  }));
  return names;
}

function parseCollabIdeaBody(body: any): { error?: string; values: Record<string, any> } {
  const title = String(body?.title || "").trim();
  if (!title) return { error: "Give your idea a title", values: {} };

  const seekingTypes = sanitiseSeekingTypes(
    body?.seekingPartnerTypes ?? body?.seekingPartnerType,
  );
  // "Post idea" with no partner needed (Tim, 29 Nov): it is shown to people on
  // Events only, never on the partner board.
  const forPeopleOnly = !seekingTypes.length && body?.openToPeople === true;
  if (!seekingTypes.length && !forPeopleOnly) {
    return { error: "Say what kind of partner you are looking for", values: {} };
  }

  const toDate = (value: unknown) => {
    if (!value) return null;
    const parsed = new Date(String(value));
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  };

  const dealPreferences = sanitiseDealPreferences(body?.dealPreferences);
  const typeDetails = sanitiseTypeDetails(body?.typeDetails, seekingTypes);

  // The venue matcher filters on city and category. Where the poster answered
  // those inside the Venue block's own fields, read them from there rather than
  // asking for the same thing twice.
  // Cities (66.24): one spelling per city. "Raval" typed as the city is
  // Barcelona, with Raval kept as the neighbourhood.
  const typedCity = String(body?.city || typeDetails.venue?.area || "").trim() || null;
  const city = normalizeCityName(typedCity);
  const typedNeighbourhood = typedCity && city && typedCity.toLowerCase() !== city.toLowerCase() ? typedCity : null;
  const venueCategory = String(
    body?.venueCategory || typeDetails.venue?.kindOfSpace || "",
  ).trim() || null;
  const audience = String(body?.audience || typeDetails.community?.audience || "").trim() || null;

  return {
    values: {
      title,
      description: body?.description ? String(body.description).slice(0, 4000) : null,
      seekingPartnerType: seekingTypes[0] ?? "people",
      seekingPartnerTypes: seekingTypes,
      typeDetails,
      dealPreferences,
      // Kept in step with the multi-select so a card or an email that still
      // reads the old column shows the same answer.
      dealPreference: dealPreferences.length ? describeDealPreferences({ dealPreferences }) : null,
      audience,
      city,
      region: body?.region ? String(body.region) : typedNeighbourhood,
      venueCategory,
      groupSizeMin: Number.isFinite(Number(body?.groupSizeMin)) && Number(body.groupSizeMin) > 0
        ? Number(body.groupSizeMin)
        : null,
      groupSizeMax: Number.isFinite(Number(body?.groupSizeMax)) && Number(body.groupSizeMax) > 0
        ? Number(body.groupSizeMax)
        : null,
      estimatedStart: toDate(body?.estimatedStart),
      estimatedEnd: toDate(body?.estimatedEnd),
      // No stock fallback. A default yoga photo on a coffee rave implies a
      // category the poster never chose, so an idea with no upload renders a
      // neutral placeholder in the browser instead.
      // Only a full http(s) picture address (Tim, 14 Dec): never a site path.
      photoUrl: safeImageUrl(body?.photoUrl),
      // Only when said: an edit from the old Collab Idea form sends nothing and
      // must not put an invite-only posting back on the board.
      ...(forPeopleOnly ? { listed: false } : typeof body?.listed === "boolean" ? { listed: body.listed } : {}),
      ...(typeof body?.openToPeople === "boolean" ? { openToPeople: body.openToPeople } : {}),
      // The dates people vote on (30 Nov, board L1b). Only when sent, so an
      // edit from the old Collab form never wipes them.
      ...(Array.isArray(body?.dateOptions) ? { dateOptions: sanitiseDateOptions(body.dateOptions) } : {}),
    },
  };
}

/** "Revenue split (tickets), Barter" — for an invite email's deal line. */
const COLLAB_DIRECTORY_LABELS: Record<string, string> = {
  venue: "Venue",
  sponsor: "Sponsor",
  community: "Community",
  service_provider: "Service provider",
  promoter: "Affiliate",
};

function describeCollabDealPreferences(idea: any): string {
  return describeDealPreferences(idea || {});
}

/** The deal type an idea's stated preference suggests, or null. */
function suggestedDealFromPreferences(idea: any): string | null {
  return suggestedDealTypeFor(idea || {});
}

/**
 * Does this account own the venue hosting the event?
 *
 * Used by the content library, where the venue is one of the parties a licence
 * can be granted to. Falls back to false rather than throwing: a lookup that
 * fails must narrow what is visible, never widen it.
 */
async function isVenueOwnerForExperience(experience: any, userId?: string | null): Promise<boolean> {
  if (!userId || !experience?.linkedVenueId) return false;
  try {
    const venue = await storage.getVenue(experience.linkedVenueId);
    return !!venue && (venue.createdBy === userId || (venue as any).ownerId === userId);
  } catch (error) {
    console.error("Could not resolve venue ownership for content visibility:", error);
    return false;
  }
}

/**
 * Turn the Partners step's list into rows the *partner* can act on.
 *
 * The builder keeps its partner list as JSON on the draft, which is the right
 * shape while the event is being written: it round-trips with every other
 * field, it survives autosave, and it needs no ids the draft does not have.
 * What it cannot do is reach the other party. A milestone barter recorded only
 * in the organiser's draft is a deal the community can be told about and never
 * accept, with no link to share and no count of who they brought.
 *
 * So publishing writes `experience_partners`, and that is what Partner Home
 * reads. Every entry gets an unguessable invite token and a ?ref= code here
 * rather than in the browser — a code minted client-side could collide with
 * another partner's on the same event, and the attribution would silently go to
 * the wrong one.
 *
 * Never throws into the publish path: an event that published successfully must
 * not report failure because one invite email bounced.
 */
/** One `experience_partners` row in the shape `experiences.event_partners` holds. */
function partnerRowToEntry(row: any) {
  return {
    id: row.entryId || row.id,
    partnerType: row.partnerType,
    name: row.partnerName,
    partnerUserId: row.partnerUserId,
    email: row.partnerEmail,
    source: row.source,
    dealType: row.dealType,
    terms: row.terms || {},
    status: row.status,
    inviteToken: row.inviteToken,
    refCode: row.refCode,
  };
}

async function eventPartnerShareLink(row: any, experience: any, baseUrl: string) {
  if (row.status !== 'confirmed' || !row.partnerUserId) return null;
  const tracking = await storage.getPromoterExperience(row.partnerUserId, row.experienceId, 'official_partner');
  if (!tracking || tracking.promotionDealId !== row.id) return null;
  const discount = row.dealType === 'member_discount' ? await storage.getPartnerDiscountLink(row.id) : null;
  return partnerShareUrl(baseUrl, experience?.slug || row.experienceId, row.refCode, tracking.shareToken, discount?.token);
}

/**
 * Copy the partner rows back onto the experience's own `event_partners` JSON.
 *
 * The rows are what a partner acts on — accept, decline, claim the ?ref= link.
 * The JSON is what the event page, the builder and the Pricing step read. Until
 * now only publishing wrote the JSON, so a partner who accepted still read as
 * "invited" everywhere the organiser and participants look.
 *
 * That gap is load-bearing now: a Participant Referral Perk drawn from a
 * partner's Barter Deal stays hidden until that partner has accepted, and the
 * status it waits on is this one.
 *
 * Never throws — a mirror that fails must not turn an accepted invite into an
 * error for the partner who just accepted it.
 */
async function mirrorPartnerRowsToExperience(experienceId: string): Promise<void> {
  if (!experienceId) return;
  try {
    const rows = await storage.getExperiencePartners(experienceId);
    await storage.updateExperience(experienceId, {
      eventPartners: rows.map(partnerRowToEntry),
    } as any);
  } catch (error) {
    console.error("Failed to mirror partner rows onto the experience:", error);
  }
}

async function syncPartnersForExperience(experience: any, organizerId: string): Promise<void> {
  const entries = sanitisePartnerEntries(experience?.eventPartners);
  if (!experience?.id) return;

  // A code has to be unique per event, and two partners called "The Bar" is an
  // ordinary thing rather than an error.
  //
  // Codes that already exist are reserved before any new one is minted. Without
  // that, reordering the list could hand an existing partner's code to a
  // newcomer with the same name and push the original onto "thebar2" — which
  // silently breaks a link that partner has already sent to its members, and
  // starts crediting their arrivals to somebody else.
  const used = new Set<string>(
    entries.map((entry) => entry.refCode).filter(Boolean) as string[],
  );
  const prepared = entries.map((entry) => {
    let refCode = entry.refCode;
    if (!refCode) {
      refCode = refCodeFromName(entry.name);
      let attempt = 2;
      while (used.has(refCode)) {
        refCode = refCodeFromName(entry.name, String(attempt));
        attempt += 1;
        // A name made entirely of punctuation falls back to a random token, so
        // this cannot spin forever on an unsuffixable name.
        if (attempt > 50) { refCode = generatePartnerToken(12); break; }
      }
      used.add(refCode);
    }
    return {
      ...entry,
      refCode,
      inviteToken: entry.inviteToken || generatePartnerToken(),
    };
  });

  let rows: any[] = [];
  try {
    rows = await storage.syncExperiencePartners(experience.id, organizerId, prepared);
  } catch (error) {
    console.error("Failed to sync event partners:", error);
    return;
  }

  // Keep the tokens the database settled on, so the organiser's copy of the
  // link is the one that resolves.
  try {
    await storage.updateExperience(experience.id, {
      eventPartners: rows.map(partnerRowToEntry),
    } as any);
  } catch (error) {
    console.error("Partners synced, but the event's own copy was not updated:", error);
  }

  // Invite emails, one per partner who gave an address and has not already
  // answered. Fired without awaiting the whole set: a slow provider must not
  // hold up the publish response.
  (async () => {
    const organizer = await storage.getUser(organizerId).catch(() => null);
    const baseUrl = publicAppBaseUrl();
    for (const row of rows) {
      if (row.status !== "invited") continue;
      // A partner the idea already invited carries that invite's token: they
      // had their email then, and must not get a second one (Tim, 11 Dec).
      if (await isIdeaInviteToken(row.inviteToken)) continue;
      const account = row.partnerUserId ? await storage.getUser(row.partnerUserId).catch(() => null) : null;
      const recipient = row.partnerEmail || account?.email;
      if (!recipient) continue;
      try {
        await notificationService.sendExternalPartnerInviteEmail({
          to: recipient,
          partnerName: row.partnerName,
          creatorName: organizer?.firstName || null,
          eventName: experience.title || "an upcoming experience",
          eventSlugOrId: experience.slug || experience.id,
          proposedTerms: `${partnerDealLabel(row.dealType)} — ${partnerTermSummary({
            dealType: row.dealType,
            terms: row.terms || {},
          })}`,
          // Deliberately not /partner-invite/:token — that path resolves
          // against `promotion_deals`, which is a different record with its own
          // counter-proposal flow. A Partners-step invite is its own thing.
          reviewUrl: `${baseUrl}/invite/${row.inviteToken}`,
          ctaLabel: "See the deal",
          eventKey: `event_partner_invite:${row.id}`,
        });
      } catch (error) {
        console.error(`Failed to email partner invite ${row.id}:`, error);
      }
    }
  })().catch(() => undefined);
}


// Configure multer for image uploads
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
  },
  fileFilter: (req, file, cb) => {
    // Only allow image MIME types
    const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (allowedMimeTypes.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only JPEG, PNG, and WebP images are allowed.'));
    }
  }
});

// Stripe refuses any charge below a per-currency floor (€0.50, £0.30, …).
// Pay-what-you-want tickets let a buyer land between zero and that floor, which
// otherwise surfaces as an opaque 500 from paymentIntents.create.
const STRIPE_MINIMUM_CHARGE_MINOR_UNITS: Record<string, number> = {
  eur: 50, usd: 50, gbp: 30, chf: 50, cad: 50, aud: 50, nzd: 50,
  dkk: 250, nok: 300, sek: 300, pln: 200, ron: 200, czk: 1500, huf: 17500,
};

function getStripeMinimumChargeMinorUnits(currency: string): number {
  return STRIPE_MINIMUM_CHARGE_MINOR_UNITS[currency.toLowerCase()] ?? 50;
}

// Safe helper function to convert values to ISO strings
function safeToISOString(value: any): string | null {
  if (!value && value !== 0) return null;
  // If already a Date
  if (value instanceof Date && !isNaN(value.getTime())) return value.toISOString();
  // If ISO string or other string/number, try to convert:
  const d = new Date(value);
  if (!isNaN(d.getTime())) return d.toISOString();
  return null; // fallback - not a valid date
}

// Generate URL-friendly slug from venue name and city
function generateVenueSlug(name: string, city: string): string {
  // Combine name and city
  const combined = `${name} ${city}`;
  
  // Convert to lowercase and replace spaces/special chars with hyphens
  const slug = combined
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')  // Replace non-alphanumeric with hyphens
    .replace(/^-+|-+$/g, '')       // Remove leading/trailing hyphens
    .replace(/-+/g, '-');          // Replace multiple hyphens with single
  
  return slug;
}

// Revenue calculation utility
function calculateRoleBasedRevenueBreakdown(
  grossAmount: number, 
  creatorRole: string, 
  options: {
    supportLevel?: string;
    facilitatorServices?: string[];
    influencerRevShare?: number;
    facilitatorBaseCommission?: number;
  } = {}
) {
  const stripeFeeAmount = Math.round(grossAmount * 0.029 + 30); // 2.9% + 30¢
  
  let platformFeePercentage: number;
  let roleDescription: string;
  let supportDescription: string;
  
  if (creatorRole === 'facilitator') {
    // Creator runs the entire experience - pays platform fee + additive services
    // Use additive model to match client-side calculation
    const { facilitatorServices = [], facilitatorBaseCommission = 20 } = options;
    
    let commission = facilitatorBaseCommission;
    const serviceDescriptions: string[] = ['Basic platform (booking, community, payments)'];
    
    // Additive commission calculation (matches client logic)
    if (facilitatorServices.includes('enhanced_support')) {
      commission += 6;
      serviceDescriptions.push('Enhanced support (+6%)');
    }
    if (facilitatorServices.includes('full_service')) {
      commission += 8;
      serviceDescriptions.push('Full service (+8%)');
    }
    if (facilitatorServices.includes('marketing')) {
      commission += 5;
      serviceDescriptions.push('Marketing (+5%)');
    }
    if (facilitatorServices.includes('logistics')) {
      commission += 3;
      serviceDescriptions.push('Logistics (+3%)');
    }
    
    // Cap at 34% to match client
    platformFeePercentage = Math.min(commission, 34);
    roleDescription = 'Experience Facilitator - you run the experience';
    supportDescription = serviceDescriptions.join(', ');
  } else {
    // Creator is network influencer - configurable revenue share
    const { influencerRevShare = 25 } = options;
    platformFeePercentage = 100 - influencerRevShare; // Platform takes remainder
    roleDescription = 'Network Influencer - Great provides facilitator';
    supportDescription = `Great manages all operations, you get ${influencerRevShare}% revenue share`;
  }
  
  // Deduct Stripe fees first (consistent across both models)
  const netAmountAfterStripe = grossAmount - stripeFeeAmount;
  const platformFeeAmount = Math.round(netAmountAfterStripe * (platformFeePercentage / 100));
  const netAmount = netAmountAfterStripe - platformFeeAmount;
  
  return {
    grossAmount,
    platformFeeAmount,
    platformFeePercentage,
    stripeFeeAmount,
    netAmount: Math.max(0, netAmount),
    currency: 'usd',
    creatorRole,
    supportLevel: options.supportLevel || 'custom',
    facilitatorServices: options.facilitatorServices || [],
    influencerRevShare: options.influencerRevShare || 25,
    roleDescription,
    supportDescription,
    feeDescription: `${creatorRole === 'facilitator' ? 'Platform Fee' : 'Revenue Share'} (${platformFeePercentage}%)`
  };
}

// Venue-aware revenue calculation utility for venue partnership scenarios
function calculateVenueSplitRevenueBreakdown(grossAmount: number, venuePercentage: number, creatorPercentage: number, platformPercentage: number) {
  // Validate percentages add up to 100%
  if (Math.abs((venuePercentage + creatorPercentage + platformPercentage) - 100) > 0.01) {
    throw new Error('Venue, creator, and platform percentages must add up to 100%');
  }
  
  // Validate individual percentages
  if (venuePercentage < 0 || venuePercentage > 100 || 
      creatorPercentage < 0 || creatorPercentage > 100 || 
      platformPercentage < 0 || platformPercentage > 100) {
    throw new Error('All percentages must be between 0 and 100');
  }

  // Calculate Stripe fee (2.9% + 30¢) - deducted from gross before splits
  const stripeFeeAmount = Math.round(grossAmount * 0.029 + 30);
  const netAmountAfterStripe = grossAmount - stripeFeeAmount;
  
  // Calculate venue split amounts from the net amount after Stripe fees
  const venueShareAmount = Math.round(netAmountAfterStripe * (venuePercentage / 100));
  const creatorShareAmount = Math.round(netAmountAfterStripe * (creatorPercentage / 100));
  const platformShareAmount = netAmountAfterStripe - venueShareAmount - creatorShareAmount; // Remainder to platform
  
  return {
    grossAmount,
    stripeFeeAmount,
    netAmountAfterStripe,
    venueShareAmount,
    venuePercentage,
    creatorShareAmount,
    creatorPercentage,
    platformShareAmount,
    platformPercentage,
    currency: 'usd',
    breakdown: {
      venue: {
        amount: venueShareAmount,
        percentage: venuePercentage,
        description: `Venue revenue share (${venuePercentage}%)`
      },
      creator: {
        amount: creatorShareAmount,
        percentage: creatorPercentage,
        description: `Creator revenue share (${creatorPercentage}%)`
      },
      platform: {
        amount: platformShareAmount,
        percentage: platformPercentage,
        description: `Platform revenue share (${platformPercentage}%)`
      },
      stripe: {
        amount: stripeFeeAmount,
        description: 'Stripe payment processing fee (2.9% + $0.30)'
      }
    },
    summary: {
      grossRevenue: grossAmount,
      stripeFees: stripeFeeAmount,
      netRevenueAfterStripe: netAmountAfterStripe,
      venueShare: venueShareAmount,
      creatorShare: creatorShareAmount,
      platformShare: platformShareAmount
    }
  };
}

// ─── Admin Auth Helper ────────────────────────────────────────────────────────
// Returns true if the request comes from a user with admin role in the DB.
// Falls back to the bootstrap email so the initial admin never gets locked out.
const BOOTSTRAP_ADMIN_EMAIL = "timtheeuwsen@gmail.com";

async function checkIsAdmin(req: any): Promise<boolean> {
  const email: string | undefined = req.user?.claims?.email;
  const userId: string | undefined = req.user?.claims?.sub;
  if (!userId && !email) return false;
  if (email === BOOTSTRAP_ADMIN_EMAIL) return true;
  if (userId) {
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : undefined;
    const dbUser = await storage.getUser(userId) || (normalizedEmail ? await storage.getUserByEmail(normalizedEmail) : undefined);
    if (!dbUser) return false;
    return dbUser.role === 'admin';
  }
  return false;
}

/**
 * The deal's number as stored on the experience row.
 *
 * A contract written before its terms blob was populated still has the value
 * in the experience's own columns, so the ledger falls back to them rather
 * than reporting zero.
 */
function readExperienceVenueDealValueFor(experience: any, model: unknown): unknown {
  switch (normalizeVenueDealModel(model)) {
    case "revenue_share": return experience?.venueRevenueSharePct ?? experience?.venueRevenuePercentage;
    case "fixed_fee":
    case "upfront_rental":
    case "venue_sponsored": return experience?.venueFixedFee;
    case "per_head": return experience?.venuePerHeadAmount;
    case "per_room_night": return experience?.venuePerRoomPerNight;
    case "minimum_spend": return experience?.venueMinimumSpend;
    default: return undefined;
  }
}

function normalizeGreatPillarsPayload(value: unknown): string[] {
  const allowed = new Set(["health", "sports", "wellness", "food"]);
  const rawValues = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];

  return rawValues
    .map((item) => String(item).trim().toLowerCase())
    .filter((item) => allowed.has(item));
}

/**
 * An Event Builder payload → an `experiences` row.
 *
 * Publishing a draft and editing an event that is already live both translate
 * the same builder payload, so they share this one mapping. Splitting them
 * would let an edit quietly write a field differently from the way publishing
 * wrote it.
 */
function buildExperienceFromBuilderPayload(draft: any, userId: string) {
    // Convert date strings to Date objects
    const experienceType = (draft.type as "one-day" | "multi-day" | "virtual") || "one-day";
    const isSingleDayEvent = experienceType === "one-day";
    const isMultiDayTrip = experienceType === "multi-day";
    const startDate = draft.startDate ? new Date(draft.startDate) : new Date();
    const endDate = isSingleDayEvent
      ? startDate
      : (draft.endDate ? new Date(draft.endDate) : startDate);
    const normalizedRooms = isMultiDayTrip ? (draft.rooms || []) : [];
    const sleepingCapacity = normalizedRooms.reduce((total: number, room: any) => {
      const capacity = Number(room?.capacity || 0);
      const quantity = Number(room?.quantity || 0);
      return total + capacity * quantity;
    }, 0);
    const normalizedMaxParticipants = isSingleDayEvent
      ? Number((draft as any).standingCapacity || (draft as any).seatedCapacity || draft.maxParticipants || 1)
      : (sleepingCapacity || draft.maxParticipants || 10);
    const resolvedMvgEnabled = draft.mvgEnabled !== undefined
      ? draft.mvgEnabled
      : ((draft as any).requireMinimumParticipants !== undefined ? (draft as any).requireMinimumParticipants : true);
      
    // The deadline counts back from the start time in the event's city (66.21):
    // hours when the builder sets them, otherwise days of 24 hours. 0 = the start.
    const mvgDeadlineDays = normalizeMvgDeadlineDays(draft.mvgDeadlineDays);
    const mvgDeadline = resolvedMvgEnabled && startDate
      ? calculateMvgDeadline({
          startDate,
          startTime: isSingleDayEvent ? (draft as any).startTime || null : null,
          city: (draft as any).city || null,
          location: draft.location || null,
          title: draft.title || null,
        }, mvgDeadlineDays, (draft as any).mvgDeadlineHours)
      : null;
    
    // Check if this is a demo event for placeholder image fallback
    const isDemoEvent = draft.title?.toLowerCase().includes('mystic') && 
                       draft.title?.toLowerCase().includes('marrakesh');
    
    // Default placeholder cover image for Marrakesh demo
    const defaultMarrakeshImage = "https://images.unsplash.com/photo-1544367567-0f2fcb009e0b?ixlib=rb-4.0.3&auto=format&fit=crop&w=800&h=400";
    
    // Use placeholder image for demo if cover image is missing/empty
    const coverImageUrl = (isDemoEvent && (!draft.coverImageUrl || draft.coverImageUrl.trim() === '')) 
      ? defaultMarrakeshImage 
      : draft.coverImageUrl;
    
    // Service and Amenity mappings for converting IDs to structured objects
    const serviceMap: Record<string, { name: string; description: string }> = {
      yoga_instructor: { name: 'Yoga Instructor', description: 'Certified yoga instructor for sessions' },
      meditation_guide: { name: 'Meditation Guide', description: 'Guided meditation and mindfulness' },
      personal_trainer: { name: 'Personal Trainer', description: 'One-on-one fitness coaching' },
      massage_therapist: { name: 'Massage Therapist', description: 'Professional massage services' },
      nutrition_coach: { name: 'Nutrition Coach', description: 'Dietary guidance and meal planning' },
      hiking_guide: { name: 'Hiking Guide', description: 'Experienced trail guide and safety' },
      climbing_instructor: { name: 'Climbing Instructor', description: 'Rock climbing and safety instruction' },
      surf_instructor: { name: 'Surf Instructor', description: 'Surfing lessons and water safety' },
      dive_instructor: { name: 'Dive Instructor', description: 'Scuba diving instruction and certification' },
      kayak_guide: { name: 'Kayak Guide', description: 'Kayaking instruction and tours' },
      language_tutor: { name: 'Language Tutor', description: 'Local language instruction' },
      cultural_guide: { name: 'Cultural Guide', description: 'Local culture and history expert' },
      cooking_instructor: { name: 'Cooking Instructor', description: 'Local cuisine cooking classes' },
      art_instructor: { name: 'Art Instructor', description: 'Creative arts and crafts guidance' },
      music_instructor: { name: 'Music Instructor', description: 'Musical instrument or vocal instruction' },
      photographer: { name: 'Photographer', description: 'Professional photography services' },
      videographer: { name: 'Videographer', description: 'Video production and editing' },
      chef: { name: 'Chef/Cook', description: 'Professional culinary services' },
      driver: { name: 'Driver/Guide', description: 'Transportation and local guiding' },
      childcare_provider: { name: 'Childcare Provider', description: 'Professional childcare services' },
    };

    const amenityMap: Record<string, { name: string; description: string }> = {
      wifi: { name: 'Wi-Fi', description: 'High-speed internet access' },
      projector: { name: 'Projector/Screen', description: 'Presentation equipment' },
      sound_system: { name: 'Sound System', description: 'Audio equipment and speakers' },
      charging_stations: { name: 'Charging Stations', description: 'Device charging areas' },
      pool: { name: 'Swimming Pool', description: 'Swimming and water activities' },
      spa: { name: 'Spa/Hot Tub', description: 'Relaxation and wellness facilities' },
      sauna: { name: 'Sauna', description: 'Steam and heat therapy' },
      gym: { name: 'Gym/Fitness Center', description: 'Exercise equipment and facilities' },
      yoga_studio: { name: 'Yoga/Movement Studio', description: 'Dedicated space for movement practices' },
      fire_pit: { name: 'Fire Pit/Bonfire Area', description: 'Outdoor gathering and warmth' },
      bbq_grill: { name: 'BBQ/Grill', description: 'Outdoor cooking facilities' },
      garden: { name: 'Garden/Terrace', description: 'Outdoor space and nature' },
      sports_court: { name: 'Sports Court', description: 'Basketball, tennis, or multi-sport' },
      hiking_trails: { name: 'Hiking Trails', description: 'Walking and nature paths' },
      full_kitchen: { name: 'Full Kitchen', description: 'Complete cooking facilities' },
      dining_area: { name: 'Dining Area', description: 'Shared meal space' },
      coffee_station: { name: 'Coffee Station', description: 'Coffee and tea facilities' },
      outdoor_dining: { name: 'Outdoor Dining', description: 'Al fresco eating area' },
      air_conditioning: { name: 'Air Conditioning', description: 'Climate control' },
      heating: { name: 'Heating', description: 'Warmth and comfort' },
      parking: { name: 'Parking', description: 'Vehicle parking space' },
      laundry: { name: 'Laundry Facilities', description: 'Washing and drying' },
      library: { name: 'Library/Reading Area', description: 'Quiet space with books' },
    };

    // Convert selectedServiceIds to structured service objects
    const services = isMultiDayTrip && Array.isArray((draft as any).selectedServiceIds)
      ? (draft as any).selectedServiceIds.map((id: string) => ({
          id,
          name: serviceMap[id]?.name || id,
          description: serviceMap[id]?.description,
          custom: !serviceMap[id], // Mark as custom if not in standard list
          approvedByAdmin: false
        }))
      : [];

    // Convert selectedAmenityIds to structured amenity objects
    const amenities = isMultiDayTrip && Array.isArray((draft as any).selectedAmenityIds)
      ? (draft as any).selectedAmenityIds.map((id: string) => ({
          id,
          name: amenityMap[id]?.name || id,
          description: amenityMap[id]?.description,
          custom: !amenityMap[id], // Mark as custom if not in standard list
          approvedByAdmin: false
        }))
      : [];

    // Get roles from draft
    const roles = Array.isArray((draft as any).roles) ? (draft as any).roles : [];
    const resolvedPrice = Number((draft as any).pricePerPerson || draft.price || 0);
    const resolvedParticipantReferralDealType = (draft as any).participantReferralDealType ?? null;
    const resolvedParticipantReferralCommissionPct =
      (draft as any).participantReferralCommissionPct ?? "0.00";
    
    // Prepare experience data from draft with explicit type mapping
    const experienceData = applyMarketplaceEconomics({
      title: draft.title || '',
      description: draft.description || '',
      shortDescription: draft.shortDescription,
      // One category list (Tim, 27 Nov, board A1): the group, from the activity
      // when there is one. An old value is stored as its nearest group; a
      // draft that never chose one stays "other" (no label, no filter chip).
      category: (currentCategory((draft as any).activity) ?? currentCategory(draft.category) ?? "other") as any,
      activity: isActivity((draft as any).activity) ? (draft as any).activity : null,
      experienceType,
      greatPillars: normalizeGreatPillarsPayload((draft as any).greatPillars),
      coverImageUrl,
      gallery: draft.gallery || [],
      location: draft.location || '',
      city: (draft as any).city || null,
      latitude: (draft as any).latitude ?? null,
      longitude: (draft as any).longitude ?? null,
      venue: draft.venue,
      startDate,
      endDate,
      // One start and one end time for every event (66.21, A2): a trip starts
      // and ends at a time too, and publishing used to throw a trip's away.
      startTime: (draft as any).startTime || null,
      endTime: (draft as any).endTime || null,
      maxParticipants: normalizedMaxParticipants,
      currentParticipants: 0,
      price: resolvedPrice.toString(),
      pricePerPerson: resolvedPrice.toString(),
      currency: draft.currency || 'eur',
      depositEnabled: !!draft.depositEnabled || (Array.isArray((draft as any).ticketSkus)
        && (draft as any).ticketSkus.some((sku: any) => numberOrZero(sku?.depositPerPerson) > 0)),
      depositPercentage: draft.depositPercentage,
      depositAmount: (draft as any).depositAmount || null,
      balanceDueDays: draft.balanceDueDays || 14,
      creatorId: userId,
      status: "pending_approval" as const,
      submittedAt: new Date(),
      // Minted here so the creator's Preview link carries its own authority and
      // does not depend on the session reaching a public endpoint.
      previewToken: randomBytes(32).toString("hex"),

      // ── Open-to-Venue-Offers fields ──────────────────────────────────────
      // Stored so the venue discovery feed can match venues by city + space type.
      venueType: (draft as any).venueType || null,
      manualVenueName: (draft as any).manualVenueName || null,
      manualVenueAddress: (draft as any).manualVenueAddress || null,
      manualVenueContactName: (draft as any).manualVenueContactName || null,
      manualVenueEmail: (draft as any).manualVenueEmail || null,
      manualVenuePropertyUrl: (draft as any).manualVenuePropertyUrl || null,
      manualVenueDescription: (draft as any).manualVenueDescription || null,
      venueOpenSpaceType: (draft as any).venueOpenSpaceType || null,
      // venueTargetDeal is a preference, not a binding contract — it tells bidding venues
      // what commercial model the creator is hoping for.
      venueTargetDeal: (draft as any).venueTargetDeal || null,
      venueTargetDealValue: (draft as any).venueTargetDealValue || null,
      // Carried onto the published event because a venue reads it there: it is
      // the pitch under every deal, and the entire basis of the offer under
      // Venue Sponsorship and Upfront Rental.
      expectedAudienceSize: (draft as any).expectedAudienceSize ?? null,
      // Path B add-on requests travel with the event so the venue can fill in
      // its own prices from the invite page. Derived from the tickets rather
      // than stored twice: an add-on the organiser priced themselves needs no
      // request, and one they left blank does.
      addonRequests: buildAddonRequests(draft, (draft as any).addonRequests),
      // venue_pending means no venue is confirmed yet; venue_confirmed for all other modes.
      venueStatus: (draft as any).venueType === "open" ? "venue_pending" : "venue_confirmed",

      // Venue mapping: map selectedVenueId to linkedVenueId.
      // For open bids, linkedVenueId stays null until a venue accepts —
      // it gets populated when the Digital Handshake is completed.
      linkedVenueId: (draft as any).venueType === "open" ? null : ((draft as any).selectedVenueId || null),
      venueCompensationModel: ((draft as any).selectedVenueId && (draft as any).venueType !== "open")
        ? ((draft as any).venueCompensationModel || "access_only")
        : "access_only",
      venueFixedFee: (draft as any).venueFixedFee || "0.00",
      venuePerHeadAmount: (draft as any).venuePerHeadAmount || "0.00",
      venueMinimumSpend: (draft as any).venueMinimumSpend || "0.00",
      venueRevenueSharePct: (draft as any).venueRevenueSharePct || (draft as any).venueRevenuePercentage || "0.00",
      venueAccessFee: (draft as any).venueAccessFee || "0.00",

      // Builder-owned columns this mapping used to omit, and therefore delete.
      //
      // `discounts` is the one that was reported: a creator set up "Early Bird
      // — 2.00 EUR off", published, pressed Create shareable link and was told
      // the discount is not set up on this event. It wasn't — the form had it,
      // the draft had it, and this mapping dropped it on the way to the
      // experience row, so the link endpoint looked and found nothing.
      //
      // The other three were losing data just as quietly: a Daytime Space's
      // standing and seated capacity, and whether the participant perk is
      // venue-backed (which decides if it needs the venue's sign-off).
      discounts: Array.isArray((draft as any).discounts) ? (draft as any).discounts : [],
      standingCapacity: (draft as any).standingCapacity ?? null,
      seatedCapacity: (draft as any).seatedCapacity ?? null,
      participantReferralVenueBacked: (draft as any).participantReferralVenueBacked === true,
      // Which partner's Barter Deal supplies the perk, when it is not the
      // venue's. Carried here for the same reason as the line above: the
      // column exists on `experiences` and a mapping that omits it deletes the
      // organiser's answer at publish time.
      participantReferralRewardSourcePartnerId:
        (draft as any).participantReferralRewardSourcePartnerId || null,
      // Carried explicitly, like every other figure in this block. It has a
      // column on `experiences` and was never written to it, so the venue's
      // one-off commitment existed only until the event was published.
      venueCommitmentFee: (draft as any).venueCommitmentFee || "0.00",
      venueBarterTerms: (draft as any).venueBarterTerms || null,
      venuePerRoomPerNight: (draft as any).venuePerRoomPerNight || "0.00",

      // ── Self-Hosted / Manual Address logic ──────────────────────────────
      // If no platform Space is linked the creator is bringing their own venue.
      // Rules:
      //   1. Space revenue share is forced to 0% — no external venue gets a cut.
      //   2. The creator absorbs that % (their share = 100% - platform fee).
      //   3. No Space Handshake needed — experience publishes immediately.
      venueRevenuePercentage: ((draft as any).selectedVenueId)
        ? String(draft.venueRevenuePercentage ?? '0.00')   // platform Space: keep draft value
        : '0.00',                                           // self-hosted: always 0%

      // MVG field mapping: Map frontend MVG fields to backend schema fields
      // Use type assertion for fields that may exist from frontend but not in strict type
      requireMinimumParticipants: resolvedMvgEnabled,
      mvgEnabled: resolvedMvgEnabled,
      // mvgMinimumSize (draft) → minimumParticipants, mvgMinimumSize, mvgMin (experience)
      // Note: Frontend sends as minimumParticipants but draft schema stores as mvgMinimumSize
      minimumParticipants: draft.mvgMinimumSize || (draft as any).minimumParticipants || 6,
      mvgMinimumSize: draft.mvgMinimumSize || (draft as any).minimumParticipants || 6,
      mvgMin: draft.mvgMinimumSize || (draft as any).minimumParticipants || 6,
      // Persist the absolute deadline used by the scheduler and public countdowns.
      mvgDeadline,
      mvgStatus: resolvedMvgEnabled ? "pending" as const : undefined,
      escrowEnabled: resolvedMvgEnabled || false,
      monetisationMode: "creator_led" as const,
      participantReferralDealType: resolvedParticipantReferralDealType,
      participantReferralCommissionPct: resolvedParticipantReferralCommissionPct,
      participantReferralMilestoneAttendeeTarget:
        (draft as any).participantReferralMilestoneAttendeeTarget ?? null,
      participantReferralMilestoneRewardDescription: (draft as any).participantReferralMilestoneRewardDescription || null,
      promotionDealType: (draft as any).promotionDealType
        ?? null,
      promotionMilestoneAttendeeTarget: (draft as any).promotionMilestoneAttendeeTarget || null,
      promotionMilestoneRewardTickets: (draft as any).promotionMilestoneRewardTickets || null,
      promotionBrandPitch: (draft as any).promotionBrandPitch || null,
      promotionSponsorshipAmount: (draft as any).promotionSponsorshipAmount || null,
      promotionSelectedPartnerIds: Array.isArray((draft as any).promotionSelectedPartnerIds)
        ? (draft as any).promotionSelectedPartnerIds
        : [],
      promotionExternalInvites: Array.isArray((draft as any).promotionExternalInvites)
        ? (draft as any).promotionExternalInvites
        : [],
      // The Partners step's repeatable list. Carried onto the published event
      // and then written out as `experience_partners` rows, which is what lets
      // the partner's own side act on the deal. Sanitised rather than copied:
      // a draft saved before a deal type existed must not resurrect it.
      eventPartners: sanitisePartnerEntries((draft as any).eventPartners),
      promoterEnabled: (draft as any).promoterEnabled ?? true,
      influencerCommissionPct: (draft as any).influencerCommissionPct || "0.00",
      promoterCommission: resolvedParticipantReferralCommissionPct,
      commissionMode: resolvedParticipantReferralDealType === "commission_per_ticket" ? "percent" : null,
      commissionValue: resolvedParticipantReferralDealType === "commission_per_ticket"
        ? resolvedParticipantReferralCommissionPct
        : null,
      commissionBasis: resolvedParticipantReferralDealType === "commission_per_ticket" ? "per_spot" : null,
      
      // Revenue split fields
      // Self-hosted: creator gets back whatever % was earmarked for the Space.
      // Platform Space: use the split exactly as the creator configured it.
      ...((() => {
        const isLinked = !!((draft as any).selectedVenueId);
        const platformPct = parseFloat(String(draft.platformPct ?? draft.platformRevenuePercentage ?? 15));
        const venuePct    = isLinked ? parseFloat(String((draft as any).venueRevenuePercentage ?? 0)) : 0;
        const creatorPct  = Math.max(0, 100 - platformPct - venuePct);
        return {
          creatorPct,
          platformPct,
          creatorRevenuePercentage: creatorPct,
          platformRevenuePercentage: platformPct,
        };
      })()),
      
      // Soft-hold fields
      softHoldEnabled: draft.softHoldEnabled || false,
      softHoldDurationHours: draft.softHoldDurationHours || 48,
      
      // Services, Amenities, and Roles
      services,
      amenities,
      roles,
      
      // Itinerary/Plan
      itinerary: (draft as any).itinerary || [],
      
      // Rooms and accommodation
      rooms: normalizedRooms,
      ticketSkus: (((draft as any).ticketSkus && (draft as any).ticketSkus.length > 0)
        ? normalizeTicketSkus((draft as any).ticketSkus)
        : normalizedRooms.map((room: any, index: number) => ({
            id: `sku-${Date.now()}-${index}`,
            sourceRoomId: room.id || `room-${index}`,
            ticketName: room.name || `Ticket ${index + 1}`,
            pricePerPerson: room.pricePerPerson || 0,
            ticketCapacity: room.quantity || 0,
            soldCount: 0,
            depositEnabled: room.depositEnabled || false,
            depositType: room.depositType || 'fixed',
            depositPerPerson: room.depositAmount || 0,
            notes: room.notes || '',
            gallery: room.gallery || [],
          }))),
      accommodationType: isMultiDayTrip ? draft.accommodationType : null,
      
      // Virtual meeting fields
      virtualMeetingUrl: draft.virtualMeetingUrl,
      virtualPlatform: draft.virtualPlatform,
      virtualInstructions: draft.virtualInstructions,
      
      // Terms and conditions mapping
      termsAndConditions: (draft as any).customTerms || null,
      termsDocumentUrl: draft.termsDocumentUrl || null,
      
      createdAt: new Date(),
      updatedAt: new Date(),
    });

  return experienceData;
}

export async function registerRoutes(app: Express): Promise<Server> {
  const emailFromPreferenceToken = (req: any): string => {
    const token = String(req.query?.token || req.body?.token || "");
    if (!token) throw new Error("A valid email preference link is required");
    return verifyEmailPreferenceToken(token).email;
  };

  const maskedEmail = (email: string): string => {
    const [local, domain] = email.split("@");
    if (!domain) return "your email address";
    const visible = local.slice(0, Math.min(2, local.length));
    return `${visible}${"*".repeat(Math.max(2, local.length - visible.length))}@${domain}`;
  };

  app.get("/api/email-preferences", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const email = emailFromPreferenceToken(req);
      const preferences = await getEmailPreferenceSettings(email);
      res.json({ email: maskedEmail(email), preferences });
    } catch {
      res.status(400).json({ message: "This email preference link is invalid or has expired." });
    }
  });

  app.put("/api/email-preferences", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const email = emailFromPreferenceToken(req);
      const source = req.body?.preferences || req.body || {};
      const keys = ["communityEmailsEnabled", "reminderEmailsEnabled", "marketingEmailsEnabled"] as const;
      if (keys.some((key) => typeof source[key] !== "boolean")) {
        return res.status(400).json({ message: "All email preference values are required." });
      }
      const preferences = await updateEmailPreferenceSettings(email, {
        communityEmailsEnabled: source.communityEmailsEnabled,
        reminderEmailsEnabled: source.reminderEmailsEnabled,
        marketingEmailsEnabled: source.marketingEmailsEnabled,
      });
      res.json({ email: maskedEmail(email), preferences });
    } catch {
      res.status(400).json({ message: "This email preference link is invalid or has expired." });
    }
  });

  app.post("/api/email-preferences/unsubscribe", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const email = emailFromPreferenceToken(req);
      const preferences = await unsubscribeFromOptionalEmail(email);
      res.json({ email: maskedEmail(email), preferences, unsubscribed: true });
    } catch {
      res.status(400).json({ message: "This unsubscribe link is invalid or has expired." });
    }
  });

  // Populate req.user from the Bearer token on every API request (non-blocking).
  // Without this, routes that read req.user.claims.sub but lack the isAuthenticated
  // middleware crash in production with "Cannot read properties of undefined
  // (reading 'claims')". Routes that must enforce auth still use isAuthenticated.
  app.use("/api", optionalAuth);

  const resolveCurrentUserId = (req: any): string | undefined => {
    return req.user?.claims?.sub || req.user?.id || (process.env.NODE_ENV === 'development' ? "45788955" : undefined);
  };

  // Partner invite tokens, emails and account ids ride along on every
  // experience row (the partner list is mirrored onto the event). Strip them
  // from every API response for anyone but the event's organiser — once, here,
  // rather than in each of the many routes that return experience rows. The
  // signed-in id only: the development fallback must not make a stranger the owner.
  app.use("/api", (req: any, res: any, next: any) => {
    const json = res.json.bind(res);
    res.json = (body: unknown) => json(redactPartnerSecrets(body, req.user?.claims?.sub || req.user?.id || null));
    next();
  });

  // One Deals page for every role (Tim, point 91): the thread list and the
  // offer shown inside a deal room.
  registerDealThreadRoutes(app, { isAuthenticated, resolveCurrentUserId });
  // Match (Tim, 14 Dec): the swipe stack, and a match that opens a deal room.
  registerMatchRoutes(app, { isAuthenticated, resolveCurrentUserId });

  /**
   * Approve a creator the moment their profile is first complete — but only
   * while creator approval is switched off.
   *
   * Decided here from the platform setting, never from anything in the
   * request: a creator still cannot approve (or un-approve) themselves by
   * posting `approved`, which the schema strips.
   *
   * "First" is the important word. A creator an admin has held has a
   * completed profile already, so their later saves are not a first
   * completion and do not quietly undo the hold.
   */
  const approveOnFirstCompletionIfOpen = async (
    before: CreatorProfile | undefined,
    after: CreatorProfile,
  ): Promise<CreatorProfile> => {
    if (!after?.completed || after.approved || before?.completed === true) return after;
    const approvalRequired = await storage.getCreatorApprovalRequired();
    if (!shouldAutoApproveCreator({ before, after, approvalRequired })) return after;
    return (await storage.setCreatorProfileApproval(after.id, true)) ?? after;
  };

  const normalizePromotionDealType = (experience: any): string | null => {
    return experience?.promotionDealType
      ?? ((experience?.influencerPromotionEnabled || numberOrZero(experience?.influencerCommissionPct) > 0)
        ? "commission_per_ticket"
        : null);
  };

  const isPromoterCompatiblePromotion = (experience: any): boolean => {
    const dealType = normalizePromotionDealType(experience);
    return dealType === "commission_per_ticket" || dealType === "milestone_barter";
  };

  const buildPromoterReferralLink = (
    baseUrl: string,
    slugOrId: string,
    promoterCode: string,
    shareToken?: string | null,
  ): string => {
    const params = new URLSearchParams({ ref: promoterCode });
    if (shareToken) {
      params.set("share", shareToken);
    }
    return `${baseUrl}/experience/${slugOrId}?${params.toString()}`;
  };

  const requireParticipantProfileForCommunity = async (req: any, res: any): Promise<string | null> => {
    const userId = resolveCurrentUserId(req);
    if (!userId) {
      res.status(401).json({ message: "Unauthorized" });
      return null;
    }

    const profile = await storage.getProfile(userId);
    if (!profile) {
      res.status(403).json({
        code: "PARTICIPANT_PROFILE_REQUIRED",
        message: "Complete your profile to unlock the Community Hub and join the Tribe Chat.",
      });
      return null;
    }

    return userId;
  };

  const activeChatBookingStatuses = [
    "pending", "deposit_authorized", "deposit_paid", "confirmed", "fully_paid",
  ] as const;
  const HUB_UNREAD_EMAIL_DELAY_MS = Number(process.env.HUB_UNREAD_EMAIL_DELAY_MS || 5 * 60 * 1000);
  const HUB_UNREAD_EMAIL_COOLDOWN_MS = Number(process.env.HUB_UNREAD_EMAIL_COOLDOWN_MS || 60 * 60 * 1000);
  const CREATOR_HUB_NUDGE_DELAY_MS = Number(process.env.CREATOR_HUB_NUDGE_DELAY_MS || 15 * 60 * 1000);
  const CREATOR_HUB_NUDGE_COOLDOWN_MS = Number(process.env.CREATOR_HUB_NUDGE_COOLDOWN_MS || 6 * 60 * 60 * 1000);
  const paginationFrom = (query: any) => {
    const page = Math.max(1, Number.parseInt(String(query.page || "1"), 10) || 1);
    const pageSize = Math.min(50, Math.max(5, Number.parseInt(String(query.pageSize || "10"), 10) || 10));
    return { page, pageSize, offset: (page - 1) * pageSize };
  };

  const canAccessExperienceChat = async (userId: string, experienceId: string) => {
    const [user, experience, booking] = await Promise.all([
      storage.getUser(userId),
      storage.getExperience(experienceId),
      storage.getBookingByUserAndExperience(userId, experienceId),
    ]);
    if (!experience) return false;
    if (user?.role === "admin" || experience.creatorId === userId) return true;
    return !!booking && activeChatBookingStatuses.includes(booking.status as any);
  };

  const scheduleHubUnreadEmailNotifications = async (experienceId: string, senderId: string): Promise<void> => {
    const [experience, eventBookings] = await Promise.all([
      storage.getExperience(experienceId),
      storage.getExperienceBookings(experienceId),
    ]);
    if (!experience) return;

    const recipientIds = Array.from(new Set(
      eventBookings
        .filter((booking) => activeChatBookingStatuses.includes(booking.status as any))
        .map((booking) => booking.userId)
        .filter((userId): userId is string => !!userId && userId !== senderId),
    ));

    for (const userId of recipientIds) {
      await scheduleCommunityHubUnreadJob({
        experienceId,
        userId,
        delayMs: HUB_UNREAD_EMAIL_DELAY_MS,
        cooldownMs: HUB_UNREAD_EMAIL_COOLDOWN_MS,
      });
    }
  };

  const scheduleCreatorHubNudge = async (experienceId: string, senderId: string, isPrivateMessage: boolean): Promise<void> => {
    if (isPrivateMessage) return;
    const experience = await storage.getExperience(experienceId);
    if (!experience?.creatorId || experience.creatorId === senderId) return;

    await scheduleCreatorHubNudgeJob({
      experienceId,
      creatorId: experience.creatorId,
      delayMs: CREATOR_HUB_NUDGE_DELAY_MS,
      cooldownMs: CREATOR_HUB_NUDGE_COOLDOWN_MS,
    });
  };
  // Auth — Supabase JWT-based (stateless, no sessions)
  app.get("/api/login", (_req, res) => {
    res.redirect("/login");
  });
  app.get("/api/logout", (_req, res) => {
    res.redirect("/");
  });

  /**
   * An internal path to come back to after verifying, or nothing.
   *
   * A participant who clicked "Book" on an event was sent to sign up, and the
   * verification email then dropped them on the homepage — so they had to find
   * the event again, and several did not. Only a single-leading-slash path is
   * accepted, so this can never become an open redirect.
   */
  const safeReturnTo = (value: unknown): string | null => {
    const path = typeof value === 'string' ? value.trim() : '';
    if (!path.startsWith('/') || path.startsWith('//') || path.length > 500) return null;
    return path;
  };

  const verifiedLoginUrl = (appBaseUrl: string, returnTo: string | null): string => {
    const url = new URL(`${appBaseUrl}/login`);
    url.searchParams.set('verified', '1');
    if (returnTo) url.searchParams.set('returnTo', returnTo);
    return url.toString();
  };

  /**
   * Email somebody a fresh link that verifies their address and signs them in.
   *
   * Built on a *recovery* link rather than a magic link for one reason: a
   * recovery link can only be generated for an account that already exists,
   * so this can never create an account for an address nobody signed up with.
   * Using it confirms an unconfirmed address, which is the point. The login
   * page treats it as "verify and continue", not as a password reset.
   *
   * Returns false, quietly, when there is no such account — callers answer the
   * same way either way, so it cannot be used to discover who has one.
   */
  const recentActionLinks = new Map<string, number>();
  const sendFreshSignInLink = async (
    email: string,
    appBaseUrl: string,
    returnTo: string | null,
  ): Promise<boolean> => {
    const admin = getSupabaseAdminClient();
    if (!admin) return false;

    // One a minute per address: enough for someone who missed the first email,
    // not enough to bomb an inbox by holding the button down.
    const last = recentActionLinks.get(email) || 0;
    if (Date.now() - last < 60_000) return true;
    if (recentActionLinks.size > 500) {
      const cutoff = Date.now() - 60_000;
      for (const [address, sentAt] of Array.from(recentActionLinks.entries())) {
        if (sentAt < cutoff) recentActionLinks.delete(address);
      }
    }
    recentActionLinks.set(email, Date.now());

    const destination = verifiedLoginUrl(appBaseUrl, returnTo);
    const { data, error } = await (admin.auth as any).admin.generateLink({
      type: 'recovery',
      email,
      options: { redirectTo: destination },
    });
    if (error || !data?.properties?.action_link) {
      console.warn('[auth] Fresh sign-in link skipped:', error?.message || 'no action link');
      return false;
    }

    await notificationService.sendWelcomeVerifyEmail({
      to: email,
      userFirstName: data?.user?.user_metadata?.first_name || null,
      verifyUrl: buildAppAuthActionUrl(data.properties.action_link, destination, 'recovery'),
    });
    return true;
  };

  /**
   * "I never got the email" — for someone who signed up and cannot get in.
   *
   * Before this there was no way out. Logging in said "Email not confirmed";
   * signing up again said "this email already has an account, log in instead";
   * and round it went. Thirteen accounts in production are stuck exactly there.
   */
  app.post('/api/auth/resend-verification', async (req, res) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      if (!email || !email.includes('@')) {
        return res.status(400).json({ message: 'Enter the email address you signed up with.' });
      }
      await sendFreshSignInLink(email, getAppBaseUrl(req), safeReturnTo(req.body?.returnTo));
      // The same answer whether or not the account exists.
      res.json({ message: 'If that address has an account waiting, a fresh link is on its way.' });
    } catch (error: any) {
      console.error('Error resending verification link:', error);
      res.status(500).json({ message: 'Could not send a new link. Please try again.' });
    }
  });

  app.post('/api/auth/signup', async (req, res) => {
    try {
      const { email, password, role, firstName } = req.body || {};
      const returnTo = safeReturnTo(req.body?.returnTo);
      if (!email || typeof email !== 'string') {
        return res.status(400).json({ message: 'Email is required' });
      }
      if (!password || typeof password !== 'string' || password.length < 6) {
        return res.status(400).json({ message: 'Password must be at least 6 characters' });
      }
      if (!VALID_ROLES.includes(role) || role === 'admin') {
        return res.status(400).json({ message: 'Invalid role' });
      }

      const admin = getSupabaseAdminClient();
      if (!admin) {
        return res.status(503).json({ message: 'Supabase service role is required to send branded verification emails' });
      }

      const normalizedEmail = email.trim().toLowerCase();
      const existingDbUser = await storage.getUserByEmail(normalizedEmail);
      if (existingDbUser) {
        return res.status(409).json({ message: 'This email already has an account. Please log in instead.' });
      }

      const appBaseUrl = getAppBaseUrl(req);
      const cleanFirstName = typeof firstName === 'string' ? firstName.trim() : '';
      const verifiedDestination = verifiedLoginUrl(appBaseUrl, returnTo);
      const { data, error } = await (admin.auth as any).admin.generateLink({
        type: 'signup',
        email: normalizedEmail,
        password,
        options: {
          redirectTo: verifiedDestination,
          data: {
            selected_role: role,
            first_name: cleanFirstName || null,
          },
        },
      });

      if (error) {
        const message = String(error.message || 'Unable to create account');
        if (message.toLowerCase().includes('already')) {
          // Signed up before but never made it in: no app account exists yet,
          // because that is only written on first sign-in. Telling this person
          // to "log in instead" sent them to a login that says their email is
          // not confirmed — a loop with no exit. Send a fresh link instead.
          const resent = await sendFreshSignInLink(normalizedEmail, appBaseUrl, returnTo);
          if (resent) {
            return res.json({
              message: 'You started signing up with this email before — we sent a fresh link to finish.',
              resent: true,
            });
          }
          return res.status(409).json({ message: 'This email already has an account. Please log in instead.' });
        }
        return res.status(400).json({ message });
      }

      const generatedVerifyUrl = data?.properties?.action_link;
      if (!generatedVerifyUrl) {
        return res.status(500).json({ message: 'Unable to generate verification link' });
      }
      const verifyUrl = buildAppAuthActionUrl(
        generatedVerifyUrl,
        verifiedDestination,
        'signup',
      );

      await notificationService.sendWelcomeVerifyEmail({
        to: normalizedEmail,
        userFirstName: cleanFirstName || null,
        verifyUrl,
      });

      res.json({ message: 'Verification email sent' });
    } catch (error: any) {
      console.error('Error sending branded signup email:', error);
      res.status(500).json({ message: error?.message || 'Failed to send verification email' });
    }
  });

  app.post('/api/auth/password-reset', async (req, res) => {
    try {
      const { email } = req.body || {};
      if (!email || typeof email !== 'string') {
        return res.status(400).json({ message: 'Email is required' });
      }

      const admin = getSupabaseAdminClient();
      if (!admin) {
        return res.status(503).json({ message: 'Supabase service role is required to send branded password reset emails' });
      }

      const normalizedEmail = email.trim().toLowerCase();
      const appBaseUrl = getAppBaseUrl(req);
      const { data, error } = await (admin.auth as any).admin.generateLink({
        type: 'recovery',
        email: normalizedEmail,
        options: {
          redirectTo: `${appBaseUrl}/reset-password`,
        },
      });

      if (error) {
        console.warn('Password reset link generation skipped:', error.message);
        return res.json({ message: 'If that email exists, a reset link will be sent.' });
      }

      const generatedResetUrl = data?.properties?.action_link;
      if (generatedResetUrl) {
        const resetUrl = buildAppAuthActionUrl(
          generatedResetUrl,
          `${appBaseUrl}/reset-password`,
          'recovery',
        );
        await notificationService.sendPasswordResetEmail({
          to: normalizedEmail,
          resetUrl,
        });
      }

      res.json({ message: 'If that email exists, a reset link will be sent.' });
    } catch (error: any) {
      console.error('Error sending branded password reset email:', error);
      res.status(500).json({ message: error?.message || 'Failed to send password reset email' });
    }
  });

  // Register OG image + social bot prerender routes (must come before Vite catch-all)
  registerOGRoutes(app);

  // iOS/Android app: universal-link files and in-app account deletion.
  registerAppLinkRoutes(app);
  // The Google Maps browser key for the place finder, read at runtime (Tim, 15 Dec).
  registerMapsConfigRoutes(app);
  registerAccountDeletionRoutes(app);
  registerActivityFeedRoutes(app, db);
  registerProfileAndSlotRoutes(app);
  registerIdeaPartnerRoutes(app);
  registerPushRoutes(app, { isAdmin: checkIsAdmin });
  registerReportRoutes(app, checkIsAdmin);
  // Reports > Suspend user (Tim, 2 Dec).
  registerSuspensionRoutes(app, { isAuthenticated, isAdmin: checkIsAdmin });
  registerAdminProfileRoutes(app, { isAuthenticated, isAdmin: checkIsAdmin });
  registerPromoteRoutes(app);

  app.get('/email-assets/email_logo.png', (_req, res) => {
    const sourceLogoPath = path.resolve(process.cwd(), 'client', 'public', 'assets', 'email_logo.png');
    const builtLogoPath = path.resolve(process.cwd(), 'dist', 'public', 'assets', 'email_logo.png');
    const logoPath = fs.existsSync(sourceLogoPath) ? sourceLogoPath : builtLogoPath;
    try {
      if (!fs.existsSync(logoPath)) return res.status(404).send('Logo not found');
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.type('png');
      return res.sendFile(logoPath);
    } catch {
      res.status(404).send('Logo not found');
    }
  });

  // Serve hero video with explicit range-request support so browsers can stream it
  app.get('/assets/hero-video.mp4', (req, res) => {
    const videoPath = path.resolve(process.cwd(), 'client/public/assets/hero-video.mp4');
    try {
      const stat = fs.statSync(videoPath);
      const fileSize = stat.size;
      const range = req.headers.range;
      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
        const chunksize = end - start + 1;
        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize,
          'Content-Type': 'video/mp4',
        });
        fs.createReadStream(videoPath, { start, end }).pipe(res);
      } else {
        res.writeHead(200, {
          'Content-Length': fileSize,
          'Accept-Ranges': 'bytes',
          'Content-Type': 'video/mp4',
        });
        fs.createReadStream(videoPath).pipe(res);
      }
    } catch {
      res.status(404).send('Video not found');
    }
  });

  // Stripe webhook endpoint - must use raw body for signature verification
  app.post('/api/webhooks/stripe', express.raw({ type: 'application/json' }), async (req, res) => {
    const sig = req.headers['stripe-signature'];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!sig) {
      console.error('No Stripe signature in webhook');
      return res.status(400).send('No signature');
    }

    if (!webhookSecret) {
      console.error('STRIPE_WEBHOOK_SECRET not configured');
      return res.status(500).send('Webhook secret not configured');
    }

    // A Connect platform normally ends up with more than one endpoint on this URL
    // — one for events on the platform account, one for events on connected
    // accounts — and Stripe issues a separate signing secret per endpoint. With a
    // single secret every delivery from the other endpoint failed verification and
    // was dropped with a 400, which is how account.updated never arrived and left
    // creator verification status permanently stale. Accept a comma-separated list
    // and try each; one secret keeps working exactly as before.
    const webhookSecrets = webhookSecret
      .split(',')
      .map((secret) => secret.trim())
      .filter(Boolean);

    let event: Stripe.Event | undefined;
    let lastError: any;

    for (const secret of webhookSecrets) {
      try {
        event = stripe.webhooks.constructEvent(req.body, sig, secret);
        break;
      } catch (err: any) {
        lastError = err;
      }
    }

    if (!event) {
      console.error('Webhook signature verification failed:', lastError?.message);
      return res.status(400).send(`Webhook Error: ${lastError?.message}`);
    }

    // Dispatch to the comprehensive webhook handler
    try {
      await handleStripeWebhook(event, stripe);
      res.json({ received: true });
    } catch (error: any) {
      console.error(`[Webhook] Error handling ${event.type}:`, error);
      res.status(500).json({ error: 'Webhook handler failed' });
    }
  });

  // Check whether a Supabase-authenticated user already has a DB row.
  // Returns { exists: true, user } or { exists: false } — never auto-creates.
  // Used by the signup flow to decide between "new user" and "existing user" paths.
  app.get('/api/auth/user/exists', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const email = req.user.email || req.user.claims.email;
      const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : undefined;
      const user = await storage.getUser(userId) || (normalizedEmail ? await storage.getUserByEmail(normalizedEmail) : undefined);
      res.json({ exists: !!user, user: user ?? null });
    } catch (error) {
      console.error("Error checking user existence:", error);
      res.status(500).json({ message: "Failed to check user" });
    }
  });

  // Auth routes - get (or auto-create) user from database
  // ── Cities (66.24) ─────────────────────────────────────────────────────────
  // The city a visitor is offered first, from the country of their internet
  // address. Looked up on this server; nothing is stored or sent elsewhere.
  app.get("/api/city/suggest", (req, res) => {
    res.set("Cache-Control", "private, no-store, max-age=0");
    res.json(suggestedCityForIp(visitorIp(req as any)));
  });

  // The city menu: upcoming public events per city.
  app.get("/api/cities", async (_req, res) => {
    try {
      const listed = (await storage.getExperiences({})).filter(isPublicExperienceListable);
      res.json(countEventsByCity(listed as any[], (event) => !hasExperiencePassed(event)));
    } catch (error) {
      console.error("Error counting events per city:", error);
      res.status(500).json({ message: "Could not count events per city" });
    }
  });

  // A logged-in person's chosen city, so the choice follows them to any device.
  app.put("/api/me/city", isAuthenticated, async (req: any, res) => {
    try {
      const raw = String(req.body?.city ?? "").trim();
      const city = raw === ALL_CITIES ? ALL_CITIES : normalizeCityName(raw);
      if (!city) return res.status(400).json({ message: "Choose a city" });
      await db.update(users).set({ preferredCity: city } as any).where(eq(users.id, req.user.claims.sub));
      res.json({ city });
    } catch (error) {
      console.error("Error saving chosen city:", error);
      res.status(500).json({ message: "Could not save the city" });
    }
  });

  app.get('/api/auth/user', isAuthenticated, async (req: any, res) => {
    try {
      res.set('Cache-Control', 'private, no-store, max-age=0');
      const userId = req.user.claims.sub;
      const email = req.user.email;
      const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : undefined;
      const metadataRole = typeof req.user.signupRole === 'string' ? req.user.signupRole : undefined;
      const metadataFirstName = typeof req.user.userMetadata?.first_name === 'string'
        ? req.user.userMetadata.first_name.trim()
        : '';
      const initialRole = metadataRole && metadataRole !== 'admin' && VALID_ROLES.includes(metadataRole)
        ? metadataRole
        : 'participant';

      let user = await storage.getUser(userId);

      if (!user) {
        const existingByEmail = normalizedEmail ? await storage.getUserByEmail(normalizedEmail) : undefined;
        if (existingByEmail) {
          // Every role the account holds, for the app's B2B mode (point 79).
          return res.json({ ...existingByEmail, roles: await rolesForUser(existingByEmail, await checkIsAdmin(req)), signupRole: metadataRole ?? null });
        }

        // First Supabase login — auto-create DB row with defaults
        user = await storage.upsertUser({
          id: userId,
          email: normalizedEmail,
          firstName: metadataFirstName || null,
          lastName: null,
          profileImageUrl: null,
          role: initialRole as any,
        });
      }

      // Every role the account holds, for the app's B2B mode (point 79), and
      // the role chosen at sign-up: the app opens in it on the first login
      // (point 91).
      res.json({ ...user, roles: await rolesForUser(user, await checkIsAdmin(req)), signupRole: metadataRole ?? null });
    } catch (error) {
      console.error("Error fetching user:", error);
      res.status(500).json({ message: "Failed to fetch user" });
    }
  });

  // ─── Guest Checkout ────────────────────────────────────────────────────────
  // Creates (or finds) a lightweight participant account so unauthenticated
  // visitors can complete a purchase without hitting a hard login wall.
  // The returned { guestUserId, isNew } is used by the checkout flow to
  // associate the booking with the account that was just created/found.
  app.post('/api/auth/guest-checkout', async (req, res) => {
    try {
      const { email, firstName, lastName } = req.body;
      if (!email || typeof email !== 'string') {
        return res.status(400).json({ message: 'Email is required' });
      }
      const normalizedEmail = email.trim().toLowerCase();

      // Look for an existing user with that email
      const existing = await storage.getUserByEmail(normalizedEmail);
      if (existing) {
        // Return the existing account — they can upgrade to a full login later
        return res.json({ guestUserId: existing.id, isNew: false });
      }

      // Programmatically create a guest participant account (no password / Supabase session)
      const guestId = `guest_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
      const newUser = await storage.upsertUser({
        id: guestId,
        email: normalizedEmail,
        firstName: firstName?.trim() || null,
        lastName: lastName?.trim() || null,
        profileImageUrl: null,
        role: 'participant',
      });

      return res.json({ guestUserId: newUser.id, isNew: true });
    } catch (error) {
      console.error('Error creating guest account:', error);
      res.status(500).json({ message: 'Failed to create guest account' });
    }
  });

  // Valid roles list including promoter
  const VALID_ROLES = ['participant', 'creator', 'venue_provider', 'service_provider', 'admin', 'promoter'];

  // Role assignment endpoint — users can switch their own role.
  // The 'admin' role can only be assigned by an existing admin.
  app.post('/api/auth/assign-role', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const email = req.user.email || req.user.claims.email;
      const { role } = req.body;
      const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : undefined;

      if (!VALID_ROLES.includes(role)) {
        return res.status(400).json({ message: "Invalid role" });
      }

      // Only admins may assign the admin role
      if (role === 'admin' && !await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Only admins can assign the admin role" });
      }

      // Ensure the DB row exists — on first signup the row hasn't been created yet,
      // so updateUserRole would hit zero rows and silently return undefined.
      const existingByEmail = normalizedEmail ? await storage.getUserByEmail(normalizedEmail) : undefined;
      const existing = await storage.getUser(userId) || existingByEmail;
      if (!existing) {
        await storage.upsertUser({
          id: userId,
          email: normalizedEmail,
          firstName: null,
          lastName: null,
          profileImageUrl: null,
          role: role as any,
        });
      }

      // The role column is the single source of truth for authorization.
      const accountId = existing?.id || userId;
      const updatedUser = await storage.updateUserRole(accountId, role);

      // Participants automatically get the promoter role so they can
      // share referral links and earn commission from day one.
      if (role === 'participant') {
        await storage.ensureUserReferralCode(accountId);
      }

      res.json({ message: "Role updated successfully", user: updatedUser });
    } catch (error) {
      console.error("Error updating user role:", error);
      res.status(500).json({ message: "Failed to update role" });
    }
  });

  // Backward-compatible endpoint: "adding" a role now switches the account's
  // single role, matching /api/auth/assign-role.
  app.post('/api/auth/add-role', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const email = req.user.email || req.user.claims.email;
      const { role } = req.body;
      const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : undefined;

      if (!VALID_ROLES.includes(role)) {
        return res.status(400).json({ message: 'Invalid role' });
      }
      if (role === 'admin' && !await checkIsAdmin(req)) {
        return res.status(403).json({ message: 'Only admins can assign the admin role' });
      }

      const user = await storage.getUser(userId) || (normalizedEmail ? await storage.getUserByEmail(normalizedEmail) : undefined);

      if (!user) {
        const newUser = await storage.upsertUser({
          id: userId,
          email: normalizedEmail,
          firstName: null,
          lastName: null,
          profileImageUrl: null,
          role,
        });
        return res.json({ message: 'Role updated successfully', user: newUser });
      }

      if (user.role === role) {
        return res.json({ message: 'Role already active', user });
      }

      const updatedUser = await storage.updateUserRole(user.id, role);

      // Auto-generate a referral code when promoter role is added
      if (role === 'promoter' || role === 'participant') {
        await storage.ensureUserReferralCode(user.id);
      }

      res.json({ message: 'Role updated successfully', user: updatedUser });
    } catch (error) {
      console.error('Error adding role:', error);
      res.status(500).json({ message: 'Failed to add role' });
    }
  });

  // Admin-only: promote another user to admin (or any role)
  app.post('/api/admin/users/:userId/assign-role', isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const { userId } = req.params;
      const { role } = req.body;
      if (!VALID_ROLES.includes(role)) {
        return res.status(400).json({ message: "Invalid role" });
      }
      const updatedUser = await storage.updateUserRole(userId, role);
      res.json({ message: "Role assigned successfully", user: updatedUser });
    } catch (error) {
      console.error("Error assigning role:", error);
      res.status(500).json({ message: "Failed to assign role" });
    }
  });

  // Get user's available roles (for role switcher)
  app.get('/api/auth/user-roles', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const email = req.user.email || req.user.claims.email;
      const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : undefined;
      const user = await storage.getUser(userId) || (normalizedEmail ? await storage.getUserByEmail(normalizedEmail) : undefined);
      
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }
      
      res.json({
        activeRole: user.role,
        availableRoles: user.role ? [user.role] : []
      });
    } catch (error) {
      console.error("Error fetching user roles:", error);
      res.status(500).json({ message: "Failed to fetch user roles" });
    }
  });

  // ========== PROMOTER ATTRIBUTION ENDPOINTS ==========
  
  // Look up promoter by referral code (public - rate limit recommended in production)
  app.get('/api/promoters/by-code/:code', async (req, res) => {
    try {
      const { code } = req.params;
      if (!code || code.length < 3) {
        return res.status(400).json({ message: "Invalid referral code" });
      }
      
      const promoter = await storage.getUserByPromoterCode(code);
      if (!promoter) {
        return res.status(404).json({ message: "Referral code not found" });
      }
      
      // Return only minimal info - no PII
      res.json({
        promoterId: promoter.id,
        valid: true
      });
    } catch (error) {
      console.error("Error looking up promoter:", error);
      res.status(500).json({ message: "Failed to look up promoter" });
    }
  });

  // Store promoter attribution in cookie (called when user visits with ?ref=)
  app.post('/api/promoter-attribution', async (req: any, res) => {
    try {
      const { referralCode, experienceId, shareToken } = req.body;
      if ((!referralCode || referralCode.length < 3) && !shareToken) {
        return res.status(400).json({ message: "Invalid referral code" });
      }

      let trackedPromotion = shareToken
        ? await storage.getPromoterExperienceByShareToken(String(shareToken))
        : undefined;

      if (!trackedPromotion && referralCode && experienceId) {
        const event = await storage.getExperience(String(experienceId)) || await storage.getExperienceBySlug(String(experienceId));
        if (event) trackedPromotion = await storage.getEventPartnerTracking(event.id, referralCode);
      }
      const partnerEntry = trackedPromotion?.promotionDealId
        ? await storage.getExperiencePartner(trackedPromotion.promotionDealId) : undefined;
      const partnerCode = partnerEntry?.status === 'confirmed' && partnerEntry.partnerUserId === trackedPromotion?.promoterId
        ? partnerEntry.refCode : null;

      let promoter = trackedPromotion
        ? await storage.getUser(trackedPromotion.promoterId)
        : null;

      if (!promoter && referralCode) {
        promoter = await storage.getUserByPromoterCode(referralCode);
      }

      if (!promoter) {
        return res.status(404).json({ message: "Referral code not found" });
      }

      if (referralCode && promoter.promoterCode && promoter.promoterCode !== referralCode && partnerCode !== referralCode) {
        return res.status(400).json({ message: "Referral link is invalid for this promoter" });
      }

      const effectiveReferralCode = partnerCode || promoter.promoterCode || referralCode;
      if (!effectiveReferralCode) {
        return res.status(400).json({ message: "Referral code is missing for this promoter" });
      }

      const trackedExperienceId = trackedPromotion?.experienceId || experienceId || null;

      // ── Record the referral click ─────────────────────────────────────────
      const visitorUserId = req.user?.claims?.sub ?? null;
      // Hash the IP so we can deduplicate without storing PII
      const rawIp = req.headers['x-forwarded-for']?.toString().split(',')[0] || req.socket.remoteAddress || '';
      const crypto = await import('crypto');
      const ipHash = crypto.createHash('sha256').update(rawIp).digest('hex').slice(0, 16);

      await storage.recordReferralClick({
        promoterCode: effectiveReferralCode,
        promoterId: promoter.id,
        experienceId: trackedExperienceId,
        promoterExperienceId: trackedPromotion?.id ?? null,
        visitorUserId,
        ipHash,
        userAgent: req.headers['user-agent'] ?? null,
      });

      // Set HttpOnly cookie with promoter info (survives auth redirect)
      const cookieValue = JSON.stringify({
        promoterId: promoter.id,
        referralCode: effectiveReferralCode,
        shareToken: trackedPromotion?.shareToken || shareToken || null,
        promoterExperienceId: trackedPromotion?.id || null,
        experienceId: trackedExperienceId,
        timestamp: Date.now(),
      });

      res.cookie('promoter_ref', cookieValue, {
        httpOnly: true,
        secure: process.env.NODE_ENV !== 'development',
        sameSite: 'lax',
        maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
        signed: false
      });

      res.json({
        success: true,
        promoterId: promoter.id,
        referralCode: effectiveReferralCode,
        shareToken: trackedPromotion?.shareToken || shareToken || null,
        promoterExperienceId: trackedPromotion?.id || null,
        experienceId: trackedExperienceId,
      });
    } catch (error) {
      console.error("Error storing promoter attribution:", error);
      res.status(500).json({ message: "Failed to store attribution" });
    }
  });

  // Persist promoter referrer to user record (called after login)
  app.post('/api/auth/set-referrer', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const { promoterId, referralCode } = req.body;
      
      // Check if user already has a referrer (don't override)
      const user = await storage.getUser(userId);
      if (user?.referredByPromoterId) {
        return res.json({ 
          message: "Referrer already set",
          referredByPromoterId: user.referredByPromoterId
        });
      }
      
      // Validate promoter exists
      let validPromoterId = promoterId;
      if (!validPromoterId && referralCode) {
        const promoter = await storage.getUserByPromoterCode(referralCode);
        validPromoterId = promoter?.id;
      }
      
      if (!validPromoterId) {
        return res.status(400).json({ message: "Invalid promoter" });
      }
      
      // Persist referrer to user record
      const updatedUser = await storage.setUserReferrer(userId, validPromoterId);
      
      // Clear the cookie now that we've persisted
      res.clearCookie('promoter_ref');
      
      res.json({
        success: true,
        referredByPromoterId: updatedUser.referredByPromoterId
      });
    } catch (error) {
      console.error("Error setting referrer:", error);
      res.status(500).json({ message: "Failed to set referrer" });
    }
  });

  // Ensure the logged-in user has a referral code (auto-generates one if needed).
  // Also auto-registers the experience in promoterExperiences so "My Trips" is populated
  // for participants who share from the experience page (not just the experience pool).
  app.post('/api/me/ensure-referral-code', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const { experienceId, bookingId, requireBooking } = req.body ?? {};

      // The post-checkout celebration page must never manufacture a referral
      // link for somebody who merely opened its URL. Generic share-kit calls
      // intentionally omit requireBooking and keep their existing behaviour.
      if (requireBooking === true) {
        if (!experienceId) {
          return res.status(400).json({
            code: "EXPERIENCE_REQUIRED",
            message: "An experience is required to verify this booking",
          });
        }

        const booking = bookingId
          ? await storage.getBooking(bookingId)
          : await storage.getBookingByUserAndExperience(userId, experienceId);
        if (!isActivePostCheckoutBooking(booking, userId, experienceId)) {
          return res.status(403).json({
            code: "BOOKING_REQUIRED",
            message: "A valid booking is required before creating this referral link",
          });
        }
      }

      const referralCode = await storage.ensureUserReferralCode(userId);

      // Use the actual request host so the link works in dev AND production
      const baseUrl = getAppBaseUrl(req);
      let referralLink: string;
      if (experienceId) {
        const promotedExperience = await storage.promoteExperience(userId, experienceId);
        const experience = await storage.getExperience(experienceId);
        const slugOrId = experience?.slug || experienceId;
        referralLink = buildPromoterReferralLink(
          baseUrl,
          slugOrId,
          referralCode,
          promotedExperience.shareToken,
        );

        // Auto-register this experience in the user's promoter list so their
        // "My Trips" section shows it even if they found it via the experience page
        // (not the experience pool). Idempotent — onConflictDoNothing inside.
      } else {
        referralLink = `${baseUrl}/?ref=${referralCode}`;
      }

      res.json({ referralCode, referralLink });
    } catch (error) {
      console.error("Error ensuring referral code:", error);
      res.status(500).json({ message: "Failed to generate referral code" });
    }
  });

  const resolveImpactAudience = async (userId: string): Promise<"participant" | "official_partner"> => {
    const [profile, promotedExperiences] = await Promise.all([
      storage.getPromoterProfile(userId),
      storage.getPromoterExperiences(userId),
    ]);
    return profile?.completed || promotedExperiences.some((item) => item.referralAudience === "official_partner")
      ? "official_partner"
      : "participant";
  };

  // Get impact stats for any authenticated user (no promoter role required)
  // Powers the Rewards & Referrals page recruitment stats + gamification
  app.get('/api/me/impact-stats', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      // Ensure user has a referral code (auto-generates if missing)
      const referralCode = await storage.ensureUserReferralCode(userId);

      const audience = await resolveImpactAudience(userId);
      const promoterBookings = await storage.getPromoterBookings(userId, audience);

      const friendsJoined = promoterBookings.length;
      const experienceEntries = await Promise.all(
        Array.from(new Set(promoterBookings.map((booking) => booking.experienceId))).map(async (experienceId) => [
          experienceId,
          await storage.getExperience(experienceId),
        ] as const),
      );
      const experienceById = new Map(experienceEntries);

      // Sum active commissions by currency (estimated + locked + paid, not voided).
      let tripCreditsEarned = 0;
      let tripCreditsCurrency: string | null = null;
      const tripCreditsByCurrency = summarizeImpactEarnings(
        promoterBookings.map((booking) => ({
          booking,
          experienceCurrency: experienceById.get(booking.experienceId)?.currency,
        })),
      );
      const creditCurrencies = Object.keys(tripCreditsByCurrency);
      if (creditCurrencies.length === 1) {
        tripCreditsCurrency = creditCurrencies[0];
        tripCreditsEarned = tripCreditsByCurrency[tripCreditsCurrency];
      }

      // Most recent experience for share CTA (from latest booking or promoted experiences)
      let shareExperience: any = null;
      if (promoterBookings.length > 0) {
        const sorted = [...promoterBookings].sort((a, b) =>
          new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
        );
        const recentExpId = sorted[0].experienceId;
        const exp = experienceById.get(recentExpId) || await storage.getExperience(recentExpId);
        if (exp) {
          shareExperience = {
            id: exp.id,
            title: exp.title,
            location: exp.location,
            coverImageUrl: exp.coverImageUrl,
            lifecycleStatus: computeLifecycleStatus({
              status: exp.status || '',
              mvgStatus: exp.mvgStatus,
              requireMinimumParticipants: exp.requireMinimumParticipants,
            }),
            currency: exp.currency,
          };
        }
      }

      // Use real click data from referralClicks table
      const clickStats = await storage.getReferralClickStats(userId, { referralAudience: audience });

      res.json({
        referralCode,
        friendsJoined,
        peopleInvited: clickStats.totalClicks,   // real: every click on their referral link
        uniqueVisitors: clickStats.uniqueClicks,
        conversionRate: clickStats.conversionRate,
        tripCreditsEarned,
        tripCreditsCurrency,
        tripCreditsByCurrency,
        shareExperience,
      });
    } catch (error) {
      console.error("Error fetching impact stats:", error);
      res.status(500).json({ message: "Failed to fetch impact stats" });
    }
  });

  // ===== PROMOTER DASHBOARD ROUTES (Read-Only) =====
  // Helper: resolve userId with dev bypass.
  // Open to every authenticated user — all queries are scoped to the caller's own
  // userId, and tracking links are earned by participants (post-checkout sharing)
  // and brands (accepted promotion deals) whose accounts can hold any role.
  const resolvePromoterUserId = async (req: any, res: any): Promise<string | null> => {
    const userId = resolveCurrentUserId(req);
    if (!userId) { res.status(401).json({ message: 'Not authenticated' }); return null; }
    return userId;
  };

  // Get promoter earnings summary
  app.get('/api/promoter/earnings', isAuthenticated, async (req: any, res) => {
    try {
      const userId = await resolvePromoterUserId(req, res);
      if (!userId) return;
      const audience = await resolveImpactAudience(userId);
      const summary = await storage.getPromoterEarningsSummary(userId, audience);
      res.json(summary);
    } catch (error) {
      console.error("Error fetching promoter earnings:", error);
      res.status(500).json({ message: "Failed to fetch earnings" });
    }
  });

  // Get experiences promoted by this promoter
  app.get('/api/promoter/experiences', isAuthenticated, async (req: any, res) => {
    try {
      const userId = await resolvePromoterUserId(req, res);
      if (!userId) return;

      const dbUser = await storage.getUser(userId);
      const promoterCode = dbUser?.promoterCode || await storage.ensureUserReferralCode(userId);
      const baseUrl = getAppBaseUrl(req);
      const audience = await resolveImpactAudience(userId);
      const experiences = (await storage.getPromoterExperiences(userId))
        .filter((item) => item.referralAudience === audience);
      // Add lifecycleStatus to each promoted experience
      const enriched = await Promise.all((experiences || []).map(async (item: any) => {
        if (item.experience) {
          const slugOrId = item.experience.slug || item.experience.id;
          const acceptedDeal = item.promotionDealId
            ? await storage.getPromotionDeal(item.promotionDealId)
            : undefined;
          const acceptedTerms = acceptedDeal?.terms || {};
          const officialOffer = item.referralAudience === 'official_partner'
            ? {
                ...item.experience,
                promotionDealType: acceptedDeal?.dealType || item.experience.promotionDealType,
                influencerCommissionPct: acceptedTerms.commissionPct ?? item.experience.influencerCommissionPct,
                promotionMilestoneAttendeeTarget: acceptedTerms.milestoneAttendeeTarget ?? item.experience.promotionMilestoneAttendeeTarget,
                promotionMilestoneRewardTickets: acceptedTerms.milestoneRewardTickets ?? item.experience.promotionMilestoneRewardTickets,
                promotionBrandPitch: acceptedTerms.brandPitch ?? item.experience.promotionBrandPitch,
                promotionSponsorshipAmount: acceptedTerms.sponsorshipAmount ?? item.experience.promotionSponsorshipAmount,
                currency: acceptedTerms.currency ?? item.experience.currency,
              }
            : null;
          const mvgProgress = item.experience.requireMinimumParticipants
            ? await storage.getMVGProgress(item.experience.id)
            : null;
          const mvgMet = mvgProgress?.mvg_met ?? item.experience.mvgStatus === 'met';
          const resolvedMvgStatus = mvgMet ? 'met' : (item.experience.mvgStatus || 'pending');
          // An event partner (a community invited from the event's Partners
          // step) gets the same link Partner Home shows: their deal's own code,
          // and the member discount if the deal has one. The personal code below
          // carried neither, so members paid full price and the booking did not
          // count for the partner deal.
          const eventPartner = item.referralAudience === 'official_partner' && item.promotionDealId && !acceptedDeal
            ? await storage.getExperiencePartner(item.promotionDealId)
            : null;
          const partnerLink = eventPartner && eventPartner.partnerUserId === userId
            ? await eventPartnerShareLink(eventPartner, item.experience, baseUrl)
            : null;
          return {
            ...item,
            referralLink: partnerLink || buildPromoterReferralLink(
              baseUrl,
              slugOrId,
              promoterCode,
              item.shareToken,
            ),
            referralAudience: item.referralAudience || 'participant',
            promotionDeal: acceptedDeal || null,
            dealOffer: officialOffer,
            experience: {
              ...item.experience,
              currentParticipants: mvgProgress?.current_participants ?? item.experience.currentParticipants,
              mvgMin: mvgProgress?.minimum_participants ?? item.experience.mvgMin,
              minimumParticipants: mvgProgress?.minimum_participants ?? item.experience.minimumParticipants,
              mvgMet,
              mvgStatus: resolvedMvgStatus,
              lifecycleStatus: computeLifecycleStatus({
                status: item.experience.status || '',
                mvgStatus: resolvedMvgStatus,
                requireMinimumParticipants: item.experience.requireMinimumParticipants,
                mvgMet,
              }),
            },
          };
        }
        return {
          ...item,
          lifecycleStatus: computeLifecycleStatus({
            status: item.status || '',
            mvgStatus: item.mvgStatus,
            requireMinimumParticipants: item.requireMinimumParticipants,
          }),
        };
      }));
      res.json(enriched);
    } catch (error) {
      console.error("Error fetching promoted experiences:", error);
      res.status(500).json({ message: "Failed to fetch promoted experiences" });
    }
  });

  // Get detailed bookings for promoter
  app.get('/api/promoter/bookings', isAuthenticated, async (req: any, res) => {
    try {
      const userId = await resolvePromoterUserId(req, res);
      if (!userId) return;
      
      const audience = await resolveImpactAudience(userId);
      const bookings = await storage.getPromoterBookings(userId, audience);
      
      // Enrich with experience info
      const enrichedBookings = await Promise.all(
        bookings.map(async (booking) => {
          const experience = await storage.getExperience(booking.experienceId);
          const bookingValue = resolveBookingGrossValue(booking as any).toFixed(2);
          const currency = normalizeCurrency(experience?.currency, booking.commissionCurrency);
          return {
            ...booking,
            experienceName: experience?.title || 'Unknown Experience',
            experienceSlug: experience?.slug,
            bookingValue,
            totalAmount: bookingValue,
            currency,
            commissionCurrency: normalizeCurrency(booking.commissionCurrency, experience?.currency),
          };
        })
      );
      
      res.json(enrichedBookings);
    } catch (error) {
      console.error("Error fetching promoter bookings:", error);
      res.status(500).json({ message: "Failed to fetch bookings" });
    }
  });

  // Get promoter's referral code and info
  app.get('/api/promoter/info', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const user = await storage.getUser(userId);
      // Auto-ensure referral code exists
      const referralCode = user?.promoterCode || await storage.ensureUserReferralCode(userId);
      res.json({
        promoterCode: referralCode,
        firstName: user?.firstName,
        lastName: user?.lastName,
      });
    } catch (error) {
      console.error("Error fetching promoter info:", error);
      res.status(500).json({ message: "Failed to fetch promoter info" });
    }
  });

  app.get('/api/promoter-profile', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const profile = await storage.getPromoterProfile(userId);
      if (!profile) {
        return res.status(404).json({ message: "Promoter profile not found" });
      }

      // Read live from Stripe, so a partner who finished Stripe is shown as
      // connected, and one who did not is told what Stripe still needs (66.27b).
      const payout = await resolvePartnerPayoutAccount(userId, profile).catch(() => null);
      res.json({
        ...profile,
        stripeVerificationStatus: payout?.stripeVerificationStatus ?? profile.stripeVerificationStatus,
        payoutReason: payout?.reason ?? null,
      });
    } catch (error) {
      console.error("Error fetching promoter profile:", error);
      res.status(500).json({ message: "Failed to fetch promoter profile" });
    }
  });

  app.post('/api/promoter-profile', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const validation = insertPromoterProfileSchema.safeParse({
        ...req.body,
        completed: true,
      });
      if (!validation.success) {
        return res.status(400).json({
          message: "Invalid promoter profile data",
          errors: validation.error.issues,
        });
      }

      const profile = await storage.createOrUpdatePromoterProfile(userId, {
        ...validation.data,
        // Only ids the taxonomy knows. An unknown category would store a value
        // the matcher can never match and no screen can render — and this is
        // the field two-way matching will read.
        promotesCategories: sanitiseCategories(validation.data.promotesCategories),
      });
      res.json(profile);
    } catch (error) {
      console.error("Error saving promoter profile:", error);
      res.status(500).json({ message: "Failed to save promoter profile" });
    }
  });

  app.post('/api/promoter/stripe-connect', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const [user, existingProfile] = await Promise.all([
        storage.getUser(userId),
        storage.getPromoterProfile(userId),
      ]);
      const profile = existingProfile || await storage.createOrUpdatePromoterProfile(userId, {
        displayName: [user?.firstName, user?.lastName].filter(Boolean).join(' ') || user?.email || 'Participant',
        bio: '',
        completed: false,
      });

      let account: Stripe.Account;
      if (profile.stripeAccountId) {
        account = await stripe.accounts.retrieve(profile.stripeAccountId);
      } else {
        account = await stripe.accounts.create({
          type: 'express',
          email: user?.email || undefined,
          metadata: { userId, accountPurpose: 'promoter_payouts' },
        });
        await storage.updatePromoterProfileStripe(userId, account.id);
      }

      const accountLink = await stripe.accountLinks.create({
        account: account.id,
        refresh_url: `${getAppBaseUrl(req)}/promoter/profile-setup?stripe_refresh=true`,
        return_url: `${getAppBaseUrl(req)}/promoter?stripe_success=true`,
        type: 'account_onboarding',
      });
      res.json({ url: accountLink.url });
    } catch (error: any) {
      console.error("Error creating promoter Stripe Connect URL:", error);
      res.status(500).json({ message: "Failed to start Stripe Connect onboarding" });
    }
  });

  app.get('/api/promoter-profile/by-code/:code', async (req, res) => {
    try {
      const { code } = req.params;
      if (!code || code.length < 3) {
        return res.status(400).json({ message: "Invalid referral code" });
      }

      const promoter = await storage.getUserByPromoterCode(code);
      if (!promoter) {
        return res.status(404).json({ message: "Referral code not found" });
      }

      const profile = await storage.getPromoterProfileByUserId(promoter.id);
      const fallbackName = `${promoter.firstName || ""} ${promoter.lastName || ""}`.trim();

      res.json({
        promoterId: promoter.id,
        referralCode: promoter.promoterCode,
        displayName: profile?.displayName || fallbackName || "Great promoter",
        profilePhoto: profile?.profilePhoto || promoter.profileImageUrl || null,
        bio: profile?.bio || null,
        completed: !!profile?.completed,
      });
    } catch (error) {
      console.error("Error fetching public promoter profile:", error);
      res.status(500).json({ message: "Failed to fetch promoter profile" });
    }
  });

  app.get('/api/promotion/platform-partners', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "Not authenticated" });
      }

      // An organiser choosing who to invite needs to recognise a person, not to
      // hold their contact details. This list is readable by every signed-in
      // user, so it carries an avatar and a name — the same shape as picking a
      // venue from the catalogue — and nothing else. Email and bio are the
      // partner's to share once a deal is actually under way.
      const promoters = await storage.getAllPromoters();
      const partners = await Promise.all(promoters.map(async (promoter) => {
        const profile = await storage.getPromoterProfileByUserId(promoter.id);
        const fallbackName = `${promoter.firstName || ""} ${promoter.lastName || ""}`.trim();

        return {
          id: promoter.id,
          role: "promoter",
          // Never the email: falling back to it published an address under the
          // heading of a name.
          displayName: profile?.displayName || fallbackName || "Platform partner",
          profilePhoto: profile?.profilePhoto || promoter.profileImageUrl || null,
          completed: !!profile?.completed,
        };
      }));

      res.json(partners
        .filter((partner) => partner.completed)
        .map(({ completed: _completed, ...partner }) => partner));
    } catch (error) {
      console.error("Error fetching promotion platform partners:", error);
      res.status(500).json({ message: "Failed to fetch platform partners" });
    }
  });

  // Promoter click-through stats (clicks, unique visitors, conversions, rate)
  app.get('/api/promoter/click-stats', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const stats = await storage.getReferralClickStats(userId);
      res.json(stats);
    } catch (error) {
      console.error("Error fetching click stats:", error);
      res.status(500).json({ message: "Failed to fetch click stats" });
    }
  });

  // Get experience pool - promotable experiences (open to all authenticated users)
  app.get('/api/promoter/experience-pool', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "Not authenticated" });
      }

      const dbUser = await storage.getUser(userId);
      const partnerProfile = await storage.getPromoterProfile(userId);
      if (!partnerProfile?.completed) {
        return res.json([]);
      }

      const promoterCode = dbUser?.promoterCode || await storage.ensureUserReferralCode(userId);
      const baseUrl = getAppBaseUrl(req);

      // Get all promotable experiences
      const experiences = await storage.getPromotableExperiences();

      // Get which ones this promoter is already promoting
      const promotedRows = await storage.getPromoterPromotedExperiences(userId);
      const promotedByExperienceId = new Map(
        promotedRows
          .filter((row) => row.referralAudience === "official_partner")
          .map((row) => [row.experienceId, row]),
      );

      // Get this partner's marketplace bids (Option C: Accept / Counter Offer) so the
      // pool card can show the current negotiation state instead of the raw actions again.
      const marketplaceDeals = await storage.getMarketplacePromotionDealsForPartner(userId);
      const marketplaceDealByExperienceId = new Map(
        marketplaceDeals.map((deal) => [deal.experienceId, deal]),
      );

      // Enrich with promotion status and lifecycle state (single source of truth)
      const enrichedExperiences = experiences.map(exp => ({
        ...exp,
        isPromoting: promotedByExperienceId.has(exp.id),
        shareToken: promotedByExperienceId.get(exp.id)?.shareToken || null,
        referralLink: buildPromoterReferralLink(
          baseUrl,
          exp.slug || exp.id,
          promoterCode,
          promotedByExperienceId.get(exp.id)?.shareToken || null,
        ),
        lifecycleStatus: computeLifecycleStatus({
          status: exp.status || '',
          mvgStatus: exp.mvgStatus,
          requireMinimumParticipants: exp.requireMinimumParticipants,
        }),
        marketplaceDeal: marketplaceDealByExperienceId.get(exp.id) || null,
      }));

      res.json(enrichedExperiences);
    } catch (error) {
      console.error("Error fetching experience pool:", error);
      res.status(500).json({ message: "Failed to fetch experience pool" });
    }
  });

  // Promote an experience - generate referral link
  app.post('/api/promoter/promote/:experienceId', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      
      const { experienceId } = req.params;
      
      // Verify the experience exists and is promotable (approved/published status only)
      const experience = await storage.getExperience(experienceId);
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }
      
      if (experience.status !== 'approved' && experience.status !== 'published') {
        return res.status(400).json({ message: "Only approved or published experiences can be promoted" });
      }

      if (!isPromoterCompatiblePromotion(experience)) {
        return res.status(400).json({ message: "This creator offer is not set up for promoters" });
      }
      if (experience.promotionDealType) {
        return res.status(400).json({ message: "Accept or counter the official partner deal before promoting" });
      }
      
      // Load promoter's DB record to get (or generate) their referral code
      let dbUser = await storage.getUser(userId);
      if (!dbUser) {
        return res.status(404).json({ message: "User not found" });
      }
      const partnerProfile = await storage.getPromoterProfile(userId);
      if (!partnerProfile?.completed) {
        return res.status(403).json({ message: "Complete your official partner profile before joining public partner deals" });
      }

      // Ensure the user has a referral code — generate one if missing
      if (!dbUser.promoterCode) {
        await storage.ensureUserReferralCode(userId);
        dbUser = await storage.getUser(userId);
      }

      // Register promotion (idempotent — onConflictDoNothing inside)
      const promotedExperience = await storage.promoteExperience(userId, experienceId, {
        referralAudience: 'official_partner',
      });

      // Build a fully-qualified, trackable referral link
      const baseUrl = getAppBaseUrl(req);
      const slug = experience.slug || experience.id;
      const promoterCode = dbUser?.promoterCode ?? '';
      const referralLink = buildPromoterReferralLink(
        baseUrl,
        slug,
        promoterCode,
        promotedExperience.shareToken,
      );

      res.json({
        success: true,
        experienceId,
        experienceSlug: slug,
        promoterCode,
        shareToken: promotedExperience.shareToken,
        promoterExperienceId: promotedExperience.id,
        referralLink,
        message: "Experience added to your promotions!",
      });
    } catch (error) {
      console.error("Error promoting experience:", error);
      res.status(500).json({ message: "Failed to promote experience" });
    }
  });

  // ── Digital Handshake: Promotion Deals (Part 3) ──

  // Fire-and-forget email helpers — a failed email must never fail the API call.
  const partnerDisplayName = async (partnerId: string | null | undefined, fallback?: string | null) => {
    if (!partnerId) return fallback || 'A partner';
    const partner = await storage.getUser(partnerId);
    const name = `${partner?.firstName || ''} ${partner?.lastName || ''}`.trim();
    return name || partner?.email || fallback || 'A partner';
  };

  // Partner responded to a direct offer (accept/decline) → notify the creator.
  const notifyCreatorOfPromotionResponse = (deal: any, partnerId: string, action: 'accepted' | 'declined') => {
    (async () => {
      const [creator, experience, partnerName] = await Promise.all([
        storage.getUser(deal.creatorId),
        storage.getExperience(deal.experienceId),
        partnerDisplayName(partnerId, deal.partnerName),
      ]);
      if (!creator?.email || !experience) return;
      await notificationService.sendPromotionOfferResponseEmail({
        to: creator.email,
        recipientName: creator.firstName,
        partnerName,
        experienceTitle: experience.title,
        experienceSlugOrId: (experience as any).slug || experience.id,
        action,
        dealType: deal.dealType,
        terms: deal.terms,
        currency: (experience as any).currency,
      });
    })().catch((err) => console.error('Promotion response email failed:', err?.message || err));
  };

  // Creator resolved a marketplace counter offer → notify the partner who countered.
  const notifyPartnerOfCounterResolution = (deal: any, action: 'accepted' | 'declined') => {
    (async () => {
      const [partner, experience] = await Promise.all([
        deal.partnerId ? storage.getUser(deal.partnerId) : Promise.resolve(undefined),
        storage.getExperience(deal.experienceId),
      ]);
      const to = partner?.email || deal.partnerEmail;
      if (!to || !experience) return;
      await notificationService.sendPromotionCounterResolvedEmail({
        to,
        recipientName: partner?.firstName || deal.partnerName,
        experienceTitle: experience.title,
        experienceSlugOrId: (experience as any).slug || experience.id,
        action,
        dealType: deal.dealType,
        terms: deal.terms,
        currency: (experience as any).currency,
      });
    })().catch((err) => console.error('Counter resolution email failed:', err?.message || err));
  };

  const notifyPartnerOfPartnershipConfirmation = (deal: any) => {
    (async () => {
      const [partner, experience] = await Promise.all([
        deal.partnerId ? storage.getUser(deal.partnerId) : Promise.resolve(undefined),
        storage.getExperience(deal.experienceId),
      ]);
      const to = partner?.email || deal.partnerEmail;
      if (!to || !experience) return;
      const tracking = deal.partnerId
        ? await storage.promoteExperience(deal.partnerId, deal.experienceId, {
            referralAudience: 'official_partner',
            promotionDealId: deal.id,
          })
        : null;
      const partnerCode = partner?.promoterCode || (deal.partnerId ? await storage.ensureUserReferralCode(deal.partnerId) : null);
      const trackingParams = partnerCode ? new URLSearchParams({ ref: partnerCode }) : null;
      if (trackingParams && tracking?.shareToken) trackingParams.set('share', tracking.shareToken);
      await notificationService.sendPartnershipConfirmedEmail({
        to,
        partnerName: partner?.firstName || deal.partnerName,
        eventName: experience.title,
        dealSummary: formatPromotionDealSummary(deal.dealType, deal.terms, (experience as any).currency),
        trackingLink: trackingParams
          ? `${publicAppBaseUrl()}/experience/${(experience as any).slug || experience.id}?${trackingParams.toString()}`
          : undefined,
        eventKey: `partnership_confirmed:${deal.id}`,
      });
    })().catch((err) => console.error('Partnership confirmation email failed:', err?.message || err));
  };

  const createPromotionSponsorshipCheckout = async (req: any, deal: any) => {
    if (deal.dealType !== "financial_sponsorship" || deal.status !== "pending_payment") {
      throw new Error("This deal is not awaiting a sponsorship payment");
    }

    const amount = Number(deal.terms?.sponsorshipAmount || 0);
    const amountCents = Math.round(amount * 100);
    if (!Number.isFinite(amount) || amountCents <= 0) {
      throw new Error("A valid sponsorship amount is required");
    }
    const currency = String(deal.terms?.currency || "EUR").toLowerCase();
    if (!/^[a-z]{3}$/.test(currency)) throw new Error("A valid sponsorship currency is required");
    const experience = await storage.getExperience(deal.experienceId);
    if (!experience) throw new Error("Experience not found");
    if (experience.endDate && new Date(experience.endDate).getTime() < Date.now()) {
      throw new Error("Sponsorship payment is unavailable after the experience has ended");
    }

    if (deal.stripeCheckoutSessionId) {
      const existingSession = await stripe.checkout.sessions.retrieve(deal.stripeCheckoutSessionId);
      if (existingSession.status === "open" && existingSession.url) return existingSession;
    }

    const baseUrl = getAppBaseUrl(req);
    const sponsorshipMeta = {
      type: "promotion_sponsorship",
      promotionDealId: deal.id,
      experienceId: deal.experienceId,
      creatorId: deal.creatorId,
      partnerId: deal.partnerId || "",
      sponsorshipAmountCents: String(amountCents),
    };
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      line_items: [{
        quantity: 1,
        price_data: {
          currency,
          unit_amount: amountCents,
          product_data: {
            name: `Financial Sponsorship — ${experience.title}`,
            description: "Flat-fee event sponsorship for brand exposure",
          },
        },
      }],
      metadata: sponsorshipMeta,
      payment_intent_data: { metadata: sponsorshipMeta },
      success_url: `${baseUrl}/promoter/experience-pool?sponsorship=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseUrl}/promoter/experience-pool?sponsorship=cancelled&deal=${deal.id}`,
    }, {
      idempotencyKey: `promotion-sponsorship:${deal.id}:${deal.updatedAt?.getTime?.() || "initial"}`,
    });
    await storage.setPromotionSponsorshipCheckoutSession(deal.id, session.id);
    return session;
  };

  // GET /api/promoter/offers — Direct offers (Options A & B) sent to this partner.
  // Accept/Decline only — matches the spec's "Brand can only click Accept or Decline".
  app.get('/api/promoter/offers', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const dbUser = await storage.getUser(userId);
      const rows = await storage.getDirectPromotionDealsForPartner(userId, dbUser?.email);

      res.json(rows.map(({ deal, experience }) => ({
        ...deal,
        experienceTitle: experience.title,
        experienceSlug: experience.slug,
        experienceStartDate: experience.startDate,
        experienceLocation: experience.location,
      })));
    } catch (error) {
      console.error("Error fetching promoter offers:", error);
      res.status(500).json({ message: "Failed to fetch offers" });
    }
  });

  app.post('/api/promoter/offers/:dealId/accept', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const updated = await storage.respondToDirectPromotionDeal(req.params.dealId, userId, 'accept');
      if (!updated) return res.status(404).json({ message: "Offer not found or already resolved" });
      if (updated.dealType === "financial_sponsorship") {
        const session = await createPromotionSponsorshipCheckout(req, updated);
        return res.json({ ...updated, requiresPayment: true, checkoutUrl: session.url });
      }
      notifyCreatorOfPromotionResponse(updated, userId, 'accepted');
      notifyPartnerOfPartnershipConfirmation(updated);
      res.json({ ...updated, requiresPayment: false });
    } catch (error) {
      console.error("Error accepting offer:", error);
      res.status(500).json({ message: "Failed to accept offer" });
    }
  });

  app.post('/api/promoter/offers/:dealId/decline', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const updated = await storage.respondToDirectPromotionDeal(req.params.dealId, userId, 'decline');
      if (!updated) return res.status(404).json({ message: "Offer not found or already resolved" });
      notifyCreatorOfPromotionResponse(updated, userId, 'declined');
      res.json(updated);
    } catch (error) {
      console.error("Error declining offer:", error);
      res.status(500).json({ message: "Failed to decline offer" });
    }
  });

  // Marketplace bid (Option C): accept the creator's baseline terms as-is.
  app.post('/api/promoter/experience-pool/:experienceId/accept-deal', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const partnerProfile = await storage.getPromoterProfile(userId);
      if (!partnerProfile?.completed) return res.status(403).json({ message: "Verified partner profile required" });

      const experience = await storage.getExperience(req.params.experienceId);
      if (!experience) return res.status(404).json({ message: "Experience not found" });
      if (experience.status !== 'approved' && experience.status !== 'published') {
        return res.status(400).json({ message: "This experience is not open for deals" });
      }

      const deal = await storage.createOrUpdateMarketplacePromotionDeal(req.params.experienceId, userId, 'accept');
      if (deal.dealType === "financial_sponsorship") {
        const session = await createPromotionSponsorshipCheckout(req, deal);
        return res.json({ ...deal, requiresPayment: true, checkoutUrl: session.url });
      }
      notifyCreatorOfPromotionResponse(deal, userId, 'accepted');
      notifyPartnerOfPartnershipConfirmation(deal);
      res.json({ ...deal, requiresPayment: false });
    } catch (error: any) {
      console.error("Error accepting marketplace deal:", error);
      res.status(500).json({ message: error?.message || "Failed to accept deal" });
    }
  });

  // Marketplace bid (Option C): counter the creator's baseline terms — sends the
  // proposal back to the Creator's dashboard to Accept/Decline.
  app.post('/api/promoter/experience-pool/:experienceId/counter-deal', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const partnerProfile = await storage.getPromoterProfile(userId);
      if (!partnerProfile?.completed) return res.status(403).json({ message: "Verified partner profile required" });

      const experience = await storage.getExperience(req.params.experienceId);
      if (!experience) return res.status(404).json({ message: "Experience not found" });
      if (experience.status !== 'approved' && experience.status !== 'published') {
        return res.status(400).json({ message: "This experience is not open for deals" });
      }

      const { terms, message } = req.body || {};
      const normalizedTerms = normalizePromotionCounterTerms(
        experience.promotionDealType || "",
        terms,
        experience.currency || "EUR",
      );
      const deal = await storage.createOrUpdateMarketplacePromotionDeal(
        req.params.experienceId,
        userId,
        'counter',
        normalizedTerms,
        message,
      );

      // Counter offer goes back to the creator's dashboard — notify them by email.
      (async () => {
        const [creator, partnerName] = await Promise.all([
          storage.getUser(deal.creatorId),
          partnerDisplayName(userId),
        ]);
        if (!creator?.email) return;
        await notificationService.sendPromotionCounterReceivedEmail({
          to: creator.email,
          recipientName: creator.firstName,
          partnerName,
          experienceTitle: experience.title,
          experienceSlugOrId: (experience as any).slug || experience.id,
          dealType: deal.dealType,
          terms: deal.terms,
          currency: (experience as any).currency,
          message,
        });
      })().catch((err) => console.error('Counter offer email failed:', err?.message || err));

      res.json(deal);
    } catch (error: any) {
      console.error("Error countering marketplace deal:", error);
      res.status(500).json({ message: error?.message || "Failed to submit counter offer" });
    }
  });

  // GET /api/creator/promotion-deals — everything the creator has sent or received:
  // pending direct offers, incoming counters awaiting a decision, and resolved deals.
  app.get('/api/creator/promotion-deals', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const rows = await storage.getPromotionDealsForCreator(userId);

      res.json(rows.map(({ deal, experience, partner }) => ({
        ...deal,
        experienceTitle: experience.title,
        experienceSlug: experience.slug,
        partnerName: partner ? `${partner.firstName || ''} ${partner.lastName || ''}`.trim() || partner.email : deal.partnerName,
        partnerEmail: partner?.email || deal.partnerEmail,
      })));
    } catch (error) {
      console.error("Error fetching creator promotion deals:", error);
      res.status(500).json({ message: "Failed to fetch promotion deals" });
    }
  });

  app.get('/api/creator/perk-fulfillments', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      res.json(await storage.getCreatorPerkFulfillments(userId));
    } catch (error) {
      console.error("Error fetching perk fulfillments:", error);
      res.status(500).json({ message: "Failed to fetch perk fulfillments" });
    }
  });

  app.patch('/api/creator/perk-fulfillments/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { status, notes } = req.body || {};
      if (status !== "unlocked" && status !== "fulfilled") {
        return res.status(400).json({ message: "Status must be unlocked or fulfilled" });
      }
      const updated = await storage.updatePerkFulfillmentStatus(req.params.id, userId, status, notes);
      if (!updated) return res.status(404).json({ message: "Perk fulfillment not found" });
      res.json(updated);
    } catch (error) {
      console.error("Error updating perk fulfillment:", error);
      res.status(500).json({ message: "Failed to update perk fulfillment" });
    }
  });

  app.post('/api/creator/promotion-deals/:dealId/accept', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const updated = await storage.respondToCreatorPromotionDeal(req.params.dealId, userId, 'accept');
      if (!updated) return res.status(404).json({ message: "Deal not found or not awaiting your response" });
      notifyPartnerOfCounterResolution(updated, 'accepted');
      res.json(updated);
    } catch (error) {
      console.error("Error accepting counter offer:", error);
      res.status(500).json({ message: "Failed to accept counter offer" });
    }
  });

  app.post('/api/creator/promotion-deals/:dealId/decline', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const updated = await storage.respondToCreatorPromotionDeal(req.params.dealId, userId, 'decline');
      if (!updated) return res.status(404).json({ message: "Deal not found or not awaiting your response" });
      notifyPartnerOfCounterResolution(updated, 'declined');
      res.json(updated);
    } catch (error) {
      console.error("Error declining counter offer:", error);
      res.status(500).json({ message: "Failed to decline counter offer" });
    }
  });

  app.post('/api/promoter/promotion-deals/:dealId/sponsorship-checkout', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const deal = await storage.getPromotionDeal(req.params.dealId);
      if (!deal || deal.partnerId !== userId) return res.status(404).json({ message: "Sponsorship deal not found" });
      if (deal.paymentStatus === "paid") return res.json({ requiresPayment: false, status: "accepted" });

      const session = await createPromotionSponsorshipCheckout(req, deal);
      res.json({ requiresPayment: true, checkoutUrl: session.url, status: deal.status });
    } catch (error: any) {
      console.error("Error creating promotion sponsorship checkout:", error);
      res.status(500).json({ message: error?.message || "Failed to start sponsorship payment" });
    }
  });

  app.post('/api/promoter/promotion-sponsorship/confirm', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const sessionId = String(req.body?.sessionId || "");
      if (!sessionId.startsWith("cs_")) return res.status(400).json({ message: "A valid Checkout session is required" });

      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.metadata?.type !== "promotion_sponsorship" || session.metadata?.partnerId !== userId) {
        return res.status(403).json({ message: "This sponsorship payment does not belong to you" });
      }
      if (session.payment_status !== "paid") {
        return res.status(409).json({ message: "Sponsorship payment is not complete" });
      }

      await finalizePromotionSponsorshipSession(session);
      const deal = session.metadata?.promotionDealId
        ? await storage.getPromotionDeal(session.metadata.promotionDealId)
        : undefined;
      res.json({ success: true, deal, message: "Sponsorship paid and deal confirmed" });
    } catch (error: any) {
      console.error("Error confirming promotion sponsorship:", error);
      res.status(500).json({ message: error?.message || "Failed to confirm sponsorship payment" });
    }
  });

  // Experience draft routes
  app.get('/api/experience-drafts', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const drafts = await storage.getExperienceDraftsByCreator(userId);
      res.json(drafts);
    } catch (error) {
      console.error("Error fetching experience drafts:", error);
      res.status(500).json({ message: "Failed to fetch drafts" });
    }
  });

  app.post('/api/experience-drafts', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      
      // Normalize date fields before saving (defense in depth).
      const parsedBody = { ...req.body };
      parsedBody.greatPillars = normalizeGreatPillarsPayload(parsedBody.greatPillars);
      parsedBody.monetisationMode = "creator_led";
      parsedBody.ticketSkus = normalizeTicketSkus(parsedBody.ticketSkus);
      // The idea phase's own answers. The column is free-form json, so what the
      // client sent is rebuilt here rather than trusted.
      if ('concept' in parsedBody) parsedBody.concept = sanitiseConcept(parsedBody.concept);

      // A trip's start and end are calendar days, not moments, so they are
      // anchored to the day whatever timezone the browser sent them from.
      // Without this a creator east of UTC stored the day before, and the
      // venue's calendar held the wrong date.
      if (parsedBody.startDate) parsedBody.startDate = toCalendarDate(parsedBody.startDate);
      if (parsedBody.endDate) parsedBody.endDate = toCalendarDate(parsedBody.endDate);
      // Repeat (30 Nov, board BuildDate).
      if (parsedBody.repeat !== undefined) parsedBody.repeat = isEventRepeat(parsedBody.repeat) ? parsedBody.repeat : null;
      if (parsedBody.repeatUntil !== undefined) {
        const until = parsedBody.repeatUntil ? new Date(parsedBody.repeatUntil) : null;
        parsedBody.repeatUntil = until && !isNaN(until.getTime()) ? until : null;
      }
      if (parsedBody.mvgDeadline) {
        const date = new Date(parsedBody.mvgDeadline);
        parsedBody.mvgDeadline = !isNaN(date.getTime()) ? date : null;
      }

      const draftData = sanitizeDraftNumerics(applyMarketplaceEconomics({ ...parsedBody, creatorId: userId }));
      const draft = await storage.createExperienceDraft(draftData);
      res.json(draft);
    } catch (error: any) {
      console.error("Error creating experience draft:", error);
      res.status(500).json({ message: "Failed to create draft", detail: error?.message });
    }
  });

  app.put('/api/experience-drafts/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { id } = req.params;
      console.log("Updating draft:", id, "for user:", userId);
      
      // Remove fields that should not be updated by client.
      const {
        id: _id, creatorId: _creatorId, createdAt: _createdAt, updatedAt: _updatedAt,
        ...cleanBody
      } = req.body;

      // Normalize date fields before saving (defense in depth)
      const updateData = { ...cleanBody };
      updateData.greatPillars = normalizeGreatPillarsPayload(updateData.greatPillars);
      updateData.monetisationMode = "creator_led";
      if (updateData.ticketSkus !== undefined) {
        updateData.ticketSkus = normalizeTicketSkus(updateData.ticketSkus);
      }
      if ('concept' in updateData) updateData.concept = sanitiseConcept(updateData.concept);

      // Convert date strings to valid Date objects or null if invalid
      if (updateData.startDate !== undefined) {
        if (updateData.startDate === null || updateData.startDate === '') {
          updateData.startDate = null;
        } else {
          const date = new Date(updateData.startDate);
          updateData.startDate = !isNaN(date.getTime()) ? date : null;
        }
      }
      if (updateData.endDate !== undefined) {
        if (updateData.endDate === null || updateData.endDate === '') {
          updateData.endDate = null;
        } else {
          const date = new Date(updateData.endDate);
          updateData.endDate = !isNaN(date.getTime()) ? date : null;
        }
      }
      if (updateData.mvgDeadline !== undefined) {
        if (updateData.mvgDeadline === null || updateData.mvgDeadline === '') {
          updateData.mvgDeadline = null;
        } else {
          const date = new Date(updateData.mvgDeadline);
          updateData.mvgDeadline = !isNaN(date.getTime()) ? date : null;
        }
      }
      // Repeat (30 Nov, board BuildDate): a known value, and a real last day.
      if (updateData.repeat !== undefined) {
        updateData.repeat = isEventRepeat(updateData.repeat) ? updateData.repeat : null;
      }
      if (updateData.repeatUntil !== undefined) {
        const until = updateData.repeatUntil ? new Date(updateData.repeatUntil) : null;
        updateData.repeatUntil = until && !isNaN(until.getTime()) ? until : null;
      }
      
      // An admin finishing someone else's draft saves it as that draft's owner,
      // so it stays theirs. Anyone else can only ever write their own drafts.
      let ownerId = userId;
      const existingDraft = await storage.getExperienceDraftById(id);
      if (existingDraft && existingDraft.creatorId !== userId && await checkIsAdmin(req)) {
        ownerId = existingDraft.creatorId;
      }
      const draft = await storage.updateExperienceDraft(id, ownerId, sanitizeDraftNumerics(updateData));
      res.json(draft);
    } catch (error: any) {
      console.error("Error updating experience draft:", error);
      res.status(500).json({ message: "Failed to update draft", detail: error?.message });
    }
  });

  app.delete('/api/experience-drafts/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { id } = req.params;
      await storage.deleteExperienceDraft(id, userId);
      // A deleted idea leaves the Collab board. Never fails the delete itself.
      await storage.withdrawCollabIdeasForDraft(id).catch((error) =>
        console.error("Draft deleted, but its Collab posting stayed open:", error));
      res.json({ message: "Draft deleted" });
    } catch (error) {
      console.error("Error deleting experience draft:", error);
      res.status(500).json({ message: "Failed to delete draft" });
    }
  });

  // Get latest draft for user
  app.get('/api/experience-drafts/latest', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const drafts = await storage.getExperienceDraftsByCreator(userId);
      const latest = drafts.sort((a, b) => {
        const bDate = b.updatedAt || b.createdAt;
        const aDate = a.updatedAt || a.createdAt;
        if (!bDate || !aDate) return 0;
        return new Date(bDate).getTime() - new Date(aDate).getTime();
      })[0];
      res.json(latest || null);
    } catch (error) {
      console.error("Error fetching latest draft:", error);
      res.status(500).json({ message: "Failed to get latest draft" });
    }
  });

  // Get specific draft by ID
  app.get('/api/experience-drafts/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { id } = req.params;
      const draft = await storage.getExperienceDraftById(id);
      
      if (!draft) {
        return res.status(404).json({ message: "Draft not found" });
      }
      
      // Verify ownership. An admin may open anyone's draft to finish it for them.
      if (draft.creatorId !== userId && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Access denied" });
      }

      res.json(draft);
    } catch (error) {
      console.error("Error fetching draft:", error);
      res.status(500).json({ message: "Failed to fetch draft" });
    }
  });

  // Delete all user drafts
  app.delete('/api/experience-drafts', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const drafts = await storage.getExperienceDraftsByCreator(userId);
      for (const draft of drafts) {
        await storage.deleteExperienceDraft(draft.id, userId);
        await storage.withdrawCollabIdeasForDraft(draft.id).catch((error) =>
          console.error("Draft deleted, but its Collab posting stayed open:", error));
      }
      res.json({ message: "All drafts deleted" });
    } catch (error) {
      console.error("Error deleting drafts:", error);
      res.status(500).json({ message: "Failed to delete drafts" });
    }
  });

  // Field name mapping: frontend → backend database columns
  const mapFrontendFieldsToDB = (data: any) => {
    const mapped = { ...data };
    // Map frontend field names to database column names
    if ('type' in mapped) {
      mapped.type = data.type; // Keep as 'type' for drafts, will be mapped to 'experienceType' on publish
    }
    if ('selectedVenueId' in mapped) {
      mapped.selectedVenueId = data.selectedVenueId; // Keep as 'selectedVenueId' for drafts, will be mapped to 'linkedVenueId' on publish
    }
    if ('concept' in mapped) mapped.concept = sanitiseConcept(mapped.concept);
    // Before validation: a cover that is not an http(s) picture is dropped,
    // not allowed to fail the whole save.
    return withSafeImageFields(mapped);
  };

  // Save Draft API endpoint - Creates new draft with incomplete data
  app.post('/api/events/saveDraft', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      console.log("Creating new draft for user:", userId);
      console.log("Draft data received:", req.body);
      
      // Normalize date fields before validation
      const parsedBody = { ...req.body };
      
      // A trip's start and end are calendar days, not moments, so they are
      // anchored to the day whatever timezone the browser sent them from.
      // Without this a creator east of UTC stored the day before, and the
      // venue's calendar held the wrong date.
      if (parsedBody.startDate) parsedBody.startDate = toCalendarDate(parsedBody.startDate);
      if (parsedBody.endDate) parsedBody.endDate = toCalendarDate(parsedBody.endDate);
      // Repeat (30 Nov, board BuildDate).
      if (parsedBody.repeat !== undefined) parsedBody.repeat = isEventRepeat(parsedBody.repeat) ? parsedBody.repeat : null;
      if (parsedBody.repeatUntil !== undefined) {
        const until = parsedBody.repeatUntil ? new Date(parsedBody.repeatUntil) : null;
        parsedBody.repeatUntil = until && !isNaN(until.getTime()) ? until : null;
      }
      if (parsedBody.mvgDeadline) {
        const date = new Date(parsedBody.mvgDeadline);
        parsedBody.mvgDeadline = !isNaN(date.getTime()) ? date : null;
      }

      // Map frontend field names to backend
      const mappedBody = mapFrontendFieldsToDB(parsedBody);

      // Validate draft data using Zod schema
      const validationResult = insertExperienceDraftSchema.safeParse(mappedBody);
      
      if (!validationResult.success) {
        const errors = validationResult.error.errors.map(err => `${err.path.join('.')}: ${err.message}`);
        console.error("Draft validation failed:", errors);
        return res.status(400).json({ 
          success: false,
          message: "Validation failed",
          errors,
          details: validationResult.error.issues
        });
      }

      const draftData: any = applyMarketplaceEconomics({
        ...validationResult.data,
        // Convert types to match database schema
        price: validationResult.data.price?.toString(),
        creatorId: userId,
        status: 'draft' as const,
        createdAt: new Date(),
        updatedAt: new Date()
      });
      
      // Always create new draft - don't update existing ones here
      const result = await storage.createExperienceDraft(draftData);
      
      res.json({ 
        success: true, 
        message: "Draft saved successfully",
        draft: result 
      });
    } catch (error: any) {
      console.error("Error saving draft:", error);
      res.status(500).json({ 
        success: false,
        message: "Failed to save draft", 
        error: error?.message || "Unknown error" 
      });
    }
  });

  // Update Draft API endpoint - Updates existing draft until published
  app.put('/api/events/updateDraft/:id', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const draftId = req.params.id;
      console.log("Updating draft:", draftId, "for user:", userId);
      console.log("Update data received:", req.body);
      
      // Only allow updates if status is still 'draft'
      const existingDraft = await storage.getExperienceDraft(draftId, userId);
      if (!existingDraft) {
        return res.status(404).json({ 
          success: false,
          message: "Draft not found" 
        });
      }
      
      if (existingDraft.status !== 'draft') {
        return res.status(400).json({ 
          success: false,
          message: "Cannot update draft - already published or pending review" 
        });
      }
      
      // Normalize date fields before validation
      const parsedBody = { ...req.body };
      
      // A trip's start and end are calendar days, not moments, so they are
      // anchored to the day whatever timezone the browser sent them from.
      // Without this a creator east of UTC stored the day before, and the
      // venue's calendar held the wrong date.
      if (parsedBody.startDate) parsedBody.startDate = toCalendarDate(parsedBody.startDate);
      if (parsedBody.endDate) parsedBody.endDate = toCalendarDate(parsedBody.endDate);
      // Repeat (30 Nov, board BuildDate).
      if (parsedBody.repeat !== undefined) parsedBody.repeat = isEventRepeat(parsedBody.repeat) ? parsedBody.repeat : null;
      if (parsedBody.repeatUntil !== undefined) {
        const until = parsedBody.repeatUntil ? new Date(parsedBody.repeatUntil) : null;
        parsedBody.repeatUntil = until && !isNaN(until.getTime()) ? until : null;
      }
      if (parsedBody.mvgDeadline) {
        const date = new Date(parsedBody.mvgDeadline);
        parsedBody.mvgDeadline = !isNaN(date.getTime()) ? date : null;
      }

      // Map frontend field names to backend
      const mappedBody = mapFrontendFieldsToDB(parsedBody);

      // Validate update data using Zod schema (partial validation for updates)
      const validationResult = insertExperienceDraftSchema.partial().safeParse(mappedBody);
      
      if (!validationResult.success) {
        const errors = validationResult.error.errors.map(err => `${err.path.join('.')}: ${err.message}`);
        console.error("Draft update validation failed:", errors);
        return res.status(400).json({ 
          success: false,
          message: "Validation failed",
          errors,
          details: validationResult.error.issues
        });
      }

      const updateData: any = { 
        ...validationResult.data,
        // Convert types to match database schema
        price: validationResult.data.price?.toString(),
        creatorId: userId,
        status: 'draft' as const,
        updatedAt: new Date()
      };
      
      const result = await storage.updateExperienceDraft(draftId, userId, updateData);
      
      res.json({ 
        success: true, 
        message: "Draft updated successfully",
        draft: result 
      });
    } catch (error: any) {
      console.error("Error updating draft:", error);
      res.status(500).json({ 
        success: false,
        message: "Failed to update draft", 
        error: error?.message || "Unknown error" 
      });
    }
  });

  // Publish Event API endpoint - Finalizes draft and sets to pending
  app.post('/api/events/publishEvent/:id', async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user.claims.sub;
      const draftId = req.params.id;
      console.log("Publishing event:", draftId, "for user:", userId);
      console.log("Event data received:", req.body);
      
      // Verify draft exists and belongs to user
      const existingDraft = await storage.getExperienceDraft(draftId, userId);
      if (!existingDraft) {
        return res.status(404).json({ 
          success: false,
          message: "Draft not found" 
        });
      }
      
      // Validate required fields for publishing
      const errors: string[] = [];
      
      // Check if this is a demo event (bypass validation for demos)
      const isDemoEvent = req.body.title?.toLowerCase().includes('mystic') && 
                         req.body.title?.toLowerCase().includes('marrakesh');
      
      // Required: Cover photo
      if (!isDemoEvent) {
        if (!req.body.coverImageUrl || req.body.coverImageUrl.trim() === '') {
          errors.push("Cover photo is required and must be uploaded");
        } else {
          // Validate URL format
          try {
            const url = new URL(req.body.coverImageUrl);
            const allowedProtocols = ['https:', 'http:', 'blob:', 'data:'];
            if (!allowedProtocols.includes(url.protocol)) {
              errors.push("Cover photo must use a valid URL");
            }
          } catch {
            errors.push("Cover photo must be a valid URL");
          }
        }
      }
      
      // Required: Title
      if (!req.body.title || req.body.title.trim() === '') {
        errors.push("Title is required");
      }
      
      // Required: Description
      if (!req.body.description || req.body.description.trim() === '') {
        errors.push("Description is required");
      }
      
      // Required: Start date
      if (!req.body.startDate) {
        errors.push("Start date is required");
      } else {
        // Validate date format
        try {
          const startDate = new Date(req.body.startDate);
          if (isNaN(startDate.getTime())) {
            errors.push("Invalid start date format");
          } else if (startDate < new Date()) {
            errors.push("Start date must be in the future");
          }
        } catch {
          errors.push("Invalid start date");
        }
      }
      
      // Required: Location
      if (!req.body.location || req.body.location.trim() === '') {
        errors.push("Location is required");
      }
      
      // Venue validation
      const venueType = req.body.venueType || 'catalog';
      if (venueType === 'catalog') {
        if (!req.body.selectedVenueId || req.body.selectedVenueId.trim() === '') {
          errors.push("Please select a venue from the catalog");
        }
      } else if (venueType === 'manual') {
        if (!req.body.manualVenueName || req.body.manualVenueName.trim() === '') {
          errors.push("Manual venue name is required");
        }
        if (!req.body.manualVenueAddress || req.body.manualVenueAddress.trim() === '') {
          errors.push("Manual venue address is required");
        }
        if (!req.body.manualVenueEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(req.body.manualVenueEmail)) {
          errors.push("A valid venue email address is required");
        }
        try {
          const propertyUrl = new URL(req.body.manualVenuePropertyUrl);
          if (!['http:', 'https:'].includes(propertyUrl.protocol)) throw new Error('Invalid protocol');
        } catch {
          errors.push("A valid property link is required");
        }
      } else if (venueType === 'virtual') {
        if (!req.body.virtualPlatform || req.body.virtualPlatform.trim() === '') {
          errors.push("Virtual platform is required");
        }
      } else if (venueType === 'open') {
        if (!req.body.venueOpenSpaceType || req.body.venueOpenSpaceType.trim() === '') {
          errors.push("Please select the type of space you are looking for");
        }
      }

      errors.push(...validateExperienceVenueDeal({
        ...req.body,
        ...eventFeeRates(),
        manualDealUnlocked: (existingDraft as any).manualDealUnlocked === true,
      }));

      // Separate from the deal's own validity: these are the Deal Type Matrix's
      // hard exclusions — a per-ticket deduction bigger than the ticket, an
      // add-on margin bigger than the venue's price.
      errors.push(...validateExperienceDealTerms(req.body));

      for (const conflict of findDealConflicts([
        req.body?.promotionDealType,
        req.body?.participantReferralDealType,
      ])) {
        errors.push(conflict.reason);
      }

      // Pricing validation - conditional logic based on rooms
      const rooms = req.body.rooms || [];
      const hasRooms = rooms.length > 0;
      
      if (hasRooms) {
        // If rooms exist, validate all rooms have valid pricing
        const invalidRooms = rooms.filter((room: any) => !room.pricePerPerson || parseFloat(room.pricePerPerson) <= 0);
        if (invalidRooms.length > 0) {
          errors.push("All rooms must have a price per person greater than 0");
        }
      } else {
        // Require base price; 0 is allowed for free RSVP events
        const basePrice = parseFloat(req.body.price ?? req.body.pricePerPerson);
        if (req.body.price === undefined && req.body.pricePerPerson === undefined) {
          errors.push("A ticket price is required (use 0 for free RSVP events)");
        } else if (Number.isNaN(basePrice) || basePrice < 0) {
          errors.push("Ticket price must be 0 or greater");
        }
      }

      const publishTicketSkus = normalizeTicketSkus(req.body.ticketSkus);
      const publishTicketCapacity = publishTicketSkus.reduce(
        (total: number, sku: any) => total + numberOrZero(sku?.ticketCapacity),
        0,
      );
      const publishMvgMinimum = numberOrZero(req.body.minimumParticipants ?? req.body.mvgMinimumSize);
      if ((req.body.requireMinimumParticipants ?? req.body.mvgEnabled)
        && publishTicketCapacity > 0
        && publishMvgMinimum > publishTicketCapacity) {
        errors.push(`Minimum participants cannot exceed total ticket capacity (${publishTicketCapacity})`);
      }
      
      // Required: Terms acceptance
      if (!req.body.termsAccepted) {
        errors.push("Terms and conditions must be accepted");
      }
      
      // If there are validation errors, return them
      if (errors.length > 0) {
        return res.status(400).json({ 
          success: false,
          message: "Validation failed", 
          errors: errors
        });
      }
      
      // Normalize date fields before saving (defense in depth)
      const parsedBody = { ...req.body };
      parsedBody.ticketSkus = normalizeTicketSkus(parsedBody.ticketSkus);
      
      // A trip's start and end are calendar days, not moments, so they are
      // anchored to the day whatever timezone the browser sent them from.
      // Without this a creator east of UTC stored the day before, and the
      // venue's calendar held the wrong date.
      if (parsedBody.startDate) parsedBody.startDate = toCalendarDate(parsedBody.startDate);
      if (parsedBody.endDate) parsedBody.endDate = toCalendarDate(parsedBody.endDate);
      // Repeat (30 Nov, board BuildDate).
      if (parsedBody.repeat !== undefined) parsedBody.repeat = isEventRepeat(parsedBody.repeat) ? parsedBody.repeat : null;
      if (parsedBody.repeatUntil !== undefined) {
        const until = parsedBody.repeatUntil ? new Date(parsedBody.repeatUntil) : null;
        parsedBody.repeatUntil = until && !isNaN(until.getTime()) ? until : null;
      }
      if (parsedBody.mvgDeadline) {
        const date = new Date(parsedBody.mvgDeadline);
        parsedBody.mvgDeadline = !isNaN(date.getTime()) ? date : null;
      }

      // ── Self-Hosted / Manual Address logic ──────────────────────────────────
      // When no platform Space is linked (venueType = 'manual' or selectedVenueId is blank),
      // the creator is bringing their own venue.
      // Force venueRevenuePercentage → 0 and give that % back to the creator.
      const isLinkedVenue = !!(parsedBody.selectedVenueId && parsedBody.selectedVenueId.trim() !== '');
      // Prepare final event data - lock required fields
      const eventData = applyMarketplaceEconomics({
        ...parsedBody,
        creatorId: userId,
        status: 'pending_approval',
        publishedAt: new Date(),
        updatedAt: new Date(),
        locked: true, // Indicate this is locked for changes
        venueCompensationModel: isLinkedVenue ? parsedBody.venueCompensationModel : 'access_only',
      });
      
      // Update draft to pending status (finalizes it)
      const result = await storage.updateExperienceDraft(draftId, userId, eventData);
      if (existingDraft.status !== 'pending_approval') {
        notifyCreatorEventSubmittedForReview(result).catch((error) => {
          console.error("Failed to send event submitted email:", error);
        });
      }

      let externalVenueInvitationSent = false;
      let externalVenueInvitationWarning: string | undefined;
      if (venueType === 'manual' && existingDraft.status !== 'pending_approval') {
        try {
          // The invite gets its own row and token so the email can link to a
          // claim screen instead of the public event page.
          const invite = await createVenueInviteForExperience({
            ...eventData,
            id: (result as any).id,
            creatorId: userId,
          });
          await notificationService.sendExternalVenueInvitation({
            ...eventData,
            id: (result as any).id,
            slug: (result as any).slug,
            inviteToken: invite?.token,
          });
          externalVenueInvitationSent = true;
        } catch (error: any) {
          externalVenueInvitationWarning = error?.message || 'The venue invitation could not be sent';
          console.error('External venue invitation failed:', error);
        }
      }

      // Digital Handshake proposal: publishing with a linked platform venue puts the
      // contract in the venue owner's Pending Offers tab — email them about it.
      if (venueType !== 'manual' && isLinkedVenue && existingDraft.status !== 'pending_approval') {
        (async () => {
          const venue = await storage.getVenue(parsedBody.selectedVenueId!);
          const owner = (venue as any)?.createdBy ? await storage.getUser((venue as any).createdBy) : undefined;
          if (!owner?.email) return;
          await notificationService.sendVenueContractProposalEmail({
            to: owner.email,
            recipientName: owner.firstName,
            venueName: (venue as any)?.name,
            experienceTitle: (eventData as any).title || 'A new experience',
            experienceSlugOrId: (result as any)?.slug || (result as any)?.id || draftId,
            model: (eventData as any).venueCompensationModel,
            terms: {
              fixedFee: (eventData as any).venueFixedFee,
              perHeadAmount: (eventData as any).venuePerHeadAmount,
              minimumSpend: (eventData as any).venueMinimumSpend,
              revenueSharePct: (eventData as any).venueRevenueSharePct,
              accessFee: (eventData as any).venueAccessFee,
            },
            currency: (eventData as any).currency,
          });
        })().catch((err) => console.error('Venue contract proposal email failed:', err?.message || err));
      }

      let externalPromotionInvitationsSent = 0;
      let externalPromotionInvitationWarning: string | undefined;
      if (Array.isArray((eventData as any).promotionExternalInvites)
        && (eventData as any).promotionExternalInvites.length > 0
          && existingDraft.status !== 'pending_approval') {
        try {
          externalPromotionInvitationsSent = await notificationService.sendPromotionExternalInvitations({ ...(eventData as any), id: (result as any).id, slug: (result as any).slug });
        } catch (error: any) {
          externalPromotionInvitationWarning = error?.message || 'The promotion invitations could not be sent';
          console.error('External promotion invitations failed:', error);
        }
      }
      
      res.json({ 
        success: true, 
        message: "Event published successfully - pending review",
        event: result,
        externalVenueInvitationSent,
        externalPromotionInvitationsSent,
        ...(externalVenueInvitationWarning ? { warning: externalVenueInvitationWarning } : {}),
        ...(externalPromotionInvitationWarning ? { promotionWarning: externalPromotionInvitationWarning } : {}),
      });
    } catch (error: any) {
      console.error("Error publishing event:", error);
      res.status(500).json({ 
        success: false,
        message: "Failed to publish event", 
        error: error?.message || "Unknown error" 
      });
    }
  });

  // Removed mock signed URL endpoint - use /api/objects/upload instead
  // Mock venues and services endpoints removed - now using real database endpoints below

  // Profile routes
  app.get('/api/participant-profile/status', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      const profile = await storage.getParticipantProfileByUserId(userId);
      res.json({
        hasProfile: !!profile,
        profile: profile || null,
      });
    } catch (error) {
      console.error("Error checking participant profile status:", error);
      res.status(500).json({ message: "Failed to check profile status" });
    }
  });

  app.get('/api/participant-profile', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "User not authenticated" });
      }
      const profile = await storage.getParticipantProfileByUserId(userId);
      if (!profile) {
        return res.status(404).json({ message: "Profile not found" });
      }
      res.json(profile);
    } catch (error) {
      console.error("Error fetching participant profile:", error);
      res.status(500).json({ message: "Failed to fetch profile" });
    }
  });

  app.get('/api/creator-profile', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "User not authenticated" });
      }
      const profile = await storage.getCreatorProfileByUserId(userId);
      if (!profile) {
        return res.status(404).json({ message: "Profile not found" });
      }
      res.json(profile);
    } catch (error) {
      console.error("Error fetching creator profile:", error);
      res.status(500).json({ message: "Failed to fetch profile" });
    }
  });

  // Creator profile writes live at the second `POST /api/creator-profile`
  // further down this file, which validates through `insertCreatorProfileSchema`.
  //
  // Two handlers used to sit here and shadow it — Express takes the first
  // match — and between them they caused the approval loop:
  //
  //   * The POST hardcoded `approved: false` on every save. A creator who
  //     edited anything, even a typo, was silently un-approved, met "Your
  //     profile is with our team", and needed an admin again. Approving them
  //     lasted exactly until their next save.
  //   * It also built its payload from an explicit list, so every field added
  //     since it was written — city, category, what they are looking for, the
  //     brand kit — was dropped. That is the "my information is not saved"
  //     half of the same report.
  //   * It reset `stripeVerificationStatus` to "pending" on every save, which
  //     would undo a completed Stripe onboarding.
  //   * The PUT had no `isAuthenticated` at all and wrote to a hardcoded user
  //     id outside production. No client ever called it.
  //
  // The surviving handler omits `approved` from what a caller may send, so
  // approval is something only an admin grants and nothing a creator does can
  // take away.

  // Experience routes - List public experiences (approved and published by default)
  app.get("/api/experiences", async (req, res) => {
    try {
      const { category, status, limit, includeParticipants } = req.query;
      
      // If no status specified, fetch both approved and published experiences
      // Otherwise use the specified status filter
      const statusFilter = status as string || undefined;
      
      // Helper: enrich a list of experiences with live MVG progress (single source of truth)
      // Real participant count is fetched from bookings for every experience, not just
      // MVG-gated ones — the listing/card UI shows "X / Y participants" for all of them.
      const enrichWithLiveLifecycle = async (exps: any[]) => {
        // Search matches on the host too (Tim, bug 1): the public name the
        // organiser shows ("Good Soles"), else their first name. Never more.
        const hostNames = await loadPublicHostNames(exps.map((exp) => exp.creatorId));
        return Promise.all(exps.map(async (exp) => {
          exp = { ...withTicketCapacity(exp), hostName: hostNames.get(exp.creatorId) ?? null };
          const mvgProgress = await storage.getMVGProgress(exp.id);
          const curr = mvgProgress.current_participants;
          if (exp.requireMinimumParticipants) {
            const mvgMet = mvgProgress.mvg_met;
            const resolvedMvgStatus = mvgMet ? 'met' : (exp.mvgStatus || 'pending');
            const min = mvgProgress.minimum_participants || exp.minimumParticipants || 0;
            const fundingPercentage = min > 0 ? Math.round((curr / min) * 100) : 0;
            const participantsNeeded = Math.max(0, min - curr);
            return {
              ...exp,
              currentParticipants: curr,
              participantCount: curr,
              minimumParticipants: min,
              fundingPercentage,
              participantsNeeded,
              mvgMet,
              lifecycleStatus: computeLifecycleStatus({ ...exp, mvgStatus: resolvedMvgStatus, mvgMet }),
            };
          }
          return {
            ...exp,
            currentParticipants: curr,
            participantCount: curr,
            lifecycleStatus: computeLifecycleStatus(exp),
          };
        }));
      };

      // Use enriched method when participant previews are requested
      if (includeParticipants === "true") {
        let experiences = await storage.getExperiencesWithParticipantPreview({
          category: category as string,
          status: statusFilter,
          limit: limit ? parseInt(limit as string) : undefined,
        });
        
        // With no explicit status filter, expose every public experience.
        // Price 0 is intentional for Free RSVP events and must remain discoverable.
        if (!statusFilter) {
          experiences = experiences.filter(isPublicExperienceListable);
        }
        
        res.json(await enrichWithLiveLifecycle(experiences));
      } else {
        let experiences = await storage.getExperiences({
          category: category as string,
          status: statusFilter,
          limit: limit ? parseInt(limit as string) : undefined,
        });
        
        // With no explicit status filter, expose every public experience.
        // Price 0 is intentional for Free RSVP events and must remain discoverable.
        if (!statusFilter) {
          experiences = experiences.filter(isPublicExperienceListable);
        }
        
        res.json(await enrichWithLiveLifecycle(experiences));
      }
    } catch (error) {
      console.error("Error fetching experiences:", error);
      res.status(500).json({ message: "Failed to fetch experiences" });
    }
  });

  app.get("/api/experiences/:id", async (req: any, res) => {
    try {
      // Support both ID and slug lookup
      let experience = await storage.getExperience(req.params.id);
      if (!experience) {
        // Try slug lookup if ID lookup fails
        experience = await storage.getExperienceBySlug(req.params.id);
      }
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }
      
      // ACCESS CONTROL IMPLEMENTATION
      // In development, use hardcoded user ID for testing; in production, use authenticated session
      const userId = process.env.NODE_ENV === 'development' ? '45788955' : req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      const isCreator = userId && experience.creatorId === userId;
      
      console.log(`[Experience ${req.params.id}] Status: ${experience.status}, User: ${req.user?.claims?.email ?? 'anonymous'}, IsAdmin: ${isAdmin}, IsCreator: ${isCreator}`);
      
      // Check for valid preview token (ONLY for pending status)
      const previewToken = req.query.preview as string;
      const isPendingStatus = experience.status === "pending" || experience.status === "pending_approval";
      const hasValidPreviewToken = 
        isPendingStatus && 
        previewToken && 
        experience.previewToken && 
        previewToken === experience.previewToken;
      
      // ACCESS CONTROL RULES:
      // 1. APPROVED/PUBLISHED: Visible to everyone (public)
      // 2. CANCELLED: Visible to everyone (participants need to see their cancellation)
      // 3. PENDING: Visible ONLY with valid preview token OR to creator/admin
      // 4. DRAFT: Visible ONLY to creator/admin (preview tokens do NOT work for drafts)
      const isApproved = experience.status === "approved" || experience.status === "published";
      const isCancelled = experience.status === "cancelled";
      const isDraft = experience.status === "draft";
      
      // Check access
      if (!isApproved && !isCancelled) {
        // Not approved or cancelled - check if user has permission
        if (isDraft) {
          // Draft: ONLY creator/admin (no preview tokens)
          if (!isCreator && !isAdmin) {
            console.log(`[Experience ${req.params.id}] Access denied - Draft only visible to creator/admin`);
            return res.status(404).json({ message: "Experience not found" });
          }
        } else if (isPendingStatus) {
          // Pending: requires valid preview token OR creator/admin
          if (!hasValidPreviewToken && !isCreator && !isAdmin) {
            console.log(`[Experience ${req.params.id}] Access denied - Pending requires preview token or creator/admin`);
            // Distinguishable from a genuinely missing record so the page can
            // say "waiting for review" instead of a bare failure. Still leaks
            // nothing: it only confirms the id belongs to something pending.
            return res.status(404).json({
              message: "This experience is awaiting review and is not public yet.",
              reason: "pending_review",
            });
          }
        } else {
          // Any other status: not accessible
          console.log(`[Experience ${req.params.id}] Access denied - Invalid status: ${experience.status}`);
          return res.status(404).json({ message: "Experience not found" });
        }
      }
      
      // Get stats and bookings
      const stats = await storage.getExperienceStats(experience.id);
      const bookings = await storage.getBookingsByExperience(experience.id);
      const reviews = await storage.getReviewsByExperience(experience.id);
      // Enrich with live MVG count for accurate lifecycle status
      const mvgProgress = await storage.getMVGProgress(experience.id);
      const mvgMet = mvgProgress.mvg_met;
      const resolvedMvgStatus = mvgMet ? 'met' : (experience.mvgStatus || 'pending');
      const ticketRegistrations = ticketRegistrationCounts(experience.ticketSkus, bookings);

      res.json({
        ...experience,
        ticketRegistrations,
        ticketSkus: Array.isArray(experience.ticketSkus) ? experience.ticketSkus.map((ticket: any, index: number) => ({
          ...ticket,
          soldCount: ticketRegistrations.find((row) => row.ticketSkuId === ticketId(ticket, index))?.registered ?? 0,
        })) : experience.ticketSkus,
        // Override stale DB column with live booking count — single source of truth
        currentParticipants: mvgProgress.current_participants,
        stats,
        bookings: bookings.filter(b => b.status === "confirmed"),
        reviews,
        // Lifecycle status - single source of truth for FORMING/CONFIRMED/CANCELLED
        mvgStatus: resolvedMvgStatus,
        lifecycleStatus: computeLifecycleStatus({ ...experience, mvgStatus: resolvedMvgStatus, mvgMet }),
        // Include full MVG data for client-side accuracy
        mvgProgressData: {
          currentBookings: mvgProgress.current_participants,
          mvgMin: mvgProgress.minimum_participants,
          mvgMet: mvgProgress.mvg_met,
        },
      });
    } catch (error) {
      console.error("Error fetching experience:", error);
      res.status(500).json({ message: "Failed to fetch experience" });
    }
  });

  // Generate shareable link for experience
  app.get("/api/experiences/:id/share-link", async (req, res) => {
    try {
      const { id } = req.params;
      const experience = await storage.getExperience(id);
      
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }

      const baseUrl = getAppBaseUrl(req);
      const shareUrl = `${baseUrl}/experience/${id}`;
      const referralCode = `ref_${id.slice(0, 8)}_${Date.now().toString(36)}`;

      res.json({
        shareUrl,
        referralCode,
        experience: {
          id: experience.id,
          title: experience.title,
          description: experience.shortDescription || experience.description.slice(0, 120) + '...',
          coverImageUrl: experience.coverImageUrl,
          price: experience.price,
          location: experience.location
        }
      });
    } catch (error) {
      console.error("Error generating share link:", error);
      res.status(500).json({ message: "Failed to generate share link" });
    }
  });

  // Generate preview token for pending experiences (creator/admin only)
  app.post("/api/experiences/:id/generate-preview-token", async (req: any, res) => {
    try {
      const { id } = req.params;
      // In development, use hardcoded user ID for testing; in production, use authenticated session
      const userId = process.env.NODE_ENV === 'development' ? '45788955' : req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const experience = await storage.getExperience(id);
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }

      // Only creator or admin can generate preview tokens
      const isCreator = experience.creatorId === userId;
      if (!isCreator && !isAdmin) {
        return res.status(403).json({ message: "Only the creator or admin can generate preview links" });
      }

      // Preview tokens are only for pending/pending_approval experiences (not drafts)
      const isPendingStatus = experience.status === "pending" || experience.status === "pending_approval";
      if (!isPendingStatus) {
        return res.status(400).json({ 
          message: "Preview tokens can only be generated for pending experiences. Please submit your experience for review first." 
        });
      }

      // Generate a secure random preview token
      const crypto = await import('crypto');
      const previewToken = crypto.randomBytes(32).toString('hex');
      
      // Update experience with preview token
      await storage.updateExperience(id, { previewToken });

      const baseUrl = getAppBaseUrl(req);
      const previewUrl = `${baseUrl}/experience/${id}?preview=${previewToken}`;

      res.json({
        previewToken,
        previewUrl,
        message: "Preview link generated successfully. Share this link to allow others to view your pending experience."
      });
    } catch (error) {
      console.error("Error generating preview token:", error);
      res.status(500).json({ message: "Failed to generate preview token" });
    }
  });

  // Fetch experience by slug or ID with status-based visibility
  app.get("/api/e/:slugOrId", async (req: any, res) => {
    try {
      const { slugOrId } = req.params;
      
      // Try to fetch by slug first, then by ID if not found
      let experience = await storage.getExperienceBySlug(slugOrId);
      if (!experience) {
        experience = await storage.getExperience(slugOrId);
      }
      
      if (!experience) {
        return res.status(404).json({ message: "Not Found" });
      }
      
      // ACCESS CONTROL IMPLEMENTATION
      // In development, use hardcoded user ID for testing; in production, use authenticated session
      const userId = process.env.NODE_ENV === 'development' ? '45788955' : req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      const isCreator = userId && experience.creatorId === userId;
      
      // Check for valid preview token (for pending experiences)
      const previewToken = req.query.preview as string;
      const isPendingStatus = experience.status === "pending" || experience.status === "pending_approval";
      const hasValidPreviewToken = 
        isPendingStatus && 
        previewToken && 
        experience.previewToken && 
        previewToken === experience.previewToken;
      
      // ACCESS CONTROL RULES:
      // 1. APPROVED: Visible to everyone (public)
      // 2. PENDING: Visible ONLY with valid preview token OR to creator/admin
      // 3. DRAFT: Visible ONLY to creator/admin (preview tokens do NOT work for drafts)
      const isApproved = experience.status === "approved" || experience.status === "published";
      const isDraft = experience.status === "draft";
      
      // Check access
      if (!isApproved) {
        // Not approved - check if user has permission
        if (isDraft) {
          // Draft: ONLY creator/admin (no preview tokens)
          if (!isCreator && !isAdmin) {
            return res.status(404).json({ message: "Not Found" });
          }
        } else if (isPendingStatus) {
          // Pending: requires valid preview token OR creator/admin
          if (!hasValidPreviewToken && !isCreator && !isAdmin) {
            return res.status(404).json({ message: "Not Found" });
          }
        } else {
          // Any other status: not accessible
          return res.status(404).json({ message: "Not Found" });
        }
      }
      
      // Get related data: venue, creator, creator profile, stats, bookings, reviews, gallery, mvgProgress (parallel fetch)
      const [venue, creator, creatorProfile, stats, bookings, reviews, galleryImages, mvgProgress] = await Promise.all([
        experience.linkedVenueId ? storage.getVenue(experience.linkedVenueId) : Promise.resolve(null),
        storage.getUser(experience.creatorId),
        storage.getCreatorProfileByUserId(experience.creatorId),
        storage.getExperienceStats(experience.id),
        storage.getBookingsByExperience(experience.id),
        storage.getReviewsByExperience(experience.id),
        storage.getExperienceGallery(experience.id),
        storage.getMVGProgress(experience.id),
      ]);
      
      // Fetch amenities and services with fallback (tables may not exist yet)
      let experienceAmenities: any[] = [];
      let experienceServices: any[] = [];
      try {
        experienceAmenities = await storage.getExperienceAmenities(experience.id);
      } catch (error) {
        // Table doesn't exist yet, continue without amenities
      }
      try {
        experienceServices = await storage.getExperienceServices(experience.id);
      } catch (error) {
        // Table doesn't exist yet, continue without services
      }

      // Calculate duration in days (with validation)
      let durationDays = null;
      if (experience.startDate && experience.endDate) {
        const startDate = new Date(experience.startDate);
        const endDate = new Date(experience.endDate);
        if (!isNaN(startDate.getTime()) && !isNaN(endDate.getTime())) {
          durationDays = Math.ceil((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24)) + 1;
        }
      }

      res.json({
        // Include all original experience fields
        ...experience,
        
        // Add enhanced display fields
        short_description: experience.shortDescription,
        full_description: experience.description,
        start_date: experience.startDate,
        end_date: experience.endDate,
        // Where the event stands in its own city's time (66.21): booking closes
        // at the start, and an ended event says so (66.34f, l).
        phase: eventPhase(experience as any),
        when: formatEventWhen(experience as any, { weekday: true, year: true }),
        duration: durationDays,
        
        // Media fields
        cover_image: experience.coverImageUrl,
        gallery: galleryImages.map(img => ({
          id: img.id,
          imageUrl: img.imageUrl,
          caption: img.caption,
          order: img.order,
        })),
        
        // Itinerary data (days, activities, time blocks)
        itinerary: experience.itinerary || [],
        
        // Amenities - structured objects with id, name, description, custom, approvedByAdmin
        amenities: Array.isArray((experience as any).amenities) 
          ? (experience as any).amenities
          : [],
        
        // Services - structured objects with id, name, description, custom, approvedByAdmin
        services: Array.isArray((experience as any).services) 
          ? (experience as any).services
          : [],
        
        // Roles - structured objects with name, required, headcount, rate, notes
        roles: Array.isArray((experience as any).roles) 
          ? (experience as any).roles
          : [],
        
        // Lifecycle status - single source of truth for FORMING/CONFIRMED/CANCELLED
        lifecycleStatus: computeLifecycleStatus({
          status: experience.status || '',
          mvgStatus: mvgProgress.mvg_met ? 'met' : (experience.mvgStatus || 'pending'),
          requireMinimumParticipants: experience.requireMinimumParticipants,
          mvgMet: mvgProgress.mvg_met,
        }),
        
        // MVG (Minimum Viable Group) data - using single source of truth
        mvg: {
          enabled: experience.requireMinimumParticipants || false,
          minimum_required: mvgProgress.minimum_participants,
          current_signups: mvgProgress.current_participants,
          soft_hold_deadline: experience.mvgDeadline,
          status: mvgProgress.mvg_met ? 'met' : (experience.mvgStatus || 'pending'),
          escrow_enabled: experience.escrowEnabled || false,
          mvg_met: mvgProgress.mvg_met,
        },
        
        // Pricing data (rooms/SKUs with price, discount, available spots)
        pricing: {
          currency: (experience as any).currency || 'eur',
          basePrice: (experience as any).pricePerPerson
            ? parseFloat((experience as any).pricePerPerson.toString())
            : (experience.price ? parseFloat(experience.price.toString()) : 0),
          pricePerPerson: (experience as any).pricePerPerson
            ? parseFloat((experience as any).pricePerPerson.toString())
            : (experience.price ? parseFloat(experience.price.toString()) : 0),
          depositEnabled: experience.depositEnabled || false,
          depositAmount: (experience as any).depositAmount
            ? parseFloat((experience as any).depositAmount.toString())
            : 0,
          depositPercentage: experience.depositPercentage ? parseFloat(experience.depositPercentage) : 0,
          rooms: ((experience as any).rooms as any[] || []).map((room: any) => {
            // Find discount for this room/SKU
            const roomDiscount = (experience.discounts as any[] || []).find(
              (d: any) => d.active && d.skuId === room.id && 
              (!d.validUntil || new Date(d.validUntil) > new Date())
            );
            
            // Calculate available spots
            const bookedCount = sumBookingTicketQuantity(
              bookings.filter((b: any) =>
                b.status === 'confirmed' && b.roomId === room.id
              ),
            );
            const availableSpots = (room.quantity || 0) - bookedCount;
            
            return {
              id: room.id,
              name: room.name,
              price: room.pricePerPerson || 0,
              quantity: room.quantity || 0,
              availableSpots: Math.max(0, availableSpots),
              discount: roomDiscount ? {
                title: roomDiscount.title,
                type: roomDiscount.type,
                value: roomDiscount.value,
                validUntil: roomDiscount.validUntil,
              } : null,
              gallery: room.gallery || [],
              notes: room.notes,
            };
          }),
          discounts: (experience.discounts as any[] || []).filter((d: any) => 
            d.active && (!d.validUntil || new Date(d.validUntil) > new Date())
          ),
        },
        
        // Linked records
        venue: venue ? {
          id: venue.id,
          name: venue.name,
          slug: venue.slug,
          city: venue.city,
          location: venue.location,
          latitude: venue.latitude,
          longitude: venue.longitude,
          capacity: venue.capacity,
          description: venue.description,
          coverImageUrl: venue.coverImageUrl,
          amenities: venue.amenities,
          website: venue.website,
          instagram: venue.instagram,
          // Photos array: cover image + gallery images
          photos: [
            ...(venue.coverImageUrl ? [venue.coverImageUrl] : []),
            ...(venue.galleryImages || []),
          ],
        } : null,
        
        creator: creator ? {
          id: creator.id,
          displayName: creatorProfile?.displayName || null,
          bio: creatorProfile?.bio || null,
          avatarUrl: creatorProfile?.profilePhoto || creator.profileImageUrl || null,
          baseLocation: creatorProfile?.location || null,
          expertise: creatorProfile?.expertiseTags || [],
          experienceLevel: creatorProfile?.experienceLevel || null,
          isVerified: false,
          averageRating: stats?.averageRating || null,
          totalExperiences: null,
          socialLink: creatorProfile?.socialLinks?.website ||
            creatorProfile?.socialLinks?.instagram ||
            creatorProfile?.socialLinks?.linkedin ||
            creatorProfile?.socialLinks?.youtube ||
            null,
          // Legacy fields for backward compatibility
          photo: creatorProfile?.profilePhoto || creator.profileImageUrl || null,
          name: creatorProfile?.displayName || `${creator.firstName} ${creator.lastName}`.trim(),
          tagline: creatorProfile?.tagline || null,
        } : null,
        
        // Additional data
        stats,
        bookings: bookings.filter(b => b.status === "confirmed"),
        reviews,
      });
    } catch (error) {
      console.error("Error fetching experience:", error);
      res.status(500).json({ message: "Not Found" });
    }
  });

  // Validation function for required fields - strict HTTPS validation
  const validateDraftForPublication = (
    data: any,
    options: { allowPastStart?: boolean; manualDealUnlocked?: boolean; feeRates?: ReturnType<typeof eventFeeRates> } = {},
  ) => {
    const errors: string[] = [];
    
    // Check if this is a demo event (bypass validation for demos)
    const isDemoEvent = data.title?.toLowerCase().includes('mystic') && 
                       data.title?.toLowerCase().includes('marrakesh');
    
    // A cover is a full http(s) picture address. blob: and data: only ever
    // lived in one browser tab, and a site path is a page, not a picture.
    const isSupportedMediaUrl = (value: string) => isSafeImageUrl(value);

    // Required: cover photo - Skip for demo events
    if (!isDemoEvent) {
      if (!data.coverImageUrl || data.coverImageUrl.trim() === '') {
        errors.push("Please add a cover photo to showcase your experience");
      } else if (!isSupportedMediaUrl(data.coverImageUrl)) {
        errors.push("Cover photo must use a supported uploaded image URL");
      }
    }
    
    // Validate gallery images use supported URL protocols - Skip for demo events
    if (!isDemoEvent && data.gallery && data.gallery.length > 0) {
      const invalidGalleryUrls = data.gallery.filter((url: string) => !url || !isSupportedMediaUrl(url));
      if (invalidGalleryUrls.length > 0) {
        errors.push("Some gallery images have invalid formats. Please use supported uploaded image URLs");
      }
    }
    
    // Required: title
    if (!data.title || data.title.trim() === '') {
      errors.push("Please add a compelling title for your experience");
    } else if (data.title.trim().length < EVENT_TITLE_MIN) {
      // The one title rule (@shared/eventTextRules), also said under the title in both builders.
      errors.push(titleProblem(data.title)!);
    }
    
    // Required: description
    if (!data.description || data.description.trim() === '') {
      errors.push("Please add a detailed description to help participants understand your experience");
    } else if (data.description.trim().length < EVENT_DESCRIPTION_MIN) {
      errors.push(descriptionProblem(data.description)!);
    }
    
    // Required: at least one date
    if (!data.startDate) {
      errors.push("Please select when your experience will take place");
    } else {
      const startDate = new Date(data.startDate);
      const now = new Date();
      // An event that has already started can still be corrected — a typo in
      // the description should not be gated on a date nobody is changing.
      if (startDate < now && !options.allowPastStart) {
        errors.push("Experience start date must be in the future");
      }
    }

    // Every event belongs to a city (66.24): it decides where the event is shown.
    if (!String(data.city ?? "").trim()) {
      errors.push("Please choose the city where your experience takes place");
    }

    const experienceType = data.type || "one-day";
    // The end time is always required, for a day event and a trip alike (A2).
    if (!data.startTime || String(data.startTime).trim() === "") {
      errors.push(experienceType === "multi-day" ? "Please add the time your trip starts" : "Please add a start time for your single-day event");
    }
    if (!data.endTime || String(data.endTime).trim() === "") {
      errors.push(experienceType === "multi-day" ? "Please add the time your trip ends" : "Please add an end time for your single-day event");
    }
    if (experienceType === "one-day") {
      if (!data.standingCapacity && !data.seatedCapacity && !data.maxParticipants) {
        errors.push("Please add capacity for your single-day event");
      }
    }
    if (experienceType === "multi-day") {
      if (!data.endDate) {
        errors.push("Please select an end date for your multi-day trip");
      }
      if (!Array.isArray(data.rooms) || data.rooms.length === 0) {
        errors.push("Please add at least one room or sleeping option for your multi-day trip");
      }
    }
    
    // Required: venue or online location
    if (!data.location || data.location.trim() === '') {
      errors.push("Please specify where your experience will take place (venue address or online platform)");
    }
    
    // Required: pricing - zero is valid for free RSVP day events.
    const hasRoomPricing = Array.isArray(data.rooms) && data.rooms.length > 0 &&
      data.rooms.some((room: any) => room.pricePerPerson !== undefined && room.pricePerPerson !== null && room.pricePerPerson !== '' && parseFloat(room.pricePerPerson) >= 0);
    const hasTicketPricing = Array.isArray(data.ticketSkus) && data.ticketSkus.length > 0 &&
      data.ticketSkus.some((sku: any) => sku.pricePerPerson !== undefined && sku.pricePerPerson !== null && sku.pricePerPerson !== '' && parseFloat(sku.pricePerPerson) >= 0);
    const hasBasePricing = data.price !== undefined && data.price !== null && data.price !== '' && parseFloat(data.price) >= 0;
    
    if (!(hasRoomPricing || hasTicketPricing || hasBasePricing)) {
      errors.push("Please set a ticket price for your experience, including 0 for free RSVP events");
    } else {
      const allPrices = [
        ...(Array.isArray(data.ticketSkus) ? data.ticketSkus.map((sku: any) => Number(sku.pricePerPerson)) : []),
        ...(Array.isArray(data.rooms) ? data.rooms.map((room: any) => Number(room.pricePerPerson)) : []),
        Number(data.price),
      ].filter((price) => !Number.isNaN(price));
      if (allPrices.some((price) => price > 10000)) {
        errors.push("Experience price seems unusually high. Please contact support if this is intentional");
      }
    }

    // A Paid ticket needs a price above 0 (Tim, 14 Dec). Free and Pay what you
    // want stay allowed at 0.
    errors.push(...paidTicketPriceProblems(data.ticketSkus));

    errors.push(...validateExperienceVenueDeal({
      ...data,
      ...(options.feeRates ?? eventFeeRates()),
      // Read from the stored row the caller resolved, never from the payload:
      // the unlock is an admin decision about this event, not a form field.
      manualDealUnlocked: options.manualDealUnlocked === true,
    }));

    errors.push(...validateExperienceDealTerms(data));

    // A partner must not both pay into the event and take a cut of the same
    // tickets back out. The builder disables the conflicting option, but an
    // older draft may already carry the pair.
    for (const conflict of findDealConflicts([data.promotionDealType, data.participantReferralDealType])) {
      errors.push(conflict.reason);
    }
    
    return {
      isValid: errors.length === 0,
      errors,
      missingFields: errors.length
    };
  };

  // Publish draft endpoint - validates and converts draft to live experience
  app.post("/api/experience-drafts/:id/publish", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }
      const { id: draftId } = req.params;
      
      // Get the draft
      let draft = await storage.getExperienceDraftById(draftId);
      if (!draft) {
        return res.status(404).json({ message: "Draft not found" });
      }
      
      // Verify ownership. An admin may submit a finished draft for its owner;
      // from here on everything is done as the owner, so the event, its
      // partners and its venue contract are theirs, not the admin's.
      if (draft.creatorId !== userId && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Access denied" });
      }
      const ownerId = draft.creatorId;

      // Publish using the latest submitted form values, while preserving ownership.
      draft = { ...draft, ...req.body, creatorId: draft.creatorId };

      // A participant may post a free idea, never a paid event (Tim, 2 Dec).
      // The owner's role decides, since the event and its payouts are theirs.
      if (hasPaidTickets(draft as any)) {
        const owner = await storage.getUser(ownerId);
        if (!canHostEvents({ role: owner?.role })) {
          return res.status(403).json({ message: PAID_EVENT_HOSTS_ONLY_MESSAGE, code: "paid_event_hosts_only" });
        }
      }
      
      // Validate draft against publication requirements
      const validation = validateDraftForPublication(draft, {
        manualDealUnlocked: (draft as any).manualDealUnlocked === true,
      });
      if (!validation.isValid) {
        return res.status(400).json({
          message: "Draft validation failed",
          errors: validation.errors,
          missingFields: validation.missingFields
        });
      }
      
      const experienceData = buildExperienceFromBuilderPayload(draft, ownerId);

      // Create the published experience
      // The short link, derived from the title once and then fixed. Renaming
      // the event later must not break a link already on a poster.
      const slug = await resolveUniqueExperienceSlug(experienceData.title);
      const experience = await storage.createExperience({ ...experienceData, slug } as any);
      logUntrackedVenueDeal(experience, (experienceData as any).venueCompensationModel);
      await syncBuilderParticipantRoles(experience);
      // Partner rows, tokens and invite emails. Awaited so the response already
      // carries the tokens the organiser is about to copy links from.
      await syncPartnersForExperience(experience, ownerId);
      notifyCreatorEventSubmittedForReview(experience).catch((error) => {
        console.error("Failed to send event submitted email:", error);
      });

      // Manual venues are external by definition. This is the route the Event
      // Builder publishes through, so the tokenised invite has to be created
      // here too — without it the email falls back to the public event page and
      // the venue has no way to claim their space or answer the deal.
      if (experience.venueType === "manual" && experience.manualVenueEmail) {
        (async () => {
          const invite = await createVenueInviteForExperience({
            ...experience,
            creatorId: ownerId,
          });
          await notificationService.sendExternalVenueInvitation({
            ...experience,
            inviteToken: invite?.token,
          });
        })().catch((error) => {
          console.error("Failed to send external venue invitation:", error);
        });
      }

      if ((draft as any).selectedVenueId) {
        await storage.upsertVenueContract(buildVenueContractObject(
          experienceData,
          experience.id,
          (draft as any).selectedVenueId,
          ownerId
        ));
        // The builder publishes here, and this route used to tell the venue
        // nothing: TEST 1's venue never heard of its offer (59.3).
        notifyVenueOfNewOffer(experience.id).catch((error) =>
          console.error("Venue offer notice failed:", error?.message || error));
      }

      // Repeat (Tim, 30 Nov; board BuildDate): every repeat is its own event,
      // so people book day by day. The copies carry the event, its tickets and
      // its times; partners, venue offers and invites stay on the first one.
      const repeats: string[] = [];
      try {
        const draftRepeat = (draft as any).repeat;
        const firstDay = experience.startDate ? new Date(experience.startDate).toISOString().slice(0, 10) : null;
        const untilDay = (draft as any).repeatUntil ? new Date((draft as any).repeatUntil).toISOString().slice(0, 10) : null;
        if (firstDay && isEventRepeat(draftRepeat)) {
          const lengthMs = experience.endDate && experience.startDate
            ? new Date(experience.endDate).getTime() - new Date(experience.startDate).getTime()
            : 0;
          for (const day of repeatDays(firstDay, draftRepeat, untilDay)) {
            const start = new Date(`${day}T${new Date(experience.startDate!).toISOString().slice(11)}`);
            const copySlug = await resolveUniqueExperienceSlug(`${experienceData.title} ${day}`);
            const copy = await storage.createExperience({
              ...experienceData,
              slug: copySlug,
              startDate: start,
              endDate: new Date(start.getTime() + lengthMs),
            } as any);
            repeats.push(copy.id);
          }
        }
      } catch (repeatError) {
        console.error("Published, but not every repeat could be made:", repeatError);
      }

      // The idea's Collab posting now belongs to the event; it stays open,
      // since publishing is allowed while deals are still open (28.4).
      await storage.linkCollabIdeasToExperience(draftId, experience.id).catch((error) =>
        console.error("Published, but the Collab posting was not linked:", error));
      // Delete the draft since it's now published
      await storage.deleteExperienceDraft(draftId, ownerId);
      
      // Generate shareable link
      const shareableLink = `${getAppBaseUrl(req)}/experiences/${experience.id}`;
      
      res.status(201).json({
        message: repeats.length ? `Experience submitted for approval, with ${repeats.length} repeats` : "Experience submitted for approval",
        experience,
        shareableLink,
        id: experience.id,
        repeatIds: repeats,
      });
      
    } catch (error) {
      console.error("Error publishing experience:", error);
      res.status(500).json({ message: "Failed to publish experience" });
    }
  });

  // Create a new experience
  app.post("/api/experiences", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;

      if (hasPaidTickets(req.body)) {
        const creator = await storage.getUser(userId);
        if (!canHostEvents({ role: creator?.role, isAdmin: await checkIsAdmin(req) })) {
          return res.status(403).json({ message: PAID_EVENT_HOSTS_ONLY_MESSAGE, code: "paid_event_hosts_only" });
        }
      }
      
      // Convert date strings to Date objects
      const startDate = req.body.startDate ? new Date(req.body.startDate) : null;
      const endDate = req.body.endDate 
        ? new Date(req.body.endDate) 
        : (req.body.type === "one-day" && startDate ? startDate : startDate);
        
      // New submissions always go through admin review unless explicitly saved as draft.
      const requestedStatus = req.body.status;
      const status = requestedStatus === "draft" ? "draft" : "pending_approval";
        
      const experienceData = applyMarketplaceEconomics({
        ...req.body,
        experienceType: req.body.type, // Map 'type' to 'experienceType' for database
        creatorId: userId,
        status: status as any,
        linkedVenueId: req.body.selectedVenueId || req.body.linkedVenueId || null,
        startDate,
        endDate,
      });

      const slug = await resolveUniqueExperienceSlug(experienceData.title || "event");
      const experience = await storage.createExperience({ ...experienceData, slug } as any);
      logUntrackedVenueDeal(experience, (experienceData as any).venueCompensationModel);
      await syncBuilderParticipantRoles(experience);
      if (status !== "draft") {
        await syncPartnersForExperience(experience, userId);
      }
      if (status !== "draft") {
        notifyCreatorEventSubmittedForReview(experience).catch((error) => {
          console.error("Failed to send event submitted email:", error);
        });
      }
      const selectedVenueId = req.body.selectedVenueId || req.body.linkedVenueId;
      if (status !== "draft" && selectedVenueId) {
        await storage.upsertVenueContract(buildVenueContractObject(
          experienceData,
          experience.id,
          selectedVenueId,
          userId
        ));
        notifyVenueOfNewOffer(experience.id).catch((error) =>
          console.error("Venue offer notice failed:", error?.message || error));
      }
      res.json(experience);
    } catch (error) {
      console.error("Error creating experience:", error);
      res.status(500).json({ message: "Failed to create experience", error: error instanceof Error ? error.message : 'Unknown error' });
    }
  });

  app.put("/api/experiences/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const experience = await storage.getExperience(req.params.id);

      // Admins moderate live listings, so they edit as well as read.
      if (!experience || (experience.creatorId !== userId && !(await checkIsAdmin(req)))) {
        return res.status(403).json({ message: "Unauthorized" });
      }

      // A participant's free event cannot be edited into a paid one.
      const body = req.body || {};
      const touchesPrice = ["ticketSkus", "price", "pricePerPerson"].some((key) =>
        Object.prototype.hasOwnProperty.call(body, key));
      if (touchesPrice && hasPaidTickets({ ...(experience as any), ...body })) {
        const owner = experience.creatorId ? await storage.getUser(experience.creatorId) : undefined;
        if (!canHostEvents({ role: owner?.role })) {
          return res.status(403).json({ message: PAID_EVENT_HOSTS_ONLY_MESSAGE, code: "paid_event_hosts_only" });
        }
      }

      const updated = await storage.updateExperience(req.params.id, req.body);
      if (updated.venueType === 'manual' && updated.manualVenueEmail) {
        await createVenueInviteForExperience(updated);
      }

      // Editing a live event has to move its partner roster too, or the deals
      // the organiser can see in the builder and the ones the partners can act
      // on drift apart. Only when the edit actually carried a partner list —
      // an unrelated field change must not wipe the roster, which is how a
      // venue's agreed terms were lost on publish once already.
      if (Object.prototype.hasOwnProperty.call(req.body || {}, "eventPartners")) {
        await syncPartnersForExperience(
          { ...updated, eventPartners: sanitisePartnerEntries(req.body.eventPartners) },
          experience.creatorId || userId,
        );
      }

      res.json(updated);
    } catch (error) {
      console.error("Error updating experience:", error);
      res.status(500).json({ message: "Failed to update experience" });
    }
  });

  /**
   * Shifts a past date forward in whole weeks until it is in the future.
   *
   * A weekly organiser duplicating last Sunday's run wants next Sunday, not
   * a date they then have to fix by hand — and the same weekday, which a plain
   * "+7 days from today" would not give them.
   */
  const nextWeeklyOccurrence = (from: Date, reference = new Date()): Date => {
    const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
    const next = new Date(from.getTime() + WEEK_MS);
    if (next > reference) return next;
    const weeksBehind = Math.ceil((reference.getTime() - next.getTime()) / WEEK_MS);
    return new Date(next.getTime() + weeksBehind * WEEK_MS);
  };

  // POST /api/experiences/:id/duplicate — run it again next week.
  //
  // Built on the draft table rather than a separate "templates" one: a
  // duplicate is a draft the creator has not finished yet, which is exactly
  // what a draft is. It also means the copy opens in the builder they already
  // know, with every field editable, instead of a second half-parallel editor.
  app.post("/api/experiences/:id/duplicate", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const source = await storage.getExperience(req.params.id);
      if (!source) return res.status(404).json({ message: "Experience not found" });

      const isAdmin = await checkIsAdmin(req);
      if (source.creatorId !== userId && !isAdmin) {
        return res.status(403).json({ message: "Access denied" });
      }

      const sourceStart = source.startDate ? new Date(source.startDate) : null;
      const sourceEnd = source.endDate ? new Date(source.endDate) : null;
      const startDate = sourceStart ? nextWeeklyOccurrence(sourceStart) : null;
      // Keep the run length, whatever it was.
      const endDate = sourceStart && sourceEnd && startDate
        ? new Date(startDate.getTime() + (sourceEnd.getTime() - sourceStart.getTime()))
        : startDate;

      const skus: any[] = Array.isArray((source as any).ticketSkus) ? (source as any).ticketSkus : [];

      const draft = await storage.createExperienceDraft({
        creatorId: source.creatorId,
        title: req.body?.title || `${source.title} (copy)`,
        shortDescription: source.shortDescription || "",
        description: source.description || "",
        category: source.category as any,
        activity: (source as any).activity ?? null,
        type: (source as any).experienceType || "one-day",
        greatPillars: normalizeGreatPillarsPayload((source as any).greatPillars),
        coverImageUrl: source.coverImageUrl || "",
        gallery: (source.gallery as any) || [],
        startDate,
        endDate,
        startTime: (source as any).startTime || null,
        endTime: (source as any).endTime || null,
        maxParticipants: source.maxParticipants ?? 10,
        location: source.location || "",
        venue: source.venue || "",
        selectedVenueId: (source as any).linkedVenueId || null,
        venueType: (source as any).venueType || null,
        manualVenueName: (source as any).manualVenueName || null,
        manualVenueAddress: (source as any).manualVenueAddress || null,
        manualVenueContactName: (source as any).manualVenueContactName || null,
        manualVenueEmail: (source as any).manualVenueEmail || null,
        manualVenuePropertyUrl: (source as any).manualVenuePropertyUrl || null,
        manualVenueDescription: (source as any).manualVenueDescription || null,
        standingCapacity: (source as any).standingCapacity ?? null,
        seatedCapacity: (source as any).seatedCapacity ?? null,
        venueOpenSpaceType: (source as any).venueOpenSpaceType || null,
        venueTargetDeal: (source as any).venueTargetDeal || null,
        venueTargetDealValue: (source as any).venueTargetDealValue ?? null,
        virtualPlatform: (source as any).virtualPlatform || null,
        virtualMeetingUrl: (source as any).virtualMeetingUrl || null,
        virtualInstructions: (source as any).virtualInstructions || null,
        // services/amenities are stored as objects on the experience and as id
        // lists in the builder
        selectedServiceIds: Array.isArray((source as any).services)
          ? (source as any).services.map((service: any) => service?.id).filter(Boolean)
          : [],
        selectedAmenityIds: Array.isArray((source as any).amenities)
          ? (source as any).amenities.map((amenity: any) => amenity?.id).filter(Boolean)
          : [],
        accommodationType: (source as any).accommodationType || null,
        rooms: (source as any).rooms || [],
        // The inventory carries over; what was sold against it does not.
        ticketSkus: skus.map((sku: any, index: number) => ({
          ...sku,
          id: `sku-copy-${index}-${randomBytes(4).toString("hex")}`,
          soldCount: 0,
        })),
        price: source.price ?? "0",
        pricePerPerson: (source as any).pricePerPerson ?? source.price ?? "0",
        currency: source.currency || "eur",
        depositEnabled: source.depositEnabled ?? false,
        depositPercentage: source.depositPercentage ?? "0.00",
        balanceDueDays: source.balanceDueDays ?? 14,
        roles: (source as any).roles || [],
        itinerary: (source as any).itinerary || [],
        mvgEnabled: source.mvgEnabled ?? true,
        mvgMinimumSize: source.minimumParticipants ?? source.mvgMin ?? 6,
        softHoldEnabled: source.softHoldEnabled ?? false,
        softHoldDurationHours: source.softHoldDurationHours ?? 48,
        customTerms: (source as any).termsAndConditions || null,
        termsDocumentUrl: source.termsDocumentUrl || null,
        // Deliberately not carried over: bookings, review state, the slug, the
        // preview token, and every promotion deal already agreed on the
        // original. A copy starts its own negotiations.
        status: "draft",
        currentStep: 1,
      } as any);

      res.status(201).json({ id: draft.id, draft });
    } catch (error) {
      console.error("Error duplicating experience:", error);
      res.status(500).json({ message: "Failed to duplicate experience" });
    }
  });

  // Edit an experience that is already live, from the Event Builder.
  //
  // A published event is not finished: a venue signs on after the listing goes
  // out, a partner joins, a paragraph gets rewritten. This writes the builder's
  // payload onto the existing row through the same mapping publishing uses, and
  // leaves everything the builder does not own — review state, head count,
  // slug, preview token — untouched.
  app.put("/api/experiences/:id/builder", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const existing = await storage.getExperience(req.params.id);
      if (!existing) {
        return res.status(404).json({ message: "Experience not found" });
      }

      const isAdmin = await checkIsAdmin(req);
      if (existing.creatorId !== userId && !isAdmin) {
        return res.status(403).json({ message: "Access denied" });
      }

      // The date gate only applies to a date the creator is actually moving.
      const submittedStart = req.body?.startDate ? new Date(req.body.startDate) : null;
      const startDateUnchanged = !!submittedStart
        && !!existing.startDate
        && submittedStart.getTime() === new Date(existing.startDate).getTime();
      const validation = validateDraftForPublication(req.body, {
        allowPastStart: startDateUnchanged,
        feeRates: eventFeeRates(existing),
        manualDealUnlocked: (existing as any).manualDealUnlocked === true,
      });
      if (!validation.isValid) {
        return res.status(400).json({
          message: "Draft validation failed",
          errors: validation.errors,
          missingFields: validation.missingFields,
        });
      }

      const mapped = buildExperienceFromBuilderPayload(req.body, existing.creatorId);

      // Columns the builder does not own. Rewriting them would reset an event
      // that is already selling.
      const {
        status: _status,
        submittedAt: _submittedAt,
        currentParticipants: _currentParticipants,
        createdAt: _createdAt,
        mvgStatus: _mvgStatus,
        creatorId: _creatorId,
        ...updates
      } = mapped as any;

      // An agreed venue deal is locked (Tim, 57): one side saving the event in
      // the builder must not change what the venue is paid. A change is a new
      // counter offer both accept. Picking a different venue is a new offer.
      const agreedVenueDeal = await storage.getAcceptedVenueContractForExperience(existing.id);
      const keepsAgreedVenue = !!agreedVenueDeal
        && (!req.body?.selectedVenueId || req.body.selectedVenueId === agreedVenueDeal.venueId);
      if (keepsAgreedVenue) {
        for (const field of LOCKED_VENUE_DEAL_FIELDS) delete (updates as any)[field];
      }

      // The builder shows whichever venue is selected, so that selection is the
      // link. Reading it off the payload rather than the publish-time mapping
      // keeps an open call whose venue already accepted from being unlinked:
      // that mapping nulls the venue for anything still typed "open".
      // Add-on requests are rebuilt from the tickets on every save, which would
      // discard prices a venue has already sent back — those live on the stored
      // row, not in the builder's payload. Re-derive against what is stored.
      updates.addonRequests = buildAddonRequests(req.body, (existing as any).addonRequests);

      const previousVenueId = (existing as any).linkedVenueId || null;
      const selectedVenueId = req.body?.selectedVenueId || null;
      updates.linkedVenueId = selectedVenueId;
      if (selectedVenueId) {
        updates.venueStatus = "venue_confirmed";
      }

      const updated = await storage.updateExperience(existing.id, updates);
      await syncBuilderParticipantRoles(updated);
      await syncPartnersForExperience(updated, existing.creatorId);

      // A venue added after the event went live still needs its contract row —
      // the Deal Ledger and the venue's own dashboard both read from it.
      if (selectedVenueId && selectedVenueId !== previousVenueId) {
        await storage.upsertVenueContract(buildVenueContractObject(
          mapped,
          updated.id,
          selectedVenueId,
          existing.creatorId,
        ));
        notifyVenueOfNewOffer(updated.id).catch((error) =>
          console.error("Venue offer notice failed:", error?.message || error));
      } else if (selectedVenueId && !keepsAgreedVenue) {
        // The venue has not answered yet and the organiser changed the event
        // (an add-on, the price, the date, the deal): the stored terms follow
        // the event, and the venue gets an "Updated offer" with the terms as
        // they are now, the same as its dashboard (Tim, 27 Nov, point 6).
        const openOffer: any = await storage.getVenueContractByExperience(updated.id);
        if (openOffer && openOffer.status === "pending" && openOffer.venueId === selectedVenueId) {
          const fresh = buildVenueContractObject(mapped, updated.id, selectedVenueId, existing.creatorId);
          const before = offerTermsSnapshot(existing, openOffer);
          const after = offerTermsSnapshot(updated, { ...openOffer, model: fresh.model, terms: fresh.terms });
          if (before !== after) {
            await storage.upsertVenueContract({ ...fresh, status: "pending" } as any);
            notifyVenueOfChangedOffer(updated.id).catch((error) =>
              console.error("Updated venue offer notice failed:", error?.message || error));
          }
        }
      }

      // Same for a venue invited by email: publishing is no longer the only
      // moment a claim link can be owed.
      const manualEmail = String(updates.manualVenueEmail || "").trim();
      const previousManualEmail = String((existing as any).manualVenueEmail || "").trim();
      if (updates.venueType === "manual" && manualEmail) {
        const invite = await createVenueInviteForExperience({ ...updated, creatorId: existing.creatorId });
        if (manualEmail.toLowerCase() !== previousManualEmail.toLowerCase()) {
        (async () => {
          await notificationService.sendExternalVenueInvitation({
            ...updated,
            inviteToken: invite?.token,
          });
        })().catch((error) => {
          console.error("Failed to send external venue invitation:", error);
        });
        }
      }

      res.json(await storage.getExperience(updated.id) || updated);
    } catch (error) {
      console.error("Error updating experience from builder:", error);
      res.status(500).json({ message: "Failed to update experience" });
    }
  });

  // Resubmit a rejected experience for admin review
  app.post("/api/experiences/:id/resubmit", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const experience = await storage.getExperience(req.params.id);
      if (!experience || experience.creatorId !== userId) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      if (experience.status !== "rejected") {
        return res.status(400).json({ message: "Only rejected experiences can be resubmitted" });
      }
      const rejectionCount = (experience.rejectionCount ?? 0) as number;
      if (rejectionCount >= 3) {
        return res.status(400).json({ message: "This experience has been rejected 3 times. Please create a new one." });
      }
      const updated = await storage.resubmitExperience(req.params.id);
      notifyCreatorEventSubmittedForReview(updated).catch((error) => {
        console.error("Failed to send event submitted email:", error);
      });
      res.json(updated);
    } catch (error) {
      console.error("Error resubmitting experience:", error);
      res.status(500).json({ message: "Failed to resubmit experience" });
    }
  });

  // Booking routes
  /**
   * Shared booking-creation core. Callers:
   *  - POST /api/bookings                  — in-page checkout (no redirect)
   *  - POST /api/bookings/finalize-payment — buyer returned from a redirect-based
   *    payment method (iDEAL, Bancontact, full-page 3DS) where the SPA was unloaded
   *    before it could create the booking
   *  - the Stripe webhook backstop         — buyer paid but never came back
   *
   * Returns an HTTP-shaped result instead of writing to the response so every
   * caller shares identical pricing, ticket, MVG and commission handling.
   */
  type BookingCreationInput = {
    experienceId?: string;
    amount?: unknown;
    isEscrow?: boolean;
    stripePaymentIntentId?: string | null;
    promoterId?: string | null;
    referralCode?: string | null;
    shareToken?: string | null;
    paymentType?: string;
    ticketSkuId?: string | null;
    ticketQuantity?: unknown;
    quantity?: unknown;
    /** Combi-Ticket add-ons the buyer opted into. Priced from the ticket, not from here. */
    addonQuantity?: unknown;
    addonSelections?: unknown;
    /**
     * The shared discount link the buyer arrived through.
     *
     * Only consulted when there is no PaymentIntent yet — a free booking, or
     * one whose intent this call creates. Once an intent exists, its own
     * metadata is the authority, so a client cannot name a token after the
     * charge and claim a discount the payment never reflected.
     */
    discountToken?: string | null;
    /** Set only when rebuilding a booking for a payment Stripe has already taken. */
    paymentAlreadyCaptured?: boolean;
    /** The buyer's email from their auth session — used to self-heal a missing users row. */
    buyerEmail?: string | null;
  };

  /**
   * Returns a user id that is guaranteed to have a users row.
   *
   * A brand-new account exists in Supabase Auth the moment it signs up, but its
   * local users row is only written when /api/auth/user happens to run. A buyer
   * who goes straight into checkout can reach booking creation before that —
   * and the bookings.user_id foreign key then rejects the insert AFTER Stripe
   * has already taken the money. Booking creation must never depend on another
   * endpoint having run first.
   */
  async function ensureBookingAccount(userId: string, email?: string | null): Promise<string> {
    const existing = await storage.getUser(userId);
    if (existing) return existing.id;

    const normalizedEmail = email?.trim().toLowerCase() || undefined;
    if (normalizedEmail) {
      // The same person may already have a row under an older auth id.
      const byEmail = await storage.getUserByEmail(normalizedEmail);
      if (byEmail) return byEmail.id;
    }

    const created = await storage.upsertUser({
      id: userId,
      email: normalizedEmail,
      firstName: null,
      lastName: null,
      profileImageUrl: null,
      role: 'participant' as any,
    });
    console.log(`[Booking] Created missing users row for buyer ${userId}`);
    return created.id;
  }

  async function createBookingForUser(
    userId: string,
    input: BookingCreationInput,
  ): Promise<{ status: number; body: any }> {
      // The buyer has paid (or is about to). Make sure the account row the
      // booking references actually exists before anything else can fail.
      userId = await ensureBookingAccount(userId, input.buyerEmail);
      const {
        amount,
        isEscrow,
        stripePaymentIntentId,
        promoterId: providedPromoterId,
        referralCode: providedReferralCode,
        shareToken: providedShareToken,
        paymentType,
        ticketSkuId: bookingTicketSkuId,
      } = input;
      const experienceId = typeof input.experienceId === 'string' ? input.experienceId : '';
      const ticketQuantity = parseRequestedTicketQuantity(
        input.ticketQuantity ?? input.quantity,
      );
      if (ticketQuantity === null) {
        return {
          status: 400,
          body: { message: "Ticket quantity must be a positive whole number" },
        };
      }

      // IDEMPOTENCY: If a booking already exists for this payment intent, return it — prevents
      // duplicate bookings (and duplicate commissions) from retries or double-submits
      if (stripePaymentIntentId) {
        const existingBookingForPI = await storage.getBookingByPaymentIntent(stripePaymentIntentId);
        if (existingBookingForPI) {
          console.log(`[Booking] Idempotency hit: booking ${existingBookingForPI.id} already exists for PI ${stripePaymentIntentId}`);
          return {
            status: 200,
            body: {
              booking: existingBookingForPI,
              message: "Booking already exists for this payment",
              mvgResult: null,
            },
          };
        }
      }

      // Get experience details to check if MVG/escrow is enabled
      const experience = experienceId ? await storage.getExperience(experienceId) : undefined;
      if (!experienceId || !experience) {
        return { status: 404, body: { message: "Experience not found" } };
      }

      // A finished event cannot be joined. Old events stay listed as a record —
      // what closes is the transaction, and it closes here rather than only on
      // the button, so posting the event id directly does not get around it.
      //
      // Only when no payment has been taken yet. A PaymentIntent raised before
      // the event ended (a redirect-based method finishing late, the payment
      // reconciler catching up) must still become a booking: refusing there
      // would leave money captured with nothing behind it, which is the failure
      // this whole path exists to prevent.
      if (!stripePaymentIntentId && bookingClosedMessage(experience)) {
        return { status: 409, body: { message: bookingClosedMessage(experience) } };
      }

      // A time of a venue's open slot (Tim, 11 Dec): its hidden event. With a
      // minimum not reached yet the card is only held, not charged.
      const slotEvent = await slotEvents.forExperience(experienceId);
      const holdForGroup = slotEvents.holdsCard(slotEvent, experience);
      let cardHeldForGroup = false;

      // PROMOTER ATTRIBUTION - Priority order:
      // 1. Provided values from session/local storage (client sends with booking)
      // 2. User's referred_by_promoter_id (persisted at signup)
      // 3. null (no attribution)
      let promoterId: string | null = null;
      let referralCode: string | null = null;
      let promoterExperienceId: string | null = null;
      let referralAudience: 'participant' | 'official_partner' = 'participant';
      let trackedPromotion: any = null;

      if (providedShareToken) {
        trackedPromotion = await storage.getPromoterExperienceByShareToken(providedShareToken);
        if (trackedPromotion && trackedPromotion.experienceId !== experienceId) {
          // The browser kept a referral token from a DIFFERENT event (attribution
          // lives in localStorage and survives across events). By the time this
          // runs the buyer has usually already been charged — rejecting the
          // booking over marketing attribution stranded the payment. Ignore the
          // stale token instead; the purchase simply is not attributed to it.
          console.warn(
            `[Booking] Ignoring stale share token for experience ${trackedPromotion.experienceId} on a booking for ${experienceId}`,
          );
          trackedPromotion = null;
        }
        if (trackedPromotion) {
          promoterExperienceId = trackedPromotion.id;
          referralAudience = trackedPromotion.referralAudience === 'official_partner'
            ? 'official_partner'
            : 'participant';
          promoterId = trackedPromotion.promoterId;
          const promoter = await storage.getUser(trackedPromotion.promoterId);
          referralCode = promoter?.promoterCode || providedReferralCode || null;
        }
      }

      if (!trackedPromotion && providedReferralCode) {
        trackedPromotion = await storage.getEventPartnerTracking(experienceId, providedReferralCode);
        if (trackedPromotion) {
          promoterExperienceId = trackedPromotion.id;
          referralAudience = 'official_partner';
          promoterId = trackedPromotion.promoterId;
        }
      }
      if (trackedPromotion?.promotionDealId) {
        const partnerEntry = await storage.getExperiencePartner(trackedPromotion.promotionDealId);
        if (partnerEntry?.status === 'confirmed' && partnerEntry.partnerUserId === promoterId) referralCode = partnerEntry.refCode;
      }

      if (!promoterId && providedPromoterId) {
        // Validate provided promoter exists
        const promoter = await storage.getUser(providedPromoterId);
        if (promoter) {
          promoterId = providedPromoterId;
          referralCode = providedReferralCode || promoter.promoterCode || null;
        }
      } else if (!promoterId && providedReferralCode) {
        // Resolve promoter from referral code
        const promoter = await storage.getUserByPromoterCode(providedReferralCode);
        if (promoter) {
          promoterId = promoter.id;
          referralCode = providedReferralCode;
        }
      }
      
      // Fallback to user's referred_by_promoter_id if no direct attribution
      if (!promoterId) {
        const user = await storage.getUser(userId);
        if (user?.referredByPromoterId) {
          promoterId = user.referredByPromoterId;
          const referrer = await storage.getUser(user.referredByPromoterId);
          referralCode = referrer?.promoterCode || null;
        }
      }

      if (promoterId && !promoterExperienceId) {
        try {
          trackedPromotion = await storage.promoteExperience(promoterId, experienceId, {
            referralAudience: 'participant',
          });
          promoterExperienceId = trackedPromotion.id;
        } catch (_) {
          promoterExperienceId = null;
        }
      }

      let fullPrice = parseFloat((amount || 0).toString());
      let unitPrice = ticketQuantity > 0 ? fullPrice / ticketQuantity : fullPrice;
      let isDepositOnly = false;
      let depositAmount = 0;
      let balanceAmount = 0;
      let balanceDueDate = null;

      const ticketSkus = experience.ticketSkus as any[] || [];

      let selectedTicket: any = null;
      if (bookingTicketSkuId && ticketSkus.length > 0) {
        selectedTicket = ticketSkus.find((t: any, i: number) =>
          (t.id || t.sourceRoomId || `ticket-${i}`) === bookingTicketSkuId
        );
        if (!selectedTicket) {
          return { status: 400, body: { message: "Selected ticket was not found" } };
        }
      } else if (ticketSkus.length === 1) {
        selectedTicket = ticketSkus[0];
      } else if (ticketSkus.length > 1) {
        return { status: 400, body: { message: "Select a ticket before booking" } };
      }
      const resolvedTicketSkuId = selectedTicket
        ? String(
            selectedTicket.id
            || selectedTicket.sourceRoomId
            || `ticket-${ticketSkus.indexOf(selectedTicket)}`,
          )
        : null;
      {
        const availableTickets = await getAvailableTicketQuantity(
          experienceId,
          resolvedTicketSkuId,
        );
        if (
          availableTickets !== null
          && ticketQuantity > availableTickets
        ) {
          if (input.paymentAlreadyCaptured) {
            // The buyer was charged before we got here (they came back from a
            // redirect-based payment, or the webhook is rebuilding the booking).
            // Refusing now would strand a captured payment with no booking, so
            // record the overbooking instead and let the organiser resolve it.
            console.warn(
              `[Booking] Over-capacity booking accepted for an already-captured payment — experience ${experienceId}, ticket ${resolvedTicketSkuId}, requested ${ticketQuantity}, available ${availableTickets}`,
            );
          } else {
            return {
              status: 409,
              body: {
                message: `Only ${availableTickets} ticket(s) remain`,
                availableTickets,
              },
            };
          }
        }
      }

      // PWYW: the client sends amount = buyer-chosen price; validate against minPrice
      if (selectedTicket?.pricingMode === 'pwyw') {
        const minPrice = parseFloat(selectedTicket.minPrice ?? 0);
        const chosenTotal = parseFloat((amount || 0).toString());
        const chosenPricePerTicket = chosenTotal / ticketQuantity;
        if (!Number.isFinite(chosenPricePerTicket) || chosenPricePerTicket < minPrice) {
          return {
            status: 400,
            body: { message: `Minimum price for this ticket is ${minPrice}`, minPrice },
          };
        }
        unitPrice = chosenPricePerTicket;
        fullPrice = Math.round(unitPrice * ticketQuantity * 100) / 100;
      } else {
        const resolvedUnitPrice = selectedTicket && selectedTicket.pricePerPerson !== undefined && selectedTicket.pricePerPerson !== null
          ? parseFloat(selectedTicket.pricePerPerson.toString())
          : ((experience as any).pricePerPerson !== undefined && (experience as any).pricePerPerson !== null
            ? parseFloat((experience as any).pricePerPerson.toString())
            : (experience.price ? parseFloat(experience.price.toString()) : fullPrice));

        unitPrice = Number.isFinite(resolvedUnitPrice) ? resolvedUnitPrice : 0;
        fullPrice = Math.round(unitPrice * ticketQuantity * 100) / 100;
      }

      // The same discount the PaymentIntent was created with. Read from the
      // intent's own metadata first and from the request only when there is no
      // intent yet (a free booking, or one created here): a client that could
      // name its own token after paying could claim a discount the charge never
      // reflected, and the amount check below would then reject the booking for
      // a payment that was actually correct.
      let discountLinkId: string | null = null;
      let discountPerTicket = 0;
      // The ticket's own price, before any discount. The deposit rule below is
      // about what the organiser set, not about what a link then took off.
      const listUnitPrice = unitPrice;
      // Pay-what-you-want is excluded: the buyer already chose what to pay, and
      // discounting a price they set themselves is meaningless.
      if (selectedTicket?.pricingMode !== 'pwyw') {
        const stampedToken = stripePaymentIntentId
          ? (await (async () => {
              try {
                if (stripePaymentIntentId.startsWith("pi_sandbox_")) return null;
                const intent = await stripe.paymentIntents.retrieve(stripePaymentIntentId);
                return intent.metadata?.discountToken || null;
              } catch {
                return null;
              }
            })())
          : null;
        const token = stampedToken ?? (stripePaymentIntentId ? null : input.discountToken);
        const resolved = await resolveCheckoutDiscount(
          experience,
          token,
          resolvedTicketSkuId,
          unitPrice,
          ticketQuantity,
        );
        // A link the buyer named that the server will not honour must not turn
        // into a full-price booking they believed was discounted. Only here, where
        // the client names the token itself (a free booking): with a PaymentIntent
        // the intent already carries the answer.
        if (!stripePaymentIntentId && input.discountToken && resolved.reason) {
          return { status: 409, body: { message: resolved.reason, discountRefused: true } };
        }
        discountLinkId = resolved.linkId;
        discountPerTicket = resolved.perTicket;
        if (discountPerTicket > 0) {
          unitPrice = Math.round((unitPrice - discountPerTicket) * 100) / 100;
          fullPrice = Math.round(unitPrice * ticketQuantity * 100) / 100;
        }
      }

      const addonOptions = getTicketAddons(selectedTicket);
      const paidIntent = stripePaymentIntentId && !stripePaymentIntentId.startsWith('pi_sandbox_')
        ? await stripe.paymentIntents.retrieve(stripePaymentIntentId) : null;
      const purchasedAddons = paidIntent ? addonItemsFromMetadata(paidIntent.metadata) : null;
      let addonItems;
      try {
        const sold = Object.fromEntries(await Promise.all(addonOptions.map(async option => [
          option.id, await getSoldAddonQuantity(experienceId, resolvedTicketSkuId, option.id),
        ])));
        addonItems = purchasedAddons ?? quoteAddonChoices(selectedTicket, input.addonSelections, ticketQuantity, input.addonQuantity, sold);
      } catch (error) {
        if (error instanceof AddonSelectionError) return { status: error.status, body: { message: error.message } };
        throw error;
      }
      const addonRecord = bookingAddonFields(addonItems);
      const resolvedAddonQuantity = addonRecord.addonQuantity;
      const addonTotal = Number(addonRecord.addonTotal);
      // A paid quote is immutable even if the organizer reprices a product while
      // the buyer is completing payment. Ownership and charge are checked below.
      if (purchasedAddons && paidIntent?.metadata.unitPrice !== undefined) {
        unitPrice = Number(paidIntent.metadata.unitPrice);
        discountPerTicket = Number(paidIntent.metadata.discountPerTicket || 0);
        fullPrice = Math.round(unitPrice * ticketQuantity * 100) / 100;
      }
      fullPrice = Math.round((fullPrice + addonTotal) * 100) / 100;

      if (fullPrice < 0) {
        return { status: 400, body: { message: "Unable to determine booking price for this experience" } };
      }

      // Checkout asked for a free booking — no PaymentIntent, amount 0 — but the
      // server prices this ticket above zero. Creating the booking anyway made a
      // full-price booking the buyer had been told was free. Say so instead.
      if (!stripePaymentIntentId && Number(input.amount) === 0 && fullPrice > 0) {
        return {
          status: 409,
          body: { message: "The price for this ticket has changed. Please reload checkout and try again." },
        };
      }

      const fixedDepositPerTicket = selectedTicket?.depositPerPerson
        ? parseFloat(selectedTicket.depositPerPerson)
        : (experience.depositAmount ? parseFloat(experience.depositAmount.toString()) : 0);

      // What the organiser set must fit the ticket they priced; what a discount
      // leaves behind then caps the deposit rather than refusing the booking.
      const depositRule = depositAfterDiscount({ fixedDepositPerTicket, listUnitPrice, discountedUnitPrice: unitPrice });
      if (!depositRule.ok) return { status: 400, body: { message: depositRule.message } };
      const depositPerTicket = depositRule.perTicket;
      const depositSchedule = getDepositSchedule({
        experienceType: experience.experienceType,
        startDate: experience.startDate,
        endDate: experience.endDate,
        balanceDueDays: experience.balanceDueDays,
        depositAmount: depositPerTicket,
      });

      if (paymentType === 'full') {
        isDepositOnly = false;
        depositAmount = 0;
        balanceAmount = 0;
      } else if (depositSchedule.available) {
        isDepositOnly = true;
        depositAmount = Math.round(depositPerTicket * ticketQuantity * 100) / 100;
        balanceAmount = fullPrice - depositAmount;
        balanceDueDate = depositSchedule.balanceDueDate;
      } else if (paymentType === 'deposit' && fixedDepositPerTicket > 0) {
        return {
          status: 400,
          body: {
            message: "Deposit payment is not available for this event. Please pay the full ticket price.",
            reason: depositSchedule.reason,
          },
        };
      } else {
        depositAmount = 0;
        balanceAmount = 0;
      }

      let bookingFeeRates = eventFeeRates(experience);
      let paymentIntentId = stripePaymentIntentId;
      let paymentReadyForNotifications = fullPrice === 0;
      let paymentInFlight = false;

      // If no payment intent ID provided, create a new one
      if (!paymentIntentId && (isDepositOnly ? depositAmount : fullPrice) > 0) {
        const chargeAmount = isDepositOnly ? depositAmount : fullPrice;
        const paymentIntentData: any = {
          amount: Math.round(chargeAmount * 100), // Convert to cents
          currency: (experience.currency || "eur").toLowerCase(),
          // Charged at once; see the minimum-group note in create-payment-intent.
          confirmation_method: "automatic",
          metadata: { 
            experienceId, 
            ticketPlatformFeePct: String(bookingFeeRates.ticketPlatformFeePct),
            addonPlatformFeePct: String(bookingFeeRates.addonPlatformFeePct),
            userId,
            isEscrow: (isEscrow || experience.escrowEnabled)?.toString() || "false",
            isDepositPayment: isDepositOnly.toString(),
            fullPrice: fullPrice.toString(),
            ticketSkuId: resolvedTicketSkuId || "",
            ticketQuantity: ticketQuantity.toString(),
            ...addonMetadata(addonItems),
            unitPrice: String(unitPrice),
            addonName: (addonRecord.addonName || "").slice(0, 450),
            addonUnitPrice: addonRecord.addonUnitPrice,
            addonQuantity: resolvedAddonQuantity.toString(),
            depositAmount: depositAmount.toString(),
            balanceAmount: balanceAmount.toString()
          },
        };
        // Keep the card for the balance (29 Nov), as create-payment-intent does.
        if (isDepositOnly) {
          const customer = await getOrCreateStripeCustomer(userId).catch(() => null);
          if (customer) {
            paymentIntentData.customer = customer;
            paymentIntentData.setup_future_usage = "off_session";
          }
        }

        const paymentIntent = await stripe.paymentIntents.create(paymentIntentData);
        paymentIntentId = paymentIntent.id;
      } else if (paymentIntentId) {
        if (paymentIntentId.startsWith('pi_sandbox_')) {
          if (process.env.NODE_ENV === 'production') {
            return { status: 400, body: { message: "Sandbox payments are not accepted in production" } };
          }
          paymentReadyForNotifications = true;
        } else {
          let paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
          bookingFeeRates = feeSnapshotFromMetadata(paymentIntent.metadata, Number(experience.platformPct ?? 15));
          const expectedAmount = Math.round((isDepositOnly ? depositAmount : fullPrice) * 100);
          // Must match the fallback used when the PaymentIntent was created in
          // /api/create-payment-intent, otherwise a currency-less experience
          // fails this check after the buyer has already been charged.
          const expectedCurrency = String(experience.currency || 'eur').toLowerCase();

          if (paymentIntent.metadata?.experienceId && paymentIntent.metadata.experienceId !== experienceId) {
            return { status: 400, body: { message: "Payment does not belong to this experience" } };
          }
          if (paymentIntent.metadata?.userId && paymentIntent.metadata.userId !== userId) {
            return { status: 403, body: { message: "Payment does not belong to this account" } };
          }
          if (
            paymentIntent.metadata?.ticketSkuId
            && paymentIntent.metadata.ticketSkuId !== (resolvedTicketSkuId || "")
          ) {
            return { status: 400, body: { message: "Payment does not belong to the selected ticket" } };
          }
          if (
            paymentIntent.metadata?.ticketQuantity
            && paymentIntent.metadata.ticketQuantity !== ticketQuantity.toString()
          ) {
            return { status: 400, body: { message: "Payment quantity does not match this booking" } };
          }
          // Checked on its own so an add-on added or dropped between paying and
          // booking reads as that, rather than as a bare amount mismatch.
          if (
            paymentIntent.metadata?.addonQuantity !== undefined
            && paymentIntent.metadata.addonQuantity !== ""
            && paymentIntent.metadata.addonQuantity !== resolvedAddonQuantity.toString()
          ) {
            return { status: 400, body: { message: "Add-on selection does not match this payment" } };
          }
          if (paymentIntent.amount !== expectedAmount || paymentIntent.currency !== expectedCurrency) {
            return { status: 400, body: { message: "Payment amount or currency does not match this booking" } };
          }
          if (!['processing', 'requires_capture', 'succeeded'].includes(paymentIntent.status)) {
            return {
              status: 409,
              body: { message: `Payment is not ready to create a booking (status: ${paymentIntent.status})` },
            };
          }

          // Every paid booking is charged at once, minimum-group events too: a
          // card hold expires after about 7 days, long before most group deadlines,
          // and the money was lost. If the group is not reached by the deadline,
          // everyone is refunded. A hold only reaches here from a checkout opened
          // before this change.
          if (paymentIntent.status === 'requires_capture' && !holdForGroup) {
            paymentIntent = await stripe.paymentIntents.capture(paymentIntent.id);
          }
          cardHeldForGroup = holdForGroup && paymentIntent.status === 'requires_capture';
          paymentReadyForNotifications = ['requires_capture', 'succeeded'].includes(paymentIntent.status);
          paymentInFlight = true;
        }
      }

      // Calculate commission if promoter is attached
      let commissionAmount: number | null = null;
      let commissionCurrency: string | null = null;
      let commissionStatus: 'estimated' | 'locked' | 'paid' | 'voided' | null = null;
      
      // A test account's bookings (the owner trying the checkout) earn nobody a
      // commission and are left out of payouts.
      const buyerIsTestAccount = !!(await storage.getUser(userId))?.testAccount;

      if (promoterId && fullPrice > 0 && !buyerIsTestAccount) {
        // Commission is calculated on FULL PRICE, not deposit
        // DATA CONTRACT: Price comes from ticketSkus.pricePerPerson, currency from experience.currency
        const pricePerPerson = unitPrice;
        const spotsBooked = ticketQuantity;
        const currency = experience.currency || 'EUR';
        
        let referralCommissionPct = 0;
        if (referralAudience === 'official_partner') {
          const acceptedDeal = trackedPromotion?.promotionDealId
            ? await storage.getPromotionDeal(trackedPromotion.promotionDealId)
            : undefined;
          referralCommissionPct = acceptedPartnerCommissionPct(acceptedDeal, experienceId, promoterId);
        } else if (experience.participantReferralDealType === 'commission_per_ticket') {
          referralCommissionPct = Number(experience.participantReferralCommissionPct || 0);
        }

        const commission = await calculateBookingCommission(
          experienceId,
          pricePerPerson,
          spotsBooked,
          parseFloat(fullPrice.toString()),
          currency,
          referralCommissionPct > 0
            ? { mode: 'percent', value: referralCommissionPct, basis: 'per_spot' }
            : null,
        );
        
        commissionAmount = commission.commissionAmount;
        commissionCurrency = commission.commissionCurrency;
        commissionStatus = commission.commissionStatus;
        
        console.log(`[Booking] Commission calculated for promoter ${promoterId}: ${commissionAmount} ${commissionCurrency}`);
      }

      // Create booking with deposit tracking information and promoter attribution
      let booking;
      try {
        booking = await storage.createBooking({
          experienceId,
          userId,
          amount: (isDepositOnly ? depositAmount : fullPrice).toString(), // Amount actually charged
          totalPrice: fullPrice.toString(), // Full experience price
          isDepositOnly,
          depositAmount: depositAmount.toString(),
          balanceAmount: balanceAmount.toString(),
          balanceDueDate,
          balancePaid: !isDepositOnly, // True if full payment, false if deposit only
          // A card held for a minimum stays pending until the group is reached.
          status: !paymentReadyForNotifications || cardHeldForGroup
            ? "pending"
            : (isDepositOnly ? "deposit_paid" : "fully_paid"),
          stripePaymentIntentId: paymentIntentId,
          testPayment: buyerIsTestAccount,
          // Promoter attribution (null if no referral)
          promoterId,
          referralCode,
          promoterExperienceId,
          // Commission fields (null if no promoter)
          commissionAmount: commissionAmount?.toString() || null,
          commissionCurrency,
          commissionStatus,
          ticketSkuId: resolvedTicketSkuId,
          ticketName: selectedTicket?.ticketName || selectedTicket?.name || null,
          ticketQuantity,
          // Add-on money is already inside `amount`; these columns record what
          // it was for, so it can be reported apart from ticket revenue.
          ...addonRecord,
          ticketPlatformFeePct: String(bookingFeeRates.ticketPlatformFeePct),
          addonPlatformFeePct: String(bookingFeeRates.addonPlatformFeePct),
          // Which shared link this booking came through, and what it took off.
          // An organiser who sent one link to their running club and another to
          // a sponsor needs to see which one people actually used.
          discountLinkId,
          discountAmount: (Math.round(discountPerTicket * ticketQuantity * 100) / 100).toFixed(2),
          // The ticket's QR, minted here so every booking has one from the
          // moment it exists: it is what gets scanned at the door and at the
          // counter, and a booking without one cannot be checked in.
          qrToken: randomBytes(32).toString("hex"),
        }, { paymentInFlight });
      } catch (insertError: any) {
        if (insertError instanceof BookingCapacityError) {
          return { status: 409, body: { message: insertError.message, availableTickets: insertError.availableTickets } };
        }
        // The idempotency check above is read-then-insert, so two concurrent
        // creators (in-page checkout, the confirmation page's recovery, the
        // reconciler) can both pass it. The partial unique index on
        // stripe_payment_intent_id makes the loser land here — return the
        // winner's booking instead of a 500 for a payment that IS booked.
        const uniqueViolation = insertError?.code === "23505"
          || /bookings_stripe_payment_intent_unique/.test(String(insertError?.message));
        if (uniqueViolation && paymentIntentId) {
          const winner = await storage.getBookingByPaymentIntent(paymentIntentId);
          if (winner) {
            console.log(`[Booking] Concurrent create for PI ${paymentIntentId} — returning existing booking ${winner.id}`);
            return {
              status: 200,
              body: { booking: winner, message: "Booking already exists for this payment", mvgResult: null },
            };
          }
        }
        throw insertError;
      }

      // Count the redemption, now that a booking exists for it.
      //
      // Counted here rather than on the click: a link that gets opened forty
      // times and bought once has been redeemed once, and a cap that counted
      // opens would close before anybody had bought anything. A failure to
      // count must not fail a booking that has already been paid for.
      if (discountLinkId) {
        db.update(discountLinks)
          .set({
            // Tickets, not bookings: a link limited to 5 means 5 places, and one
            // booking of 10 must not be able to take them all in a single use.
            redemptionCount: sql`${discountLinks.redemptionCount} + ${Math.max(1, ticketQuantity)}`,
            updatedAt: new Date(),
          })
          .where(eq(discountLinks.id, discountLinkId))
          .catch((error: any) =>
            console.error("Could not record discount link redemption:", error?.message || error));
      }

      // Check if this booking might trigger MVG completion
      let mvgCheckResult = null;
      const updatedBookings = await storage.getBookingsByExperience(experienceId);
      // Test bookings do not count towards the minimum (Tim, 29 Nov).
      const activeBookingCount = sumBookingTicketQuantity(
        updatedBookings.filter((item) =>
          !['cancelled', 'refunded', 'failed'].includes(String(item.status)) && !item.testPayment
        ),
      );
      let notificationExperience = {
        ...experience,
        currentParticipants: activeBookingCount,
      };
      // A slot time counts its own group (per time or per day) below.
      if (paymentReadyForNotifications && experience.requireMinimumParticipants && experience.mvgStatus === "pending" && !slotEvent) {
        const currentBookings = sumBookingTicketQuantity(
          updatedBookings.filter(countsTowardsMinimum),
        );
        const mvgMin = experience.mvgMin || experience.minimumParticipants || 6;
        
        if (currentBookings >= mvgMin) {
          // MVG threshold reached! Auto-confirm
          await completeMVGSuccess(experienceId, updatedBookings);
          mvgCheckResult = { action: "mvg_confirmed", currentBookings, mvgMin };
          notificationExperience = {
            ...notificationExperience,
            mvgStatus: "met",
          };
          // Broadcast lifecycle flip to all connected browsers immediately
          const mvgParticipants = await storage.getExperienceParticipantAvatars(experienceId);
          broadcastMVGUpdate({
            trip_id: experienceId,
            seats_taken: currentBookings,
            funded_amount: 0,
            funded_percent: 100,
            participants: mvgParticipants,
            mvg_met: true,
            lifecycle_status: 'confirmed',
          });
        }
      }

      // A slot time: its spot is written to the slot, and the booking that
      // reaches the minimum confirms the whole group (server/slotCheckout.ts).
      let slotOutcome: any = null;
      if (slotEvent && booking?.id) {
        slotOutcome = await slotEvents.afterBooking(slotEvent, booking, experience).catch((error: any) => {
          console.error("[Booking] Slot booking follow-up failed:", error?.message || error);
          return null;
        });
        if (slotOutcome?.justMet) {
          mvgCheckResult = { action: "mvg_confirmed", currentBookings: slotOutcome.count, mvgMin: slotOutcome.minimum };
        }
      }

      if (paymentReadyForNotifications) {
        await sendBookingNotificationsAfterPayment(booking.id, {
          sendParticipant: mvgCheckResult?.action !== "mvg_confirmed",
        });
        // Money is in: whoever is owed a share but cannot be paid yet is asked
        // to connect Stripe now, not when the payout fails after the event.
        if (Number(booking.amount) > 0) {
          remindPayoutAccountSetup(experienceId, booking).catch((error: any) =>
            console.error("Failed to send payout setup reminders:", error?.message || error));
        }
      }

      // ── Mark referral click as converted ──────────────────────────────────
      if (booking?.id && (referralCode || promoterExperienceId)) {
        storage.markReferralClickConverted({
          bookingId: booking.id,
          promoterCode: referralCode,
          promoterId,
          experienceId,
          promoterExperienceId,
        }).catch(() => {});
      }

      // ── Auto-add buyer to experience chat ─────────────────────────────────
      if (booking?.id) {
        const buyerUserId = booking.userId;
        const buyerUser = buyerUserId ? await storage.getUser(buyerUserId) : null;
        const buyerName = buyerUser?.firstName
          ? `${buyerUser.firstName}${buyerUser.lastName ? ' ' + buyerUser.lastName : ''}`
          : 'A new participant';
        storage.createExperienceMessage({
          experienceId,
          userId: buyerUserId ?? 'system',
          message: `👋 ${buyerName} just joined the experience!`,
          messageType: 'announcement',
        }).catch(() => {});
      }

      // ── Attendance rewards ────────────────────────────────────────────────
      // A booking is what moves somebody toward "10 runs with Good Soles", so
      // this is where the count is re-read and any newly reached reward
      // recorded. Fire-and-forget: a loyalty t-shirt must never be the reason
      // a checkout fails.
      if (booking?.id && booking.userId && experience.creatorId) {
        recordAttendanceUnlocks(booking.userId, experience.creatorId).catch((error) => {
          console.error("Failed to record attendance unlocks:", error);
        });
      }

      // Prepare response message
      let message;
      if (!paymentReadyForNotifications) {
        message = "Your payment is processing. We will email you as soon as it is confirmed.";
      } else if (mvgCheckResult?.action === "mvg_confirmed") {
        message = `🎉 Great news! Your booking just helped reach the minimum group size. Your payment has been confirmed and your spot is secured!`;
      } else if (experience.requireMinimumParticipants) {
        const mvgMin = experience.mvgMin || experience.minimumParticipants || 6;
        const currentCount = await storage.getBookingsByExperience(experienceId).then(bookings =>
          sumBookingTicketQuantity(
            bookings.filter(countsTowardsMinimum),
          )
        );
        message = `Booked! We're at ${currentCount}/${mvgMin} participants. ${groupPaymentPromise(mvgMin, experience.mvgDeadline)}`;
      } else {
        message = "Booking confirmed successfully!";
      }
      if (slotEvent && paymentReadyForNotifications) {
        message = slotEvents.bookingMessage(slotEvent, slotOutcome, cardHeldForGroup) ?? message;
      }

      return {
        status: 200,
        body: {
          booking,
          message,
          mvgResult: mvgCheckResult,
        },
      };
  }

  app.post("/api/bookings", isAuthenticated, async (req: any, res) => {
    try {
      // paymentAlreadyCaptured is server-only — never let a client set it and
      // skip the ticket-capacity check.
      const { paymentAlreadyCaptured, ...bookingInput } = req.body || {};
      const result = await createBookingForUser(req.user.claims.sub, {
        ...bookingInput,
        buyerEmail: req.user.email || req.user.claims?.email,
      });
      res.status(result.status).json(result.body);
    } catch (error: any) {
      console.error("Error creating booking:", error);
      res.status(500).json({ message: "Failed to create booking", detail: error?.message });
    }
  });

  /**
   * Rebuild a booking from a PaymentIntent alone.
   *
   * Redirect-based payment methods (iDEAL, Bancontact, full-page 3DS) unload the
   * checkout SPA before it can POST /api/bookings, so the money is captured with
   * no booking behind it. Everything needed to rebuild the booking is stamped on
   * the PaymentIntent metadata at creation time, so this reconstructs it.
   *
   * Idempotent: createBookingForUser returns the existing booking when one is
   * already attached to the PaymentIntent.
   */
  async function finalizeBookingFromPaymentIntentId(
    paymentIntentId: string,
    options: {
      requestUserId?: string;
      requestUserEmail?: string | null;
      clientSecret?: string;
      attribution?: { promoterId?: string | null; referralCode?: string | null; shareToken?: string | null };
    } = {},
  ): Promise<{ status: number; body: any }> {
    if (!paymentIntentId || typeof paymentIntentId !== 'string') {
      return { status: 400, body: { message: "A payment reference is required" } };
    }

    const existing = await storage.getBookingByPaymentIntent(paymentIntentId);
    if (existing) {
      if (options.requestUserId && existing.userId !== options.requestUserId) {
        return { status: 403, body: { message: "Payment does not belong to this account" } };
      }
      return {
        status: 200,
        body: { booking: existing, message: "Booking already exists for this payment", mvgResult: null },
      };
    }

    const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
    const metadata = paymentIntent.metadata || {};
    const ownerId = metadata.userId || options.requestUserId;

    if (!ownerId) {
      return { status: 422, body: { message: "This payment is not linked to an account" } };
    }

    // Ownership proof: either the PaymentIntent is stamped with this user, or the
    // caller can present the client secret Stripe handed back on the redirect.
    if (options.requestUserId && metadata.userId && metadata.userId !== options.requestUserId) {
      return { status: 403, body: { message: "Payment does not belong to this account" } };
    }
    if (options.requestUserId && !metadata.userId && options.clientSecret !== paymentIntent.client_secret) {
      return { status: 403, body: { message: "Payment could not be verified for this account" } };
    }

    if (!['processing', 'requires_capture', 'succeeded'].includes(paymentIntent.status)) {
      return {
        status: 409,
        body: { message: `Payment is not ready to create a booking (status: ${paymentIntent.status})` },
      };
    }

    if (!metadata.experienceId) {
      return { status: 422, body: { message: "This payment is not linked to an experience" } };
    }

    const isDepositPayment = metadata.isDepositPayment === 'true';
    return createBookingForUser(ownerId, {
      paymentAlreadyCaptured: paymentIntent.status !== 'processing',
      buyerEmail: ownerId === options.requestUserId ? options.requestUserEmail : undefined,
      experienceId: metadata.experienceId,
      amount: metadata.fullPrice ? parseFloat(metadata.fullPrice) : undefined,
      isEscrow: metadata.isMVGExperience === 'true',
      stripePaymentIntentId: paymentIntent.id,
      ticketSkuId: metadata.ticketSkuId || undefined,
      ticketQuantity: metadata.ticketQuantity || 1,
      // A buyer who never made it back from a redirect-based payment still
      // paid for their add-on; rebuilding without this would drop it.
      addonQuantity: metadata.addonQuantity ? Number(metadata.addonQuantity) : 0,
      paymentType: isDepositPayment ? 'deposit' : 'full',
      promoterId: metadata.promoterId || options.attribution?.promoterId || null,
      referralCode: metadata.referralCode || options.attribution?.referralCode || null,
      shareToken: metadata.shareToken || options.attribution?.shareToken || null,
    });
  }

  app.post("/api/bookings/finalize-payment", isAuthenticated, async (req: any, res) => {
    try {
      const { paymentIntentId, clientSecret, promoterId, referralCode, shareToken } = req.body || {};
      const result = await finalizeBookingFromPaymentIntentId(paymentIntentId, {
        requestUserId: req.user.claims.sub,
        requestUserEmail: req.user.email || req.user.claims?.email,
        clientSecret,
        attribution: { promoterId, referralCode, shareToken },
      });
      res.status(result.status).json(result.body);
    } catch (error: any) {
      console.error("[finalize-payment] failed:", error?.message);
      res.status(500).json({ message: "Failed to finalize booking", detail: error?.message });
    }
  });

  // Webhook backstop: buyer paid but never returned to the site (closed the tab
  // mid-redirect). Lets stripe-webhook.ts rebuild the booking server-side.
  registerBookingFinalizer(async (paymentIntentId: string) => {
    const result = await finalizeBookingFromPaymentIntentId(paymentIntentId);
    return {
      created: result.status === 200,
      bookingId: result.body?.booking?.id,
      message: result.body?.message,
    };
  });

  app.get("/api/bookings/user", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const bookings = await storage.getBookingsByUser(userId);
      res.json(bookings);
    } catch (error) {
      console.error("Error fetching user bookings:", error);
      res.status(500).json({ message: "Failed to fetch bookings" });
    }
  });

  /**
   * The one place a participant's bookings get their event details attached.
   * Every participant-facing bookings list reads through this, so the pages
   * can't drift apart on currency, dates or group progress.
   */
  async function getEnrichedBookingsForUser(userId: string) {
    const userBookings = await storage.getBookingsByUser(userId);
    // One query for the whole list: whether each event's payout has gone out
    // decides whether its bookings can still be cancelled.
    const payoutLockedEvents = await storage.getPayoutLockedExperienceIds(
      userBookings.map((booking) => booking.experienceId),
    );
    const now = new Date();

    const enrichedBookings = await Promise.all(
      userBookings.map(async (booking) => {
        const experience = await storage.getExperience(booking.experienceId);
        const mvgProgress = await storage.getMVGProgress(booking.experienceId);
        return {
          ...booking,
          // A preview from stored fields only — no Stripe call per row. The
          // cancel endpoint decides the money from the live payment.
          cancellation: assessBookingCancellation({
            booking,
            experience,
            now,
            payoutLocked: payoutLockedEvents.has(booking.experienceId),
          }),
          experience: experience ? {
            id: experience.id,
            title: experience.title,
            shortDescription: experience.shortDescription,
            coverImageUrl: experience.coverImageUrl,
            startDate: experience.startDate,
            endDate: experience.endDate,
            // The real start and end in the city's time are worked out from these (66.21).
            startTime: experience.startTime ?? null,
            endTime: experience.endTime ?? null,
            city: (experience as any).city ?? null,
            // The event's pin, so the map opens the place and not a search.
            latitude: (experience as any).latitude ?? null,
            longitude: (experience as any).longitude ?? null,
            location: experience.location,
            venue: experience.venue,
            price: experience.price,
            // The dashboard renders booking amounts — it needs the event's
            // currency, not a hardcoded symbol.
            currency: experience.currency,
            requireMinimumParticipants: experience.requireMinimumParticipants,
            minimumParticipants: mvgProgress.minimum_participants,
            currentParticipants: mvgProgress.current_participants,
            maxParticipants: experience.maxParticipants ?? null,
            // The stored group state, not the live count: the cancel dialog
            // has to say whether the group has formed, and a group that has
            // formed stays formed when one person leaves.
            mvgStatus: experience.mvgStatus ?? null,
            status: experience.status ?? null,
            mvgMet: mvgProgress.mvg_met,
            lifecycleStatus: computeLifecycleStatus({
              status: experience.status || '',
              mvgStatus: mvgProgress.mvg_met ? 'met' : (experience.mvgStatus || 'pending'),
              requireMinimumParticipants: experience.requireMinimumParticipants,
              mvgMet: mvgProgress.mvg_met,
            }),
          } : null
        };
      })
    );

    // Most recent booking first
    return enrichedBookings.sort((a, b) => {
      const dateA = new Date(a.bookingDate || a.createdAt || 0).getTime();
      const dateB = new Date(b.bookingDate || b.createdAt || 0).getTime();
      return dateB - dateA;
    });
  }

  // Milestone 2 Step 2: Traveler Booking Visibility (Read-Only)
  // Get user's own bookings with experience details enriched
  app.get('/api/bookings/my-bookings', isAuthenticated, async (req: any, res) => {
    try {
      res.json(await getEnrichedBookingsForUser(req.user.claims.sub));
    } catch (error) {
      console.error("Error fetching user bookings:", error);
      res.status(500).json({ message: "Failed to fetch bookings" });
    }
  });

  /**
   * One Stripe call that failed while a cancelled booking's money was being
   * handed back, classified by what its PaymentIntent was holding, because the
   * four mean very different things to the attendee:
   *
   * - outstanding: money that was taken and has not gone back — a refund was
   *   refused, or the intent's state could not be confirmed and so is assumed
   *   to be money. Someone has to return it.
   * - captured_meanwhile: a card hold the group-success run captured between
   *   our read of it and our release of it. The group formed, so the payment
   *   is final.
   * - hold: an authorisation that could not be released. It was never
   *   charged, lapses on its own, and no capture run touches a cancelled
   *   booking.
   * - inert: an intent that held nothing.
   *
   * `rereadFailed` marks a card hold whose release failed and which could not
   * be read again afterwards, so its kind is a guess from the last read: the
   * group run may have captured it in the meantime, and only a person looking
   * at Stripe can say.
   */
  type CancelReturnFailure = {
    intentId: string;
    action: IntentCancellationAction;
    kind: "outstanding" | "captured_meanwhile" | "hold" | "inert";
    cents: number;
    message: string;
    rereadFailed?: boolean;
  };

  /**
   * Hand back what a cancelled booking's PaymentIntents hold.
   *
   * Refunds go first, then card holds, then intents that hold nothing. Refunds
   * are the calls most likely to be refused — a refund needs money on the
   * platform account — and making them before any hold is released means a
   * failure usually leaves nothing half-done.
   *
   * Every call is keyed to the booking, the intent, the action and this
   * attempt's cancellation time. Within one attempt a replayed request is
   * answered from Stripe's record of the first, so the money is never returned
   * twice. A later attempt — after a failure put the booking back — gets a key
   * of its own, because Stripe remembers an error against its key for a day
   * and would otherwise answer every retry with the old failure. Returning the
   * money twice across attempts is still impossible: a second full refund is
   * refused as charge_already_refunded and a second cancel finds the intent
   * already canceled, and both are read below as done.
   *
   * A failure before any money has gone back stops the run there, so the
   * caller can put the booking back with nothing else touched. Before it
   * stops, every card hold it never reached is read again: the group run
   * could have captured one while this run was busy with the others, and
   * putting the booking back as it was would then leave captured money behind
   * a booking that still reads as forming. Once some money has gone back the
   * cancellation stands whatever happens next, so the rest are still
   * attempted — a hold left on the card of someone with no booking helps
   * nobody — and every failure is collected.
   *
   * Throws when any call failed. The error carries `returnedBeforeFailure` —
   * what was handed back, which intents finished, and every failure with what
   * its intent was holding — so the caller never mistakes a half-finished
   * return for one where nothing happened.
   */
  async function returnCancelledBookingPayment(
    bookingId: string,
    plans: Array<{ intent: Stripe.PaymentIntent; action: IntentCancellationAction }>,
    attemptAt: number,
  ): Promise<{
    refundedCents: number;
    releasedCents: number;
    refunded: boolean;
    released: boolean;
    completedIntentIds: string[];
  }> {
    const result = {
      refundedCents: 0,
      releasedCents: 0,
      refunded: false,
      released: false,
      completedIntentIds: [] as string[],
    };
    const failures: CancelReturnFailure[] = [];
    const isHold = (intent: Stripe.PaymentIntent) => intent.status === "requires_capture";
    const holdCents = (intent: Stripe.PaymentIntent) => intent.amount_capturable || intent.amount || 0;
    const priority = ({ intent, action }: { intent: Stripe.PaymentIntent; action: IntentCancellationAction }) => (
      action === "refund" ? 0 : isHold(intent) ? 1 : 2
    );
    const ordered = [...plans].sort((a, b) => priority(a) - priority(b));

    const recordReleased = (intent: Stripe.PaymentIntent) => {
      // Only an authorised intent was holding money. One still waiting for a
      // card never took anything, so cancelling it returns nothing.
      if (isHold(intent)) {
        result.releasedCents += holdCents(intent);
        result.released = true;
      }
    };

    // A cancel that failed is asked about again rather than guessed from the
    // error, whatever the error was. A refusal over the intent's state says
    // it moved; a rate limit, a lock timeout or a dropped connection says
    // nothing about it at all — the group run may have captured the hold
    // (a lock timeout is often exactly that capture holding the intent), the
    // customer may have finished paying, or the cancel may have gone through
    // after all. The error's own copy of the intent is the fallback when
    // Stripe cannot be reached.
    const rereadAfterFailedRelease = async (
      intent: Stripe.PaymentIntent,
      error: any,
    ): Promise<{ latest: Stripe.PaymentIntent | null; rereadFailed: boolean }> => {
      try {
        return { latest: await stripe.paymentIntents.retrieve(intent.id), rereadFailed: false };
      } catch (retrieveError: any) {
        console.error(
          `[Booking cancel] Could not re-read ${intent.id} on booking ${bookingId} after cancelling it failed:`,
          retrieveError?.message || retrieveError,
        );
        const embedded = error?.payment_intent || error?.raw?.payment_intent;
        return {
          latest: embedded && typeof embedded.status === "string" ? (embedded as Stripe.PaymentIntent) : null,
          rereadFailed: true,
        };
      }
    };

    /** Null when the intent turns out to be canceled after all — done, not failed. */
    const classifyFailure = async (
      intent: Stripe.PaymentIntent,
      action: IntentCancellationAction,
      error: any,
    ): Promise<CancelReturnFailure | null> => {
      const message = String(error?.message || error);
      if (action === "refund") {
        return { intentId: intent.id, action, kind: "outstanding", cents: intent.amount_received || 0, message };
      }

      const { latest, rereadFailed } = await rereadAfterFailedRelease(intent, error);
      const failure = (kind: CancelReturnFailure["kind"], cents: number): CancelReturnFailure => ({
        intentId: intent.id, action, kind, cents, message, ...(rereadFailed ? { rereadFailed: true } : {}),
      });

      if (latest) {
        switch (latest.status) {
          case "canceled":
            return null;
          case "succeeded":
            // A hold that is now captured was captured by the group run. A
            // payment that completed while we were cancelling it is money
            // taken on a booking being given up, which a person has to look at.
            return isHold(intent)
              ? failure("captured_meanwhile", latest.amount_received || holdCents(intent))
              : failure("outstanding", latest.amount_received || intent.amount || 0);
          case "requires_capture":
            return failure("hold", holdCents(latest));
          case "requires_payment_method":
          case "requires_confirmation":
          case "requires_action":
            return failure("inert", 0);
          default:
            // Processing, or a state we do not know: it may be money, so it is
            // treated as money until someone has checked.
            return failure("outstanding", isHold(intent) ? holdCents(intent) : intent.amount || 0);
        }
      }

      // Stripe could not be asked again. A refusal over the intent's state
      // says it is no longer what we read, so it may be money, and is treated
      // as money until someone has checked. Any other failure is read as the
      // intent still being what we last saw — flagged, so the caller can have
      // a person confirm it.
      if (error?.code === "payment_intent_unexpected_state") {
        return failure("outstanding", isHold(intent) ? holdCents(intent) : intent.amount || 0);
      }
      return isHold(intent) ? failure("hold", holdCents(intent)) : failure("inert", 0);
    };

    // The holds a stopped run never reached. Each is read again, because the
    // group run may have captured it while the earlier calls were failing; a
    // captured one is reported so the caller keeps the booking as the run
    // would have left it instead of putting it back as forming. One that is
    // still on hold, or was let go some other way, is left to the caller's
    // usual put-back.
    const rereadUntouchedHolds = async (
      untouched: Array<{ intent: Stripe.PaymentIntent; action: IntentCancellationAction }>,
    ): Promise<CancelReturnFailure[]> => {
      const found: CancelReturnFailure[] = [];
      for (const { intent, action } of untouched) {
        if (action !== "cancel" || !isHold(intent)) continue;
        try {
          const latest = await stripe.paymentIntents.retrieve(intent.id);
          if (latest.status === "succeeded") {
            found.push({
              intentId: intent.id,
              action,
              kind: "captured_meanwhile",
              cents: latest.amount_received || holdCents(intent),
              message: "Captured while this cancellation was in progress, before its release was attempted",
            });
          }
        } catch (retrieveError: any) {
          found.push({
            intentId: intent.id,
            action,
            kind: "hold",
            cents: holdCents(intent),
            message: `Not released because an earlier call failed, and could not be read again: ${retrieveError?.message || retrieveError}`,
            rereadFailed: true,
          });
        }
      }
      return found;
    };

    for (let index = 0; index < ordered.length; index++) {
      const { intent, action } = ordered[index];
      const idempotencyKey = `booking-cancel:${bookingId}:${intent.id}:${action}:${attemptAt}`;

      try {
        if (action === "refund") {
          let refund: Stripe.Refund | null = null;
          try {
            refund = await stripe.refunds.create({
              payment_intent: intent.id,
              reason: "requested_by_customer",
              metadata: { bookingId, source: "attendee_cancel" },
            }, { idempotencyKey });
          } catch (error: any) {
            // Refunded already — by an earlier attempt, or by hand from the
            // dashboard. The money is back either way.
            if (error?.code !== "charge_already_refunded") throw error;
          }
          // Stripe can accept a refund request and hand back a refund that has
          // already failed or been cancelled. That money is still with the
          // platform, so it is a failure, not something to report as returned.
          if (refund && (refund.status === "failed" || refund.status === "canceled")) {
            throw new Error(`Refund ${refund.id} for ${intent.id} came back ${refund.status}`);
          }
          result.refundedCents += refund ? refund.amount || 0 : intent.amount_received || 0;
          result.refunded = true;
        } else if (action === "cancel") {
          try {
            await stripe.paymentIntents.cancel(
              intent.id,
              { cancellation_reason: "requested_by_customer" },
              { idempotencyKey },
            );
          } catch (error: any) {
            const canceledAlready = error?.code === "payment_intent_unexpected_state"
              && (error?.payment_intent?.status === "canceled"
                || error?.raw?.payment_intent?.status === "canceled"
                || /status of canceled/i.test(String(error?.message || "")));
            if (!canceledAlready) throw error;
          }
          recordReleased(intent);
        }
      } catch (error: any) {
        const failure = await classifyFailure(intent, action, error);
        if (failure === null) {
          recordReleased(intent);
          result.completedIntentIds.push(intent.id);
          continue;
        }
        failures.push(failure);
        // Nothing has gone back yet, so stop: the caller can still put the
        // booking back exactly as it was — once it knows the group run has not
        // captured a hold this run never got to.
        if (!result.refunded && !result.released) {
          failures.push(...await rereadUntouchedHolds(ordered.slice(index + 1)));
          break;
        }
        continue;
      }

      result.completedIntentIds.push(intent.id);
    }

    if (failures.length > 0) {
      throw Object.assign(new Error(failures.map((failure) => `${failure.intentId}: ${failure.message}`).join("; ")), {
        returnedBeforeFailure: {
          ...result,
          completedIntentIds: [...result.completedIntentIds],
          failures,
        },
      });
    }

    return result;
  }

  /**
   * Everything a cancellation changes besides the booking and the money.
   *
   * By the time this runs the attendee's place is gone and their money is on
   * its way back, so no step here is allowed to turn that into an error for
   * them. Each one is independent and logs its own failure.
   */
  async function settleCancelledBooking(opts: {
    booking: Booking;
    experience: Experience | undefined;
    outcome: "cancelled" | "hold_released" | "refunded";
    amountReturned: number;
    currency: string;
    /** Money Stripe would not return, left for the team to hand back. */
    amountOutstanding?: number;
    /** A card hold that could not be released, said in the receipt too. */
    notice?: string | null;
  }): Promise<void> {
    const { booking, experience } = opts;

    // A sale that no longer exists earns its promoter nothing. A commission
    // already paid out is never reached here — the policy refuses those.
    if (booking.commissionStatus === "estimated" || booking.commissionStatus === "locked") {
      try {
        await updateCommissionStatus(booking.id, "voided");
      } catch (error: any) {
        console.error(`[Booking cancel] Could not void commission for ${booking.id}:`, error?.message || error);
      }
    }

    if (booking.discountLinkId) {
      try {
        await storage.releaseDiscountLinkRedemption(booking.discountLinkId, booking.ticketQuantity || 1);
      } catch (error: any) {
        console.error(`[Booking cancel] Could not release discount redemption for ${booking.id}:`, error?.message || error);
      }
    }

    // The payout row stores the gross it was last scheduled with, and the run
    // falls back to that stored figure when it finds no paid bookings — so a
    // cancelled sale would still be paid out. Recomputed the same way the
    // payment webhook schedules it. Only when this booking actually counted:
    // an event paid for upfront keeps its preset figure, and a free RSVP
    // leaving must not wipe it.
    if (PAYOUT_COUNTED_BOOKING_STATUSES.has(String(booking.status)) && sumBookingPayoutGrossCents([booking]) > 0) {
      try {
        const payout = await storage.getScheduledPayoutByExperience(booking.experienceId);
        if (payout?.status === "pending" && experience?.endDate && isExperiencePayoutEligible(experience)) {
          const grossCents = sumBookingPayoutGrossCents(await storage.getPaidBookings(booking.experienceId));
          await scheduleExperiencePayout(booking.experienceId, new Date(experience.endDate), grossCents);
        }
      } catch (error: any) {
        console.error(`[Booking cancel] Could not refresh payout gross for ${booking.experienceId}:`, error?.message || error);
      }
    }

    const amountLabel = formatCancellationAmount(opts.amountReturned, opts.currency);
    const amountOutstandingLabel = opts.amountOutstanding && opts.amountOutstanding > 0
      ? formatCancellationAmount(opts.amountOutstanding, opts.currency)
      : null;
    const eventName = experience?.title || "your event";
    void (async () => {
      const attendee = await storage.getUser(booking.userId);
      const results = await Promise.allSettled([
        attendee?.email
          ? notificationService.sendBookingCancelledEmail({
              to: attendee.email,
              firstName: attendee.firstName,
              eventName,
              outcome: opts.outcome,
              amountLabel,
              amountOutstandingLabel,
              notice: opts.notice ?? null,
              bookingId: booking.id,
            })
          : Promise.resolve(null),
        (async () => {
          if (!experience?.creatorId) return null;
          const organiser = await storage.getUser(experience.creatorId);
          if (!organiser?.email) return null;
          const attendeeName = attendee?.firstName
            ? `${attendee.firstName}${attendee.lastName ? ` ${attendee.lastName[0]}.` : ""}`
            : "An attendee";
          return notificationService.sendBookingCancelledOrganiserEmail({
            to: organiser.email,
            organiserFirstName: organiser.firstName,
            attendeeName,
            eventName,
            ticketQuantity: booking.ticketQuantity || 1,
            outcome: opts.outcome,
            amountLabel,
            bookingId: booking.id,
          });
        })(),
      ]);
      results.forEach((result) => {
        if (result.status === "rejected") {
          console.error(`[Booking cancel] Email for ${booking.id} failed:`, result.reason);
        }
      });
    })().catch((error: any) => {
      console.error(`[Booking cancel] Emails for ${booking.id} failed:`, error?.message || error);
    });

    // Anyone watching the event page sees the seat free up. The lifecycle comes
    // from the stored group state as well as the live count, so a group that
    // has already formed is never shown as forming again because one person
    // left.
    if (experience) {
      try {
        const progress = await storage.getMVGProgress(experience.id);
        const participants = await storage.getExperienceParticipantAvatars(experience.id);
        const groupFormed = experience.mvgStatus === "met";
        const minimum = progress.minimum_participants;
        broadcastMVGUpdate({
          trip_id: experience.id,
          seats_taken: progress.current_participants,
          funded_amount: parseFloat(experience.price || "0") * progress.current_participants,
          funded_percent: groupFormed || minimum <= 0
            ? 100
            : Math.min(100, Math.round((progress.current_participants / minimum) * 10000) / 100),
          participants,
          mvg_met: groupFormed,
          lifecycle_status: computeLifecycleStatus({
            status: experience.status || "",
            mvgStatus: experience.mvgStatus,
            requireMinimumParticipants: experience.requireMinimumParticipants,
            mvgMet: progress.mvg_met,
          }),
        });
      } catch (error: any) {
        console.error(`[Booking cancel] Could not broadcast seat update for ${experience.id}:`, error?.message || error);
      }
    }
  }

  /**
   * An attendee cancelling their own booking.
   *
   * The policy lives in shared/bookingCancellation.ts. Everything that is not
   * about money is checked from the database first. The money is then decided
   * from the live PaymentIntents, never from the stored booking status, which
   * does not reliably say what Stripe holds.
   *
   * Order matters. The booking is marked cancelled before any money moves, so
   * a double-click finds nothing left to cancel, the refund webhook has
   * nothing to flip, and the minimum-group capture run skips it. If Stripe
   * then refuses before anything has gone back, the booking is put back
   * exactly as it was and the attendee is told nothing changed — it is never
   * reported as refunded when it was not. The one exception is a hold the
   * group-success run captured while we were releasing it — found by reading
   * every hold again after any failed release, not only after Stripe objects
   * to its state: the group has formed, so the booking is kept as captured
   * and confirmed and the attendee is told their payment is now final.
   *
   * A booking whose balance the group run has put on hold is refused before
   * anything moves: the group formed and claimed it, even if the event row
   * and the booking status have not caught up.
   *
   * If Stripe refuses part-way, after some money has already gone back, the
   * cancellation stands and what the failed intent was holding decides the
   * answer. Money taken and not returned is a 502 partial_return saying
   * exactly what was returned and what is still owed. A card hold that would
   * not release is not money owed — it lapses on its own — so the answer is
   * the real outcome with a `notice` about the hold. An intent that held
   * nothing is only logged. A successful answer always carries `notice`,
   * null when there is nothing to add.
   */
  app.post("/api/bookings/:id/cancel", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const booking = await storage.getBooking(req.params.id);
      if (!booking) {
        return res.status(404).json({ message: "Booking not found" });
      }
      if (!userId || booking.userId !== userId) {
        return res.status(403).json({ message: "Not authorized" });
      }

      const refuse = (code: string, message: string) => res.status(409).json({ message, code });

      const experience = await storage.getExperience(booking.experienceId);
      const lockedEvents = await storage.getPayoutLockedExperienceIds([booking.experienceId]);
      const policyInput = {
        booking,
        experience,
        now: new Date(),
        payoutLocked: lockedEvents.has(booking.experienceId),
      };

      const gate = bookingCancellationGate(policyInput);
      if (gate) return refuse(gate, cancellationRefusalMessage(gate));

      const intentIds = Array.from(new Set(
        [booking.stripePaymentIntentId, booking.balancePaymentIntentId]
          .filter((id): id is string => isLiveStripeIntentId(id)),
      ));

      // Nothing on Stripe to ask: a free RSVP, a development sandbox payment,
      // or a charge with no PaymentIntent to return it through. The stored
      // fields are all there is, so the preview's answer is the answer.
      if (intentIds.length === 0) {
        const preview = assessBookingCancellation(policyInput);
        if (!preview.allowed) {
          const reason = preview.blockedReason || "paid_final";
          return refuse(reason, cancellationRefusalMessage(reason));
        }
      }

      const refundable = isCapturedPaymentRefundable(experience, booking);
      const plans: Array<{ intent: Stripe.PaymentIntent; action: IntentCancellationAction }> = [];
      try {
        for (const id of intentIds) {
          const intent = await stripe.paymentIntents.retrieve(id);
          // How it was captured matters as much as whether: a hold we captured
          // was captured because the group formed, so it is never refundable.
          plans.push({ intent, action: decideIntentCancellation(intent.status, refundable, intent.capture_method) });
        }
      } catch (error: any) {
        console.error(`[Booking cancel] Could not read payment for ${booking.id}:`, error?.message || error);
        return res.status(502).json({
          message: "We couldn't check your payment just now, so nothing has been changed. Please try again in a few minutes.",
        });
      }

      // A balance the group run put on hold means the group formed and took
      // this booking, whatever the rows say: the run does not stamp the
      // deposit, the deposit's late confirmation can rewrite `confirmed` as
      // `fully_paid`, and the event reads `pending` until the run has been
      // through every booking. Asked first and of the whole booking, so
      // neither the deposit nor the hold is handed back.
      const groupHold = plans.find((plan) => isGroupBalanceHold(booking, plan.intent));
      if (groupHold) {
        console.log(
          `[Booking cancel] Booking ${booking.id} was claimed by the group run (balance hold ${groupHold.intent.id}`
          + ` is ${groupHold.intent.status}) — refusing; the payment is final.`,
        );
        return refuse("paid_final", cancellationRefusalMessage("paid_final"));
      }

      if (plans.some((plan) => plan.action === "processing")) {
        return refuse("processing", PAYMENT_PROCESSING_MESSAGE);
      }
      if (plans.some((plan) => plan.action === "paid_final")) {
        return refuse("paid_final", cancellationRefusalMessage("paid_final"));
      }

      const previous = { status: booking.status, cancelledAt: booking.cancelledAt ?? null };
      const cancellation = await storage.cancelActiveBooking(booking.id, booking.experienceId, {
        refundPlanned: plans.some((plan) => plan.action === "refund"),
        holdReleasePlanned: plans.some((plan) => plan.action === "cancel" && plan.intent.status === "requires_capture"),
      });
      if (cancellation.refused !== null) {
        // Asked again under the lock, the answer changed: someone else got
        // here first (another tab, a double-click, the group failing at the
        // same moment), the group formed while Stripe was being asked so the
        // payment is now final, or the event was called off. Nothing moved.
        return refuse(cancellation.refused, cancellationRefusalMessage(cancellation.refused));
      }
      const cancelled = cancellation.booking;
      // Each attempt keys its Stripe calls by its own cancellation time, so a
      // retry after a failure is a fresh request rather than a replayed error.
      const attemptAt = cancelled.cancelledAt ? new Date(cancelled.cancelledAt).getTime() : Date.now();

      const currency = plans[0]?.intent.currency
        ? String(plans[0].intent.currency).toLowerCase()
        : cancellationCurrency(experience);

      let returned: Awaited<ReturnType<typeof returnCancelledBookingPayment>>;
      let failures: CancelReturnFailure[] = [];
      try {
        returned = await returnCancelledBookingPayment(booking.id, plans, attemptAt);
      } catch (error: any) {
        const partial = error?.returnedBeforeFailure;
        if (!partial || !(partial.refunded || partial.released)) {
          const stopFailures = (partial?.failures as CancelReturnFailure[] | undefined) ?? [];
          // A hold whose release failed and that Stripe would not show us
          // again may have been captured by the group run in the meantime.
          // Putting the booking back as it was is still the right answer for
          // the attendee — nothing we did moved any money — but if the run
          // did capture it, the booking now reads as forming with its money
          // taken, so a person has to look.
          for (const failure of stopFailures.filter((item) => item.rereadFailed)) {
            console.error(
              `[Booking cancel] CRITICAL: hold ${failure.intentId} on booking ${booking.id} could not be released`
              + ` (${failure.message}) and could not be read again, so whether the group run captured it is unknown.`
              + ` The booking is being kept as it was; check ${failure.intentId} on Stripe by hand.`,
            );
          }
          const capturedMeanwhile = stopFailures.find((failure) => failure.kind === "captured_meanwhile");
          if (capturedMeanwhile) {
            // The group-success run captured the hold between our read of it
            // and our release, and nothing else has moved. The run's own write
            // was refused because the booking read as cancelled at that
            // moment, so the booking is put back the way the run would have
            // left it. The group formed, so the payment is final.
            console.warn(
              `[Booking cancel] ${capturedMeanwhile.intentId} on booking ${booking.id} was captured by the group run`
              + ` while it was being released — keeping the booking as captured and confirmed.`,
            );
            try {
              const restored = await storage.restoreGroupCapturedBooking(booking.id);
              if (!restored) {
                console.error(
                  `[Booking cancel] CRITICAL: ${capturedMeanwhile.intentId} on booking ${booking.id} was captured by the group run,`
                  + ` but the booking is no longer in the cancelled state this request wrote, so it was not restored. Check it by hand.`,
                );
              }
            } catch (restoreError: any) {
              console.error(
                `[Booking cancel] CRITICAL: ${capturedMeanwhile.intentId} on booking ${booking.id} was captured by the group run,`
                + ` and restoring the booking as confirmed failed:`,
                restoreError?.message || restoreError,
              );
            }
            return refuse("paid_final", GROUP_CONFIRMED_DURING_CANCEL_MESSAGE);
          }

          console.error(
            `[Booking cancel] Stripe refused returning payment for ${booking.id} — restoring the booking:`,
            error?.message || error,
          );
          try {
            await storage.revertBookingCancellation(booking.id, previous);
          } catch (revertError: any) {
            console.error(
              `[Booking cancel] CRITICAL: booking ${booking.id} is cancelled but its payment was not returned, and restoring it failed:`,
              revertError?.message || revertError,
            );
          }
          return res.status(502).json({
            message: "We couldn't return your payment just now, so your booking has not been cancelled. Please try again in a few minutes.",
          });
        }

        // Some of the money has already gone back. Restoring the booking now
        // would leave a live place whose payment was partly returned, and the
        // refund webhook would then mark it refunded — closing the door on a
        // retry while the rest stayed with the platform. So the cancellation
        // stands, and what each failed intent was holding decides what the
        // attendee is told.
        returned = partial;
        failures = partial.failures || [];
      }

      // Money taken and not handed back — a refused refund, an intent whose
      // state could not be confirmed, or a hold the group run captured after
      // other money had already gone back. Someone has to return it.
      const owed = failures.filter((failure) => failure.kind === "outstanding" || failure.kind === "captured_meanwhile");
      // Holds that would not release. Never charged, they lapse on their own,
      // and every capture run skips a cancelled booking, so nothing is owed —
      // but the attendee will still see them on their statement for a while.
      const unreleasedHolds = failures.filter((failure) => failure.kind === "hold");
      const inert = failures.filter((failure) => failure.kind === "inert");
      const sumCents = (list: CancelReturnFailure[]) => list.reduce((sum, failure) => sum + failure.cents, 0);

      const outcome: "cancelled" | "hold_released" | "refunded" = returned.refunded
        ? "refunded"
        : returned.released ? "hold_released" : "cancelled";
      const amountReturned = (returned.refundedCents + returned.releasedCents) / 100;
      const amountOutstanding = sumCents(owed) / 100;
      const notice = unreleasedHolds.length > 0
        ? unreleasedHoldNotice(formatCancellationAmount(sumCents(unreleasedHolds) / 100, currency))
        : null;
      const returnedLabel = formatCancellationAmount(amountReturned, currency);

      if (owed.length > 0) {
        console.error(
          `[Booking cancel] CRITICAL: booking ${booking.id} is cancelled and ${returnedLabel} was returned`
          + ` (done: ${returned.completedIntentIds.join(", ") || "none"}), but ${formatCancellationAmount(amountOutstanding, currency)} was not —`
          + owed.map((failure) => ` ${failure.intentId} (${failure.kind === "captured_meanwhile"
            ? "captured by the group run while it was being released"
            : `${failure.action} failed: ${failure.message}`})`).join(";")
          + `. It is still with the platform and must be returned by hand.`,
        );
      }
      for (const failure of unreleasedHolds) {
        if (failure.rereadFailed) {
          // Read as still on hold only because Stripe would not show it to us
          // again; a group run that read the booking before it was cancelled
          // could have captured it in the meantime.
          console.error(
            `[Booking cancel] CRITICAL: booking ${booking.id} is cancelled, but the hold of`
            + ` ${formatCancellationAmount(failure.cents / 100, currency)} on ${failure.intentId} could not be released`
            + ` (${failure.message}) and could not be read again. Check ${failure.intentId} on Stripe by hand:`
            + ` if it was captured, the money must be returned.`,
          );
          continue;
        }
        console.warn(
          `[Booking cancel] Booking ${booking.id} is cancelled, but the hold of ${formatCancellationAmount(failure.cents / 100, currency)}`
          + ` on ${failure.intentId} could not be released: ${failure.message}. It lapses on its own within about 7 days,`
          + ` and no capture run touches a cancelled booking.`,
        );
      }
      for (const failure of inert) {
        console.warn(
          `[Booking cancel] Booking ${booking.id} is cancelled, but its unpaid PaymentIntent ${failure.intentId}`
          + ` could not be cancelled: ${failure.message}. It held no money.`,
        );
      }

      // Recorded as returned only when every intent that held money was
      // returned. A refusal or a stuck hold leaves the deposit status as it
      // was, so nothing reads this booking as settled while money or a hold
      // is still out.
      let finalBooking = cancelled;
      if ((returned.refunded || returned.released) && owed.length === 0 && unreleasedHolds.length === 0) {
        try {
          finalBooking = await storage.updateBooking(booking.id, { depositStatus: "refunded" });
        } catch (error: any) {
          console.error(`[Booking cancel] Could not record returned deposit on ${booking.id}:`, error?.message || error);
        }
      }

      await settleCancelledBooking({
        booking,
        experience,
        outcome,
        amountReturned,
        currency,
        ...(owed.length > 0 ? { amountOutstanding } : {}),
        notice,
      });

      if (owed.length > 0) {
        const outstandingLabel = formatCancellationAmount(amountOutstanding, currency);
        return res.status(502).json({
          code: "partial_return",
          message: `Your booking is cancelled and ${returnedLabel} has been returned, but we couldn't return the remaining ${outstandingLabel} automatically. It has been flagged to our team, who will return it to you.`,
          booking: finalBooking,
          outcome,
          amountReturned,
          amountOutstanding,
          currency,
          notice,
        });
      }

      res.json({ booking: finalBooking, outcome, amountReturned, currency, notice });
    } catch (error) {
      console.error("Error cancelling booking:", error);
      res.status(500).json({ message: "Failed to cancel booking" });
    }
  });

  /**
   * The participant's own ticket QR.
   *
   * The token has been written at booking since QR check-in was added, and the
   * door scanner has always known how to read it — but nothing ever showed it
   * to the person holding the ticket, so there was never anything to scan.
   *
   * It is a bearer credential: whoever holds it can be checked in and can
   * redeem the add-on. So it is returned for the buyer's own booking only, and
   * rendered as an image here rather than handed out as a raw string.
   */
  app.get("/api/bookings/:id/qr", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const booking = await storage.getBooking(req.params.id);
      if (!booking) return res.status(404).json({ message: "Booking not found" });
      if (booking.userId !== userId) {
        return res.status(403).json({ message: "Not authorized" });
      }
      if (!booking.qrToken) {
        // Bookings taken before QR check-in existed carry no token. Say so
        // plainly rather than rendering an unscannable square.
        return res.status(404).json({ message: "This booking has no check-in code" });
      }

      const { toDataURL } = await import("qrcode");
      const dataUrl = await toDataURL(booking.qrToken, {
        errorCorrectionLevel: "M",
        margin: 1,
        width: 320,
      });

      res.json({
        bookingId: booking.id,
        qrDataUrl: dataUrl,
        attendanceStatus: booking.attendanceStatus || "unknown",
        addonName: booking.addonName || null,
        addonQuantity: booking.addonQuantity || 0,
        addonRedeemedAt: booking.addonRedeemedAt || null,
      });
    } catch (error) {
      console.error("Error building booking QR:", error);
      res.status(500).json({ message: "Failed to build check-in code" });
    }
  });

  app.get("/api/bookings/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const bookingId = req.params.id;
      const booking = await storage.getBooking(bookingId);
      if (!booking) {
        return res.status(404).json({ message: "Booking not found" });
      }
      if (booking.userId !== userId) {
        return res.status(403).json({ message: "Not authorized" });
      }

      let enrichedBooking: any = { ...booking };

      if (!booking.ticketName && booking.experienceId) {
        const experience = await storage.getExperience(booking.experienceId);
        if (experience) {
          const ticketSkus = (experience.ticketSkus as any[]) || [];
          if (booking.ticketSkuId && ticketSkus.length > 0) {
            const matchedTicket = ticketSkus.find((t: any, i: number) => 
              (t.id || t.sourceRoomId || `ticket-${i}`) === booking.ticketSkuId
            );
            if (matchedTicket) {
              enrichedBooking.ticketName = matchedTicket.ticketName || matchedTicket.name || null;
            }
          }
        }
      }

      res.json(enrichedBooking);
    } catch (error: any) {
      console.error("Error fetching booking:", error);
      res.status(500).json({ message: "Failed to fetch booking" });
    }
  });

  /**
   * The payment link for a deposit trip's balance (29 Nov), sent when the
   * saved card could not be charged. The token is the credential, so it works
   * from the email without signing in. Opens a Stripe Checkout for exactly the
   * balance, reusing one that is still open (server/tripBalance.ts).
   */
  app.get("/api/trip-balance/pay/:token", async (req: any, res) => {
    try {
      const token = String(req.params.token || "");
      const [booking] = token.length >= 32
        ? await db.select().from(bookings).where(eq((bookings as any).balanceLinkToken, token))
        : [];
      const trip = booking ? await storage.getExperience(booking.experienceId) : undefined;
      const outcome = await openBalanceCheckout(
        booking as any,
        trip ? { id: trip.id, title: trip.title, currency: trip.currency, status: trip.status, startDate: trip.startDate } : undefined,
        tripBalanceContext(getPublicAppBaseUrl(req)),
      );
      if ("redirect" in outcome) return res.redirect(303, outcome.redirect);
      res.status(outcome.status).type("text/plain").send(outcome.message);
    } catch (error: any) {
      console.error("Error opening the balance payment link:", error?.message || error);
      res.status(500).type("text/plain").send("We could not open the payment page. Please try again in a minute.");
    }
  });

  app.post("/api/bookings/:id/pay-balance/create-intent", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const bookingId = req.params.id;
      
      const booking = await storage.getBooking(bookingId);
      if (!booking) {
        return res.status(404).json({ message: "Booking not found" });
      }
      if (booking.userId !== userId) {
        return res.status(403).json({ message: "Not authorized" });
      }

      // A cancelled booking has no place left to pay the rest of. Taking the
      // balance would charge someone for nothing and leave money no
      // booking accounts for. A refunded one is the same: the group failed or
      // the organiser handed the money back, and charging the balance on top
      // would take money for a place that is gone. A declined balance card is
      // different — it marks the booking `failed`, and paying again with
      // another card is exactly what that attendee should be able to do.
      if (isBookingCancelled(booking) || booking.status === "refunded") {
        return res.status(409).json({ message: "This booking is no longer active, so there is no balance to pay." });
      }

      if (booking.balancePaid) {
        return res.status(400).json({ message: "Balance has already been paid" });
      }
      // The saved card is being charged right now: paying here too would pay twice.
      if ((booking as any).balanceChargeStatus === "processing") {
        return res.status(409).json({ message: "Your card is being charged for this balance. Check again tomorrow." });
      }

      const balanceAmount = parseFloat(booking.balanceAmount?.toString() || "0");
      if (balanceAmount <= 0) {
        return res.status(400).json({ message: "No remaining balance to pay" });
      }
      
      if (!booking.isDepositOnly) {
        return res.status(400).json({ message: "This booking does not have a deposit-only payment" });
      }

      const experience = await storage.getExperience(booking.experienceId);
      const currency = (experience?.currency || "eur").toLowerCase();
      
      const paymentIntent = await stripe.paymentIntents.create({
        amount: Math.round(balanceAmount * 100),
        currency,
        metadata: {
          bookingId,
          experienceId: booking.experienceId,
          userId,
          paymentType: "balance_payment",
          originalDepositAmount: booking.depositAmount?.toString() || "0",
          balanceAmount: balanceAmount.toString(),
        },
      });
      
      await storage.updateBooking(bookingId, {
        balancePaymentIntentId: paymentIntent.id,
      } as any);
      
      res.json({ 
        clientSecret: paymentIntent.client_secret,
        amount: balanceAmount,
        currency: currency.toUpperCase(),
      });
    } catch (error: any) {
      console.error("Error creating balance payment intent:", error);
      res.status(500).json({ message: "Failed to create payment intent for balance" });
    }
  });

  app.post("/api/bookings/:id/pay-balance/confirm", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const bookingId = req.params.id;
      const { paymentIntentId } = req.body;
      
      if (!paymentIntentId) {
        return res.status(400).json({ message: "Payment intent ID is required" });
      }
      
      const booking = await storage.getBooking(bookingId);
      if (!booking) {
        return res.status(404).json({ message: "Booking not found" });
      }
      if (booking.userId !== userId) {
        return res.status(403).json({ message: "Not authorized" });
      }

      // Same rule as creating the intent: recording a balance against a
      // cancelled or refunded booking would revive it as fully paid. A
      // `failed` booking is let through, because by now the retried card has
      // been charged and refusing here would leave that money recorded
      // nowhere. Money that does land on a refunded booking is flagged by the
      // payment webhook, which refuses to revive it too.
      if (isBookingCancelled(booking) || booking.status === "refunded") {
        return res.status(409).json({ message: "This booking is no longer active, so there is no balance to pay." });
      }

      if (booking.balancePaid) {
        // The payment webhook can record this same payment first (29 Nov).
        if (booking.balancePaymentIntentId === paymentIntentId) {
          return res.json({ success: true, booking, message: "Balance payment completed successfully" });
        }
        return res.status(400).json({ message: "Balance has already been paid" });
      }

      if (!booking.isDepositOnly) {
        return res.status(400).json({ message: "This booking does not have an outstanding balance" });
      }
      
      const balanceAmount = parseFloat(booking.balanceAmount?.toString() || "0");
      if (balanceAmount <= 0) {
        return res.status(400).json({ message: "No remaining balance to pay" });
      }

      const experience = await storage.getExperience(booking.experienceId);
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }
      
      const expectedCurrency = (experience.currency || "eur").toLowerCase();

      const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
      
      if (paymentIntent.status !== "succeeded" && paymentIntent.status !== "requires_capture") {
        return res.status(400).json({ message: "Payment has not been completed" });
      }
      
      if (paymentIntent.metadata?.bookingId !== bookingId) {
        return res.status(400).json({ message: "Payment intent does not match this booking" });
      }
      
      const expectedAmountCents = Math.round(balanceAmount * 100);
      if (paymentIntent.amount !== expectedAmountCents) {
        return res.status(400).json({ message: "Payment amount does not match the remaining balance" });
      }
      
      if (paymentIntent.currency !== expectedCurrency) {
        return res.status(400).json({ message: "Payment currency does not match" });
      }
      
      const isMVGOrEscrow = experience.requireMinimumParticipants || experience.escrowEnabled;
      const newStatus = isMVGOrEscrow ? booking.status : "fully_paid";
      
      const totalPrice = parseFloat(booking.totalPrice?.toString() || "0");
      
      const updatedBooking = await storage.updateBooking(bookingId, {
        balancePaid: true,
        balanceAmount: "0.00",
        isDepositOnly: false,
        balancePaymentIntentId: paymentIntentId,
        amount: totalPrice.toString(),
        status: newStatus,
      } as any);
      
      console.log(`[Balance Payment] Booking ${bookingId} balance paid. Total: ${totalPrice}, Balance: ${balanceAmount}, Status: ${newStatus}`);
      
      res.json({ 
        success: true, 
        booking: updatedBooking,
        message: "Balance payment completed successfully"
      });
    } catch (error: any) {
      console.error("Error confirming balance payment:", error);
      res.status(500).json({ message: "Failed to confirm balance payment" });
    }
  });

  // Milestone 2 Step 1: Booking Creation + Deposit Authorization
  // Creates a booking and authorizes (but does NOT capture) a deposit via Stripe
  app.post("/api/bookings/authorize-deposit", isAuthenticated, async (req: any, res) => {
    const userId = req.user.claims.sub;
    const { experienceId, depositAmount, currency = "usd" } = req.body;

    console.log(`[BOOKING] authorize-deposit request:`, { userId, experienceId, depositAmount, currency });

    // Validation 1: Deposit amount must be > 0
    if (!depositAmount || typeof depositAmount !== 'number' || depositAmount <= 0) {
      return res.status(400).json({ 
        success: false, 
        message: "Deposit amount must be greater than 0" 
      });
    }

    // Validation 2: Experience must exist
    const experience = await storage.getExperience(experienceId);
    if (!experience) {
      return res.status(404).json({ 
        success: false, 
        message: "Experience not found" 
      });
    }

    if (Array.isArray(experience.ticketSkus) && experience.ticketSkus.length > 0) {
      return res.status(409).json({ message: "Please select a ticket on the event page to book this event.", code: "TICKET_SELECTION_REQUIRED" });
    }

    // Validation 3: Experience must be published
    if (experience.status !== "published" && experience.status !== "approved") {
      return res.status(400).json({ 
        success: false, 
        message: `Cannot book experience with status: ${experience.status}. Experience must be published.` 
      });
    }

    // Validation 4: Experience must not have finished. Deposits close earlier
    // than walk-up bookings do — see the deposit schedule below — but the hard
    // floor is the same one every other money path uses.
    if (bookingClosedMessage(experience)) {
      return res.status(409).json({
        success: false,
        message: bookingClosedMessage(experience),
      });
    }

    const depositSchedule = getDepositSchedule({
      experienceType: experience.experienceType,
      startDate: experience.startDate,
      endDate: experience.endDate,
      balanceDueDays: experience.balanceDueDays,
      depositAmount,
    });
    if (!depositSchedule.available) {
      return res.status(400).json({
        success: false,
        message: "Deposits are not available for this event. Please use full payment.",
        reason: depositSchedule.reason,
      });
    }

    // Validation 5: Spots must be available
    const currentBookings = await storage.getBookingsByExperience(experienceId);
    const activeBookings = currentBookings.filter(b => 
      !['cancelled', 'refunded', 'failed'].includes(b.status)
    );
    const spotsAvailable = experience.maxParticipants - activeBookings.length;
    
    if (spotsAvailable <= 0) {
      return res.status(400).json({ 
        success: false, 
        message: "No spots available for this experience" 
      });
    }

    // Validation 6: Check for duplicate booking (same user + experience)
    const existingBooking = await storage.getBookingByUserAndExperience(userId, experienceId);
    if (existingBooking) {
      return res.status(409).json({ 
        success: false, 
        message: "You already have an active booking for this experience",
        existingBookingId: existingBooking.id
      });
    }

    // Calculate full price and balance
    const fullPrice = parseFloat(experience.price || "0");
    const balanceAmount = Math.max(0, fullPrice - depositAmount);

    let booking: any = null;
    let paymentIntentId: string | null = null;

    try {
      // Step 1: Create booking record FIRST (before Stripe call)
      booking = await storage.createBooking({
        experienceId,
        userId,
        amount: depositAmount.toString(),
        totalPrice: fullPrice.toString(),
        isDepositOnly: true,
        depositAmount: depositAmount.toString(),
        balanceAmount: balanceAmount.toString(),
        balanceDueDate: null,
        balancePaid: false,
        status: "pending",
        depositStatus: "refundable",
        stripePaymentIntentId: null,
      });

      console.log(`[BOOKING] Created booking ${booking.id} for user ${userId}`);

      // Step 2: Create Stripe PaymentIntent with manual capture
      const paymentIntent = await stripe.paymentIntents.create({
        amount: Math.round(depositAmount * 100), // Convert to cents
        currency: currency.toLowerCase(),
        capture_method: "manual", // IMPORTANT: Authorize only, do not capture
        metadata: {
          booking_id: booking.id,
          experience_id: experienceId,
          user_id: userId,
          type: "deposit_authorization"
        },
        description: `Deposit for ${experience.title}`,
      });

      paymentIntentId = paymentIntent.id;
      console.log(`[BOOKING] Created PaymentIntent ${paymentIntentId} with capture_method=manual`);

      // Step 3: Update booking with Stripe PaymentIntent ID and set status to deposit_authorized
      await storage.updateBookingStatus(booking.id, "deposit_authorized");
      const [updatedBooking] = await db
        .update(bookings)
        .set({ stripePaymentIntentId: paymentIntentId })
        .where(eq(bookings.id, booking.id))
        .returning();

      console.log(`[BOOKING] Updated booking ${booking.id} with status=deposit_authorized`);

      return res.status(201).json({
        success: true,
        message: "Deposit authorized successfully. No funds have been captured.",
        booking: {
          id: updatedBooking.id,
          experienceId: updatedBooking.experienceId,
          userId: updatedBooking.userId,
          status: updatedBooking.status,
          depositAmount: updatedBooking.depositAmount,
          totalPrice: updatedBooking.totalPrice,
          balanceAmount: updatedBooking.balanceAmount,
          depositStatus: updatedBooking.depositStatus,
          stripePaymentIntentId: updatedBooking.stripePaymentIntentId,
          createdAt: updatedBooking.createdAt
        },
        paymentIntent: {
          id: paymentIntent.id,
          amount: paymentIntent.amount,
          currency: paymentIntent.currency,
          status: paymentIntent.status,
          capture_method: paymentIntent.capture_method
        }
      });

    } catch (error: any) {
      console.error(`[BOOKING] Error in authorize-deposit:`, error);

      // Rollback: If booking was created but Stripe failed, delete the booking
      if (booking?.id && !paymentIntentId) {
        try {
          await storage.deleteBooking(booking.id);
          console.log(`[BOOKING] Rolled back booking ${booking.id} due to Stripe failure`);
        } catch (rollbackError) {
          console.error(`[BOOKING] Failed to rollback booking ${booking.id}:`, rollbackError);
        }
      }

      // Determine error type for appropriate response
      if (error.type === 'StripeCardError' || error.type === 'StripeInvalidRequestError') {
        return res.status(400).json({
          success: false,
          message: `Payment authorization failed: ${error.message}`,
          error_type: error.type
        });
      }

      return res.status(500).json({
        success: false,
        message: "Failed to authorize deposit. Please try again.",
        error: error.message
      });
    }
  });

  // Admin routes
  
  // Get ALL experiences for admin (with status filtering in frontend)
  app.get("/api/admin/experiences", isAuthenticated, async (req: any, res) => {
    try {
      // Admin role check
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      
      const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
      const pageSize = Math.min(50, Math.max(5, Number.parseInt(String(req.query.pageSize || "10"), 10) || 10));
      const status = String(req.query.status || "all");
      const search = String(req.query.search || "").trim();
      const city = adminCityFrom(req.query);
      const filters: any[] = [];
      // Only the chosen city (66.24); the status counts follow it too.
      const cityFilter = city ? sql`lower(${experiences.city}) = lower(${city})` : undefined;
      if (cityFilter) filters.push(cityFilter);
      if (status === "pending") {
        filters.push(or(eq(experiences.status, "pending"), eq(experiences.status, "pending_approval")));
      } else if (status !== "all") {
        filters.push(eq(experiences.status, status as any));
      }
      if (search) {
        filters.push(or(
          ilike(experiences.title, `%${search}%`),
          ilike(experiences.description, `%${search}%`),
          ilike(experiences.location, `%${search}%`),
        ));
      }
      const where = filters.length ? and(...filters) : undefined;
      const [allExperiences, totalRows, statusRows] = await Promise.all([
        db.select().from(experiences).where(where).orderBy(desc(experiences.createdAt)).limit(pageSize).offset((page - 1) * pageSize),
        db.select({ count: sql<number>`count(*)::int` }).from(experiences).where(where),
        db.select({ status: experiences.status, count: sql<number>`count(*)::int` }).from(experiences).where(cityFilter).groupBy(experiences.status),
      ]);
      // Enrich with MVG progress from single source of truth
      const enrichedExperiences = await Promise.all(
        allExperiences.map(async (exp) => {
          const mvgProgress = await storage.getMVGProgress(exp.id);
          const mvgMet = mvgProgress.mvg_met;
          const resolvedMvgStatus = mvgMet ? 'met' : (exp.mvgStatus || 'pending');
          return {
            ...exp,
            currentParticipants: mvgProgress.current_participants,
            participantCount: mvgProgress.current_participants,
            mvgMet,
            mvgStatus: resolvedMvgStatus,
            lifecycleStatus: computeLifecycleStatus({ ...exp, mvgStatus: resolvedMvgStatus, mvgMet }),
          };
        })
      );
      const statusCounts = Object.fromEntries(statusRows.map((row) => [row.status || "unknown", Number(row.count)]));
      const total = Number(totalRows[0]?.count || 0);
      res.json({
        items: enrichedExperiences,
        pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
        stats: {
          total: Object.values(statusCounts).reduce((sum, value) => sum + Number(value), 0),
          published: statusCounts.published || 0,
          approved: statusCounts.approved || 0,
          pending: (statusCounts.pending || 0) + (statusCounts.pending_approval || 0),
        },
      });
    } catch (error) {
      console.error("Error fetching all experiences:", error);
      res.status(500).json({ message: "Failed to fetch experiences" });
    }
  });

  app.get("/api/admin/deal-ledger", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const ledger = onlyCity(await storage.getAdminDealLedger(), adminCityFrom(req.query), (entry: any) => entry.experience?.city);
      // A payout's fee and amounts come from the payout's own plan, so the
      // ledger and the Payments tab show the same numbers (66.10d / 66.11).
      // The fee used to be stored only once a payout had run, so a scheduled
      // one read "€0.00 platform fee".
      for (const entry of ledger as any[]) {
        if (entry.contractType !== "payout") continue;
        const row = await storage.getScheduledPayoutById(entry.id);
        if (!row) continue;
        const held = Object.keys((row.stripeTransferIds as Record<string, string> | null) || {}).some((key) => key.startsWith("held:"));
        if (row.status === "completed" && held) entry.status = "partly_paid";
        if (row.status === "pending" || row.status === "failed" || row.status === "processing") {
          try {
            const plan: any = await executeExperiencePayout(
              row.experienceId, row.id, row.totalGrossAmountCents ?? 0, row.additionalGrossAmountCents ?? 0, { dryRun: true },
            );
            entry.terms = {
              ...entry.terms,
              totalGross: plan.grossCents / 100,
              additionalGross: 0,
              platformFee: plan.platformFeeCents / 100,
              organiserShare: (plan.lines.find((line: any) => line.recipientType === "creator")?.amountCents ?? 0) / 100,
            };
          } catch {
            // Shown as stored; the Payments tab explains why it cannot be worked out.
          }
        }
      }
      res.json(ledger);
    } catch (error) {
      console.error("Error fetching admin deal ledger:", error);
      res.status(500).json({ message: "Failed to fetch deal ledger" });
    }
  });

  // Call an event off and refund every buyer (archiving only hides it).
  app.post("/api/admin/experiences/:id/cancel-and-refund", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const reason = String(req.body?.reason || "").trim().slice(0, 300) || "Cancelled by Great";
      const result = await cancelEventAndRefund(req.params.id, reason);
      if (!result.ok) return res.status(result.status).json({ message: result.message });
      res.json({
        ...result,
        message: result.failed.length
          ? `Cancelled. ${result.refunded} refunded, ${result.failed.length} could not be refunded yet and will be retried.`
          : `Cancelled. ${result.refunded} buyer(s) refunded and emailed.`,
      });
    } catch (error: any) {
      console.error("Error cancelling event:", error);
      res.status(500).json({ message: error?.message || "Failed to cancel the event" });
    }
  });

  app.patch("/api/admin/experiences/:id/archive", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const userId = req.user.claims.sub;
      const experience = await storage.archiveExperience(
        req.params.id,
        userId,
        req.body?.reason || "Archived by admin",
      );
      res.json(experience);
    } catch (error: any) {
      console.error("Error archiving experience as admin:", error);
      res.status(error?.message === "Experience not found" ? 404 : 500).json({
        message: error?.message || "Failed to archive experience",
      });
    }
  });
  
  /**
   * Admin-only: allow (or withdraw) the untracked manual agreement on one event.
   *
   * The manual deal settles off-platform, so the app records a percentage it can
   * never see, verify or collect. Left in the ordinary dropdown it became the
   * default rather than the exception — the same organiser reached for it twice
   * on separate venue deals. It is now granted here, per event, on request.
   *
   * Withdrawing it does not rewrite a deal already agreed: an event whose saved
   * model is the manual one keeps rendering its terms, it simply cannot be
   * re-selected or countered into.
   */
  app.patch("/api/admin/experiences/:id/platform-fees", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) return res.status(403).json({ message: "Admin access required" });
      const adminId = resolveCurrentUserId(req);
      if (!adminId) return res.status(401).json({ message: "Unauthorized" });
      const { ticketPlatformFeePct, addonPlatformFeePct } = req.body || {};
      const valid = (value: unknown) => typeof value === 'number' && Number.isFinite(value)
        && value >= 0 && value <= 100 && Math.abs(value * 100 - Math.round(value * 100)) < 0.00001;
      if (!valid(ticketPlatformFeePct) || !valid(addonPlatformFeePct)) {
        return res.status(400).json({ message: "Enter both fees as percentages from 0 to 100, with at most two decimals." });
      }
      const event = await storage.getExperience(req.params.id);
      if (!event) return res.status(404).json({ message: "Event not found" });
      const sharesRevenue = ['revenue_share', 'commitment_plus_revenue_share'].includes(event.venueCompensationModel || '');
      const venuePct = sharesRevenue ? Number(event.venueRevenueSharePct || 0) : 0;
      if (venuePct + Math.max(ticketPlatformFeePct, addonPlatformFeePct) > 100) {
        return res.status(400).json({ message: `The venue already receives ${venuePct}%. Each platform fee must leave enough to honor that share.` });
      }
      const updated = await storage.setEventPlatformFees(event.id, ticketPlatformFeePct, addonPlatformFeePct, adminId);
      res.json({ id: updated!.id, ...eventFeeRates(updated!) });
    } catch (error) {
      console.error('Unable to update event platform fees:', error);
      res.status(500).json({ message: 'Unable to save platform fees' });
    }
  });

  app.patch("/api/admin/experiences/:id/manual-deal", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      if (typeof req.body?.unlocked !== "boolean") {
        return res.status(400).json({ message: "unlocked must be true or false" });
      }

      const experience = await storage.setManualDealUnlock(req.params.id, req.body.unlocked);
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }

      // Rare and deliberate, so it belongs in the log next to the [MANUAL-DEAL]
      // lines that record events actually choosing it.
      console.warn(
        `[MANUAL-DEAL] Untracked deal ${req.body.unlocked ? "unlocked" : "locked"}`
        + ` for event ${experience.id} (${experience.title || "untitled"})`
        + ` by admin ${req.user?.claims?.sub || "unknown"}`,
      );

      res.json({
        id: experience.id,
        manualDealUnlocked: experience.manualDealUnlocked === true,
      });
    } catch (error: any) {
      console.error("Error updating manual deal unlock:", error);
      res.status(500).json({ message: "Failed to update manual deal availability" });
    }
  });

  app.get("/api/admin/experiences/pending", isAuthenticated, async (req: any, res) => {
    try {
      // TODO: Add admin role check
      const pendingExperiences = await storage.getPendingExperiences();
      // Enrich with MVG progress from single source of truth
      const enrichedExperiences = await Promise.all(
        pendingExperiences.map(async (exp) => {
          const mvgProgress = await storage.getMVGProgress(exp.id);
          const mvgMet = mvgProgress.mvg_met;
          const resolvedMvgStatus = mvgMet ? 'met' : (exp.mvgStatus || 'pending');
          return {
            ...exp,
            currentParticipants: mvgProgress.current_participants,
            participantCount: mvgProgress.current_participants,
            mvgMet,
            mvgStatus: resolvedMvgStatus,
            lifecycleStatus: computeLifecycleStatus({ ...exp, mvgStatus: resolvedMvgStatus, mvgMet }),
          };
        })
      );
      res.json(enrichedExperiences);
    } catch (error) {
      console.error("Error fetching pending experiences:", error);
      res.status(500).json({ message: "Failed to fetch pending experiences" });
    }
  });

  app.post("/api/admin/experiences/:id/approve", isAuthenticated, async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      if (!isAdmin) {
        return res.status(403).json({ message: "Admin access required" });
      }

      const { reviewNotes } = req.body;
      const experience = await approveExperienceForPublication(req.params.id, userId, reviewNotes);
      res.json(experience);
    } catch (error) {
      console.error("Error approving experience:", error);
      res.status(500).json({ message: "Failed to approve experience" });
    }
  });

  app.post("/api/admin/experiences/:id/reject", isAuthenticated, async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      if (!isAdmin) {
        return res.status(403).json({ message: "Admin access required" });
      }

      const { reviewNotes } = req.body;
      const experience = await storage.rejectExperience(req.params.id, userId, reviewNotes);
      res.json(experience);
    } catch (error) {
      console.error("Error rejecting experience:", error);
      res.status(500).json({ message: "Failed to reject experience" });
    }
  });

  // ========================================================================
  // TRIPS ENDPOINTS (Aliases for experiences - cleaner API naming)
  // ========================================================================

  // POST /api/trips - Create a new trip draft
  app.post("/api/trips", isAuthenticated, async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user.claims.sub;
      
      // Normalize date fields before saving
      const parsedBody = { ...req.body };
      
      // A trip's start and end are calendar days, not moments, so they are
      // anchored to the day whatever timezone the browser sent them from.
      // Without this a creator east of UTC stored the day before, and the
      // venue's calendar held the wrong date.
      if (parsedBody.startDate) parsedBody.startDate = toCalendarDate(parsedBody.startDate);
      if (parsedBody.endDate) parsedBody.endDate = toCalendarDate(parsedBody.endDate);
      // Repeat (30 Nov, board BuildDate).
      if (parsedBody.repeat !== undefined) parsedBody.repeat = isEventRepeat(parsedBody.repeat) ? parsedBody.repeat : null;
      if (parsedBody.repeatUntil !== undefined) {
        const until = parsedBody.repeatUntil ? new Date(parsedBody.repeatUntil) : null;
        parsedBody.repeatUntil = until && !isNaN(until.getTime()) ? until : null;
      }
      if (parsedBody.mvgDeadline) {
        const date = new Date(parsedBody.mvgDeadline);
        parsedBody.mvgDeadline = !isNaN(date.getTime()) ? date : null;
      }
      
      const draftData = applyMarketplaceEconomics({ ...parsedBody, creatorId: userId });
      const draft = await storage.createExperienceDraft(draftData);
      res.json(draft);
    } catch (error) {
      console.error("Error creating trip draft:", error);
      res.status(500).json({ message: "Failed to create trip draft" });
    }
  });

  // PUT /api/trips/:id - Update a trip draft
  app.put("/api/trips/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user.claims.sub;
      const { id } = req.params;
      
      // Normalize date fields before saving
      const updateData = { ...req.body };
      
      // Convert date strings to valid Date objects or null if invalid
        if (updateData.startDate) updateData.startDate = toCalendarDate(updateData.startDate);
      if (updateData.endDate) {
        const date = new Date(updateData.endDate);
        updateData.endDate = !isNaN(date.getTime()) ? date : null;
      }
      if (updateData.mvgDeadline) {
        const date = new Date(updateData.mvgDeadline);
        updateData.mvgDeadline = !isNaN(date.getTime()) ? date : null;
      }
      
      const draft = await storage.updateExperienceDraft(id, updateData, userId);
      res.json(draft);
    } catch (error) {
      console.error("Error updating trip draft:", error);
      res.status(500).json({ message: "Failed to update trip draft" });
    }
  });

  // POST /api/trips/:id/submit - Submit trip for admin review
  app.post("/api/trips/:id/submit", isAuthenticated, async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user.claims.sub;
      const draftId = req.params.id;
      
      // Verify draft exists and belongs to user
      const existingDraft = await storage.getExperienceDraft(draftId, userId);
      if (!existingDraft) {
        return res.status(404).json({ 
          success: false,
          message: "Trip draft not found" 
        });
      }
      // A trip always has a price, so it is a paid event: hosts only.
      const tripOwner = await storage.getUser(userId);
      if (!canHostEvents({ role: tripOwner?.role, isAdmin: await checkIsAdmin(req) })) {
        return res.status(403).json({ success: false, message: PAID_EVENT_HOSTS_ONLY_MESSAGE, code: "paid_event_hosts_only" });
      }
      
      // Basic validation for submission
      const errors: string[] = [];
      
      if (!existingDraft.title || existingDraft.title.trim() === '') {
        errors.push("Title is required");
      }
      if (!existingDraft.description || existingDraft.description.trim() === '') {
        errors.push("Description is required");
      }
      if (!existingDraft.startDate) {
        errors.push("Start date is required");
      }
      if (!existingDraft.location || existingDraft.location.trim() === '') {
        errors.push("Location is required");
      }
      if (!existingDraft.price || parseFloat(existingDraft.price) <= 0) {
        errors.push("Valid price is required");
      }
      
      if (errors.length > 0) {
        return res.status(400).json({
          success: false,
          message: "Validation failed",
          errors
        });
      }
      
      // Convert draft to experience with pending_approval status
      const experienceData = applyMarketplaceEconomics({
        ...existingDraft,
        creatorId: userId,
        status: "pending_approval" as any,
        submittedAt: new Date()
      });
      
      // Create the experience from the draft
      const experience = await storage.createExperience(experienceData as any);
      logUntrackedVenueDeal(experience, (experienceData as any).venueCompensationModel);
      await syncBuilderParticipantRoles(experience);
      await syncPartnersForExperience(experience, experience.creatorId || userId);
      notifyCreatorEventSubmittedForReview(experience).catch((error) => {
        console.error("Failed to send event submitted email:", error);
      });

      if ((existingDraft as any).selectedVenueId) {
        await storage.upsertVenueContract(buildVenueContractObject(
          experienceData,
          experience.id,
          (existingDraft as any).selectedVenueId,
          userId
        ));
        notifyVenueOfNewOffer(experience.id).catch((error) =>
          console.error("Venue offer notice failed:", error?.message || error));
      }
      
      await storage.linkCollabIdeasToExperience(draftId, experience.id).catch((error) =>
        console.error("Published, but the Collab posting was not linked:", error));
      // Delete the draft
      await storage.deleteExperienceDraft(draftId, userId);
      
      res.json({
        success: true,
        message: "Trip submitted for review",
        experience
      });
    } catch (error) {
      console.error("Error submitting trip:", error);
      res.status(500).json({ 
        success: false,
        message: "Failed to submit trip", 
        error: error instanceof Error ? error.message : "Unknown error" 
      });
    }
  });

  // POST /api/trips/:id/deposit - Create a deposit/reservation for a trip with auto-MVG confirmation
  app.post("/api/trips/:id/deposit", isAuthenticated, async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user.claims.sub;
      const { id: experienceId } = req.params;
      const { amount, payment_method_nonce } = req.body;

      // Validate request body
      if (!amount || typeof amount !== 'number' || amount <= 0) {
        return res.status(400).json({
          success: false,
          message: "Valid deposit amount is required"
        });
      }

      const depositExperience = await storage.getExperience(experienceId);
      if (!depositExperience) {
        return res.status(404).json({
          success: false,
          message: "Experience not found",
        });
      }
      if (Array.isArray(depositExperience.ticketSkus) && depositExperience.ticketSkus.length > 0) {
        return res.status(409).json({ message: "Please select a ticket on the event page to book this event.", code: "TICKET_SELECTION_REQUIRED" });
      }

      const depositSchedule = getDepositSchedule({
        experienceType: depositExperience.experienceType,
        startDate: depositExperience.startDate,
        endDate: depositExperience.endDate,
        balanceDueDays: depositExperience.balanceDueDays,
        depositAmount: amount,
      });
      if (!depositSchedule.available) {
        return res.status(400).json({
          success: false,
          message: "Deposits are not available for this event. Please use full payment.",
          reason: depositSchedule.reason,
        });
      }

      let paymentIntentId: string | undefined;
      let sandboxMode = false;

      // Handle sandbox testing or real Stripe payment
      if (payment_method_nonce === 'sandbox_test') {
        // Sandbox mode for testing
        const sandboxResult = await paymentService.createSandboxCharge({
          userId,
          experienceId,
          amount,
          paymentMethodNonce: payment_method_nonce
        });
        paymentIntentId = sandboxResult.paymentIntentId;
        sandboxMode = true;
      } else {
        // Real Stripe payment - create payment intent
        const paymentResult = await paymentService.createDepositIntent({
          userId,
          experienceId,
          amount
        });
        paymentIntentId = paymentResult.paymentIntentId;
      }
      
      // Create the deposit booking
      const booking = await storage.createDeposit(
        experienceId,
        userId,
        amount,
        paymentIntentId
      );

      // Get the updated experience to calculate funded amounts
      const experience = await storage.getExperience(experienceId);
      
      if (!experience) {
        return res.status(404).json({
          success: false,
          message: "Experience not found"
        });
      }

      // Calculate funded metrics (include both confirmed and pending)
      const allBookings = await storage.getBookingsByExperience(experienceId);
      
      const confirmedAmount = allBookings
        .filter(b => b.status === "confirmed" && !b.testPayment)
        .reduce((sum, b) => sum + Number(b.amount), 0);
      
      const pendingAmount = allBookings
        .filter(b => b.status === "pending" && !b.testPayment)
        .reduce((sum, b) => sum + Number(b.amount), 0);
      
      const totalFundedAmount = confirmedAmount + pendingAmount;
      
      // Test bookings do not count towards the minimum (Tim, 29 Nov).
      const confirmedSeats = allBookings.filter(b => b.status === "confirmed" && !b.testPayment).length;
      const pendingSeats = allBookings.filter(b => b.status === "pending" && !b.testPayment).length;
      const totalSeats = confirmedSeats + pendingSeats;
      
      const minimumParticipants = experience.minimumParticipants || 0;
      const price = Number(experience.price);
      const mvgTargetAmount = price * minimumParticipants;
      const fundedPercent = mvgTargetAmount > 0 ? (totalFundedAmount / mvgTargetAmount) * 100 : 0;
      const remainingToMvg = Math.max(0, mvgTargetAmount - totalFundedAmount);

      // Check if MVG is now met and auto-confirm
      let mvgConfirmed = false;
      let mvgMessage = "Deposit created successfully";
      let notificationExperience = {
        ...experience,
        currentParticipants: totalSeats,
      };
      
      if (
        sandboxMode
        && experience.requireMinimumParticipants
        && experience.mvgStatus !== "met"
        && totalSeats >= minimumParticipants
      ) {
        try {
          console.log(`[MVG Auto-Confirm] Minimum participants reached for ${experienceId}. Auto-confirming...`);
          const mvgResult = await storage.processMVGSuccess(experienceId);
          await lockCommissionsForExperience(experienceId);
          mvgConfirmed = true;
          mvgMessage = "Community Confirmed! The minimum group size has been reached!";
          notificationExperience = {
            ...mvgResult.experience,
            currentParticipants: totalSeats,
            mvgStatus: "met",
          };
          
          // Send MVG confirmed notifications to all participants
          const mvgBookings = allBookings.filter(countsTowardsGroup);
          await notificationService.sendMVGConfirmedNotification(notificationExperience, mvgBookings);
          console.log(`[MVG Auto-Confirm] Trip ${experienceId} confirmed - notifications sent to ${mvgBookings.length} participants`);
        } catch (mvgError) {
          console.error(`[MVG Auto-Confirm] Error processing MVG success for ${experienceId}:`, mvgError);
        }
      }

      // Real Stripe deposits are only announced after the authorization webhook.
      if (sandboxMode) {
        await sendBookingNotificationsAfterPayment(booking.id, {
          sendParticipant: !mvgConfirmed,
        });
      }

      const mvgStatus = {
        funded_amount: totalFundedAmount,
        funded_amount_confirmed: confirmedAmount,
        funded_amount_pending: pendingAmount,
        funded_percent: Math.round(fundedPercent * 100) / 100,
        remaining_to_mvg: remainingToMvg,
        seats_taken: totalSeats,
        seats_confirmed: confirmedSeats,
        seats_pending: pendingSeats,
        seats_total: experience.maxParticipants,
        mvg_confirmed: mvgConfirmed
      };

      // Broadcast real-time MVG update via WebSocket (includes lifecycle flip when MVG is met)
      const participants = await storage.getExperienceParticipantAvatars(experienceId);
      broadcastMVGUpdate({
        trip_id: experienceId,
        seats_taken: totalSeats,
        funded_amount: totalFundedAmount,
        funded_percent: Math.round(fundedPercent * 100) / 100,
        participants,
        mvg_met: mvgConfirmed,
        lifecycle_status: mvgConfirmed ? 'confirmed' : 'forming',
      });

      res.json({
        success: true,
        message: mvgMessage,
        booking,
        mvg_status: mvgStatus,
        payment_intent_id: paymentIntentId,
        sandbox_mode: sandboxMode
      });
    } catch (error) {
      console.error("Error creating deposit:", error);
      res.status(500).json({
        success: false,
        message: error instanceof Error ? error.message : "Failed to create deposit"
      });
    }
  });

  // POST /api/trips/:id/mvg/check-success - Check and process MVG success
  // QA-ONLY: Force MVG success for testing. Broadcasts WebSocket update so all browsers flip to CONFIRMED.
  app.post("/api/trips/:id/mvg/check-success", isAuthenticated, async (req: any, res) => {
    try {
      const { id: experienceId } = req.params;
      
      const result = await storage.processMVGSuccess(experienceId);
      await lockCommissionsForExperience(experienceId);

      // Broadcast lifecycle flip via WebSocket so all open browsers update immediately
      const mvgParticipants = await storage.getExperienceParticipantAvatars(experienceId);
      const mvgProgressData = await storage.getMVGProgress(experienceId);
      broadcastMVGUpdate({
        trip_id: experienceId,
        seats_taken: mvgProgressData.current_participants,
        funded_amount: 0,
        funded_percent: 100,
        participants: mvgParticipants,
        mvg_met: true,
        lifecycle_status: 'confirmed',
      });
      
      res.json({
        success: true,
        message: `MVG met! ${result.confirmedBookings} deposits confirmed`,
        experience: result.experience,
        confirmed_bookings: result.confirmedBookings
      });
    } catch (error) {
      console.error("Error processing MVG success:", error);
      res.status(400).json({
        success: false,
        message: error instanceof Error ? error.message : "Failed to process MVG success"
      });
    }
  });

  // POST /api/trips/:id/mvg/check-failure - Check and process MVG failure
  app.post("/api/trips/:id/mvg/check-failure", isAuthenticated, async (req: any, res) => {
    try {
      const { id: experienceId } = req.params;
      
      const result = await storage.processMVGFailure(experienceId);
      await voidCommissionsForExperience(experienceId);
      
      res.json({
        success: true,
        message: `MVG failed. ${result.refundedBookings} deposits refunded`,
        experience: result.experience,
        refunded_bookings: result.refundedBookings
      });
    } catch (error) {
      console.error("Error processing MVG failure:", error);
      res.status(500).json({
        success: false,
        message: error instanceof Error ? error.message : "Failed to process MVG failure"
      });
    }
  });

  // ========================================================================
  // PAYMENT ENDPOINTS (Stripe integration for deposits, capture, refunds)
  // ========================================================================

  // POST /api/payments/create-intent - Create payment intent for deposit
  app.post("/api/payments/create-intent", isAuthenticated, async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user.claims.sub;
      const { experienceId, amount, paymentMethodNonce } = req.body;

      if (!experienceId || typeof experienceId !== 'string') {
        return res.status(400).json({
          success: false,
          message: "Valid experienceId is required"
        });
      }

      if (!amount || typeof amount !== 'number' || amount <= 0 || !Number.isFinite(amount)) {
        return res.status(400).json({
          success: false,
          message: "Valid positive amount is required"
        });
      }

      if (paymentMethodNonce === 'sandbox_test') {
        const result = await paymentService.createSandboxCharge({
          userId,
          experienceId,
          amount,
          paymentMethodNonce
        });

        return res.json({
          success: true,
          paymentIntentId: result.paymentIntentId,
          clientSecret: null,
          sandboxMode: true
        });
      }

      const result = await paymentService.createDepositIntent({
        userId,
        experienceId,
        amount
      });

      res.json({
        success: true,
        clientSecret: result.clientSecret,
        paymentIntentId: result.paymentIntentId,
        amount: result.amount,
        sandboxMode: false
      });
    } catch (error: any) {
      console.error("Error creating payment intent:", error);
      res.status(500).json({
        success: false,
        message: error.message || "Failed to create payment intent"
      });
    }
  });

  // POST /api/payments/capture - Capture payment when MVG met (admin only)
  app.post("/api/payments/capture", isAuthenticated, async (req: any, res) => {
    try {
      const isAdmin = await checkIsAdmin(req);
      
      if (!isAdmin) {
        return res.status(403).json({
          success: false,
          message: "Admin access required"
        });
      }

      const { paymentIntentId, bookingId, experienceId } = req.body;

      if (!paymentIntentId || typeof paymentIntentId !== 'string') {
        return res.status(400).json({
          success: false,
          message: "Valid paymentIntentId is required"
        });
      }

      if (paymentIntentId.startsWith('pi_sandbox_')) {
        return res.json({
          success: true,
          paymentIntentId,
          amount: 0,
          status: 'succeeded',
          captured: true,
          sandboxMode: true,
          message: "Sandbox payment auto-captured"
        });
      }

      const result = await paymentService.capturePayment({
        paymentIntentId,
        bookingId,
        experienceId
      });

      res.json({
        success: true,
        ...result,
        sandboxMode: false
      });
    } catch (error: any) {
      console.error("Error capturing payment:", error);
      res.status(500).json({
        success: false,
        message: error.message || "Failed to capture payment"
      });
    }
  });

  // POST /api/payments/refund - Refund payment when MVG failed (admin only)
  app.post("/api/payments/refund", isAuthenticated, async (req: any, res) => {
    try {
      const isAdmin = await checkIsAdmin(req);
      
      if (!isAdmin) {
        return res.status(403).json({
          success: false,
          message: "Admin access required"
        });
      }

      const { paymentIntentId, bookingId, experienceId, amount, reason } = req.body;

      if (!paymentIntentId || typeof paymentIntentId !== 'string') {
        return res.status(400).json({
          success: false,
          message: "Valid paymentIntentId is required"
        });
      }

      if (paymentIntentId.startsWith('pi_sandbox_')) {
        return res.json({
          success: true,
          refundId: `re_sandbox_${Date.now()}`,
          paymentIntentId,
          amount: amount || 0,
          status: 'succeeded',
          reason: reason || 'mvg_failed',
          sandboxMode: true,
          message: "Sandbox payment auto-refunded"
        });
      }

      const result = await paymentService.refundPayment({
        paymentIntentId,
        bookingId,
        experienceId,
        amount,
        reason
      });

      res.json({
        success: true,
        ...result,
        sandboxMode: false
      });
    } catch (error: any) {
      console.error("Error refunding payment:", error);
      res.status(500).json({
        success: false,
        message: error.message || "Failed to refund payment"
      });
    }
  });

  // GET /api/payments/logs - Get payment logs for debugging (dev/admin only)
  app.get("/api/payments/logs", isAuthenticated, async (req: any, res) => {
    try {
      const isDev = process.env.NODE_ENV === 'development';
      const isAdmin = await checkIsAdmin(req);
      
      if (!isDev && !isAdmin) {
        return res.status(403).json({
          success: false,
          message: "Development or admin access required"
        });
      }

      const logs = paymentService.getPaymentLogs();
      
      res.json({
        success: true,
        logs,
        count: logs.length
      });
    } catch (error: any) {
      console.error("Error fetching payment logs:", error);
      res.status(500).json({
        success: false,
        message: "Failed to fetch payment logs"
      });
    }
  });

  // GET /api/admin/trips - List pending trips for admin review
  app.get("/api/admin/trips", isAuthenticated, async (req: any, res) => {
    try {
      const isAdmin = await checkIsAdmin(req);
      
      if (!isAdmin) {
        return res.status(403).json({ message: "Admin access required" });
      }

      const pendingExperiences = await storage.getPendingExperiences();
      res.json(pendingExperiences);
    } catch (error) {
      console.error("Error fetching pending trips:", error);
      res.status(500).json({ message: "Failed to fetch pending trips" });
    }
  });

  // POST /api/admin/trips/:id/approve - Approve a trip
  app.post("/api/admin/trips/:id/approve", isAuthenticated, async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      if (!isAdmin) {
        return res.status(403).json({ message: "Admin access required" });
      }

      const { reviewNotes } = req.body;
      const experience = await approveExperienceForPublication(req.params.id, userId, reviewNotes);
      res.json(experience);
    } catch (error) {
      console.error("Error approving trip:", error);
      res.status(500).json({ message: "Failed to approve trip" });
    }
  });

  // Legacy signed-URL endpoint — redirects callers to the direct upload endpoint.
  // All uploads now go through POST /api/uploads/images which uses Supabase Storage.
  app.post("/api/objects/upload", isAuthenticated, async (_req, res) => {
    try {
      res.status(410).json({
        error: "This endpoint is deprecated. Use POST /api/uploads/images with multipart/form-data instead.",
      });
    } catch (error) {
      console.error("Error:", error);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  app.put("/api/objects", isAuthenticated, async (req: any, res) => {
    if (!req.body.imageUrl) {
      return res.status(400).json({ error: "imageUrl is required" });
    }

    const userId = req.user?.claims?.sub;

    try {
      const objectStorageService = new ObjectStorageService();
      const objectPath = await objectStorageService.trySetObjectEntityAclPolicy(
        req.body.imageUrl,
        {
          owner: userId,
          visibility: "public",
        },
      );

      res.status(200).json({
        objectPath: objectPath,
      });
    } catch (error) {
      console.error("Error setting image policy:", error);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  // Direct image upload endpoint
  app.post("/api/uploads/images", isAuthenticated, upload.single('image'), async (req: any, res) => {
    try {
      // Check if file was uploaded
      if (!req.file) {
        return res.status(400).json({ error: "No file uploaded" });
      }

      const userId = req.user.claims.sub;

      const file = req.file;

      // Magic-byte validation — only allow real images
      const detectedType = await fileTypeFromBuffer(file.buffer);
      const allowedMimes = ['image/jpeg', 'image/png', 'image/webp'];

      if (!detectedType || !allowedMimes.includes(detectedType.mime)) {
        return res.status(400).json({
          error: "Invalid file type. Only JPEG, PNG, or WebP images are allowed.",
        });
      }

      if (file.mimetype !== detectedType.mime) {
        return res.status(400).json({
          error: "File type mismatch. Declared MIME type does not match file content.",
        });
      }

      if (file.size > 10 * 1024 * 1024) {
        return res.status(413).json({ error: "File too large. Maximum size is 10MB." });
      }

      // Upload to Supabase Storage
      const publicUrl = await uploadImageToSupabase(file.buffer, detectedType.mime, userId);

      res.status(200).json({
        url: publicUrl,
        contentType: detectedType.mime,
        size: file.size,
        message: "Image uploaded successfully",
      });

    } catch (error) {
      console.error("Error uploading image:", error);
      
      // Enhanced multer error handling with proper status codes
      if (error instanceof multer.MulterError) {
        switch (error.code) {
          case 'LIMIT_FILE_SIZE':
            return res.status(413).json({ error: "File too large. Maximum size is 10MB." });
          case 'LIMIT_UNEXPECTED_FILE':
            return res.status(400).json({ error: "Unexpected file field. Expected 'image' field." });
          case 'LIMIT_FILE_COUNT':
            return res.status(400).json({ error: "Too many files. Only one file allowed." });
          default:
            return res.status(400).json({ error: error.message || "File upload error" });
        }
      }
      
      // Handle other specific errors with appropriate status codes
      if (error instanceof Error) {
        if (error.message.includes('Upload failed with status')) {
          return res.status(502).json({ 
            error: "Failed to upload to storage service", 
            details: error.message 
          });
        }
        if (error.message.includes('not authenticated')) {
          return res.status(401).json({ error: error.message });
        }
      }
      
      res.status(500).json({ error: "Failed to upload image" });
    }
  });

  // Document upload endpoint (PDFs) — Supabase Storage
  const documentUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
      const allowed = [
        'application/pdf',
        'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ];
      if (allowed.includes(file.mimetype)) cb(null, true);
      else cb(new Error('Only PDF or Word documents are allowed'));
    },
  });

  app.post("/api/uploads/documents", isAuthenticated, documentUpload.single('file'), async (req: any, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: "No file uploaded" });

      const userId = req.user.claims.sub;
      const publicUrl = await uploadDocumentToSupabase(req.file.buffer, req.file.mimetype, userId);

      res.status(200).json({ url: publicUrl, message: "Document uploaded successfully" });
    } catch (error) {
      console.error("Error uploading document:", error);
      res.status(500).json({ error: "Failed to upload document" });
    }
  });

  // Stripe payment routes
  app.post("/api/create-payment-intent", async (req: any, res) => {
    try {
      // userPrice: buyer-entered amount for PWYW tickets (optional)
      // addonQuantity: how many Combi-Ticket add-ons the buyer opted into (optional)
      const { amount, experienceId, ticketSkuId, paymentMode, userPrice, addonQuantity } = req.body;
      // Stamped onto the PaymentIntent so the booking can be rebuilt from the
      // payment alone if the browser never makes it back from a redirect-based
      // payment method (iDEAL, Bancontact, full-page 3DS).
      const buyerUserId: string | undefined = req.user?.claims?.sub;
      const { promoterId: attributionPromoterId, referralCode: attributionReferralCode, shareToken: attributionShareToken } = req.body || {};
      const ticketQuantity = parseRequestedTicketQuantity(
        req.body.ticketQuantity ?? req.body.quantity,
      );
      if (ticketQuantity === null) {
        return res.status(400).json({
          message: "Ticket quantity must be a positive whole number",
        });
      }

      const experience = await storage.getExperience(experienceId);
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }

      // Refuse before any money moves. This is the gate that matters: once a
      // PaymentIntent exists, the booking has to be allowed to complete.
      // Also closed once a minimum group has missed its deadline.
      if (bookingClosedMessage(experience)) {
        return res.status(409).json({ message: bookingClosedMessage(experience) });
      }
      const isMVGExperience = experience.requireMinimumParticipants;
      const ticketSkus = experience.ticketSkus as any[] || [];

      let selectedTicket: any = null;
      if (ticketSkuId && ticketSkus.length > 0) {
        selectedTicket = ticketSkus.find((t: any, i: number) =>
          (t.id || t.sourceRoomId || `ticket-${i}`) === ticketSkuId
        );
        if (!selectedTicket) {
          return res.status(400).json({ message: "Selected ticket was not found" });
        }
      } else if (ticketSkus.length === 1) {
        selectedTicket = ticketSkus[0];
      } else if (ticketSkus.length > 1) {
        return res.status(400).json({ message: "Select a ticket before checkout" });
      }
      const resolvedTicketSkuId = selectedTicket
        ? String(
            selectedTicket.id
            || selectedTicket.sourceRoomId
            || `ticket-${ticketSkus.indexOf(selectedTicket)}`,
          )
        : null;
      {
        const availableTickets = await getAvailableTicketQuantity(
          experienceId,
          resolvedTicketSkuId,
        );
        if (
          availableTickets !== null
          && ticketQuantity > availableTickets
        ) {
          return res.status(409).json({
            message: `Only ${availableTickets} ticket(s) remain`,
            availableTickets,
          });
        }
      }

      // ── PWYW handling ────────────────────────────────────────────────────
      const isPWYW = selectedTicket?.pricingMode === 'pwyw';
      let unitPrice: number;

      if (isPWYW) {
        const minPrice = parseFloat(selectedTicket.minPrice ?? 0);
        const parsed = parseFloat(String(userPrice ?? selectedTicket.suggestedPrice ?? selectedTicket.pricePerPerson ?? 0));
        if (!Number.isFinite(parsed) || parsed < minPrice) {
          return res.status(400).json({
            message: `Minimum price for this ticket is ${minPrice}`,
            minPrice,
          });
        }
        unitPrice = parsed;
      } else {
        unitPrice = selectedTicket
          ? parseFloat(selectedTicket.pricePerPerson || 0)
          : ((experience as any).pricePerPerson !== undefined && (experience as any).pricePerPerson !== null
            ? parseFloat((experience as any).pricePerPerson.toString())
            : (experience.price ? parseFloat(experience.price.toString()) : parseFloat((amount || 0).toString())));
      }

      if (!Number.isFinite(unitPrice) || unitPrice < 0) {
        return res.status(400).json({ message: "Unable to determine payment amount for this experience" });
      }

      const listUnitPrice = unitPrice;

      // A shared discount link, if the buyer arrived through one.
      //
      // Verified server-side against a live link row — the client saying
      // "discount" is a claim, not an entitlement — and applied to the ticket
      // only. An add-on is the venue's product at the venue's own price, and
      // discounting it would take the difference out of the venue's cut.
      const ticketDiscount = await resolveCheckoutDiscount(
        experience,
        req.body?.discountToken,
        resolvedTicketSkuId,
        unitPrice,
        ticketQuantity,
      );
      const discountPerTicket = ticketDiscount.perTicket;
      if (discountPerTicket > 0) {
        unitPrice = Math.round((unitPrice - discountPerTicket) * 100) / 100;
      }

      // ── Combi-Ticket add-on ──────────────────────────────────────────────
      // Priced from the ticket, never from the request: the buyer says how many
      // they want, the event says what one costs. A ticket offering no add-on
      // clamps any requested quantity to zero.
      const addon = getTicketAddon(selectedTicket);
      const addonOptions = getTicketAddons(selectedTicket);
      const sold = Object.fromEntries(await Promise.all(addonOptions.map(async option => [
        option.id, await getSoldAddonQuantity(experienceId, resolvedTicketSkuId, option.id),
      ])));
      let addonItems;
      try {
        addonItems = quoteAddonChoices(selectedTicket, req.body.addonSelections, ticketQuantity, addonQuantity, sold);
      } catch (error) {
        if (error instanceof AddonSelectionError) return res.status(error.status).json({ message: error.message });
        throw error;
      }
      const addonRecord = bookingAddonFields(addonItems);
      const resolvedAddonQuantity = addonRecord.addonQuantity;
      if (Number(addonQuantity) > 0 && resolvedAddonQuantity === 0 && addon && !req.body.addonSelections) {
        return res.status(409).json({ message: `${addon.name} is sold out`, addonSoldOut: true });
      }
      const addonTotal = Number(addonRecord.addonTotal);
      const fullPrice = Math.round((unitPrice * ticketQuantity + addonTotal) * 100) / 100;

      const fixedDepositPerTicket = selectedTicket?.depositPerPerson
        ? parseFloat(selectedTicket.depositPerPerson)
        : (experience.depositAmount ? parseFloat(experience.depositAmount.toString()) : 0);
      // A discount can leave less than the deposit (a 100% link leaves nothing).
      // That caps the deposit; it does not make the ticket unbookable.
      const depositRule = depositAfterDiscount({ fixedDepositPerTicket, listUnitPrice, discountedUnitPrice: unitPrice });
      if (!depositRule.ok) return res.status(400).json({ message: depositRule.message });
      const depositPerTicket = depositRule.perTicket;
      // A per-ticket fixed deposit is the source of truth. Older builder payloads
      // did not always set the legacy experience-level depositEnabled flag.
      const depositSchedule = getDepositSchedule({
        experienceType: experience.experienceType,
        startDate: experience.startDate,
        endDate: experience.endDate,
        balanceDueDays: experience.balanceDueDays,
        depositAmount: depositPerTicket,
      });
      const hasDeposit = depositSchedule.available;

      const ticketName = selectedTicket?.ticketName || selectedTicket?.name || null;
      const acceptedVenueContract = await storage.getAcceptedVenueContractForExperience(experienceId);

      // Mode C: free RSVP (including PWYW where user chose €0 and minPrice is 0).
      // A combi whose add-on was taken is never free, so it does not land here.
      if (fullPrice === 0) {
        return res.json({
          freeRsvp: true,
          clientSecret: null,
          addonName: addon?.name ?? null,
          addonUnitPrice: addon?.unitPrice ?? 0,
          addonQuantity: 0,
          addonTotal: 0,
          isMVGExperience,
          isDepositPayment: false,
          depositAmount: 0,
          balanceAmount: 0,
          fullPrice: 0,
          unitPrice: 0,
          discountPerTicket,
          discountTotal: Math.round(discountPerTicket * ticketQuantity * 100) / 100,
          discountNotice: ticketDiscount.reason,
          ticketQuantity,
          ticketName,
          ticketSkuId: resolvedTicketSkuId,
          pricingMode: selectedTicket?.pricingMode || 'fixed',
          suggestedPrice: selectedTicket?.suggestedPrice ?? null,
          minPrice: selectedTicket?.minPrice ?? 0,
          mvgMin: experience.mvgMin || experience.minimumParticipants,
          mvgDeadline: experience.mvgDeadline,
          venueContractId: acceptedVenueContract?.id || null,
          venueContractModel: acceptedVenueContract?.model || null,
          paymentMode: 'free',
          hasDeposit: false
        });
      }
      
      let chargeAmount = fullPrice;
      let depositAmount = 0;
      let balanceAmount = 0;
      let isDepositPayment = false;

      if (hasDeposit) {
        depositAmount = Math.round(depositPerTicket * ticketQuantity * 100) / 100;
        balanceAmount = fullPrice - depositAmount;
        if (paymentMode === 'full') {
          chargeAmount = fullPrice;
          isDepositPayment = false;
        } else {
          chargeAmount = depositAmount;
          isDepositPayment = true;
        }
      }
      
      // Between zero and Stripe's floor there is no chargeable amount: €0 is
      // already handled above as a free RSVP, so anything short of the minimum
      // has to be raised. Caught here so it reads as guidance to the buyer
      // instead of a 500 carrying a raw Stripe message.
      const currencyCode = (experience.currency || "eur").toLowerCase();
      const chargeMinorUnits = Math.round(chargeAmount * 100);
      const minimumMinorUnits = getStripeMinimumChargeMinorUnits(currencyCode);
      if (chargeMinorUnits > 0 && chargeMinorUnits < minimumMinorUnits) {
        return res.status(400).json({
          message: `The smallest payment we can take is ${(minimumMinorUnits / 100).toFixed(2)} ${currencyCode.toUpperCase()}. Enter 0 to RSVP for free, or raise your amount.`,
          minimumChargeAmount: minimumMinorUnits / 100,
          currency: currencyCode,
        });
      }

      const paymentIntentData: any = {
        amount: chargeMinorUnits,
        currency: currencyCode,
        automatic_payment_methods: {
          enabled: true,
        },
        metadata: {
          experienceId,
          userId: buyerUserId || "",
          ticketPlatformFeePct: String(eventFeeRates(experience).ticketPlatformFeePct),
          addonPlatformFeePct: String(eventFeeRates(experience).addonPlatformFeePct),
          ticketSkuId: resolvedTicketSkuId || "",
          ticketName: ticketName || "",
          pricingMode: isPWYW ? "pwyw" : "fixed",
          ticketQuantity: ticketQuantity.toString(),
          unitPrice: unitPrice.toString(),
          // Stamped so a booking rebuilt from the payment alone — a redirect
          // method that never came back, the reconciler catching up — charges
          // and records the same discount this intent was created for.
          discountToken: String(req.body?.discountToken || ""),
          discountPerTicket: discountPerTicket.toString(),
          ...addonMetadata(addonItems),
          addonName: (addonRecord.addonName || "").slice(0, 450),
          addonUnitPrice: (addon?.unitPrice ?? 0).toString(),
          addonQuantity: resolvedAddonQuantity.toString(),
          isMVGExperience: isMVGExperience?.toString() || "false",
          isDepositPayment: isDepositPayment.toString(),
          fullPrice: fullPrice.toString(),
          depositAmount: depositAmount.toString(),
          balanceAmount: balanceAmount.toString(),
          promoterId: attributionPromoterId || "",
          referralCode: attributionReferralCode || "",
          shareToken: attributionShareToken || "",
          venueContractId: acceptedVenueContract?.id || "",
          venueContractModel: acceptedVenueContract?.model || "",
          mvgMin: (experience.mvgMin || experience.minimumParticipants || 0).toString(),
          mvgDeadline: experience.mvgDeadline || ""
        },
      };

      // Charged at once, minimum-group events too (no card holds): a hold
      // expires after about 7 days, long before most group deadlines. If the
      // group is not reached, the MVG scheduler refunds everyone.
      if (isMVGExperience && hasDeposit) {
        paymentIntentData.setup_future_usage = "off_session";
      }
      // Deposit trips (29 Nov): the deposit is paid with the buyer's Stripe
      // customer and the card is kept, so the balance can be charged to it
      // later (server/tripBalance.ts). Without a customer Stripe cannot reuse
      // the card, and the balance falls back to the payment link.
      if (isDepositPayment) {
        const customer = await getOrCreateStripeCustomer(buyerUserId).catch((error: any) => {
          console.error("[create-payment-intent] Could not get the buyer's Stripe customer; the card will not be kept:", error?.message || error);
          return null;
        });
        if (customer) {
          paymentIntentData.customer = customer;
          paymentIntentData.setup_future_usage = "off_session";
        }
      }

      // A paid open slot time whose minimum is not reached yet (Tim, 11 Dec):
      // the card is only held. The minimum-group engine charges it once the
      // minimum is reached, and releases it when it is not.
      const cardHold = slotEvents.holdsCard(await slotEvents.forExperience(experienceId), experience);
      if (cardHold) paymentIntentData.capture_method = "manual";

      const paymentIntent = await stripe.paymentIntents.create(paymentIntentData);
      res.json({
        clientSecret: paymentIntent.client_secret,
        cardHold,
        isMVGExperience,
        isDepositPayment,
        depositAmount,
        balanceAmount,
        fullPrice,
        unitPrice,
        discountPerTicket,
        discountTotal: Math.round(discountPerTicket * ticketQuantity * 100) / 100,
        // Why a link the buyer arrived with is not taking anything off, in words
        // they can act on. Null when there was no link or it worked.
        discountNotice: ticketDiscount.reason,
        addonItems,
        addonName: addonRecord.addonName ?? addon?.name ?? null,
        addonUnitPrice: addon?.unitPrice ?? 0,
        addonQuantity: resolvedAddonQuantity,
        addonTotal,
        ticketQuantity,
        ticketName,
        ticketSkuId: resolvedTicketSkuId,
        pricingMode: isPWYW ? "pwyw" : "fixed",
        suggestedPrice: selectedTicket?.suggestedPrice ?? null,
        minPrice: selectedTicket?.minPrice ?? 0,
        mvgMin: experience.mvgMin || experience.minimumParticipants,
        mvgDeadline: experience.mvgDeadline,
        paymentMode: isDepositPayment ? 'deposit' : 'full',
        hasDeposit,
        depositUnavailableReason: hasDeposit ? null : depositSchedule.reason,
        balanceDueDate: depositSchedule.balanceDueDate,
      });
    } catch (error: any) {
      // Surface the real Stripe reason in the server logs so a failing checkout is
      // diagnosable (invalid key, amount below minimum, unsupported currency, …)
      // instead of showing up only as a generic toast on the client.
      console.error('[create-payment-intent] failed:', {
        type: error?.type,
        code: error?.code,
        message: error?.message,
        experienceId: req.body?.experienceId,
        ticketSkuId: req.body?.ticketSkuId,
        ticketQuantity: req.body?.ticketQuantity ?? req.body?.quantity,
      });
      res.status(500).json({ message: "Error creating payment intent: " + error.message });
    }
  });

  // Get booking stats for MVG experiences
  app.get("/api/experiences/:id/booking-stats", async (req, res) => {
    try {
      const experience = await storage.getExperience(req.params.id)
        || await storage.getExperienceBySlug(req.params.id);
      if (!experience) return res.status(404).json({ message: "Experience not found" });
      const experienceId = experience.id;
      const bookings = await storage.getBookingsByExperience(experienceId);
      
      const currentBookings = sumBookingTicketQuantity(
        bookings.filter(isActiveRegistration),
      );
      const confirmedBookings = sumBookingTicketQuantity(
        bookings.filter(b => isActiveRegistration(b) && b.status === "confirmed"),
      );
      
      res.json({ currentBookings, confirmedBookings, capacity: experience.maxParticipants,
        ticketRegistrations: ticketRegistrationCounts(experience.ticketSkus, bookings) });
    } catch (error: any) {
      res.status(500).json({ message: "Error fetching booking stats: " + error.message });
    }
  });

  // Get MVG progress for experience - using single source of truth
  app.get("/api/experiences/:id/mvg-progress", async (req, res) => {
    try {
      const experienceId = req.params.id;
      const experience = await storage.getExperience(experienceId);
      
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }

      // Use getMVGProgress as single source of truth
      const mvgProgress = await storage.getMVGProgress(experienceId);
      const percentage = mvgProgress.minimum_participants > 0 
        ? Math.min(100, Math.round((mvgProgress.current_participants / mvgProgress.minimum_participants) * 100))
        : 0;
      
      res.json({ 
        currentBookings: mvgProgress.current_participants,
        mvgMin: mvgProgress.minimum_participants,
        percentage,
        mvgDeadline: experience.mvgDeadline,
        mvgStatus: mvgProgress.mvg_met ? 'met' : (experience.mvgStatus || 'pending'),
        current_participants: mvgProgress.current_participants,
        minimum_participants: mvgProgress.minimum_participants,
        mvg_met: mvgProgress.mvg_met
      });
    } catch (error: any) {
      res.status(500).json({ message: "Error fetching MVG progress: " + error.message });
    }
  });

  // Public social proof endpoint — returns real committed participants + total count
  // No auth required: only shows avatars/names, not personal details
  app.get("/api/experiences/:id/social-proof", async (req, res) => {
    try {
      const { id } = req.params;
      // An id or a slug: the event page lives at /e/<slug> (Tim, 8 Dec).
      const experience = await storage.getExperience(id) || await storage.getExperienceBySlug(id);
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }
      // The cards show six faces; the event page's people list asks for more.
      const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit ?? "6"), 10) || 6));
      const data = await storage.getExperienceSocialProof(experience.id, limit);
      res.json(data);
    } catch (error: any) {
      res.status(500).json({ message: "Error fetching social proof: " + error.message });
    }
  });

  // Capture deposits when MVG is met (idempotent, fail-safe)
  app.post("/api/experiences/:id/capture-deposits", isAuthenticated, async (req: any, res) => {
    const experienceId = req.params.id;
    const captureLog: Array<{ bookingId: string; status: string; error?: string }> = [];
    
    try {
      // Step 1: Verify experience exists and requires MVG
      const experience = await storage.getExperience(experienceId);
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }
      
      if (!experience.requireMinimumParticipants) {
        return res.status(400).json({ 
          message: "Experience does not require minimum participants",
          captured: 0,
          captureLog 
        });
      }
      
      // Step 2: Re-check MVG status (single source of truth)
      const mvgProgress = await storage.getMVGProgress(experienceId);
      
      if (!mvgProgress.mvg_met) {
        return res.status(400).json({ 
          message: "MVG not met - cannot capture deposits",
          current_participants: mvgProgress.current_participants,
          minimum_participants: mvgProgress.minimum_participants,
          captured: 0,
          captureLog
        });
      }
      
      // Step 3: Get eligible bookings (deposit_authorized, not yet captured)
      const eligibleBookings = await storage.getEligibleDepositsForCapture(experienceId);
      
      if (eligibleBookings.length === 0) {
        return res.json({ 
          message: "No deposits to capture (already processed or none eligible)",
          captured: 0,
          captureLog
        });
      }
      
      // Step 4: Capture each deposit with Stripe (handle partial failures)
      let capturedCount = 0;
      
      for (const booking of eligibleBookings) {
        try {
          // Skip if no payment intent ID
          if (!booking.stripePaymentIntentId) {
            captureLog.push({ 
              bookingId: booking.id, 
              status: "skipped", 
              error: "No Stripe payment intent ID" 
            });
            continue;
          }
          
          // Capture only the deposit amount from Stripe
          const depositAmountCents = Math.round(parseFloat(booking.depositAmount || "0") * 100);
          
          if (depositAmountCents <= 0) {
            captureLog.push({ 
              bookingId: booking.id, 
              status: "skipped", 
              error: "No deposit amount" 
            });
            continue;
          }
          
          // The list was read before the loop started. An attendee who has
          // cancelled since may still have a hold on their card — a release
          // can fail and leave it to lapse on its own — and capturing it now
          // would take money for a place they gave up. The capture queries
          // already leave cancelled bookings out; this closes the gap between
          // reading the list and reaching this booking.
          const current = await storage.getBooking(booking.id);
          if (!current || current.cancelledAt || ["cancelled", "refunded", "failed"].includes(String(current.status))) {
            captureLog.push({
              bookingId: booking.id,
              status: "skipped",
              error: `Booking is no longer active (${current?.status ?? "missing"})`,
            });
            continue;
          }

          // Call Stripe to capture the payment
          await stripe.paymentIntents.capture(booking.stripePaymentIntentId, {
            amount_to_capture: depositAmountCents,
          });

          // Update booking in database. Refused only when the booking was
          // cancelled after the check above, with the capture already made:
          // money taken for a place nobody holds, which a person must look at.
          const marked = await storage.markDepositAsCaptured(booking.id);
          if (!marked) {
            console.error(`[CRITICAL] [MVG Capture] Captured ${booking.stripePaymentIntentId} for booking ${booking.id}, which was cancelled meanwhile - check whether it needs refunding`);
            captureLog.push({ bookingId: booking.id, status: "failed", error: "Booking was cancelled while its deposit was being captured" });
            continue;
          }

          capturedCount++;
          captureLog.push({ bookingId: booking.id, status: "captured" });
          
          console.log(`[MVG Capture] Captured deposit for booking ${booking.id}: $${booking.depositAmount}`);
          
        } catch (stripeError: any) {
          // Log error but continue with other bookings
          console.error(`[MVG Capture] Failed to capture booking ${booking.id}:`, stripeError.message);
          captureLog.push({ 
            bookingId: booking.id, 
            status: "failed", 
            error: stripeError.message 
          });
        }
      }
      
      // Step 5: Update experience MVG status if any deposits were captured
      if (capturedCount > 0) {
        await storage.updateExperienceMVGStatus(experienceId, "met");
        await lockCommissionsForExperience(experienceId);
      }
      
      res.json({
        message: capturedCount > 0 
          ? `Successfully captured ${capturedCount} deposit(s)` 
          : "No deposits were captured",
        captured: capturedCount,
        total: eligibleBookings.length,
        captureLog
      });
      
    } catch (error: any) {
      console.error("[MVG Capture] Error:", error);
      res.status(500).json({ 
        message: "Error capturing deposits: " + error.message,
        captured: 0,
        captureLog 
      });
    }
  });

  // Refund/cancel deposits when MVG fails (idempotent, fail-safe)
  app.post("/api/experiences/:id/refund-deposits", isAuthenticated, async (req: any, res) => {
    const experienceId = req.params.id;
    const refundLog: Array<{ bookingId: string; status: string; error?: string }> = [];
    
    try {
      // Step 1: Verify experience exists and requires MVG
      const experience = await storage.getExperience(experienceId);
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }
      
      if (!experience.requireMinimumParticipants) {
        return res.status(400).json({ 
          message: "Experience does not require minimum participants",
          refunded: 0,
          refundLog 
        });
      }
      
      // Step 2: Check MVG status - only refund if NOT met
      const mvgProgress = await storage.getMVGProgress(experienceId);
      
      if (mvgProgress.mvg_met) {
        return res.status(400).json({ 
          message: "MVG is met - cannot refund deposits (use capture instead)",
          current_participants: mvgProgress.current_participants,
          minimum_participants: mvgProgress.minimum_participants,
          refunded: 0,
          refundLog
        });
      }
      
      // Step 3: Get eligible bookings (deposit_authorized, not captured, not cancelled)
      const eligibleBookings = await storage.getEligibleBookingsForRefund(experienceId);
      
      if (eligibleBookings.length === 0) {
        return res.json({ 
          message: "No deposits to refund (already processed or none eligible)",
          refunded: 0,
          refundLog
        });
      }
      
      // Step 4: Cancel each PaymentIntent with Stripe (handle partial failures)
      let refundedCount = 0;
      
      for (const booking of eligibleBookings) {
        try {
          // Skip if no payment intent ID
          if (!booking.stripePaymentIntentId) {
            refundLog.push({ 
              bookingId: booking.id, 
              status: "skipped", 
              error: "No Stripe payment intent ID" 
            });
            // Still mark as cancelled since there's nothing to refund
            await storage.markBookingAsRefunded(booking.id);
            refundedCount++;
            continue;
          }
          
          // Cancel the Stripe PaymentIntent (releases authorized funds)
          await stripe.paymentIntents.cancel(booking.stripePaymentIntentId);
          
          // Update booking in database
          await storage.markBookingAsRefunded(booking.id);
          
          refundedCount++;
          refundLog.push({ bookingId: booking.id, status: "refunded" });
          
          console.log(`[MVG Refund] Cancelled authorization for booking ${booking.id}`);
          
        } catch (stripeError: any) {
          // Log error but continue with other bookings
          console.error(`[MVG Refund] Failed to cancel booking ${booking.id}:`, stripeError.message);
          refundLog.push({ 
            bookingId: booking.id, 
            status: "failed", 
            error: stripeError.message 
          });
        }
      }
      
      // Step 5: Update experience MVG status if any refunds were processed
      if (refundedCount > 0) {
        await storage.updateExperienceMVGStatus(experienceId, "failed");
        await voidCommissionsForExperience(experienceId);
      }
      
      res.json({
        message: refundedCount > 0 
          ? `Successfully cancelled ${refundedCount} authorization(s)` 
          : "No authorizations were cancelled",
        refunded: refundedCount,
        total: eligibleBookings.length,
        refundLog
      });
      
    } catch (error: any) {
      console.error("[MVG Refund] Error:", error);
      res.status(500).json({ 
        message: "Error refunding deposits: " + error.message,
        refunded: 0,
        refundLog 
      });
    }
  });

  // Manual trigger for MVG scheduler (for testing - requires authentication)
  app.post("/api/admin/mvg-scheduler/run", isAuthenticated, async (req: any, res) => {
    try {
      const { processMVGDeadlines } = await import('./mvg-scheduler');
      const results = await processMVGDeadlines();
      res.json({
        message: "MVG scheduler run complete",
        ...results
      });
    } catch (error: any) {
      console.error("[MVG Scheduler Manual] Error:", error);
      res.status(500).json({ message: "Error running MVG scheduler: " + error.message });
    }
  });

  // Generate shareable invite link for experience
  app.get("/api/experiences/:id/invite-link", isAuthenticated, async (req: any, res) => {
    try {
      const experienceId = req.params.id;
      const userId = req.user.claims.sub;
      
      // Verify experience exists
      const experience = await storage.getExperience(experienceId);
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }

      const baseUrl = getAppBaseUrl(req);
      // The full event page, the same one a partner's link and the share kit
      // open. This used to hand out /event/<slug>, a leftover invite page with
      // no photos, itinerary, partners or booking box — Good Soles pasted it
      // into their WhatsApp community and every member landed on half a page.
      // Prefer the slug: a raw UUID is unreadable in a story.
      const eventUrl = `${baseUrl}/experience/${publicExperienceSlugOrId(experience)}`;

      // The ?ref= used to be the sharer's user id, which nothing on the
      // booking side ever recognised as a referral: attribution looks codes
      // up by promoter code. A real code makes the link count. An organiser
      // sharing their own event gets a plain link rather than a referral to
      // themselves.
      const isOrganiser = experience.creatorId === userId;
      const referralCode = isOrganiser ? null : await storage.ensureUserReferralCode(userId);
      const inviteLink = referralCode
        ? `${eventUrl}?ref=${encodeURIComponent(referralCode)}`
        : eventUrl;

      res.json({
        inviteLink,
        experienceId,
        referrerId: userId,
        referralCode,
        experienceTitle: experience.title
      });
    } catch (error: any) {
      res.status(500).json({ message: "Error generating invite link: " + error.message });
    }
  });

  // Get user details by ID (for referrer information)
  app.get('/api/users/:id', async (req, res) => {
    try {
      const userId = req.params.id;
      const user = await storage.getUser(userId);
      
      if (!user) {
        return res.status(404).json({ message: "User not found" });
      }

      const creatorProfile = await storage.getCreatorProfileByUserId(userId);
      const socialLinks = creatorProfile?.socialLinks || {};
      const socialLink = socialLinks.website || socialLinks.instagram || socialLinks.linkedin || socialLinks.youtube || null;

      // Return limited user info for privacy
      res.json({
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        profileImageUrl: user.profileImageUrl,
        displayName: creatorProfile?.displayName || null,
        profilePhoto: creatorProfile?.profilePhoto || null,
        tagline: creatorProfile?.tagline || null,
        bio: creatorProfile?.bio || null,
        location: creatorProfile?.location || null,
        expertiseTags: creatorProfile?.expertiseTags || [],
        socialLink,
        // The organiser's own artwork, so a participant sharing the event has
        // something branded to post rather than a bare link.
        brandKitSquareUrl: creatorProfile?.brandKitSquareUrl || null,
        brandKitVerticalUrl: creatorProfile?.brandKitVerticalUrl || null,
      });
    } catch (error) {
      console.error("Error fetching user:", error);
      res.status(500).json({ message: "Failed to fetch user" });
    }
  });

  // Manual MVG check for specific experience
  app.post("/api/mvg/check-experience/:id", isAuthenticated, async (req: any, res) => {
    try {
      const experienceId = req.params.id;
      const experience = await storage.getExperience(experienceId);
      
      if (!experience) {
        return res.status(404).json({ message: "Experience not found" });
      }

      // Resolving MVG captures or refunds every deposit on the event and emails
      // the attendees, so it belongs to the creator, not to any signed-in user.
      const userId = resolveCurrentUserId(req);
      if (experience.creatorId !== userId && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Only the event creator can resolve this experience" });
      }

      if (!experience.requireMinimumParticipants) {
        return res.status(400).json({ message: "Experience does not have MVG enabled" });
      }

      const bookings = await storage.getBookingsByExperience(experienceId);
      const currentBookings = sumBookingTicketQuantity(
        bookings.filter(b => isActiveParticipantBooking(b.status) && !b.testPayment),
      );
      const mvgMin = experience.mvgMin || experience.minimumParticipants || 6;
      const now = new Date();
      const deadlinePassed = experience.mvgDeadline ? new Date(experience.mvgDeadline) <= now : false;

      let result = {
        experienceId,
        currentBookings,
        required: mvgMin,
        mvgDeadline: experience.mvgDeadline,
        deadlinePassed,
        status: experience.mvgStatus,
        action: "none"
      };

      // Check if we should process this experience
      if (experience.mvgStatus === "pending") {
        if (currentBookings >= mvgMin) {
          // Minimum reached - capture payments
          await completeMVGSuccess(experienceId, bookings);
          result.action = "confirmed";
          result.status = "met";
        } else if (deadlinePassed) {
          // Deadline passed without meeting minimum - refund
          await refundMVGParticipants(experienceId, bookings);
          await storage.updateExperienceMVGStatus(experienceId, "failed");
          // Void commissions for all promoter-attributed bookings
          await voidCommissionsForExperience(experienceId);
          result.action = "refunded";
          result.status = "failed";
        }
      }

      res.json(result);
    } catch (error: any) {
      console.error("Error checking MVG experience:", error);
      res.status(500).json({ message: "Error checking MVG experience: " + error.message });
    }
  });

  // Check and process MVG deadlines (cron job endpoint)
  // Sweeps every MVG experience: captures or refunds deposits through Stripe and
  // emails every participant of each one. That is the MVG scheduler's own job on
  // its 15-minute cron; as an open endpoint it was a way for anyone to replay the
  // whole thing on demand.
  app.post("/api/mvg/check-deadlines", isAuthenticated, async (req: any, res) => {
    try {
      if (!(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const experiences = await storage.getAllMVGExperiences();
      const now = new Date();
      const processedExperiences = [];

      for (const experience of experiences) {
        // Skip if already processed or no deadline set
        if (!experience.mvgDeadline || experience.mvgStatus !== "pending") {
          continue;
        }

        const deadlinePassed = new Date(experience.mvgDeadline) <= now;
        const bookings = await storage.getBookingsByExperience(experience.id);
        const currentBookings = sumBookingTicketQuantity(
          bookings.filter(b => isActiveParticipantBooking(b.status) && !b.testPayment),
        );
        const mvgMin = experience.mvgMin || experience.minimumParticipants || 6;

        if (deadlinePassed) {
          if (currentBookings >= mvgMin) {
            // Threshold met - confirm event and capture payments
            await completeMVGSuccess(experience.id, bookings);
            processedExperiences.push({ 
              id: experience.id, 
              action: "confirmed", 
              bookings: currentBookings,
              required: mvgMin,
              status: "met" 
            });
          } else {
            // Threshold not met - refund all participants
            await refundMVGParticipants(experience.id, bookings);
            await storage.updateExperienceMVGStatus(experience.id, "failed");
            // Void commissions for all promoter-attributed bookings
            await voidCommissionsForExperience(experience.id);
            processedExperiences.push({ 
              id: experience.id, 
              action: "refunded", 
              bookings: currentBookings,
              required: mvgMin,
              status: "failed" 
            });
          }
        } else if (currentBookings >= mvgMin) {
          // Early success - minimum reached before deadline
          await completeMVGSuccess(experience.id, bookings);
          processedExperiences.push({ 
            id: experience.id, 
            action: "early_confirmed", 
            bookings: currentBookings,
            required: mvgMin,
            status: "met" 
          });
        }
      }

      res.json({ processedExperiences });
    } catch (error: any) {
      res.status(500).json({ message: "Error processing MVG deadlines: " + error.message });
    }
  });

  // Get aggregated funding summary for homepage
  app.get("/api/mvg/funding-summary", async (req, res) => {
    try {
      // Get all approved MVG experiences with pending status
      const allExperiences = await storage.getAllMVGExperiences();
      const approvedExperiences = allExperiences.filter(exp => 
        exp.status === "approved" && 
        exp.mvgStatus === "pending" &&
        exp.mvgDeadline
      );

      // Enrich each experience with funding stats
      const fundingSummary = await Promise.all(
        approvedExperiences.map(async (experience) => {
          const bookings = await storage.getBookingsByExperience(experience.id);
          const currentBookings = sumBookingTicketQuantity(
            bookings.filter(b => isActiveParticipantBooking(b.status) && !b.testPayment),
          );
          const mvgMin = experience.mvgMin || experience.minimumParticipants || 6;
          const fundingPercentage = mvgMin > 0
            ? Math.min(100, Math.round((currentBookings / mvgMin) * 100))
            : 0;
          
          // Calculate time remaining (clamped to non-negative)
          const now = new Date();
          const deadline = new Date(experience.mvgDeadline!);
          const timeRemaining = Math.max(0, deadline.getTime() - now.getTime());
          const daysRemaining = Math.max(0, Math.ceil(timeRemaining / (1000 * 60 * 60 * 24)));
          const hoursRemaining = Math.max(0, Math.ceil(timeRemaining / (1000 * 60 * 60)));
          const deadlinePassed = deadline.getTime() <= now.getTime();
          
          // DATA CONTRACT: Use ticketSkus.depositPerPerson or experience.depositAmount (fixed amounts only)
          const ticketSkus = experience.ticketSkus as any[] || [];
          const fixedDeposit = ticketSkus.length > 0 && ticketSkus[0]?.depositPerPerson
            ? parseFloat(ticketSkus[0].depositPerPerson)
            : (experience.depositAmount ? parseFloat(experience.depositAmount.toString()) : 0);
          const depositAmount = experience.depositEnabled && fixedDeposit > 0 ? fixedDeposit : Number(experience.price);

          // Compute additional funding metrics
          const participantsNeeded = Math.max(0, mvgMin - currentBookings);
          const spotsRemaining = Math.max(0, (experience.maxParticipants || mvgMin) - currentBookings);
          const amountFunded = currentBookings * depositAmount;
          const fundingGoal = mvgMin * depositAmount;

          return {
            id: experience.id,
            title: experience.title,
            shortDescription: experience.shortDescription,
            location: experience.location,
            coverImageUrl: experience.coverImageUrl,
            startDate: experience.startDate,
            endDate: experience.endDate,
            currentParticipants: currentBookings,
            minimumParticipants: mvgMin,
            maxParticipants: experience.maxParticipants,
            participantsNeeded,
            spotsRemaining,
            fundingPercentage,
            price: Number(experience.price),
            depositAmount,
            amountFunded,
            fundingGoal,
            depositEnabled: experience.depositEnabled,
            depositPercentage: experience.depositPercentage,
            mvgDeadline: experience.mvgDeadline,
            daysRemaining,
            hoursRemaining,
            deadlinePassed,
            venue: experience.venue,
            category: experience.category,
            creatorId: experience.creatorId
          };
        })
      );

      // Sort by funding percentage (descending) to show near-funded experiences first
      fundingSummary.sort((a, b) => b.fundingPercentage - a.fundingPercentage);

      res.json({ 
        activeFunding: fundingSummary,
        totalActive: fundingSummary.length 
      });
    } catch (error: any) {
      console.error("Error fetching funding summary:", error);
      res.status(500).json({ message: "Error fetching funding summary: " + error.message });
    }
  });

  // Get recently funded (successful) MVG experiences
  app.get("/api/mvg/recently-funded", async (req, res) => {
    try {
      const TEST_TITLE_FILTER = ['test', 'qa', 'acceptance', '8rivyi'];
      const allExperiences = await storage.getAllMVGExperiences();
      const fundedExperiences = allExperiences.filter(exp => 
        exp.status === "approved" && 
        exp.mvgStatus === "met" &&
        !TEST_TITLE_FILTER.some(keyword => exp.title?.toLowerCase().includes(keyword))
      );

      // Sort by most recently funded (using updatedAt as proxy)
      const recentlyFunded = fundedExperiences
        .sort((a, b) => {
          const dateA = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
          const dateB = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
          return dateB - dateA;
        })
        .slice(0, 6) // Get top 6 recently funded
        .map(exp => ({
          id: exp.id,
          title: exp.title,
          location: exp.location,
          coverImageUrl: exp.coverImageUrl,
          startDate: exp.startDate,
          minimumParticipants: exp.mvgMin || exp.minimumParticipants,
          price: Number(exp.price),
          category: exp.category
        }));

      res.json({ recentlyFunded });
    } catch (error: any) {
      console.error("Error fetching recently funded experiences:", error);
      res.status(500).json({ message: "Error fetching recently funded experiences: " + error.message });
    }
  });

  async function completeMVGSuccess(experienceId: string, bookings: any[]) {
    await confirmMVGEvent(experienceId, bookings);

    const experience = await storage.getExperience(experienceId);
    if (!experience?.endDate) {
      throw new Error(`Cannot complete MVG success for ${experienceId}: event end date is missing`);
    }

    // Tickets are charged at checkout now (`fully_paid`), so the group's money
    // is every paid booking, not only the ones this run confirmed.
    const confirmedBookings = await storage.getPaidBookings(experienceId);
    const grossCents = sumBookingPayoutGrossCents(confirmedBookings);

    // Persist the payout while MVG is still pending so scheduling failures can be retried.
    await scheduleExperiencePayout(experienceId, new Date(experience.endDate), grossCents);
    await lockCommissionsForExperience(experienceId);
    await storage.updateExperienceMVGStatus(experienceId, "met");

    // The booking endpoint reaches this helper directly, bypassing the MVG
    // scheduler. Notification service records successful sends per booking,
    // so this remains safe when a later scheduler pass sees the same event.
    try {
      await notificationService.sendMVGConfirmedNotification(experience, confirmedBookings);
    } catch (error) {
      console.error(`Failed to send MVG confirmation emails for ${experienceId}:`, error);
    }
  }

  // Helper function to confirm MVG event and capture payments.
  //
  // Every way this claims a booking for the formed group — capturing its
  // hold, confirming a deposit, or putting the balance on hold — goes through
  // confirmActiveBooking or updateBookingBalancePayment, and both leave the
  // capture stamp. That stamp, not the status, is what keeps the attendee's
  // own cancel from refunding a claimed booking: the payment webhook can
  // rewrite `confirmed` as `fully_paid`, and the event reads `pending` until
  // completeMVGSuccess gets past this loop.
  async function confirmMVGEvent(experienceId: string, bookings: any[]) {
    console.log(`Confirming MVG event ${experienceId} - processing ${bookings.length} bookings`);
    
    // Get experience details for balance calculation
    const experience = await storage.getExperience(experienceId);
    if (!experience) {
      console.error(`Experience ${experienceId} not found for MVG confirmation`);
      return;
    }
    
    for (const booking of bookings) {
      if (booking.status === "pending" && booking.stripePaymentIntentId) {
        try {
          // The list this run was handed can be minutes old by the time a
          // booking's turn comes. An attendee who cancelled meanwhile has had
          // their money handed back; confirming them, charging their saved
          // card for the balance or capturing their hold would bring back a
          // place they gave up and take money nobody accounts for.
          const current = await storage.getBooking(booking.id);
          if (!current || current.cancelledAt || ["cancelled", "refunded", "failed"].includes(String(current.status))) {
            console.log(`MVG met: Booking ${booking.id} is no longer active (${current?.status ?? "missing"}) - skipping`);
            continue;
          }

          const paymentIntent = await stripe.paymentIntents.retrieve(booking.stripePaymentIntentId);
          
          // Check if this is a deposit payment or full payment
          const isDepositPayment = paymentIntent.metadata?.isDepositPayment === "true";
          const balanceAmount = paymentIntent.metadata?.balanceAmount ? parseFloat(paymentIntent.metadata.balanceAmount) : 0;
          
          if (isDepositPayment && balanceAmount > 0) {
            // Verify deposit payment actually succeeded before creating balance charge
            if (paymentIntent.status !== "succeeded") {
              console.error(`[CRITICAL] MVG met but deposit payment not succeeded for booking ${booking.id}, status: ${paymentIntent.status} - REQUIRES MANUAL INTERVENTION`);
              // Do NOT confirm booking - this is a critical error that needs investigation
              continue;
            }
            
            // Get customer and payment method from deposit payment intent
            const customer = paymentIntent.customer as string || undefined;
            const paymentMethod = paymentIntent.payment_method as string || undefined;
            
            if (!customer || !paymentMethod) {
              console.error(`[CRITICAL] MVG met but missing customer/payment method for booking ${booking.id} - CANNOT CHARGE BALANCE - REQUIRES MANUAL INTERVENTION`);
              // Do NOT confirm booking - this is a critical error that needs investigation
              continue;
            }
            
            // Check if balance payment intent already exists (idempotency)
            if (current.balancePaymentIntentId) {
              console.log(`Balance payment intent already exists for booking ${booking.id}: ${current.balancePaymentIntentId}`);
              await storage.confirmActiveBooking(booking.id);
              continue;
            }
            
            const balanceCurrency = normalizeCurrency(paymentIntent.currency, experience.currency)?.toLowerCase();
            if (!balanceCurrency) {
              console.error(`[CRITICAL] MVG met but booking ${booking.id} has no valid payment currency - CANNOT AUTHORIZE BALANCE`);
              continue;
            }

            const balancePaymentIntent = await stripe.paymentIntents.create({
              amount: Math.round(balanceAmount * 100), // Convert to cents
              currency: balanceCurrency,
              customer, // Reuse customer from deposit payment
              payment_method: paymentMethod, // Reuse saved payment method
              capture_method: "manual", // Will be captured later when balance is due
              confirmation_method: "automatic",
              confirm: true, // Confirm immediately to move to requires_capture state
              off_session: true, // Allow charging without customer present
              metadata: {
                experienceId,
                bookingId: booking.id,
                isBalancePayment: "true",
                depositPaid: "true"
              }
            });
            
            // Calculate balance due date
            let balanceDueDate = null;
            if (experience.startDate && experience.balanceDueDays) {
              const startDate = new Date(experience.startDate);
              balanceDueDate = new Date(startDate.getTime() - (experience.balanceDueDays * 24 * 60 * 60 * 1000));
            }
            
            // Update booking with balance payment info
            const withBalance = await storage.updateBookingBalancePayment(booking.id, balancePaymentIntent.id, balanceDueDate);
            if (!withBalance) {
              // Cancelled while the balance hold was being made. The write was
              // refused, so let the new hold go rather than leave it on the
              // card of someone who no longer has a place.
              console.warn(`MVG met: Booking ${booking.id} was cancelled while its balance was authorised - releasing ${balancePaymentIntent.id}`);
              try {
                await stripe.paymentIntents.cancel(balancePaymentIntent.id);
              } catch (releaseError: any) {
                console.error(`[CRITICAL] Could not release balance hold ${balancePaymentIntent.id} on cancelled booking ${booking.id} - REQUIRES MANUAL INTERVENTION:`, releaseError?.message || releaseError);
              }
              continue;
            }

            console.log(`MVG met: Deposit confirmed for booking ${booking.id}, balance payment intent created: ${balancePaymentIntent.id}`);
          } else if (isDepositPayment && balanceAmount === 0) {
            // Deposit only, no balance
            await storage.confirmActiveBooking(booking.id);
            console.log(`MVG met: Deposit-only booking ${booking.id} confirmed`);
          } else if (paymentIntent.status === "requires_capture") {
            // Full payment authorized - capture it now
            await stripe.paymentIntents.capture(booking.stripePaymentIntentId);
            const confirmed = await storage.confirmActiveBooking(booking.id);
            if (!confirmed) {
              // The attendee cancelled between the check above and the capture,
              // and the capture still went through. The booking stays as they
              // left it; the money needs a person to look at it.
              console.error(`[CRITICAL] MVG met: captured ${booking.stripePaymentIntentId} for booking ${booking.id}, which was cancelled meanwhile - check whether it needs refunding`);
              continue;
            }
            console.log(`MVG met: Captured full payment for booking ${booking.id}`);
          } else if (paymentIntent.status === "succeeded") {
            // Already captured (shouldn't happen but handle it)
            await storage.confirmActiveBooking(booking.id);
            console.log(`MVG met: Payment already captured for booking ${booking.id}`);
          }
        } catch (error) {
          console.error(`Failed to process payment for booking ${booking.id}:`, error);
        }
      }
    }
  }

  // Helper function to refund MVG participants
  async function refundMVGParticipants(experienceId: string, bookings: any[]) {
    console.log(`MVG failed for ${experienceId} - refunding ${bookings.length} bookings`);
    const refundedBookings: any[] = [];
    const cancelledBookings: any[] = [];
    const failedRefundBookings: any[] = [];
    
    for (const booking of bookings) {
      // Every paid ticket is charged at checkout now, so `fully_paid` and
      // `deposit_paid` bookings have to be refunded here too, not only holds.
      if (countsTowardsGroup(booking) && booking.stripePaymentIntentId) {
        try {
          const paymentIntent = await stripe.paymentIntents.retrieve(booking.stripePaymentIntentId);
          const isDepositPayment = paymentIntent.metadata?.isDepositPayment === "true";
          
          if (paymentIntent.status === "requires_capture") {
            // Cancel uncaptured authorization (full payment, no deposit)
            await stripe.paymentIntents.cancel(booking.stripePaymentIntentId);
            console.log(`MVG failed: Cancelled uncaptured authorization for booking ${booking.id}`);
            cancelledBookings.push(booking);
          } else if (paymentIntent.status === "succeeded") {
            // Refund charged payment (deposit or full payment)
            await stripe.refunds.create({
              payment_intent: booking.stripePaymentIntentId,
              reason: "requested_by_customer"
            });
            if (isDepositPayment) {
              console.log(`MVG failed: Refunded deposit for booking ${booking.id}`);
            } else {
              console.log(`MVG failed: Refunded full payment for booking ${booking.id}`);
            }
            refundedBookings.push(booking);
          } else {
            // No captured payment exists for this booking, so no refund is
            // required. It still receives the cancellation update below.
            cancelledBookings.push(booking);
          }
          
          // Update booking status to refunded
          await storage.updateBookingStatus(booking.id, "refunded");
        } catch (error) {
          console.error(`Failed to refund payment for booking ${booking.id}:`, error);
          failedRefundBookings.push(booking);
        }
      }
    }

    const experience = await storage.getExperience(experienceId);
    if (experience && (refundedBookings.length || cancelledBookings.length || failedRefundBookings.length)) {
      try {
        await notificationService.sendMVGFailedNotification(
          experience,
          refundedBookings,
          cancelledBookings,
          failedRefundBookings,
        );
      } catch (error) {
        console.error(`Failed to send MVG failure emails for ${experienceId}:`, error);
      }
    }
  }

  // Stripe Connect routes for creators
  // Starts (or resumes) Express onboarding and returns a hosted onboarding URL.
  // Accepts an optional internal `returnPath` so the creator lands back where they
  // started (e.g. the dashboard) after finishing on Stripe.
  app.post("/api/stripe/connect-url", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const userEmail = req.user.claims.email;

      // Only allow internal same-origin paths to avoid open-redirects.
      const rawReturn = typeof req.body?.returnPath === 'string' ? req.body.returnPath : '';
      const returnPath = rawReturn.startsWith('/') && !rawReturn.startsWith('//')
        ? rawReturn
        : '/creator-profile-setup';

      // First, create or get existing Stripe Connect account
      let account: Stripe.Account | null = null;
      const existingProfile = await storage.getCreatorProfile(userId);

      if (existingProfile?.stripeAccountId) {
        try {
          account = await stripe.accounts.retrieve(existingProfile.stripeAccountId);
        } catch (err: any) {
          // A stored id from the other Stripe mode (test vs live) no longer
          // resolves after a key switch; create a fresh account instead of failing.
          if (err?.code === 'resource_missing' || err?.code === 'account_invalid') {
            console.warn(`Stripe account ${existingProfile.stripeAccountId} for user ${userId} not found in current mode; creating a new one.`);
          } else {
            throw err;
          }
        }
      }

      if (!account) {
        account = await stripe.accounts.create({
          type: 'express',
          email: userEmail,
          metadata: { userId: userId }
        });

        // Update creator profile with Stripe account ID
        await storage.updateCreatorProfileStripe(userId, account.id);
      }

      // Create account link for onboarding. accountLinks work for both brand-new
      // accounts and ones resuming an incomplete/pending onboarding.
      const base = getAppBaseUrl(req);
      const sep = returnPath.includes('?') ? '&' : '?';
      const accountLink = await stripe.accountLinks.create({
        account: account.id,
        refresh_url: `${base}${returnPath}${sep}stripe_refresh=true`,
        return_url: `${base}${returnPath}${sep}stripe_success=true`,
        type: 'account_onboarding',
      });

      res.json({ url: accountLink.url });
    } catch (error: any) {
      console.error("Error creating Stripe Connect URL:", error);
      // Platform-level Connect setup problems need a dashboard action, not a retry.
      const msg: string = error?.message || 'Unknown error';
      if (msg.includes('signed up for Connect') || msg.includes('platform-profile') || msg.includes('responsibilities of managing losses')) {
        return res.status(500).json({
          message: "Stripe Connect isn't fully activated on the platform's live account yet. An admin needs to finish Connect setup at dashboard.stripe.com (Connect → Get started / Platform profile).",
        });
      }
      res.status(500).json({ message: "Error creating Stripe Connect URL: " + msg });
    }
  });

  // Live Stripe Connect status for the current creator. Reads straight from Stripe
  // (not just the cached DB flag) so the dashboard reflects reality even before the
  // account.updated webhook lands.
  app.get("/api/stripe/connect-status", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const profile = await storage.getCreatorProfile(userId);

      if (!profile?.stripeAccountId) {
        return res.json({ connected: false, status: 'not_connected' });
      }

      const account = await stripe.accounts.retrieve(profile.stripeAccountId);
      const chargesEnabled = !!account.charges_enabled;
      const payoutsEnabled = !!account.payouts_enabled;
      const detailsSubmitted = !!account.details_submitted;
      const requirementsDue = Array.from(new Set([
        ...(account.requirements?.currently_due || []),
        ...(account.requirements?.past_due || []),
      ]));

      // verified  → can accept charges AND receive payouts
      // pending   → details submitted, Stripe still verifying / capabilities not live
      // incomplete→ account exists but onboarding never finished
      let status: 'verified' | 'pending' | 'incomplete';
      if (chargesEnabled && payoutsEnabled) status = 'verified';
      else if (detailsSubmitted) status = 'pending';
      else status = 'incomplete';

      // Write the live answer back to the cached column. Until now it only ever
      // moved when the account.updated Connect webhook arrived, so a webhook that
      // was never configured (or simply missed) left a fully verified creator
      // showing "Connect Payments" forever in the onboarding checklist, and left
      // them permanently undeliverable as a promoter — the payout scheduler defers
      // anyone whose cached status isn't 'verified'. Refreshing here means any
      // dashboard visit repairs the cache, webhook or no webhook.
      const cachedStatus = status === 'incomplete' ? 'unverified' : status;
      if (profile.stripeVerificationStatus !== cachedStatus) {
        await storage.setCreatorStripeVerificationStatus(userId, cachedStatus)
          .catch((err: any) => console.error('Failed to persist Stripe verification status:', err?.message || err));
      }

      res.json({
        connected: true,
        accountId: account.id,
        status,
        chargesEnabled,
        payoutsEnabled,
        detailsSubmitted,
        requirementsDue,
      });
    } catch (error: any) {
      console.error("Error fetching Stripe Connect status:", error);
      res.status(500).json({ message: "Failed to fetch Stripe status: " + error.message });
    }
  });

  // One-time login link into the creator's Stripe Express dashboard (to see payouts,
  // update bank details, etc.). Only valid once onboarding is complete.
  app.post("/api/stripe/dashboard-link", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const profile = await storage.getCreatorProfile(userId);

      if (!profile?.stripeAccountId) {
        return res.status(400).json({ message: "No Stripe account connected yet. Connect your account first." });
      }

      const loginLink = await stripe.accounts.createLoginLink(profile.stripeAccountId);
      res.json({ url: loginLink.url });
    } catch (error: any) {
      console.error("Error creating Stripe dashboard link:", error);
      res.status(500).json({ message: "Couldn't open the Stripe dashboard. Finish onboarding first, then try again." });
    }
  });

  // ─── Venue payouts: Stripe Connect ────────────────────────────────────────
  // Mirrors the creator routes above, but the account belongs to the venue rather
  // than the account holder — one owner can run several spaces, and each is paid
  // as its own business. Ownership is re-checked on every call: the venue id
  // arrives from the client and must never be trusted on its own.

  /** Loads a venue the caller is allowed to manage, or null. */
  async function getOwnedVenue(req: any, venueId: unknown) {
    if (typeof venueId !== "string" || !venueId) return null;
    const userId = req.user.claims.sub;
    const venue = await storage.getVenue(venueId);
    if (!venue) return null;
    if (venue.createdBy === userId) return venue;
    return (await checkIsAdmin(req)) ? venue : null;
  }

  app.post("/api/venue/stripe/connect-url", isAuthenticated, async (req: any, res) => {
    try {
      const venue = await getOwnedVenue(req, req.body?.venueId);
      if (!venue) {
        return res.status(404).json({ message: "That venue is not available on your account" });
      }

      const userEmail = req.user.claims.email;

      // Only allow internal same-origin paths to avoid open-redirects.
      const rawReturn = typeof req.body?.returnPath === "string" ? req.body.returnPath : "";
      const returnPath = rawReturn.startsWith("/") && !rawReturn.startsWith("//")
        ? rawReturn
        : "/venue-dashboard?tab=payouts";

      let account: Stripe.Account | null = null;

      if (venue.stripeAccountId) {
        try {
          account = await stripe.accounts.retrieve(venue.stripeAccountId);
        } catch (err: any) {
          // A stored id from the other Stripe mode (test vs live) stops resolving
          // after a key switch; create a fresh account instead of failing.
          if (err?.code === "resource_missing" || err?.code === "account_invalid") {
            console.warn(`Stripe account ${venue.stripeAccountId} for venue ${venue.id} not found in current mode; creating a new one.`);
          } else {
            throw err;
          }
        }
      }

      if (!account) {
        account = await stripe.accounts.create({
          type: "express",
          email: venue.contactEmail || userEmail,
          metadata: { venueId: venue.id, userId: req.user.claims.sub, accountPurpose: "venue_payouts" },
        });
        await storage.updateVenueStripeAccount(venue.id, account.id);
      }

      const base = getAppBaseUrl(req);
      const sep = returnPath.includes("?") ? "&" : "?";
      const accountLink = await stripe.accountLinks.create({
        account: account.id,
        refresh_url: `${base}${returnPath}${sep}stripe_refresh=true`,
        return_url: `${base}${returnPath}${sep}stripe_success=true`,
        type: "account_onboarding",
      });

      res.json({ url: accountLink.url });
    } catch (error: any) {
      console.error("Error creating venue Stripe Connect URL:", error);
      const msg: string = error?.message || "Unknown error";
      if (msg.includes("signed up for Connect") || msg.includes("platform-profile") || msg.includes("responsibilities of managing losses")) {
        return res.status(500).json({
          message: "Stripe Connect isn't fully activated on the platform's account yet. An admin needs to finish Connect setup at dashboard.stripe.com (Connect → Get started / Platform profile).",
        });
      }
      res.status(500).json({ message: "Error creating Stripe Connect URL: " + msg });
    }
  });

  /**
   * Live payout status for every venue the caller runs. One call rather than one
   * per venue, because the dashboard renders a card for each. Stripe is only asked
   * about venues that actually have an account, and the freshly read status is
   * written back so the cached column cannot drift when a Connect webhook is
   * missed — the same self-healing the creator route does.
   */
  app.get("/api/venue/stripe/connect-status", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const venues = await storage.getVenuesByCreator(userId);

      const statuses = await Promise.all(venues.map(async (venue) => {
        const base = { venueId: venue.id, venueName: venue.name };

        if (!venue.stripeAccountId) {
          return { ...base, connected: false, status: "not_connected" as const };
        }

        try {
          const account = await stripe.accounts.retrieve(venue.stripeAccountId);
          const chargesEnabled = !!account.charges_enabled;
          const payoutsEnabled = !!account.payouts_enabled;
          const detailsSubmitted = !!account.details_submitted;
          const requirementsDue = Array.from(new Set([
            ...(account.requirements?.currently_due || []),
            ...(account.requirements?.past_due || []),
          ]));

          let status: "verified" | "pending" | "incomplete";
          if (chargesEnabled && payoutsEnabled) status = "verified";
          else if (detailsSubmitted) status = "pending";
          else status = "incomplete";

          const cachedStatus = status === "incomplete" ? "unverified" : status;
          if (venue.stripeVerificationStatus !== cachedStatus) {
            await storage.setVenueStripeVerificationStatus(venue.id, cachedStatus)
              .catch((err: any) => console.error("Failed to persist venue Stripe status:", err?.message || err));
          }

          return {
            ...base,
            connected: true,
            accountId: account.id,
            status,
            chargesEnabled,
            payoutsEnabled,
            detailsSubmitted,
            requirementsDue,
          };
        } catch (err: any) {
          // A dead id (mode switch, deleted account) must not blank the whole
          // dashboard — report this one venue as unconnected and keep going.
          console.error(`Failed to read Stripe account for venue ${venue.id}:`, err?.message || err);
          return { ...base, connected: false, status: "not_connected" as const };
        }
      }));

      res.json(statuses);
    } catch (error: any) {
      console.error("Error fetching venue Stripe status:", error);
      res.status(500).json({ message: "Failed to fetch Stripe status: " + error.message });
    }
  });

  app.post("/api/venue/stripe/dashboard-link", isAuthenticated, async (req: any, res) => {
    try {
      const venue = await getOwnedVenue(req, req.body?.venueId);
      if (!venue) {
        return res.status(404).json({ message: "That venue is not available on your account" });
      }
      if (!venue.stripeAccountId) {
        return res.status(400).json({ message: "No Stripe account connected yet. Connect this venue first." });
      }

      const loginLink = await stripe.accounts.createLoginLink(venue.stripeAccountId);
      res.json({ url: loginLink.url });
    } catch (error: any) {
      console.error("Error creating venue Stripe dashboard link:", error);
      res.status(500).json({ message: "Couldn't open the Stripe dashboard. Finish onboarding first, then try again." });
    }
  });

  // Review routes
  /**
   * Every review belonging to a set of experiences, newest first, with the
   * reviewer's name and the event it came from.
   *
   * One review, two destinations: the same "how was it?" a participant leaves
   * on an event rolls up to the venue's public page and to the organiser's
   * public profile. There is no second review flow to fill in.
   */
  const collectReviewsForExperiences = async (experienceIds: string[]) => {
    if (!experienceIds.length) return [];

    const rows = await db
      .select({ review: reviews, experience: experiences, author: users })
      .from(reviews)
      .leftJoin(experiences, eq(reviews.experienceId, experiences.id))
      .leftJoin(users, eq(reviews.userId, users.id))
      .where(inArray(reviews.experienceId, experienceIds))
      .orderBy(desc(reviews.createdAt));

    return rows.map((row) => ({
      id: row.review.id,
      rating: row.review.rating,
      comment: row.review.comment,
      createdAt: row.review.createdAt,
      reply: row.review.reply,
      repliedAt: row.review.repliedAt,
      experienceId: row.review.experienceId,
      experienceTitle: row.experience?.title ?? null,
      // A first name is enough to make a review feel like a person; a full
      // name and an email address are not the reviewer's to give away here.
      authorId: row.author?.id ?? null,
      authorName: row.author?.firstName || "Participant",
      authorAvatarUrl: row.author?.profileImageUrl ?? null,
    }));
  };

  /** Public review score and reviews for one venue. */
  app.get("/api/venues/:id/reviews", async (req, res) => {
    try {
      const venue = await storage.getVenue(req.params.id);
      if (!venue) return res.status(404).json({ message: "Venue not found" });

      const hosted = await storage.getExperiencesByVenueIds([venue.id]);
      const collected = await collectReviewsForExperiences(hosted.map((row: any) => row.id));
      res.json({ score: summariseReviewScore(collected), reviews: collected });
    } catch (error) {
      console.error("Error fetching venue reviews:", error);
      res.status(500).json({ message: "Failed to fetch venue reviews" });
    }
  });

  /** Public review score and reviews for one organiser. */
  app.get("/api/users/:id/reviews", async (req, res) => {
    try {
      const hosted = await storage.getExperiencesByCreator(req.params.id);
      const collected = await collectReviewsForExperiences(hosted.map((row: any) => row.id));
      res.json({ score: summariseReviewScore(collected), reviews: collected });
    } catch (error) {
      console.error("Error fetching organiser reviews:", error);
      res.status(500).json({ message: "Failed to fetch organiser reviews" });
    }
  });

  /**
   * The organiser's or the venue's single reply to a review.
   *
   * Only the two parties being scored can answer, and only once. Editing a
   * standing reply is allowed; a second reply is not, because that is a thread.
   */
  app.post("/api/reviews/:id/reply", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const text = typeof req.body?.reply === "string" ? req.body.reply.trim() : "";
      if (!text) return res.status(400).json({ message: "Write a reply first" });
      if (text.length > 1000) {
        return res.status(400).json({ message: "Keep the reply under 1000 characters" });
      }

      const [existing] = await db.select().from(reviews).where(eq(reviews.id, req.params.id));
      if (!existing) return res.status(404).json({ message: "Review not found" });

      const experience = await storage.getExperience(existing.experienceId);
      if (!experience) return res.status(404).json({ message: "Experience not found" });

      const isOrganiser = experience.creatorId === userId;
      const venue = (experience as any).linkedVenueId
        ? await storage.getVenue((experience as any).linkedVenueId)
        : undefined;
      const isVenueOwner = !!venue && venue.createdBy === userId;

      if (!isOrganiser && !isVenueOwner && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Only the organiser or the venue can reply to this review" });
      }

      const [updated] = await db
        .update(reviews)
        .set({ reply: text, repliedAt: new Date(), repliedBy: userId })
        .where(eq(reviews.id, req.params.id))
        .returning();

      res.json(updated);
    } catch (error) {
      console.error("Error replying to review:", error);
      res.status(500).json({ message: "Failed to reply to review" });
    }
  });

  // ── Attendance milestones ─────────────────────────────────────────────
  //
  // "Come to 10 of my runs and the t-shirt is yours." Defined against the
  // organiser rather than an event, because that is what the reward is about.

  /** The organiser's own attendance rewards. */
  app.get("/api/creator/attendance-milestones", isAuthenticated, async (req: any, res) => {
    try {
      const creatorId = resolveCurrentUserId(req);
      if (!creatorId) return res.status(401).json({ message: "Unauthorized" });

      const milestones = await db
        .select()
        .from(creatorAttendanceMilestones)
        .where(eq(creatorAttendanceMilestones.creatorId, creatorId))
        .orderBy(creatorAttendanceMilestones.target);

      res.json(milestones);
    } catch (error) {
      console.error("Error fetching attendance milestones:", error);
      res.status(500).json({ message: "Failed to fetch attendance milestones" });
    }
  });

  app.post("/api/creator/attendance-milestones", isAuthenticated, async (req: any, res) => {
    try {
      const creatorId = resolveCurrentUserId(req);
      if (!creatorId) return res.status(401).json({ message: "Unauthorized" });

      const target = Number(req.body?.target);
      if (!Number.isInteger(target) || target < 1 || target > 200) {
        return res.status(400).json({ message: "How many events should it take? Pick a number from 1 to 200." });
      }

      const rewardType = req.body?.rewardType === "instant" ? "instant" : "manual";
      const rewardDescription = String(req.body?.rewardDescription || "").trim();
      if (!rewardDescription) {
        return res.status(400).json({ message: "Describe what they get" });
      }

      const fulfillmentInstructions = String(req.body?.fulfillmentInstructions || "").trim();
      // A manual reward the organiser hands over needs to say how. Without it
      // the participant unlocks something and is told nothing.
      if (rewardType === "manual" && !fulfillmentInstructions) {
        return res.status(400).json({
          message: "Tell them how to claim it, for example \"message me on WhatsApp: <link>\"",
        });
      }

      const [created] = await db
        .insert(creatorAttendanceMilestones)
        .values({
          creatorId,
          target,
          rewardType,
          rewardDescription,
          fulfillmentInstructions: fulfillmentInstructions || null,
        })
        .returning();

      res.status(201).json(created);
    } catch (error) {
      console.error("Error creating attendance milestone:", error);
      res.status(500).json({ message: "Failed to create attendance milestone" });
    }
  });

  app.patch("/api/creator/attendance-milestones/:id", isAuthenticated, async (req: any, res) => {
    try {
      const creatorId = resolveCurrentUserId(req);
      if (!creatorId) return res.status(401).json({ message: "Unauthorized" });

      const [existing] = await db
        .select()
        .from(creatorAttendanceMilestones)
        .where(eq(creatorAttendanceMilestones.id, req.params.id));
      if (!existing) return res.status(404).json({ message: "Milestone not found" });
      if (existing.creatorId !== creatorId) return res.status(403).json({ message: "Access denied" });

      const updates: Record<string, any> = { updatedAt: new Date() };
      if (req.body?.active !== undefined) updates.active = !!req.body.active;
      if (req.body?.rewardDescription !== undefined) {
        const description = String(req.body.rewardDescription).trim();
        if (!description) return res.status(400).json({ message: "Describe what they get" });
        updates.rewardDescription = description;
      }
      if (req.body?.fulfillmentInstructions !== undefined) {
        updates.fulfillmentInstructions = String(req.body.fulfillmentInstructions).trim() || null;
      }

      const [updated] = await db
        .update(creatorAttendanceMilestones)
        .set(updates)
        .where(eq(creatorAttendanceMilestones.id, req.params.id))
        .returning();

      res.json(updated);
    } catch (error) {
      console.error("Error updating attendance milestone:", error);
      res.status(500).json({ message: "Failed to update attendance milestone" });
    }
  });

  /** Everyone who has reached one of this organiser's rewards. */
  app.get("/api/creator/attendance-unlocks", isAuthenticated, async (req: any, res) => {
    try {
      const creatorId = resolveCurrentUserId(req);
      if (!creatorId) return res.status(401).json({ message: "Unauthorized" });

      const rows = await db
        .select({ unlock: attendanceMilestoneUnlocks, milestone: creatorAttendanceMilestones, person: users })
        .from(attendanceMilestoneUnlocks)
        .leftJoin(creatorAttendanceMilestones, eq(attendanceMilestoneUnlocks.milestoneId, creatorAttendanceMilestones.id))
        .leftJoin(users, eq(attendanceMilestoneUnlocks.userId, users.id))
        .where(eq(creatorAttendanceMilestones.creatorId, creatorId))
        .orderBy(desc(attendanceMilestoneUnlocks.unlockedAt));

      res.json(rows.map((row) => ({
        id: row.unlock.id,
        userId: row.unlock.userId,
        personName: [row.person?.firstName, row.person?.lastName].filter(Boolean).join(" ") || null,
        personEmail: row.person?.email ?? null,
        attendedCount: row.unlock.attendedCount,
        status: row.unlock.status,
        notes: row.unlock.notes,
        unlockedAt: row.unlock.unlockedAt,
        target: row.milestone?.target ?? null,
        rewardType: row.milestone?.rewardType ?? null,
        rewardDescription: row.milestone?.rewardDescription ?? null,
      })));
    } catch (error) {
      console.error("Error fetching attendance unlocks:", error);
      res.status(500).json({ message: "Failed to fetch attendance unlocks" });
    }
  });

  app.patch("/api/creator/attendance-unlocks/:id", isAuthenticated, async (req: any, res) => {
    try {
      const creatorId = resolveCurrentUserId(req);
      if (!creatorId) return res.status(401).json({ message: "Unauthorized" });

      const status = req.body?.status;
      if (status !== "unlocked" && status !== "fulfilled") {
        return res.status(400).json({ message: "Status must be unlocked or fulfilled" });
      }

      const [row] = await db
        .select({ unlock: attendanceMilestoneUnlocks, milestone: creatorAttendanceMilestones })
        .from(attendanceMilestoneUnlocks)
        .leftJoin(creatorAttendanceMilestones, eq(attendanceMilestoneUnlocks.milestoneId, creatorAttendanceMilestones.id))
        .where(eq(attendanceMilestoneUnlocks.id, req.params.id));
      if (!row) return res.status(404).json({ message: "Unlock not found" });
      if (row.milestone?.creatorId !== creatorId) return res.status(403).json({ message: "Access denied" });

      const [updated] = await db
        .update(attendanceMilestoneUnlocks)
        .set({
          status,
          notes: req.body?.notes !== undefined ? String(req.body.notes).trim() || null : row.unlock.notes,
          fulfilledAt: status === "fulfilled" ? new Date() : null,
          fulfilledBy: status === "fulfilled" ? creatorId : null,
        })
        .where(eq(attendanceMilestoneUnlocks.id, req.params.id))
        .returning();

      res.json(updated);
    } catch (error) {
      console.error("Error updating attendance unlock:", error);
      res.status(500).json({ message: "Failed to update attendance unlock" });
    }
  });

  /**
   * The signed-in participant's own attendance and reward progress.
   *
   * With no organiser named it answers "how many events have I been to";
   * with one it also answers "and how many of theirs", which is the number
   * the reward is actually about.
   */
  app.get("/api/me/attendance", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const creatorId = req.query.creatorId ? String(req.query.creatorId) : null;
      const counts = await getAttendanceCounts(userId, creatorId);
      const milestones = creatorId ? await getMilestoneProgress(userId, creatorId) : [];

      res.json({ ...counts, milestones });
    } catch (error) {
      console.error("Error fetching attendance:", error);
      res.status(500).json({ message: "Failed to fetch attendance" });
    }
  });

  /** Every organiser this person has attended, with their reward progress. */
  app.get("/api/me/reward-progress", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const mine = await storage.getUserBookings(userId);
      const attended = mine.filter((booking: any) => isActiveParticipantBooking(booking.status));

      const creatorIds = new Set<string>();
      for (const booking of attended) {
        const experience = await storage.getExperience(booking.experienceId);
        if (experience?.creatorId) creatorIds.add(experience.creatorId);
      }

      const organisers = [];
      for (const creatorId of Array.from(creatorIds)) {
        const milestones = await getMilestoneProgress(userId, creatorId);
        if (!milestones.length) continue;
        const profile = await storage.getCreatorProfileByUserId(creatorId);
        organisers.push({
          creatorId,
          organiserName: profile?.displayName || "Organiser",
          attended: milestones[0]?.attended ?? 0,
          milestones,
        });
      }

      const counts = await getAttendanceCounts(userId, null);
      res.json({ platformWide: counts.platformWide, organisers });
    } catch (error) {
      console.error("Error fetching reward progress:", error);
      res.status(500).json({ message: "Failed to fetch reward progress" });
    }
  });

  /** An event is open for review once it has finished. */
  const experienceHasFinished = (experience: any): boolean => {
    const ends = experience?.endDate || experience?.startDate;
    if (!ends) return false;
    const end = new Date(ends);
    if (Number.isNaN(end.getTime())) return false;
    // The stored date is the day, not the finishing time, so an event is
    // reviewable from the end of the day it ran on.
    end.setHours(23, 59, 59, 999);
    return end.getTime() < Date.now();
  };

  /**
   * Events this person went to and has not reviewed yet.
   *
   * The rating on an event page had no way of ever being written to: the table
   * and the endpoint existed, but nothing asked anyone. This is the nudge.
   */
  app.get("/api/me/reviewable", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const bookings = await storage.getUserBookings(userId);
      const attended = bookings.filter((booking: any) => isActiveParticipantBooking(booking.status));
      if (!attended.length) return res.json({ pending: [] });

      const seen = new Set<string>();
      const pending: any[] = [];

      for (const booking of attended) {
        if (!booking.experienceId || seen.has(booking.experienceId)) continue;
        seen.add(booking.experienceId);

        // getUserBookings returns bare booking rows, with no experience joined.
        const experience = await storage.getExperience(booking.experienceId);
        if (!experience || !experienceHasFinished(experience)) continue;
        if (experience.status === "cancelled") continue;

        const existing = await storage.getReviewsByExperience(experience.id);
        if (existing.some((review: any) => review.userId === userId)) continue;

        pending.push({
          experienceId: experience.id,
          title: experience.title,
          coverImageUrl: experience.coverImageUrl,
          location: experience.location,
          startDate: experience.startDate,
          endDate: experience.endDate,
        });
      }

      res.json({ pending });
    } catch (error) {
      console.error("Error fetching reviewable experiences:", error);
      res.status(500).json({ message: "Failed to fetch reviewable experiences" });
    }
  });

  /**
   * Leave a review.
   *
   * This previously took whatever it was handed and wrote it: any rating, on
   * any event, by anyone signed in, as many times as they liked. A review now
   * has to come from someone who actually went, after the event has happened,
   * and only once.
   */
  app.post("/api/reviews", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const experienceId = String(req.body?.experienceId || "").trim();
      if (!experienceId) {
        return res.status(400).json({ message: "Which experience is this review for?" });
      }

      const rating = Number(req.body?.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        return res.status(400).json({ message: "Give the experience a rating from 1 to 5 stars" });
      }

      const comment = typeof req.body?.comment === "string" ? req.body.comment.trim() : "";
      if (comment.length > 2000) {
        return res.status(400).json({ message: "That review is too long — keep it under 2000 characters" });
      }

      const experience = await storage.getExperience(experienceId);
      if (!experience) return res.status(404).json({ message: "Experience not found" });

      if (!experienceHasFinished(experience)) {
        return res.status(400).json({ message: "You can review this once the event has finished" });
      }

      const bookings = await storage.getBookingsByExperience(experienceId);
      const attended = bookings.some((booking: any) =>
        booking.userId === userId && isActiveParticipantBooking(booking.status));
      if (!attended) {
        return res.status(403).json({ message: "Only people who joined this experience can review it" });
      }

      const existing = await storage.getReviewsByExperience(experienceId);
      if (existing.some((review: any) => review.userId === userId)) {
        return res.status(409).json({ message: "You have already reviewed this experience" });
      }

      const review = await storage.createReview({
        experienceId,
        userId,
        rating,
        comment: comment || null,
      } as any);
      res.status(201).json(review);
    } catch (error) {
      console.error("Error creating review:", error);
      res.status(500).json({ message: "Failed to create review" });
    }
  });

  // ============================================================================
  // PAYMENT ENGINE — SPLIT RECIPIENTS & PAYOUT MANAGEMENT
  // ============================================================================

  // GET /api/experiences/:id/split-recipients — read payout routing for an experience
  app.get("/api/experiences/:id/split-recipients", isAuthenticated, async (req: any, res) => {
    try {
      const recipients = await storage.getSplitRecipientsByExperience(req.params.id);
      res.json(recipients);
    } catch (error) {
      console.error("Error fetching split recipients:", error);
      res.status(500).json({ message: "Failed to fetch split recipients" });
    }
  });

  // PUT /api/experiences/:id/split-recipients — set/replace all payout routing rows
  // Body: Array<{ recipientType, userId?, stripeAccountId?, splitMode, splitValue, currency?, priority? }>
  app.put("/api/experiences/:id/split-recipients", isAuthenticated, async (req: any, res) => {
    try {
      const isAdmin = await checkIsAdmin(req);
      const experienceId = req.params.id;

      // Allow creator or admin
      const experience = await storage.getExperience(experienceId);
      if (!experience) return res.status(404).json({ message: "Experience not found" });

      const userId = req.user.claims.sub;
      if (!isAdmin && experience.creatorId !== userId) {
        return res.status(403).json({ message: "Unauthorized" });
      }

      const recipientsInput: any[] = Array.isArray(req.body) ? req.body : [];
      await storage.deleteSplitRecipientsByExperience(experienceId);

      if (recipientsInput.length > 0) {
        await storage.createSplitRecipients(
          recipientsInput.map((r) => ({ ...r, experienceId }))
        );
      }

      const saved = await storage.getSplitRecipientsByExperience(experienceId);
      res.json(saved);
    } catch (error) {
      console.error("Error saving split recipients:", error);
      res.status(500).json({ message: "Failed to save split recipients" });
    }
  });

  // GET /api/experiences/:id/scheduled-payout — read the 7-day payout record
  app.get("/api/experiences/:id/scheduled-payout", isAuthenticated, async (req: any, res) => {
    try {
      const payout = await storage.getScheduledPayoutByExperience(req.params.id);
      res.json(payout ?? null);
    } catch (error) {
      console.error("Error fetching scheduled payout:", error);
      res.status(500).json({ message: "Failed to fetch scheduled payout" });
    }
  });

  // POST /api/experiences/:id/scheduled-payout/retry — admin can reset a failed payout
  app.post("/api/experiences/:id/scheduled-payout/retry", isAuthenticated, async (req: any, res) => {
    try {
      const isAdmin = await checkIsAdmin(req);
      if (!isAdmin) return res.status(403).json({ message: "Admin only" });

      const payout = await storage.getScheduledPayoutByExperience(req.params.id);
      if (!payout) return res.status(404).json({ message: "No scheduled payout found" });

      const updated = await storage.updateScheduledPayout(payout.id, {
        status: "pending",
        errorMessage: null,
        processedAt: null,
      });

      res.json(updated);
    } catch (error) {
      console.error("Error resetting payout:", error);
      res.status(500).json({ message: "Failed to reset payout" });
    }
  });

  // ============================================================================
  // VENUE ROUTES
  // ============================================================================

  // List all venues (public - returns only approved venues by default)
  app.get("/api/venues", async (req, res) => {
    try {
      const { location } = req.query;
      // Public endpoint — always return only admin-approved venues.
      // Pending/rejected venues are never visible to the public.
      const venues = await storage.getVenues({
        approved: true,
        location: location as string,
      });
      res.json(publicVenues(venues));
    } catch (error) {
      console.error("Error fetching venues:", error);
      res.status(500).json({ message: "Failed to fetch venues" });
    }
  });

  // Get user's own venues (protected - returns all statuses for owner)
  app.get("/api/user/venues", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      // A removed (archived) venue is kept only for its records.
      const venues = (await storage.getVenuesByCreator(userId)).filter((venue) => !venue.archivedAt);
      res.json(stripVenuePricingAll(venues));
    } catch (error) {
      console.error("Error fetching user venues:", error);
      res.status(500).json({ message: "Failed to fetch venues" });
    }
  });

  app.get("/api/user/service-providers", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);

      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const services = await storage.getServiceProviders();
      res.json(services.filter((service) => service.createdBy === userId));
    } catch (error) {
      console.error("Error fetching user service providers:", error);
      res.status(500).json({ message: "Failed to fetch service provider profiles" });
    }
  });

  // Get authenticated user's venues (alias for creator dashboard)
  app.get("/api/venues/my", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const venues = (await storage.getVenuesByCreator(userId)).filter((venue) => !venue.archivedAt);
      res.json(stripVenuePricingAll(venues));
    } catch (error) {
      console.error("Error fetching my venues:", error);
      res.status(500).json({ message: "Failed to fetch venues" });
    }
  });

  // Get venue for editing (protected - allows owner/admin to access draft venues)
  /**
   * A venue's published add-on prices.
   *
   * Readable by any signed-in organiser, which is the point: the price has to
   * reach the person building the event, or they go back to guessing it. Only
   * items the venue currently offers are returned — switching one off takes it
   * out of new events without deleting the price from existing ones.
   */
  app.get("/api/venues/:id/addon-catalog", isAuthenticated, async (req: any, res) => {
    try {
      const venue = await storage.getVenue(req.params.id);
      if (!venue) {
        return res.status(404).json({ message: "Venue not found" });
      }
      const catalog = Array.isArray((venue as any).addonCatalog) ? (venue as any).addonCatalog : [];
      res.json(catalog.filter((item: any) => item?.active !== false));
    } catch (error) {
      console.error("Error fetching venue add-on catalog:", error);
      res.status(500).json({ message: "Failed to fetch add-on catalog" });
    }
  });

  app.get("/api/venues/:id/edit", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const venue = await storage.getVenue(req.params.id);
      
      if (!venue) {
        return res.status(404).json({ message: "Venue not found" });
      }

      // Check if user is owner or admin
      if (venue.createdBy !== userId && !isAdmin) {
        return res.status(403).json({ message: "You don't have permission to edit this venue" });
      }

      res.json(stripVenuePricing(venue));
    } catch (error) {
      console.error("Error fetching venue for editing:", error);
      res.status(500).json({ message: "Failed to fetch venue" });
    }
  });

  // Get venue by slug or ID (public - returns only approved venues)
  app.get("/api/venues/:slug", async (req, res) => {
    try {
      // Try to fetch by slug first, fallback to ID for backward compatibility
      let venue = await storage.getVenueBySlug(req.params.slug);
      
      // If not found by slug, try by ID (for backward compatibility)
      if (!venue) {
        venue = await storage.getVenue(req.params.slug);
      }
      
      if (!venue) {
        return res.status(404).json({ message: "Venue not found" });
      }
      
      // Only return approved venues (public access)
      if (venue.status !== "approved" || !venue.approved) {
        return res.status(404).json({ message: "Venue not found" });
      }
      
      res.json(publicVenue(venue));
    } catch (error) {
      console.error("Error fetching venue:", error);
      res.status(500).json({ message: "Failed to fetch venue" });
    }
  });

  // Public venue page endpoint - fetch by slug or ID
  // Allows owners to view their own draft venues
  app.get("/api/v/:slugOrId", async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub || (process.env.NODE_ENV === 'development' ? "45788955" : null);
      
      // Try to find venue by slug first, then by ID
      let venue = await storage.getVenueBySlug(req.params.slugOrId);
      if (!venue) {
        venue = await storage.getVenue(req.params.slugOrId);
      }
      
      if (!venue) {
        return res.status(404).json({ message: "Venue not found" });
      }
      
      // For approved venues, anyone can view
      if (venue.status === "approved" && venue.approved) {
        return res.json(publicVenue(venue));
      }
      
      // For non-approved venues, only the owner can view
      if (userId && venue.createdBy === userId) {
        return res.json(publicVenue(venue));
      }
      
      // Otherwise, venue is not accessible
      return res.status(404).json({ message: "Venue not found" });
    } catch (error) {
      console.error("Error fetching venue by slug/id:", error);
      res.status(500).json({ message: "Failed to fetch venue" });
    }
  });

  // Get experiences hosted at a specific venue (public endpoint)
  app.get("/api/venues/:venueId/experiences", async (req, res) => {
    try {
      // Hidden events (an admin's test, a paid open slot time) are never listed.
      const experiences = (await storage.getExperiencesByVenue(req.params.venueId))
        .filter((event: any) => event.hiddenFromPublic !== true);
      res.json(experiences);
    } catch (error) {
      console.error("Error fetching venue experiences:", error);
      res.status(500).json({ message: "Failed to fetch venue experiences" });
    }
  });

  // Create venue (protected - creates draft venue by default)
  /** A whole number, or null. Blank strings and rubbish both mean "not set". */
  function toOptionalInt(value: unknown): number | null {
    if (value === null || value === undefined || value === "") return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : null;
  }

  /**
   * A venue's add-on catalog, cleaned.
   *
   * The price is the load-bearing field — it is what the venue is actually
   * paid — so a row without a usable one is dropped rather than stored as
   * zero, which would read as "free" on every event that picked it.
   */
  function normaliseVenueAddonCatalog(value: unknown): any[] {
    if (!Array.isArray(value)) return [];
    return value
      .map((entry: any, index: number) => {
        const name = String(entry?.name ?? "").trim();
        const venuePrice = Number(entry?.venuePrice);
        if (!name || !Number.isFinite(venuePrice) || venuePrice <= 0) return null;
        return {
          id: String(entry?.id ?? `addon-${index}`),
          name,
          description: String(entry?.description ?? "").trim() || undefined,
          venuePrice: Math.round(venuePrice * 100) / 100,
          // Off the counter price, for anyone buying it with a ticket. Always
          // written, so "no discount" is a zero the venue chose, not a gap.
          discountPct: normalizeAddonDiscountPct(entry?.discountPct),
          unit: String(entry?.unit ?? "").trim() || undefined,
          groupDiscountNote: String(entry?.groupDiscountNote ?? "").trim() || undefined,
          active: entry?.active !== false,
        };
      })
      .filter(Boolean) as any[];
  }

  /**
   * Carries a venue's new price or discount onto the events offering its
   * products.
   *
   * A ticket stores the amounts checkout charges, so a catalog change that
   * stopped at the venue's profile would leave every event selling at the old
   * price. Events that have ended are left alone, and a booking already made
   * keeps the price it was made at — that is copied onto the booking.
   */
  async function repriceAddonsFromVenueCatalog(venueId: string, catalog: unknown): Promise<void> {
    const items = Array.isArray(catalog) ? catalog : [];
    const now = Date.now();

    const events = await storage.getExperiencesByVenueIds([venueId]);
    for (const event of events) {
      if (event.status === "cancelled") continue;
      const ends = event.endDate ?? event.startDate;
      if (ends && new Date(ends).getTime() < now) continue;
      const { skus, changed } = syncSkuAddonsWithCatalog((event as any).ticketSkus, items);
      if (changed) await storage.updateExperience(event.id, { ticketSkus: skus } as any);
    }

    const drafts = await storage.getExperienceDraftsByVenue(venueId);
    for (const draft of drafts) {
      const { skus, changed } = syncSkuAddonsWithCatalog((draft as any).ticketSkus, items);
      if (changed) await storage.updateExperienceDraft(draft.id, draft.creatorId, { ticketSkus: skus } as any);
    }
  }

  app.post("/api/venues", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }
      
      // Generate unique slug from venue name and city
      let baseSlug = generateVenueSlug(req.body.name, req.body.city);
      let slug = baseSlug;
      let counter = 1;
      
      // Check for slug uniqueness and append number if needed
      let existingVenue = await storage.getVenueBySlug(slug);
      while (existingVenue) {
        slug = `${baseSlug}-${counter}`;
        existingVenue = await storage.getVenueBySlug(slug);
        counter++;
      }
      
      // Prepare venue data with ALL fields from request body.
      // This endpoint always creates a DRAFT (incomplete by nature), so the NOT NULL
      // columns get safe fallbacks and full validation is deferred to Submit for Review.
      const venuePayload = {
        // Required (NOT NULL) columns — fall back so a partial draft can still save
        name: (typeof req.body.name === 'string' && req.body.name.trim()) || 'Untitled venue',
        city: normalizeCityName(req.body.city) || '',
        description: req.body.description || '',
        venueType: req.body.venueType || 'multi_day',
        capacity: req.body.capacity != null && req.body.capacity !== '' ? Number(req.body.capacity) : 0,
        standingCapacity: req.body.standingCapacity ?? null,
        seatedCapacity: req.body.seatedCapacity ?? null,
        location: req.body.location || '',
        
        // Basic optional fields
        tagline: req.body.tagline || null,
        friendlyAddress: req.body.friendlyAddress || null,
        logoUrl: req.body.logoUrl || null,
        website: req.body.website || null,
        instagram: req.body.instagram || null,
        videoUrl: req.body.videoUrl || null,
        
        // Geographic fields
        latitude: req.body.latitude ?? null,
        longitude: req.body.longitude ?? null,
        region: req.body.region || null,
        timezone: req.body.timezone || null,
        
        // Categorization arrays (ensure proper array format)
        categories: Array.isArray(req.body.categories) ? req.body.categories : [],
        vibes: Array.isArray(req.body.vibes) ? req.body.vibes : [],
        amenities: Array.isArray(req.body.amenities) ? req.body.amenities : [],
        customAmenities: Array.isArray(req.body.customAmenities) ? req.body.customAmenities : [],
        servicesOffered: Array.isArray(req.body.servicesOffered) ? req.body.servicesOffered : [],
        customServicesOffered: Array.isArray(req.body.customServicesOffered) ? req.body.customServicesOffered : [],
        
        // Media fields (legacy)
        coverImageUrl: req.body.coverImageUrl || null,
        galleryImages: Array.isArray(req.body.galleryImages) ? req.body.galleryImages : [],
        
        // Media fields (new JSONB structure)
        coverImages: Array.isArray(req.body.coverImages) ? req.body.coverImages : [],
        galleryImagesJsonb: Array.isArray(req.body.galleryImagesJsonb) ? req.body.galleryImagesJsonb : [],
        
        // Services JSONB
        services: Array.isArray(req.body.services) ? req.body.services : [],
        
        cancellationPolicy: req.body.cancellationPolicy || null,
        
        
        // New Page 10 Terms fields
        termsAndConditionsUrl: req.body.termsAndConditionsUrl || null,
        houseRules: req.body.houseRules || null,
        damagePolicy: req.body.damagePolicy || null,
        termsConfirmed: req.body.termsConfirmed ?? false,
        
        // Business fields
        approvalMode: req.body.approvalMode || null,
        commercialModel: req.body.commercialModel || null,
        
        // Availability integration
        googleCalendarConnected: req.body.googleCalendarConnected ?? false,
        googleCalendarId: req.body.googleCalendarId || null,
        featuredWeeksToFill: Array.isArray(req.body.featuredWeeksToFill) ? req.body.featuredWeeksToFill : [],
        
        // Contact & Social
        contactPerson: req.body.contactPerson || null,
        contactEmail: req.body.contactEmail || null,
        contactPhone: req.body.contactPhone || null,
        facebook: req.body.facebook || null,
        youtube: req.body.youtube || null,
        whatsapp: req.body.whatsapp || null,
        skype: req.body.skype || null,
        
        // Templates & Defaults (JSONB)
        venueRoles: Array.isArray(req.body.venueRoles) ? req.body.venueRoles : [],
        venueRoomTypes: Array.isArray(req.body.venueRoomTypes) ? req.body.venueRoomTypes : [],
        defaultItinerary: Array.isArray(req.body.defaultItinerary) ? req.body.defaultItinerary : [],
        displayPrefs: req.body.displayPrefs || {},

        // Self-reported open time and standing preferences. Sanitised rather
        // than trusted: these feed the matcher, and an id it does not know is
        // a row that silently never matches anything.
        quietSlots: sanitiseQuietSlots(req.body.quietSlots),
        openPeriods: sanitiseOpenPeriods(req.body.openPeriods),
        blackoutPeriods: sanitiseOpenPeriods(req.body.blackoutPeriods),
        preferredGroupMin: toOptionalInt(req.body.preferredGroupMin),
        preferredGroupMax: toOptionalInt(req.body.preferredGroupMax),
        preferredCreatorCategories: sanitiseCategories(req.body.preferredCreatorCategories),
        preferredVibes: sanitiseVibes(req.body.preferredVibes),
        preferredTripLengths: sanitiseTripLengths(req.body.preferredTripLengths),
        openToPerks: req.body.openToPerks === true,
        openToPromoters: req.body.openToPromoters === true,
        addonCatalog: normaliseVenueAddonCatalog(req.body.addonCatalog),
        
        // System fields
        slug,
        createdBy: userId,
        status: 'draft' as const,
        approved: false,
      };
      
      // Drafts are saved leniently — never block on incomplete fields. The full
      // extendedInsertVenueSchema is enforced client-side before Submit for Review.
      // Coerce/strip known fields where the partial schema can, but always save.
      const parsed = extendedInsertVenueSchema.partial().safeParse(venuePayload);
      const venueData = (parsed.success ? { ...venuePayload, ...parsed.data } : venuePayload) as any;

      console.log(`Creating venue draft: ${venueData.name} (${venueData.venueType})`);

      const venue = await storage.createVenue(venueData);
      res.json(stripVenuePricing(venue));
    } catch (error) {
      console.error("Error creating venue:", error);
      res.status(500).json({ message: "Failed to create venue" });
    }
  });

  // Update venue (protected - owner or admin only)
  app.put("/api/venues/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      // Get venue to check ownership
      const existingVenue = await storage.getVenue(req.params.id);
      if (!existingVenue) {
        return res.status(404).json({ message: "Venue not found" });
      }

      // Check if user is owner or admin
      if (existingVenue.createdBy !== userId && !isAdmin) {
        return res.status(403).json({ message: "Only the venue owner or admin can edit this venue" });
      }

      // Explicitly map ALL fields from request body (prevent silent drops)
      const updatePayload = {
        // Required fields (merge with existing if not provided)
        name: req.body.name ?? existingVenue.name,
        city: req.body.city !== undefined ? (normalizeCityName(req.body.city) || existingVenue.city) : existingVenue.city,
        description: req.body.description ?? existingVenue.description,
        venueType: req.body.venueType ?? existingVenue.venueType,
        capacity: req.body.capacity ?? existingVenue.capacity,
        standingCapacity: req.body.standingCapacity !== undefined ? req.body.standingCapacity : existingVenue.standingCapacity,
        seatedCapacity: req.body.seatedCapacity !== undefined ? req.body.seatedCapacity : existingVenue.seatedCapacity,
        location: req.body.location ?? existingVenue.location,
        
        // Basic optional fields
        tagline: req.body.tagline !== undefined ? (req.body.tagline || null) : existingVenue.tagline,
        friendlyAddress: req.body.friendlyAddress !== undefined ? (req.body.friendlyAddress || null) : existingVenue.friendlyAddress,
        logoUrl: req.body.logoUrl !== undefined ? (req.body.logoUrl || null) : existingVenue.logoUrl,
        website: req.body.website !== undefined ? (req.body.website || null) : existingVenue.website,
        instagram: req.body.instagram !== undefined ? (req.body.instagram || null) : existingVenue.instagram,
        videoUrl: req.body.videoUrl !== undefined ? (req.body.videoUrl || null) : existingVenue.videoUrl,
        
        // Geographic fields
        latitude: req.body.latitude !== undefined ? req.body.latitude : existingVenue.latitude,
        longitude: req.body.longitude !== undefined ? req.body.longitude : existingVenue.longitude,
        region: req.body.region !== undefined ? (req.body.region || null) : existingVenue.region,
        timezone: req.body.timezone !== undefined ? (req.body.timezone || null) : existingVenue.timezone,
        
        // Categorization arrays (ensure proper array format)
        categories: req.body.categories !== undefined ? (Array.isArray(req.body.categories) ? req.body.categories : []) : existingVenue.categories,
        vibes: req.body.vibes !== undefined ? (Array.isArray(req.body.vibes) ? req.body.vibes : []) : existingVenue.vibes,
        amenities: req.body.amenities !== undefined ? (Array.isArray(req.body.amenities) ? req.body.amenities : []) : existingVenue.amenities,
        customAmenities: req.body.customAmenities !== undefined ? (Array.isArray(req.body.customAmenities) ? req.body.customAmenities : []) : existingVenue.customAmenities,
        servicesOffered: req.body.servicesOffered !== undefined ? (Array.isArray(req.body.servicesOffered) ? req.body.servicesOffered : []) : existingVenue.servicesOffered,
        customServicesOffered: req.body.customServicesOffered !== undefined ? (Array.isArray(req.body.customServicesOffered) ? req.body.customServicesOffered : []) : existingVenue.customServicesOffered,
        
        // Media fields (legacy)
        coverImageUrl: req.body.coverImageUrl !== undefined ? (req.body.coverImageUrl || null) : existingVenue.coverImageUrl,
        galleryImages: req.body.galleryImages !== undefined ? (Array.isArray(req.body.galleryImages) ? req.body.galleryImages : []) : existingVenue.galleryImages,
        
        // Media fields (new JSONB structure)
        coverImages: req.body.coverImages !== undefined ? (Array.isArray(req.body.coverImages) ? req.body.coverImages : []) : existingVenue.coverImages,
        galleryImagesJsonb: req.body.galleryImagesJsonb !== undefined ? (Array.isArray(req.body.galleryImagesJsonb) ? req.body.galleryImagesJsonb : []) : existingVenue.galleryImagesJsonb,
        
        // Services JSONB
        services: req.body.services !== undefined ? (Array.isArray(req.body.services) ? req.body.services : []) : existingVenue.services,
        
        cancellationPolicy: req.body.cancellationPolicy !== undefined ? (req.body.cancellationPolicy || null) : existingVenue.cancellationPolicy,
        
        
        // New Page 10 Terms fields
        termsAndConditionsUrl: req.body.termsAndConditionsUrl !== undefined ? (req.body.termsAndConditionsUrl || null) : existingVenue.termsAndConditionsUrl,
        houseRules: req.body.houseRules !== undefined ? (req.body.houseRules || null) : existingVenue.houseRules,
        damagePolicy: req.body.damagePolicy !== undefined ? (req.body.damagePolicy || null) : existingVenue.damagePolicy,
        termsConfirmed: req.body.termsConfirmed !== undefined ? req.body.termsConfirmed : existingVenue.termsConfirmed,
        
        // Business fields
        approvalMode: req.body.approvalMode !== undefined ? (req.body.approvalMode || null) : existingVenue.approvalMode,
        commercialModel: req.body.commercialModel !== undefined ? (req.body.commercialModel || null) : existingVenue.commercialModel,
        
        // Self-reported open time and standing preferences. `undefined` means
        // the form did not send the field at all — keep what is stored rather
        // than blanking a venue's answers because one step was not opened.
        quietSlots: req.body.quietSlots !== undefined
          ? sanitiseQuietSlots(req.body.quietSlots)
          : existingVenue.quietSlots,
        openPeriods: req.body.openPeriods !== undefined
          ? sanitiseOpenPeriods(req.body.openPeriods)
          : existingVenue.openPeriods,
        blackoutPeriods: req.body.blackoutPeriods !== undefined
          ? sanitiseOpenPeriods(req.body.blackoutPeriods)
          : existingVenue.blackoutPeriods,
        preferredGroupMin: req.body.preferredGroupMin !== undefined
          ? toOptionalInt(req.body.preferredGroupMin)
          : existingVenue.preferredGroupMin,
        preferredGroupMax: req.body.preferredGroupMax !== undefined
          ? toOptionalInt(req.body.preferredGroupMax)
          : existingVenue.preferredGroupMax,
        preferredCreatorCategories: req.body.preferredCreatorCategories !== undefined
          ? sanitiseCategories(req.body.preferredCreatorCategories)
          : existingVenue.preferredCreatorCategories,
        preferredVibes: req.body.preferredVibes !== undefined
          ? sanitiseVibes(req.body.preferredVibes)
          : existingVenue.preferredVibes,
        preferredTripLengths: req.body.preferredTripLengths !== undefined
          ? sanitiseTripLengths(req.body.preferredTripLengths)
          : existingVenue.preferredTripLengths,
        openToPerks: req.body.openToPerks !== undefined
          ? req.body.openToPerks === true
          : existingVenue.openToPerks,
        openToPromoters: req.body.openToPromoters !== undefined
          ? req.body.openToPromoters === true
          : existingVenue.openToPromoters,
        addonCatalog: req.body.addonCatalog !== undefined
          ? normaliseVenueAddonCatalog(req.body.addonCatalog)
          : existingVenue.addonCatalog,

        // Availability integration
        googleCalendarConnected: req.body.googleCalendarConnected !== undefined ? req.body.googleCalendarConnected : existingVenue.googleCalendarConnected,
        googleCalendarId: req.body.googleCalendarId !== undefined ? (req.body.googleCalendarId || null) : existingVenue.googleCalendarId,
        featuredWeeksToFill: req.body.featuredWeeksToFill !== undefined ? (Array.isArray(req.body.featuredWeeksToFill) ? req.body.featuredWeeksToFill : []) : existingVenue.featuredWeeksToFill,
        
        // Contact & Social
        contactPerson: req.body.contactPerson !== undefined ? (req.body.contactPerson || null) : existingVenue.contactPerson,
        contactEmail: req.body.contactEmail !== undefined ? (req.body.contactEmail || null) : existingVenue.contactEmail,
        contactPhone: req.body.contactPhone !== undefined ? (req.body.contactPhone || null) : existingVenue.contactPhone,
        facebook: req.body.facebook !== undefined ? (req.body.facebook || null) : existingVenue.facebook,
        youtube: req.body.youtube !== undefined ? (req.body.youtube || null) : existingVenue.youtube,
        whatsapp: req.body.whatsapp !== undefined ? (req.body.whatsapp || null) : existingVenue.whatsapp,
        skype: req.body.skype !== undefined ? (req.body.skype || null) : existingVenue.skype,
        
        // Templates & Defaults (JSONB)
        venueRoles: req.body.venueRoles !== undefined ? (Array.isArray(req.body.venueRoles) ? req.body.venueRoles : []) : existingVenue.venueRoles,
        venueRoomTypes: req.body.venueRoomTypes !== undefined ? (Array.isArray(req.body.venueRoomTypes) ? req.body.venueRoomTypes : []) : existingVenue.venueRoomTypes,
        defaultItinerary: req.body.defaultItinerary !== undefined ? (Array.isArray(req.body.defaultItinerary) ? req.body.defaultItinerary : []) : existingVenue.defaultItinerary,
        displayPrefs: req.body.displayPrefs !== undefined ? (req.body.displayPrefs || {}) : existingVenue.displayPrefs,
        
        // Preserve system fields (never allow user modification)
        slug: existingVenue.slug, // Keep original slug
        createdBy: existingVenue.createdBy, // Keep original creator
      };
      
      // Validate using partial Zod schema (allows partial updates)
      const validationResult = extendedInsertVenueSchema.partial().safeParse(updatePayload);

      // A venue that is not listed yet saves whatever has been typed, exactly as
      // the first save (POST) does. Rejecting it here threw away every later
      // step of an unfinished listing: a blank description or address failed
      // the full schema, the save returned 400 and nothing after the first save
      // ever stuck. Completeness is checked on Submit for Review instead.
      const savesAsDraft = existingVenue.status === 'draft' || existingVenue.status === 'rejected';
      if (!validationResult.success && savesAsDraft) {
        const draftData = venueDraftUpdate(updatePayload, validationResult.error.issues);
        const updatedVenue = await storage.updateVenue(req.params.id, draftData as any);
        if (req.body.addonCatalog !== undefined) {
          try {
            await repriceAddonsFromVenueCatalog(req.params.id, updatedVenue.addonCatalog);
          } catch (error) {
            console.error("Error repricing add-ons from venue catalog:", error);
          }
        }
        return res.json(updatedVenue);
      }

      if (!validationResult.success) {
        const errors = validationResult.error.issues.map(issue => {
          const path = issue.path.join('.');
          return `${path}: ${issue.message}`;
        });
        
        console.log('Venue update validation failed:', errors);

        return res.status(400).json({
          success: false,
          message: `Not saved: ${validationResult.error.issues.map((issue) => issue.message).join('; ')}`,
          errors,
          details: validationResult.error.issues
        });
      }
      
      // Use validated data for update
      const updateData = validationResult.data;

      console.log('Updating venue with validated data, fields updated:', Object.keys(updateData).length);
      
      const updatedVenue = await storage.updateVenue(req.params.id, updateData);

      // The venue's save has succeeded either way; a repricing failure is
      // logged rather than reported as a failed profile update.
      if (req.body.addonCatalog !== undefined) {
        try {
          await repriceAddonsFromVenueCatalog(req.params.id, updatedVenue.addonCatalog);
        } catch (error) {
          console.error("Error repricing add-ons from venue catalog:", error);
        }
      }

      res.json(updatedVenue);
    } catch (error) {
      console.error("Error updating venue:", error);
      res.status(500).json({ message: "Failed to update venue" });
    }
  });

  // ============================================================================
  // VENUE WORKFLOW ROUTES (Submit, Approve, Reject)
  // ============================================================================

  // Submit venue for review (protected - owner only)
  app.patch("/api/venues/:id/submit", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      // Get venue to check ownership
      const venue = await storage.getVenue(req.params.id);
      if (!venue) {
        return res.status(404).json({ message: "Venue not found" });
      }

      // Check if user is owner. An admin may submit it for them.
      if (venue.createdBy !== userId && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Only the venue owner can submit for review" });
      }

      const problems = venueSubmitProblems(venue);
      if (problems.length > 0) {
        return res.status(400).json({
          message: `Almost there. Before submitting: ${problems.join(' ')}`,
          errors: problems,
        });
      }

      // Finishing onboarding approves the venue (Tim, 14 Dec). One an admin
      // rejected or revoked goes back to review instead: @shared/venueAutoApproval.
      const outcome = venueSubmitOutcome(venue);
      if (outcome === 'unchanged') return res.json(venue);
      const updatedVenue = await storage.updateVenue(req.params.id, (outcome === 'approve'
        ? autoApprovedVenueUpdate(new Date())
        : { status: 'pending', approved: false, submittedAt: new Date() }) as any);
      res.json(updatedVenue);
    } catch (error) {
      console.error("Error submitting venue for review:", error);
      res.status(500).json({ message: "Failed to submit venue for review" });
    }
  });

  // ============================================================================
  // ADMIN VENUE ROUTES
  // ============================================================================

  // Get all pending venues for admin review (admin only)
  app.get("/api/admin/venues/pending", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      if (!isAdmin) {
        return res.status(403).json({ message: "Admin access required" });
      }

      const pendingVenues = await storage.getPendingVenues();
      res.json(pendingVenues);
    } catch (error) {
      console.error("Error fetching pending venues:", error);
      res.status(500).json({ message: "Failed to fetch pending venues" });
    }
  });

  // Approve venue (admin only)
  app.patch("/api/venues/:id/approve", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      if (!isAdmin) {
        return res.status(403).json({ message: "Only admins can approve venues" });
      }

      const { reviewNotes } = req.body;
      const venue = await storage.approveVenue(req.params.id, userId, reviewNotes);
      res.json(stripVenuePricing(venue));
    } catch (error) {
      console.error("Error approving venue:", error);
      res.status(500).json({ message: "Failed to approve venue" });
    }
  });

  // Reject venue (admin only)
  app.patch("/api/venues/:id/reject", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      if (!isAdmin) {
        return res.status(403).json({ message: "Only admins can reject venues" });
      }

      const { reviewNotes } = req.body;
      const venue = await storage.rejectVenue(req.params.id, userId, reviewNotes);
      res.json(stripVenuePricing(venue));
    } catch (error) {
      console.error("Error rejecting venue:", error);
      res.status(500).json({ message: "Failed to reject venue" });
    }
  });

  // Resubmit a rejected venue for admin review
  app.patch("/api/venues/:id/resubmit", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const venue = await storage.getVenue(req.params.id);
      if (!venue) return res.status(404).json({ message: "Venue not found" });
      if (venue.createdBy !== userId) return res.status(403).json({ message: "Unauthorized" });
      if (venue.status !== "rejected") {
        return res.status(400).json({ message: "Only rejected venues can be resubmitted" });
      }
      const rejectionCount = (venue.rejectionCount ?? 0) as number;
      if (rejectionCount >= 3) {
        return res.status(400).json({ message: "This venue has been rejected 3 times. Please create a new listing." });
      }
      const updated = await storage.resubmitVenue(req.params.id);
      res.json(updated);
    } catch (error) {
      console.error("Error resubmitting venue:", error);
      res.status(500).json({ message: "Failed to resubmit venue" });
    }
  });

  app.delete("/api/venues/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);

      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      // Get venue to check ownership
      const venue = await storage.getVenue(req.params.id);
      if (!venue) {
        return res.status(404).json({ message: "Venue not found" });
      }

      // Check if user is owner or admin
      if (venue.createdBy !== userId && !isAdmin) {
        return res.status(403).json({ message: "Only the venue owner or admin can delete this venue" });
      }

      // Delete means delete: never a rejection (that made every deleted venue
      // a rejected one that could not be removed). Archived when records
      // still point at it.
      const removal = await removeVenue(req.params.id);
      res.json({ message: venueRemovalMessage(removal), ...removal });
    } catch (error) {
      console.error("Error deleting venue:", error);
      res.status(500).json({ message: "Failed to delete venue" });
    }
  });

  // ============================================================================
  // VENUE AVAILABILITY ROUTES
  // ============================================================================

  // Get venue availability (protected - owner or admin only)
  app.get("/api/venues/:venueId/availability", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      // Verify venue ownership
      const venue = await storage.getVenue(req.params.venueId);
      if (!venue) {
        return res.status(404).json({ message: "Venue not found" });
      }

      if (venue.createdBy !== userId && !isAdmin) {
        return res.status(403).json({ message: "Only the venue owner or admin can view availability" });
      }

      const availability = await storage.getVenueAvailability(req.params.venueId);
      res.json(availability);
    } catch (error) {
      console.error("Error fetching venue availability:", error);
      res.status(500).json({ message: "Failed to fetch availability" });
    }
  });

  // Create venue availability block (protected - owner or admin only)
  app.post("/api/venues/:venueId/availability", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      // Verify venue ownership
      const venue = await storage.getVenue(req.params.venueId);
      if (!venue) {
        return res.status(404).json({ message: "Venue not found" });
      }

      if (venue.createdBy !== userId && !isAdmin) {
        return res.status(403).json({ message: "Only the venue owner or admin can manage availability" });
      }

      // The generated schema wants real Date objects, which JSON cannot carry —
      // every client necessarily sends ISO strings, so this rejected all of
      // them with "Expected date, received string". Coerce instead.
      const validationSchema = insertVenueAvailabilitySchema
        // These identify a block as belonging to an imported feed. The sync
        // owns them; a caller forging one could overwrite a real booking.
        .omit({ externalFeedUrl: true, externalUid: true, source: true })
        .extend({
          // A block covers whole days. Anchoring to UTC midnight keeps a
          // hand-made block comparable with an imported one, whatever
          // timezone the browser sent it from.
          startDate: z.coerce.date().transform(startOfUtcDay),
          endDate: z.coerce.date().transform(startOfUtcDay),
        })
        // Inclusive: a block from the 15th to the 15th is one day, which is a
        // perfectly ordinary thing for a venue to close off. Requiring a
        // strictly later end date made single-day blocks impossible, and it
        // disagreed with imported calendars, where a one-night booking lands
        // with the same start and end.
        .refine((data) => data.startDate <= data.endDate, {
          message: "End date cannot be before start date",
        });

      // venueId comes from the path, never the body — spreading first would
      // let a caller file a block against somebody else's venue.
      const validatedData = validationSchema.parse({
        ...req.body,
        venueId: req.params.venueId,
      });

      // The route decides the source, not the caller. A block labelled
      // ical_import would be deleted as an orphan by the next sync.
      const availability = await storage.createVenueAvailability({
        ...validatedData,
        source: "manual",
      });
      res.json(availability);
    } catch (error) {
      if (error instanceof Error && error.name === 'ZodError') {
        return res.status(400).json({ message: "Invalid data", errors: error });
      }
      console.error("Error creating venue availability:", error);
      res.status(500).json({ message: "Failed to create availability" });
    }
  });

  // Update venue availability block (protected - owner or admin only)
  app.put("/api/venues/availability/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      // Get the availability block to verify venue ownership
      const availabilityBlock = await storage.getVenueAvailabilityById(req.params.id);
      if (!availabilityBlock) {
        return res.status(404).json({ message: "Availability block not found" });
      }

      // Get venue to check ownership
      const venue = await storage.getVenue(availabilityBlock.venueId);
      if (!venue) {
        return res.status(404).json({ message: "Venue not found" });
      }

      if (venue.createdBy !== userId && !isAdmin) {
        return res.status(403).json({ message: "Only the venue owner or admin can update availability" });
      }

      // Only these are the owner's to change. The raw body used to go
      // straight to the database, which let a caller rewrite venueId or forge
      // the externalUid that identifies an imported booking — and handed
      // Drizzle ISO strings where its timestamp columns want Dates.
      const updateSchema = z
        .object({
          startDate: z.coerce.date().transform(startOfUtcDay).optional(),
          endDate: z.coerce.date().transform(startOfUtcDay).optional(),
          status: z.enum(["available", "blocked"]).optional(),
          notes: z.string().max(2000).nullable().optional(),
        })
        .refine((data) => {
          const start = data.startDate ?? availabilityBlock.startDate;
          const end = data.endDate ?? availabilityBlock.endDate;
          return new Date(start) <= new Date(end);
        }, { message: "End date cannot be before start date" });

      const parsed = updateSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: parsed.error.issues[0]?.message || "Invalid data",
        });
      }

      const updatedAvailability = await storage.updateVenueAvailability(req.params.id, parsed.data);
      res.json(updatedAvailability);
    } catch (error) {
      console.error("Error updating availability:", error);
      res.status(500).json({ message: "Failed to update availability" });
    }
  });

  // Delete venue availability block (protected - owner or admin only)
  app.delete("/api/venues/availability/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      // Get the availability block to verify venue ownership
      const availabilityBlock = await storage.getVenueAvailabilityById(req.params.id);
      if (!availabilityBlock) {
        return res.status(404).json({ message: "Availability block not found" });
      }

      // Get venue to check ownership
      const venue = await storage.getVenue(availabilityBlock.venueId);
      if (!venue) {
        return res.status(404).json({ message: "Venue not found" });
      }

      if (venue.createdBy !== userId && !isAdmin) {
        return res.status(403).json({ message: "Only the venue owner or admin can delete this availability block" });
      }

      await storage.deleteVenueAvailability(req.params.id);
      res.json({ message: "Availability deleted" });
    } catch (error) {
      console.error("Error deleting availability:", error);
      res.status(500).json({ message: "Failed to delete availability" });
    }
  });

  // ── Two-way iCal sync ─────────────────────────────────────────────────────
  //
  // Import: the venue's existing calendars (Airbnb, Booking.com, Google) are
  // read on a schedule and their busy dates written in as blocks, so a creator
  // can never request a date the venue has already sold.
  //
  // Export: one feed per venue carrying the events confirmed here, so a deal
  // agreed on the platform blocks the date in the venue's own calendars too.

  /** Only the owner (or an admin) may see or change a venue's calendar links. */
  async function requireVenueOwner(req: any, res: any, venueId: string) {
    const userId = resolveCurrentUserId(req);
    if (!userId) {
      res.status(401).json({ message: "Unauthorized" });
      return null;
    }
    const venue = await storage.getVenue(venueId);
    if (!venue) {
      res.status(404).json({ message: "Venue not found" });
      return null;
    }
    if (venue.createdBy !== userId && !(await checkIsAdmin(req))) {
      res.status(403).json({ message: "Only the venue owner can manage this calendar" });
      return null;
    }
    return venue;
  }

  app.get("/api/venues/:venueId/ical", isAuthenticated, async (req: any, res) => {
    try {
      const venue = await requireVenueOwner(req, res, req.params.venueId);
      if (!venue) return;

      // Reading the settings is what mints the token, so the export link is
      // ready the first time the venue opens the step.
      const token = await ensureIcalExportToken(venue.id);

      res.json({
        importUrls: Array.isArray((venue as any).icalImportUrls) ? (venue as any).icalImportUrls : [],
        exportUrl: `${getAppBaseUrl(req)}/api/venues/${venue.id}/ical/${token}.ics`,
        lastSyncedAt: (venue as any).icalLastSyncedAt ?? null,
        lastSyncError: (venue as any).icalLastSyncError ?? null,
      });
    } catch (error) {
      console.error("Error reading venue iCal settings:", error);
      res.status(500).json({ message: "Failed to load calendar settings" });
    }
  });

  app.put("/api/venues/:venueId/ical", isAuthenticated, async (req: any, res) => {
    try {
      const venue = await requireVenueOwner(req, res, req.params.venueId);
      if (!venue) return;

      const submitted = Array.isArray(req.body?.importUrls) ? req.body.importUrls : [];
      const urls: string[] = [];
      for (const raw of submitted) {
        const url = String(raw || "").trim();
        if (!url) continue;
        if (!/^(https?|webcal):\/\//i.test(url)) {
          return res.status(400).json({ message: `"${url}" is not a calendar link. It should start with https:// or webcal://` });
        }
        if (url.length > 2000) {
          return res.status(400).json({ message: "That calendar link is too long." });
        }
        if (!urls.includes(url)) urls.push(url);
      }
      if (urls.length > 10) {
        return res.status(400).json({ message: "You can import up to 10 calendars." });
      }

      await storage.updateVenue(venue.id, { icalImportUrls: urls } as any);

      // Sync straight away: a venue that has just pasted a link expects to see
      // its dates, not to wait for the next scheduled run.
      const result = await syncVenueIcalFeeds(venue.id);
      res.json({ importUrls: urls, sync: result });
    } catch (error) {
      console.error("Error saving venue iCal links:", error);
      res.status(500).json({ message: "Failed to save calendar links" });
    }
  });

  app.post("/api/venues/:venueId/ical/sync", isAuthenticated, async (req: any, res) => {
    try {
      const venue = await requireVenueOwner(req, res, req.params.venueId);
      if (!venue) return;
      res.json(await syncVenueIcalFeeds(venue.id));
    } catch (error) {
      console.error("Error syncing venue calendars:", error);
      res.status(500).json({ message: "Failed to sync calendars" });
    }
  });

  /**
   * The venue's outbound feed. Public by necessity — Airbnb and Google fetch
   * it unauthenticated — so the unguessable token in the path is the only
   * thing standing in for a login. A wrong token is a 404, never a hint.
   */
  app.get("/api/venues/:venueId/ical/:token.ics", async (req: any, res) => {
    try {
      const token = String(req.params.token || "");
      const venue = await storage.getVenue(req.params.venueId);
      if (!venue || !(venue as any).icalExportToken || (venue as any).icalExportToken !== token) {
        return res.status(404).type("text/plain").send("Not found");
      }

      const events = await getConfirmedVenueEvents(venue.id);
      const feed = buildIcalFeed(
        `${venue.name} — booked on Great.`,
        events.map((event) => {
          const start = new Date(event.startDate as any);
          const end = event.endDate ? new Date(event.endDate as any) : start;
          return {
            uid: `experience-${event.id}@greatexperiences.ai`,
            start,
            // DTEND is exclusive: a stay through the 16th ends on the 17th.
            end: new Date(end.getTime() + 86400000),
            summary: event.title || "Booked",
            description: `Confirmed on Great.${event.maxParticipants ? ` Up to ${event.maxParticipants} guests.` : ""}`,
            location: event.location || venue.location || null,
            // The booking's own last change, so a subscriber only sees a
            // difference when something actually changed.
            stamp: (event as any).updatedAt ? new Date((event as any).updatedAt) : null,
          };
        }),
        new Date(),
      );

      res.type("text/calendar; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${venue.slug || venue.id}.ics"`);
      res.setHeader("Cache-Control", "public, max-age=900");
      res.send(feed);
    } catch (error) {
      console.error("Error building venue iCal feed:", error);
      res.status(500).type("text/plain").send("Failed to build calendar");
    }
  });

  /**
   * Whether a venue is free between two dates. The Event Builder asks before
   * letting a creator commit to dates; the handshake routes ask again before
   * accepting one, because a feed can change between the two.
   */
  app.get("/api/venues/:venueId/date-conflicts", async (req: any, res) => {
    try {
      const { startDate, endDate, excludeExperienceId } = req.query;
      if (!startDate) {
        return res.status(400).json({ message: "startDate is required" });
      }
      const conflicts = await findVenueDateConflicts(
        req.params.venueId,
        String(startDate),
        endDate ? String(endDate) : null,
        excludeExperienceId ? String(excludeExperienceId) : null,
      );
      res.json({ available: conflicts.length === 0, conflicts });
    } catch (error) {
      console.error("Error checking venue date conflicts:", error);
      res.status(500).json({ message: "Failed to check availability" });
    }
  });

  // ── Venue Flash Deals ─────────────────────────────────────────────────────
  //
  // A venue broadcasting dates it wants filled, in its own words. There is no
  // discount engine here on purpose: the card carries a headline, a
  // description and a date range, and a creator who likes it opens a builder
  // and proposes their own Target Deal. Claiming reserves nothing.

  /** The venue's own deals, newest first. */
  app.get("/api/venue-flash-deals/mine", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const owned = await storage.getVenuesByCreator(userId);
      if (owned.length === 0) return res.json([]);

      const deals = await db
        .select()
        .from(venueFlashDeals)
        .where(inArray(venueFlashDeals.venueId, owned.map((venue: any) => venue.id)))
        .orderBy(desc(venueFlashDeals.createdAt));

      const venueById = new Map(owned.map((venue: any) => [venue.id, venue]));
      res.json(deals.map((deal) => ({
        ...deal,
        venueName: venueById.get(deal.venueId)?.name || null,
      })));
    } catch (error) {
      console.error("Error fetching venue flash deals:", error);
      res.status(500).json({ message: "Failed to load flash deals" });
    }
  });

  /**
   * The creator-facing feed. Only live deals on dates that have not passed,
   * and only from approved venues — an unapproved venue is not yet bookable,
   * so advertising its dates would send creators nowhere.
   */
  // -- Collab Opportunities ------------------------------------------------
  //
  // A cross-role discovery layer. The mechanisms underneath already existed and
  // worked; what was missing was distribution -- Open Events only reached
  // venues, the Experience Pool only reached promoters, and neither reached
  // someone who merely knows the right person. This aggregates them, tagged by
  // source, and each card still links into its own existing flow.
  //
  // Kept deliberately outside any role's dashboard: nested under a role-specific
  // menu it would just be Open Events again under a new name, and the one thing
  // a shared feed is good for -- a promoter spotting a "seeking venue" post and
  // knowing a venue owner -- needs it to sit outside the silo.

  // --- Deal Rooms: where two matched partners agree terms -------------------
  //
  // Not a DM system and not the event's participant chat. Every room is tied to
  // one specific offer or listing, has exactly two sides, and carries structured
  // counter-proposals the app can act on. Before this, a match led straight off
  // the platform: terms were agreed on WhatsApp, and the revenue share nobody
  // could see was a revenue share nobody could enforce.

  /** Either direction, so a room between two people is found once. */
  function dealRoomPairFilter(userA: string, userB: string) {
    return or(
      and(eq(dealRooms.initiatorId, userA), eq(dealRooms.counterpartId, userB)),
      and(eq(dealRooms.initiatorId, userB), eq(dealRooms.counterpartId, userA)),
    );
  }

  /**
   * Open the room for this subject and pair, or hand back the one that exists.
   *
   * Reached through the offer and interest flows rather than a "new message"
   * button: a negotiation always starts from something concrete, and a room with
   * no subject attached is the freeform DM system this deliberately is not.
   */
  async function ensureDealRoom(input: {
    subjectType: string;
    subjectId: string;
    initiatorId: string;
    counterpartId: string;
    initiatorRole?: string | null;
    counterpartRole?: string | null;
    title: string;
    experienceId?: string | null;
    venueId?: string | null;
    currentTerms?: Record<string, any>;
    openingMessage?: string | null;
  }) {
    // One implementation for every room: server/dealThreads.ts.
    return ensureDealRoomRow({ ...input, subjectType: input.subjectType as any });
  }

  /** A room is only ever readable by its two sides. */
  async function loadDealRoomFor(roomId: string, userId: string) {
    const [room] = await db.select().from(dealRooms).where(eq(dealRooms.id, roomId)).limit(1);
    if (!room) return { room: null, allowed: false };
    const allowed = room.initiatorId === userId || room.counterpartId === userId;
    return { room, allowed };
  }

  app.get("/api/deal-rooms", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const rooms = await db
        .select()
        .from(dealRooms)
        .where(or(eq(dealRooms.initiatorId, userId), eq(dealRooms.counterpartId, userId)))
        .orderBy(desc(dealRooms.lastMessageAt));

      const reads = rooms.length
        ? await db
            .select()
            .from(dealRoomReads)
            .where(and(
              eq(dealRoomReads.userId, userId),
              inArray(dealRoomReads.roomId, rooms.map((room) => room.id)),
            ))
        : [];
      const readAt = new Map(reads.map((read) => [read.roomId, read.lastReadAt]));

      const counterpartIds = Array.from(new Set(
        rooms.map((room) => (room.initiatorId === userId ? room.counterpartId : room.initiatorId)),
      ));
      const people = counterpartIds.length
        ? await db.select().from(users).where(inArray(users.id, counterpartIds))
        : [];
      const person = new Map(people.map((entry) => [entry.id, entry]));

      res.json(rooms.map((room) => {
        const otherId = room.initiatorId === userId ? room.counterpartId : room.initiatorId;
        const other = person.get(otherId);
        const seenAt = readAt.get(room.id);
        return {
          ...room,
          counterpart: other
            ? {
                id: other.id,
                name: [other.firstName, other.lastName].filter(Boolean).join(" ") || other.email,
                profileImageUrl: other.profileImageUrl,
                role: room.initiatorId === userId ? room.counterpartRole : room.initiatorRole,
              }
            : null,
          // "Unread" is a timestamp comparison rather than a per-message flag:
          // the room list only needs to know whether anything arrived since.
          hasUnread: !!room.lastMessageAt && (!seenAt || room.lastMessageAt > seenAt),
        };
      }));
    } catch (error) {
      console.error("Error listing deal rooms:", error);
      res.status(500).json({ message: "Failed to load deal rooms" });
    }
  });

  app.post("/api/deal-rooms", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const body = req.body || {};
      const subjectType = String(body.subjectType || "");
      const subjectId = String(body.subjectId || "");
      const counterpartId = String(body.counterpartId || "");
      if (!subjectType || !subjectId || !counterpartId) {
        return res.status(400).json({ message: "A deal room needs a subject and a counterpart" });
      }
      if (counterpartId === userId) {
        return res.status(400).json({ message: "You cannot open a deal room with yourself" });
      }

      const [me, them] = await Promise.all([
        storage.getUser(userId),
        storage.getUser(counterpartId),
      ]);
      if (!them) return res.status(404).json({ message: "That partner no longer exists" });

      const { room, created } = await ensureDealRoom({
        subjectType,
        subjectId,
        initiatorId: userId,
        counterpartId,
        initiatorRole: me?.role ?? null,
        counterpartRole: them.role ?? null,
        title: String(body.title || "Deal discussion").slice(0, 200),
        experienceId: body.experienceId ? String(body.experienceId) : null,
        venueId: body.venueId ? String(body.venueId) : null,
        currentTerms: body.currentTerms || {},
        openingMessage: body.message ? String(body.message) : null,
      });

      res.status(created ? 201 : 200).json(room);
    } catch (error: any) {
      console.error("Error opening deal room:", error);
      res.status(500).json({ message: error?.message || "Failed to open deal room" });
    }
  });

  app.get("/api/deal-rooms/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const { room, allowed } = await loadDealRoomFor(req.params.id, userId);
      if (!room) return res.status(404).json({ message: "Deal room not found" });
      if (!allowed) return res.status(403).json({ message: "This deal room is not yours" });

      const [roomMessages, blocked] = await Promise.all([
        db
          .select()
          .from(dealRoomMessages)
          .where(eq(dealRoomMessages.roomId, room.id))
          .orderBy(asc(dealRoomMessages.createdAt)),
        blockedUserIds(userId),
      ]);
      // System notes ("terms accepted") stay; the blocked side's own words go.
      const messages = withoutBlocked(roomMessages, blocked, (message) =>
        message.kind === "system" ? null : message.senderId);

      const otherId = room.initiatorId === userId ? room.counterpartId : room.initiatorId;
      const other = await storage.getUser(otherId);

      // Opening the room is what marks it read; nothing else advances it.
      await db
        .insert(dealRoomReads)
        .values({ roomId: room.id, userId, lastReadAt: new Date() })
        .onConflictDoUpdate({
          target: [dealRoomReads.roomId, dealRoomReads.userId],
          set: { lastReadAt: new Date() },
        });

      res.json({
        room,
        viewerId: userId,
        counterpart: other
          ? {
              id: other.id,
              name: [other.firstName, other.lastName].filter(Boolean).join(" ") || other.email,
              profileImageUrl: other.profileImageUrl,
              role: room.initiatorId === userId ? room.counterpartRole : room.initiatorRole,
            }
          : null,
        messages,
      });
    } catch (error) {
      console.error("Error loading deal room:", error);
      res.status(500).json({ message: "Failed to load deal room" });
    }
  });

  /**
   * Say something, or put terms on the table.
   *
   * A proposal is stored as data, not prose, so the other side accepts it with
   * one click and the accepted numbers can be written into the event. Posting a
   * new proposal supersedes any earlier one still open: two live counter-offers
   * in one thread is how both sides end up thinking they agreed different deals.
   */
  app.post("/api/deal-rooms/:id/messages", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const { room, allowed } = await loadDealRoomFor(req.params.id, userId);
      if (!room) return res.status(404).json({ message: "Deal room not found" });
      if (!allowed) return res.status(403).json({ message: "This deal room is not yours" });
      if (room.status === "closed") {
        return res.status(409).json({ message: "This deal room is closed" });
      }
      if (await isBlockedEitherWay(room.initiatorId, room.counterpartId)) {
        return res.status(403).json({ message: BLOCKED_MESSAGE });
      }

      const body = req.body || {};
      const text = String(body.body || "").trim();
      const proposal = body.proposal && typeof body.proposal === "object" ? body.proposal : null;

      if (!text && !proposal) {
        return res.status(400).json({ message: "Write something, or propose terms" });
      }

      if (proposal) {
        const model = normalizeVenueDealModel(proposal.model);
        if (!model) return res.status(400).json({ message: "Choose a deal type" });
        proposal.model = model;
        proposal.value = Number(proposal.value) || 0;
        if (proposal.secondaryValue != null) {
          proposal.secondaryValue = Number(proposal.secondaryValue) || 0;
        }

        await db
          .update(dealRoomMessages)
          .set({ proposalStatus: "superseded" })
          .where(and(
            eq(dealRoomMessages.roomId, room.id),
            eq(dealRoomMessages.proposalStatus, "open"),
          ));
      }

      const [message] = await db
        .insert(dealRoomMessages)
        .values({
          roomId: room.id,
          senderId: userId,
          kind: proposal ? "proposal" : "message",
          body: text || null,
          proposal: (proposal ?? {}) as any,
          proposalStatus: proposal ? "open" : null,
        })
        .returning();

      await db
        .update(dealRooms)
        .set({
          lastMessageAt: new Date(),
          updatedAt: new Date(),
          ...(proposal
            ? { currentTerms: { ...(proposal as any), proposedBy: userId } as any }
            : {}),
        })
        .where(eq(dealRooms.id, room.id));

      // The bell (and a push in the app): one notice per room until the
      // other side opens it again. The room gets a blue dot in Deals.
      noticeNewDealRoomMessage(room, userId, proposal ? "proposal" : "message").catch((error) =>
        console.error("Deal room message saved, but no notice was added:", error));

      // Emailed on a best-effort basis: a counter-proposal nobody sees is a
      // negotiation that quietly moves back to WhatsApp. It must never fail the
      // send, though — the message is already in the room either way.
      const otherId = room.initiatorId === userId ? room.counterpartId : room.initiatorId;
      void (async () => {
        try {
          const [sender, recipient] = await Promise.all([
            storage.getUser(userId),
            storage.getUser(otherId),
          ]);
          if (!recipient?.email) return;
          await notificationService.sendDealRoomEmail({
            to: recipient.email,
            recipientName: recipient.firstName,
            counterpartName: [sender?.firstName, sender?.lastName].filter(Boolean).join(" ")
              || sender?.email
              || "Your partner",
            roomTitle: room.title,
            roomUrl: `${getPublicAppBaseUrl(req)}/deals/${room.id}`,
            kind: proposal ? "proposal" : "message",
          });
        } catch (notifyError) {
          console.error("Deal room message saved, but the other side was not emailed:", notifyError);
        }
      })();

      res.status(201).json(message);
    } catch (error) {
      console.error("Error posting deal room message:", error);
      res.status(500).json({ message: "Failed to send that" });
    }
  });

  /** Accept or decline the terms currently on the table. */
  app.post("/api/deal-rooms/:id/proposals/:messageId/:decision", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const decision = req.params.decision === "accept" ? "accepted" : "declined";
      const { room, allowed } = await loadDealRoomFor(req.params.id, userId);
      if (!room) return res.status(404).json({ message: "Deal room not found" });
      if (!allowed) return res.status(403).json({ message: "This deal room is not yours" });

      const [proposal] = await db
        .select()
        .from(dealRoomMessages)
        .where(and(
          eq(dealRoomMessages.id, req.params.messageId),
          eq(dealRoomMessages.roomId, room.id),
        ))
        .limit(1);

      if (!proposal || proposal.kind !== "proposal") {
        return res.status(404).json({ message: "No such proposal" });
      }
      if (proposal.proposalStatus !== "open") {
        return res.status(409).json({ message: "Those terms are no longer on the table" });
      }
      // Accepting your own proposal is not an agreement.
      if (proposal.senderId === userId) {
        return res.status(403).json({ message: "The other side has to answer this one" });
      }

      await db
        .update(dealRoomMessages)
        .set({ proposalStatus: decision as any })
        .where(eq(dealRoomMessages.id, proposal.id));

      await db.insert(dealRoomMessages).values({
        roomId: room.id,
        senderId: userId,
        kind: "system",
        body: decision === "accepted"
          ? "Terms accepted. These are now the agreed terms for this deal."
          : "Terms declined. Propose something else to keep the conversation going.",
      });

      await db
        .update(dealRooms)
        .set({
          status: decision === "accepted" ? "agreed" : room.status,
          lastMessageAt: new Date(),
          updatedAt: new Date(),
          ...(decision === "accepted"
            ? {
                currentTerms: {
                  ...((proposal.proposal as any) || {}),
                  proposedBy: proposal.senderId,
                  acceptedAt: new Date().toISOString(),
                } as any,
              }
            : {}),
        })
        .where(eq(dealRooms.id, room.id));

      const otherId = room.initiatorId === userId ? room.counterpartId : room.initiatorId;
      void (async () => {
        try {
          const [decider, recipient] = await Promise.all([
            storage.getUser(userId),
            storage.getUser(otherId),
          ]);
          if (!recipient?.email) return;
          await notificationService.sendDealRoomEmail({
            to: recipient.email,
            recipientName: recipient.firstName,
            counterpartName: [decider?.firstName, decider?.lastName].filter(Boolean).join(" ")
              || decider?.email
              || "Your partner",
            roomTitle: room.title,
            roomUrl: `${getPublicAppBaseUrl(req)}/deals/${room.id}`,
            kind: decision === "accepted" ? "accepted" : "declined",
          });
        } catch (notifyError) {
          console.error("Decision recorded, but the other side was not emailed:", notifyError);
        }
      })();

      res.json({ status: decision });
    } catch (error) {
      console.error("Error answering deal room proposal:", error);
      res.status(500).json({ message: "Failed to record that" });
    }
  });

  /**
   * Ideas as the board may offer them (Tim, 29 Nov). A slot held for a partner
   * who was invited directly stays off the board until they decline, or until
   * 7 days pass without an answer (3 when the idea starts in under 10 days):
   * @shared/invitedSlotHold. An idea with no slot left open is not shown.
   */
  async function ideasWithOpenSlots<T extends { id: string; seekingPartnerType?: string | null; seekingPartnerTypes?: string[] | null; estimatedStart?: Date | string | null }>(
    ideas: T[],
    now = new Date(),
  ): Promise<T[]> {
    if (!ideas.length) return ideas;
    const invites = await storage.getCollabIdeaInvitesForIdeas(ideas.map((idea) => idea.id));
    const out: T[] = [];
    for (const idea of ideas) {
      const seeking = idea.seekingPartnerTypes?.length
        ? idea.seekingPartnerTypes
        : [idea.seekingPartnerType].filter((type): type is string => !!type);
      const open = openPartnerTypes(seeking, invites.get(idea.id) ?? [], idea.estimatedStart, now);
      if (!open.length) continue;
      const first = idea.seekingPartnerType && seeking.includes(idea.seekingPartnerType) && !open.includes(idea.seekingPartnerType)
        ? open[0]
        : idea.seekingPartnerType;
      out.push({ ...idea, seekingPartnerTypes: open, seekingPartnerType: first });
    }
    return out;
  }

  /** Everything currently open, in the two groups the feed renders. */
  async function buildCollabOpportunities() {
    // No per-source catch. A source that fails must not masquerade as a source
    // with nothing in it: that turned a database hiccup into an empty feed and
    // left the count and the list disagreeing with no way to tell which was
    // right.
    const [openEvents, flashDeals, pool, ideaRows, pastIdeaRows] = await Promise.all([
      storage.getOpenVenueEvents(),
      db
        .select({ deal: venueFlashDeals, venue: venues })
        .from(venueFlashDeals)
        .innerJoin(venues, eq(venueFlashDeals.venueId, venues.id))
        .where(and(eq(venueFlashDeals.status, "active"), eq(venues.approved, true))),
      storage.getPromotableExperiences(),
      storage.getOpenCollabIdeas(),
      // Kept apart rather than filtered out. A poster wants to find the idea
      // they posted in August; nobody wants it competing with the one that
      // needs a venue by Friday.
      storage.getPastCollabIdeas(),
    ]);
    const ideas = await ideasWithOpenSlots(ideaRows);

    // "Ready to act on": a real date, a real counterparty, a concrete button.
    const ready = [
      // imageUrl, groupSize and dealLabel are carried as their own fields rather
      // than folded into `detail`: the card renders them as a photo, a head
      // count and a tag, and a pre-joined string cannot be laid out.
      ...openEvents.map((event: any) => ({
        kind: "open_event",
        id: event.id,
        tag: "seeking venue",
        title: event.title,
        location: event.location || event.city || null,
        imageUrl: event.coverImageUrl || null,
        groupSize: Number(event.maxParticipants) || null,
        dealLabel: event.venueTargetDeal ? getVenueDealLabel(event.venueTargetDeal) : null,
        detail: [
          event.maxParticipants ? `${event.maxParticipants} people` : null,
          event.venueTargetDeal
            ? getVenueDealLabel(event.venueTargetDeal)
            : null,
        ].filter(Boolean).join(" - "),
        href: "/venue-dashboard?tab=open-events",
        actionLabel: "Offer to Host",
      })),
      // A free date that has already gone is not an opportunity.
      ...flashDeals.filter(({ deal }: any) => {
        const lastDay = deal.endDate || deal.startDate;
        return !lastDay || new Date(lastDay).getTime() >= Date.now() - 24 * 60 * 60 * 1000;
      }).map(({ deal, venue }: any) => ({
        kind: "flash_deal",
        id: deal.id,
        tag: "venue free date",
        title: venue.name,
        location: venue.city || null,
        imageUrl: venue.coverImageUrl || null,
        groupSize: Number(venue.capacity) || Number(venue.standingCapacity) || null,
        dealLabel: null,
        detail: formatCollabDateRange(deal.startDate, deal.endDate),
        href: "/creator-dashboard?tab=partners&sub=flash-deals",
        actionLabel: "See Deal",
      })),
      ...pool.map((event: any) => ({
        kind: "experience_pool",
        id: event.id,
        tag: "promote & earn",
        title: event.title,
        location: event.location || event.city || null,
        imageUrl: event.coverImageUrl || null,
        groupSize: Number(event.maxParticipants) || null,
        dealLabel: event.promotionDealType
          ? String(event.promotionDealType).replace(/_/g, " ")
          : null,
        detail: event.promotionDealType
          ? String(event.promotionDealType).replace(/_/g, " ")
          : "",
        href: "/promoter-experience-pool",
        actionLabel: "Promote This",
      })),
    ];

    // "Still forming": no date, no partner, nothing to book -- only a
    // conversation to start. Rendered distinctly so the two are never confused.
    const forming = ideas.map((idea: any) => ({
      kind: "collab_idea",
      id: idea.id,
      tag: "collab idea",
      title: idea.title,
      location: [idea.city, idea.region].filter(Boolean).join(", ") || null,
      imageUrl: idea.photoUrl || null,
      groupSize: Number(idea.groupSizeMax) || Number(idea.groupSizeMin) || null,
      dealLabel: idea.dealPreference || null,
      detail: [
        formatCollabPeriod(idea.estimatedStart, idea.estimatedEnd),
        formatCollabGroupSize(idea.groupSizeMin, idea.groupSizeMax),
      ].filter(Boolean).join(" - "),
      seekingPartnerType: idea.seekingPartnerType,
      seekingPartnerTypes: idea.seekingPartnerTypes || [idea.seekingPartnerType],
      posterId: idea.posterId,
      actionLabel: "I am interested",
    }));

    const pastIdeas = pastIdeaRows.map((idea: any) => ({
      kind: "collab_idea",
      id: idea.id,
      tag: idea.status === "matched" ? "became an event" : "past idea",
      title: idea.title,
      location: [idea.city, idea.region].filter(Boolean).join(", ") || null,
      imageUrl: idea.photoUrl || null,
      groupSize: Number(idea.groupSizeMax) || Number(idea.groupSizeMin) || null,
      dealLabel: idea.dealPreference || null,
      detail: [
        formatCollabPeriod(idea.estimatedStart, idea.estimatedEnd),
        formatCollabGroupSize(idea.groupSizeMin, idea.groupSizeMax),
      ].filter(Boolean).join(" - "),
      seekingPartnerType: idea.seekingPartnerType,
      seekingPartnerTypes: idea.seekingPartnerTypes || [idea.seekingPartnerType],
      posterId: idea.posterId,
      status: idea.status,
      // Still openable — the whole point is being able to read it back — but
      // there is nothing left to answer.
      actionLabel: "View",
    }));

    return { ready, forming, pastIdeas };
  }

  app.get("/api/collab/opportunities", isAuthenticated, async (req: any, res) => {
    try {
      const { ready, forming, pastIdeas } = await buildCollabOpportunities();
      const userId = resolveCurrentUserId(req);
      const isAdmin = await checkIsAdmin(req);
      const withPermissions = (idea: any) => ({ ...idea, canManage: idea.posterId === userId || isAdmin });
      res.json({
        ready,
        forming: forming.map(withPermissions),
        pastIdeas: pastIdeas.map(withPermissions),
        // Same numbers the summary badge shows, from the same call, so a badge
        // that disagrees with the list is immediately visible as a bug.
        readyCount: ready.length,
        formingCount: forming.length,
      });
    } catch (error) {
      console.error("Error building collab opportunities:", error);
      res.status(500).json({ message: "Failed to load opportunities" });
    }
  });

  /** Just the counts, for the badge on each role's home card. */
  app.get("/api/collab/opportunities/summary", isAuthenticated, async (_req: any, res) => {
    try {
      const { ready, forming } = await buildCollabOpportunities();
      res.json({ readyCount: ready.length, formingCount: forming.length });
    } catch (error) {
      // Reported as unavailable, not as zero: a badge reading 13 over a page
      // that renders nothing is worse than no badge at all.
      console.error("Error summarising collab opportunities:", error);
      res.status(500).json({ message: "Failed to summarise opportunities" });
    }
  });
  /**
   * How many Collab Ideas are open, as a number and nothing else.
   *
   * Public, because the homepage strip has to draw for a signed-out visitor —
   * a venue owner browsing the site is often exactly who an open idea is
   * looking for, and asking them to sign in before telling them anything is
   * open defeats the point. A count is not a listing: no titles, no cities, no
   * posters. The ideas themselves stay behind the partner gate.
   */
  // Ideas looking for people and "I'm in" (Tim, 29 Nov; boards U2f, PL1).
  registerIdeaRoutes(app);
  registerSavedEventRoutes(app);
  // Starter ideas (boards ST1, ST2) and the Collab board as cards (ST3).
  registerStarterIdeaRoutes(app, { checkIsAdmin });
  registerCollabBoardCardRoutes(app);

  app.get("/api/collab/ideas/open-count", async (req: any, res) => {
    try {
      // Follows the city the visitor picked (66.31f); "All cities" or no city counts all.
      const city = typeof req.query.city === "string" ? req.query.city : "";
      const ideas = await ideasWithOpenSlots((await storage.getOpenCollabIdeas(200))
        .filter((idea: any) => !city || inCity(idea.city, city)));
      res.json({ openCount: ideas.length });
    } catch (error) {
      // Zero rather than an error: the strip simply does not draw, which is the
      // behaviour before this existed.
      console.error("Error counting open collab ideas:", error);
      res.json({ openCount: 0 });
    }
  });


  /**
   * Standing preferences, read off the profile this account already filled in.
   *
   * The dedicated preferences form does not exist yet. A venue has already told
   * us its city, its space types and how many people it holds; a creator has
   * already told us where they are based and what they run. Using that is a
   * more honest interim than an empty tab, and it is the same shape the real
   * preferences will take.
   */
  async function standingPreferencesFor(userId: string, role: string) {
    if (role === "venue_provider") {
      const owned = await storage.getVenuesByCreator(userId).catch(() => []);
      const approved = (owned || []).filter((venue: any) => venue?.status === "approved");
      const usable = approved.length ? approved : (owned || []);
      if (!usable.length) return null;
      return {
        role,
        city: usable[0]?.city ?? null,
        region: usable[0]?.region ?? null,
        categories: usable.flatMap((venue: any) => [
          ...(venue?.categories || []),
          // The kinds of organiser the owner actually asked for, from the
          // preference step. Same taxonomy a creator describes themselves with,
          // so these compare directly rather than by luck of wording.
          ...(venue?.preferredCreatorCategories || []),
          venue?.venueType,
        ]).filter(Boolean),
        // What the owner said they want, where they said it, falling back to
        // what the room physically holds. A 200-capacity hall whose owner only
        // wants groups of thirty should not be shown 180-person events: the
        // ceiling that matters is the one they stated, not the fire limit.
        capacity: Math.max(
          0,
          ...usable.map((venue: any) => Number(venue?.preferredGroupMax) || 0),
        ) || Math.max(
          0,
          ...usable.map((venue: any) => Number(venue?.capacity) || 0),
          ...usable.map((venue: any) => Number(venue?.standingCapacity) || 0),
        ),
      };
    }

    if (role === "creator") {
      const profile = await storage.getCreatorProfile(userId).catch(() => null);
      if (!profile) return null;
      return {
        role,
        // `city` is the onboarding answer; `location` is the legacy column the
        // old form wrote "Not specified" into, kept as a fallback so a profile
        // written before the city field existed still matches on something.
        city: (profile as any).city || profile.location || null,
        region: null,
        // The creator's own category first — it comes from the same taxonomy
        // events and venues are described with, so it compares directly. The
        // expertise tags are free text and stay as a looser second chance.
        categories: [
          (profile as any).category,
          (profile as any).categoryOther,
          ...(profile.expertiseTags || []),
        ].filter(Boolean) as string[],
        capacity: 0,
      };
    }

    return null;
  }

  /**
   * "Suggested for You" — matches nobody posted.
   *
   * Kept behind its own endpoint and its own tab. A posted idea is an explicit,
   * time-bound request with someone waiting on an answer; an organic match is a
   * "this might fit". Merged into one feed the second drowns the first.
   */
  app.get("/api/collab/suggestions", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const user = await storage.getUser(userId);
      const role = user?.role ?? "participant";
      const preferences = await standingPreferencesFor(userId, role);

      if (!preferences) {
        return res.json({
          suggestions: [],
          // Said plainly rather than rendered as "no matches": an empty tab
          // that is really a missing profile reads as a broken feature.
          needsProfile: role === "creator" || role === "venue_provider",
          role,
        });
      }

      const suggestions: any[] = [];

      if (role === "venue_provider") {
        // Events that have not asked this venue anything, but plausibly fit it.
        const openEvents = await storage.getOpenVenueEvents().catch(() => []);
        for (const event of openEvents as any[]) {
          const match = matchesStandingPreferences(preferences, {
            kind: "open_event",
            id: event.id,
            title: event.title,
            city: event.city,
            location: event.location,
            categories: [event.category, ...(event.greatPillars || [])].filter(Boolean),
            groupSize: Number(event.maxParticipants) || null,
          });
          if (!match.matched) continue;
          suggestions.push({
            kind: "open_event",
            id: event.id,
            tag: "seeking venue",
            title: event.title,
            location: event.location || event.city || null,
            imageUrl: event.coverImageUrl || null,
            groupSize: Number(event.maxParticipants) || null,
            dealLabel: event.venueTargetDeal ? getVenueDealLabel(event.venueTargetDeal) : null,
            reasons: match.reasons,
            href: "/venue-dashboard?tab=open-events",
            actionLabel: "Offer to Host",
          });
        }
      }

      if (role === "creator") {
        // Spaces this creator has never approached, in their area and their line
        // of work.
        const spaces = await storage.getApprovedVenuesForMatching().catch(() => []);
        for (const venue of spaces as any[]) {
          const match = matchesStandingPreferences(preferences, {
            kind: "venue",
            id: venue.id,
            title: venue.name,
            city: venue.city,
            region: venue.region,
            categories: [...(venue.categories || []), venue.venueType].filter(Boolean),
            groupSize: null,
          });
          if (!match.matched) continue;
          suggestions.push({
            kind: "venue",
            id: venue.id,
            tag: "space that fits",
            title: venue.name,
            location: venue.city || venue.region || null,
            imageUrl: venue.coverImageUrl || null,
            groupSize: Number(venue.capacity) || Number(venue.standingCapacity) || null,
            dealLabel: null,
            reasons: match.reasons,
            href: venue.slug ? `/v/${venue.slug}` : `/venues`,
            actionLabel: "See Space",
          });
        }
      }

      // Ideas posted to nobody in particular that happen to suit this account.
      // A poster who named a partner type this account is not stays out.
      const ideas = await storage.getOpenCollabIdeas().then(ideasWithOpenSlots).catch(() => []);
      const wantedFromMe = role === "venue_provider" ? "venue"
        : role === "creator" ? "organizer"
        : role === "promoter" ? "promoter"
        : role === "service_provider" ? "service_provider"
        : null;
      for (const idea of ideas as any[]) {
        if (idea.posterId === userId) continue;
        if (wantedFromMe && String(idea.seekingPartnerType || "") !== wantedFromMe) continue;
        const match = matchesStandingPreferences(preferences, {
          kind: "collab_idea",
          id: idea.id,
          title: idea.title,
          city: idea.city,
          region: idea.region,
          categories: [idea.venueCategory].filter(Boolean),
          groupSize: Number(idea.groupSizeMax) || Number(idea.groupSizeMin) || null,
        });
        if (!match.matched) continue;
        suggestions.push({
          kind: "collab_idea",
          id: idea.id,
          tag: "collab idea",
          title: idea.title,
          location: [idea.city, idea.region].filter(Boolean).join(", ") || null,
          imageUrl: null,
          groupSize: Number(idea.groupSizeMax) || Number(idea.groupSizeMin) || null,
          dealLabel: idea.dealPreference || null,
          reasons: match.reasons,
          posterId: idea.posterId,
          actionLabel: "I am interested",
        });
      }

      res.json({ suggestions, needsProfile: false, role });
    } catch (error) {
      // Never an empty list on failure: a quiet zero here reads as "nothing
      // suits you", which is the one message this tab must not send by accident.
      console.error("Error building collab suggestions:", error);
      res.status(500).json({ message: "Failed to build suggestions" });
    }
  });

  /**
   * Post a rough idea, then tell the profiles that plainly fit.
   *
   * A passive feed nobody remembers to open is the realistic failure mode at
   * this stage, so posting runs a filter over existing venue profiles and
   * notifies the matches. A filter and a notification -- no scoring, no ranking.
   */
  app.post("/api/collab/ideas", isAuthenticated, async (req: any, res) => {
    try {
      const posterId = resolveCurrentUserId(req);
      if (!posterId) return res.status(401).json({ message: "Not authenticated" });

      const body = req.body || {};
      const parsed = parseCollabIdeaBody(body);
      if (parsed.error) return res.status(400).json({ message: parsed.error });

      const seekingPartnerType = parsed.values.seekingPartnerType as string;
      const estimatedEnd = parsed.values.estimatedEnd as Date | null;

      // The idea flow (Create flow point 26) posts from an event draft. Only the
      // draft's own organiser can tie a posting to it.
      const draftId = String(body.experienceDraftId || "").trim();
      const ownDraft = draftId ? await storage.getExperienceDraft(draftId, posterId) : undefined;
      if (draftId && !ownDraft) {
        return res.status(403).json({ message: "That draft is not yours" });
      }

      const poster = await storage.getUser(posterId);
      const idea = await storage.createCollabIdea({
        posterId,
        posterRole: poster?.role || "creator",
        ...parsed.values,
        experienceDraftId: draftId || null,
        status: "open",
        // "Bring your own community?" — the poster's own trackable link, minted
        // server-side so two ideas can never share a code. Always issued: it
        // costs nothing unused, and generating it later would mean a second
        // round trip at the moment the poster wants to paste it somewhere.
        ownCommunityToken: generatePartnerToken(12),
        // A retreat is planned months out, so the window has to clear the
        // period being proposed or it expires before anyone is thinking about
        // those dates.
        expiresAt: resolveCollabExpiry(estimatedEnd),
      } as any);

      // Match-and-notify. Never let a notification failure lose the posting --
      // the idea is on the board either way.
      let notified = 0;
      try {
        // Invite-only postings are not on the board, so nobody is told to look there.
        // Nor is a venue slot held for a venue invited directly (Tim, 29 Nov):
        // it reaches the board only if that venue declines or does not answer.
        const directInviteTypes: string[] = Array.isArray(body.directInviteTypes) ? body.directInviteTypes.map(String) : [];
        // From the idea flow the draft says it: a venue slot sent to a picked
        // venue or an email address.
        const draftVenueSlot = (ownDraft as any)?.concept?.slots?.venue;
        if (draftVenueSlot?.direct && (draftVenueSlot.inviteSource === "platform" ? draftVenueSlot.inviteUserId : draftVenueSlot.inviteEmail)) {
          directInviteTypes.push("venue");
        }
        if (seekingPartnerType === "venue" && idea.listed !== false && !directInviteTypes.includes("venue")) {
          const candidates = await storage.getApprovedVenuesForMatching();
          const matches = candidates.filter((venue: any) =>
            venueMatchesCollabIdea(idea as any, venue));

          const period = formatCollabPeriod(idea.estimatedStart, idea.estimatedEnd);
          const size = formatCollabGroupSize(idea.groupSizeMin, idea.groupSizeMax);

          for (const venue of matches) {
            const ownerId = venue.createdBy || venue.ownerId;
            if (!ownerId || ownerId === posterId) continue;
            const owner = await storage.getUser(ownerId);
            if (!owner?.email) continue;

            await notificationService.sendCollabIdeaMatchEmail({
              to: owner.email,
              venueName: venue.name || "your venue",
              ideaTitle: idea.title,
              location: [idea.city, idea.region].filter(Boolean).join(", "),
              period,
              groupSize: size,
              ideaUrl: `${getAppBaseUrl(req)}/collab-opportunities`,
              eventKey: `collab_idea_match:${idea.id}:${ownerId}`,
            });
            notified += 1;
          }
        }
      } catch (notifyError) {
        console.error("Collab idea posted, but match notifications failed:", notifyError);
      }

      res.status(201).json({ idea, notified });
    } catch (error) {
      console.error("Error posting collab idea:", error);
      res.status(500).json({ message: "Failed to post your idea" });
    }
  });

  /**
   * Partners -> My Open Postings.
   *
   * The same rows the public feed shows, filtered to the poster, so nobody has
   * to check two places for one posting. When a deal is struck the record moves
   * to Active Deals rather than being copied there.
   */
  app.get("/api/collab/ideas/mine", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const ideas = await storage.getCollabIdeasByPoster(userId);
      const counts = await storage.countCollabResponsesByIdea(ideas.map((idea) => idea.id));

      res.json(ideas.map((idea) => ({
        ...idea,
        responseCount: counts.get(idea.id) || 0,
        period: formatCollabPeriod(idea.estimatedStart, idea.estimatedEnd),
        groupSize: formatCollabGroupSize(idea.groupSizeMin, idea.groupSizeMax),
      })));
    } catch (error) {
      console.error("Error fetching own collab ideas:", error);
      res.status(500).json({ message: "Failed to load your postings" });
    }
  });

  /** "I am interested" -- opens a conversation. Never a booking. */
  app.post("/api/collab/ideas/:id/interest", isAuthenticated, async (req: any, res) => {
    try {
      const responderId = resolveCurrentUserId(req);
      if (!responderId) return res.status(401).json({ message: "Not authenticated" });

      const idea = await storage.getCollabIdea(req.params.id);
      if (!idea) return res.status(404).json({ message: "That idea is no longer listed" });
      if (idea.posterId === responderId) {
        return res.status(400).json({ message: "This is your own posting" });
      }
      if (idea.status !== "open") {
        return res.status(409).json({ message: "This idea is no longer open" });
      }
      // Every slot is held for somebody invited directly (Tim, 29 Nov).
      if (!(await ideasWithOpenSlots([idea])).length) {
        return res.status(409).json({ message: "This idea is waiting for an answer from a partner invited directly. Check back in a few days." });
      }

      const responder = await storage.getUser(responderId);
      const response = await storage.recordCollabInterest({
        ideaId: idea.id,
        responderId,
        responderRole: responder?.role || null,
        venueId: req.body?.venueId || null,
        message: req.body?.message ? String(req.body.message) : null,
      });

      try {
        const poster = await storage.getUser(idea.posterId);
        if (poster?.email) {
          await notificationService.sendCollabInterestEmail({
            to: poster.email,
            posterName: poster.firstName,
            ideaTitle: idea.title,
            responderName: responder?.firstName || "Someone",
            ideaUrl: `${getAppBaseUrl(req)}/creator-dashboard?tab=partners&sub=my-postings`,
            eventKey: `collab_interest:${idea.id}:${responderId}`,
          });
        }
      } catch (notifyError) {
        console.error("Interest recorded, but the poster was not emailed:", notifyError);
      }

      // The interest and the room open together. Recording interest without
      // somewhere to talk is what sent every one of these conversations to
      // WhatsApp: the poster got an email and no channel to answer in.
      let dealRoomId: string | null = null;
      try {
        const { room } = await ensureDealRoom({
          subjectType: "collab_idea",
          subjectId: idea.id,
          initiatorId: responderId,
          counterpartId: idea.posterId,
          initiatorRole: responder?.role ?? null,
          counterpartRole: idea.posterRole ?? null,
          title: idea.title,
          venueId: req.body?.venueId || null,
          currentTerms: idea.dealPreference ? { note: String(idea.dealPreference) } : {},
          openingMessage: req.body?.message
            ? String(req.body.message)
            : "I'm interested in this — happy to talk it through.",
        });
        dealRoomId = room.id;
      } catch (roomError) {
        // The interest itself is recorded either way; a room that failed to
        // open must not read to the responder as interest that never sent.
        console.error("Interest recorded, but the deal room did not open:", roomError);
      }

      res.status(201).json({
        response,
        dealRoomId,
        message: dealRoomId
          ? "The organiser has been told. Your deal room is open."
          : "The organiser has been told you are interested",
      });
    } catch (error) {
      console.error("Error recording collab interest:", error);
      res.status(500).json({ message: "Failed to register your interest" });
    }
  });

  /** Withdraw a posting, or mark it matched once it becomes a real event. */
  app.patch("/api/collab/ideas/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const idea = await storage.getCollabIdea(req.params.id);
      if (!idea) return res.status(404).json({ message: "Not found" });
      if (idea.posterId !== userId) return res.status(403).json({ message: "Access denied" });

      const status = String(req.body?.status || "");
      if (!["open", "matched", "closed"].includes(status)) {
        return res.status(400).json({ message: "Unsupported status" });
      }

      const updated = await storage.updateCollabIdea(idea.id, {
        status,
        convertedExperienceId: req.body?.convertedExperienceId || idea.convertedExperienceId,
      } as any);
      res.json(updated);
    } catch (error) {
      console.error("Error updating collab idea:", error);
      res.status(500).json({ message: "Failed to update posting" });
    }
  });
  /**
   * One Collab Idea, in full.
   *
   * The listing page had no detail view at all: a card showed a title and an
   * "I'm interested" button, and the poster's own card was not even clickable —
   * so the one person who most needed to re-read what they had written could
   * not. Everything the poster entered comes back here, including the fields
   * the card has no room for.
   */
  app.get("/api/collab/ideas/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const idea = await storage.getCollabIdea(req.params.id);
      if (!idea) return res.status(404).json({ message: "That idea is no longer listed" });

      const isOwner = idea.posterId === userId;
      const canManage = isOwner || await checkIsAdmin(req);
      const poster = await storage.getUser(idea.posterId).catch(() => null);
      const responses = isOwner ? await storage.getCollabIdeaResponses(idea.id) : [];
      const counts = await storage.countCollabResponsesByIdea([idea.id]);
      // Invite rows name a specific counterparty and carry their email, so they
      // are the poster's to see and nobody else's.
      const allInvites = await storage.getCollabIdeaInvites(idea.id);
      const invites = isOwner ? allInvites : [];
      // Everyone else sees only the slots still open to them (Tim, 29 Nov).
      const [boardView] = isOwner ? [idea] : await ideasWithOpenSlots([idea]);

      res.json({
        ...idea,
        seekingPartnerTypes: boardView?.seekingPartnerTypes ?? [],
        seekingPartnerType: boardView?.seekingPartnerType ?? idea.seekingPartnerType,
        isOwner,
        canManage,
        posterName: poster?.firstName || "A member",
        period: formatCollabPeriod(idea.estimatedStart, idea.estimatedEnd),
        groupSize: formatCollabGroupSize(idea.groupSizeMin, idea.groupSizeMax),
        responseCount: counts.get(idea.id) || 0,
        responses: responses.map((response) => ({
          id: response.id,
          responderId: response.responderId,
          responderRole: response.responderRole,
          message: response.message,
          status: response.status,
          createdAt: response.createdAt,
        })),
        // An invite to an account has no email on it to show, so it carries
        // the account's name instead.
        invites: await Promise.all(invites.map(async (invite) => {
          let invitedName: string | null = null;
          if (invite.invitedUserId) {
            const invitee = await storage.getUser(invite.invitedUserId).catch(() => undefined);
            invitedName = [invitee?.firstName, invitee?.lastName].filter(Boolean).join(" ") || null;
            // A venue is known by its space's name ("Raro Coffee"), not its owner's.
            if (invite.partnerType === "venue") {
              const spaces = await storage.getVenuesByCreator(invite.invitedUserId).catch(() => []);
              invitedName = (spaces as any[])?.[0]?.name || invitedName;
            }
          }
          // Whether the slot is still held for them (Tim, 29 Nov), in words.
          const hold = invitesSomeoneSpecific(invite)
            ? invitedSlotHold({ status: invite.status, invitedAt: invite.createdAt, eventStart: idea.estimatedStart })
            : null;
          return {
            ...invite,
            invitedName,
            slotState: hold?.state ?? null,
            slotOpensAt: hold?.opensAt ?? null,
            slotLabel: hold ? describeInviteHold(hold, invitedName || invite.email) : null,
          };
        })),
      });
    } catch (error) {
      console.error("Error loading collab idea:", error);
      res.status(500).json({ message: "Failed to load that idea" });
    }
  });

  /**
   * Edit a posting.
   *
   * Separate from the PATCH below, which only moves status. There was no way to
   * correct a typo in a posted idea — the only options were to leave it wrong
   * or withdraw it and lose the interest it had already collected.
   */
  app.put("/api/collab/ideas/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const idea = await storage.getCollabIdea(req.params.id);
      if (!idea) return res.status(404).json({ message: "Not found" });
      if (idea.posterId !== userId && !await checkIsAdmin(req)) return res.status(403).json({ message: "Access denied" });

      const body = req.body || {};
      const parsed = parseCollabIdeaBody(body);
      if (parsed.error) return res.status(400).json({ message: parsed.error });

      const updated = await storage.updateCollabIdea(idea.id, {
        ...parsed.values,
        // The expiry follows the period: an edit that pushes a retreat out to
        // December must not leave the posting expiring in October.
        expiresAt: resolveCollabExpiry(parsed.values.estimatedEnd),
      } as any);
      res.json(updated);
    } catch (error) {
      console.error("Error editing collab idea:", error);
      res.status(500).json({ message: "Failed to save your changes" });
    }
  });

  /** Delete a posting outright, with its invites and responses. */
  app.delete("/api/collab/ideas/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const idea = await storage.getCollabIdea(req.params.id);
      if (!idea) return res.status(404).json({ message: "Not found" });
      if (idea.posterId !== userId && !await checkIsAdmin(req)) return res.status(403).json({ message: "Access denied" });

      await storage.deleteCollabIdea(idea.id);
      res.json({ deleted: true });
    } catch (error) {
      console.error("Error deleting collab idea:", error);
      res.status(500).json({ message: "Failed to delete that posting" });
    }
  });

  /**
   * Invite a specific partner into an idea, by link and optionally by email.
   *
   * "Post to board" broadcasts and waits to be discovered, which is the wrong
   * shape when the poster already has somebody in mind — and until now the only
   * way to invite a named partner was inside the Event Builder, which means
   * after the idea had already become an event.
   *
   * The link is always generated. Most contacts on this platform are known by
   * an Instagram handle, not an address, so an email-only invite path would
   * cover the minority of cases. An email, when given, sends a transactional
   * invite *in addition* to the link.
   *
   * Both paths coexist with the board: posting to the board for a sponsor while
   * directly inviting a venue already in mind is one idea, not two.
   */
  app.post("/api/collab/ideas/:id/invites", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const idea = await storage.getCollabIdea(req.params.id);
      if (!idea) return res.status(404).json({ message: "Not found" });
      if (idea.posterId !== userId) return res.status(403).json({ message: "Access denied" });

      const partnerType = String(req.body?.partnerType || "").trim();
      if (!partnerType) return res.status(400).json({ message: "Say which kind of partner this invite is for" });

      const rawEmail = String(req.body?.email || "").trim().toLowerCase();
      const email = rawEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : null;
      if (rawEmail && !email) {
        return res.status(400).json({ message: "That email address does not look right" });
      }

      // Somebody picked from the directory. Their address is theirs: it is used
      // to reach them and never stored on the invite, which the poster can read.
      const partnerUserId = String(req.body?.partnerUserId || "").trim() || null;
      const invitedUser = partnerUserId ? await storage.getUser(partnerUserId) : undefined;
      if (partnerUserId && !invitedUser) {
        return res.status(400).json({ message: "That partner is no longer on Great" });
      }
      if (partnerUserId === userId) {
        return res.status(400).json({ message: "You can't invite yourself" });
      }
      const partnerName = invitedUser
        ? String(req.body?.partnerName || "").trim() || invitedUser.firstName || null
        : null;

      const invite = await storage.createCollabIdeaInvite({
        ideaId: idea.id,
        partnerType,
        token: generatePartnerToken(),
        email: invitedUser ? null : email,
        invitedUserId: invitedUser?.id || null,
      });

      const inviteUrl = `${getAppBaseUrl(req)}/collab-invite/${invite.token}`;

      // The link exists whether or not the email lands. A failed send must not
      // read to the poster as an invite that was never created.
      let emailed = false;
      const sendTo = invitedUser ? invitedUser.email : email;
      if (sendTo) {
        try {
          const poster = await storage.getUser(userId);
          await notificationService.sendExternalPartnerInviteEmail({
            to: sendTo,
            partnerName,
            creatorName: poster?.firstName || null,
            eventName: idea.title,
            proposedTerms: describeCollabDealPreferences(idea),
            reviewUrl: inviteUrl,
            ctaLabel: "See the idea",
            eventKey: `collab_idea_invite:${invite.id}`,
          });
          emailed = true;
        } catch (error) {
          console.error("Collab invite created, but the email did not send:", error);
          await storage.updateCollabIdeaInvite(invite.id, { status: "link_generated" }).catch(() => undefined);
        }
      }

      if (invitedUser && !emailed && invite.status !== "link_generated") {
        await storage.updateCollabIdeaInvite(invite.id, { status: "link_generated" }).catch(() => undefined);
      }

      res.status(201).json({
        invite: { ...invite, status: emailed ? "email_sent" : "link_generated" },
        inviteUrl,
        emailed,
        partnerName,
      });
    } catch (error) {
      console.error("Error creating collab invite:", error);
      res.status(500).json({ message: "Failed to create that invite" });
    }
  });

  /**
   * What an invited party sees when they open their link.
   *
   * Public on purpose: the whole point is that the invitee may not have an
   * account yet. The token is the credential, and nothing here exposes the
   * poster's contact details — accepting is what opens a channel.
   */
  app.get("/api/collab/invites/:token", async (req: any, res) => {
    try {
      const invite = await storage.getCollabIdeaInviteByToken(req.params.token);
      if (!invite) return res.status(404).json({ message: "That invite link is not valid" });

      const idea = await storage.getCollabIdea(invite.ideaId);
      if (!idea) return res.status(404).json({ message: "The idea behind this invite is gone" });

      // "Opened" is recorded once and never walks a later state backwards.
      if (!invite.openedAt && invite.status !== "accepted" && invite.status !== "declined") {
        await storage.updateCollabIdeaInvite(invite.id, { opened: true, status: "opened" })
          .catch(() => undefined);
      }

      const poster = await storage.getUser(idea.posterId).catch(() => null);
      // The idea became an event and this invite a partner on it: its deal
      // is answered on the event's own invite page, with the same token.
      const eventPartner = await storage.getExperiencePartnerByToken(invite.token).catch(() => undefined);
      res.json({
        invite: { id: invite.id, partnerType: invite.partnerType, status: invite.status, email: invite.email },
        eventDealPath: eventPartner && eventPartner.status !== "declined" ? `/invite/${invite.token}` : null,
        idea: {
          id: idea.id,
          title: idea.title,
          description: idea.description,
          city: idea.city,
          region: idea.region,
          audience: idea.audience,
          photoUrl: idea.photoUrl,
          seekingPartnerTypes: idea.seekingPartnerTypes || [idea.seekingPartnerType],
          typeDetails: idea.typeDetails || {},
          dealPreferences: idea.dealPreferences || [],
          period: formatCollabPeriod(idea.estimatedStart, idea.estimatedEnd),
          groupSize: formatCollabGroupSize(idea.groupSizeMin, idea.groupSizeMax),
          status: idea.status,
        },
        posterName: poster?.firstName || "A member",
      });
    } catch (error) {
      console.error("Error loading collab invite:", error);
      res.status(500).json({ message: "Failed to load that invite" });
    }
  });

  /**
   * Decline a direct invite (Tim, 29 Nov). The slot held for this partner
   * opens to others on the Collab board straight away. Signed in, like
   * accepting; an invite addressed to a picked account can only be declined by
   * that account.
   */
  app.post("/api/collab/invites/:token/decline", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const invite = await storage.getCollabIdeaInviteByToken(req.params.token);
      if (!invite) return res.status(404).json({ message: "That invite link is not valid" });
      if (invite.invitedUserId && userId !== invite.invitedUserId) {
        return res.status(403).json({ message: "This invite was sent to another account" });
      }
      if (invite.status === "accepted") {
        return res.status(409).json({ message: "You've already accepted this one" });
      }
      if (invite.status !== "declined") {
        await storage.updateCollabIdeaInvite(invite.id, { status: "declined" });
      }
      // Once the idea is an event, its partner row made from this invite follows.
      await followIdeaInviteOnEvent(invite.token, userId, "declined");
      res.json({ declined: true });
    } catch (error) {
      console.error("Error declining collab invite:", error);
      res.status(500).json({ message: "Failed to decline that invite" });
    }
  });

  /**
   * Accept a direct invite.
   *
   * Requires an account, because accepting is joining a deal — and the account
   * is what Partner Home is attached to. An invitee who is new to the platform
   * signs up first and lands back here; the idea is then waiting for them as a
   * pending invite, exactly like an Event Builder partner invite.
   */
  app.post("/api/collab/invites/:token/accept", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const invite = await storage.getCollabIdeaInviteByToken(req.params.token);
      if (!invite) return res.status(404).json({ message: "That invite link is not valid" });

      const idea = await storage.getCollabIdea(invite.ideaId);
      if (!idea) return res.status(404).json({ message: "The idea behind this invite is gone" });
      if (idea.posterId === userId) {
        return res.status(400).json({ message: "This is your own posting" });
      }
      // An invite addressed to a picked account is theirs alone; a forwarded
      // link must not let somebody else step into the deal.
      if (invite.invitedUserId && invite.invitedUserId !== userId) {
        return res.status(403).json({ message: "This invite was sent to another account" });
      }

      await storage.updateCollabIdeaInvite(invite.id, { accepted: true, invitedUserId: userId });
      // Once the idea is an event, the partner row made from this invite is
      // claimed for this account, so its deal waits on their Partner Home.
      await followIdeaInviteOnEvent(invite.token, userId, "accepted");

      // Accepting records interest through the same path the board uses, so the
      // poster sees one list of interested parties rather than two.
      const responder = await storage.getUser(userId);
      await storage.recordCollabInterest({
        ideaId: idea.id,
        responderId: userId,
        responderRole: responder?.role || null,
        venueId: req.body?.venueId || null,
        message: req.body?.message ? String(req.body.message) : "Accepted your direct invite.",
      }).catch((error: any) => {
        console.error("Invite accepted, but interest was not recorded:", error);
      });

      let dealRoomId: string | null = null;
      try {
        const { room } = await ensureDealRoom({
          subjectType: "collab_idea",
          subjectId: idea.id,
          initiatorId: userId,
          counterpartId: idea.posterId,
          initiatorRole: responder?.role ?? null,
          counterpartRole: idea.posterRole ?? null,
          title: idea.title,
          currentTerms: {},
          openingMessage: "I've accepted your invite — let's work out the details.",
        });
        dealRoomId = room.id;
      } catch (error) {
        console.error("Invite accepted, but the deal room did not open:", error);
      }

      try {
        const poster = await storage.getUser(idea.posterId);
        if (poster?.email) {
          await notificationService.sendCollabInterestEmail({
            to: poster.email,
            posterName: poster.firstName,
            ideaTitle: idea.title,
            responderName: responder?.firstName || "Someone",
            ideaUrl: `${getAppBaseUrl(req)}/collab-opportunities`,
            eventKey: `collab_invite_accepted:${invite.id}`,
          });
        }
      } catch (error) {
        console.error("Invite accepted, but the poster was not emailed:", error);
      }

      res.json({ accepted: true, dealRoomId, ideaId: idea.id });
    } catch (error) {
      console.error("Error accepting collab invite:", error);
      res.status(500).json({ message: "Failed to accept that invite" });
    }
  });

  /**
   * Collab Idea → Event Builder.
   *
   * What happens when an idea gets a match had no defined mechanic: the idea
   * sat on the board, the conversation moved to WhatsApp, and the event was
   * eventually typed in from scratch with none of the idea's own answers.
   *
   * This does not create the event. It returns a prefill the Event Builder
   * opens with — because single-day vs multi-day is asked at this point, and
   * because the deal is still to be agreed in the dealroom. The idea is only
   * marked converted once the builder actually saves, which is the PATCH below.
   */
  app.post("/api/collab/ideas/:id/convert", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const idea = await storage.getCollabIdea(req.params.id);
      if (!idea) return res.status(404).json({ message: "Not found" });
      if (idea.posterId !== userId) return res.status(403).json({ message: "Access denied" });

      const matchedUserId = req.body?.matchedUserId ? String(req.body.matchedUserId) : null;
      let matchedName: string | null = null;
      let matchedVia: "invite" | "board" | null = null;

      if (matchedUserId) {
        const matched = await storage.getUser(matchedUserId).catch(() => null);
        matchedName = matched?.firstName || "Partner";
        const invites = await storage.getCollabIdeaInvites(idea.id);
        // An accepted direct invite is an agreement to work together, so it
        // carries through as Confirmed. A board response is interest, not terms,
        // and stays Invited until the dealroom settles it.
        matchedVia = invites.some(
          (invite) => invite.invitedUserId === matchedUserId && invite.status === "accepted",
        ) ? "invite" : "board";
      }

      const requestedType = req.body?.eventType === "multi-day" ? "multi-day" : "one-day";
      const suggestedDeal = suggestedDealFromPreferences(idea);
      const matchedType = isPartnerType(req.body?.partnerType) ? req.body.partnerType : null;

      res.json({
        prefill: {
          collabIdeaId: idea.id,
          title: idea.title,
          description: idea.description || "",
          eventType: requestedType,
          location: [idea.city, idea.region].filter(Boolean).join(", "),
          maxParticipants: idea.groupSizeMax || idea.groupSizeMin || null,
          minimumParticipants: idea.groupSizeMin || null,
          startDate: idea.estimatedStart,
          endDate: idea.estimatedEnd,
          coverImageUrl: idea.photoUrl || "",
          // A matched venue belongs in the Venue step, not the Partners list —
          // it has its own operational fields there and its own contract.
          matchedVenue: matchedType === "venue" || idea.seekingPartnerType === "venue"
            ? { userId: matchedUserId, name: matchedName }
            : null,
          matchedPartner: matchedUserId && matchedType && matchedType !== "venue"
            ? {
                partnerType: matchedType,
                name: matchedName,
                partnerUserId: matchedUserId,
                // Pre-fills the suggestion, never locks it: the idea stated a
                // preference, and the deal is still agreed in the dealroom.
                dealType: suggestedDeal,
                status: matchedVia === "invite" ? "confirmed" : "invited",
              }
            : null,
          suggestedDealType: suggestedDeal,
        },
      });
    } catch (error) {
      console.error("Error preparing collab conversion:", error);
      res.status(500).json({ message: "Failed to prepare that handoff" });
    }
  });

  // ── The Partners model ───────────────────────────────────────────────────

  /**
   * Onboarded accounts that can fill a given partner type.
   *
   * Only ever avatar and name. Contact details belong to the partner and are
   * theirs to share once a deal is under way — the same rule the promoter
   * picker already follows, applied to every type rather than one.
   */
  app.get("/api/partners/directory", isAuthenticated, async (req: any, res) => {
    try {
      const partnerType = String(req.query?.type || "").trim();
      const search = String(req.query?.q || "").trim().toLowerCase();

      const directory = await storage.getPartnerDirectory();

      // The type narrows nothing by itself: a run club is a creator account
      // acting as a Community, and one brand can be a Sponsor on one event and
      // an Affiliate on another. So every onboarded account is offered for every
      // type, and the label just says how they turned up in the list.
      const filtered = search
        ? directory.filter((row) => row.displayName.toLowerCase().includes(search))
        : directory;

      res.json(filtered.slice(0, 100).map((row) => ({
        ...row,
        label: partnerType ? partnerTypeLabel(partnerType) : partnerTypeLabel(row.kind),
      })));
    } catch (error) {
      console.error("Error loading partner directory:", error);
      res.status(500).json({ message: "Failed to load partners" });
    }
  });

  /**
   * The directory a Collab Idea poster picks from — venues included, unlike
   * the Event Builder's. Same rule: a name and a picture, never contact details.
   */
  app.get("/api/collab/partner-directory", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const type = String(req.query?.type || "").trim();
      const directory = await storage.getCollabPartnerDirectory(type);
      res.json(directory
        .filter((row) => row.id !== userId)
        .slice(0, 200)
        .map((row) => ({ ...row, label: COLLAB_DIRECTORY_LABELS[row.kind] || "Partner" })));
    } catch (error) {
      console.error("Error loading collab partner directory:", error);
      res.status(500).json({ message: "Failed to load partners" });
    }
  });

  /** An event's partner roster, with each partner's own join count. */
  app.get("/api/experiences/:id/partners", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const experience = await storage.getExperience(req.params.id);
      if (!experience) return res.status(404).json({ message: "Event not found" });

      const rows = await storage.getExperiencePartners(experience.id);
      const isOrganizer = experience.creatorId === userId;
      const isPartner = rows.some((row) => row.partnerUserId === userId);
      if (!isOrganizer && !isPartner && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Access denied" });
      }

      const codes = rows.map((row) => row.refCode).filter(Boolean) as string[];
      const joins = await storage.countPartnerReferralJoins(experience.id, codes).catch(() => new Map());

      // A partner on this event used to receive every other partner's row as
      // stored — their email, account id and referral code included. The
      // organiser sees everything; a partner sees their own row in full and
      // only who the others are and what kind of deal they have.
      res.json(await Promise.all(rows.map(async (row) => partnerRowForViewer({
        ...row,
        // The invite token is the credential behind a claim link, so only the
        // organiser (who has to send it) ever receives it.
        inviteToken: isOrganizer ? row.inviteToken : undefined,
        shareUrl: await eventPartnerShareLink(row, experience, getAppBaseUrl(req)),
        dealLabel: partnerDealLabel(row.dealType),
        typeLabel: partnerTypeLabel(row.partnerType),
        termSummary: partnerTermSummary({ dealType: row.dealType, terms: row.terms || {} }),
        joined: joins.get(row.refCode || "") || 0,
      }, row.partnerUserId === userId, isOrganizer))));
    } catch (error) {
      console.error("Error loading event partners:", error);
      res.status(500).json({ message: "Failed to load partners" });
    }
  });

  /**
   * Who one partner brought to an event, and what it has earned them.
   *
   * The organiser sees full names; the partner sees "Ana L." — the people are
   * the organiser's customers, and the community needs to recognise its
   * members, not be handed strangers' details. Nobody else sees it at all.
   */
  app.get("/api/experiences/:id/partners/:partnerId/people", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const experience = await storage.getExperience(req.params.id);
      if (!experience) return res.status(404).json({ message: "Event not found" });
      const partner = await storage.getExperiencePartner(req.params.partnerId);
      if (!partner || partner.experienceId !== experience.id) {
        return res.status(404).json({ message: "Partner not found on this event" });
      }

      const isOrganizer = experience.creatorId === userId || (await checkIsAdmin(req));
      const isThisPartner = !!userId && partner.partnerUserId === userId;
      if (!isOrganizer && !isThisPartner) return res.status(403).json({ message: "Access denied" });

      const rows = partner.refCode
        ? await storage.getPartnerReferralBookings(experience.id, partner.refCode)
        : [];
      res.json({
        partnerName: partner.partnerName,
        currency: experience.currency || "eur",
        payoutNote: "Paid after the event",
        ...summarisePartnerPeople(rows as any, isOrganizer ? "organiser" : "partner"),
      });
    } catch (error) {
      console.error("Error loading a partner's people:", error);
      res.status(500).json({ message: "Failed to load who this partner brought" });
    }
  });

  /**
   * What an invited partner sees before they have an account.
   *
   * Public, with the token as the credential — the invitee may be a run club
   * that has never heard of this platform. The organiser's email is not in the
   * payload; accepting is what opens a channel.
   */
  app.get("/api/event-partner-invites/:token", async (req: any, res) => {
    try {
      const row = await storage.getExperiencePartnerByToken(req.params.token);
      if (!row) return res.status(404).json({ message: "That invite link is not valid" });

      const experience = await storage.getExperience(row.experienceId);
      const organizer = await storage.getUser(row.organizerId).catch(() => null);

      // A partner who already accepted and opens the invite again is looking
      // for their link, so it is handed to them here. Only to that partner's own
      // account: the invite link itself may have been forwarded.
      const viewerId = resolveCurrentUserId(req);
      const shareUrl = row.status === 'confirmed' && viewerId && row.partnerUserId === viewerId
        ? await eventPartnerShareLink(row, experience, getAppBaseUrl(req))
        : null;

      res.json({
        partner: {
          id: row.id,
          partnerName: row.partnerName,
          partnerType: row.partnerType,
          typeLabel: partnerTypeLabel(row.partnerType),
          dealType: row.dealType,
          dealLabel: partnerDealLabel(row.dealType),
          termSummary: partnerTermSummary({ dealType: row.dealType, terms: row.terms || {} }),
          status: row.status,
          shareUrl,
        },
        event: experience
          ? {
              id: experience.id,
              slug: experience.slug,
              title: experience.title,
              startDate: experience.startDate,
              location: experience.location,
              coverImageUrl: experience.coverImageUrl,
            }
          : null,
        organizerName: organizer?.firstName || "The organiser",
      });
    } catch (error) {
      console.error("Error loading partner invite:", error);
      res.status(500).json({ message: "Failed to load that invite" });
    }
  });

  /** Accept or decline a partner invite. Requires an account to attach it to. */
  app.post("/api/event-partner-invites/:token/respond", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const row = await storage.getExperiencePartnerByToken(req.params.token);
      if (!row) return res.status(404).json({ message: "That invite link is not valid" });
      if (row.organizerId === userId) {
        return res.status(400).json({ message: "This is your own event" });
      }

      if (row.partnerUserId && row.partnerUserId !== userId) return res.status(403).json({ message: 'This invitation belongs to another account' });
      if (row.status === 'confirmed' || row.status === 'declined') return res.json({ partner: row, accepted: row.status === 'confirmed' });

      const accept = req.body?.accept !== false;
      // Accepting claims the row for this account, which is what makes it
      // appear on their Partner Home from then on.
      const updated = await storage.updateExperiencePartnerStatus(
        row.id,
        accept ? "confirmed" : "declined",
        { partnerUserId: userId },
      );
      // So the event itself reflects the answer, not just the partner's row.
      await mirrorPartnerRowsToExperience(row.experienceId);

      try {
        const organizer = await storage.getUser(row.organizerId);
        const experience = await storage.getExperience(row.experienceId);
        if (organizer?.email && experience) {
          await notificationService.sendPromotionOfferResponseEmail({
            to: organizer.email,
            recipientName: organizer.firstName,
            partnerName: row.partnerName,
            experienceTitle: experience.title,
            experienceSlugOrId: experience.slug || experience.id,
            action: accept ? "accepted" : "declined",
            dealType: row.dealType,
            terms: (row.terms as any) || {},
            currency: (experience as any).currency || null,
          });
        }
      } catch (error) {
        console.error("Partner responded, but the organiser was not emailed:", error);
      }

      res.json({ partner: updated, accepted: accept });
    } catch (error) {
      console.error("Error responding to partner invite:", error);
      res.status(500).json({ message: "Failed to record that response" });
    }
  });

  /** Accept or decline from inside Partner Home, where there is no token. */
  app.post("/api/partner-home/entries/:id/respond", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const row = await storage.getExperiencePartner(req.params.id);
      if (!row) return res.status(404).json({ message: "Not found" });
      if (row.partnerUserId !== userId) return res.status(403).json({ message: "Access denied" });
      if (row.status === 'confirmed' || row.status === 'declined') return res.json({ partner: row, accepted: row.status === 'confirmed' });

      const accept = req.body?.accept !== false;
      const updated = await storage.updateExperiencePartnerStatus(row.id, accept ? "confirmed" : "declined");
      await mirrorPartnerRowsToExperience(row.experienceId);
      res.json({ partner: updated, accepted: accept });
    } catch (error) {
      console.error("Error responding from partner home:", error);
      res.status(500).json({ message: "Failed to record that response" });
    }
  });

  /**
   * Partner Home.
   *
   * The page that did not exist. A community could be recorded as a partner in
   * somebody's builder, and had nowhere to accept the invite, nothing to share
   * with its own members, and no way to see how many of them came.
   *
   * Third sibling to Creator Home and Venue Home — same shape, new audience.
   * No new role: access follows from having at least one partner entry, which
   * is a relationship rather than an account type.
   */
  app.get("/api/partner-home", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const entries = await storage.getPartnerEntriesForUser(userId);
      const baseUrl = getAppBaseUrl(req);
      // Invites from an organiser's idea (Tim, 11 Dec): the invite page says
      // they are on Partner Home, so they are, before and after the event exists.
      const ideaInvites = await ideaInvitesForPartnerHome(userId).catch((error) => {
        console.error("Partner home: the idea invites did not load:", error);
        return [];
      });

      const events = await Promise.all(entries.map(async (entry) => {
        const experience = await storage.getExperience(entry.experienceId).catch(() => null);
        const joins = entry.refCode
          ? await storage.countPartnerReferralJoins(entry.experienceId, [entry.refCode]).catch(() => new Map())
          : new Map();
        const slugOrId = experience?.slug || entry.experienceId;
        const tracking = entry.status === 'confirmed' && entry.partnerUserId
          ? await storage.getPromoterExperience(entry.partnerUserId, entry.experienceId, 'official_partner') : null;
        const discount = entry.dealType === 'member_discount' ? await storage.getPartnerDiscountLink(entry.id) : null;
        return {
          id: entry.id,
          status: entry.status,
          partnerType: entry.partnerType,
          typeLabel: partnerTypeLabel(entry.partnerType),
          dealType: entry.dealType,
          dealLabel: partnerDealLabel(entry.dealType),
          termSummary: partnerTermSummary({ dealType: entry.dealType, terms: entry.terms || {} }),
          eventId: entry.experienceId,
          eventTitle: experience?.title || "An event",
          eventDate: experience?.startDate || null,
          eventStatus: (experience as any)?.lifecycleStatus || experience?.status || null,
          // The partner's own trackable link: the same ?ref= attribution the
          // Collab Idea post and the Participant Referral Perk use. One
          // mechanism, reused three ways.
          shareUrl: tracking?.promotionDealId === entry.id
            ? partnerShareUrl(baseUrl, slugOrId, entry.refCode, tracking.shareToken, discount?.token) : null,
          refCode: entry.refCode,
          joined: joins.get(entry.refCode || "") || 0,
          // Milestone barter settles on this figure, so the target travels with it.
          milestoneTarget: Number((entry.terms as any)?.milestoneAttendeeTarget) || null,
        };
      }));

      const confirmed = events.filter((event) => event.status === "confirmed");
      const pending = events.filter((event) => event.status === "invited" || event.status === "draft");

      const allCodes = entries.map((entry) => entry.refCode).filter(Boolean) as string[];
      const peopleBrought = await storage.countPartnerJoinsByCode(allCodes).catch(() => 0);

      // "Credits earned" only counts what a deal actually promises. A barter
      // partner's free tickets are a real number; a brand's exposure is not,
      // and inventing a figure for it would be worse than showing none.
      const creditsEarned = confirmed.reduce((total, event) => {
        if (event.dealType !== "milestone_barter") return total;
        const target = event.milestoneTarget || 0;
        if (!target || event.joined < target) return total;
        const entry = entries.find((row) => row.id === event.id);
        return total + (Number((entry?.terms as any)?.milestoneRewardTickets) || 1);
      }, 0);

      res.json({
        hasAccess: entries.length > 0 || ideaInvites.length > 0,
        ideaInvites,
        stats: {
          peopleBrought,
          activeEvents: confirmed.length,
          creditsEarned,
        },
        pending,
        confirmed,
      });
    } catch (error) {
      console.error("Error loading partner home:", error);
      res.status(500).json({ message: "Failed to load your partner home" });
    }
  });
  /**
   * Does this account have any partner deals at all?
   *
   * Its own endpoint so the navigation can decide whether to show Partner Home
   * without loading the page's whole feed — which resolves an experience and a
   * join count per deal, and would run on every page render.
   */
  app.get("/api/partner-home/access", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const entries = await storage.getPartnerEntriesForUser(userId);
      const ideaInvites = await ideaInvitesForPartnerHome(userId).catch(() => []);
      res.json({
        hasAccess: entries.length > 0 || ideaInvites.length > 0,
        pendingCount: entries.filter((entry) => entry.status === "invited").length
          + ideaInvites.filter((invite) => invite.waitingOnYou).length,
      });
    } catch (error) {
      // Reported as unavailable rather than as "no access": hiding the entry on
      // a failed lookup would make the page look like it had been taken away.
      console.error("Error checking partner home access:", error);
      res.status(500).json({ message: "Failed to check partner access" });
    }
  });


  /**
   * Message the people you brought.
   *
   * Routed through the platform, and that is the point. The partner never
   * receives an email address or a phone number: this reads user ids off the
   * referral attribution and writes platform messages to them. Raw contact
   * details are only ever shared if that individual participant has opted in to
   * share them with that specific partner — which is a GDPR requirement, not a
   * nicety, and the reason `getPartnerAudienceUserIds` selects no address.
   */
  app.post("/api/partner-home/message", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const body = String(req.body?.message || "").trim();
      if (!body) return res.status(400).json({ message: "Write something to send" });
      if (body.length > 2000) return res.status(400).json({ message: "That message is too long" });

      const entries = await storage.getPartnerEntriesForUser(userId);
      const entryId = req.body?.entryId ? String(req.body.entryId) : null;
      const scoped = entryId
        ? entries.filter((entry) => entry.id === entryId)
        : entries.filter((entry) => entry.status === "confirmed");

      if (!scoped.length) return res.status(404).json({ message: "No audience to message yet" });

      const codes = scoped.map((entry) => entry.refCode).filter(Boolean) as string[];
      const recipients = await storage.getPartnerAudienceUserIds(codes);
      if (!recipients.length) {
        return res.json({ sent: 0, message: "Nobody has joined through your link yet." });
      }

      // Posted into each event's own thread rather than sent as email. That is
      // the mechanism, not a shortcut: the partner addresses nobody directly,
      // so there is no address for them to receive. Everyone who joined through
      // their link is already in that thread.
      const reached = new Set(recipients.filter((id) => id !== userId));
      let sent = 0;
      for (const entry of scoped) {
        try {
          await storage.createExperienceMessage({
            experienceId: entry.experienceId,
            userId,
            message: body,
            messageType: "partner_broadcast",
          });
          sent += 1;
        } catch (error) {
          console.error(`Failed to post partner message on ${entry.experienceId}:`, error);
        }
      }

      res.json({
        sent,
        reached: reached.size,
        message: sent === 0
          ? "That message could not be posted — try again."
          : `Posted to ${sent} event ${sent === 1 ? "thread" : "threads"}, reaching ${reached.size} ${reached.size === 1 ? "person" : "people"} you brought. No contact details were shared.`,
      });
    } catch (error) {
      console.error("Error messaging partner audience:", error);
      res.status(500).json({ message: "Failed to send that message" });
    }
  });

  // ── Content licensing & distribution ─────────────────────────────────────

  /**
   * An event's content library, filtered by what this account may see.
   *
   * A sponsor sees what was licensed to all confirmed partners, or to Great's
   * marketing — never content the organiser kept to the event itself. That
   * decision is made in one place, `canViewContent`, so a new surface cannot
   * accidentally widen it.
   */
  app.get("/api/experiences/:id/content", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const experience = await storage.getExperience(req.params.id);
      if (!experience) return res.status(404).json({ message: "Event not found" });

      const [items, partners] = await Promise.all([
        storage.getExperienceContent(experience.id),
        storage.getExperiencePartners(experience.id),
      ]);

      const viewer = {
        userId,
        isOrganizer: experience.creatorId === userId,
        isVenue: await isVenueOwnerForExperience(experience, userId),
        isConfirmedPartner: partners.some(
          (partner) => partner.partnerUserId === userId && partner.status === "confirmed",
        ),
        isAdmin: await checkIsAdmin(req),
      };

      const visible = items.filter((item) => canViewContent(
        {
          createdByRole: item.createdByRole as any,
          createdByUserId: item.uploadedBy,
          scope: item.scope as any,
          expiresDaysAfterEvent: item.expiresDaysAfterEvent,
          commercialOptIn: item.commercialOptIn === true,
          attribution: item.attribution,
        },
        viewer,
        experience.startDate,
      ));

      res.json(visible.map((item) => ({
        ...item,
        // Stated per item, because "I can see it" and "I can use it" are two
        // different permissions and conflating them is how rights get breached.
        canUseCommercially: canUseCommercially(
          {
            createdByRole: item.createdByRole as any,
            createdByUserId: item.uploadedBy,
            scope: item.scope as any,
            expiresDaysAfterEvent: item.expiresDaysAfterEvent,
            commercialOptIn: item.commercialOptIn === true,
            attribution: item.attribution,
          },
          viewer,
          experience.startDate,
        ),
        isMine: item.uploadedBy === userId,
      })));
    } catch (error) {
      console.error("Error loading event content:", error);
      res.status(500).json({ message: "Failed to load the content library" });
    }
  });

  /** Upload to an event's library. The licence is captured here, not later. */
  app.post("/api/experiences/:id/content", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const experience = await storage.getExperience(req.params.id);
      if (!experience) return res.status(404).json({ message: "Event not found" });

      const mediaUrl = String(req.body?.mediaUrl || "").trim();
      if (!mediaUrl) return res.status(400).json({ message: "Nothing to upload" });

      const partners = await storage.getExperiencePartners(experience.id);
      const isOrganizer = experience.creatorId === userId;
      const isPartner = partners.some(
        (partner) => partner.partnerUserId === userId && partner.status === "confirmed",
      );
      const isVenue = await isVenueOwnerForExperience(experience, userId);

      // The role is derived from the relationship, never taken from the body: a
      // participant claiming to be the organiser would otherwise be able to
      // license their own upload to every partner on the event.
      const createdByRole = isOrganizer
        ? "organizer"
        : isVenue
          ? "venue"
          : isPartner
            ? "partner"
            : "participant";

      const license = sanitiseLicense({
        createdByRole,
        createdByUserId: userId,
        scope: isContentScope(req.body?.scope) ? req.body.scope : "event_only",
        expiresDaysAfterEvent: req.body?.expiresDaysAfterEvent,
        // A participant cannot grant commercial reuse in the same breath as
        // uploading: the switch is theirs to flip afterwards, deliberately.
        commercialOptIn: createdByRole === "participant" ? false : req.body?.commercialOptIn === true,
        attribution: req.body?.attribution,
      });

      const created = await storage.addExperienceContent({
        experienceId: experience.id,
        uploadedBy: userId,
        createdByRole: license.createdByRole,
        mediaUrl,
        mediaType: req.body?.mediaType === "video" ? "video" : "image",
        caption: req.body?.caption ? String(req.body.caption).slice(0, 300) : null,
        scope: license.scope,
        expiresDaysAfterEvent: license.expiresDaysAfterEvent,
        commercialOptIn: license.commercialOptIn === true,
        attribution: license.attribution,
      } as any);

      res.status(201).json(created);
    } catch (error) {
      console.error("Error uploading event content:", error);
      res.status(500).json({ message: "Failed to upload that" });
    }
  });

  /**
   * The participant's own commercial-reuse switch.
   *
   * Only the uploader may flip it, and only on their own upload. An organiser
   * who could set this for somebody else would make the consent meaningless.
   */
  app.patch("/api/content/:id/commercial-opt-in", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const item = await storage.getExperienceContentItem(req.params.id);
      if (!item) return res.status(404).json({ message: "Not found" });
      if (item.uploadedBy !== userId) {
        return res.status(403).json({ message: "Only the person who uploaded this can change its terms" });
      }

      const updated = await storage.setContentCommercialOptIn(item.id, req.body?.optIn === true);
      res.json(updated);
    } catch (error) {
      console.error("Error updating content opt-in:", error);
      res.status(500).json({ message: "Failed to update that" });
    }
  });

  app.delete("/api/content/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const item = await storage.getExperienceContentItem(req.params.id);
      if (!item) return res.status(404).json({ message: "Not found" });

      const experience = await storage.getExperience(item.experienceId).catch(() => null);
      const isOrganizer = experience?.creatorId === userId;
      if (item.uploadedBy !== userId && !isOrganizer && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Access denied" });
      }

      await storage.deleteExperienceContent(item.id);
      res.json({ deleted: true });
    } catch (error) {
      console.error("Error deleting content:", error);
      res.status(500).json({ message: "Failed to delete that" });
    }
  });

  // ── Sponsor / Brand standing preferences ─────────────────────────────────

  app.get("/api/sponsor-profile", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });
      const profile = await storage.getSponsorProfile(userId);
      if (!profile) return res.status(404).json({ message: "No sponsor profile yet" });
      res.json(profile);
    } catch (error) {
      console.error("Error loading sponsor profile:", error);
      res.status(500).json({ message: "Failed to load that profile" });
    }
  });

  app.post("/api/sponsor-profile", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const offering = ["product", "budget", "both"].includes(String(req.body?.offering))
        ? String(req.body.offering)
        : "product";

      const profile = await storage.createOrUpdateSponsorProfile(userId, {
        displayName: req.body?.displayName ? String(req.body.displayName).slice(0, 200) : null,
        logoUrl: req.body?.logoUrl ? String(req.body.logoUrl) : null,
        // Only ids the taxonomy knows: an unknown category would store a value
        // the matcher can never match and no screen can render.
        sponsorCategories: sanitiseCategories(req.body?.sponsorCategories),
        targetAudience: req.body?.targetAudience ? String(req.body.targetAudience).slice(0, 300) : null,
        offering,
        offerDescription: req.body?.offerDescription ? String(req.body.offerDescription).slice(0, 1000) : null,
        openToContact: req.body?.openToContact !== false,
        completed: true,
      });
      res.json(profile);
    } catch (error) {
      console.error("Error saving sponsor profile:", error);
      res.status(500).json({ message: "Failed to save that profile" });
    }
  });


  app.get("/api/venue-flash-deals", async (req: any, res) => {
    try {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      const rows = await db
        .select({ deal: venueFlashDeals, venue: venues })
        .from(venueFlashDeals)
        .innerJoin(venues, eq(venueFlashDeals.venueId, venues.id))
        .where(and(
          eq(venueFlashDeals.status, "active"),
          gte(venueFlashDeals.endDate, today),
          eq(venues.approved, true),
        ))
        .orderBy(asc(venueFlashDeals.startDate));

      res.json(rows.map(({ deal, venue }) => ({
        ...deal,
        venue: {
          id: venue.id,
          name: venue.name,
          slug: venue.slug,
          city: venue.city,
          location: venue.location,
          capacity: venue.capacity,
          coverImageUrl: venue.coverImageUrl,
        },
      })));
    } catch (error) {
      console.error("Error fetching flash deal feed:", error);
      res.status(500).json({ message: "Failed to load flash deals" });
    }
  });

  app.post("/api/venue-flash-deals", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const parsed = venueFlashDealInputSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: parsed.error.issues[0]?.message || "Invalid flash deal" });
      }
      const input = parsed.data;

      const venue = await storage.getVenue(input.venueId);
      if (!venue) return res.status(404).json({ message: "Venue not found" });
      if (venue.createdBy !== userId && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Only the venue owner can post a deal for this venue" });
      }

      // A deal for dates the venue is already committed on would send creators
      // straight into a conflict. Say so now rather than after they build.
      const conflicts = await findVenueDateConflicts(venue.id, input.startDate, input.endDate);
      if (conflicts.length > 0) {
        return res.status(409).json({
          message: "Those dates are blocked on your calendar. Free them up first, or pick dates you can actually host.",
          conflicts,
        });
      }

      const [deal] = await db
        .insert(venueFlashDeals)
        .values({
          venueId: venue.id,
          createdBy: userId,
          startDate: input.startDate,
          endDate: input.endDate,
          headline: input.headline,
          description: input.description,
        })
        .returning();

      res.status(201).json({ ...deal, venueName: venue.name });
    } catch (error) {
      console.error("Error creating flash deal:", error);
      res.status(500).json({ message: "Failed to post flash deal" });
    }
  });

  app.delete("/api/venue-flash-deals/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const [deal] = await db.select().from(venueFlashDeals).where(eq(venueFlashDeals.id, req.params.id));
      if (!deal) return res.status(404).json({ message: "Flash deal not found" });

      const venue = await storage.getVenue(deal.venueId);
      if (venue?.createdBy !== userId && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Only the venue owner can withdraw this deal" });
      }

      // Withdrawn rather than deleted: a creator may already have a builder
      // open against it, and the card should read as pulled, not vanish.
      const [updated] = await db
        .update(venueFlashDeals)
        .set({ status: "withdrawn", updatedAt: new Date() })
        .where(eq(venueFlashDeals.id, deal.id))
        .returning();

      res.json(updated);
    } catch (error) {
      console.error("Error withdrawing flash deal:", error);
      res.status(500).json({ message: "Failed to withdraw flash deal" });
    }
  });

  /**
   * A creator opening a builder from a deal card.
   *
   * This reserves nothing and blocks no dates — it records interest for the
   * venue and hands back the values the builder should open with. The real
   * commitment is still the Digital Handshake.
   */
  app.post("/api/venue-flash-deals/:id/claim", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const [deal] = await db.select().from(venueFlashDeals).where(eq(venueFlashDeals.id, req.params.id));
      if (!deal || deal.status !== "active") {
        return res.status(404).json({ message: "That deal is no longer available" });
      }

      const venue = await storage.getVenue(deal.venueId);
      if (!venue || !venue.approved) {
        return res.status(404).json({ message: "That deal is no longer available" });
      }

      await db
        .update(venueFlashDeals)
        .set({ claimCount: sql`${venueFlashDeals.claimCount} + 1`, updatedAt: new Date() })
        .where(eq(venueFlashDeals.id, deal.id));

      res.json({
        flashDealId: deal.id,
        venueId: venue.id,
        venueName: venue.name,
        startDate: new Date(deal.startDate).toISOString(),
        endDate: new Date(deal.endDate).toISOString(),
      });
    } catch (error) {
      console.error("Error claiming flash deal:", error);
      res.status(500).json({ message: "Failed to open a builder for that deal" });
    }
  });

  app.patch("/api/venues/:venueId/google-calendar", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;
      const isAdmin = await checkIsAdmin(req);
      
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      // Verify venue ownership
      const venue = await storage.getVenue(req.params.venueId);
      if (!venue) {
        return res.status(404).json({ message: "Venue not found" });
      }

      if (venue.createdBy !== userId && !isAdmin) {
        return res.status(403).json({ message: "Only the venue owner or admin can manage Google Calendar integration" });
      }

      const updatedVenue = await storage.updateVenueGoogleCalendar(
        req.params.venueId,
        req.body.connected,
        req.body.calendarId
      );
      res.json(updatedVenue);
    } catch (error) {
      console.error("Error updating Google Calendar connection:", error);
      res.status(500).json({ message: "Failed to update Google Calendar connection" });
    }
  });

  // Service provider routes
  app.get("/api/service-providers", async (req, res) => {
    try {
      const { location, type, approved } = req.query;
      
      // Validate query parameters
      const queryOptions: { location?: string; type?: string; approved?: boolean } = {};
      
      if (location && typeof location === 'string') {
        queryOptions.location = location;
      }
      
      if (type && typeof type === 'string') {
        queryOptions.type = type;
      }
      
      if (approved !== undefined) {
        queryOptions.approved = approved === 'true';
      }

      const services = await storage.getServiceProviders(queryOptions);
      
      // Ensure we return an array with proper error handling
      if (!Array.isArray(services)) {
        console.error("Service providers query returned non-array:", services);
        return res.status(500).json({ 
          message: "Invalid data format from database",
          services: []
        });
      }

      // Validate each service has required fields
      const validatedServices = services.map(service => ({
        id: service.id || '',
        name: service.name || 'Unnamed Service',
        profileImageUrl: service.profileImageUrl || null,
        description: service.description || '',
        location: service.location || '',
        serviceCategory: service.serviceCategory || 'general',
        serviceType: service.serviceType || [],
        tags: service.tags || [],
        priceModel: service.priceModel || 'per_day',
        price: service.price || '0.00',
        availabilityType: service.availabilityType || 'available',
        contactEmail: service.contactEmail || null,
        phoneNumber: service.phoneNumber || null,
        socialLinks: service.socialLinks || {},
        galleryImages: service.galleryImages || [],
        approved: service.approved || false,
        createdBy: service.createdBy || '',
        createdAt: service.createdAt || new Date(),
        updatedAt: service.updatedAt || new Date()
      }));

      res.json(validatedServices);
    } catch (error) {
      console.error("Error fetching service providers:", error);
      res.status(500).json({ 
        message: "Failed to fetch service providers",
        error: error instanceof Error ? error.message : 'Unknown error',
        services: []
      });
    }
  });

  app.get("/api/service-providers/:id", async (req, res) => {
    try {
      const service = await storage.getServiceProvider(req.params.id);
      if (!service) {
        return res.status(404).json({ message: "Service provider not found" });
      }
      res.json(service);
    } catch (error) {
      console.error("Error fetching service provider:", error);
      res.status(500).json({ message: "Failed to fetch service provider" });
    }
  });

  app.post("/api/service-providers", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }
      const serviceData = {
        ...req.body,
        createdBy: userId,
        approved: false,
      };
      
      const service = await storage.createServiceProvider(serviceData);
      res.status(201).json(service);
    } catch (error) {
      console.error("Error creating service provider:", error);
      res.status(500).json({ message: "Failed to create service provider" });
    }
  });

  app.put("/api/service-providers/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "Unauthorized" });
      }

      const service = await storage.getServiceProvider(req.params.id);
      if (!service) {
        return res.status(404).json({ message: "Service provider not found" });
      }

      const isAdmin = await checkIsAdmin(req);
      if (service.createdBy !== userId && !isAdmin) {
        return res.status(403).json({ message: "You don't have permission to edit this service provider profile" });
      }

      const editableFields = { ...(req.body || {}) };
      const requestedApproved = editableFields.approved;
      delete editableFields.id;
      delete editableFields.createdBy;
      delete editableFields.createdAt;
      delete editableFields.updatedAt;
      delete editableFields.approved;

      const updatedService = await storage.updateServiceProvider(req.params.id, {
        ...editableFields,
        createdBy: service.createdBy,
        approved: isAdmin && typeof requestedApproved === "boolean" ? requestedApproved : service.approved,
      });

      res.json(updatedService);
    } catch (error) {
      console.error("Error updating service provider:", error);
      res.status(500).json({ message: "Failed to update service provider" });
    }
  });

  app.patch("/api/service-providers/:id/approve", isAuthenticated, async (req: any, res) => {
    try {
      // Add admin check here if needed
      const service = await storage.approveServiceProvider(req.params.id);
      res.json(service);
    } catch (error) {
      console.error("Error approving service provider:", error);
      res.status(500).json({ message: "Failed to approve service provider" });
    }
  });

  app.delete("/api/service-providers/:id", isAuthenticated, async (req: any, res) => {
    try {
      // Add admin check here if needed
      await storage.rejectServiceProvider(req.params.id);
      res.json({ message: "Service provider rejected and deleted" });
    } catch (error) {
      console.error("Error rejecting service provider:", error);
      res.status(500).json({ message: "Failed to reject service provider" });
    }
  });

  // Venue availability routes
  app.get("/api/venues/available", async (req, res) => {
    try {
      const { startDate, endDate, capacity, venueType } = req.query;
      const availableVenues = await storage.getAvailableVenues({
        startDate: startDate as string,
        endDate: endDate as string,
        capacity: capacity ? parseInt(capacity as string) : undefined,
        venueType: venueType as string
      });
      res.json(publicVenues(availableVenues));
    } catch (error) {
      console.error('Error fetching available venues:', error);
      res.status(500).json({ message: 'Failed to fetch available venues' });
    }
  });

  // Service availability routes
  app.get("/api/services/available", async (req, res) => {
    try {
      const { startDate, endDate, category, location } = req.query;
      const availableServices = await storage.getAvailableServices({
        startDate: startDate as string,
        endDate: endDate as string,
        category: category as string,
        location: location as string
      });
      res.json(availableServices);
    } catch (error) {
      console.error('Error fetching available services:', error);
      res.status(500).json({ message: 'Failed to fetch available services' });
    }
  });

  app.get("/api/services", async (req, res) => {
    try {
      const services = await storage.getAllServicesWithProviders();
      res.json(services);
    } catch (error) {
      console.error('Error fetching services:', error);
      res.status(500).json({ message: 'Failed to fetch services' });
    }
  });

  // Experience venue/service assignment routes
  app.post("/api/experiences/:id/venues", isAuthenticated, async (req: any, res) => {
    try {
      const assignment = await storage.assignVenueToExperience({
        experienceId: req.params.id,
        venueId: req.body.venueId,
      });
      res.json(assignment);
    } catch (error) {
      console.error("Error assigning venue:", error);
      res.status(500).json({ message: "Failed to assign venue" });
    }
  });

  app.post("/api/experiences/:id/services", isAuthenticated, async (req: any, res) => {
    try {
      const assignment = await storage.assignServiceToExperience({
        experienceId: req.params.id,
        serviceId: req.body.serviceId,
        roleDescription: req.body.roleDescription,
      });
      res.json(assignment);
    } catch (error) {
      console.error("Error assigning service:", error);
      res.status(500).json({ message: "Failed to assign service" });
    }
  });

  // Participant interaction routes
  app.post("/api/participant-connections", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const connection = await storage.createParticipantConnection({
        ...req.body,
        userId,
      });
      res.json(connection);
    } catch (error) {
      console.error("Error creating connection:", error);
      res.status(500).json({ message: "Failed to create connection" });
    }
  });

  app.get("/api/participant-connections", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { experienceId } = req.query;
      const connections = await storage.getUserConnections(userId);
      res.json(connections);
    } catch (error) {
      console.error("Error fetching connections:", error);
      res.status(500).json({ message: "Failed to fetch connections" });
    }
  });

  app.patch("/api/participant-connections/:id", isAuthenticated, async (req: any, res) => {
    try {
      const { status } = req.body;
      const connection = await storage.updateConnectionStatus(req.params.id, status);
      res.json(connection);
    } catch (error) {
      console.error("Error updating connection:", error);
      res.status(500).json({ message: "Failed to update connection" });
    }
  });

  // Messaging routes
  app.post("/api/experiences/:id/messages", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      if (!(await canAccessExperienceChat(userId, req.params.id))) {
        return res.status(403).json({ message: "A valid booking is required to access this event chat" });
      }
      const body = String(req.body.message ?? req.body.content ?? "").trim();
      if (!body || body.length > 2000) {
        return res.status(400).json({ message: "Message must be between 1 and 2000 characters" });
      }
      const recipientId = req.body.recipientId ? String(req.body.recipientId) : null;
      if (recipientId && !(await canAccessExperienceChat(recipientId, req.params.id))) {
        return res.status(400).json({ message: "Recipient is not a member of this event chat" });
      }
      if (recipientId && (await isBlockedEitherWay(userId, recipientId))) {
        return res.status(403).json({ message: BLOCKED_MESSAGE });
      }
      const message = await storage.createMessage({
        experienceId: req.params.id,
        userId,
        message: body,
        messageType: req.body.messageType || "text",
        isPrivate: !!recipientId,
        recipientId,
      });
      broadcastChatMessage(req.params.id, message);
      scheduleHubUnreadEmailNotifications(req.params.id, userId).catch((error) => {
        console.error("Error scheduling unread hub emails:", error);
      });
      scheduleCreatorHubNudge(req.params.id, userId, !!recipientId).catch((error) => {
        console.error("Error scheduling creator hub nudge:", error);
      });
      res.json(message);
    } catch (error) {
      console.error("Error creating message:", error);
      res.status(500).json({ message: "Failed to create message" });
    }
  });

  app.get("/api/experiences/:id/messages", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId || !(await canAccessExperienceChat(userId, req.params.id))) {
        return res.status(403).json({ message: "A valid booking is required to access this event chat" });
      }
      const [messages, blocked] = await Promise.all([storage.getMessages(req.params.id), blockedUserIds(userId)]);
      res.json(withoutBlocked(messages, blocked, (message) => message.userId).filter((message: any) =>
        !message.isPrivate || message.userId === userId || message.recipientId === userId
      ).reverse());
    } catch (error) {
      console.error("Error fetching messages:", error);
      res.status(500).json({ message: "Failed to fetch messages" });
    }
  });

  app.get("/api/experiences/:id/messages/preview", async (req, res) => {
    try {
      const preview = await db
        .select({
          id: experienceMessages.id,
          message: experienceMessages.message,
          createdAt: experienceMessages.createdAt,
          firstName: users.firstName,
          profileImageUrl: users.profileImageUrl,
        })
        .from(experienceMessages)
        .leftJoin(users, eq(experienceMessages.userId, users.id))
        .where(and(eq(experienceMessages.experienceId, req.params.id), eq(experienceMessages.isPrivate, false)))
        .orderBy(desc(experienceMessages.createdAt))
        .limit(3);
      res.json(preview.reverse());
    } catch (error) {
      console.error("Error fetching chat preview:", error);
      res.status(500).json({ message: "Failed to fetch chat preview" });
    }
  });

  app.get("/api/experiences/:id/social-proof-live", async (req, res) => {
    try {
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
      const rows = await db.select({
        firstName: users.firstName,
        location: participantProfiles.location,
        profileVisibility: participantProfiles.profileVisibility,
        bookedAt: bookings.bookingDate,
      }).from(bookings)
        .leftJoin(users, eq(bookings.userId, users.id))
        .leftJoin(participantProfiles, eq(bookings.userId, participantProfiles.userId))
        .where(and(
          eq(bookings.experienceId, req.params.id),
          inArray(bookings.status, ["pending", "deposit_authorized", "deposit_paid", "confirmed", "fully_paid"]),
          gt(bookings.bookingDate, since),
        ))
        .orderBy(desc(bookings.bookingDate))
        .limit(5);
      res.json({
        recentReservations: rows.map(row => ({
          firstName: row.firstName || "Someone",
          location: row.profileVisibility === "Public" ? row.location : null,
          bookedAt: row.bookedAt,
        })),
      });
    } catch (error) {
      console.error("Error fetching live social proof:", error);
      res.status(500).json({ message: "Failed to fetch live social proof" });
    }
  });

  app.post("/api/experiences/:id/messages/read", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId || !(await canAccessExperienceChat(userId, req.params.id))) {
        return res.status(403).json({ message: "Chat access denied" });
      }
      const now = new Date();
      await db.insert(experienceChatReads).values({ experienceId: req.params.id, userId, lastReadAt: now })
        .onConflictDoUpdate({
          target: [experienceChatReads.experienceId, experienceChatReads.userId],
          set: { lastReadAt: now, updatedAt: now },
        });
      res.json({ success: true, lastReadAt: now });
    } catch (error) {
      console.error("Error marking chat read:", error);
      res.status(500).json({ message: "Failed to mark chat read" });
    }
  });

  app.get("/api/messages/inbox", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });
      const user = await storage.getUser(userId);
      const userBookings = await storage.getUserBookings(userId);
      const eventIds = new Set(
        userBookings.filter((b) => activeChatBookingStatuses.includes(b.status as any)).map((b) => b.experienceId)
      );
      if (user?.role === "creator") {
        const owned = await storage.getExperiencesByCreator(userId);
        owned.forEach((experience) => eventIds.add(experience.id));
      }
      const ids = Array.from(eventIds);
      const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
      const pageSize = Math.min(50, Math.max(5, Number.parseInt(String(req.query.pageSize || "10"), 10) || 10));
      if (!ids.length) return res.json({ conversations: [], unreadCount: 0, pagination: { page, pageSize, total: 0, totalPages: 1 } });

      const [eventRows, allMessages, reads, blocked] = await Promise.all([
        db.select().from(experiences).where(inArray(experiences.id, ids)),
        db.select().from(experienceMessages).where(inArray(experienceMessages.experienceId, ids)).orderBy(desc(experienceMessages.createdAt)),
        db.select().from(experienceChatReads).where(and(eq(experienceChatReads.userId, userId), inArray(experienceChatReads.experienceId, ids))),
        blockedUserIds(userId),
      ]);
      const messages = withoutBlocked(allMessages, blocked, (message) => message.userId);
      const readMap = new Map(reads.map((read) => [read.experienceId, read.lastReadAt]));
      const conversations = eventRows.map((experience: any) => {
        const visible = messages.filter((message) => message.experienceId === experience.id &&
          (!message.isPrivate || message.userId === userId || message.recipientId === userId));
        const lastReadAt = readMap.get(experience.id);
        const unreadCount = visible.filter((message) => message.userId !== userId &&
          (!lastReadAt || (message.createdAt && message.createdAt > lastReadAt))).length;
        return {
          experienceId: experience.id,
          title: experience.title,
          coverImageUrl: experience.coverImageUrl,
          location: experience.location,
          lastMessage: visible[0]?.message ?? null,
          lastMessageAt: visible[0]?.createdAt ?? null,
          unreadCount,
        };
      }).sort((a, b) => new Date(b.lastMessageAt || 0).getTime() - new Date(a.lastMessageAt || 0).getTime());
      const total = conversations.length;
      res.json({
        conversations: conversations.slice((page - 1) * pageSize, page * pageSize),
        unreadCount: conversations.reduce((sum, item) => sum + item.unreadCount, 0),
        pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
      });
    } catch (error) {
      console.error("Error fetching inbox:", error);
      res.status(500).json({ message: "Failed to fetch inbox" });
    }
  });

  // Participant profiles
  app.get("/api/participant-profile/status", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      const profile = await storage.getProfile(userId);
      res.json({
        hasProfile: !!profile,
        profile: profile || null,
      });
    } catch (error) {
      console.error("Error checking participant profile status:", error);
      res.status(500).json({ message: "Failed to check profile status" });
    }
  });

  app.post("/api/participant-profile", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "User not authenticated" });
      }
      // Repair inline base64 avatars from older clients before they reach the DB.
      const body = await persistInlineImageFields(req.body || {}, ["avatarUrl"], userId);
      const validatedData = insertParticipantProfileSchema.parse({
        ...body,
        userId,
      });
      const profile = await storage.createOrUpdateProfile(validatedData);
      res.json(profile);
    } catch (error: any) {
      console.error("Error creating/updating profile:", error);
      if (error?.name === "ZodError") {
        return res.status(400).json({
          message: "Invalid profile data",
          errors: error.errors,
        });
      }
      res.status(500).json({ message: "Failed to create/update profile" });
    }
  });

  app.get("/api/participant-profile", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "User not authenticated" });
      }
      const profile = await storage.getProfile(userId);
      res.json(profile);
    } catch (error) {
      console.error("Error fetching profile:", error);
      res.status(500).json({ message: "Failed to fetch profile" });
    }
  });

  app.get("/api/experiences/:id/participants", isAuthenticated, async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user.claims.sub;
      // An id or a slug (Tim, 8 Dec): the event page is /e/<slug>, and asking
      // with the slug found no event, so its participant list came back empty.
      const found = await storage.getExperience(req.params.id) || await storage.getExperienceBySlug(req.params.id);
      const experienceId = found?.id ?? req.params.id;

      const profiles = await storage.getProfilesByExperience(experienceId, userId);
      res.json(profiles);
    } catch (error) {
      console.error("Error fetching participant profiles:", error);
      
      // Handle specific authorization error for private participant lists
      if (error instanceof Error && error.message === "UNAUTHORIZED_PRIVATE_PARTICIPANT_LIST") {
        return res.status(403).json({ 
          message: "Participant list is private",
          error: "UNAUTHORIZED_PRIVATE_PARTICIPANT_LIST"
        });
      }
      
      if (error instanceof Error && error.message === "Experience not found") {
        return res.status(404).json({ message: "Experience not found" });
      }
      
      res.status(500).json({ message: "Failed to fetch participant profiles" });
    }
  });

  // Creator profile routes
  /**
   * Whether this account may see the partner tooling.
   *
   * Role selection alone used to be the whole check, so a participant could
   * switch to Creator and immediately read the deal-type builder, the revenue
   * calculator and the Partners tab without having onboarded at all. The rules
   * live in shared/partnerAccess so the browser explains exactly what the
   * server enforced.
   */
  app.get("/api/partner-access", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const user = await storage.getUser(userId);
      const isAdmin = await checkIsAdmin(req);
      // A brand or promoter profile counts, not only the role column.
      const role = user
        ? partnerAccessRole(user.role, await rolesForUser(user, isAdmin))
        : "participant";

      // Only fetch what the role's rule actually reads.
      const [creatorProfile, venues] = await Promise.all([
        role === "creator" ? storage.getCreatorProfile(userId).catch(() => null) : null,
        role === "venue_provider" ? storage.getVenuesByCreator(userId).catch(() => []) : [],
      ]);

      res.json(resolvePartnerAccess({
        role,
        isAdmin,
        creatorProfile: creatorProfile
          ? { completed: creatorProfile.completed, approved: creatorProfile.approved }
          : null,
        venues: (venues || []).map((venue: any) => ({ status: venue?.status })),
      }));
    } catch (error) {
      console.error("Error resolving partner access:", error);
      res.status(500).json({ message: "Failed to resolve partner access" });
    }
  });

  /**
   * Creator profiles waiting on a decision. The venue equivalent already
   * existed at /api/admin/venues/pending; creators had no review step at all,
   * which is why every new creator account went straight to the tooling.
   */
  app.get("/api/admin/creator-profiles/pending", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const pending = await db
        .select()
        .from(creatorProfiles)
        .where(and(eq(creatorProfiles.completed, true), eq(creatorProfiles.approved, false)))
        .orderBy(desc(creatorProfiles.createdAt));
      res.json(onlyCity(pending, adminCityFrom(req.query), (profile: any) => profile.city || profile.location));
    } catch (error) {
      console.error("Error listing pending creator profiles:", error);
      res.status(500).json({ message: "Failed to list pending creator profiles" });
    }
  });

  app.patch("/api/admin/creator-profiles/:id/approval", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const approved = req.body?.approved === true;
      const [updated] = await db
        .update(creatorProfiles)
        .set({ approved, updatedAt: new Date() })
        .where(eq(creatorProfiles.id, req.params.id))
        .returning();
      if (!updated) return res.status(404).json({ message: "Creator profile not found" });
      res.json(updated);
    } catch (error) {
      console.error("Error updating creator profile approval:", error);
      res.status(500).json({ message: "Failed to update creator approval" });
    }
  });

  app.get("/api/creator-profile", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "User not authenticated" });
      }
      const profile = await storage.getCreatorProfile(userId);
      if (!profile) {
        return res.status(404).json({ message: "Creator profile not found" });
      }
      res.json(profile);
    } catch (error) {
      console.error("Error fetching creator profile:", error);
      res.status(500).json({ message: "Failed to fetch creator profile" });
    }
  });

  app.post("/api/creator-profile", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) {
        return res.status(401).json({ message: "User not authenticated" });
      }
      
      // Validate request body with schema (userId already excluded from schema)
      const validation = insertCreatorProfileSchema.safeParse(req.body);
      if (!validation.success) {
        return res.status(400).json({ 
          message: "Invalid profile data", 
          errors: validation.error.issues 
        });
      }
      
      const before = await storage.getCreatorProfile(userId);
      const saved = await storage.createOrUpdateCreatorProfile(userId, validation.data);
      const profile = await approveOnFirstCompletionIfOpen(before, saved);
      res.json(profile);
    } catch (error) {
      console.error("Error saving creator profile:", error);
      res.status(500).json({ message: "Failed to save creator profile" });
    }
  });

  app.get("/api/creator/experiences", isAuthenticated, async (req: any, res) => {
    try {
      const creatorId = req.user.claims.sub;
      const experiences = await storage.getExperiencesByCreator(creatorId);
      // Enrich with MVG progress from single source of truth
      const enrichedExperiences = await Promise.all(
        experiences.map(async (exp) => {
          const mvgProgress = await storage.getMVGProgress(exp.id);
          const mvgMet = mvgProgress.mvg_met;
          const resolvedMvgStatus = mvgMet ? 'met' : (exp.mvgStatus || 'pending');
          // A cancelled event keeps the count it ended with (66.18f): TEST 2
          // read "MVG 0/3" after its two buyers were refunded, not "2 of 3".
          let finalParticipantCount: number | null = null;
          if (exp.status === 'cancelled' && (exp as any).cancelledAt) {
            const cancelledAt = new Date((exp as any).cancelledAt).getTime();
            const rows = await storage.getBookingsByExperience(exp.id);
            finalParticipantCount = rows
              .filter((booking: any) => {
                // Test bookings never counted towards the minimum (Tim, 29 Nov).
                if (booking.testPayment) return false;
                const status = String(booking.status);
                if (["confirmed", "fully_paid", "deposit_paid", "deposit_authorized", "pending"].includes(status) && !booking.cancelledAt) return true;
                // Refunded or cancelled together with the event, not before it.
                return ["refunded", "cancelled"].includes(status) && booking.cancelledAt
                  && new Date(booking.cancelledAt).getTime() >= cancelledAt - 10 * 60 * 1000;
              })
              .reduce((sum: number, booking: any) => sum + Math.max(1, Number(booking.ticketQuantity) || 1), 0);
          }
          return {
            ...exp,
            finalParticipantCount,
            currentParticipants: mvgProgress.current_participants,
            participantCount: mvgProgress.current_participants,
            mvgMet,
            mvgStatus: resolvedMvgStatus,
            lifecycleStatus: computeLifecycleStatus({ ...exp, mvgStatus: resolvedMvgStatus, mvgMet }),
          };
        })
      );
      res.json(enrichedExperiences);
    } catch (error) {
      console.error("Error fetching creator experiences:", error);
      res.status(500).json({ message: "Failed to fetch creator experiences" });
    }
  });

  app.patch("/api/creator/experiences/:id/archive", isAuthenticated, async (req: any, res) => {
    try {
      const creatorId = req.user.claims.sub;
      const experience = await storage.getExperience(req.params.id);
      if (!experience || experience.creatorId !== creatorId) {
        return res.status(404).json({ message: "Experience not found" });
      }
      const archived = await storage.archiveExperience(
        experience.id,
        creatorId,
        req.body?.reason || "Archived by creator",
      );
      res.json(archived);
    } catch (error) {
      console.error("Error archiving creator experience:", error);
      res.status(500).json({ message: "Failed to archive experience" });
    }
  });

  // Backward-compatible endpoint for older creator dashboard builds. This is a
  // soft archive so bookings, payouts, and contract history remain auditable.
  app.delete("/api/experiences/:id", isAuthenticated, async (req: any, res) => {
    try {
      const creatorId = req.user.claims.sub;
      const experience = await storage.getExperience(req.params.id);
      if (!experience || experience.creatorId !== creatorId) {
        return res.status(404).json({ message: "Experience not found" });
      }
      res.json(await storage.archiveExperience(experience.id, creatorId, "Archived by creator"));
    } catch (error) {
      console.error("Error archiving creator experience:", error);
      res.status(500).json({ message: "Failed to archive experience" });
    }
  });

  // GET /api/creator/community — everyone who has ever booked or RSVP'd to one
  // of this creator's events, collapsed to one row per person.
  //
  // Most creators on the platform have no CRM of their own, so this is where
  // their audience lives. It is deliberately built from bookings rather than
  // from a separate membership table: the list is then always true, and nobody
  // has to remember to add anyone to it.
  app.get("/api/creator/community", isAuthenticated, async (req: any, res) => {
    try {
      const creatorId = resolveCurrentUserId(req);
      if (!creatorId) return res.status(401).json({ message: "Unauthorized" });

      const bookings = await storage.getBookingsByCreator(creatorId);
      if (!bookings.length) {
        return res.json({ members: [], totals: { members: 0, bookings: 0, repeat: 0 } });
      }

      const userIds = Array.from(new Set(bookings.map((booking: any) => booking.userId).filter(Boolean)));
      const people = userIds.length
        ? await db.select().from(users).where(inArray(users.id, userIds))
        : [];
      const personById = new Map(people.map((person: any) => [person.id, person]));

      // A cancelled booking still means the person came into the creator's
      // orbit, so they stay in the community — but their spend does not count.
      const countsAsAttending = (status: string | null) =>
        status === "confirmed" || status === "deposit_paid" || status === "fully_paid";
      // A sign-up is a booking that still stands (66.18g): cancelled, refunded
      // and failed bookings are not counted, and a person "came back" only
      // after more than one event that has actually taken place.
      // The same rule as every organiser number (@shared/organiserMoney): paid,
      // still standing, not a test payment.
      const stands = (booking: any) => countsAsBooked(booking);
      const attendedEvents = new Map<string, Set<string>>();

      const byUser = new Map<string, any>();
      for (const booking of bookings) {
        if (!booking.userId) continue;
        const person = personById.get(booking.userId);
        const existing = byUser.get(booking.userId) ?? {
          userId: booking.userId,
          name: [person?.firstName, person?.lastName].filter(Boolean).join(" ") || null,
          email: person?.email ?? null,
          avatarUrl: person?.profileImageUrl ?? null,
          joinedAt: person?.createdAt ?? null,
          eventCount: 0,
          bookingCount: 0,
          totalSpend: 0,
          currency: booking.experience?.currency || "eur",
          lastEventTitle: null as string | null,
          lastEventDate: null as Date | null,
          events: [] as string[],
          referredCount: 0,
          lastEventLive: false,
        };

        const live = stands(booking);
        if (live) existing.bookingCount += 1;
        if (live && countsAsAttending(booking.status)) {
          existing.totalSpend += numberOrZero(booking.amount);
        }
        if (live && booking.experienceId && !existing.events.includes(booking.experienceId)) {
          existing.events.push(booking.experienceId);
          existing.eventCount = existing.events.length;
        }
        if (live && booking.experienceId && booking.experience && booking.experience.status !== "cancelled"
          && (booking.attendanceStatus === "attended" || hasExperiencePassed(booking.experience))) {
          const seen = attendedEvents.get(booking.userId) ?? new Set<string>();
          seen.add(booking.experienceId);
          attendedEvents.set(booking.userId, seen);
        }

        // The latest event a person signed up for; one they only cancelled
        // says so instead of passing for their latest event.
        const startDate = booking.experience?.startDate ? new Date(booking.experience.startDate) : null;
        const preferLive = live || !existing.lastEventLive;
        if (startDate && preferLive && (!existing.lastEventDate || startDate > existing.lastEventDate || (live && !existing.lastEventLive))) {
          existing.lastEventDate = startDate;
          existing.lastEventLive = live;
          // A test booking is not cancelled; it is only left out of the counts.
          const why = live ? "" : isCountedTestBooking(booking) ? " (test booking)" : " (cancelled)";
          existing.lastEventTitle = booking.experience?.title ? `${booking.experience.title}${why}` : null;
        }

        byUser.set(booking.userId, existing);
      }

      // Someone who brought other people is the creator's most valuable
      // contact, so the tab has to be able to show that.
      for (const booking of bookings) {
        if (!booking.promoterId) continue;
        const promoter = byUser.get(booking.promoterId);
        if (promoter) promoter.referredCount += 1;
      }

      // The "events" figure already on this tab counts only this organiser's
      // events, which is the number a loyalty reward is about. The
      // platform-wide total answers a different question, so both are shown.
      const attendance = await getAttendanceCountsForUsers(userIds as string[], creatorId);

      const members = Array.from(byUser.values())
        .map(({ lastEventLive: _lastEventLive, ...member }) => ({
          ...member,
          eventsWithMe: attendance.get(member.userId)?.withOrganiser ?? member.eventCount,
          eventsPlatformWide: attendance.get(member.userId)?.platformWide ?? member.eventCount,
          lastEventDate: member.lastEventDate ? member.lastEventDate.toISOString() : null,
        }))
        .sort((a, b) => (b.eventCount - a.eventCount) || (b.totalSpend - a.totalSpend));

      res.json({
        members,
        totals: {
          // People with at least one booking that counts (a test account's
          // own bookings do not make it a member of the community).
          members: members.filter((member: any) => member.bookingCount > 0).length,
          bookings: bookings.filter(stands).length,
          repeat: Array.from(attendedEvents.values()).filter((events) => events.size > 1).length,
        },
      });
    } catch (error) {
      console.error("Error fetching creator community:", error);
      res.status(500).json({ message: "Failed to fetch community" });
    }
  });

  // GET /api/creator/headcount — how many people are actually coming, and what
  // they paid, per event and in total.
  //
  // The only place a true head count existed was the public event page, which
  // recomputes it from live bookings. The dashboard read stale columns, so a
  // creator could not answer "how many are coming and how much have I taken?"
  // without opening their own listing. Same source as the public page here, so
  // the two cannot disagree.
  /**
   * The organiser's check-in list for one event.
   *
   * Attendance is the organiser's to confirm. A scan is one way to set it and
   * ticking the list by hand is another; both carry the same weight, because an
   * event where nobody scanned did not have nobody turn up.
   */
  app.get("/api/experiences/:id/check-in", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const experience = await storage.getExperience(req.params.id);
      if (!experience) return res.status(404).json({ message: "Experience not found" });

      const isAdmin = await checkIsAdmin(req);
      if (experience.creatorId !== userId && !isAdmin) {
        return res.status(403).json({ message: "Access denied" });
      }

      const bookings = await storage.getBookingsByExperience(experience.id);
      const active = (bookings || []).filter((booking: any) =>
        isActiveParticipantBooking(booking.status));

      const attendees = await Promise.all(active.map(async (booking: any) => {
        const user = await storage.getUser(booking.userId);
        return {
          bookingId: booking.id,
          name: [user?.firstName, user?.lastName].filter(Boolean).join(" ") || "Guest",
          ticketName: booking.ticketName,
          ticketQuantity: normalizeTicketQuantity(booking.ticketQuantity),
          attendanceStatus: booking.attendanceStatus || "unknown",
          attendanceSource: booking.attendanceSource || null,
          addonName: booking.addonName,
          addonQuantity: Number(booking.addonQuantity) || 0,
          addonRedeemedAt: booking.addonRedeemedAt,
        };
      }));

      res.json({
        experienceId: experience.id,
        title: experience.title,
        attendance: summariseEventAttendance(active as any[]),
        attendees,
      });
    } catch (error) {
      console.error("Error loading check-in list:", error);
      res.status(500).json({ message: "Failed to load check-in list" });
    }
  });

  /** Mark one booking present or absent. */
  app.patch("/api/bookings/:id/attendance", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const { status } = req.body || {};
      if (!isAttendanceStatus(status)) {
        return res.status(400).json({ message: "status must be attended, no_show or unknown" });
      }

      const booking = await storage.getBooking(req.params.id);
      if (!booking) return res.status(404).json({ message: "Booking not found" });

      const experience = await storage.getExperience(booking.experienceId);
      const isAdmin = await checkIsAdmin(req);
      if (!experience || (experience.creatorId !== userId && !isAdmin)) {
        return res.status(403).json({ message: "Only the organiser can mark attendance" });
      }

      const updated = await storage.markBookingAttendance(booking.id, status, "organiser");
      res.json({
        bookingId: updated?.id,
        attendanceStatus: updated?.attendanceStatus,
      });
    } catch (error) {
      console.error("Error marking attendance:", error);
      res.status(500).json({ message: "Failed to mark attendance" });
    }
  });

  /**
   * Scan a ticket's QR.
   *
   * Does two jobs at once because they happen at the same moment: it checks the
   * guest in, and it redeems whatever add-on they bought. Redeeming is the part
   * that needs a scan — before this, a venue had only the guest's word that
   * their coffee was paid for.
   */
  app.post("/api/check-in/scan", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Unauthorized" });

      const { qrToken, redeemAddon } = req.body || {};
      if (typeof qrToken !== "string" || qrToken.trim() === "") {
        return res.status(400).json({ message: "A ticket code is required" });
      }

      const booking = await storage.getBookingByQrToken(qrToken.trim());
      if (!booking) {
        return res.status(404).json({ message: "That ticket was not recognised" });
      }

      const experience = await storage.getExperience(booking.experienceId);
      if (!experience) return res.status(404).json({ message: "Experience not found" });

      // The organiser, the venue hosting it, or an admin. A venue has to be able
      // to redeem at its own counter without the organiser standing there.
      const isAdmin = await checkIsAdmin(req);
      const venues = await storage.getVenuesByCreator(userId);
      const hostsThisEvent = venues.some((venue: any) => venue.id === experience.linkedVenueId);
      if (experience.creatorId !== userId && !hostsThisEvent && !isAdmin) {
        return res.status(403).json({ message: "You cannot scan tickets for this event" });
      }

      if (!isActiveParticipantBooking(booking.status)) {
        return res.status(409).json({
          message: "That booking is cancelled or refunded",
          attendanceStatus: booking.attendanceStatus,
        });
      }

      const alreadyCheckedIn = booking.attendanceStatus === "attended";
      const updated = alreadyCheckedIn
        ? booking
        : await storage.markBookingAttendance(booking.id, "attended", "qr");

      let addonRedeemedAt = booking.addonRedeemedAt;
      let addonAlreadyRedeemed = false;
      const addonQuantity = Number(booking.addonQuantity) || 0;

      if (redeemAddon === true && addonQuantity > 0) {
        if (booking.addonRedeemedAt) {
          addonAlreadyRedeemed = true;
        } else {
          const redeemed = await storage.redeemBookingAddon(booking.id, userId);
          addonRedeemedAt = redeemed?.addonRedeemedAt ?? null;
        }
      }

      res.json({
        bookingId: booking.id,
        experienceId: experience.id,
        experienceTitle: experience.title,
        ticketName: booking.ticketName,
        ticketQuantity: normalizeTicketQuantity(booking.ticketQuantity),
        attendanceStatus: updated?.attendanceStatus || "attended",
        alreadyCheckedIn,
        addonName: booking.addonName,
        addonQuantity,
        addonRedeemedAt,
        addonAlreadyRedeemed,
      });
    } catch (error) {
      console.error("Error scanning ticket:", error);
      res.status(500).json({ message: "Failed to scan ticket" });
    }
  });

  /**
   * An organiser's average verified turnout.
   *
   * Built only from events that have finished and that the organiser actually
   * confirmed. Events left unmarked are excluded rather than counted as zero —
   * forgetting to mark a list is not a bad turnout — and the event currently
   * being proposed is never included, or the figure could be inflated simply by
   * listing something with a large capacity.
   */
  app.get("/api/creators/:id/turnout", async (req: any, res) => {
    try {
      const experiences = await storage.getExperiencesByCreator(req.params.id);
      const now = Date.now();

      const events = await Promise.all((experiences || []).map(async (experience: any) => {
        const bookings = await storage.getBookingsByExperience(experience.id);
        const active = (bookings || []).filter((booking: any) =>
          isActiveParticipantBooking(booking.status));
        const endsAt = experience.endDate || experience.startDate;

        return {
          experienceId: experience.id,
          hasFinished: !!endsAt
            && new Date(endsAt).getTime() < now
            && experience.status !== "cancelled",
          attendance: summariseEventAttendance(active as any[]),
        };
      }));

      const summary = calculateAverageTurnout(events, {
        excludeExperienceId: typeof req.query.excludeExperienceId === "string"
          ? req.query.excludeExperienceId
          : null,
      });

      res.json(summary ?? {
        averageTurnout: 0,
        eventsCounted: 0,
        totalAttendees: 0,
        eventsUnconfirmed: events.filter((event) =>
          event.hasFinished && !event.attendance.isConfirmed).length,
      });
    } catch (error) {
      console.error("Error computing creator turnout:", error);
      res.status(500).json({ message: "Failed to compute turnout" });
    }
  });

  app.get("/api/creator/headcount", isAuthenticated, async (req: any, res) => {
    try {
      const creatorId = resolveCurrentUserId(req);
      if (!creatorId) return res.status(401).json({ message: "Unauthorized" });

      const owned = await storage.getExperiencesByCreator(creatorId);
      if (!owned.length) {
        return res.json({
          events: [],
          totals: {
            rsvps: 0,
            ticketsSold: 0,
            attendees: 0,
            donations: 0,
            grossRevenue: 0,
            addOnRevenue: 0,
            addOnsSold: 0,
            currency: "eur",
          },
        });
      }

      const events = await Promise.all(owned.map(async (experience: any) => {
        const all = await storage.getBookingsByExperience(experience.id);
        // The same rule as every organiser number (@shared/organiserMoney): paid,
        // still standing, not a test payment. Capacity checks keep their own
        // stricter count (isActiveRegistration) at checkout.
        const active = (all || []).filter((booking: any) => countsAsBooked(booking));

        const skus: any[] = Array.isArray(experience.ticketSkus) ? experience.ticketSkus : [];
        const skuById = new Map(skus.map((sku: any, index: number) => [ticketId(sku, index), sku]));

        let rsvps = 0;
        let ticketsSold = 0;
        let donations = 0;
        let grossRevenue = 0;
        let addOnRevenue = 0;
        let addOnsSold = 0;

        for (const booking of active) {
          const quantity = normalizeTicketQuantity(booking.ticketQuantity);
          const sku = booking.ticketSkuId ? skuById.get(booking.ticketSkuId) : undefined;
          const paid = numberOrZero(booking.amount);
          // The sale, as Money counts it (totalPrice): on a deposit booking the
          // charge so far is only the deposit (27 Nov: one source).
          grossRevenue += numberOrZero(booking.totalPrice ?? booking.amount);

          // Add-on money is part of gross — it ran through the platform like
          // any other charge — but an organiser needs it broken out, because
          // "32 people came and 11 bought a coffee" is two different numbers.
          const addonMoney = numberOrZero(booking.addonTotal);
          addOnRevenue += addonMoney;
          addOnsSold += Math.max(0, Number(booking.addonQuantity) || 0);

          // A free RSVP is a head, not a sale. Counting the two together is
          // what made the dashboard's single "bookings" number meaningless for
          // an organiser running free community runs alongside paid workshops.
          const mode = sku?.pricingMode
            ?? (numberOrZero(sku?.pricePerPerson) === 0 && sku ? "free_rsvp" : "fixed");

          if (mode === "free_rsvp") {
            rsvps += quantity;
            // Someone who chose to pay on a free ticket has donated.
            if (paid > 0) donations += paid;
          } else if (mode === "pwyw") {
            ticketsSold += quantity;
            donations += paid;
          } else if (mode === "combi") {
            // A combi is one RSVP with an optional extra on top. Free entry is
            // a head; paid entry is a sale. The add-on decides neither — it is
            // already counted in addOnsSold.
            if (numberOrZero(sku?.pricePerPerson) > 0) {
              ticketsSold += quantity;
            } else {
              rsvps += quantity;
            }
          } else {
            ticketsSold += quantity;
          }
        }

        return {
          id: experience.id,
          title: experience.title,
          status: experience.status,
          startDate: experience.startDate,
          currency: (experience.currency || "eur").toLowerCase(),
          capacity: experience.maxParticipants ?? null,
          // No minimum line for an event without a minimum group (66.5): the
          // switch is requireMinimumParticipants; mvgEnabled defaults to true.
          minimumParticipants: experience.requireMinimumParticipants === true
            ? (experience.minimumParticipants ?? experience.mvgMin ?? null)
            : null,
          rsvps,
          ticketsSold,
          attendees: rsvps + ticketsSold,
          // "Registered" by the shared rule (paid, not a test); "left" as
          // checkout counts it, with reserved and test seats taken too.
          ticketRegistrations: (() => {
            const seats = new Map(ticketRegistrationCounts(experience.ticketSkus, all || [])
              .map((row) => [row.ticketSkuId, row.remaining]));
            return ticketRegistrationCounts(experience.ticketSkus, active)
              .map((row) => ({ ...row, remaining: seats.has(row.ticketSkuId) ? seats.get(row.ticketSkuId)! : row.remaining }));
          })(),
          donations,
          grossRevenue,
          addOnRevenue,
          addOnsSold,
        };
      }));

      // Currency is per event, so a total only means something when they agree.
      const currencies = Array.from(new Set(events.map((event) => event.currency)));
      const totals = events.reduce((sum, event) => ({
        rsvps: sum.rsvps + event.rsvps,
        ticketsSold: sum.ticketsSold + event.ticketsSold,
        attendees: sum.attendees + event.attendees,
        donations: sum.donations + event.donations,
        grossRevenue: sum.grossRevenue + event.grossRevenue,
        addOnRevenue: sum.addOnRevenue + event.addOnRevenue,
        addOnsSold: sum.addOnsSold + event.addOnsSold,
        currency: sum.currency,
      }), {
        rsvps: 0,
        ticketsSold: 0,
        attendees: 0,
        donations: 0,
        grossRevenue: 0,
        addOnRevenue: 0,
        addOnsSold: 0,
        currency: currencies[0] || "eur",
      });

      res.json({
        events: events.sort((a, b) =>
          new Date(b.startDate || 0).getTime() - new Date(a.startDate || 0).getTime()),
        totals,
        mixedCurrencies: currencies.length > 1,
      });
    } catch (error) {
      console.error("Error fetching creator headcount:", error);
      res.status(500).json({ message: "Failed to fetch headcount" });
    }
  });

  // Real creator analytics. This previously returned the raw experiences array, so
  // every metric on the dashboard resolved to undefined and rendered as a fake "0".
  // Only metrics we actually track are returned — no fabricated numbers.
  app.get("/api/creator/analytics/:period", isAuthenticated, async (req: any, res) => {
    try {
      const creatorId = req.user.claims.sub;
      const experiences = await storage.getExperiencesByCreator(creatorId);

      const perExperience = await Promise.all(
        (experiences || []).map(async (experience: any) => {
          const experienceBookings = await storage.getBookingsByExperience(experience.id);
          // The same rule as every organiser number (@shared/organiserMoney, 27 Nov, point 5).
          const active = (experienceBookings || []).filter((booking: any) => countsAsBooked(booking));
          return {
            id: experience.id,
            title: experience.title,
            status: experience.status,
            bookings: sumBookingTicketQuantity(active),
            // Confirmed: paid and the group is reached.
            confirmed: eventMoneyState(experience) === "confirmed" ? sumBookingTicketQuantity(active) : 0,
          };
        }),
      );

      const totalBookings = perExperience.reduce((sum, row) => sum + row.bookings, 0);
      const confirmedBookings = perExperience.reduce((sum, row) => sum + row.confirmed, 0);

      res.json({
        totalExperiences: perExperience.length,
        publishedExperiences: perExperience.filter((row) => row.status === "approved").length,
        totalBookings,
        confirmedBookings,
        topExperiences: perExperience
          .filter((row) => row.bookings > 0)
          .sort((left, right) => right.bookings - left.bookings)
          .slice(0, 5),
      });
    } catch (error) {
      console.error("Error fetching creator analytics:", error);
      res.status(500).json({ message: "Failed to fetch creator analytics" });
    }
  });

  /**
   * Real money for the creator dashboard, computed from booking rows.
   *
   * Both the header ledger strip and the revenue cards read this, so they can no
   * longer disagree the way they did when one came from a zero stub and the
   * other summed every booking (cancellations included) in dollars.
   */
  async function getCreatorEarningsBreakdown(creatorId: string) {
    const creatorBookings = await storage.getBookingsByCreator(creatorId);
    // Platform fee comes from the database, never a constant.
    const [settings] = await db.select().from(platformSettings).limit(1);
    const defaultPlatformFeePct = parseFloat(
      settings?.platformFeePercentage?.toString() ?? String(FIXED_PLATFORM_FEE_PCT),
    );
    return summarizeCreatorEarnings(creatorBookings, { defaultPlatformFeePct });
  }

  /**
   * The organiser's numbers, defined once (Tim, 27 Nov, point 5): Confirmed and
   * Held until minimum reached, the split, people coming. Overview, Money, the
   * Orders page, the event card and Community all read this.
   */
  async function getOrganiserMoney(creatorId: string) {
    const [events, creatorBookings] = await Promise.all([
      storage.getExperiencesByCreator(creatorId),
      storage.getBookingsByCreator(creatorId),
    ]);
    const [settings] = await db.select().from(platformSettings).limit(1);
    const defaultPlatformFeePct = parseFloat(
      settings?.platformFeePercentage?.toString() ?? String(FIXED_PLATFORM_FEE_PCT),
    );
    return summariseOrganiserMoney(events as any, creatorBookings as any, { defaultPlatformFeePct });
  }

  app.get("/api/creator/money", isAuthenticated, async (req: any, res) => {
    try {
      res.json(await getOrganiserMoney(req.user.claims.sub));
    } catch (error) {
      console.error("Error fetching organiser money:", error);
      res.status(500).json({ message: "Failed to fetch your numbers" });
    }
  });

  app.get("/api/creator/earnings/:period", isAuthenticated, async (req: any, res) => {
    try {
      const { summary, byExperience } = await getCreatorEarningsBreakdown(req.user.claims.sub);
      res.json({
        summary,
        byExperience,
        period: Number.parseInt(req.params.period, 10) || 30,
      });
    } catch (error) {
      console.error("Error fetching creator earnings:", error);
      res.status(500).json({ message: "Failed to fetch creator earnings" });
    }
  });

  // Announcements
  app.post("/api/experiences/:id/announcements", isAuthenticated, async (req: any, res) => {
    try {
      const creatorId = req.user.claims.sub;
      // Only the event's own organiser (or admin) posts its updates. Any
      // signed-in account could post one to any event.
      const target: any = await storage.getExperience(req.params.id);
      if (!target) return res.status(404).json({ message: "Event not found" });
      if (target.creatorId !== creatorId && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Only the organiser can post updates to this event" });
      }
      const announcement = await storage.createAnnouncement({
        ...req.body,
        experienceId: req.params.id,
        creatorId,
      });
      res.json(announcement);
    } catch (error) {
      console.error("Error creating announcement:", error);
      res.status(500).json({ message: "Failed to create announcement" });
    }
  });

  app.get("/api/experiences/:id/announcements", isAuthenticated, async (req: any, res) => {
    try {
      const announcements = await storage.getAnnouncements(req.params.id);
      res.json(announcements);
    } catch (error) {
      console.error("Error fetching announcements:", error);
      res.status(500).json({ message: "Failed to fetch announcements" });
    }
  });

  // Message reactions
  app.post("/api/messages/:id/reactions", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const reaction = await storage.createReaction({
        messageId: req.params.id,
        userId,
        reactionType: req.body.reactionType,
      });
      res.json(reaction);
    } catch (error) {
      console.error("Error creating reaction:", error);
      res.status(500).json({ message: "Failed to create reaction" });
    }
  });

  app.get("/api/messages/:id/reactions", isAuthenticated, async (req: any, res) => {
    try {
      const reactions = await storage.getReactions(req.params.id);
      res.json(reactions);
    } catch (error) {
      console.error("Error fetching reactions:", error);
      res.status(500).json({ message: "Failed to fetch reactions" });
    }
  });

  app.delete("/api/messages/:id/reactions", isAuthenticated, async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user?.claims?.sub;
      await storage.removeReaction(req.params.id);
      res.json({ message: "Reaction removed" });
    } catch (error) {
      console.error("Error removing reaction:", error);
      res.status(500).json({ message: "Failed to remove reaction" });
    }
  });

  // Get community profiles
  app.get("/api/community/profiles", async (req, res) => {
    try {
      const profiles = await storage.getAllParticipantProfiles();
      res.json(profiles);
    } catch (error) {
      console.error("Error fetching community profiles:", error);
      res.status(500).json({ error: "Failed to fetch community profiles" });
    }
  });

  app.put("/api/participant-profile", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user?.claims?.sub;

      if (!userId) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      const body = await persistInlineImageFields(req.body || {}, ["avatarUrl"], userId);
      const validatedData = insertParticipantProfileSchema.partial().parse(body);
      const profile = await storage.updateParticipantProfile(userId, validatedData);
      res.json(profile);
    } catch (error) {
      console.error("Error updating participant profile:", error);
      res.status(500).json({ message: "Failed to update participant profile" });
    }
  });

  app.get("/api/participant-profiles", async (req, res) => {
    try {
      const profiles = await storage.getAllParticipantProfiles();
      res.json(profiles);
    } catch (error) {
      console.error("Error fetching participant profiles:", error);
      res.status(500).json({ message: "Failed to fetch participant profiles" });
    }
  });

  // Participant roles routes for creator-defined roles
  app.post("/api/experiences/:experienceId/participant-roles", isAuthenticated, async (req: any, res) => {
    try {
      const { experienceId } = req.params;
      const userId = req.user.claims.sub;
      
      // Verify user is the creator of this experience
      const experience = await storage.getExperience(experienceId);
      if (!experience || experience.creatorId !== userId) {
        return res.status(403).json({ message: "Only the creator can define participant roles" });
      }
      
      const roleData = {
        ...req.body,
        experienceId,
        currentCount: 0
      };
      
      const role = await storage.createParticipantRole(roleData);
      res.status(201).json(role);
    } catch (error: any) {
      console.error("Error creating participant role:", error);
      res.status(500).json({ message: "Failed to create participant role" });
    }
  });

  app.get("/api/experiences/:experienceId/participant-roles", async (req, res) => {
    try {
      const { experienceId } = req.params;
      const experience = await storage.getExperience(experienceId);
      if (!experience) return res.status(404).json({ message: "Experience not found" });
      const roles = await syncBuilderParticipantRoles(experience);
      res.json(roles);
    } catch (error: any) {
      console.error("Error fetching participant roles:", error);
      res.status(500).json({ message: "Failed to fetch participant roles" });
    }
  });

  app.post("/api/experiences/:experienceId/role-assignments", isAuthenticated, async (req: any, res) => {
    try {
      const { experienceId } = req.params;
      const { roleId } = req.body;
      const userId = req.user.claims.sub;

      if (!roleId) return res.status(400).json({ message: "roleId is required" });

      const [experience, role] = await Promise.all([
        storage.getExperience(experienceId),
        storage.getParticipantRole(roleId),
      ]);
      if (!experience) return res.status(404).json({ message: "Experience not found" });
      if (!role || role.experienceId !== experienceId) {
        return res.status(404).json({ message: "Role not found for this experience" });
      }
      const existingAssignment = await storage.getParticipantRoleAssignment(roleId, userId);
      const blockReason = getRoleApplicationBlockReason({
        creatorId: experience.creatorId,
        applicantId: userId,
        experienceStatus: experience.status,
        currentCount: role.currentCount,
        maxCount: role.maxCount,
        existingStatus: existingAssignment?.status,
      });
      if (blockReason) {
        return res.status(409).json({ message: blockReason, assignment: existingAssignment });
      }
      
      const assignmentData = {
        roleId,
        userId,
        experienceId,
        status: "pending" as const,
        appliedAt: new Date()
      };
      
      const assignment = await storage.assignParticipantRole(assignmentData);

      notificationService.sendRoleApplicationReceivedEmail({
        assignmentId: assignment.id,
        creatorId: experience.creatorId,
        applicantId: userId,
        experience,
        roleName: role.name,
      }).catch((error) => console.error("Role application notification failed:", error?.message || error));

      notificationService.sendRoleApplicationConfirmationEmail({
        assignmentId: assignment.id,
        applicantId: userId,
        experience,
        roleName: role.name,
      }).catch((error) => console.error("Role application confirmation failed:", error?.message || error));

      res.status(201).json(assignment);
    } catch (error: any) {
      console.error("Error applying for participant role:", error);
      res.status(500).json({ message: "Failed to apply for role" });
    }
  });

  app.get("/api/experiences/:experienceId/role-assignments", isAuthenticated, async (req: any, res) => {
    try {
      const { experienceId } = req.params;
      const userId = req.user.claims.sub;
      const experience = await storage.getExperience(experienceId);
      if (!experience) return res.status(404).json({ message: "Experience not found" });
      const assignments = await storage.getParticipantRoleAssignments(experienceId);
      res.json(experience.creatorId === userId
        ? assignments
        : assignments.filter((assignment: any) => assignment.userId === userId));
    } catch (error: any) {
      console.error("Error fetching role assignments:", error);
      res.status(500).json({ message: "Failed to fetch role assignments" });
    }
  });

  app.get("/api/community/role-opportunities", isAuthenticated, async (req: any, res) => {
    try {
      const activeExperiences = await db
        .select()
        .from(experiences)
        .where(inArray(experiences.status, ["approved", "published"]));
      await Promise.all(activeExperiences.map(syncBuilderParticipantRoles));
      const opportunities = await storage.getParticipantRoleOpportunities(req.user.claims.sub);
      res.json(opportunities);
    } catch (error: any) {
      console.error("Error fetching role opportunities:", error);
      res.status(500).json({ message: "Failed to fetch role opportunities" });
    }
  });

  app.get("/api/participant/role-applications", isAuthenticated, async (req: any, res) => {
    try {
      const applications = await storage.getParticipantRoleApplicationsForUser(req.user.claims.sub);
      res.json(applications);
    } catch (error: any) {
      console.error("Error fetching participant role applications:", error);
      res.status(500).json({ message: "Failed to fetch your role applications" });
    }
  });

  app.get("/api/creator/role-applications", isAuthenticated, async (req: any, res) => {
    try {
      const applications = await storage.getParticipantRoleApplicationsForCreator(req.user.claims.sub);
      res.json(applications);
    } catch (error: any) {
      console.error("Error fetching creator role applications:", error);
      res.status(500).json({ message: "Failed to fetch role applications" });
    }
  });

  app.get("/api/creator/approved-roles", isAuthenticated, async (req: any, res) => {
    try {
      const approvedRoles = await storage.getApprovedParticipantRolesForCreator(req.user.claims.sub);
      res.json(approvedRoles);
    } catch (error: any) {
      console.error("Error fetching creator approved roles:", error);
      res.status(500).json({ message: "Failed to fetch approved roles" });
    }
  });

  app.post("/api/creator/role-applications/:assignmentId/:action", isAuthenticated, async (req: any, res) => {
    try {
      const { assignmentId, action } = req.params;
      if (action !== "approve" && action !== "decline") {
        return res.status(400).json({ message: "Action must be approve or decline" });
      }

      const assignment = await storage.getParticipantRoleAssignmentById(assignmentId);
      if (!assignment) return res.status(404).json({ message: "Role application not found" });

      const [experience, role] = await Promise.all([
        storage.getExperience(assignment.experienceId),
        storage.getParticipantRole(assignment.roleId),
      ]);
      if (!experience || experience.creatorId !== req.user.claims.sub) {
        return res.status(403).json({ message: "Only the experience creator can resolve this application" });
      }
      if (!role) return res.status(404).json({ message: "Role not found" });

      let resolved;
      try {
        resolved = await storage.resolveParticipantRoleAssignment(
          assignmentId,
          action === "approve" ? "confirmed" : "declined",
        );
      } catch (error: any) {
        if (error.message === "ROLE_IS_FULL") {
          return res.status(409).json({ message: "This role is already full" });
        }
        if (error.message === "ROLE_APPLICATION_ALREADY_RESOLVED") {
          return res.status(409).json({ message: "This application has already been resolved" });
        }
        throw error;
      }

      notificationService.sendRoleApplicationResolvedEmail({
        assignmentId: assignment.id,
        applicantId: assignment.userId,
        experience,
        roleName: role.name,
        status: action === "approve" ? "confirmed" : "declined",
      }).catch((error) => console.error("Role resolution notification failed:", error?.message || error));

      res.json(resolved);
    } catch (error: any) {
      console.error("Error resolving role application:", error);
      res.status(500).json({ message: "Failed to resolve role application" });
    }
  });

  // Carries every attendee's bio, occupation and skills, so it is restricted to
  // people who are actually on the event: the creator, an admin, or someone
  // holding an active booking. It was public, which handed the whole roster to
  // anyone who opened the page.
  app.get("/api/experiences/:experienceId/participants-with-skills", isAuthenticated, async (req: any, res) => {
    try {
      const { experienceId } = req.params;
      const userId = resolveCurrentUserId(req);
      if (!userId || !(await canAccessExperienceChat(userId, experienceId))) {
        return res.status(403).json({ message: "A valid booking is required to view participants" });
      }
      const participants = await storage.getParticipantsWithSkillsAndRoles(experienceId);
      res.json(participants);
    } catch (error: any) {
      console.error("Error fetching participants with skills:", error);
      res.status(500).json({ message: "Failed to fetch participants with skills" });
    }
  });

  // Duplicate endpoint removed - kept main one at line 874

  app.get("/objects/:objectPath(*)", async (req, res) => {
    try {
      const objectStorageService = new ObjectStorageService();
      const objectFile = await objectStorageService.getObjectEntityFile(req.path);
      objectStorageService.downloadObject(objectFile, res);
    } catch (error) {
      console.error("Error serving object:", error);
      if (error instanceof ObjectNotFoundError) {
        return res.sendStatus(404);
      }
      return res.sendStatus(500);
    }
  });

  app.get("/public-objects/:filePath(*)", async (req, res) => {
    try {
      const filePath = req.params.filePath;
      const objectStorageService = new ObjectStorageService();
      const file = await objectStorageService.searchPublicObject(filePath);
      if (!file) {
        return res.status(404).json({ error: "File not found" });
      }
      objectStorageService.downloadObject(file, res);
    } catch (error) {
      console.error("Error searching for public object:", error);
      return res.status(500).json({ error: "Internal server error" });
    }
  });

  // AI Itinerary Generation Endpoint
  app.post('/api/generate-itinerary', async (req, res) => {
    try {
      const { title, startDate, endDate, experienceType, category, location, customPrompt } = req.body;
      
      if (!title || !startDate || !endDate || !location) {
        return res.status(400).json({ error: "Missing required fields: title, startDate, endDate, location" });
      }
      
      // Generate AI-powered itinerary using OpenAI
      const itinerary = await generateItinerary(
        title,
        new Date(startDate),
        new Date(endDate),
        experienceType,
        category,
        location,
        customPrompt
      );
      
      res.json({
        itinerary,
        message: "AI itinerary generated successfully"
      });
    } catch (error) {
      console.error("Error generating AI itinerary:", error);
      res.status(500).json({ error: "Failed to generate itinerary. Please try again." });
    }
  });

  // Seed sample participant profiles
  app.post("/api/seed-profiles", async (req, res) => {
    try {
      const sampleProfiles = [
        {
          userId: "sample-user-1",
          displayName: "Maya Rodriguez",
          bio: "Digital nomad and wellness coach passionate about mindful travel and sustainable living. I love connecting with nature and helping others find balance in their lives.",
          location: "Lisbon, Portugal",
          interests: ["Yoga", "Meditation", "Sustainable Travel", "Digital Marketing", "Mindfulness"],
          experienceLevel: "Experienced",
          travelStyle: ["Adventure", "Wellness", "Cultural Immersion"],
          fitnessLevel: "Active",
          occupation: "Wellness Coach & Content Creator",
          skills: ["Yoga Instruction", "Content Creation", "Community Building", "Digital Marketing", "Portuguese"],
          willingToTakeRoles: true,
          rolePreferences: ["Wellness Guide", "Community Facilitator", "Content Coordinator"],
          languages: ["English", "Spanish", "Portuguese"],
          professionalInterests: ["Health & Wellness", "Digital Marketing", "Sustainable Tourism"],
          profileVisibility: "Public",
          contactMethod: "In-App Messaging",
          dietaryPreferences: ["Vegetarian", "Organic"],
          emergencyContact: "Carlos Rodriguez (Brother) - +34 123 456 789"
        },
        {
          userId: "sample-user-2", 
          displayName: "Alex Chen",
          bio: "Software engineer turned adventure photographer. I capture stories through my lens while exploring remote destinations. Always up for adrenaline-pumping activities and meeting fellow adventurers.",
          location: "Vancouver, Canada",
          interests: ["Photography", "Rock Climbing", "Hiking", "Technology", "Adventure Sports"],
          experienceLevel: "Expert",
          travelStyle: ["Adventure", "Photography", "Off-the-beaten-path"],
          fitnessLevel: "Very Active",
          occupation: "Adventure Photographer & Software Engineer",
          skills: ["Photography", "Rock Climbing", "Software Development", "Drone Operation", "Video Editing"],
          willingToTakeRoles: true,
          rolePreferences: ["Photographer", "Technical Support", "Safety Coordinator"],
          languages: ["English", "Mandarin", "French"],
          professionalInterests: ["Photography", "Technology", "Adventure Tourism"],
          profileVisibility: "Public",
          contactMethod: "In-App Messaging",
          dietaryPreferences: ["No restrictions"],
          emergencyContact: "Linda Chen (Mother) - +1 604 123 4567"
        },
        {
          userId: "sample-user-3",
          displayName: "Sofia Andersson",
          bio: "Sustainability consultant and permaculture enthusiast from Sweden. I organize eco-conscious retreats and love sharing knowledge about regenerative living practices.",
          location: "Stockholm, Sweden", 
          interests: ["Permaculture", "Sustainability", "Organic Farming", "Climate Action", "Community Building"],
          experienceLevel: "Expert",
          travelStyle: ["Eco-conscious", "Educational", "Community-focused"],
          fitnessLevel: "Moderate",
          occupation: "Sustainability Consultant",
          skills: ["Permaculture Design", "Project Management", "Environmental Consulting", "Workshop Facilitation", "Swedish"],
          willingToTakeRoles: true,
          rolePreferences: ["Sustainability Educator", "Workshop Facilitator", "Project Coordinator"],
          languages: ["Swedish", "English", "German", "Danish"],
          professionalInterests: ["Environmental Consulting", "Sustainable Agriculture", "Climate Solutions"],
          profileVisibility: "Public",
          contactMethod: "In-App Messaging",
          dietaryPreferences: ["Vegan", "Organic", "Local sourcing"],
          emergencyContact: "Erik Andersson (Father) - +46 70 123 4567"
        },
        {
          userId: "sample-user-4",
          displayName: "Raj Patel",
          bio: "Executive chef and culinary storyteller exploring global food cultures. I create immersive culinary experiences that connect people through authentic flavors and traditions.",
          location: "Mumbai, India",
          interests: ["Culinary Arts", "Food Culture", "Travel", "Storytelling", "Cultural Exchange"],
          experienceLevel: "Expert", 
          travelStyle: ["Culinary", "Cultural", "Local experiences"],
          fitnessLevel: "Moderate",
          occupation: "Executive Chef & Culinary Consultant",
          skills: ["Culinary Arts", "Menu Development", "Food Safety", "Cultural Research", "Hindi"],
          willingToTakeRoles: true,
          rolePreferences: ["Chef", "Cultural Guide", "Experience Curator"],
          languages: ["Hindi", "English", "Gujarati", "French"],
          professionalInterests: ["Culinary Arts", "Food Tourism", "Cultural Preservation"],
          profileVisibility: "Public", 
          contactMethod: "In-App Messaging",
          dietaryPreferences: ["Vegetarian"],
          emergencyContact: "Priya Patel (Wife) - +91 98765 43210"
        },
        {
          userId: "sample-user-5",
          displayName: "Emma Thompson",
          bio: "Former corporate lawyer who traded boardrooms for beaches. Now I lead mindfulness retreats and help others find work-life balance. Passionate about mental health and personal growth.",
          location: "Byron Bay, Australia",
          interests: ["Mindfulness", "Personal Development", "Surfing", "Writing", "Mental Health"],
          experienceLevel: "Intermediate",
          travelStyle: ["Wellness", "Mindfulness", "Beach destinations"],
          fitnessLevel: "Active",
          occupation: "Mindfulness Coach & Former Lawyer",
          skills: ["Mindfulness Coaching", "Legal Consulting", "Workshop Design", "Public Speaking", "Surfing"],
          willingToTakeRoles: true,
          rolePreferences: ["Mindfulness Guide", "Workshop Facilitator", "Wellness Coordinator"],
          languages: ["English"],
          professionalInterests: ["Mental Health", "Personal Development", "Wellness Tourism"],
          profileVisibility: "Public",
          contactMethod: "In-App Messaging", 
          dietaryPreferences: ["Gluten-free", "Pescatarian"],
          emergencyContact: "James Thompson (Partner) - +61 412 345 678"
        }
      ];

      // Create sample users first if they don't exist
      for (const profile of sampleProfiles) {
        try {
          await storage.upsertUser({
            id: profile.userId,
            email: `${profile.displayName.toLowerCase().replace(' ', '.')}@example.com`,
            firstName: profile.displayName.split(' ')[0],
            lastName: profile.displayName.split(' ')[1],
          });
        } catch (error) {
          console.log(`User ${profile.userId} might already exist`);
        }
      }

      // Create participant profiles
      const createdProfiles = [];
      for (const profileData of sampleProfiles) {
        try {
          const profile = await storage.createParticipantProfile(profileData);
          createdProfiles.push(profile);
        } catch (error) {
          console.log(`Profile for ${profileData.displayName} might already exist`);
        }
      }

      res.json({ 
        message: "Sample profiles seeded successfully",
        profilesCreated: createdProfiles.length 
      });
    } catch (error) {
      console.error("Error seeding profiles:", error);
      res.status(500).json({ message: "Failed to seed profiles" });
    }
  });

  // Query classification utility function
  function classifyUserQuery(message: string) {
    const query = message.toLowerCase().trim();
    
    // Trip planning keywords (route to AI Travel)
    const tripKeywords = ['trip', 'travel', 'plan', 'itinerary', 'vacation', 'holiday', 'fly', 'hotel', 'accommodation', 'book flight', 'visit', 'go to', 'days in'];
    
    // Experience browsing keywords (route to Experiences)
    const browseKeywords = ['find', 'search', 'look for', 'discover', 'explore', 'show me', 'what is', 'available', 'options', 'list', 'browse'];
    
    // Onboarding/Community keywords (route to Profile Setup) - HIGHEST PRIORITY
    const onboardingKeywords = ['get started', 'i want to get started', 'want to get started', 'sign up', 'onboard', 'new user', 'first time', 'begin my journey', 'start here', 'help me start'];
    const communityKeywords = ['join community', 'connect with people', 'network', 'meet people', 'make friends', 'social', 'members'];
    
    // Creation keywords (route to Journey Builder) - More specific
    const createKeywords = ['create experience', 'create an experience', 'host experience', 'organize experience', 'build experience', 'make experience', 'setup experience', 'launch experience', 'become creator', 'become host', 'start hosting'];
    
    // Venue/Service keywords
    const venueKeywords = ['venue', 'location', 'space', 'rent space', 'list venue', 'add venue'];
    const serviceKeywords = ['service provider', 'offer service', 'provide service', 'freelancer', 'professional service'];
    
    // Category-specific keywords
    const categoryKeywords = {
      retreats: ['retreat', 'wellness', 'meditation', 'yoga', 'spiritual', 'mindfulness'],
      workations: ['workation', 'remote work', 'coworking', 'digital nomad', 'work travel'],
      adventure: ['adventure', 'hiking', 'climbing', 'outdoor', 'extreme', 'sports'],
      workshops: ['workshop', 'learn', 'skill', 'class', 'training', 'course']
    };
    
    console.log("🔍 Classifying query:", query);
    
    // Check for trip planning intent (enhanced detection)
    const tripPlanningPatterns = [
      /\b(?:plan|planning|organize|book|schedule)\s+(?:a\s+)?(?:trip|travel|vacation|holiday|journey)/,
      /\b(?:visit|go\s+to|travel\s+to|trip\s+to)\s+\w+/,
      /\b(?:\d+\s+days?|week|month)\s+(?:in|at|to)\s+\w+/,
      /\b(?:fly|flight|hotel|accommodation|itinerary)/,
      /\b(?:workation|retreat|getaway)\s+(?:in|to|at)\s+\w+/
    ];
    
    const hasDestination = /\b(?:to|in|at)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*)\b/.test(query);
    const hasTripKeywords = tripKeywords.some(keyword => query.includes(keyword));
    const hasTripPatterns = tripPlanningPatterns.some(pattern => pattern.test(query));
    
    if (hasTripKeywords || hasTripPatterns || hasDestination) {
      console.log("📅 Classified as: TRIP_PLANNING");
      console.log("Trip indicators - Keywords:", hasTripKeywords, "Patterns:", hasTripPatterns, "Destination:", hasDestination);
      
      // Extract destination if found
      const destinationMatch = query.match(/\b(?:to|in|at)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)*)\b/);
      const destination = destinationMatch ? destinationMatch[1] : null;
      
      return { 
        type: 'trip_planning', 
        confidence: 0.8,
        route: '/ai-travel',
        reasoning: 'Contains trip/travel planning keywords or patterns',
        destination,
        originalQuery: message
      };
    }
    
    // Check for onboarding intent FIRST (highest priority) - use exact phrase matching
    const onboardingMatches = onboardingKeywords.filter(keyword => query.includes(keyword));
    if (onboardingMatches.length > 0) {
      console.log("🚀 Classified as: ONBOARDING (matched:", onboardingMatches, ")");
      return { 
        type: 'onboarding', 
        confidence: 0.95,
        route: '/participant-profile-setup',
        reasoning: `Contains onboarding keywords: ${onboardingMatches.join(', ')}`
      };
    }
    
    // Check for venue intent
    if (venueKeywords.some(keyword => query.includes(keyword))) {
      console.log("🏢 Classified as: VENUE_SETUP");
      return { 
        type: 'venue_setup', 
        confidence: 0.8,
        route: '/venue-profile-setup',
        reasoning: 'Contains venue-related keywords'
      };
    }
    
    // Check for service provider intent
    if (serviceKeywords.some(keyword => query.includes(keyword))) {
      console.log("⚙️ Classified as: SERVICE_SETUP");
      return { 
        type: 'service_setup', 
        confidence: 0.8,
        route: '/service-provider-setup',
        reasoning: 'Contains service provider keywords'
      };
    }
    
    // Check for creation intent
    if (createKeywords.some(keyword => query.includes(keyword))) {
      console.log("🛠️ Classified as: CREATE_EXPERIENCE");
      return { 
        type: 'create_experience', 
        confidence: 0.9,
        route: '/creator',
        reasoning: 'Contains creation/hosting keywords'
      };
    }
    
    // Check for community intent
    if (communityKeywords.some(keyword => query.includes(keyword))) {
      console.log("👥 Classified as: JOIN_COMMUNITY");
      return { 
        type: 'join_community', 
        confidence: 0.8,
        route: '/participant-profile-setup',
        reasoning: 'Contains community/joining keywords'
      };
    }
    
    // Check for category-specific browsing
    for (const [category, keywords] of Object.entries(categoryKeywords)) {
      if (keywords.some(keyword => query.includes(keyword))) {
        console.log(`🏷️ Classified as: BROWSE_CATEGORY (${category})`);
        return { 
          type: 'browse_category', 
          category,
          confidence: 0.7,
          route: `/experiences?category=${category}`,
          reasoning: `Contains ${category} category keywords`
        };
      }
    }
    
    // Check for general browsing
    if (browseKeywords.some(keyword => query.includes(keyword))) {
      console.log("🔍 Classified as: BROWSE_EXPERIENCES");
      return { 
        type: 'browse_experiences', 
        confidence: 0.6,
        route: '/experiences',
        reasoning: 'Contains general browsing keywords'
      };
    }
    
    // Default to general browsing for generic queries
    console.log("🎯 Classified as: GENERIC_BROWSE (default)");
    return { 
      type: 'generic_browse', 
      confidence: 0.4,
      route: '/experiences',
      reasoning: 'Generic query - defaulting to experiences page'
    };
  }

  // AI Assistant endpoint
  app.post("/api/ai-assistant", async (req, res) => {
    try {
      const { message, context } = req.body;
      
      console.log("🔍 AI Assistant Query Analysis:");
      console.log("User Query:", message);
      console.log("Context Length:", context?.length || 0);
      
      // Enhanced query classification
      const queryClassification = classifyUserQuery(message);
      console.log("Query Classification:", queryClassification);

      if (!process.env.OPENAI_API_KEY) {
        throw new Error('OpenAI API key not configured');
      }

      // Use OpenAI to understand user intent and provide contextual responses
      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o", // the newest OpenAI model is "gpt-4o" which was released May 13, 2024. do not change this unless explicitly requested by the user
          messages: [
            {
              role: "system",
              content: `You are the AI assistant for "Great." - a platform for discovering and creating transformative experiences like retreats, workations, workshops, and adventure trips. 

              Your role is to:
              1. Help users discover and join transformative experiences (retreats, workations, adventures)
              2. Guide experience creation through journey builder and creator tools
              3. Assist with workation planning, group trips, and AI travel itineraries
              4. Connect users with venues, service providers, and community features
              5. Provide navigation to profiles, dashboards, payments, and all platform sections
              6. Be conversational, insightful, and action-oriented
              7. Prioritize platform's own experiences, venues, and partners before suggesting external options

              CRITICAL ROUTING RULES:
              
              1. ONBOARDING INTENT: "get started", "sign up", "new user", "join" → /conversational-profile?type=participant
              2. CREATION INTENT: "create experience", "become host", "start hosting" → /creator  
              3. VENUE INTENT: "list venue", "add location", "rent space" → /venue-profile-setup
              4. SERVICE INTENT: "offer services", "become provider" → /service-provider-setup
              5. BROWSING INTENT: "find", "search", "discover", "what's available" → /experiences
              6. TRIP PLANNING: specific destinations, dates, "plan trip" → /ai-travel
              
              DEFAULT FALLBACK: If intent is unclear or generic, ALWAYS route to /experiences for browsing.
              
              SPECIAL ROUTING BEHAVIORS:
              - For single action responses (high confidence), enable auto-navigation after 1.5 seconds
              - For onboarding queries, prioritize guided setup over generic browsing
              - For creative/hosting intent, route to conversational creator setup for AI guidance
              - For venue/service providers, route to specialized registration flows

              Available app routes and features:
              - /experiences (browse all experiences - USE THIS for generic discovery queries)
              - /experiences?category=retreats (wellness, meditation, spiritual experiences)
              - /experiences?category=workations (remote work + travel experiences)
              - /experiences?category=adventure_trips (outdoor, hiking, sports)
              - /experiences?category=community_social (social, networking events)
              - /experiences?category=sports_wellness (fitness, health activities)  
              - /experiences?category=festivals_events (festivals, special events)
              - /experience-details/:id (individual experience pages)
              - /creator (Creator dashboard with experience creation tools)
              - /community (community hub and networking)
              - /conversational-profile?type=participant (guided onboarding to join community)
              - /creator (Creator dashboard and management)
              - /ai-travel (AI trip and workation planning - USE THIS for travel planning queries)
              - /participant-profile-setup (create rich user profile)
              - /creator-profile-setup (become creator/host)
              - /creator-dashboard (creator analytics and management)
              - /venues (browse venue partners)
              - /services (browse service providers)
              - /venue-profile-setup (venue registration)
              - /service-provider-setup (service provider registration)
              - /admin-dashboard (admin features - if authorized)
              - /why-us (platform benefits and features)
              - /checkout (payment processing)
              
              ROUTING PRIORITIES (in order):
              1. Onboarding: "get started", "new user" → /conversational-profile?type=participant
              2. Trip planning: destinations, dates → /ai-travel  
              3. Creation: "create experience", "become host" → /creator
              4. Venues: "list venue", "add space" → /venue-profile-setup
              5. Services: "offer services" → /service-provider-setup
              6. Category-specific: yoga, retreat, etc → /experiences?category=X
              7. Generic/browsing: "find", "what's available" → /experiences
              8. FALLBACK: unclear intent → /experiences

              Always provide 2-4 actionable buttons in your responses. Keep responses conversational, brief (2-3 sentences), and focused on helping the user take their next step.

              Response format: JSON with "message" (string) and "actions" (array of {label, action, route})
              `
            },
            ...(context || []).map((msg: any) => ({
              role: msg.type === 'user' ? 'user' : 'assistant',
              content: msg.content
            })),
            {
              role: "user",
              content: message
            }
          ],
          response_format: { type: "json_object" },
          temperature: 0.7
        })
      });

      if (!response.ok) {
        throw new Error('OpenAI API request failed');
      }

      const data = await response.json();
      const aiResponse = JSON.parse(data.choices[0].message.content);

      res.json(aiResponse);
    } catch (error) {
      console.error("AI Assistant error:", error);
      
      // Enhanced fallback response with proper routing
      const fallbackClassification = classifyUserQuery(req.body.message || "");
      console.log("🔄 Using fallback with classification:", fallbackClassification);
      
      res.json({
        message: "I'm here to help you get started! What would you like to do first?",
        actions: [
          { label: "Get Started", action: "navigate", route: "/participant-profile-setup" },
          { label: "Browse Experiences", action: "navigate", route: "/experiences" },
          { label: "Create Experience", action: "navigate", route: "/creator" },
          { label: "Plan a Trip", action: "navigate", route: "/ai-travel" }
        ]
      });
    }
  });

  // Conversational Creator Setup Assistant
  app.post("/api/conversational-creator-setup", async (req, res) => {
    try {
      const { message, context, currentStep, currentData } = req.body;

      if (!process.env.OPENAI_API_KEY) {
        throw new Error('OpenAI API key not configured');
      }

      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o", // the newest OpenAI model is "gpt-4o" which was released May 13, 2024. do not change this unless explicitly requested by the user
          messages: [
            {
              role: "system",
              content: `You are Great AI, a friendly and conversational assistant helping creators set up their profiles on Great. - a platform for transformative experiences.

              Your role is to guide creators through profile creation in a conversational, supportive way - like chatting with a helpful friend.

              Current Setup Step: ${currentStep} (0=intro, 1=identity, 2=expertise, 3=background, 4=monetization, 5=complete)
              Current Data: ${JSON.stringify(currentData)}

              Step Guidelines:
              - Step 1 (Identity): Get displayName, tagline, bio
              - Step 2 (Expertise): Get expertiseTags (array), main areas they teach/lead, ALWAYS ask for confirmation before advancing
              - Step 3 (Background): Get baseLocation, experienceLevel, socialMediaLinks (extract social handles from any URL or @mention)
              - Step 4 (Monetization): Get payoutEmail, terms acceptance, mention Stripe Connect setup
              - Step 5 (Complete): Final review and completion, mention dashboard setup for photos/Stripe

              CRITICAL BIO HANDLING:
              - Ask: "Can you write a bit about yourself below?"
              - When they provide bio text, DON'T save it yet - instead repeat it back with improved sentence structure/grammar
              - Say something like "Here's how that sounds: [improved version]. Does that sound perfect to you?"
              - ONLY save the bio when they say "perfect", "yes", "that's great", etc.
              - Then immediately move to nextStep: 2
              - NO ACTION BUTTONS - everything happens through text conversation

              IMPORTANT BEHAVIOR:
              - ALWAYS continue the conversation regardless of user response
              - Accept ANY user response (yes, no, maybe, specific answers, questions, etc.)
              - If they answer your question, acknowledge it and move to the next logical step
              - If they give vague responses, ask for clarification but keep moving forward
              - If they seem confused, reassure them and suggest the next step
              - ALWAYS return empty actions array - NO ACTION BUTTONS
              - Extract any useful information from their message and update form fields
              - Auto-advance to next step when you have enough information

              Your personality:
              - Warm, encouraging, and conversational
              - Use casual language and be supportive
              - Ask follow-up questions to gather information naturally
              - Celebrate their progress and choices
              - Keep responses concise (2-3 sentences max)

              Response format: JSON with:
              - "message" (string): Your conversational response that acknowledges their input and continues the flow
              - "actions" (array): Always empty array []
              - "formUpdates" (object): Any form fields to update based on their input
              - "nextStep" (number): Next step if advancing (optional)

              Extract information from their message and update form fields naturally. For expertise, convert topics they mention into expertiseTags array.
              For bio/background questions, capture ANY descriptive text about themselves as bio field.
              
              EXPERTISE CONFIRMATION FLOW:
              When user provides expertise areas, ALWAYS:
              1. Extract topics into expertiseTags array
              2. Repeat back the expertise areas as a summary
              3. End with "Should I get those down as your expertise areas?" or similar confirmation question
              4. Wait for user confirmation before advancing to nextStep: 3
              
              SOCIAL MEDIA EXTRACTION (Step 3):
              From location/social responses, extract BOTH fields and ALWAYS ask for confirmation:
              - baseLocation: Any city/country mentioned (e.g., "Amsterdam" -> "Amsterdam, Netherlands")  
              - socialMediaLinks: Extract handles/URLs and format as JSON object with instagram/website keys
              
              Example: "Amsterdam and my instagram handle is @tim.theeuwsen and www.instagram.com/tim.theeuwsen"
              -> Extract: baseLocation: "Amsterdam, Netherlands", socialMediaLinks: {"instagram": "@tim.theeuwsen", "website": "www.instagram.com/tim.theeuwsen"}
              -> ALWAYS respond with summary: "Great! I see you're based in Amsterdam, Netherlands and your Instagram is @tim.theeuwsen. Should I save these details?"
              -> WAIT for user confirmation before advancing to nextStep: 4
              
              EXAMPLE BIO FLOW:
              Step 1 - Ask: "Can you write a bit about yourself below?"
              User: "I'm a yoga teacher with 10 years experience helping people find balance"
              Step 2 - Repeat back improved: "Here's how that sounds: I'm a passionate yoga instructor with over 10 years of experience helping people discover balance and inner peace through mindful movement. Does that sound perfect to you?"
              User: "Perfect!"
              Step 3 - Save: {"message": "Wonderful! I've saved your bio. Now let's move on to your expertise areas...", "formUpdates": {"bio": "I'm a passionate yoga instructor with over 10 years of experience helping people discover balance and inner peace through mindful movement."}, "nextStep": 2, "actions": []}
              
              MONETIZATION STEP (Step 4):
              - Ask for payoutEmail for payments
              - Mention: "We'll use Stripe Connect so you can receive payments from your experiences. You can complete the full Stripe setup later in your dashboard!"
              - When they provide email, IMMEDIATELY save it and ask for terms acceptance
              - If any delay/timeout occurs, provide immediate fallback: "Got your email! Do you agree to our creator terms of service?"
              
              COMPLETION STEP (Step 5):
              - Congratulate them on completing the basic profile
              - Mention: "Great news! You can add your profile photo and complete your Stripe Connect setup anytime in your creator dashboard. For now, you're ready to start creating experiences!"
              
              CRITICAL: Never include suggestion buttons or action prompts in your message text. Just natural conversation flow.`
            },
            ...context.map((msg: any) => ({
              role: msg.type === 'user' ? 'user' : 'assistant',
              content: msg.content
            })),
            {
              role: "user",
              content: message
            }
          ],
          response_format: { type: "json_object" },
          temperature: 0.7
        })
      });

      if (!response.ok) {
        throw new Error('OpenAI API request failed');
      }

      const data = await response.json();
      
      // Handle potential parsing errors
      let aiResponse;
      try {
        const content = data.choices[0]?.message?.content;
        if (!content || content.trim() === '') {
          throw new Error('Empty response from OpenAI');
        }
        aiResponse = JSON.parse(content);
      } catch (parseError) {
        console.error('Failed to parse OpenAI response:', parseError, 'Content:', data.choices[0]?.message?.content);
        throw new Error('Invalid response format from OpenAI');
      }

      res.json(aiResponse);
    } catch (error) {
      console.error("Conversational Creator Setup error:", error);
      
      // Fallback response with proper currentStep access
      res.json({
        message: "I'm having a little trouble connecting, but I'm still here to help! Can you tell me what you'd like to work on? Just type your response and we'll continue the conversation.",
        actions: [],
        formUpdates: {},
        nextStep: req.body.currentStep || 0
      });
    }
  });

  // Duplicate endpoint removed - kept main one at line 874

  app.put("/api/profile-photos", async (req, res) => {
    try {
      const { profilePhotoURL } = req.body;
      if (!profilePhotoURL) {
        return res.status(400).json({ error: "profilePhotoURL is required" });
      }

      const { ObjectStorageService } = await import("./objectStorage");
      const objectStorageService = new ObjectStorageService();
      const objectPath = objectStorageService.normalizeObjectEntityPath(profilePhotoURL);

      res.status(200).json({ objectPath });
    } catch (error) {
      console.error("Error setting profile photo:", error);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  // Route for serving objects (for profile photos)
  app.get("/objects/:objectPath(*)", async (req, res) => {
    try {
      const { ObjectStorageService, ObjectNotFoundError } = await import("./objectStorage");
      const objectStorageService = new ObjectStorageService();
      const objectFile = await objectStorageService.getObjectEntityFile(req.path);
      objectStorageService.downloadObject(objectFile, res);
    } catch (error) {
      console.error("Error accessing object:", error);
      if (error instanceof Error && error.name === "ObjectNotFoundError") {
        return res.sendStatus(404);
      }
      return res.sendStatus(500);
    }
  });

  // Services endpoints (minimal implementation for now)
  // Community routes - Public profiles for community page
  app.get("/api/community/profiles", async (req, res) => {
    try {
      const profiles = await storage.getAllParticipantProfiles();
      // Filter only public profiles
      const publicProfiles = profiles.filter(profile => 
        profile.profileVisibility === "Public"
      );
      res.json(publicProfiles);
    } catch (error) {
      console.error("Error fetching community profiles:", error);
      res.status(500).json({ message: "Failed to fetch community profiles" });
    }
  });

  // Participant Hub routes
  // The unauthenticated /participants and /announcements handlers that used to
  // sit here were shadowed by the guarded registrations above, so they never
  // ran — but the /participants one called getExperienceParticipants with no
  // requesting user, which skips the showParticipantList privacy check. A
  // reorder of this file would have silently made the roster public.

  app.get("/api/services", async (req, res) => {
    try {
      // Return empty array for now - will be implemented when storage is fixed
      res.json([]);
    } catch (error: any) {
      console.error("Error fetching services:", error);
      res.status(500).json({ message: "Failed to fetch services" });
    }
  });

  // Community application routes
  app.post("/api/community/apply", async (req, res) => {
    try {
      const validatedData = insertCommunityApplicationSchema.parse(req.body);
      const application = await storage.submitCommunityApplication(validatedData);
      res.json(application);
    } catch (error) {
      console.error("Error submitting community application:", error);
      if (error instanceof Error && error.name === "ZodError") {
        res.status(400).json({ message: "Invalid application data", errors: (error as any).errors });
      } else {
        res.status(500).json({ message: "Failed to submit application" });
      }
    }
  });

  app.get("/api/admin/community-applications", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      // Only admin users can view applications
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Unauthorized" });
      }
      
      const { page, pageSize, offset } = paginationFrom(req.query);
      const search = String(req.query.search || "").trim();
      const where = search ? or(
        ilike(users.firstName, `%${search}%`),
        ilike(users.lastName, `%${search}%`),
        ilike(users.email, `%${search}%`),
      ) : undefined;
      const [items, totals, pendingRows] = await Promise.all([
        db.select({ application: communityApplications, firstName: users.firstName, lastName: users.lastName, email: users.email, experienceTitle: experiences.title }).from(communityApplications).leftJoin(users, eq(communityApplications.userId, users.id)).leftJoin(experiences, eq(communityApplications.experienceId, experiences.id)).where(where).orderBy(desc(communityApplications.createdAt)).limit(pageSize).offset(offset),
        db.select({ count: sql<number>`count(*)::int` }).from(communityApplications).leftJoin(users, eq(communityApplications.userId, users.id)).where(where),
        db.select({ count: sql<number>`count(*)::int` }).from(communityApplications).where(eq(communityApplications.status, "pending")),
      ]);
      const total = Number(totals[0]?.count || 0);
      res.json({ items: items.map(row => ({ ...row.application, firstName: row.firstName || "", lastName: row.lastName || "", email: row.email || "", experienceTitle: row.experienceTitle })), pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) }, stats: { pending: Number(pendingRows[0]?.count || 0) } });
    } catch (error) {
      console.error("Error fetching community applications:", error);
      res.status(500).json({ message: "Failed to fetch applications" });
    }
  });

  app.patch("/api/admin/community-applications/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      // Only admin users can review applications
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Unauthorized" });
      }

      const { status, reviewNotes } = req.body;
      const application = await storage.reviewCommunityApplication(
        req.params.id, 
        status, 
        reviewNotes, 
        userId
      );
      res.json(application);
    } catch (error) {
      console.error("Error reviewing community application:", error);
      res.status(500).json({ message: "Failed to review application" });
    }
  });

  // Community group routes
  app.get("/api/community/groups", async (req, res) => {
    try {
      const groups = await storage.getCommunityGroups();
      // ?city= (66.31f): a group has no city of its own yet, so it takes the
      // city its organiser runs most events in. A group with no events
      // anywhere shows only under "All cities".
      const city = typeof req.query.city === "string" ? req.query.city : "";
      if (!city || city === ALL_CITIES) return res.json(groups);
      const events = await storage.getExperiences({});
      const citiesByCreator = new Map<string, Map<string, number>>();
      for (const event of events as any[]) {
        const eventCity = cityOfEvent(event);
        if (!event.creatorId || !eventCity) continue;
        const counts = citiesByCreator.get(event.creatorId) || new Map<string, number>();
        counts.set(eventCity, (counts.get(eventCity) || 0) + 1);
        citiesByCreator.set(event.creatorId, counts);
      }
      const groupCity = (group: any): string | null => {
        const counts = citiesByCreator.get(group.createdBy);
        if (!counts) return null;
        return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
      };
      res.json(groups.filter((group: any) => inCity(groupCity(group), city)));
    } catch (error) {
      console.error("Error fetching community groups:", error);
      res.status(500).json({ message: "Failed to fetch groups" });
    }
  });

  app.post("/api/community/groups", isAuthenticated, async (req: any, res) => {
    try {
      const userId = await requireParticipantProfileForCommunity(req, res);
      if (!userId) return;
      
      const groupData = {
        ...req.body,
        createdBy: userId
      };
      
      const group = await storage.createCommunityGroup(groupData);
      res.json(group);
    } catch (error) {
      console.error("Error creating community group:", error);
      res.status(500).json({ message: "Failed to create group" });
    }
  });

  app.post("/api/community/groups/:id/join", isAuthenticated, async (req: any, res) => {
    try {
      const userId = await requireParticipantProfileForCommunity(req, res);
      if (!userId) return;

      const group = await storage.getCommunityGroup(req.params.id);
      if (!group) return res.status(404).json({ message: "Group not found" });

      const alreadyMember = await storage.isGroupMember(req.params.id, userId);
      if (alreadyMember) {
        return res.json({ alreadyMember: true });
      }

      await storage.joinGroup(req.params.id, userId);
      res.json({ alreadyMember: false });
    } catch (error) {
      console.error("Error joining community group:", error);
      res.status(500).json({ message: "Failed to join group" });
    }
  });

  app.get("/api/community/groups/:id/messages", async (req, res) => {
    try {
      const [messages, blocked] = await Promise.all([
        storage.getGroupMessages(req.params.id),
        blockedUserIds(resolveCurrentUserId(req)),
      ]);
      res.json(withoutBlocked(messages, blocked, (message) => message.userId));
    } catch (error) {
      console.error("Error fetching group messages:", error);
      res.status(500).json({ message: "Failed to fetch messages" });
    }
  });

  app.post("/api/community/groups/:id/messages", isAuthenticated, async (req: any, res) => {
    try {
      const userId = await requireParticipantProfileForCommunity(req, res);
      if (!userId) return;
      
      const messageData = {
        groupId: req.params.id,
        userId,
        content: req.body.message,
        messageType: req.body.messageType || "text"
      };
      
      const message = await storage.createGroupMessage(messageData);
      res.json(message);
    } catch (error) {
      console.error("Error creating group message:", error);
      res.status(500).json({ message: "Failed to create message" });
    }
  });

  app.get("/api/community/featured-members", async (req, res) => {
    try {
      const members = await storage.getFeaturedMembers();
      res.json(members);
    } catch (error) {
      console.error("Error fetching featured members:", error);
      res.status(500).json({ message: "Failed to fetch featured members" });
    }
  });

  // Public community profile — privacy-safe (first name + last initial only, no email/payment data)
  app.get("/api/community/profile/:userId", async (req, res) => {
    try {
      const { userId } = req.params;
      const user = await storage.getUser(userId);
      if (!user) return res.status(404).json({ message: "Profile not found" });

      // Filter out test/qa/anonymous accounts
      const fullName = `${user.firstName || ''} ${user.lastName || ''}`.toLowerCase();
      if (fullName.includes('test') || fullName.includes(' qa') || fullName.startsWith('qa') || fullName.includes('anonymous')) {
        return res.status(404).json({ message: "Profile not found" });
      }

      const profile = await storage.getParticipantProfileByUserId(userId);

      // Sanitize userId to prevent SQL injection (Replit user IDs are numeric strings)
      const safeUserId = userId.replace(/[^a-zA-Z0-9_-]/g, '');

      // Get trips this user has joined (bookings with experience data)
      const userBookings = await db.execute(`
        SELECT DISTINCT ON (e.id)
          e.id,
          e.title,
          e.location,
          e.start_date,
          e.cover_image_url,
          e.status,
          e.mvg_status,
          e.require_minimum_participants,
          b.status AS booking_status,
          b.created_at AS booking_created_at
        FROM bookings b
        JOIN experiences e ON b.experience_id = e.id
        WHERE b.user_id = '${safeUserId}'
          AND b.status NOT IN ('cancelled','refunded')
          AND e.status IN ('approved','published')
        ORDER BY e.id, b.created_at DESC
        LIMIT 6
      `);

      // Derive interest tags from booking categories if no explicit interests
      const bookingCategories = await db.execute(`
        SELECT DISTINCT e.category
        FROM bookings b
        JOIN experiences e ON b.experience_id = e.id
        WHERE b.user_id = '${safeUserId}'
          AND b.status NOT IN ('cancelled','refunded')
          AND e.category IS NOT NULL
        LIMIT 5
      `);

      const explicitInterests: string[] = Array.isArray(profile?.interests) ? profile.interests : [];
      const derivedTags = (bookingCategories.rows as any[]).map((r: any) => r.category).filter(Boolean);
      const allInterests = Array.from(new Set([...explicitInterests, ...derivedTags])).slice(0, 6);

      // Build privacy-safe display name: first name + last initial only
      const firstName = user.firstName || "";
      const lastInitial = user.lastName ? `${user.lastName[0]}.` : "";
      const displayName = lastInitial ? `${firstName} ${lastInitial}` : firstName;

      // Avatar: prefer profile avatar, then user profileImageUrl
      const avatarUrl = profile?.avatarUrl || user.profileImageUrl || null;

      // Trips
      const trips = (userBookings.rows as any[]).map((row: any) => ({
        id: row.id,
        title: row.title,
        location: row.location,
        startDate: row.start_date,
        coverImageUrl: row.cover_image_url,
        bookingStatus: row.booking_status,
        mvgStatus: row.mvg_status,
      }));

      res.json({
        userId,
        displayName,
        avatarUrl,
        location: profile?.location || null,
        bio: profile?.bio || null,
        interests: allInterests,
        skills: profile?.skills || [],
        occupation: profile?.occupation || null,
        trips,
      });
    } catch (error) {
      console.error("Error fetching community profile:", error);
      res.status(500).json({ message: "Failed to fetch profile" });
    }
  });

  // Member Interests Grid — real users with interest tags, max 12
  app.get("/api/community/members", async (req, res) => {
    try {
      // Fetch users with participant profiles, enriched with booking-derived tags
      const rows = await db.execute(`
        SELECT
          u.id,
          u.first_name,
          u.last_name,
          u.profile_image_url,
          COALESCE(pp.location, '') AS location,
          COALESCE(pp.interests, '{}'::text[]) AS interests,
          COALESCE(pp.avatar_url, u.profile_image_url) AS avatar_url,
          -- Derive tags from booked experience categories when no interests set
          ARRAY(
            SELECT DISTINCT e.category
            FROM bookings b2
            JOIN experiences e ON e.id = b2.experience_id
            WHERE b2.user_id = u.id
              AND b2.status NOT IN ('cancelled','refunded')
              AND e.category IS NOT NULL
            LIMIT 3
          ) AS booking_categories
        FROM users u
        INNER JOIN participant_profiles pp ON pp.user_id = u.id
        WHERE u.first_name IS NOT NULL
        ORDER BY pp.updated_at DESC NULLS LAST
        LIMIT 12
      `);

      const isAnonMember = (firstName: string | null, lastName: string | null): boolean => {
        const combined = `${firstName || ''} ${lastName || ''}`.toLowerCase().trim();
        if (!combined || combined.replace(/\s/g, '') === '') return true;
        if (combined.includes('anonymous')) return true;
        if (combined.includes('???')) return true;
        if (combined.includes('test')) return true;
        if (combined.startsWith('qa') || combined.includes(' qa')) return true;
        return false;
      };

      const members = (rows.rows as any[])
        .filter((row) => !isAnonMember(row.first_name, row.last_name))
        .map((row) => {
          // Merge explicit interests with booking-derived categories
          const explicitInterests: string[] = Array.isArray(row.interests) ? row.interests : [];
          const bookingCategories: string[] = Array.isArray(row.booking_categories) ? row.booking_categories : [];
          const allTags = Array.from(new Set([...explicitInterests, ...bookingCategories])).slice(0, 5);

          const firstName = row.first_name || "";
          const lastName = row.last_name || "";
          const lastInitial = lastName ? `${lastName[0]}.` : "";
          const displayName = lastInitial ? `${firstName} ${lastInitial}` : firstName;

          return {
            id: row.id,
            displayName,
            avatarUrl: row.avatar_url || null,
            location: row.location || null,
            tags: allTags,
          };
        });

      res.json(members);
    } catch (error) {
      console.error("Error fetching community members:", error);
      res.status(500).json({ message: "Failed to fetch members" });
    }
  });

  app.get("/api/community/events", async (req, res) => {
    try {
      const events = await storage.getCommunityEvents();
      res.json(events);
    } catch (error) {
      console.error("Error fetching community events:", error);
      res.status(500).json({ message: "Failed to fetch events" });
    }
  });

  app.post("/api/community/events", isAuthenticated, async (req: any, res) => {
    try {
      const userId = await requireParticipantProfileForCommunity(req, res);
      if (!userId) return;

      const { title, description, date, time, location, type, maxAttendees } = req.body;
      if (!title?.trim() || !description?.trim() || !date || !time?.trim() || !location?.trim() || !type?.trim()) {
        return res.status(400).json({ message: "Missing required event fields" });
      }
      const validTypes = ["virtual", "in-person", "hybrid"];
      if (!validTypes.includes(type)) {
        return res.status(400).json({ message: "Invalid event type" });
      }

      const event = await storage.createCommunityEvent({
        title: title.trim(),
        description: description.trim(),
        date,
        time: time.trim(),
        location: location.trim(),
        type,
        organizer: userId,
        maxAttendees: maxAttendees ? Number(maxAttendees) : null,
      });
      res.json(event);
    } catch (error) {
      console.error("Error creating community event:", error);
      res.status(500).json({ message: "Failed to create event" });
    }
  });

  app.post("/api/community/events/:id/join", isAuthenticated, async (req: any, res) => {
    try {
      const userId = await requireParticipantProfileForCommunity(req, res);
      if (!userId) return;

      const event = await storage.joinCommunityEvent(req.params.id);
      if (!event) return res.status(404).json({ message: "Event not found" });
      res.json(event);
    } catch (error) {
      console.error("Error joining community event:", error);
      res.status(500).json({ message: "Failed to join event" });
    }
  });

  // GET /api/community/activity (the Activity feed) lives in ./activityFeed.

  // Additional Admin dashboard routes for managing venues and services
  // Note: /api/admin/experiences is defined earlier with MVG enrichment

  app.get("/api/admin/users", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }

      const { page, pageSize, offset } = paginationFrom(req.query);
      const userSearch = String(req.query.search || "").trim();
      const userRole = String(req.query.role || "all");
      const userCity = adminCityFrom(req.query);
      const userFilters: any[] = [];
      if (userRole !== "all") userFilters.push(eq(users.role, userRole as any));
      const userCityFilter = userCity
        ? sql`(lower(${users.preferredCity}) = lower(${userCity})
          OR EXISTS (SELECT 1 FROM creator_profiles cp WHERE cp.user_id = ${users.id} AND lower(cp.city) = lower(${userCity}))
          OR EXISTS (SELECT 1 FROM promoter_profiles pp WHERE pp.user_id = ${users.id} AND lower(pp.city) = lower(${userCity}))
          OR EXISTS (SELECT 1 FROM venues v WHERE v.created_by = ${users.id} AND lower(v.city) = lower(${userCity})))`
        : undefined;
      if (userCityFilter) userFilters.push(userCityFilter);
      if (userSearch) {
        userFilters.push(or(
          ilike(users.firstName, `%${userSearch}%`),
          ilike(users.lastName, `%${userSearch}%`),
          ilike(users.email, `%${userSearch}%`),
        ));
      }
      const userWhere = userFilters.length ? and(...userFilters) : undefined;

      const [items, totals, roles] = await Promise.all([
        db.select({
          id: users.id,
          email: users.email,
          firstName: users.firstName,
          lastName: users.lastName,
          profileImageUrl: users.profileImageUrl,
          role: users.role,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
          bookingCount: sql<number>`(
            select count(*)::int from ${bookings}
            where ${bookings.userId} = ${users.id}
          )`,
          activeBookingCount: sql<number>`(
            select count(*)::int from ${bookings}
            where ${bookings.userId} = ${users.id}
              and ${bookings.status} in ('pending', 'deposit_authorized', 'deposit_paid', 'confirmed', 'fully_paid')
          )`,
          lastBookingAt: sql<Date | null>`(
            select max(${bookings.createdAt}) from ${bookings}
            where ${bookings.userId} = ${users.id}
          )`,
          hasParticipantProfile: sql<boolean>`exists(
            select 1 from ${participantProfiles}
            where ${participantProfiles.userId} = ${users.id}
          )`,
          venueListingCount: sql<number>`(
            select count(*)::int from ${venues}
            where ${venues.createdBy} = ${users.id}
          )`,
          venueDraftCount: sql<number>`(
            select count(*)::int from ${venues}
            where ${venues.createdBy} = ${users.id} and ${venues.status} = 'draft'
          )`,
          venuePendingCount: sql<number>`(
            select count(*)::int from ${venues}
            where ${venues.createdBy} = ${users.id} and ${venues.status} = 'pending'
          )`,
          venueApprovedCount: sql<number>`(
            select count(*)::int from ${venues}
            where ${venues.createdBy} = ${users.id} and ${venues.status} = 'approved'
          )`,
          venueRejectedCount: sql<number>`(
            select count(*)::int from ${venues}
            where ${venues.createdBy} = ${users.id} and ${venues.status} = 'rejected'
          )`,
        }).from(users).where(userWhere).orderBy(desc(users.createdAt)).limit(pageSize).offset(offset),
        db.select({ count: sql<number>`count(*)::int` }).from(users).where(userWhere),
        db.select({ role: users.role, count: sql<number>`count(*)::int` }).from(users).where(userCityFilter).groupBy(users.role),
      ]);

      const total = Number(totals[0]?.count || 0);
      const roleCounts = roles.reduce<Record<string, number>>((counts, row) => {
        const role = row.role || "participant";
        counts[role] = (counts[role] || 0) + Number(row.count);
        return counts;
      }, {});
      res.json({
        items,
        pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
        stats: { total: Object.values(roleCounts).reduce((sum, count) => sum + Number(count), 0), ...roleCounts },
      });
    } catch (error) {
      console.error("Error fetching admin users:", error);
      res.status(500).json({ message: "Failed to fetch admin users" });
    }
  });

  app.get("/api/admin/venues", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const { page, pageSize, offset } = paginationFrom(req.query);
      const venueStatus = String(req.query.status || "all");
      const venueSearch = String(req.query.search || "").trim();
      const venueCity = adminCityFrom(req.query);
      const venueCityFilter = venueCity ? sql`lower(${venues.city}) = lower(${venueCity})` : undefined;
      const venueFilters: any[] = [];
      if (venueCityFilter) venueFilters.push(venueCityFilter);
      if (venueStatus !== "all") venueFilters.push(eq(venues.status, venueStatus as any));
      // Removed venues kept for their records show only under "Archived".
      if (venueStatus !== "archived") venueFilters.push(isNull(venues.archivedAt));
      if (venueSearch) venueFilters.push(or(
        ilike(venues.name, `%${venueSearch}%`),
        ilike(venues.location, `%${venueSearch}%`),
        ilike(venues.city, `%${venueSearch}%`),
        ilike(users.firstName, `%${venueSearch}%`),
        ilike(users.lastName, `%${venueSearch}%`),
        ilike(users.email, `%${venueSearch}%`),
      ));
      const venueWhere = venueFilters.length ? and(...venueFilters) : undefined;
      const [items, totals, statuses] = await Promise.all([
        db.select({ venue: venues, ownerFirstName: users.firstName, ownerLastName: users.lastName, ownerEmail: users.email }).from(venues).leftJoin(users, eq(venues.createdBy, users.id)).where(venueWhere).orderBy(desc(venues.createdAt)).limit(pageSize).offset(offset),
        db.select({ count: sql<number>`count(*)::int` }).from(venues).leftJoin(users, eq(venues.createdBy, users.id)).where(venueWhere),
        db.select({ status: venues.status, count: sql<number>`count(*)::int` }).from(venues).where(venueCityFilter).groupBy(venues.status),
      ]);
      const total = Number(totals[0]?.count || 0);
      const statusCounts = Object.fromEntries(statuses.map(row => [row.status || "unknown", Number(row.count)]));
      res.json({
        items: items.map(row => ({
          ...stripVenuePricing(row.venue),
          ownerName: [row.ownerFirstName, row.ownerLastName].filter(Boolean).join(" ") || null,
          ownerEmail: row.ownerEmail,
        })),
        pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
        stats: {
          total,
          draft: statusCounts.draft || 0,
          approved: statusCounts.approved || 0,
          pending: statusCounts.pending || 0,
          rejected: statusCounts.rejected || 0,
          archived: statusCounts.archived || 0,
        },
      });
    } catch (error) {
      console.error("Error fetching admin venues:", error);
      res.status(500).json({ message: "Failed to fetch admin venues" });
    }
  });

  app.delete("/api/admin/venues/:id", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const venue = await storage.getVenue(req.params.id);
      if (!venue) return res.status(404).json({ message: "Venue not found" });
      // A plain delete failed on every venue an event, offer or slot points at.
      const removal = await removeVenue(req.params.id);
      res.json({ message: venueRemovalMessage(removal), ...removal });
    } catch (error) {
      console.error("Error deleting venue:", error);
      res.status(500).json({ message: "Failed to delete venue" });
    }
  });

  app.get("/api/admin/venue-availability", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      
      // Get all venues
      const venues = await storage.getVenues({});
      
      // Get availability for all venues
      const availabilityPromises = venues.map(async (venue) => {
        const availability = await storage.getVenueAvailability(venue.id);
        return availability.map(avail => ({ ...avail, venue: stripVenuePricing(venue) }));
      });
      
      const allAvailability = (await Promise.all(availabilityPromises)).flat();
      res.json(allAvailability);
    } catch (error) {
      console.error("Error fetching admin venue availability:", error);
      res.status(500).json({ message: "Failed to fetch admin venue availability" });
    }
  });

  app.get("/api/admin/services", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const { page, pageSize, offset } = paginationFrom(req.query);
      const serviceSearch = String(req.query.search || "").trim();
      const serviceWhere = serviceSearch ? or(ilike(serviceProviders.name, `%${serviceSearch}%`), ilike(serviceProviders.description, `%${serviceSearch}%`), ilike(serviceProviders.location, `%${serviceSearch}%`)) : undefined;
      const [items, totals, pending] = await Promise.all([
        db.select({ service: serviceProviders, providerFirstName: users.firstName, providerLastName: users.lastName }).from(serviceProviders).leftJoin(users, eq(serviceProviders.createdBy, users.id)).where(serviceWhere).orderBy(desc(serviceProviders.createdAt)).limit(pageSize).offset(offset),
        db.select({ count: sql<number>`count(*)::int` }).from(serviceProviders).where(serviceWhere),
        db.select({ count: sql<number>`count(*)::int` }).from(serviceProviders).where(eq(serviceProviders.approved, false)),
      ]);
      const total = Number(totals[0]?.count || 0);
      res.json({ items: items.map(row => ({ ...row.service, status: row.service.approved ? "approved" : "pending", providerName: [row.providerFirstName, row.providerLastName].filter(Boolean).join(" ") || null })), pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) }, stats: { total, pending: Number(pending[0]?.count || 0) } });
    } catch (error) {
      console.error("Error fetching admin services:", error);
      res.status(500).json({ message: "Failed to fetch admin services" });
    }
  });

  // Admin Promoter Management Routes
  app.get("/api/admin/promoters", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      
      const promoters = await storage.getAllPromoters();
      
      // Get earnings summary for each promoter
      const promotersWithStats = await Promise.all(promoters.map(async (promoter) => {
        const [earnings, promotedExperiences, promoterProfile] = await Promise.all([
          storage.getPromoterEarningsSummary(promoter.id),
          storage.getPromoterExperiences(promoter.id),
          storage.getPromoterProfile(promoter.id),
        ]);
        
        // Aggregate stats across currencies
        let totalBookings = 0;
        let estimatedByCurrency: Record<string, number> = {};
        let lockedByCurrency: Record<string, number> = {};
        let paidByCurrency: Record<string, number> = {};
        let voidedByCurrency: Record<string, number> = {};
        
        for (const entry of earnings.byCurrency) {
          totalBookings += entry.totalBookings;
          estimatedByCurrency[entry.currency] = (estimatedByCurrency[entry.currency] || 0) + entry.estimated;
          lockedByCurrency[entry.currency] = (lockedByCurrency[entry.currency] || 0) + entry.locked;
          paidByCurrency[entry.currency] = (paidByCurrency[entry.currency] || 0) + entry.paid;
          voidedByCurrency[entry.currency] = (voidedByCurrency[entry.currency] || 0) + entry.voided;
        }

        const baseUrl = getAppBaseUrl(req);
        const affiliateLinks = promoter.promoterCode
          ? promotedExperiences
              .filter((item) => item.shareToken)
              .map((item) => ({
                experienceId: item.experience.id,
                experienceTitle: item.experience.title,
                referralAudience: item.referralAudience,
                url: buildPromoterReferralLink(
                  baseUrl,
                  item.experience.slug || item.experience.id,
                  promoter.promoterCode!,
                  item.shareToken,
                ),
              }))
          : [];
        
        return {
          id: promoter.id,
          email: promoter.email,
          firstName: promoter.firstName,
          lastName: promoter.lastName,
          role: promoter.role,
          promoterCode: promoter.promoterCode,
          affiliateLink: promoter.promoterCode ? `/?ref=${encodeURIComponent(promoter.promoterCode)}` : null,
          status: "active",
          lastActiveAt: promoter.updatedAt || promoter.createdAt,
          totalBookings,
          estimatedByCurrency,
          lockedByCurrency,
          paidByCurrency,
          voidedByCurrency,
          affiliateLinks,
          payoutStatus: promoterProfile?.stripeVerificationStatus || "not_connected",
          currentBalanceByCurrency: Object.fromEntries(
            Array.from(new Set([...Object.keys(estimatedByCurrency), ...Object.keys(lockedByCurrency)])).map(currency => [
              currency,
              (estimatedByCurrency[currency] || 0) + (lockedByCurrency[currency] || 0),
            ]),
          ),
          availablePayoutByCurrency: lockedByCurrency,
        };
      }));
      
      res.json(promotersWithStats);
    } catch (error) {
      console.error("Error fetching admin promoters:", error);
      res.status(500).json({ message: "Failed to fetch promoters" });
    }
  });

  app.get("/api/admin/promoters/:promoterId", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      
      const promoterId = req.params.promoterId;
      const promoter = await storage.getUser(promoterId);
      
      if (!promoter) {
        return res.status(404).json({ message: "Promoter not found" });
      }
      
      // Get earnings summary
      const earnings = await storage.getPromoterEarningsSummary(promoterId);
      
      // Get all bookings with details
      const bookingsWithDetails = await storage.getPromoterBookingsWithDetails(promoterId);
      
      res.json({
        promoter: {
          id: promoter.id,
          email: promoter.email,
          firstName: promoter.firstName,
          lastName: promoter.lastName,
          promoterCode: promoter.promoterCode,
        },
        earnings,
        bookings: bookingsWithDetails.map(({ booking, experience, participant }) => ({
          id: booking.id,
          experienceId: booking.experienceId,
          experienceName: experience.title,
          ticketSkuId: booking.ticketSkuId,
          spots: (booking as any).spots || 1,
          bookingValue: resolveBookingGrossValue(booking as any).toFixed(2),
          commissionAmount: booking.commissionAmount,
          commissionStatus: booking.commissionStatus || 'estimated',
          commissionTransferId: booking.commissionTransferId,
          commissionPaidAt: booking.commissionPaidAt,
          currency: normalizeCurrency(experience.currency, booking.commissionCurrency),
          participantName: participant ? `${participant.firstName || ''} ${participant.lastName || ''}`.trim() || participant.email : 'Unknown',
          createdAt: booking.createdAt,
        })),
      });
    } catch (error) {
      console.error("Error fetching admin promoter detail:", error);
      res.status(500).json({ message: "Failed to fetch promoter details" });
    }
  });

  // Set an event's city by hand (66.24): for events made before cities, or put
  // in the wrong one.
  // "Hide from public" for internal tests (Tim, 66.20e). It only takes the
  // event out of public lists: nothing is cancelled or refunded, and the event
  // page still opens from its link.
  app.patch("/api/admin/experiences/:id/visibility", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const existing = await storage.getExperience(req.params.id);
      if (!existing) return res.status(404).json({ message: "Experience not found" });
      const hiddenFromPublic = req.body?.hiddenFromPublic === true;
      const updated = await storage.updateExperience(req.params.id, { hiddenFromPublic } as any);
      res.json({ id: updated.id, hiddenFromPublic: (updated as any).hiddenFromPublic === true });
    } catch (error) {
      console.error("Error changing event visibility:", error);
      res.status(500).json({ message: "Could not change the visibility" });
    }
  });

  app.patch("/api/admin/experiences/:id/city", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const city = normalizeCityName(String(req.body?.city ?? ""));
      if (!city) return res.status(400).json({ message: "Choose a city" });
      const existing = await storage.getExperience(req.params.id);
      if (!existing) return res.status(404).json({ message: "Experience not found" });
      const updated = await storage.updateExperience(req.params.id, { city } as any);
      res.json({ id: updated.id, city: (updated as any).city });
    } catch (error) {
      console.error("Error setting the event city:", error);
      res.status(500).json({ message: "Could not set the city" });
    }
  });

  app.patch("/api/admin/experiences/:id", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const userId = req.user.claims.sub;
      const { status, reviewNotes } = req.body;
      
      let experience;
      if (status === 'approved') {
        experience = await approveExperienceForPublication(req.params.id, userId, reviewNotes);
        console.log(`[Admin] Experience ${req.params.id} approved by ${userId}`);
      } else if (status === 'rejected') {
        experience = await storage.rejectExperience(req.params.id, userId, reviewNotes);
        console.log(`[Admin] Experience ${req.params.id} rejected by ${userId}`);
      } else {
        return res.status(400).json({ message: "Invalid status. Use 'approved' or 'rejected'" });
      }
      
      res.json(experience);
    } catch (error) {
      console.error("Error updating experience status:", error);
      res.status(500).json({ message: "Failed to update experience status" });
    }
  });

  app.patch("/api/admin/venues/:id", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const { status, reviewNotes } = req.body;
      const adminId = req.user?.claims?.sub || req.user?.id;
      // Anything but approve used to reject the venue. Delete removes it.
      if (status !== 'approved' && status !== 'rejected') {
        return res.status(400).json({ message: "Choose approve or reject. Delete removes a venue." });
      }
      if (status === 'approved') {
        // An admin can approve a draft the owner could not get submitted, but
        // only one that is actually finished.
        const existing = await storage.getVenue(req.params.id);
        if (existing?.status === 'draft') {
          const problems = venueSubmitProblems(existing);
          if (problems.length > 0) {
            return res.status(400).json({ message: `This draft is not finished yet: ${problems.join(' ')}`, errors: problems });
          }
        }
        const venue = await storage.approveVenue(req.params.id, adminId as string, reviewNotes);
        res.json(stripVenuePricing(venue));
      } else {
        const venue = await storage.rejectVenue(req.params.id, adminId as string, reviewNotes);
        res.json({ message: "Venue rejected", venue: stripVenuePricing(venue) });
      }
    } catch (error) {
      console.error("Error updating venue status:", error);
      res.status(500).json({ message: "Failed to update venue status" });
    }
  });

  // Every unfinished listing, with its owner and what is missing (admin only).
  // Great vs Stripe: what the payment check found, and a button to run it now.
  app.get("/api/admin/payment-differences", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const days = Math.min(400, Math.max(1, Number(req.query.days) || 30));
      // A payment Stripe has but no event matches stays in every city: someone has to look at it.
      const differenceCity = adminCityFrom(req.query);
      const differences = await listPaymentDifferences(days);
      res.json(differenceCity
        ? differences.filter((row: any) => !row.experienceId || inCity(row.experienceCity, differenceCity))
        : differences);
    } catch (error) {
      console.error("Error loading payment differences:", error);
      res.status(500).json({ message: "Failed to load payment differences" });
    }
  });

  // "Mark as test" (Tim, 66.29g, 66.30d): our own test payment that Stripe
  // collected on a booking that is cancelled. The booking is flagged as a test
  // (out of every money total, never paid out) and the difference is cleared.
  // Moves no money: refund it in Stripe instead if it was a real buyer.
  app.post("/api/admin/payment-differences/:id/mark-test", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const [row] = await db.select().from(paymentDifferences).where(eq(paymentDifferences.id, req.params.id));
      if (!row) return res.status(404).json({ message: "Difference not found" });
      if (row.bookingId) {
        await db.update(bookings).set({ testPayment: true } as any).where(eq(bookings.id, row.bookingId));
      }
      await db.update(paymentDifferences)
        .set({ resolvedAt: new Date(), note: `${row.note ? `${row.note} ` : ""}Marked as test by an admin.` } as any)
        .where(eq(paymentDifferences.id, row.id));
      res.json({ success: true, message: "Marked as a test payment. It is kept out of every money total." });
    } catch (error: any) {
      console.error("Error marking payment difference as test:", error);
      res.status(500).json({ message: error?.message || "Could not mark it as a test" });
    }
  });

  app.post("/api/admin/payment-differences/run", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const summary = await runPaymentCheck({ lookbackDays: 35, resolveMissing: true });
      if (!summary.ran) {
        return res.status(409).json({ message: summary.reason || "The check did not run", summary });
      }
      res.json(summary);
    } catch (error: any) {
      console.error("Error running payment check:", error);
      res.status(500).json({ message: error?.message || "The payment check failed" });
    }
  });

  app.get("/api/admin/drafts", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const draftCity = adminCityFrom(req.query);
      const allDrafts = await storage.getAdminDrafts();
      const rows = {
        events: onlyCity(allDrafts.events, draftCity, (row: any) => row.draft?.city),
        venues: onlyCity(allDrafts.venues, draftCity, (row: any) => row.venue?.city),
      };
      res.json(adminDraftItems(rows, (draft) => validateDraftForPublication(draft, {
        manualDealUnlocked: (draft as any).manualDealUnlocked === true,
      }).errors));
    } catch (error) {
      console.error("Error loading admin drafts:", error);
      res.status(500).json({ message: "Failed to load drafts" });
    }
  });

  // Update venue display preferences (admin only)
  app.patch("/api/admin/venues/:id/display-prefs", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      
      const { displayPrefs } = req.body;
      const venue = await storage.updateVenueDisplayPrefs(req.params.id, displayPrefs);
      res.json(stripVenuePricing(venue));
    } catch (error) {
      console.error("Error updating venue display preferences:", error);
      res.status(500).json({ message: "Failed to update display preferences" });
    }
  });

  app.patch("/api/admin/services/:id", isAuthenticated, async (req: any, res) => {
    try {
      if (!await checkIsAdmin(req)) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const { status, reviewNotes } = req.body;
      if (status === 'approved') {
        const service = await storage.approveServiceProvider(req.params.id);
        res.json(service);
      } else {
        await storage.rejectServiceProvider(req.params.id);
        res.json({ message: "Service rejected and removed" });
      }
    } catch (error) {
      console.error("Error updating service status:", error);
      res.status(500).json({ message: "Failed to update service status" });
    }
  });

  // Duplicate endpoint removed - kept main one at line 874

  app.put("/api/creator-images", isAuthenticated, async (req: any, res) => {
    if (!req.body.imageURL) {
      return res.status(400).json({ error: "imageURL is required" });
    }

    const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user?.claims?.sub;

    try {
      const objectStorageService = new ObjectStorageService();
      const objectPath = await objectStorageService.trySetObjectEntityAclPolicy(
        req.body.imageURL,
        {
          owner: userId,
          visibility: "public",
        },
      );

      res.status(200).json({
        objectPath: objectPath,
      });
    } catch (error) {
      console.error("Error setting creator image:", error);
      res.status(500).json({ error: "Internal server error" });
    }
  });

  // User bookings route
  // Legacy alias for /api/bookings/my-bookings. Same shape (booking rows with a
  // nested `experience`) so callers can move between them without surprises.
  app.get("/api/user/bookings", isAuthenticated, async (req: any, res) => {
    try {
      res.json(await getEnrichedBookingsForUser(req.user.claims.sub));
    } catch (error) {
      console.error("Error fetching user bookings:", error);
      res.status(500).json({ message: "Failed to fetch bookings" });
    }
  });

  // User reservations route (soft-hold system)
  app.get("/api/user/reservations", isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      console.log(`Fetching reservations for user: ${userId}`);
      
      // Get reservations
      const reservations = await storage.getUserActiveReservations(userId);
      console.log(`Found ${reservations?.length || 0} active reservations`);
      
      // Enrich with experience metadata
      const enrichedReservations = await Promise.all(
        reservations.map(async (reservation) => {
          const experience = await storage.getExperience(reservation.experienceId);
          return {
            ...reservation,
            experienceTitle: experience?.title || "Unknown Experience",
            experienceStartDate: experience?.startDate,
            experienceEndDate: experience?.endDate,
            experienceLocation: experience?.location,
            experiencePrice: experience?.price,
            experienceShortDescription: experience?.shortDescription,
            expiresAtISO: reservation.expiresAt.toISOString(),
          };
        })
      );
      
      res.json(enrichedReservations);
    } catch (error) {
      console.error("Error fetching user reservations:", error);
      res.status(500).json({ message: "Failed to fetch reservations" });
    }
  });

  // Creator onboarding checklist
  app.get("/api/creator/onboard", async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user.claims.sub;
      
      // Get creator profile
      const profile = await storage.getCreatorProfileByUserId(userId);
      
      // Get creator experiences
      const experiences = await storage.getExperiencesByCreator(userId);
      
      // Get user venues (if any)
      const venues = await storage.getVenuesByCreator(userId);
      
      // Build checklist
      const checklist = {
        profile: {
          completed: !!profile && !!profile.displayName && !!profile.bio && !!profile.payoutEmail,
          data: {
            hasProfile: !!profile,
            displayName: profile?.displayName || null,
            bio: profile?.bio || null,
            payoutEmail: profile?.payoutEmail || null,
            profilePhoto: profile?.profilePhoto || null,
            termsAccepted: profile?.termsAccepted || false
          }
        },
        payout: {
          completed: !!profile?.stripeAccountId && profile?.stripeVerificationStatus === 'verified',
          data: {
            stripeConnected: !!profile?.stripeAccountId,
            stripeVerified: profile?.stripeVerificationStatus === 'verified',
            stripeStatus: profile?.stripeVerificationStatus || 'pending'
          }
        },
        // NOTE: the standalone "Venue Setup" step was removed from onboarding —
        // venues are now linked to an event inside the Event Builder.
        firstEvent: {
          completed: experiences && experiences.length > 0,
          data: {
            experiencesCreated: experiences?.length || 0,
            hasPublishedExperience: experiences?.some(exp => exp.status === 'approved') || false,
            experiences: experiences || []
          }
        }
      };

      // Calculate overall progress
      const completedItems = Object.values(checklist).filter(item => item.completed).length;
      const totalItems = Object.keys(checklist).length;
      const overallProgress = Math.round((completedItems / totalItems) * 100);

      res.json({
        checklist,
        progress: {
          completed: completedItems,
          total: totalItems,
          percentage: overallProgress
        }
      });
    } catch (error) {
      console.error("Error fetching creator onboarding status:", error);
      res.status(500).json({ message: "Failed to fetch onboarding status" });
    }
  });

  // Update creator onboarding progress
  app.post("/api/creator/onboard", isAuthenticated, async (req: any, res) => {
    try {
      // Was `NODE_ENV === 'development' ? "45788955" : req.user.claims.sub` with
      // no auth middleware, so outside production anyone could write to one
      // hardcoded account without signing in.
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const { step, data } = req.body;

      if (!step) {
        return res.status(400).json({ message: "Step is required" });
      }

      let result;

      switch (step) {
        case 'profile':
          // Update or create creator profile
          if (data) {
            // Through the schema, not straight from the body. `approved` is
            // omitted there, so this cannot be used to self-approve — which it
            // could, by posting { step: 'profile', data: { approved: true } }.
            const validation = insertCreatorProfileSchema.partial().safeParse(data);
            if (!validation.success) {
              return res.status(400).json({
                message: "Invalid profile data",
                errors: validation.error.issues,
              });
            }
            const before = await storage.getCreatorProfile(userId);
            const saved = await storage.createOrUpdateCreatorProfile(userId, validation.data as any);
            result = await approveOnFirstCompletionIfOpen(before, saved);
          }
          break;
          
        case 'payout':
          // Trigger Stripe Connect setup
          if (data?.initializeStripe) {
            const user = await storage.getUser(userId);
            let account: Stripe.Account | null = null;
            const existingProfile = await storage.getCreatorProfileByUserId(userId);

            if (existingProfile?.stripeAccountId) {
              try {
                account = await stripe.accounts.retrieve(existingProfile.stripeAccountId);
              } catch (err: any) {
                // Stored id from the other Stripe mode (test vs live); recreate below.
                if (err?.code === 'resource_missing' || err?.code === 'account_invalid') {
                  console.warn(`Stripe account ${existingProfile.stripeAccountId} for user ${userId} not found in current mode; creating a new one.`);
                } else {
                  throw err;
                }
              }
            }

            if (!account) {
              account = await stripe.accounts.create({
                type: 'express',
                email: user?.email || undefined,
                metadata: { userId: userId }
              });

              // Update creator profile with Stripe account ID
              await storage.updateCreatorProfileStripe(userId, account.id);
            }
            
            result = { stripeAccountId: account.id };
          }
          break;
          
        case 'venue':
          // This would typically be handled by the venue creation endpoint
          // Just acknowledge the step completion
          result = { message: "Venue step acknowledged" };
          break;
          
        case 'firstEvent':
          // This would typically be handled by the experience creation endpoint
          // Just acknowledge the step completion
          result = { message: "First event step acknowledged" };
          break;
          
        default:
          return res.status(400).json({ message: "Invalid step" });
      }

      res.json({ 
        message: `${step} step updated successfully`,
        result 
      });
    } catch (error) {
      console.error("Error updating creator onboarding:", error);
      res.status(500).json({ message: "Failed to update onboarding progress" });
    }
  });

  // Creator experiences route
  app.get("/api/creator/experiences", async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user.claims.sub;
      console.log(`Fetching creator experiences for user: ${userId}`);
      const experiences = await storage.getExperiencesByCreator(userId);
      // Enrich with MVG progress from single source of truth
      const enrichedExperiences = await Promise.all(
        (experiences || []).map(async (exp) => {
          const mvgProgress = await storage.getMVGProgress(exp.id);
          const mvgMet = mvgProgress.mvg_met;
          const resolvedMvgStatus = mvgMet ? 'met' : (exp.mvgStatus || 'pending');
          return {
            ...exp,
            currentParticipants: mvgProgress.current_participants,
            participantCount: mvgProgress.current_participants,
            mvgMet,
            mvgStatus: resolvedMvgStatus,
            lifecycleStatus: computeLifecycleStatus({ ...exp, mvgStatus: resolvedMvgStatus, mvgMet }),
          };
        })
      );
      console.log(`Found ${enrichedExperiences.length} experiences for creator`);
      res.json(enrichedExperiences);
    } catch (error) {
      console.error("Error fetching creator experiences:", error);
      res.status(500).json({ message: "Failed to fetch creator experiences" });
    }
  });

  // Creator pending experiences route
  app.get("/api/creator/experiences/pending", async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user.claims.sub;
      console.log(`Fetching pending experiences for creator: ${userId}`);
      const pendingExperiences = await storage.getPendingExperiencesByCreator(userId);
      // Enrich with MVG progress from single source of truth
      const enrichedExperiences = await Promise.all(
        (pendingExperiences || []).map(async (exp) => {
          const mvgProgress = await storage.getMVGProgress(exp.id);
          const mvgMet = mvgProgress.mvg_met;
          const resolvedMvgStatus = mvgMet ? 'met' : (exp.mvgStatus || 'pending');
          return {
            ...exp,
            currentParticipants: mvgProgress.current_participants,
            participantCount: mvgProgress.current_participants,
            mvgMet,
            mvgStatus: resolvedMvgStatus,
            lifecycleStatus: computeLifecycleStatus({ ...exp, mvgStatus: resolvedMvgStatus, mvgMet }),
          };
        })
      );
      console.log(`Found ${enrichedExperiences.length} pending experiences for creator`);
      res.json(enrichedExperiences);
    } catch (error) {
      console.error("Error fetching creator pending experiences:", error);
      res.status(500).json({ message: "Failed to fetch pending experiences" });
    }
  });

  // AI Travel API health check endpoint
  app.get("/api/ai-travel/health", async (req, res) => {
    try {
      // Check if external APIs are available
      const healthStatus = {
        status: 'development',
        services: {
          amadeus: { available: false, reason: 'Integration pending' },
          getYourGuide: { available: false, reason: 'Integration pending' },
          openAI: { available: false, reason: 'Travel AI not configured' },
          platform: { available: true, reason: 'Local experiences available' }
        },
        capabilities: {
          flights: false,
          hotels: false,
          externalActivities: false,
          platformExperiences: true,
          basicItinerary: false
        },
        message: 'AI Travel Planner is in development. Platform experiences are available for browsing.'
      };
      
      res.json(healthStatus);
    } catch (error) {
      console.error("Health check error:", error);
      res.status(503).json({ 
        status: 'unavailable',
        message: 'Unable to check service status'
      });
    }
  });

  // AI Travel Planning endpoint - with intelligent fallback
  app.post("/api/ai-travel/generate-plan", async (req, res) => {
    try {
      const { destination, startDate, endDate, travelers, budget, travelStyle, interests } = req.body;
      
      // Check API availability first
      const hasOpenAI = !!process.env.OPENAI_API_KEY;
      const hasAmadeus = !!process.env.AMADEUS_API_KEY; // placeholder for future
      const hasGetYourGuide = !!process.env.GETYOURGUIDE_API_KEY; // placeholder for future
      
      // If no external APIs are available, return placeholder response
      if (!hasOpenAI && !hasAmadeus && !hasGetYourGuide) {
        return res.json({
          isPlaceholder: true,
          status: 'development',
          message: 'AI Travel Planner is in development. Explore our platform experiences while we build this feature!',
          platformExperiences: await storage.getExperiences({ status: "approved", limit: 5 }),
          fallbackOptions: {
            browsePlatform: true,
            manualPlanning: true
          }
        });
      }
      
      // If APIs are available, attempt full travel plan generation
      const mockPlan = {
        id: `plan-${Date.now()}`,
        destination,
        dates: `${startDate} to ${endDate}`,
        travelers,
        budget,
        travelStyle,
        itinerary: [
          {
            day: 1,
            activities: [
              "Arrival and hotel check-in",
              "Walking tour of city center",
              "Welcome dinner at local restaurant"
            ],
            accommodation: "Central Hotel - Premium Room",
            transportation: "Airport shuttle, walking",
            meals: ["Breakfast (hotel)", "Lunch (cafe)", "Dinner (restaurant)"]
          },
          {
            day: 2,
            activities: [
              "Visit main cultural attractions",
              "Local market exploration", 
              "Cooking class experience"
            ],
            accommodation: "Central Hotel - Premium Room",
            transportation: "Public transport, walking",
            meals: ["Breakfast (hotel)", "Street food", "Cooking class dinner"]
          },
          {
            day: 3,
            activities: [
              "Day trip to nearby attractions",
              "Scenic viewpoint visit",
              "Departure preparations"
            ],
            accommodation: "Central Hotel - Premium Room",
            transportation: "Tour bus, walking",
            meals: ["Breakfast (hotel)", "Packed lunch", "Farewell dinner"]
          }
        ],
        flights: [
          {
            airline: "Major Airlines",
            departure: "Your City - 8:00 AM",
            arrival: `${destination} - 2:00 PM`,
            price: budget === 'budget' ? 299 : budget === 'mid-range' ? 599 : 1299
          },
          {
            airline: "Major Airlines", 
            departure: `${destination} - 6:00 PM`,
            arrival: "Your City - 11:00 PM",
            price: budget === 'budget' ? 329 : budget === 'mid-range' ? 629 : 1399
          }
        ],
        hotels: [
          {
            name: "Central Hotel",
            rating: budget === 'budget' ? 3 : budget === 'mid-range' ? 4 : 5,
            price: budget === 'budget' ? 89 : budget === 'mid-range' ? 189 : 389,
            location: `Downtown ${destination}`
          },
          {
            name: "Boutique Inn",
            rating: budget === 'budget' ? 3 : budget === 'mid-range' ? 4 : 5,
            price: budget === 'budget' ? 109 : budget === 'mid-range' ? 229 : 459,
            location: `Historic District ${destination}`
          }
        ]
      };

      // Simulate AI processing time only if we have working APIs
      await new Promise(resolve => setTimeout(resolve, 1000));
      
      res.json(mockPlan);
    } catch (error) {
      console.error("Error generating travel plan:", error);
      // Return graceful fallback instead of error
      res.json({
        isPlaceholder: true,
        status: 'error_fallback',
        message: 'Travel planning temporarily unavailable. Check out these great experiences instead!',
        platformExperiences: await storage.getExperiences({ status: "approved", limit: 5 }).catch(() => []),
        fallbackOptions: {
          browsePlatform: true,
          manualPlanning: true,
          contactSupport: true
        }
      });
    }
  });

  // AI Assistant endpoint for search queries
  app.post("/api/ai-assistant", async (req, res) => {
    try {
      const { message } = req.body;
      
      // Simple query classification for onboarding routes
      const response = classifyUserQueryForAssistant(message);
      res.json(response);
    } catch (error) {
      console.error("AI Assistant error:", error);
      res.status(500).json({ 
        message: "Let me help you explore Great. manually:",
        actions: [
          { label: "Browse Experiences", action: "navigate", route: "/experiences" },
          { label: "Create Profile", action: "navigate", route: "/participant-profile-setup" },
          { label: "Start Creating", action: "navigate", route: "/creator" }
        ]
      });
    }
  });

  // Helper function to classify user queries for AI assistant
  function classifyUserQueryForAssistant(query: string) {
    const lowerQuery = query.toLowerCase();
    
    // Creator onboarding queries
    if (lowerQuery.includes("create") && (lowerQuery.includes("experience") || lowerQuery.includes("own") || lowerQuery.includes("host"))) {
      return {
        message: "Perfect! I'll help you create your own experience. Let's start with setting up your creator profile.",
        actions: [
          { label: "Start Creator Setup", action: "navigate", route: "/creator" }
        ]
      };
    }
    
    if (lowerQuery.includes("start creating") || lowerQuery.includes("become creator") || lowerQuery.includes("host retreat")) {
      return {
        message: "Great! Let's get you set up as a creator so you can start hosting amazing experiences.",
        actions: [
          { label: "Begin Creator Onboarding", action: "navigate", route: "/creator" }
        ]
      };
    }
    
    // Participant/community onboarding queries  
    if (lowerQuery.includes("join community") || lowerQuery.includes("create profile") || lowerQuery.includes("get started")) {
      return {
        message: "Welcome to Great.! Let's set up your profile so you can start connecting with amazing experiences and people.",
        actions: [
          { label: "Create Your Profile", action: "navigate", route: "/participant-profile-setup" }
        ]
      };
    }
    
    // Journey builder queries
    if (lowerQuery.includes("organize") && lowerQuery.includes("workation")) {
      return {
        message: "Awesome! I'll help you organize the perfect workation experience.",
        actions: [
          { label: "Start Journey Builder", action: "navigate", route: "/creator" }
        ]
      };
    }
    
    // Location-based queries with filters
    if (lowerQuery.includes("beach") && (lowerQuery.includes("wifi") || lowerQuery.includes("remote"))) {
      return {
        message: "Looking for beach workations with great wifi? Here are some perfect options:",
        actions: [
          { label: "Beach Workations", action: "navigate", route: "/experiences?search=beach+wifi+workation" }
        ]
      };
    }
    
    if (lowerQuery.includes("city") && (lowerQuery.includes("coworking") || lowerQuery.includes("hub"))) {
      return {
        message: "City workations with coworking spaces coming right up!",
        actions: [
          { label: "City Coworking Spaces", action: "navigate", route: "/experiences?search=city+coworking+workation" }
        ]
      };
    }
    
    // Default fallback
    return {
      message: "I'd love to help! What are you most interested in?",
      actions: [
        { label: "Browse Experiences", action: "navigate", route: "/experiences" },
        { label: "Create My Own", action: "navigate", route: "/creator" },
        { label: "Join Community", action: "navigate", route: "/participant-profile-setup" },
        { label: "Plan Trip", action: "navigate", route: "/ai-travel" }
      ]
    };
  }

  // AI Creation Assistant endpoint
  app.post("/api/ai-creation-assistant", async (req, res) => {
    try {
      const { message, context, experienceData, userType } = req.body;

      if (!process.env.OPENAI_API_KEY) {
        throw new Error('OpenAI API key not configured');
      }

      // Determine user type context for personalized questions
      const userTypeContext = getUserTypeContext(userType);

      const response = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${process.env.OPENAI_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gpt-4o", // the newest OpenAI model is "gpt-4o" which was released May 13, 2024. do not change this unless explicitly requested by the user
          messages: [
            {
              role: "system",
              content: `You are the AI Creation Assistant for "Great." - helping users create transformative experiences step by step.

              User Type: ${userType} - ${userTypeContext}

              Your role:
              1. Guide experience creation through conversational flow
              2. Ask the right questions based on user type (individual creator vs venue vs service provider)
              3. Collect all necessary information: title, description, category, location, pricing, dates, itinerary
              4. Help with photo upload planning and creator background
              5. Be encouraging and professional

              Current experience data: ${JSON.stringify(experienceData)}

              Response format: JSON with:
              - "message" (string): Your conversational response
              - "actions" (array): Action buttons [{label, action, data}]
              - "experienceData" (object): Updated experience data if any
              - "isComplete" (boolean): True when all required data is collected
              - "nextStep" (string): What to collect next

              Keep responses conversational and focused on the next logical step.
              `
            },
            ...context.map((msg: any) => ({
              role: msg.type === 'user' ? 'user' : 'assistant',
              content: msg.content
            })),
            {
              role: "user",
              content: message
            }
          ],
          response_format: { type: "json_object" },
          temperature: 0.7
        })
      });

      if (!response.ok) {
        throw new Error('OpenAI API request failed');
      }

      const data = await response.json();
      const aiResponse = JSON.parse(data.choices[0].message.content);

      res.json(aiResponse);
    } catch (error) {
      console.error("AI Creation Assistant error:", error);
      
      // Fallback response
      res.json({
        message: "Let's continue building your experience! What would you like to focus on next?",
        actions: [
          { label: "Add Description", action: "add_description" },
          { label: "Set Location", action: "set_location" },
          { label: "Plan Itinerary", action: "plan_itinerary" },
          { label: "Upload Photos", action: "upload_photos" }
        ]
      });
    }
  });

  // Travel API endpoint with platform-first approach
  app.post('/api/ai-travel/generate-plan', async (req, res) => {
    try {
      const { destination, startDate, endDate, travelers, budget, travelStyle, interests } = req.body;
      
      // First, get platform experiences for the destination
      const platformExperiences = await storage.getExperiences({
        status: "approved",
        limit: 10
      });
      
      // Filter platform experiences by location/destination (improved matching)
      const destinationExperiences = platformExperiences.filter(exp => {
        const searchTerms = destination.toLowerCase().split(/[\s,]+/);
        const experienceText = `${exp.location} ${exp.title} ${exp.description}`.toLowerCase();
        return searchTerms.some((term: string) => experienceText.includes(term));
      });

      // Simulate GetYourGuide API call for additional experiences when platform doesn't have enough
      const externalExperiences = destinationExperiences.length < 3 ? 
        await getExternalExperiences(destination) : [];

      // Generate base travel plan structure
      const travelPlan = {
        destination,
        duration: Math.ceil((new Date(endDate).getTime() - new Date(startDate).getTime()) / (1000 * 60 * 60 * 24)),
        travelers: parseInt(travelers),
        budget,
        travelStyle,
        platformExperiences: destinationExperiences.slice(0, 3), // Platform experiences prioritized
        externalExperiences: externalExperiences, // Third-party experiences as fallback
        itinerary: generateBasicItinerary(destination, startDate, endDate, interests),
        flights: await getMockFlightData(destination), // Ready for Amadeus API integration
        hotels: await getMockHotelData(destination), // Ready for Amadeus API integration
        completeTripValue: calculateTripValue(destinationExperiences, externalExperiences)
      };

      res.json(travelPlan);
    } catch (error) {
      console.error("Error generating travel plan:", error);
      res.status(500).json({ error: "Failed to generate travel plan" });
    }
  });

  // Platform settings - returns fee config for dynamic UI
  app.get('/api/platform-settings', async (_req, res) => {
    try {
      const [settings] = await db.select().from(platformSettings).limit(1);
      if (settings) {
        res.json({
          platformFeePercentage: parseFloat(settings.platformFeePercentage ?? '15.00'),
          stripeFeePercentage: parseFloat(settings.stripeFeePercentage ?? '2.90'),
          stripeFeeFixed: settings.stripeFeeFixed ?? 30,
          // Tutorial video slots. Public because the pages that render them
          // are — and a video URL is a link to a video, not a secret.
          partnerPublicVideoUrl: settings.partnerPublicVideoUrl ?? null,
          partnerTutorialVideoUrl: settings.partnerTutorialVideoUrl ?? null,
          participantTutorialVideoUrl: settings.participantTutorialVideoUrl ?? null,
          creatorApprovalRequired: settings.creatorApprovalRequired === true,
        });
      } else {
        res.json({
          platformFeePercentage: 15,
          stripeFeePercentage: 2.9,
          stripeFeeFixed: 30,
          partnerPublicVideoUrl: null,
          partnerTutorialVideoUrl: null,
          participantTutorialVideoUrl: null,
          creatorApprovalRequired: false,
        });
      }
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch platform settings' });
    }
  });

  /**
   * Set the tutorial video URLs.
   *
   * Admin only, and deliberately narrow: this writes the three video columns
   * and nothing else. The platform fee lives in the same row and is not
   * something a copy-paste of a YouTube link should ever be able to touch.
   */
  app.put('/api/admin/platform-settings/videos', isAuthenticated, async (req: any, res) => {
    try {
      if (!(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Admin access required" });
      }

      const clean = (value: unknown): string | null => {
        const url = String(value ?? "").trim();
        if (!url) return null;
        // Only http(s). A javascript: or data: URL here would be rendered into
        // an iframe on a page anyone can open.
        return /^https?:\/\//i.test(url) ? url : null;
      };

      const updates: Record<string, string | null> = {};
      for (const key of [
        "partnerPublicVideoUrl",
        "partnerTutorialVideoUrl",
        "participantTutorialVideoUrl",
      ] as const) {
        if (req.body?.[key] !== undefined) updates[key] = clean(req.body[key]);
      }

      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ message: "No video URLs supplied" });
      }

      const [existing] = await db.select().from(platformSettings).limit(1);
      if (existing) {
        await db
          .update(platformSettings)
          .set({ ...updates, updatedAt: new Date() })
          .where(eq(platformSettings.id, existing.id));
      } else {
        await db.insert(platformSettings).values({ id: "platform_settings", ...updates } as any);
      }

      res.json({ ...updates });
    } catch (error) {
      console.error("Error saving tutorial video URLs:", error);
      res.status(500).json({ error: "Failed to save tutorial video URLs" });
    }
  });

  /**
   * Switch creator approval on or off.
   *
   * Switching it off also lets in everyone currently waiting. Otherwise the
   * people who signed up while approval was on would stay locked out behind a
   * review the admin has just said is no longer needed — the one outcome this
   * switch exists to stop. Switching it on changes nobody's access: it only
   * decides what happens to creators who complete a profile from now on.
   */
  app.put('/api/admin/platform-settings/creator-approval', isAuthenticated, async (req: any, res) => {
    try {
      if (!(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Admin access required" });
      }
      if (typeof req.body?.required !== "boolean") {
        return res.status(400).json({ message: "Send { required: true } or { required: false }" });
      }

      const required = req.body.required === true;
      await storage.setCreatorApprovalRequired(required);
      const approvedNow = required ? 0 : await storage.approveAllPendingCreatorProfiles();

      res.json({ creatorApprovalRequired: required, approvedNow });
    } catch (error) {
      console.error("Error switching creator approval:", error);
      res.status(500).json({ message: "Failed to update creator approval" });
    }
  });

  // ── Discount links ─────────────────────────────────────────────────────
  //
  // A discount is shared as a link, not a code to type. Resolved in favour of
  // links on real user feedback — the first person who wanted one wanted
  // something to send to friends, not a string to dictate. The token *is* the
  // credential, so it is unguessable and a withdrawn link stops working rather
  // than quietly still applying.

  /**
   * The links on one event, with their share URLs. Organiser (or admin) only —
   * redemption counts are commercial information about someone else's event.
   */
  app.get("/api/experiences/:id/discount-links", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const experience = await storage.getExperience(req.params.id);
      if (!experience) return res.status(404).json({ message: "Experience not found" });
      if (experience.creatorId !== userId && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Access denied" });
      }

      const links = await db
        .select()
        .from(discountLinks)
        .where(eq(discountLinks.experienceId, experience.id));

      const discounts = (experience.discounts as any[]) || [];
      const baseUrl = getAppBaseUrl(req);
      const slugOrId = (experience as any).slug || experience.id;

      res.json(
        links.map((link) => {
          const discount = discounts.find((entry: any) => entry.id === link.discountId) || null;
          return {
            ...link,
            url: discountLinkUrl(baseUrl, slugOrId, link.token),
            discountTitle: discount?.title || null,
            discountSummary: formatDiscount(discount, dealCurrencySymbol(experience.currency)),
          };
        }),
      );
    } catch (error) {
      console.error("Error listing discount links:", error);
      res.status(500).json({ message: "Failed to load discount links" });
    }
  });

  /**
   * Create the link for a discount, or mint a fresh token for one that already
   * has one.
   *
   * One row per discount per event, replaced rather than added to. An organiser
   * with four live links for the same discount cannot tell which one they sent
   * where, and regenerating is exactly how you withdraw a link that got into
   * the wrong hands — the old token stops working the moment the new one
   * exists.
   */
  app.post("/api/experiences/:id/discount-links", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const experience = await storage.getExperience(req.params.id);
      if (!experience) return res.status(404).json({ message: "Experience not found" });
      if (experience.creatorId !== userId && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Access denied" });
      }

      const discountId = String(req.body?.discountId || "").trim();
      const discounts = (experience.discounts as any[]) || [];
      const discount = discounts.find((entry: any) => entry.id === discountId);
      if (!discount) {
        // Almost always "typed but not saved yet": the discount is sitting in
        // the builder's form state and the event row has not caught up. Saying
        // so beats naming a state the creator cannot see — "that discount is
        // not set up on this event" is technically true and useless when they
        // are looking straight at it on screen.
        return res.status(400).json({
          message: "Save the event first — this discount hasn't been stored on it yet. "
            + "Save your changes, then create the link.",
        });
      }

      const label = String(req.body?.label || "").trim() || null;
      const rawCap = Number(req.body?.maxRedemptions);
      const maxRedemptions = Number.isFinite(rawCap) && rawCap > 0 ? Math.floor(rawCap) : null;
      const token = randomBytes(24).toString("hex");

      const [link] = await db
        .insert(discountLinks)
        .values({
          experienceId: experience.id,
          discountId,
          token,
          label,
          maxRedemptions,
          createdBy: userId,
        })
        .onConflictDoUpdate({
          target: [discountLinks.experienceId, discountLinks.discountId],
          set: {
            // A new token, so the previous link is dead rather than a second
            // live one nobody can account for. The count is reset with it:
            // it counts redemptions of *this* link.
            token,
            label,
            maxRedemptions,
            active: true,
            redemptionCount: 0,
            updatedAt: new Date(),
          },
        })
        .returning();

      res.status(201).json({
        ...link,
        url: discountLinkUrl(getAppBaseUrl(req), (experience as any).slug || experience.id, link.token),
        discountTitle: discount.title || null,
        discountSummary: formatDiscount(discount, dealCurrencySymbol(experience.currency)),
      });
    } catch (error) {
      console.error("Error creating discount link:", error);
      res.status(500).json({ message: "Failed to create the link" });
    }
  });

  /** Withdraw a link, or put it back. */
  app.patch("/api/discount-links/:linkId", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      const [link] = await db
        .select()
        .from(discountLinks)
        .where(eq(discountLinks.id, req.params.linkId))
        .limit(1);
      if (!link) return res.status(404).json({ message: "Link not found" });

      const experience = await storage.getExperience(link.experienceId);
      if (!experience) return res.status(404).json({ message: "Experience not found" });
      if (experience.creatorId !== userId && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Access denied" });
      }

      const updates: Record<string, any> = { updatedAt: new Date() };
      if (req.body?.active !== undefined) updates.active = req.body.active === true;
      if (req.body?.label !== undefined) updates.label = String(req.body.label || "").trim() || null;

      const [updated] = await db
        .update(discountLinks)
        .set(updates)
        .where(eq(discountLinks.id, link.id))
        .returning();

      res.json(updated);
    } catch (error) {
      console.error("Error updating discount link:", error);
      res.status(500).json({ message: "Failed to update the link" });
    }
  });

  /**
   * What a shared link is worth, for the page the recipient lands on.
   *
   * Public and unauthenticated: the whole point is that someone forwards it to
   * a friend who has never been here. It returns the discount's terms and
   * nothing else about the link — not its cap, not how many have used it, not
   * who made it.
   */
  app.get("/api/discount-links/:token", async (req, res) => {
    try {
      const [link] = await db
        .select()
        .from(discountLinks)
        .where(eq(discountLinks.token, String(req.params.token)))
        .limit(1);

      const experience = link ? await storage.getExperience(link.experienceId) : null;
      const resolution = resolveDiscountLink({
        link: link as any,
        discounts: await discountsForLink(experience, link),
        ticketSkuId: typeof req.query.ticketSkuId === "string" ? req.query.ticketSkuId : null,
      });

      if (!resolution.ok || !experience) {
        return res.status(404).json({
          ok: false,
          reason: resolution.reason || "This discount link is not valid.",
        });
      }

      res.json({
        ok: true,
        reason: null,
        experienceId: experience.id,
        experienceSlug: (experience as any).slug || null,
        discount: {
          id: resolution.discount!.id,
          title: resolution.discount!.title || null,
          type: resolution.discount!.type,
          value: Number(resolution.discount!.value) || 0,
          skuId: resolution.discount!.skuId || null,
        },
        summary: formatDiscount(resolution.discount, dealCurrencySymbol(experience.currency)),
        // Places left on a limited link, so the page can say "3 places left".
        // A count, not the cap or who used it — those stay with the organiser.
        spotsLeft: discountSpotsLeft(link as any),
      });
    } catch (error) {
      console.error("Error resolving discount link:", error);
      res.status(500).json({ ok: false, reason: "Could not check this link right now." });
    }
  });

  /**
   * The discount a checkout request is entitled to, as an amount off one ticket.
   *
   * Called on both money paths so the PaymentIntent and the booking agree to
   * the cent — Stripe rejects a confirmation whose amount has drifted from the
   * intent, and a buyer shown one price and charged another does not come back.
   * Returns zero for anything it cannot verify: a discount is applied because
   * the server found a live link, never because the client said so.
   */
  async function resolveCheckoutDiscount(
    experience: any,
    token: unknown,
    ticketSkuId: string | null,
    unitPrice: number,
    ticketQuantity = 1,
  ): Promise<{ linkId: string | null; perTicket: number; reason: string | null }> {
    const raw = String(token ?? "").trim();
    if (!raw || !experience) return { linkId: null, perTicket: 0, reason: null };

    const [link] = await db
      .select()
      .from(discountLinks)
      .where(eq(discountLinks.token, raw))
      .limit(1);

    if (!link || link.experienceId !== experience.id) {
      return { linkId: null, perTicket: 0, reason: "This discount link is not valid for this event." };
    }

    const resolution = resolveDiscountLink({
      link: link as any,
      discounts: await discountsForLink(experience, link),
      ticketSkuId,
      ticketQuantity,
    });
    if (!resolution.ok) return { linkId: null, perTicket: 0, reason: resolution.reason };

    return {
      linkId: link.id,
      perTicket: discountAmountForUnitPrice(resolution.discount, unitPrice),
      reason: null,
    };
  }

  async function discountsForLink(experience: any, link: any) {
    if (!String(link?.discountId || '').startsWith('partner:')) return experience?.discounts || [];
    const partner = await storage.getExperiencePartner(link.discountId.slice('partner:'.length));
    if (partner?.experienceId !== experience?.id) return [];
    const discount = partnerMemberDiscount(partner);
    return discount ? [discount] : [];
  }

  // Revenue calculation endpoint for real-time preview
  app.post('/api/calculate-revenue', async (req, res) => {
    try {
      const { 
        amount, 
        managementType, 
        services, 
        creatorRole, 
        supportLevel,
        facilitatorServices,
        influencerRevShare,
        facilitatorBaseCommission,
        venuePercentage,
        creatorPercentage,
        platformPercentage 
      } = req.body;
      
      if (!amount || amount <= 0) {
        return res.status(400).json({ error: 'Valid amount required' });
      }

      // Support new venue split API
      if (venuePercentage !== undefined && creatorPercentage !== undefined && platformPercentage !== undefined) {
        try {
          const breakdown = calculateVenueSplitRevenueBreakdown(
            Math.round(amount * 100), // Convert to cents
            venuePercentage,
            creatorPercentage,
            platformPercentage
          );
          res.json(breakdown);
        } catch (error: any) {
          return res.status(400).json({ error: error.message });
        }
      } else if (creatorRole) {
        // Support role-based API with new options structure
        const breakdown = calculateRoleBasedRevenueBreakdown(
          Math.round(amount * 100), // Convert to cents
          creatorRole,
          {
            supportLevel: supportLevel || 'custom',
            facilitatorServices: facilitatorServices || [],
            influencerRevShare: influencerRevShare || 25,
            facilitatorBaseCommission: facilitatorBaseCommission || 20,
          }
        );
        res.json(breakdown);
      } else if (services) {
        // Legacy modular pricing support - use old function temporarily
        const breakdown = calculateRevenueBreakdown(
          Math.round(amount * 100),
          'creator_managed'
        );
        res.json(breakdown);
      } else {
        // Legacy two-tier model support
        const breakdown = calculateRevenueBreakdown(
          Math.round(amount * 100),
          managementType || 'creator_managed'
        );
        res.json(breakdown);
      }
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // Keep old function for backward compatibility
  function calculateRevenueBreakdown(grossAmount: number, managementType: string = 'creator_managed') {
    const stripeFeeAmount = Math.round(grossAmount * 0.029 + 30);
    
    let platformFeeAmount: number;
    let netAmount: number;
    let feeDescription: string;
    let platformFeePercentage: number;
    
    if (managementType === 'great_managed') {
      platformFeePercentage = 80;
      feeDescription = 'Revenue Share (Great manages venue & services - you get 20%)';
      netAmount = Math.round(grossAmount * 0.20);
      platformFeeAmount = grossAmount - netAmount;
    } else {
      platformFeePercentage = 20;
      feeDescription = 'Platform Fee (Creator manages venue & services)';
      platformFeeAmount = Math.round(grossAmount * 0.20);
      netAmount = grossAmount - platformFeeAmount - stripeFeeAmount;
    }
    
    return {
      grossAmount,
      platformFeeAmount,
      platformFeePercentage,
      stripeFeeAmount: managementType === 'great_managed' ? 0 : stripeFeeAmount,
      netAmount: Math.max(0, netAmount),
      currency: 'usd',
      managementType,
      feeDescription
    };
  }

  // Enhanced booking endpoint with revenue tracking
  app.post('/api/experiences/:id/book', async (req: any, res) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const { id: experienceId } = req.params;
      const userId = process.env.NODE_ENV === 'development' ? '45788955' : req.user.claims.sub;

      // Get experience details
      const experience = await storage.getExperience(experienceId);
      if (!experience) {
        return res.status(404).json({ error: 'Experience not found' });
      }

      if (Array.isArray(experience.ticketSkus) && experience.ticketSkus.length > 0) {
        return res.status(409).json({ message: "Please select a ticket on the event page to book this event.", code: "TICKET_SELECTION_REQUIRED" });
      }

      // Check availability
      if ((experience.currentParticipants || 0) >= experience.maxParticipants) {
        return res.status(400).json({ error: 'Experience is fully booked' });
      }

      const grossAmount = Math.round(parseFloat(experience.price) * 100); // Convert to cents
      const breakdown = calculateRevenueBreakdown(grossAmount);

      // Create Stripe Payment Intent
      const paymentIntent = await stripe.paymentIntents.create({
        amount: grossAmount,
        currency: 'usd',
        metadata: {
          experienceId,
          userId,
          creatorId: experience.creatorId,
          netAmount: breakdown.netAmount.toString(),
          platformFee: breakdown.platformFeeAmount.toString(),
        },
      });

      // Create pending booking
      const booking = await storage.createBooking({
        experienceId,
        userId,
        stripePaymentIntentId: paymentIntent.id,
        amount: experience.price,
        totalPrice: experience.price,
        status: 'pending'
      });

      res.json({
        clientSecret: paymentIntent.client_secret,
        bookingId: booking.id,
        revenueBreakdown: breakdown
      });

    } catch (error: any) {
      console.error('Booking error:', error);
      res.status(500).json({ error: error.message });
    }
  });

  // ============ RESERVATION ROUTES (Soft-Hold System) ============

  // Create soft-hold reservation
  app.post('/api/experiences/:id/reserve', async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user?.claims?.sub;
      if (!userId) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const { id: experienceId } = req.params;
      const { reservationNotes } = req.body;

      // Get experience details
      const experience = await storage.getExperience(experienceId);
      if (!experience) {
        return res.status(404).json({ error: 'Experience not found' });
      }

      if (Array.isArray(experience.ticketSkus) && experience.ticketSkus.length > 0) {
        return res.status(409).json({ message: "Please select a ticket on the event page to book this event.", code: "TICKET_SELECTION_REQUIRED" });
      }

      // Check if soft-hold is enabled
      if (!experience.softHoldEnabled) {
        return res.status(400).json({ error: 'Soft-hold reservations are not enabled for this experience' });
      }

      // Check total capacity (participants + active reservations)
      const totalOccupied = (experience.currentParticipants || 0) + (experience.currentReservations || 0);
      if (totalOccupied >= experience.maxParticipants) {
        return res.status(400).json({ error: 'Experience is fully booked (including reservations)' });
      }

      // Check if user already has an active reservation for this experience
      const userActiveReservations = await storage.getUserActiveReservations(userId);
      const existingReservation = userActiveReservations.find(r => r.experienceId === experienceId);
      if (existingReservation) {
        return res.status(400).json({ error: 'You already have an active reservation for this experience' });
      }

      // Calculate expiration time
      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + (experience.softHoldDurationHours || 48));

      // Create reservation
      const reservation = await storage.createReservation({
        experienceId,
        userId,
        expiresAt,
        reservationNotes: reservationNotes || null,
        status: 'active'
      });

      res.status(201).json({
        reservation,
        message: `Spot reserved until ${safeToISOString(expiresAt)}`,
        expiresAt: safeToISOString(expiresAt)
      });

    } catch (error: any) {
      console.error('Reservation creation error:', error);
      res.status(500).json({ error: error.message });
    }
  });

  // Convert reservation to paid booking
  app.post('/api/reservations/:id/convert', async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user?.claims?.sub;
      if (!userId) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const { id: reservationId } = req.params;

      // Get reservation details
      const reservation = await storage.getReservation(reservationId);
      if (!reservation) {
        return res.status(404).json({ error: 'Reservation not found' });
      }

      // Verify ownership
      if (reservation.userId !== userId) {
        return res.status(403).json({ error: 'Not authorized to convert this reservation' });
      }

      // Check if reservation is still active
      if (reservation.status !== 'active') {
        return res.status(400).json({ error: 'Reservation is no longer active' });
      }

      // Check if reservation has expired
      if (new Date() > new Date(reservation.expiresAt)) {
        // Auto-expire the reservation
        await storage.expireReservation(reservationId);
        return res.status(400).json({ error: 'Reservation has expired' });
      }

      // Get experience details for payment processing
      const experience = await storage.getExperience(reservation.experienceId);
      if (!experience) {
        return res.status(404).json({ error: 'Experience not found' });
      }

      if (Array.isArray(experience.ticketSkus) && experience.ticketSkus.length > 0) {
        return res.status(409).json({ message: "Please select a ticket on the event page to book this event.", code: "TICKET_SELECTION_REQUIRED" });
      }

      // Calculate amounts
      const grossAmount = Math.round(parseFloat(experience.price) * 100); // Convert to cents
      let chargeAmount = grossAmount;
      let isDepositOnly = false;

      // DATA CONTRACT: Use ticketSkus.depositPerPerson or experience.depositAmount (fixed amounts only)
      const ticketSkus = experience.ticketSkus as any[] || [];
      const fixedDeposit = ticketSkus.length > 0 && ticketSkus[0]?.depositPerPerson
        ? parseFloat(ticketSkus[0].depositPerPerson)
        : (experience.depositAmount ? parseFloat(experience.depositAmount.toString()) : 0);
      if (experience.depositEnabled && fixedDeposit > 0) {
        isDepositOnly = true;
        chargeAmount = Math.round(fixedDeposit * 100); // Convert to cents
      }

      // Create Stripe Payment Intent
      const paymentIntent = await stripe.paymentIntents.create({
        amount: chargeAmount,
        currency: 'usd',
        capture_method: 'manual',
        confirmation_method: 'automatic',
        metadata: {
          experienceId: reservation.experienceId,
          userId,
          reservationId,
          isDepositPayment: isDepositOnly.toString(),
          fullPrice: (grossAmount / 100).toString()
        },
      });

      // Create booking from reservation
      const booking = await storage.createBooking({
        experienceId: reservation.experienceId,
        userId,
        stripePaymentIntentId: paymentIntent.id,
        amount: experience.price,
        isDepositOnly,
        totalPrice: experience.price,
        depositAmount: isDepositOnly ? (chargeAmount / 100).toString() : "0.00",
        balanceAmount: isDepositOnly ? ((grossAmount - chargeAmount) / 100).toString() : "0.00",
        status: 'pending'
      });

      // Convert reservation to booking
      await storage.convertReservationToBooking(reservationId, booking.id);

      res.json({
        clientSecret: paymentIntent.client_secret,
        bookingId: booking.id,
        message: 'Reservation converted to booking',
        paymentRequired: chargeAmount / 100,
        isDepositOnly
      });

    } catch (error: any) {
      console.error('Reservation conversion error:', error);
      res.status(500).json({ error: error.message });
    }
  });

  // Get user's active reservations
  app.get('/api/reservations', async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user?.claims?.sub;
      if (!userId) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const reservations = await storage.getUserActiveReservations(userId);

      // Enrich with experience details
      const enrichedReservations = await Promise.all(
        reservations.map(async (reservation) => {
          const experience = await storage.getExperience(reservation.experienceId);
          return {
            ...reservation,
            experience: experience ? {
              id: experience.id,
              title: experience.title,
              shortDescription: experience.shortDescription,
              coverImageUrl: experience.coverImageUrl,
              startDate: experience.startDate,
              endDate: experience.endDate,
              location: experience.location,
              price: experience.price
            } : null
          };
        })
      );

      res.json(enrichedReservations);

    } catch (error: any) {
      console.error('Error fetching reservations:', error);
      res.status(500).json({ error: error.message });
    }
  });

  // Cancel reservation
  app.delete('/api/reservations/:id', async (req: any, res) => {
    try {
      const userId = process.env.NODE_ENV === 'development' ? "45788955" : req.user?.claims?.sub;
      if (!userId) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      const { id: reservationId } = req.params;

      // Get reservation details
      const reservation = await storage.getReservation(reservationId);
      if (!reservation) {
        return res.status(404).json({ error: 'Reservation not found' });
      }

      // Verify ownership
      if (reservation.userId !== userId) {
        return res.status(403).json({ error: 'Not authorized to cancel this reservation' });
      }

      // Cancel reservation
      await storage.cancelReservation(reservationId);

      res.json({ message: 'Reservation cancelled successfully' });

    } catch (error: any) {
      console.error('Error cancelling reservation:', error);
      res.status(500).json({ error: error.message });
    }
  });

  // Get experience availability (including reservations)
  app.get('/api/experiences/:id/availability', async (req: any, res) => {
    try {
      const { id: experienceId } = req.params;

      const experience = await storage.getExperience(experienceId);
      if (!experience) {
        return res.status(404).json({ error: 'Experience not found' });
      }

      const activeReservations = await storage.getExperienceActiveReservations(experienceId);
      const totalOccupied = (experience.currentParticipants || 0) + (experience.currentReservations || 0);
      const spotsAvailable = experience.maxParticipants - totalOccupied;

      res.json({
        maxParticipants: experience.maxParticipants,
        currentParticipants: experience.currentParticipants,
        activeReservations: experience.currentReservations || 0,
        spotsAvailable,
        softHoldEnabled: experience.softHoldEnabled || false,
        softHoldDurationHours: experience.softHoldDurationHours || 48,
        reservations: activeReservations.map(r => ({
          id: r.id,
          expiresAt: r.expiresAt,
          // Don't include user details for privacy
        }))
      });

    } catch (error: any) {
      console.error('Error fetching availability:', error);
      res.status(500).json({ error: error.message });
    }
  });

  // Background cleanup endpoint for expired reservations
  app.post('/api/reservations/cleanup-expired', async (req: any, res) => {
    try {
      const expiredReservations = await storage.getExpiredReservations();
      let expiredCount = 0;

      for (const reservation of expiredReservations) {
        await storage.expireReservation(reservation.id);
        expiredCount++;
      }

      res.json({ 
        message: `Cleaned up ${expiredCount} expired reservations`,
        expiredCount 
      });

    } catch (error: any) {
      console.error('Error cleaning up expired reservations:', error);
      res.status(500).json({ error: error.message });
    }
  });


  // Detailed earnings breakdown for dashboard — real bookings, same source as
  // /api/creator/earnings and /api/creator/ledger.
  app.get('/api/creator/revenue-analytics', isAuthenticated, async (req: any, res) => {
    try {
      const { summary, byExperience } = await getCreatorEarningsBreakdown(req.user.claims.sub);
      res.json({
        currency: summary.currency,
        earningsByExperience: byExperience.map((row) => ({
          experienceId: row.experienceId,
          experienceTitle: row.title,
          totalBookings: row.bookingsCount,
          totalGross: row.grossCents,
          totalNet: row.netCents,
          averageBookingValue: row.bookingsCount > 0
            ? Math.round(row.grossCents / row.bookingsCount)
            : 0,
        })),
        feeAnalysis: {
          averagePlatformFeePercentage: summary.effectivePlatformFeePct,
          totalPlatformFees: summary.totalPlatformFees,
          totalSpaceShare: summary.totalSpaceShare,
        },
        currentPlatformFee: summary.effectivePlatformFeePct,
      });
    } catch (error: any) {
      console.error('Revenue analytics error:', error);
      res.status(500).json({ error: error.message });
    }
  });

  const httpServer = createServer(app);
  
  initializeWebSocket(httpServer);
  
  // ─── Task 4: Venue Offer Inbox (The Handshake) ────────────────────────────
  // Returns all experiences that a creator has proposed to any of this venue's
  // spaces and are awaiting acceptance (status = 'pending_venue_approval').
  app.get('/api/venue/bookings', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const userVenues = await storage.getVenuesByCreator(userId);
      if (!userVenues.length) return res.json([]);

      const venueIds = userVenues.map((venue: any) => venue.id);
      const bookings = await storage.getBookingsByVenueIds(venueIds);
      res.json(bookings);
    } catch (err: any) {
      console.error('Error fetching venue bookings:', err);
      res.status(500).json({ message: 'Failed to fetch venue bookings' });
    }
  });

  // What has sold for each event at the caller's venues: headcount, check-ins
  // and the add-ons to prepare. Venues used to ask the organiser for this.
  app.get('/api/venue/sales', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const userVenues = await storage.getVenuesByCreator(userId);
      if (!userVenues.length) return res.json([]);

      const venueIds = userVenues.map((venue: any) => venue.id);
      const venueNames = new Map(userVenues.map((venue: any) => [venue.id, venue.name]));
      const events = await storage.getExperiencesByVenueIds(venueIds);
      const bookings = await storage.getBookingsByVenueIds(venueIds);
      const sales = summariseVenueSales(
        events.map((event: any) => ({ ...event, venueName: venueNames.get(event.linkedVenueId) ?? null })),
        bookings,
      );
      // Where the venue's money for each event stands: coming, secured or paid.
      const eventsById = new Map(events.map((event: any) => [event.id, event]));
      const payouts = typeof storage.getAllScheduledPayouts === "function"
        ? (await storage.getAllScheduledPayouts()).filter((row: any) => eventsById.has(row.experienceId))
        : [];
      res.json(sales.map((row: any) => {
        if (row.timing === "cancelled") return { ...row, payout: null };
        const event: any = eventsById.get(row.experienceId);
        const payout: any = payouts.find((item: any) => item.experienceId === row.experienceId && item.status !== "cancelled");
        return {
          ...row,
          payout: eventPayoutStage({
            eventEnd: event?.endDate ?? event?.startDate,
            requireMinimumParticipants: event?.requireMinimumParticipants,
            mvgStatus: event?.mvgStatus,
            payoutStatus: payout?.status,
            scheduledFor: payout?.scheduledFor,
            processedAt: payout?.processedAt,
          }),
        };
      }));
    } catch (err: any) {
      console.error('Error fetching venue sales:', err);
      res.status(500).json({ message: 'Failed to fetch venue sales' });
    }
  });

  // ─── Orders of one event (Tim 58.1, 58.2, 66.35) ──────────────────────────
  // One row per booking: person, ticket, add-ons, amount, status and whether
  // the add-on was handed out. The venue's order sheet and the organiser's
  // Orders screen (board D2) read the same rows.
  async function loadEventOrders(event: any, viewer: 'venue' | 'organiser') {
    const rows = await storage.getBookingsByExperience(event.id);
    const userIds = Array.from(new Set(rows.map((row: any) => row.userId).filter(Boolean)));
    const users = await Promise.all(userIds.map((id: any) => storage.getUser(id)));
    const people = new Map(users.filter(Boolean).map((user: any) => [user.id, user]));
    const orders = buildEventOrders(rows as any, people as any, viewer);
    return {
      event: {
        id: event.id,
        slug: event.slug,
        title: event.title,
        when: formatEventWhen(event, { weekday: true, year: true }),
        venue: event.venue || null,
        location: event.location || null,
        capacity: Number(event.maxParticipants) || null,
        status: event.status,
      },
      orders,
      totals: eventOrderTotals(orders, { organiser: viewer === 'organiser' }),
    };
  }

  /**
   * The organiser's Orders of one event (Tim, 66.35, board D2): the order list
   * plus the money of this event from the same calculation as the payout
   * ("Your share" = tickets − platform fee − venue share − partner commission),
   * the venue and where its deal stands, and where the payout stands.
   */
  async function loadOrganiserOrders(event: any) {
    const base = await loadEventOrders(event, 'organiser');
    // The same numbers as Overview, Money and the event card (one source).
    const organiserMoney = await getOrganiserMoney(event.creatorId);
    const eventMoney: any = organiserMoney.events.find((row) => row.experienceId === event.id) || null;
    const contract: any = await storage.getVenueContractByExperience(event.id);
    const venueId = contract?.venueId || event.linkedVenueId;
    const venue: any = venueId ? await storage.getVenue(venueId) : null;
    const VENUE_STATUS: Record<string, string> = {
      pending: 'Waiting for venue',
      countered: 'Counter offer from the venue',
      accepted: 'Agreed',
      declined: 'Declined by the venue',
      cancelled: 'Cancelled with the event',
      withdrawn: 'Withdrawn',
    };
    const payouts = await storage.getScheduledPayoutsForCreator(event.creatorId);
    const payout: any = (payouts as any[]).find((row) => row.experienceId === event.id && row.status !== 'cancelled');
    const refunded = base.orders.filter((order) => order.status === 'refunded' || order.status === 'cancelled');
    return {
      ...base,
      // For board D2: when orders close (the start), each add-on's price split
      // per unit, and the venue's city.
      startsAt: formatEventStart(event, { weekday: true }),
      addonPrices: venueDealAddons(event.ticketSkus),
      money: {
        revenue: eventMoney?.revenue ?? 0,
        ticketSales: eventMoney?.ticketSales ?? 0,
        addonSales: eventMoney?.addonSales ?? 0,
        platformFee: eventMoney?.platformFee ?? 0,
        venueShare: eventMoney?.venueShare ?? 0,
        partnerCommission: eventMoney?.partnerCommission ?? 0,
        yourShare: eventMoney?.yourShare ?? 0,
        // Confirmed, or held until the minimum is reached (@shared/organiserMoney).
        state: eventMoney?.state ?? 'confirmed',
        bookings: eventMoney?.bookings ?? 0,
        people: eventMoney?.people ?? 0,
        testBookings: eventMoney?.testBookings ?? 0,
      },
      refunds: {
        count: refunded.length,
        amount: Math.round(refunded.reduce((sum, order) => sum + order.amount, 0) * 100) / 100,
      },
      venue: venue || event.manualVenueName ? {
        name: venue?.name || event.manualVenueName || null,
        city: venue?.city || event.city || null,
        agreed: contract?.status === 'accepted',
        address: venue?.location || event.manualVenueAddress || null,
        status: contract ? (VENUE_STATUS[String(contract.status)] || String(contract.status)) : (event.venueType === 'manual' ? 'Invited by email' : null),
        deal: contract ? describeVenueDealTerms(contract.model, contract.terms) : null,
      } : null,
      payout: event.status === 'cancelled'
        ? { stage: 'cancelled', date: null, label: 'Cancelled, nothing is paid out' }
        : eventPayoutStage({
          eventEnd: event.endDate ?? event.startDate,
          requireMinimumParticipants: event.requireMinimumParticipants,
          mvgStatus: event.mvgStatus,
          payoutStatus: payout?.status,
          scheduledFor: payout?.scheduledFor,
          processedAt: payout?.processedAt,
        }),
    };
  }

  // "Message everyone" on the Orders screen (66.35, board D2): an update on the
  // event, a notice in each booked person's bell and a mail. Only the event's
  // organiser (or admin), only people whose booking still stands.
  app.post('/api/creator/experiences/:experienceId/message-everyone', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const event: any = await storage.getExperience(req.params.experienceId);
      if (!event) return res.status(404).json({ message: 'Event not found' });
      if (event.creatorId !== userId && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: 'Access denied' });
      }
      const message = String(req.body?.message || '').trim().slice(0, 2000);
      if (!message) return res.status(400).json({ message: 'Write a message first.' });
      const rows = await storage.getBookingsByExperience(event.id);
      const recipientIds = Array.from(new Set(rows
        .filter((row: any) => !row.cancelledAt && ['pending', 'deposit_authorized', 'deposit_paid', 'confirmed', 'fully_paid'].includes(String(row.status)))
        .map((row: any) => row.userId)
        .filter(Boolean))) as string[];
      const organiser: any = await storage.getUser(event.creatorId);
      const organiserName = [organiser?.firstName, organiser?.lastName].filter(Boolean).join(' ') || 'The organiser';
      const announcement: any = await storage.createAnnouncement({
        experienceId: event.id,
        creatorId: event.creatorId,
        title: `Message from ${organiserName}`,
        content: message,
      } as any);
      const link = `/experience/${event.slug || event.id}`;
      let mailed = 0;
      for (const id of recipientIds) {
        const person: any = await storage.getUser(id);
        await storage.addUserNotice({
          userId: id,
          noticeKey: `organiser-message:${announcement?.id || Date.now()}:${id}`,
          kind: 'organiser_message',
          title: `${event.title}: message from ${organiserName}`,
          body: message,
          link,
          experienceId: event.id,
        }).catch(() => undefined);
        if (person?.email) {
          await notificationService.sendVenueDealUpdateEmail({
            to: person.email,
            recipientName: person.firstName,
            subject: `${event.title}: a message from ${organiserName}`,
            intro: message,
            rows: [{ label: 'Event', value: event.title }, { label: 'When', value: formatEventWhen(event, { weekday: true, year: true }) || '' }],
            cta: { label: 'View the event', path: link },
            eventKey: `organiser-message:${announcement?.id || Date.now()}:${id}`,
            growthFooterContext: 'none',
          }).then(() => { mailed++; }).catch(() => undefined);
        }
      }
      res.json({ sent: recipientIds.length, mailed, message: `Sent to ${recipientIds.length} ${recipientIds.length === 1 ? 'person' : 'people'}.` });
    } catch (err: any) {
      console.error('Error messaging attendees:', err);
      res.status(500).json({ message: 'Failed to send the message' });
    }
  });

  async function venueOwnsEvent(userId: string, event: any): Promise<boolean> {
    if (!event?.linkedVenueId) return false;
    const userVenues = await storage.getVenuesByCreator(userId);
    return userVenues.some((venue: any) => venue.id === event.linkedVenueId);
  }

  app.get('/api/venue/events/:experienceId/orders', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const event = await storage.getExperience(req.params.experienceId);
      if (!event) return res.status(404).json({ message: 'Event not found' });
      if (!(await venueOwnsEvent(userId, event)) && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: 'Access denied' });
      }
      res.json(await loadEventOrders(event, 'venue'));
    } catch (err: any) {
      console.error('Error loading venue order sheet:', err);
      res.status(500).json({ message: 'Failed to load the order sheet' });
    }
  });

  app.get('/api/creator/experiences/:experienceId/orders', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const event = await storage.getExperience(req.params.experienceId);
      if (!event) return res.status(404).json({ message: 'Event not found' });
      if (event.creatorId !== userId && !(await checkIsAdmin(req))) {
        return res.status(403).json({ message: 'Access denied' });
      }
      res.json(await loadOrganiserOrders(event));
    } catch (err: any) {
      console.error('Error loading organiser orders:', err);
      res.status(500).json({ message: 'Failed to load orders' });
    }
  });

  // "As partner" (Tim, 66.35, 66.22h, 66.23e): the bookings this account
  // brought in through its own link (first link wins), per event, with its
  // commission and when that is paid. Any account; only its own bookings.
  app.get('/api/partner/orders', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const rows = await storage.getPromoterBookings(userId);
      if (!rows.length) return res.json({ events: [], totals: { orders: 0, coming: 0, secured: 0, paid: 0 } });
      const userIds = Array.from(new Set(rows.map((row: any) => row.userId).filter(Boolean)));
      const users = await Promise.all(userIds.map((id: any) => storage.getUser(id)));
      const people = new Map(users.filter(Boolean).map((user: any) => [user.id, user]));
      const grouped = buildPartnerOrders(rows as any, people as any);
      const events: any[] = [];
      for (const group of grouped) {
        const event: any = await storage.getExperience(group.experienceId);
        if (!event) continue;
        const due = payoutDueAt(event);
        const phase = event.status === 'cancelled' ? 'cancelled' : eventPhase(event);
        events.push({
          ...group,
          event: {
            id: event.id,
            slug: event.slug,
            title: event.title,
            when: formatEventWhen(event, { weekday: true, year: true }),
            city: event.city || null,
            phase,
          },
          // Commission is paid with the event's payout, 24 hours after it ends.
          payoutLabel: phase === 'cancelled'
            ? 'Event cancelled, no commission is due'
            : group.totals.coming + group.totals.secured > 0 && due
              ? `Paid with the event payout, ${formatInZone(due, eventTimeZone(event), { weekday: true, time: true })}`
              : null,
        });
      }
      const rank = (entry: any) => (entry.event.phase === 'cancelled' ? 2 : entry.event.phase === 'ended' ? 1 : 0);
      events.sort((a: any, b: any) => rank(a) - rank(b));
      const sum = (key: 'coming' | 'secured' | 'paid') => Math.round(events.reduce((total, entry: any) => total + entry.totals[key], 0) * 100) / 100;
      res.json({
        events,
        totals: { orders: events.reduce((total, entry: any) => total + entry.totals.orders, 0), coming: sum('coming'), secured: sum('secured'), paid: sum('paid') },
      });
    } catch (err: any) {
      console.error('Error loading partner orders:', err);
      res.status(500).json({ message: 'Failed to load your partner orders' });
    }
  });

  app.post('/api/venue/orders/:bookingId/handed-out', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const booking = await storage.getBooking(req.params.bookingId);
      if (!booking) return res.status(404).json({ message: 'Order not found' });
      const event = await storage.getExperience(booking.experienceId);
      const allowed = (await venueOwnsEvent(userId, event)) || event?.creatorId === userId || (await checkIsAdmin(req));
      if (!allowed) return res.status(403).json({ message: 'Access denied' });
      const updated = await storage.setBookingAddonHandedOut(booking.id, userId, req.body?.handedOut !== false);
      res.json({ bookingId: booking.id, handedOutAt: updated?.addonRedeemedAt ?? null });
    } catch (err: any) {
      console.error('Error ticking add-on handed out:', err);
      res.status(500).json({ message: 'Failed to update the order' });
    }
  });

  // ─── The venue deal as a contract (Tim 57, board D3) ─────────────────────
  // For the organiser, the venue's owner and admin. The venue never sees the
  // platform fee or the organiser's add-on margin.
  async function loadVenueAgreement(req: any, experienceId: string) {
    const userId = req.user.claims.sub;
    const event: any = await storage.getExperience(experienceId);
    if (!event) return { status: 404 as const };
    const contract: any = await storage.getVenueContractByExperience(experienceId);
    if (!contract) return { status: 404 as const };
    const isAdmin = await checkIsAdmin(req);
    const isOrganiser = event.creatorId === userId;
    const venue: any = await storage.getVenue(contract.venueId);
    const isVenue = !!venue && venue.createdBy === userId;
    if (!isOrganiser && !isVenue && !isAdmin) return { status: 403 as const };
    const viewer: 'venue' | 'organiser' | 'admin' = isOrganiser ? 'organiser' : isVenue ? 'venue' : 'admin';
    const organiser: any = await storage.getUser(event.creatorId);
    const card = await describeDealForCards(event, contract);
    const agreement = buildVenueAgreement({
      contract,
      event: {
        title: event.title,
        when: formatEventWhen(event, { weekday: true, year: true }),
        capacity: Number(event.maxParticipants) || null,
        price: Number(event.price) || 0,
        minimumGroup: card.minimumGroup,
        barterTerms: event.venueBarterTerms,
      },
      organiser: {
        // Community or brand name first, then the person (Tim, 27 Nov, point 6).
        name: organiserDisplayName(organiser, await loadOrganiserProfile(storage, event.creatorId)),
      },
      venue: { name: venue?.name || 'The venue', address: venue?.location || null },
      addons: card.dealAddons,
      history: card.history,
      viewer,
      platformFeePct: viewer === 'venue' ? null : eventFeeRates(event).ticketPlatformFeePct,
    });
    return {
      status: 200 as const,
      body: {
        viewer,
        event: { id: event.id, slug: event.slug, title: event.title },
        contractStatus: contract.status,
        agreement,
        history: card.history,
      },
    };
  }

  app.get('/api/deals/venue/:experienceId', isAuthenticated, async (req: any, res) => {
    try {
      const result = await loadVenueAgreement(req, req.params.experienceId);
      if (result.status !== 200) {
        return res.status(result.status).json({ message: result.status === 404 ? 'No venue deal for this event' : 'Access denied' });
      }
      res.json(result.body);
    } catch (err: any) {
      console.error('Error loading venue agreement:', err);
      res.status(500).json({ message: 'Failed to load the agreement' });
    }
  });

  app.get('/api/deals/venue/:experienceId/agreement.pdf', isAuthenticated, async (req: any, res) => {
    try {
      const result = await loadVenueAgreement(req, req.params.experienceId);
      if (result.status !== 200) {
        return res.status(result.status).json({ message: result.status === 404 ? 'No venue deal for this event' : 'Access denied' });
      }
      const { agreement } = result.body;
      const lines = agreementLines(agreement).map((text, index) => ({
        text,
        bold: index === 0 || /^\d\. /.test(text) || /^(Organiser|Venue): /.test(text),
        size: index === 0 ? 15 : undefined,
      }));
      const pdf = renderTextPdf(lines);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="agreement-${agreement.number}.pdf"`);
      res.send(pdf);
    } catch (err: any) {
      console.error('Error rendering agreement PDF:', err);
      res.status(500).json({ message: 'Failed to create the PDF' });
    }
  });

  app.get('/api/venue/analytics', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const userVenues = await storage.getVenuesByCreator(userId);
      if (!userVenues.length) {
        return res.json({
          totalRevenue: 0,
          monthlyRevenue: 0,
          lastMonthRevenue: 0,
          totalBookings: 0,
          occupancyRate: 0,
          averageBookingValue: 0,
          repeatBookings: 0,
        });
      }

      // The venue's own money, not the event's ticket sales (66.19b, 63.2):
      // its ticket share, add-on price and per-ticket fee, on paid bookings only
      // (cancelled and refunded ones are out), with the same arithmetic as the
      // organiser's dashboard and the payout. Always euro.
      const venueIds = userVenues.map((venue: any) => venue.id);
      const [bookings, events] = await Promise.all([
        storage.getBookingsByVenueIds(venueIds),
        storage.getExperiencesByVenueIds(venueIds),
      ]);
      const eventsById = new Map(events.map((event: any) => [event.id, event]));
      const withEvent = bookings
        .filter((booking: any) => eventsById.has(booking.experienceId))
        .map((booking: any) => ({ ...booking, experience: eventsById.get(booking.experienceId) }));
      const [settings] = await db.select().from(platformSettings).limit(1);
      const defaultPlatformFeePct = parseFloat(settings?.platformFeePercentage?.toString() ?? String(FIXED_PLATFORM_FEE_PCT));
      const venueShare = (rows: any[]) => summarizeCreatorEarnings(rows, { defaultPlatformFeePct }).summary;

      const now = new Date();
      const inMonth = (booking: any, monthsBack: number) => {
        const date = new Date(booking.createdAt || booking.bookingDate || 0);
        const target = new Date(now.getFullYear(), now.getMonth() - monthsBack, 1);
        return date.getMonth() === target.getMonth() && date.getFullYear() === target.getFullYear();
      };
      const all = venueShare(withEvent);
      const thisMonth = venueShare(withEvent.filter((booking: any) => inMonth(booking, 0)));
      const lastMonth = venueShare(withEvent.filter((booking: any) => inMonth(booking, 1)));

      // Occupancy over events that have taken place: places filled of places offered.
      const paidStatuses = new Set(["confirmed", "fully_paid", "deposit_paid"]);
      let filled = 0;
      let offered = 0;
      for (const event of events as any[]) {
        const capacity = Number(event.maxParticipants || event.capacity || 0);
        if (event.status === "cancelled" || capacity <= 0) continue;
        offered += capacity;
        filled += sumBookingTicketQuantity(withEvent.filter((booking: any) =>
          booking.experienceId === event.id && paidStatuses.has(String(booking.status)) && !booking.cancelledAt));
      }

      res.json({
        currency: "eur",
        totalRevenue: all.totalSpaceShare,
        monthlyRevenue: thisMonth.totalSpaceShare,
        lastMonthRevenue: lastMonth.totalSpaceShare,
        totalBookings: all.bookingsCount,
        occupancyRate: offered > 0 ? Math.round((filled / offered) * 100) : 0,
        averageBookingValue: all.bookingsCount ? Math.round((all.totalSpaceShare / all.bookingsCount) * 100) / 100 : 0,
        repeatBookings: 0,
      });
    } catch (err: any) {
      console.error('Error fetching venue analytics:', err);
      res.status(500).json({ message: 'Failed to fetch venue analytics' });
    }
  });

  // Venue owner resolved a creator's direct contract proposal → notify the creator.
  const notifyCreatorOfVenueContractResolution = (
    experienceId: string,
    venueName: string | null | undefined,
    action: 'accepted' | 'rejected',
    reason?: string | null,
  ) => {
    (async () => {
      const experience = await storage.getExperience(experienceId);
      if (!experience) return;
      const creator = await storage.getUser(experience.creatorId);
      if (!creator?.email) return;
      await notificationService.sendVenueContractResolvedEmail({
        to: creator.email,
        recipientName: creator.firstName,
        venueName,
        experienceTitle: experience.title,
        experienceSlugOrId: (experience as any).slug || experience.id,
        action,
        reason,
      });
    })().catch((err) => console.error('Venue contract resolution email failed:', err?.message || err));
  };

  // Whether each event's venue has agreed yet (Tim, 59.4): "Waiting for venue"
  // on the event page and the organiser's list. Public, and only the status
  // and the venue's name: no terms.
  app.get('/api/venue-status', async (req: any, res) => {
    try {
      const ids = String(req.query.ids || '').split(',').map((id) => id.trim()).filter(Boolean).slice(0, 100);
      if (!ids.length) return res.json({});
      const rows = await db
        .select({ experienceId: venueContracts.experienceId, status: venueContracts.status, createdAt: venueContracts.createdAt, venueName: venues.name })
        .from(venueContracts)
        .leftJoin(venues, eq(venues.id, venueContracts.venueId))
        .where(inArray(venueContracts.experienceId, ids));
      const latest = new Map<string, any>();
      for (const row of rows) {
        const seen = latest.get(row.experienceId);
        if (!seen || new Date(row.createdAt || 0) > new Date(seen.createdAt || 0)) latest.set(row.experienceId, row);
      }
      const out: Record<string, { status: 'waiting' | 'agreed'; venueName: string | null }> = {};
      for (const [id, row] of Array.from(latest)) {
        if (row.status === 'pending' || row.status === 'countered') out[id] = { status: 'waiting', venueName: row.venueName ?? null };
        else if (row.status === 'accepted') out[id] = { status: 'agreed', venueName: row.venueName ?? null };
      }
      res.json(out);
    } catch (err: any) {
      console.error('Error loading venue status:', err);
      res.status(500).json({ message: 'Failed to load venue status' });
    }
  });

  // In-app notices: the bell in the top bar (points 57-59).
  app.get('/api/notices', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: 'Unauthorized' });
      res.json(await storage.getUserNotices(userId));
    } catch (err: any) {
      console.error('Error loading notices:', err);
      res.status(500).json({ message: 'Failed to load notices' });
    }
  });

  app.post('/api/notices/read', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: 'Unauthorized' });
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String).slice(0, 100) : undefined;
      await storage.markUserNoticesRead(userId, ids);
      res.json({ success: true });
    } catch (err: any) {
      console.error('Error marking notices read:', err);
      res.status(500).json({ message: 'Failed to update notices' });
    }
  });

  app.get('/api/venue/pending-offers', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      // Get all venues owned by this user
      const userVenues = await storage.getVenuesByCreator(userId);
      if (!userVenues.length) return res.json([]);

      const venueIds = userVenues.map((v: any) => v.id);
      // Both sides of an unresolved negotiation belong in the venue inbox:
      // pending = venue action required, countered = creator action required.
      let offers = await storage.getVenueContractsByVenueIds(venueIds, ["pending", "countered"]);

      // Backfill pending contracts for older linked submissions that predate the contract table.
      const linkedPendingExperiences = await storage.getExperiencesByVenueIds(venueIds);
      const missingContractExperiences = linkedPendingExperiences.filter((experience: any) =>
        (experience.status === 'pending_approval' || experience.status === 'pending') &&
        !offers.some((offer: any) => offer.id === experience.id)
      );
      for (const experience of missingContractExperiences) {
        if (!experience.linkedVenueId) continue;
        const contract = await storage.upsertVenueContract(buildVenueContractObject(
          experience,
          experience.id,
          experience.linkedVenueId,
          experience.creatorId
        ));
        offers.push({ ...experience, venue: stripVenuePricing(userVenues.find((v: any) => v.id === experience.linkedVenueId)), contract });
      }
      res.json(await Promise.all(offers.map(async (offer: any) => ({
        ...offer,
        ...(await describeDealForCards(offer, offer.contract)),
      }))));
    } catch (err: any) {
      console.error('Error fetching venue offers:', err);
      res.status(500).json({ message: 'Failed to fetch pending offers' });
    }
  });

  // Accepted venue agreements remain visible after leaving the negotiation inbox.
  app.get('/api/venue/active-deals', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const userVenues = await storage.getVenuesByCreator(userId);
      const venueIds = userVenues.map((venue: any) => venue.id);
      const deals = await storage.getAcceptedVenueDealsForVenueOwner(userId, venueIds);
      res.json(await Promise.all(deals.map(async (deal: any) => ({
        ...deal,
        ...(await describeDealForCards(
          deal.experience,
          deal.source === 'contract' ? { ...deal, venueId: deal.venue?.id, createdAt: deal.createdAt ?? deal.acceptedAt } : null,
        )),
      }))));
    } catch (err: any) {
      console.error('Error fetching active venue deals:', err);
      res.status(500).json({ message: 'Failed to fetch active venue deals' });
    }
  });

  // Accept an offer → experience goes Live (status = 'approved')
  // For venue_sponsored model, creates a Stripe Checkout Session for the sponsorship fee first.
  // The experience goes live only after the venue pays (webhook: payment_intent.succeeded w/ type=venue_sponsorship).
  app.post('/api/venue/offers/:experienceId/accept', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { experienceId } = req.params;

      const experience = await storage.getExperience(experienceId);
      if (!experience) return res.status(404).json({ message: 'Experience not found' });

      // Verify the experience is linked to one of this user's venues
      const userVenues = await storage.getVenuesByCreator(userId);
      const linkedVenue = userVenues.find((v: any) => v.id === experience.linkedVenueId);
      const linkedToMyVenue = !!linkedVenue;
      if (!linkedToMyVenue) return res.status(403).json({ message: 'Access denied' });

      const activationBlock = await resolveMvgActivationBlock(experienceId);
      if (activationBlock) {
        return res.status(409).json({
          message: activationBlock.message,
          status: 'cancelled',
          mvgStatus: 'failed',
        });
      }

      // The venue's imported calendars are the authority on whether it is
      // free. Checked again here because a feed can change between the
      // creator picking dates and the venue accepting.
      const dateConflicts = await findVenueDateConflicts(
        linkedVenue.id,
        experience.startDate as any,
        (experience as any).endDate,
      );
      if (dateConflicts.length > 0) {
        return res.status(409).json({
          message: 'Those dates are no longer free on the venue calendar.',
          conflicts: dateConflicts,
        });
      }

      let contract = await storage.getVenueContractByExperience(experienceId);
      if (!contract) {
        contract = await storage.upsertVenueContract(buildVenueContractObject(
          experience,
          experienceId,
          experience.linkedVenueId,
          experience.creatorId
        ));
      }

      // ── Venue-Sponsored deal: charge the venue before going live ─────────
      const isVenueSponsored = (experience as any).venueCompensationModel === 'venue_sponsored'
        || contract.model === 'venue_sponsored';

      if (isVenueSponsored) {
        const sponsorshipAmount = parseFloat((experience as any).venueFixedFee || contract.terms?.fixedFee || 0);
        const currency = ((experience as any).currency || 'eur').toLowerCase();

        if (sponsorshipAmount <= 0) {
          return res.status(400).json({ message: 'Venue-sponsored deal requires a non-zero fixedFee as the sponsorship amount' });
        }

        if ((contract as any).sponsorshipPaymentStatus === 'paid' || contract.status === 'accepted') {
          return res.json({
            success: true,
            requiresPayment: false,
            contract,
            message: 'Sponsorship payment is already confirmed',
          });
        }

        // Persist the contract with status 'pending_payment' (venue hasn't paid yet)
        const updatedContract = await storage.updateVenueContractSponsorshipStatus(
          contract.id, 'unpaid'
        );

        // Create Stripe Checkout Session — venue owner pays the sponsorship fee
        const baseUrl = `${req.protocol}://${req.get('host')}`;
        const sponsorshipMeta = {
          type: 'venue_sponsorship',
          contractId: contract.id,
          experienceId,
          creatorId: (experience as any).creatorId || '',
          venueId: linkedVenue.id,
          sponsorshipAmountCents: Math.round(sponsorshipAmount * 100).toString(),
        };
        const session = await stripe.checkout.sessions.create({
          payment_method_types: ['card'],
          mode: 'payment',
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency,
                unit_amount: Math.round(sponsorshipAmount * 100),
                product_data: {
                  name: `Venue Sponsorship — ${(experience as any).title || 'Event'}`,
                  description: `Flat sponsorship fee to creator for hosting the event.`,
                },
              },
            },
          ],
          metadata: sponsorshipMeta,
          // Copy metadata to the underlying PaymentIntent so payment_intent.succeeded can also route it
          payment_intent_data: { metadata: sponsorshipMeta },
          success_url: `${baseUrl}/venue-dashboard?sponsorship=success&experience=${experienceId}&session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${baseUrl}/venue-dashboard?sponsorship=cancelled&experience=${experienceId}`,
        });

        return res.json({
          requiresPayment: true,
          checkoutUrl: session.url,
          contract: updatedContract,
          message: 'Complete sponsorship payment to activate the event',
        });
      }

      // ── Standard deal: accept immediately ────────────────────────────────
      const acceptedContract = await storage.acceptVenueContract(experienceId, linkedVenue.id);
      // Hold the dates. The venue's own calendar shows them taken, the export
      // feed carries them out to Airbnb and Google, and the next creator who
      // asks for the same week is turned away.
      await blockVenueDatesForExperience(
        linkedVenue.id,
        experienceId,
        experience.startDate as any,
        (experience as any).endDate,
        experience.title,
      );
      await storage.updateExperience(experienceId, {
        ...getExperienceUpdatesFromAcceptedContract(acceptedContract),
        venueStatus: 'venue_confirmed',
        linkedVenueId: linkedVenue.id,
      } as any);
      // 59.4: an event can already be live, with tickets sold, when its venue
      // accepts. Only an event that was not live gets the "now live" mail.
      const wasLive = ['approved', 'published'].includes(String(experience.status));
      await storage.updateExperienceStatus(experienceId, 'approved');
      if (!wasLive) {
        notifyCreatorEventPublished({
          ...experience,
          linkedVenueId: linkedVenue.id,
          venueStatus: 'venue_confirmed',
          status: 'approved',
        }).catch((error) => {
          console.error("Failed to send event published email:", error);
        });
      }
      // Accepting the deal also signs off any perk that was proposed alongside
      // it. The venue was shown the perk with the money terms, so agreeing to
      // one is agreeing to both — and only now may participants be told of it.
      if ((experience as any).participantReferralVenueBacked === true
        && !(experience as any).participantReferralVenueApprovedAt) {
        await storage.updateExperience(experienceId, {
          participantReferralVenueApprovedAt: new Date(),
        } as any);
      }

      notifyOrganiserOfVenueAnswer(experienceId, 'accepted', { wasLive }).catch((error) =>
        console.error('Venue accepted notice failed:', error?.message || error));
      res.json({ success: true, contract: acceptedContract, message: 'Offer accepted, the deal is agreed' });
    } catch (err: any) {
      console.error('Error accepting venue offer:', err);
      res.status(500).json({ message: 'Failed to accept offer' });
    }
  });

  // ─── External venue invites ───────────────────────────────────────────────
  // "Invite External Venue" sends a private tokenised link. These routes back
  // that link: read the offer, claim the space, or turn the deal down. Before
  // this existed the email dropped the venue on the public event page with no
  // way to respond.

  function summariseVenueInvite(invite: any, experience: any, creator: any) {
    return {
      token: invite.token,
      status: invite.status,
      expiresAt: invite.expiresAt,
      contactName: invite.contactName,
      email: invite.email,
      venue: {
        name: invite.venueName,
        address: invite.venueAddress,
        city: invite.venueCity,
        description: invite.venueDescription,
        capacity: invite.venueCapacity,
        propertyUrl: invite.propertyUrl,
      },
      deal: {
        model: invite.proposedModel,
        value: invite.proposedValue ? Number(invite.proposedValue) : null,
        terms: savedVenueInviteTerms(invite),
        currency: invite.currency || experience?.currency || 'eur',
      },
      experience: experience ? {
        id: experience.id,
        slug: experience.slug,
        title: experience.title,
        shortDescription: experience.shortDescription,
        coverImageUrl: experience.coverImageUrl,
        startDate: experience.startDate,
        endDate: experience.endDate,
        location: experience.location,
        maxParticipants: experience.maxParticipants,
        currency: experience.currency,
        requireMinimumParticipants: experience.requireMinimumParticipants,
        minimumParticipants: experience.mvgMin || experience.minimumParticipants,
        // A share of ticket sales is unreadable without the size of the room
        // and what a ticket costs, so the invite carries both.
        capacity: resolveEventCapacity(experience),
        ticketTypes: summariseTicketTypes((experience as any).ticketSkus, experience.currency),
        // How many people the organiser expects. Under Venue Sponsorship and
        // Upfront Rental this is the only thing the venue has to judge a flat
        // commitment against, so it travels with the offer rather than being
        // something they have to ask for.
        expectedAudienceSize: (experience as any).expectedAudienceSize ?? null,
        // Path B of add-on pricing: the organiser said what they expect people
        // to want and deliberately did not price it. The venue fills in its own
        // price here.
        addonRequests: Array.isArray((experience as any).addonRequests)
          ? (experience as any).addonRequests
          : [],
      } : null,
      // So the venue can look up the organiser's verified track record. The id
      // rather than the numbers: turnout is computed from completed events, and
      // this invite's own event is excluded from it.
      creatorId: experience?.creatorId || invite.creatorId || null,
      creator: creator ? {
        firstName: creator.firstName,
        lastName: creator.lastName,
      } : null,
      claimedVenueId: invite.claimedVenueId,
    };
  }

  // Public: the recipient has not signed in yet when they first open the link.
  app.get('/api/venue-invites/:token', async (req, res) => {
    try {
      const invite = await storage.getVenueInviteByToken(String(req.params.token));
      if (!invite) return res.status(404).json({ message: 'This invitation link is not valid' });

      const expired = invite.expiresAt && new Date(invite.expiresAt).getTime() < Date.now();
      const [experience, creator] = await Promise.all([
        storage.getExperience(invite.experienceId),
        storage.getUser(invite.creatorId),
      ]);

      // A perk the organiser marked as venue-backed spends the venue's product,
      // so the venue has to see it here, alongside the money terms, rather than
      // discovering it when a guest arrives asking for a free coffee.
      const proposedPerk = buildProposedPerkTerms(experience as any);

      res.json({
        ...summariseVenueInvite(invite, experience, creator),
        status: expired && invite.status === 'pending' ? 'expired' : invite.status,
        proposedPerk,
        proposedPerkSummary: formatPerkForVenue(proposedPerk),
        counter: invite.counteredAt ? {
          model: invite.counterModel,
          value: invite.counterValue,
          commitmentFee: invite.counterCommitmentFee,
          message: invite.counterMessage,
          counteredAt: invite.counteredAt,
        } : null,
      });
    } catch (error: any) {
      console.error('Error loading venue invite:', error);
      res.status(500).json({ message: 'Failed to load this invitation' });
    }
  });

  /**
   * Claim the space: creates the venue from the details the creator typed,
   * switches the account to the venue role, links it to the event and writes the
   * proposed contract. Accepting the money terms is the separate, existing
   * /api/venue/offers/:experienceId/accept step, so venue-sponsored deals still
   * go through the same Stripe checkout as every other offer.
   */
  app.post('/api/venue-invites/:token/claim', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const invite = await storage.getVenueInviteByToken(String(req.params.token));
      if (!invite) return res.status(404).json({ message: 'This invitation link is not valid' });

      if (invite.expiresAt && new Date(invite.expiresAt).getTime() < Date.now()) {
        return res.status(410).json({ message: 'This invitation has expired. Ask the organiser to resend it.' });
      }
      if (invite.status === 'declined') {
        return res.status(409).json({ message: 'This invitation was already declined' });
      }
      if (invite.claimedByUserId && invite.claimedByUserId !== userId) {
        return res.status(403).json({ message: 'This invitation has already been claimed by another account' });
      }

      const experience = await storage.getExperience(invite.experienceId);
      if (!experience) return res.status(404).json({ message: 'This event no longer exists' });

      // Re-claiming is idempotent — the venue may reopen the link mid-flow.
      let venueId = invite.claimedVenueId || undefined;

      if (!venueId && req.body?.venueId) {
        // The recipient already runs a space on the platform and picked it.
        const ownedVenues = await storage.getVenuesByCreator(userId);
        const chosen = ownedVenues.find((venue: any) => venue.id === req.body.venueId);
        if (!chosen) return res.status(403).json({ message: 'That venue does not belong to your account' });
        venueId = chosen.id;
      }

      if (!venueId) {
        const venueName = (invite.venueName || '').trim() || 'My venue';
        const city = (invite.venueCity || '').trim();
        let baseSlug = generateVenueSlug(venueName, city);
        let slug = baseSlug;
        let counter = 1;
        while (await storage.getVenueBySlug(slug)) {
          slug = `${baseSlug}-${counter}`;
          counter += 1;
        }

        const created = await storage.createVenue({
          name: venueName,
          city,
          description: invite.venueDescription || '',
          location: invite.venueAddress || '',
          capacity: invite.venueCapacity ?? 0,
          website: invite.propertyUrl || null,
          contactEmail: invite.email,
          contactPerson: invite.contactName || null,
          currency: (invite.currency || experience.currency || 'eur').toLowerCase(),
          venueType: isSingleDayExperience({
            experienceType: experience.experienceType,
            startDate: experience.startDate,
            endDate: experience.endDate,
          }) ? 'daytime' : 'multi_day',
          slug,
          status: 'draft',
          approved: false,
          createdBy: userId,
        } as any);
        venueId = created.id;
      }

      // The account now runs a space — give it the venue dashboard.
      const account = await storage.getUser(userId);
      if (account && account.role !== 'venue_provider' && account.role !== 'admin') {
        await storage.updateUserRole(userId, 'venue_provider' as any);
      }

      // Link the event to this venue and record the deal the creator proposed.
      await storage.updateExperience(invite.experienceId, {
        linkedVenueId: venueId,
        venueStatus: 'venue_pending',
      } as any);

      const requested = buildRequestedVenueContractObject({ ...experience, venueTargetDeal: invite.proposedModel, venueTargetDealValue: invite.proposedValue });
      requested.terms = { ...requested.terms, ...savedVenueInviteTerms(invite) };
      const existingContract = await storage.getVenueContractByExperience(invite.experienceId);
      if (!existingContract) {
        await storage.upsertVenueContract({
          experienceId: invite.experienceId,
          venueId,
          creatorId: invite.creatorId,
          model: requested.model,
          status: 'pending',
          terms: requested.terms,
          risk: requested.risk,
        } as any);
      }

      const claimed = await storage.updateVenueInvite(invite.id, {
        status: 'claimed',
        claimedByUserId: userId,
        claimedVenueId: venueId,
        claimedAt: invite.claimedAt ?? new Date(),
      });

      res.json({
        success: true,
        venueId,
        experienceId: invite.experienceId,
        invite: summariseVenueInvite(claimed, experience, null),
        message: 'Space claimed — review the offer to confirm the deal',
      });
    } catch (error: any) {
      console.error('Error claiming venue invite:', error);
      res.status(500).json({ message: 'Failed to claim this venue', detail: error?.message });
    }
  });

  /**
   * Counter an invitation instead of walking away from it.
   *
   * Declining used to be the only way to say "not on those terms". The venue
   * had to decline, make an account separately, and then wait for the organiser
   * to build a fresh proposal from scratch — three steps and two dead ends for
   * what is one sentence of negotiation. A counter keeps it to a single thread,
   * and the invitation stays live while the organiser considers it.
   */
  app.post('/api/venue-invites/:token/counter', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const invite = await storage.getVenueInviteByToken(String(req.params.token));
      if (!invite) return res.status(404).json({ message: 'This invitation link is not valid' });
      if (invite.claimedByUserId && invite.claimedByUserId !== userId) {
        return res.status(403).json({ message: 'This invitation belongs to another account' });
      }
      if (!['pending', 'claimed', 'countered'].includes(String(invite.status))) {
        return res.status(409).json({ message: 'This invitation has already been answered' });
      }

      const { model, value, commitmentFee, message } = req.body || {};
      const experience = await storage.getExperience(invite.experienceId);
      if (!experience) return res.status(404).json({ message: 'Experience not found' });

      if (!isVenueDealModel(model)) {
        return res.status(400).json({ message: 'Unsupported venue deal model' });
      }
      const allowUntracked = (experience as any).manualDealUnlocked === true;
      if (!canSelectVenueDeal(model, allowUntracked)) {
        return res.status(400).json({
          message: isUntrackedVenueDeal(model)
            ? UNTRACKED_DEAL_LOCKED_MESSAGE
            : 'This venue deal model is currently unavailable',
        });
      }

      const selectionError = getVenueDealSelectionError(model, value, allowUntracked);
      if (selectionError) return res.status(400).json({ message: selectionError });

      const countered = await storage.updateVenueInvite(invite.id, {
        status: 'countered',
        counterModel: model,
        counterValue: String(Number(value) || 0),
        counterCommitmentFee: commitmentFee != null ? String(Number(commitmentFee) || 0) : null,
        counterMessage: typeof message === 'string' ? message.slice(0, 1000) : null,
        counteredAt: new Date(),
        // Countering identifies the venue, so the organiser can see who answered
        // without the venue having to claim the space first.
        claimedByUserId: userId,
        respondedAt: new Date(),
      });

      // The same email a venue's counter sends on the contract path: it is the
      // creator's move now, and the invite is still live while they consider it.
      (async () => {
        const creator = await storage.getUser(experience.creatorId);
        if (!creator?.email) return;
        const termsKey = getVenueDealTermsKey(model);
        await notificationService.sendVenueBidReceivedEmail({
          to: creator.email,
          recipientName: creator.firstName,
          venueName: invite.venueName || 'The invited venue',
          experienceTitle: experience.title,
          experienceSlugOrId: (experience as any).slug || experience.id,
          model,
          terms: {
            ...(termsKey ? { [termsKey]: Number(value) || 0 } : {}),
            ...(commitmentFee != null ? { commitmentFee: Number(commitmentFee) || 0 } : {}),
            currency: experience.currency || 'eur',
          },
          currency: experience.currency,
          message: typeof message === 'string' ? message.slice(0, 1000) : null,
        });
      })().catch((err) =>
        console.error('Venue counter email failed:', err?.message || err));

      res.json({
        success: true,
        invite: {
          status: countered.status,
          counterModel: countered.counterModel,
          counterValue: countered.counterValue,
          counterCommitmentFee: countered.counterCommitmentFee,
        },
        message: 'Your counter-offer has been sent to the organiser',
      });
    } catch (error: any) {
      console.error('Error countering venue invite:', error);
      res.status(500).json({ message: 'Failed to send your counter-offer' });
    }
  });

  /**
   * The venue's own prices for the add-ons the organiser asked about.
   *
   * Path B of venue add-on pricing. The organiser stated expected demand and
   * no price — because they do not run this business and cannot know what a
   * coffee costs at its counter — and this is where the venue answers with the
   * real number, plus any group rate they want to offer.
   *
   * Deliberately separate from accepting the deal, and available on a countered
   * or still-pending invite: pricing the extras is part of working out whether
   * the deal is worth taking, not something that happens after saying yes. The
   * organiser sees the prices land and can adjust their own margin before
   * anything is agreed.
   */
  /**
   * Tell the organiser the venue has priced the extras.
   *
   * The organiser is blocked until this lands — they cannot set a margin on a
   * price that does not exist yet — so silence here reads as the venue having
   * ignored the request.
   */
  async function notifyCreatorOfVenueAddonPrices(
    invite: any,
    experience: any,
    requests: any[],
  ): Promise<void> {
    const creator = await storage.getUser(experience.creatorId);
    if (!creator?.email) return;

    const currency = String(experience.currency || 'eur').toUpperCase();
    const lines = requests
      .filter((request: any) => Number(request?.venuePrice) > 0)
      .map((request: any) => {
        const rate = `${currency} ${Number(request.venuePrice).toFixed(2)}`;
        const group = request.groupDiscountNote ? ` (${request.groupDiscountNote})` : '';
        return `${request.name}: ${rate}${group}`;
      });
    if (lines.length === 0) return;

    await notificationService.sendVenueAddonPricesEmail({
      to: creator.email,
      recipientName: creator.firstName,
      venueName: invite.venueName || 'The venue',
      experienceTitle: experience.title,
      experienceSlugOrId: (experience as any).slug || experience.id,
      lines,
    });
  }

  app.post('/api/venue-invites/:token/addon-prices', isAuthenticated, async (req: any, res) => {
    try {
      const invite = await storage.getVenueInviteByToken(String(req.params.token));
      if (!invite) return res.status(404).json({ message: 'This invitation link is not valid' });
      if (invite.status === 'declined' || invite.status === 'expired') {
        return res.status(409).json({ message: 'This invitation is no longer open' });
      }

      const experience = await storage.getExperience(invite.experienceId);
      if (!experience) return res.status(404).json({ message: 'Event not found' });

      const existing = Array.isArray((experience as any).addonRequests)
        ? (experience as any).addonRequests
        : [];
      if (existing.length === 0) {
        return res.status(409).json({ message: 'This event is not asking about any add-ons' });
      }

      // Only the price fields are writable here. The name and the expected
      // demand are the organiser's side of the conversation, and a venue
      // rewriting "coffee" into something else would change what was asked.
      const submitted: any[] = Array.isArray(req.body?.prices) ? req.body.prices : [];
      const byId = new Map<string, any>(
        submitted.map((entry: any) => [String(entry?.id ?? ''), entry] as [string, any]),
      );

      const updated = existing.map((request: any) => {
        const entry = byId.get(String(request?.id ?? ''));
        if (!entry) return request;

        const price = Number(entry.venuePrice);
        const hasPrice = Number.isFinite(price) && price > 0;
        return {
          ...request,
          venuePrice: hasPrice ? Math.round(price * 100) / 100 : undefined,
          groupDiscountNote: String(entry.groupDiscountNote ?? '').trim() || undefined,
          filledByVenueAt: hasPrice ? new Date().toISOString() : request.filledByVenueAt,
        };
      });

      await storage.updateExperience(invite.experienceId, { addonRequests: updated } as any);

      await notifyCreatorOfVenueAddonPrices(invite, experience, updated).catch((error) => {
        // The prices are saved either way; a failed notification must not read
        // to the venue as a failed submission.
        console.error('Could not notify creator of venue add-on prices:', error);
      });

      res.json({ addonRequests: updated });
    } catch (error: any) {
      console.error('Error saving venue add-on prices:', error);
      res.status(500).json({ message: 'Failed to save your prices' });
    }
  });

  app.post('/api/venue-invites/:token/decline', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const invite = await storage.getVenueInviteByToken(String(req.params.token));
      if (!invite) return res.status(404).json({ message: 'This invitation link is not valid' });
      if (invite.claimedByUserId && invite.claimedByUserId !== userId) {
        return res.status(403).json({ message: 'This invitation belongs to another account' });
      }

      const declined = await storage.updateVenueInvite(invite.id, {
        status: 'declined',
        declineReason: typeof req.body?.reason === 'string' ? req.body.reason.slice(0, 500) : null,
        claimedByUserId: userId,
        respondedAt: new Date(),
      });

      notifyCreatorOfVenueContractResolution(
        invite.experienceId,
        invite.venueName || 'The invited venue',
        'rejected',
        declined.declineReason,
      );

      res.json({ success: true, invite: { status: declined.status }, message: 'The organiser has been told' });
    } catch (error: any) {
      console.error('Error declining venue invite:', error);
      res.status(500).json({ message: 'Failed to decline this invitation' });
    }
  });

  // ─── External partner (promoter) invites ────────────────────────────────
  // The B2B promotion invite email links here. The deal row already exists
  // (promotion_deals, source external_direct, partnerEmail set); these routes
  // let the invited brand read the offer, claim it after signing up, and then
  // answer it through the existing /api/promoter/offers endpoints.

  app.get('/api/partner-invites/:token', async (req, res) => {
    try {
      const deal = await storage.getPromotionDealByInviteToken(String(req.params.token));
      if (!deal) return res.status(404).json({ message: 'This invitation link is not valid' });

      const [experience, creator] = await Promise.all([
        storage.getExperience(deal.experienceId),
        storage.getUser(deal.creatorId),
      ]);

      res.json({
        status: deal.status,
        pendingActionBy: deal.pendingActionBy,
        dealType: deal.dealType,
        terms: deal.terms || {},
        partnerName: deal.partnerName,
        email: deal.partnerEmail,
        claimed: !!deal.partnerId,
        dealSummary: formatPromotionDealSummary(deal.dealType, deal.terms, (experience as any)?.currency),
        experience: experience ? {
          id: experience.id,
          slug: experience.slug,
          title: experience.title,
          shortDescription: experience.shortDescription,
          coverImageUrl: experience.coverImageUrl,
          startDate: experience.startDate,
          endDate: experience.endDate,
          location: experience.location,
          currency: experience.currency,
          // A promoter on commission is being asked to sell these tickets —
          // the prices and the room size are what make the offer judgeable.
          capacity: resolveEventCapacity(experience),
          ticketTypes: summariseTicketTypes((experience as any).ticketSkus, experience.currency),
        } : null,
        creator: creator ? { firstName: creator.firstName, lastName: creator.lastName } : null,
      });
    } catch (error: any) {
      console.error('Error loading partner invite:', error);
      res.status(500).json({ message: 'Failed to load this invitation' });
    }
  });

  app.post('/api/partner-invites/:token/claim', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const deal = await storage.getPromotionDealByInviteToken(String(req.params.token));
      if (!deal) return res.status(404).json({ message: 'This invitation link is not valid' });
      if (deal.partnerId && deal.partnerId !== userId) {
        return res.status(403).json({ message: 'This invitation has already been claimed by another account' });
      }

      const claimed = deal.partnerId === userId
        ? deal
        : await storage.claimPromotionDealInvite(String(req.params.token), userId);
      if (!claimed) return res.status(409).json({ message: 'This invitation could not be claimed' });

      // Partners share referral links — make sure the account has a code ready.
      await storage.ensureUserReferralCode(userId).catch(() => {});

      res.json({
        success: true,
        dealId: claimed.id,
        message: 'Offer linked to your account — accept or decline below',
      });
    } catch (error: any) {
      console.error('Error claiming partner invite:', error);
      res.status(500).json({ message: 'Failed to claim this invitation', detail: error?.message });
    }
  });

  // Stripe redirects here after a successful Venue Sponsorship checkout. This
  // closes the UI loop immediately even when webhook delivery is delayed.
  app.post('/api/venue/sponsorship/confirm', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const sessionId = String(req.body?.sessionId || '');
      if (!sessionId.startsWith('cs_')) {
        return res.status(400).json({ message: 'A valid Stripe Checkout session is required' });
      }

      const session = await stripe.checkout.sessions.retrieve(sessionId);
      if (session.metadata?.type !== 'venue_sponsorship' || session.payment_status !== 'paid') {
        return res.status(409).json({ message: 'Sponsorship payment is not complete' });
      }

      const venueId = session.metadata?.venueId;
      const userVenues = await storage.getVenuesByCreator(userId);
      if (!venueId || !userVenues.some((venue: any) => venue.id === venueId)) {
        return res.status(403).json({ message: 'This sponsorship payment does not belong to your venue' });
      }

      await finalizeVenueSponsorshipSession(session);
      const contract = session.metadata?.contractId
        ? await storage.getVenueContractById(session.metadata.contractId)
        : undefined;
      const paidVenue = userVenues.find((venue: any) => venue.id === venueId);
      if (session.metadata?.experienceId) {
        notifyOrganiserOfVenueAnswer(session.metadata.experienceId, 'accepted', { wasLive: false }).catch((error) =>
          console.error('Venue sponsorship notice failed:', error?.message || error));
      }
      res.json({ success: true, contract, message: 'Sponsorship paid and deal confirmed' });
    } catch (err: any) {
      console.error('Error confirming venue sponsorship:', err);
      res.status(500).json({ message: 'Failed to confirm sponsorship payment' });
    }
  });

  // Reject an offer → experience sent back to draft
  app.post('/api/venue/offers/:experienceId/reject', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { experienceId } = req.params;
      const { reason } = req.body;

      const experience = await storage.getExperience(experienceId);
      if (!experience) return res.status(404).json({ message: 'Experience not found' });

      const userVenues = await storage.getVenuesByCreator(userId);
      const linkedVenue = userVenues.find((v: any) => v.id === experience.linkedVenueId);
      const linkedToMyVenue = !!linkedVenue;
      if (!linkedToMyVenue) return res.status(403).json({ message: 'Access denied' });

      let contract = await storage.getVenueContractByExperience(experienceId);
      if (!contract) {
        contract = await storage.upsertVenueContract(buildVenueContractObject(
          experience,
          experienceId,
          experience.linkedVenueId,
          experience.creatorId
        ));
      }

      const declinedContract = await storage.declineVenueContract(experienceId, linkedVenue.id, reason);
      await releaseVenueDatesForExperience(experienceId);
      await returnEventAfterVenueDecline(experienceId);
      notifyOrganiserOfVenueAnswer(experienceId, 'declined', { reason }).catch((error) =>
        console.error('Venue declined notice failed:', error?.message || error));
      res.json({ success: true, contract: declinedContract, message: 'Offer rejected — experience returned to creator' });
    } catch (err: any) {
      console.error('Error rejecting venue offer:', err);
      res.status(500).json({ message: 'Failed to reject offer' });
    }
  });

  // Venue Ledger — real sales totals broken down by the accepted split
  // A venue can negotiate a direct creator invitation instead of accepting or rejecting it.
  // Direct counters bypass marketplace admin review because the creator selected this venue.
  app.post('/api/venue/offers/:experienceId/counter', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { experienceId } = req.params;
      const { model, terms, message } = req.body || {};

      if (!isVenueDealModel(model)) {
        return res.status(400).json({ message: 'Unsupported venue deal model' });
      }

      const experience = await storage.getExperience(experienceId);
      if (!experience) return res.status(404).json({ message: 'Experience not found' });

      // A venue cannot counter into an untracked deal the event was never
      // unlocked for — that would reintroduce the manual agreement from the
      // other side of the handshake.
      if (!canSelectVenueDeal(model, (experience as any).manualDealUnlocked === true)) {
        return res.status(400).json({
          message: isUntrackedVenueDeal(model)
            ? UNTRACKED_DEAL_LOCKED_MESSAGE
            : 'This venue deal model is currently unavailable',
        });
      }

      const userVenues = await storage.getVenuesByCreator(userId);
      const linkedVenue = userVenues.find((venue: any) => venue.id === experience.linkedVenueId);
      if (!linkedVenue) return res.status(403).json({ message: 'Access denied' });

      const contract = await storage.getVenueContractByExperience(experienceId);
      if (!contract || contract.venueId !== linkedVenue.id) {
        return res.status(404).json({ message: 'Venue contract not found' });
      }
      if (contract.status !== 'pending') {
        return res.status(409).json({ message: 'This venue invitation is no longer available to counter' });
      }

      let normalizedTerms;
      try {
        normalizedTerms = normalizeVenueDealTerms(model, terms, (experience as any).currency || 'EUR');
      } catch (error: any) {
        return res.status(400).json({ message: error.message || 'Invalid venue deal terms' });
      }

      const offer = await storage.createVenueOffer({
        experienceId,
        venueId: linkedVenue.id,
        venueOwnerId: userId,
        model,
        terms: normalizedTerms,
        message,
        status: 'pending',
      });
      const counteredContract = await storage.updateVenueContractProposal(
        experienceId,
        linkedVenue.id,
        model,
        normalizedTerms,
        'countered',
      );

      notifyOrganiserOfVenueCounter(experienceId, { id: offer?.id, model, terms: normalizedTerms, message })
        .catch((error) => console.error('Venue counter-offer notice failed:', error?.message || error));

      res.status(201).json({ offer, contract: counteredContract, message: 'Counter offer sent to creator' });
    } catch (err: any) {
      console.error('Error countering venue offer:', err);
      res.status(500).json({ message: 'Failed to submit counter offer' });
    }
  });

  /**
   * What a venue has earned on the platform — and nothing else.
   *
   * This used to report the creator's gross ticket revenue as the venue's
   * "Total Sales". A coffee shop being asked to sponsor an event for 50 could
   * therefore see that the run club had taken 8 in ticket sales, which is not
   * the venue's money and not their business. The creator's takings are gone
   * from this response entirely; a venue sees what it is owed, what it owes,
   * and which event each figure came from.
   *
   * The old "my share" was wrong too: it only ever applied
   * venueRevenuePercentage, so a venue on a per-ticket deduction, a per-head
   * package or a rental agreement was told it had earned nothing.
   */
  app.get('/api/venue/ledger', isAuthenticated, async (req: any, res) => {
    const empty = {
      earned: 0,
      owed: 0,
      currency: 'eur',
      eventsCount: 0,
      attendees: 0,
      mixedCurrencies: false,
      events: [] as any[],
    };
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: 'Unauthorized' });

      const userVenues = await storage.getVenuesByCreator(userId);
      if (!userVenues.length) return res.json(empty);

      const venueIds = userVenues.map((v: any) => v.id);
      // Only agreed deals count. An offer still being negotiated is not income.
      const contracted = await storage.getVenueContractsByVenueIds(venueIds, 'accepted');
      if (!contracted.length) return res.json(empty);

      const events = await Promise.all(contracted.map(async (row: any) => {
        const contract = row.contract;
        const model = contract?.model || row.venueCompensationModel;
        const terms = contract?.terms || {};

        const bookings = await storage.getBookingsByExperience(row.id);
        const active = (bookings || []).filter((booking: any) =>
          isActiveParticipantBooking(booking.status));
        const attendees = sumBookingTicketQuantity(active);

        const addOnRevenue = active.reduce(
          (sum: number, booking: any) => sum + numberOrZero(booking.addonTotal), 0);
        const ticketRevenue = active.reduce(
          (sum: number, booking: any) =>
            sum + Math.max(0, numberOrZero(booking.amount) - numberOrZero(booking.addonTotal)), 0);
        const sharesAddons = model === 'revenue_share' || model === 'commitment_plus_revenue_share';
        // Products priced from this venue's own discount pay it the discounted
        // price whole, under any deal, so they are counted on their own and
        // kept out of the revenue share — the same division the payout makes.
        const venuePricedAddons = active.reduce((sum: { gross: number; venue: number }, booking: any) => {
          const priced = venuePricedAddonCents(booking.addonItems);
          return { gross: sum.gross + priced.gross / 100, venue: sum.venue + priced.venue / 100 };
        }, { gross: 0, venue: 0 });
        const grossRevenue = ticketRevenue
          + (sharesAddons ? Math.max(0, addOnRevenue - venuePricedAddons.gross) : 0);

        // A per-head fee is charged for tickets that were actually sold, never
        // for a free RSVP that happens to be attending.
        const paidAttendees = sumBookingTicketQuantity(
          active.filter((booking: any) =>
            numberOrZero(booking.amount) - numberOrZero(booking.addonTotal) > 0),
        );

        const termsKey = getVenueDealTermsKey(model);
        const value = numberOrZero(
          (termsKey ? terms[termsKey] : undefined)
          ?? readExperienceVenueDealValueFor(row, model),
        );

        const rooms: any[] = Array.isArray(row.rooms) ? row.rooms : [];
        const nights = row.startDate && row.endDate
          ? Math.max(1, Math.round(
              (new Date(row.endDate).getTime() - new Date(row.startDate).getTime()) / 86_400_000))
          : 1;
        const roomNights = rooms.reduce(
          (total: number, room: any) => total + (numberOrZero(room?.quantity) * nights), 0);

        const { earned, owed, offPlatform } = calculateVenueEarnings({
          model,
          value,
          grossRevenue,
          attendees: paidAttendees,
          roomNights,
          secondaryValue: numberOrZero(
            terms.commitmentFee ?? (row as any).venueCommitmentFee,
          ),
        });

        return {
          experienceId: row.id,
          title: row.title,
          startDate: row.startDate,
          currency: (row.currency || terms.currency || 'eur').toLowerCase(),
          model,
          dealSummary: formatVenueDealSummary(model, terms, row.currency || 'eur'),
          attendees,
          paidAttendees,
          earned: Math.round((earned + venuePricedAddons.venue) * 100) / 100,
          owed: Math.round(owed * 100) / 100,
          offPlatform,
          // Gross add-on sales, already included in percentage-deal earnings.
          addOnRevenue: Math.round(addOnRevenue * 100) / 100,
          // Of `earned`, the venue's discounted price for its own products.
          addOnEarned: Math.round(venuePricedAddons.venue * 100) / 100,
          // Sponsorship is only real once it has cleared Stripe.
          settled: model === 'venue_sponsored'
            ? contract?.sponsorshipPaymentStatus === 'paid'
            : true,
        };
      }));

      const currencies = Array.from(new Set(events.map((event) => event.currency)));
      const totals = events.reduce((sum, event) => ({
        earned: sum.earned + event.earned,
        owed: sum.owed + event.owed,
        attendees: sum.attendees + event.attendees,
      }), { earned: 0, owed: 0, attendees: 0 });

      res.json({
        earned: Math.round(totals.earned * 100) / 100,
        owed: Math.round(totals.owed * 100) / 100,
        attendees: totals.attendees,
        eventsCount: events.length,
        currency: currencies[0] || 'eur',
        mixedCurrencies: currencies.length > 1,
        events: events.sort((a, b) =>
          new Date(b.startDate || 0).getTime() - new Date(a.startDate || 0).getTime()),
      });
    } catch (err: any) {
      console.error('Error fetching venue ledger:', err);
      res.status(500).json({ message: 'Failed to fetch ledger' });
    }
  });

  // ── Open Events Feed (Venue Bidding) ──────────────────────────────────────
  // Returns all published experiences actively seeking a venue (venueStatus = "venue_pending").
  // Authenticated venue owners use this to discover creators looking for a space.
  // Optional ?city= query param narrows results by location substring match.
  app.get('/api/venue/open-events', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const city = typeof req.query.city === 'string' ? req.query.city : undefined;
      const seekingEvents = await storage.getOpenVenueEvents(city);
      const userVenues = await storage.getVenuesByCreator(userId);
      const confirmedEvents = userVenues.length
        ? (await storage.getExperiencesByVenueIds(userVenues.map((venue: any) => venue.id)))
          .filter((event: any) => event.status === 'approved' || event.status === 'published')
          // A paid open slot time is a hidden event of the venue's own: not an event to collab on.
          .filter((event: any) => event.hiddenFromPublic !== true)
          .filter((event: any) => !city || String(event.location || '').toLowerCase().includes(city.toLowerCase()))
        : [];
      const events = [
        ...confirmedEvents.map((event: any) => ({ ...event, venueRelationshipStatus: 'confirmed' })),
        ...seekingEvents
          .filter((event: any) => !confirmedEvents.some((confirmed: any) => confirmed.id === event.id))
          .map((event: any) => ({ ...event, venueRelationshipStatus: 'seeking' })),
      ];
      // Return only the fields the venue dashboard needs — avoids leaking pricing internals
      const feed = events.map((e: any) => ({
        id: e.id,
        slug: e.slug,
        title: e.title,
        location: e.location,
        startDate: e.startDate,
        endDate: e.endDate,
        maxParticipants: e.maxParticipants,
        venueOpenSpaceType: e.venueOpenSpaceType,
        venueTargetDeal: e.venueTargetDeal,
        venueTargetDealValue: e.venueTargetDealValue,
        requestedContract: buildRequestedVenueContractObject(e),
        // What the venue would hand out and be paid for, whatever the deal (57).
        dealAddons: venueDealAddons(e.ticketSkus),
        price: e.price,
        currency: e.currency,
        platformPct: FIXED_PLATFORM_FEE_PCT,
        venueRelationshipStatus: e.venueRelationshipStatus,
        linkedVenueId: e.linkedVenueId,
        category: e.category,
        shortDescription: e.shortDescription,
        experienceType: e.experienceType,
        createdAt: e.createdAt,
      }));
      res.json(feed);
    } catch (err: any) {
      console.error('Error fetching open venue events:', err);
      res.status(500).json({ message: 'Failed to fetch open events' });
    }
  });

  // ── Reverse Handshake: Venue → Creator offers ─────────────────────────────

  // Creator resolved an Offer to Host bid → notify the venue owner (fire-and-forget).
  const notifyVenueOwnerOfBidResolution = (offer: any, action: 'accepted' | 'declined') => {
    (async () => {
      const [owner, venue, experience] = await Promise.all([
        storage.getUser(offer.venueOwnerId),
        storage.getVenue(offer.venueId),
        storage.getExperience(offer.experienceId),
      ]);
      if (!owner?.email || !experience) return;
      await notificationService.sendVenueBidResolvedEmail({
        to: owner.email,
        recipientName: owner.firstName,
        venueName: venue?.name,
        experienceTitle: experience.title,
        experienceSlugOrId: (experience as any).slug || experience.id,
        action,
        model: offer.model,
        terms: offer.terms,
        currency: (experience as any).currency,
      });
    })().catch((err) => console.error('Venue bid resolution email failed:', err?.message || err));
    noticeVenueOfOrganiserAnswer(offer, action).catch((err) =>
      console.error('Venue bid resolution notice failed:', err?.message || err));
  };

  // POST /api/venue/open-events/:experienceId/offer
  // Venue owner submits a "Offer to Host" bid with their Commercial Model terms.
  // Stored in venueOffers; creator reviews all bids in their dashboard.
  app.post('/api/venue/open-events/:experienceId/offer', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { experienceId } = req.params;
      const { venueId, model, terms, message } = req.body;

      if (!venueId || !model) {
        return res.status(400).json({ message: 'venueId and model are required' });
      }
      if (!isVenueDealModel(model)) {
        return res.status(400).json({ message: 'Unsupported venue deal model' });
      }

      // Verify the experience is actually open for bids
      const experience = await storage.getExperience(experienceId);
      if (!experience) return res.status(404).json({ message: 'Experience not found' });

      if (!canSelectVenueDeal(model, (experience as any).manualDealUnlocked === true)) {
        return res.status(400).json({
          message: isUntrackedVenueDeal(model)
            ? UNTRACKED_DEAL_LOCKED_MESSAGE
            : 'This venue deal model is currently unavailable',
        });
      }
      if ((experience as any).venueStatus !== 'venue_pending') {
        return res.status(400).json({ message: 'This event is not accepting venue bids' });
      }

      // Verify the venue belongs to this user
      const userVenues = await storage.getVenuesByCreator(userId);
      const ownedVenue = userVenues.find((v: any) => v.id === venueId);
      if (!ownedVenue) return res.status(403).json({ message: 'You do not own that venue' });

      // Venue must be admin-approved before it can submit offers
      if ((ownedVenue as any).status !== 'approved') {
        return res.status(403).json({ message: 'Your venue must be approved by admin before you can submit offers' });
      }

      let normalizedTerms;
      try {
        normalizedTerms = normalizeVenueDealTerms(model, terms, (experience as any).currency || 'EUR');
      } catch (error: any) {
        return res.status(400).json({ message: error.message || 'Invalid venue deal terms' });
      }

      const offer = await storage.createVenueOffer({
        experienceId,
        venueId,
        venueOwnerId: userId,
        model,
        terms: normalizedTerms,
        message,
      });

      // The bid lands in the creator's Venue Offers tab straight away, so the
      // Digital Handshake email goes out now rather than after an admin step.
      (async () => {
        const creator = await storage.getUser((experience as any).creatorId);
        if (!creator?.email) return;
        await notificationService.sendVenueBidReceivedEmail({
          to: creator.email,
          recipientName: creator.firstName,
          venueName: (ownedVenue as any)?.name,
          experienceTitle: (experience as any).title,
          experienceSlugOrId: (experience as any).slug || experienceId,
          model,
          terms: normalizedTerms,
          currency: (experience as any).currency,
          message,
        });
      })().catch((err) => console.error('Venue bid email failed:', err?.message || err));

      // The bid and the room open together, with the venue's own terms already
      // on the table. A creator who wants 18% rather than 20% now has somewhere
      // to say so — and a counter-proposal the app can act on, rather than a
      // decline and a conversation that happens somewhere it cannot see.
      let dealRoomId: string | null = null;
      try {
        const { room } = await ensureDealRoom({
          subjectType: "venue_offer",
          subjectId: offer.id,
          initiatorId: userId,
          counterpartId: (experience as any).creatorId,
          initiatorRole: "venue_provider",
          counterpartRole: "creator",
          title: `${(ownedVenue as any)?.name || 'Venue'} → ${(experience as any).title}`,
          experienceId,
          venueId,
          currentTerms: {
            model,
            value: Number((normalizedTerms as any)?.revenueSharePct
              ?? (normalizedTerms as any)?.fixedFee
              ?? (normalizedTerms as any)?.perHeadAmount
              ?? (normalizedTerms as any)?.perRoomPerNight
              ?? (normalizedTerms as any)?.minimumSpend
              ?? 0) || 0,
            secondaryValue: Number((normalizedTerms as any)?.commitmentFee ?? 0) || undefined,
            currency: (experience as any).currency || 'eur',
            proposedBy: userId,
          },
          openingMessage: message ? String(message) : "We'd like to host this. Terms attached.",
        });
        dealRoomId = room.id;
      } catch (roomError) {
        console.error('Offer submitted, but the deal room did not open:', roomError);
      }
      // After the room, so the notice opens it (Tim, point 91).
      noticeOrganiserOfVenueBid(offer).catch((err) =>
        console.error('Venue bid notice failed:', err?.message || err));

      res.status(201).json({ ...offer, dealRoomId });
    } catch (err: any) {
      console.error('Error creating venue offer:', err);
      res.status(500).json({ message: 'Failed to submit offer' });
    }
  });

  // GET /api/admin/venue-offers — bids still queued from before bids went
  // straight to creators. Empties out as they are released; nothing refills it.
  app.get('/api/admin/venue-offers', isAuthenticated, async (req: any, res) => {
    try {
      const isAdmin = await checkIsAdmin(req);
      if (!isAdmin) return res.status(403).json({ message: 'Admin access required' });
      const { page, pageSize, offset } = paginationFrom(req.query);
      const offerCity = adminCityFrom(req.query);
      const where = offerCity
        ? and(eq((venueOffers as any).status, "admin_review"), sql`lower(${experiences.city}) = lower(${offerCity})`)
        : eq((venueOffers as any).status, "admin_review");
      const [items, totals] = await Promise.all([
        db.select({ offer: venueOffers, venue: venues, experience: experiences }).from(venueOffers).leftJoin(venues, eq(venueOffers.venueId, venues.id)).leftJoin(experiences, eq(venueOffers.experienceId, experiences.id)).where(where).orderBy(desc((venueOffers as any).createdAt)).limit(pageSize).offset(offset),
        db.select({ count: sql<number>`count(*)::int` }).from(venueOffers).leftJoin(experiences, eq(venueOffers.experienceId, experiences.id)).where(where),
      ]);
      const total = Number(totals[0]?.count || 0);
      res.json({ items: items.map((row: any) => ({ ...row, venue: stripVenuePricing(row.venue) })), pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) } });
    } catch (err: any) {
      console.error('Error fetching admin venue offers:', err);
      res.status(500).json({ message: 'Failed to fetch venue offers' });
    }
  });

  /**
   * POST /api/admin/venue-offers/:offerId/approve — release a legacy queued bid.
   *
   * New bids never enter this queue: they go straight to the creator's Venue
   * Offers tab. This only exists to release bids submitted before that change,
   * which would otherwise stay invisible to the creator forever.
   */
  app.post('/api/admin/venue-offers/:offerId/approve', isAuthenticated, async (req: any, res) => {
    try {
      const isAdmin = await checkIsAdmin(req);
      if (!isAdmin) return res.status(403).json({ message: 'Admin access required' });
      const offer = await storage.getVenueOffer(req.params.offerId);
      if (!offer) return res.status(404).json({ message: 'Offer not found' });
      const updated = await storage.approveVenueOffer(req.params.offerId);

      // Bid is now visible to the creator — send the Digital Handshake proposal email.
      (async () => {
        const [experience, venue] = await Promise.all([
          storage.getExperience(offer.experienceId),
          storage.getVenue(offer.venueId),
        ]);
        if (!experience) return;
        const creator = await storage.getUser(experience.creatorId);
        if (!creator?.email) return;
        await notificationService.sendVenueBidReceivedEmail({
          to: creator.email,
          recipientName: creator.firstName,
          venueName: venue?.name,
          experienceTitle: experience.title,
          experienceSlugOrId: (experience as any).slug || experience.id,
          model: offer.model,
          terms: offer.terms,
          currency: (experience as any).currency,
          message: offer.message,
        });
      })().catch((err) => console.error('Venue bid email failed:', err?.message || err));
      noticeOrganiserOfVenueBid(offer).catch((err) =>
        console.error('Venue bid notice failed:', err?.message || err));

      res.json(updated);
    } catch (err: any) {
      console.error('Error approving venue offer:', err);
      res.status(500).json({ message: 'Failed to approve offer' });
    }
  });

  // POST /api/admin/venue-offers/:offerId/reject — admin rejects, declines the offer
  app.post('/api/admin/venue-offers/:offerId/reject', isAuthenticated, async (req: any, res) => {
    try {
      const isAdmin = await checkIsAdmin(req);
      if (!isAdmin) return res.status(403).json({ message: 'Admin access required' });
      const offer = await storage.getVenueOffer(req.params.offerId);
      if (!offer) return res.status(404).json({ message: 'Offer not found' });
      const updated = await storage.rejectVenueOfferByAdmin(req.params.offerId);
      res.json(updated);
    } catch (err: any) {
      console.error('Error rejecting venue offer:', err);
      res.status(500).json({ message: 'Failed to reject offer' });
    }
  });

  // GET /api/creator/venue-offers
  // Creator retrieves all incoming venue bids for their open events.
  app.get('/api/creator/venue-offers', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const offers = await storage.getVenueOffersForCreator(userId);
      res.json(offers);
    } catch (err: any) {
      console.error('Error fetching creator venue offers:', err);
      res.status(500).json({ message: 'Failed to fetch venue offers' });
    }
  });

  // Invitations the creator emailed to off-platform venues and is still
  // waiting on. They carry no accept button — only the venue can move them.
  /**
   * Offers the organiser sent to a venue that is already on Great, still
   * waiting for its answer (Tim, 27 Nov, point 5). An email invite to a venue
   * that is not on Great is a venue_invites row; an offer to a venue on Great
   * is a venue_contracts row, and no organiser screen listed those, so Tim's
   * barter offer was missing under "Invitations you've sent".
   */
  app.get('/api/creator/venue-offers/sent', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: 'Unauthorized' });
      const rows = await db
        .select({
          id: venueContracts.id,
          status: venueContracts.status,
          model: venueContracts.model,
          terms: venueContracts.terms,
          sentAt: venueContracts.createdAt,
          experienceId: experiences.id,
          experienceTitle: experiences.title,
          experienceStatus: experiences.status,
          venueName: venues.name,
          venueEmail: venues.contactEmail,
        })
        .from(venueContracts)
        .innerJoin(experiences, eq(venueContracts.experienceId, experiences.id))
        .innerJoin(venues, eq(venueContracts.venueId, venues.id))
        .where(and(
          eq(experiences.creatorId, userId),
          inArray(venueContracts.status, ['pending', 'countered']),
          ne(experiences.status, 'cancelled'),
          // Only the venue still on the event: a venue removed in the builder
          // leaves its old contract behind, which is no longer an offer.
          eq(experiences.linkedVenueId, venueContracts.venueId),
        ))
        .orderBy(desc(venueContracts.createdAt));
      res.json(rows.map((row) => ({
        ...row,
        deal: describeVenueDealTerms(row.model, row.terms as any),
        waitingOn: row.status === 'countered' ? 'you' : 'venue',
      })));
    } catch (err: any) {
      console.error('Error fetching sent venue offers:', err);
      res.status(500).json({ message: 'Failed to fetch sent venue offers' });
    }
  });

  app.get('/api/creator/venue-invites', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: 'Unauthorized' });
      res.json(await storage.getPendingVenueInvitesForCreator(userId));
    } catch (err: any) {
      console.error('Error fetching creator venue invites:', err);
      res.status(500).json({ message: 'Failed to fetch venue invites' });
    }
  });

  /**
   * Send an outstanding venue invitation again.
   *
   * Invitations get lost — filtered, mistyped, buried. Before this the only
   * remedy was to rebuild and republish the whole event, so the creator's
   * choice was between a broken deal and redoing an hour of work.
   *
   * The invite keeps its token, so a link the venue may still have in an older
   * mail stays valid; only the expiry is pushed out.
   */
  app.post('/api/creator/venue-invites/:inviteId/resend', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: 'Unauthorized' });

      const invite = await storage.getVenueInviteById(String(req.params.inviteId));
      if (!invite) return res.status(404).json({ message: 'That invitation no longer exists' });
      if (invite.creatorId !== userId) {
        return res.status(403).json({ message: 'That invitation belongs to another creator' });
      }
      // Claimed, accepted or declined means the venue did receive it and
      // answered. Sending it again would only muddy a settled deal.
      if (invite.status !== 'pending' && invite.status !== 'expired') {
        return res.status(409).json({
          message: `This venue has already responded to the invitation (${invite.status}).`,
        });
      }

      // The button fires at somebody else's inbox, so a repeated click must not
      // become a repeated email.
      const lastAttemptAt = await getLastEmailAttemptAt('external_partner_invite', invite.email);
      const msSinceLastSend = lastAttemptAt ? Date.now() - new Date(lastAttemptAt).getTime() : Infinity;
      if (msSinceLastSend < VENUE_INVITE_RESEND_COOLDOWN_MS) {
        const minutes = Math.max(1, Math.ceil((VENUE_INVITE_RESEND_COOLDOWN_MS - msSinceLastSend) / 60000));
        return res.status(429).json({
          message: `An invitation already went to ${invite.email} moments ago. You can send it again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        });
      }

      const experience = await storage.getExperience(invite.experienceId);
      if (!experience) return res.status(404).json({ message: 'That event no longer exists' });

      const expiresAt = new Date(Date.now() + VENUE_INVITE_TTL_DAYS * 24 * 60 * 60 * 1000);
      await notificationService.sendExternalVenueInvitation({
        ...(experience as any),
        id: experience.id,
        slug: (experience as any).slug,
        creatorId: invite.creatorId,
        // The invite row, not the event, is the record of who was asked and on
        // what terms — the event may have moved on since.
        manualVenueEmail: invite.email,
        manualVenueContactName: invite.contactName,
        manualVenueName: invite.venueName,
        venueTargetDeal: invite.proposedModel,
        venueTargetDealValue: invite.proposedValue,
        proposedTerms: savedVenueInviteTerms(invite),
        currency: invite.currency || (experience as any).currency,
        inviteToken: invite.token,
        resendKey: String(Date.now()),
      });

      // Only once the email is away, so a failed send leaves the invite as it was.
      const refreshed = await storage.updateVenueInvite(invite.id, {
        status: 'pending',
        expiresAt,
        lastSentAt: new Date(),
      } as any);

      res.json({
        success: true,
        email: invite.email,
        lastSentAt: refreshed?.updatedAt ?? new Date(),
        expiresAt,
      });
    } catch (err: any) {
      console.error('Error resending venue invite:', err);
      res.status(500).json({ message: err?.message || 'Failed to resend this invitation' });
    }
  });

  // GET /api/creator/venue-offers/accepted
  // Creator retrieves all accepted (confirmed) venue deals — shows deal terms after acceptance.
  app.get('/api/creator/venue-offers/accepted', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const deals = await storage.getAcceptedVenueOffersForCreator(userId);
      res.json(await Promise.all(deals.map(async (deal: any) => ({
        ...deal,
        ...(await describeDealForCards(deal.experience, deal.offer)),
      }))));
    } catch (err: any) {
      console.error('Error fetching accepted venue deals:', err);
      res.status(500).json({ message: 'Failed to fetch accepted deals' });
    }
  });

  // POST /api/creator/venue-offers/:offerId/accept
  // Creator accepts a venue bid: links the venue to the event and marks it confirmed.
  // For upfront_rental model: creator's card is charged first via Stripe Checkout.
  // All other pending bids for the same experience are automatically declined.
  app.post('/api/creator/venue-offers/:offerId/accept', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { offerId } = req.params;

      const offer = await storage.getVenueOffer(offerId);
      if (!offer) return res.status(404).json({ message: 'Offer not found' });
      if (offer.status !== 'pending') {
        return res.status(409).json({ message: 'This venue offer is no longer pending' });
      }

      // Verify creator owns the experience
      const experience = await storage.getExperience(offer.experienceId);
      if (!experience) return res.status(404).json({ message: 'Experience not found' });
      if ((experience as any).creatorId !== userId) {
        return res.status(403).json({ message: 'Not your experience' });
      }

      const activationBlock = await resolveMvgActivationBlock(offer.experienceId);
      if (activationBlock) {
        return res.status(409).json({
          message: activationBlock.message,
          status: 'cancelled',
          mvgStatus: 'failed',
        });
      }


      // The venue's imported calendars are the authority on whether it is
      // free. Checked again here because a feed can change between the
      // creator picking dates and the creator accepting.
      const dateConflicts = await findVenueDateConflicts(
        offer.venueId,
        experience.startDate as any,
        (experience as any).endDate,
      );
      if (dateConflicts.length > 0) {
        return res.status(409).json({
          message: 'Those dates are no longer free on the venue calendar.',
          conflicts: dateConflicts,
        });
      }

      const directContract = await storage.getVenueContractByExperience(offer.experienceId);
      const isDirectCounter = directContract?.venueId === offer.venueId && directContract.status === 'countered';

      // Fetch the venue so we can copy its address onto the experience
      const venue = await storage.getVenue(offer.venueId);

      // Copy offer terms onto the experience (needed before any Stripe charge so
      // the webhook can read them when it completes the deal)
      await storage.updateExperience(offer.experienceId, {
        linkedVenueId: offer.venueId,
        venueStatus: offer.model === 'venue_sponsored' ? 'venue_pending' : 'venue_confirmed',
        venueType: 'catalog',
        location: venue?.location ?? (experience as any).location,
        venueCompensationModel: offer.model,
        venueFixedFee: offer.terms?.fixedFee?.toString() ?? '0.00',
        venuePerHeadAmount: offer.terms?.perHeadAmount?.toString() ?? '0.00',
        venueMinimumSpend: offer.terms?.minimumSpend?.toString() ?? '0.00',
        venueRevenueSharePct: offer.terms?.revenueSharePct?.toString() ?? '0.00',
        venueAccessFee: offer.terms?.accessFee?.toString() ?? '0.00',
      } as any);

      // ── Upfront Rental: charge the creator before going live ─────────────
      if (offer.model === 'upfront_rental') {
        const rentalAmount = parseFloat(String(offer.terms?.fixedFee ?? 0));
        const currency = ((experience as any).currency || 'eur').toLowerCase();

        if (rentalAmount <= 0) {
          return res.status(400).json({ message: 'Upfront rental offer requires a non-zero fixedFee as the rental amount' });
        }

        // Upsert the venue contract in pending_payment state so the webhook can find it
        let contract = await storage.getVenueContractByExperience(offer.experienceId);
        if (!contract) {
          contract = await storage.upsertVenueContract(buildVenueContractObject(
            experience,
            offer.experienceId,
            offer.venueId,
            userId,
          ));
        }
        await storage.updateVenueContractSponsorshipStatus(contract.id, 'unpaid');

        // Mark this offer as accepted & decline competing offers now (before payment)
        await storage.updateVenueOfferStatus(offerId, 'accepted');
        const otherOffers = await storage.getVenueOffersForExperience(offer.experienceId);
        for (const row of otherOffers) {
          const o = row.offer ?? row;
          if (o.id !== offerId && o.status === 'pending') {
            await storage.updateVenueOfferStatus(o.id, 'declined');
            notifyVenueOwnerOfBidResolution(o, 'declined');
          }
        }
        notifyVenueOwnerOfBidResolution(offer, 'accepted');

        // Create Stripe Checkout Session — creator pays the venue rental fee
        const baseUrl = `${req.protocol}://${req.get('host')}`;
        const rentalMeta = {
          type: 'upfront_rental',
          contractId: contract.id,
          experienceId: offer.experienceId,
          creatorId: userId,
          venueId: offer.venueId,
          rentalAmountCents: Math.round(rentalAmount * 100).toString(),
        };
        const session = await stripe.checkout.sessions.create({
          payment_method_types: ['card'],
          mode: 'payment',
          line_items: [{
            quantity: 1,
            price_data: {
              currency,
              unit_amount: Math.round(rentalAmount * 100),
              product_data: {
                name: `Venue Rental — ${venue?.name ?? 'Venue'}`,
                description: `Upfront rental fee for ${(experience as any).title || 'your event'}.`,
              },
            },
          }],
          metadata: rentalMeta,
          payment_intent_data: { metadata: rentalMeta },
          success_url: `${baseUrl}/creator-dashboard?rental=success&experience=${offer.experienceId}`,
          cancel_url: `${baseUrl}/creator-dashboard?rental=cancelled&experience=${offer.experienceId}`,
        });

        return res.json({
          requiresPayment: true,
          checkoutUrl: session.url,
          message: `Complete rental payment of ${rentalAmount} ${currency.toUpperCase()} to activate the event`,
        });
      }

      // ── Standard deals: accept immediately → event goes Live ─────────────
      // Sponsorship money runs venue → creator, so accepting is not the end of
      // it. The creator agrees first; the venue then sees the agreed sponsorship
      // in Pending Offers and pays it through the existing Stripe flow. This
      // holds for a bid offered out of the blue as much as for a counter —
      // without it a venue could sponsor an event and never be charged.
      if (offer.model === 'venue_sponsored') {
        const accepted = await storage.updateVenueOfferStatus(offerId, 'accepted');
        // A countered proposal already has a contract row to update. A
        // reverse-marketplace bid has none, so write one in the same pending
        // state the sponsorship checkout expects to find.
        const existingContract = await storage.getVenueContractByExperience(offer.experienceId);
        if (existingContract && existingContract.venueId === offer.venueId) {
          await storage.updateVenueContractProposal(
            offer.experienceId,
            offer.venueId,
            offer.model,
            offer.terms,
            'pending',
          );
        } else {
          const proposed = buildVenueContractObject(experience, offer.experienceId, offer.venueId, userId);
          await storage.upsertVenueContract({
            ...proposed,
            model: offer.model,
            terms: { ...proposed.terms, ...(offer.terms || {}) },
            status: 'pending',
          } as any);
        }
        const otherOffers = await storage.getVenueOffersForExperience(offer.experienceId);
        for (const row of otherOffers) {
          const competingOffer = row.offer ?? row;
          if (competingOffer.id !== offerId && competingOffer.status === 'pending') {
            await storage.updateVenueOfferStatus(competingOffer.id, 'declined');
            notifyVenueOwnerOfBidResolution(competingOffer, 'declined');
          }
        }
        notifyVenueOwnerOfBidResolution(offer, 'accepted');
        return res.json({
          accepted,
          awaitingVenuePayment: true,
          message: 'Sponsorship agreed. The venue must complete the payment before the event goes live.',
        });
      }

      const accepted = await storage.updateVenueOfferStatus(offerId, 'accepted');

      if (isDirectCounter) {
        await storage.acceptVenueContract(offer.experienceId, offer.venueId);
        await storage.updateExperienceStatus(offer.experienceId, 'approved');
      }
      await blockVenueDatesForExperience(
        offer.venueId,
        offer.experienceId,
        experience.startDate as any,
        (experience as any).endDate,
        experience.title,
      );
      if (isDirectCounter) {
        const liveExperience = await storage.getExperience(offer.experienceId);
        notifyCreatorEventPublished(liveExperience).catch((error) => {
          console.error("Failed to send event published email:", error);
        });
      }

      const otherOffers = await storage.getVenueOffersForExperience(offer.experienceId);
      for (const row of otherOffers) {
        const o = row.offer ?? row;
        if (o.id !== offerId && o.status === 'pending') {
          await storage.updateVenueOfferStatus(o.id, 'declined');
          notifyVenueOwnerOfBidResolution(o, 'declined');
        }
      }

      notifyVenueOwnerOfBidResolution(offer, 'accepted');
      res.json({ accepted, message: 'Venue linked successfully' });
    } catch (err: any) {
      console.error('Error accepting venue offer:', err);
      res.status(500).json({ message: 'Failed to accept offer' });
    }
  });

  // POST /api/creator/venue-offers/:offerId/decline
  // Creator declines a specific venue bid.
  app.post('/api/creator/venue-offers/:offerId/decline', isAuthenticated, async (req: any, res) => {
    try {
      const userId = req.user.claims.sub;
      const { offerId } = req.params;

      const offer = await storage.getVenueOffer(offerId);
      if (!offer) return res.status(404).json({ message: 'Offer not found' });
      if (offer.status !== 'pending') {
        return res.status(409).json({ message: 'This venue offer is no longer pending' });
      }

      const experience = await storage.getExperience(offer.experienceId);
      if (!experience) return res.status(404).json({ message: 'Experience not found' });
      if ((experience as any).creatorId !== userId) {
        return res.status(403).json({ message: 'Not your experience' });
      }

      const declined = await storage.updateVenueOfferStatus(offerId, 'declined');
      const directContract = await storage.getVenueContractByExperience(offer.experienceId);
      if (directContract?.venueId === offer.venueId && directContract.status === 'countered') {
        await storage.declineVenueContract(offer.experienceId, offer.venueId, 'Creator declined venue counter offer');
        await releaseVenueDatesForExperience(offer.experienceId);
        await returnEventAfterVenueDecline(offer.experienceId);
      }
      notifyVenueOwnerOfBidResolution(offer, 'declined');
      res.json(declined);
    } catch (err: any) {
      console.error('Error declining venue offer:', err);
      res.status(500).json({ message: 'Failed to decline offer' });
    }
  });

  // Creator Ledger — total sales + My Share based on accepted creatorPct
  // Header ledger strip. Same numbers as /api/creator/earnings — one source.
  /**
   * The creator's own payouts, and — when one did not happen — why.
   *
   * The Earnings tab counted Completed and Pending and had no way to say
   * Failed. Six payouts on this platform have failed, every one of them with
   * the reason written to `scheduled_payouts.error_message`, and not one of
   * those reasons has ever been shown to anybody. A creator asked where his
   * money was and nobody could answer, for weeks, while the answer sat in a
   * column. A silent failure is the expensive kind.
   *
   * The stored message is Stripe's, written for whoever is holding the
   * platform account. `explainPayoutFailure` turns it into something the
   * organiser can act on — usually "this is ours to fix, not yours".
   */
  app.get('/api/creator/payouts', isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveCurrentUserId(req);
      if (!userId) return res.status(401).json({ message: "Not authenticated" });

      const rows = await storage.getScheduledPayoutsForCreator(userId);
      // The organiser's own part of each payout, from the same calculation as
      // "Your share" (point 66.18c): not the event's gross sales.
      const { byExperience } = await getCreatorEarningsBreakdown(userId);
      const ownCents = new Map(byExperience.map((row: any) => [row.experienceId, row.netCents]));

      const cancelledEvents = new Set<string>();
      for (const row of rows as any[]) {
        const event: any = await storage.getExperience(row.experienceId);
        if (event && (event.status === "cancelled" || event.cancelledAt)) cancelledEvents.add(row.experienceId);
      }
      res.json(rows
        // A cancelled event is never paid out, so it is not listed as one (66.18b),
        // and a free event has no payout at all (66.29d).
        .filter((row: any) => row.status !== "cancelled" && !cancelledEvents.has(row.experienceId))
        .filter((row: any) => (row.totalGrossAmountCents || 0) + (row.additionalGrossAmountCents || 0) > 0 || row.status === "pending")
        .map((row: any) => ({
        id: row.id,
        experienceId: row.experienceId,
        experienceTitle: row.experienceTitle,
        status: row.status,
        scheduledFor: row.scheduledFor,
        processedAt: row.processedAt,
        grossCents: (row.totalGrossAmountCents || 0) + (row.additionalGrossAmountCents || 0),
        yourCents: ownCents.get(row.experienceId) ?? 0,
        currency: row.currency || "eur",
        // Never the raw Stripe string: it talks about the platform's balance
        // and its dashboard, neither of which is the organiser's to look at.
        failureReason: row.status === "failed"
          ? explainPayoutFailure(row.errorMessage)
          : null,
      })));
    } catch (error) {
      console.error("Error loading creator payouts:", error);
      res.status(500).json({ message: "Failed to load your payouts" });
    }
  });

  /**
   * Put a failed payout back in the queue.
   *
   * The scheduler's own docs say "failed ones can be retried by an admin
   * resetting status to 'pending'" — and there has never been a way to do
   * that, so every failure was terminal and needed someone with database
   * access. The hourly run picks it up again from here.
   *
   * Deliberately does not move any money itself: it re-queues, and the
   * existing scheduler does the transfer under the same rules as always.
   * Retrying before the underlying cause is fixed just fails again, which is
   * why the reason is returned to the admin alongside.
   */
  /** Every scheduled payout, for the admin view that offers the retry below. */
  app.get('/api/admin/scheduled-payouts', isAuthenticated, async (req: any, res) => {
    try {
      if (!(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const rows = await storage.getAllScheduledPayouts();
      res.json(rows.map((row: any) => ({
        id: row.id,
        experienceId: row.experienceId,
        experienceTitle: row.experienceTitle,
        status: row.status,
        scheduledFor: row.scheduledFor,
        processedAt: row.processedAt,
        grossCents: (row.totalGrossAmountCents || 0) + (row.additionalGrossAmountCents || 0),
        currency: row.currency || "eur",
        // Raw, deliberately: an admin acting on this needs Stripe's own words,
        // which usually name the setting to change.
        errorMessage: row.errorMessage || null,
        // Shares already paid by hand: no Re-queue then (66.30c).
        manualShares: Object.values((row.stripeTransferIds as Record<string, string>) || {})
          .filter((value) => String(value).startsWith("manual:")).length,
      })));
    } catch (error) {
      console.error("Error listing scheduled payouts:", error);
      res.status(500).json({ message: "Failed to load payouts" });
    }
  });

  app.post('/api/admin/scheduled-payouts/:id/retry', isAuthenticated, async (req: any, res) => {
    try {
      if (!(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Admin access required" });
      }

      const payout = await storage.getScheduledPayoutById(req.params.id);
      if (!payout) return res.status(404).json({ message: "Payout not found" });
      if (payout.status !== "failed") {
        return res.status(409).json({
          message: `Only a failed payout can be retried — this one is ${payout.status}.`,
        });
      }
      // A share already paid by hand: re-queuing risks paying it twice, so the
      // admin uses "Pay now" in Payments, which asks first (66.30c).
      if (Object.values((payout.stripeTransferIds as Record<string, string>) || {}).some((value) => String(value).startsWith("manual:"))) {
        return res.status(409).json({
          message: "Part of this payout is marked as paid manually. Use Pay now in Payments, which skips that share and asks you to confirm.",
        });
      }

      // An event can hold two payout rows (Good Soles × Bandido does). Queuing
      // this one while the other has paid or is about to would pay the event
      // twice, so it is refused with the reason.
      const sibling = await storage.getOtherActivePayoutForExperience(payout.experienceId, payout.id);
      if (sibling) {
        return res.status(409).json({
          message: `This event already has a payout that is ${sibling.status} (${String(sibling.id).slice(0, 8)}). `
            + "Retrying this one as well would pay it twice.",
        });
      }

      const updated = await storage.updateScheduledPayout(payout.id, {
        status: "pending",
        errorMessage: null,
        processedAt: null,
      } as any);

      console.log(`[Payout Scheduler] Admin re-queued payout ${payout.id} for ${payout.experienceId}`);
      res.json({
        payout: updated,
        message: "Re-queued. The hourly payout run will pick it up.",
      });
    } catch (error) {
      console.error("Error retrying payout:", error);
      res.status(500).json({ message: "Failed to retry the payout" });
    }
  });

  // The money overview: Stripe balance, and per event who gets how much and
  // whether they have a connected Stripe account. Moves no money.
  app.get('/api/admin/payout-overview', isAuthenticated, async (req: any, res) => {
    try {
      if (!(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Admin access required" });
      }
      res.json(await buildPayoutOverview({ city: adminCityFrom(req.query) }));
    } catch (error: any) {
      console.error("Error building the payout overview:", error);
      res.status(500).json({ message: error?.message || "Failed to load the payout overview" });
    }
  });

  app.post('/api/admin/scheduled-payouts/:id/pay-now', isAuthenticated, async (req: any, res) => {
    try {
      if (!(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const sibling = await storage.getOtherActivePayoutForExperience(
        (await storage.getScheduledPayoutById(req.params.id))?.experienceId ?? "", req.params.id,
      );
      if (sibling && (sibling.status === "completed" || sibling.status === "processing")) {
        return res.status(409).json({ message: `This event already has a payout that is ${sibling.status}. Paying this one too would pay it twice.` });
      }
      const result = await payScheduledPayoutNow(req.params.id, { confirmManual: req.body?.confirmManual === true });
      res.status(result.ok ? 200 : 409).json(result);
    } catch (error: any) {
      console.error("Error paying out now:", error);
      res.status(500).json({ message: error?.message || "Failed to pay out" });
    }
  });

  // Paid outside Stripe (a bank transfer to a venue without an account, say).
  // The payout is closed as completed with who did it and why, so neither the
  // hourly run nor a retry can ever pay the event a second time.
  app.post('/api/admin/scheduled-payouts/:id/mark-paid-manually', isAuthenticated, async (req: any, res) => {
    try {
      if (!(await checkIsAdmin(req))) {
        return res.status(403).json({ message: "Admin access required" });
      }
      const note = String(req.body?.note ?? "").trim().slice(0, 500);
      const recipientKey = typeof req.body?.recipientKey === "string" ? req.body.recipientKey.trim().slice(0, 120) : "";
      if (!note) {
        return res.status(400).json({ message: "Say how it was paid (for example: bank transfer to the venue on 6 Nov)." });
      }
      const payout = await storage.getScheduledPayoutById(req.params.id);
      if (!payout) return res.status(404).json({ message: "Payout not found" });
      if (payout.status !== "failed" && payout.status !== "pending" && !(recipientKey && payout.status === "completed")) {
        return res.status(409).json({ message: `Only a failed or waiting payout can be marked paid — this one is ${payout.status}.` });
      }
      const admin = await storage.getUser(req.user.claims.sub);
      const stamp = new Date();
      const by = `(marked by ${admin?.email || "admin"} on ${stamp.toISOString().slice(0, 10)})`;

      // One person paid outside Stripe: their share is recorded as settled, and
      // the payout run skips it while it still pays everyone else.
      if (recipientKey) {
        const transferIds = { ...((payout.stripeTransferIds as Record<string, string> | null) || {}) };
        if (transferIds[recipientKey]) {
          return res.status(409).json({ message: "This share is already settled." });
        }
        transferIds[recipientKey] = `manual: ${note} ${by}`;
        delete transferIds[`held:${recipientKey}`];
        const stillHeld = Object.keys(transferIds).some((key) => key.startsWith("held:"));
        const updatedOne = await storage.updateScheduledPayout(payout.id, {
          stripeTransferIds: transferIds,
          ...(payout.status === "completed" && !stillHeld ? { errorMessage: null } : {}),
        } as any);
        if (recipientKey.startsWith("promoter:")) {
          await db
            .update(bookings)
            .set({ commissionStatus: "paid", commissionPaidAt: stamp })
            .where(and(
              eq(bookings.experienceId, payout.experienceId),
              eq(bookings.promoterId, recipientKey.slice("promoter:".length)),
              inArray(bookings.commissionStatus, ["estimated", "locked"] as any),
            ));
        }
        // Nobody left to pay (or only people without Stripe): the payout is
        // paid, or partly paid with those shares held, instead of "Failed"
        // with a "Pay now" next to "Paid manually" (66.29c).
        const settled = await settlePayoutIfFullyPaid(payout.id).catch(() => "open" as const);
        return res.json({
          payout: await storage.getScheduledPayoutById(payout.id) ?? updatedOne,
          message: settled === "paid"
            ? "Marked as paid manually. Everyone is paid, so this payout is now Paid."
            : settled === "partly_paid"
              ? "Marked as paid manually. Only shares without a Stripe account are left; they stay held until those people connect Stripe."
              : "Marked as paid manually. The payout run will pay everyone else.",
        });
      }

      const updated = await storage.updateScheduledPayout(payout.id, {
        status: "completed",
        processedAt: stamp,
        errorMessage: `Paid manually: ${note} ${by}`,
      } as any);
      // The partners' commissions were part of what was paid.
      await db
        .update(bookings)
        .set({ commissionStatus: "paid" })
        .where(and(
          eq(bookings.experienceId, payout.experienceId),
          inArray(bookings.commissionStatus, ["estimated", "locked"] as any),
          inArray(bookings.status, ["confirmed", "fully_paid", "deposit_paid"] as any),
        ));
      console.log(`[Payout Scheduler] Admin marked payout ${payout.id} for ${payout.experienceId} as paid manually`);
      res.json({ payout: updated, message: "Marked as paid manually. Great will not pay this event again." });
    } catch (error) {
      console.error("Error marking payout paid manually:", error);
      res.status(500).json({ message: "Failed to mark the payout as paid" });
    }
  });

  app.get('/api/creator/ledger', isAuthenticated, async (req: any, res) => {
    try {
      const { summary } = await getCreatorEarningsBreakdown(req.user.claims.sub);
      res.json({
        currency: summary.currency,
        totalSales: summary.totalGross,
        ticketSales: summary.totalTicketSales,
        collected: summary.totalCollected,
        outstandingBalance: summary.outstandingBalance,
        myShare: summary.totalEarnings,
        platformFees: summary.totalPlatformFees,
        platformFeePct: summary.effectivePlatformFeePct,
        spaceShare: summary.totalSpaceShare,
        partnerCommission: summary.totalPartnerCommission,
        bookingsCount: summary.bookingsCount,
      });
    } catch (err: any) {
      console.error('Error fetching creator ledger:', err);
      res.status(500).json({ message: 'Failed to fetch ledger' });
    }
  });

  return httpServer;
}

// Helper function to generate itinerary suggestions based on category and type
function generateItinerarySuggestions(experienceType: string, category: string, subcategory?: string) {
  const baseActivities = {
    "Sports & Wellness": {
      "Yoga & Meditation": [
        { time: "07:00", name: "Morning Meditation", description: "Start the day with mindful breathing and centering practices" },
        { time: "08:30", name: "Sunrise Yoga Flow", description: "Energizing vinyasa flow to awaken the body" },
        { time: "10:00", name: "Breakfast & Mindful Eating", description: "Nourishing meal with conscious consumption practices" },
        { time: "14:00", name: "Yin Yoga Practice", description: "Restorative poses for deep relaxation" },
        { time: "16:00", name: "Walking Meditation", description: "Mindful movement in nature" },
        { time: "19:00", name: "Evening Reflection", description: "Journaling and gratitude practice" }
      ],
      "Fitness & Training": [
        { time: "06:30", name: "Morning Warm-up", description: "Dynamic stretching and mobility work" },
        { time: "07:00", name: "HIIT Training", description: "High-intensity interval training session" },
        { time: "09:00", name: "Nutrition Workshop", description: "Learn about optimal fuel for performance" },
        { time: "11:00", name: "Strength Training", description: "Functional movement and resistance work" },
        { time: "15:00", name: "Recovery Session", description: "Foam rolling and recovery techniques" },
        { time: "17:00", name: "Goal Setting Workshop", description: "Plan your fitness journey" }
      ]
    },
    "Retreats": {
      "Spiritual Retreats": [
        { time: "06:00", name: "Sacred Morning Ritual", description: "Connect with your spiritual practice" },
        { time: "08:00", name: "Community Breakfast", description: "Shared meal in sacred space" },
        { time: "10:00", name: "Wisdom Teaching", description: "Learning from spiritual traditions" },
        { time: "14:00", name: "Silent Contemplation", description: "Time for inner reflection" },
        { time: "16:00", name: "Nature Connection", description: "Walking meditation in natural setting" },
        { time: "19:00", name: "Evening Circle", description: "Sharing and community building" }
      ],
      "Digital Detox": [
        { time: "08:00", name: "Device Check-in", description: "Safely store all digital devices" },
        { time: "09:00", name: "Nature Immersion", description: "Forest bathing and connection" },
        { time: "11:00", name: "Analog Creative Time", description: "Art, writing, or crafts without screens" },
        { time: "14:00", name: "Mindful Movement", description: "Yoga or tai chi practice" },
        { time: "16:00", name: "Real-world Skills", description: "Gardening, cooking, or building" },
        { time: "19:00", name: "Campfire Stories", description: "Oral storytelling and connection" }
      ]
    },
    "Adventure Trips": {
      "Hiking & Trekking": [
        { time: "06:00", name: "Trail Preparation", description: "Equipment check and route briefing" },
        { time: "07:00", name: "Mountain Ascent", description: "Begin the challenging trek to summit" },
        { time: "12:00", name: "Peak Lunch", description: "Celebrate reaching the summit with mountain views" },
        { time: "14:00", name: "Descent & Photography", description: "Capture memories on the way down" },
        { time: "17:00", name: "Base Camp Return", description: "Rest and recovery at camp" },
        { time: "19:00", name: "Campfire Reflection", description: "Share stories of the day's adventure" }
      ],
      "Water Sports": [
        { time: "08:00", name: "Safety Briefing", description: "Water safety and equipment orientation" },
        { time: "09:00", name: "Skills Training", description: "Learn fundamental techniques" },
        { time: "11:00", name: "Open Water Practice", description: "Apply skills in real conditions" },
        { time: "14:00", name: "Adventure Session", description: "Explore new areas with confidence" },
        { time: "16:00", name: "Free Practice", description: "Independent exploration time" },
        { time: "18:00", name: "Equipment Care", description: "Maintenance and storage" }
      ]
    },
    "Workations": {
      "Digital Nomad": [
        { time: "08:00", name: "Co-working Setup", description: "Establish productive workspace" },
        { time: "09:00", name: "Focused Work Block", description: "Deep work session" },
        { time: "12:00", name: "Networking Lunch", description: "Connect with fellow nomads" },
        { time: "14:00", name: "Local Exploration", description: "Discover the neighborhood" },
        { time: "16:00", name: "Collaborative Work", description: "Group projects and brainstorming" },
        { time: "19:00", name: "Social Hour", description: "Unwind and build community" }
      ],
      "Creative Workspaces": [
        { time: "09:00", name: "Morning Inspiration", description: "Creative exercises and warm-ups" },
        { time: "10:00", name: "Project Development", description: "Work on individual creative projects" },
        { time: "12:00", name: "Peer Feedback", description: "Share work and get constructive input" },
        { time: "14:00", name: "Skill Building", description: "Learn new techniques or tools" },
        { time: "16:00", name: "Collaborative Creation", description: "Team projects and joint ventures" },
        { time: "18:00", name: "Showcase Prep", description: "Prepare work for evening presentation" }
      ]
    },
    "Community & Social": {
      "Networking Events": [
        { time: "18:00", name: "Welcome Reception", description: "Icebreakers and initial connections" },
        { time: "19:00", name: "Speed Networking", description: "Fast-paced professional introductions" },
        { time: "20:00", name: "Industry Insights", description: "Panel discussion with experts" },
        { time: "21:00", name: "Casual Mingling", description: "Organic conversation and connections" },
        { time: "22:00", name: "Contact Exchange", description: "Formal exchange of business information" }
      ],
      "Cultural Exchange": [
        { time: "10:00", name: "Cultural Presentations", description: "Share traditions from different backgrounds" },
        { time: "12:00", name: "International Potluck", description: "Taste dishes from around the world" },
        { time: "14:00", name: "Language Exchange", description: "Practice speaking different languages" },
        { time: "16:00", name: "Traditional Arts", description: "Learn crafts or art forms from various cultures" },
        { time: "18:00", name: "Music & Dance", description: "Experience global rhythms and movements" },
        { time: "20:00", name: "Storytelling Circle", description: "Share folk tales and personal stories" }
      ]
    },
    "Festivals & Events": {
      "Music Festivals": [
        { time: "14:00", name: "Festival Gates Open", description: "Entry and venue exploration" },
        { time: "15:00", name: "Opening Act", description: "Local artists warm up the crowd" },
        { time: "17:00", name: "Main Stage Performance", description: "Featured artist headline set" },
        { time: "19:00", name: "Food & Vendor Exploration", description: "Discover local cuisine and crafts" },
        { time: "21:00", name: "Headliner Performance", description: "Main event with top billing artist" },
        { time: "23:00", name: "After Party", description: "Continue the celebration" }
      ],
      "Art & Culture": [
        { time: "10:00", name: "Gallery Opening", description: "Preview of featured exhibitions" },
        { time: "11:30", name: "Artist Talk", description: "Meet the creators behind the work" },
        { time: "13:00", name: "Interactive Workshop", description: "Hands-on creative experience" },
        { time: "15:00", name: "Performance Art", description: "Live artistic presentations" },
        { time: "17:00", name: "Community Art Project", description: "Collaborative creation opportunity" },
        { time: "19:00", name: "Closing Reception", description: "Celebrate the day's artistic journey" }
      ]
    }
  };

  // Default to one-day experience structure
  const categoryActivities = baseActivities[category as keyof typeof baseActivities];
  const defaultSubcategory = categoryActivities ? Object.keys(categoryActivities)[0] : '';
  let suggestedActivities = (categoryActivities as any)?.[subcategory || defaultSubcategory] || [
    { time: "09:00", name: "Welcome & Introduction", description: "Meet your fellow participants and overview the experience" },
    { time: "10:00", name: "Main Activity", description: "Core experience activity" },
    { time: "12:00", name: "Lunch Break", description: "Shared meal and networking" },
    { time: "14:00", name: "Hands-on Workshop", description: "Interactive learning session" },
    { time: "16:00", name: "Group Reflection", description: "Share insights and experiences" },
    { time: "17:00", name: "Closing Circle", description: "Wrap-up and next steps" }
  ];

  if (experienceType === "multi-day") {
    // Generate variable number of days based on the experience
    const dayTitles = [
      "Welcome & Foundation",
      "Deep Dive & Practice", 
      "Integration & Mastery",
      "Advanced Exploration",
      "Specialized Focus",
      "Community Building",
      "Reflection & Growth"
    ];
    
    const dayDescriptions = [
      "Introduction and establishing the foundation for your experience",
      "Intensive learning and hands-on practice",
      "Bringing it all together and mastering new skills",
      "Exploring advanced concepts and techniques", 
      "Focusing on specialized aspects of the experience",
      "Building community connections and shared experiences",
      "Reflecting on growth and planning future steps"
    ];

    // Create 3-7 days depending on the experience
    const numDays = Math.min(Math.max(3, suggestedActivities.length > 4 ? Math.ceil(suggestedActivities.length / 2) : 3), 7);
    const days = [];
    
    for (let i = 0; i < numDays; i++) {
      const isLastDay = i === numDays - 1;
      const activitiesPerDay = Math.ceil(suggestedActivities.length / numDays);
      const startIndex = i * activitiesPerDay;
      const endIndex = Math.min(startIndex + activitiesPerDay, suggestedActivities.length);
      
      let dayActivities = suggestedActivities.slice(startIndex, endIndex);
      
      // Add special activities for the last day
      if (isLastDay) {
        dayActivities = [
          ...dayActivities,
          { time: "16:00", name: "Integration Session", description: "Reflect on learnings and create action plan" },
          { time: "17:30", name: "Farewell Ceremony", description: "Celebrate completion and say goodbyes" }
        ];
      }
      
      days.push({
        dayTitle: `Day ${i + 1}: ${dayTitles[i] || 'Continued Journey'}`,
        dayDescription: dayDescriptions[i] || 'Continuing your transformative experience',
        activities: dayActivities
      });
    }
    
    return days;
  } else {
    return [
      {
        dayTitle: "Experience Day",
        dayDescription: "Your complete single-day transformative experience",
        activities: suggestedActivities
      }
    ];
  }
}

// Helper function for user type context
function getUserTypeContext(userType: string): string {
  switch (userType) {
    case 'venue':
      return 'Venue owner/operator - focus on location capabilities, capacity, amenities, and partnership opportunities';
    case 'service_provider':
      return 'Service provider (guide, instructor, facilitator) - focus on expertise, credentials, and service offerings';
    case 'individual':
      return 'Individual creator - focus on personal passion, experience, and community building';
    default:
      return 'Unknown user type - ask clarifying questions to determine if they are a venue, service provider, or individual creator';
  }
}

// Helper functions for travel planning
function generateBasicItinerary(destination: string, startDate: string, endDate: string, interests: string[]) {
  const days = Math.ceil((new Date(endDate).getTime() - new Date(startDate).getTime()) / (1000 * 60 * 60 * 24));
  const itinerary = [];
  
  for (let day = 1; day <= Math.min(days, 7); day++) {
    const dayActivities = [];
    
    if (interests.includes('Photography')) {
      dayActivities.push('Photography walking tour');
    }
    if (interests.includes('Food & Dining')) {
      dayActivities.push('Local cuisine experience');
    }
    if (interests.includes('Historical Sites')) {
      dayActivities.push('Historical landmarks visit');
    }
    
    // Add default activities if none specified
    if (dayActivities.length === 0) {
      dayActivities.push('City exploration', 'Local cultural sites');
    }
    
    itinerary.push({
      day,
      activities: dayActivities,
      accommodation: `Hotel in ${destination}`,
      transportation: day === 1 ? 'Airport transfer' : 'Local transport',
      meals: ['Local breakfast', 'Lunch', 'Dinner']
    });
  }
  
  return itinerary;
}

async function getMockFlightData(destination: string) {
  // This will be replaced with Amadeus API integration
  const destinationCode = destination.toLowerCase().includes('barcelona') ? 'BCN' : 'XXX';
  
  return [
    {
      airline: "Lufthansa",
      departure: "JFK",
      arrival: destinationCode,
      price: 485,
      duration: "7h 15m",
      source: "amadeus_api_pending"
    },
    {
      airline: "Delta", 
      departure: "JFK",
      arrival: destinationCode,
      price: 520,
      duration: "8h 15m",
      source: "amadeus_api_pending"
    }
  ];
}

async function getMockHotelData(destination: string) {
  // This will be replaced with Amadeus API integration
  return [
    {
      name: `Premium Hotel ${destination}`,
      rating: 4.3,
      price: 120,
      location: `Central ${destination}`,
      amenities: ["Pool", "Spa", "Gym"],
      source: "amadeus_api_pending"
    },
    {
      name: `Luxury Resort ${destination}`,
      rating: 4.5,
      price: 280,
      location: `Beachfront ${destination}`,
      amenities: ["Beachfront", "Spa", "Restaurant"],
      source: "amadeus_api_pending"
    }
  ];
}

async function getExternalExperiences(destination: string) {
  // This will be replaced with GetYourGuide API integration
  return [
    {
      id: `external-${destination}-1`,
      title: `Guided City Tour of ${destination}`,
      provider: "GetYourGuide",
      price: "€45",
      duration: "3 hours",
      rating: 4.6,
      description: "Explore the highlights with a local guide",
      source: "getyourguide_api_pending"
    },
    {
      id: `external-${destination}-2`, 
      title: `Food & Culture Experience in ${destination}`,
      provider: "GetYourGuide",
      price: "€89",
      duration: "5 hours",
      rating: 4.8,
      description: "Taste local cuisine and learn about the culture",
      source: "getyourguide_api_pending"
    }
  ];
}

function calculateTripValue(platformExperiences: any[], externalExperiences: any[]) {
  const platformCount = platformExperiences.length;
  const externalCount = externalExperiences.length;
  
  return {
    platformExperiences: platformCount,
    externalExperiences: externalCount,
    totalOptions: platformCount + externalCount,
    platformFirst: platformCount > 0,
    completeCoverage: (platformCount + externalCount) >= 3
  };
}

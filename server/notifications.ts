import { formatEventWhen } from "@shared/eventTime";
import { mapSearchUrl, mapTarget } from "@shared/mapLink";
import { orderAddons } from "@shared/eventOrders";
import { venueInviteTerms } from '@shared/venueInviteTerms';
import { groupPaymentPromise } from "@shared/groupCount";
import { isSlotEventSlug, slotBookHref, slotHoldLine } from "@shared/venueOpenSlots";
import sgMail from '@sendgrid/mail';
import { createHash } from 'node:crypto';
import { storage } from './storage';
import { loadOrganiserProfile, organiserDisplayName } from './organiserName';
import { db } from './db';
import { bookingEmailEvents } from '@shared/schema';
import { eq, and } from 'drizzle-orm';
import type { Booking, Experience } from '@shared/schema';
import { renderMasterEmailTemplate, type EmailInfoBlock, type EmailReceiptRow, type GrowthFooterContext, type GrowthFooterData } from './emailTemplates';
import { loadSlotOfEvent, slotBookingNotes, slotNoteBlocks, type SlotBookingNotes } from './slotBookingNotes';
import { createEmailPreferenceToken, getConfiguredEmailPreferenceSecret } from './emailPreferenceTokens';
import { isEmailCategoryEnabled, type EmailCategory } from './emailPreferences';
import { claimImmediateEmailEvent, completeEmailEvent, getEmailJobAttempts, retryOrFailEmailJob } from './emailDeliveryLedger';
import { resolveBookingEmailDecision } from './emailRules';
import { getConfiguredPublicAppBaseUrl } from './publicUrl';
import { formatVenueDealSummary, getVenueDealTermsKey, normalizeVenueDealModel } from '@shared/venueDealModels';
import {
  describeEventCapacity,
  resolveEventCapacity,
  summariseTicketTypes,
  type InviteTicketLine,
} from '@shared/inviteContext';

if (process.env.SENDGRID_API_KEY) {
  sgMail.setApiKey(process.env.SENDGRID_API_KEY);
}

// Production delivery uses a verified Resend sender. SendGrid remains only as a
// backward-compatible development fallback for existing environments.
const FROM_EMAIL = process.env.RESEND_FROM_EMAIL || process.env.SENDGRID_FROM_EMAIL || 'noreply@great.com';
const FROM_NAME = process.env.RESEND_FROM_NAME || process.env.SENDGRID_FROM_NAME || 'Great. Experiences';

// Public base URL used for links inside emails (View Event Details, dashboards).
const APP_BASE_URL = getConfiguredPublicAppBaseUrl();
const STRIPE_DASHBOARD_URL = process.env.STRIPE_DASHBOARD_URL || 'https://dashboard.stripe.com/';

export function assertEmailConfiguration(): void {
  if (process.env.NODE_ENV !== 'production') return;
  const errors: string[] = [];
  if (!process.env.RESEND_API_KEY) {
    errors.push('RESEND_API_KEY must be configured');
  }
  if (!process.env.RESEND_FROM_EMAIL) {
    errors.push('RESEND_FROM_EMAIL must be configured');
  }
  if (!getConfiguredEmailPreferenceSecret()) {
    errors.push('A stable server secret of at least 32 characters must be configured');
  }
  if (!process.env.VITE_APP_BASE_URL && !process.env.APP_BASE_URL) {
    errors.push('APP_BASE_URL or VITE_APP_BASE_URL must be configured');
  }
  if (/yourdomain\.com|example\.com/i.test(FROM_EMAIL)) {
    errors.push('RESEND_FROM_EMAIL must be a verified production sender');
  }
  if (/yourwebsite\.com|localhost|greatapp\.replit\.app/i.test(APP_BASE_URL)) {
    errors.push('APP_BASE_URL must use the canonical production domain');
  }
  if (errors.length) {
    throw new Error(`Invalid production email configuration: ${errors.join('; ')}`);
  }
}

function experienceDetailsUrl(slugOrId: string): string {
  return `${APP_BASE_URL}/experience/${slugOrId}`;
}

// The private claim link an invited external partner receives.
export function partnerInviteUrl(token: string): string {
  return `${APP_BASE_URL}/partner-invite/${token}`;
}

function experienceSlugOrId(experience: Experience | any): string {
  return String(experience?.slug || experience?.id || '');
}

export function notificationEventKey(type: string, ...parts: Array<string | number | null | undefined>): string {
  const digest = createHash('sha256')
    .update(parts.map((part) => String(part ?? '').trim().toLowerCase()).join('|'))
    .digest('hex');
  return `${type}:${digest}`;
}

// Human-readable one-liner for a promotion deal's baseline/counter terms.
export function formatPromotionDealSummary(
  dealType: string | null | undefined,
  terms: Record<string, any> | null | undefined,
  currency?: string | null,
): string {
  const t = terms || {};
  const cur = String(currency || t.currency || 'eur').toUpperCase();
  switch (dealType) {
    case 'commission_per_ticket':
      return `Commission per Ticket — ${t.commissionPct ?? t.influencerCommissionPct ?? 0}% per ticket sold`;
    case 'milestone_barter':
      return `Bring people, get a reward — bring ${t.attendeeTarget ?? 'X'} attendees, earn ${t.rewardTickets ?? 1} free ticket(s)`;
    case 'brand_barter':
      return `Goods for exposure — ${t.brandPitch || 'goods or kit in exchange for exposure'}`;
    case 'financial_sponsorship':
      return `Financial Sponsorship — ${cur} ${t.sponsorshipAmount ?? 0} for exposure`;
    default:
      return 'Promotion partnership deal';
  }
}

// Human-readable one-liner for a venue deal's commercial model. Comes from the
// shared vocabulary so an email, a dashboard card and the invite screen all
// describe the same deal with the same words.
export { formatVenueDealSummary };

export interface NotificationPayload {
  type: 'mvg_confirmed' | 'mvg_failed' | 'deposit_created' | 'balance_due';
  experienceId: string;
  experienceTitle: string;
  userId: string;
  userEmail?: string;
  data: Record<string, any>;
}

async function hasEmailBeenSentSuccessfully(bookingId: string, emailType: 'booking_created' | 'mvg_confirmed' | 'mvg_failed'): Promise<boolean> {
  // Only consider successful emails as "sent" - failed emails should be retryable
  const existing = await db.select()
    .from(bookingEmailEvents)
    .where(and(
      eq(bookingEmailEvents.bookingId, bookingId),
      eq(bookingEmailEvents.emailType, emailType),
      eq(bookingEmailEvents.success, true)
    ))
    .limit(1);
  return existing.length > 0;
}

async function recordEmailSent(
  bookingId: string, 
  emailType: 'booking_created' | 'mvg_confirmed' | 'mvg_failed',
  recipientEmail: string,
  success: boolean,
  errorMessage?: string
): Promise<void> {
  await db.insert(bookingEmailEvents).values({
    bookingId,
    emailType,
    recipientEmail,
    success,
    errorMessage: errorMessage || null,
  });
}

export interface EmailSendResult {
  success: boolean;
  skipped?: boolean;
  duplicate?: boolean;
  simulated?: boolean;
  error?: string;
}

interface EmailSendOptions {
  category?: EmailCategory;
  preferencesToken?: string;
}

async function sendEmail(
  to: string,
  subject: string,
  textContent: string,
  htmlContent?: string,
  options: EmailSendOptions = {},
): Promise<EmailSendResult> {
  const category = options.category || 'transactional';
  if (!(await isEmailCategoryEnabled(to, category))) {
    console.log(`[EMAIL SKIPPED] Recipient preferences disabled ${category} email for ${to}`);
    return { success: true, skipped: true };
  }

  const preferencesToken = options.preferencesToken || createEmailPreferenceToken(to);
  const unsubscribeUrl = `${APP_BASE_URL}/api/email-preferences/unsubscribe?token=${encodeURIComponent(preferencesToken)}`;
  if (process.env.RESEND_API_KEY) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: `${FROM_NAME} <${FROM_EMAIL}>`,
          to: [to],
          subject,
          text: textContent,
          html: htmlContent || textContent.replace(/\n/g, '<br>'),
          headers: {
            'List-Unsubscribe': `<${unsubscribeUrl}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
        }),
      });

      if (!response.ok) {
        const errorBody = await response.text();
        console.error(`📧 [RESEND FAILED] Error sending to ${to}: ${errorBody} (Code: ${response.status})`);
        return { success: false, error: errorBody };
      }

      console.log(`📧 [RESEND SENT] Successfully sent to ${to}: ${subject}`);
      return { success: true };
    } catch (error: any) {
      console.error(`📧 [RESEND FAILED] Error sending to ${to}: ${error.message}`);
      return { success: false, error: error.message };
    }
  }

  if (!process.env.SENDGRID_API_KEY) {
    if (process.env.NODE_ENV === 'production') {
      const error = 'No email provider API key is configured';
      console.error(`[EMAIL CONFIG] ${error}`);
      return { success: false, error };
    }
    console.log(`📧 [EMAIL - NO API KEY] Would send email to ${to}: ${subject}`);
    return { success: true };
  }

  try {
    await sgMail.send({
      to,
      from: { email: FROM_EMAIL, name: FROM_NAME },
      subject,
      text: textContent,
      html: htmlContent || textContent.replace(/\n/g, '<br>'),
    });
    console.log(`📧 [EMAIL SENT] Successfully sent to ${to}: ${subject}`);
    return { success: true };
  } catch (error: any) {
    const errorBody = error.response?.body?.errors?.[0]?.message || error.message;
    const errorCode = error.code || error.response?.statusCode;
    console.error(`📧 [EMAIL FAILED] Error sending to ${to}: ${errorBody} (Code: ${errorCode})`);
    
    // Provide helpful guidance for common errors
    if (errorCode === 403 || error.message === 'Forbidden') {
      console.error(`📧 [EMAIL CONFIG] The sender email "${FROM_EMAIL}" is not verified in SendGrid.`);
      console.error(`📧 [EMAIL CONFIG] Please set SENDGRID_FROM_EMAIL to a verified sender email in your SendGrid account.`);
    }
    
    return { success: false, error: errorBody };
  }
}

export async function sendEmailOnce(opts: {
  eventKey: string;
  emailType: string;
  category?: EmailCategory;
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<EmailSendResult> {
  const category = opts.category || 'transactional';
  const claimed = await claimImmediateEmailEvent({
    eventKey: opts.eventKey,
    emailType: opts.emailType,
    category,
    recipientEmail: opts.to,
    payload: {
      kind: 'rendered_email',
      to: opts.to,
      subject: opts.subject,
      text: opts.text,
      html: opts.html || null,
      category,
    },
  });
  if (!claimed) return { success: true, skipped: true, duplicate: true };

  const result = await sendEmail(opts.to, opts.subject, opts.text, opts.html, { category });
  if (result.success) await completeEmailEvent(opts.eventKey, result);
  // Carry the ledger's real attempt count into the backoff. Passing a literal 1
  // here reset it on every fresh trigger, so a failing address never aged out
  // of its five-minute retry.
  else await retryOrFailEmailJob(
    opts.eventKey,
    await getEmailJobAttempts(opts.eventKey),
    result.error || 'Email provider delivery failed',
  );
  return result;
}

export async function sendQueuedRenderedEmail(payload: Record<string, unknown>): Promise<EmailSendResult> {
  const to = String(payload.to || '');
  const subject = String(payload.subject || '');
  const text = String(payload.text || '');
  const html = typeof payload.html === 'string' ? payload.html : undefined;
  const category = String(payload.category || 'transactional') as EmailCategory;
  if (!to || !subject || !text || !['transactional', 'community', 'reminder', 'marketing'].includes(category)) {
    return { success: false, error: 'Invalid queued email payload' };
  }
  return sendEmail(to, subject, text, html, { category });
}

export function renderBaseEmail(opts: {
  to: string;
  bodyText: string;
  receiptRows?: EmailReceiptRow[];
  infoBlocks?: EmailInfoBlock[];
  cta?: { label: string; href: string };
  preheader?: string;
  growthFooterContext?: GrowthFooterContext;
  growthFooterData?: GrowthFooterData;
}) {
  return renderMasterEmailTemplate({
    recipientEmail: opts.to,
    preferencesToken: createEmailPreferenceToken(opts.to),
    bodyText: opts.bodyText,
    receiptRows: opts.receiptRows,
    infoBlocks: opts.infoBlocks,
    cta: opts.cta,
    preheader: opts.preheader,
    growthFooterContext: opts.growthFooterContext,
    growthFooterData: opts.growthFooterData,
    appBaseUrl: APP_BASE_URL,
  });
}

function formatDate(date: Date | string | null | undefined): string {
  if (!date) return 'TBD';
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toLocaleDateString('en-US', { 
    weekday: 'long', 
    year: 'numeric', 
    month: 'long', 
    day: 'numeric' 
  });
}

function formatTime(date: Date | string | null | undefined): string {
  if (!date) return 'TBD';
  const d = typeof date === 'string' ? new Date(date) : date;
  return d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}

// Every amount in euro, sign in front (Tim, Nov 2026: "Everything in euro,
// nothing in $"). The platform sells in euro only for now.
function formatCurrency(amount: string | number | null | undefined): string {
  const num = typeof amount === 'string' ? parseFloat(amount) : Number(amount || 0);
  return `€${(Number.isFinite(num) ? num : 0).toFixed(2)}`;
}

/**
 * When and where, for a buyer's booking mail (66.34k, 59.1): the venue's name
 * and address once a venue has accepted (written onto the event by
 * storage.acceptVenueContract), with a map link.
 */
export function bookingWhenWhereRows(experience: any): EmailReceiptRow[] {
  const rows: EmailReceiptRow[] = [];
  const when = formatEventWhen(experience, { weekday: true, year: true });
  if (when) rows.push({ label: 'When', value: when });
  const venueName = String(experience?.venue || '').trim();
  const address = String(experience?.location || '').trim();
  const place = venueName && address && !address.toLowerCase().includes(venueName.toLowerCase())
    ? `${venueName}, ${address}`
    : venueName || address;
  if (place) {
    rows.push({ label: 'Where', value: place });
    // The same place the event page's map opens: its pin when it has one,
    // else the words with the city, so "Westerpark" is looked for in Amsterdam.
    const target = mapTarget({
      address: place,
      city: experience?.city,
      latitude: experience?.latitude,
      longitude: experience?.longitude,
    });
    if (target) rows.push({ label: 'Map', value: mapSearchUrl(target) });
  }
  return rows;
}

/** "Coffee × 1, collect at Test Venue: €1.25", one row per add-on (58.3). */
export function bookingAddonRows(experience: any, booking: any): EmailReceiptRow[] {
  const collectAt = String(experience?.venue || experience?.location || '').trim();
  return orderAddons(booking).map((addon) => ({
    label: 'Add-on',
    value: `${addon.name} × ${addon.quantity}${collectAt ? `, collect at ${collectAt}` : ''}${addon.total > 0 ? `: ${formatCurrency(addon.total)}` : ''}`,
  }));
}

function communityHubUrl(): string {
  return `${APP_BASE_URL}/community-hub`;
}

function creatorDashboardUrl(): string {
  return `${APP_BASE_URL}/creator-dashboard`;
}

function partnerDashboardUrl(): string {
  return `${APP_BASE_URL}/promoter`;
}

/** The venue dashboard, optionally on one section of its menu (?tab=…). */
function venueDashboardUrl(tab?: string): string {
  return `${APP_BASE_URL}/venue-dashboard${tab ? `?tab=${tab}` : ''}`;
}

function bookingTotalPaid(booking: Booking): string | number | null | undefined {
  if (booking.balancePaid || !booking.isDepositOnly) {
    return booking.totalPrice || booking.depositAmount;
  }

  return booking.depositAmount || booking.totalPrice;
}

function participantPerkSummary(experience: Experience | any): string {
  if (experience?.participantReferralDealType === 'commission_per_ticket') {
    const pct = Number(experience.participantReferralCommissionPct || 0);
    return pct > 0 ? `${pct}% cashback` : 'cashback';
  }
  if (experience?.participantReferralDealType === 'milestone_barter') {
    return experience.participantReferralMilestoneRewardDescription || 'a creator-set reward';
  }
  return 'your reward';
}

function promotionDealValue(dealType?: string | null, terms?: Record<string, any> | null, currency?: string | null): string {
  const summary = formatPromotionDealSummary(dealType, terms, currency);
  return summary.replace(/^Commission per Ticket\s+(?:—|â€”)\s+/, '');
}

async function participantGrowthFooterData(userId: string, experience: Experience): Promise<GrowthFooterData> {
  const referralCode = await storage.ensureUserReferralCode(userId);
  const trackedPromotion = await storage.promoteExperience(userId, experience.id, {
    referralAudience: 'participant',
  });
  const params = new URLSearchParams({ ref: referralCode });
  if (trackedPromotion?.shareToken) {
    params.set('share', trackedPromotion.shareToken);
  }
  const page = await sharedPagePath(experience);
  return {
    b2cPerk: participantPerkSummary(experience),
    participantRefLink: `${APP_BASE_URL}${page}${page.includes('?') ? '&' : '?'}${params.toString()}`,
  };
}

/**
 * The page a participant's share link opens. A venue slot time is a hidden
 * event (slot-…) whose page has none of the slot's own price, refund policy or
 * house rules: friends land on the venue's page instead, with Book a spot open
 * on the same slot and day.
 */
async function sharedPagePath(experience: Experience | any): Promise<string> {
  const slot = await loadSlotOfEvent(experience);
  if (slot?.venueSlug) return slotBookHref(slot.venueSlug, slot.slotId, slot.day);
  return `/experience/${experienceSlugOrId(experience)}`;
}

class NotificationService {
  private logs: NotificationPayload[] = [];

  async sendWelcomeVerifyEmail(opts: {
    to: string;
    userFirstName?: string | null;
    verifyUrl: string;
  }): Promise<void> {
    const firstName = opts.userFirstName?.trim() || 'there';
    const subject = 'Welcome to the Tribe! Please verify your email ⚡️';
    const bodyText = `Hey ${firstName}, welcome to the platform. We are thrilled to have you here. To unlock full access to experiences, community hubs, and partner deals, please verify your email address below.`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'Verify My Email', href: opts.verifyUrl },
      preheader: 'Verify your email to unlock full access to Great.',
      growthFooterContext: 'account',
    });

    const result = await sendEmailOnce({
      eventKey: notificationEventKey('welcome_verify', opts.to, opts.verifyUrl),
      emailType: 'welcome_verify',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send welcome verification email');
    }
  }

  async sendPasswordResetEmail(opts: {
    to: string;
    resetUrl: string;
  }): Promise<void> {
    const subject = 'Reset your password';
    const bodyText = `We received a request to reset your password. Click the button below to choose a new one. If you didn't request this, you can safely ignore this email.`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'Reset Password', href: opts.resetUrl },
      preheader: 'Use this secure link to reset your Great. password.',
      growthFooterContext: 'security',
    });

    const result = await sendEmailOnce({
      eventKey: notificationEventKey('password_reset', opts.to, opts.resetUrl),
      emailType: 'password_reset',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send password reset email');
    }
  }

  async sendEventSubmittedForReviewEmail(opts: {
    to: string;
    creatorName?: string | null;
    eventName: string;
    eventKey?: string;
  }): Promise<void> {
    const subject = 'Your experience is under review! 🚀';
    const bodyText = `Hey ${opts.creatorName || 'there'}, we received your submission for ${opts.eventName}. Our team is reviewing the details to ensure everything looks perfect. We'll notify you the moment it goes live!`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'View My Dashboard', href: creatorDashboardUrl() },
      preheader: `${opts.eventName} is under review.`,
      growthFooterContext: 'creator',
    });

    const result = await sendEmailOnce({
      eventKey: opts.eventKey || notificationEventKey('event_submitted', opts.to, opts.eventName),
      emailType: 'event_submitted',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send event submitted email');
    }
  }

  async sendEventPublishedEmail(opts: {
    to: string;
    creatorName?: string | null;
    eventName: string;
    eventSlugOrId: string;
    eventKey?: string;
  }): Promise<void> {
    const subject = `You are Live! ${opts.eventName} is ready for bookings`;
    const bodyText = `Great news, ${opts.creatorName || 'there'}. ${opts.eventName} is officially live on the platform! It's time to start bringing in your squad.`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'View Public Page', href: experienceDetailsUrl(opts.eventSlugOrId) },
      preheader: `${opts.eventName} is live and ready for bookings.`,
      growthFooterContext: 'creator_venue',
      growthFooterData: { mainEventUrl: experienceDetailsUrl(opts.eventSlugOrId) },
    });

    const result = await sendEmailOnce({
      eventKey: opts.eventKey || notificationEventKey('event_published', opts.to, opts.eventSlugOrId),
      emailType: 'event_published',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send event published email');
    }
  }

  /**
   * A new Collab Idea matches a venue this person owns.
   *
   * The whole point of match-and-notify: at this stage a passive feed will not
   * be browsed often enough for a rough idea to find anybody, so the handful of
   * profiles that plainly fit get told directly. The email opens a
   * conversation -- it is not an offer and commits nobody to anything.
   */
  async sendCollabIdeaMatchEmail(opts: {
    to: string;
    venueName: string;
    ideaTitle: string;
    location?: string | null;
    period?: string | null;
    groupSize?: string | null;
    ideaUrl: string;
    eventKey?: string;
  }): Promise<void> {
    const facts = [opts.location, opts.groupSize, opts.period].filter(Boolean).join(' - ');
    const subject = `New collab idea matches ${opts.venueName}`;
    const bodyText =
      `Someone is looking for a space and ${opts.venueName} fits what they described.\n\n` +
      `"${opts.ideaTitle}"${facts ? `\n${facts}` : ''}\n\n` +
      `Nothing is booked and no dates are held. If it sounds workable, say you are ` +
      `interested and it opens a conversation with the organiser.`;

    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'See the idea', href: opts.ideaUrl },
      preheader: `${opts.ideaTitle} - looking for a space like yours.`,
      growthFooterContext: 'creator_venue',
    });

    const result = await sendEmailOnce({
      eventKey: opts.eventKey || notificationEventKey('collab_idea_match', opts.to, opts.ideaTitle),
      emailType: 'collab_idea_match',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send collab idea match email');
    }
  }

  /** Someone answered a Collab Idea. Tells the poster, nothing more. */
  async sendCollabInterestEmail(opts: {
    to: string;
    posterName?: string | null;
    ideaTitle: string;
    responderName: string;
    ideaUrl: string;
    eventKey?: string;
  }): Promise<void> {
    const subject = `${opts.responderName} is interested in your collab idea`;
    const bodyText =
      `Good news, ${opts.posterName || 'there'}. ${opts.responderName} responded to ` +
      `"${opts.ideaTitle}".\n\n` +
      `Nothing is agreed yet -- this is the start of a conversation. Once you settle ` +
      `dates, numbers and terms between you, it moves into the event builder as a ` +
      `normal event.`;

    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'View your posting', href: opts.ideaUrl },
      preheader: `${opts.responderName} responded to ${opts.ideaTitle}.`,
      growthFooterContext: 'creator_venue',
    });

    const result = await sendEmailOnce({
      eventKey: opts.eventKey || notificationEventKey('collab_interest', opts.to, opts.ideaTitle),
      emailType: 'collab_interest',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send collab interest email');
    }
  }

  /**
   * Deposit trips (29 Nov): a reminder to pay the balance, or the notice that
   * the saved card was declined with the link to pay. Sent once per event key
   * through the email ledger. The words come from @shared/tripBalance.
   */
  async sendTripBalanceEmail(opts: {
    to: string;
    eventKey: string;
    subject: string;
    bodyText: string;
    cta?: { label: string; href: string } | null;
    amountRow?: string | null;
  }): Promise<void> {
    const email = renderBaseEmail({
      to: opts.to,
      bodyText: opts.bodyText,
      receiptRows: opts.amountRow ? [{ label: 'Remaining balance', value: opts.amountRow }] : undefined,
      cta: opts.cta || undefined,
      preheader: opts.subject,
    });
    const result = await sendEmailOnce({
      eventKey: opts.eventKey,
      emailType: 'trip_balance',
      to: opts.to,
      subject: opts.subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send trip balance email');
    }
  }

  /**
   * Something happened in a deal room the other side is not looking at.
   *
   * Deal rooms are where terms get agreed, and a counter-proposal nobody sees
   * is a negotiation that quietly moves back to WhatsApp. Deliberately terse:
   * the terms themselves belong in the room, not in an inbox, where a stale
   * copy would end up being the number someone remembers.
   */
  async sendDealRoomEmail(opts: {
    to: string;
    recipientName?: string | null;
    counterpartName: string;
    roomTitle: string;
    roomUrl: string;
    kind: "message" | "proposal" | "accepted" | "declined";
  }): Promise<void> {
    const subject =
      opts.kind === "proposal" ? `${opts.counterpartName} proposed terms for ${opts.roomTitle}`
      : opts.kind === "accepted" ? `${opts.counterpartName} accepted your terms`
      : opts.kind === "declined" ? `${opts.counterpartName} declined your terms`
      : `${opts.counterpartName} replied about ${opts.roomTitle}`;

    const bodyText =
      opts.kind === "proposal"
        ? `${opts.counterpartName} has put terms on the table for "${opts.roomTitle}". `
          + `Open the deal room to accept them, or counter with your own.`
      : opts.kind === "accepted"
        ? `${opts.counterpartName} accepted your terms for "${opts.roomTitle}". `
          + `They are now the agreed terms for this deal.`
      : opts.kind === "declined"
        ? `${opts.counterpartName} declined your terms for "${opts.roomTitle}". `
          + `Nothing is off — propose something else to keep it moving.`
        : `${opts.counterpartName} replied in the deal room for "${opts.roomTitle}".`;

    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'Open the deal room', href: opts.roomUrl },
      preheader: subject,
      growthFooterContext: 'creator_venue',
    });

    const result = await sendEmail(opts.to, subject, email.text, email.html, { category: 'community' });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send deal room email');
    }
  }

  /**
   * A member reported a message or a profile (App Store guideline 1.2). Goes
   * to the team inbox so the report is acted on within 24 hours. The text is
   * the server's own copy of the message, escaped by the template.
   */
  async sendContentReportEmail(opts: {
    to: string;
    reason: string;
    details?: string | null;
    contentSnapshot: string;
    reporter: string;
    reportedUser: string;
    where: string;
    adminUrl: string;
  }): Promise<void> {
    const subject = `New report: ${opts.reason} (${opts.where})`;
    const bodyText = `${opts.reporter} reported ${opts.reportedUser}. `
      + `Please review it in the admin Reports tab within 24 hours.\n\n`
      + `Reported content:\n${opts.contentSnapshot}`;
    const receiptRows: EmailReceiptRow[] = [
      { label: 'Reason', value: opts.reason },
      { label: 'Reported by', value: opts.reporter },
      { label: 'Reported member', value: opts.reportedUser },
      { label: 'Where', value: opts.where },
    ];
    if (opts.details) receiptRows.push({ label: 'Details', value: opts.details });

    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      receiptRows,
      cta: { label: 'Open admin', href: opts.adminUrl },
      preheader: subject,
    });

    const result = await sendEmail(opts.to, subject, email.text, email.html, { category: 'transactional' });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send report email');
    }
  }

  async sendCreatorCommunityHubNudgeEmail(opts: {
    to: string;
    creatorName?: string | null;
    experienceTitle: string;
    experienceSlugOrId: string;
    experience?: Experience;
  }): Promise<EmailSendResult> {
    const subject = `Your attendees are chatting in the ${opts.experienceTitle} Hub!`;
    const bodyText = `Hey ${opts.creatorName || 'there'}, your community is coming alive. There are new messages in the ${opts.experienceTitle} chat. As the host, jumping in to answer questions and welcome new members is the best way to keep the momentum going and hit your minimum group size!`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'Join the Conversation', href: communityHubUrl() },
      preheader: `New messages are waiting in the ${opts.experienceTitle} Hub.`,
      growthFooterContext: 'creator_venue',
      growthFooterData: { mainEventUrl: experienceDetailsUrl(opts.experienceSlugOrId) },
    });

    const result = await sendEmail(opts.to, subject, email.text, email.html, { category: 'community' });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send creator hub nudge email');
    }
    return result;
  }

  async sendAffiliateSaleMadeEmail(opts: {
    to: string;
    eventName: string;
    earnedAmount: string;
    eventKey?: string;
  }): Promise<void> {
    const subject = 'Cha-ching! Someone booked using your link 💸';
    const bodyText = `Great work! Someone just booked a spot for ${opts.eventName} using your referral link. You have earned ${opts.earnedAmount}. This will be routed to your connected Stripe account based on the event's payout schedule.`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'View Rewards & Referrals', href: `${APP_BASE_URL}/my-impact` },
      preheader: `You earned ${opts.earnedAmount} from a referral booking.`,
      growthFooterContext: 'none',
    });

    const result = opts.eventKey
      ? await sendEmailOnce({
          eventKey: opts.eventKey,
          emailType: 'affiliate_sale',
          to: opts.to,
          subject,
          text: email.text,
          html: email.html,
        })
      : await sendEmail(opts.to, subject, email.text, email.html);
    if (!result.success) {
      throw new Error(result.error || 'Failed to send affiliate sale email');
    }
  }

  async sendReferralBookingProgressEmail(opts: {
    to: string;
    userFirstName?: string | null;
    eventName: string;
    qualifyingBookings: number;
    milestoneTarget: number;
    eventKey: string;
  }): Promise<void> {
    const subject = 'Someone booked using your link!';
    const bodyText = `Hey ${opts.userFirstName || 'there'}, someone just booked a spot for ${opts.eventName} using your referral link. Your milestone progress is now ${opts.qualifyingBookings}/${opts.milestoneTarget} qualifying bookings.`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'View Rewards & Referrals', href: `${APP_BASE_URL}/my-impact` },
      preheader: `Your ${opts.eventName} referral progress just increased.`,
      growthFooterContext: 'none',
    });

    const result = await sendEmailOnce({
      eventKey: opts.eventKey,
      emailType: 'referral_booking_progress',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send referral booking progress email');
    }
  }

  async sendMilestonePerkUnlockedEmail(opts: {
    to: string;
    userFirstName?: string | null;
    eventName: string;
    milestoneTarget: number;
    rewardDescription: string;
    eventKey: string;
  }): Promise<void> {
    const subject = 'Congrats, you unlocked your perk!';
    const bodyText = `Congrats ${opts.userFirstName || 'there'}! You reached ${opts.milestoneTarget} qualifying referral bookings for ${opts.eventName} and unlocked ${opts.rewardDescription}. The creator can now see your reward in their Fulfillment dashboard.`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'View Rewards & Referrals', href: `${APP_BASE_URL}/my-impact` },
      preheader: `You unlocked ${opts.rewardDescription} for ${opts.eventName}.`,
      growthFooterContext: 'none',
    });

    const result = await sendEmailOnce({
      eventKey: opts.eventKey,
      emailType: 'milestone_perk_unlocked',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send milestone perk unlocked email');
    }
  }

  /**
   * A partner who is owed money for an event but has no Stripe account to be
   * paid into. Sent once per event and person, at the first paid booking, so
   * the account is ready long before the payout instead of halting it.
   */
  async sendPayoutSetupReminderEmail(opts: {
    to: string;
    firstName?: string | null;
    eventName: string;
    role: 'organiser' | 'venue' | 'partner';
    setupPath: string;
    eventKey: string;
  }): Promise<void> {
    const subject = `Set up your payouts for ${opts.eventName}`;
    const what = opts.role === 'venue'
      ? 'your share as the venue'
      : opts.role === 'partner'
        ? 'your commission for the people you brought'
        : 'your earnings as the organiser';
    const bodyText = `Hi ${opts.firstName || 'there'}, the first tickets for ${opts.eventName} have been sold. To receive ${what}, connect a Stripe account. It takes a few minutes, and your payout is sent there automatically after the event.`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'Set up payouts', href: `${APP_BASE_URL}${opts.setupPath}` },
      preheader: `Connect Stripe to get paid for ${opts.eventName}.`,
      growthFooterContext: 'none',
    });
    const result = await sendEmailOnce({
      eventKey: opts.eventKey,
      emailType: 'payout_setup_reminder',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send payout setup email');
    }
  }

  async sendPayoutInitiatedEmail(opts: {
    to: string;
    eventName: string;
    payoutAmount: string;
    stripeDashboardUrl?: string | null;
    eventKey?: string;
    /** How the amount was reached, one line each (organiser only). */
    breakdown?: string[];
  }): Promise<void> {
    const subject = `Your payout for ${opts.eventName} is on its way`;
    const breakdown = opts.breakdown?.length ? ` (${opts.breakdown.join(", ")})` : "";
    const bodyText = `Your payout of ${opts.payoutAmount} for ${opts.eventName} has been sent to your connected Stripe account${breakdown}. Stripe usually puts it in your bank account within 2 to 7 business days.`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'View Stripe Dashboard', href: opts.stripeDashboardUrl || STRIPE_DASHBOARD_URL },
      preheader: `${opts.payoutAmount} payout initiated for ${opts.eventName}.`,
      growthFooterContext: 'none',
    });

    const result = opts.eventKey
      ? await sendEmailOnce({
          eventKey: opts.eventKey,
          emailType: 'payout_initiated',
          to: opts.to,
          subject,
          text: email.text,
          html: email.html,
        })
      : await sendEmail(opts.to, subject, email.text, email.html);
    if (!result.success) {
      throw new Error(result.error || 'Failed to send payout initiated email');
    }
  }

  private renderBookingConfirmedEmail(opts: {
    to: string;
    userFirstName?: string | null;
    experience: Experience;
    booking: Booking;
    growthFooterData?: GrowthFooterData;
    /** A venue slot time: its house rules and refund policy (122.5, 122.4). */
    slotNotes?: SlotBookingNotes | null;
  }): { subject: string; text: string; html: string } {
    if (opts.slotNotes) return this.renderSlotBookingConfirmedEmail({ ...opts, slotNotes: opts.slotNotes });
    const eventName = opts.experience.title;
    const subject = `It's Happening! You're confirmed for ${eventName} 🔥`;
    const bodyText = `Hey ${opts.userFirstName || 'there'}, pack your bags! ${eventName} is officially confirmed and your spot is locked in. The system just announced your arrival in the Community Hub. Jump in, say hi, and introduce yourself to the squad!`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      receiptRows: [
        ...bookingWhenWhereRows(opts.experience),
        { label: 'Ticket Type', value: opts.booking.ticketName || 'General Admission' },
        ...bookingAddonRows(opts.experience, opts.booking),
        { label: 'Total Paid', value: formatCurrency(bookingTotalPaid(opts.booking)) },
      ],
      cta: { label: 'Meet Your Squad in the Hub', href: communityHubUrl() },
      preheader: `${eventName} is confirmed and your spot is locked in.`,
      growthFooterContext: 'confirmed_participant',
      growthFooterData: opts.growthFooterData,
    });

    return { subject, text: email.text, html: email.html };
  }

  /**
   * A venue slot booking is confirmed (Tim, 122.5): where and when in the
   * venue's city, what was paid, the house rules and the refund policy.
   */
  private renderSlotBookingConfirmedEmail(opts: {
    to: string;
    userFirstName?: string | null;
    experience: Experience;
    booking: Booking;
    growthFooterData?: GrowthFooterData;
    slotNotes: SlotBookingNotes;
  }): { subject: string; text: string; html: string } {
    const notes = opts.slotNotes;
    const zone = notes.zoneLabel ? ` (${notes.zoneLabel})` : '';
    const subject = `You're booked: ${notes.title} at ${notes.venueName}`;
    const bodyText = `Hey ${opts.userFirstName || 'there'}, you're booked for ${notes.title} at ${notes.venueName} on ${notes.when}${zone}. Your spot is paid and held for you.${notes.houseRules ? ' Please read the venue\'s house rules below before you go.' : ''}`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      receiptRows: [
        ...bookingWhenWhereRows(opts.experience),
        { label: 'People', value: String(Math.max(1, Number(opts.booking.ticketQuantity) || 1)) },
        ...bookingAddonRows(opts.experience, opts.booking),
        { label: 'Total Paid', value: formatCurrency(bookingTotalPaid(opts.booking)) },
      ],
      infoBlocks: slotNoteBlocks(notes),
      cta: { label: 'See your booking', href: `${APP_BASE_URL}/my-bookings` },
      preheader: `${notes.title} at ${notes.venueName}, ${notes.when}.`,
      growthFooterContext: 'confirmed_participant',
      growthFooterData: opts.growthFooterData,
    });
    return { subject, text: email.text, html: email.html };
  }

  async sendCommunityHubUnreadEmail(opts: {
    to: string;
    userId?: string | null;
    userFirstName?: string | null;
    experienceTitle: string;
    experienceSlugOrId: string;
    experience?: Experience;
  }): Promise<EmailSendResult> {
    const subject = `You have unread messages in the ${opts.experienceTitle} Hub 💬`;
    const bodyText = `Hey ${opts.userFirstName || 'there'}, the squad is talking! There are new messages waiting for you in the ${opts.experienceTitle} Community Hub. Catch up on the conversation and get to know your fellow attendees before the experience begins.`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'Reply in the Hub', href: communityHubUrl() },
      preheader: `New messages are waiting in the ${opts.experienceTitle} Hub.`,
      growthFooterContext: 'confirmed_participant',
      growthFooterData: opts.userId
        ? await participantGrowthFooterData(opts.userId, opts.experience || {
            id: opts.experienceSlugOrId,
            slug: opts.experienceSlugOrId,
          } as Experience)
        : undefined,
    });

    const result = await sendEmail(opts.to, subject, email.text, email.html, { category: 'community' });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send unread hub email');
    }
    return result;
  }

  async sendEvent24HourReminderEmail(opts: {
    to: string;
    userId?: string | null;
    userFirstName?: string | null;
    experienceTitle: string;
    experienceSlugOrId: string;
    experience?: Experience;
    /** The booking reminded of: a venue slot shows the refund policy it was sold under. */
    booking?: Booking | null;
    startTime: Date | string;
    eventKey?: string;
  }): Promise<EmailSendResult> {
    // A venue slot time (122.5): its own day and time in the venue's city,
    // the house rules and the refund policy.
    const slotNotes = slotBookingNotes(await loadSlotOfEvent(opts.experience as any), opts.booking as any);
    const zone = slotNotes?.zoneLabel ? ` (${slotNotes.zoneLabel})` : '';
    const subject = slotNotes
      ? `Get ready! ${slotNotes.title} at ${slotNotes.venueName}, ${slotNotes.whenShort} ⏳`
      : `Get ready! ${opts.experienceTitle} starts tomorrow ⏳`;
    const bodyText = slotNotes
      ? `Hey ${opts.userFirstName || 'there'}, see you soon! ${slotNotes.title} at ${slotNotes.venueName} is on ${slotNotes.when}${zone}.${slotNotes.houseRules ? ' Here are the venue\'s house rules again, so nothing stops you at the door.' : ''}`
      : `Hey ${opts.userFirstName || 'there'}, your experience is almost here! ${opts.experienceTitle} kicks off tomorrow at ${formatTime(opts.startTime)}. Double-check the location details and jump into the Community Hub if you need to coordinate with the squad.`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      receiptRows: slotNotes && opts.experience ? bookingWhenWhereRows(opts.experience) : undefined,
      infoBlocks: slotNoteBlocks(slotNotes),
      cta: slotNotes
        ? { label: 'See your booking', href: `${APP_BASE_URL}/my-bookings` }
        : { label: 'View Event Details', href: experienceDetailsUrl(opts.experienceSlugOrId) },
      preheader: slotNotes
        ? `${slotNotes.title} at ${slotNotes.venueName}, ${slotNotes.when}.`
        : `${opts.experienceTitle} starts tomorrow at ${formatTime(opts.startTime)}.`,
      growthFooterContext: 'confirmed_participant',
      growthFooterData: opts.userId
        ? await participantGrowthFooterData(opts.userId, opts.experience || {
            id: opts.experienceSlugOrId,
            slug: opts.experienceSlugOrId,
          } as Experience)
        : undefined,
    });

    const result = opts.eventKey
      ? await sendEmailOnce({
          eventKey: opts.eventKey,
          emailType: 'event_24h_reminder',
          category: 'reminder',
          to: opts.to,
          subject,
          text: email.text,
          html: email.html,
        })
      : await sendEmail(opts.to, subject, email.text, email.html, { category: 'reminder' });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send 24-hour event reminder email');
    }
    return result;
  }

  /**
   * "How was it?", two hours after the event finished.
   *
   * Nothing ever asked for a review, so every event sat at 0.0 stars. Ten
   * seconds of ask: the button lands straight on the rating for this event, so
   * nobody has to go looking for where to leave one.
   */
  async sendReviewRequestEmail(opts: {
    to: string;
    userId?: string | null;
    userFirstName?: string | null;
    experienceId: string;
    experienceTitle: string;
    eventKey: string;
  }): Promise<EmailSendResult> {
    const subject = `How was ${opts.experienceTitle}?`;
    const bodyText = `Hey ${opts.userFirstName || 'there'},\n\nHope you had a good one at ${opts.experienceTitle}. Got 10 seconds to rate how it went?`;

    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: {
        label: `Rate ${opts.experienceTitle}`,
        href: `${APP_BASE_URL}/my-bookings?review=${encodeURIComponent(opts.experienceId)}`,
      },
      preheader: `Rate ${opts.experienceTitle} in 10 seconds.`,
    });

    const result = await sendEmailOnce({
      eventKey: opts.eventKey,
      emailType: 'event_review_request',
      category: 'reminder',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send review request email');
    }
    return result;
  }

  async sendBookingCreatedEmail(userId: string, experience: Experience, booking: Booking): Promise<void> {
    try {
      if (await hasEmailBeenSentSuccessfully(booking.id, 'booking_created')) {
        console.log(`📧 [IDEMPOTENT] Booking created email already sent for booking ${booking.id}`);
        return;
      }

      const user = await storage.getUser(userId);
      if (!user || !user.email) {
        console.warn(`Cannot send booking created email: no email for user ${userId}`);
        return;
      }

      const bookingDecision = resolveBookingEmailDecision(experience);
      if (bookingDecision.kind === 'awaiting_confirmation') {
        console.log(`[EMAIL DEFERRED] Booking ${booking.id} reached MVG but the experience transition is not complete yet`);
        return;
      }
      if (
        bookingDecision.kind === 'confirmed'
        && experience.requireMinimumParticipants
        && await hasEmailBeenSentSuccessfully(booking.id, 'mvg_confirmed')
      ) {
        console.log(`[EMAIL SKIPPED] Booking ${booking.id} already received its MVG confirmation`);
        return;
      }
      const remainingMvgSpots = bookingDecision.remainingMvgSpots;
      const growthFooterData = await participantGrowthFooterData(userId, experience);
      // A venue slot time: house rules and the refund policy go in (122.5).
      const slotNotes = slotBookingNotes(await loadSlotOfEvent(experience as any), booking as any);

      let subject = `Your deposit is secured - ${experience.title}`;
      let textContent = `
Hi ${user.firstName || 'there'},

Great news! Your deposit for "${experience.title}" has been authorized.

📍 Experience: ${experience.title}
📅 When: ${formatEventWhen(experience as any) || formatDate(experience.startDate)}
💰 Deposit Amount: ${formatCurrency(booking.depositAmount)}
📊 Status: Deposit authorized – waiting for group to form

What happens next?
${experience.requireMinimumParticipants 
  ? `• This experience requires a minimum group size of ${experience.minimumParticipants} participants
• Your deposit is fully refundable until the group forms
• We'll notify you when the trip is confirmed`
  : `• Your booking is confirmed
• We'll send you more details closer to the experience date`}

Questions? Just reply to this email.

See you on the adventure!
The Great. Team
      `.trim();
      let htmlContent: string | undefined;

      if (bookingDecision.kind === 'pre_mvg') {
        subject = `Spot reserved! We need ${remainingMvgSpots} more people to confirm ${experience.title}`;
        const bodyText = `Hey ${user.firstName || 'there'}, you are officially on the roster for ${experience.title}! ${['pending', 'deposit_authorized'].includes(String(booking.status)) && isSlotEventSlug((experience as any).slug)
          // A paid open slot time only holds the card until the minimum (Tim, 11 Dec).
          ? slotHoldLine((experience as any).mvgMin || experience.minimumParticipants, (experience as any).mvgDeadline)
          : groupPaymentPromise((experience as any).mvgMin || experience.minimumParticipants, (experience as any).mvgDeadline)} We still need ${remainingMvgSpots} more people to lock it in. The system just announced your arrival in the Community Hub. Jump in, say hi, and introduce yourself to the squad!`;
        const email = renderBaseEmail({
          to: user.email,
          bodyText,
          receiptRows: [
            ...bookingWhenWhereRows(experience),
            { label: 'Ticket Type', value: booking.ticketName || 'General Admission' },
            ...bookingAddonRows(experience, booking),
            ...(booking.isDepositOnly
              ? [
                { label: 'Deposit Paid Today', value: formatCurrency(booking.depositAmount) },
                { label: 'Balance Due upon Confirmation', value: formatCurrency(booking.balanceAmount) },
              ]
              : [{ label: 'Paid Today', value: formatCurrency(booking.amount) }]),
          ],
          infoBlocks: slotNoteBlocks(slotNotes),
          cta: { label: 'Introduce Yourself in the Hub', href: communityHubUrl() },
          preheader: `Your spot is reserved for ${experience.title}. Help unlock the group.`,
          growthFooterContext: 'pre_mvg_participant',
          growthFooterData,
        });
        textContent = email.text;
        htmlContent = email.html;
      } else {
        const email = this.renderBookingConfirmedEmail({
          to: user.email,
          userFirstName: user.firstName,
          experience,
          booking,
          growthFooterData,
          slotNotes,
        });
        subject = email.subject;
        textContent = email.text;
        htmlContent = email.html;
      }

      const result = await sendEmailOnce({
        eventKey: `booking_created:${booking.id}`,
        emailType: 'booking_created',
        to: user.email,
        subject,
        text: textContent,
        html: htmlContent,
      });
      if (!result.duplicate) {
        await recordEmailSent(booking.id, 'booking_created', user.email, result.success, result.error);
      }

      this.logNotification({
        type: 'deposit_created',
        experienceId: experience.id,
        experienceTitle: experience.title,
        userId,
        userEmail: user.email,
        data: {
          bookingId: booking.id,
          depositAmount: booking.depositAmount,
          depositStatus: booking.depositStatus,
          requiresMinimum: experience.requireMinimumParticipants,
        }
      });

    } catch (error: any) {
      console.error(`Error sending booking created email:`, error.message);
    }
  }

  async sendMVGConfirmedNotification(experience: Experience, bookings: Booking[]): Promise<void> {
    console.log(`
╔════════════════════════════════════════════════════════════════╗
║        🎉 MVG CONFIRMED - COMMUNITY CONFIRMED! 🎉             ║
╠════════════════════════════════════════════════════════════════╣
║ Experience: ${experience.title.padEnd(50)} ║
║ Location: ${experience.location.padEnd(52)} ║
║ Participants: ${bookings.length.toString().padEnd(47)} ║
╠════════════════════════════════════════════════════════════════╣
║ AUTOMATED ACTIONS:                                             ║
║ ✓ Deposits locked (non-refundable)                             ║
║ ✓ Venue deposit release initiated                              ║
║ ✓ Balance payment reminders scheduled                          ║
╚════════════════════════════════════════════════════════════════╝
    `);

    let emailsSent = 0;
    let emailsSkipped = 0;
    // A venue slot time: house rules and each booking's refund policy (122.5).
    const slotOfEvent = await loadSlotOfEvent(experience as any);

    for (const booking of bookings) {
      try {
        if (await hasEmailBeenSentSuccessfully(booking.id, 'mvg_confirmed')) {
          console.log(`📧 [IDEMPOTENT] MVG confirmed email already sent for booking ${booking.id}`);
          emailsSkipped++;
          continue;
        }

        const user = await storage.getUser(booking.userId);
        if (!user || !user.email) {
          console.warn(`Cannot send MVG confirmed email: no email for user ${booking.userId}`);
          continue;
        }

        const email = this.renderBookingConfirmedEmail({
          to: user.email,
          userFirstName: user.firstName,
          experience,
          booking,
          growthFooterData: await participantGrowthFooterData(booking.userId, experience),
          slotNotes: slotBookingNotes(slotOfEvent, booking as any),
        });

        const result = await sendEmailOnce({
          eventKey: `mvg_confirmed:${booking.id}`,
          emailType: 'mvg_confirmed',
          to: user.email,
          subject: email.subject,
          text: email.text,
          html: email.html,
        });
        if (result.duplicate) {
          emailsSkipped++;
          continue;
        }
        await recordEmailSent(booking.id, 'mvg_confirmed', user.email, result.success, result.error);
        if (result.success) emailsSent++;

        this.logNotification({
          type: 'mvg_confirmed',
          experienceId: experience.id,
          experienceTitle: experience.title,
          userId: booking.userId,
          userEmail: user.email,
          data: {
            bookingId: booking.id,
            location: experience.location,
            startDate: experience.startDate,
            endDate: experience.endDate,
            depositAmount: booking.depositAmount,
            balanceAmount: booking.balanceAmount,
            balanceDueDate: booking.balanceDueDate,
            totalParticipants: bookings.length,
          }
        });

      } catch (error: any) {
        console.error(`Error sending MVG confirmed notification to user ${booking.userId}:`, error.message);
      }
    }

    console.log(`📧 [MVG CONFIRMED] Sent ${emailsSent} emails, skipped ${emailsSkipped} (already sent)`);
  }

  async sendMVGFailedNotification(
    experience: Experience, 
    refundedBookings: Booking[], 
    cancelledBookings: Booking[] = [], 
    failedRefundBookings: Booking[] = []
  ): Promise<void> {
    const totalBookings = refundedBookings.length + cancelledBookings.length + failedRefundBookings.length;
    console.log(`
╔════════════════════════════════════════════════════════════════╗
║        ⚠️  MVG FAILED - MINIMUM NOT REACHED ⚠️                ║
╠════════════════════════════════════════════════════════════════╣
║ Experience: ${experience.title.padEnd(50)} ║
║ Location: ${experience.location.padEnd(52)} ║
║ Participants: ${totalBookings.toString().padEnd(47)} ║
║ Minimum Required: ${(experience.minimumParticipants || 0).toString().padEnd(41)} ║
╠════════════════════════════════════════════════════════════════╣
║ AUTOMATED ACTIONS:                                             ║
║ ✓ Deposits refunded: ${refundedBookings.length.toString().padEnd(42)} ║
║ ✓ Bookings cancelled: ${cancelledBookings.length.toString().padEnd(41)} ║
║ ⚠ Refunds failed: ${failedRefundBookings.length.toString().padEnd(44)} ║
║ ✓ Participants notified                                        ║
╚════════════════════════════════════════════════════════════════╝
    `);

    let emailsSent = 0;
    let emailsSkipped = 0;

    const sendFailedEmail = async (booking: Booking, wasRefunded: boolean, refundFailed: boolean = false) => {
      try {
        if (await hasEmailBeenSentSuccessfully(booking.id, 'mvg_failed')) {
          console.log(`📧 [IDEMPOTENT] MVG failed email already sent for booking ${booking.id}`);
          emailsSkipped++;
          return;
        }

        const user = await storage.getUser(booking.userId);
        if (!user || !user.email) {
          console.warn(`Cannot send MVG failed email: no email for user ${booking.userId}`);
          return;
        }

        let subject: string;
        let textContent: string;
        let htmlContent: string | undefined;

        if (refundFailed) {
          subject = `Important: Issue with your refund for ${experience.title}`;
          textContent = `
Hi ${user.firstName || 'there'},

⚠️ We encountered an issue processing your refund of ${formatCurrency(booking.amount)}.
Our team has been notified and will process your refund manually within 3-5 business days.
If you don't see your refund after 5 business days, please contact us.

The Great. Team
          `.trim();
        } else {
          subject = `Update on ${experience.title}: Minimum group not reached`;
          // What the buyer paid. `depositAmount` is 0 on a ticket paid in full,
          // which is how the mail came to say "$0.00" (66.15).
          const amountRefunded = wasRefunded ? booking.amount : 0;
          const bodyText = `Hey ${user.firstName || 'there'}, unfortunately, we didn't quite reach the minimum group size needed to make ${experience.title} happen this time. Your booking has been cancelled, and a full refund of ${formatCurrency(amountRefunded)} has been automatically sent back to your card. It usually shows on your statement within 5 to 10 business days. Don't worry, there are plenty of other events forming right now!`;
          const email = renderBaseEmail({
            to: user.email,
            bodyText,
            cta: { label: 'Explore events', href: `${APP_BASE_URL}/experiences` },
            preheader: `${experience.title} did not reach its minimum group size.`,
            growthFooterContext: 'participant',
          });
          textContent = email.text;
          htmlContent = email.html;
        }

        const result = await sendEmailOnce({
          eventKey: `mvg_failed:${booking.id}`,
          emailType: 'mvg_failed',
          to: user.email,
          subject,
          text: textContent,
          html: htmlContent,
        });
        if (result.duplicate) {
          emailsSkipped++;
          return;
        }
        await recordEmailSent(booking.id, 'mvg_failed', user.email, result.success, result.error);
        if (result.success) emailsSent++;

        this.logNotification({
          type: 'mvg_failed',
          experienceId: experience.id,
          experienceTitle: experience.title,
          userId: booking.userId,
          userEmail: user.email,
          data: {
            bookingId: booking.id,
            refundAmount: booking.depositAmount,
            minimumRequired: experience.minimumParticipants,
            actualParticipants: totalBookings,
            wasRefunded,
            refundFailed,
          }
        });

      } catch (error: any) {
        console.error(`Error sending MVG failed notification to user ${booking.userId}:`, error.message);
      }
    };

    for (const booking of refundedBookings) {
      await sendFailedEmail(booking, true, false);
    }

    for (const booking of cancelledBookings) {
      await sendFailedEmail(booking, false, false);
    }

    for (const booking of failedRefundBookings) {
      await sendFailedEmail(booking, true, true);
    }

    console.log(`📧 [MVG FAILED] Sent ${emailsSent} emails, skipped ${emailsSkipped} (already sent)`);
  }

  /**
   * The attendee's receipt for cancelling their own booking.
   *
   * Says only what actually happened to their money: a refund and a released
   * card hold read differently on a bank statement, and someone told "refunded"
   * for a hold that simply disappears will go looking for money that was
   * never taken.
   */
  async sendBookingCancelledEmail(opts: {
    to: string;
    firstName?: string | null;
    eventName: string;
    outcome: 'cancelled' | 'hold_released' | 'refunded';
    amountLabel: string;
    /**
     * Part of the payment Stripe would not return automatically. Said in the
     * receipt so the attendee has it in writing that the rest is still owed.
     */
    amountOutstandingLabel?: string | null;
    /**
     * A card hold that could not be released straight away. Not money owed —
     * it lapses on its own — but worth having in writing for when it still
     * shows on the statement.
     */
    notice?: string | null;
    bookingId: string;
  }): Promise<EmailSendResult> {
    const moneyLine = opts.outcome === 'refunded'
      ? `We've refunded ${opts.amountLabel} to the card you paid with. Refunds usually take 5-10 business days to show on your statement.`
      : opts.outcome === 'hold_released'
        ? `The ${opts.amountLabel} hold on your card has been released, so you will not be charged. Your bank may take 5-10 business days to remove it from your statement.`
        : `Nothing was charged for this booking, so there is nothing to refund.`;
    const outstandingLine = opts.amountOutstandingLabel
      ? ` We couldn't return the remaining ${opts.amountOutstandingLabel} automatically. It has been flagged to our team, who will return it to you.`
      : '';
    const noticeLine = opts.notice ? ` ${opts.notice}` : '';
    const subject = `Your booking for ${opts.eventName} is cancelled`;
    const bodyText = `Hi ${opts.firstName || 'there'}, your booking for ${opts.eventName} has been cancelled. ${moneyLine}${outstandingLine}${noticeLine}`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      receiptRows: opts.outcome === 'cancelled'
        ? undefined
        : [{ label: opts.outcome === 'refunded' ? 'Refunded' : 'Hold released', value: opts.amountLabel }],
      cta: { label: 'View My Bookings', href: `${APP_BASE_URL}/my-bookings` },
      preheader: `Your booking for ${opts.eventName} has been cancelled.`,
      growthFooterContext: 'none',
    });
    return sendEmailOnce({
      eventKey: `booking_cancelled:${opts.bookingId}`,
      emailType: 'booking_cancelled',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
  }

  /**
   * Tells the organiser a place has opened up. Short and factual — the
   * organiser needs to know the seat is free and whether the money left with
   * it, not why the attendee changed their mind.
   */
  async sendBookingCancelledOrganiserEmail(opts: {
    to: string;
    organiserFirstName?: string | null;
    attendeeName: string;
    eventName: string;
    ticketQuantity: number;
    outcome: 'cancelled' | 'hold_released' | 'refunded';
    amountLabel: string;
    bookingId: string;
  }): Promise<EmailSendResult> {
    const tickets = opts.ticketQuantity === 1 ? '1 ticket' : `${opts.ticketQuantity} tickets`;
    const moneyLine = opts.outcome === 'refunded'
      ? ` Their payment of ${opts.amountLabel} was refunded, so it is no longer part of this event's earnings.`
      : opts.outcome === 'hold_released'
        ? ` Their card hold of ${opts.amountLabel} was released; it had not been charged.`
        : '';
    const subject = `A booking for ${opts.eventName} was cancelled`;
    const bodyText = `Hi ${opts.organiserFirstName || 'there'}, ${opts.attendeeName} has cancelled their booking for ${opts.eventName} (${tickets}), so ${opts.ticketQuantity === 1 ? 'that place is' : 'those places are'} free again.${moneyLine}`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'Open Your Dashboard', href: creatorDashboardUrl() },
      preheader: `${opts.attendeeName} cancelled a booking for ${opts.eventName}.`,
      growthFooterContext: 'none',
    });
    return sendEmailOnce({
      eventKey: `booking_cancelled_organiser:${opts.bookingId}`,
      emailType: 'booking_cancelled_organiser',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
  }

  async sendDepositCreatedNotification(userId: string, experience: Experience, booking: Booking): Promise<void> {
    await this.sendBookingCreatedEmail(userId, experience, booking);
  }

  async sendCreatorNewMemberNotification(creatorId: string, experience: Experience, newUserId: string, bookingId?: string): Promise<void> {
    try {
      const creator = await storage.getUser(creatorId);
      if (!creator || !creator.email) {
        console.warn(`Cannot send creator new-member email: no email for creator ${creatorId}`);
        return;
      }
      const newUser = await storage.getUser(newUserId);
      const newUserName = newUser?.firstName ? `${newUser.firstName}${newUser.lastName ? ' ' + newUser.lastName[0] + '.' : ''}` : 'Someone new';

      const currentCount = experience.currentParticipants ?? 0;
      const targetCapacity = experience.maxParticipants || experience.minimumParticipants || currentCount;
      const subject = `Cha-ching! New booking for ${experience.title} 🎉`;
      const bodyText = `Hey ${creator.firstName || 'there'}, ${newUserName} just secured their spot for ${experience.title}. Head over to the Community Hub to welcome them!`;
      const email = renderBaseEmail({
        to: creator.email,
        bodyText,
        receiptRows: [
          { label: 'Progress', value: `${currentCount} / ${targetCapacity}` },
        ],
        cta: { label: 'Welcome Them in the Hub', href: communityHubUrl() },
        preheader: `${newUserName} just booked ${experience.title}.`,
        growthFooterContext: 'creator_venue',
      });

      const result = bookingId
        ? await sendEmailOnce({
            eventKey: `creator_new_booking:${bookingId}`,
            emailType: 'creator_new_booking',
            to: creator.email,
            subject,
            text: email.text,
            html: email.html,
          })
        : await sendEmail(creator.email, subject, email.text, email.html);
      if (result.success) {
        console.log(`📧 [CREATOR NOTIF] Sent new-member email to creator ${creator.email} for experience ${experience.id}`);
      }
    } catch (error: any) {
      console.error(`Error sending creator new-member email:`, error.message);
    }
  }

  /**
   * A venue slot was booked (Tim, 122.6): to the venue, with the person's full
   * name and email, the date and time, the people, add-ons and amount, and a
   * button to the guest list of that date. Venues copy these bookings into
   * their own system by hand for now, so it goes through the delivery ledger:
   * once per booking and recipient, retried when the provider fails.
   * The content is built by server/slotVenueMails.ts.
   */
  async sendSlotVenueBookingEmail(opts: {
    to: string;
    recipientName?: string | null;
    subject: string;
    intro: string;
    rows: EmailReceiptRow[];
    infoBlocks?: EmailInfoBlock[];
    cta: { label: string; path: string };
    eventKey: string;
  }): Promise<EmailSendResult> {
    const email = renderBaseEmail({
      to: opts.to,
      bodyText: `Hi ${opts.recipientName?.trim() || 'there'},\n\n${opts.intro}`,
      receiptRows: opts.rows,
      infoBlocks: opts.infoBlocks,
      cta: { label: opts.cta.label, href: `${APP_BASE_URL}${opts.cta.path}` },
      preheader: opts.intro.slice(0, 120),
      growthFooterContext: 'none',
    });
    const result = await sendEmailOnce({
      eventKey: opts.eventKey,
      emailType: 'slot_venue_new_booking',
      category: 'transactional',
      to: opts.to,
      subject: opts.subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send the venue booking email');
    }
    return result;
  }

  async sendRoleApplicationReceivedEmail(opts: {
    assignmentId: string;
    creatorId: string;
    applicantId: string;
    experience: Experience;
    roleName: string;
  }): Promise<void> {
    const [creator, applicant] = await Promise.all([
      storage.getUser(opts.creatorId),
      storage.getUser(opts.applicantId),
    ]);
    if (!creator?.email) return;

    const applicantName = [applicant?.firstName, applicant?.lastName].filter(Boolean).join(' ') || 'A participant';
    const subject = `New ${opts.roleName} application - ${opts.experience.title}`;
    const textContent = `
Hi ${creator.firstName || 'there'},

${applicantName} applied for the ${opts.roleName} role on "${opts.experience.title}".

Review and approve or decline the application in your Creator Dashboard:
${APP_BASE_URL}/creator-dashboard

The Great. Team
    `.trim();
    const result = await sendEmailOnce({
      eventKey: notificationEventKey(
        'role_application_received',
        opts.assignmentId,
      ),
      emailType: 'role_application_received',
      to: creator.email,
      subject,
      text: textContent,
    });
    if (!result.success) throw new Error(result.error || 'Failed to send role application email');
  }

  async sendRoleApplicationConfirmationEmail(opts: {
    assignmentId: string;
    applicantId: string;
    experience: Experience;
    roleName: string;
  }): Promise<void> {
    const applicant = await storage.getUser(opts.applicantId);
    if (!applicant?.email) return;

    const subject = `Application received - ${opts.roleName} at ${opts.experience.title}`;
    const bodyText = `Hi ${applicant.firstName || 'there'},\n\nWe've received your application. The creator will review it and you'll receive another email when they make a decision.`;
    const email = renderBaseEmail({
      to: applicant.email,
      bodyText,
      receiptRows: [
        { label: 'Experience', value: opts.experience.title },
        { label: 'Role', value: opts.roleName },
        { label: 'Status', value: 'Pending review' },
      ],
      cta: { label: 'View My Gigs', href: `${APP_BASE_URL}/user-dashboard?tab=my-gigs` },
      preheader: `Your ${opts.roleName} application is pending review.`,
    });
    const result = await sendEmailOnce({
      eventKey: notificationEventKey(
        'role_application_confirmation',
        opts.assignmentId,
      ),
      emailType: 'role_application_confirmation',
      to: applicant.email,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) throw new Error(result.error || 'Failed to send role application confirmation');
  }

  async sendRoleApplicationResolvedEmail(opts: {
    assignmentId: string;
    applicantId: string;
    experience: Experience;
    roleName: string;
    status: 'confirmed' | 'declined';
  }): Promise<void> {
    const applicant = await storage.getUser(opts.applicantId);
    if (!applicant?.email) return;

    const approved = opts.status === 'confirmed';
    const subject = `${approved ? 'Role confirmed' : 'Role application update'} - ${opts.experience.title}`;
    const textContent = `
Hi ${applicant.firstName || 'there'},

Your application for the ${opts.roleName} role on "${opts.experience.title}" was ${approved ? 'approved' : 'declined'}.

${approved ? 'You are now confirmed for this role. Open the event page for the latest experience details.' : 'You can browse other open roles and gigs in the Community Hub.'}

${approved ? `${APP_BASE_URL}/experience/${(opts.experience as any).slug || opts.experience.id}` : `${APP_BASE_URL}/community-hub`}

The Great. Team
    `.trim();
    const result = await sendEmailOnce({
      eventKey: notificationEventKey(
        'role_application_resolved',
        opts.assignmentId,
        opts.status,
      ),
      emailType: 'role_application_resolved',
      to: applicant.email,
      subject,
      text: textContent,
    });
    if (!result.success) throw new Error(result.error || 'Failed to send role resolution email');
  }

  async sendExternalVenueInvitation(event: {
    creatorId?: string | null;
    title?: string | null;
    startDate?: Date | string | null;
    location?: string | null;
    manualVenueName?: string | null;
    manualVenueAddress?: string | null;
    manualVenueContactName?: string | null;
    manualVenueEmail?: string | null;
    manualVenuePropertyUrl?: string | null;
    venueTargetDeal?: string | null;
    venueTargetDealValue?: string | number | null;
    venueBarterTerms?: string | null;
    venueCommitmentFee?: string | number | null;
    proposedTerms?: Record<string, any>;
    currency?: string | null;
    maxParticipants?: number | string | null;
    ticketSkus?: any[] | null;
    /** Token for the private claim link. Without it there is nowhere to send them. */
    inviteToken?: string | null;
    /**
     * Set when a creator asks for the invitation to go out again. Delivery is
     * keyed on the event, so a resend that reused the original key would be
     * filed as a duplicate and silently dropped — which is exactly the failure
     * a venue reporting "I never got it" is asking us to fix.
     */
    resendKey?: string | null;
  }): Promise<void> {
    if (!event.manualVenueEmail) return;

    const creator = event.creatorId ? await storage.getUser(event.creatorId) : undefined;
    const creatorProfile = await loadOrganiserProfile(storage, event.creatorId);
    const partnerName = event.manualVenueContactName?.trim() || event.manualVenueName?.trim() || 'there';
    // Community or brand name first, then the person (Tim, 27 Nov, point 6).
    const creatorName = organiserDisplayName(creator, creatorProfile).replace(/^The organiser$/, 'the creator');

    // The shared vocabulary spells the deal out — the local label map this
    // replaced knew nothing about per-head or per-room-per-night deals and
    // printed their raw keys at the venue.
    const proposedModel = normalizeVenueDealModel(event.venueTargetDeal);
    const proposedTerms = event.proposedTerms || venueInviteTerms(event);
    const dealSummary = proposedModel
      ? formatVenueDealSummary(proposedModel, proposedTerms, event.currency)
      : 'To be agreed';

    // The claim screen is the point of the email — it is where the venue signs
    // up, claims their space and answers the deal. Only fall back to the public
    // event page if no invite token was created.
    const reviewUrl = event.inviteToken
      ? `${APP_BASE_URL}/venue-invite/${event.inviteToken}`
      : experienceDetailsUrl(String((event as any).slug || (event as any).id || ''));

    await this.sendExternalPartnerInviteEmail({
      to: event.manualVenueEmail,
      partnerName,
      creatorName,
      eventName: event.title || 'A Great. experience',
      eventSlugOrId: (event as any).slug || (event as any).id || '',
      proposedTerms: dealSummary,
      capacity: describeEventCapacity(resolveEventCapacity(event)),
      ticketLines: summariseTicketTypes(event.ticketSkus, event.currency),
      reviewUrl,
      ctaLabel: event.inviteToken ? 'Review & Claim Your Venue' : 'Review the Offer',
      eventKey: event.resendKey
        ? notificationEventKey('external_venue_invite_resend', (event as any).id, event.manualVenueEmail, event.resendKey)
        : notificationEventKey('external_venue_invite', (event as any).id, event.manualVenueEmail),
    });
  }

  async sendExternalPartnerInviteEmail(opts: {
    to: string;
    partnerName?: string | null;
    creatorName?: string | null;
    eventName: string;
    eventSlugOrId?: string | null;
    proposedTerms?: string | null;
    /** e.g. "60 spots" — what the deal's percentage is a percentage of. */
    capacity?: string | null;
    /** The ticket types on sale, so the partner can do their own arithmetic. */
    ticketLines?: InviteTicketLine[];
    reviewUrl?: string | null;
    ctaLabel?: string;
    eventKey?: string;
  }): Promise<void> {
    const subject = `Private Invite: Partner with us on ${opts.eventName}`;
    const ticketLines = opts.ticketLines || [];
    const bodyText = `Hello ${opts.partnerName?.trim() || 'there'}, you've been invited by ${opts.creatorName?.trim() || 'the creator'} to partner on an upcoming experience: ${opts.eventName}. They have proposed a specific collaboration deal and would love to work with you. Click below to view the event details and review the offer!`;

    // Capacity and ticket prices sit beside the deal because a share of ticket
    // sales means nothing without them. No projection is offered — the partner
    // has the two numbers and can work out the value themselves.
    const receiptRows: EmailReceiptRow[] = [];
    if (opts.capacity) receiptRows.push({ label: 'Event Capacity', value: opts.capacity });
    if (opts.proposedTerms) receiptRows.push({ label: 'Proposed Deal', value: opts.proposedTerms });
    for (const line of ticketLines) {
      receiptRows.push({ label: `Ticket · ${line.name}`, value: line.price });
    }

    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      receiptRows: receiptRows.length ? receiptRows : undefined,
      cta: {
        label: opts.ctaLabel || 'Review the Offer',
        href: opts.reviewUrl || (opts.eventSlugOrId ? experienceDetailsUrl(String(opts.eventSlugOrId)) : partnerDashboardUrl()),
      },
      preheader: `Private invite to partner on ${opts.eventName}.`,
      growthFooterContext: 'none',
    });

    const result = await sendEmailOnce({
      eventKey: opts.eventKey || notificationEventKey('external_partner_invite', opts.to, opts.eventSlugOrId, opts.proposedTerms),
      emailType: 'external_partner_invite',
      category: 'marketing',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send external partner invitation');
    }
  }

  async sendPromotionExternalInvitations(event: {
    creatorId?: string | null;
    title?: string | null;
    startDate?: Date | string | null;
    location?: string | null;
    currency?: string | null;
    promotionDealType?: string | null;
    influencerCommissionPct?: string | number | null;
    promotionMilestoneAttendeeTarget?: string | number | null;
    promotionMilestoneRewardTickets?: string | number | null;
    promotionBrandPitch?: string | null;
    promotionSponsorshipAmount?: string | number | null;
    maxParticipants?: number | string | null;
    ticketSkus?: any[] | null;
    promotionExternalInvites?: Array<{
      email?: string | null;
      name?: string | null;
      website?: string | null;
    }> | null;
  }): Promise<number> {
    const invites = Array.isArray(event.promotionExternalInvites)
      ? event.promotionExternalInvites.filter((invite) => invite?.email)
      : [];
    if (invites.length === 0) return 0;

    const dealSummary = (() => {
      switch (event.promotionDealType) {
        case 'commission_per_ticket':
          return `Commission per Ticket: ${event.influencerCommissionPct || 0}% per ticket sold.`;
        case 'milestone_barter':
          return `Bring people, get a reward: bring ${event.promotionMilestoneAttendeeTarget || 'X'} attendees and earn ${event.promotionMilestoneRewardTickets || 1} free ticket(s).`;
        case 'brand_barter':
          return `Goods for exposure: ${event.promotionBrandPitch || 'Goods or kit in exchange for exposure.'}`;
        case 'financial_sponsorship':
          return `Financial Sponsorship: ${String(event.currency || 'eur').toUpperCase()} ${event.promotionSponsorshipAmount || 0} for exposure.`;
        default:
      return 'A creator would like to discuss a promotion partnership for this experience.';
      }
    })();

    const creator = event.creatorId ? await storage.getUser(event.creatorId) : undefined;
    const creatorName = [creator?.firstName, creator?.lastName].filter(Boolean).join(' ') || 'the creator';
    // A promoter on commission is being asked to sell these tickets, so the
    // prices and the size of the room are the deal's real terms.
    const capacity = describeEventCapacity(resolveEventCapacity(event));
    const ticketLines = summariseTicketTypes(event.ticketSkus, event.currency);
    let sentCount = 0;
    for (const invite of invites) {
      // The deal row (and its claim token) is created by syncDirectPromotionDeals
      // before publish reaches this point. Link the email at the claim page —
      // dropping the partner on the public event page gave them nothing to do
      // but buy a ticket.
      const deal = (event as any).id
        ? await storage.getPromotionDealForExperienceEmail((event as any).id, invite.email!)
        : undefined;

      await this.sendExternalPartnerInviteEmail({
        to: invite.email!,
        partnerName: invite.name,
        creatorName,
        eventName: event.title || 'A Great. experience',
        eventSlugOrId: (event as any).slug || (event as any).id || '',
        proposedTerms: dealSummary,
        capacity,
        ticketLines,
        reviewUrl: deal?.inviteToken ? partnerInviteUrl(deal.inviteToken) : undefined,
        ctaLabel: deal?.inviteToken ? 'Review & Accept the Deal' : undefined,
        eventKey: notificationEventKey('external_promotion_invite', (event as any).id, invite.email),
      });
      sentCount += 1;
    }

    return sentCount;
  }

  // ── Digital Handshake emails ──────────────────────────────────────────────
  // One shared layout for every handshake email (proposal, counter, acceptance,
  // decline). Every email carries a View Event Details link so the receiving
  // party can read the full event page before acting on the terms.
  private async sendHandshakeEmail(opts: {
    to: string;
    recipientName?: string | null;
    subject: string;
    headline: string;
    detailLines?: string[];
    experienceTitle: string;
    experienceSlugOrId: string;
    ctaNote?: string;
  }): Promise<void> {
    const details = (opts.detailLines || []).filter(Boolean).join('\n');
    const textContent = `
Hi ${opts.recipientName?.trim() || 'there'},

${opts.headline}

📍 Event: ${opts.experienceTitle}
${details}

View Event Details: ${experienceDetailsUrl(opts.experienceSlugOrId)}

${opts.ctaNote || 'Log in to your Great. dashboard to respond.'}

The Great. Team
    `.trim().replace(/\n{3,}/g, '\n\n');

    const result = await sendEmailOnce({
      eventKey: notificationEventKey(
        'digital_handshake',
        opts.to,
        opts.subject,
        opts.experienceSlugOrId,
        details,
        opts.ctaNote,
      ),
      emailType: 'digital_handshake',
      to: opts.to,
      subject: opts.subject,
      text: textContent,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send handshake email');
    }
  }

  private async sendDealEngineEmail(opts: {
    to: string;
    subject: string;
    bodyText: string;
    experienceTitle: string;
    dealSummary?: string | null;
    message?: string | null;
    cta?: { label: string; href: string };
    growthFooterContext?: GrowthFooterContext;
  }): Promise<void> {
    const receiptRows: EmailReceiptRow[] = [
      { label: 'Event', value: opts.experienceTitle },
    ];
    if (opts.dealSummary) {
      receiptRows.push({ label: 'Deal Summary', value: opts.dealSummary });
    }
    if (opts.message) {
      receiptRows.push({ label: 'Message', value: `"${opts.message}"` });
    }

    const email = renderBaseEmail({
      to: opts.to,
      bodyText: opts.bodyText,
      receiptRows,
      cta: opts.cta || { label: 'View & Respond to Offer', href: partnerDashboardUrl() },
      preheader: `${opts.experienceTitle} has a pending deal update.`,
      growthFooterContext: opts.growthFooterContext || 'none',
    });

    const result = await sendEmailOnce({
      eventKey: notificationEventKey(
        'deal_engine',
        opts.to,
        opts.subject,
        opts.bodyText,
        opts.dealSummary,
        opts.message,
      ),
      emailType: 'deal_engine',
      to: opts.to,
      subject: opts.subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send deal engine email');
    }
  }

  // Direct offer (Options A & B) landed in a partner's Offers tab.
  async sendPromotionOfferReceivedEmail(opts: {
    to: string;
    recipientName?: string | null;
    senderName?: string | null;
    experienceTitle: string;
    experienceSlugOrId: string;
    dealType?: string | null;
    terms?: Record<string, any> | null;
    currency?: string | null;
    message?: string | null;
  }): Promise<void> {
    const senderName = opts.senderName?.trim() || 'the creator';
    await this.sendDealEngineEmail({
      to: opts.to,
      subject: `Action Required: New offer received for ${opts.experienceTitle}`,
      bodyText: `You have a new pending deal on the table for ${opts.experienceTitle} from ${senderName}.`,
      dealSummary: formatPromotionDealSummary(opts.dealType, opts.terms, opts.currency),
      message: opts.message,
      experienceTitle: opts.experienceTitle,
      cta: { label: 'View & Respond to Offer', href: partnerDashboardUrl() },
      growthFooterContext: 'none',
    });
  }

  // Partner accepted/declined a direct offer, or accepted marketplace baseline terms.
  async sendPromotionOfferResponseEmail(opts: {
    to: string;
    recipientName?: string | null;
    partnerName?: string | null;
    experienceTitle: string;
    experienceSlugOrId: string;
    action: 'accepted' | 'declined';
    dealType?: string | null;
    terms?: Record<string, any> | null;
    currency?: string | null;
  }): Promise<void> {
    const partner = opts.partnerName?.trim() || 'A partner';
    await this.sendDealEngineEmail({
      to: opts.to,
      subject: opts.action === 'accepted'
        ? `Action Required: New offer received for ${opts.experienceTitle}`
        : `${partner} declined your promotion deal for ${opts.experienceTitle}`,
      bodyText: opts.action === 'accepted'
        ? `You have a new pending deal on the table for ${opts.experienceTitle} from ${partner}.`
        : `${partner} declined the Digital Handshake deal for ${opts.experienceTitle}.`,
      dealSummary: formatPromotionDealSummary(opts.dealType, opts.terms, opts.currency),
      experienceTitle: opts.experienceTitle,
      cta: { label: 'View & Respond to Offer', href: creatorDashboardUrl() },
      growthFooterContext: 'creator_venue',
    });
  }

  // Marketplace bid (Option C): a partner countered the creator's baseline terms.
  async sendPromotionCounterReceivedEmail(opts: {
    to: string;
    recipientName?: string | null;
    partnerName?: string | null;
    experienceTitle: string;
    experienceSlugOrId: string;
    dealType?: string | null;
    terms?: Record<string, any> | null;
    currency?: string | null;
    message?: string | null;
  }): Promise<void> {
    const partner = opts.partnerName?.trim() || 'A partner';
    await this.sendDealEngineEmail({
      to: opts.to,
      subject: `Action Required: New offer received for ${opts.experienceTitle}`,
      bodyText: `You have a new pending deal on the table for ${opts.experienceTitle} from ${partner}.`,
      dealSummary: formatPromotionDealSummary(opts.dealType, opts.terms, opts.currency),
      message: opts.message,
      experienceTitle: opts.experienceTitle,
      cta: { label: 'View & Respond to Offer', href: creatorDashboardUrl() },
      growthFooterContext: 'creator_venue',
    });
  }

  // Creator resolved a partner's counter offer.
  async sendPromotionCounterResolvedEmail(opts: {
    to: string;
    recipientName?: string | null;
    experienceTitle: string;
    experienceSlugOrId: string;
    action: 'accepted' | 'declined';
    dealType?: string | null;
    terms?: Record<string, any> | null;
    currency?: string | null;
  }): Promise<void> {
    if (opts.action === 'accepted') {
      await this.sendPartnershipConfirmedEmail({
        to: opts.to,
        partnerName: opts.recipientName,
        eventName: opts.experienceTitle,
        dealSummary: promotionDealValue(opts.dealType, opts.terms, opts.currency),
      });
      return;
    }

    await this.sendHandshakeEmail({
      to: opts.to,
      recipientName: opts.recipientName,
      subject: `Your counter offer was ${opts.action} — ${opts.experienceTitle}`,
      headline: `The creator has ${opts.action} your counter offer for "${opts.experienceTitle}".`,
      detailLines: [`🤝 Deal: ${formatPromotionDealSummary(opts.dealType, opts.terms, opts.currency)}`],
      experienceTitle: opts.experienceTitle,
      experienceSlugOrId: opts.experienceSlugOrId,
      ctaNote: String(opts.action) === 'accepted'
        ? opts.dealType === 'financial_sponsorship'
          ? 'Your terms are approved. Open the Experience Pool to complete the sponsorship payment.'
          : 'Your tracking link is ready in your dashboard — you can start promoting now.'
        : 'You can accept the original baseline terms or browse other experiences in the pool.',
    });
  }

  async sendPartnershipConfirmedEmail(opts: {
    to: string;
    partnerName?: string | null;
    eventName: string;
    dealSummary?: string | null;
    dashboardUrl?: string | null;
    trackingLink?: string | null;
    eventKey?: string;
  }): Promise<void> {
    const subject = 'Partnership Confirmed! Here is your tracking link 🔗';
    const bodyText = `It's official! Your partnership terms for ${opts.eventName} have been locked in. You are all set to start promoting and earning.`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      receiptRows: opts.dealSummary ? [{ label: 'Deal Summary', value: opts.dealSummary }] : undefined,
      cta: { label: 'View My Dashboard', href: opts.dashboardUrl || partnerDashboardUrl() },
      preheader: `Your partnership for ${opts.eventName} is confirmed.`,
      growthFooterContext: 'partner',
      growthFooterData: {
        b2bDealValue: opts.dealSummary || 'agreed',
        brandRefLink: opts.trackingLink || opts.dashboardUrl || partnerDashboardUrl(),
      },
    });

    const result = await sendEmailOnce({
      eventKey: opts.eventKey || notificationEventKey('partnership_confirmed', opts.to, opts.eventName, opts.dealSummary),
      emailType: 'partnership_confirmed',
      to: opts.to,
      subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send partnership confirmation email');
    }
  }

  async sendOpenRoleReferralAlertEmail(opts: {
    to: string;
    userFirstName?: string | null;
    roleName: string;
    city: string;
    eventName: string;
    eventSlugOrId: string;
    referralUrl: string;
    eventKey?: string;
  }): Promise<EmailSendResult> {
    const subject = `We're looking for a ${opts.roleName} in ${opts.city} 📍 (Know someone?)`;
    const bodyText = `Hey ${opts.userFirstName || 'there'}, a new experience (${opts.eventName}) is happening in ${opts.city} and the host is looking for a ${opts.roleName} to join the crew! Got the skills? Check out the details and submit your offer to take the gig. Not your thing? Share your personal tracking link with a friend who fits the bill—if they take the gig or book a ticket, you'll earn your reward!`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText,
      cta: { label: 'View Role & Event Details', href: opts.referralUrl },
      preheader: `${opts.eventName} needs a ${opts.roleName} in ${opts.city}.`,
      growthFooterContext: 'participant',
    });

    const result = opts.eventKey
      ? await sendEmailOnce({
          eventKey: opts.eventKey,
          emailType: 'open_role_referral',
          category: 'marketing',
          to: opts.to,
          subject,
          text: email.text,
          html: email.html,
        })
      : await sendEmail(opts.to, subject, email.text, email.html, { category: 'marketing' });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send open role referral alert');
    }
    return result;
  }

  // Reverse Handshake: an admin-approved venue bid is now visible to the creator.
  async sendVenueBidReceivedEmail(opts: {
    to: string;
    recipientName?: string | null;
    venueName?: string | null;
    experienceTitle: string;
    experienceSlugOrId: string;
    model?: string | null;
    terms?: Record<string, any> | null;
    currency?: string | null;
    message?: string | null;
  }): Promise<void> {
    const venueName = opts.venueName || 'A venue';
    await this.sendDealEngineEmail({
      to: opts.to,
      subject: `Action Required: New offer received for ${opts.experienceTitle}`,
      bodyText: `You have a new pending deal on the table for ${opts.experienceTitle} from ${venueName}.`,
      dealSummary: formatVenueDealSummary(opts.model, opts.terms, opts.currency),
      message: opts.message,
      experienceTitle: opts.experienceTitle,
      cta: { label: 'View & Respond to Offer', href: creatorDashboardUrl() },
      growthFooterContext: 'creator_venue',
    });
  }

  /**
   * The venue has priced the extras the organiser asked about.
   *
   * Path B of add-on pricing ends here: the organiser stated expected demand
   * and no price, the venue filled in its real counter price, and the organiser
   * now needs to set their own margin on top of a number they finally have.
   * Worth an email rather than a dashboard badge — it unblocks a step they are
   * otherwise sitting waiting on.
   */
  async sendVenueAddonPricesEmail(opts: {
    to: string;
    recipientName?: string | null;
    venueName?: string | null;
    experienceTitle: string;
    experienceSlugOrId: string;
    lines: string[];
  }): Promise<void> {
    await this.sendDealEngineEmail({
      to: opts.to,
      subject: `${opts.venueName || 'The venue'} has priced your add-ons — ${opts.experienceTitle}`,
      bodyText:
        `${opts.venueName || 'The venue'} has filled in their own prices for the extras you asked about on `
        + `${opts.experienceTitle}. Set your margin on each and they are ready to sell.`,
      dealSummary: opts.lines.join(' · '),
      experienceTitle: opts.experienceTitle,
      cta: { label: 'Set your add-on margins', href: creatorDashboardUrl() },
      growthFooterContext: 'creator_venue',
    });
  }

  // Creator resolved a venue's Offer to Host bid.
  async sendVenueBidResolvedEmail(opts: {
    to: string;
    recipientName?: string | null;
    venueName?: string | null;
    experienceTitle: string;
    experienceSlugOrId: string;
    action: 'accepted' | 'declined';
    model?: string | null;
    terms?: Record<string, any> | null;
    currency?: string | null;
  }): Promise<void> {
    if (opts.action === 'accepted') {
      await this.sendDealEngineEmail({
        to: opts.to,
        subject: `Your venue offer was accepted for ${opts.experienceTitle}`,
        bodyText: `It's official! Your partnership terms for ${opts.experienceTitle} have been locked in.`,
        experienceTitle: opts.experienceTitle,
        dealSummary: formatVenueDealSummary(opts.model, opts.terms, opts.currency),
        cta: { label: 'Open Deals', href: venueDashboardUrl('active-deals') },
        growthFooterContext: 'partner',
      });
      return;
    }

    await this.sendHandshakeEmail({
      to: opts.to,
      recipientName: opts.recipientName,
      subject: `Your venue offer was ${opts.action} — ${opts.experienceTitle}`,
      headline: `The creator has ${opts.action} ${opts.venueName ? `${opts.venueName}'s` : 'your'} Offer to Host "${opts.experienceTitle}".`,
      detailLines: [`🏛️ Deal: ${formatVenueDealSummary(opts.model, opts.terms, opts.currency)}`],
      experienceTitle: opts.experienceTitle,
      experienceSlugOrId: opts.experienceSlugOrId,
      ctaNote: String(opts.action) === 'accepted'
        ? 'The event is being linked to your venue — follow its sales under Sales in your venue dashboard.'
        : 'You can offer to host other open events under Deals in your venue dashboard.',
    });
  }

  // Creator published an event linked to a platform venue — proposal lands in the
  // venue owner's Pending Offers tab.
  async sendVenueContractProposalEmail(opts: {
    to: string;
    recipientName?: string | null;
    venueName?: string | null;
    experienceTitle: string;
    experienceSlugOrId: string;
    model?: string | null;
    terms?: Record<string, any> | null;
    currency?: string | null;
  }): Promise<void> {
    await this.sendDealEngineEmail({
      to: opts.to,
      subject: `Action Required: New offer received for ${opts.experienceTitle}`,
      bodyText: `You have a new pending deal on the table for ${opts.experienceTitle} from the creator.`,
      dealSummary: formatVenueDealSummary(opts.model, opts.terms, opts.currency),
      experienceTitle: opts.experienceTitle,
      cta: { label: 'View & Respond to Offer', href: venueDashboardUrl('offers') },
      growthFooterContext: 'partner',
    });
  }

  /**
   * A step in a venue deal, to either side (Tim, points 57 and 59.3): a new
   * offer, a counter, an acceptance or a decline. The rows carry the full
   * terms, the organiser's own barter text included, built by
   * server/venueNotices.ts so the mail and the in-app notice say the same.
   */
  async sendVenueDealUpdateEmail(opts: {
    to: string;
    recipientName?: string | null;
    subject: string;
    intro: string;
    rows: EmailReceiptRow[];
    cta: { label: string; path: string };
    eventKey: string;
    growthFooterContext?: GrowthFooterContext;
  }): Promise<void> {
    const greeting = `Hi ${opts.recipientName?.trim() || 'there'},`;
    const email = renderBaseEmail({
      to: opts.to,
      bodyText: `${greeting}

${opts.intro}`,
      receiptRows: opts.rows,
      cta: { label: opts.cta.label, href: `${APP_BASE_URL}${opts.cta.path}` },
      preheader: opts.intro.slice(0, 120),
      growthFooterContext: opts.growthFooterContext ?? 'partner',
    });
    const result = await sendEmailOnce({
      eventKey: notificationEventKey('venue_deal', opts.to, opts.eventKey),
      emailType: 'deal_engine',
      to: opts.to,
      subject: opts.subject,
      text: email.text,
      html: email.html,
    });
    if (!result.success) {
      throw new Error(result.error || 'Failed to send venue deal email');
    }
  }

  // Venue owner resolved the creator's direct contract proposal.
  async sendVenueContractResolvedEmail(opts: {
    to: string;
    recipientName?: string | null;
    venueName?: string | null;
    experienceTitle: string;
    experienceSlugOrId: string;
    action: 'accepted' | 'rejected';
    reason?: string | null;
  }): Promise<void> {
    await this.sendHandshakeEmail({
      to: opts.to,
      recipientName: opts.recipientName,
      subject: `${opts.venueName || 'The venue'} ${opts.action} your event — ${opts.experienceTitle}`,
      headline: `${opts.venueName || 'The venue'} has ${opts.action} your Digital Handshake proposal for "${opts.experienceTitle}".`,
      detailLines: [opts.reason ? `💬 Reason: "${opts.reason}"` : ''],
      experienceTitle: opts.experienceTitle,
      experienceSlugOrId: opts.experienceSlugOrId,
      ctaNote: opts.action === 'accepted'
        ? 'The deal is agreed and locked. A change is a new counter offer that both of you accept.'
        : 'Your event was returned to draft — you can pick another venue and republish.',
    });
  }

  private logNotification(payload: NotificationPayload) {
    this.logs.push(payload);
    if (this.logs.length > 100) {
      this.logs.shift();
    }
  }

  getNotificationLogs(): NotificationPayload[] {
    return this.logs;
  }
}

export const notificationService = new NotificationService();

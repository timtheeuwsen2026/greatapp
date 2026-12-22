import { LISTING_HOME, type ListingKind } from "@shared/growth";
import { notificationEventKey, renderBaseEmail, sendEmailOnce } from "./notifications";

/** The mails around handing a page over (point 123). */

const PAGE_WORD: Record<ListingKind, string> = { venue: "venue page", community: "community page", promoter: "promoter page" };

async function send(input: { key: string; type: string; to: string; subject: string; body: string; label: string; href: string; preheader: string }): Promise<void> {
  const email = renderBaseEmail({
    to: input.to,
    bodyText: input.body,
    cta: { label: input.label, href: input.href },
    preheader: input.preheader,
    growthFooterContext: "none",
  });
  const result = await sendEmailOnce({ eventKey: input.key, emailType: input.type, to: input.to, subject: input.subject, text: email.text, html: email.html });
  if (!result.success) throw new Error(result.error || "The email could not be sent");
}

type Page = { id: string; kind: ListingKind; name: string; city: string };

export const growthMails = {
  /** To the owner: take your page over with this link. */
  async invite(input: { to: string; page: Page; from: string | null; url: string; at: Date }): Promise<void> {
    const who = input.from ? `${input.from} from Great` : "Great";
    await send({
      key: notificationEventKey("listing_claim_invite", input.page.id, input.to, input.at.toISOString()),
      type: "listing_claim_invite",
      to: input.to,
      subject: `${input.page.name}: your page on Great is ready`,
      body: `Hi, ${who} made a ${PAGE_WORD[input.page.kind]} for ${input.page.name} in ${input.page.city}. Take it over to edit it, answer messages and get paid. Log in or make a free account with the button below. The link works once.`,
      label: "Take over my page",
      href: input.url,
      preheader: `Take over the page of ${input.page.name}.`,
    });
  },

  /** To someone with an account: the page was added to it. */
  async assigned(input: { to: string; page: Page; from: string | null; baseUrl: string }): Promise<void> {
    const who = input.from ? `${input.from} from Great` : "Great";
    await send({
      key: notificationEventKey("listing_assigned", input.page.id, input.to),
      type: "listing_assigned",
      to: input.to,
      subject: `${input.page.name} is now in your account`,
      body: `Hi, ${who} made a ${PAGE_WORD[input.page.kind]} for ${input.page.name} in ${input.page.city} and added it to your account. You can edit it, answer messages and set up your payouts from your dashboard.`,
      label: "Open my dashboard",
      href: `${input.baseUrl}${LISTING_HOME[input.page.kind]}`,
      preheader: `${input.page.name} is now yours to manage.`,
    });
  },

  /** To a new growth manager: where to start. */
  async welcome(input: { to: string; name: string | null; cities: string[]; baseUrl: string; managerId: string }): Promise<void> {
    const cities = input.cities.join(" and ");
    await send({
      key: notificationEventKey("growth_manager_added", input.managerId, input.to),
      type: "growth_manager_added",
      to: input.to,
      subject: `You can now set up partners in ${cities}`,
      body: `Hi ${input.name?.split(" ")[0] || "there"}, you can now set up venues, communities and promoters in ${cities} on Great, and hand each page over to its owner. Log in, or make an account, with this email address to start.`,
      label: "Set up partners",
      href: `${input.baseUrl}/growth`,
      preheader: `Set up venues, communities and promoters in ${cities}.`,
    });
  },
};
export type GrowthMails = typeof growthMails;

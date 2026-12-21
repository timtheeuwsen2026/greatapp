import type { ReactNode } from "react";
import { Link } from "wouter";
import { Building } from "lucide-react";
import Navigation from "@/components/navigation";
import { normalizeImageUrl } from "@/lib/utils";
import type { WeekStripDay } from "@shared/venueOpenSlots";

/**
 * The pieces every partner profile shares (Tim, 2 Dec, boards PF1 to PF5):
 * venue, community and brand use one layout, the same as an event — name and
 * type on the left, a square photo top right, then what you can book or ask
 * for, then what they are open to, and the buttons at the bottom.
 */

export type ChipTone = "brand" | "green" | "amber" | "muted";

const CHIP_TONES: Record<ChipTone, string> = {
  brand: "bg-primary/10 text-primary",
  green: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
  amber: "bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300",
  muted: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300",
};

export function Chip({ children, tone = "brand", testId }: { children: ReactNode; tone?: ChipTone; testId?: string }) {
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded-[10px] px-2.5 py-0.5 text-xs font-bold ${CHIP_TONES[tone]}`}
      data-testid={testId}
    >
      {children}
    </span>
  );
}

export function ChipList({ items, tone = "brand" }: { items: Array<string | { label: string; tone?: ChipTone }>; tone?: ChipTone }) {
  if (!items.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item) => {
        const entry = typeof item === "string" ? { label: item, tone } : { tone, ...item };
        return <Chip key={entry.label} tone={entry.tone}>{entry.label}</Chip>;
      })}
    </div>
  );
}

export function SectionLabel({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="scroll-mt-24 text-xs font-extrabold uppercase tracking-wider text-gray-500 dark:text-gray-400">
      {children}
    </h2>
  );
}

export function Section({ label, id, children, testId }: { label: string; id?: string; children: ReactNode; testId?: string }) {
  return (
    <section className="space-y-2.5" data-testid={testId}>
      <SectionLabel id={id}>{label}</SectionLabel>
      {children}
    </section>
  );
}

export function InfoCard({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col gap-2 rounded-[14px] border bg-white px-3.5 py-3 dark:bg-gray-900 ${className}`}>
      {children}
    </div>
  );
}

export function InfoRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 text-sm">
      <span className="text-gray-500 dark:text-gray-400">{label}</span>
      <b className="text-right font-bold text-gray-950 dark:text-white">{value}</b>
    </div>
  );
}

/** A square picture, or a soft block with the first letter. */
export function SquarePhoto({ src, alt, size = "lg" }: { src?: string | null; alt: string; size?: "lg" | "md" }) {
  const image = src ? normalizeImageUrl(src) : null;
  const box = size === "lg"
    ? "h-[104px] w-[104px] rounded-[18px] sm:h-36 sm:w-36 sm:rounded-3xl"
    : "h-[88px] w-[88px] rounded-[14px]";
  return image ? (
    <img src={image} alt={alt} className={`${box} shrink-0 bg-gray-100 object-cover`} data-testid="profile-photo" />
  ) : (
    <div
      className={`${box} flex shrink-0 items-end bg-gradient-to-br from-emerald-100 to-primary/10 p-2 text-2xl font-extrabold text-primary/60`}
      aria-hidden="true"
    >
      {alt.trim().charAt(0).toUpperCase() || <Building className="h-6 w-6" />}
    </div>
  );
}

export function ProfileHeader({
  kicker,
  name,
  subline,
  photo,
  chips,
  nameTestId = "profile-name",
}: {
  kicker: string;
  name: string;
  nameTestId?: string;
  subline?: string;
  photo?: string | null;
  chips?: ReactNode;
}) {
  return (
    <header className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <p className="text-[11px] font-extrabold tracking-[0.12em] text-primary" data-testid="profile-kicker">{kicker}</p>
          <h1 className="text-2xl font-extrabold leading-tight text-gray-950 dark:text-white sm:text-3xl" data-testid={nameTestId}>
            {name}
          </h1>
          {subline && <p className="text-sm leading-snug text-gray-600 dark:text-gray-300" data-testid="profile-subline">{subline}</p>}
        </div>
        <SquarePhoto src={photo} alt={name} />
      </div>
      {chips}
    </header>
  );
}

/** The page frame: one narrow column on a phone, a little wider on desktop. */
export function ProfileFrame({ children, actions, testId }: { children: ReactNode; actions?: ReactNode; testId?: string }) {
  return (
    <div className="min-h-screen bg-[#F8F7FC] dark:bg-gray-950" data-testid={testId}>
      <Navigation />
      <main className={`mx-auto flex max-w-2xl flex-col gap-5 px-4 py-6 sm:py-10 ${actions ? "pb-28" : ""}`}>
        {children}
      </main>
      {actions && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-white/95 backdrop-blur dark:bg-gray-950/95">
          <div className="mx-auto flex max-w-2xl gap-2 px-4 py-3">{actions}</div>
        </div>
      )}
    </div>
  );
}

/** One thing you can book: a day and time on the left, the price and a button on the right. */
export function BookRow({
  title,
  sub,
  price,
  action,
  testId,
}: {
  title: string;
  sub?: string;
  /** Words, or a slot's price with the walk-in price crossed out (SlotPrice). */
  price?: ReactNode;
  action?: ReactNode;
  testId?: string;
}) {
  return (
    <div className="flex items-center gap-2.5 rounded-[14px] border bg-white px-3 py-2.5 dark:bg-gray-900" data-testid={testId}>
      <div className="min-w-0 flex-1">
        {/* Two lines too: next to the price and Book on a phone, the day and time must both read. */}
        <p className="line-clamp-2 text-sm font-extrabold text-gray-950 dark:text-white">{title}</p>
        {/* Two lines on a phone: the spots and the minimum must stay readable (Tim, 11 Dec). */}
        {sub && <p className="line-clamp-2 text-xs text-gray-600 dark:text-gray-400">{sub}</p>}
      </div>
      {price && <span className="shrink-0 text-sm font-extrabold">{price}</span>}
      {action}
    </div>
  );
}

/** "Open this week": seven days, the spots opened on each. */
export function WeekStrip({ days }: { days: WeekStripDay[] }) {
  return (
    <div className="flex gap-1.5" data-testid="week-strip">
      {days.map((day) => (
        <div key={day.day} className="flex-1 text-center">
          <div className="text-[10.5px] font-extrabold text-gray-500">{day.label}</div>
          <div
            className={`mt-1 flex h-9 items-center justify-center rounded-[9px] text-[13px] font-extrabold ${
              day.spots > 0
                ? "border-[1.5px] border-primary bg-primary/10 text-primary"
                : "border bg-white text-gray-300 dark:bg-gray-900 dark:text-gray-600"
            }`}
            aria-label={day.spots > 0 ? `${day.label}: ${day.spots} spots` : `${day.label}: nothing open`}
          >
            {day.spots > 0 ? day.spots : ""}
          </div>
        </div>
      ))}
    </div>
  );
}

export const primaryButton =
  "inline-flex h-12 flex-1 items-center justify-center rounded-[14px] bg-primary px-4 text-[15px] font-extrabold text-white hover:bg-primary/90 disabled:opacity-60";
export const secondaryButton =
  "inline-flex h-12 flex-1 items-center justify-center rounded-[14px] border border-gray-300 bg-white px-4 text-[15px] font-extrabold text-gray-950 hover:bg-gray-50 disabled:opacity-60 dark:border-gray-700 dark:bg-gray-900 dark:text-white";
export const smallButton =
  "inline-flex h-9 shrink-0 items-center rounded-[10px] bg-primary px-3.5 text-[13px] font-extrabold text-white hover:bg-primary/90 disabled:opacity-60";

/** One partner as a card in the directory (board PF5). Same card for all three kinds. */
export function PartnerCard({
  href,
  photo,
  name,
  aside,
  sub,
  chips,
  highlight,
  action,
  testId,
}: {
  href: string;
  photo?: string | null;
  name: string;
  aside?: string;
  sub?: string;
  chips?: Array<string | { label: string; tone?: ChipTone }>;
  highlight?: string;
  action?: ReactNode;
  testId?: string;
}) {
  return (
    <article className="flex gap-3 rounded-[18px] border bg-white p-3 dark:bg-gray-900" data-testid={testId}>
      <Link href={href} className="shrink-0" aria-label={name}>
        <SquarePhoto src={photo} alt={name} size="md" />
      </Link>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex justify-between gap-1.5">
          <Link href={href} className="min-w-0 truncate text-[15px] font-extrabold text-gray-950 hover:underline dark:text-white">
            {name}
          </Link>
          {aside && <span className="shrink-0 text-xs text-gray-500">{aside}</span>}
        </div>
        {sub && <p className="truncate text-[12.5px] text-gray-600 dark:text-gray-400">{sub}</p>}
        {chips && chips.length > 0 && <ChipList items={chips} />}
        {(highlight || action) && (
          <div className="mt-0.5 flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-emerald-700 dark:text-emerald-400">{highlight}</span>
            {action}
          </div>
        )}
      </div>
    </article>
  );
}

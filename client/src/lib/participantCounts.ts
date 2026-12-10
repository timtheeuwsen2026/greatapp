function toParticipantCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

export function formatMvgParticipantCount(
  currentParticipants: number,
  minimumParticipants: number,
  mvgMet: boolean,
): string {
  const current = toParticipantCount(currentParticipants);
  const minimum = toParticipantCount(minimumParticipants);

  if (mvgMet) {
    return minimum > 0
      ? `Minimum of ${minimum} reached; ${current} total joined`
      : `${current} total joined`;
  }

  if (minimum === 0) {
    return `${current} joined`;
  }

  return `${Math.min(current, minimum)} of ${minimum} joined`;
}

export function formatCapacityParticipantCount(
  currentParticipants: number,
  maxParticipants: number | null | undefined,
): string {
  const current = toParticipantCount(currentParticipants);
  const capacity = toParticipantCount(maxParticipants ?? 0);

  return capacity > 0
    ? `${current} / ${capacity} participants`
    : `${current} participants`;
}

/**
 * What the numbers of an event are, each said once (Tim, 8 Dec: "3 / 80
 * participants" next to "2 of 10 joined" read as two different totals).
 * With a minimum: "10 needed · 80 spots" (how many joined is in the group
 * progress beside it). Without: "3 joined · 80 spots".
 */
export function formatGroupNumbers(event: {
  requireMinimumParticipants?: boolean | null;
  minimumParticipants?: number | null;
  currentParticipants?: number | null;
  maxParticipants?: number | null;
}): string {
  const capacity = toParticipantCount(Number(event.maxParticipants ?? 0));
  const spots = capacity > 0 ? `${capacity} ${capacity === 1 ? "spot" : "spots"}` : null;
  const minimum = toParticipantCount(Number(event.minimumParticipants ?? 0));
  const first = event.requireMinimumParticipants && minimum > 0
    ? `${minimum} needed`
    : `${toParticipantCount(Number(event.currentParticipants ?? 0))} joined`;
  return [first, spots].filter(Boolean).join(" · ");
}

export function calculateMvgPercentage(
  currentParticipants: number,
  minimumParticipants: number,
): number {
  const current = toParticipantCount(currentParticipants);
  const minimum = toParticipantCount(minimumParticipants);

  if (minimum === 0) return 0;
  return Math.min(100, Math.round((current / minimum) * 100));
}

/**
 * One rule for an event's title and description, read by the idea builder,
 * the event builder and the publish check on the server (Tim, 11 Dec, point 1:
 * "One builder").
 *
 * Before this the idea took any title up to 120 characters, the builder any
 * title up to 255, and only publishing said "at least 10". So a short idea
 * title was refused at the very last step. Now both builders say the rule
 * under the title field, and publishing checks the same numbers.
 */

export const EVENT_TITLE_MIN = 10;
export const EVENT_TITLE_MAX = 120;
/** What publishing asks of the full description. */
export const EVENT_DESCRIPTION_MIN = 50;

function length(value: unknown): number {
  return typeof value === "string" ? value.trim().length : 0;
}

/** Null when the title is fine; otherwise one plain sentence saying what to change. */
export function titleProblem(title: unknown): string | null {
  const count = length(title);
  if (count === 0) return "Give it a title.";
  if (count < EVENT_TITLE_MIN) {
    return `Make the title at least ${EVENT_TITLE_MIN} characters. It has ${count} now.`;
  }
  if (count > EVENT_TITLE_MAX) {
    return `Keep the title to ${EVENT_TITLE_MAX} characters. It has ${count} now.`;
  }
  return null;
}

/** The rule, shown under the title field while people type: "10 to 120 characters. 7 so far." */
export function titleRuleHint(title: unknown): string {
  const count = length(title);
  const rule = `${EVENT_TITLE_MIN} to ${EVENT_TITLE_MAX} characters.`;
  return count > 0 ? `${rule} ${count} so far.` : rule;
}

/** True while the title is outside the rule, so the hint can be shown as a warning. */
export function titleOutsideRule(title: unknown): boolean {
  const count = length(title);
  return count > 0 && (count < EVENT_TITLE_MIN || count > EVENT_TITLE_MAX);
}

/** Null when the full description is long enough to publish. */
export function descriptionProblem(description: unknown): string | null {
  const count = length(description);
  if (count === 0) return "Add a description.";
  if (count < EVENT_DESCRIPTION_MIN) {
    return `Write at least ${EVENT_DESCRIPTION_MIN} characters in the description. It has ${count} now.`;
  }
  return null;
}

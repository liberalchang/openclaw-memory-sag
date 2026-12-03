/**
 * The Mail scribe's start-dialog choices, as plain state and validation. Task 6b renders the
 * controls; this module owns the defaults, the "since" domain and the options sent to start.
 */
import { defaultOptions, MAIL_SCHEDULE, type MailSince, type ScribeMode } from "./catalog.js";

export const MAIL_SINCE_CHOICES: readonly MailSince[] = ["7d", "30d", "today"];

/** The mutable choice state one Mail start dialog holds. */
export type MailFieldState = { mode: ScribeMode; since: MailSince; sent: boolean };

/** Initial Mail choices: ongoing, the last 7 days, sent mail included. */
export function mailFieldState(initial = defaultOptions("mail")): MailFieldState {
  return { mode: "ongoing", since: initial.since, sent: initial.sent };
}

/** Whether `value` is one of the "Starting from" choices. */
export function mailSinceValid(value: string): value is MailSince {
  return (MAIL_SINCE_CHOICES as readonly string[]).includes(value);
}

/** Whether `options` can start a Mail run: a known window and a boolean sent choice. */
export function mailOptionsValid(options: { since: string; sent: unknown }): boolean {
  return mailSinceValid(options.since) && typeof options.sent === "boolean";
}

/** The options a start sends, keeping the schedule an earlier automation saved. */
export function mailFieldOptions(state: MailFieldState, initial = defaultOptions("mail")) {
  return {
    since: state.since,
    sent: state.sent,
    schedule: initial.schedule ?? MAIL_SCHEDULE,
  };
}

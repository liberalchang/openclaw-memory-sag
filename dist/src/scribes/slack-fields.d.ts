/**
 * The Slack scribe's start-dialog choices, as plain state and validation. Task 6b renders the
 * controls; this module owns the defaults, the user-token/DM opt-in rules and the start options.
 */
import { type ScribeMode, type SlackSince } from "./catalog.js";
import type { AccountTokens } from "./state.js";
export declare const SLACK_SINCE_CHOICES: readonly SlackSince[];
/** The mutable choice state one Slack start dialog holds. */
export type SlackFieldState = {
    mode: ScribeMode;
    since: SlackSince;
    userToken: boolean;
    dms: boolean;
};
/** Initial Slack choices: ongoing, the last 7 days, bot channels only, no DMs. */
export declare function slackFieldState(initial?: {
    since: SlackSince;
    userToken: boolean;
    dms: boolean;
    schedule?: string;
}): SlackFieldState;
/** Whether `value` is one of the "Starting from" choices. */
export declare function slackSinceValid(value: string): value is SlackSince;
/**
 * An account without a bot token can only be read as the owner, so the user token must be turned
 * on before the scribe can start.
 */
export declare function slackNeedsUserToken(tokens?: AccountTokens): boolean;
/**
 * Whether the user-token box is disabled: the account reports no user token and the saved choice
 * is still off. A saved opt-in stays enabled so it can be turned off.
 */
export declare function slackUserTokenDisabled(tokens: AccountTokens | undefined, state: SlackFieldState): boolean;
/** Whether the choices can start a Slack run (mirrors the dialog's Start button). */
export declare function slackFieldsValid(state: SlackFieldState, tokens?: AccountTokens): boolean;
/** The options a start sends, keeping the schedule an earlier automation saved. */
export declare function slackFieldOptions(state: SlackFieldState, initial?: {
    since: SlackSince;
    userToken: boolean;
    dms: boolean;
    schedule?: string;
}): {
    since: SlackSince;
    userToken: boolean;
    dms: boolean;
    schedule: string;
};
//# sourceMappingURL=slack-fields.d.ts.map
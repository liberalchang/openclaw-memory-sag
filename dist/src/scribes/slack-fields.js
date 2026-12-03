/**
 * The Slack scribe's start-dialog choices, as plain state and validation. Task 6b renders the
 * controls; this module owns the defaults, the user-token/DM opt-in rules and the start options.
 */
import { defaultOptions, SLACK_SCHEDULE } from "./catalog.js";
export const SLACK_SINCE_CHOICES = ["7d", "30d", "today"];
/** Initial Slack choices: ongoing, the last 7 days, bot channels only, no DMs. */
export function slackFieldState(initial = defaultOptions("slack")) {
    return { mode: "ongoing", since: initial.since, userToken: initial.userToken, dms: initial.dms };
}
/** Whether `value` is one of the "Starting from" choices. */
export function slackSinceValid(value) {
    return SLACK_SINCE_CHOICES.includes(value);
}
/**
 * An account without a bot token can only be read as the owner, so the user token must be turned
 * on before the scribe can start.
 */
export function slackNeedsUserToken(tokens) {
    return tokens?.bot === false && tokens.user !== false;
}
/**
 * Whether the user-token box is disabled: the account reports no user token and the saved choice
 * is still off. A saved opt-in stays enabled so it can be turned off.
 */
export function slackUserTokenDisabled(tokens, state) {
    return tokens?.user === false && !state.userToken;
}
/** Whether the choices can start a Slack run (mirrors the dialog's Start button). */
export function slackFieldsValid(state, tokens) {
    if (!slackSinceValid(state.since)) {
        return false;
    }
    if (typeof state.userToken !== "boolean" || typeof state.dms !== "boolean") {
        return false;
    }
    return !slackNeedsUserToken(tokens) || state.userToken;
}
/** The options a start sends, keeping the schedule an earlier automation saved. */
export function slackFieldOptions(state, initial = defaultOptions("slack")) {
    return {
        since: state.since,
        userToken: state.userToken,
        dms: state.dms,
        schedule: initial.schedule ?? SLACK_SCHEDULE,
    };
}
//# sourceMappingURL=slack-fields.js.map
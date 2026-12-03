import { describe, expect, it } from "vitest";
import { defaultOptions, MAIL_SCHEDULE, SLACK_SCHEDULE } from "../src/scribes/catalog.js";
import {
  MAIL_SINCE_CHOICES,
  mailFieldOptions,
  mailFieldState,
  mailOptionsValid,
  mailSinceValid,
} from "../src/scribes/mail-fields.js";
import {
  SLACK_SINCE_CHOICES,
  slackFieldOptions,
  slackFieldState,
  slackFieldsValid,
  slackNeedsUserToken,
  slackSinceValid,
  slackUserTokenDisabled,
} from "../src/scribes/slack-fields.js";

describe("Mail scribe fields", () => {
  it("starts ongoing, from the last 7 days, with sent mail included", () => {
    expect(mailFieldState()).toEqual({ mode: "ongoing", since: "7d", sent: true });
  });

  it("keeps the saved window and sent choice it was given", () => {
    expect(mailFieldState({ since: "30d", sent: false, schedule: MAIL_SCHEDULE })).toEqual({
      mode: "ongoing",
      since: "30d",
      sent: false,
    });
  });

  it("offers only the three windows and rejects anything else", () => {
    expect(MAIL_SINCE_CHOICES).toEqual(["7d", "30d", "today"]);
    for (const value of ["7d", "30d", "today"]) {
      expect(mailSinceValid(value)).toBe(true);
      expect(mailOptionsValid({ since: value, sent: true })).toBe(true);
    }
    for (const value of ["", "1d", "90d", "all"]) {
      expect(mailSinceValid(value)).toBe(false);
      expect(mailOptionsValid({ since: value, sent: true })).toBe(false);
    }
    expect(mailOptionsValid({ since: "7d", sent: "yes" })).toBe(false);
  });

  it("sends the initial schedule, falling back to the Mail default", () => {
    const state = mailFieldState();
    expect(mailFieldOptions(state)).toEqual({
      since: "7d",
      sent: true,
      schedule: MAIL_SCHEDULE,
    });
    expect(
      mailFieldOptions({ mode: "once", since: "today", sent: false }, {
        since: "7d",
        sent: true,
        schedule: "0 6 * * *",
      }),
    ).toEqual({ since: "today", sent: false, schedule: "0 6 * * *" });
    expect(defaultOptions("mail").schedule).toBe(MAIL_SCHEDULE);
  });
});

describe("Slack scribe fields", () => {
  it("starts ongoing, from the last 7 days, bot channels only, without DMs", () => {
    expect(slackFieldState()).toEqual({
      mode: "ongoing",
      since: "7d",
      userToken: false,
      dms: false,
    });
  });

  it("offers only the three windows", () => {
    expect(SLACK_SINCE_CHOICES).toEqual(["7d", "30d", "today"]);
    for (const value of ["7d", "30d", "today"]) {
      expect(slackSinceValid(value)).toBe(true);
    }
    for (const value of ["", "1d", "90d", "all"]) {
      expect(slackSinceValid(value)).toBe(false);
      expect(
        slackFieldsValid({ mode: "ongoing", since: value as never, userToken: false, dms: false }),
      ).toBe(false);
    }
  });

  it("requires the user token when the account has no bot token", () => {
    const userOnly = { bot: false, user: true };
    expect(slackNeedsUserToken(userOnly)).toBe(true);
    expect(slackNeedsUserToken({ bot: true, user: true })).toBe(false);
    expect(slackNeedsUserToken({ bot: true, user: false })).toBe(false);
    expect(slackNeedsUserToken(undefined)).toBe(false);

    const off = slackFieldState();
    expect(slackFieldsValid(off, userOnly)).toBe(false);
    expect(slackFieldsValid({ ...off, userToken: true }, userOnly)).toBe(true);
    // A bot-only account validates without the opt-in.
    expect(slackFieldsValid(off, { bot: true, user: false })).toBe(true);
  });

  it("disables the user-token box when none is configured, but lets a saved opt-in turn off", () => {
    const missing = { bot: true, user: false };
    expect(slackUserTokenDisabled(missing, slackFieldState())).toBe(true);
    // A saved opt-in stays enabled so the owner can turn it off.
    expect(slackUserTokenDisabled(missing, { ...slackFieldState(), userToken: true })).toBe(false);
    // With a usable token the box is enabled.
    expect(slackUserTokenDisabled({ bot: true, user: true }, slackFieldState())).toBe(false);
    expect(slackUserTokenDisabled(undefined, slackFieldState())).toBe(false);
  });

  it("validates booleans and sends the initial schedule, falling back to Slack's default", () => {
    const state = slackFieldState();
    expect(slackFieldsValid(state)).toBe(true);
    expect(slackFieldsValid({ ...state, userToken: "yes" as never })).toBe(false);
    expect(slackFieldOptions(state)).toEqual({
      since: "7d",
      userToken: false,
      dms: false,
      schedule: SLACK_SCHEDULE,
    });
    expect(
      slackFieldOptions(
        { mode: "once", since: "30d", userToken: true, dms: true },
        { since: "7d", userToken: false, dms: false, schedule: "0 6 * * *" },
      ),
    ).toEqual({ since: "30d", userToken: true, dms: true, schedule: "0 6 * * *" });
    expect(defaultOptions("slack").schedule).toBe(SLACK_SCHEDULE);
  });
});

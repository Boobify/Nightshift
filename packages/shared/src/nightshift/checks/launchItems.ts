/**
 * The launch readiness items, one per line of data: what Roblox's Home recommendations rank on
 * and the APIs that feed it. A detector item passes when every group in `requires` has one of its
 * API names in a script line outside a comment; `onlyIf` makes it apply only when that name is
 * used. A manual item cannot be read from code and stays unknown until someone records it.
 */
export interface LaunchItem {
  readonly id: string;
  readonly title: string;
  readonly why: string;
  readonly docs: string;
  readonly theme: "first-session" | "friends" | "analytics";
  /** What to do when it fails or nobody has recorded it, as a recommendation's title. */
  readonly fix: string;
  /** Plain API names, never user-supplied patterns: all groups, any name within one. */
  readonly requires?: ReadonlyArray<ReadonlyArray<string>>;
  readonly onlyIf?: string;
  /** How a person checks a manual item. */
  readonly manual?: string;
}

const FUNNELS = "https://create.roblox.com/docs/production/analytics/funnel-events";
const INVITES = "https://create.roblox.com/docs/production/promotion/invite-prompts";

// One item per line, so adding one is a one-line change.
// prettier-ignore
export const LAUNCH_ITEMS: ReadonlyArray<LaunchItem> = [
  { id: "onboarding-funnel", title: "Onboarding funnel", why: "Roblox judges a new game on first-session bounce; a funnel shows where players leave.", docs: FUNNELS, theme: "analytics", fix: "Log an onboarding funnel: it shows where new players leave", requires: [["LogOnboardingFunnelStepEvent"]] },
  { id: "funnel-events", title: "Round funnel", why: "A round funnel (queue, match start, match end) shows where rounds are abandoned.", docs: FUNNELS, theme: "analytics", fix: "Log a round funnel from queue to match end", requires: [["LogFunnelStepEvent"]] },
  { id: "invite-prompt", title: "Invite prompt", why: "Playing with friends is a ranking signal.", docs: INVITES, theme: "friends", fix: "Add an invite prompt: playing with friends is a ranking signal", requires: [["PromptGameInvite"]] },
  { id: "invite-launch-data", title: "Invite straight into a match", why: "Launch data lets an invite drop the friend straight into a match.", docs: INVITES, theme: "friends", fix: "Send launch data with invites so a friend lands in the match", requires: [["ExperienceInviteOptions"], ["LaunchData", "GetJoinData"]] },
  { id: "referral-reward", title: "Referral reward", why: "Rewarding the player who brought a friend makes inviting worth it.", docs: "https://create.roblox.com/docs/production/promotion/referral-system", theme: "friends", fix: "Reward referrals: read ReferredByPlayerId on join", requires: [["ReferredByPlayerId"]] },
  { id: "capture-moment", title: "Share a moment", why: "Close finishes are the moments worth sharing.", docs: "https://create.roblox.com/docs/reference/engine/classes/CaptureService", theme: "friends", fix: "Offer a capture after a close finish so players share it", requires: [["CaptureService"], ["CaptureScreenshot", "PromptShareCapture"]] },
  { id: "custom-events", title: "Custom events", why: "Custom events count what a funnel cannot, such as rematches and early quits.", docs: "https://create.roblox.com/docs/production/analytics/custom-events", theme: "analytics", fix: "Log custom events for rematches and early quits", requires: [["LogCustomEvent"]] },
  { id: "economy-events", title: "Economy events", why: "Economy events show where currency and purchases come from and go.", docs: "https://create.roblox.com/docs/production/analytics/economy-events", theme: "analytics", fix: "Log economy events for every purchase and reward", requires: [["LogEconomyEvent"]], onlyIf: "MarketplaceService" },
  { id: "empty-queue-fallback", title: "Empty queue fallback", why: "A lone player with no opponent leaves within a minute.", docs: "https://create.roblox.com/docs/production/analytics/funnel-events", theme: "first-session", fix: "Decide what a lone player does while no opponent is available", manual: "Join alone and record what you can do while no opponent is available" },
  { id: "first-round-under-60s", title: "First round within 60 s", why: "Roblox counts first-play bounce under 60 s and between 61 and 180 s.", docs: "https://create.roblox.com/docs/production/analytics/funnel-events", theme: "first-session", fix: "Start the first round within 60 seconds of joining", manual: "Time a fresh join until the first round starts, against the 60 s and 180 s bounce windows" },
  { id: "two-thumbnails", title: "Two or more thumbnails", why: "Two or more thumbnails turn on Roblox's thumbnail personalization.", docs: "https://devforum.roblox.com/t/get-your-thumbnails-ready-for-thumbnail-personalization/3226599", theme: "first-session", fix: "Upload at least two thumbnails for thumbnail personalization", manual: "Count the thumbnails on the experience's page in Creator Hub" },
  { id: "private-servers-enabled", title: "Private servers", why: "Friends who play together often want their own server.", docs: "https://create.roblox.com/docs/production/monetization/private-servers", theme: "friends", fix: "Turn on private servers so friends can play together", manual: "Check that private servers are on in the experience's settings" },
  { id: "genre-and-description-match", title: "Genre and description match", why: "A page that matches the game keeps the players it brings in.", docs: "https://create.roblox.com/docs/production/publishing/publish-experiences-and-places", theme: "first-session", fix: "Make the genre and description match the game", manual: "Read the genre and description against a round of the game" },
];

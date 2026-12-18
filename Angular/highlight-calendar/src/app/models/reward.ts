/** Something a profile saves its stars up for. Mirrors /api/rewards. */
export interface Reward {
  id: number;
  profile_id: number;
  title: string;
  emoji: string | null;
  /** What it costs. */
  stars: number;
  /** ISO8601 UTC when it was redeemed; null while it is still being saved up for. A redeemed reward is read only. */
  redeemed_at: string | null;
}

/** One profile on the rewards screen: the stars they can spend and their rewards (unredeemed first). */
export interface RewardBoard {
  profile_id: number;
  stars: number;
  rewards: Reward[];
}

/** Body for POST /api/rewards: one separate reward for each profile. */
export interface NewRewardInput {
  title: string;
  emoji?: string;
  stars: number;
  profile_ids: number[];
}

/** Body for PUT /api/rewards/<id>. */
export type UpdateRewardInput = Omit<NewRewardInput, 'profile_ids'>;

/** What POST /api/rewards/<id>/redeem answers. */
export interface RedeemResult {
  /** The profile's stars after paying. */
  stars: number;
  redeemed_at: string;
  /** Hermes has been asked to email the addresses in Settings. */
  emailed: boolean;
}

/** Body for POST /api/stars: stars given to each profile by hand, or taken away when amount is negative. */
export interface GiveStarsInput {
  profile_ids: number[];
  /** -999 to 999, never 0. */
  amount: number;
}

/** What POST /api/stars answers: each profile's stars afterwards. */
export interface GiveStarsResult {
  stars: { profile_id: number; stars: number }[];
}

/** GET/PATCH /api/settings/rewards. */
export interface RewardSettings {
  /** Comma-separated addresses told when a reward is redeemed; '' for none. */
  email: string;
  /** The server can send email (it knows Hermes' email webhook, see its .env). */
  email_ready: boolean;
}

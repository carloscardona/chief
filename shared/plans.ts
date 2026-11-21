// Coding plans: monthly subscriptions from other AI companies, made for coding tools like Claude
// Code. Each gives a key tied to the subscription, and an address that speaks Anthropic's API, so
// Chief runs them through Claude Code the way it runs local models. Usage counts against the
// plan's allowance; nothing is billed per token, as long as the plan's own address and key are used.

export interface CodingPlan {
  id: string;
  /** What Settings shows. */
  name: string;
  /** The model family, for short labels ("GLM"). */
  short: string;
  /** The plan's Anthropic-compatible address (Claude Code adds /v1/messages). */
  baseUrl: string;
  /** Where to subscribe and make the plan's key. */
  site: string;
  /** Where the key is, in the plan's own words. */
  keyWhere: string;
  /** Models the plan offers, best first. More can be added in Settings › Models. */
  models: { id: string; label: string; note?: string }[];
}

export const CODING_PLANS: CodingPlan[] = [
  {
    id: 'zai',
    name: 'Z.ai GLM Coding Plan',
    short: 'GLM',
    baseUrl: 'https://api.z.ai/api/anthropic',
    site: 'https://z.ai/subscribe',
    keyWhere: 'z.ai › API Keys, on the account with the GLM Coding Plan',
    models: [
      { id: 'glm-5.3', label: 'GLM-5.3', note: 'Strongest GLM model' },
      { id: 'glm-5.3-flash', label: 'GLM-5.3 Flash', note: 'Faster, uses less of the plan' },
    ],
  },
  {
    id: 'kimi',
    name: 'Kimi Code (Moonshot)',
    short: 'Kimi',
    baseUrl: 'https://api.kimi.ai/coding',
    site: 'https://www.kimi.com/code/en',
    keyWhere: 'the Kimi Code console, with a Kimi Code membership',
    models: [
      { id: 'kimi-for-coding', label: 'Kimi for Coding', note: 'Kimi’s coding model' },
      { id: 'kimi-for-coding-highspeed', label: 'Kimi for Coding (high speed)', note: 'Faster answers' },
    ],
  },
  {
    id: 'kimi-cn',
    name: 'Kimi Code (Moonshot, China)',
    short: 'Kimi',
    baseUrl: 'https://api.kimi.com/coding',
    site: 'https://www.kimi.com/code',
    keyWhere: 'the Kimi Code console, with a Kimi Code membership',
    models: [
      { id: 'kimi-for-coding', label: 'Kimi for Coding', note: 'Kimi’s coding model' },
      { id: 'kimi-for-coding-highspeed', label: 'Kimi for Coding (high speed)', note: 'Faster answers' },
    ],
  },
  {
    id: 'minimax',
    name: 'MiniMax M Plan',
    short: 'MiniMax',
    baseUrl: 'https://api.minimax.io/anthropic',
    site: 'https://www.minimax.io/m-plan',
    keyWhere: 'the MiniMax platform, the M Plan’s own key (not a pay-as-you-go API key)',
    models: [{ id: 'MiniMax-M3.1-Flash', label: 'MiniMax M3.1 Flash' }],
  },
];

export const planById = (id: unknown): CodingPlan | undefined => CODING_PLANS.find((p) => p.id === id);

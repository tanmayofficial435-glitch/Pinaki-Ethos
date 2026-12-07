// Central token-cost configuration for Pinaki Ethos.
// All AI operations start at one token until the owner changes these values.
// Costs are whole tokens, not rupee prices.
module.exports = {
  currency: "tokens",
  defaultCost: 1,
  costs: {
    chat: 1,
    "prism-magic": 1,
    "social-media-studio": 1,
    "understand-project": 1,
    "make-it-better": 1,
    "presentation-coach": 1,
    "ai-design-generator": 1,
    "campaign-studio": 1,
    "design-assistant": 1,
    editor: 1
  },
  aliases: {
    "presentation-coach-start": "presentation-coach",
    "presentation-coach-outline": "presentation-coach",
    "presentation-coach-delivery": "presentation-coach",
    "presentation-coach-feedback": "presentation-coach"
  }
};

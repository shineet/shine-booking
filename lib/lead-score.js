// Lead qualification and commercial attractiveness (Aura 2.2, 2026-12-27). INTERNAL decision support for Shine only.
//
// Two independent 0-100 scores:
//   Sales potential          how likely the inquiry is to become a booking (budget fit, readiness, interest,
//                            specificity, familiarity with Shine)
//   Commercial attractiveness whether the engagement is worth Shine's time (effective hourly earnings, schedule,
//                            total value, logistics)
// Every number here is deterministic code. The language model only supplies conversational signals (readiness,
// stated budget, price reaction, prior experience) through the existing post-call analysis; it never does arithmetic.
//
// Nothing in this file is ever sent to the caller, the voice prompt or a tool result. Scores never change a price,
// never refuse a booking Aura is allowed to make, and never authorise one she is not.
//
// Unknown is not zero: a component with no evidence is left out of the weighted average and lowers the confidence
// instead of the score. Below the confidence floor the score is "preliminary"; with almost nothing known it is
// "unavailable" (null).

import { normalizeAcceptance, acceptanceBudgetScore } from './funnel.js';
import { PACKAGES, TIMING, outOfTown, inServiceArea } from './aura-policy.js';

/** Defaults. Shine changes them in the app (app_settings.profit_settings); nothing here needs a code change. */
export const DEFAULT_PROFIT = {
  targetHourly: 250,                                  // dollars per hour of total commitment
  setupMinutes: TIMING.setupMinutes,                  // reuse the calendar's existing defaults
  teardownMinutes: TIMING.teardownMinutes,
  prepMinutes: { deluxe: 30, deluxe30: 30, signature: 60, premium: 120 },   // includes personalised content
  mileageRate: 0.70,                                  // dollars per mile (estimate; Shine sets his own)
  localRoundTripMinutes: 60,                          // Austin area, when no route has been worked out
  localRoundTripMiles: 30,
  baseLocation: 'Austin, TX',                         // where trips start (the app's route button uses it)
  valueReference: 2500,                               // a total engagement value that scores 100
  weights: {
    sales: { budget: 30, readiness: 25, interest: 20, specificity: 15, familiarity: 10 },
    commercial: { hourly: 40, schedule: 25, value: 20, logistics: 15 },
  },
  thresholds: { high: 70, low: 40, confidence: 0.5, budgetGapPct: 25, hourlyFloorPct: 60 },
};

const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const clamp = (n, a = 0, b = 100) => Math.max(a, Math.min(b, n));
const round = (n) => (n == null ? null : Math.round(n));

/** Defaults deep-merged with Shine's saved settings (unknown keys ignored, bad numbers fall back). */
export function profitSettings(saved = {}) {
  const s = saved && typeof saved === 'object' ? saved : {};
  const pick = (v, d) => (num(v) != null && Number(v) >= 0 ? Number(v) : d);
  const D = DEFAULT_PROFIT;
  return {
    targetHourly: pick(s.targetHourly, D.targetHourly),
    setupMinutes: pick(s.setupMinutes, D.setupMinutes),
    teardownMinutes: pick(s.teardownMinutes, D.teardownMinutes),
    prepMinutes: Object.fromEntries(Object.entries(D.prepMinutes).map(([k, v]) => [k, pick(s.prepMinutes?.[k], v)])),
    mileageRate: pick(s.mileageRate, D.mileageRate),
    localRoundTripMinutes: pick(s.localRoundTripMinutes, D.localRoundTripMinutes),
    localRoundTripMiles: pick(s.localRoundTripMiles, D.localRoundTripMiles),
    baseLocation: String(s.baseLocation || D.baseLocation).slice(0, 120),
    valueReference: pick(s.valueReference, D.valueReference) || D.valueReference,
    weights: {
      sales: Object.fromEntries(Object.entries(D.weights.sales).map(([k, v]) => [k, pick(s.weights?.sales?.[k], v)])),
      commercial: Object.fromEntries(Object.entries(D.weights.commercial).map(([k, v]) => [k, pick(s.weights?.commercial?.[k], v)])),
    },
    thresholds: Object.fromEntries(Object.entries(D.thresholds).map(([k, v]) => [k, pick(s.thresholds?.[k], v)])),
  };
}

/** Weighted average over the components that are known. */
function weighted(components, weights) {
  let total = 0, known = 0, sum = 0;
  for (const [k, w] of Object.entries(weights)) {
    total += w;
    if (components[k] != null) { known += w; sum += w * components[k]; }
  }
  return { score: known ? Math.round(sum / known) : null, confidence: total ? Math.round((known / total) * 100) / 100 : 0 };
}

const EXPENSE_KEYS = ['parking', 'tolls', 'airfare', 'lodging', 'other'];

/**
 * Effective hourly earnings. All inputs optional; each figure says whether it is confirmed, estimated or unknown.
 *   in: { package, price, priceStatus: 'confirmed'|'quoted'|'range'|'unknown', city,
 *         travel: { minutes, miles, source: 'map'|'manual'|'estimated'|'unknown', alreadyInCity },
 *         expenses: { parking|tolls|airfare|lodging|other: { amount, status: 'confirmed'|'estimated' } },
 *         reimbursable: { amount, confirmed }, waitingMinutes }
 */
export function economics(input = {}, settings = profitSettings()) {
  const pkg = PACKAGES[input.package] || null;
  const price = num(input.price) ?? (pkg ? (pkg.price ?? pkg.priceMin ?? null) : null);
  const priceStatus = num(input.price) != null ? (input.priceStatus || 'quoted') : pkg ? (pkg.price != null ? 'quoted' : 'range') : 'unknown';
  const perfMinutes = pkg ? pkg.minutes || TIMING.defaultShowMinutes : TIMING.defaultShowMinutes;
  const prep = pkg ? settings.prepMinutes[pkg.key] ?? 0 : null;
  const t = input.travel || {};
  const away = outOfTown(input.city);
  const local = inServiceArea(input.city);
  let travelMinutes = num(t.minutes), travelMiles = num(t.miles), travelSource = travelMinutes != null ? (t.source || 'manual') : 'unknown';
  if (travelMinutes == null && local) {
    travelMinutes = settings.localRoundTripMinutes; travelMiles = travelMiles ?? settings.localRoundTripMiles; travelSource = 'estimated';
  }
  const mileage = travelMiles != null ? Math.round(travelMiles * settings.mileageRate) : null;
  const lines = [];
  if (mileage != null) lines.push({ key: 'mileage', amount: mileage, status: 'estimated', note: `${travelMiles} mi at $${settings.mileageRate}/mi` });
  for (const k of EXPENSE_KEYS) {
    const e = input.expenses?.[k];
    if (e && num(e.amount) != null) lines.push({ key: k, amount: Number(e.amount), status: e.status === 'confirmed' ? 'confirmed' : 'estimated' });
  }
  const direct = lines.reduce((n, l) => n + l.amount, 0);
  // Only a reimbursement the client has CONFIRMED counts as revenue. A possible travel charge is never assumed.
  const reimbursed = input.reimbursable?.confirmed ? num(input.reimbursable.amount) || 0 : 0;
  const waiting = num(input.waitingMinutes) || 0;
  const minutes = {
    travel: travelMinutes, performance: perfMinutes, prep, setup: settings.setupMinutes, teardown: settings.teardownMinutes, waiting,
  };
  const known = travelMinutes != null && prep != null;
  const totalMinutes = known ? Object.values(minutes).reduce((n, m) => n + (m || 0), 0) : null;
  const contribution = price != null ? price + reimbursed - direct : null;
  const hourly = contribution != null && totalMinutes ? Math.round(contribution / (totalMinutes / 60)) : null;
  const missing = [];
  if (price == null) missing.push('price');
  if (travelMinutes == null) missing.push(away ? 'travel time (route not worked out yet)' : 'event location');
  if (away && !EXPENSE_KEYS.some((k) => input.expenses?.[k]) && travelMinutes != null && travelMinutes > 360) missing.push('overnight costs (airfare or hotel) if needed');
  return {
    price, priceStatus, priceNote: priceStatus === 'range' ? 'Premium range: the low end is used until Shine sets the price' : null,
    reimbursedConfirmed: reimbursed, directExpenses: direct, expenseLines: lines,
    travel: { minutes: travelMinutes, miles: travelMiles, source: travelSource, alreadyInCity: !!t.alreadyInCity, outOfTown: !!away },
    minutes, totalMinutes, contribution, hourly, targetHourly: settings.targetHourly,
    overnight: travelMinutes != null && travelMinutes > 360 || lines.some((l) => ['airfare', 'lodging'].includes(l.key) && l.amount > 0),
    missing,
  };
}

/** Sales potential. signals come from the call analysis and the tools that ran; nothing is guessed. */
export function salesPotential(sig = {}, eco = {}, settings = profitSettings()) {
  const price = eco.price ?? sig.referencePrice ?? null;      // no package quoted yet: the lowest price Aura could offer there
  const budget = num(sig.budget);
  let budgetC = null, budgetWhy = 'Budget not discussed (unknown, not a negative).';
  // A stated figure is the stronger evidence; price acceptance is used only when there is none (never both).
  const acc = normalizeAcceptance(sig.priceAcceptance ?? sig.priceReaction);
  if (budget != null && price) {
    const gap = (price - budget) / price;
    budgetC = gap <= 0 ? 100 : gap <= 0.15 ? 70 : gap <= 0.35 ? 40 : 10;
    budgetWhy = gap <= 0 ? `Stated budget $${budget} covers the $${price} price.` : `Stated budget $${budget} is ${Math.round(gap * 100)}% below the $${price} price.`;
  } else if (acceptanceBudgetScore(acc) != null) {
    budgetC = acceptanceBudgetScore(acc);
    budgetWhy = { accepted: 'Accepted the quoted price.', positive: 'Sounded positive about the price (not a commitment).', hesitant: 'Hesitated at the price (no figure given).', rejected: 'Said the price does not work (no figure given).' }[acc];
  }
  const R = { ready: 100, considering: 60, researching: 30, declined: 5 };
  let readiness = R[sig.readiness] ?? null;
  if (sig.linkSent || sig.booked) readiness = 100;
  else if (sig.quoteRequested && (readiness == null || readiness < 80)) readiness = 80;
  if (sig.declinedContact && readiness == null) readiness = 15;
  const I = { high: 90, medium: 60, low: 25 };
  const interest = I[sig.interest] ?? null;
  const facts = ['eventType', 'date', 'startTime', 'city', 'guests'].filter((k) => sig[k]);
  const specificity = Math.round((facts.length / 5) * 100);
  const F = { seen_shine: 100, past_client: 100, referred: 80, none: 40 };
  const familiarity = F[sig.priorExperience] ?? (sig.heardFrom ? 70 : null);
  const components = { budget: budgetC, readiness, interest, specificity, familiarity };
  const w = weighted(components, settings.weights.sales);
  const informative = ['budget', 'readiness', 'interest', 'familiarity'].filter((k) => components[k] != null).length;
  const status = informative < 1 ? 'unavailable' : w.confidence < settings.thresholds.confidence ? 'preliminary' : 'assessed';
  return {
    score: status === 'unavailable' ? null : w.score, status, confidence: w.confidence, components,
    evidence: [budgetWhy, sig.readinessEvidence, sig.priorExperience === 'seen_shine' ? 'Has seen Shine perform.' : null].filter(Boolean),
  };
}

/** Commercial attractiveness, independent of how keen the caller is. */
export function commercialAttractiveness(eco = {}, ctx = {}, settings = profitSettings()) {
  let hourlyC = null;
  if (eco.hourly != null) {
    const r = eco.hourly / settings.targetHourly;
    hourlyC = r >= 1.5 ? 100 : r >= 1 ? Math.round(70 + (r - 1) * 60) : Math.max(0, Math.round(r * 70));
  }
  const S = { free: 100, hold: 40, away: 0 };
  let schedule = ctx.dateStatus ? S[ctx.dateStatus] ?? null : null;
  if (eco.travel?.alreadyInCity) schedule = Math.max(schedule ?? 0, 85);
  const value = eco.price != null ? clamp(Math.round((eco.price / settings.valueReference) * 100)) : null;
  let logistics = null;
  const m = eco.travel?.minutes;
  if (m != null) logistics = eco.overnight ? 10 : m <= 60 ? 100 : m <= 120 ? 75 : m <= 240 ? 45 : 20;
  if (eco.travel?.alreadyInCity && logistics != null) logistics = Math.max(logistics, 75);
  const components = { hourly: hourlyC, schedule, value, logistics };
  const w = weighted(components, settings.weights.commercial);
  const status = components.hourly == null && components.logistics == null ? (components.value == null ? 'unavailable' : 'preliminary')
    : w.confidence < settings.thresholds.confidence ? 'preliminary' : 'assessed';
  return { score: status === 'unavailable' ? null : w.score, status, confidence: w.confidence, components };
}

const HUMAN = {
  corporate: 'Corporate engagement', premium: 'Premium engagement', out_of_town: 'Out-of-town engagement',
  custom_price: 'Customized pricing request', availability: 'Something is already on your calendar that day', date_taken: 'Date already taken (booked or away)', exception: 'Pricing exception requested',
  existing_trip: 'Would combine with an existing trip',
};

/** Classification + who decides. A high score never authorises anything; an attractive lead can still need Shine. */
export function classify(sales, commercial, eco, sig = {}, ctx = {}, settings = profitSettings()) {
  const T = settings.thresholds;
  const reasons = [];
  if (ctx.corporate) reasons.push('corporate');
  if (ctx.premium) reasons.push('premium');
  if (eco.travel?.outOfTown) reasons.push('out_of_town');
  if (eco.travel?.alreadyInCity) reasons.push('existing_trip');
  if (sig.customRequest) reasons.push('custom_price');
  if (ctx.dateStatus === 'away') reasons.push('date_taken');
  else if (ctx.dateStatus === 'hold' || (ctx.date && ctx.dateStatus === 'unknown')) reasons.push('availability');
  const budget = num(sig.budget);
  const ref = eco.price ?? sig.referencePrice ?? null;
  const budgetShort = budget != null && ref && budget < ref * (1 - T.budgetGapPct / 100);
  if (budgetShort && (sig.exceptionRequested || ctx.outOfTownBudgetCheck)) reasons.push('exception');
  let cls;
  if (sales.score == null && commercial.score == null) cls = 'unqualified';
  else if (budgetShort || (eco.hourly != null && eco.hourly < settings.targetHourly * (T.hourlyFloorPct / 100))) cls = 'low_priority';
  else if ((sales.score ?? 0) >= T.high && commercial.score != null && commercial.score >= T.high && sales.status !== 'unavailable') cls = 'high_priority';
  else cls = 'potential';
  if ((ctx.declinedContact || ctx.dateStatus === 'away') && cls === 'high_priority') cls = 'potential';   // a taken date is never top of the list
  return { classification: cls, humanDecision: reasons.length > 0, humanReasons: reasons, humanReasonText: reasons.map((r) => HUMAN[r]) };
}

const money = (n) => `$${Math.round(n).toLocaleString('en-US')}`;

/** One sentence for Needs your attention. */
export function recommend(cls, sales, commercial, eco, sig = {}, ctx = {}) {
  const budget = num(sig.budget);
  // A clash comes first: nothing else about the lead matters until the date is sorted out.
  if (ctx.dateStatus === 'away') return 'Date clash: you are already booked or away that day. Offer another date or let them know.';
  if (ctx.dateStatus === 'hold') return 'Something is already on your calendar that day. Check it before you confirm or quote.';
  if (ctx.corporate) return 'Corporate opportunity. Pricing is yours to set: call them back with a proposal.';
  if (ctx.premium && (sales.score ?? 0) >= 60) return 'Strong Premium opportunity. Prepare a customized proposal.';
  if (ctx.premium) return 'Premium inquiry. Review the scope and send a customized proposal.';
  if (budget != null && eco.price && budget < eco.price) return `Customer's budget (${money(budget)}) is below the quoted price (${money(eco.price)}). Review whether an exception is worthwhile.`;
  if (budget != null && !eco.price && sig.referencePrice && budget < sig.referencePrice) return `Customer's budget (${money(budget)}) is below the lowest price for this event (${money(sig.referencePrice)}). Review whether an exception is worthwhile.`;
  if (eco.travel?.alreadyInCity) return 'Attractive engagement if combined with your existing trip. Confirm the dates line up.';
  if (eco.hourly != null && eco.hourly < eco.targetHourly && eco.travel?.minutes > 60) return `Estimated travel commitment reduces effective hourly earnings to ${money(eco.hourly)}, below your ${money(eco.targetHourly)} target.`;
  if (eco.travel?.outOfTown && eco.travel.minutes == null) return 'Out of town: work out the route (Calculate route) to see the hourly figure.';
  if (cls === 'high_priority' && (sig.linkSent || sig.priceReaction === 'accepted') && ctx.callback) return 'High-value opportunity. Customer accepted the price and requested a callback.';
  if (cls === 'high_priority' && sig.linkSent) return 'High-value opportunity. Booking link sent; watch for the deposit.';
  if (cls === 'high_priority') return 'High-value opportunity. Worth a personal follow-up.';
  if (sig.pricingOnly && budget == null) return 'Insufficient budget information. Customer requested pricing only.';
  if (ctx.declinedContact) return 'Declined further contact. Saved for reference; do not reach out.';
  if (sig.quoteRequested) return 'Customer agreed to an exact quote. Confirm availability and send it.';
  return cls === 'unqualified' ? 'Not enough information to assess yet.' : 'Review when convenient.';
}

/** Everything together. overrides: Shine's manual figures, which always win. */
export function assess({ signals = {}, lead = {}, overrides = {}, dateStatus = null, settings: saved = {} } = {}) {
  const settings = profitSettings(saved);
  const o = overrides || {};
  const pkgKey = lead.premium ? 'premium' : (o.package || lead.package || null);
  const priceIn = num(o.price) ?? num(lead.confirmedPrice) ?? num(lead.quotedPrice);
  const priceStatus = num(o.price) != null ? (o.priceStatus || 'confirmed') : num(lead.confirmedPrice) != null ? 'confirmed' : num(lead.quotedPrice) != null ? 'quoted' : undefined;
  const travel = {
    minutes: num(o.travelMinutes) ?? num(lead.travelMinutes), miles: num(o.travelMiles) ?? num(lead.travelMiles),
    source: num(o.travelMinutes) != null ? (o.travelSource || 'manual') : lead.travelSource,
    alreadyInCity: o.alreadyInCity ?? lead.alreadyInCity ?? false,
  };
  const eco = economics({ package: pkgKey, price: priceIn, priceStatus, city: lead.city, travel, expenses: o.expenses || {},
    reimbursable: o.reimbursable || {}, waitingMinutes: o.waitingMinutes }, settings);
  // Budget checks only: with no package quoted, compare with the lowest price Aura may offer there (never shown or charged).
  const referencePrice = lead.corporate ? null : outOfTown(lead.city) ? PACKAGES.signature.price : PACKAGES.deluxe30.price;
  const sig = { ...signals, budget: num(o.budget) ?? num(signals.budget), referencePrice };
  const ctx = { corporate: !!lead.corporate, premium: pkgKey === 'premium', dateStatus, date: lead.date, declinedContact: !!sig.declinedContact,
    callback: !!sig.callbackRequested, outOfTownBudgetCheck: !!sig.budgetCheckRequested };
  const sales = salesPotential(sig, eco, settings);
  const commercial = lead.corporate ? { score: null, status: 'unavailable', confidence: 0, components: {}, note: 'Corporate pricing is set by Shine' } : commercialAttractiveness(eco, ctx, settings);
  let c = classify(sales, commercial, eco, sig, ctx, settings);
  if (o.classification && ['high_priority', 'potential', 'low_priority', 'unqualified'].includes(o.classification)) c = { ...c, classification: o.classification, overridden: true };
  const missing = [...eco.missing];
  if (sig.budget == null && sig.priceReaction !== 'accepted') missing.push('budget');
  if (!lead.date) missing.push('event date');
  if (!sig.readiness && !sig.linkSent && !sig.quoteRequested) missing.push('booking readiness');
  if (!sig.guests) missing.push('guest count');
  return {
    sales, commercial, economics: eco, ...c, missing: [...new Set(missing)],
    recommendation: recommend(c.classification, sales, commercial, eco, sig, ctx),
    followupPermission: sig.linkSent ? 'booking link (agreed)' : sig.quoteRequested ? 'quote (agreed)' : sig.callbackRequested ? 'callback (asked)' : sig.declinedContact ? 'declined' : 'not obtained',
    settingsUsed: { targetHourly: settings.targetHourly, weights: settings.weights, thresholds: settings.thresholds },
  };
}

export const CLASS_LABELS = { high_priority: 'High priority', potential: 'Potential opportunity', low_priority: 'Low commercial priority', unqualified: 'Unqualified' };

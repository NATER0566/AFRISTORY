import mongoose from 'mongoose';
import Notification from '../models/Notification.js';
import AdRevenueBatch from '../models/AdRevenueBatch.js';
import AdRewardSession from '../models/AdRewardSession.js';
import CoinLot from '../models/CoinLot.js';
import Creator from '../models/Creator.js';
import CreatorEarning from '../models/CreatorEarning.js';
import Episode from '../models/Episode.js';
import FinancialConfig from '../models/FinancialConfig.js';
import Series from '../models/Series.js';
import Transaction from '../models/Transaction.js';
import Unlock from '../models/Unlock.js';
import User from '../models/User.js';
import Wallet from '../models/Wallet.js';
import { generateReference } from '../utils/helpers.js';
import { allocateStoryCoinSpend, getWalletCoinBalances } from '../utils/walletBalance.js';
import { calculateReconciledPromoGross } from '../utils/promoRevenue.js';
import {
  calculatePromoCreatorShare,
  calculatePurchasedCoinCreatorEarnings,
} from '../utils/creatorRevenue.js';

const VIP_PROMO_REJECTION =
  'You cannot use promotional coins to purchase VIP access. Please use purchased Story Coins to continue.';
const decimal = (value) => mongoose.Types.Decimal128.fromString(money(value).toFixed(2));
const numeric = (value) => Number(value?.toString?.() ?? value ?? 0);
const money = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const ledgerError = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const zero = () => decimal(0);

async function inTransaction(work, existingSession = null) {
  if (existingSession) return work(existingSession);
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(
      async () => {
        result = await work(session);
      },
      {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
        readPreference: 'primary',
      }
    );
    return result;
  } finally {
    await session.endSession();
  }
}

async function getWallet(userId, session) {
  await Wallet.updateOne(
    { userId },
    { $setOnInsert: { userId } },
    { upsert: true, session }
  );
  return Wallet.findOne({ userId }).session(session);
}

async function normalizeLegacyCoinBalance(wallet, userId, session) {
  const user = await User.findById(userId).session(session);
  const balances = getWalletCoinBalances(wallet, user);
  if (balances.legacyUnclassifiedCoins > 0) {
    await CoinLot.create(
      [
        {
          userId,
          source: 'LEGACY_RESTRICTED',
          initialCoins: balances.legacyUnclassifiedCoins,
          remainingCoins: balances.legacyUnclassifiedCoins,
          cashValueNaira: zero(),
          providerFeeNaira: zero(),
          rewardAdIds: [],
          reference: generateReference('LEGACY'),
          metadata: { basis: 'unclassified legacy wallet balance' },
        },
      ],
      { session }
    );
    wallet.legacyRestrictedCoins = decimal(
      numeric(wallet.legacyRestrictedCoins) + balances.legacyUnclassifiedCoins
    );
  }

  const totalCoins =
    numeric(wallet.purchasedCoins) +
    numeric(wallet.promotionalCoins) +
    numeric(wallet.legacyRestrictedCoins);
  wallet.storyCoins = decimal(totalCoins);
  wallet.coins = decimal(totalCoins);
  if (user) {
    user.storyCoins = totalCoins;
    user.coins = totalCoins;
    await user.save({ session });
  }
  return user;
}

function assertPositiveInteger(value, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw ledgerError(`${label} must be a positive whole number.`);
  }
  return number;
}

async function hasReference(reference, session) {
  if (!reference) throw ledgerError('A transaction reference is required.');
  return Transaction.findOne({ reference }).session(session);
}

async function consumeLots({ userId, sources, amount, session }) {
  let remaining = amount;
  let cashValueNaira = 0;
  const lotRefs = [];
  const sourceAdIds = [];
  const promoAdAllocations = [];
  const consumedBySource = new Map();
  const lots = await CoinLot.find({
    userId,
    source: { $in: sources },
    remainingCoins: { $gt: 0 },
  })
    .sort({ createdAt: 1, _id: 1 })
    .session(session);

  for (const lot of lots) {
    if (remaining === 0) break;
    const take = Math.min(remaining, lot.remainingCoins);
    const update = await CoinLot.updateOne(
      { _id: lot._id, remainingCoins: lot.remainingCoins },
      { $inc: { remainingCoins: -take } },
      { session }
    );
    if (update.modifiedCount !== 1) throw ledgerError('Coin lot changed concurrently. Retry the unlock.', 409);

    remaining -= take;
    lotRefs.push(lot._id);
    consumedBySource.set(lot.source, (consumedBySource.get(lot.source) || 0) + take);
    if (lot.source === 'PURCHASED') {
      cashValueNaira += (numeric(lot.cashValueNaira) / lot.initialCoins) * take;
    }
    if (lot.source === 'PROMOTIONAL' && lot.rewardAdIds.length) {
      for (const rewardId of lot.rewardAdIds) {
        promoAdAllocations.push({
          rewardId,
          coins: take / lot.rewardAdIds.length,
          totalCoins: lot.initialCoins,
        });
      }
    }
    sourceAdIds.push(...lot.rewardAdIds);
  }

  if (remaining > 0) {
    throw ledgerError('Coin lot ledger does not match the spendable wallet balance.', 409);
  }
  return {
    lotRefs,
    sourceAdIds: [...new Set(sourceAdIds)],
    promoAdAllocations,
    consumedBySource,
    cashValueNaira: money(cashValueNaira),
  };
}

async function resolveCreator(episode, session) {
  const series = await Series.findById(episode.seriesId).session(session);
  if (!series) throw ledgerError('Series not found.', 404);
  const creator = await Creator.findById(series.creatorId).session(session);
  if (!creator) throw ledgerError('Creator not found.', 404);
  return { creator, creatorId: creator._id };
}

async function createCreatorEarning({
  creator,
  creatorId,
  episode,
  unlock,
  source,
  grossNaira,
  purchasedCoinsUsed = 0,
  sourceAdIds = [],
  promoAdAllocations = [],
  batchId = null,
  session,
}) {
  const purchasedGross =
    source === 'PURCHASED_COIN' ? calculatePurchasedCoinCreatorEarnings(purchasedCoinsUsed) : 0;
  const promoAdIds = [...new Set(promoAdAllocations.map((item) => item.rewardId))];
  const attributedPromoCoinsUsed = money(
    promoAdAllocations.reduce((sum, allocation) => sum + Number(allocation.coins || 0), 0)
  );
  const promoAds = promoAdIds.length
    ? await AdRewardSession.find({
        rewardId: { $in: promoAdIds },
        purpose: 'PROMO_REWARD',
        reconciledRevenueNaira: { $ne: null },
      }).session(session)
    : [];
  const allPromoAdsReconciled =
    promoAdIds.length > 0 && promoAds.length === promoAdIds.length;
  const promoGross = calculateReconciledPromoGross(promoAdAllocations, promoAds);

  const standardGross = source === 'PURCHASED_COIN' ? purchasedGross : money(grossNaira);
  const roundedGross = money(standardGross + promoGross);
  const purchasedCreatorAmount = purchasedGross;
  const promoCreatorAmount = calculatePromoCreatorShare(promoGross);
  const otherCreatorAmount =
    source !== 'PURCHASED_COIN' && !promoAdAllocations.length
      ? money(standardGross * 0.4)
      : 0;
  const creatorAmount = money(purchasedCreatorAmount + promoCreatorAmount + otherCreatorAmount);
  const platformAmount = money(roundedGross - creatorAmount);
  const pendingDirectAd = source === 'DIRECT_AD' && sourceAdIds.length > 0;
  const pendingPromoAd = promoAdIds.length > 0 && !allPromoAdsReconciled;
  const pending = pendingDirectAd || pendingPromoAd;
  const pendingCreatorAmount = pendingDirectAd
    ? creatorAmount
    : pendingPromoAd
      ? promoCreatorAmount
      : 0;
  const availableCreatorAmount = money(creatorAmount - pendingCreatorAmount);
  const creatorWallet = await getWallet(creator.userId, session);
  const earning = await CreatorEarning.create(
    [
      {
        creatorId,
        userId: creator.userId,
        source,
        status: pending ? 'PENDING' : 'AVAILABLE',
        grossNaira: decimal(roundedGross),
        creatorAmountNaira: decimal(creatorAmount),
        platformAmountNaira: decimal(platformAmount),
        purchasedGrossNaira: decimal(purchasedGross),
        purchasedCreatorAmountNaira: decimal(purchasedCreatorAmount + otherCreatorAmount),
        availableCreatorAmountNaira: decimal(availableCreatorAmount),
        promoCreatorAmountNaira: decimal(promoCreatorAmount),
        pendingCreatorAmountNaira: decimal(pendingCreatorAmount),
        promotionalCoinsUsed: promoAdIds.length ? attributedPromoCoinsUsed : 0,
        promoAdAllocations,
        episodeId: episode._id,
        unlockId: unlock._id,
        sourceAdIds: source === 'DIRECT_AD' ? sourceAdIds : [],
        reconciliationBatchId: batchId || (allPromoAdsReconciled ? promoAds[0].revenueBatchId : null),
        reference: generateReference('EARN'),
      },
    ],
    { session }
  );

  creatorWallet.pendingCreatorEarnings = decimal(
    numeric(creatorWallet.pendingCreatorEarnings) + pendingCreatorAmount
  );
  creatorWallet.availableCreatorEarnings = decimal(
    numeric(creatorWallet.availableCreatorEarnings) + availableCreatorAmount
  );
  if (pendingPromoAd) {
    creatorWallet.pendingPromotionalUnlockCoins = decimal(
      numeric(creatorWallet.pendingPromotionalUnlockCoins) + attributedPromoCoinsUsed
    );
    creatorWallet.pendingPromotionalEarningsEstimateNaira = decimal(
      numeric(creatorWallet.pendingPromotionalEarningsEstimateNaira) + promoCreatorAmount
    );
  }
  creatorWallet.totalEarned = decimal(numeric(creatorWallet.totalEarned) + creatorAmount);
  await creatorWallet.save({ session });
  return earning[0];
}

async function reconcileEarningForAds(earning, session, batchId) {
  const isPromoEarning = earning.promoAdAllocations?.length > 0;
  const rewardIds = isPromoEarning
    ? [...new Set(earning.promoAdAllocations.map((item) => item.rewardId))]
    : earning.sourceAdIds;
  const adSessions = await AdRewardSession.find({
    rewardId: { $in: rewardIds },
    reconciledRevenueNaira: { $ne: null },
  }).session(session);
  if (adSessions.length !== rewardIds.length) return false;

  const promoGross = isPromoEarning
    ? calculateReconciledPromoGross(earning.promoAdAllocations, adSessions)
    : 0;
  const directGross = isPromoEarning
    ? 0
    : money(adSessions.reduce((sum, item) => sum + numeric(item.reconciledRevenueNaira), 0));
  const gross = money(numeric(earning.purchasedGrossNaira) + promoGross + directGross);
  const promoCreatorAmount = calculatePromoCreatorShare(promoGross);
  const creatorAmount = isPromoEarning
    ? money(numeric(earning.purchasedCreatorAmountNaira) + promoCreatorAmount)
    : money(directGross * 0.4);
  const platformAmount = money(gross - creatorAmount);
  const pendingCreatorAmount = numeric(earning.pendingCreatorAmountNaira);
  const availableCreatorAmount = numeric(earning.availableCreatorAmountNaira);
  const withdrawnCreatorAmount = numeric(earning.withdrawnCreatorAmountNaira);
  const newlyAvailableCreatorAmount = Math.max(0, creatorAmount - withdrawnCreatorAmount);
  const changed = await CreatorEarning.findOneAndUpdate(
    { _id: earning._id, status: 'PENDING' },
    {
      $set: {
        status: 'AVAILABLE',
        grossNaira: decimal(gross),
        creatorAmountNaira: decimal(creatorAmount),
        platformAmountNaira: decimal(platformAmount),
        promoCreatorAmountNaira: decimal(promoCreatorAmount),
        pendingCreatorAmountNaira: decimal(0),
        availableCreatorAmountNaira: decimal(newlyAvailableCreatorAmount),
        reconciliationBatchId: batchId,
      },
    },
    { new: true, session }
  );
  if (!changed) return false;

  const wallet = await getWallet(earning.userId, session);
  wallet.pendingCreatorEarnings = decimal(
    Math.max(0, numeric(wallet.pendingCreatorEarnings) - pendingCreatorAmount)
  );
  wallet.availableCreatorEarnings = decimal(
    numeric(wallet.availableCreatorEarnings) + newlyAvailableCreatorAmount - availableCreatorAmount
  );
  wallet.totalEarned = decimal(
    numeric(wallet.totalEarned) + creatorAmount - numeric(earning.creatorAmountNaira)
  );
  if (isPromoEarning) {
    wallet.pendingPromotionalUnlockCoins = decimal(
      Math.max(
        0,
        numeric(wallet.pendingPromotionalUnlockCoins) - numeric(earning.promotionalCoinsUsed)
      )
    );
    wallet.pendingPromotionalEarningsEstimateNaira = decimal(
      Math.max(
        0,
        numeric(wallet.pendingPromotionalEarningsEstimateNaira) -
          numeric(earning.promoCreatorAmountNaira)
      )
    );
  }
  await wallet.save({ session });

  await Transaction.updateOne(
    {
      type: 'EPISODE_UNLOCK',
      episodeId: earning.episodeId,
      creatorId: earning.creatorId,
      'metadata.unlockId': earning.unlockId,
      status: 'SUCCESS',
    },
    {
      $set: {
        grossNaira: decimal(gross),
        creatorShareNaira: decimal(creatorAmount),
        platformShareNaira: decimal(platformAmount),
      },
    },
    { session }
  );
  return true;
}

export async function creditPurchasedCoins({
  userId,
  coins: rawCoins,
  reference,
  grossNaira,
  providerFeeNaira = 0,
  paystackTransactionId = null,
  metadata = {},
  session: existingSession = null,
}) {
  const coins = assertPositiveInteger(rawCoins, 'Coin amount');
  const gross = money(grossNaira);
  const fee = money(providerFeeNaira);
  if (!Number.isFinite(gross) || gross <= 0 || !Number.isFinite(fee) || fee < 0) {
    throw ledgerError('Valid payment and provider fee amounts are required.');
  }

  return inTransaction(async (session) => {
    const existing = await hasReference(reference, session);
    if (existing?.status === 'SUCCESS') return { duplicate: true, transaction: existing };
    if (existing && (existing.type !== 'COIN_PURCHASE' || existing.userId.toString() !== userId.toString())) {
      throw ledgerError('Transaction reference is already in use.', 409);
    }

    const wallet = await getWallet(userId, session);
    await normalizeLegacyCoinBalance(wallet, userId, session);
    const lot = await CoinLot.create(
      [
        {
          userId,
          source: 'PURCHASED',
          initialCoins: coins,
          remainingCoins: coins,
          cashValueNaira: decimal(gross),
          providerFeeNaira: decimal(fee),
          reference: `LOT-${reference}`,
          metadata: {
            paystackTransactionId,
            historicalPricing: gross !== coins * 2,
          },
        },
      ],
      { session }
    );
    wallet.purchasedCoins = decimal(numeric(wallet.purchasedCoins) + coins);
    await wallet.save({ session });

    let transaction;
    if (existing) {
      existing.status = 'SUCCESS';
      existing.source = 'PURCHASED';
      existing.provider = 'PAYSTACK';
      existing.amount = decimal(coins);
      existing.grossNaira = decimal(gross);
      existing.providerFeeNaira = decimal(fee);
      existing.lotRefs = [lot[0]._id];
      existing.metadata = { ...(existing.metadata || {}), ...metadata, paystackTransactionId };
      transaction = await existing.save({ session });
    } else {
      [transaction] = await Transaction.create(
        [
          {
            walletId: wallet._id,
            userId,
            type: 'COIN_PURCHASE',
            source: 'PURCHASED',
            provider: 'PAYSTACK',
            amount: decimal(coins),
            reference,
            status: 'SUCCESS',
            grossNaira: decimal(gross),
            providerFeeNaira: decimal(fee),
            metadata: { ...metadata, paystackTransactionId, expenseOwner: 'AFRISTORY' },
          },
        ],
        { session }
      );
    }
    return { duplicate: false, wallet, lot: lot[0], transaction };
  }, existingSession);
}

export async function creditPromotionalCoins({
  userId,
  reference,
  rewardAdId = null,
  rewardTargetId = null,
  verified = false,
  metadata = {},
  session: existingSession = null,
}) {
  if (!reference || (!rewardAdId && !verified)) {
    throw ledgerError('A verified reward reference is required.');
  }

  return inTransaction(async (session) => {
    const existing = await hasReference(reference, session);
    if (existing) throw ledgerError('Reward reference has already been used.', 409);

    let adSession = null;
    if (rewardAdId) {
      adSession = await AdRewardSession.findOne({
        rewardId: rewardAdId,
        userId,
        purpose: 'PROMO_REWARD',
        ...(rewardTargetId ? { targetId: String(rewardTargetId) } : {}),
        status: { $in: ['COMPLETED', 'CONSUMED'] },
      }).session(session);
      if (
        !adSession ||
        (adSession.status !== 'CONSUMED' && adSession.expiresAt && adSession.expiresAt <= new Date())
      ) {
        throw ledgerError('Reward ad reference is unverified, expired, or already used.', 409);
      }
      if (adSession.status === 'COMPLETED') {
        const consumed = await AdRewardSession.updateOne(
          { _id: adSession._id, status: 'COMPLETED' },
          { $set: { status: 'CONSUMED', consumedAt: new Date() } },
          { session }
        );
        if (consumed.modifiedCount !== 1) throw ledgerError('Reward ad reference has already been used.', 409);
      } else if (await CoinLot.exists({ rewardAdIds: rewardAdId }).session(session)) {
        throw ledgerError('Reward ad reference has already been used.', 409);
      }
    }

    const wallet = await getWallet(userId, session);
    await normalizeLegacyCoinBalance(wallet, userId, session);
    const amount = 5;
    const lot = await CoinLot.create(
      [
        {
          userId,
          source: 'PROMOTIONAL',
          initialCoins: amount,
          remainingCoins: amount,
          cashValueNaira: zero(),
          rewardAdIds: rewardAdId ? [rewardAdId] : [],
          reference: `LOT-${reference}`,
          metadata,
        },
      ],
      { session }
    );
    wallet.promotionalCoins = decimal(numeric(wallet.promotionalCoins) + amount);
    await wallet.save({ session });
    const [transaction] = await Transaction.create(
      [
        {
          walletId: wallet._id,
          userId,
          type: 'PROMO_REWARD',
          source: 'PROMOTIONAL',
          amount: decimal(amount),
          reference,
          status: 'SUCCESS',
          sourceAdIds: rewardAdId ? [rewardAdId] : [],
          metadata: { ...metadata, verifiedAt: adSession?.verifiedAt || new Date() },
        },
      ],
      { session }
    );
    return { wallet, lot: lot[0], transaction, amount };
  }, existingSession);
}

export async function purchaseVipPackage({
  userId,
  packageKey,
  reference = generateReference('VIP'),
  session: existingSession = null,
}) {
  return inTransaction(async (session) => {
    const config = await FinancialConfig.findOne({ key: 'default' }).session(session);
    const plan = config?.vipPackages?.[packageKey];
    if (!plan?.active || plan.purchasedCoinPrice <= 0 || plan.vipCreditsGranted <= 0) {
      throw ledgerError('VIP package is unavailable.', 404);
    }
    const prior = await hasReference(reference, session);
    if (prior) {
      if (prior.status === 'SUCCESS') {
        return {
          duplicate: true,
          transaction: prior,
          vipCreditsGranted: Number(prior.metadata?.vipCreditsGranted || 0),
        };
      }
      throw ledgerError('VIP purchase reference has already been used.', 409);
    }

    const wallet = await getWallet(userId, session);
    const user = await normalizeLegacyCoinBalance(wallet, userId, session);
    const price = assertPositiveInteger(plan.purchasedCoinPrice, 'VIP package price');
    if (numeric(wallet.purchasedCoins) < price) throw ledgerError(VIP_PROMO_REJECTION, 400);
    const allocation = await consumeLots({
      userId,
      sources: ['PURCHASED'],
      amount: price,
      session,
    });
    if (allocation.consumedBySource.get('PURCHASED') !== price) {
      throw ledgerError('Purchased coin ledger is inconsistent. Contact support.', 409);
    }

    const creditCount = assertPositiveInteger(plan.vipCreditsGranted, 'VIP credit amount');
    const valueNaira = allocation.cashValueNaira || price * 2;
    wallet.purchasedCoins = decimal(numeric(wallet.purchasedCoins) - price);
    wallet.vipCredits = decimal(numeric(wallet.vipCredits) + creditCount);
    wallet.vipCreditValueNaira = decimal(numeric(wallet.vipCreditValueNaira) + valueNaira);
    const remainingCoins =
      numeric(wallet.purchasedCoins) +
      numeric(wallet.promotionalCoins) +
      numeric(wallet.legacyRestrictedCoins);
    wallet.storyCoins = decimal(remainingCoins);
    wallet.coins = decimal(remainingCoins);
    if (user) {
      user.storyCoins = remainingCoins;
      user.coins = remainingCoins;
      await user.save({ session });
    }
    wallet.totalSpent = decimal(numeric(wallet.totalSpent) + price);
    await wallet.save({ session });

    const [transaction] = await Transaction.create(
      [
        {
          walletId: wallet._id,
          userId,
          type: 'VIP_PURCHASE',
          source: 'PURCHASED',
          direction: 'DEBIT',
          amount: decimal(price),
          reference,
          status: 'SUCCESS',
          lotRefs: allocation.lotRefs,
          grossNaira: decimal(valueNaira),
          metadata: { packageKey, vipCreditsGranted: creditCount, effectiveValuePerCredit: valueNaira / creditCount },
        },
      ],
      { session }
    );
    return { wallet, transaction, vipCreditsGranted: creditCount };
  }, existingSession);
}

export async function unlockEpisode({
  userId,
  episodeId,
  method,
  rewardId = null,
  reference = generateReference('UNLOCK'),
  session: existingSession = null,
}) {
  const normalizedMethod = String(method || '').toUpperCase();
  const sourceForMethod = {
    PURCHASED: 'PURCHASED',
    PROMOTIONAL: 'PROMOTIONAL',
    VIP_CREDIT: 'VIP_CREDIT',
    DIRECT_AD: 'DIRECT_AD',
  };
  if (!sourceForMethod[normalizedMethod]) throw ledgerError('A valid unlock method is required.');

  return inTransaction(async (session) => {
    const already = await Unlock.findOne({ userId, episodeId, isActive: true }).session(session);
    if (already) return { replay: true, unlock: already };

    const episode = await Episode.findById(episodeId).session(session);
    if (!episode) throw ledgerError('Episode not found.', 404);
    if (episode.isFree) throw ledgerError('Episode is already free.', 400);
    const series = await Series.findById(episode.seriesId).session(session);
    if (!series) throw ledgerError('Series not found.', 404);
    const { creator, creatorId } = await resolveCreator(episode, session);
    const wallet = await getWallet(userId, session);
    const user = await normalizeLegacyCoinBalance(wallet, userId, session);
    const cost = assertPositiveInteger(episode.coinCost, 'Episode coin cost');
    const existingTransaction = await hasReference(reference, session);
    if (existingTransaction) throw ledgerError('Unlock reference has already been used.', 409);

    let lotRefs = [];
    let sourceAdIds = [];
    let promoAdAllocations = [];
    let grossNaira = 0;
    let promotionalCoinsUsed = 0;
    let purchasedCoinsUsed = 0;
    let source = sourceForMethod[normalizedMethod];
    let adSession = null;

    if (normalizedMethod === 'DIRECT_AD') {
      if (episode.adUnlockable === false) throw ledgerError('This episode is not available for ad unlock.', 403);
      if (!rewardId) throw ledgerError('A verified episode unlock ad is required.');
      adSession = await AdRewardSession.findOne({
        rewardId,
        userId,
        purpose: 'DIRECT_EPISODE_UNLOCK',
        targetId: String(episode._id),
        creatorId,
        status: { $in: ['COMPLETED', 'CONSUMED'] },
        expiresAt: { $gt: new Date() },
      }).session(session);
      if (!adSession) {
        throw ledgerError('Ad session is unverified, expired, or already used.', 409);
      }
      if (adSession.status === 'COMPLETED') {
        const consumed = await AdRewardSession.updateOne(
          { _id: adSession._id, status: 'COMPLETED' },
          { $set: { status: 'CONSUMED', consumedAt: new Date() } },
          { session }
        );
        if (consumed.modifiedCount !== 1) throw ledgerError('Ad session has already been used.', 409);
      } else if (await Unlock.exists({ sourceAdIds: rewardId }).session(session)) {
        throw ledgerError('Ad session has already been used.', 409);
      }
      sourceAdIds = [rewardId];
    } else if (normalizedMethod === 'VIP_CREDIT') {
      if (numeric(wallet.vipCredits) < cost) throw ledgerError('Insufficient VIP Unlock Credits.', 400);
      const creditsBefore = numeric(wallet.vipCredits);
      grossNaira = money((numeric(wallet.vipCreditValueNaira) / creditsBefore) * cost);
      wallet.vipCredits = decimal(creditsBefore - cost);
      wallet.vipCreditValueNaira = decimal(Math.max(0, numeric(wallet.vipCreditValueNaira) - grossNaira));
      wallet.totalSpent = decimal(numeric(wallet.totalSpent) + cost);
      await wallet.save({ session });
    } else {
      const balances = getWalletCoinBalances(wallet, user);
      const spend = allocateStoryCoinSpend({
        purchasedCoins: balances.purchasedCoins,
        promotionalCoins: balances.promotionalCoins,
        cost,
      });
      if (!spend.hasEnough) throw ledgerError('Insufficient coins for this unlock.', 400);

      const storedPromoUsed = Math.min(
        numeric(wallet.promotionalCoins),
        spend.promotionalCoinsUsed
      );
      const legacyUsed = spend.promotionalCoinsUsed - storedPromoUsed;
      const allocations = [];
      if (storedPromoUsed > 0) {
        allocations.push(await consumeLots({
          userId,
          sources: ['PROMOTIONAL'],
          amount: storedPromoUsed,
          session,
        }));
      }
      if (legacyUsed > 0) {
        allocations.push(await consumeLots({
          userId,
          sources: ['LEGACY_RESTRICTED'],
          amount: legacyUsed,
          session,
        }));
      }
      if (spend.purchasedCoinsUsed > 0) {
        allocations.push(await consumeLots({
          userId,
          sources: ['PURCHASED'],
          amount: spend.purchasedCoinsUsed,
          session,
        }));
      }

      lotRefs = allocations.flatMap((allocation) => allocation.lotRefs);
      sourceAdIds = [...new Set(allocations.flatMap((allocation) => allocation.sourceAdIds))];
      promoAdAllocations = allocations.flatMap((allocation) => allocation.promoAdAllocations);
      const purchasedAllocation = allocations.find((allocation) =>
        allocation.consumedBySource.has('PURCHASED')
      );
      grossNaira = purchasedAllocation?.cashValueNaira || 0;
      promotionalCoinsUsed = spend.promotionalCoinsUsed;
      purchasedCoinsUsed = spend.purchasedCoinsUsed;
      source = purchasedCoinsUsed > 0 ? 'PURCHASED' : 'PROMOTIONAL';
      wallet.promotionalCoins = decimal(numeric(wallet.promotionalCoins) - storedPromoUsed);
      wallet.legacyRestrictedCoins = decimal(
        numeric(wallet.legacyRestrictedCoins) - legacyUsed
      );
      wallet.purchasedCoins = decimal(
        numeric(wallet.purchasedCoins) - purchasedCoinsUsed
      );
      const remainingCoins =
        numeric(wallet.purchasedCoins) +
        numeric(wallet.promotionalCoins) +
        numeric(wallet.legacyRestrictedCoins);
      wallet.storyCoins = decimal(remainingCoins);
      wallet.coins = decimal(remainingCoins);
      if (user) {
        user.storyCoins = remainingCoins;
        user.coins = remainingCoins;
        await user.save({ session });
      }
      wallet.totalSpent = decimal(numeric(wallet.totalSpent) + cost);
      await wallet.save({ session });
    }

    const unlockMethod = normalizedMethod;
    const [unlock] = await Unlock.create(
      [
        {
          userId,
          episodeId: episode._id,
          seriesId: episode.seriesId,
          method: unlockMethod,
          source,
          creatorId,
          provider: normalizedMethod === 'DIRECT_AD' ? 'ROBINADS' : null,
          transactionId: rewardId,
          lotRefs,
          sourceAdIds,
          promoAdAllocations,
          promotionalCoinsUsed: decimal(promotionalCoinsUsed),
          purchasedCoinsUsed: decimal(purchasedCoinsUsed),
        },
      ],
      { session }
    );
    await Episode.updateOne(
      { _id: episode._id },
      {
        $inc: {
          totalUnlocks: 1,
          unlockCount: 1,
          ...(normalizedMethod === 'DIRECT_AD' ? { totalAdUnlocks: 1 } : {}),
        },
      },
      { session }
    );
    episode.totalUnlocks = (episode.totalUnlocks || 0) + 1;
    if (normalizedMethod === 'DIRECT_AD') episode.totalAdUnlocks = (episode.totalAdUnlocks || 0) + 1;

    const epLabel = episode.episodeNumber ? `Ep ${episode.episodeNumber}: ${episode.title}` : episode.title;
    const txDescription =
      normalizedMethod === 'DIRECT_AD'
        ? `Ad Unlock · "${series.title}" — ${epLabel}`
        : `Episode Unlock · "${series.title}" — ${epLabel}`;

    const transactionType = 'EPISODE_UNLOCK';
    const earningSource = {
      PURCHASED: 'PURCHASED_COIN',
      PROMOTIONAL: 'PROMO_AD',
      VIP_CREDIT: 'VIP_CREDIT',
      DIRECT_AD: 'DIRECT_AD',
    }[normalizedMethod];
    const [transaction] = await Transaction.create(
      [
        {
          walletId: wallet._id,
          userId,
          type: transactionType,
          source,
          direction: normalizedMethod === 'DIRECT_AD' ? 'NEUTRAL' : 'DEBIT',
          amount: decimal(normalizedMethod === 'DIRECT_AD' ? 0 : cost),
          description: txDescription,
          reference,
          status: 'SUCCESS',
          episodeId: episode._id,
          creatorId,
          lotRefs,
          sourceAdIds,
          promotionalCoinsUsed: decimal(promotionalCoinsUsed),
          purchasedCoinsUsed: decimal(purchasedCoinsUsed),
          grossNaira: decimal(grossNaira),
          creatorShareNaira: decimal(grossNaira * 0.4),
          platformShareNaira: decimal(grossNaira - grossNaira * 0.4),
          metadata: {
            unlockId: unlock._id,
            method: normalizedMethod,
            isDirectAdUnlock: normalizedMethod === 'DIRECT_AD',
            seriesTitle: series.title,
            episodeTitle: episode.title,
            episodeNumber: episode.episodeNumber || null,
            promotionalCoinsUsed,
            purchasedCoinsUsed,
          },
        },
      ],
      { session }
    );

    const reconciledAds = sourceAdIds.length
      ? await AdRewardSession.find({
          rewardId: { $in: sourceAdIds },
          reconciledRevenueNaira: { $ne: null },
        }).session(session)
      : [];
    const allAdsReconciled = sourceAdIds.length > 0 && reconciledAds.length === sourceAdIds.length;
    const viewerIsCreator = String(creator.userId) === String(userId);
    if (viewerIsCreator) {
      transaction.creatorShareNaira = decimal(0);
      transaction.platformShareNaira = decimal(numeric(transaction.grossNaira));
      transaction.metadata = {
        ...(transaction.metadata || {}),
        promoAdAllocations,
      };
      await transaction.save({ session });
    } else if (normalizedMethod === 'VIP_CREDIT') {
      await createCreatorEarning({
        creator,
        creatorId,
        episode,
        unlock,
        source: 'VIP_CREDIT',
        grossNaira,
        session,
      });
    } else if (purchasedCoinsUsed > 0 || promotionalCoinsUsed > 0) {
      const earning = await createCreatorEarning({
        creator,
        creatorId,
        episode,
        unlock,
        source: purchasedCoinsUsed > 0 ? 'PURCHASED_COIN' : 'PROMO_AD',
        grossNaira,
        purchasedCoinsUsed,
        promoAdAllocations,
        session,
      });
      transaction.grossNaira = earning.grossNaira;
      transaction.creatorShareNaira = earning.creatorAmountNaira;
      transaction.platformShareNaira = earning.platformAmountNaira;
      transaction.metadata = {
        ...(transaction.metadata || {}),
        promoAdAllocations,
      };
      await transaction.save({ session });
    } else if (normalizedMethod === 'DIRECT_AD') {
      const actualAdGross = allAdsReconciled
        ? money(reconciledAds.reduce((sum, item) => sum + numeric(item.reconciledRevenueNaira), 0))
        : 0;
      const earning = await createCreatorEarning({
        creator,
        creatorId,
        episode,
        unlock,
        source: earningSource,
        grossNaira: actualAdGross,
        sourceAdIds,
        batchId: allAdsReconciled ? reconciledAds[0].revenueBatchId : null,
        session,
      });
      if (allAdsReconciled && earning.status === 'PENDING') {
        await reconcileEarningForAds(earning, session, reconciledAds[0].revenueBatchId);
      }
    }

    return { replay: false, unlock, transaction, episode, wallet, creatorId, sourceAdIds };
  }, existingSession);
}

export async function reconcileAdRevenueBatch({
  periodStart,
  periodEnd,
  periodLabel = '',
  providerNetRevenueNaira,
  reconciledBy,
  reference = generateReference('ADREV'),
  session: existingSession = null,
}) {
  const start = new Date(periodStart);
  const end = new Date(periodEnd);
  const revenue = money(providerNetRevenueNaira);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || start >= end) {
    throw ledgerError('A valid reconciliation period is required.');
  }
  if (!Number.isFinite(revenue) || revenue < 0) throw ledgerError('Net ad revenue must be non-negative.');

  return inTransaction(async (session) => {
    const existingBatch = await AdRevenueBatch.findOne({ reference }).session(session);
    if (existingBatch) return { duplicate: true, batch: existingBatch };

    const completions = await AdRewardSession.find({
      provider: 'ROBINADS',
      purpose: { $in: ['DIRECT_EPISODE_UNLOCK', 'PROMO_REWARD'] },
      status: 'CONSUMED',
      verifiedAt: { $gte: start, $lt: end },
      reconciledRevenueNaira: null,
    })
      .sort({ verifiedAt: 1, rewardId: 1 })
      .session(session);
    if (!completions.length) throw ledgerError('No eligible unreconciled Robins Ads completions in this period.');

    const totalCents = Math.round(revenue * 100);
    const baseCents = Math.floor(totalCents / completions.length);
    let remainderCents = totalCents - baseCents * completions.length;
    const revenueByRewardId = new Map();
    const batchCompletions = completions.map((item) => {
      const cents = baseCents + (remainderCents-- > 0 ? 1 : 0);
      const allocated = cents / 100;
      revenueByRewardId.set(item.rewardId, allocated);
      return {
        rewardId: item.rewardId,
        purpose: item.purpose,
        userId: item.userId,
        targetId: item.targetId,
        netRevenueNaira: decimal(allocated),
      };
    });
    const [batch] = await AdRevenueBatch.create(
      [
        {
          reference,
          periodStart: start,
          periodEnd: end,
          periodLabel: String(periodLabel || '').trim(),
          providerNetRevenueNaira: decimal(revenue),
          creatorShareNaira: decimal(money(revenue * 0.4)),
          platformShareNaira: decimal(money(revenue - money(revenue * 0.4))),
          perCompletionRevenueNaira: decimal(revenue / completions.length),
          eligibleCompletionCount: completions.length,
          completions: batchCompletions,
          reconciledBy,
        },
      ],
      { session }
    );

    for (const adSession of completions) {
      const updated = await AdRewardSession.updateOne(
        { _id: adSession._id, reconciledRevenueNaira: null },
        {
          $set: {
            reconciledRevenueNaira: decimal(revenueByRewardId.get(adSession.rewardId)),
            revenueBatchId: batch._id,
          },
        },
        { session }
      );
      if (updated.modifiedCount !== 1) throw ledgerError('An ad completion was reconciled concurrently.', 409);
    }

    const pendingEarnings = await CreatorEarning.find({
      status: 'PENDING',
      $or: [
        { sourceAdIds: { $in: [...revenueByRewardId.keys()] } },
        { 'promoAdAllocations.rewardId': { $in: [...revenueByRewardId.keys()] } },
      ],
    }).session(session);
    let promotedCount = 0;
    const notifiedUsers = new Set();
    for (const earning of pendingEarnings) {
      if (await reconcileEarningForAds(earning, session, batch._id)) {
        promotedCount += 1;
        notifiedUsers.add(String(earning.userId));
      }
    }
    if (notifiedUsers.size) {
      await Notification.create(
        [...notifiedUsers].map((userId) => ({
          userId,
          type: 'REWARD_EARNED',
          title: 'Ad revenue reconciled',
          message: 'Your eligible creator earnings are now available for withdrawal.',
          targetUrl: '#wallet',
          dedupeKey: `ad-reconciliation-${batch._id}-${userId}`,
        })),
        { session }
      );
    }
    return { duplicate: false, batch, promotedCount };
  }, existingSession);
}

export { VIP_PROMO_REJECTION };

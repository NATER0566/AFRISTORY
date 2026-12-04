import mongoose from 'mongoose';
import User from '../models/User.js';
import Creator from '../models/Creator.js';
import Report from '../models/Report.js';
import Series from '../models/Series.js';
import Episode from '../models/Episode.js';
import Wallet from '../models/Wallet.js';
import CoinLot from '../models/CoinLot.js';
import CreatorEarning from '../models/CreatorEarning.js';
import AdRevenueBatch from '../models/AdRevenueBatch.js';
import Transaction from '../models/Transaction.js';
import Unlock from '../models/Unlock.js';
import AdRewardSession from '../models/AdRewardSession.js';
import FinancialConfig from '../models/FinancialConfig.js';
import Follow from '../models/Follow.js';
import Notification from '../models/Notification.js';
import Subscription from '../models/Subscription.js';
import { verifyAdmin } from '../middleware/auth.js';
import { sendSuccess, sendError } from '../utils/response.js';
import { paginate, formatDecimal } from '../utils/helpers.js';
import { createNotification } from '../utils/notificationService.js';
import { reconcileAdRevenueBatch } from '../services/ledgerService.js';

const DEFAULT_COIN_PACKAGES = {
  STARTER: { coins: 100, naira: 200, promotionalCoins: 0, active: true },
  PLUS: { coins: 300, naira: 600, promotionalCoins: 0, active: true },
  PREMIUM: { coins: 1000, naira: 2000, promotionalCoins: 0, active: true },
  ELITE: { coins: 3000, naira: 6000, promotionalCoins: 0, active: true },
};

const DEFAULT_VIP_PACKAGES = {
  VIP_STARTER: { purchasedCoinPrice: 100, vipCreditsGranted: 120, active: true },
  VIP_PLUS: { purchasedCoinPrice: 250, vipCreditsGranted: 325, active: true },
  VIP_PREMIUM: { purchasedCoinPrice: 500, vipCreditsGranted: 700, active: true },
};

const DEBIT_TRANSACTION_TYPES = new Set([
  'EPISODE_UNLOCK',
  'UNLOCK',
  'COIN_SPEND',
  'SPEND',
  'PAYOUT',
  'WITHDRAWAL',
  'DEBIT',
  'VIP_PURCHASE',
]);

const safeDouble = (fieldPath) => ({
  $convert: {
    input: fieldPath,
    to: 'double',
    onError: 0,
    onNull: 0,
  },
});

async function getFinancialConfig() {
  return FinancialConfig.findOneAndUpdate(
    { key: 'default' },
    {
      $setOnInsert: {
        key: 'default',
        coinPackages: DEFAULT_COIN_PACKAGES,
        vipPackages: DEFAULT_VIP_PACKAGES,
        promoRewardAmount: 5,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

function toNum(val) {
  if (val === null || val === undefined) return 0;
  return Number(val.toString ? val.toString() : val) || 0;
}

function decimal(value) {
  return mongoose.Types.Decimal128.fromString((Number(value) || 0).toFixed(2));
}

async function computeAdminAccountingSummary() {
  const [
    walletTotalsAgg,
    lotTotalsAgg,
    txTotalsAgg,
    creatorEarningAgg,
    directAdCompletions,
    promoAdCompletions,
    adBatchAgg,
    recentBatches,
  ] = await Promise.all([
    Wallet.aggregate([
      {
        $group: {
          _id: null,
          purchasedCoinsOutstanding: { $sum: safeDouble('$purchasedCoins') },
          promotionalCoinsOutstanding: { $sum: safeDouble('$promotionalCoins') },
          legacyRestrictedCoinsOutstanding: { $sum: safeDouble('$legacyRestrictedCoins') },
          vipCreditsOutstanding: { $sum: safeDouble('$vipCredits') },
          pendingCreatorEarnings: { $sum: safeDouble('$pendingCreatorEarnings') },
          availableCreatorEarnings: { $sum: safeDouble('$availableCreatorEarnings') },
          withdrawnCreatorEarnings: { $sum: safeDouble('$withdrawnCreatorEarnings') },
        },
      },
    ]),
    CoinLot.aggregate([
      {
        $group: {
          _id: '$source',
          initialCoins: { $sum: safeDouble('$initialCoins') },
          remainingCoins: { $sum: safeDouble('$remainingCoins') },
          cashValueNaira: { $sum: safeDouble('$cashValueNaira') },
          providerFeeNaira: { $sum: safeDouble('$providerFeeNaira') },
        },
      },
    ]),
    Transaction.aggregate([
      { $match: { status: 'SUCCESS' } },
      {
        $group: {
          _id: { type: '$type', source: '$source' },
          totalAmount: { $sum: safeDouble('$amount') },
          totalGrossNaira: { $sum: safeDouble('$grossNaira') },
          totalCreatorShareNaira: { $sum: safeDouble('$creatorShareNaira') },
          totalPlatformShareNaira: { $sum: safeDouble('$platformShareNaira') },
          totalProviderFeeNaira: { $sum: safeDouble('$providerFeeNaira') },
          count: { $sum: 1 },
        },
      },
    ]),
    CreatorEarning.aggregate([
      {
        $group: {
          _id: { source: '$source', status: '$status' },
          grossNaira: { $sum: safeDouble('$grossNaira') },
          creatorAmountNaira: { $sum: safeDouble('$creatorAmountNaira') },
          platformAmountNaira: { $sum: safeDouble('$platformAmountNaira') },
          count: { $sum: 1 },
        },
      },
    ]),
    AdRewardSession.countDocuments({
      provider: 'ROBINADS',
      purpose: 'DIRECT_EPISODE_UNLOCK',
      status: { $in: ['COMPLETED', 'CONSUMED'] },
    }),
    AdRewardSession.countDocuments({
      provider: 'ROBINADS',
      purpose: 'PROMO_REWARD',
      status: { $in: ['COMPLETED', 'CONSUMED'] },
    }),
    AdRevenueBatch.aggregate([
      {
        $group: {
          _id: null,
          reconciledRevenueNaira: { $sum: safeDouble('$providerNetRevenueNaira') },
          allocatedCreatorNaira: {
            $sum: {
              $cond: [
                { $gt: [safeDouble('$creatorShareNaira'), 0] },
                safeDouble('$creatorShareNaira'),
                { $multiply: [safeDouble('$providerNetRevenueNaira'), 0.4] },
              ],
            },
          },
          allocatedPlatformNaira: {
            $sum: {
              $cond: [
                { $gt: [safeDouble('$platformShareNaira'), 0] },
                safeDouble('$platformShareNaira'),
                { $multiply: [safeDouble('$providerNetRevenueNaira'), 0.6] },
              ],
            },
          },
        },
      },
    ]),
    AdRevenueBatch.find().sort({ createdAt: -1 }).limit(10).lean(),
  ]);

  const w = walletTotalsAgg[0] || {};
  const lotMap = Object.fromEntries(lotTotalsAgg.map((row) => [row._id, row]));

  let grossPurchasedCoinSalesNaira = 0;
  let purchasedCoinsSold = 0;
  let purchasedCoinsSpent = 0;
  let promotionalCoinsIssued = 0;
  let promotionalCoinsSpent = 0;
  let vipCreditsSold = 0;
  let vipCreditsSpent = 0;
  let paystackProcessingExpensesNaira = 0;

  for (const row of txTotalsAgg) {
    const type = row._id?.type;
    const source = row._id?.source;
    if (type === 'COIN_PURCHASE' && source === 'PURCHASED') {
      grossPurchasedCoinSalesNaira += toNum(row.totalGrossNaira);
      purchasedCoinsSold += toNum(row.totalAmount);
      paystackProcessingExpensesNaira += toNum(row.totalProviderFeeNaira);
    } else if (type === 'PROMO_REWARD' && source === 'PROMOTIONAL') {
      promotionalCoinsIssued += toNum(row.totalAmount);
    } else if (type === 'VIP_PURCHASE') {
      vipCreditsSold += toNum(row.totalAmount);
    } else if (type === 'EPISODE_UNLOCK') {
      if (source === 'PURCHASED') purchasedCoinsSpent += toNum(row.totalAmount);
      if (source === 'PROMOTIONAL') promotionalCoinsSpent += toNum(row.totalAmount);
      if (source === 'VIP_CREDIT') vipCreditsSpent += toNum(row.totalAmount);
    }
  }

  if (lotMap.PURCHASED) {
    purchasedCoinsSold = Math.max(purchasedCoinsSold, toNum(lotMap.PURCHASED.initialCoins));
    grossPurchasedCoinSalesNaira = Math.max(
      grossPurchasedCoinSalesNaira,
      toNum(lotMap.PURCHASED.cashValueNaira)
    );
    paystackProcessingExpensesNaira = Math.max(
      paystackProcessingExpensesNaira,
      toNum(lotMap.PURCHASED.providerFeeNaira)
    );
  }
  if (lotMap.PROMOTIONAL) {
    promotionalCoinsIssued = Math.max(promotionalCoinsIssued, toNum(lotMap.PROMOTIONAL.initialCoins));
  }

  const creatorEarningsBySource = {
    PURCHASED_COIN: 0,
    DIRECT_AD: 0,
    PROMO_AD: 0,
    VIP_CREDIT: 0,
  };
  let recognizedCreatorNaira = 0;
  let recognizedPlatformGrossNaira = 0;

  for (const row of creatorEarningAgg) {
    const src = row._id?.source;
    const creatorAmt = toNum(row.creatorAmountNaira);
    const platformAmt = toNum(row.platformAmountNaira);
    if (src && Object.prototype.hasOwnProperty.call(creatorEarningsBySource, src)) {
      creatorEarningsBySource[src] += creatorAmt;
    }
    recognizedCreatorNaira += creatorAmt;
    recognizedPlatformGrossNaira += platformAmt;
  }

  const adBatchTotals = adBatchAgg[0] || {};
  const actualReconciledAdRevenueNaira = toNum(adBatchTotals.reconciledRevenueNaira);

  const afristoryGrossAllocationNaira = recognizedPlatformGrossNaira;
  const afristoryNetAfterExpensesNaira =
    afristoryGrossAllocationNaira - paystackProcessingExpensesNaira;

  return {
    grossPurchasedCoinSalesNaira: formatDecimal(grossPurchasedCoinSalesNaira),
    purchasedCoinsSold: formatDecimal(purchasedCoinsSold),
    purchasedCoinsOutstanding: formatDecimal(w.purchasedCoinsOutstanding || 0),
    purchasedCoinsSpent: formatDecimal(purchasedCoinsSpent),
    promotionalCoinsIssued: formatDecimal(promotionalCoinsIssued),
    promotionalCoinsSpent: formatDecimal(promotionalCoinsSpent),
    promotionalCoinsOutstanding: formatDecimal(w.promotionalCoinsOutstanding || 0),
    legacyRestrictedCoinsOutstanding: formatDecimal(w.legacyRestrictedCoinsOutstanding || 0),
    vipCreditsSold: formatDecimal(vipCreditsSold),
    vipCreditsOutstanding: formatDecimal(w.vipCreditsOutstanding || 0),
    vipCreditsSpent: formatDecimal(vipCreditsSpent),
    directEpisodeAdCompletions,
    promotionalAdCompletions,
    actualReconciledAdRevenueNaira: formatDecimal(actualReconciledAdRevenueNaira),
    creatorEarningsBySource: {
      PURCHASED: formatDecimal(creatorEarningsBySource.PURCHASED_COIN),
      DIRECT_AD: formatDecimal(creatorEarningsBySource.DIRECT_AD),
      PROMO_AD: formatDecimal(creatorEarningsBySource.PROMO_AD),
      VIP_CREDIT: formatDecimal(creatorEarningsBySource.VIP_CREDIT),
    },
    totalCreatorEarningsAllocatedNaira: formatDecimal(recognizedCreatorNaira),
    paystackProcessingExpensesNaira: formatDecimal(paystackProcessingExpensesNaira),
    afristoryGrossAllocationNaira: formatDecimal(afristoryGrossAllocationNaira),
    afristoryNetAfterExpensesNaira: formatDecimal(afristoryNetAfterExpensesNaira),
    pendingCreatorEarningsNaira: formatDecimal(w.pendingCreatorEarnings || 0),
    withdrawableCreatorEarningsNaira: formatDecimal(w.availableCreatorEarnings || 0),
    withdrawnCreatorEarningsNaira: formatDecimal(w.withdrawnCreatorEarnings || 0),
    recentReconciliationBatches: recentBatches.map((batch) => ({
      ...batch,
      providerNetRevenueNaira: formatDecimal(batch.providerNetRevenueNaira || 0),
      creatorShareNaira: formatDecimal(
        toNum(batch.creatorShareNaira) || toNum(batch.providerNetRevenueNaira) * 0.4
      ),
      platformShareNaira: formatDecimal(
        toNum(batch.platformShareNaira) || toNum(batch.providerNetRevenueNaira) * 0.6
      ),
    })),
  };
}

async function getAdminLiveOverview() {
  const day = 24 * 60 * 60 * 1000;
  const now = new Date();
  const [last24Hours, last7Days, last30Days] = [1, 7, 30].map(
    (days) => new Date(now.getTime() - days * day)
  );
  const creatorUserIds = await Creator.distinct('userId');
  const seriesCreatorIds = await Series.distinct('creatorId');
  const seriesOwnerUserIds = seriesCreatorIds.length
    ? await Creator.distinct('userId', { _id: { $in: seriesCreatorIds } })
    : [];
  const allCreatorUserObjectIds = [
    ...new Set([
      ...creatorUserIds.filter(Boolean).map((id) => String(id)),
      ...seriesOwnerUserIds.filter(Boolean).map((id) => String(id)),
    ]),
  ].map((id) => new mongoose.Types.ObjectId(id));
  const creatorIdsFilter = allCreatorUserObjectIds.length
    ? allCreatorUserObjectIds
    : [new mongoose.Types.ObjectId()];

  const [
    totalUsers,
    newUsers24h,
    newUsers7d,
    newUsers30d,
    activeCreators,
    verifiedCreators,
    adminAccounts,
    suspendedAccounts,
    totalSeries,
    totalEpisodes,
    freeEpisodes,
    coinLockedEpisodes,
    totalViews,
    unlockBreakdownAgg,
    totalFollows,
    activeSubscriptions,
    activeNotifications,
    creatorWalletTotals,
    pendingPayoutTotals,
    paidPayoutTotals,
    purchaseTotals,
    purchasedCreatorLiability,
    adRevenueByPurpose,
    promoLots,
    unbackedTxCreditsAgg,
    walletCoinTotalsAgg,
    promoUnlockTotals,
    pendingPromoUnlockCoins,
    pendingAdCreatorEarnings,
    verifiedRewardAdsCount,
    unreconciledDirectAdUnlocks,
  ] = await Promise.all([
    User.countDocuments(),
    User.countDocuments({ createdAt: { $gte: last24Hours } }),
    User.countDocuments({ createdAt: { $gte: last7Days } }),
    User.countDocuments({ createdAt: { $gte: last30Days } }),
    User.countDocuments({
      isActive: { $ne: false },
      $or: [
        { role: { $in: ['CREATOR', 'creator'] } },
        ...(allCreatorUserObjectIds.length ? [{ _id: { $in: allCreatorUserObjectIds } }] : []),
      ],
    }),
    Creator.countDocuments({ isVerified: true }),
    User.countDocuments({ $or: [{ role: { $in: ['ADMIN', 'admin'] } }, { isAdmin: true }] }),
    User.countDocuments({ isActive: false }),
    Series.countDocuments(),
    Episode.countDocuments(),
    Episode.countDocuments({ isFree: true }),
    Episode.countDocuments({ isFree: { $ne: true } }),
    Episode.aggregate([
      { $group: { _id: null, total: { $sum: safeDouble('$totalViews') } } },
    ]),
    Unlock.aggregate([
      { $match: { isActive: true } },
      {
        $project: {
          methodUpper: { $toUpper: { $ifNull: ['$method', ''] } },
          sourceUpper: { $toUpper: { $ifNull: ['$source', ''] } },
          purchasedUsed: safeDouble('$purchasedCoinsUsed'),
          promoUsed: safeDouble('$promotionalCoinsUsed'),
          coinsUsed: safeDouble('$coinsUsed'),
        },
      },
      {
        $project: {
          bucket: {
            $switch: {
              branches: [
                {
                  case: { $in: ['$methodUpper', ['AD', 'DIRECT_AD']] },
                  then: 'AD',
                },
                {
                  case: { $in: ['$methodUpper', ['VIP', 'VIP_CREDIT']] },
                  then: 'VIP',
                },
                {
                  case: {
                    $or: [
                      { $gt: ['$promoUsed', 0] },
                      { $eq: ['$methodUpper', 'PROMOTIONAL'] },
                      { $eq: ['$sourceUpper', 'PROMOTIONAL'] },
                    ],
                  },
                  then: 'PROMO',
                },
                {
                  case: {
                    $or: [
                      { $gt: ['$purchasedUsed', 0] },
                      { $eq: ['$methodUpper', 'PURCHASED'] },
                      { $eq: ['$sourceUpper', 'PURCHASED'] },
                    ],
                  },
                  then: 'PURCHASED',
                },
              ],
              default: 'PROMO',
            },
          },
          coinsUsed: 1,
          promoUsed: 1,
        },
      },
      {
        $group: {
          _id: '$bucket',
          count: { $sum: 1 },
          totalCoins: {
            $sum: {
              $cond: [{ $gt: ['$promoUsed', 0] }, '$promoUsed', '$coinsUsed'],
            },
          },
        },
      },
    ]),
    Follow.countDocuments(),
    Subscription.countDocuments({ status: 'ACTIVE', expiresAt: { $gt: now } }),
    Notification.countDocuments({ read: false }),
    Wallet.aggregate([
      { $match: { userId: { $in: creatorIdsFilter } } },
      {
        $group: {
          _id: null,
          available: { $sum: safeDouble('$availableCreatorEarnings') },
          pending: { $sum: safeDouble('$pendingCreatorEarnings') },
          paid: { $sum: safeDouble('$withdrawnCreatorEarnings') },
        },
      },
    ]),
    Transaction.aggregate([
      { $match: { type: 'PAYOUT', status: 'PENDING' } },
      { $group: { _id: null, total: { $sum: safeDouble('$amount') } } },
    ]),
    Transaction.aggregate([
      { $match: { type: 'PAYOUT', status: 'SUCCESS' } },
      { $group: { _id: null, total: { $sum: safeDouble('$amount') } } },
    ]),
    Promise.all([
      Transaction.aggregate([
        { $match: { type: 'COIN_PURCHASE', source: 'PURCHASED', status: 'SUCCESS' } },
        {
          $group: {
            _id: null,
            gross: { $sum: safeDouble('$grossNaira') },
            fees: { $sum: safeDouble('$providerFeeNaira') },
          },
        },
      ]),
      CoinLot.aggregate([
        { $match: { source: 'PURCHASED' } },
        {
          $group: {
            _id: null,
            gross: { $sum: safeDouble('$cashValueNaira') },
            fees: { $sum: safeDouble('$providerFeeNaira') },
          },
        },
      ]),
    ]),
    CreatorEarning.aggregate([
      { $match: { source: 'PURCHASED_COIN' } },
      {
        $group: {
          _id: null,
          total: {
            $sum: {
              $cond: [
                { $gt: [safeDouble('$purchasedCreatorAmountNaira'), 0] },
                safeDouble('$purchasedCreatorAmountNaira'),
                safeDouble('$creatorAmountNaira'),
              ],
            },
          },
        },
      },
    ]),
    AdRevenueBatch.aggregate([
      { $match: { status: 'RECONCILED' } },
      { $unwind: '$completions' },
      {
        $group: {
          _id: '$completions.purpose',
          gross: { $sum: safeDouble('$completions.netRevenueNaira') },
          count: { $sum: 1 },
        },
      },
    ]),
    CoinLot.aggregate([
      { $match: { source: { $in: ['PROMOTIONAL', 'LEGACY'] } } },
      {
        $group: {
          _id: {
            $cond: [
              {
                $and: [
                  { $eq: ['$source', 'PROMOTIONAL'] },
                  { $gt: [{ $size: { $ifNull: ['$rewardAdIds', []] } }, 0] },
                ],
              },
              'AD_BACKED',
              'UNBACKED',
            ],
          },
          issued: { $sum: safeDouble('$initialCoins') },
          remaining: { $sum: safeDouble('$remainingCoins') },
          payoutWeightNaira: { $sum: safeDouble('$cashValueNaira') },
        },
      },
    ]),
    Transaction.aggregate([
      {
        $match: {
          status: 'SUCCESS',
          direction: { $ne: 'DEBIT' },
          type: { $in: ['DAILY_CHECKIN', 'SIGNUP_BONUS', 'BONUS', 'PROMO_REWARD'] },
          $or: [{ rewardId: { $exists: false } }, { rewardId: null }, { rewardId: '' }],
        },
      },
      { $group: { _id: null, issued: { $sum: safeDouble('$amount') } } },
    ]),
    Wallet.aggregate([
      {
        $group: {
          _id: null,
          promoRemaining: { $sum: safeDouble('$promotionalCoins') },
          legacyRemaining: { $sum: safeDouble('$legacyRestrictedCoins') },
        },
      },
    ]),
    Unlock.aggregate([
      { $match: { isActive: true } },
      {
        $project: {
          promoSpent: {
            $cond: [
              { $gt: [safeDouble('$promotionalCoinsUsed'), 0] },
              safeDouble('$promotionalCoinsUsed'),
              {
                $cond: [
                  {
                    $and: [
                      { $not: [{ $in: [{ $toUpper: { $ifNull: ['$method', ''] } }, ['AD', 'DIRECT_AD', 'VIP', 'VIP_CREDIT']] }] },
                      { $lte: [safeDouble('$purchasedCoinsUsed'), 0] },
                    ],
                  },
                  safeDouble('$coinsUsed'),
                  0,
                ],
              },
            ],
          },
          adBackedSpent: {
            $sum: {
              $map: {
                input: { $ifNull: ['$promoAdAllocations', []] },
                as: 'allocation',
                in: { $convert: { input: '$$allocation.coins', to: 'double', onError: 0, onNull: 0 } },
              },
            },
          },
        },
      },
      {
        $group: {
          _id: null,
          promoSpent: { $sum: '$promoSpent' },
          adBackedSpent: { $sum: '$adBackedSpent' },
        },
      },
    ]),
    Unlock.aggregate([
      { $match: { isActive: true, 'promoAdAllocations.0': { $exists: true } } },
      { $unwind: '$promoAdAllocations' },
      {
        $lookup: {
          from: AdRewardSession.collection.name,
          localField: 'promoAdAllocations.rewardId',
          foreignField: 'rewardId',
          as: 'adSession',
        },
      },
      { $unwind: '$adSession' },
      { $match: { 'adSession.reconciledRevenueNaira': null } },
      {
        $group: {
          _id: null,
          coins: {
            $sum: {
              $convert: {
                input: '$promoAdAllocations.coins',
                to: 'double',
                onError: 0,
                onNull: 0,
              },
            },
          },
        },
      },
    ]),
    CreatorEarning.aggregate([
      { $match: { source: { $in: ['DIRECT_AD', 'PROMO_AD'] }, status: 'PENDING' } },
      {
        $group: {
          _id: null,
          total: { $sum: safeDouble('$pendingCreatorAmountNaira') },
        },
      },
    ]),
    AdRewardSession.countDocuments({
      provider: 'ROBINADS',
      status: { $in: ['COMPLETED', 'CONSUMED'] },
    }),
    AdRewardSession.countDocuments({
      provider: 'ROBINADS',
      purpose: 'DIRECT_EPISODE_UNLOCK',
      status: 'CONSUMED',
      reconciledRevenueNaira: null,
    }),
  ]);

  const unlockByBucket = Object.fromEntries(
    unlockBreakdownAgg.map((row) => [row._id, { count: toNum(row.count), coins: toNum(row.totalCoins) }])
  );
  const purchasedUnlocks = unlockByBucket.PURCHASED?.count || 0;
  const promoUnlocks = unlockByBucket.PROMO?.count || 0;
  const directAdUnlocks = unlockByBucket.AD?.count || 0;
  const vipUnlocks = unlockByBucket.VIP?.count || 0;
  const totalUnlocks = purchasedUnlocks + promoUnlocks + directAdUnlocks + vipUnlocks;

  const adRevenue = Object.fromEntries(
    adRevenueByPurpose.map((row) => [row._id, { gross: toNum(row.gross), count: row.count }])
  );
  const promoAdGross = adRevenue.PROMO_REWARD?.gross || 0;
  const directAdGross = adRevenue.DIRECT_EPISODE_UNLOCK?.gross || 0;
  const purchaseGross = Math.max(
    toNum(purchaseTotals[0][0]?.gross),
    toNum(purchaseTotals[1][0]?.gross)
  );
  const purchaseFees = Math.max(
    toNum(purchaseTotals[0][0]?.fees),
    toNum(purchaseTotals[1][0]?.fees)
  );
  const purchasedLiability = toNum(purchasedCreatorLiability[0]?.total);
  const purchasedPlatformNet = purchaseGross - purchasedLiability - purchaseFees;
  const promoCreatorShare = promoAdGross * 0.4;
  const promoPlatformShare = promoAdGross - promoCreatorShare;
  const directPlatformShare = directAdGross * 0.6;
  const promoLotsBySource = Object.fromEntries(
    promoLots.map((row) => [
      row._id,
      {
        issued: toNum(row.issued),
        remaining: toNum(row.remaining),
        payoutWeightNaira: toNum(row.payoutWeightNaira),
      },
    ])
  );
  const promoSpent = promoUnlockTotals[0] || {};
  const walletCoins = walletCoinTotalsAgg[0] || {};
  const adBackedIssued = promoLotsBySource.AD_BACKED?.issued || 0;
  const adBackedSpent = toNum(promoSpent.adBackedSpent);
  const unbackedSpent = Math.max(0, toNum(promoSpent.promoSpent) - adBackedSpent);
  const unbackedLotIssued = promoLotsBySource.UNBACKED?.issued || 0;
  const unbackedTxIssued = toNum(unbackedTxCreditsAgg[0]?.issued);
  const totalWalletPromoRemaining =
    toNum(walletCoins.promoRemaining) + toNum(walletCoins.legacyRemaining);
  const impliedTotalPromoIssued =
    toNum(promoSpent.promoSpent) + totalWalletPromoRemaining;
  const unbackedIssued = Math.max(
    unbackedLotIssued,
    unbackedTxIssued,
    unbackedSpent,
    Math.max(0, impliedTotalPromoIssued - adBackedIssued)
  );
  const wallet = creatorWalletTotals[0] || {};
  const money = (value) => Number((Number(value) || 0).toFixed(2));

  return {
    growth: {
      totalUsers,
      newUsers24h,
      newUsers7d,
      newUsers30d,
      activeCreators,
      verifiedCreators,
      adminAccounts,
      suspendedAccounts,
      totalSeries,
      totalEpisodes,
      freeEpisodes,
      coinLockedEpisodes,
      totalVideoViews: toNum(totalViews[0]?.total),
      totalUnlocks,
      purchasedCoinUnlocks: purchasedUnlocks,
      promotionalCoinUnlocks: promoUnlocks,
      directWatchAdUnlocks: directAdUnlocks,
      vipCreditUnlocks: vipUnlocks,
      totalFollows,
      activeSubscriptions,
      activeNotifications,
    },
    revenue: {
      purchasedCoinGrossNaira: money(purchaseGross),
      purchasedCoinCreatorLiabilityNaira: money(purchasedLiability),
      purchasedCoinProcessingFeesNaira: money(purchaseFees),
      purchasedCoinPlatformNetNaira: money(purchasedPlatformNet),
      promoAdReconciledGrossNaira: money(promoAdGross),
      promoAdCreatorShareNaira: money(promoCreatorShare),
      promoAdPlatformShareNaira: money(promoPlatformShare),
      directAdReconciledGrossNaira: money(directAdGross),
      directAdCreatorShareNaira: money(directAdGross * 0.4),
      directAdPlatformShareNaira: money(directPlatformShare),
      bannerAdRevenueNaira: null,
      bannerAdsTracked: false,
      totalPlatformRevenueNaira: money(purchasedPlatformNet + promoPlatformShare + directPlatformShare),
      totalCreatorAvailableNaira: money(wallet.available),
      totalCreatorPendingWithdrawalNaira: money(toNum(pendingPayoutTotals[0]?.total)),
      totalCreatorPaidOutNaira: money(toNum(paidPayoutTotals[0]?.total)),
      totalCreatorPendingEarningsNaira: money(wallet.pending),
    },
    promotionalPipeline: {
      verifiedRewardAdsCount,
      adBackedPromoCoinsIssued: money(adBackedIssued),
      adBackedPromoCoinsSpent: money(adBackedSpent),
      unreconciledPromoUnlockCoins: money(toNum(pendingPromoUnlockCoins[0]?.coins)),
      directAdUnlocksTotal: directAdUnlocks,
      unreconciledDirectAdUnlocks,
      nonPayableDirectAdUnlocks: Math.max(0, directAdUnlocks - unreconciledDirectAdUnlocks),
      unreconciledAdCreatorEarningsNaira: money(toNum(pendingAdCreatorEarnings[0]?.total)),
      unbackedPromoCoinsIssued: money(unbackedIssued),
      unbackedPromoPayoutWeightNaira: money(promoLotsBySource.UNBACKED?.payoutWeightNaira || 0),
      unbackedPromoCoinsSpent: money(unbackedSpent),
    },
  };
}

// =========================================================================
// DYNAMIC BANNER SCHEMA
// =========================================================================
const bannerSchema = new mongoose.Schema({
  title: { type: String, required: true },
  description: { type: String },
  mediaUrl: { type: String, required: true },
  mediaType: { type: String, enum: ['IMAGE', 'VIDEO'], required: true },
  targetUrl: { type: String },
  buttonText: { type: String },
  badgeText: { type: String },
  category: { type: String, enum: ['PROMO_IMAGE', 'PROMO_VIDEO', 'TRENDING'], required: true },
  isActive: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now },
});
const Banner = mongoose.models.Banner || mongoose.model('Banner', bannerSchema);

export default async function adminRoutes(fastify) {
  fastify.decorateRequest('adminAuthorized', false);
  fastify.addHook('preHandler', async (request, reply) => {
    if (!(await verifyAdmin(request, reply))) return reply;
  });

  fastify.get('/overview', async (request, reply) => {
    try {
      return sendSuccess(reply, await getAdminLiveOverview());
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch live admin overview', 500, error.message);
    }
  });

  fastify.get('/revenue', async (request, reply) => {
    try {
      const { revenue } = await getAdminLiveOverview();
      return sendSuccess(reply, revenue);
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch live revenue summary', 500, error.message);
    }
  });

  fastify.get('/reconciliation/preview', async (request, reply) => {
    try {
      const { periodStart, periodEnd, providerNetRevenueNaira } = request.query || {};
      const verifiedFrom = periodStart ? new Date(periodStart) : null;
      const verifiedTo = periodEnd ? new Date(periodEnd) : null;
      if (
        (periodStart && !Number.isFinite(verifiedFrom.getTime())) ||
        (periodEnd && !Number.isFinite(verifiedTo.getTime())) ||
        (verifiedFrom && verifiedTo && verifiedTo <= verifiedFrom)
      ) {
        return sendError(reply, 'A valid reconciliation period is required.', 400);
      }

      const filter = {
        provider: 'ROBINADS',
        status: 'CONSUMED',
        reconciledRevenueNaira: null,
      };
      if (verifiedFrom || verifiedTo) {
        filter.verifiedAt = {};
        if (verifiedFrom) filter.verifiedAt.$gte = verifiedFrom;
        if (verifiedTo) filter.verifiedAt.$lt = verifiedTo;
      }
      const completions = await AdRewardSession.find(filter)
        .select('rewardId purpose creatorId userId verifiedAt')
        .sort({ verifiedAt: 1, rewardId: 1 })
        .lean();
      const rewardIds = completions.map((item) => item.rewardId).filter(Boolean);
      const creatorsForAds = completions
        .filter((item) => item.purpose === 'DIRECT_EPISODE_UNLOCK' && item.creatorId)
        .map((item) => String(item.creatorId));
      const creatorProfiles = creatorsForAds.length
        ? await Creator.find({ _id: { $in: [...new Set(creatorsForAds)] } })
            .select('brandName')
            .lean()
        : [];
      const pendingEarnings = rewardIds.length
        ? await CreatorEarning.find({
            status: 'PENDING',
            $or: [
              { sourceAdIds: { $in: rewardIds } },
              { 'promoAdAllocations.rewardId': { $in: rewardIds } },
            ],
          })
            .populate('creatorId', 'brandName')
            .select('creatorId pendingCreatorAmountNaira sourceAdIds promoAdAllocations')
            .lean()
        : [];
      const byCreator = new Map();
      const profileById = new Map(creatorProfiles.map((creator) => [String(creator._id), creator]));
      for (const creatorId of creatorsForAds) {
        const creator = profileById.get(creatorId);
        const current = byCreator.get(creatorId) || {
          creatorId,
          creatorName: creator?.brandName || 'Creator',
          pendingEarningsCount: 0,
          pendingCreatorNaira: 0,
          eligibleDirectUnlocks: 0,
        };
        current.eligibleDirectUnlocks += 1;
        byCreator.set(creatorId, current);
      }
      for (const earning of pendingEarnings) {
        const creatorId = String(earning.creatorId?._id || earning.creatorId || '');
        if (!creatorId) continue;
        const current = byCreator.get(creatorId) || {
          creatorId,
          creatorName: earning.creatorId?.brandName || 'Creator',
          pendingEarningsCount: 0,
          pendingCreatorNaira: 0,
          eligibleDirectUnlocks: 0,
        };
        current.pendingEarningsCount += 1;
        current.pendingCreatorNaira += toNum(earning.pendingCreatorAmountNaira);
        byCreator.set(creatorId, current);
      }
      const rewardRevenue = Number(providerNetRevenueNaira);
      const hasRevenue = providerNetRevenueNaira !== undefined && Number.isFinite(rewardRevenue);
      const creatorShare = hasRevenue ? Math.round(rewardRevenue * 0.4 * 100) / 100 : null;
      return sendSuccess(reply, {
        eligibleCompletionCount: completions.length,
        eligiblePromoRewardCount: completions.filter((item) => item.purpose === 'PROMO_REWARD').length,
        eligibleDirectUnlockCount: completions.filter(
          (item) => item.purpose === 'DIRECT_EPISODE_UNLOCK'
        ).length,
        pendingCreatorEarningsCount: pendingEarnings.length,
        eligibleCreatorBreakdown: [...byCreator.values()].map((item) => ({
          ...item,
          pendingCreatorNaira: Number(item.pendingCreatorNaira.toFixed(2)),
        })),
        providerNetRevenueNaira: hasRevenue ? rewardRevenue : null,
        creatorShareNaira: creatorShare,
        platformShareNaira: hasRevenue ? Number((rewardRevenue - creatorShare).toFixed(2)) : null,
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to preview ad reconciliation', 500, error.message);
    }
  });

  fastify.post('/reconcile-promo-ads', async (request, reply) => {
    try {
      const {
        periodStart,
        periodEnd,
        periodLabel,
        providerNetRevenueNaira,
        reference,
      } = request.body || {};
      const result = await reconcileAdRevenueBatch({
        periodStart,
        periodEnd,
        periodLabel,
        providerNetRevenueNaira,
        reconciledBy: request.user._id,
        reference,
      });
      return sendSuccess(
        reply,
        result,
        result.duplicate ? 'Ad revenue batch already reconciled' : 'Ad revenue batch reconciled'
      );
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, error.message || 'Failed to reconcile ad revenue', error.statusCode || 400);
    }
  });

  fastify.get('/reconciliation/history', async (request, reply) => {
    try {
      const { page = 1, limit = 20 } = request.query || {};
      const { skip, limit: pageSize, page: currentPage } = paginate(page, limit);
      const [batches, total] = await Promise.all([
        AdRevenueBatch.find()
          .populate('reconciledBy', 'username email')
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(pageSize)
          .lean(),
        AdRevenueBatch.countDocuments(),
      ]);
      return sendSuccess(reply, {
        batches,
        pagination: {
          page: currentPage,
          limit: pageSize,
          total,
          pages: Math.ceil(total / pageSize),
        },
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch reconciliation history', 500, error.message);
    }
  });

  fastify.get('/payout-accounts', async (request, reply) => {
    try {
      const accounts = await Creator.find({
        'bankAccount.accountNumber': { $exists: true, $nin: [null, ''] },
      })
        .populate('userId', 'username email')
        .sort({ updatedAt: -1 })
        .lean();
      return sendSuccess(
        reply,
        accounts.map((creator) => ({
          creatorId: creator._id,
          creatorName: creator.brandName,
          user: creator.userId,
          bankAccount: creator.bankAccount || {},
        }))
      );
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch creator payout accounts', 500, error.message);
    }
  });

  fastify.patch('/creators/:id/payout-account', async (request, reply) => {
    try {
      const { status, reason } = request.body || {};
      const payoutStatus = String(status || '').toUpperCase();
      if (!['VERIFIED', 'REJECTED'].includes(payoutStatus)) {
        return sendError(reply, 'Status must be VERIFIED or REJECTED.', 400);
      }
      const creator = await Creator.findById(request.params.id);
      if (!creator) return sendError(reply, 'Creator not found', 404);
      if (
        payoutStatus === 'VERIFIED' &&
        ['bankName', 'accountName', 'accountNumber'].some(
          (field) => !String(creator.bankAccount?.[field] || '').trim()
        )
      ) {
        return sendError(reply, 'A complete bank name, account name, and account number are required.', 400);
      }
      creator.bankAccount = {
        ...(creator.bankAccount?.toObject?.() || creator.bankAccount || {}),
        payoutStatus,
      };
      await creator.save();
      if (creator.userId) {
        await createNotification({
          userId: creator.userId,
          type: 'SYSTEM',
          title: payoutStatus === 'VERIFIED' ? 'Payout account verified' : 'Payout account rejected',
          message:
            payoutStatus === 'VERIFIED'
              ? 'Your creator payout account has been verified.'
              : `Your creator payout account was rejected${reason ? `: ${reason}` : '.'}`,
          targetUrl: '#wallet',
          dedupeKey: `payout-account-${creator._id}-${Date.now()}`,
        });
      }
      return sendSuccess(reply, creator, 'Creator payout account updated');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to update creator payout account', 500, error.message);
    }
  });

  fastify.get('/content', async (request, reply) => {
    try {
      const { page = 1, limit = 50, search } = request.query || {};
      const { skip, limit: pageSize, page: currentPage } = paginate(page, limit);
      const seriesFilter = search ? { title: { $regex: search, $options: 'i' } } : {};
      const [series, seriesCount, episodes, episodeCount] = await Promise.all([
        Series.find(seriesFilter)
          .populate('creatorId', 'brandName penName userId')
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(pageSize)
          .lean(),
        Series.countDocuments(seriesFilter),
        Episode.find(search ? { title: { $regex: search, $options: 'i' } } : {})
          .populate({
            path: 'seriesId',
            select: 'title creatorId',
            populate: { path: 'creatorId', select: 'brandName penName' },
          })
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(pageSize)
          .lean(),
        Episode.countDocuments(search ? { title: { $regex: search, $options: 'i' } } : {}),
      ]);
      return sendSuccess(reply, {
        series,
        episodes,
        pagination: {
          page: currentPage,
          limit: pageSize,
          seriesTotal: seriesCount,
          episodeTotal: episodeCount,
        },
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch content inventory', 500, error.message);
    }
  });

  fastify.get('/ledger', async (request, reply) => {
    try {
      const [transactions, earnings, batches] = await Promise.all([
        Transaction.find().populate('userId', 'username email').sort({ createdAt: -1 }).limit(50).lean(),
        CreatorEarning.find()
          .populate('userId', 'username email')
          .sort({ createdAt: -1 })
          .limit(50)
          .lean(),
        AdRevenueBatch.find().sort({ createdAt: -1 }).limit(50).lean(),
      ]);
      const entries = [
        ...transactions.map((item) => {
          const typeUpper = String(item.type || '').toUpperCase();
          const sourceUpper = String(item.source || '').toUpperCase();
          const amountNaira = toNum(item.grossNaira);
          const rawAmount = amountNaira > 0 ? amountNaira : toNum(item.amount);
          const isDirectAdUnlock =
            rawAmount === 0 && (sourceUpper === 'DIRECT_AD' || sourceUpper === 'AD');
          const unit = isDirectAdUnlock
            ? 'ad_unlock'
            : amountNaira > 0 || ['PAYOUT', 'WITHDRAWAL'].includes(typeUpper)
              ? 'NGN'
              : 'coins';
          const isDebit =
            !isDirectAdUnlock &&
            (item.direction === 'DEBIT' ||
              (item.direction !== 'CREDIT' && DEBIT_TRANSACTION_TYPES.has(typeUpper)));
          const absAmount = Math.abs(rawAmount);
          return {
            id: String(item._id),
            type: item.type,
            source: item.source,
            status: item.status,
            direction: isDirectAdUnlock ? 'NEUTRAL' : isDebit ? 'DEBIT' : 'CREDIT',
            description: item.description,
            user: item.userId,
            amount: isDirectAdUnlock ? 0 : isDebit ? -absAmount : absAmount,
            unit,
            createdAt: item.createdAt,
          };
        }),
        ...earnings.map((item) => ({
          id: String(item._id),
          type: 'CREATOR_EARNING',
          source: item.source,
          status: item.status,
          direction: 'CREDIT',
          description: `Creator earnings for ${item.source}`,
          user: item.userId,
          amount: Math.abs(toNum(item.creatorAmountNaira)),
          unit: 'NGN',
          createdAt: item.createdAt,
        })),
        ...batches.map((item) => ({
          id: String(item._id),
          type: 'AD_RECONCILIATION',
          source: 'ROBINADS',
          status: item.status,
          direction: 'CREDIT',
          description: `${item.periodLabel || item.reference} · gross ${formatDecimal(item.providerNetRevenueNaira)} · creator ${formatDecimal(item.creatorShareNaira || 0)}`,
          user: null,
          amount: Math.abs(
            toNum(item.platformShareNaira) ||
              Math.round(toNum(item.providerNetRevenueNaira) * 0.6 * 100) / 100
          ),
          unit: 'NGN',
          createdAt: item.createdAt,
        })),
      ]
        .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))
        .slice(0, 50);
      return sendSuccess(reply, entries);
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch live ledger', 500, error.message);
    }
  });

  fastify.get('/health', async (request, reply) => {
    try {
      return sendSuccess(reply, {
        database: {
          status: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
          readyState: mongoose.connection.readyState,
          name: mongoose.connection.name || null,
        },
        uptimeSeconds: process.uptime(),
        checkedAt: new Date().toISOString(),
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch platform health', 500, error.message);
    }
  });

  // =========================================================================
  // 1. DASHBOARD ANALYTICS, ACCOUNTING & FINANCIAL CONFIG
  // =========================================================================

  fastify.get('/dashboard/stats', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const [
        totalUsers,
        totalCreators,
        pendingCreators,
        totalSeries,
        totalEpisodes,
        pendingReports,
        pendingPayouts,
        accounting,
      ] = await Promise.all([
        User.countDocuments(),
        Creator.countDocuments({ isVerified: true }),
        Creator.countDocuments({ isVerified: false, applicationStatus: { $ne: 'REJECTED' } }),
        Series.countDocuments(),
        Episode.countDocuments(),
        Report.countDocuments({ status: 'PENDING' }),
        Transaction.countDocuments({ type: 'PAYOUT', status: 'PENDING' }),
        computeAdminAccountingSummary(),
      ]);

      return sendSuccess(reply, {
        totalUsers,
        totalCreators,
        pendingCreators,
        totalSeries,
        totalEpisodes,
        pendingReports,
        pendingPayouts,
        totalVolume: accounting.grossPurchasedCoinSalesNaira || 0,
        accounting,
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch dashboard stats', 500, error.message);
    }
  });

  fastify.get('/accounting', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;
      const accounting = await computeAdminAccountingSummary();
      return sendSuccess(reply, accounting);
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch accounting report', 500, error.message);
    }
  });

  fastify.get('/analytics', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { startDate, endDate } = request.query;
      let dateFilter = { $gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) };

      if (startDate && endDate) {
        dateFilter = {
          $gte: new Date(startDate),
          $lte: new Date(endDate),
        };
      }

      const [newUsers, newSeries, newEpisodes, newTransactions] = await Promise.all([
        User.countDocuments({ createdAt: dateFilter }),
        Series.countDocuments({ createdAt: dateFilter }),
        Episode.countDocuments({ createdAt: dateFilter }),
        Transaction.countDocuments({ createdAt: dateFilter, status: 'SUCCESS' }),
      ]);

      return sendSuccess(reply, {
        period: {
          start: startDate || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
          end: endDate || new Date().toISOString(),
        },
        newUsers,
        newSeries,
        newEpisodes,
        newTransactions,
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch analytics', 500, error.message);
    }
  });

  fastify.get('/ads/stats', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const last24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

      const [
        totalSessions,
        verifiedSessions,
        consumedSessions,
        expiredSessions,
        directEpisodeCompletions,
        promoRewardCompletions,
        sessions24h,
        robinsUnlocks,
        recentSessions,
      ] = await Promise.all([
        AdRewardSession.countDocuments({ provider: 'ROBINADS' }),
        AdRewardSession.countDocuments({
          provider: 'ROBINADS',
          status: { $in: ['COMPLETED', 'CONSUMED'] },
        }),
        AdRewardSession.countDocuments({ provider: 'ROBINADS', status: 'CONSUMED' }),
        AdRewardSession.countDocuments({ provider: 'ROBINADS', status: 'EXPIRED' }),
        AdRewardSession.countDocuments({
          provider: 'ROBINADS',
          purpose: 'DIRECT_EPISODE_UNLOCK',
          status: { $in: ['COMPLETED', 'CONSUMED'] },
        }),
        AdRewardSession.countDocuments({
          provider: 'ROBINADS',
          purpose: 'PROMO_REWARD',
          status: { $in: ['COMPLETED', 'CONSUMED'] },
        }),
        AdRewardSession.countDocuments({ provider: 'ROBINADS', createdAt: { $gte: last24h } }),
        Unlock.countDocuments({
          method: { $in: ['AD', 'DIRECT_AD'] },
          provider: 'ROBINADS',
          isActive: true,
        }),
        AdRewardSession.find({ provider: 'ROBINADS' })
          .populate('userId', 'username email')
          .sort({ createdAt: -1 })
          .limit(20),
      ]);

      return sendSuccess(reply, {
        provider: 'ROBINADS',
        totalSessions,
        verifiedSessions,
        consumedSessions,
        expiredSessions,
        directEpisodeCompletions,
        promoRewardCompletions,
        sessions24h,
        robinsUnlocks,
        recentSessions,
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch Robins Ads stats', 500, error.message);
    }
  });

  fastify.get('/financial-config', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;
      const config = await getFinancialConfig();
      return sendSuccess(reply, config);
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch financial configuration', 500, error.message);
    }
  });

  fastify.put('/financial-config', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;
      const { coinPackages, vipPackages, promoRewardAmount = 5 } = request.body || {};
      if (Number(promoRewardAmount) !== 5) {
        return sendError(reply, 'Promotional rewards must be exactly 5 coins.', 400);
      }

      const expectedCoinKeys = Object.keys(DEFAULT_COIN_PACKAGES).sort();
      const expectedVipKeys = Object.keys(DEFAULT_VIP_PACKAGES).sort();
      if (
        !coinPackages ||
        JSON.stringify(Object.keys(coinPackages).sort()) !== JSON.stringify(expectedCoinKeys) ||
        !vipPackages ||
        JSON.stringify(Object.keys(vipPackages).sort()) !== JSON.stringify(expectedVipKeys)
      ) {
        return sendError(reply, 'All supported coin and VIP package definitions are required.', 400);
      }

      for (const [key, plan] of Object.entries(coinPackages)) {
        const coins = Number(plan?.coins);
        const naira = Number(plan?.naira);
        if (
          !Number.isSafeInteger(coins) ||
          coins <= 0 ||
          !Number.isFinite(naira) ||
          naira !== coins * 2 ||
          Number(plan?.promotionalCoins || 0) !== 0
        ) {
          return sendError(
            reply,
            `${key} must use ₦2 per coin and include no promotional coins.`,
            400
          );
        }
      }

      for (const [key, plan] of Object.entries(vipPackages)) {
        const price = Number(plan?.purchasedCoinPrice);
        const credits = Number(plan?.vipCreditsGranted);
        if (
          !Number.isSafeInteger(price) ||
          price < 0 ||
          !Number.isSafeInteger(credits) ||
          credits < 0 ||
          (plan?.active && (price === 0 || credits === 0))
        ) {
          return sendError(
            reply,
            `${key} must have valid whole-number coin and credit quantities.`,
            400
          );
        }
      }

      const config = await getFinancialConfig();
      config.coinPackages = coinPackages;
      config.vipPackages = vipPackages;
      config.promoRewardAmount = 5;
      config.updatedBy = request.user._id;
      await config.save();
      return sendSuccess(reply, config, 'Financial configuration updated');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to update financial configuration', 400, error.message);
    }
  });

  fastify.post('/ad-revenue/reconcile', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;
      const { periodStart, periodEnd, periodLabel, providerNetRevenueNaira, reference } = request.body || {};
      const result = await reconcileAdRevenueBatch({
        periodStart,
        periodEnd,
        periodLabel,
        providerNetRevenueNaira,
        reconciledBy: request.user._id,
        reference,
      });
      return sendSuccess(
        reply,
        result,
        result.duplicate ? 'Ad revenue batch already reconciled' : 'Ad revenue batch reconciled'
      );
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, error.message || 'Failed to reconcile ad revenue', error.statusCode || 400);
    }
  });

  // =========================================================================
  // HOMEPAGE BANNERS & SLIDESHOWS
  // =========================================================================

  fastify.get('/banners', async (request, reply) => {
    try {
      const { type } = request.query;
      const query = { isActive: true };
      if (type) query.mediaType = type;

      const banners = await Banner.find(query).sort({ createdAt: -1 });
      return sendSuccess(reply, banners);
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch banners', 500, error.message);
    }
  });

  fastify.post('/banners', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const newBanner = new Banner(request.body);
      await newBanner.save();

      return sendSuccess(reply, newBanner, 'Banner created successfully');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to create banner', 500, error.message);
    }
  });

  fastify.delete('/banners/:id', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { id } = request.params;
      await Banner.findByIdAndDelete(id);

      return sendSuccess(reply, null, 'Banner deleted successfully');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to delete banner', 500, error.message);
    }
  });

  // =========================================================================
  // 2. USER MANAGEMENT
  // =========================================================================

  fastify.get('/users', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { page = 1, limit = 10, role, search, status } = request.query;
      const { skip, limit: l, page: p } = paginate(page, limit);

      const query = {};
      if (role) query.role = role;
      if (status === 'active') query.isActive = true;
      if (status === 'suspended') query.isActive = false;

      if (search) {
        query.$or = [
          { username: { $regex: search, $options: 'i' } },
          { 'profile.displayName': { $regex: search, $options: 'i' } },
          { email: { $regex: search, $options: 'i' } },
        ];
      }

      const [users, total] = await Promise.all([
        User.find(query)
          .select('-passwordHash -pinHash')
          .skip(skip)
          .limit(l)
          .sort({ createdAt: -1 }),
        User.countDocuments(query),
      ]);
      const wallets = users.length
        ? await Wallet.find({ userId: { $in: users.map((user) => user._id) } }).lean()
        : [];
      const walletsByUser = new Map(wallets.map((wallet) => [String(wallet.userId), wallet]));

      return sendSuccess(reply, {
        users: users.map((user) => {
          const wallet = walletsByUser.get(String(user._id));
          return {
            ...user.toObject(),
            wallet: wallet
              ? {
                  purchasedCoins: formatDecimal(wallet.purchasedCoins || 0),
                  promotionalCoins: formatDecimal(wallet.promotionalCoins || 0),
                  creatorAvailableNaira: formatDecimal(wallet.availableCreatorEarnings || 0),
                }
              : { purchasedCoins: 0, promotionalCoins: 0, creatorAvailableNaira: 0 },
          };
        }),
        pagination: {
          page: p,
          limit: l,
          total,
          pages: Math.ceil(total / l),
        },
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch users', 500, error.message);
    }
  });

  fastify.get('/users/:userId', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { userId } = request.params;
      const user = await User.findById(userId).select('-passwordHash -pinHash');
      if (!user) return sendError(reply, 'User not found', 404);

      const [creatorProfile, wallet] = await Promise.all([
        Creator.findOne({ userId }),
        Wallet.findOne({ userId }),
      ]);

      return sendSuccess(reply, {
        user,
        creatorProfile: creatorProfile || null,
        wallet: wallet || null,
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch user details', 500, error.message);
    }
  });

  fastify.patch('/users/:userId', async (request, reply) => {
    try {
      const { role, isActive, isVerifiedCreator } = request.body || {};
      if (role !== undefined && !['USER', 'CREATOR', 'ADMIN'].includes(String(role).toUpperCase())) {
        return sendError(reply, 'Role must be USER, CREATOR, or ADMIN.', 400);
      }
      if (isActive !== undefined && typeof isActive !== 'boolean') {
        return sendError(reply, 'isActive must be a boolean.', 400);
      }
      if (isVerifiedCreator !== undefined && typeof isVerifiedCreator !== 'boolean') {
        return sendError(reply, 'isVerifiedCreator must be a boolean.', 400);
      }
      const user = await User.findById(request.params.userId);
      if (!user) return sendError(reply, 'User not found', 404);
      if (role !== undefined) user.role = String(role).toUpperCase();
      if (isActive !== undefined) user.isActive = isActive;
      await user.save();

      if (isVerifiedCreator !== undefined) {
        await Creator.findOneAndUpdate(
          { userId: user._id },
          {
            $set: {
              isVerified: isVerifiedCreator,
              applicationStatus: isVerifiedCreator ? 'APPROVED' : 'PENDING',
            },
          }
        );
        if (isVerifiedCreator && user.role === 'USER') {
          user.role = 'CREATOR';
          await user.save();
        }
      }
      return sendSuccess(reply, user, 'User updated successfully');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to update user', 400, error.message);
    }
  });

  fastify.put('/users/:userId/suspend', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { userId } = request.params;
      const { reason } = request.body || {};

      const user = await User.findById(userId);
      if (!user) return sendError(reply, 'User not found', 404);

      user.isActive = false;
      await user.save();

      createNotification({
        userId: user._id,
        type: 'ACCOUNT_SUSPENDED',
        title: 'Account Suspended',
        message: reason || 'Your account has been suspended for violating terms of service.',
        targetUrl: '#support',
        dedupeKey: `user_suspend_${user._id}_${Date.now()}`,
      }).catch((err) => fastify.log.error('Notification error:', err));

      return sendSuccess(reply, null, 'User suspended successfully');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to suspend user', 500, error.message);
    }
  });

  fastify.put('/users/:userId/unsuspend', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { userId } = request.params;
      const user = await User.findById(userId);
      if (!user) return sendError(reply, 'User not found', 404);

      user.isActive = true;
      await user.save();

      return sendSuccess(reply, null, 'User unsuspended successfully');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to unsuspend user', 500, error.message);
    }
  });

  // =========================================================================
  // 3. CREATOR ONBOARDING & VERIFICATION
  // =========================================================================

  fastify.get('/creators', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { page = 1, limit = 10, verified } = request.query;
      const { skip, limit: l, page: p } = paginate(page, limit);

      const query = {};
      if (verified !== undefined) {
        const isVer = verified === 'true';
        query.isVerified = isVer;
        if (!isVer) {
          query.applicationStatus = { $ne: 'REJECTED' };
        }
      }

      const [creators, total] = await Promise.all([
        Creator.find(query)
          .populate('userId', 'username email avatar')
          .skip(skip)
          .limit(l)
          .sort({ createdAt: -1 }),
        Creator.countDocuments(query),
      ]);

      return sendSuccess(reply, {
        creators,
        pagination: {
          page: p,
          limit: l,
          total,
          pages: Math.ceil(total / l),
        },
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch creators', 500, error.message);
    }
  });

  fastify.put('/creators/:creatorId/verify', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { creatorId } = request.params;
      const creator = await Creator.findById(creatorId);
      if (!creator) return sendError(reply, 'Creator not found', 404);

      creator.isVerified = true;
      creator.applicationStatus = 'APPROVED';
      creator.rejectionReason = null;
      await creator.save();

      const targetUser = await User.findById(creator.userId);
      if (targetUser && String(targetUser.role).toUpperCase() !== 'ADMIN') {
        targetUser.role = 'CREATOR';
        await targetUser.save();
      }

      createNotification({
        userId: creator.userId,
        type: 'CREATOR_VERIFIED',
        title: 'Creator Account Approved! 🌟',
        message: 'Your creator verification has been approved. You can now publish stories and monetize.',
        targetUrl: '#creator',
        dedupeKey: `creator_verify_${creator._id}_${Date.now()}`,
      }).catch((err) => fastify.log.error('Notification error:', err));

      return sendSuccess(reply, creator, 'Creator verified successfully');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to verify creator', 500, error.message);
    }
  });

  fastify.put('/creators/:creatorId/reject', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { creatorId } = request.params;
      const { reason } = request.body || {};
      const rejectionMessage =
        reason || 'Your creator application requires changes or has been declined.';

      const creator = await Creator.findById(creatorId);
      if (!creator) return sendError(reply, 'Creator not found', 404);

      creator.isVerified = false;
      creator.applicationStatus = 'REJECTED';
      creator.rejectionReason = rejectionMessage;
      await creator.save();

      createNotification({
        userId: creator.userId,
        type: 'CREATOR_REJECTED',
        title: 'Creator Application Update',
        message: rejectionMessage,
        targetUrl: '#creator',
        dedupeKey: `creator_reject_${creator._id}_${Date.now()}`,
      }).catch((err) => fastify.log.error('Notification error:', err));

      return sendSuccess(reply, creator, 'Creator application rejected');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to reject creator', 500, error.message);
    }
  });

  // =========================================================================
  // 4. CONTENT MODERATION (SERIES & EPISODES)
  // =========================================================================

  fastify.get('/series', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { page = 1, limit = 10, search, published } = request.query;
      const { skip, limit: l, page: p } = paginate(page, limit);

      const query = {};
      if (published !== undefined) query.isPublished = published === 'true';
      if (search) query.title = { $regex: search, $options: 'i' };

      const [seriesList, total] = await Promise.all([
        Series.find(query)
          .populate('creatorId', 'name penName brandName')
          .skip(skip)
          .limit(l)
          .sort({ createdAt: -1 }),
        Series.countDocuments(query),
      ]);

      return sendSuccess(reply, {
        series: seriesList,
        pagination: {
          page: p,
          limit: l,
          total,
          pages: Math.ceil(total / l),
        },
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch series list', 500, error.message);
    }
  });

  fastify.put('/series/:seriesId/status', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { seriesId } = request.params;
      const { isPublished, isFlagged } = request.body || {};

      const series = await Series.findById(seriesId);
      if (!series) return sendError(reply, 'Series not found', 404);

      if (isPublished !== undefined) series.isPublished = isPublished;
      if (isFlagged !== undefined) series.isFlagged = isFlagged;
      await series.save();

      return sendSuccess(reply, series, 'Series status updated successfully');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to update series status', 500, error.message);
    }
  });

  fastify.patch('/series/:id', async (request, reply) => {
    try {
      const { isPublished, isFeatured, isFlagged } = request.body || {};
      if (
        (isPublished !== undefined && typeof isPublished !== 'boolean') ||
        (isFeatured !== undefined && typeof isFeatured !== 'boolean') ||
        (isFlagged !== undefined && typeof isFlagged !== 'boolean')
      ) {
        return sendError(reply, 'Series moderation fields must be booleans.', 400);
      }
      const series = await Series.findById(request.params.id);
      if (!series) return sendError(reply, 'Series not found', 404);
      if (isPublished !== undefined) series.isPublished = isPublished;
      if (isFeatured !== undefined) series.isFeatured = isFeatured;
      if (isFlagged !== undefined) series.isFlagged = isFlagged;
      await series.save();
      return sendSuccess(reply, series, 'Series moderation updated');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to update series moderation', 400, error.message);
    }
  });

  fastify.patch('/episodes/:id', async (request, reply) => {
    try {
      const { isPublished, isFlagged } = request.body || {};
      if (
        (isPublished !== undefined && typeof isPublished !== 'boolean') ||
        (isFlagged !== undefined && typeof isFlagged !== 'boolean')
      ) {
        return sendError(reply, 'Episode moderation fields must be booleans.', 400);
      }
      const episode = await Episode.findById(request.params.id);
      if (!episode) return sendError(reply, 'Episode not found', 404);
      if (isPublished !== undefined) episode.isPublished = isPublished;
      if (isFlagged !== undefined) episode.isFlagged = isFlagged;
      await episode.save();
      return sendSuccess(reply, episode, 'Episode moderation updated');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to update episode moderation', 400, error.message);
    }
  });

  fastify.delete('/episodes/:episodeId', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { episodeId } = request.params;
      const episode = await Episode.findById(episodeId);
      if (!episode) return sendError(reply, 'Episode not found', 404);

      await Series.findByIdAndUpdate(episode.seriesId, {
        $inc: { totalEpisodes: -1 },
      });

      await Episode.findByIdAndDelete(episodeId);

      return sendSuccess(reply, null, 'Episode permanently deleted by administrator');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to delete episode', 500, error.message);
    }
  });

  // =========================================================================
  // 5. REPORT & DISPUTE RESOLUTION
  // =========================================================================

  fastify.get('/reports', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { page = 1, limit = 10, status = 'PENDING' } = request.query;
      const { skip, limit: l, page: p } = paginate(page, limit);

      const [reports, total] = await Promise.all([
        Report.find({ status })
          .populate('reportedBy', 'username email')
          .populate('resolvedBy', 'username')
          .skip(skip)
          .limit(l)
          .sort({ createdAt: -1 }),
        Report.countDocuments({ status }),
      ]);

      return sendSuccess(reply, {
        reports,
        pagination: {
          page: p,
          limit: l,
          total,
          pages: Math.ceil(total / l),
        },
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch reports', 500, error.message);
    }
  });

  fastify.put('/reports/:reportId/resolve', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { reportId } = request.params;
      const { status, adminNotes, actionTaken } = request.body || {};

      if (!status || !['RESOLVED', 'DISMISSED'].includes(status)) {
        return sendError(reply, 'Status must be either RESOLVED or DISMISSED', 400);
      }

      const report = await Report.findById(reportId);
      if (!report) return sendError(reply, 'Report not found', 404);

      if (actionTaken === 'suspend_user' && report.targetUser) {
        await User.findByIdAndUpdate(report.targetUser, { isActive: false });
      } else if (actionTaken === 'remove_content' && report.targetId && report.targetType) {
        if (report.targetType === 'SERIES') {
          await Series.findByIdAndUpdate(report.targetId, { isPublished: false, isFlagged: true });
        } else if (report.targetType === 'EPISODE') {
          await Episode.findByIdAndUpdate(report.targetId, { isPublished: false, isFlagged: true });
        }
      }

      report.status = status;
      report.adminNotes = adminNotes || '';
      report.actionTaken = actionTaken || 'none';
      report.resolvedBy = request.user._id;
      report.resolvedAt = new Date();
      await report.save();

      return sendSuccess(reply, report, 'Report resolved and sanctions applied successfully');
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to resolve report', 500, error.message);
    }
  });

  // =========================================================================
  // 6. ATOMIC CREATOR PAYOUT APPROVALS & REJECTIONS
  // =========================================================================

  fastify.get('/payouts', async (request, reply) => {
    try {
      if (!(await verifyAdmin(request, reply))) return;

      const { page = 1, limit = 10, status = 'PENDING' } = request.query;
      const { skip, limit: l, page: p } = paginate(page, limit);

      const query = { type: 'PAYOUT', status };

      const [payouts, total] = await Promise.all([
        Transaction.find(query)
          .populate('userId', 'username email')
          .skip(skip)
          .limit(l)
          .sort({ createdAt: -1 }),
        Transaction.countDocuments(query),
      ]);

      return sendSuccess(reply, {
        payouts: payouts.map((item) => ({
          ...item.toObject(),
          amount: formatDecimal(item.amount),
        })),
        pagination: {
          page: p,
          limit: l,
          total,
          pages: Math.ceil(total / l),
        },
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch payouts', 500, error.message);
    }
  });

  fastify.patch('/payouts/:transactionId', async (request, reply) => {
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      const action = String(request.body?.action || request.body?.status || '').toUpperCase();
      const isApproval = ['APPROVE', 'PAID', 'SUCCESS'].includes(action);
      const isRejection = ['REJECT', 'REJECTED'].includes(action);
      if (!isApproval && !isRejection) {
        await session.abortTransaction();
        return sendError(reply, 'Action must be APPROVE or REJECT.', 400);
      }
      const tx = await Transaction.findOne({
        _id: request.params.transactionId,
        type: 'PAYOUT',
      }).session(session);
      if (!tx) {
        await session.abortTransaction();
        return sendError(reply, 'Withdrawal transaction not found', 404);
      }
      if (tx.status !== 'PENDING') {
        await session.abortTransaction();
        return sendError(reply, `Transaction is already ${tx.status}`, 400);
      }

      const payoutAmount = toNum(tx.amount);
      if (isApproval) {
        const payoutReference = String(request.body?.payoutReference || request.body?.reference || '').trim();
        if (!payoutReference) {
          await session.abortTransaction();
          return sendError(reply, 'A transfer reference is required to mark a payout paid.', 400);
        }
        tx.status = 'SUCCESS';
        tx.payoutReference = payoutReference;
        tx.adminNotes = request.body?.notes || '';
        tx.processedAt = new Date();
        await tx.save({ session });

        const wallet = await Wallet.findOneAndUpdate(
          { userId: tx.userId },
          { $inc: { withdrawnCreatorEarnings: tx.amount, totalWithdrawn: tx.amount } },
          { session, new: true }
        );
        if (!wallet) throw new Error('Creator wallet was not found for this payout.');
        const earnings = await CreatorEarning.find({
          userId: tx.userId,
          $or: [
            { status: 'AVAILABLE' },
            { status: 'PENDING', availableCreatorAmountNaira: { $gt: 0 } },
          ],
        })
          .sort({ createdAt: 1 })
          .session(session);
        let remainingToMark = payoutAmount;
        for (const earning of earnings) {
          if (remainingToMark <= 0.001) break;
          const recordedAvailable = toNum(earning.availableCreatorAmountNaira);
          const available =
            recordedAvailable > 0
              ? recordedAvailable
              : earning.status === 'AVAILABLE'
                ? Math.max(
                    0,
                    toNum(earning.creatorAmountNaira) - toNum(earning.withdrawnCreatorAmountNaira)
                  )
                : 0;
          if (available <= 0) continue;
          const withdrawn = Math.min(available, remainingToMark);
          earning.availableCreatorAmountNaira = decimal(available - withdrawn);
          earning.withdrawnCreatorAmountNaira = decimal(
            toNum(earning.withdrawnCreatorAmountNaira) + withdrawn
          );
          earning.withdrawnAt = new Date();
          earning.payoutTransactionId = tx._id;
          if (earning.status === 'AVAILABLE' && available - withdrawn <= 0.001) {
            earning.status = 'WITHDRAWN';
          }
          await earning.save({ session });
          remainingToMark -= withdrawn;
        }
      } else {
        const reason = String(request.body?.reason || 'Declined by administration').trim();
        tx.status = 'REJECTED';
        tx.adminNotes = reason;
        tx.processedAt = new Date();
        await tx.save({ session });
        const wallet = await Wallet.findOneAndUpdate(
          { userId: tx.userId },
          { $inc: { availableCreatorEarnings: tx.amount, lockedEarnings: tx.amount } },
          { session, new: true }
        );
        if (!wallet) throw new Error('Creator wallet was not found for this payout.');
      }
      await session.commitTransaction();
      createNotification({
        userId: tx.userId,
        type: isApproval ? 'PAYOUT_COMPLETED' : 'SYSTEM',
        title: isApproval ? 'Withdrawal Processed' : 'Withdrawal Request Declined',
        message: isApproval
          ? `Your withdrawal of ₦${formatDecimal(payoutAmount)} has been paid.`
          : `Your withdrawal was rejected: ${tx.adminNotes}`,
        targetUrl: '#wallet',
        dedupeKey: `admin-payout-${tx._id}-${tx.status}`,
      }).catch((error) => fastify.log.error(error));
      return sendSuccess(reply, tx, isApproval ? 'Payout marked paid' : 'Payout rejected');
    } catch (error) {
      if (session.inTransaction()) await session.abortTransaction();
      fastify.log.error(error);
      return sendError(reply, 'Failed to update payout', 500, error.message);
    } finally {
      await session.endSession();
    }
  });

  fastify.put('/payouts/:transactionId/approve', async (request, reply) => {
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      if (!(await verifyAdmin(request, reply))) {
        await session.abortTransaction();
        return;
      }

      const { transactionId } = request.params;
      const { payoutReference, notes } = request.body || {};

      const tx = await Transaction.findOne({
        _id: transactionId,
        type: 'PAYOUT',
      }).session(session);

      if (!tx) {
        await session.abortTransaction();
        return sendError(reply, 'Withdrawal transaction not found', 404);
      }

      if (tx.status !== 'PENDING') {
        await session.abortTransaction();
        return sendError(reply, `Transaction is already ${tx.status}`, 400);
      }

      const payoutAmount = toNum(tx.amount);
      tx.status = 'SUCCESS';
      tx.adminNotes = notes || '';
      tx.payoutReference = payoutReference || 'MANUAL_DISBURSEMENT';
      tx.processedAt = new Date();
      await tx.save({ session });

      await Wallet.findOneAndUpdate(
        { userId: tx.userId },
        {
          $inc: {
            withdrawnCreatorEarnings: tx.amount,
            totalWithdrawn: tx.amount,
          },
        },
        { session }
      );

      const availableRecords = await CreatorEarning.find({
        userId: tx.userId,
        $or: [
          { status: 'AVAILABLE' },
          { status: 'PENDING', availableCreatorAmountNaira: { $gt: 0 } },
        ],
      })
        .sort({ createdAt: 1 })
        .session(session);

      let remainingToMark = payoutAmount;
      for (const rec of availableRecords) {
        if (remainingToMark <= 0.001) break;
        const recordedAvailable = toNum(rec.availableCreatorAmountNaira);
        const recAmount =
          recordedAvailable > 0
            ? recordedAvailable
            : rec.status === 'AVAILABLE'
              ? Math.max(0, toNum(rec.creatorAmountNaira) - toNum(rec.withdrawnCreatorAmountNaira))
              : 0;
        if (recAmount <= 0) continue;

        const withdrawnNow = Math.min(recAmount, remainingToMark);
        rec.availableCreatorAmountNaira = decimal(recAmount - withdrawnNow);
        rec.withdrawnCreatorAmountNaira = decimal(
          toNum(rec.withdrawnCreatorAmountNaira) + withdrawnNow
        );
        rec.withdrawnAt = new Date();
        rec.payoutTransactionId = tx._id;
        if (rec.status === 'AVAILABLE' && recAmount - withdrawnNow <= 0.001) {
          rec.status = 'WITHDRAWN';
        }
        await rec.save({ session });
        remainingToMark -= withdrawnNow;
      }

      await session.commitTransaction();

      createNotification({
        userId: tx.userId,
        type: 'PAYOUT_COMPLETED',
        title: 'Withdrawal Processed 💰',
        message: `Your withdrawal of ₦${formatDecimal(payoutAmount)} has been processed successfully.`,
        targetUrl: '#wallet',
        dedupeKey: `tx_payout_${tx._id}`,
      }).catch((err) => fastify.log.error('Notification error:', err));

      return sendSuccess(reply, tx, 'Payout approved successfully');
    } catch (error) {
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      fastify.log.error(error);
      return sendError(reply, 'Failed to approve payout', 500, error.message);
    } finally {
      await session.endSession();
    }
  });

  fastify.put('/payouts/:transactionId/reject', async (request, reply) => {
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      if (!(await verifyAdmin(request, reply))) {
        await session.abortTransaction();
        return;
      }

      const { transactionId } = request.params;
      const { reason } = request.body || {};

      const tx = await Transaction.findOne({
        _id: transactionId,
        type: 'PAYOUT',
      }).session(session);

      if (!tx) {
        await session.abortTransaction();
        return sendError(reply, 'Withdrawal transaction not found', 404);
      }

      if (tx.status !== 'PENDING') {
        await session.abortTransaction();
        return sendError(reply, `Transaction is already ${tx.status}`, 400);
      }

      tx.status = 'REJECTED';
      tx.adminNotes = reason || 'Declined by administration';
      tx.processedAt = new Date();
      await tx.save({ session });

      await Wallet.findOneAndUpdate(
        { userId: tx.userId },
        {
          $inc: {
            availableCreatorEarnings: tx.amount,
            lockedEarnings: tx.amount,
          },
        },
        { session }
      );

      await session.commitTransaction();

      createNotification({
        userId: tx.userId,
        type: 'PAYOUT_REJECTED',
        title: 'Withdrawal Request Declined',
        message: reason
          ? `Your withdrawal was rejected: ${reason}`
          : 'Your withdrawal could not be processed. Funds returned to available earnings.',
        targetUrl: '#wallet',
        dedupeKey: `tx_reject_${tx._id}`,
      }).catch((err) => fastify.log.error('Notification error:', err));

      return sendSuccess(reply, tx, 'Payout rejected and balance refunded to user wallet');
    } catch (error) {
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      fastify.log.error(error);
      return sendError(reply, 'Failed to reject payout', 500, error.message);
    } finally {
      await session.endSession();
    }
  });

  // =========================================================================
  // 7. SYSTEM MONITORING & CLIENT ERROR LOGS
  // =========================================================================

  fastify.post('/log-client-error', async (request, reply) => {
    try {
      const { type, message, stack, url, time, userId } = request.body || {};

      fastify.log.warn({
        event: 'CLIENT_PERFORMANCE_LOG',
        userId: userId || 'unauthenticated',
        type: type || 'unknown',
        message: message || 'No message',
        stack: stack || 'No stack',
        url: url || 'Unknown URL',
        clientTime: time || new Date().toISOString(),
      });

      return sendSuccess(reply, { logged: true });
    } catch (error) {
      fastify.log.error('Failed to process client log', error);
      return reply.code(200).send({ success: true, data: { logged: false } });
    }
  });
}

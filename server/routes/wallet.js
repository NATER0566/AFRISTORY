import mongoose from 'mongoose';
import Transaction from '../models/Transaction.js';
import Unlock from '../models/Unlock.js';
import User from '../models/User.js';
import Episode from '../models/Episode.js';
import Series from '../models/Series.js';
import Wallet from '../models/Wallet.js';
import Creator from '../models/Creator.js';
import Notification from '../models/Notification.js';
import { verifyAuth } from '../middleware/auth.js';
import { sendSuccess, sendError } from '../utils/response.js';
import { formatDecimal, paginate } from '../utils/helpers.js';
import { getWalletCoinBalances } from '../utils/walletBalance.js';
import { unlockEpisode as unlockEpisodeWithLedger } from '../services/ledgerService.js';
import { verifyAndConsumeRobinAdsReward } from '../utils/robinAdsService.js';
import { getTransactionDirection } from '../utils/transactionDirection.js';

function formatWalletSnapshot(wallet, user = null) {
  const coinBalances = getWalletCoinBalances(wallet, user);
  const purchasedCoins = formatDecimal(coinBalances.purchasedCoins);
  const promotionalCoins = formatDecimal(coinBalances.promotionalCoins);
  const legacyRestrictedCoins = formatDecimal(coinBalances.legacyRestrictedCoins);
  const vipCredits = formatDecimal(wallet?.vipCredits || 0);
  const spendablePromotionalCoins = promotionalCoins;

  return {
    storyCoins: formatDecimal(coinBalances.totalCoins),
    totalCoins: formatDecimal(coinBalances.totalCoins),
    purchasedCoins,
    promotionalCoins,
    legacyRestrictedCoins,
    spendablePromotionalCoins,
    vipCredits,
    hasVipCredits: vipCredits > 0,
    pendingCreatorEarnings: formatDecimal(wallet?.pendingCreatorEarnings || 0),
    pendingPromotionalUnlockCoins: formatDecimal(wallet?.pendingPromotionalUnlockCoins || 0),
    pendingPromotionalEarningsEstimateNaira: formatDecimal(
      wallet?.pendingPromotionalEarningsEstimateNaira || 0
    ),
    availableCreatorEarnings: formatDecimal(wallet?.availableCreatorEarnings || 0),
    withdrawnCreatorEarnings: formatDecimal(wallet?.withdrawnCreatorEarnings || 0),
    totalSpent: formatDecimal(wallet?.totalSpent || 0),
    lockedEarnings: formatDecimal(wallet?.lockedEarnings || 0),
    totalWithdrawn: formatDecimal(wallet?.totalWithdrawn || 0),
    totalEarned: formatDecimal(wallet?.totalEarned || 0),
  };
}

const UNRECONCILED_AD_FILTER = {
  $nor: [
    { adReconciled: true },
    { isReconciled: true },
    { reconciledAt: { $ne: null } },
    { payoutStatus: 'RECONCILED' },
  ],
};

async function getCreatorUnlockContext(userId) {
  const creator = await Creator.findOne({ userId }).select('_id').lean();
  if (!creator) {
    return { creator: null, scope: null, seriesTitleMap: new Map() };
  }

  const creatorSeries = await Series.find({ creatorId: creator._id })
    .select('_id title')
    .lean();
  const creatorSeriesIds = creatorSeries.map((s) => s._id);
  const seriesTitleMap = new Map(creatorSeries.map((s) => [String(s._id), s.title || '']));

  const creatorEpisodeIds = creatorSeriesIds.length
    ? await Episode.find({ seriesId: { $in: creatorSeriesIds } }).distinct('_id')
    : [];

  const orClauses = [{ creatorId: creator._id }];
  if (creatorSeriesIds.length) {
    orClauses.push({ seriesId: { $in: creatorSeriesIds } });
  }
  if (creatorEpisodeIds.length) {
    orClauses.push({ episodeId: { $in: creatorEpisodeIds } });
  }

  return {
    creator,
    scope: {
      isActive: true,
      $or: orClauses,
    },
    seriesTitleMap,
  };
}

export default async function walletRoutes(fastify) {
  fastify.get('/me/balance', async (request, reply) => {
    try {
      await verifyAuth(request, reply);
      if (!request.user) return sendError(reply, 'Unauthorized', 401);
      const wallet = await Wallet.findOne({ userId: request.user._id });
      if (!wallet) return sendError(reply, 'Wallet not found', 404);

      const { creator, scope } = await getCreatorUnlockContext(request.user._id);
      let pendingDirectAdUnlocks = 0;
      let directAdUnlocksTotal = 0;

      if (creator && scope) {
        const directAdQuery = { ...scope, method: 'DIRECT_AD' };
        [directAdUnlocksTotal, pendingDirectAdUnlocks] = await Promise.all([
          Unlock.countDocuments(directAdQuery),
          Unlock.countDocuments({ ...directAdQuery, ...UNRECONCILED_AD_FILTER }),
        ]);
      }

      return sendSuccess(reply, {
        ...formatWalletSnapshot(wallet, request.user),
        isCreator: Boolean(creator),
        pendingDirectAdUnlocks,
        directAdUnlocksTotal,
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch wallet', 500, error.message);
    }
  });

  fastify.get('/me/creator-unlocks', async (request, reply) => {
    try {
      await verifyAuth(request, reply);
      if (!request.user) return sendError(reply, 'Unauthorized', 401);

      const { creator, scope, seriesTitleMap } = await getCreatorUnlockContext(request.user._id);
      if (!creator || !scope) {
        return sendSuccess(reply, { isCreator: false, unlocks: [] });
      }

      const limit = Math.min(50, Math.max(1, Number(request.query?.limit) || 20));
      const rawUnlocks = await Unlock.find(scope)
        .sort({ createdAt: -1 })
        .limit(limit)
        .populate('episodeId', 'title episodeNumber coinCost seriesId')
        .lean();

      const unlocks = rawUnlocks.map((item) => {
        const method = String(item.method || 'PURCHASED').toUpperCase();
        const isDirectAd = method === 'DIRECT_AD';
        const isPromo = method === 'PROMOTIONAL';
        const isReconciled = Boolean(
          item.adReconciled ||
            item.isReconciled ||
            item.reconciledAt ||
            String(item.payoutStatus || '').toUpperCase() === 'RECONCILED'
        );

        const rawShare = formatDecimal(item.creatorShareNaira || 0);
        const creditedNaira = (isDirectAd || isPromo) && !isReconciled ? 0 : rawShare;

        let statusLabel = 'Credited';
        if (isDirectAd) {
          statusLabel = isReconciled ? 'Ad Reconciled' : 'Pending Ad Settlement';
        } else if (isPromo) {
          statusLabel = isReconciled ? 'Promo Reconciled' : 'Pending Promo Settlement';
        }

        const resolvedSeriesId = String(
          item.seriesId || item.episodeId?.seriesId || ''
        );

        return {
          _id: item._id,
          method,
          episodeTitle: item.episodeId?.title || 'Episode',
          episodeNumber: item.episodeId?.episodeNumber || null,
          seriesTitle: seriesTitleMap.get(resolvedSeriesId) || '',
          coinCost: formatDecimal(item.episodeId?.coinCost || 0),
          promotionalCoinsUsed: formatDecimal(item.promotionalCoinsUsed || 0),
          purchasedCoinsUsed: formatDecimal(item.purchasedCoinsUsed || 0),
          creditedNaira,
          isReconciled,
          statusLabel,
          createdAt: item.createdAt,
        };
      });

      return sendSuccess(reply, { isCreator: true, unlocks });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch creator unlocks', 500, error.message);
    }
  });

  fastify.get('/me/transactions', async (request, reply) => {
    try {
      await verifyAuth(request, reply);
      if (!request.user) return sendError(reply, 'Unauthorized', 401);
      const { page = 1, limit = 10 } = request.query;
      const { skip, limit: pageLimit, page: currentPage } = paginate(page, limit);
      const wallet = await Wallet.findOne({ userId: request.user._id });
      if (!wallet) return sendError(reply, 'Wallet not found', 404);

      const transactions = await Transaction.find({ walletId: wallet._id })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(pageLimit);
      const total = await Transaction.countDocuments({ walletId: wallet._id });

      return sendSuccess(reply, {
        transactions: transactions.map((item) => {
          const isNeutralAdUnlock =
            Number(item.amount || 0) === 0 &&
            (String(item.type || '').toUpperCase() === 'AD_UNLOCK' ||
              String(item.unit || '').toLowerCase() === 'ad_unlock');

          return {
            ...item.toObject(),
            amount: formatDecimal(item.amount),
            direction: isNeutralAdUnlock
              ? 'NEUTRAL'
              : getTransactionDirection(item.type, item.amount, item.direction),
            promotionalCoinsUsed: formatDecimal(item.promotionalCoinsUsed),
            purchasedCoinsUsed: formatDecimal(item.purchasedCoinsUsed),
            grossNaira: formatDecimal(item.grossNaira),
            creatorShareNaira: formatDecimal(item.creatorShareNaira),
            platformShareNaira: formatDecimal(item.platformShareNaira),
            providerFeeNaira: formatDecimal(item.providerFeeNaira),
          };
        }),
        pagination: {
          page: currentPage,
          limit: pageLimit,
          total,
          pages: Math.ceil(total / pageLimit),
        },
      });
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to fetch transactions', 500, error.message);
    }
  });

  fastify.post('/unlock-episode', async (request, reply) => {
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
      await verifyAuth(request, reply);
      if (!request.user) {
        await session.abortTransaction();
        return sendError(reply, 'Unauthorized', 401);
      }

      const {
        episodeId,
        method = 'PURCHASED',
        rewardId,
        transactionId,
        receipt,
      } = request.body || {};

      if (!episodeId) {
        await session.abortTransaction();
        return sendError(reply, 'Episode ID is required', 400);
      }

      const existing = await Unlock.findOne({
        userId: request.user._id,
        episodeId,
        isActive: true,
      }).session(session);

      if (existing) {
        const wallet = await Wallet.findOne({ userId: request.user._id }).session(session);
        const unreadNotificationsCount = await Notification.countDocuments({
          userId: request.user._id,
          read: false,
        }).session(session);
        await session.abortTransaction();
        return sendSuccess(
          reply,
          {
            unlocked: true,
            replay: true,
            method: existing.method,
            balances: wallet ? formatWalletSnapshot(wallet, request.user) : null,
            unreadNotificationsCount,
            notification: null,
            unlockConfirmationMessage: 'Episode already unlocked',
          },
          'Episode already unlocked'
        );
      }

      const user = await User.findById(request.user._id).session(session);
      if (
        user?.subscriptionExpiresAt &&
        new Date(user.subscriptionExpiresAt) > new Date()
      ) {
        const wallet = await Wallet.findOne({ userId: request.user._id }).session(session);
        await session.abortTransaction();
        return sendSuccess(
          reply,
          {
            unlocked: true,
            replay: true,
            method: 'LEGACY_SUBSCRIPTION',
            balances: wallet ? formatWalletSnapshot(wallet, user) : null,
          },
          'Access granted via existing active pass'
        );
      }

      const normalizedMethod = String(method).toUpperCase();
      const mappedMethod = {
        COIN: 'PURCHASED',
        PURCHASED: 'PURCHASED',
        PROMOTIONAL: 'PROMOTIONAL',
        PROMO: 'PROMOTIONAL',
        VIP_CREDIT: 'VIP_CREDIT',
        VIP: 'VIP_CREDIT',
        AD: 'DIRECT_AD',
        DIRECT_AD: 'DIRECT_AD',
      }[normalizedMethod];

      if (!mappedMethod) {
        await session.abortTransaction();
        return sendError(reply, 'Invalid episode unlock method.', 400);
      }

      const episode = await Episode.findById(episodeId).session(session);
      const series = episode ? await Series.findById(episode.seriesId).session(session) : null;
      if (!episode || !series) {
        await session.abortTransaction();
        return sendError(reply, 'Episode or creator not found.', 404);
      }

      const walletBefore = await Wallet.findOne({ userId: request.user._id }).session(session);
      if (!walletBefore) {
        await session.abortTransaction();
        return sendError(reply, 'Wallet not found', 404);
      }

      const requiredCost = Number(episode.coinCost || 0);
      if (mappedMethod === 'VIP_CREDIT' && Number(walletBefore.vipCredits || 0) < requiredCost) {
        await session.abortTransaction();
        return sendError(
          reply,
          'Your VIP credits are exhausted. Renew your VIP package, watch an ad to unlock this episode, or use your promotional coins if you have enough.',
          400,
          {
            code: 'VIP_CREDITS_EXHAUSTED',
            requiredCredits: requiredCost,
            balances: formatWalletSnapshot(walletBefore, user),
          }
        );
      }

      const resolvedRewardId = String(
        rewardId || transactionId || receipt?.rewardId || receipt?.transactionId || receipt?.id || ''
      ).trim();

      if (mappedMethod === 'DIRECT_AD' && receipt?.token) {
        await verifyAndConsumeRobinAdsReward({
          userId: request.user._id,
          rewardId: resolvedRewardId,
          token: receipt.token,
          purpose: 'DIRECT_EPISODE_UNLOCK',
          targetId: String(episode._id),
          creatorId: series.creatorId,
          session,
        });
      }

      const result = await unlockEpisodeWithLedger({
        userId: request.user._id,
        episodeId,
        method: mappedMethod,
        rewardId: resolvedRewardId || null,
        session,
      });

      const [updatedWallet, updatedUser] = await Promise.all([
        Wallet.findOne({ userId: request.user._id }).session(session),
        User.findById(request.user._id).session(session),
      ]);

      const remainingCoins = Number(formatDecimal(updatedWallet?.storyCoins || 0));
      const cost = Number(episode.coinCost || 0);
      const unlockConfirmationMessage =
        mappedMethod === 'DIRECT_AD'
          ? `You unlocked "${episode.title}" using a verified ad. Remaining balance: ${remainingCoins} Coins.`
          : mappedMethod === 'VIP_CREDIT'
            ? `You unlocked "${episode.title}" for ${cost} VIP credits. Remaining balance: ${remainingCoins} Coins.`
            : `You unlocked "${episode.title}" for ${cost} Story Coins. Remaining balance: ${remainingCoins} Coins.`;
      let viewerNotification = null;
      if (!result.replay) {
        const [createdViewerNotification] = await Notification.create(
          [
            {
              userId: request.user._id,
              type: 'EPISODE_UNLOCKED',
              title: 'Episode Unlocked',
              message: unlockConfirmationMessage,
              data: {
                episodeId: episode._id,
                seriesId: series._id,
                method: mappedMethod,
                cost,
                remainingCoins,
              },
              targetUrl: `#watch/${episode._id}`,
            },
          ],
          { session }
        );
        viewerNotification = createdViewerNotification.toObject();

        const creator = await Creator.findById(series.creatorId).session(session);
        if (creator?.userId && creator.userId.toString() !== request.user._id.toString()) {
          await Notification.create(
            [
              {
                userId: creator.userId,
                type: 'NEW_EPISODE_UNLOCK',
                title: 'New Episode Unlock',
                message:
                  mappedMethod === 'DIRECT_AD'
                    ? `A viewer unlocked "${episode.title}" using a verified ad.`
                    : mappedMethod === 'VIP_CREDIT'
                      ? `A viewer unlocked "${episode.title}" (${cost} VIP credits).`
                      : `A viewer unlocked "${episode.title}" (${cost} Story Coins).`,
                data: {
                  episodeId: episode._id,
                  seriesId: series._id,
                  unlockId: result.unlock?._id,
                  cost,
                  method: mappedMethod,
                },
                targetUrl: `#watch/${episode._id}`,
              },
            ],
            { session }
          );
        }
      }
      const unreadNotificationsCount = await Notification.countDocuments({
        userId: request.user._id,
        read: false,
      }).session(session);
      await session.commitTransaction();

      return sendSuccess(
        reply,
        {
          unlocked: true,
          replay: Boolean(result.replay),
          method: mappedMethod,
          rewardId: resolvedRewardId || null,
          balances: updatedWallet ? formatWalletSnapshot(updatedWallet, updatedUser) : null,
          unreadNotificationsCount,
          notification: viewerNotification,
          unlockConfirmationMessage,
          coinSpend: {
            promotionalCoinsUsed: formatDecimal(result.unlock?.promotionalCoinsUsed || 0),
            purchasedCoinsUsed: formatDecimal(result.unlock?.purchasedCoinsUsed || 0),
          },
        },
        result.replay ? 'Episode already unlocked' : 'Episode unlocked successfully'
      );
    } catch (error) {
      if (session.inTransaction()) {
        await session.abortTransaction();
      }
      fastify.log.error(error);
      return sendError(reply, error.message || 'Failed to unlock episode', error.statusCode || 500);
    } finally {
      await session.endSession();
    }
  });

  fastify.post('/add-funds', async (request, reply) => {
    try {
      await verifyAuth(request, reply);
      if (!request.user) return sendError(reply, 'Unauthorized', 401);
      return sendError(reply, 'Use /api/payment/initialize-transaction', 400);
    } catch (error) {
      fastify.log.error(error);
      return sendError(reply, 'Failed to add funds', 500, error.message);
    }
  });
}

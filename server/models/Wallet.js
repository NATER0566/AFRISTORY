import mongoose from 'mongoose';
import { getWalletCoinBalances } from '../utils/walletBalance.js';

const walletSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    storyCoins: {
      type: mongoose.Decimal128,
      default: 0.0,
      // Deprecated compatibility mirror of purchased, promotional and restricted coins.
    },
    coins: {
      type: mongoose.Decimal128,
      default: undefined,
      // Deprecated compatibility mirror for legacy wallet records.
    },
    purchasedCoins: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    promotionalCoins: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    legacyRestrictedCoins: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    vipCredits: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    vipCreditValueNaira: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    totalSpent: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    pendingCreatorEarnings: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    pendingPromotionalUnlockCoins: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    pendingPromotionalEarningsEstimateNaira: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    availableCreatorEarnings: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    withdrawnCreatorEarnings: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    ledgerMigrationVersion: {
      type: Number,
      default: 0,
    },
    lockedEarnings: {
      type: mongoose.Decimal128,
      default: 0.0,
    },
    totalWithdrawn: {
      type: mongoose.Decimal128,
      default: 0.0,
    },
    totalEarned: {
      type: mongoose.Decimal128,
      default: 0.0,
    },
    lastWithdrawal: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

walletSchema.virtual('totalStoryCoins').get(function () {
  return getWalletCoinBalances(this).totalCoins;
});

walletSchema.pre('save', function () {
  const total = mongoose.Types.Decimal128.fromString(this.totalStoryCoins.toFixed(2));
  this.storyCoins = total;
  this.coins = total;
});

export default mongoose.model('Wallet', walletSchema);

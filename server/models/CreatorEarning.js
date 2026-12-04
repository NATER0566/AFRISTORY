import mongoose from 'mongoose';

const creatorEarningSchema = new mongoose.Schema(
  {
    creatorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Creator', required: true, index: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    source: {
      type: String,
      enum: ['PURCHASED_COIN', 'DIRECT_AD', 'PROMO_AD', 'VIP_CREDIT'],
      required: true,
    },
    status: { type: String, enum: ['PENDING', 'AVAILABLE', 'WITHDRAWN'], default: 'PENDING', index: true },
    grossNaira: { type: mongoose.Decimal128, required: true },
    creatorAmountNaira: { type: mongoose.Decimal128, required: true },
    platformAmountNaira: { type: mongoose.Decimal128, required: true },
    purchasedCreatorAmountNaira: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    purchasedGrossNaira: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    availableCreatorAmountNaira: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    promoCreatorAmountNaira: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    pendingCreatorAmountNaira: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    withdrawnCreatorAmountNaira: {
      type: mongoose.Decimal128,
      default: () => mongoose.Types.Decimal128.fromString('0'),
    },
    promotionalCoinsUsed: { type: Number, default: 0, min: 0 },
    promoAdAllocations: {
      type: [{ rewardId: { type: String, trim: true }, coins: Number, totalCoins: Number }],
      default: [],
    },
    episodeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Episode', required: true },
    unlockId: { type: mongoose.Schema.Types.ObjectId, ref: 'Unlock', required: true },
    sourceAdIds: { type: [{ type: String, trim: true }], default: [] },
    reconciliationBatchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AdRevenueBatch',
      default: null,
    },
    reference: { type: String, required: true, unique: true, trim: true },
    withdrawnAt: { type: Date, default: null },
    payoutTransactionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Transaction', default: null },
  },
  { timestamps: true }
);

creatorEarningSchema.index({ unlockId: 1 }, { unique: true });
creatorEarningSchema.index(
  { sourceAdIds: 1 },
  { unique: true, partialFilterExpression: { 'sourceAdIds.0': { $exists: true } } }
);
creatorEarningSchema.index({ creatorId: 1, status: 1, createdAt: -1 });

export default mongoose.models.CreatorEarning ||
  mongoose.model('CreatorEarning', creatorEarningSchema);

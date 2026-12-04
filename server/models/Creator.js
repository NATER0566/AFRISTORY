import mongoose from 'mongoose';

const creatorSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    brandName: {
      type: String,
      required: true,
      trim: true,
    },
    bio: {
      type: String,
      default: '',
      maxlength: 500,
    },
    profileImage: {
      type: String,
      default: null,
    },
    coverImage: {
      type: String,
      default: null,
    },
    socialLinks: {
      twitter: { type: String, default: null },
      instagram: { type: String, default: null },
      facebook: { type: String, default: null },
      tiktok: { type: String, default: null },
      youtube: { type: String, default: null },
      website: { type: String, default: null },
    },
    totalViews: {
      type: mongoose.Decimal128,
      default: 0,
    },
    uniqueViewers: {
      type: Number,
      default: 0,
    },
    returningViewers: {
      type: Number,
      default: 0,
    },
    totalEarnings: {
      type: mongoose.Decimal128,
      default: 0,
    },
    totalSeries: {
      type: Number,
      default: 0,
    },
    totalFollowers: {
      type: Number,
      default: 0,
    },
    rating: {
      type: mongoose.Decimal128,
      default: 0.0,
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    // NEW FEATURE: Track exact application status
    applicationStatus: {
      type: String,
      enum: ['PENDING', 'APPROVED', 'REJECTED'],
      default: 'PENDING',
    },
    // NEW FEATURE: Save the reason for rejection to show the user
    rejectionReason: {
      type: String,
      default: null,
    },
    bankAccount: {
      bankName: { type: String, default: null },
      accountNumber: { type: String, default: null },
      bankCode: { type: String, default: null },
      accountName: { type: String, default: null },
      payoutStatus: {
        type: String,
        enum: ['PENDING', 'VERIFIED', 'REJECTED'],
        default: 'PENDING',
      },
    },
  },
  { timestamps: true }
);

export default mongoose.model('Creator', creatorSchema);

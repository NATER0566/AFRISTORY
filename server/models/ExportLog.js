'use strict';

const mongoose = require('mongoose');

const exportLogSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    userName: {
      type: String,
      trim: true,
      default: ''
    },
    userRole: {
      type: String,
      enum: ['admin', 'administrator', 'creator'],
      required: true
    },
    episodeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Episode',
      required: true,
      index: true
    },
    episodeTitle: {
      type: String,
      trim: true,
      default: ''
    },
    episodeNumber: {
      type: Number,
      default: 1
    },
    seriesId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Series',
      default: null,
      index: true
    },
    seriesTitle: {
      type: String,
      trim: true,
      default: ''
    },
    status: {
      type: String,
      enum: ['started', 'completed', 'failed', 'cancelled'],
      default: 'started',
      index: true
    },
    resolution: {
      type: String,
      enum: ['720p', '1080p'],
      default: '720p'
    },
    includeIntro: {
      type: Boolean,
      default: false
    },
    durationMs: {
      type: Number,
      default: null
    },
    failureReason: {
      type: String,
      trim: true,
      maxlength: 500,
      default: ''
    }
  },
  {
    timestamps: true,
    collection: 'export_logs'
  }
);

// Fast lookup for enforcing one active export per user and sorting audit history
exportLogSchema.index({ userId: 1, status: 1, createdAt: -1 });
exportLogSchema.index({ createdAt: -1 });

module.exports = mongoose.models.ExportLog || mongoose.model('ExportLog', exportLogSchema);

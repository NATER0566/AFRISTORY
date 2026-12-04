import assert from 'node:assert/strict';
import test from 'node:test';
import mongoose from 'mongoose';
import Transaction from '../models/Transaction.js';
import { getTransactionDelta, getTransactionDirection } from '../utils/transactionDirection.js';
import {
  calculateAttributedPromoGross,
  calculateReconciledPromoGross,
} from '../utils/promoRevenue.js';
import {
  calculatePromoCreatorShare,
  calculatePurchasedCoinCreatorEarnings,
} from '../utils/creatorRevenue.js';

test('known wallet deductions normalize to debit even when stored amount is positive', () => {
  for (const type of ['EPISODE_UNLOCK', 'UNLOCK', 'SPEND', 'COIN_SPEND', 'WITHDRAWAL', 'PAYOUT', 'DEBIT']) {
    assert.equal(getTransactionDirection(type, 5), 'DEBIT');
    assert.equal(getTransactionDelta(5, type), -5);
  }
});

test('known wallet credits normalize to credit and render a positive delta', () => {
  for (const type of ['REWARD_EARNED', 'BONUS', 'PURCHASE', 'TOPUP', 'DEPOSIT', 'CREATOR_EARNING', 'CREDIT']) {
    assert.equal(getTransactionDirection(type, 5), 'CREDIT');
    assert.equal(getTransactionDelta(5, type), 5);
  }
});

test('transaction documents persist a normalized direction for legacy positive amounts', async () => {
  const debit = new Transaction({
    walletId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    type: 'EPISODE_UNLOCK',
    source: 'PURCHASED',
    amount: mongoose.Types.Decimal128.fromString('5'),
    reference: 'DIRECTION-DEBIT-TEST',
  });
  const credit = new Transaction({
    walletId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    type: 'COIN_PURCHASE',
    source: 'PURCHASED',
    amount: mongoose.Types.Decimal128.fromString('5'),
    reference: 'DIRECTION-CREDIT-TEST',
  });

  await Promise.all([debit.validate(), credit.validate()]);
  assert.equal(debit.direction, 'DEBIT');
  assert.equal(credit.direction, 'CREDIT');
});

test('explicit direction takes precedence and unknown legacy types use the signed amount', () => {
  assert.equal(getTransactionDirection('CUSTOM', -3), 'DEBIT');
  assert.equal(getTransactionDirection('CUSTOM', 3), 'CREDIT');
  assert.equal(getTransactionDirection('PURCHASE', 3, 'DEBIT'), 'DEBIT');
  assert.equal(getTransactionDelta(-3, 'CUSTOM', 'CREDIT'), 3);
});

test('promo unlocks receive only the reconciled ad revenue fraction represented by consumed coins', () => {
  const rewardRevenue = new Map([['verified-reward-1', 10]]);
  const firstUnlock = calculateAttributedPromoGross(
    [{ rewardId: 'verified-reward-1', coins: 2, totalCoins: 5 }],
    rewardRevenue
  );
  const secondUnlock = calculateAttributedPromoGross(
    [{ rewardId: 'verified-reward-1', coins: 3, totalCoins: 5 }],
    rewardRevenue
  );

  assert.equal(firstUnlock, 4);
  assert.equal(secondUnlock, 6);
  assert.equal(firstUnlock * 0.4 + secondUnlock * 0.4, 4);
  assert.equal(calculatePromoCreatorShare(firstUnlock), 1.6);
  assert.equal(firstUnlock - calculatePromoCreatorShare(firstUnlock), 2.4);
  assert.equal(calculatePurchasedCoinCreatorEarnings(5), 10);
});

test('unreconciled or partially reconciled promo ads add no Naira earnings', () => {
  const allocations = [
    { rewardId: 'verified-reward-1', coins: 2, totalCoins: 5 },
    { rewardId: 'verified-reward-2', coins: 1, totalCoins: 5 },
  ];

  assert.equal(calculateReconciledPromoGross(allocations, []), 0);
  assert.equal(
    calculateReconciledPromoGross(allocations, [
      { rewardId: 'verified-reward-1', reconciledRevenueNaira: 10 },
    ]),
    0
  );
  assert.equal(
    calculateReconciledPromoGross(allocations, [
      { rewardId: 'verified-reward-1', reconciledRevenueNaira: 10 },
      { rewardId: 'verified-reward-2', reconciledRevenueNaira: 5 },
    ]),
    5
  );
});

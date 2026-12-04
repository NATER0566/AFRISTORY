const DEBIT_TYPES = new Set([
  'EPISODE_UNLOCK',
  'UNLOCK',
  'SPEND',
  'COIN_SPEND',
  'WITHDRAWAL',
  'PAYOUT',
  'DEBIT',
  'VIP_PURCHASE',
]);

const CREDIT_TYPES = new Set([
  'REWARD_EARNED',
  'BONUS',
  'PURCHASE',
  'TOPUP',
  'DEPOSIT',
  'CREATOR_EARNING',
  'CREDIT',
  'COIN_PURCHASE',
  'PROMO_REWARD',
]);

export function getTransactionDirection(type, amount = 0, direction = null) {
  const explicit = String(direction || '').toUpperCase();
  if (explicit === 'DEBIT' || explicit === 'CREDIT') return explicit;

  const normalizedType = String(type || '').toUpperCase();
  if (DEBIT_TYPES.has(normalizedType)) return 'DEBIT';
  if (CREDIT_TYPES.has(normalizedType)) return 'CREDIT';
  return Number(amount) < 0 ? 'DEBIT' : 'CREDIT';
}

export function getTransactionDelta(amount, type, direction = null) {
  const absoluteAmount = Math.abs(Number(amount) || 0);
  return getTransactionDirection(type, amount, direction) === 'DEBIT'
    ? -absoluteAmount
    : absoluteAmount;
}

export default { getTransactionDirection, getTransactionDelta };

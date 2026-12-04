const money = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

export function calculatePurchasedCoinCreatorEarnings(coinsUsed) {
  return money(Number(coinsUsed) * 2);
}

export function calculatePromoCreatorShare(grossNaira) {
  return money(Number(grossNaira) * 0.4);
}

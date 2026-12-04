function amountOf(value) {
  const amount = Number(value?.toString?.() ?? value ?? 0);
  return Number.isFinite(amount) ? Math.max(0, amount) : 0;
}

export function getWalletCoinBalances(wallet, user = null) {
  const purchasedCoins = amountOf(wallet?.purchasedCoins);
  const storedPromotionalCoins = amountOf(wallet?.promotionalCoins);
  const legacyRestrictedCoins = amountOf(wallet?.legacyRestrictedCoins);
  const mirroredBalance = Math.max(
    amountOf(wallet?.coins),
    amountOf(wallet?.storyCoins),
    amountOf(user?.coins),
    amountOf(user?.storyCoins)
  );
  const legacyUnclassifiedCoins = Math.max(
    0,
    mirroredBalance - purchasedCoins - storedPromotionalCoins - legacyRestrictedCoins
  );
  const spendablePromotionalCoins =
    storedPromotionalCoins + legacyRestrictedCoins + legacyUnclassifiedCoins;
  const totalSpendableCoins = purchasedCoins + spendablePromotionalCoins;

  return {
    purchasedCoins,
    storedPromotionalCoins,
    promotionalCoins: spendablePromotionalCoins,
    legacyRestrictedCoins,
    legacyUnclassifiedCoins,
    totalCoins: totalSpendableCoins,
    totalSpendableCoins,
  };
}

export function allocateStoryCoinSpend({ purchasedCoins, promotionalCoins, cost }) {
  const promo = Math.min(amountOf(promotionalCoins), amountOf(cost));
  const purchased = amountOf(cost) - promo;
  const totalSpendableCoins = amountOf(purchasedCoins) + amountOf(promotionalCoins);
  return {
    promotionalCoinsUsed: promo,
    purchasedCoinsUsed: purchased,
    hasEnough: !(totalSpendableCoins < amountOf(cost)),
  };
}

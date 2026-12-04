export function calculateAttributedPromoGross(allocations, revenueByRewardId) {
  const revenueFor = (rewardId) =>
    revenueByRewardId instanceof Map
      ? revenueByRewardId.get(rewardId)
      : revenueByRewardId?.[rewardId];
  const gross = (allocations || []).reduce((sum, allocation) => {
    const totalCoins = Number(allocation.totalCoins);
    if (!totalCoins || totalCoins < 0) return sum;
    return sum + (Number(revenueFor(allocation.rewardId)) || 0) * (Number(allocation.coins) / totalCoins);
  }, 0);
  return Math.round((gross + Number.EPSILON) * 100) / 100;
}

export function calculateReconciledPromoGross(allocations, reconciledAds) {
  const rewardIds = [
    ...new Set((allocations || []).map((allocation) => allocation.rewardId).filter(Boolean)),
  ];
  if (!rewardIds.length) return 0;

  const revenueById = new Map(
    (reconciledAds || [])
      .filter(
        (ad) =>
          rewardIds.includes(ad.rewardId) &&
          ad.reconciledRevenueNaira !== null &&
          ad.reconciledRevenueNaira !== undefined
      )
      .map((ad) => [ad.rewardId, Number(ad.reconciledRevenueNaira?.toString?.() ?? ad.reconciledRevenueNaira)])
  );
  if (revenueById.size !== rewardIds.length) return 0;

  return calculateAttributedPromoGross(allocations, revenueById);
}

export default { calculateAttributedPromoGross, calculateReconciledPromoGross };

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

export default { calculateAttributedPromoGross };

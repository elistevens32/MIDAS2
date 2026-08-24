/**
 * Correlation Calculation Utilities
 *
 * Dynamic factor exposure and correlation calculations
 */

export interface FactorExposure {
  momentum: number;
  meanReversion: number;
  carry: number;
}

/**
 * Calculate realized beta to SPY/basket over recent period
 */
export function calculateRealizedBeta(symbolReturns: number[], spyReturns: number[]): number {
  if (symbolReturns.length !== spyReturns.length || symbolReturns.length < 20) {
    return 0;
  }

  // Calculate covariance and variance
  const n = symbolReturns.length;
  const symbolMean = symbolReturns.reduce((a, b) => a + b, 0) / n;
  const spyMean = spyReturns.reduce((a, b) => a + b, 0) / n;

  let covariance = 0;
  let spyVariance = 0;

  for (let i = 0; i < n; i++) {
    covariance += (symbolReturns[i] - symbolMean) * (spyReturns[i] - spyMean);
    spyVariance += Math.pow(spyReturns[i] - spyMean, 2);
  }

  covariance /= n;
  spyVariance /= n;

  return spyVariance > 0 ? covariance / spyVariance : 0;
}

/**
 * Calculate dynamic factor exposure
 */
export function calculateFactorExposure(
  positions: Array<{ symbol: string; dollarRisk: number; factorBetas: FactorExposure }>,
  newPosition: { symbol: string; dollarRisk: number; factorBetas: FactorExposure }
): FactorExposure {
  const totalRisk = positions.reduce((sum, p) => sum + p.dollarRisk, 0) + newPosition.dollarRisk;

  if (totalRisk === 0) {
    return { momentum: 0, meanReversion: 0, carry: 0 };
  }

  const momentum =
    positions.reduce((sum, p) => sum + p.dollarRisk * p.factorBetas.momentum, 0) +
    newPosition.dollarRisk * newPosition.factorBetas.momentum;

  const meanReversion =
    positions.reduce((sum, p) => sum + p.dollarRisk * p.factorBetas.meanReversion, 0) +
    newPosition.dollarRisk * newPosition.factorBetas.meanReversion;

  const carry =
    positions.reduce((sum, p) => sum + p.dollarRisk * p.factorBetas.carry, 0) +
    newPosition.dollarRisk * newPosition.factorBetas.carry;

  return {
    momentum: momentum / totalRisk,
    meanReversion: meanReversion / totalRisk,
    carry: carry / totalRisk,
  };
}

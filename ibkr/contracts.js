/**
 * Futures Contract Helper
 * Phase 1: IBKR Connection & Core Service
 * 
 * Helper functions for resolving futures contracts via IBKR API
 */

const { MarketDataManager } = require('@stoqey/ibkr');
const { logger } = require('../utils/logger');

const mkd = MarketDataManager.Instance;

/**
 * Get futures contract details
 * @param {string} symbol - Symbol (ES, NQ, YM, RTY, MES, MNQ, MYM, M2K, etc.)
 * @param {string} expiry - Expiry in YYYYMM format (e.g., '202512' for Dec 2025)
 * @returns {Promise<Object>} Contract object
 */
const getFuturesContract = async (symbol = 'ES', expiry = null) => {
  // If no expiry provided, get next contract month
  if (!expiry) {
    expiry = getNextContractMonth(symbol);
  }
  
  try {
    const contract = await mkd.getContract({
      symbol,
      secType: 'FUT',
      exchange: 'GLOBEX',
      currency: 'USD',
      lastTradeDateOrContractMonth: expiry, // YYYYMM format
    });
    
    logger.info(`Futures contract resolved: ${symbol} ${expiry}`, {
      symbol,
      expiry,
      contractId: contract?.conId,
      contractDetails: contract
    });
    
    return contract;
  } catch (error) {
    logger.error(`Failed to resolve contract for ${symbol} ${expiry}`, {
      symbol,
      expiry,
      error: error.message || error
    });
    throw error;
  }
};

/**
 * Get next contract month (front month)
 * Simple implementation - can be enhanced
 * 
 * @param {string} symbol - Symbol (ES, NQ, YM, etc.)
 * @returns {string} Expiry in YYYYMM format
 */
const getNextContractMonth = (symbol) => {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1; // 1-12
  
  // Futures typically expire on 3rd Friday, so front month is usually current or next
  // For simplicity, return current month + 1
  // In production, you'd want to check actual expiration dates
  const nextMonth = month + 1;
  if (nextMonth > 12) {
    return `${year + 1}01`; // Next year, January
  }
  return `${year}${String(nextMonth).padStart(2, '0')}`;
};

/**
 * Get contract details for common futures symbols
 * @param {string} symbol - Symbol (ES, NQ, YM, RTY, MES, MNQ, MYM, M2K)
 * @returns {Promise<Object>} Contract object
 */
const getCommonFuturesContract = async (symbol) => {
  const symbolMap = {
    'ES': 'ES',   // E-mini S&P 500
    'NQ': 'NQ',   // E-mini Nasdaq
    'YM': 'YM',   // E-mini Dow
    'RTY': 'RTY', // E-mini Russell 2000
    'MES': 'MES', // Micro E-mini S&P 500
    'MNQ': 'MNQ', // Micro E-mini Nasdaq
    'MYM': 'MYM', // Micro E-mini Dow
    'M2K': 'M2K'  // Micro E-mini Russell 2000
  };
  
  const normalizedSymbol = symbol.toUpperCase();
  if (!symbolMap[normalizedSymbol]) {
    throw new Error(`Unknown futures symbol: ${symbol}`);
  }
  
  return await getFuturesContract(normalizedSymbol);
};

/**
 * Get dollars per point for a symbol
 * Used for position sizing calculations
 * @param {string} symbol - Symbol (ES, NQ, YM, etc.)
 * @returns {number} Dollars per point
 */
const getDollarsPerPoint = (symbol) => {
  const symbolUpper = symbol.toUpperCase();
  const pointValues = {
    'ES': 50,   // E-mini S&P 500: $50 per point
    'NQ': 20,   // E-mini Nasdaq: $20 per point
    'YM': 5,    // E-mini Dow: $5 per point
    'RTY': 50,  // E-mini Russell 2000: $50 per point
    'MES': 5,   // Micro E-mini S&P 500: $5 per point
    'MNQ': 2,   // Micro E-mini Nasdaq: $2 per point
    'MYM': 0.5, // Micro E-mini Dow: $0.50 per point
    'M2K': 5    // Micro E-mini Russell 2000: $5 per point
  };
  
  return pointValues[symbolUpper] || 50; // Default to $50 if unknown
};

module.exports = {
  getFuturesContract,
  getNextContractMonth,
  getCommonFuturesContract,
  getDollarsPerPoint
};


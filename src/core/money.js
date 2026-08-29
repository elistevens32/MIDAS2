'use strict';

/**
 * Money module - Phase 1
 *
 * Standing Constraint #6: Money is integer minor units. No float touches money.
 *
 * All monetary values are stored as integers in cents (minor units).
 * This eliminates floating-point precision issues.
 */

/**
 * Convert dollars to cents.
 *
 * @param {number} dollars - Dollar amount (can be float)
 * @returns {number} Cents as integer
 * @throws {TypeError} If input is not a number
 */
function toCents(dollars) {
  if (typeof dollars !== 'number' || !Number.isFinite(dollars)) {
    throw new TypeError('toCents requires a finite number');
  }
  // Round to avoid floating-point precision issues
  return Math.round(dollars * 100);
}

/**
 * Convert cents to dollars.
 *
 * @param {number} cents - Cents as integer
 * @returns {number} Dollar amount
 * @throws {TypeError} If input is not an integer
 */
function toDollars(cents) {
  if (!Number.isInteger(cents)) {
    throw new TypeError('toDollars requires an integer (cents)');
  }
  return cents / 100;
}

/**
 * Add two money amounts (in cents).
 *
 * @param {number} a - First amount in cents
 * @param {number} b - Second amount in cents
 * @returns {number} Sum in cents
 * @throws {TypeError} If either input is not an integer
 */
function add(a, b) {
  if (!Number.isInteger(a) || !Number.isInteger(b)) {
    throw new TypeError('add requires integers (cents)');
  }
  return a + b;
}

/**
 * Subtract two money amounts (in cents).
 *
 * @param {number} a - First amount in cents
 * @param {number} b - Amount to subtract in cents
 * @returns {number} Difference in cents
 * @throws {TypeError} If either input is not an integer
 */
function subtract(a, b) {
  if (!Number.isInteger(a) || !Number.isInteger(b)) {
    throw new TypeError('subtract requires integers (cents)');
  }
  return a - b;
}

/**
 * Multiply money by a scalar (result rounded to cents).
 *
 * @param {number} cents - Amount in cents
 * @param {number} multiplier - Scalar multiplier
 * @returns {number} Product in cents (rounded)
 * @throws {TypeError} If cents is not an integer
 */
function multiply(cents, multiplier) {
  if (!Number.isInteger(cents)) {
    throw new TypeError('multiply requires cents as integer');
  }
  if (typeof multiplier !== 'number' || !Number.isFinite(multiplier)) {
    throw new TypeError('multiply requires a finite multiplier');
  }
  return Math.round(cents * multiplier);
}

/**
 * Divide money by a scalar (result rounded to cents).
 *
 * @param {number} cents - Amount in cents
 * @param {number} divisor - Scalar divisor
 * @returns {number} Quotient in cents (rounded)
 * @throws {TypeError} If cents is not an integer or divisor is zero
 */
function divide(cents, divisor) {
  if (!Number.isInteger(cents)) {
    throw new TypeError('divide requires cents as integer');
  }
  if (typeof divisor !== 'number' || !Number.isFinite(divisor) || divisor === 0) {
    throw new TypeError('divide requires a non-zero finite divisor');
  }
  return Math.round(cents / divisor);
}

/**
 * Calculate percentage of money amount.
 *
 * @param {number} cents - Amount in cents
 * @param {number} percentage - Percentage (e.g., 5 for 5%)
 * @returns {number} Result in cents (rounded)
 */
function percentage(cents, percentage) {
  return multiply(cents, percentage / 100);
}

/**
 * Format cents as a currency string.
 *
 * @param {number} cents - Amount in cents
 * @param {string} [currency='USD'] - Currency code
 * @returns {string} Formatted currency string
 */
function format(cents, currency = 'USD') {
  if (!Number.isInteger(cents)) {
    throw new TypeError('format requires cents as integer');
  }
  const dollars = toDollars(cents);
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: currency
  }).format(dollars);
}

/**
 * Compare two money amounts.
 *
 * @param {number} a - First amount in cents
 * @param {number} b - Second amount in cents
 * @returns {number} -1 if a < b, 0 if equal, 1 if a > b
 */
function compare(a, b) {
  if (!Number.isInteger(a) || !Number.isInteger(b)) {
    throw new TypeError('compare requires integers (cents)');
  }
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Get absolute value of money.
 *
 * @param {number} cents - Amount in cents
 * @returns {number} Absolute value in cents
 */
function abs(cents) {
  if (!Number.isInteger(cents)) {
    throw new TypeError('abs requires cents as integer');
  }
  return Math.abs(cents);
}

/**
 * Negate a money amount.
 *
 * @param {number} cents - Amount in cents
 * @returns {number} Negated amount in cents
 */
function negate(cents) {
  if (!Number.isInteger(cents)) {
    throw new TypeError('negate requires cents as integer');
  }
  return -cents;
}

/**
 * Check if a value is a valid money value (integer cents).
 *
 * @param {*} value - Value to check
 * @returns {boolean} True if valid money value
 */
function isValidMoney(value) {
  return Number.isInteger(value);
}

/**
 * Assert that a value is valid money, throw if not.
 *
 * @param {*} value - Value to check
 * @param {string} [name='value'] - Name for error message
 * @throws {TypeError} If value is not valid money
 */
function assertMoney(value, name = 'value') {
  if (!isValidMoney(value)) {
    throw new TypeError(`${name} must be an integer (cents), got ${typeof value}: ${value}`);
  }
}

/**
 * Sum an array of money amounts.
 *
 * @param {number[]} amounts - Array of amounts in cents
 * @returns {number} Sum in cents
 */
function sum(amounts) {
  return amounts.reduce((acc, val) => {
    assertMoney(val, 'array element');
    return acc + val;
  }, 0);
}

/**
 * Get minimum of money amounts.
 *
 * @param {...number} amounts - Amounts in cents
 * @returns {number} Minimum amount
 */
function min(...amounts) {
  amounts.forEach((a, i) => assertMoney(a, `argument ${i}`));
  return Math.min(...amounts);
}

/**
 * Get maximum of money amounts.
 *
 * @param {...number} amounts - Amounts in cents
 * @returns {number} Maximum amount
 */
function max(...amounts) {
  amounts.forEach((a, i) => assertMoney(a, `argument ${i}`));
  return Math.max(...amounts);
}

module.exports = {
  toCents,
  toDollars,
  add,
  subtract,
  multiply,
  divide,
  percentage,
  format,
  compare,
  abs,
  negate,
  isValidMoney,
  assertMoney,
  sum,
  min,
  max
};

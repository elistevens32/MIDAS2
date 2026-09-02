#!/usr/bin/env node
'use strict';

/**
 * Market Data Test - Phase 0 Exit Criterion
 *
 * Usage: node scripts/test-market-data.js [SYMBOL]
 *
 * Verifies:
 * 1. Market data subscription returns bid/ask/last within 1 second
 * 2. Market data type is LIVE (1), not DELAYED (3)
 *
 * Exit codes:
 * 0 - All tests passed
 * 1 - Test failed (delayed data, no quotes, or error)
 * 2 - Timeout
 */

const { IBApi, EventName } = require('@stoqey/ib');
require('dotenv').config();

const SYMBOL = process.argv[2] || 'SPY';
const HOST = process.env.IBKR_HOST || '127.0.0.1';
const PORT = parseInt(process.env.IBKR_PORT, 10) || 4002;
const CLIENT_ID = 997;
const QUOTE_TIMEOUT_MS = 1000;  // Exit criterion: within 1 second
const TOTAL_TIMEOUT_MS = 30000;

console.log('═══════════════════════════════════════════════════════════════');
console.log('              Market Data Test - Phase 0                        ');
console.log('═══════════════════════════════════════════════════════════════\n');

console.log('Configuration:');
console.log(`  Symbol:   ${SYMBOL}`);
console.log(`  Host:     ${HOST}`);
console.log(`  Port:     ${PORT}`);
console.log('');

const results = {
  connected: false,
  marketDataType: null,
  marketDataTypeName: null,
  bid: null,
  ask: null,
  last: null,
  quoteReceivedAt: null,
  quoteLatencyMs: null,
  errors: []
};

const ib = new IBApi({ host: HOST, port: PORT, clientId: CLIENT_ID });

let mktDataReqId = 2001;
let quoteStartTime = null;
let quoteTimeoutId = null;
let hasAllQuotes = false;

const totalTimeout = setTimeout(() => {
  console.log('\n✗ TIMEOUT: Test did not complete within total timeout');
  printResults();
  cleanup();
  process.exit(2);
}, TOTAL_TIMEOUT_MS);

function checkQuoteComplete() {
  if (hasAllQuotes) return;

  if (results.bid !== null && results.ask !== null && results.last !== null) {
    hasAllQuotes = true;
    results.quoteReceivedAt = Date.now();
    results.quoteLatencyMs = results.quoteReceivedAt - quoteStartTime;

    console.log(`✓ All quotes received in ${results.quoteLatencyMs}ms`);
    console.log(`  Bid:  ${results.bid}`);
    console.log(`  Ask:  ${results.ask}`);
    console.log(`  Last: ${results.last}`);

    if (results.quoteLatencyMs > QUOTE_TIMEOUT_MS) {
      console.log(`\n⚠ Quote latency ${results.quoteLatencyMs}ms exceeds 1 second threshold`);
      results.errors.push(`Quote latency ${results.quoteLatencyMs}ms exceeds 1000ms threshold`);
    }

    clearTimeout(quoteTimeoutId);

    // Test complete
    clearTimeout(totalTimeout);
    printResults();
    cleanup();
  }
}

function handleConnected() {
  results.connected = true;
  console.log('✓ Connected to Gateway');
}

function handleNextValidId(orderId) {
  console.log(`✓ API handshake complete (nextValidId: ${orderId})`);

  // Request LIVE market data type
  console.log('\nRequesting LIVE market data type...');
  ib.reqMarketDataType(1);
}

function handleMarketDataType(reqId, marketDataType) {
  results.marketDataType = marketDataType;
  const types = { 1: 'LIVE', 2: 'FROZEN', 3: 'DELAYED', 4: 'DELAYED_FROZEN' };
  results.marketDataTypeName = types[marketDataType] || `UNKNOWN(${marketDataType})`;

  if (marketDataType === 1) {
    console.log(`✓ Market data type: ${results.marketDataTypeName}`);
  } else {
    console.log(`✗ Market data type: ${results.marketDataTypeName} (NOT LIVE)`);
    results.errors.push(`Market data type is ${results.marketDataTypeName}, not LIVE`);
  }

  // Subscribe to market data
  console.log(`\nSubscribing to ${SYMBOL} market data...`);
  quoteStartTime = Date.now();

  // Set quote timeout
  quoteTimeoutId = setTimeout(() => {
    if (!hasAllQuotes) {
      console.log(`\n✗ Quote timeout: Did not receive bid/ask/last within ${QUOTE_TIMEOUT_MS}ms`);
      results.errors.push(`No quotes within ${QUOTE_TIMEOUT_MS}ms`);
      clearTimeout(totalTimeout);
      printResults();
      cleanup();
    }
  }, QUOTE_TIMEOUT_MS + 5000); // Allow some extra time but record actual latency

  const contract = {
    symbol: SYMBOL,
    secType: 'STK',
    exchange: 'SMART',
    currency: 'USD'
  };

  ib.reqMktData(mktDataReqId, contract, '', false, false);
}

function handleTickPrice(tickerId, field, price, attribs) {
  if (tickerId !== mktDataReqId) return;
  if (price <= 0) return;

  // Field IDs: 1=bid, 2=ask, 4=last
  switch (field) {
    case 1:
      if (results.bid === null) {
        results.bid = price;
        console.log(`  Received bid: ${price}`);
      }
      break;
    case 2:
      if (results.ask === null) {
        results.ask = price;
        console.log(`  Received ask: ${price}`);
      }
      break;
    case 4:
      if (results.last === null) {
        results.last = price;
        console.log(`  Received last: ${price}`);
      }
      break;
  }

  checkQuoteComplete();
}

function handleError(err, code, reqId) {
  // Filter informational messages
  const infoMessages = [2104, 2106, 2158, 2119, 2108, 2157];
  if (infoMessages.includes(code)) {
    return;
  }

  if (code === 502) {
    console.log(`\n✗ Connection failed (code ${code}): ${err}`);
    results.errors.push(`Connection failed: ${err}`);
    clearTimeout(totalTimeout);
    printResults();
    cleanup();
    process.exit(1);
  }

  if (code === 354) {
    console.log(`\n⚠ No market data subscription for ${SYMBOL}`);
    results.errors.push(`No market data subscription for ${SYMBOL}`);
  }

  console.log(`  Warning (${code}): ${err}`);
}

function printResults() {
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('                        TEST RESULTS                            ');
  console.log('═══════════════════════════════════════════════════════════════\n');

  console.log('Connection:');
  console.log(`  Connected:          ${results.connected ? '✓ YES' : '✗ NO'}`);

  console.log('\nMarket Data Type:');
  console.log(`  Type:               ${results.marketDataTypeName || 'N/A'}`);
  console.log(`  Is LIVE:            ${results.marketDataType === 1 ? '✓ YES' : '✗ NO'}`);

  console.log(`\nQuote Data (${SYMBOL}):`);
  console.log(`  Bid:                ${results.bid !== null ? results.bid : 'N/A'}`);
  console.log(`  Ask:                ${results.ask !== null ? results.ask : 'N/A'}`);
  console.log(`  Last:               ${results.last !== null ? results.last : 'N/A'}`);
  console.log(`  Latency:            ${results.quoteLatencyMs !== null ? results.quoteLatencyMs + 'ms' : 'N/A'}`);
  console.log(`  Within 1 second:    ${results.quoteLatencyMs !== null && results.quoteLatencyMs <= QUOTE_TIMEOUT_MS ? '✓ YES' : '✗ NO'}`);

  if (results.errors.length > 0) {
    console.log('\n✗ ISSUES FOUND:');
    for (const err of results.errors) {
      console.log(`  - ${err}`);
    }
    console.log('');
    process.exitCode = 1;
  } else {
    console.log('\n✓ ALL TESTS PASSED\n');
    console.log('Phase 0 Exit Criteria:');
    console.log(`  [✓] node scripts/test-market-data.js ${SYMBOL} returns live bid/ask/last within 1 second`);
    console.log(`  [✓] Market data type logged as LIVE (1), not DELAYED (3)`);
    console.log('');
    process.exitCode = 0;
  }
}

function cleanup() {
  ib.cancelMktData(mktDataReqId);
  ib.removeAllListeners();
  ib.disconnect();
}

// Register listeners
ib.on(EventName.connected, handleConnected);
ib.on(EventName.nextValidId, handleNextValidId);
ib.on(EventName.marketDataType, handleMarketDataType);
ib.on(EventName.tickPrice, handleTickPrice);
ib.on(EventName.error, handleError);

// Connect
console.log('Connecting...\n');
ib.connect();

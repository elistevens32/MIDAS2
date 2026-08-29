'use strict';

const {
  invokeLiveGuard,
  createLiveGuard,
  verifyPaperAccount,
  verifyAccountIdPrefix,
  verifyPortInPaperSet,
  verifyAccountType,
  LiveGuardError,
  DEFAULT_PAPER_PORTS
} = require('../../src/control/live-guard');

describe('Phase 17.1: Live Guard', () => {
  // Valid paper account configuration
  const validPaperConfig = {
    accountId: 'DU12345',
    port: 4001,
    getAccountType: () => 'paper'
  };

  describe('DENY BY DEFAULT principle', () => {
    test('undefined options = REFUSE', async () => {
      await expect(verifyPaperAccount(undefined))
        .rejects.toThrow(LiveGuardError);
    });

    test('null options = REFUSE', async () => {
      await expect(verifyPaperAccount(null))
        .rejects.toThrow(LiveGuardError);
    });

    test('empty options = REFUSE', async () => {
      await expect(verifyPaperAccount({}))
        .rejects.toThrow(LiveGuardError);
    });

    test('missing accountId = REFUSE', async () => {
      await expect(verifyPaperAccount({
        port: 4001,
        getAccountType: () => 'paper'
      })).rejects.toThrow(LiveGuardError);
    });

    test('missing port = REFUSE', async () => {
      await expect(verifyPaperAccount({
        accountId: 'DU12345',
        getAccountType: () => 'paper'
      })).rejects.toThrow(LiveGuardError);
    });

    test('missing getAccountType = REFUSE', async () => {
      await expect(verifyPaperAccount({
        accountId: 'DU12345',
        port: 4001
      })).rejects.toThrow(LiveGuardError);
    });
  });

  describe('Triple verification - ALL THREE must pass', () => {
    test('all three pass = PERMIT', async () => {
      const result = await verifyPaperAccount(validPaperConfig);

      expect(result.verified).toBe(true);
      expect(result.passCount).toBe(3);
      expect(result.totalChecks).toBe(3);
      expect(result.accountIdPrefix.passed).toBe(true);
      expect(result.portInPaperSet.passed).toBe(true);
      expect(result.accountType.passed).toBe(true);
    });

    test('account ID fails, others pass = REFUSE', async () => {
      await expect(verifyPaperAccount({
        accountId: 'U12345', // Live account (no D prefix)
        port: 4001,
        getAccountType: () => 'paper'
      })).rejects.toThrow(LiveGuardError);
    });

    test('port fails, others pass = REFUSE', async () => {
      await expect(verifyPaperAccount({
        accountId: 'DU12345',
        port: 7496, // Live port
        getAccountType: () => 'paper'
      })).rejects.toThrow(LiveGuardError);
    });

    test('account type fails, others pass = REFUSE', async () => {
      await expect(verifyPaperAccount({
        accountId: 'DU12345',
        port: 4001,
        getAccountType: () => 'live' // Live account type
      })).rejects.toThrow(LiveGuardError);
    });

    test('two fail = REFUSE with both reasons', async () => {
      try {
        await verifyPaperAccount({
          accountId: 'U12345', // FAIL
          port: 7496, // FAIL
          getAccountType: () => 'paper' // PASS
        });
        fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(LiveGuardError);
        expect(error.verificationResults.passCount).toBe(1);
        expect(error.verificationResults.accountIdPrefix.passed).toBe(false);
        expect(error.verificationResults.portInPaperSet.passed).toBe(false);
        expect(error.verificationResults.accountType.passed).toBe(true);
      }
    });

    test('all three fail = REFUSE with all reasons', async () => {
      try {
        await verifyPaperAccount({
          accountId: 'U12345', // FAIL
          port: 7496, // FAIL
          getAccountType: () => 'live' // FAIL
        });
        fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(LiveGuardError);
        expect(error.verificationResults.passCount).toBe(0);
        expect(error.verificationResults.accountIdPrefix.passed).toBe(false);
        expect(error.verificationResults.portInPaperSet.passed).toBe(false);
        expect(error.verificationResults.accountType.passed).toBe(false);
      }
    });
  });

  describe('Account ID prefix verification', () => {
    test('D prefix = PASS', () => {
      expect(verifyAccountIdPrefix('DU12345').passed).toBe(true);
      expect(verifyAccountIdPrefix('D123').passed).toBe(true);
      expect(verifyAccountIdPrefix('DF1234567').passed).toBe(true);
    });

    test('no D prefix = FAIL', () => {
      expect(verifyAccountIdPrefix('U12345').passed).toBe(false);
      expect(verifyAccountIdPrefix('12345').passed).toBe(false);
      expect(verifyAccountIdPrefix('F123456').passed).toBe(false);
    });

    test('undefined = FAIL', () => {
      const result = verifyAccountIdPrefix(undefined);
      expect(result.passed).toBe(false);
      expect(result.details.actual).toBe('undefined');
    });

    test('null = FAIL', () => {
      const result = verifyAccountIdPrefix(null);
      expect(result.passed).toBe(false);
      expect(result.details.actual).toBe('null');
    });

    test('empty string = FAIL', () => {
      const result = verifyAccountIdPrefix('');
      expect(result.passed).toBe(false);
      expect(result.details.actual).toBe('empty string');
    });

    test('non-string = FAIL', () => {
      expect(verifyAccountIdPrefix(12345).passed).toBe(false);
      expect(verifyAccountIdPrefix(['D']).passed).toBe(false);
      expect(verifyAccountIdPrefix({ id: 'D123' }).passed).toBe(false);
    });
  });

  describe('Port verification', () => {
    test('paper ports = PASS', () => {
      expect(verifyPortInPaperSet(4001).passed).toBe(true);
      expect(verifyPortInPaperSet(4002).passed).toBe(true);
      expect(verifyPortInPaperSet(7497).passed).toBe(true);
    });

    test('live ports = FAIL', () => {
      expect(verifyPortInPaperSet(4000).passed).toBe(false);
      expect(verifyPortInPaperSet(7496).passed).toBe(false);
      expect(verifyPortInPaperSet(7500).passed).toBe(false);
    });

    test('undefined = FAIL', () => {
      const result = verifyPortInPaperSet(undefined);
      expect(result.passed).toBe(false);
      expect(result.details.actual).toBe('undefined');
    });

    test('null = FAIL', () => {
      const result = verifyPortInPaperSet(null);
      expect(result.passed).toBe(false);
      expect(result.details.actual).toBe('null');
    });

    test('NaN = FAIL', () => {
      const result = verifyPortInPaperSet(NaN);
      expect(result.passed).toBe(false);
      expect(result.details.actual).toBe('NaN');
    });

    test('non-number = FAIL', () => {
      expect(verifyPortInPaperSet('4001').passed).toBe(false);
      expect(verifyPortInPaperSet([4001]).passed).toBe(false);
    });

    test('custom paper ports = respects configuration', () => {
      const customPorts = new Set([9999, 8888]);
      expect(verifyPortInPaperSet(9999, customPorts).passed).toBe(true);
      expect(verifyPortInPaperSet(4001, customPorts).passed).toBe(false);
    });
  });

  describe('Account type verification', () => {
    test('paper = PASS', async () => {
      const result = await verifyAccountType(() => 'paper');
      expect(result.passed).toBe(true);
    });

    test('async paper = PASS', async () => {
      const result = await verifyAccountType(async () => 'paper');
      expect(result.passed).toBe(true);
    });

    test('live = FAIL', async () => {
      const result = await verifyAccountType(() => 'live');
      expect(result.passed).toBe(false);
      expect(result.details.actual).toBe('live');
    });

    test('undefined function = FAIL', async () => {
      const result = await verifyAccountType(undefined);
      expect(result.passed).toBe(false);
      expect(result.details.actual).toBe('undefined');
    });

    test('null function = FAIL', async () => {
      const result = await verifyAccountType(null);
      expect(result.passed).toBe(false);
      expect(result.details.actual).toBe('null');
    });

    test('non-function = FAIL', async () => {
      const result = await verifyAccountType('paper');
      expect(result.passed).toBe(false);
      expect(result.details.reason).toBe('getAccountType is not a function');
    });

    test('function throws = FAIL', async () => {
      const result = await verifyAccountType(() => {
        throw new Error('Connection failed');
      });
      expect(result.passed).toBe(false);
      expect(result.details.actual).toContain('error:');
    });

    test('async function throws = FAIL', async () => {
      const result = await verifyAccountType(async () => {
        throw new Error('Connection failed');
      });
      expect(result.passed).toBe(false);
      expect(result.details.actual).toContain('error:');
    });

    test('returns undefined = FAIL', async () => {
      const result = await verifyAccountType(() => undefined);
      expect(result.passed).toBe(false);
      expect(result.details.actual).toBe('undefined');
    });

    test('returns null = FAIL', async () => {
      const result = await verifyAccountType(() => null);
      expect(result.passed).toBe(false);
      expect(result.details.actual).toBe('null');
    });

    test('returns non-paper string = FAIL', async () => {
      const result = await verifyAccountType(() => 'PAPER'); // Case matters
      expect(result.passed).toBe(false);
    });
  });

  describe('LiveGuardError', () => {
    test('contains verification results', async () => {
      try {
        await verifyPaperAccount({
          accountId: 'U12345',
          port: 7496,
          getAccountType: () => 'live'
        });
        fail('Should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(LiveGuardError);
        expect(error.name).toBe('LiveGuardError');
        expect(error.verificationResults).toBeDefined();
        expect(error.timestamp).toBeDefined();
        expect(error.message).toContain('LIVE GUARD REFUSED TO LOAD');
      }
    });

    test('error message includes all failure reasons', async () => {
      try {
        await verifyPaperAccount({
          accountId: 'U12345', // FAIL
          port: 7496, // FAIL
          getAccountType: () => 'paper' // PASS
        });
        fail('Should have thrown');
      } catch (error) {
        expect(error.message).toContain('LIVE ACCOUNT DETECTED');
        expect(error.message).toContain('LIVE PORT DETECTED');
        expect(error.message).not.toContain('NOT PAPER');
      }
    });
  });

  describe('createLiveGuard factory', () => {
    test('creates guard with verify method', async () => {
      const guard = createLiveGuard();

      const result = await guard.verify(validPaperConfig);
      expect(result.verified).toBe(true);
    });

    test('supports custom paper ports', async () => {
      const guard = createLiveGuard({
        paperPorts: new Set([9999])
      });

      // Default port should fail now
      await expect(guard.verify({
        accountId: 'DU12345',
        port: 4001, // Not in custom set
        getAccountType: () => 'paper'
      })).rejects.toThrow(LiveGuardError);

      // Custom port should pass
      const result = await guard.verify({
        accountId: 'DU12345',
        port: 9999,
        getAccountType: () => 'paper'
      });
      expect(result.verified).toBe(true);
    });

    test('getPaperPorts returns port set', () => {
      const guard = createLiveGuard();
      const ports = guard.getPaperPorts();

      expect(ports).toBeInstanceOf(Set);
      expect(ports.has(4001)).toBe(true);
      expect(ports.has(7497)).toBe(true);
    });
  });

  describe('invokeLiveGuard (primary entry point)', () => {
    // Capture console output
    let consoleLogs = [];
    let consoleErrors = [];
    const originalLog = console.log;
    const originalError = console.error;

    beforeEach(() => {
      consoleLogs = [];
      consoleErrors = [];
      console.log = (...args) => consoleLogs.push(args.join(' '));
      console.error = (...args) => consoleErrors.push(args.join(' '));
    });

    afterEach(() => {
      console.log = originalLog;
      console.error = originalError;
    });

    test('logs success on valid paper account', async () => {
      const result = await invokeLiveGuard(validPaperConfig);

      expect(result.verified).toBe(true);
      expect(consoleLogs.some(l => l.includes('All three checks PASSED'))).toBe(true);
      expect(consoleLogs.some(l => l.includes('DU12345'))).toBe(true);
    });

    test('logs failure details on rejection', async () => {
      await expect(invokeLiveGuard({
        accountId: 'U12345',
        port: 4001,
        getAccountType: () => 'paper'
      })).rejects.toThrow(LiveGuardError);

      expect(consoleErrors.some(l => l.includes('VERIFICATION FAILED'))).toBe(true);
      expect(consoleErrors.some(l => l.includes('FAIL'))).toBe(true);
    });

    test('guard is actually invoked (not just defined)', async () => {
      // This test verifies the guard does work when called
      // The point is that it MUST be called - defining it does nothing

      let invoked = false;
      const trackingConfig = {
        accountId: 'DU12345',
        port: 4001,
        getAccountType: () => {
          invoked = true;
          return 'paper';
        }
      };

      // Before invocation, nothing happened
      expect(invoked).toBe(false);

      // Invoke the guard
      await invokeLiveGuard(trackingConfig);

      // After invocation, getAccountType was called
      expect(invoked).toBe(true);
    });
  });

  describe('No false positives for live accounts', () => {
    test('real live account patterns = REFUSE', async () => {
      // Common live account patterns
      const livePatterns = [
        { accountId: 'U1234567', port: 7496, getAccountType: () => 'live' },
        { accountId: 'F1234567', port: 7496, getAccountType: () => 'live' },
        { accountId: 'U1234567', port: 4000, getAccountType: () => 'individual' },
      ];

      for (const pattern of livePatterns) {
        await expect(verifyPaperAccount(pattern))
          .rejects.toThrow(LiveGuardError);
      }
    });

    test('sneaky almost-paper accounts = REFUSE', async () => {
      // Accounts that look like paper but aren't
      const sneakyPatterns = [
        // Lowercase d
        { accountId: 'dU12345', port: 4001, getAccountType: () => 'paper' },
        // D but live port
        { accountId: 'DU12345', port: 7496, getAccountType: () => 'paper' },
        // D, paper port, but live type
        { accountId: 'DU12345', port: 4001, getAccountType: () => 'live' },
      ];

      for (const pattern of sneakyPatterns) {
        await expect(verifyPaperAccount(pattern))
          .rejects.toThrow(LiveGuardError);
      }
    });
  });

  describe('DEFAULT_PAPER_PORTS constant', () => {
    test('contains expected paper trading ports', () => {
      expect(DEFAULT_PAPER_PORTS.has(4001)).toBe(true); // TWS paper
      expect(DEFAULT_PAPER_PORTS.has(4002)).toBe(true); // TWS paper alternate
      expect(DEFAULT_PAPER_PORTS.has(7497)).toBe(true); // Gateway paper
    });

    test('does not contain live ports', () => {
      expect(DEFAULT_PAPER_PORTS.has(4000)).toBe(false); // TWS live
      expect(DEFAULT_PAPER_PORTS.has(7496)).toBe(false); // Gateway live
    });
  });
});

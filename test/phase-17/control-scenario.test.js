'use strict';

const {
  Scenario,
  ScenarioDriver,
  ScenarioBuilder,
  ScenarioRegistry,
  scenario,
  runScenarios,
  StepType
} = require('../../src/control/control-scenario');

describe('Phase 17.3: Control-Scenario', () => {

  describe('Scenario', () => {
    test('requires id', () => {
      expect(() => new Scenario({})).toThrow('requires an id');
      expect(() => new Scenario({ steps: [] })).toThrow('requires an id');
    });

    test('requires steps array', () => {
      expect(() => new Scenario({ id: 'test' })).toThrow('requires steps array');
      expect(() => new Scenario({ id: 'test', steps: 'not-array' })).toThrow();
    });

    test('validates step structure', () => {
      expect(() => new Scenario({
        id: 'test',
        steps: [{ /* missing action */ }]
      })).toThrow('missing action');
    });

    test('creates valid scenario', () => {
      const s = new Scenario({
        id: 'test-scenario',
        name: 'Test Scenario',
        description: 'A test scenario',
        category: 'testing',
        tags: ['unit', 'fast'],
        steps: [
          { action: StepType.SET, values: { foo: 1 } },
          { action: StepType.ASSERT, assertions: [] }
        ],
        initialState: { bar: 2 }
      });

      expect(s.id).toBe('test-scenario');
      expect(s.name).toBe('Test Scenario');
      expect(s.category).toBe('testing');
      expect(s.tags).toContain('unit');
      expect(s.getStepCount()).toBe(2);
      expect(s.initialState.bar).toBe(2);
    });

    test('getStep returns step by index', () => {
      const s = new Scenario({
        id: 'test',
        steps: [
          { action: 'first' },
          { action: 'second' }
        ]
      });

      expect(s.getStep(0).action).toBe('first');
      expect(s.getStep(1).action).toBe('second');
      expect(s.getStep(2)).toBeNull();
    });

    test('toJSON serializes scenario', () => {
      const s = new Scenario({
        id: 'serializable',
        name: 'Serializable',
        steps: [{ action: 'test' }]
      });

      const json = s.toJSON();
      expect(json.id).toBe('serializable');
      expect(json.steps).toHaveLength(1);
    });
  });

  describe('ScenarioBuilder', () => {
    test('fluent interface builds scenario', () => {
      const s = scenario('fluent-test')
        .name('Fluent Test')
        .description('Testing fluent builder')
        .category('builder')
        .tag('fluent', 'test')
        .initialState({ counter: 0 })
        .set({ counter: 1 })
        .wait(1000)
        .assert({ path: 'counter', expected: 1 })
        .build();

      expect(s.id).toBe('fluent-test');
      expect(s.name).toBe('Fluent Test');
      expect(s.category).toBe('builder');
      expect(s.tags).toContain('fluent');
      expect(s.getStepCount()).toBe(3);
    });

    test('builds all step types', () => {
      const s = scenario('all-steps')
        .set({ a: 1 })
        .bar({ open: 100, close: 101 })
        .tick({ price: 100.5 })
        .signal({ targetPosition: 100 })
        .veto({ reason: 'test' })
        .fill({ quantity: 50, price: 100 })
        .position({ quantity: 50 })
        .wait(5000)
        .session({ phase: 'regular' })
        .assert({ path: 'a', expected: 1 })
        .expect({ 'a': 1 })
        .trigger({ name: 'test-event' })
        .custom('custom-action', { data: 'value' })
        .build();

      expect(s.getStepCount()).toBe(13);
    });
  });

  describe('ScenarioDriver', () => {
    test('requires scenario to be loaded', () => {
      const driver = new ScenarioDriver();
      expect(() => driver.step()).toThrow('No scenario loaded');
    });

    test('executes SET steps', () => {
      const driver = new ScenarioDriver();
      const s = scenario('set-test')
        .set({ foo: 'bar' })
        .set({ 'nested.value': 123 })
        .build();

      driver.load(s);
      driver.run();

      const report = driver.getReport();
      expect(report.finalState.foo).toBe('bar');
      expect(report.finalState.nested.value).toBe(123);
    });

    test('executes WAIT steps', () => {
      const driver = new ScenarioDriver();
      const s = scenario('wait-test')
        .initialState({ timestamp: 1000 })
        .wait(500)
        .wait(300)
        .build();

      driver.load(s);
      driver.run();

      expect(driver.state.timestamp).toBe(1800);
    });

    test('executes BAR steps', () => {
      const driver = new ScenarioDriver();
      const s = scenario('bar-test')
        .bar({ timestamp: 5000, open: 100, high: 105, low: 99, close: 102 })
        .build();

      driver.load(s);
      driver.run();

      expect(driver.state.bar.close).toBe(102);
      expect(driver.state.timestamp).toBe(5000);
    });

    test('executes ASSERT steps', () => {
      const driver = new ScenarioDriver();
      const s = scenario('assert-test')
        .set({ value: 42 })
        .assert(
          { path: 'value', expected: 42 },
          { path: 'value', operator: 'gt', expected: 40 },
          { path: 'value', operator: 'lt', expected: 50 }
        )
        .build();

      driver.load(s);
      const report = driver.run();

      expect(report.summary.passedAssertions).toBe(3);
      expect(report.summary.failedAssertions).toBe(0);
      expect(report.summary.success).toBe(true);
    });

    test('fails on failed assertions', () => {
      const driver = new ScenarioDriver();
      const s = scenario('fail-assert')
        .set({ value: 10 })
        .assert({ path: 'value', expected: 20 }) // Will fail
        .build();

      driver.load(s);
      const report = driver.run();

      expect(report.summary.failedAssertions).toBe(1);
      expect(report.summary.success).toBe(false);
    });

    test('executes EXPECT steps', () => {
      const driver = new ScenarioDriver();
      const s = scenario('expect-test')
        .set({ a: 1, b: 'two' })
        .expect({ a: 1, b: 'two' })
        .build();

      driver.load(s);
      const report = driver.run();

      expect(report.summary.passedAssertions).toBe(2);
      expect(report.summary.success).toBe(true);
    });

    test('assertion operators', () => {
      const driver = new ScenarioDriver();
      const s = scenario('operators')
        .set({ num: 50, arr: [1, 2, 3], str: 'hello' })
        .assert(
          { path: 'num', operator: 'eq', expected: 50 },
          { path: 'num', operator: 'ne', expected: 40 },
          { path: 'num', operator: 'gt', expected: 40 },
          { path: 'num', operator: 'gte', expected: 50 },
          { path: 'num', operator: 'lt', expected: 60 },
          { path: 'num', operator: 'lte', expected: 50 },
          { path: 'arr', operator: 'contains', expected: 2 },
          { path: 'str', operator: 'exists' },
          { path: 'str', operator: 'type', expected: 'string' }
        )
        .build();

      driver.load(s);
      const report = driver.run();

      expect(report.summary.failedAssertions).toBe(0);
    });

    test('custom handlers', () => {
      const customResults = [];

      const driver = new ScenarioDriver({
        handlers: {
          'custom-log': (step, state) => {
            customResults.push(step.message);
            return { success: true };
          }
        }
      });

      const s = scenario('custom')
        .custom('custom-log', { message: 'Hello' })
        .custom('custom-log', { message: 'World' })
        .build();

      driver.load(s);
      driver.run();

      expect(customResults).toEqual(['Hello', 'World']);
    });

    test('onStep callback', () => {
      const steps = [];

      const driver = new ScenarioDriver({
        onStep: (result) => steps.push(result.step.action)
      });

      const s = scenario('callback')
        .set({ a: 1 })
        .wait(100)
        .build();

      driver.load(s);
      driver.run();

      expect(steps).toEqual([StepType.SET, StepType.WAIT]);
    });

    test('handles missing handler', () => {
      const driver = new ScenarioDriver();

      const s = scenario('missing-handler')
        .custom('unknown-action', {})
        .build();

      driver.load(s);
      const report = driver.run();

      expect(report.summary.failedSteps).toBe(1);
      expect(report.results[0].error.message).toContain('No handler');
    });

    test('step() advances one step at a time', () => {
      const driver = new ScenarioDriver();

      const s = scenario('step-by-step')
        .set({ step: 1 })
        .set({ step: 2 })
        .set({ step: 3 })
        .build();

      driver.load(s);

      expect(driver.stepIndex).toBe(0);

      driver.step();
      expect(driver.state.step).toBe(1);
      expect(driver.stepIndex).toBe(1);

      driver.step();
      expect(driver.state.step).toBe(2);

      driver.step();
      expect(driver.state.step).toBe(3);

      const final = driver.step();
      expect(final.done).toBe(true);
    });

    test('stopOnFailure option', () => {
      const driver = new ScenarioDriver();

      const s = scenario('stop-on-fail')
        .set({ counter: 0 })
        .custom('will-fail', {}) // No handler - will fail
        .set({ counter: 1 }) // Should not run
        .build();

      driver.load(s);
      const report = driver.run({ stopOnFailure: true });

      expect(report.summary.completedSteps).toBe(2);
      expect(driver.state.counter).toBe(0);
    });

    test('reset clears state', () => {
      const driver = new ScenarioDriver();

      const s = scenario('reset')
        .set({ value: 123 })
        .build();

      driver.load(s);
      driver.run();

      expect(driver.state.value).toBe(123);

      driver.reset();

      expect(driver.state).toEqual({});
      expect(driver.scenario).toBeNull();
      expect(driver.results).toEqual([]);
    });

    test('initialState is applied', () => {
      const driver = new ScenarioDriver();

      const s = scenario('initial-state')
        .initialState({ preexisting: true, counter: 10 })
        .set({ counter: 20 })
        .build();

      driver.load(s);

      expect(driver.state.preexisting).toBe(true);
      expect(driver.state.counter).toBe(10);

      driver.run();

      expect(driver.state.preexisting).toBe(true);
      expect(driver.state.counter).toBe(20);
    });

    test('getReport includes all details', () => {
      const driver = new ScenarioDriver();

      const s = scenario('detailed-report')
        .name('Detailed Report Test')
        .category('testing')
        .set({ value: 1 })
        .assert({ path: 'value', expected: 1 })
        .build();

      driver.load(s);
      const report = driver.run();

      expect(report.scenario.id).toBe('detailed-report');
      expect(report.scenario.name).toBe('Detailed Report Test');
      expect(report.scenario.category).toBe('testing');
      expect(report.summary.totalSteps).toBe(2);
      expect(report.summary.completedSteps).toBe(2);
      expect(report.results).toHaveLength(2);
      expect(report.assertions).toHaveLength(1);
    });
  });

  describe('ScenarioRegistry', () => {
    test('registers and retrieves scenarios', () => {
      const registry = new ScenarioRegistry();

      const s1 = scenario('test-1').category('cat-a').build();
      const s2 = scenario('test-2').category('cat-a').build();
      const s3 = scenario('test-3').category('cat-b').build();

      registry.register(s1);
      registry.register(s2);
      registry.register(s3);

      expect(registry.count()).toBe(3);
      expect(registry.get('test-1')).toBe(s1);
      expect(registry.get('nonexistent')).toBeNull();
    });

    test('getAll returns all scenarios', () => {
      const registry = new ScenarioRegistry();

      registry.register(scenario('a').build());
      registry.register(scenario('b').build());

      const all = registry.getAll();
      expect(all).toHaveLength(2);
    });

    test('getByCategory filters correctly', () => {
      const registry = new ScenarioRegistry();

      registry.register(scenario('entry-1').category('entry').build());
      registry.register(scenario('entry-2').category('entry').build());
      registry.register(scenario('exit-1').category('exit').build());

      const entryScenarios = registry.getByCategory('entry');
      expect(entryScenarios).toHaveLength(2);

      const exitScenarios = registry.getByCategory('exit');
      expect(exitScenarios).toHaveLength(1);

      const noneScenarios = registry.getByCategory('none');
      expect(noneScenarios).toHaveLength(0);
    });

    test('getByTag filters correctly', () => {
      const registry = new ScenarioRegistry();

      registry.register(scenario('fast-1').tag('fast', 'unit').build());
      registry.register(scenario('fast-2').tag('fast').build());
      registry.register(scenario('slow-1').tag('slow', 'integration').build());

      const fastScenarios = registry.getByTag('fast');
      expect(fastScenarios).toHaveLength(2);

      const unitScenarios = registry.getByTag('unit');
      expect(unitScenarios).toHaveLength(1);
    });

    test('getCategories returns all categories', () => {
      const registry = new ScenarioRegistry();

      registry.register(scenario('a').category('cat1').build());
      registry.register(scenario('b').category('cat2').build());
      registry.register(scenario('c').category('cat1').build());

      const categories = registry.getCategories();
      expect(categories).toHaveLength(2);
      expect(categories).toContain('cat1');
      expect(categories).toContain('cat2');
    });

    test('clear removes all scenarios', () => {
      const registry = new ScenarioRegistry();

      registry.register(scenario('a').build());
      registry.register(scenario('b').build());

      expect(registry.count()).toBe(2);

      registry.clear();

      expect(registry.count()).toBe(0);
      expect(registry.getAll()).toHaveLength(0);
    });
  });

  describe('runScenarios', () => {
    test('runs multiple scenarios', () => {
      const scenarios = [
        scenario('pass-1').set({ a: 1 }).assert({ path: 'a', expected: 1 }).build(),
        scenario('pass-2').set({ b: 2 }).assert({ path: 'b', expected: 2 }).build()
      ];

      const result = runScenarios(scenarios);

      expect(result.summary.total).toBe(2);
      expect(result.summary.passed).toBe(2);
      expect(result.summary.failed).toBe(0);
      expect(result.summary.success).toBe(true);
    });

    test('reports failures', () => {
      const scenarios = [
        scenario('pass').set({ a: 1 }).assert({ path: 'a', expected: 1 }).build(),
        scenario('fail').set({ a: 1 }).assert({ path: 'a', expected: 999 }).build() // Fails
      ];

      const result = runScenarios(scenarios);

      expect(result.summary.passed).toBe(1);
      expect(result.summary.failed).toBe(1);
      expect(result.summary.success).toBe(false);
    });

    test('uses custom handlers', () => {
      const scenarios = [
        scenario('custom').custom('double', { value: 5 }).expect({ result: 10 }).build()
      ];

      const result = runScenarios(scenarios, {
        handlers: {
          double: (step, state) => {
            state.result = step.value * 2;
            return { success: true };
          }
        }
      });

      expect(result.summary.success).toBe(true);
    });

    test('returns per-scenario results', () => {
      const scenarios = [
        scenario('scenario-1').set({ id: 1 }).build(),
        scenario('scenario-2').set({ id: 2 }).build()
      ];

      const result = runScenarios(scenarios);

      expect(result.results).toHaveLength(2);
      expect(result.results[0].scenario.id).toBe('scenario-1');
      expect(result.results[1].scenario.id).toBe('scenario-2');
    });
  });

  describe('Determinism', () => {
    test('same scenario produces same results', () => {
      const s = scenario('deterministic')
        .initialState({ counter: 0 })
        .set({ counter: 1 })
        .wait(100)
        .set({ counter: 2 })
        .build();

      const driver1 = new ScenarioDriver();
      const driver2 = new ScenarioDriver();

      driver1.load(s);
      driver2.load(s);

      const report1 = driver1.run();
      const report2 = driver2.run();

      expect(report1.finalState).toEqual(report2.finalState);
      expect(report1.summary).toEqual(report2.summary);
    });

    test('no external dependencies affect results', () => {
      // Run same scenario at different "times"
      const s = scenario('no-external')
        .set({ value: 42 })
        .assert({ path: 'value', expected: 42 })
        .build();

      // Run 10 times
      const results = [];
      for (let i = 0; i < 10; i++) {
        const driver = new ScenarioDriver();
        driver.load(s);
        results.push(driver.run());
      }

      // All should be identical
      for (let i = 1; i < results.length; i++) {
        expect(results[i].summary).toEqual(results[0].summary);
        expect(results[i].finalState).toEqual(results[0].finalState);
      }
    });
  });

  describe('Complex Scenarios', () => {
    test('trading scenario simulation', () => {
      // Simulate a simple trading scenario
      const tradingScenario = scenario('simple-trade')
        .name('Simple Entry and Exit')
        .category('trading')
        .tag('entry', 'exit')
        .initialState({
          position: 0,
          cash: 10000,
          pnl: 0
        })
        // Market opens
        .bar({ timestamp: 34200000, open: 100, high: 100, low: 100, close: 100 })
        // Entry signal
        .set({ 'signal': { type: 'entry', direction: 'long', size: 100 } })
        // Fill entry
        .set({ position: 100, cash: 0, entryPrice: 100 })
        // Price moves up
        .bar({ timestamp: 34260000, open: 100, high: 105, low: 100, close: 104 })
        // Exit signal
        .set({ 'signal': { type: 'exit' } })
        // Fill exit
        .set({ position: 0, cash: 10400, exitPrice: 104, pnl: 400 })
        // Assertions
        .assert(
          { path: 'position', expected: 0 },
          { path: 'pnl', operator: 'gt', expected: 0 }
        )
        .build();

      const driver = new ScenarioDriver();
      driver.load(tradingScenario);
      const report = driver.run();

      expect(report.summary.success).toBe(true);
      expect(report.finalState.pnl).toBe(400);
    });

    test('nested state management', () => {
      const s = scenario('nested-state')
        .set({ 'level1.level2.level3.value': 'deep' })
        .set({ 'level1.another': 'shallow' })
        .expect({
          'level1.level2.level3.value': 'deep',
          'level1.another': 'shallow'
        })
        .build();

      const driver = new ScenarioDriver();
      driver.load(s);
      const report = driver.run();

      expect(report.summary.success).toBe(true);
    });
  });
});

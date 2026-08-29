'use strict';

/**
 * Control-Scenario - Phase 17.3
 *
 * Defines and drives predefined scenarios for deterministic testing.
 * Used for:
 * - Regression testing
 * - Strategy behavior verification
 * - Edge case testing
 * - Documentation of expected behavior
 *
 * CRITICAL:
 * - Scenarios are DETERMINISTIC - same input = same output
 * - No external dependencies (no network, no randomness)
 * - Full audit trail of every step
 */

/**
 * Scenario Definition.
 *
 * A scenario is a sequence of market states and expected behaviors.
 */
class Scenario {
  /**
   * Create a scenario.
   *
   * @param {Object} options - Scenario options
   * @param {string} options.id - Unique scenario ID
   * @param {string} options.name - Human-readable name
   * @param {string} [options.description] - Detailed description
   * @param {string} options.category - Category (e.g., 'entry', 'exit', 'risk')
   * @param {Array} options.steps - Scenario steps
   */
  constructor(options) {
    if (!options?.id) {
      throw new Error('Scenario requires an id');
    }
    if (!options?.steps || !Array.isArray(options.steps)) {
      throw new Error('Scenario requires steps array');
    }

    this.id = options.id;
    this.name = options.name || options.id;
    this.description = options.description || '';
    this.category = options.category || 'general';
    this.tags = options.tags || [];
    this.steps = options.steps.map((step, index) => ({
      index,
      ...step
    }));

    // Initial state for the scenario
    this.initialState = options.initialState || {};

    // Validation rules
    this._validate();
  }

  /**
   * Validate scenario structure.
   */
  _validate() {
    const errors = [];

    for (let i = 0; i < this.steps.length; i++) {
      const step = this.steps[i];

      if (!step.action) {
        errors.push(`Step ${i}: missing action`);
      }
    }

    if (errors.length > 0) {
      throw new Error(`Invalid scenario '${this.id}':\n${errors.join('\n')}`);
    }
  }

  /**
   * Get step by index.
   *
   * @param {number} index - Step index
   * @returns {Object|null} Step or null if out of bounds
   */
  getStep(index) {
    return this.steps[index] || null;
  }

  /**
   * Get total number of steps.
   *
   * @returns {number} Step count
   */
  getStepCount() {
    return this.steps.length;
  }

  /**
   * Create a serializable representation.
   *
   * @returns {Object} Scenario definition
   */
  toJSON() {
    return {
      id: this.id,
      name: this.name,
      description: this.description,
      category: this.category,
      tags: this.tags,
      initialState: this.initialState,
      steps: this.steps
    };
  }
}

/**
 * Scenario Step Types.
 */
const StepType = {
  // Market data steps
  BAR: 'bar',           // New bar data arrives
  TICK: 'tick',         // Tick update

  // Signal steps
  SIGNAL: 'signal',     // Strategy generates signal
  VETO: 'veto',         // Rule vetoes signal

  // Order/position steps
  FILL: 'fill',         // Order fill
  POSITION: 'position', // Position update

  // Time steps
  WAIT: 'wait',         // Wait for time to pass
  SESSION: 'session',   // Session state change

  // Assertion steps
  ASSERT: 'assert',     // Assert condition
  EXPECT: 'expect',     // Expect state

  // Control steps
  SET: 'set',           // Set state value
  TRIGGER: 'trigger'    // Trigger event
};

/**
 * Scenario Driver.
 *
 * Executes scenarios step by step, tracking state and results.
 */
class ScenarioDriver {
  /**
   * Create a scenario driver.
   *
   * @param {Object} options - Driver options
   * @param {Object} [options.handlers] - Step handlers by action type
   * @param {Function} [options.onStep] - Callback after each step
   * @param {Function} [options.onAssert] - Callback for assertions
   */
  constructor(options = {}) {
    this.handlers = options.handlers || {};
    this.onStep = options.onStep || null;
    this.onAssert = options.onAssert || null;

    // Current state
    this.state = {};
    this.stepIndex = 0;
    this.results = [];
    this.assertions = [];
    this.scenario = null;

    // Built-in handlers
    this._registerBuiltinHandlers();
  }

  /**
   * Register built-in handlers.
   */
  _registerBuiltinHandlers() {
    // SET: Set state value
    this.handlers[StepType.SET] = (step, state) => {
      for (const [key, value] of Object.entries(step.values || {})) {
        this._setNestedValue(state, key, value);
      }
      return { success: true, modified: Object.keys(step.values || {}) };
    };

    // ASSERT: Assert condition
    this.handlers[StepType.ASSERT] = (step, state) => {
      const results = [];

      for (const assertion of step.assertions || []) {
        const result = this._evaluateAssertion(assertion, state);
        results.push(result);

        if (this.onAssert) {
          this.onAssert(result);
        }
      }

      this.assertions.push(...results);

      const allPassed = results.every(r => r.passed);
      return {
        success: allPassed,
        assertions: results
      };
    };

    // EXPECT: Expect state value
    this.handlers[StepType.EXPECT] = (step, state) => {
      const results = [];

      for (const [path, expected] of Object.entries(step.values || {})) {
        const actual = this._getNestedValue(state, path);
        const passed = this._deepEqual(actual, expected);

        results.push({
          path,
          expected,
          actual,
          passed
        });
      }

      this.assertions.push(...results.map(r => ({
        type: 'expect',
        ...r
      })));

      const allPassed = results.every(r => r.passed);
      return {
        success: allPassed,
        expectations: results
      };
    };

    // WAIT: Advance time
    this.handlers[StepType.WAIT] = (step, state) => {
      const ms = step.ms || 0;
      state.timestamp = (state.timestamp || 0) + ms;
      return { success: true, newTimestamp: state.timestamp };
    };

    // BAR: Process bar data
    this.handlers[StepType.BAR] = (step, state) => {
      state.bar = step.bar;
      state.timestamp = step.bar?.timestamp || state.timestamp;
      return { success: true, bar: step.bar };
    };
  }

  /**
   * Register custom handler.
   *
   * @param {string} action - Action type
   * @param {Function} handler - Handler function (step, state) => result
   */
  registerHandler(action, handler) {
    this.handlers[action] = handler;
  }

  /**
   * Load a scenario for execution.
   *
   * @param {Scenario} scenario - Scenario to load
   */
  load(scenario) {
    this.scenario = scenario;
    this.state = { ...scenario.initialState };
    this.stepIndex = 0;
    this.results = [];
    this.assertions = [];
  }

  /**
   * Execute a single step.
   *
   * @returns {Object} Step result
   */
  step() {
    if (!this.scenario) {
      throw new Error('No scenario loaded');
    }

    if (this.stepIndex >= this.scenario.steps.length) {
      return { done: true };
    }

    const stepDef = this.scenario.steps[this.stepIndex];
    const handler = this.handlers[stepDef.action];

    let result;
    let error;

    if (!handler) {
      error = new Error(`No handler for action: ${stepDef.action}`);
      result = { success: false, error: error.message };
    } else {
      try {
        result = handler(stepDef, this.state);
      } catch (err) {
        error = err;
        result = { success: false, error: err.message };
      }
    }

    const stepResult = {
      stepIndex: this.stepIndex,
      step: stepDef,
      result,
      error,
      stateSnapshot: { ...this.state }
    };

    this.results.push(stepResult);

    if (this.onStep) {
      this.onStep(stepResult);
    }

    this.stepIndex++;

    return {
      done: false,
      ...stepResult
    };
  }

  /**
   * Run all remaining steps.
   *
   * @param {Object} [options] - Run options
   * @param {boolean} [options.stopOnFailure=false] - Stop on first failure
   * @returns {Object} Run result
   */
  run(options = {}) {
    const stopOnFailure = options.stopOnFailure ?? false;

    while (this.stepIndex < this.scenario.steps.length) {
      const result = this.step();

      if (result.error && stopOnFailure) {
        return this.getReport();
      }
    }

    return this.getReport();
  }

  /**
   * Get execution report.
   *
   * @returns {Object} Execution report
   */
  getReport() {
    const totalSteps = this.scenario?.steps.length || 0;
    const completedSteps = this.results.length;
    const failedSteps = this.results.filter(r => r.error || !r.result?.success).length;
    const passedAssertions = this.assertions.filter(a => a.passed).length;
    const failedAssertions = this.assertions.filter(a => !a.passed).length;

    return {
      scenario: this.scenario ? {
        id: this.scenario.id,
        name: this.scenario.name,
        category: this.scenario.category
      } : null,
      summary: {
        totalSteps,
        completedSteps,
        failedSteps,
        passedAssertions,
        failedAssertions,
        success: failedSteps === 0 && failedAssertions === 0
      },
      finalState: { ...this.state },
      results: this.results,
      assertions: this.assertions
    };
  }

  /**
   * Reset driver state.
   */
  reset() {
    this.state = {};
    this.stepIndex = 0;
    this.results = [];
    this.assertions = [];
    this.scenario = null;
  }

  /**
   * Set nested value in state.
   */
  _setNestedValue(obj, path, value) {
    const keys = path.split('.');
    let current = obj;

    for (let i = 0; i < keys.length - 1; i++) {
      if (!(keys[i] in current)) {
        current[keys[i]] = {};
      }
      current = current[keys[i]];
    }

    current[keys[keys.length - 1]] = value;
  }

  /**
   * Get nested value from state.
   */
  _getNestedValue(obj, path) {
    const keys = path.split('.');
    let current = obj;

    for (const key of keys) {
      if (current === null || current === undefined) {
        return undefined;
      }
      current = current[key];
    }

    return current;
  }

  /**
   * Evaluate an assertion.
   */
  _evaluateAssertion(assertion, state) {
    const { type, path, expected, operator } = assertion;

    const actual = this._getNestedValue(state, path);
    let passed = false;

    switch (operator || 'eq') {
      case 'eq':
        passed = this._deepEqual(actual, expected);
        break;
      case 'ne':
        passed = !this._deepEqual(actual, expected);
        break;
      case 'gt':
        passed = actual > expected;
        break;
      case 'gte':
        passed = actual >= expected;
        break;
      case 'lt':
        passed = actual < expected;
        break;
      case 'lte':
        passed = actual <= expected;
        break;
      case 'contains':
        passed = Array.isArray(actual) && actual.includes(expected);
        break;
      case 'exists':
        passed = actual !== undefined && actual !== null;
        break;
      case 'type':
        passed = typeof actual === expected;
        break;
      default:
        throw new Error(`Unknown operator: ${operator}`);
    }

    return {
      type: 'assertion',
      assertion,
      path,
      expected,
      actual,
      operator: operator || 'eq',
      passed
    };
  }

  /**
   * Deep equality check.
   */
  _deepEqual(a, b) {
    if (a === b) return true;
    if (a === null || b === null) return false;
    if (typeof a !== typeof b) return false;

    if (Array.isArray(a) && Array.isArray(b)) {
      if (a.length !== b.length) return false;
      return a.every((val, i) => this._deepEqual(val, b[i]));
    }

    if (typeof a === 'object') {
      const keysA = Object.keys(a);
      const keysB = Object.keys(b);
      if (keysA.length !== keysB.length) return false;
      return keysA.every(key => this._deepEqual(a[key], b[key]));
    }

    return false;
  }
}

/**
 * Scenario Builder - Fluent interface for building scenarios.
 */
class ScenarioBuilder {
  constructor(id) {
    this._id = id;
    this._name = id;
    this._description = '';
    this._category = 'general';
    this._tags = [];
    this._steps = [];
    this._initialState = {};
  }

  name(name) {
    this._name = name;
    return this;
  }

  description(desc) {
    this._description = desc;
    return this;
  }

  category(cat) {
    this._category = cat;
    return this;
  }

  tag(...tags) {
    this._tags.push(...tags);
    return this;
  }

  initialState(state) {
    this._initialState = state;
    return this;
  }

  // Step builders
  set(values) {
    this._steps.push({ action: StepType.SET, values });
    return this;
  }

  bar(bar) {
    this._steps.push({ action: StepType.BAR, bar });
    return this;
  }

  tick(tick) {
    this._steps.push({ action: StepType.TICK, tick });
    return this;
  }

  signal(signal) {
    this._steps.push({ action: StepType.SIGNAL, signal });
    return this;
  }

  veto(veto) {
    this._steps.push({ action: StepType.VETO, veto });
    return this;
  }

  fill(fill) {
    this._steps.push({ action: StepType.FILL, fill });
    return this;
  }

  position(position) {
    this._steps.push({ action: StepType.POSITION, position });
    return this;
  }

  wait(ms) {
    this._steps.push({ action: StepType.WAIT, ms });
    return this;
  }

  session(session) {
    this._steps.push({ action: StepType.SESSION, session });
    return this;
  }

  assert(...assertions) {
    this._steps.push({ action: StepType.ASSERT, assertions });
    return this;
  }

  expect(values) {
    this._steps.push({ action: StepType.EXPECT, values });
    return this;
  }

  trigger(event) {
    this._steps.push({ action: StepType.TRIGGER, event });
    return this;
  }

  custom(action, data) {
    this._steps.push({ action, ...data });
    return this;
  }

  build() {
    return new Scenario({
      id: this._id,
      name: this._name,
      description: this._description,
      category: this._category,
      tags: this._tags,
      steps: this._steps,
      initialState: this._initialState
    });
  }
}

/**
 * Create a new scenario builder.
 *
 * @param {string} id - Scenario ID
 * @returns {ScenarioBuilder} Builder instance
 */
function scenario(id) {
  return new ScenarioBuilder(id);
}

/**
 * Scenario Registry - Stores and retrieves scenarios.
 */
class ScenarioRegistry {
  constructor() {
    this._scenarios = new Map();
    this._categories = new Map();
  }

  /**
   * Register a scenario.
   *
   * @param {Scenario} scenario - Scenario to register
   */
  register(scenario) {
    this._scenarios.set(scenario.id, scenario);

    // Track by category
    if (!this._categories.has(scenario.category)) {
      this._categories.set(scenario.category, []);
    }
    this._categories.get(scenario.category).push(scenario.id);
  }

  /**
   * Get scenario by ID.
   *
   * @param {string} id - Scenario ID
   * @returns {Scenario|null}
   */
  get(id) {
    return this._scenarios.get(id) || null;
  }

  /**
   * Get all scenarios.
   *
   * @returns {Array<Scenario>}
   */
  getAll() {
    return Array.from(this._scenarios.values());
  }

  /**
   * Get scenarios by category.
   *
   * @param {string} category - Category name
   * @returns {Array<Scenario>}
   */
  getByCategory(category) {
    const ids = this._categories.get(category) || [];
    return ids.map(id => this._scenarios.get(id)).filter(Boolean);
  }

  /**
   * Get scenarios by tag.
   *
   * @param {string} tag - Tag to filter by
   * @returns {Array<Scenario>}
   */
  getByTag(tag) {
    return this.getAll().filter(s => s.tags.includes(tag));
  }

  /**
   * Get all categories.
   *
   * @returns {Array<string>}
   */
  getCategories() {
    return Array.from(this._categories.keys());
  }

  /**
   * Get scenario count.
   *
   * @returns {number}
   */
  count() {
    return this._scenarios.size;
  }

  /**
   * Clear all scenarios.
   */
  clear() {
    this._scenarios.clear();
    this._categories.clear();
  }
}

/**
 * Run multiple scenarios and collect results.
 *
 * @param {Array<Scenario>} scenarios - Scenarios to run
 * @param {Object} [options] - Run options
 * @param {Object} [options.handlers] - Custom handlers
 * @param {boolean} [options.stopOnFailure] - Stop scenario on first failure
 * @returns {Object} Aggregated results
 */
function runScenarios(scenarios, options = {}) {
  const driver = new ScenarioDriver({
    handlers: options.handlers
  });

  const results = [];
  let passed = 0;
  let failed = 0;

  for (const scenario of scenarios) {
    driver.load(scenario);
    const report = driver.run({ stopOnFailure: options.stopOnFailure });

    results.push(report);

    if (report.summary.success) {
      passed++;
    } else {
      failed++;
    }
  }

  return {
    summary: {
      total: scenarios.length,
      passed,
      failed,
      success: failed === 0
    },
    results
  };
}

module.exports = {
  // Core classes
  Scenario,
  ScenarioDriver,
  ScenarioBuilder,
  ScenarioRegistry,

  // Builder function
  scenario,

  // Runner
  runScenarios,

  // Constants
  StepType
};

'use strict';

/**
 * H2.4 (decided: not wired). pipeline/fill-barrier queues fills that arrive
 * while a strategy evaluates. In MIDAS that cannot happen: an evaluation is
 * one synchronous call (session runner -> pipeline.evaluate -> stages), and
 * IBKR events are delivered by the Node event loop only between such calls.
 * This test fails the day the evaluation path becomes asynchronous; then the
 * fill barrier must be wired (see docs/HOOKUP_PLAN_V2.md, H2 notes).
 */

const { it } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

it('signal pipeline evaluation is synchronous end to end', () => {
  const signalPipeline = require('../../src/pipeline/signal-pipeline');
  assert.notStrictEqual(signalPipeline.evaluate.constructor.name, 'AsyncFunction');

  const pipelineSrc = read('src/pipeline/signal-pipeline.js');
  const evaluateBody = pipelineSrc.slice(pipelineSrc.indexOf('function evaluate('), pipelineSrc.indexOf('function buildContext('));
  assert.ok(!/\bawait\b|\.then\(/.test(evaluateBody), 'pipeline.evaluate must not await');

  const factory = read('src/startup/pipeline-factory.js');
  assert.ok(/evaluate\(params\) \{\s*return signalPipeline\.evaluate\(params\);/.test(factory));

  const runner = read('src/trading/session-runner.js');
  assert.ok(/const result = this\.pipeline\.evaluate\(/.test(runner), 'session runner calls evaluate without await');
  assert.ok(!/await this\.pipeline\.evaluate/.test(runner));
});

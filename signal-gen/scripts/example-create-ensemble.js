/**
 * Example: Create Ensemble Deployment
 * 
 * This script demonstrates how to create an ensemble deployment.
 * 
 * Usage:
 *   node signal-gen/scripts/example-create-ensemble.js
 * 
 * This will create an ensemble deployment with strategies 1, 2, and 3 (if they exist).
 */

const { createEnsembleDeployment, listEnsembleDeployments } = require('./createEnsembleDeployment');
const pool = require('../../config/dbConfig');

async function main() {
  try {
    console.log('📊 Creating Ensemble Deployment Example\n');
    
    // Check available strategies
    const strategiesResult = await pool.query(
      'SELECT id, name FROM strategies WHERE active = true LIMIT 5'
    );
    
    if (strategiesResult.rows.length < 2) {
      console.log('❌ Need at least 2 active strategies to create ensemble deployment.');
      console.log(`Found ${strategiesResult.rows.length} active strategies.`);
      console.log('\nTo create test strategies, ensure strategies exist in the database.');
      process.exit(1);
    }
    
    const strategies = strategiesResult.rows;
    console.log(`✅ Found ${strategies.length} active strategies:`);
    strategies.forEach(s => {
      console.log(`   ID: ${s.id}, Name: ${s.name || 'N/A'}`);
    });
    
    // Use first 3 strategies (or all if less than 3)
    const strategyIds = strategies.slice(0, Math.min(3, strategies.length)).map(s => s.id);
    
    console.log(`\n📝 Creating ensemble deployment with strategies: ${strategyIds.join(', ')}`);
    console.log('   Symbol: ES');
    console.log('   Timeframe: 5min');
    console.log('   Voting Rule: MAJORITY\n');
    
    // Create ensemble deployment
    const deployment = await createEnsembleDeployment(
      'ES',
      '5min',
      strategyIds,
      'MAJORITY'
    );
    
    console.log('✅ Ensemble deployment created successfully!');
    console.log('\nDeployment Details:');
    console.log(JSON.stringify({
      id: deployment.id,
      symbol: deployment.symbol,
      timeframe: deployment.timeframe,
      active: deployment.active,
      parameters: typeof deployment.parameters === 'string'
        ? JSON.parse(deployment.parameters)
        : deployment.parameters
    }, null, 2));
    
    // List all ensemble deployments
    console.log('\n📋 All Ensemble Deployments:');
    const allEnsembles = await listEnsembleDeployments();
    if (allEnsembles.length === 0) {
      console.log('   (none)');
    } else {
      allEnsembles.forEach(ens => {
        const params = typeof ens.parameters === 'string'
          ? JSON.parse(ens.parameters)
          : ens.parameters;
        console.log(`   ID: ${ens.id}, Symbol: ${ens.symbol}, Strategies: ${params.strategyIds?.join(', ') || 'N/A'}`);
      });
    }
    
    await pool.end();
    console.log('\n✅ Example completed successfully!');
    
  } catch (error) {
    console.error('\n❌ Error:', error.message);
    console.error(error.stack);
    await pool.end();
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = { main };


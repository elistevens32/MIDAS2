const internalApiClient = require('../../../config/internalApiClient');

/**
 * Bull Queue Processor Recovery Action
 * 
 * This recovery action handles:
 * 1. Restarting the job processor if it's not running
 * 2. Recreating scheduled category jobs if they're missing
 * 3. Verifying recovery was successful
 */
async function recoverBullQueueProcessor(recoveryType = 'restart-processor') {
  try {
    console.log(`🔧 Starting Bull Queue Processor recovery: ${recoveryType}`);
    
    let recoveryResult = {
      success: false,
      message: '',
      actions: []
    };
    
    if (recoveryType === 'restart-processor') {
      recoveryResult = await restartJobProcessor();
    } else if (recoveryType === 'recreate-schedules') {
      recoveryResult = await recreateCategorySchedules();
    } else {
      // Try both recovery types
      console.log('🔧 Attempting comprehensive recovery...');
      const restartResult = await restartJobProcessor();
      const scheduleResult = await recreateCategorySchedules();
      
      recoveryResult = {
        success: restartResult.success && scheduleResult.success,
        message: `Comprehensive recovery: Restart=${restartResult.success}, Schedules=${scheduleResult.success}`,
        actions: [...restartResult.actions, ...scheduleResult.actions]
      };
    }
    
    // Verify recovery was successful
    if (recoveryResult.success) {
      console.log('✅ Verifying recovery success...');
      const verificationResult = await verifyRecoverySuccess();
      
      if (verificationResult.success) {
        console.log('✅ Bull Queue Processor recovery completed successfully');
        return {
          success: true,
          message: `Bull Queue Processor recovery successful: ${recoveryResult.message}`,
          data: {
            recoveryType,
            actions: recoveryResult.actions,
            verification: verificationResult
          }
        };
      } else {
        console.log('⚠️ Recovery completed but verification failed:', verificationResult.message);
        return {
          success: false,
          message: `Recovery completed but verification failed: ${verificationResult.message}`,
          data: {
            recoveryType,
            actions: recoveryResult.actions,
            verification: verificationResult
          }
        };
      }
    } else {
      console.log('❌ Bull Queue Processor recovery failed:', recoveryResult.message);
      return {
        success: false,
        message: `Bull Queue Processor recovery failed: ${recoveryResult.message}`,
        data: {
          recoveryType,
          actions: recoveryResult.actions
        }
      };
    }
    
  } catch (error) {
    console.error('❌ Bull Queue Processor recovery error:', error);
    return {
      success: false,
      message: `Bull Queue Processor recovery error: ${error.message}`,
      error: error.message
    };
  }
}

/**
 * Restart the job processor
 */
async function restartJobProcessor() {
  try {
    console.log('🔄 Restarting job processor...');
    
    // Call the main app's processor restart API using InternalApiClient
    const response = await internalApiClient.restartJobProcessor();
    
    if (response && response.success) {
      console.log('✅ Job processor restart initiated successfully');
      return {
        success: true,
        message: 'Job processor restart successful',
        actions: ['restart-processor']
      };
    } else {
      console.log('❌ Job processor restart failed:', response?.message || 'Unknown error');
      return {
        success: false,
        message: response?.message || 'Job processor restart failed',
        actions: []
      };
    }
  } catch (error) {
    console.error('❌ Error restarting job processor:', error);
    return {
      success: false,
      message: `Error restarting job processor: ${error.message}`,
      actions: []
    };
  }
}

/**
 * Recreate category schedules
 */
async function recreateCategorySchedules() {
  try {
    console.log('📋 Recreating category schedules...');
    
    // Call the main app's schedule recreation API using InternalApiClient
    const response = await internalApiClient.recreateCategorySchedules();
    
    if (response && response.success) {
      console.log('✅ Category schedules recreated successfully');
      return {
        success: true,
        message: 'Category schedules recreation successful',
        actions: ['recreate-schedules']
      };
    } else {
      console.log('❌ Category schedules recreation failed:', response?.message || 'Unknown error');
      return {
        success: false,
        message: response?.message || 'Category schedules recreation failed',
        actions: []
      };
    }
  } catch (error) {
    console.error('❌ Error recreating category schedules:', error);
    return {
      success: false,
      message: `Error recreating category schedules: ${error.message}`,
      actions: []
    };
  }
}

/**
 * Verify that recovery was successful
 */
async function verifyRecoverySuccess() {
  try {
    console.log('🔍 Verifying recovery success...');
    
    // Wait a moment for recovery to complete
    await new Promise(resolve => setTimeout(resolve, 3000));
    
    // Check processor health
    const healthData = await internalApiClient.getComprehensiveHealth();
    
    if (healthData && healthData.success && healthData.data) {
      const processors = healthData.data.services?.processors;
      
      if (processors && processors.status === 'healthy') {
        // Check scheduled jobs
        const queueResponse = await internalApiClient.getQueueStatus();
        
        if (queueResponse && queueResponse.success && queueResponse.data) {
          const scheduledJobs = queueResponse.data.scheduledScriptsQueue?.repeatableJobs || [];
          const categoryJobs = scheduledJobs.filter(job => job.name === 'category-execution');
          
          if (categoryJobs.length > 0) {
            console.log(`✅ Recovery verification successful: ${categoryJobs.length} category jobs scheduled`);
            return {
              success: true,
              message: `Recovery verified: ${categoryJobs.length} category jobs scheduled`,
              data: {
                processorsHealthy: true,
                scheduledJobsCount: categoryJobs.length,
                jobs: categoryJobs.map(job => ({
                  id: job.id,
                  cron: job.cron,
                  next: job.next
                }))
              }
            };
          } else {
            return {
              success: false,
              message: 'Processors healthy but no category jobs scheduled',
              data: {
                processorsHealthy: true,
                scheduledJobsCount: 0
              }
            };
          }
        } else {
          return {
            success: false,
            message: 'Could not verify scheduled jobs after recovery',
            data: {
              processorsHealthy: true,
              scheduledJobsCount: 0
            }
          };
        }
      } else {
        return {
          success: false,
          message: 'Processors still unhealthy after recovery',
          data: {
            processorsHealthy: false,
            scheduledJobsCount: 0
          }
        };
      }
    } else {
      return {
        success: false,
        message: 'Could not verify processor health after recovery',
        data: {
          processorsHealthy: false,
          scheduledJobsCount: 0
        }
      };
    }
  } catch (error) {
    console.error('❌ Error verifying recovery:', error);
    return {
      success: false,
      message: `Error verifying recovery: ${error.message}`,
      data: {
        processorsHealthy: false,
        scheduledJobsCount: 0,
        error: error.message
      }
    };
  }
}

module.exports = recoverBullQueueProcessor;

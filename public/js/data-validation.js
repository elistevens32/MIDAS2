/**
 * Data Validation Dashboard JavaScript
 * Phase 3.0: Page Structure and Summary Metrics
 */

// Track validation statuses for summary
const validationStatuses = {
    total: 0,
    passing: 0,
    warnings: 0,
    failures: 0
};

/**
 * Update summary metrics based on individual card statuses
 * Aggregates statuses from all loaded cards dynamically
 */
function updateSummaryMetrics() {
    // Count cards by status (will be called by individual card loaders)
    const cards = document.querySelectorAll('[data-validation-card]');
    let total = 0, passing = 0, warnings = 0, failures = 0;
    
    cards.forEach(card => {
        const status = card.getAttribute('data-validation-status');
        if (status) {
            total++;
            // Aggregate based on status attributes or CSS classes (success/warning/danger)
            if (status === 'pass' || card.classList.contains('border-success')) passing++;
            else if (status === 'warning' || card.classList.contains('border-warning')) warnings++;
            else if (status === 'fail' || card.classList.contains('border-danger')) failures++;
        }
    });
    
    validationStatuses.total = total;
    validationStatuses.passing = passing;
    validationStatuses.warnings = warnings;
    validationStatuses.failures = failures;
    
    // Update summary cards
    const totalElement = document.getElementById('summary-total-validations');
    const passingElement = document.getElementById('summary-passing-count');
    const warningElement = document.getElementById('summary-warning-count');
    const failureElement = document.getElementById('summary-failure-count');
    
    if (totalElement) totalElement.textContent = total;
    if (passingElement) passingElement.textContent = passing;
    if (warningElement) warningElement.textContent = warnings;
    if (failureElement) failureElement.textContent = failures;
}

/**
 * Update last updated timestamp
 */
function updateLastUpdatedTimestamp() {
    const now = new Date();
    const timeString = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    }).format(now);
    const lastUpdatedElement = document.getElementById('last-updated-time');
    if (lastUpdatedElement) {
        lastUpdatedElement.textContent = `${timeString} ET`;
    }
}

/**
 * Load system metrics (memory and database size)
 */
async function loadSystemMetrics() {
    try {
        const response = await fetch('/api/data-validation/system-metrics');
        
        if (!response.ok) {
            throw new Error(`HTTP error! status: ${response.status}`);
        }
        
        const data = await response.json();
        
        if (data.success) {
            const memoryElement = document.getElementById('system-memory-usage');
            const dbElement = document.getElementById('system-database-size');
            
            if (memoryElement) {
                memoryElement.innerHTML = `
                    <strong>Memory:</strong> ${data.memory.used} / ${data.memory.total} (${data.memory.percentage}%)
                `;
            }
            
            if (dbElement) {
                dbElement.innerHTML = `
                    <strong>Database:</strong> ${data.database.current} / ${data.database.max} (${data.database.percentage}%)
                `;
            }
        } else {
            console.error('System metrics API returned error:', data.error);
            const memoryElement = document.getElementById('system-memory-usage');
            const dbElement = document.getElementById('system-database-size');
            
            if (memoryElement) {
                memoryElement.innerHTML = `<span class="text-danger">Error: ${data.error || 'Unknown error'}</span>`;
            }
            if (dbElement) {
                dbElement.innerHTML = `<span class="text-danger">Error: ${data.error || 'Unknown error'}</span>`;
            }
        }
    } catch (error) {
        console.error('Error loading system metrics:', error);
        const memoryElement = document.getElementById('system-memory-usage');
        const dbElement = document.getElementById('system-database-size');
        
        const errorMsg = error.message || 'Failed to load system metrics';
        if (memoryElement) {
            memoryElement.innerHTML = `<span class="text-danger">Error: ${errorMsg}</span>`;
        }
        if (dbElement) {
            dbElement.innerHTML = `<span class="text-danger">Error: ${errorMsg}</span>`;
        }
    }
}

/**
 * Refresh all validation cards
 */
async function refreshAllValidations() {
    console.log('Refreshing all validations...');
    const refreshBtn = document.getElementById('refresh-all-validations');
    if (refreshBtn) {
        refreshBtn.disabled = true;
        refreshBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Refreshing...';
    }
    
    // Phase 3.1: Refresh massive daily summary validation
    if (typeof loadMassiveSummaryValidation === 'function') {
        await loadMassiveSummaryValidation();
    }
    if (typeof loadMassiveDailyValidation === 'function') {
        await loadMassiveDailyValidation();
    }
    
    // Refresh system metrics
    if (typeof loadSystemMetrics === 'function') {
        await loadSystemMetrics();
    }
    
    // Phase 3.2: Refresh critical data table validations
    if (typeof loadMin20PolygonValidation === 'function') {
        await loadMin20PolygonValidation();
    }
    if (typeof loadStockDataValidation === 'function') {
        await loadStockDataValidation();
    }
    if (typeof loadOptionOhlcValidation === 'function') {
        await loadOptionOhlcValidation();
    }
    if (typeof loadOptionCycleDatesValidation === 'function') {
        await loadOptionCycleDatesValidation();
    }
    
    // Phase 3.3: Refresh calculated/metrics data table validations
    if (typeof loadStockQualityScoresValidation === 'function') {
        await loadStockQualityScoresValidation();
    }
    if (typeof loadStockPriceLevelScoresValidation === 'function') {
        await loadStockPriceLevelScoresValidation();
    }
    if (typeof loadStockPriceBucketsValidation === 'function') {
        await loadStockPriceBucketsValidation();
    }
    if (typeof loadStockPatternsValidation === 'function') {
        await loadStockPatternsValidation();
    }
    
    updateSummaryMetrics();
    updateLastUpdatedTimestamp();
    
    if (refreshBtn) {
        refreshBtn.disabled = false;
        refreshBtn.innerHTML = '<i class="fas fa-sync-alt"></i> Refresh All';
    }
}

/**
 * Dismiss global error banner (manual or auto)
 */
function dismissGlobalError() {
    const errorBanner = document.getElementById('global-validation-error');
    if (errorBanner) {
        errorBanner.classList.add('d-none');
    }
}

/**
 * Show global error banner (auto-dismisses after 10 seconds)
 */
function showGlobalError(message) {
    const errorBanner = document.getElementById('global-validation-error');
    if (errorBanner) {
        const errorText = errorBanner.querySelector('i');
        if (errorText && errorText.nextSibling) {
            errorText.nextSibling.textContent = ' ' + (message || 'Error loading validations. Please try refreshing.');
        }
        errorBanner.classList.remove('d-none');
        
        // Auto-dismiss after 10 seconds
        setTimeout(() => {
            dismissGlobalError();
        }, 10000);
    }
}

/**
 * Load Polygon Daily Validation data
 * Phase 3.1: Polygon Daily Data Validation Card
 */
async function loadPolygonDailyValidation() {
    return loadMassiveSummaryValidation();
}

/**
 * Load Min20 Polygon Validation data
 * Phase 3.2: 20-Min Interval Data Validation Card
 */
async function loadMin20PolygonValidation() {
    try {
        const response = await fetch('/api/data-validation/min20-polygon');
        const result = await response.json();
        
        const cardElement = document.getElementById('min20-polygon-validation-card');
        const statusElement = document.getElementById('min20-polygon-status');
        const errorElement = document.getElementById('min20-polygon-error');
        const errorTextElement = document.getElementById('min20-polygon-error-text');
        const metricsElement = document.getElementById('min20-polygon-metrics');
        
        if (!result.success) {
            if (errorElement) {
                errorElement.classList.remove('d-none');
                if (errorTextElement) {
                    errorTextElement.textContent = result.error || 'Error loading data';
                }
            }
            if (metricsElement) {
                metricsElement.style.display = 'none';
            }
            if (statusElement) {
                statusElement.textContent = 'Error';
                statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'fail');
                cardElement.querySelector('.card').classList.remove('border-left-info');
                cardElement.querySelector('.card').classList.add('border-left-danger');
            }
            updateSummaryMetrics();
            return;
        }
        
        const data = result.data;
        
        // Hide error and show metrics
        if (errorElement) errorElement.classList.add('d-none');
        if (metricsElement) metricsElement.style.display = 'block';
        
        // Update status and card border based on validation status
        let statusText = 'Passing';
        let statusClass = 'text-success';
        let borderClass = 'border-left-success';
        
        if (data.validationStatus === 'warning') {
            statusText = 'Warning';
            statusClass = 'text-warning';
            borderClass = 'border-left-warning';
            if (cardElement) cardElement.setAttribute('data-validation-status', 'warning');
        } else if (data.validationStatus === 'failure' || data.validationStatus === 'fail') {
            statusText = 'Failure';
            statusClass = 'text-danger';
            borderClass = 'border-left-danger';
            if (cardElement) cardElement.setAttribute('data-validation-status', 'fail');
        } else if (data.validationStatus === 'no-data') {
            statusText = 'No Data';
            statusClass = 'text-muted';
            borderClass = 'border-left-info';
            if (cardElement) cardElement.setAttribute('data-validation-status', 'no-data');
        } else {
            if (cardElement) cardElement.setAttribute('data-validation-status', 'pass');
        }
        
        if (statusElement) {
            statusElement.textContent = statusText;
            statusElement.className = `h6 mb-0 font-weight-bold ${statusClass}`;
        }
        
        if (cardElement) {
            const card = cardElement.querySelector('.card');
            card.classList.remove('border-left-info', 'border-left-success', 'border-left-warning', 'border-left-danger');
            card.classList.add(borderClass);
        }
        
        // Update metrics
        const mostRecentDateElement = document.getElementById('min20-most-recent-date');
        if (mostRecentDateElement) {
            mostRecentDateElement.textContent = data.lastCollectionDateFormatted || 'N/A';
        }
        
        const daysSinceElement = document.getElementById('min20-days-since');
        if (daysSinceElement) {
            daysSinceElement.textContent = data.daysSinceFormatted || 'N/A';
            daysSinceElement.className = 'font-weight-bold ' + 
                (data.freshnessStatus === 'fresh' ? 'text-success' : 
                 data.freshnessStatus === 'critical' ? 'text-danger' : 'text-warning');
        }
        
        const highPriorityCountElement = document.getElementById('min20-high-priority-count');
        if (highPriorityCountElement) {
            highPriorityCountElement.textContent = `${data.correctlyIngestedCount || 0} / ${data.highPriorityTotal || 0}`;
        }
        
        // Coverage percentage and bar chart
        const coverageElement = document.getElementById('min20-coverage-percentage');
        const coverageBarChart = document.getElementById('min20-coverage-bar-chart');
        const coverageBar = document.getElementById('min20-coverage-bar');
        const coverageBarText = document.getElementById('min20-coverage-bar-text');
        const ingestedCountElement = document.getElementById('min20-ingested-count');
        const totalCountElement = document.getElementById('min20-total-count');
        
        if (data.highPriorityCoverage !== null) {
            const coveragePercent = data.highPriorityCoverage;
            if (coverageElement) {
                coverageElement.textContent = `${coveragePercent.toFixed(1)}%`;
                coverageElement.className = 'font-weight-bold ' + 
                    (coveragePercent >= 95 ? 'text-success' : 
                     coveragePercent >= 80 ? 'text-warning' : 'text-danger');
            }
            if (coverageBarChart) coverageBarChart.style.display = 'block';
            if (coverageBar) {
                coverageBar.style.width = `${coveragePercent}%`;
                coverageBar.className = 'progress-bar ' + 
                    (coveragePercent >= 95 ? 'bg-success' : 
                     coveragePercent >= 80 ? 'bg-warning' : 'bg-danger');
                coverageBar.setAttribute('aria-valuenow', coveragePercent);
            }
            if (coverageBarText) {
                coverageBarText.textContent = `${coveragePercent.toFixed(1)}%`;
            }
            if (ingestedCountElement) {
                ingestedCountElement.textContent = data.correctlyIngestedCount || '0';
            }
            if (totalCountElement) {
                totalCountElement.textContent = data.highPriorityTotal || '0';
            }
        } else {
            if (coverageElement) coverageElement.textContent = 'N/A';
            if (coverageBarChart) coverageBarChart.style.display = 'none';
        }
        
        // Avg records per day
        const avgRecordsElement = document.getElementById('min20-avg-records');
        if (avgRecordsElement) {
            avgRecordsElement.textContent = data.avgRecordsPerDay ? data.avgRecordsPerDay.toFixed(1) : '0';
        }
        
        // Invalid values
        const invalidElement = document.getElementById('min20-invalid-count');
        if (invalidElement) {
            invalidElement.textContent = data.invalidValueCount || '0';
            invalidElement.className = 'font-weight-bold ' + 
                (data.invalidValueCount === 0 ? 'text-success' : 
                 data.invalidValueCount < 5 ? 'text-warning' : 'text-danger');
        }
        
        // Duplicate rows
        const duplicateElement = document.getElementById('min20-duplicate-count');
        if (duplicateElement) {
            duplicateElement.textContent = data.duplicateRowCount || '0';
            duplicateElement.className = 'font-weight-bold ' + 
                (data.duplicateRowCount === 0 ? 'text-success' : 'text-warning');
        }
        
        updateSummaryMetrics();
        
    } catch (error) {
        console.error('Error loading min20 polygon validation:', error);
        const statusElement = document.getElementById('min20-polygon-status');
        const errorElement = document.getElementById('min20-polygon-error');
        const errorTextElement = document.getElementById('min20-polygon-error-text');
        const cardElement = document.getElementById('min20-polygon-validation-card');
        
        if (statusElement) {
            statusElement.textContent = 'Error';
            statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
        }
        if (errorElement) {
            errorElement.classList.remove('d-none');
            if (errorTextElement) {
                errorTextElement.textContent = error.message || 'Error loading data';
            }
        }
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', 'fail');
            updateSummaryMetrics();
        }
    }
}

/**
 * Load Stock Data Validation
 * Phase 3.2: Stock Data Validation Card
 */
async function loadStockDataValidation() {
    try {
        const response = await fetch('/api/data-validation/stock-data');
        const result = await response.json();
        
        const cardElement = document.getElementById('stock-data-validation-card');
        const statusElement = document.getElementById('stock-data-status');
        const errorElement = document.getElementById('stock-data-error');
        const errorTextElement = document.getElementById('stock-data-error-text');
        const metricsElement = document.getElementById('stock-data-metrics');
        
        if (!result.success) {
            if (errorElement) {
                errorElement.classList.remove('d-none');
                if (errorTextElement) {
                    errorTextElement.textContent = result.error || 'Error loading data';
                }
            }
            if (metricsElement) {
                metricsElement.style.display = 'none';
            }
            if (statusElement) {
                statusElement.textContent = 'Error';
                statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'fail');
                cardElement.querySelector('.card').classList.remove('border-left-success');
                cardElement.querySelector('.card').classList.add('border-left-danger');
            }
            updateSummaryMetrics();
            return;
        }
        
        const data = result.data;
        
        // Hide error and show metrics
        if (errorElement) errorElement.classList.add('d-none');
        if (metricsElement) metricsElement.style.display = 'block';
        
        // Update status and card border based on validation status
        let statusText = 'Passing';
        let statusClass = 'text-success';
        let borderClass = 'border-left-success';
        
        if (data.validationStatus === 'warning') {
            statusText = 'Warning';
            statusClass = 'text-warning';
            borderClass = 'border-left-warning';
            if (cardElement) cardElement.setAttribute('data-validation-status', 'warning');
        } else if (data.validationStatus === 'failure' || data.validationStatus === 'fail') {
            statusText = 'Failure';
            statusClass = 'text-danger';
            borderClass = 'border-left-danger';
            if (cardElement) cardElement.setAttribute('data-validation-status', 'fail');
        } else if (data.validationStatus === 'no-data') {
            statusText = 'No Data';
            statusClass = 'text-muted';
            borderClass = 'border-left-success';
            if (cardElement) cardElement.setAttribute('data-validation-status', 'no-data');
        } else {
            if (cardElement) cardElement.setAttribute('data-validation-status', 'pass');
        }
        
        if (statusElement) {
            statusElement.textContent = statusText;
            statusElement.className = `h6 mb-0 font-weight-bold ${statusClass}`;
        }
        
        if (cardElement) {
            const card = cardElement.querySelector('.card');
            card.classList.remove('border-left-success', 'border-left-warning', 'border-left-danger');
            card.classList.add(borderClass);
        }
        
        // Update metrics
        const totalCountElement = document.getElementById('stock-total-count');
        if (totalCountElement) {
            totalCountElement.textContent = data.totalCount || '0';
        }
        
        const highPriorityCountElement = document.getElementById('stock-high-priority-count');
        if (highPriorityCountElement) {
            highPriorityCountElement.textContent = data.highPriorityTotal || '0';
        }
        
        // Missing fields with color coding
        const missingFieldsElement = document.getElementById('stock-missing-fields');
        if (missingFieldsElement) {
            missingFieldsElement.textContent = data.missingFieldsCount || '0';
            missingFieldsElement.className = 'font-weight-bold ' + 
                (data.missingFieldsCount === 0 ? 'text-success' : 
                 data.missingFieldsCount < 5 ? 'text-warning' : 'text-danger');
        }
        
        // Duplicate tickers
        const duplicateTickersElement = document.getElementById('stock-duplicate-tickers');
        if (duplicateTickersElement) {
            duplicateTickersElement.textContent = data.duplicateTickersCount || '0';
            duplicateTickersElement.className = 'font-weight-bold ' + 
                (data.duplicateTickersCount === 0 ? 'text-success' : 'text-warning');
        }
        
        // Stale daily dates
        const staleDailyElement = document.getElementById('stock-stale-daily');
        if (staleDailyElement) {
            staleDailyElement.textContent = data.staleDailyCount || '0';
            staleDailyElement.className = 'font-weight-bold ' + 
                (data.staleDailyCount === 0 ? 'text-success' : 
                 data.staleDailyCount < 5 ? 'text-warning' : 'text-danger');
        }
        
        // Stale min20 dates
        const staleMin20Element = document.getElementById('stock-stale-min20');
        if (staleMin20Element) {
            staleMin20Element.textContent = data.staleMin20Count || '0';
            staleMin20Element.className = 'font-weight-bold ' + 
                (data.staleMin20Count === 0 ? 'text-success' : 
                 data.staleMin20Count < 5 ? 'text-warning' : 'text-danger');
        }
        
        // Invalid ranks
        const invalidRanksElement = document.getElementById('stock-invalid-ranks');
        if (invalidRanksElement) {
            invalidRanksElement.textContent = data.invalidRanksCount || '0';
            invalidRanksElement.className = 'font-weight-bold ' + 
                (data.invalidRanksCount === 0 ? 'text-success' : 'text-warning');
        }
        
        updateSummaryMetrics();
        
    } catch (error) {
        console.error('Error loading stock data validation:', error);
        const statusElement = document.getElementById('stock-data-status');
        const errorElement = document.getElementById('stock-data-error');
        const errorTextElement = document.getElementById('stock-data-error-text');
        const cardElement = document.getElementById('stock-data-validation-card');
        
        if (statusElement) {
            statusElement.textContent = 'Error';
            statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
        }
        if (errorElement) {
            errorElement.classList.remove('d-none');
            if (errorTextElement) {
                errorTextElement.textContent = error.message || 'Error loading data';
            }
        }
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', 'fail');
            updateSummaryMetrics();
        }
    }
}

/**
 * Load Option OHLC Validation data
 * Phase 3.2: Option OHLC Data Validation Card
 */
async function loadOptionOhlcValidation() {
    try {
        const response = await fetch('/api/data-validation/option-ohlc');
        const result = await response.json();
        
        const cardElement = document.getElementById('option-ohlc-validation-card');
        const statusElement = document.getElementById('option-ohlc-status');
        const errorElement = document.getElementById('option-ohlc-error');
        const errorTextElement = document.getElementById('option-ohlc-error-text');
        const metricsElement = document.getElementById('option-ohlc-metrics');
        
        if (!result.success) {
            if (errorElement) {
                errorElement.classList.remove('d-none');
                if (errorTextElement) {
                    errorTextElement.textContent = result.error || 'Error loading data';
                }
            }
            if (metricsElement) {
                metricsElement.style.display = 'none';
            }
            if (statusElement) {
                statusElement.textContent = 'Error';
                statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'fail');
                cardElement.querySelector('.card').classList.remove('border-left-warning');
                cardElement.querySelector('.card').classList.add('border-left-danger');
            }
            updateSummaryMetrics();
            return;
        }
        
        const data = result.data;
        
        // Hide error and show metrics
        if (errorElement) errorElement.classList.add('d-none');
        if (metricsElement) metricsElement.style.display = 'block';
        
        // Update status and card border based on validation status
        let statusText = 'Passing';
        let statusClass = 'text-success';
        let borderClass = 'border-left-success';
        
        if (data.validationStatus === 'warning') {
            statusText = 'Warning';
            statusClass = 'text-warning';
            borderClass = 'border-left-warning';
            if (cardElement) cardElement.setAttribute('data-validation-status', 'warning');
        } else if (data.validationStatus === 'failure' || data.validationStatus === 'fail') {
            statusText = 'Failure';
            statusClass = 'text-danger';
            borderClass = 'border-left-danger';
            if (cardElement) cardElement.setAttribute('data-validation-status', 'fail');
        } else if (data.validationStatus === 'no-data') {
            statusText = 'No Data';
            statusClass = 'text-muted';
            borderClass = 'border-left-warning';
            if (cardElement) cardElement.setAttribute('data-validation-status', 'no-data');
        } else {
            if (cardElement) cardElement.setAttribute('data-validation-status', 'pass');
        }
        
        if (statusElement) {
            statusElement.textContent = statusText;
            statusElement.className = `h6 mb-0 font-weight-bold ${statusClass}`;
        }
        
        if (cardElement) {
            const card = cardElement.querySelector('.card');
            card.classList.remove('border-left-warning', 'border-left-success', 'border-left-danger');
            card.classList.add(borderClass);
        }
        
        // Update metrics
        const mostRecentDateElement = document.getElementById('option-ohlc-most-recent-date');
        if (mostRecentDateElement) {
            mostRecentDateElement.textContent = data.lastCollectionDateFormatted || 'N/A';
        }
        
        const daysSinceElement = document.getElementById('option-ohlc-days-since');
        if (daysSinceElement) {
            daysSinceElement.textContent = data.daysSinceFormatted || 'N/A';
            daysSinceElement.className = 'font-weight-bold ' + 
                (data.freshnessStatus === 'fresh' ? 'text-success' : 
                 data.freshnessStatus === 'critical' ? 'text-danger' : 'text-warning');
        }
        
        const highPriorityCountElement = document.getElementById('option-ohlc-high-priority-count');
        if (highPriorityCountElement) {
            highPriorityCountElement.textContent = `${data.correctlyIngestedCount || 0} / ${data.highPriorityTotal || 0}`;
        }
        
        // Coverage percentage and bar chart
        const coverageElement = document.getElementById('option-ohlc-coverage-percentage');
        const coverageBarChart = document.getElementById('option-ohlc-coverage-bar-chart');
        const coverageBar = document.getElementById('option-ohlc-coverage-bar');
        const coverageBarText = document.getElementById('option-ohlc-coverage-bar-text');
        const ingestedCountElement = document.getElementById('option-ohlc-ingested-count');
        const totalCountElement = document.getElementById('option-ohlc-total-count');
        
        if (data.highPriorityCoverage !== null) {
            const coveragePercent = data.highPriorityCoverage;
            if (coverageElement) {
                coverageElement.textContent = `${coveragePercent.toFixed(1)}%`;
                coverageElement.className = 'font-weight-bold ' + 
                    (coveragePercent >= 95 ? 'text-success' : 
                     coveragePercent >= 80 ? 'text-warning' : 'text-danger');
            }
            if (coverageBarChart) coverageBarChart.style.display = 'block';
            if (coverageBar) {
                coverageBar.style.width = `${coveragePercent}%`;
                coverageBar.className = 'progress-bar ' + 
                    (coveragePercent >= 95 ? 'bg-success' : 
                     coveragePercent >= 80 ? 'bg-warning' : 'bg-danger');
                coverageBar.setAttribute('aria-valuenow', coveragePercent);
            }
            if (coverageBarText) {
                coverageBarText.textContent = `${coveragePercent.toFixed(1)}%`;
            }
            if (ingestedCountElement) {
                ingestedCountElement.textContent = data.correctlyIngestedCount || '0';
            }
            if (totalCountElement) {
                totalCountElement.textContent = data.highPriorityTotal || '0';
            }
        } else {
            if (coverageElement) coverageElement.textContent = 'N/A';
            if (coverageBarChart) coverageBarChart.style.display = 'none';
        }
        
        // Invalid values
        const invalidElement = document.getElementById('option-ohlc-invalid-count');
        if (invalidElement) {
            invalidElement.textContent = data.invalidValueCount || '0';
            invalidElement.className = 'font-weight-bold ' + 
                (data.invalidValueCount === 0 ? 'text-success' : 
                 data.invalidValueCount < 5 ? 'text-warning' : 'text-danger');
        }
        
        // Duplicate rows
        const duplicateElement = document.getElementById('option-ohlc-duplicate-count');
        if (duplicateElement) {
            duplicateElement.textContent = data.duplicateRowCount || '0';
            duplicateElement.className = 'font-weight-bold ' + 
                (data.duplicateRowCount === 0 ? 'text-success' : 'text-warning');
        }
        
        // Orphaned records
        const orphanedElement = document.getElementById('option-ohlc-orphaned-count');
        if (orphanedElement) {
            orphanedElement.textContent = data.orphanedRecordsCount || '0';
            orphanedElement.className = 'font-weight-bold ' + 
                (data.orphanedRecordsCount === 0 ? 'text-success' : 'text-warning');
        }
        
        updateSummaryMetrics();
        
    } catch (error) {
        console.error('Error loading option ohlc validation:', error);
        const statusElement = document.getElementById('option-ohlc-status');
        const errorElement = document.getElementById('option-ohlc-error');
        const errorTextElement = document.getElementById('option-ohlc-error-text');
        const cardElement = document.getElementById('option-ohlc-validation-card');
        
        if (statusElement) {
            statusElement.textContent = 'Error';
            statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
        }
        if (errorElement) {
            errorElement.classList.remove('d-none');
            if (errorTextElement) {
                errorTextElement.textContent = error.message || 'Error loading data';
            }
        }
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', 'fail');
            updateSummaryMetrics();
        }
    }
}

/**
 * Load Option Cycle Dates Validation data
 * Phase 3.2: Option Cycle Dates Validation Card
 */
async function loadOptionCycleDatesValidation() {
    try {
        const response = await fetch('/api/data-validation/option-cycle-dates');
        const result = await response.json();
        
        const cardElement = document.getElementById('option-cycle-dates-validation-card');
        const statusElement = document.getElementById('option-cycle-dates-status');
        const errorElement = document.getElementById('option-cycle-dates-error');
        const errorTextElement = document.getElementById('option-cycle-dates-error-text');
        const metricsElement = document.getElementById('option-cycle-dates-metrics');
        
        if (!result.success) {
            if (errorElement) {
                errorElement.classList.remove('d-none');
                if (errorTextElement) {
                    errorTextElement.textContent = result.error || 'Error loading data';
                }
            }
            if (metricsElement) {
                metricsElement.style.display = 'none';
            }
            if (statusElement) {
                statusElement.textContent = 'Error';
                statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'fail');
                cardElement.querySelector('.card').classList.remove('border-left-danger');
                cardElement.querySelector('.card').classList.add('border-left-danger');
            }
            updateSummaryMetrics();
            return;
        }
        
        const data = result.data;
        
        // Hide error and show metrics
        if (errorElement) errorElement.classList.add('d-none');
        if (metricsElement) metricsElement.style.display = 'block';
        
        // Update status and card border based on validation status
        let statusText = 'Passing';
        let statusClass = 'text-success';
        let borderClass = 'border-left-success';
        
        if (data.validationStatus === 'warning') {
            statusText = 'Warning';
            statusClass = 'text-warning';
            borderClass = 'border-left-warning';
            if (cardElement) cardElement.setAttribute('data-validation-status', 'warning');
        } else if (data.validationStatus === 'failure' || data.validationStatus === 'fail') {
            statusText = 'Failure';
            statusClass = 'text-danger';
            borderClass = 'border-left-danger';
            if (cardElement) cardElement.setAttribute('data-validation-status', 'fail');
        } else if (data.validationStatus === 'no-data') {
            statusText = 'No Data';
            statusClass = 'text-muted';
            borderClass = 'border-left-danger';
            if (cardElement) cardElement.setAttribute('data-validation-status', 'no-data');
        } else {
            if (cardElement) cardElement.setAttribute('data-validation-status', 'pass');
        }
        
        if (statusElement) {
            statusElement.textContent = statusText;
            statusElement.className = `h6 mb-0 font-weight-bold ${statusClass}`;
        }
        
        if (cardElement) {
            const card = cardElement.querySelector('.card');
            card.classList.remove('border-left-danger', 'border-left-success', 'border-left-warning');
            card.classList.add(borderClass);
        }
        
        // Update metrics
        const mostRecentExpirationElement = document.getElementById('option-cycle-most-recent-expiration');
        if (mostRecentExpirationElement) {
            mostRecentExpirationElement.textContent = data.lastExpirationDateFormatted || 'N/A';
        }
        
        const daysSinceElement = document.getElementById('option-cycle-days-since');
        if (daysSinceElement) {
            daysSinceElement.textContent = data.daysSinceFormatted || 'N/A';
        }
        
        const upcomingCountElement = document.getElementById('option-cycle-upcoming-count');
        if (upcomingCountElement) {
            upcomingCountElement.textContent = data.upcomingExpirationsCount || '0';
            upcomingCountElement.className = 'font-weight-bold ' + 
                (data.upcomingExpirationsCount >= 2 ? 'text-success' : 
                 data.upcomingExpirationsCount >= 1 ? 'text-warning' : 'text-danger');
        }
        
        // Missing expirations
        const missingCountElement = document.getElementById('option-cycle-missing-count');
        if (missingCountElement) {
            missingCountElement.textContent = data.missingCount || '0';
            missingCountElement.className = 'font-weight-bold ' + 
                (data.missingCount === 0 ? 'text-success' : 
                 data.missingCount < 3 ? 'text-warning' : 'text-danger');
        }
        
        // Duplicate dates
        const duplicateCountElement = document.getElementById('option-cycle-duplicate-count');
        if (duplicateCountElement) {
            duplicateCountElement.textContent = data.duplicateCount || '0';
            duplicateCountElement.className = 'font-weight-bold ' + 
                (data.duplicateCount === 0 ? 'text-success' : 'text-warning');
        }
        
        // Date gaps
        const gapCountElement = document.getElementById('option-cycle-gap-count');
        if (gapCountElement) {
            gapCountElement.textContent = data.gapCount || '0';
            gapCountElement.className = 'font-weight-bold ' + 
                (data.gapCount === 0 ? 'text-success' : 
                 data.gapCount < 2 ? 'text-warning' : 'text-danger');
        }
        
        updateSummaryMetrics();
        
    } catch (error) {
        console.error('Error loading option cycle dates validation:', error);
        const statusElement = document.getElementById('option-cycle-dates-status');
        const errorElement = document.getElementById('option-cycle-dates-error');
        const errorTextElement = document.getElementById('option-cycle-dates-error-text');
        const cardElement = document.getElementById('option-cycle-dates-validation-card');
        
        if (statusElement) {
            statusElement.textContent = 'Error';
            statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
        }
        if (errorElement) {
            errorElement.classList.remove('d-none');
            if (errorTextElement) {
                errorTextElement.textContent = error.message || 'Error loading data';
            }
        }
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', 'fail');
            updateSummaryMetrics();
        }
    }
}

// Phase 3.3: Load Stock Quality Scores Validation
async function loadStockQualityScoresValidation() {
    try {
        const response = await fetch('/api/data-validation/stock-quality-scores');
        const result = await response.json();
        
        const cardElement = document.getElementById('stock-quality-scores-validation-card');
        const statusElement = document.getElementById('stock-quality-scores-status');
        const errorElement = document.getElementById('stock-quality-scores-error');
        const errorTextElement = document.getElementById('stock-quality-scores-error-text');
        const metricsElement = document.getElementById('stock-quality-scores-metrics');
        
        if (!result.success) {
            if (errorElement) {
                errorElement.classList.remove('d-none');
                if (errorTextElement) {
                    errorTextElement.textContent = result.error || 'Error loading data';
                }
            }
            if (metricsElement) {
                metricsElement.style.display = 'none';
            }
            if (statusElement) {
                statusElement.textContent = 'Error';
                statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'fail');
                updateSummaryMetrics();
            }
            return;
        }
        
        const data = result.data;
        
        // Handle no data case
        if (data.validationStatus === 'no_data') {
            if (statusElement) {
                statusElement.textContent = 'No Data';
                statusElement.className = 'h6 mb-0 font-weight-bold text-warning';
            }
            if (errorElement) {
                errorElement.classList.add('d-none');
            }
            if (metricsElement) {
                metricsElement.style.display = 'block';
                document.getElementById('quality-scores-most-recent-date').textContent = 'N/A';
                document.getElementById('quality-scores-days-since').textContent = 'N/A';
                document.getElementById('quality-scores-high-priority-count').textContent = data.totalHighPriorityStocks || '0';
                document.getElementById('quality-scores-coverage-percentage').textContent = 'N/A';
                document.getElementById('quality-scores-missing-count').textContent = '0';
                document.getElementById('quality-scores-invalid-count').textContent = '0';
                document.getElementById('quality-scores-stale-count').textContent = '0';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'warning');
                updateSummaryMetrics();
            }
            return;
        }
        
        // Update status
        let statusClass = 'h6 mb-0 font-weight-bold ';
        let cardStatus = 'pass';
        if (data.validationStatus === 'failure') {
            statusClass += 'text-danger';
            cardStatus = 'fail';
        } else if (data.validationStatus === 'warning') {
            statusClass += 'text-warning';
            cardStatus = 'warning';
        } else {
            statusClass += 'text-success';
            cardStatus = 'pass';
        }
        
        if (statusElement) {
            statusElement.textContent = data.validationStatus === 'failure' ? 'Failure' : 
                                       data.validationStatus === 'warning' ? 'Warning' : 'Passing';
            statusElement.className = statusClass;
        }
        
        // Update card border
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', cardStatus);
            const cardInner = cardElement.querySelector('.card');
            if (cardInner) {
                cardInner.classList.remove('border-left-info', 'border-left-success', 'border-left-warning', 'border-left-danger');
                if (cardStatus === 'pass') {
                    cardInner.classList.add('border-left-success');
                } else if (cardStatus === 'warning') {
                    cardInner.classList.add('border-left-warning');
                } else if (cardStatus === 'fail') {
                    cardInner.classList.add('border-left-danger');
                } else {
                    cardInner.classList.add('border-left-info');
                }
            }
        }
        
        // Hide error, show metrics
        if (errorElement) {
            errorElement.classList.add('d-none');
        }
        if (metricsElement) {
            metricsElement.style.display = 'block';
        }
        
        // Update metrics
        document.getElementById('quality-scores-most-recent-date').textContent = data.mostRecentDateFormatted || 'N/A';
        document.getElementById('quality-scores-days-since').textContent = data.daysSinceFormatted || 'N/A';
        document.getElementById('quality-scores-high-priority-count').textContent = data.totalHighPriorityStocks || '0';
        
        // Coverage with bar chart
        const coverageElement = document.getElementById('quality-scores-coverage-percentage');
        const coverageBarChart = document.getElementById('quality-scores-coverage-bar-chart');
        if (data.coveragePercentage !== null) {
            const coveragePercent = parseFloat(data.coveragePercentage);
            if (coverageElement) {
                coverageElement.textContent = `${coveragePercent.toFixed(1)}%`;
                coverageElement.className = coveragePercent >= 90 ? 'font-weight-bold text-success' :
                                           coveragePercent >= 75 ? 'font-weight-bold text-warning' :
                                           'font-weight-bold text-danger';
            }
            if (coverageBarChart) {
                coverageBarChart.style.display = 'block';
                const coverageBar = document.getElementById('quality-scores-coverage-bar');
                const coverageBarText = document.getElementById('quality-scores-coverage-bar-text');
                if (coverageBar) {
                    coverageBar.style.width = `${coveragePercent}%`;
                    coverageBar.className = coveragePercent >= 90 ? 'progress-bar bg-success' :
                                           coveragePercent >= 75 ? 'progress-bar bg-warning' :
                                           'progress-bar bg-danger';
                }
                if (coverageBarText) {
                    coverageBarText.textContent = `${coveragePercent.toFixed(1)}%`;
                }
            }
            document.getElementById('quality-scores-scored-count').textContent = data.scoredCount || '0';
            document.getElementById('quality-scores-total-count').textContent = data.totalHighPriorityStocks || '0';
        } else {
            if (coverageElement) {
                coverageElement.textContent = 'N/A';
            }
            if (coverageBarChart) {
                coverageBarChart.style.display = 'none';
            }
        }
        
        document.getElementById('quality-scores-missing-count').textContent = data.missingCount || '0';
        document.getElementById('quality-scores-invalid-count').textContent = data.invalidScoreCount || '0';
        document.getElementById('quality-scores-stale-count').textContent = data.staleScoreCount || '0';
        
        updateSummaryMetrics();
    } catch (error) {
        console.error('Error loading stock quality scores validation:', error);
        const cardElement = document.getElementById('stock-quality-scores-validation-card');
        const statusElement = document.getElementById('stock-quality-scores-status');
        const errorElement = document.getElementById('stock-quality-scores-error');
        const errorTextElement = document.getElementById('stock-quality-scores-error-text');
        
        if (statusElement) {
            statusElement.textContent = 'Error';
            statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
        }
        if (errorElement) {
            errorElement.classList.remove('d-none');
            if (errorTextElement) {
                errorTextElement.textContent = error.message || 'Error loading data';
            }
        }
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', 'fail');
            updateSummaryMetrics();
        }
    }
}

// Phase 3.3: Load Stock Price Level Scores Validation
async function loadStockPriceLevelScoresValidation() {
    try {
        const response = await fetch('/api/data-validation/stock-price-level-scores');
        const result = await response.json();
        
        const cardElement = document.getElementById('stock-price-level-scores-validation-card');
        const statusElement = document.getElementById('stock-price-level-scores-status');
        const errorElement = document.getElementById('stock-price-level-scores-error');
        const errorTextElement = document.getElementById('stock-price-level-scores-error-text');
        const metricsElement = document.getElementById('stock-price-level-scores-metrics');
        
        if (!result.success) {
            if (errorElement) {
                errorElement.classList.remove('d-none');
                if (errorTextElement) {
                    errorTextElement.textContent = result.error || 'Error loading data';
                }
            }
            if (metricsElement) {
                metricsElement.style.display = 'none';
            }
            if (statusElement) {
                statusElement.textContent = 'Error';
                statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'fail');
                updateSummaryMetrics();
            }
            return;
        }
        
        const data = result.data;
        
        if (data.validationStatus === 'no_data') {
            if (statusElement) {
                statusElement.textContent = 'No Data';
                statusElement.className = 'h6 mb-0 font-weight-bold text-warning';
            }
            if (errorElement) {
                errorElement.classList.add('d-none');
            }
            if (metricsElement) {
                metricsElement.style.display = 'block';
                document.getElementById('price-level-scores-most-recent-date').textContent = 'N/A';
                document.getElementById('price-level-scores-days-since').textContent = 'N/A';
                document.getElementById('price-level-scores-high-priority-count').textContent = data.totalHighPriorityStocks || '0';
                document.getElementById('price-level-scores-coverage-percentage').textContent = 'N/A';
                document.getElementById('price-level-scores-missing-count').textContent = '0';
                document.getElementById('price-level-scores-invalid-count').textContent = '0';
                document.getElementById('price-level-scores-incomplete-count').textContent = '0';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'warning');
                updateSummaryMetrics();
            }
            return;
        }
        
        let statusClass = 'h6 mb-0 font-weight-bold ';
        let cardStatus = 'pass';
        if (data.validationStatus === 'failure') {
            statusClass += 'text-danger';
            cardStatus = 'fail';
        } else if (data.validationStatus === 'warning') {
            statusClass += 'text-warning';
            cardStatus = 'warning';
        } else {
            statusClass += 'text-success';
            cardStatus = 'pass';
        }
        
        if (statusElement) {
            statusElement.textContent = data.validationStatus === 'failure' ? 'Failure' : 
                                       data.validationStatus === 'warning' ? 'Warning' : 'Passing';
            statusElement.className = statusClass;
        }
        
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', cardStatus);
            const cardInner = cardElement.querySelector('.card');
            if (cardInner) {
                cardInner.classList.remove('border-left-info', 'border-left-success', 'border-left-warning', 'border-left-danger');
                if (cardStatus === 'pass') {
                    cardInner.classList.add('border-left-success');
                } else if (cardStatus === 'warning') {
                    cardInner.classList.add('border-left-warning');
                } else if (cardStatus === 'fail') {
                    cardInner.classList.add('border-left-danger');
                } else {
                    cardInner.classList.add('border-left-info');
                }
            }
        }
        
        if (errorElement) {
            errorElement.classList.add('d-none');
        }
        if (metricsElement) {
            metricsElement.style.display = 'block';
        }
        
        document.getElementById('price-level-scores-most-recent-date').textContent = data.mostRecentDateFormatted || 'N/A';
        document.getElementById('price-level-scores-days-since').textContent = data.daysSinceFormatted || 'N/A';
        document.getElementById('price-level-scores-high-priority-count').textContent = data.totalHighPriorityStocks || '0';
        
        const coverageElement = document.getElementById('price-level-scores-coverage-percentage');
        const coverageBarChart = document.getElementById('price-level-scores-coverage-bar-chart');
        if (data.coveragePercentage !== null) {
            const coveragePercent = parseFloat(data.coveragePercentage);
            if (coverageElement) {
                coverageElement.textContent = `${coveragePercent.toFixed(1)}%`;
                coverageElement.className = coveragePercent >= 90 ? 'font-weight-bold text-success' :
                                           coveragePercent >= 75 ? 'font-weight-bold text-warning' :
                                           'font-weight-bold text-danger';
            }
            if (coverageBarChart) {
                coverageBarChart.style.display = 'block';
                const coverageBar = document.getElementById('price-level-scores-coverage-bar');
                const coverageBarText = document.getElementById('price-level-scores-coverage-bar-text');
                if (coverageBar) {
                    coverageBar.style.width = `${coveragePercent}%`;
                    coverageBar.className = coveragePercent >= 90 ? 'progress-bar bg-success' :
                                           coveragePercent >= 75 ? 'progress-bar bg-warning' :
                                           'progress-bar bg-danger';
                }
                if (coverageBarText) {
                    coverageBarText.textContent = `${coveragePercent.toFixed(1)}%`;
                }
            }
            document.getElementById('price-level-scores-scored-count').textContent = data.scoredCount || '0';
            document.getElementById('price-level-scores-total-count').textContent = data.totalHighPriorityStocks || '0';
        } else {
            if (coverageElement) {
                coverageElement.textContent = 'N/A';
            }
            if (coverageBarChart) {
                coverageBarChart.style.display = 'none';
            }
        }
        
        document.getElementById('price-level-scores-missing-count').textContent = data.missingCount || '0';
        document.getElementById('price-level-scores-invalid-count').textContent = data.invalidScoreCount || '0';
        document.getElementById('price-level-scores-incomplete-count').textContent = data.incompleteScoreCount || '0';
        
        updateSummaryMetrics();
    } catch (error) {
        console.error('Error loading stock price level scores validation:', error);
        const cardElement = document.getElementById('stock-price-level-scores-validation-card');
        const statusElement = document.getElementById('stock-price-level-scores-status');
        const errorElement = document.getElementById('stock-price-level-scores-error');
        const errorTextElement = document.getElementById('stock-price-level-scores-error-text');
        
        if (statusElement) {
            statusElement.textContent = 'Error';
            statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
        }
        if (errorElement) {
            errorElement.classList.remove('d-none');
            if (errorTextElement) {
                errorTextElement.textContent = error.message || 'Error loading data';
            }
        }
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', 'fail');
            updateSummaryMetrics();
        }
    }
}

// Phase 3.3: Load Stock Price Buckets Validation
async function loadStockPriceBucketsValidation() {
    try {
        const response = await fetch('/api/data-validation/stock-price-buckets');
        const result = await response.json();
        
        const cardElement = document.getElementById('stock-price-buckets-validation-card');
        const statusElement = document.getElementById('stock-price-buckets-status');
        const errorElement = document.getElementById('stock-price-buckets-error');
        const errorTextElement = document.getElementById('stock-price-buckets-error-text');
        const metricsElement = document.getElementById('stock-price-buckets-metrics');
        
        if (!result.success) {
            if (errorElement) {
                errorElement.classList.remove('d-none');
                if (errorTextElement) {
                    errorTextElement.textContent = result.error || 'Error loading data';
                }
            }
            if (metricsElement) {
                metricsElement.style.display = 'none';
            }
            if (statusElement) {
                statusElement.textContent = 'Error';
                statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'fail');
                updateSummaryMetrics();
            }
            return;
        }
        
        const data = result.data;
        
        if (data.validationStatus === 'no_data') {
            if (statusElement) {
                statusElement.textContent = 'No Data';
                statusElement.className = 'h6 mb-0 font-weight-bold text-warning';
            }
            if (errorElement) {
                errorElement.classList.add('d-none');
            }
            if (metricsElement) {
                metricsElement.style.display = 'block';
                document.getElementById('price-buckets-most-recent-date').textContent = 'N/A';
                document.getElementById('price-buckets-days-since').textContent = 'N/A';
                document.getElementById('price-buckets-high-priority-count').textContent = data.totalHighPriorityStocks || '0';
                document.getElementById('price-buckets-coverage-percentage').textContent = 'N/A';
                document.getElementById('price-buckets-avg-buckets').textContent = '0';
                document.getElementById('price-buckets-missing-count').textContent = '0';
                document.getElementById('price-buckets-invalid-count').textContent = '0';
                document.getElementById('price-buckets-missing-volume-count').textContent = '0';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'warning');
                updateSummaryMetrics();
            }
            return;
        }
        
        let statusClass = 'h6 mb-0 font-weight-bold ';
        let cardStatus = 'pass';
        if (data.validationStatus === 'failure') {
            statusClass += 'text-danger';
            cardStatus = 'fail';
        } else if (data.validationStatus === 'warning') {
            statusClass += 'text-warning';
            cardStatus = 'warning';
        } else {
            statusClass += 'text-success';
            cardStatus = 'pass';
        }
        
        if (statusElement) {
            statusElement.textContent = data.validationStatus === 'failure' ? 'Failure' : 
                                       data.validationStatus === 'warning' ? 'Warning' : 'Passing';
            statusElement.className = statusClass;
        }
        
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', cardStatus);
            const cardInner = cardElement.querySelector('.card');
            if (cardInner) {
                cardInner.classList.remove('border-left-info', 'border-left-success', 'border-left-warning', 'border-left-danger');
                if (cardStatus === 'pass') {
                    cardInner.classList.add('border-left-success');
                } else if (cardStatus === 'warning') {
                    cardInner.classList.add('border-left-warning');
                } else if (cardStatus === 'fail') {
                    cardInner.classList.add('border-left-danger');
                } else {
                    cardInner.classList.add('border-left-info');
                }
            }
        }
        
        if (errorElement) {
            errorElement.classList.add('d-none');
        }
        if (metricsElement) {
            metricsElement.style.display = 'block';
        }
        
        document.getElementById('price-buckets-most-recent-date').textContent = data.mostRecentDateFormatted || 'N/A';
        document.getElementById('price-buckets-days-since').textContent = data.daysSinceFormatted || 'N/A';
        document.getElementById('price-buckets-high-priority-count').textContent = data.totalHighPriorityStocks || '0';
        
        const coverageElement = document.getElementById('price-buckets-coverage-percentage');
        const coverageBarChart = document.getElementById('price-buckets-coverage-bar-chart');
        if (data.coveragePercentage !== null) {
            const coveragePercent = parseFloat(data.coveragePercentage);
            if (coverageElement) {
                coverageElement.textContent = `${coveragePercent.toFixed(1)}%`;
                coverageElement.className = coveragePercent >= 90 ? 'font-weight-bold text-success' :
                                           coveragePercent >= 75 ? 'font-weight-bold text-warning' :
                                           'font-weight-bold text-danger';
            }
            if (coverageBarChart) {
                coverageBarChart.style.display = 'block';
                const coverageBar = document.getElementById('price-buckets-coverage-bar');
                const coverageBarText = document.getElementById('price-buckets-coverage-bar-text');
                if (coverageBar) {
                    coverageBar.style.width = `${coveragePercent}%`;
                    coverageBar.className = coveragePercent >= 90 ? 'progress-bar bg-success' :
                                           coveragePercent >= 75 ? 'progress-bar bg-warning' :
                                           'progress-bar bg-danger';
                }
                if (coverageBarText) {
                    coverageBarText.textContent = `${coveragePercent.toFixed(1)}%`;
                }
            }
            document.getElementById('price-buckets-bucketed-count').textContent = data.bucketedCount || '0';
            document.getElementById('price-buckets-total-count').textContent = data.totalHighPriorityStocks || '0';
        } else {
            if (coverageElement) {
                coverageElement.textContent = 'N/A';
            }
            if (coverageBarChart) {
                coverageBarChart.style.display = 'none';
            }
        }
        
        document.getElementById('price-buckets-avg-buckets').textContent = data.avgBucketsPerStock ? data.avgBucketsPerStock.toFixed(1) : '0';
        document.getElementById('price-buckets-missing-count').textContent = data.missingCount || '0';
        document.getElementById('price-buckets-invalid-count').textContent = data.invalidValueCount || '0';
        document.getElementById('price-buckets-missing-volume-count').textContent = data.missingVolumeCount || '0';
        
        updateSummaryMetrics();
    } catch (error) {
        console.error('Error loading stock price buckets validation:', error);
        const cardElement = document.getElementById('stock-price-buckets-validation-card');
        const statusElement = document.getElementById('stock-price-buckets-status');
        const errorElement = document.getElementById('stock-price-buckets-error');
        const errorTextElement = document.getElementById('stock-price-buckets-error-text');
        
        if (statusElement) {
            statusElement.textContent = 'Error';
            statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
        }
        if (errorElement) {
            errorElement.classList.remove('d-none');
            if (errorTextElement) {
                errorTextElement.textContent = error.message || 'Error loading data';
            }
        }
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', 'fail');
            updateSummaryMetrics();
        }
    }
}

// Phase 3.3: Load Stock Patterns Validation
async function loadStockPatternsValidation() {
    try {
        const response = await fetch('/api/data-validation/stock-patterns');
        const result = await response.json();
        
        const cardElement = document.getElementById('stock-patterns-validation-card');
        const statusElement = document.getElementById('stock-patterns-status');
        const errorElement = document.getElementById('stock-patterns-error');
        const errorTextElement = document.getElementById('stock-patterns-error-text');
        const metricsElement = document.getElementById('stock-patterns-metrics');
        
        if (!result.success) {
            if (errorElement) {
                errorElement.classList.remove('d-none');
                if (errorTextElement) {
                    errorTextElement.textContent = result.error || 'Error loading data';
                }
            }
            if (metricsElement) {
                metricsElement.style.display = 'none';
            }
            if (statusElement) {
                statusElement.textContent = 'Error';
                statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'fail');
                updateSummaryMetrics();
            }
            return;
        }
        
        const data = result.data;
        
        if (data.validationStatus === 'no_data') {
            if (statusElement) {
                statusElement.textContent = 'No Data';
                statusElement.className = 'h6 mb-0 font-weight-bold text-warning';
            }
            if (errorElement) {
                errorElement.classList.add('d-none');
            }
            if (metricsElement) {
                metricsElement.style.display = 'block';
                document.getElementById('patterns-most-recent-date').textContent = 'N/A';
                document.getElementById('patterns-days-since').textContent = 'N/A';
                document.getElementById('patterns-high-priority-count').textContent = data.totalHighPriorityStocks || '0';
                document.getElementById('patterns-coverage-percentage').textContent = 'N/A';
                document.getElementById('patterns-missing-count').textContent = '0';
                document.getElementById('patterns-invalid-date-count').textContent = '0';
                document.getElementById('patterns-confirmed-count').textContent = '0';
                document.getElementById('patterns-unconfirmed-count').textContent = '0';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'warning');
                updateSummaryMetrics();
            }
            return;
        }
        
        let statusClass = 'h6 mb-0 font-weight-bold ';
        let cardStatus = 'pass';
        if (data.validationStatus === 'failure') {
            statusClass += 'text-danger';
            cardStatus = 'fail';
        } else if (data.validationStatus === 'warning') {
            statusClass += 'text-warning';
            cardStatus = 'warning';
        } else {
            statusClass += 'text-success';
            cardStatus = 'pass';
        }
        
        if (statusElement) {
            statusElement.textContent = data.validationStatus === 'failure' ? 'Failure' : 
                                       data.validationStatus === 'warning' ? 'Warning' : 'Passing';
            statusElement.className = statusClass;
        }
        
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', cardStatus);
            const cardInner = cardElement.querySelector('.card');
            if (cardInner) {
                cardInner.classList.remove('border-left-info', 'border-left-success', 'border-left-warning', 'border-left-danger');
                if (cardStatus === 'pass') {
                    cardInner.classList.add('border-left-success');
                } else if (cardStatus === 'warning') {
                    cardInner.classList.add('border-left-warning');
                } else if (cardStatus === 'fail') {
                    cardInner.classList.add('border-left-danger');
                } else {
                    cardInner.classList.add('border-left-info');
                }
            }
        }
        
        if (errorElement) {
            errorElement.classList.add('d-none');
        }
        if (metricsElement) {
            metricsElement.style.display = 'block';
        }
        
        document.getElementById('patterns-most-recent-date').textContent = data.mostRecentDateFormatted || 'N/A';
        document.getElementById('patterns-days-since').textContent = data.daysSinceFormatted || 'N/A';
        document.getElementById('patterns-high-priority-count').textContent = data.totalHighPriorityStocks || '0';
        
        const coverageElement = document.getElementById('patterns-coverage-percentage');
        const coverageBarChart = document.getElementById('patterns-coverage-bar-chart');
        if (data.coveragePercentage !== null) {
            const coveragePercent = parseFloat(data.coveragePercentage);
            if (coverageElement) {
                coverageElement.textContent = `${coveragePercent.toFixed(1)}%`;
                coverageElement.className = coveragePercent >= 90 ? 'font-weight-bold text-success' :
                                           coveragePercent >= 75 ? 'font-weight-bold text-warning' :
                                           'font-weight-bold text-danger';
            }
            if (coverageBarChart) {
                coverageBarChart.style.display = 'block';
                const coverageBar = document.getElementById('patterns-coverage-bar');
                const coverageBarText = document.getElementById('patterns-coverage-bar-text');
                if (coverageBar) {
                    coverageBar.style.width = `${coveragePercent}%`;
                    coverageBar.className = coveragePercent >= 90 ? 'progress-bar bg-success' :
                                           coveragePercent >= 75 ? 'progress-bar bg-warning' :
                                           'progress-bar bg-danger';
                }
                if (coverageBarText) {
                    coverageBarText.textContent = `${coveragePercent.toFixed(1)}%`;
                }
            }
            document.getElementById('patterns-pattern-count').textContent = data.patternCount || '0';
            document.getElementById('patterns-total-count').textContent = data.totalHighPriorityStocks || '0';
        } else {
            if (coverageElement) {
                coverageElement.textContent = 'N/A';
            }
            if (coverageBarChart) {
                coverageBarChart.style.display = 'none';
            }
        }
        
        document.getElementById('patterns-missing-count').textContent = data.missingCount || '0';
        document.getElementById('patterns-invalid-date-count').textContent = data.invalidDateRangeCount || '0';
        document.getElementById('patterns-confirmed-count').textContent = data.confirmedCount || '0';
        document.getElementById('patterns-unconfirmed-count').textContent = data.unconfirmedCount || '0';
        
        updateSummaryMetrics();
    } catch (error) {
        console.error('Error loading stock patterns validation:', error);
        const cardElement = document.getElementById('stock-patterns-validation-card');
        const statusElement = document.getElementById('stock-patterns-status');
        const errorElement = document.getElementById('stock-patterns-error');
        const errorTextElement = document.getElementById('stock-patterns-error-text');
        
        if (statusElement) {
            statusElement.textContent = 'Error';
            statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
        }
        if (errorElement) {
            errorElement.classList.remove('d-none');
            if (errorTextElement) {
                errorTextElement.textContent = error.message || 'Error loading data';
            }
        }
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', 'fail');
            updateSummaryMetrics();
        }
    }
}

async function loadMassiveDailyValidation() {
    const cardElement = document.getElementById('massive-validation-card');
    const cardContainer = cardElement ? cardElement.querySelector('.card') : null;
    const statusElement = document.getElementById('massive-validation-status');
    const errorElement = document.getElementById('massive-validation-error');
    const errorTextElement = document.getElementById('massive-validation-error-text');
    const metricsElement = document.getElementById('massive-validation-metrics');
    const topGapsList = document.getElementById('massive-top-gaps-list');
    const tableBody = document.querySelector('#massive-validation-table tbody');
    const footnoteElement = document.getElementById('massive-validation-footnote');

    const resetCardClasses = (status) => {
        if (!cardContainer) return;
        cardContainer.classList.remove('border-left-primary', 'border-left-success', 'border-left-warning', 'border-left-danger');
        if (status === 'pass') {
            cardContainer.classList.add('border-left-success');
        } else if (status === 'warning') {
            cardContainer.classList.add('border-left-warning');
        } else {
            cardContainer.classList.add('border-left-danger');
        }
    };

    try {
        const response = await fetch('/api/data-validation/massive-daily');
        const result = await response.json();

        if (!result.success) {
            throw new Error(result.error || 'Error loading massive validation data');
        }

        const data = result.data || {};
        const totals = data.totals || {};
        const recency = data.recency || {};

        if (errorElement) {
            errorElement.classList.add('d-none');
        }

        if (!data.rows || data.rows.length === 0) {
            if (statusElement) {
                statusElement.textContent = 'Awaiting Validation Results';
                statusElement.className = 'h6 mb-0 font-weight-bold text-warning';
            }
            if (cardElement) {
                cardElement.setAttribute('data-validation-status', 'warning');
            }
            resetCardClasses('warning');
            if (metricsElement) {
                metricsElement.style.display = 'none';
            }
            updateSummaryMetrics();
            return;
        }

        if (metricsElement) {
            metricsElement.style.display = 'block';
        }

        const formatPercent = (value) => (value !== null && value !== undefined ? `${parseFloat(value).toFixed(2)}%` : 'N/A');
        const formatInt = (value) => (Number.isFinite(value) ? value : (parseInt(value, 10) || 0));

        const totalStocks = totals.total || data.rows.length;

        const fieldMap = [
            { id: 'massive-total-stocks', value: totalStocks },
            { id: 'massive-ok-count', value: totals.okCount },
            { id: 'massive-missing-count', value: totals.missingDaysCount },
            { id: 'massive-duplicates-count', value: totals.duplicatesCount },
            { id: 'massive-anomalies-count', value: totals.anomaliesCount },
            { id: 'massive-stale-count', value: totals.staleCount },
            { id: 'massive-no-data-count', value: totals.noDataCount },
            { id: 'massive-average-completeness', value: formatPercent(data.averageCompleteness) },
            { id: 'massive-lowest-completeness', value: formatPercent(data.lowestCompleteness) },
            { id: 'massive-last-validation', value: data.lastValidationDate || 'N/A' },
            { id: 'massive-recency-lag', value: recency.lagDays !== undefined && recency.lagDays !== null ? `${recency.lagDays} day(s)` : 'N/A' },
            { id: 'massive-latest-trade-date', value: recency.latestTradeDate || 'N/A' },
            { id: 'massive-expected-trade-date', value: recency.latestExpectedDate || 'N/A' }
        ];

        fieldMap.forEach(({ id, value }) => {
            const el = document.getElementById(id);
            if (el !== null) {
                el.textContent = value !== undefined && value !== null ? value : '-';
            }
        });

        if (topGapsList) {
            topGapsList.innerHTML = '';
            const gaps = data.topGaps || [];
            if (!gaps.length) {
                const li = document.createElement('li');
                li.className = 'text-muted';
                li.textContent = 'No gaps detected.';
                topGapsList.appendChild(li);
            } else {
                gaps.forEach((gap) => {
                    const li = document.createElement('li');
                    const completenessText = gap.percentage !== null && gap.percentage !== undefined
                        ? ` • ${formatPercent(gap.percentage)} complete`
                        : '';
                    li.innerHTML = `<strong>${gap.ticker}</strong> • Missing ${formatInt(gap.gapDaysCount)} day(s)${completenessText}`;
                    topGapsList.appendChild(li);
                });
            }
        }

        if (tableBody) {
            tableBody.innerHTML = '';
            data.rows.forEach((row) => {
                const tr = document.createElement('tr');
                let rowClass = '';
                if (row.errorCode === 'OK') {
                    rowClass = 'table-success';
                } else if (['MISSING_DAYS', 'DUPLICATES_FOUND', 'DATA_ANOMALIES'].includes(row.errorCode)) {
                    rowClass = 'table-danger';
                } else if (['STALE_DATA', 'NO_DATA'].includes(row.errorCode)) {
                    rowClass = 'table-warning';
                }
                if (rowClass) tr.classList.add(rowClass);

                tr.innerHTML = `
                    <td>${row.ticker || '-'}</td>
                    <td>${row.startIngestionDate || '-'}</td>
                    <td>${row.endIngestionDate || '-'}</td>
                    <td>${formatPercent(row.percentage)}</td>
                    <td>${formatInt(row.gapDaysCount)}</td>
                    <td>${formatInt(row.duplicateCount)}</td>
                    <td>${formatInt(row.anomalyCount)}</td>
                    <td>${formatInt(row.recencyLagDays)}</td>
                    <td>${row.errorCode}</td>
                    <td>${row.notes || ''}</td>
                `;
                tableBody.appendChild(tr);
            });

            if (!data.rows.length) {
                const emptyRow = document.createElement('tr');
                emptyRow.innerHTML = '<td colspan="10" class="text-center text-muted small">No validation issues detected.</td>';
                tableBody.appendChild(emptyRow);
            }
        }

        if (footnoteElement) {
            const limit = data.limit || data.rows.length || 0;
            footnoteElement.textContent = `Showing ${data.rows.length} stock(s) (limit ${limit}) ordered by severity.`;
        }

        let cardStatus = 'pass';
        if ((totals.missingDaysCount || 0) > 0 || (totals.duplicatesCount || 0) > 0 || (totals.anomaliesCount || 0) > 0) {
            cardStatus = 'fail';
        } else if ((totals.staleCount || 0) > 0 || (totals.noDataCount || 0) > 0) {
            cardStatus = 'warning';
        }

        if (recency.status === 'critical') {
            cardStatus = 'fail';
        } else if (recency.status === 'warning' && cardStatus === 'pass') {
            cardStatus = 'warning';
        }

        let statusText = 'Healthy';
        let statusClass = 'h6 mb-0 font-weight-bold text-success';
        if (cardStatus === 'warning') {
            statusText = 'Attention Needed';
            statusClass = 'h6 mb-0 font-weight-bold text-warning';
        }
        if (cardStatus === 'fail') {
            statusText = 'Critical Issues Detected';
            statusClass = 'h6 mb-0 font-weight-bold text-danger';
        }

        if (statusElement) {
            statusElement.textContent = statusText;
            statusElement.className = statusClass;
        }

        const recencyStatusElement = document.getElementById('massive-recency-status');
        if (recencyStatusElement) {
            recencyStatusElement.textContent = recency.status ? recency.status.replace(/^\w/, (c) => c.toUpperCase()) : 'Unknown';
            recencyStatusElement.className = 'font-weight-bold';
            if (recency.status === 'healthy') {
                recencyStatusElement.classList.add('text-success');
            } else if (recency.status === 'warning') {
                recencyStatusElement.classList.add('text-warning');
            } else if (recency.status === 'critical') {
                recencyStatusElement.classList.add('text-danger');
            } else {
                recencyStatusElement.classList.add('text-muted');
            }
        }

        if (cardElement) {
            cardElement.setAttribute('data-validation-status', cardStatus === 'pass' ? 'pass' : cardStatus === 'warning' ? 'warning' : 'fail');
        }

        resetCardClasses(cardStatus);
        updateSummaryMetrics();
    } catch (error) {
        console.error('Error loading massive daily validation:', error);
        if (statusElement) {
            statusElement.textContent = 'Error';
            statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
        }
        if (errorElement) {
            errorElement.classList.remove('d-none');
            if (errorTextElement) {
                errorTextElement.textContent = error.message || 'Error loading data';
            }
        }
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', 'fail');
        }
        resetCardClasses('fail');
        updateSummaryMetrics();
    }
}

async function loadEndIngestionDateChart() {
    const chartContainer = document.getElementById('massive-summary-end-date-chart');
    const legendContainer = document.getElementById('massive-summary-end-date-legend-content');
    const legendToggle = document.querySelector('[href="#massive-summary-end-date-legend"]');
    
    if (!chartContainer || !legendContainer) return;

    try {
        const response = await fetch('/api/data-validation/massive-daily/distributions');
        if (!response.ok) {
            throw new Error(`HTTP ${response.status} - ${response.statusText}`);
        }
        const result = await response.json();
        if (!result.success || !result.data) {
            throw new Error(result.error || 'Error loading distribution data');
        }

        const distributionData = result.data.endIngestionDate || [];
        
        if (distributionData.length === 0) {
            chartContainer.innerHTML = '<div class="progress-bar bg-secondary" style="width: 100%;">No Data</div>';
            legendContainer.innerHTML = '<div class="text-muted">No data available</div>';
            return;
        }

        // Bootstrap default color classes to cycle through
        const bootstrapColors = [
            'bg-primary',
            'bg-success',
            'bg-info',
            'bg-warning',
            'bg-danger',
            'bg-secondary',
            'bg-dark'
        ];

        // Generate progress bars
        let chartHTML = '';
        let legendHTML = '';
        let colorIndex = 0;

        distributionData.forEach((item, index) => {
            const width = item.percentage || 0;
            const colorClass = bootstrapColors[colorIndex % bootstrapColors.length];
            colorIndex++;

            // Create tooltip text
            const tooltipText = `${item.date}: ${item.count.toLocaleString()} stocks (${item.percentage.toFixed(1)}%)`;

            // Generate progress bar segment
            chartHTML += `<div class="progress-bar ${colorClass}" 
                style="width: ${width}%;" 
                role="progressbar" 
                aria-valuenow="${width}" 
                aria-valuemin="0" 
                aria-valuemax="100"
                title="${tooltipText}"
                data-toggle="tooltip"
                data-placement="top">${width >= 3 ? `${item.percentage.toFixed(1)}%` : ''}</div>`;

            // Generate legend item - highlight "Other" category
            const isOther = item.date === 'Other';
            const otherClass = isOther ? ' legend-other-item' : '';
            legendHTML += `
                <div class="d-flex align-items-center mb-1${otherClass}">
                    <span class="badge ${colorClass} mr-2" style="width: 20px; height: 12px; display: inline-block; border: 1px solid rgba(0,0,0,0.1);"></span>
                    <span>${item.date}: ${item.count.toLocaleString()} stocks (${item.percentage.toFixed(1)}%)${isOther ? ' <small class="text-muted">(values &lt; 2%)</small>' : ''}</span>
                </div>
            `;
        });

        chartContainer.innerHTML = chartHTML;
        legendContainer.innerHTML = legendHTML;

        // Initialize Bootstrap tooltips
        if (typeof $ !== 'undefined' && $.fn.tooltip) {
            $(chartContainer).find('[data-toggle="tooltip"]').tooltip();
        }

        // Handle legend toggle click and update text
        if (legendToggle && typeof $ !== 'undefined') {
            const legendCollapse = document.getElementById('massive-summary-end-date-legend');
            if (legendCollapse) {
                // Remove data-toggle to handle manually
                legendToggle.removeAttribute('data-toggle');
                
                // Track state
                let isExpanded = false;
                
                // Update UI based on state
                const updateToggleUI = () => {
                    const icon = legendToggle.querySelector('i');
                    const textSpan = legendToggle.querySelector('.legend-toggle-text');
                    if (isExpanded) {
                        if (icon) icon.className = 'fas fa-chevron-up';
                        if (textSpan) textSpan.textContent = ' Hide Legend';
                        legendToggle.setAttribute('aria-expanded', 'true');
                    } else {
                        if (icon) icon.className = 'fas fa-chevron-down';
                        if (textSpan) textSpan.textContent = ' Show Legend';
                        legendToggle.setAttribute('aria-expanded', 'false');
                    }
                };
                
                // Listen to Bootstrap collapse events
                $(legendCollapse).on('shown.bs.collapse', function() {
                    isExpanded = true;
                    updateToggleUI();
                });
                $(legendCollapse).on('hidden.bs.collapse', function() {
                    isExpanded = false;
                    updateToggleUI();
                });
                
                // Add click handler - use jQuery collapse method
                $(legendToggle).on('click', function(e) {
                    e.preventDefault();
                    e.stopPropagation();
                    // Check actual DOM state
                    const currentlyExpanded = $(legendCollapse).hasClass('show');
                    if (currentlyExpanded) {
                        $(legendCollapse).collapse('hide');
                    } else {
                        $(legendCollapse).collapse('show');
                    }
                });
                
                // Initialize UI state
                updateToggleUI();
            }
        }
    } catch (error) {
        console.error('Error loading end ingestion date chart:', error);
        chartContainer.innerHTML = '<div class="progress-bar bg-danger" style="width: 100%;">Error loading chart</div>';
        if (legendContainer) {
            legendContainer.innerHTML = '<div class="text-danger">Error: ' + (error.message || 'Unknown error') + '</div>';
        }
    }
}

async function loadPercentageChart() {
    const chartContainer = document.getElementById('massive-summary-percentage-chart');
    const legendContainer = document.getElementById('massive-summary-percentage-legend-content');
    const legendToggle = document.querySelector('[href="#massive-summary-percentage-legend"]');
    
    if (!chartContainer || !legendContainer) return;

    try {
        const response = await fetch('/api/data-validation/massive-daily/distributions');
        if (!response.ok) {
            throw new Error(`HTTP ${response.status} - ${response.statusText}`);
        }
        const result = await response.json();
        if (!result.success || !result.data) {
            throw new Error(result.error || 'Error loading distribution data');
        }

        const distributionData = result.data.percentage || [];
        
        if (distributionData.length === 0) {
            chartContainer.innerHTML = '<div class="progress-bar bg-secondary" style="width: 100%;">No Data</div>';
            legendContainer.innerHTML = '<div class="text-muted">No data available</div>';
            return;
        }

        // Function to get semantic color based on percentage value
        const getSemanticColor = (value) => {
            if (value === 'Other') {
                return 'bg-secondary';
            }
            const numValue = Number(value);
            if (numValue === 100) {
                return 'bg-success'; // Green for 100%
            } else if (numValue >= 98 && numValue < 100) {
                return 'bg-info'; // Blue for high values (98-99.5%)
            } else if (numValue >= 95 && numValue < 98) {
                return 'bg-warning'; // Yellow for medium values (95-98%)
            } else {
                return 'bg-danger'; // Red for low values (< 95%)
            }
        };

        // Generate progress bars
        let chartHTML = '';
        let legendHTML = '';

        distributionData.forEach((item) => {
            const width = item.percentage || 0;
            const percentageValue = item.value === 'Other' ? 'Other' : Number(item.value);
            const colorClass = getSemanticColor(percentageValue);
            
            // Format percentage value for display
            const displayValue = percentageValue === 'Other' ? 'Other' : `${percentageValue.toFixed(1)}%`;

            // Create tooltip text
            const tooltipText = `${displayValue}: ${item.count.toLocaleString()} stocks (${item.percentage.toFixed(1)}%)`;

            // Generate progress bar segment
            chartHTML += `<div class="progress-bar ${colorClass}" 
                style="width: ${width}%;" 
                role="progressbar" 
                aria-valuenow="${width}" 
                aria-valuemin="0" 
                aria-valuemax="100"
                title="${tooltipText}"
                data-toggle="tooltip"
                data-placement="top">${width >= 3 ? `${item.percentage.toFixed(1)}%` : ''}</div>`;

            // Generate legend item - highlight "Other" category
            const isOther = percentageValue === 'Other';
            const otherClass = isOther ? ' legend-other-item' : '';
            legendHTML += `
                <div class="d-flex align-items-center mb-1${otherClass}">
                    <span class="badge ${colorClass} mr-2" style="width: 20px; height: 12px; display: inline-block; border: 1px solid rgba(0,0,0,0.1);"></span>
                    <span>${displayValue}: ${item.count.toLocaleString()} stocks (${item.percentage.toFixed(1)}%)${isOther ? ' <small class="text-muted">(values &lt; 2%)</small>' : ''}</span>
                </div>
            `;
        });

        chartContainer.innerHTML = chartHTML;
        legendContainer.innerHTML = legendHTML;

        // Initialize Bootstrap tooltips
        if (typeof $ !== 'undefined' && $.fn.tooltip) {
            $(chartContainer).find('[data-toggle="tooltip"]').tooltip();
        }

        // Handle legend toggle click and update text
        if (legendToggle && typeof $ !== 'undefined') {
            const legendCollapse = document.getElementById('massive-summary-percentage-legend');
            if (legendCollapse) {
                // Remove data-toggle to handle manually
                legendToggle.removeAttribute('data-toggle');
                
                // Track state
                let isExpanded = false;
                
                // Update UI based on state
                const updateToggleUI = () => {
                    const icon = legendToggle.querySelector('i');
                    const textSpan = legendToggle.querySelector('.legend-toggle-text');
                    if (isExpanded) {
                        if (icon) icon.className = 'fas fa-chevron-up';
                        if (textSpan) textSpan.textContent = ' Hide Legend';
                        legendToggle.setAttribute('aria-expanded', 'true');
                    } else {
                        if (icon) icon.className = 'fas fa-chevron-down';
                        if (textSpan) textSpan.textContent = ' Show Legend';
                        legendToggle.setAttribute('aria-expanded', 'false');
                    }
                };
                
                // Listen to Bootstrap collapse events
                $(legendCollapse).on('shown.bs.collapse', function() {
                    isExpanded = true;
                    updateToggleUI();
                });
                $(legendCollapse).on('hidden.bs.collapse', function() {
                    isExpanded = false;
                    updateToggleUI();
                });
                
                // Add click handler - use jQuery collapse method
                $(legendToggle).on('click', function(e) {
                    e.preventDefault();
                    e.stopPropagation();
                    // Check actual DOM state
                    const currentlyExpanded = $(legendCollapse).hasClass('show');
                    if (currentlyExpanded) {
                        $(legendCollapse).collapse('hide');
                    } else {
                        $(legendCollapse).collapse('show');
                    }
                });
                
                // Initialize UI state
                updateToggleUI();
            }
        }
    } catch (error) {
        console.error('Error loading percentage chart:', error);
        chartContainer.innerHTML = '<div class="progress-bar bg-danger" style="width: 100%;">Error loading chart</div>';
        if (legendContainer) {
            legendContainer.innerHTML = '<div class="text-danger">Error: ' + (error.message || 'Unknown error') + '</div>';
        }
    }
}

async function loadStartIngestionDateChart() {
    const chartContainer = document.getElementById('massive-summary-start-date-chart');
    const legendContainer = document.getElementById('massive-summary-start-date-legend-content');
    const legendToggle = document.querySelector('[href="#massive-summary-start-date-legend"]');
    
    if (!chartContainer || !legendContainer) return;

    try {
        const response = await fetch('/api/data-validation/massive-daily/distributions');
        if (!response.ok) {
            throw new Error(`HTTP ${response.status} - ${response.statusText}`);
        }
        const result = await response.json();
        if (!result.success || !result.data) {
            throw new Error(result.error || 'Error loading distribution data');
        }

        const distributionData = result.data.startIngestionDate || [];
        
        if (distributionData.length === 0) {
            chartContainer.innerHTML = '<div class="progress-bar bg-secondary" style="width: 100%;">No Data</div>';
            legendContainer.innerHTML = '<div class="text-muted">No data available</div>';
            return;
        }

        // Bootstrap default color classes to cycle through
        const bootstrapColors = [
            'bg-primary',
            'bg-success',
            'bg-info',
            'bg-warning',
            'bg-danger',
            'bg-secondary',
            'bg-dark'
        ];

        // Generate progress bars
        let chartHTML = '';
        let legendHTML = '';
        let colorIndex = 0;

        distributionData.forEach((item, index) => {
            const width = item.percentage || 0;
            const colorClass = bootstrapColors[colorIndex % bootstrapColors.length];
            colorIndex++;

            // Create tooltip text
            const tooltipText = `${item.date}: ${item.count.toLocaleString()} stocks (${item.percentage.toFixed(1)}%)`;

            // Generate progress bar segment
            chartHTML += `<div class="progress-bar ${colorClass}" 
                style="width: ${width}%;" 
                role="progressbar" 
                aria-valuenow="${width}" 
                aria-valuemin="0" 
                aria-valuemax="100"
                title="${tooltipText}"
                data-toggle="tooltip"
                data-placement="top">${width >= 3 ? `${item.percentage.toFixed(1)}%` : ''}</div>`;

            // Generate legend item - highlight "Other" category
            const isOther = item.date === 'Other';
            const otherClass = isOther ? ' legend-other-item' : '';
            legendHTML += `
                <div class="d-flex align-items-center mb-1${otherClass}">
                    <span class="badge ${colorClass} mr-2" style="width: 20px; height: 12px; display: inline-block; border: 1px solid rgba(0,0,0,0.1);"></span>
                    <span>${item.date}: ${item.count.toLocaleString()} stocks (${item.percentage.toFixed(1)}%)${isOther ? ' <small class="text-muted">(values &lt; 2%)</small>' : ''}</span>
                </div>
            `;
        });

        chartContainer.innerHTML = chartHTML;
        legendContainer.innerHTML = legendHTML;

        // Initialize Bootstrap tooltips
        if (typeof $ !== 'undefined' && $.fn.tooltip) {
            $(chartContainer).find('[data-toggle="tooltip"]').tooltip();
        }

        // Handle legend toggle click and update text
        if (legendToggle && typeof $ !== 'undefined') {
            const legendCollapse = document.getElementById('massive-summary-start-date-legend');
            if (legendCollapse) {
                // Remove data-toggle to handle manually
                legendToggle.removeAttribute('data-toggle');
                
                // Track state
                let isExpanded = false;
                
                // Update UI based on state
                const updateToggleUI = () => {
                    const icon = legendToggle.querySelector('i');
                    const textSpan = legendToggle.querySelector('.legend-toggle-text');
                    if (isExpanded) {
                        if (icon) icon.className = 'fas fa-chevron-up';
                        if (textSpan) textSpan.textContent = ' Hide Legend';
                        legendToggle.setAttribute('aria-expanded', 'true');
                    } else {
                        if (icon) icon.className = 'fas fa-chevron-down';
                        if (textSpan) textSpan.textContent = ' Show Legend';
                        legendToggle.setAttribute('aria-expanded', 'false');
                    }
                };
                
                // Listen to Bootstrap collapse events
                $(legendCollapse).on('shown.bs.collapse', function() {
                    isExpanded = true;
                    updateToggleUI();
                });
                $(legendCollapse).on('hidden.bs.collapse', function() {
                    isExpanded = false;
                    updateToggleUI();
                });
                
                // Add click handler - use jQuery collapse method
                $(legendToggle).on('click', function(e) {
                    e.preventDefault();
                    e.stopPropagation();
                    // Check actual DOM state
                    const currentlyExpanded = $(legendCollapse).hasClass('show');
                    if (currentlyExpanded) {
                        $(legendCollapse).collapse('hide');
                    } else {
                        $(legendCollapse).collapse('show');
                    }
                });
                
                // Initialize UI state
                updateToggleUI();
            }
        }
    } catch (error) {
        console.error('Error loading start ingestion date chart:', error);
        chartContainer.innerHTML = '<div class="progress-bar bg-danger" style="width: 100%;">Error loading chart</div>';
        if (legendContainer) {
            legendContainer.innerHTML = '<div class="text-danger">Error: ' + (error.message || 'Unknown error') + '</div>';
        }
    }
}

async function loadMassiveSummaryValidation() {
    const cardElement = document.getElementById('massive-summary-validation-card');
    const cardContainer = cardElement ? cardElement.querySelector('.card') : null;
    const statusElement = document.getElementById('massive-summary-status');
    const errorElement = document.getElementById('massive-summary-error');
    const errorTextElement = document.getElementById('massive-summary-error-text');
    const metricsElement = document.getElementById('massive-summary-metrics');

    const setCardStatus = (statusKey, label, className) => {
        if (statusElement) {
            statusElement.textContent = label;
            statusElement.className = `h6 mb-0 font-weight-bold ${className}`;
        }
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', statusKey);
        }
        if (cardContainer) {
            cardContainer.classList.remove('border-left-primary', 'border-left-success', 'border-left-warning', 'border-left-danger');
            if (statusKey === 'pass') {
                cardContainer.classList.add('border-left-success');
            } else if (statusKey === 'warning') {
                cardContainer.classList.add('border-left-warning');
            } else if (statusKey === 'fail') {
                cardContainer.classList.add('border-left-danger');
            } else {
                cardContainer.classList.add('border-left-primary');
            }
        }
    };

    const formatPercent = (value, decimals = 1) => {
        if (value === null || value === undefined) {
            return 'N/A';
        }
        const numeric = Number(value);
        if (Number.isNaN(numeric)) {
            return 'N/A';
        }
        return `${numeric.toFixed(decimals)}%`;
    };

    const safeInt = (value) => {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : 0;
    };

    try {
        const response = await fetch('/api/data-validation/massive-daily');
        if (!response.ok) {
            throw new Error(`HTTP ${response.status} - ${response.statusText}`);
        }
        const result = await response.json();
        if (!result.success) {
            throw new Error(result.error || 'Error loading massive validation summary');
        }

        const data = result.data || {};
        const totals = data.totals || {};
        const recency = data.recency || {};
        const healthStatus = data.healthStatus || { status: 'unknown', averageCompleteness: null };

        const totalStocks = safeInt(totals.total);
        const okCount = safeInt(totals.okCount);
        const missingCount = safeInt(totals.missingDaysCount);
        const duplicateCount = safeInt(totals.duplicatesCount);
        const anomalyCount = safeInt(totals.anomaliesCount);
        const staleCount = safeInt(totals.staleCount);
        const noDataCount = safeInt(totals.noDataCount);

        if (errorElement) {
            errorElement.classList.add('d-none');
        }
        if (metricsElement) {
            metricsElement.style.display = 'block';
        }

        // Format date as MM/DD/YYYY
        const formatDateMMDDYYYY = (dateString) => {
            if (!dateString) return 'N/A';
            try {
                const date = new Date(dateString + 'T00:00:00Z');
                const month = String(date.getUTCMonth() + 1).padStart(2, '0');
                const day = String(date.getUTCDate()).padStart(2, '0');
                const year = date.getUTCFullYear();
                return `${month}/${day}/${year}`;
            } catch (e) {
                return 'N/A';
            }
        };

        if (totalStocks === 0) {
            setCardStatus('warning', 'No Data', 'text-warning');
            const lastValidationDate = data.lastValidationDate || null;
            document.getElementById('massive-summary-last-validation-header').textContent = formatDateMMDDYYYY(lastValidationDate);
            
            // Set Avg Completeness badge for "No Data" case
            const avgCompletenessBadge = document.getElementById('massive-summary-avg-completeness-badge');
            if (avgCompletenessBadge) {
                avgCompletenessBadge.textContent = 'N/A';
                avgCompletenessBadge.classList.remove('badge-success', 'badge-warning', 'badge-danger', 'badge-secondary');
                avgCompletenessBadge.classList.add('badge-secondary');
            }

            updateSummaryMetrics();
            return;
        }

        // Use healthStatus from API response instead of calculating from error counts
        const statusMap = {
            'healthy': { key: 'pass', label: 'Healthy', className: 'text-success' },
            'warning': { key: 'warning', label: 'Warning', className: 'text-warning' },
            'failure': { key: 'fail', label: 'Failure', className: 'text-danger' },
            'unknown': { key: 'warning', label: 'Unknown', className: 'text-warning' }
        };
        
        const statusInfo = statusMap[healthStatus.status] || statusMap['unknown'];
        setCardStatus(statusInfo.key, statusInfo.label, statusInfo.className);

        // Format and display Last Validation Date in header
        const lastValidationDate = data.lastValidationDate || null;
        document.getElementById('massive-summary-last-validation-header').textContent = formatDateMMDDYYYY(lastValidationDate);

        // Populate Avg Completeness badge with color based on health status
        const avgCompletenessBadge = document.getElementById('massive-summary-avg-completeness-badge');
        if (avgCompletenessBadge) {
            const avgCompleteness = data.averageCompleteness !== null && data.averageCompleteness !== undefined 
                ? Number(data.averageCompleteness) 
                : null;
            const badgeText = avgCompleteness !== null ? formatPercent(avgCompleteness, 2) : 'N/A';
            avgCompletenessBadge.textContent = badgeText;
            
            // Set badge color based on health status
            avgCompletenessBadge.classList.remove('badge-success', 'badge-warning', 'badge-danger', 'badge-secondary');
            if (healthStatus.status === 'healthy') {
                avgCompletenessBadge.classList.add('badge-success');
            } else if (healthStatus.status === 'warning') {
                avgCompletenessBadge.classList.add('badge-warning');
            } else if (healthStatus.status === 'failure') {
                avgCompletenessBadge.classList.add('badge-danger');
            } else {
                avgCompletenessBadge.classList.add('badge-secondary');
            }
        }

        // Load distribution data for bar charts (even if no data, to show empty state)
        loadStartIngestionDateChart();
        loadEndIngestionDateChart();
        loadPercentageChart();

        updateSummaryMetrics();
    } catch (error) {
        console.error('Error loading massive daily summary validation:', error);
        if (statusElement) {
            statusElement.textContent = 'Error';
            statusElement.className = 'h6 mb-0 font-weight-bold text-danger';
        }
        if (metricsElement) {
            metricsElement.style.display = 'none';
        }
        if (errorElement) {
            errorElement.classList.remove('d-none');
            if (errorTextElement) {
                errorTextElement.textContent = error.message || 'Error loading data';
            }
        }
        if (cardElement) {
            cardElement.setAttribute('data-validation-status', 'fail');
        }
        if (cardContainer) {
            cardContainer.classList.remove('border-left-primary', 'border-left-success', 'border-left-warning');
            cardContainer.classList.add('border-left-danger');
        }
        updateSummaryMetrics();
    }
}

// Initialize on page load
document.addEventListener('DOMContentLoaded', () => {
    updateLastUpdatedTimestamp();
    updateSummaryMetrics();
    
    // Load system metrics on page load
    loadSystemMetrics();
    
    // Phase 3.1: Load massive daily summary validation on page load
    loadMassiveSummaryValidation();
    loadMassiveDailyValidation();
    
    // Phase 3.2: Load all critical data table validations on page load
    loadMin20PolygonValidation();
    loadStockDataValidation();
    loadOptionOhlcValidation();
    loadOptionCycleDatesValidation();
    
    // Phase 3.3: Load all calculated/metrics data table validations on page load
    loadStockQualityScoresValidation();
    loadStockPriceLevelScoresValidation();
    loadStockPriceBucketsValidation();
    loadStockPatternsValidation();
    
    // Update timestamp every minute
    setInterval(updateLastUpdatedTimestamp, 60000);
    
    // Set up refresh button click handler
    const refreshBtn = document.getElementById('refresh-all-validations');
    if (refreshBtn) {
        refreshBtn.addEventListener('click', refreshAllValidations);
    }
    const massiveRefreshBtn = document.getElementById('refresh-massive-validation');
    if (massiveRefreshBtn) {
        massiveRefreshBtn.addEventListener('click', async () => {
            massiveRefreshBtn.disabled = true;
            massiveRefreshBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Refreshing...';
            await loadMassiveDailyValidation();
            massiveRefreshBtn.disabled = false;
            massiveRefreshBtn.innerHTML = '<i class="fas fa-sync-alt"></i> Refresh Massive Validation';
        });
    }
    
    // Auto-refresh validation data every 5 minutes
    setInterval(() => {
        loadSystemMetrics();
        loadMassiveSummaryValidation();
        loadMassiveDailyValidation();
        loadMin20PolygonValidation();
        loadStockDataValidation();
        loadOptionOhlcValidation();
        loadOptionCycleDatesValidation();
        loadStockQualityScoresValidation();
        loadStockPriceLevelScoresValidation();
        loadStockPriceBucketsValidation();
        loadStockPatternsValidation();
    }, 5 * 60 * 1000);
});

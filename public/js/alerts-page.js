/**
 * Alerts Page JavaScript
 * Phase 2.6: Full alerts management page
 */

class AlertsPage {
  constructor() {
    this.currentPage = 1;
    this.limit = 50;
    this.sortBy = 'created_at';
    this.sortOrder = 'DESC';
    this.unacknowledgedFirst = true;
    this.paginationData = null;
  }

  /**
   * Initialize alerts page
   */
  async init() {
    await this.loadAlerts();
    this.setupEventListeners();
  }

  /**
   * Setup event listeners
   */
  setupEventListeners() {
    // Sortable headers
    document.querySelectorAll('.sortable-header').forEach(header => {
      header.addEventListener('click', (e) => {
        e.preventDefault();
        const sortBy = header.dataset.sort;
        this.setSort(sortBy);
      });
    });

    // Acknowledge All button
    const acknowledgeAllBtn = document.getElementById('acknowledgeAllBtn');
    if (acknowledgeAllBtn) {
      acknowledgeAllBtn.addEventListener('click', () => {
        this.acknowledgeAllAlerts();
      });
    }

    // Clear All Alerts button
    const clearAllBtn = document.getElementById('clearAllAlertsBtn');
    if (clearAllBtn) {
      clearAllBtn.addEventListener('click', () => {
        this.clearAllAlerts();
      });
    }
  }

  /**
   * Set sorting
   */
  setSort(sortBy) {
    // Toggle order if clicking same column
    if (this.sortBy === sortBy) {
      this.sortOrder = this.sortOrder === 'ASC' ? 'DESC' : 'ASC';
    } else {
      this.sortBy = sortBy;
      this.sortOrder = 'DESC';
    }

    // Don't use unacknowledgedFirst when sorting by acknowledged column
    if (sortBy === 'acknowledged') {
      this.unacknowledgedFirst = false;
    }

    this.loadAlerts();
    this.updateSortIndicators();
  }

  /**
   * Update sort indicators in table headers
   */
  updateSortIndicators() {
    document.querySelectorAll('.sortable-header').forEach(header => {
      const icon = header.querySelector('i');
      if (header.dataset.sort === this.sortBy) {
        icon.className = `fas fa-sort-${this.sortOrder === 'ASC' ? 'up' : 'down'} ml-1`;
        header.classList.add('text-primary');
      } else {
        icon.className = 'fas fa-sort ml-1';
        header.classList.remove('text-primary');
      }
    });
  }

  /**
   * Load alerts from API
   */
  async loadAlerts() {
    try {
      const tbody = document.getElementById('alertsTableBody');
      tbody.innerHTML = '<tr><td colspan="9" class="text-center py-4"><i class="fas fa-spinner fa-spin"></i> Loading alerts...</td></tr>';

      const params = new URLSearchParams({
        page: this.currentPage,
        limit: this.limit,
        sortBy: this.sortBy,
        sortOrder: this.sortOrder,
        unacknowledgedFirst: this.unacknowledgedFirst
      });

      const response = await fetch(`/api/alerts?${params}`, {
        credentials: 'include'
      });

      const result = await response.json();

      if (result.success) {
        this.paginationData = result.pagination;
        this.renderAlerts(result.alerts);
        this.renderPagination();
      } else {
        throw new Error(result.error || 'Failed to load alerts');
      }
    } catch (error) {
      console.error('Error loading alerts:', error);
      const tbody = document.getElementById('alertsTableBody');
      tbody.innerHTML = `<tr><td colspan="9" class="text-center py-4 text-danger">Error loading alerts: ${this.escapeHtml(error.message)}</td></tr>`;
    }
  }

  /**
   * Render alerts in table
   */
  renderAlerts(alerts) {
    const tbody = document.getElementById('alertsTableBody');

    if (alerts.length === 0) {
      tbody.innerHTML = '<tr><td colspan="9" class="text-center py-4 text-muted">No alerts found</td></tr>';
      return;
    }

    tbody.innerHTML = alerts.map(alert => {
      // Status indicator (colored circle)
      const statusColor = alert.acknowledged ? 'text-muted' : 
                         alert.severity === 'critical' ? 'text-danger' :
                         alert.severity === 'warning' ? 'text-warning' : 'text-info';
      const statusIcon = `<i class="fas fa-circle ${statusColor}" title="${alert.acknowledged ? 'Acknowledged' : 'Unacknowledged'}"></i>`;

      // Severity badge
      const severityBadge = alert.severity === 'critical' 
        ? '<span class="badge badge-danger">Critical</span>'
        : alert.severity === 'warning'
        ? '<span class="badge badge-warning">Warning</span>'
        : '<span class="badge badge-info">Info</span>';

      // Created date formatting
      const createdDate = new Date(alert.created_at);
      const dateString = createdDate.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      });

      // Acknowledged status
      const acknowledgedStatus = alert.acknowledged
        ? '<span class="badge badge-success">Acknowledged</span>'
        : '<span class="badge badge-danger">Unacknowledged</span>';

      // Row styling for unacknowledged
      const rowClass = !alert.acknowledged ? 'table-warning font-weight-bold' : '';

      return `
        <tr class="${rowClass}" data-alert-id="${alert.id}">
          <td>${statusIcon}</td>
          <td>${this.escapeHtml(alert.type || '-')}</td>
          <td>${this.escapeHtml(alert.category || '-')}</td>
          <td>${severityBadge}</td>
          <td>${this.escapeHtml(alert.title || '-')}</td>
          <td class="text-wrap" style="max-width: 400px;">${this.escapeHtml(alert.message || '-')}</td>
          <td>${this.escapeHtml(alert.source || '-')}</td>
          <td>${dateString}</td>
          <td>${acknowledgedStatus}</td>
        </tr>
      `;
    }).join('');
  }

  /**
   * Render pagination
   */
  renderPagination() {
    const pagination = document.getElementById('alertsPagination');
    if (!this.paginationData || this.paginationData.totalPages <= 1) {
      pagination.innerHTML = '';
      return;
    }

    const { page, totalPages, hasPrev, hasNext } = this.paginationData;

    let html = '';

    // Previous button
    html += `
      <li class="page-item ${!hasPrev ? 'disabled' : ''}">
        <a class="page-link" href="#" data-page="${page - 1}">Previous</a>
      </li>
    `;

    // Page numbers (show up to 5 pages around current)
    const startPage = Math.max(1, page - 2);
    const endPage = Math.min(totalPages, page + 2);

    if (startPage > 1) {
      html += `<li class="page-item"><a class="page-link" href="#" data-page="1">1</a></li>`;
      if (startPage > 2) {
        html += `<li class="page-item disabled"><span class="page-link">...</span></li>`;
      }
    }

    for (let i = startPage; i <= endPage; i++) {
      html += `
        <li class="page-item ${i === page ? 'active' : ''}">
          <a class="page-link" href="#" data-page="${i}">${i}</a>
        </li>
      `;
    }

    if (endPage < totalPages) {
      if (endPage < totalPages - 1) {
        html += `<li class="page-item disabled"><span class="page-link">...</span></li>`;
      }
      html += `<li class="page-item"><a class="page-link" href="#" data-page="${totalPages}">${totalPages}</a></li>`;
    }

    // Next button
    html += `
      <li class="page-item ${!hasNext ? 'disabled' : ''}">
        <a class="page-link" href="#" data-page="${page + 1}">Next</a>
      </li>
    `;

    pagination.innerHTML = html;

    // Add event listeners to pagination links
    pagination.querySelectorAll('.page-link').forEach(link => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        const page = parseInt(link.dataset.page, 10);
        if (page && page !== this.currentPage) {
          this.currentPage = page;
          this.loadAlerts();
        }
      });
    });
  }

  /**
   * Acknowledge all alerts
   */
  async acknowledgeAllAlerts() {
    if (!confirm('Are you sure you want to acknowledge all alerts? This will mark all unacknowledged alerts as acknowledged.')) {
      return;
    }

    try {
      const response = await fetch('/api/alerts/acknowledge-all', {
        method: 'POST',
        credentials: 'include'
      });

      const result = await response.json();

      if (result.success) {
        alert(`Successfully acknowledged ${result.count} alert(s)`);
        await this.loadAlerts();
        
        // Update topbar badge if alerts.js is loaded
        if (window.alertManagerUI && typeof window.alertManagerUI.updateBadgeCount === 'function') {
          await window.alertManagerUI.updateBadgeCount();
        }
      } else {
        throw new Error(result.error || 'Failed to acknowledge all alerts');
      }
    } catch (error) {
      console.error('Error acknowledging all alerts:', error);
      alert(`Failed to acknowledge all alerts: ${error.message}`);
    }
  }

  /**
   * Clear all alerts (delete all records)
   */
  async clearAllAlerts() {
    if (!confirm('Are you sure you want to delete ALL alerts? This action cannot be undone.')) {
      return;
    }

    if (!confirm('This will permanently delete all alerts from the database. Are you absolutely sure?')) {
      return;
    }

    try {
      const response = await fetch('/api/alerts/clear-all', {
        method: 'DELETE',
        credentials: 'include'
      });

      const result = await response.json();

      if (result.success) {
        alert(`Successfully cleared ${result.count} alert(s)`);
        await this.loadAlerts();
        
        // Update topbar badge if alerts.js is loaded
        if (window.alertManagerUI && typeof window.alertManagerUI.updateBadgeCount === 'function') {
          await window.alertManagerUI.updateBadgeCount();
        }
      } else {
        throw new Error(result.error || 'Failed to clear all alerts');
      }
    } catch (error) {
      console.error('Error clearing all alerts:', error);
      alert(`Failed to clear all alerts: ${error.message}`);
    }
  }

  /**
   * Escape HTML to prevent XSS
   */
  escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }
}

// Initialize on page load
document.addEventListener('DOMContentLoaded', () => {
  window.alertsPage = new AlertsPage();
  window.alertsPage.init();
});


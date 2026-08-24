/**
 * EST Date Utilities - Frontend Module
 * 
 * Provides centralized EST (America/New_York) timezone date operations
 * for consistent date handling across the frontend.
 * 
 * Phase 2: Utility Module Creation
 * 
 * All date operations use 'America/New_York' timezone which automatically
 * handles EST/EDT transitions (daylight saving time).
 * 
 * @module public/js/est-date-utils
 */

const ESTUtils = {
  /**
   * Default date format constant
   */
  DEFAULT_FORMAT: 'YYYY-MM-DD HH:mm:ss',
  
  /**
   * Get current EST time as formatted string
   * @returns {string} Current EST time string
   */
  now: () => {
    return new Date().toLocaleString('en-US', { timeZone: 'America/New_York' });
  },
  
  /**
   * Format a date string in EST timezone
   * @param {string} dateString - Date string to format (ISO string, timestamp, etc.)
   * @param {string|null} format - Format string (optional, uses DEFAULT_FORMAT if null)
   * @returns {string} Formatted date string or 'Invalid Date' if invalid
   */
  format: (dateString, format = null) => {
    if (!dateString) return 'Invalid Date';
    
    try {
      const date = new Date(dateString);
      if (isNaN(date.getTime())) return 'Invalid Date';
      
      // Format options for EST timezone
      const options = {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
      };
      
      const formatted = date.toLocaleString('en-US', options);
      
      // Convert MM/DD/YYYY, HH:MM:SS format to YYYY-MM-DD HH:mm:ss format
      const parts = formatted.match(/(\d{2})\/(\d{2})\/(\d{4}), (\d{2}):(\d{2}):(\d{2})/);
      if (parts) {
        return `${parts[3]}-${parts[1]}-${parts[2]} ${parts[4]}:${parts[5]}:${parts[6]}`;
      }
      
      return formatted;
    } catch (error) {
      console.error('EST date formatting error:', error);
      return 'Invalid Date';
    }
  },
  
  /**
   * Format time only (HH:mm:ss) in EST
   * @param {string} dateString - Date string to format
   * @returns {string} Formatted time string (HH:mm:ss) or 'Invalid Date'
   */
  formatTime: (dateString) => {
    if (!dateString) return 'Invalid Date';
    
    try {
      const date = new Date(dateString);
      if (isNaN(date.getTime())) return 'Invalid Date';
      
      return date.toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
        timeZone: 'America/New_York'
      });
    } catch (error) {
      console.error('EST time formatting error:', error);
      return 'Invalid Date';
    }
  },
  
  /**
   * Format date only (YYYY-MM-DD) in EST
   * @param {string} dateString - Date string to format
   * @returns {string} Formatted date string (YYYY-MM-DD) or 'Invalid Date'
   */
  formatDate: (dateString) => {
    if (!dateString) return 'Invalid Date';
    
    try {
      const date = new Date(dateString);
      if (isNaN(date.getTime())) return 'Invalid Date';
      
      const formatted = date.toLocaleDateString('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      });
      
      // Convert MM/DD/YYYY to YYYY-MM-DD
      const parts = formatted.match(/(\d{2})\/(\d{2})\/(\d{4})/);
      if (parts) {
        return `${parts[3]}-${parts[1]}-${parts[2]}`;
      }
      
      return formatted;
    } catch (error) {
      console.error('EST date formatting error:', error);
      return 'Invalid Date';
    }
  },
  
  /**
   * Get current EST time as Date object
   * @returns {Date} Current EST time as Date object
   */
  nowDate: () => {
    // Create date string in EST, then parse it
    const estString = new Date().toLocaleString('en-US', { timeZone: 'America/New_York' });
    return new Date(estString);
  },
  
  /**
   * Check if a date string is valid
   * @param {string} dateString - Date string to validate
   * @returns {boolean} True if date is valid
   */
  isValid: (dateString) => {
    if (!dateString) return false;
    const date = new Date(dateString);
    return !isNaN(date.getTime());
  },
  
  /**
   * Get timezone label (EST or EDT) for current time
   * @returns {string} 'EST' or 'EDT'
   */
  getTimezoneLabel: () => {
    const now = new Date();
    const estString = now.toLocaleString('en-US', { 
      timeZone: 'America/New_York',
      timeZoneName: 'short'
    });
    
    // Extract timezone abbreviation (EST or EDT)
    const match = estString.match(/\s([A-Z]{3,4})$/);
    return match ? match[1] : 'EST';
  }
};

// Export for use in other scripts
if (typeof module !== 'undefined' && module.exports) {
  module.exports = ESTUtils;
}

// Make available globally
if (typeof window !== 'undefined') {
  window.ESTUtils = ESTUtils;
}


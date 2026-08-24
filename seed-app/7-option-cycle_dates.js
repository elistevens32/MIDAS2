const path = require('path');
const pool = require('../config/dbConfig');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const crypto = require('crypto');

// Utility function to get the third Friday of the month
const getThirdFriday = (year, month) => {
    const date = new Date(year, month, 1);
    const day = date.getDay();
    const thirdFriday = 15 + (12 - day) % 7;
    date.setDate(thirdFriday);
    return date;
};

// Utility function to calculate the Monday after a given date
const getMondayAfterDate = (date) => {
    const dayOfWeek = date.getDay();
    const offsetToMonday = dayOfWeek === 0 ? 1 : 8 - dayOfWeek; // If Sunday, move to next day; otherwise, adjust to next Monday
    date.setDate(date.getDate() + offsetToMonday);
    return date;
};

// Generate a hashed ID
const generateHashedId = () => {
    return crypto.randomBytes(8).toString('hex'); // Generate a 16-character hashed ID
};

const fetchAndStoreOptionCycleDates = async () => {
    const client = await pool.connect();
    try {
        // Get current date and calculate 6 months into the future
        const now = new Date();
        const futureDate = new Date(now);
        futureDate.setMonth(futureDate.getMonth() + 6);

        // Loop over the months from September 2019 to 6 months into the future
        for (let year = 2019; year <= futureDate.getFullYear(); year++) {
            for (let month = (year === 2019 ? 8 : 0); month <= 11; month++) {
                if (year === futureDate.getFullYear() && month > futureDate.getMonth()) break;

                const thirdFridayDate = getThirdFriday(year, month);
                const dateId = generateHashedId();

                console.log(`Year: ${year}, Month: ${month + 1}, 3rd Friday: ${thirdFridayDate.toISOString().split('T')[0]}, ID: ${dateId}`);

                // Calculate the "Month X Open" dates
                const monthOpenDates = [];
                for (let i = 1; i <= 12; i++) {
                    const pastMonthDate = new Date(year, month - i, 1);
                    const thirdFridayPastMonth = getThirdFriday(pastMonthDate.getFullYear(), pastMonthDate.getMonth());
                    monthOpenDates.push(getMondayAfterDate(thirdFridayPastMonth));
                }

                // Insert the data into the option_cycle_dates table
                const insertQuery = `
                    INSERT INTO option_cycle_dates (date_id, year, month, third_friday, month_1_open, month_2_open, month_3_open, month_4_open, month_5_open, month_6_open, month_7_open, month_8_open, month_9_open, month_10_open, month_11_open, month_12_open, created_at)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, NOW())
                    ON CONFLICT (year, month) DO NOTHING;
                `;
                await client.query(insertQuery, [
                    dateId,
                    year,
                    month + 1, // Month in SQL is 1-based, so we add 1 to the 0-based JS month
                    thirdFridayDate.toISOString().split('T')[0],
                    monthOpenDates[0].toISOString().split('T')[0],
                    monthOpenDates[1].toISOString().split('T')[0],
                    monthOpenDates[2].toISOString().split('T')[0],
                    monthOpenDates[3].toISOString().split('T')[0],
                    monthOpenDates[4].toISOString().split('T')[0],
                    monthOpenDates[5].toISOString().split('T')[0],
                    monthOpenDates[6].toISOString().split('T')[0],
                    monthOpenDates[7].toISOString().split('T')[0],
                    monthOpenDates[8].toISOString().split('T')[0],
                    monthOpenDates[9].toISOString().split('T')[0],
                    monthOpenDates[10].toISOString().split('T')[0],
                    monthOpenDates[11].toISOString().split('T')[0]
                ]);
            }
        }

        console.log("Option cycle dates have been stored.");
    } catch (error) {
        console.error('Error fetching or storing option cycle dates:', error);
    } finally {
        client.release();
    }
};

fetchAndStoreOptionCycleDates();
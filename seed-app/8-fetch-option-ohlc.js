require('dotenv').config();
const { Pool } = require('pg');
const { v4: uuidv4 } = require('uuid');
const pool = require('../config/dbConfig'); // Adjust the path to your config file if necessary

const START_DATE = '2019-09-20'; // Start date for fetching data

const calculateOHLCData = async () => {
    const client = await pool.connect();
    try {
        // Step 1: Get a list of stocks with high_priority set to true
        const highPriorityStocksQuery = `
            SELECT id, ticker
            FROM stock_data
            WHERE high_priority = true
        `;
        const highPriorityStocksResult = await client.query(highPriorityStocksQuery);
        const highPriorityStocks = highPriorityStocksResult.rows;

        // Step 2: Get all third_friday dates from option_cycle_dates before today
        const cycleDatesQuery = `
            SELECT third_friday
            FROM option_cycle_dates
            WHERE third_friday <= CURRENT_DATE
            ORDER BY third_friday ASC
        `;
        const cycleDatesResult = await client.query(cycleDatesQuery);
        const cycleDates = cycleDatesResult.rows.map(row => row.third_friday);

        // Step 3: Ensure the first date range starts from September 20th, 2019
        cycleDates.unshift(new Date('2019-09-20'));

        // Step 4: Cycle through each high-priority stock
        for (const stock of highPriorityStocks) {
            const stockId = stock.id;
            const ticker = stock.ticker;
            let nullCounter = 0;  // Counter for consecutive null values

            for (let i = 0; i < cycleDates.length - 1; i++) {
                const startDate = cycleDates[i];
                const endDate = cycleDates[i + 1];

                console.log(`Checking data for stock_id ${stockId} (${ticker}) between ${startDate} and ${endDate}`);

                // Step 5: Find MAX high and MIN low between startDate and endDate for the current stock
                const ohlcQuery = `
                    SELECT MAX(high) AS max_high, MIN(low) AS min_low
                    FROM daily_massive_stock_history
                    WHERE stock_id = $1 AND trade_date >= $2 AND trade_date < $3
                `;
                const ohlcResult = await client.query(ohlcQuery, [stockId, startDate, endDate]);

                console.log(`Result for stock_id ${stockId} between ${startDate} and ${endDate}:`, ohlcResult.rows);

                if (ohlcResult.rows.length > 0) {
                    const row = ohlcResult.rows[0];
                    const highPrice = row.max_high;
                    const lowPrice = row.min_low;

                    if (highPrice === null || lowPrice === null) {
                        nullCounter++;
                        console.log(`Skipping insertion for stock_id ${stockId} (${ticker}) between ${startDate} and ${endDate} due to null values.`);
                        if (nullCounter >= 3) {
                            console.log(`Skipping further processing for stock_id ${stockId} (${ticker}) due to 3 consecutive null values.`);
                            break;  // Skip the rest of the date ranges for this stock
                        }
                        continue;
                    }

                    // Reset the null counter if valid data is found
                    nullCounter = 0;

                    const ohlcId = uuidv4();

                    // Step 6: Insert the data into the option_ohlc_data table (without open_price and close_price)
                    const insertQuery = `
                        INSERT INTO option_ohlc_data (ohlc_id, stock_id, date_recorded, high_price, low_price)
                        VALUES ($1, $2, $3, $4, $5)
                    `;
                    await client.query(insertQuery, [
                        ohlcId,
                        stockId,
                        startDate,
                        highPrice,
                        lowPrice
                    ]);

                    console.log(`Inserted OHLC data for stock_id ${stockId} (${ticker}) between ${startDate} and ${endDate}`);
                } else {
                    nullCounter++;
                    console.log(`No data found for stock_id ${stockId} (${ticker}) between ${startDate} and ${endDate}.`);
                    if (nullCounter >= 3) {
                        console.log(`Skipping further processing for stock_id ${stockId} (${ticker}) due to 3 consecutive null values.`);
                        break;  // Skip the rest of the date ranges for this stock
                    }
                }
            }
        }
    } catch (error) {
        console.error('Error calculating OHLC data:', error);
    } finally {
        client.release();
    }
};

calculateOHLCData();
require('dotenv').config();
const { Pool } = require('pg');
const pool = require('../config/dbConfig'); // Adjust the path to your config file if necessary

const calculateAndStoreAverages = async () => {
    const client = await pool.connect();
    try {
        // Step 1: Get all unique stock_ids from the option_ohlc_data table
        const stockIdsQuery = `
            SELECT DISTINCT stock_id
            FROM option_ohlc_data
        `;
        const stockIdsResult = await client.query(stockIdsQuery);
        const stockIds = stockIdsResult.rows.map(row => row.stock_id);

        // Step 2: Loop through each stock_id and calculate/store averages
        for (const stockId of stockIds) {
            console.log(`Processing stock_id: ${stockId}`);

            const query = `
                SELECT date_recorded, range_value
                FROM option_ohlc_data
                WHERE stock_id = $1
                ORDER BY date_recorded ASC
            `;
            const result = await client.query(query, [stockId]);

            const records = result.rows.map(row => ({
                date: row.date_recorded,
                range: parseFloat(row.range_value)
            }));

            for (let i = 0; i < records.length; i++) {
                const date = records[i].date;
                let avg36 = null, avg24 = null, avg12 = null;

                if (i >= 35) {
                    avg36 = records.slice(i - 35, i + 1)
                                   .reduce((sum, record) => sum + record.range, 0) / 36;
                    avg36 = parseFloat(avg36.toFixed(2));
                }

                if (i >= 23) {
                    avg24 = records.slice(i - 23, i + 1)
                                   .reduce((sum, record) => sum + record.range, 0) / 24;
                    avg24 = parseFloat(avg24.toFixed(2));
                }

                if (i >= 11) {
                    avg12 = records.slice(i - 11, i + 1)
                                   .reduce((sum, record) => sum + record.range, 0) / 12;
                    avg12 = parseFloat(avg12.toFixed(2));
                }

                if (avg36 !== null || avg24 !== null || avg12 !== null) {
                    const updateQuery = `
                        UPDATE option_ohlc_data
                        SET avg_range_cycles_36 = $2, avg_range_cycles_24 = $3, avg_range_cycles_12 = $4
                        WHERE stock_id = $1 AND date_recorded = $5
                    `;
                    await client.query(updateQuery, [stockId, avg36, avg24, avg12, date]);
                    console.log(`Updated record for stock_id: ${stockId} and date: ${date} with 36-month avg: ${avg36}, 24-month avg: ${avg24}, 12-month avg: ${avg12}`);
                }
            }
        }
    } catch (error) {
        console.error('Error calculating and storing averages:', error);
    } finally {
        client.release();
    }
};

calculateAndStoreAverages();
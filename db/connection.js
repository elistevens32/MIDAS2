const { Client } = require('pg');

// Create a new PostgreSQL client
const client = new Client({
    user: 'your_username',
    host: 'your_host',
    database: 'your_database',
    password: 'your_password',
    port: 'your_port',
});

// Connect to the database
client.connect()
    .then(() => console.log('Connected to the database'))
    .catch(err => console.error('Connection error', err));

// Export the client for use in other modules
module.exports = client;

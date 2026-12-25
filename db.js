const { Pool } = require("pg");

// The connection string comes from an environment variable, not from the code
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
pool.on("error", err => console.error("Database error:", err.message));

// Creates the tables on first start; ON DELETE CASCADE removes linked comments and likes
async function createTables() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS blog_users (
            id SERIAL PRIMARY KEY, name VARCHAR(80) NOT NULL, email VARCHAR(150) UNIQUE NOT NULL,
            password VARCHAR(100) NOT NULL, role VARCHAR(10) NOT NULL DEFAULT 'user');
        CREATE TABLE IF NOT EXISTS blog_posts (
            id SERIAL PRIMARY KEY, user_id INT NOT NULL REFERENCES blog_users(id) ON DELETE CASCADE,
            title VARCHAR(150) NOT NULL, content TEXT NOT NULL, category VARCHAR(30) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT now());
        CREATE TABLE IF NOT EXISTS blog_comments (
            id SERIAL PRIMARY KEY, post_id INT NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
            user_id INT NOT NULL REFERENCES blog_users(id) ON DELETE CASCADE,
            body VARCHAR(1000) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
        CREATE TABLE IF NOT EXISTS blog_likes (
            post_id INT REFERENCES blog_posts(id) ON DELETE CASCADE,
            user_id INT REFERENCES blog_users(id) ON DELETE CASCADE,
            PRIMARY KEY (post_id, user_id));`);
}

module.exports = { pool, createTables };

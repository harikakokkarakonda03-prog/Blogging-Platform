require("dotenv").config();
const path = require("path");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { rateLimit } = require("express-rate-limit");
const { pool, createTables } = require("./db");

const SECRET = process.env.JWT_SECRET;
if (!SECRET || !process.env.DATABASE_URL) throw new Error("Set DATABASE_URL and JWT_SECRET");
const ADMIN = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
const CATEGORIES = ["Technology", "Education", "Lifestyle", "Travel", "Food", "Other"];

const app = express();
app.set("trust proxy", 1); // Render sits in front of the app
app.use(express.json({ limit: "100kb" }));
app.use(express.static(path.join(__dirname, "public")));

const query = async (sql, values) => (await pool.query(sql, values)).rows;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const text = (value, max, label) => {
    const v = typeof value === "string" ? value.trim() : "";
    if (!v || v.length > max) fail(400, `Enter a valid ${label} (up to ${max} characters)`);
    return v;
};
const id = value => (/^\d{1,9}$/.test(value) ? Number(value) : fail(404, "Not found"));

// Reads the login cookie and loads the user's current role from the database
app.use("/api", async (req, res, next) => {
    const token = /(?:^|; )token=([^;]+)/.exec(req.headers.cookie || "")?.[1];
    try {
        const data = token && jwt.verify(token, SECRET);
        if (data) req.user = (await query("SELECT id, name, email, role FROM blog_users WHERE id=$1", [data.id]))[0];
    } catch { /* expired or invalid token: treated as logged out */ }
    next();
});
const auth = (req, res, next) => req.user ? next() : res.status(401).json({ error: "Please log in first" });
// Role check: the owner of an item or an admin may change it
const canChange = (user, ownerId) => user.id === ownerId || user.role === "admin";

function login(res, user) {
    res.cookie("token", jwt.sign({ id: user.id }, SECRET, { expiresIn: "1d" }),
        { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 86400000 });
    res.json({ id: user.id, name: user.name, email: user.email, role: user.role });
}

// Slows down password guessing
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, message: { error: "Too many tries. Wait 15 minutes." } });

app.post("/api/register", limiter, async (req, res) => {
    const name = text(req.body?.name, 80, "name");
    const email = text(req.body.email, 150, "email").toLowerCase();
    const { password, confirm } = req.body;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400, "Enter a valid email");
    if (typeof password !== "string" || password.length < 8 || password.length > 72) fail(400, "Password must be 8 to 72 characters");
    if (password !== confirm) fail(400, "Passwords do not match");
    const rows = await query(
        "INSERT INTO blog_users(name,email,password,role) VALUES($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING RETURNING *",
        [name, email, await bcrypt.hash(password, 12), email === ADMIN ? "admin" : "user"]);
    if (!rows[0]) fail(409, "This email is already registered");
    login(res, rows[0]);
});

app.post("/api/login", limiter, async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    const [user] = await query("SELECT * FROM blog_users WHERE email=$1", [email]);
    if (!user || !(await bcrypt.compare(String(req.body.password || ""), user.password))) fail(401, "Wrong email or password");
    login(res, user);
});

app.post("/api/logout", (req, res) => res.clearCookie("token").json({}));
app.get("/api/me", (req, res) => res.json(req.user || null));

// Shared query: post details with author, like count and comment count
const POSTS = `SELECT p.*, u.name AS author,
    (SELECT count(*)::int FROM blog_likes l WHERE l.post_id=p.id) AS likes,
    (SELECT count(*)::int FROM blog_comments c WHERE c.post_id=p.id) AS comments,
    EXISTS(SELECT 1 FROM blog_likes l WHERE l.post_id=p.id AND l.user_id=$1) AS liked
    FROM blog_posts p JOIN blog_users u ON u.id=p.user_id`;

// Search by words and filter by category or author
app.get("/api/posts", async (req, res) => {
    const search = String(req.query.search || "").slice(0, 100).replace(/[\\%_]/g, "\\$&");
    res.json(await query(`${POSTS}
        WHERE (p.title ILIKE $2 OR p.content ILIKE $2) AND ($3='' OR p.category=$3) AND ($4=0 OR p.user_id=$4)
        ORDER BY p.created_at DESC LIMIT 100`,
        [req.user?.id || 0, `%${search}%`, String(req.query.category || ""), req.query.mine && req.user ? req.user.id : 0]));
});

async function findPost(req) {
    const [post] = await query(`${POSTS} WHERE p.id=$2`, [req.user?.id || 0, id(req.params.id)]);
    return post || fail(404, "Post not found");
}

app.get("/api/posts/:id", async (req, res) => {
    const post = await findPost(req);
    const comments = await query(`SELECT c.*, u.name AS author FROM blog_comments c
        JOIN blog_users u ON u.id=c.user_id WHERE post_id=$1 ORDER BY c.id`, [post.id]);
    res.json({ post, list: comments });
});

const postFields = body => [
    text(body?.title, 150, "title"),
    text(body.content, 20000, "content"),
    CATEGORIES.includes(body.category) ? body.category : fail(400, "Choose a category")];

app.post("/api/posts", auth, async (req, res) => {
    const [post] = await query("INSERT INTO blog_posts(title,content,category,user_id) VALUES($1,$2,$3,$4) RETURNING id",
        [...postFields(req.body), req.user.id]);
    res.status(201).json(post);
});

app.put("/api/posts/:id", auth, async (req, res) => {
    const post = await findPost(req);
    if (!canChange(req.user, post.user_id)) fail(403, "You cannot edit this post");
    await query("UPDATE blog_posts SET title=$1, content=$2, category=$3 WHERE id=$4", [...postFields(req.body), post.id]);
    res.json({ id: post.id });
});

app.delete("/api/posts/:id", auth, async (req, res) => {
    const post = await findPost(req);
    if (!canChange(req.user, post.user_id)) fail(403, "You cannot delete this post");
    await query("DELETE FROM blog_posts WHERE id=$1", [post.id]);
    res.json({});
});

// Clicking like again removes the like
app.post("/api/posts/:id/like", auth, async (req, res) => {
    const post = await findPost(req);
    await query(post.liked ? "DELETE FROM blog_likes WHERE post_id=$1 AND user_id=$2"
        : "INSERT INTO blog_likes VALUES($1,$2) ON CONFLICT DO NOTHING", [post.id, req.user.id]);
    res.json({});
});

app.post("/api/posts/:id/comments", auth, async (req, res) => {
    const post = await findPost(req);
    await query("INSERT INTO blog_comments(post_id,user_id,body) VALUES($1,$2,$3)",
        [post.id, req.user.id, text(req.body?.body, 1000, "comment")]);
    res.status(201).json({});
});

async function findComment(req) {
    const [c] = await query("SELECT * FROM blog_comments WHERE id=$1", [id(req.params.id)]);
    if (!c) fail(404, "Comment not found");
    if (!canChange(req.user, c.user_id)) fail(403, "You cannot change this comment");
    return c;
}

app.put("/api/comments/:id", auth, async (req, res) => {
    const c = await findComment(req);
    await query("UPDATE blog_comments SET body=$1 WHERE id=$2", [text(req.body?.body, 1000, "comment"), c.id]);
    res.json({});
});

app.delete("/api/comments/:id", auth, async (req, res) => {
    const c = await findComment(req);
    await query("DELETE FROM blog_comments WHERE id=$1", [c.id]);
    res.json({});
});

// One place for all errors, so internal details are never shown to users
app.use((err, req, res, next) => {
    if (!err.status) console.error(err);
    res.status(err.status || 500).json({ error: err.status ? err.message : "Something went wrong" });
});

createTables().then(() => {
    const port = process.env.PORT || 5000;
    app.listen(port, () => console.log("Server running on port " + port));
}).catch(err => { console.error("Database connection failed:", err.message); process.exit(1); });

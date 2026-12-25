const CATEGORIES = ["Technology", "Education", "Lifestyle", "Travel", "Food", "Other"];
const view = document.getElementById("view");
let me = null;

// Builds elements safely: user text is added as text, never as HTML
function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(Boolean));
    return node;
}

async function api(path, method = "GET", data) {
    const res = await fetch("/api/" + path, { method, headers: { "Content-Type": "application/json" }, body: data && JSON.stringify(data) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || "Something went wrong");
    return out;
}

let timer;
function toast(message) {
    const t = document.getElementById("toast");
    t.textContent = message;
    t.style.display = "block";
    clearTimeout(timer);
    timer = setTimeout(() => (t.style.display = "none"), 4000);
}

const button = (label, action, className = "") =>
    el("button", { type: "button", textContent: label, className, onclick: () => Promise.resolve(action()).catch(e => toast(e.message)) });
const link = (label, href) => el("a", { textContent: label, href });
const go = hash => (location.hash === hash ? render() : (location.hash = hash));
const date = d => new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const options = (select, list) => list.forEach(([label, value]) => select.append(new Option(label, value)));

function form(fields, submitLabel, onSubmit) {
    const f = el("form");
    for (const field of fields) f.append(el("label", { htmlFor: field.node.id, textContent: field.label }), field.node);
    const submit = el("button", { textContent: submitLabel });
    f.append(el("div", { className: "row" }, submit));
    f.onsubmit = async e => {
        e.preventDefault();
        submit.disabled = true; // prevents double submits
        try { await onSubmit(Object.fromEntries(new FormData(f))); }
        catch (err) { toast(err.message); }
        submit.disabled = false;
    };
    return f;
}
const input = (label, name, props = {}, tag = "input") => ({ label, node: el(tag, { id: name, name, required: true, ...props }) });

function nav() {
    const bar = document.getElementById("nav");
    bar.textContent = "";
    bar.append(link("Home", "#home"));
    if (!me) return bar.append(link("Log in", "#login"), link("Register", "#register"));
    bar.append(link("Write", "#write"), link("My profile", "#profile"),
        button("Log out", async () => { await api("logout", "POST"); me = null; go("#home"); }, "light"));
}

function card(post) {
    const excerpt = post.content.length > 140 ? post.content.slice(0, 140) + "…" : post.content;
    return el("article", { className: "card" },
        el("span", { className: "tag", textContent: post.category }),
        el("h3", {}, link(post.title, "#post/" + post.id)),
        el("p", { className: "meta", textContent: `${post.author} · ${date(post.created_at)}` }),
        el("p", { textContent: excerpt }),
        el("p", { className: "meta", textContent: `❤ ${post.likes}   💬 ${post.comments}` }));
}
const grid = posts => posts.length ? el("div", { className: "grid" }, ...posts.map(card)) : el("p", { textContent: "No posts found." });

const pages = {
    async home() {
        const search = el("input", { placeholder: "Search posts…", ariaLabel: "Search posts" });
        const category = el("select", { ariaLabel: "Category" });
        options(category, [["All categories", ""], ...CATEGORIES.map(c => [c, c])]);
        const results = el("div");
        let latest = 0;
        const load = async () => {
            const mine = ++latest; // ignores slower, older searches
            const posts = await api("posts?" + new URLSearchParams({ search: search.value, category: category.value }));
            if (mine === latest) results.replaceChildren(grid(posts));
        };
        let wait;
        search.oninput = () => { clearTimeout(wait); wait = setTimeout(load, 300); };
        category.onchange = load;
        await load();
        return [el("h1", { textContent: "Read, write and share ideas" }), el("div", { className: "filters" }, search, category), results];
    },

    async post(postId) {
        const { post, list } = await api("posts/" + postId);
        const allowed = owner => me && (me.id === owner || me.role === "admin");
        const needLogin = () => (me ? false : (go("#login"), true));
        const actions = el("div", { className: "row" },
            button((post.liked ? "❤ Liked " : "♡ Like ") + post.likes, async () => {
                if (needLogin()) return;
                await api(`posts/${post.id}/like`, "POST"); await render();
            }, "light"),
            allowed(post.user_id) && button("Edit", () => go("#write/" + post.id), "light"),
            allowed(post.user_id) && button("Delete", async () => {
                if (!confirm("Delete this post?")) return;
                await api("posts/" + post.id, "DELETE"); go("#home");
            }, "danger"));

        const comments = list.map(c => {
            const body = el("p", { textContent: c.body });
            const box = el("div", { className: "comment" },
                el("p", { className: "meta", textContent: `${c.author} · ${date(c.created_at)}` }), body);
            if (allowed(c.user_id)) box.append(el("div", { className: "row" },
                button("Edit", () => body.replaceWith(form([input("Edit comment", "body", { value: c.body, maxLength: 1000 }, "textarea")],
                    "Save", async data => { await api("comments/" + c.id, "PUT", data); await render(); })), "light"),
                button("Delete", async () => {
                    if (!confirm("Delete this comment?")) return;
                    await api("comments/" + c.id, "DELETE"); await render();
                }, "danger")));
            return box;
        });

        return [el("article", { className: "card" },
            el("span", { className: "tag", textContent: post.category }),
            el("h1", { textContent: post.title }),
            el("p", { className: "meta", textContent: `${post.author} · ${date(post.created_at)}` }),
            el("div", { className: "body", textContent: post.content }), actions,
            el("h2", { textContent: `Comments (${list.length})` }), ...comments,
            me ? form([input("Add a comment", "body", { maxLength: 1000 }, "textarea")], "Comment",
                async data => { await api(`posts/${post.id}/comments`, "POST", data); await render(); })
                : el("p", {}, link("Log in to comment", "#login")))];
    },

    async write(postId) {
        if (!me) return go("#login");
        const old = postId ? (await api("posts/" + postId)).post : null;
        const category = input("Category", "category", {}, "select");
        options(category.node, CATEGORIES.map(c => [c, c]));
        const fields = [input("Title", "title", { maxLength: 150, value: old?.title || "" }), category,
            input("Content", "content", { rows: 12, maxLength: 20000, value: old?.content || "" }, "textarea")];
        if (old) category.node.value = old.category;
        return [el("div", { className: "card" }, el("h1", { textContent: old ? "Edit post" : "Write a new post" }),
            form(fields, old ? "Save changes" : "Publish", async data => {
                const saved = await api(old ? "posts/" + old.id : "posts", old ? "PUT" : "POST", data);
                go("#post/" + saved.id);
            }))];
    },

    async profile() {
        if (!me) return go("#login");
        const posts = await api("posts?mine=1");
        return [el("div", { className: "card" }, el("h1", { textContent: me.name }),
            el("p", { textContent: me.email }), el("span", { className: "tag", textContent: me.role }),
            el("p", { className: "meta", textContent: `${posts.length} posts · ${posts.reduce((s, p) => s + p.likes, 0)} likes received` })),
            el("h2", { textContent: "My posts" }), grid(posts)];
    },

    login: () => authPage("Log in", "login", [
        input("Email", "email", { type: "email" }),
        input("Password", "password", { type: "password" })]),

    register: () => authPage("Create account", "register", [
        input("Name", "name", { maxLength: 80 }),
        input("Email", "email", { type: "email" }),
        input("Password (at least 8 characters)", "password", { type: "password", minLength: 8, maxLength: 72 }),
        input("Confirm password", "confirm", { type: "password" })])
};

function authPage(title, path, fields) {
    return [el("div", { className: "card narrow" }, el("h1", { textContent: title }),
        form(fields, title, async data => { me = await api(path, "POST", data); go("#home"); }))];
}

// Shows the page named in the address, for example #post/3
let current = 0;
async function render() {
    const turn = ++current;
    const [name, arg] = location.hash.slice(1).split("/");
    try {
        me = await api("me");
        nav();
        const nodes = await (pages[name] || pages.home)(arg);
        if (nodes && turn === current) view.replaceChildren(...nodes);
    } catch (e) { toast(e.message); }
}
window.onhashchange = render;
render();

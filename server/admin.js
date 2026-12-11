const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const authRateLimit = require("./middleware/authRateLimit");

const { readCookie } = require("./auth");
const { isVercel, requireAdminOrigin } = require("./middleware/requestOrigin");

const router = express.Router();
const cookieName = "pawaidAdminSession";
const audience = "pawaid-admin";
const maxAge = 2 * 60 * 60 * 1000;

function cookieOptions() {
    return { httpOnly: true, secure: isVercel() || process.env.NODE_ENV === "production", sameSite: "strict", path: "/" };
}

router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
});

router.post("/login", requireAdminOrigin, authRateLimit("admin-login", 5), async (req, res) => {
    const { username, password } = req.body ?? {};
    const invalid = () => res.status(401).json({ message: "Invalid username or password" });
    if (
        typeof username !== "string" || !username || Buffer.byteLength(username, "utf8") > 254 ||
        typeof password !== "string" || !password || Buffer.byteLength(password, "utf8") > 72
    ) return invalid();

    if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD_HASH || !process.env.ADMIN_JWT_SECRET || process.env.ADMIN_JWT_SECRET === process.env.JWT_SECRET) {
        return res.status(503).json({ message: "Authentication is temporarily unavailable." });
    }

    try {
        const passwordMatches = await bcrypt.compare(password, process.env.ADMIN_PASSWORD_HASH);
        if (username !== process.env.ADMIN_USERNAME || !passwordMatches) return invalid();
        const token = jwt.sign({ role: "admin" }, process.env.ADMIN_JWT_SECRET, {
            algorithm: "HS256", audience, expiresIn: "2h"
        });
        res.cookie(cookieName, token, { ...cookieOptions(), maxAge });
        return res.json({ username: process.env.ADMIN_USERNAME });
    } catch {
        return res.status(503).json({ message: "Authentication is temporarily unavailable." });
    }
});

function requireAdmin(req, res, next) {
    res.set("Cache-Control", "no-store");
    const token = readCookie(req, cookieName);
    if (!token) return res.status(401).json({ message: "Authentication required" });

    try {
        if (!process.env.ADMIN_JWT_SECRET || process.env.ADMIN_JWT_SECRET === process.env.JWT_SECRET) {
            return res.status(503).json({ message: "Authentication is temporarily unavailable." });
        }
        const decoded = jwt.verify(token, process.env.ADMIN_JWT_SECRET, {
            algorithms: ["HS256"], audience
        });
        if (decoded.role !== "admin") return res.status(403).json({ message: "Admin access required" });
    } catch {
        return res.status(401).json({ message: "Invalid or expired session" });
    }

    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    return requireAdminOrigin(req, res, next);
}

router.get("/me", requireAdmin, (req, res) => res.json({ username: process.env.ADMIN_USERNAME }));
router.post("/logout", requireAdminOrigin, (req, res) => {
    res.clearCookie(cookieName, cookieOptions());
    return res.sendStatus(204);
});

module.exports = { router, requireAdmin };

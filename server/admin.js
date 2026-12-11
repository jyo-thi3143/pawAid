const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const authRateLimit = require("./middleware/authRateLimit");

const router = express.Router();

router.post("/login", authRateLimit("admin-login", 5), async (req, res) => {
    const { username, password } = req.body ?? {};
    const invalid = () => res.status(401).json({ message: "Invalid username or password" });
    if (
        typeof username !== "string" || !username || Buffer.byteLength(username, "utf8") > 254 ||
        typeof password !== "string" || !password || Buffer.byteLength(password, "utf8") > 72
    ) return invalid();

    if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD_HASH || !process.env.JWT_SECRET) {
        return res.status(503).json({ message: "Authentication is temporarily unavailable." });
    }

    try {
        const passwordMatches = await bcrypt.compare(password, process.env.ADMIN_PASSWORD_HASH);
        if (username !== process.env.ADMIN_USERNAME || !passwordMatches) return invalid();
        const token = jwt.sign({ role: "admin" }, process.env.JWT_SECRET, { expiresIn: "2h" });
        return res.json({ token });
    } catch {
        return res.status(503).json({ message: "Authentication is temporarily unavailable." });
    }
});

function requireAdmin(req, res, next) {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return res.status(401).json({
            message: "Authentication required"
        });
    }

    const token = authHeader.split(" ")[1];

    try {
        const decoded = jwt.verify(
            token,
            process.env.JWT_SECRET
        );

        if (decoded.role !== "admin") {
            return res.status(403).json({
                message: "Admin access required"
            });
        }

        next();
    } catch (error) {
        return res.status(401).json({
            message: "Invalid or expired token"
        });
    }
}

module.exports = { router, requireAdmin };
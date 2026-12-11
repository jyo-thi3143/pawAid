const express = require("express");
const bcrypt = require("bcryptjs");
const User = require("../models/User");
const authRateLimit = require("../middleware/authRateLimit");
const { clearUserCookie, requireUser, safeUser, setUserCookie } = require("../auth");

const router = express.Router();
const USERNAME_PATTERN = /^[A-Za-z0-9_.-]{3,30}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72;

router.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});

function signupError(message) {
  return { message };
}

router.post("/signup", authRateLimit("signup", 5), async (req, res) => {
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? req.body
    : {};
  const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const confirmPassword = typeof body.confirmPassword === "string" ? body.confirmPassword : "";

  if (!username || !email || !password || !confirmPassword) {
    return res.status(400).json(signupError("Username, email, password, and password confirmation are required."));
  }
  if (!USERNAME_PATTERN.test(username)) {
    return res.status(400).json(signupError("Username must be 3–30 characters using letters, numbers, dots, underscores, or hyphens."));
  }
  if (Buffer.byteLength(email, "utf8") > 254 || !EMAIL_PATTERN.test(email)) {
    return res.status(400).json(signupError("Enter a valid email address."));
  }
  if (
    password.length < MIN_PASSWORD_LENGTH || Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES ||
    Buffer.byteLength(confirmPassword, "utf8") > MAX_PASSWORD_BYTES
  ) {
    return res.status(400).json(signupError("Password must be at least 8 characters and no more than 72 bytes."));
  }
  if (password !== confirmPassword) {
    return res.status(400).json(signupError("Password confirmation does not match."));
  }

  try {
    if (await User.findOne({ username }).select("_id")) {
      return res.status(409).json(signupError("That username is already in use."));
    }
    if (await User.findOne({ email }).select("_id")) {
      return res.status(409).json(signupError("That email is already in use."));
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({ username, email, passwordHash, role: "user" });
    setUserCookie(res, user);
    return res.status(201).json(safeUser(user));
  } catch (error) {
    if (error.code === 11000) {
      if (error.keyPattern?.username) return res.status(409).json(signupError("That username is already in use."));
      if (error.keyPattern?.email) return res.status(409).json(signupError("That email is already in use."));
      return res.status(409).json(signupError("An account with those details already exists."));
    }
    return res.status(500).json(signupError("We could not create your account right now. Please try again."));
  }
});

router.post("/login", authRateLimit("user-login", 10), async (req, res) => {
  const body = req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? req.body
    : {};
  const identifierValue = body.identifier ?? body.username ?? body.email;
  const identifier = typeof identifierValue === "string" ? identifierValue.trim() : "";
  const normalizedIdentifier = identifier.toLowerCase();
  const password = typeof body.password === "string" ? body.password : "";

  if (!identifier || Buffer.byteLength(identifier, "utf8") > 254 || !password ||
      Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    return res.status(401).json({ message: "Invalid username/email or password." });
  }

  try {
    const user = await User.findOne({
      $or: [
        // Include the original value for accounts created before username
        // normalization was added, plus the normalized value for new accounts.
        { username: { $in: [...new Set([identifier, normalizedIdentifier])] } },
        { email: normalizedIdentifier }
      ]
    }).select("username email role passwordHash");

    if (!user || user.role !== "user" || !user.passwordHash || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ message: "Invalid username/email or password." });
    }

    setUserCookie(res, user);
    return res.status(200).json(safeUser(user));
  } catch (error) {
    return res.status(500).json({ message: "We could not log you in right now. Please try again." });
  }
});

router.get("/me", requireUser, (req, res) => {
  res.status(200).json(req.user);
});

router.post("/logout", (req, res) => {
  clearUserCookie(res);
  res.status(200).json({ message: "You are now logged out." });
});

module.exports = router;

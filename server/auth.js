const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const User = require("./models/User");
const { isVercel } = require("./middleware/requestOrigin");

const USER_COOKIE_NAME = "pawaidUserSession";
const LEGACY_USER_COOKIE_PATH = "/api/auth";
const USER_AUDIENCE = "pawaid-user";
const USER_SESSION_SECONDS = 2 * 60 * 60;

function userCookieOptions() {
  return {
    httpOnly: true,
    secure: isVercel() || process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: USER_SESSION_SECONDS * 1000
  };
}

function clearUserCookie(res) {
  const { maxAge, ...options } = userCookieOptions();
  res.clearCookie(USER_COOKIE_NAME, options);
  res.clearCookie(USER_COOKIE_NAME, { ...options, path: LEGACY_USER_COOKIE_PATH });
}

function readCookie(req, cookieName) {
  const cookieHeader = req.headers.cookie || "";

  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== cookieName) continue;

    const value = part.slice(separator + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return "";
    }
  }

  return "";
}

function createUserToken(user) {
  if (!process.env.JWT_SECRET) throw new Error("Authentication is unavailable");

  return jwt.sign(
    { id: String(user._id), role: "user" },
    process.env.JWT_SECRET,
    { algorithm: "HS256", audience: USER_AUDIENCE, expiresIn: USER_SESSION_SECONDS }
  );
}

function setUserCookie(res, user) {
  const token = createUserToken(user);
  const { maxAge, ...options } = userCookieOptions();
  res.clearCookie(USER_COOKIE_NAME, { ...options, path: LEGACY_USER_COOKIE_PATH });
  res.cookie(USER_COOKIE_NAME, token, { ...options, maxAge });
}

function safeUser(user) {
  return {
    id: String(user._id),
    username: user.username,
    email: user.email,
    role: "user"
  };
}

async function requireUser(req, res, next) {
  const token = readCookie(req, USER_COOKIE_NAME);
  if (!token) {
    return res.status(401).json({ message: "Please log in to continue." });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ["HS256"], audience: USER_AUDIENCE });
    if (decoded.role !== "user" || !mongoose.isValidObjectId(decoded.id)) {
      clearUserCookie(res);
      return res.status(401).json({ message: "Your session is invalid. Please log in again." });
    }

    const user = await User.findById(decoded.id).select("_id username email role");
    if (!user || user.role !== "user") {
      clearUserCookie(res);
      return res.status(401).json({ message: "Your session is invalid. Please log in again." });
    }

    req.user = safeUser(user);
    return next();
  } catch (error) {
    clearUserCookie(res);
    if (error.name === "TokenExpiredError" || error.name === "JsonWebTokenError") {
      return res.status(401).json({ message: "Your session has expired. Please log in again." });
    }
    return res.status(500).json({ message: "Unable to verify your session." });
  }
}

module.exports = {
  USER_COOKIE_NAME,
  clearUserCookie,
  createUserToken,
  readCookie,
  requireUser,
  safeUser,
  setUserCookie,
  userCookieOptions
};

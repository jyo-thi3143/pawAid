function isVercel() {
  return process.env.VERCEL === "1" || Boolean(process.env.VERCEL_ENV);
}

function isSameOrigin(req, origin) {
  const scheme = isVercel() || req.secure ? "https" : "http";
  try {
    return Boolean(origin) && origin === new URL(`${scheme}://${req.get("host")}`).origin;
  } catch {
    return false;
  }
}

function requireAdminOrigin(req, res, next) {
  if (req.get("x-pawaid-admin") !== "1" || !isSameOrigin(req, req.get("origin"))) {
    return res.status(403).json({ message: "Request origin could not be verified." });
  }
  return next();
}

module.exports = { isVercel, isSameOrigin, requireAdminOrigin };

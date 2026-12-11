const errorTypes = new Set([
  "Error", "TypeError", "ValidationError", "MongooseError", "MongooseServerSelectionError",
  "MongoServerError", "MongoNetworkError", "MongoNetworkTimeoutError", "MongoServerSelectionError",
  "MongoPoolClearedError", "MongoWaitQueueTimeoutError", "MongoNotConnectedError",
  "MongoTransactionError", "MongoTopologyClosedError", "MongoWriteConcernError",
  "StripeAPIError", "StripeAuthenticationError", "StripeConnectionError", "StripeIdempotencyError",
  "StripeInvalidRequestError", "StripePermissionError", "StripeRateLimitError", "StripeCardError"
]);

const errorCodes = new Set([
  "STRIPE_KEY_MISSING", "STRIPE_TEST_KEY_REQUIRED", "STRIPE_WEBHOOK_SECRET_INVALID",
  "CLIENT_URL_INVALID", "MONGO_URI_MISSING", "ERR_INVALID_URL",
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN",
  "api_key_expired", "secret_key_required", "permission_denied", "parameter_invalid_integer",
  "parameter_invalid_empty", "parameter_missing", "parameter_unknown", "url_invalid",
  "amount_too_small", "amount_too_large", "resource_missing", "rate_limit",
  "idempotency_key_in_use", "account_invalid"
]);

const stripeParams = new Set([
  "currency", "customer_email", "expires_at", "line_items", "mode", "success_url", "cancel_url"
]);

function logServerFailure(event, error, context) {
  const fields = { event, ...context, nodeVersion: process.version };
  // Never serialize error messages, stacks, response bodies, request headers or causes.
  fields.errorType = [error?.type, error?.name].find(type => errorTypes.has(type)) || "UnknownError";
  if (Number.isSafeInteger(error?.code) || errorCodes.has(error?.code)) fields.code = error.code;

  if (fields.errorType.startsWith("Stripe")) {
    if (Number.isInteger(error.statusCode) && error.statusCode >= 400 && error.statusCode <= 599) {
      fields.upstreamHttpStatus = error.statusCode;
    }
    if (stripeParams.has(error.param) ||
        (typeof error.param === "string" && /^line_items\[\d{1,3}\](?:\[price_data\])?\[(quantity|unit_amount|currency)\]$/.test(error.param))) {
      fields.stripeParameter = error.param;
    }
    if (typeof error.requestId === "string" && /^req_[A-Za-z0-9]{8,64}$/.test(error.requestId)) {
      fields.stripeRequestId = error.requestId;
    }
  }

  if (Array.isArray(error?.errorLabels)) {
    const labels = ["TransientTransactionError", "UnknownTransactionCommitResult", "RetryableWriteError"]
      .filter(label => error.errorLabels.includes(label));
    if (labels.length) fields.transactionLabels = labels;
  }
  console.error(JSON.stringify(fields));
}

module.exports = { logServerFailure };

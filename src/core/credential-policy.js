"use strict";
const { constantTimeEqual, normalizeAuthorization } = require("./device-auth");
function credentialPolicy(env) {
  const serviceToken = String(env.STS_SERVICE_API_TOKEN || "").trim();
  const legacyToken = String(env.API_TOKEN || "").trim();
  if (serviceToken && constantTimeEqual(serviceToken, legacyToken)) {
    throw new Error("Service and legacy device credentials must differ");
  }
  return {
    serviceToken, legacyToken,
    allowLegacy: String(env.STS_ALLOW_LEGACY_DEVICE_API_TOKEN).toLowerCase() === "true",
  };
}
function authorizeService(policy, authorization) {
  return constantTimeEqual(normalizeAuthorization(authorization), policy.serviceToken);
}
module.exports = { credentialPolicy, authorizeService };

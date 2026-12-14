const { config } = require("./config");

// The two portal calls this backend makes: sign-in, and the signed-in user's Tally connections.
// Nothing else is called on the portal.

function portalError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

async function portalFetch(pathname, options = {}) {
  let response;
  try {
    response = await fetch(`${config.portalApiBase}${pathname}`, {
      ...options,
      signal: AbortSignal.timeout(config.portalTimeoutMs)
    });
  } catch (error) {
    const code = error.name === "TimeoutError" ? "PORTAL_TIMEOUT" : "PORTAL_UNREACHABLE";
    throw portalError(502, code, "The portal could not be reached. Try again shortly.");
  }
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
}

function portalMessage(body, fallback) {
  return body?.message || body?.error || fallback;
}

/** POST /login → { token, email, name }. Wrong credentials → 401 with the portal's message. */
async function login(email, password) {
  const { status, body } = await portalFetch("/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  if (status === 400 || status === 401 || status === 403 || status === 404 || status === 422) {
    throw portalError(401, "LOGIN_FAILED", portalMessage(body, "Email or password is incorrect"));
  }
  if (status !== 200 || !body?.token) {
    throw portalError(502, "PORTAL_ERROR", portalMessage(body, "The portal sign-in did not work"));
  }
  return {
    token: body.token,
    email: body.email || email,
    name: body.name || body.user?.name || null
  };
}

function toLocation(connection) {
  return {
    locId: Number(connection.id),
    name: connection.name || `Location ${connection.id}`,
    isActive: connection.isActive === true,
    status: connection.status ?? null,
    statusMessage: connection.statusMessage ?? null
  };
}

/** GET /tally/connections/all with the user's token → the user's locations. 401 → session expired. */
async function listLocations(token) {
  const { status, body } = await portalFetch("/tally/connections/all", {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (status === 401 || status === 403) {
    throw portalError(401, "SESSION_EXPIRED", "Your session has ended. Sign in again.");
  }
  if (status !== 200 || !Array.isArray(body?.data?.connections)) {
    throw portalError(502, "PORTAL_ERROR", portalMessage(body, "Could not read your locations from the portal"));
  }
  return body.data.connections
    .map(toLocation)
    .filter((location) => Number.isSafeInteger(location.locId) && location.locId > 0);
}

module.exports = { login, listLocations };

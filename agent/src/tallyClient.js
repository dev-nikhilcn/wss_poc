const { config } = require("./config");
const { getRuntimeSettings } = require("./runtimeSettings");

function resolveTallyUrl(options = {}) {
  if (options.tallyUrl) {
    return options.tallyUrl;
  }
  return getRuntimeSettings().tallyUrl || config.tallyUrl;
}

async function checkTallyOnline(options = {}) {
  const tallyUrl = resolveTallyUrl(options);
  const timeoutMs = options.timeoutMs || 5000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    await fetch(tallyUrl, {
      method: "GET",
      signal: controller.signal
    });
    return {
      ok: true,
      online: true,
      tallyUrl,
      durationMs: Date.now() - startedAt,
      error: null
    };
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    if (error.name === "AbortError") {
      return {
        ok: false,
        online: false,
        tallyUrl,
        durationMs,
        error: `Tally timeout after ${timeoutMs}ms`
      };
    }

    const code = error.cause?.code || error.code;
    if (code === "ECONNREFUSED" || code === "ENOTFOUND" || code === "EHOSTUNREACH") {
      return {
        ok: false,
        online: false,
        tallyUrl,
        durationMs,
        error: error.message || "Tally offline"
      };
    }

    // Same idea as TestingAgent verifyTallyConnection: reachable enough if not refused.
    return {
      ok: true,
      online: true,
      tallyUrl,
      durationMs,
      error: null
    };
  } finally {
    clearTimeout(timer);
  }
}

async function postXmlToTally(xml, options = {}) {
  const tallyUrl = resolveTallyUrl(options);
  const timeoutMs = options.timeoutMs || config.tallyTimeoutMs;
  const body = String(xml || "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();

  try {
    const response = await fetch(tallyUrl, {
      method: "POST",
      headers: {
        "Content-Type": "text/xml; charset=utf-8"
      },
      body,
      signal: controller.signal
    });

    const responseText = await response.text();
    const durationMs = Date.now() - startedAt;

    if (!response.ok) {
      return {
        ok: false,
        error: `Tally HTTP ${response.status}`,
        xml: responseText,
        durationMs,
        tallyUrl
      };
    }

    return {
      ok: true,
      xml: responseText,
      durationMs,
      tallyUrl
    };
  } catch (error) {
    const durationMs = Date.now() - startedAt;
    const message =
      error.name === "AbortError"
        ? `Tally timeout after ${timeoutMs}ms`
        : error.message || "Tally request failed";

    return {
      ok: false,
      error: message,
      xml: "",
      durationMs,
      tallyUrl
    };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  postXmlToTally,
  checkTallyOnline,
  resolveTallyUrl
};

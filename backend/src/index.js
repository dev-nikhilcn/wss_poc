const express = require("express");
const cors = require("cors");
const { config } = require("./config");
const { createRouter } = require("./routes");
const { createValidateStubRouter } = require("./validateStub");

const app = express();

// Optional URL prefix (e.g. /wss_poc/wss_backend) for hosts like cPanel/Passenger
// that forward the full public path instead of stripping it.
const basePath = (process.env.BASE_PATH || "").replace(/\/+$/, "");
if (basePath) {
  app.use((req, _res, next) => {
    const url = req.url || "/";
    if (url === basePath || url.startsWith(`${basePath}/`) || url.startsWith(`${basePath}?`)) {
      req.url = url.slice(basePath.length) || "/";
      if (req.url.startsWith("?")) req.url = `/${req.url}`;
    }
    next();
  });
}

app.use(cors());
app.use(express.json({ limit: "20mb" }));
app.use(express.text({ type: ["text/*", "application/xml"], limit: "20mb" }));
if (config.validateStub) {
  app.use("/api", createValidateStubRouter());
  console.log("[backend] VALIDATE STUB enabled at /api/agent-relay/validate (development only)");
}
app.use("/api", createRouter());

app.get("/", (_req, res) => {
  res.json({
    ok: true,
    service: "backend",
    hint: "Use /api/health, /api/agents, POST /api/agents/:id/tally"
  });
});

app.listen(config.port, () => {
  console.log(`[backend] listening on http://127.0.0.1:${config.port}`);
  console.log(`[backend] relay -> ${config.relayHttpUrl}`);
});

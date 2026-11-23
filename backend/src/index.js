const express = require("express");
const cors = require("cors");
const { config } = require("./config");
const { createRouter } = require("./routes");

const app = express();
app.use(cors());
app.use(express.json({ limit: "20mb" }));
app.use(express.text({ type: ["text/*", "application/xml"], limit: "20mb" }));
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

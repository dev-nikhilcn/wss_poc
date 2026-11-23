const express = require("express");
const { getHealth, listAgents, postTally, getTallyStatus } = require("./tallyController");

function createRouter() {
  const router = express.Router();

  router.get("/health", getHealth);
  router.get("/agents", listAgents);
  router.get("/agents/:id/tally-status", getTallyStatus);
  router.post("/agents/:id/tally", postTally);

  return router;
}

module.exports = { createRouter };

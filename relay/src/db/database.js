const mysql = require("mysql2/promise");
const { config } = require("../config");
const { logger } = require("../utils/logger");

let pool = null;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS agent_bindings (
    tally_loc_id        BIGINT UNSIGNED  NOT NULL PRIMARY KEY,
    status              ENUM('approved','pending','rejected','revoked') NOT NULL,
    reason_code         VARCHAR(40)      NULL,
    message             VARCHAR(500)     NULL,
    machine_id          CHAR(64)         NULL,
    install_id          CHAR(36)         NULL,
    mac                 VARCHAR(32)      NULL,
    tally_serial_no     VARCHAR(40)      NULL,
    tally_account_id    VARCHAR(190)     NULL,
    username            VARCHAR(190)     NULL,
    user_id             BIGINT UNSIGNED  NULL,
    org_id              BIGINT UNSIGNED  NULL,
    hostname            VARCHAR(120)     NULL,
    os                  VARCHAR(120)     NULL,
    device_type         ENUM('desktop','server') NULL,
    agent_version       VARCHAR(40)      NULL,
    approved_at         DATETIME(3)      NULL,
    recheck_due_at      DATETIME(3)      NULL,
    grace_until         DATETIME(3)      NULL,
    last_validated_at   DATETIME(3)      NULL,
    last_connected_at   DATETIME(3)      NULL,
    last_ip             VARCHAR(45)      NULL,
    created_at          DATETIME(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at          DATETIME(3)      NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_recheck (status, recheck_due_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  `CREATE TABLE IF NOT EXISTS agent_events (
    id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    tally_loc_id  BIGINT UNSIGNED NULL,
    event         VARCHAR(40)     NOT NULL,
    machine_id    CHAR(64)        NULL,
    install_id    CHAR(36)        NULL,
    ip            VARCHAR(45)     NULL,
    detail        JSON            NULL,
    created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_loc_time (tally_loc_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  `CREATE TABLE IF NOT EXISTS request_log (
    id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    request_id    CHAR(36)        NOT NULL,
    tally_loc_id  BIGINT UNSIGNED NOT NULL,
    method        VARCHAR(8)      NOT NULL,
    path          VARCHAR(200)    NOT NULL,
    status        SMALLINT        NULL,
    source        ENUM('agent','relay') NULL,
    bytes         BIGINT UNSIGNED NULL,
    duration_ms   INT UNSIGNED    NULL,
    requested_by  BIGINT UNSIGNED NULL,
    created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_loc_time (tally_loc_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`
];

function getPool() {
  if (!pool) {
    if (!config.db.database || !config.db.user) {
      throw new Error("Database is not configured (DB_NAME / DB_USER)");
    }
    pool = mysql.createPool({
      ...config.db,
      waitForConnections: true,
      connectionLimit: 10,
      // Store and read DATETIME as UTC so recheck times do not shift with the server's zone.
      timezone: "Z",
      dateStrings: false,
      connectTimeout: 10000
    });
    // Column defaults (created_at) use the session zone: keep it UTC like the values we write.
    pool.pool.on("connection", (connection) => connection.query("SET time_zone = '+00:00'"));
  }
  return pool;
}

async function query(sql, params = []) {
  const [rows] = await getPool().execute(sql, params);
  return rows;
}

async function migrate() {
  for (const statement of SCHEMA) {
    await getPool().query(statement);
  }
  logger.info("Database ready", { database: config.db.database });
}

async function closePool() {
  if (pool) {
    const closing = pool;
    pool = null;
    await closing.end();
  }
}

module.exports = {
  getPool,
  query,
  migrate,
  closePool
};

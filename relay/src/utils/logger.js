function stamp() {
  return new Date().toISOString();
}

function log(level, message, meta) {
  if (meta !== undefined) {
    console.log(`[${stamp()}] [${level}] ${message}`, meta);
    return;
  }
  console.log(`[${stamp()}] [${level}] ${message}`);
}

const logger = {
  info: (message, meta) => log("info", message, meta),
  warn: (message, meta) => log("warn", message, meta),
  error: (message, meta) => log("error", message, meta)
};

module.exports = { logger };

/*
 * Compatibility shim — implementation lives in @remote-typist/human-input.
 * Friend installs may vendor the package next to the extension.
 */
try {
  module.exports = require("@remote-typist/human-input");
} catch (_) {
  module.exports = require("./vendor/human-input");
}

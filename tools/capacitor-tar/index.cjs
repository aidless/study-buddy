// Capacitor 6 reads the default export. tar 8 exposes extract by name.
// Keep this adapter local to the CLI until it switches to the named import.
const { extract } = require('node-tar');
module.exports = { extract };

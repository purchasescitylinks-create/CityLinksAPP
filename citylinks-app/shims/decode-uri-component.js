// query-string calls require('decode-uri-component') as a function, but the
// patched version is an ES module with a default export.
module.exports = require('decode-uri-component').default;

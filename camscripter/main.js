// Root entry point for the CamScripter package (FW10 build).
//
// CamScripter always runs the package's root main.js directly and ignores
// package.json's "main" field -- unlike the Native-SDK ACAP build (FW11/12),
// which launches via the `axis_mcp` shell launcher exec'ing bundled Node and
// reads package.json's "main": "dist/bootstrap.js".
//
// Everything else (dist/bootstrap.js and all of src/, compiled) is identical
// between the two builds -- this file is the only "entry" difference.
require('./dist/bootstrap.js');

const path = require('path');
const { load } = require('@expo/env');

// Automatically load environment variables from the single backend .env file
try {
  load(path.resolve(__dirname, '../citylinks-backend'));
} catch (e) {}

// Learn more https://docs.expo.io/guides/customizing-metro

const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require("nativewind/metro");

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

const decodeShim = path.resolve(__dirname, 'shims/decode-uri-component.js');
const defaultResolve = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'decode-uri-component' && context.originModulePath !== decodeShim) {
    return { type: 'sourceFile', filePath: decodeShim };
  }
  return (defaultResolve ?? context.resolveRequest)(context, moduleName, platform);
};

// 1 rem is 16, as on the website, so p-4 is the same 16 as a padding of 16 in code (the default here is 14).
module.exports = withNativeWind(config, { input: "./app/global.css", inlineRem: 16 });

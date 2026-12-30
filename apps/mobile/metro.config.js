const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
const folder = `${__dirname}/schools/${process.env.SCHOOL ?? "demo-abc"}`;
const before = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, name, platform) => {
  const next = before ?? context.resolveRequest;
  return next(context, name.replace(/^@school(?=\/)/, folder), platform);
};
module.exports = config;

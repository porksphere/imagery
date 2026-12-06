// The app's version is the repository's, written once in the root package.json (docs/RELEASES.md →
// Numbers). CI stamps each build's own number over it; a development run shows this one.
module.exports = ({ config }) => ({ ...config, version: require('../../package.json').version })

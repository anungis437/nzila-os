const path = require('node:path')
const { registerMigration } = require('./migration-registration.cjs')
const [, , tag, note, purpose, introducedBy] = process.argv
const result = registerMigration({ root: path.resolve(__dirname, '../../../..'), stream: 'platform', tag, note, purpose, introducedBy })
console.log('registered', result.tag, result.sha256)

const path = require('node:path')
const { registerMigration } = require('./migration-registration.cjs')
const [, , tag, note, introducedBy] = process.argv
const result = registerMigration({ root: path.resolve(__dirname, '../../../..'), stream: 'scoped', tag, note, introducedBy })
console.log('registered', result.tag, result.sha256)

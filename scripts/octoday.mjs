#!/usr/bin/env node

const [command] = process.argv.splice(2, 1)

switch (command) {
  case undefined:
  case '-h':
  case '--help':
    console.log('OctoDay\n\nUsage: octoday <dev | start | storage:compact>')
    break
  case 'dev':
    await import('./dev.ts')
    break
  case 'start':
    await import('../server/index.ts')
    break
  case 'storage:compact':
    await import('./compact-storage.ts')
    break
  default:
    console.error(`Unknown OctoDay command: ${command}. Run octoday --help for available commands.`)
    process.exitCode = 1
}

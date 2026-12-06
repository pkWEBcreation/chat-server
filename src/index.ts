import { safeError } from './config'
import { start } from './server'

start()
  .then(({ port }) => {
    console.log(`Chat server listening on ${port}`)
  })
  .catch((err) => {
    console.error(safeError(err))
    process.exit(1)
  })

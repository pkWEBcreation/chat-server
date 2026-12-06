import type { IncomingMessage, ServerResponse } from 'http'
import { safeError } from '../src/config'
import { connectDb, createApp } from '../src/server'

const app = createApp()
let database: Promise<void> | null = null

function connect() {
  if (!database) {
    database = connectDb('chat').catch((err) => {
      database = null
      throw err
    })
  }
  return database
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    await connect()
  } catch (err) {
    console.error(safeError(err))
    if (!res.headersSent) {
      res.statusCode = 500
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ error: 'Cannot reach the database' }))
    }
    return
  }
  app(req, res)
}

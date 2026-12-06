import fs from 'fs'
import path from 'path'
import dotenv from 'dotenv'

let loaded = false

export function loadEnv() {
  if (loaded) return
  loaded = true
  for (const rel of ['.env', '../.env', '../../.env']) {
    const file = path.resolve(process.cwd(), rel)
    if (fs.existsSync(file)) dotenv.config({ path: file })
  }
}

export function safeError(err: unknown) {
  const message = err instanceof Error ? err.message : 'Unexpected error'
  return message.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, 'mongodb://***')
}

export function getConfig() {
  loadEnv()
  const mongoUri = process.env.MONGO_URI || process.env.MONGODB_URI
  if (!mongoUri) {
    throw new Error('Set MONGO_URI in the root .env file')
  }
  const port = Number(process.env.PORT || 4000)
  if (!Number.isFinite(port)) {
    throw new Error('PORT must be a number')
  }
  return {
    mongoUri,
    port,
    jwtSecret: process.env.JWT_SECRET || 'dev-only-change-me',
  }
}

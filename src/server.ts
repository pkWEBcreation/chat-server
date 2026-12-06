import http from 'http'
import express, { type NextFunction, type Request, type Response } from 'express'
import cors from 'cors'
import mongoose from 'mongoose'
import { Server } from 'socket.io'
import { getConfig, safeError } from './config'
import { User } from './models/User'
import { Friendship } from './models/Friendship'
import { Message } from './models/Message'
import authRoutes from './routes/auth'
import friendRoutes from './routes/friends'
import messageRoutes from './routes/messages'
import mediaRoutes from './routes/media'
import { attachSocket } from './socket'
import './types'

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.use(cors())
  app.use(express.json())
  app.get('/health', (_req, res) => {
    res.json({ ok: true })
  })
  app.use('/auth', authRoutes)
  app.use('/friends', friendRoutes)
  app.use('/messages', messageRoutes)
  app.use('/media', mediaRoutes)
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' })
  })
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(safeError(err))
    if (res.headersSent) return
    res.status(500).json({ error: 'Something went wrong' })
  })
  return app
}

export async function connectDb(dbName: string) {
  const { mongoUri } = getConfig()
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === dbName) return
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect()

  let last: unknown
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await mongoose.connect(mongoUri, { dbName, serverSelectionTimeoutMS: 15000 })
      await Promise.all([User.init(), Friendship.init(), Message.init()])
      return
    } catch (err) {
      last = err
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
  }
  throw last
}

export async function start(port = getConfig().port, dbName = 'chat') {
  await connectDb(dbName)
  const app = createApp()
  const httpServer = http.createServer(app)
  const io = new Server(httpServer, { cors: { origin: '*' } })
  attachSocket(io)

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject)
    httpServer.listen(port, '0.0.0.0', () => resolve())
  })

  const address = httpServer.address()
  const bound = typeof address === 'object' && address ? address.port : port

  return {
    port: bound,
    url: `http://127.0.0.1:${bound}`,
    async stop(options?: { drop?: boolean }) {
      await new Promise<void>((resolve) => {
        io.close(() => resolve())
      })
      if (options?.drop) {
        if (mongoose.connection.name !== 'chat_test') {
          throw new Error(`Refusing to drop database ${mongoose.connection.name}`)
        }
        await mongoose.connection.dropDatabase()
      }
      if (mongoose.connection.readyState !== 0) await mongoose.disconnect()
    },
  }
}

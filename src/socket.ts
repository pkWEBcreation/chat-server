import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import type { Server, Socket } from 'socket.io'
import { getConfig } from './config'
import { User } from './models/User'
import { areFriends, friendIds } from './services/pair'
import { createDirectMessage, markDelivered, pendingDeliveries, type MessageDto } from './services/messages'

type Signal = {
  to?: unknown
  callId?: unknown
  type?: unknown
  sdp?: unknown
  candidate?: unknown
  reason?: unknown
}

const online = new Map<string, Set<string>>()
const lastSeen = new Map<string, string>()
let ioRef: Server | null = null

export function getIo() {
  return ioRef
}

export function isOnline(userId: string) {
  return (online.get(userId)?.size ?? 0) > 0
}

function presenceOf(userId: string) {
  const connected = isOnline(userId)
  return { userId, online: connected, lastSeen: connected ? null : lastSeen.get(userId) ?? null }
}

function emitTo(io: Server, userId: string, event: string, payload: unknown) {
  const sockets = online.get(userId)
  if (!sockets || sockets.size === 0) return false
  for (const socketId of sockets) io.to(socketId).emit(event, payload)
  return true
}

export function notifyRead(senderId: string, ids: string[], readAt: string, by: string) {
  const io = ioRef
  if (!io || ids.length === 0) return
  emitTo(io, senderId, 'message:read', { ids, readAt, by })
}

export function announcePresence(a: string, b: string) {
  const io = ioRef
  if (!io) return
  emitTo(io, a, 'presence', presenceOf(b))
  emitTo(io, b, 'presence', presenceOf(a))
}

async function broadcastPresence(io: Server, userId: string) {
  const payload = presenceOf(userId)
  const friends = await friendIds(userId)
  for (const friendId of friends) emitTo(io, friendId, 'presence', payload)
}

export async function publishMessage(io: Server, message: MessageDto) {
  let next = message
  if (isOnline(message.recipientId) && !message.deliveredAt) {
    const deliveredAt = await markDelivered(message.id)
    next = { ...message, deliveredAt }
  }
  emitTo(io, next.recipientId, 'message:new', next)
  emitTo(io, next.senderId, 'message:new', next)
  return next
}

function readString(value: unknown, max = 80) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > max) return null
  return trimmed
}

export function attachSocket(io: Server) {
  ioRef = io
  io.use((socket, next) => {
    const header = socket.handshake.headers.authorization
    const raw =
      (typeof socket.handshake.auth?.token === 'string' && socket.handshake.auth.token) ||
      (typeof header === 'string' && header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '')
    if (!raw) {
      next(new Error('Unauthorized'))
      return
    }
    try {
      const decoded = jwt.verify(raw, getConfig().jwtSecret)
      if (typeof decoded === 'string' || typeof decoded.sub !== 'string' || !decoded.sub) {
        next(new Error('Unauthorized'))
        return
      }
      socket.data.userId = decoded.sub
      next()
    } catch {
      next(new Error('Unauthorized'))
    }
  })

  io.on('connection', (socket: Socket) => {
    const userId = String(socket.data.userId)
    const mine = online.get(userId) ?? new Set<string>()
    const first = mine.size === 0
    mine.add(socket.id)
    online.set(userId, mine)

    if (first) void broadcastPresence(io, userId)
    void friendIds(userId).then((ids) => {
      socket.emit(
        'presence:list',
        ids.map((id) => presenceOf(id)),
      )
    })
    void pendingDeliveries(userId).then((groups) => {
      for (const group of groups) {
        emitTo(io, group.senderId, 'message:delivered', { ids: group.ids, deliveredAt: group.deliveredAt })
      }
    })

    socket.on('disconnect', () => {
      const set = online.get(userId)
      set?.delete(socket.id)
      if (set && set.size === 0) {
        online.delete(userId)
        lastSeen.set(userId, new Date().toISOString())
        void broadcastPresence(io, userId)
      }
    })

    socket.on('typing', (payload: { to?: unknown; active?: unknown }) => {
      const to = readString(payload?.to, 40)
      if (!to || !mongoose.isValidObjectId(to) || to === userId) return
      void areFriends(userId, to).then((friends) => {
        if (!friends) return
        emitTo(io, to, 'typing', { from: userId, active: payload.active === true })
      })
    })

    socket.on('message:send', async (payload: { recipientId?: unknown; text?: unknown }, ack?: (result: unknown) => void) => {
      if (typeof payload?.text !== 'string' || typeof payload.recipientId !== 'string') {
        ack?.({ error: 'Invalid message' })
        return
      }
      const result = await createDirectMessage(userId, payload.recipientId, payload.text)
      if ('error' in result) {
        ack?.({ error: result.error })
        return
      }
      const message = await publishMessage(io, result.message)
      ack?.({ message })
    })

    socket.on('call:invite', (payload: Signal) => {
      void relayCall(io, socket, userId, 'call:invite', payload, true)
    })
    socket.on('call:accept', (payload: Signal) => {
      void relayCall(io, socket, userId, 'call:accept', payload, false)
    })
    socket.on('call:reject', (payload: Signal) => {
      void relayCall(io, socket, userId, 'call:reject', payload, false)
    })
    socket.on('call:offer', (payload: Signal) => {
      void relayCall(io, socket, userId, 'call:offer', payload, false)
    })
    socket.on('call:answer', (payload: Signal) => {
      void relayCall(io, socket, userId, 'call:answer', payload, false)
    })
    socket.on('call:ice', (payload: Signal) => {
      void relayCall(io, socket, userId, 'call:ice', payload, false)
    })
    socket.on('call:end', (payload: Signal) => {
      void relayCall(io, socket, userId, 'call:end', payload, false)
    })
  })
}

async function relayCall(io: Server, socket: Socket, userId: string, event: string, payload: Signal, isInvite: boolean) {
  const callId = readString(payload?.callId)
  const to = readString(payload?.to, 40)
  if (!callId || !to || !mongoose.isValidObjectId(to) || to === userId) {
    socket.emit('call:error', { callId: callId ?? '', error: 'Invalid call' })
    return
  }
  if (isInvite && payload.type !== 'audio' && payload.type !== 'video') {
    socket.emit('call:error', { callId, error: 'Invalid call' })
    return
  }
  if (!(await areFriends(userId, to))) {
    socket.emit('call:error', { callId, error: 'Not friends' })
    return
  }

  const body: Record<string, unknown> = { callId, from: userId }
  if (isInvite) {
    const user = await User.findById(userId).select('username')
    body.type = payload.type
    body.from = { id: userId, username: user?.username ?? 'Friend' }
  }
  if (payload.sdp !== undefined) body.sdp = payload.sdp
  if (payload.candidate !== undefined) body.candidate = payload.candidate
  if (typeof payload.reason === 'string') body.reason = payload.reason.slice(0, 40)

  const delivered = emitTo(io, to, event, body)
  if (isInvite && !delivered) socket.emit('call:unavailable', { callId, to })
}

import mongoose from 'mongoose'
import { Message } from '../models/Message'
import { User } from '../models/User'
import { areFriends } from './pair'

export type AttachmentDto = {
  fileId: string
  name: string
  mime: string
  size: number
  kind: 'image' | 'video' | 'audio' | 'file'
}

export type MessageDto = {
  id: string
  senderId: string
  recipientId: string
  text: string
  createdAt: string
  deliveredAt: string | null
  readAt: string | null
  attachment: AttachmentDto | null
}

type AttachmentRecord = {
  fileId: string
  name: string
  mime: string
  size: number
  kind: AttachmentDto['kind']
}

function toAttachment(value: AttachmentRecord | null | undefined): AttachmentDto | null {
  if (!value) return null
  return {
    fileId: value.fileId,
    name: value.name,
    mime: value.mime,
    size: value.size,
    kind: value.kind,
  }
}

export function messagePreview(message: { text?: string | null; attachment?: AttachmentRecord | null }) {
  const text = message.text?.trim() ?? ''
  if (text) return text
  if (message.attachment?.kind === 'image') return 'Photo'
  if (message.attachment?.kind === 'video') return 'Video'
  if (message.attachment?.kind === 'audio') return 'Audio'
  if (message.attachment) return message.attachment.name || 'File'
  return ''
}

export function toMessage(message: {
  _id: unknown
  sender: unknown
  recipient: unknown
  text?: string | null
  createdAt: Date
  deliveredAt?: Date | null
  readAt?: Date | null
  attachment?: AttachmentRecord | null
}): MessageDto {
  return {
    id: String(message._id),
    senderId: String(message.sender),
    recipientId: String(message.recipient),
    text: message.text ?? '',
    createdAt: new Date(message.createdAt).toISOString(),
    deliveredAt: message.deliveredAt ? new Date(message.deliveredAt).toISOString() : null,
    readAt: message.readAt ? new Date(message.readAt).toISOString() : null,
    attachment: toAttachment(message.attachment),
  }
}

export async function createDirectMessage(
  senderId: string,
  recipientId: string,
  text: string,
  attachment?: AttachmentDto | null,
) {
  const body = text.trim()
  if ((!body && !attachment) || body.length > 4000 || !mongoose.isValidObjectId(recipientId) || senderId === recipientId) {
    return { error: 'Invalid message' as const }
  }
  if (!(await areFriends(senderId, recipientId))) {
    return { error: 'You can only message friends' as const }
  }
  const message = await Message.create({
    sender: senderId,
    recipient: recipientId,
    text: body,
    attachment: attachment ?? null,
  })
  return { message: toMessage(message) }
}

type ReadReceipt = { readIds: string[]; readAt: string; senderId: string }
type ReadFailure = { error: string; status: number }

export async function markThreadRead(me: string, friendId: string): Promise<ReadReceipt | ReadFailure> {
  if (!mongoose.isValidObjectId(friendId)) return { error: 'Invalid user' as const, status: 400 as const }
  const friend = await User.findById(friendId).select('_id')
  if (!friend) return { error: 'User not found' as const, status: 404 as const }
  if (!(await areFriends(me, friendId))) return { error: 'You can only message friends' as const, status: 403 as const }

  const pending = await Message.find({ sender: friendId, recipient: me, readAt: null }).select('_id')
  const readAt = new Date()
  const readIds = pending.map((row) => String(row._id))
  if (readIds.length) {
    await Message.updateMany({ _id: { $in: readIds } }, [
      { $set: { readAt, deliveredAt: { $ifNull: ['$deliveredAt', readAt] } } },
    ])
  }
  return { readIds, readAt: readAt.toISOString(), senderId: friendId }
}

type MessageList =
  | { messages: MessageDto[]; readIds: string[]; readAt: string; senderId: string }
  | { error: string; status: number }

export async function listMessages(me: string, friendId: string, before?: string, limit = 50): Promise<MessageList> {
  const receipt = await markThreadRead(me, friendId)
  if ('error' in receipt) return receipt

  const filter: Record<string, unknown> = {
    $or: [
      { sender: me, recipient: friendId },
      { sender: friendId, recipient: me },
    ],
  }
  if (before) {
    const date = new Date(before)
    if (!Number.isNaN(date.getTime())) filter.createdAt = { $lt: date }
  }
  const cap = Math.min(Math.max(limit, 1), 100)
  const rows = await Message.find(filter).sort({ createdAt: -1 }).limit(cap)
  rows.reverse()
  return { messages: rows.map((row) => toMessage(row)), ...receipt }
}

export async function latestBetween(a: string, b: string) {
  const message = await Message.findOne({
    $or: [
      { sender: a, recipient: b },
      { sender: b, recipient: a },
    ],
  }).sort({ createdAt: -1 })
  if (!message) return null
  return {
    id: String(message._id),
    text: messagePreview(message),
    senderId: String(message.sender),
    createdAt: new Date(message.createdAt).toISOString(),
  }
}

export async function unreadCount(me: string, friendId: string) {
  return Message.countDocuments({ sender: friendId, recipient: me, readAt: null })
}

export async function pendingDeliveries(recipientId: string) {
  const pending = await Message.find({ recipient: recipientId, deliveredAt: null }).select('_id sender')
  if (!pending.length) return []
  const deliveredAt = new Date()
  await Message.updateMany({ _id: { $in: pending.map((row) => row._id) } }, { $set: { deliveredAt } })
  const grouped = new Map<string, string[]>()
  for (const row of pending) {
    const sender = String(row.sender)
    const ids = grouped.get(sender) ?? []
    ids.push(String(row._id))
    grouped.set(sender, ids)
  }
  return [...grouped.entries()].map(([senderId, ids]) => ({
    senderId,
    ids,
    deliveredAt: deliveredAt.toISOString(),
  }))
}

export async function markDelivered(messageId: string) {
  const deliveredAt = new Date()
  await Message.updateOne({ _id: messageId, deliveredAt: null }, { $set: { deliveredAt } })
  return deliveredAt.toISOString()
}

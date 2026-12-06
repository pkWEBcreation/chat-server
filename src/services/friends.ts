import mongoose from 'mongoose'
import { Friendship } from '../models/Friendship'
import { findUserByIdentifier, publicUser, type PublicUser } from './users'
import { latestBetween, unreadCount } from './messages'
import { findPair } from './pair'

export type FriendRequestDto = {
  id: string
  createdAt: string
  user: PublicUser
}

export type FriendDto = {
  friendshipId: string
  since: string
  user: PublicUser
  lastMessage: {
    id: string
    text: string
    senderId: string
    createdAt: string
  } | null
  unread: number
}

type Fail = { error: string; status: number }

function isPopulatedUser(value: unknown): value is {
  _id: unknown
  email: string
  username: string
  phone?: string | null
} {
  return value != null && typeof value === 'object' && 'username' in value && '_id' in value
}

export async function requestFriend(me: string, identifier: string): Promise<Fail | { status: 201; request: FriendRequestDto }> {
  const other = await findUserByIdentifier(identifier)
  if (!other) return { error: 'User not found', status: 404 }
  const otherId = String(other._id)
  if (otherId === me) return { error: 'You cannot add yourself', status: 400 }

  const existing = await findPair(me, otherId)
  if (existing) {
    if (existing.status === 'accepted') return { error: 'Already friends', status: 409 }
    if (existing.status === 'pending') {
      const mine = String(existing.requester) === me
      return {
        error: mine ? 'Request already sent' : 'This person already sent you a request',
        status: 409,
      }
    }
    existing.requester = new mongoose.Types.ObjectId(me)
    existing.addressee = other._id
    existing.status = 'pending'
    await existing.save()
    return {
      status: 201,
      request: {
        id: String(existing._id),
        createdAt: new Date(existing.createdAt).toISOString(),
        user: publicUser(other),
      },
    }
  }

  try {
    const created = await Friendship.create({
      requester: me,
      addressee: otherId,
      status: 'pending',
    })
    return {
      status: 201,
      request: {
        id: String(created._id),
        createdAt: new Date(created.createdAt).toISOString(),
        user: publicUser(other),
      },
    }
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 11000) {
      return { error: 'Request already sent', status: 409 }
    }
    throw err
  }
}

export async function acceptFriend(
  me: string,
  friendshipId: string,
): Promise<Fail | { ok: true; users: [string, string] }> {
  if (!mongoose.isValidObjectId(friendshipId)) return { error: 'Invalid request', status: 400 }
  const row = await Friendship.findById(friendshipId)
  if (!row || String(row.addressee) !== me) return { error: 'Request not found', status: 404 }
  if (row.status !== 'pending') return { error: 'This request is no longer pending', status: 409 }
  row.status = 'accepted'
  await row.save()
  return { ok: true as const, users: [String(row.requester), me] as [string, string] }
}

export async function declineFriend(me: string, friendshipId: string): Promise<Fail | { ok: true }> {
  if (!mongoose.isValidObjectId(friendshipId)) return { error: 'Invalid request', status: 400 }
  const row = await Friendship.findById(friendshipId)
  if (!row) return { error: 'Request not found', status: 404 }
  const requester = String(row.requester)
  const addressee = String(row.addressee)
  if (me !== requester && me !== addressee) return { error: 'Request not found', status: 404 }
  if (row.status !== 'pending') return { error: 'This request is no longer pending', status: 409 }
  row.status = 'declined'
  await row.save()
  return { ok: true }
}

export async function listRequests(me: string) {
  const rows = await Friendship.find({
    status: 'pending',
    $or: [{ requester: me }, { addressee: me }],
  })
    .populate('requester', 'username email phone')
    .populate('addressee', 'username email phone')
    .sort({ createdAt: -1 })

  const incoming: FriendRequestDto[] = []
  const outgoing: FriendRequestDto[] = []
  for (const row of rows) {
    if (!isPopulatedUser(row.requester) || !isPopulatedUser(row.addressee)) continue
    const requester = publicUser(row.requester)
    const addressee = publicUser(row.addressee)
    const dto = {
      id: String(row._id),
      createdAt: new Date(row.createdAt).toISOString(),
      user: requester.id === me ? addressee : requester,
    }
    if (requester.id === me) outgoing.push(dto)
    else incoming.push(dto)
  }
  return { incoming, outgoing }
}

export async function listFriends(me: string) {
  const rows = await Friendship.find({
    status: 'accepted',
    $or: [{ requester: me }, { addressee: me }],
  })
    .populate('requester', 'username email phone')
    .populate('addressee', 'username email phone')

  const friends: FriendDto[] = []
  for (const row of rows) {
    if (!isPopulatedUser(row.requester) || !isPopulatedUser(row.addressee)) continue
    const requester = publicUser(row.requester)
    const addressee = publicUser(row.addressee)
    const other = requester.id === me ? addressee : requester
    friends.push({
      friendshipId: String(row._id),
      since: new Date(row.updatedAt ?? row.createdAt).toISOString(),
      user: other,
      lastMessage: await latestBetween(me, other.id),
      unread: await unreadCount(me, other.id),
    })
  }
  friends.sort((a, b) => {
    const aTime = a.lastMessage?.createdAt ?? a.since
    const bTime = b.lastMessage?.createdAt ?? b.since
    return bTime.localeCompare(aTime)
  })
  return friends
}
